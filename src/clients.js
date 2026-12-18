// Contas de cliente: cadastro (nome, telefone, e-mail e senha), login,
// "Minhas reservas", cancelamento e recuperação de senha por e-mail.
// É preciso ter conta para reservar.
const crypto = require('node:crypto');
const password = require('./password');
const google = require('./google');
const mail = require('./mail');
const { getSettings, nextId, nowText, isDuplicate } = require('./db');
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

const ACTIVE = ['pending', 'confirmed'];
const NO_ID = { projection: { _id: 0 } };

function mountClientRoutes(app, { db, sign, tooManyFails, registerFail, TOO_MANY, requireAdmin, baseUrl }) {
  const clients = db.collection('clients');
  const bookings = db.collection('bookings');
  const resets = db.collection('password_resets');
  const byId = (id) => clients.findOne({ id }, NO_ID);
  const byPhone = (phone) => clients.findOne({ phone }, NO_ID);
  const byEmail = (email) => clients.findOne({ email }, NO_ID);
  /** Troca a senha do cliente e derruba as sessões antigas dele. */
  const setClientPassword = (id, pw, temporary) => {
    const { salt, hash } = password.hash(pw);
    return clients.updateOne({ id }, { $set: { salt, hash, temporary: temporary ? 1 : 0 }, $inc: { version: 1 } });
  };
  /** Login aceita telefone ou e-mail. */
  const byLogin = async (raw) => {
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
    // Uma pessoa por navegador: entrar como cliente sai do painel do dono.
    res.append('Set-Cookie', 'agenda_admin=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  }

  /** Cliente logado (ou null). */
  async function currentClient(req) {
    const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
    if (!raw) return null;
    const [id, exp, ver, sig] = raw.slice(COOKIE.length + 1).split('.');
    if (!id || !exp || !ver || !sig || Number(exp) < Date.now()) return null;
    const expected = sign(`client.${id}.${exp}.${ver}`);
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const client = await byId(Number(id));
    return client && client.version === Number(ver) ? client : null;
  }

  async function requireClient(req, res, next) {
    const client = await currentClient(req);
    if (!client) return res.status(401).json({ error: 'Entre na sua conta.' });
    if (client.temporary) return res.status(403).json({ error: 'Crie uma nova senha para continuar.', mustChange: true });
    req.client = client;
    next();
  }

  const publicClient = (c) => ({ id: c.id, name: c.name, phone: c.phone, email: c.email, mustChange: !!c.temporary });

  app.post('/api/client/register', async (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 80);
    const phone = normalizePhone(req.body?.phone);
    const email = normalizeEmail(req.body?.email);
    const pw = String(req.body?.password || '');
    if (!name) return res.status(400).json({ error: 'Informe seu nome.' });
    if (!phone) return res.status(400).json({ error: 'Telefone inválido. Use DDD + número.' });
    if (!email) return res.status(400).json({ error: 'E-mail inválido.' });
    if (pw.length < password.MIN_LENGTH) return res.status(400).json({ error: `A senha precisa ter pelo menos ${password.MIN_LENGTH} caracteres.` });
    if (await byPhone(phone)) return res.status(409).json({ error: 'Já existe uma conta com esse telefone. Entre com sua senha.' });
    if (await byEmail(email)) return res.status(409).json({ error: 'Já existe uma conta com esse e-mail. Entre com sua senha.' });
    const { salt, hash } = password.hash(pw);
    const client = { id: await nextId(db, 'clients'), name, phone, email, salt, hash, temporary: 0, version: 0, created_at: nowText() };
    try {
      await clients.insertOne({ ...client });
    } catch (err) {
      // Duas abas cadastrando o mesmo telefone/e-mail ao mesmo tempo.
      if (isDuplicate(err)) return res.status(409).json({ error: 'Já existe uma conta com esse telefone ou e-mail. Entre com sua senha.' });
      throw err;
    }
    setSession(req, res, client);
    res.status(201).json({ client: publicClient(client) });
  });

  app.post('/api/client/login', async (req, res) => {
    if (tooManyFails(req)) return res.status(429).json({ error: TOO_MANY });
    const client = await byLogin(req.body?.login ?? req.body?.phone);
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

  app.get('/api/client/me', async (req, res) => {
    const client = await currentClient(req);
    res.json({ client: client ? publicClient(client) : null });
  });

  app.post('/api/client/password', async (req, res) => {
    const client = await currentClient(req);
    if (!client) return res.status(401).json({ error: 'Entre na sua conta.' });
    const current = String(req.body?.currentPassword || '');
    const next = String(req.body?.newPassword || '');
    if (!password.safeEqual(password.hash(current, client.salt).hash, client.hash)) return res.status(400).json({ error: 'Senha atual incorreta.' });
    if (next.length < password.MIN_LENGTH) return res.status(400).json({ error: `A senha precisa ter pelo menos ${password.MIN_LENGTH} caracteres.` });
    if (next === current) return res.status(400).json({ error: 'Escolha uma senha diferente da atual.' });
    await setClientPassword(client.id, next, false);
    setSession(req, res, await byId(client.id));
    res.json({ ok: true });
  });

  // ---------- Esqueci minha senha ----------

  /** Envia um link de redefinição por e-mail. Resposta igual exista ou não a conta. */
  app.post('/api/client/forgot', async (req, res) => {
    if (!(await mail.getConfig(db))) {
      return res.status(503).json({ error: 'A recuperação por e-mail ainda não está disponível. Fale com o estabelecimento para receber uma senha provisória.' });
    }
    if (tooManyFails(req)) return res.status(429).json({ error: TOO_MANY });
    registerFail(req); // conta como tentativa, para ninguém disparar e-mails sem parar
    const done = () => res.json({ ok: true, message: 'Se esse e-mail tiver conta, enviamos um link para criar uma nova senha. Veja sua caixa de entrada (e o spam).' });
    const email = normalizeEmail(req.body?.email);
    const client = email && (await byEmail(email));
    if (!client) return done();
    const token = crypto.randomBytes(32).toString('base64url');
    await resets.insertOne({ _id: sha256(token), client_id: client.id, expires_at: Date.now() + RESET_MINUTES * 60e3, used: 0 });
    const link = `${baseUrl(req)}/redefinir-senha?token=${token}`;
    const biz = (await getSettings(db)).businessName;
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

  app.post('/api/client/reset', async (req, res) => {
    const token = String(req.body?.token || '');
    const next = String(req.body?.newPassword || '');
    const row = token && (await resets.findOne({ _id: sha256(token) }));
    if (!row || row.used || row.expires_at < Date.now()) {
      return res.status(400).json({ error: 'Link inválido ou expirado. Peça um novo em "Esqueci minha senha".' });
    }
    if (next.length < password.MIN_LENGTH) return res.status(400).json({ error: `A senha precisa ter pelo menos ${password.MIN_LENGTH} caracteres.` });
    await setClientPassword(row.client_id, next, false);
    // Invalida este e qualquer outro link pendente do cliente.
    await resets.updateMany({ client_id: row.client_id }, { $set: { used: 1 } });
    const client = await byId(row.client_id);
    setSession(req, res, client);
    res.json({ client: publicClient(client) });
  });

  const isFuture = (b, now = nowLocal()) => b.date > now.date || (b.date === now.date && toMinutes(b.time) > now.minutes);

  app.get('/api/client/bookings', requireClient, async (req, res) => {
    const rows = await bookings.find({ client_id: req.client.id }, { projection: { _id: 0, id: 1, date: 1, time: 1, notes: 1, status: 1 } })
      .sort({ date: -1, time: -1 }).limit(100).toArray();
    const now = nowLocal();
    res.json({
      bookings: rows.map((b) => ({ ...b, canCancel: ['pending', 'confirmed'].includes(b.status) && isFuture(b, now) })),
    });
  });

  app.delete('/api/client/bookings/:id', requireClient, async (req, res) => {
    const booking = await bookings.findOne({ id: Number(req.params.id), client_id: req.client.id, status: { $in: ACTIVE } }, NO_ID);
    if (!booking) return res.status(404).json({ error: 'Reserva não encontrada.' });
    if (!isFuture(booking)) return res.status(400).json({ error: 'Essa reserva já passou.' });
    await bookings.updateOne({ id: booking.id }, { $set: { status: 'cancelled' }, $unset: { slot: '' } });
    await google.removeBooking(db, booking);
    res.json({ ok: true });
  });

  // ---------- Clientes no painel do dono ----------

  app.get('/api/admin/clients', requireAdmin, async (req, res) => {
    const [rows, counts] = await Promise.all([
      clients.find({}, { projection: { _id: 0, id: 1, name: 1, phone: 1, email: 1, created_at: 1 } })
        .collation({ locale: 'pt', strength: 1 }).sort({ name: 1 }).toArray(),
      bookings.aggregate([{ $match: { status: { $in: ACTIVE } } }, { $group: { _id: '$client_id', n: { $sum: 1 } } }]).toArray(),
    ]);
    const byClient = new Map(counts.map((c) => [c._id, c.n]));
    res.json({ clients: rows.map((c) => ({ ...c, email: c.email ?? null, bookings: byClient.get(c.id) || 0 })) });
  });

  /** Cliente esqueceu a senha: o dono gera uma provisória e manda pelo WhatsApp. */
  app.post('/api/admin/clients/:id/temp-password', requireAdmin, async (req, res) => {
    const client = await byId(Number(req.params.id));
    if (!client) return res.status(404).json({ error: 'Cliente não encontrado.' });
    const temp = password.generateTemporary();
    await setClientPassword(client.id, temp, true);
    res.json({ password: temp, phone: client.phone, name: client.name });
  });

  return { currentClient };
}

module.exports = { mountClientRoutes, normalizePhone, normalizeEmail };
