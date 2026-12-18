const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { getSettings, getKv, setKv, getSessionSecret, nextId, nowText, isDuplicate } = require('./db');
const { slotsForDate, isValidDate, addDays, nowLocal, toMinutes } = require('./slots');
const google = require('./google');
const mail = require('./mail');
const password = require('./password');
const { mountClientRoutes } = require('./clients');
const { createHolidays } = require('./holidays');

const COOKIES = { owner: 'agenda_admin', dev: 'agenda_dev' };
const SESSION_DAYS = 30;
const MAX_FAILS = 10; // tentativas erradas de senha por IP a cada 15 minutos

const ACTIVE = ['pending', 'confirmed'];
/** Campos internos que não vão para as respostas. */
const HIDE = { projection: { _id: 0, slot: 0 } };

async function createApp({ db, publicUrl, fetchHolidays }) {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '50kb' }));

  const secret = await getSessionSecret(db);
  const bookings = db.collection('bookings');
  const blockedDays = db.collection('blocked_days');
  const sign = (value) => crypto.createHmac('sha256', secret).update(value).digest('base64url');

  // ---------- Sessões (cookie assinado; trocar a senha derruba sessões antigas) ----------

  async function isLoggedIn(req, who) {
    const name = COOKIES[who];
    const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${name}=`));
    if (!raw) return false;
    const [exp, ver, sig] = raw.slice(name.length + 1).split('.');
    if (!exp || !ver || !sig || Number(exp) < Date.now() || Number(ver) !== (await password.version(db, who))) return false;
    const expected = sign(`${who}.${exp}.${ver}`);
    return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  }

  async function setSession(req, res, who) {
    const exp = Date.now() + SESSION_DAYS * 864e5;
    const ver = await password.version(db, who);
    const value = `${exp}.${ver}.${sign(`${who}.${exp}.${ver}`)}`;
    const secure = req.secure ? '; Secure' : '';
    res.append('Set-Cookie', `${COOKIES[who]}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  }

  function clearSession(res, who) {
    res.append('Set-Cookie', `${COOKIES[who]}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  }

  // A página do painel só abre para o dono logado. Qualquer outra pessoa
  // (cliente ou visitante) volta para o site, na tela de Entrar.
  app.get(['/admin', '/admin.html', '/admin.js'], async (req, res, next) => {
    if (await isLoggedIn(req, 'owner')) return next();
    // Instalação antiga, em que o dono ainda não tem e-mail de login: mantém a tela de senha do /admin.
    if ((await password.exists(db, 'owner')) && !(await getKv(db, 'ownerLogin'))) return next();
    res.redirect(302, '/#conta');
  });
  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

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
  async function requireAdmin(req, res, next) {
    if (!(await isLoggedIn(req, 'owner'))) return res.status(401).json({ error: 'Faça login no painel.' });
    if (await password.isTemporary(db, 'owner')) return res.status(403).json({ error: 'Troque a senha provisória para continuar.', mustChange: true });
    next();
  }

  async function requireDev(req, res, next) {
    if (!(await isLoggedIn(req, 'dev'))) return res.status(401).json({ error: 'Faça login na área do desenvolvedor.' });
    next();
  }

  function checkNewPassword(next) {
    if (next.length < password.MIN_LENGTH) return `A senha precisa ter pelo menos ${password.MIN_LENGTH} caracteres.`;
    return null;
  }

  const redirectUri = (req) => `${baseUrl(req)}/api/admin/google/callback`;

  const bookedTimes = async (date) => (await bookings.find({ date, status: { $in: ACTIVE } }, { projection: { time: 1 } }).toArray()).map((r) => r.time);
  const isBlocked = async (date) => !!(await blockedDays.findOne({ _id: date }));

  // Feriados nacionais (BrasilAPI). Com "Fechar nos feriados" ligado, o dia some da
  // agenda, a não ser que o dono tenha aberto aquele feriado no painel.
  const holidays = createHolidays(db, fetchHolidays);
  const openHolidays = async () => new Set((await getKv(db, 'openHolidays')) || []);
  /** Map data -> { name, closed } dos feriados entre duas datas. */
  async function holidayInfo(from, to, settings) {
    const [map, open] = await Promise.all([holidays.between(from, to), openHolidays()]);
    const out = new Map();
    for (const [date, name] of map) out.set(date, { name, closed: settings.closeOnHolidays !== false && !open.has(date) });
    return out;
  }

  async function slotsFor(date, settings) {
    settings ||= await getSettings(db);
    const [booked, blocked, hol] = await Promise.all([bookedTimes(date), isBlocked(date), holidayInfo(date, date, settings)]);
    return slotsForDate({ settings, dateStr: date, bookedTimes: booked, blocked: blocked || !!hol.get(date)?.closed });
  }

  const baseUrl = (req) => publicUrl || `${req.protocol}://${req.get('host')}`;
  // ---------- Dono: primeiro acesso e login pela mesma tela dos clientes ----------
  // O dono entra pelo "Entrar" do próprio site, com o e-mail dele. No primeiro
  // acesso (quando ainda não existe senha do dono) o site mostra a tela
  // "Primeiro acesso do dono" para ele criar e-mail e senha. Só o primeiro
  // cadastro é aceito; depois disso a tela some.
  const cleanEmail = (raw) => {
    const email = String(raw || '').trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 120 ? email : null;
  };
  const ownerLogin = () => getKv(db, 'ownerLogin');

  app.get('/api/owner/status', async (req, res) => {
    res.json({ needsSetup: !(await password.exists(db, 'owner')) });
  });

  app.post('/api/owner/setup', async (req, res) => {
    if (await password.exists(db, 'owner')) return res.status(409).json({ error: 'O acesso do dono já foi criado. Use o Entrar.' });
    if (!String(req.body?.businessName || '').trim()) return res.status(400).json({ error: 'Informe o nome do estabelecimento.' });
    const email = cleanEmail(req.body?.email);
    if (!email) return res.status(400).json({ error: 'E-mail inválido.' });
    const next = String(req.body?.password || '');
    const problem = checkNewPassword(next);
    if (problem) return res.status(400).json({ error: problem });
    if (await db.collection('clients').findOne({ email })) return res.status(409).json({ error: 'Esse e-mail já é de um cliente. Use outro e-mail.' });
    // Grava de forma atômica: se duas pessoas tentarem ao mesmo tempo, só a primeira fica.
    const claimed = await db.collection('kv').updateOne({ _id: 'ownerClaim' }, { $setOnInsert: { value: email } }, { upsert: true });
    if (!claimed.upsertedCount && (await getKv(db, 'ownerClaim')) !== email) return res.status(409).json({ error: 'O acesso do dono já foi criado. Use o Entrar.' });
    await setKv(db, 'ownerLogin', email);
    await password.set(db, 'owner', next);
    // Dados do estabelecimento preenchidos no mesmo cadastro.
    const text = (v, max) => String(v ?? '').trim().slice(0, max);
    const current = await getSettings(db);
    await setKv(db, 'settings', {
      ...current,
      businessName: text(req.body?.businessName, 80) || current.businessName,
      address: text(req.body?.address, 150) || current.address,
      phone: text(req.body?.phone, 30) || current.phone,
    });
    await setSession(req, res, 'owner');
    res.status(201).json({ ok: true, redirect: '/admin' });
  });

  // Login único: se for o e-mail e a senha do dono, entra no painel. Senão, segue como login de cliente.
  app.post('/api/client/login', async (req, res, next) => {
    const login = cleanEmail(req.body?.login);
    const owner = login && (await ownerLogin());
    if (!owner || login !== owner) return next();
    if (tooManyFails(req)) return res.status(429).json({ error: TOO_MANY });
    if (!(await password.verify(db, 'owner', req.body?.password || ''))) return next();
    await setSession(req, res, 'owner');
    res.json({ owner: true, redirect: '/admin' });
  });

  app.post('/api/client/register', async (req, res, next) => {
    const email = cleanEmail(req.body?.email);
    if (email && email === (await ownerLogin())) return res.status(409).json({ error: 'Esse e-mail é do dono do estabelecimento. Use o Entrar.' });
    next();
  });

  const { currentClient } = mountClientRoutes(app, { db, sign, tooManyFails, registerFail, TOO_MANY, requireAdmin, baseUrl });

  // ---------- Público ----------

  app.get('/api/info', async (req, res) => {
    const s = await getSettings(db);
    res.json({ businessName: s.businessName, description: s.description, address: s.address, phone: s.phone, slotMinutes: s.slotMinutes });
  });

  /** Próximos dias com quantidade de horários livres (para a aba Horários). */
  app.get('/api/days', async (req, res) => {
    const settings = await getSettings(db);
    const today = nowLocal().date;
    const dates = [];
    for (let i = 0; i <= Number(settings.daysAhead); i++) dates.push(addDays(today, i));
    // Duas consultas para o período todo, em vez de duas por dia.
    const last = dates.at(-1);
    const [active, blocked, hol] = await Promise.all([
      bookings.find({ date: { $gte: today, $lte: last }, status: { $in: ACTIVE } }, { projection: { date: 1, time: 1 } }).toArray(),
      blockedDays.find({ _id: { $gte: today, $lte: last } }).toArray(),
      holidayInfo(today, last, settings),
    ]);
    const blockedSet = new Set(blocked.map((b) => b._id));
    const days = dates.map((date) => {
      const bookedTimes = active.filter((b) => b.date === date).map((b) => b.time);
      const h = hol.get(date);
      const free = slotsForDate({ settings, dateStr: date, bookedTimes, blocked: blockedSet.has(date) || !!h?.closed }).filter((s) => s.available).length;
      return h ? { date, free, holiday: h.name } : { date, free };
    });
    res.json({ days });
  });

  app.get('/api/slots', async (req, res) => {
    const { date } = req.query;
    if (!isValidDate(date)) return res.status(400).json({ error: 'Data inválida.' });
    const settings = await getSettings(db);
    const h = (await holidayInfo(date, date, settings)).get(date);
    res.json({ date, slots: await slotsFor(date, settings), ...(h ? { holiday: h.name } : {}) });
  });

  app.post('/api/bookings', async (req, res) => {
    const { date, time } = req.body || {};
    // É preciso ter conta: nome e telefone vêm da conta do cliente.
    const client = await currentClient(req);
    if (!client) return res.status(401).json({ error: 'Entre ou crie sua conta para reservar.', needLogin: true });
    if (client.temporary) return res.status(403).json({ error: 'Crie uma nova senha na aba Minha conta antes de reservar.', mustChange: true });
    const { name, phone } = client;
    const notes = String(req.body?.notes || '').trim().slice(0, 300);
    if (!isValidDate(date)) return res.status(400).json({ error: 'Data inválida.' });

    const settings = await getSettings(db);
    const slot = (await slotsFor(date, settings)).find((s) => s.time === time);
    if (!slot || !slot.available) return res.status(409).json({ error: 'Esse horário não está mais disponível. Escolha outro.' });

    const booking = {
      id: await nextId(db, 'bookings'),
      date, time, name, phone, notes,
      status: settings.requireApproval ? 'pending' : 'confirmed',
      google_event_id: null,
      created_at: nowText(),
      client_id: client.id,
    };
    try {
      // `slot` tem índice único: duas pessoas não conseguem pegar o mesmo horário.
      await bookings.insertOne({ ...booking, slot: `${date} ${time}` });
    } catch (err) {
      if (isDuplicate(err)) return res.status(409).json({ error: 'Esse horário acabou de ser reservado. Escolha outro.' });
      throw err;
    }
    await google.syncBooking(db, settings, booking);
    res.status(201).json({ booking: { id: booking.id, date, time, name, status: booking.status } });
  });

  // ---------- Painel do dono ----------

  app.post('/api/admin/login', async (req, res) => {
    if (tooManyFails(req)) return res.status(429).json({ error: TOO_MANY });
    if (!(await password.exists(db, 'owner'))) return res.status(401).json({ error: 'O painel ainda não tem senha. Abra a página inicial do site para criar o acesso do dono.' });
    if (!(await password.verify(db, 'owner', req.body?.password || ''))) {
      registerFail(req);
      return res.status(401).json({ error: 'Senha incorreta.' });
    }
    await setSession(req, res, 'owner');
    res.json({ ok: true, mustChange: await password.isTemporary(db, 'owner') });
  });

  app.post('/api/admin/logout', (req, res) => {
    clearSession(res, 'owner');
    res.json({ ok: true });
  });

  app.get('/api/admin/me', async (req, res) => {
    const loggedIn = await isLoggedIn(req, 'owner');
    res.json({ loggedIn, mustChange: loggedIn && (await password.isTemporary(db, 'owner')), needsSetup: !(await password.exists(db, 'owner')) });
  });

  /** Troca de senha do dono: obrigatória no primeiro acesso, e disponível a qualquer momento. */
  app.post('/api/admin/password', async (req, res) => {
    if (!(await isLoggedIn(req, 'owner'))) return res.status(401).json({ error: 'Faça login no painel.' });
    const current = String(req.body?.currentPassword || '');
    const next = String(req.body?.newPassword || '');
    if (!(await password.verify(db, 'owner', current))) return res.status(400).json({ error: 'Senha atual incorreta.' });
    const problem = checkNewPassword(next);
    if (problem) return res.status(400).json({ error: problem });
    if (next === current) return res.status(400).json({ error: 'Escolha uma senha diferente da atual.' });
    await password.set(db, 'owner', next);
    await setSession(req, res, 'owner'); // sessões antigas (outros aparelhos) deixam de valer
    res.json({ ok: true });
  });

  // ---------- Área do desenvolvedor (/dev) ----------

  app.get('/api/dev/me', async (req, res) => {
    res.json({
      setupDone: await password.exists(db, 'dev'),
      loggedIn: await isLoggedIn(req, 'dev'),
    });
  });

  /** Primeiro acesso: cria a senha do desenvolvedor usando o código do log do servidor. */
  app.post('/api/dev/setup', async (req, res) => {
    if (await password.exists(db, 'dev')) return res.status(409).json({ error: 'A área do desenvolvedor já foi configurada.' });
    if (tooManyFails(req)) return res.status(429).json({ error: TOO_MANY });
    if (!(await password.checkSetupCode(db, req.body?.code || ''))) {
      registerFail(req);
      return res.status(400).json({ error: 'Código de instalação incorreto. Veja o log do servidor.' });
    }
    const next = String(req.body?.password || '');
    const problem = checkNewPassword(next);
    if (problem) return res.status(400).json({ error: problem });
    await password.set(db, 'dev', next);
    await password.consumeSetupCode(db);
    await setSession(req, res, 'dev');
    res.json({ ok: true });
  });

  app.post('/api/dev/login', async (req, res) => {
    if (tooManyFails(req)) return res.status(429).json({ error: TOO_MANY });
    if (!(await password.verify(db, 'dev', req.body?.password || ''))) {
      registerFail(req);
      return res.status(401).json({ error: 'Senha incorreta.' });
    }
    await setSession(req, res, 'dev');
    res.json({ ok: true });
  });

  app.post('/api/dev/logout', (req, res) => {
    clearSession(res, 'dev');
    res.json({ ok: true });
  });

  app.get('/api/dev/status', requireDev, async (req, res) => {
    res.json({
      ownerHasPassword: await password.exists(db, 'owner'),
      ownerTemporary: await password.isTemporary(db, 'owner'),
      ownerLogin: await ownerLogin(),
      businessName: (await getSettings(db)).businessName,
    });
  });

  /** Gera uma senha provisória para o dono (mostrada uma vez só). Derruba as sessões dele. */
  app.post('/api/dev/owner-password', requireDev, async (req, res) => {
    const temp = password.generateTemporary();
    await password.set(db, 'owner', temp, { temporary: true });
    res.json({ password: temp });
  });

  // E-mail usado para mandar links de recuperação de senha aos clientes.
  app.get('/api/dev/email', requireDev, async (req, res) => res.json(await mail.publicConfig(db)));

  app.put('/api/dev/email', requireDev, async (req, res) => {
    try {
      await mail.saveConfig(db, req.body || {});
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    res.json(await mail.publicConfig(db));
  });

  app.delete('/api/dev/email', requireDev, async (req, res) => {
    await mail.clearConfig(db);
    res.json(await mail.publicConfig(db));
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

  app.post('/api/dev/password', requireDev, async (req, res) => {
    const current = String(req.body?.currentPassword || '');
    const next = String(req.body?.newPassword || '');
    if (!(await password.verify(db, 'dev', current))) return res.status(400).json({ error: 'Senha atual incorreta.' });
    const problem = checkNewPassword(next);
    if (problem) return res.status(400).json({ error: problem });
    await password.set(db, 'dev', next);
    await setSession(req, res, 'dev');
    res.json({ ok: true });
  });

  app.get('/api/admin/bookings', requireAdmin, async (req, res) => {
    const from = isValidDate(req.query.from) ? req.query.from : nowLocal().date;
    const rows = await bookings.find({ status: { $in: ACTIVE }, date: { $gte: from } }, HIDE).sort({ date: 1, time: 1 }).toArray();
    res.json({
      bookings: rows.map(({ id, date, time, name, phone, notes, status, created_at, google_event_id }) => (
        { id, date, time, name, phone, notes, status, created_at, synced: !!google_event_id })),
    });
  });

  const activeBooking = (id) => bookings.findOne({ id: Number(id), status: { $in: ACTIVE } }, HIDE);

  /** Cancela (confirmada) ou recusa (pendente): o horário volta a ficar livre. */
  app.delete('/api/admin/bookings/:id', requireAdmin, async (req, res) => {
    const booking = await activeBooking(req.params.id);
    if (!booking) return res.status(404).json({ error: 'Reserva não encontrada.' });
    const status = booking.status === 'pending' ? 'rejected' : 'cancelled';
    await bookings.updateOne({ id: booking.id }, { $set: { status }, $unset: { slot: '' } });
    await google.removeBooking(db, booking);
    res.json({ ok: true, status });
  });

  app.post('/api/admin/bookings/:id/accept', requireAdmin, async (req, res) => {
    const booking = await activeBooking(req.params.id);
    if (!booking) return res.status(404).json({ error: 'Reserva não encontrada.' });
    if (booking.status === 'pending') {
      await bookings.updateOne({ id: booking.id }, { $set: { status: 'confirmed' } });
      await google.updateBooking(db, await getSettings(db), { ...booking, status: 'confirmed' });
    }
    res.json({ ok: true, status: 'confirmed' });
  });

  app.get('/api/admin/settings', requireAdmin, async (req, res) => res.json({ settings: await getSettings(db) }));

  app.put('/api/admin/settings', requireAdmin, async (req, res) => {
    const input = req.body?.settings || {};
    const current = await getSettings(db);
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
      closeOnHolidays: typeof input.closeOnHolidays === 'boolean' ? input.closeOnHolidays : current.closeOnHolidays,
      weekly,
    };
    await setKv(db, 'settings', next);
    res.json({ settings: next });
  });

  app.get('/api/admin/blocked', requireAdmin, async (req, res) => {
    const rows = await blockedDays.find({ _id: { $gte: nowLocal().date } }).sort({ _id: 1 }).toArray();
    res.json({ blocked: rows.map((b) => ({ date: b._id, reason: b.reason })) });
  });

  app.post('/api/admin/blocked', requireAdmin, async (req, res) => {
    const { date } = req.body || {};
    if (!isValidDate(date)) return res.status(400).json({ error: 'Data inválida.' });
    const reason = String(req.body?.reason || '').trim().slice(0, 100);
    await blockedDays.updateOne({ _id: date }, { $set: { reason } }, { upsert: true });
    res.json({ ok: true });
  });

  /** Feriados nacionais dos próximos 12 meses, com o que está fechado. */
  app.get('/api/admin/holidays', requireAdmin, async (req, res) => {
    const settings = await getSettings(db);
    const today = nowLocal().date;
    const info = await holidayInfo(today, addDays(today, 365), settings);
    res.json({
      closeOnHolidays: settings.closeOnHolidays !== false,
      holidays: [...info].sort(([a], [b]) => a.localeCompare(b)).map(([date, h]) => ({ date, name: h.name, closed: h.closed })),
    });
  });

  /** Abrir (ou fechar de novo) um feriado específico. */
  app.put('/api/admin/holidays/:date', requireAdmin, async (req, res) => {
    const date = String(req.params.date);
    if (!isValidDate(date)) return res.status(400).json({ error: 'Data inválida.' });
    const open = await openHolidays();
    if (req.body?.open) open.add(date); else open.delete(date);
    const today = nowLocal().date;
    await setKv(db, 'openHolidays', [...open].filter((d) => d >= today).sort());
    res.json({ ok: true });
  });

  app.delete('/api/admin/blocked/:date', requireAdmin, async (req, res) => {
    await blockedDays.deleteOne({ _id: String(req.params.date) });
    res.json({ ok: true });
  });

  // ---------- Google Agenda ----------

  app.get('/api/admin/google/status', requireAdmin, async (req, res) => res.json(await google.status(db)));

  app.get('/api/admin/google/connect', requireAdmin, async (req, res) => {
    if (!(await google.status(db)).configured) return res.redirect('/admin?google=nao-configurado');
    res.redirect(await google.authUrl(db, redirectUri(req)));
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

  app.post('/api/admin/google/disconnect', requireAdmin, async (req, res) => {
    await google.disconnect(db);
    res.json({ ok: true });
  });

  /** Reenvia ao Google as reservas futuras que ainda não estão na agenda. */
  app.post('/api/admin/google/sync', requireAdmin, async (req, res) => {
    const settings = await getSettings(db);
    const pending = await bookings.find({ status: { $in: ACTIVE }, google_event_id: null, date: { $gte: nowLocal().date } }, HIDE).toArray();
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
