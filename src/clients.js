// Contas de cliente: cadastro (nome, telefone, e-mail e senha), login,
// "Minhas reservas", cancelamento e recuperação de senha por e-mail.
// É preciso ter conta para reservar.
const crypto = require('node:crypto');
const password = require('./password');
const google = require('./google');
const mail = require('./mail');
const { getSettings } = require('./db');
const { nowLocal, toMinutes } = require('./slots');

const COOKIE = 'agenda_cliente';
const SESSION_DAYS = 90;

/** Só dígitos; aceita (11) 99999-9999, +55 11 99999-9999 etc. */
function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 13) return null;
  return digits;
}

function normalizeEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 120 ? email : null;
}

const RESET_MINUTES = 60;
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

function mountClientRoutes(app, { db, sign, tooManyFails, registerFail, TOO_MANY, requireAdmin, baseUrl }) {
  const byId = (id) => db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
  const byPhone = (phone) => db.prepare('SELECT * FROM clients WHERE phone = ?').get(phone);
  const byEmail = (email) => db.prepare('SELECT * FROM clients WHERE email = ?').get(email);
  /** Login aceita telefone ou e-mail. */
  const byLogin = (raw) => {
    const email = normalizeEmail(raw);
    if (email) return byEmail(email);
    const phone = normalizePhone(raw);
    return phone ? byPhone(phone) : null;
  };

  function setSession(req, res, client) {
    const exp = Date.now() + SESSION_DAYS * 864e5;
    const payload = `${client.id}.${exp}.${client.version}`;
    const secure = req.secure ? '; Secure' : '';
    res.append('Set-Cookie', `${COOKIE}=${payload}.${sign(`client.${payload}`)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  }

  /** Cliente logado (ou null). */
  function currentClient(req) {
    const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
    if (!raw) return null;
    const [id, exp, ver, sig] = raw.slice(COOKIE.length + 1).split('.');
    if (!id || !exp || !ver || !sig || Number(exp) < Date.now()) return null;
    const expected = sign(`client.${id}.${exp}.${ver}`);
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const client = byId(Number(id));
    return client && client.version === Number(ver) ? client : null;
  }

  function requireClient(req, res, next) {
    const client = currentClient(req);
    if (!client) return res.status(401).json({ error: 'Entre na sua conta.' });
    if (client.temporary) return res.status(403).json({ error: 'Crie uma nova senha para continuar.', mustChange: true });
    req.client = client;
    next();
  }

  const publicClient = (c) => ({ id: c.id, name: c.name, phone: c.phone, email: c.email, mustChange: !!c.temporary });

  app.post('/api/client/register', (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 80);
    const phone = normalizePhone(req.body?.phone);
    const email = normalizeEmail(req.body?.email);
    const pw = String(req.body?.password || '');
    if (!name) return res.status(400).json({ error: 'Informe seu nome.' });
    if (!phone) return res.status(400).json({ error: 'Telefone inválido. Use DDD + número.' });
    if (!email) return res.status(400).json({ error: 'E-mail inválido.' });
    if (pw.length < password.MIN_LENGTH) return res.status(400).json({ error: `A senha precisa ter pelo menos ${password.MIN_LENGTH} caracteres.` });
    if (byPhone(phone)) return res.status(409).json({ error: 'Já existe uma conta com esse telefone. Entre com sua senha.' });
    if (byEmail(email)) return res.status(409).json({ error: 'Já existe uma conta com esse e-mail. Entre com sua senha.' });
    const { salt, hash } = password.hash(pw);
    const id = db.prepare('INSERT INTO clients (name, phone, email, salt, hash) VALUES (?, ?, ?, ?, ?)').run(name, phone, email, salt, hash).lastInsertRowid;
    const client = byId(id);
    setSession(req, res, client);
    res.status(201).json({ client: publicClient(client) });
  });

  app.post('/api/client/login', (req, res) => {
    if (tooManyFails(req)) return res.status(429).json({ error: TOO_MANY });
    const client = byLogin(req.body?.login ?? req.body?.phone);
    const ok = client && password.safeEqual(password.hash(String(req.body?.password || ''), client.salt).hash, client.hash);
    if (!ok) {
      registerFail(req);
      return res.status(401).json({ error: 'Login ou senha incorretos.' });
    }
    setSession(req, res, client);
    res.json({ client: publicClient(client) });
  });

  app.post('/api/client/logout', (req, res) => {
    res.append('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    res.json({ ok: true });
  });

  app.get('/api/client/me', (req, res) => {
    const client = currentClient(req);
    res.json({ client: client ? publicClient(client) : null });
  });

  app.post('/api/client/password', (req, res) => {
    const client = currentClient(req);
    if (!client) return res.status(401).json({ error: 'Entre na sua conta.' });
    const current = String(req.body?.currentPassword || '');
    const next = String(req.body?.newPassword || '');
    if (!password.safeEqual(password.hash(current, client.salt).hash, client.hash)) return res.status(400).json({ error: 'Senha atual incorreta.' });
    if (next.length < password.MIN_LENGTH) return res.status(400).json({ error: `A senha precisa ter pelo menos ${password.MIN_LENGTH} caracteres.` });
    if (next === current) return res.status(400).json({ error: 'Escolha uma senha diferente da atual.' });
    const { salt, hash } = password.hash(next);
    db.prepare('UPDATE clients SET salt = ?, hash = ?, temporary = 0, version = version + 1 WHERE id = ?').run(salt, hash, client.id);
    setSession(req, res, byId(client.id));
    res.json({ ok: true });
  });

  // ---------- Esqueci minha senha ----------

  /** Envia um link de redefinição por e-mail. Resposta igual exista ou não a conta. */
  app.post('/api/client/forgot', async (req, res) => {
    if (!mail.getConfig(db)) {
      return res.status(503).json({ error: 'A recuperação por e-mail ainda não está disponível. Fale com o estabelecimento para receber uma senha provisória.' });
    }
    if (tooManyFails(req)) return res.status(429).json({ error: TOO_MANY });
    registerFail(req); // conta como tentativa, para ninguém disparar e-mails sem parar
    const done = () => res.json({ ok: true, message: 'Se esse e-mail tiver conta, enviamos um link para criar uma nova senha. Veja sua caixa de entrada (e o spam).' });
    const email = normalizeEmail(req.body?.email);
    const client = email && byEmail(email);
    if (!client) return done();
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO password_resets (token_hash, client_id, expires_at) VALUES (?, ?, ?)')
      .run(sha256(token), client.id, Date.now() + RESET_MINUTES * 60e3);
    const link = `${baseUrl(req)}/redefinir-senha?token=${token}`;
    const biz = getSettings(db).businessName;
    try {
      await mail.send(db, {
        to: client.email,
        subject: `Redefinir sua senha - ${biz}`,
        text: `Olá, ${client.name}!\n\nRecebemos um pedido para redefinir a senha da sua conta em ${biz}.\nPara criar uma nova senha, abra o link abaixo (vale por ${RESET_MINUTES} minutos):\n\n${link}\n\nSe não foi você, ignore este e-mail.`,
      });
    } catch (err) {
      console.error('Falha ao enviar e-mail de recuperação:', err.message);
      return res.status(502).json({ error: 'Não foi possível enviar o e-mail agora. Tente mais tarde ou fale com o estabelecimento.' });
    }
    done();
  });

  app.post('/api/client/reset', (req, res) => {
    const token = String(req.body?.token || '');
    const next = String(req.body?.newPassword || '');
    const row = token && db.prepare('SELECT * FROM password_resets WHERE token_hash = ?').get(sha256(token));
    if (!row || row.used || row.expires_at < Date.now()) {
      return res.status(400).json({ error: 'Link inválido ou expirado. Peça um novo em "Esqueci minha senha".' });
    }
    if (next.length < password.MIN_LENGTH) return res.status(400).json({ error: `A senha precisa ter pelo menos ${password.MIN_LENGTH} caracteres.` });
    const { salt, hash } = password.hash(next);
    db.prepare('UPDATE clients SET salt = ?, hash = ?, temporary = 0, version = version + 1 WHERE id = ?').run(salt, hash, row.client_id);
    // Invalida este e qualquer outro link pendente do cliente.
    db.prepare('UPDATE password_resets SET used = 1 WHERE client_id = ?').run(row.client_id);
    const client = byId(row.client_id);
    setSession(req, res, client);
    res.json({ client: publicClient(client) });
  });

  const isFuture = (b, now = nowLocal()) => b.date > now.date || (b.date === now.date && toMinutes(b.time) > now.minutes);

  app.get('/api/client/bookings', requireClient, (req, res) => {
    const rows = db.prepare(`SELECT id, date, time, notes, status FROM bookings
      WHERE client_id = ? ORDER BY date DESC, time DESC LIMIT 100`).all(req.client.id);
    const now = nowLocal();
    res.json({
      bookings: rows.map((b) => ({ ...b, canCancel: ['pending', 'confirmed'].includes(b.status) && isFuture(b, now) })),
    });
  });

  app.delete('/api/client/bookings/:id', requireClient, async (req, res) => {
    const booking = db.prepare("SELECT * FROM bookings WHERE id = ? AND client_id = ? AND status IN ('pending', 'confirmed')")
      .get(Number(req.params.id), req.client.id);
    if (!booking) return res.status(404).json({ error: 'Reserva não encontrada.' });
    if (!isFuture(booking)) return res.status(400).json({ error: 'Essa reserva já passou.' });
    db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ?").run(booking.id);
    await google.removeBooking(db, booking);
    res.json({ ok: true });
  });

  // ---------- Clientes no painel do dono ----------

  app.get('/api/admin/clients', requireAdmin, (req, res) => {
    const rows = db.prepare(`SELECT c.id, c.name, c.phone, c.email, c.created_at,
        (SELECT COUNT(*) FROM bookings b WHERE b.client_id = c.id AND b.status IN ('pending', 'confirmed')) AS bookings
      FROM clients c ORDER BY c.name COLLATE NOCASE`).all();
    res.json({ clients: rows });
  });

  /** Cliente esqueceu a senha: o dono gera uma provisória e manda pelo WhatsApp. */
  app.post('/api/admin/clients/:id/temp-password', requireAdmin, (req, res) => {
    const client = byId(Number(req.params.id));
    if (!client) return res.status(404).json({ error: 'Cliente não encontrado.' });
    const temp = password.generateTemporary();
    const { salt, hash } = password.hash(temp);
    db.prepare('UPDATE clients SET salt = ?, hash = ?, temporary = 1, version = version + 1 WHERE id = ?').run(salt, hash, client.id);
    res.json({ password: temp, phone: client.phone, name: client.name });
  });

  return { currentClient };
}

module.exports = { mountClientRoutes, normalizePhone, normalizeEmail };
