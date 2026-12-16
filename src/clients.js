// Contas de cliente (opcionais): cadastro com telefone e senha, "Minhas reservas"
// e cancelamento das próprias reservas. Reservar sem conta continua possível.
const crypto = require('node:crypto');
const password = require('./password');
const google = require('./google');
const { nowLocal, toMinutes } = require('./slots');

const COOKIE = 'agenda_cliente';
const SESSION_DAYS = 90;

/** Só dígitos; aceita (11) 99999-9999, +55 11 99999-9999 etc. */
function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 13) return null;
  return digits;
}

function mountClientRoutes(app, { db, sign, tooManyFails, registerFail, TOO_MANY, requireAdmin }) {
  const byId = (id) => db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
  const byPhone = (phone) => db.prepare('SELECT * FROM clients WHERE phone = ?').get(phone);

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

  const publicClient = (c) => ({ id: c.id, name: c.name, phone: c.phone, mustChange: !!c.temporary });

  app.post('/api/client/register', (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 80);
    const phone = normalizePhone(req.body?.phone);
    const pw = String(req.body?.password || '');
    if (!name) return res.status(400).json({ error: 'Informe seu nome.' });
    if (!phone) return res.status(400).json({ error: 'Telefone inválido. Use DDD + número.' });
    if (pw.length < password.MIN_LENGTH) return res.status(400).json({ error: `A senha precisa ter pelo menos ${password.MIN_LENGTH} caracteres.` });
    if (byPhone(phone)) return res.status(409).json({ error: 'Já existe uma conta com esse telefone. Entre com sua senha.' });
    const { salt, hash } = password.hash(pw);
    const id = db.prepare('INSERT INTO clients (name, phone, salt, hash) VALUES (?, ?, ?, ?)').run(name, phone, salt, hash).lastInsertRowid;
    const client = byId(id);
    setSession(req, res, client);
    res.status(201).json({ client: publicClient(client) });
  });

  app.post('/api/client/login', (req, res) => {
    if (tooManyFails(req)) return res.status(429).json({ error: TOO_MANY });
    const client = byPhone(normalizePhone(req.body?.phone) || '');
    const ok = client && password.safeEqual(password.hash(String(req.body?.password || ''), client.salt).hash, client.hash);
    if (!ok) {
      registerFail(req);
      return res.status(401).json({ error: 'Telefone ou senha incorretos.' });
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
    const rows = db.prepare(`SELECT c.id, c.name, c.phone, c.created_at,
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

module.exports = { mountClientRoutes, normalizePhone };
