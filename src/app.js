const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { getSettings, setKv, getSessionSecret } = require('./db');
const { slotsForDate, isValidDate, addDays, nowLocal, toMinutes } = require('./slots');
const google = require('./google');
const mail = require('./mail');
const password = require('./password');
const { mountClientRoutes } = require('./clients');

const COOKIES = { owner: 'agenda_admin', dev: 'agenda_dev' };
const SESSION_DAYS = 30;
const MAX_FAILS = 10; // tentativas erradas de senha por IP a cada 15 minutos

function createApp({ db, publicUrl }) {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '50kb' }));
  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

  const secret = getSessionSecret(db);
  const sign = (value) => crypto.createHmac('sha256', secret).update(value).digest('base64url');

  // ---------- Sessões (cookie assinado; trocar a senha derruba sessões antigas) ----------

  function isLoggedIn(req, who) {
    const name = COOKIES[who];
    const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${name}=`));
    if (!raw) return false;
    const [exp, ver, sig] = raw.slice(name.length + 1).split('.');
    if (!exp || !ver || !sig || Number(exp) < Date.now() || Number(ver) !== password.version(db, who)) return false;
    const expected = sign(`${who}.${exp}.${ver}`);
    return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  }

  function setSession(req, res, who) {
    const exp = Date.now() + SESSION_DAYS * 864e5;
    const ver = password.version(db, who);
    const value = `${exp}.${ver}.${sign(`${who}.${exp}.${ver}`)}`;
    const secure = req.secure ? '; Secure' : '';
    res.append('Set-Cookie', `${COOKIES[who]}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  }

  function clearSession(res, who) {
    res.append('Set-Cookie', `${COOKIES[who]}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  }

  // Limite simples contra quem tenta adivinhar senhas.
  const fails = new Map();
  function tooManyFails(req) {
    const f = fails.get(req.ip);
    return !!f && f.count >= MAX_FAILS && f.until > Date.now();
  }
  function registerFail(req) {
    const f = fails.get(req.ip);
    if (!f || f.until < Date.now()) fails.set(req.ip, { count: 1, until: Date.now() + 15 * 60e3 });
    else f.count++;
  }
  const TOO_MANY = 'Muitas tentativas. Espere 15 minutos e tente de novo.';

  /** Dono logado e já trocou a senha provisória. */
  function requireAdmin(req, res, next) {
    if (!isLoggedIn(req, 'owner')) return res.status(401).json({ error: 'Faça login no painel.' });
    if (password.isTemporary(db, 'owner')) return res.status(403).json({ error: 'Troque a senha provisória para continuar.', mustChange: true });
    next();
  }

  function requireDev(req, res, next) {
    if (!isLoggedIn(req, 'dev')) return res.status(401).json({ error: 'Faça login na área do desenvolvedor.' });
    next();
  }

  function checkNewPassword(next) {
    if (next.length < password.MIN_LENGTH) return `A senha precisa ter pelo menos ${password.MIN_LENGTH} caracteres.`;
    return null;
  }

  const redirectUri = (req) => `${baseUrl(req)}/api/admin/google/callback`;

  const bookedTimes = (date) => db.prepare("SELECT time FROM bookings WHERE date = ? AND status IN ('pending', 'confirmed')").all(date).map((r) => r.time);
  const isBlocked = (date) => !!db.prepare('SELECT 1 FROM blocked_days WHERE date = ?').get(date);

  function slotsFor(date, settings = getSettings(db)) {
    return slotsForDate({ settings, dateStr: date, bookedTimes: bookedTimes(date), blocked: isBlocked(date) });
  }

  const baseUrl = (req) => publicUrl || `${req.protocol}://${req.get('host')}`;
  const { currentClient } = mountClientRoutes(app, { db, sign, tooManyFails, registerFail, TOO_MANY, requireAdmin, baseUrl });

  // ---------- Público ----------

  app.get('/api/info', (req, res) => {
    const s = getSettings(db);
    res.json({ businessName: s.businessName, description: s.description, address: s.address, phone: s.phone, slotMinutes: s.slotMinutes });
  });

  /** Próximos dias com quantidade de horários livres (para a aba Horários). */
  app.get('/api/days', (req, res) => {
    const settings = getSettings(db);
    const today = nowLocal().date;
    const days = [];
    for (let i = 0; i <= Number(settings.daysAhead); i++) {
      const date = addDays(today, i);
      const free = slotsFor(date, settings).filter((s) => s.available).length;
      days.push({ date, free });
    }
    res.json({ days });
  });

  app.get('/api/slots', (req, res) => {
    const { date } = req.query;
    if (!isValidDate(date)) return res.status(400).json({ error: 'Data inválida.' });
    res.json({ date, slots: slotsFor(date) });
  });

  app.post('/api/bookings', async (req, res) => {
    const { date, time } = req.body || {};
    // É preciso ter conta: nome e telefone vêm da conta do cliente.
    const client = currentClient(req);
    if (!client) return res.status(401).json({ error: 'Entre ou crie sua conta para reservar.', needLogin: true });
    if (client.temporary) return res.status(403).json({ error: 'Crie uma nova senha na aba Minha conta antes de reservar.', mustChange: true });
    const { name, phone } = client;
    const notes = String(req.body?.notes || '').trim().slice(0, 300);
    if (!isValidDate(date)) return res.status(400).json({ error: 'Data inválida.' });

    const settings = getSettings(db);
    const slot = slotsFor(date, settings).find((s) => s.time === time);
    if (!slot || !slot.available) return res.status(409).json({ error: 'Esse horário não está mais disponível. Escolha outro.' });

    let id;
    try {
      const status = settings.requireApproval ? 'pending' : 'confirmed';
      id = db.prepare('INSERT INTO bookings (date, time, name, phone, notes, status, client_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(date, time, name, phone, notes, status, client.id).lastInsertRowid;
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) return res.status(409).json({ error: 'Esse horário acabou de ser reservado. Escolha outro.' });
      throw err;
    }
    const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
    await google.syncBooking(db, settings, booking);
    res.status(201).json({ booking: { id: booking.id, date, time, name, status: booking.status } });
  });

  // ---------- Painel do dono ----------

  app.post('/api/admin/login', (req, res) => {
    if (tooManyFails(req)) return res.status(429).json({ error: TOO_MANY });
    if (!password.exists(db, 'owner')) return res.status(401).json({ error: 'O painel ainda não tem senha. Peça a senha provisória a quem cuida do site.' });
    if (!password.verify(db, 'owner', req.body?.password || '')) {
      registerFail(req);
      return res.status(401).json({ error: 'Senha incorreta.' });
    }
    setSession(req, res, 'owner');
    res.json({ ok: true, mustChange: password.isTemporary(db, 'owner') });
  });

  app.post('/api/admin/logout', (req, res) => {
    clearSession(res, 'owner');
    res.json({ ok: true });
  });

  app.get('/api/admin/me', (req, res) => {
    const loggedIn = isLoggedIn(req, 'owner');
    res.json({ loggedIn, mustChange: loggedIn && password.isTemporary(db, 'owner') });
  });

  /** Troca de senha do dono: obrigatória no primeiro acesso, e disponível a qualquer momento. */
  app.post('/api/admin/password', (req, res) => {
    if (!isLoggedIn(req, 'owner')) return res.status(401).json({ error: 'Faça login no painel.' });
    const current = String(req.body?.currentPassword || '');
    const next = String(req.body?.newPassword || '');
    if (!password.verify(db, 'owner', current)) return res.status(400).json({ error: 'Senha atual incorreta.' });
    const problem = checkNewPassword(next);
    if (problem) return res.status(400).json({ error: problem });
    if (next === current) return res.status(400).json({ error: 'Escolha uma senha diferente da atual.' });
    password.set(db, 'owner', next);
    setSession(req, res, 'owner'); // sessões antigas (outros aparelhos) deixam de valer
    res.json({ ok: true });
  });

  // ---------- Área do desenvolvedor (/dev) ----------

  app.get('/api/dev/me', (req, res) => {
    res.json({
      setupDone: password.exists(db, 'dev'),
      loggedIn: isLoggedIn(req, 'dev'),
    });
  });

  /** Primeiro acesso: cria a senha do desenvolvedor usando o código do log do servidor. */
  app.post('/api/dev/setup', (req, res) => {
    if (password.exists(db, 'dev')) return res.status(409).json({ error: 'A área do desenvolvedor já foi configurada.' });
    if (tooManyFails(req)) return res.status(429).json({ error: TOO_MANY });
    if (!password.checkSetupCode(db, req.body?.code || '')) {
      registerFail(req);
      return res.status(400).json({ error: 'Código de instalação incorreto. Veja o log do servidor.' });
    }
    const next = String(req.body?.password || '');
    const problem = checkNewPassword(next);
    if (problem) return res.status(400).json({ error: problem });
    password.set(db, 'dev', next);
    password.consumeSetupCode(db);
    setSession(req, res, 'dev');
    res.json({ ok: true });
  });

  app.post('/api/dev/login', (req, res) => {
    if (tooManyFails(req)) return res.status(429).json({ error: TOO_MANY });
    if (!password.verify(db, 'dev', req.body?.password || '')) {
      registerFail(req);
      return res.status(401).json({ error: 'Senha incorreta.' });
    }
    setSession(req, res, 'dev');
    res.json({ ok: true });
  });

  app.post('/api/dev/logout', (req, res) => {
    clearSession(res, 'dev');
    res.json({ ok: true });
  });

  app.get('/api/dev/status', requireDev, (req, res) => {
    res.json({
      ownerHasPassword: password.exists(db, 'owner'),
      ownerTemporary: password.isTemporary(db, 'owner'),
      businessName: getSettings(db).businessName,
    });
  });

  /** Gera uma senha provisória para o dono (mostrada uma vez só). Derruba as sessões dele. */
  app.post('/api/dev/owner-password', requireDev, (req, res) => {
    const temp = password.generateTemporary();
    password.set(db, 'owner', temp, { temporary: true });
    res.json({ password: temp });
  });

  // E-mail usado para mandar links de recuperação de senha aos clientes.
  app.get('/api/dev/email', requireDev, (req, res) => res.json(mail.publicConfig(db)));

  app.put('/api/dev/email', requireDev, (req, res) => {
    try {
      mail.saveConfig(db, req.body || {});
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    res.json(mail.publicConfig(db));
  });

  app.delete('/api/dev/email', requireDev, (req, res) => {
    mail.clearConfig(db);
    res.json(mail.publicConfig(db));
  });

  app.post('/api/dev/email/test', requireDev, async (req, res) => {
    const to = String(req.body?.to || '').trim();
    if (!to) return res.status(400).json({ error: 'Informe o e-mail de destino.' });
    try {
      await mail.send(db, { to, subject: 'Teste do site de agendamento', text: 'Funcionou! O site já consegue enviar e-mails de recuperação de senha.' });
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ error: `Falha ao enviar: ${err.message}` });
    }
  });

  app.post('/api/dev/password', requireDev, (req, res) => {
    const current = String(req.body?.currentPassword || '');
    const next = String(req.body?.newPassword || '');
    if (!password.verify(db, 'dev', current)) return res.status(400).json({ error: 'Senha atual incorreta.' });
    const problem = checkNewPassword(next);
    if (problem) return res.status(400).json({ error: problem });
    password.set(db, 'dev', next);
    setSession(req, res, 'dev');
    res.json({ ok: true });
  });

  app.get('/api/admin/bookings', requireAdmin, (req, res) => {
    const from = isValidDate(req.query.from) ? req.query.from : nowLocal().date;
    const rows = db.prepare(`SELECT id, date, time, name, phone, notes, status, created_at, google_event_id IS NOT NULL AS synced
      FROM bookings WHERE status IN ('pending', 'confirmed') AND date >= ? ORDER BY date, time`).all(from);
    res.json({ bookings: rows.map((r) => ({ ...r, synced: !!r.synced })) });
  });

  const activeBooking = (id) => db.prepare("SELECT * FROM bookings WHERE id = ? AND status IN ('pending', 'confirmed')").get(Number(id));

  /** Cancela (confirmada) ou recusa (pendente): o horário volta a ficar livre. */
  app.delete('/api/admin/bookings/:id', requireAdmin, async (req, res) => {
    const booking = activeBooking(req.params.id);
    if (!booking) return res.status(404).json({ error: 'Reserva não encontrada.' });
    const status = booking.status === 'pending' ? 'rejected' : 'cancelled';
    db.prepare('UPDATE bookings SET status = ? WHERE id = ?').run(status, booking.id);
    await google.removeBooking(db, booking);
    res.json({ ok: true, status });
  });

  app.post('/api/admin/bookings/:id/accept', requireAdmin, async (req, res) => {
    const booking = activeBooking(req.params.id);
    if (!booking) return res.status(404).json({ error: 'Reserva não encontrada.' });
    if (booking.status === 'pending') {
      db.prepare("UPDATE bookings SET status = 'confirmed' WHERE id = ?").run(booking.id);
      await google.updateBooking(db, getSettings(db), { ...booking, status: 'confirmed' });
    }
    res.json({ ok: true, status: 'confirmed' });
  });

  app.get('/api/admin/settings', requireAdmin, (req, res) => res.json({ settings: getSettings(db) }));

  app.put('/api/admin/settings', requireAdmin, (req, res) => {
    const input = req.body?.settings || {};
    const current = getSettings(db);
    const str = (v, max, fallback) => (typeof v === 'string' ? v.trim().slice(0, max) : fallback);
    const int = (v, min, max, fallback) => (Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : fallback);
    const time = (v) => (typeof v === 'string' && (v === '' || toMinutes(v) != null) ? v : '');
    const weekly = {};
    for (let d = 0; d < 7; d++) {
      const day = input.weekly?.[d] || current.weekly[d];
      weekly[d] = { open: !!day.open, start: time(day.start), end: time(day.end), breakStart: time(day.breakStart), breakEnd: time(day.breakEnd) };
    }
    const next = {
      businessName: str(input.businessName, 80, current.businessName) || current.businessName,
      description: str(input.description, 300, current.description),
      address: str(input.address, 150, current.address),
      phone: str(input.phone, 30, current.phone),
      slotMinutes: int(input.slotMinutes, 5, 480, current.slotMinutes),
      daysAhead: int(input.daysAhead, 1, 180, current.daysAhead),
      minNoticeMinutes: int(input.minNoticeMinutes, 0, 10080, current.minNoticeMinutes),
      requireApproval: typeof input.requireApproval === 'boolean' ? input.requireApproval : current.requireApproval,
      weekly,
    };
    setKv(db, 'settings', next);
    res.json({ settings: next });
  });

  app.get('/api/admin/blocked', requireAdmin, (req, res) => {
    res.json({ blocked: db.prepare('SELECT date, reason FROM blocked_days WHERE date >= ? ORDER BY date').all(nowLocal().date) });
  });

  app.post('/api/admin/blocked', requireAdmin, (req, res) => {
    const { date } = req.body || {};
    if (!isValidDate(date)) return res.status(400).json({ error: 'Data inválida.' });
    const reason = String(req.body?.reason || '').trim().slice(0, 100);
    db.prepare('INSERT INTO blocked_days (date, reason) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET reason = excluded.reason').run(date, reason);
    res.json({ ok: true });
  });

  app.delete('/api/admin/blocked/:date', requireAdmin, (req, res) => {
    db.prepare('DELETE FROM blocked_days WHERE date = ?').run(req.params.date);
    res.json({ ok: true });
  });

  // ---------- Google Agenda ----------

  app.get('/api/admin/google/status', requireAdmin, (req, res) => res.json(google.status(db)));

  app.get('/api/admin/google/connect', requireAdmin, (req, res) => {
    if (!google.status(db).configured) return res.redirect('/admin?google=nao-configurado');
    res.redirect(google.authUrl(db, redirectUri(req)));
  });

  app.get('/api/admin/google/callback', requireAdmin, async (req, res) => {
    if (req.query.error) return res.redirect('/admin?google=cancelado');
    try {
      await google.handleCallback(db, { code: String(req.query.code || ''), state: String(req.query.state || ''), redirectUri: redirectUri(req) });
      res.redirect('/admin?google=conectado');
    } catch (err) {
      console.error(err.message);
      res.redirect('/admin?google=erro');
    }
  });

  app.post('/api/admin/google/disconnect', requireAdmin, (req, res) => {
    google.disconnect(db);
    res.json({ ok: true });
  });

  /** Reenvia ao Google as reservas futuras que ainda não estão na agenda. */
  app.post('/api/admin/google/sync', requireAdmin, async (req, res) => {
    const settings = getSettings(db);
    const pending = db.prepare("SELECT * FROM bookings WHERE status IN ('pending', 'confirmed') AND google_event_id IS NULL AND date >= ?").all(nowLocal().date);
    let ok = 0;
    for (const b of pending) if (await google.syncBooking(db, settings, b)) ok++;
    res.json({ synced: ok, pending: pending.length - ok });
  });

  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ error: 'Erro interno. Tente novamente.' });
  });

  return app;
}

module.exports = { createApp };
