const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb, closeDb, setKv, getSettings } = require('../src/db');
const { createApp } = require('../src/app');
const password = require('../src/password');

// Os testes precisam de um MongoDB (local ou MONGODB_TEST_URI). Cada teste usa um banco novo, apagado no fim.
const TEST_URI = process.env.MONGODB_TEST_URI || 'mongodb://127.0.0.1:27017';

// Feriados de mentira nos testes (sem internet). Cada teste pode trocar a lista.
let fakeHolidays = [];

async function start() {
  fakeHolidays = [];
  const db = await openDb(TEST_URI, `agenda_test_${crypto.randomBytes(6).toString('hex')}`);
  // Abre todos os dias, o dia inteiro, para os testes não dependerem do relógio.
  const s = await getSettings(db);
  const weekly = {};
  for (let d = 0; d < 7; d++) weekly[d] = { open: true, start: '00:00', end: '23:59', breakStart: '', breakEnd: '' };
  await setKv(db, 'settings', { ...s, weekly, minNoticeMinutes: 0, slotMinutes: 30, requireApproval: false });
  const app = await createApp({ db, fetchHolidays: async () => fakeHolidays });
  const server = await new Promise((resolve) => { const srv = app.listen(0, () => resolve(srv)); });
  // Fechar o servidor também apaga o banco do teste e fecha a conexão.
  const closeServer = server.close.bind(server);
  server.close = async () => {
    closeServer();
    server.closeAllConnections();
    await db.dropDatabase();
    await closeDb(db);
  };
  const base = `http://127.0.0.1:${server.address().port}`;
  // Cada "cliente" guarda o próprio cookie, como um aparelho diferente.
  const newClient = () => {
    const jar = new Map();
    return async (method, path, body) => {
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const res = await fetch(base + path, {
        method,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      for (const c of res.headers.getSetCookie()) {
        const [k, v] = c.split(';')[0].split('=');
        if (v) jar.set(k, v); else jar.delete(k);
      }
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
  };
  return { db, server, call: newClient(), newClient };
}

const OWNER = 'dono@loja.com';

/** Dono faz o primeiro acesso no site com 'minhasenha'. */
async function login(db, call) {
  await call('POST', '/api/owner/setup', { businessName: 'Loja', email: OWNER, password: 'minhasenha' });
}

/** Dono entra pelo "Entrar" do site. */
const ownerLogin = (call, pw) => call('POST', '/api/client/login', { login: OWNER, password: pw });

/** Dono cria o acesso, desenvolvedor configura o /dev (no mesmo navegador) e gera uma provisória para o dono. */
async function devSetup(db, call) {
  await login(db, call);
  await call('POST', '/api/dev/setup', { password: 'senhadev' });
  return (await call('POST', '/api/dev/owner-password')).body.password;
}

async function firstFreeSlot(call) {
  const { body: { days } } = await call('GET', '/api/days');
  const day = days.find((d) => d.free > 0);
  const { body: { slots } } = await call('GET', `/api/slots?date=${day.date}`);
  // Pega um horário do fim do dia para não "vencer" durante o teste.
  return { date: day.date, time: slots.filter((s) => s.available).at(-1).time };
}

/** Cria uma conta de cliente (e já fica logado nesse "aparelho"). */
let seq = 0;
async function registerClient(call, name = 'Ana') {
  seq++;
  const phone = `1199999${String(seq).padStart(4, '0')}`;
  const r = await call('POST', '/api/client/register', { name, phone, email: `cliente${seq}@exemplo.com`, password: 'senha123' });
  return { ...r.body.client, phone, email: `cliente${seq}@exemplo.com` };
}

test('cliente reserva e o horário deixa de aparecer livre', async (t) => {
  const { server, call, newClient } = await start();
  t.after(() => server.close());
  const { date, time } = await firstFreeSlot(call);
  await registerClient(call, 'Ana');

  const ok = await call('POST', '/api/bookings', { date, time });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.booking.status, 'confirmed');
  assert.equal(ok.body.booking.name, 'Ana');

  const bia = newClient();
  await registerClient(bia, 'Bia');
  const again = await bia('POST', '/api/bookings', { date, time });
  assert.equal(again.status, 409);

  const { body } = await call('GET', `/api/slots?date=${date}`);
  assert.equal(body.slots.find((s) => s.time === time).available, false);
});

test('duas pessoas no mesmo horário ao mesmo tempo: só uma consegue, e o horário volta se cancelar', async (t) => {
  const { server, call, newClient } = await start();
  t.after(() => server.close());
  const { date, time } = await firstFreeSlot(call);
  await registerClient(call, 'Ana');
  const bia = newClient();
  await registerClient(bia, 'Bia');

  const results = await Promise.all([call, bia].map((c) => c('POST', '/api/bookings', { date, time })));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);

  const winner = results[0].status === 201 ? call : bia;
  const loser = winner === call ? bia : call;
  const { body: { bookings } } = await winner('GET', '/api/client/bookings');
  assert.equal((await winner('DELETE', `/api/client/bookings/${bookings[0].id}`)).status, 200);
  assert.equal((await loser('POST', '/api/bookings', { date, time })).status, 201);
});

test('é preciso ter conta para reservar', async (t) => {
  const { server, call } = await start();
  t.after(() => server.close());
  const { date, time } = await firstFreeSlot(call);
  const res = await call('POST', '/api/bookings', { date, time, name: 'Sem Conta', phone: '11977770000' });
  assert.equal(res.status, 401);
  assert.equal(res.body.needLogin, true);
});

test('painel exige login', async (t) => {
  const { db, server, call } = await start();
  t.after(() => server.close());
  assert.equal((await call('GET', '/api/admin/bookings')).status, 401);
  await login(db, call);
  await call('POST', '/api/admin/logout');
  assert.equal((await ownerLogin(call, 'errada')).status, 401);
  assert.equal((await call('GET', '/api/admin/bookings')).status, 401);
  await ownerLogin(call, 'minhasenha');
  assert.equal((await call('GET', '/api/admin/bookings')).status, 200);
});

test('senha provisória: dono que esqueceu a senha é obrigado a trocar', async (t) => {
  const { db, server, call, newClient } = await start();
  t.after(() => server.close());
  const owner = newClient();
  const temp = await devSetup(db, call);
  assert.match(temp, /^[a-z2-9]{5}-[a-z2-9]{5}$/);
  // A senha antiga deixou de valer.
  assert.equal((await ownerLogin(owner, 'minhasenha')).status, 401);
  const first = await ownerLogin(owner, temp);
  assert.equal(first.body.owner, true);
  assert.equal(first.body.mustChange, true);
  // Antes de trocar, o painel fica bloqueado.
  const blocked = await owner('GET', '/api/admin/bookings');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.mustChange, true);

  // Regras da nova senha.
  assert.equal((await owner('POST', '/api/admin/password', { currentPassword: temp, newPassword: '123' })).status, 400);
  assert.equal((await owner('POST', '/api/admin/password', { currentPassword: 'errada', newPassword: 'novasenha' })).status, 400);
  assert.equal((await owner('POST', '/api/admin/password', { currentPassword: temp, newPassword: temp })).status, 400);

  assert.equal((await owner('POST', '/api/admin/password', { currentPassword: temp, newPassword: 'novasenha' })).status, 200);
  assert.equal((await owner('GET', '/api/admin/bookings')).status, 200);
  assert.equal((await owner('GET', '/api/admin/me')).body.mustChange, false);

  // A provisória não vale mais; a nova vale.
  assert.equal((await ownerLogin(owner, temp)).status, 401);
  const again = await ownerLogin(owner, 'novasenha');
  assert.equal(again.status, 200);
  assert.equal(again.body.mustChange, false);

  // Nova provisória: derruba a sessão do dono e exige troca de novo.
  const temp2 = (await call('POST', '/api/dev/owner-password')).body.password;
  assert.equal((await owner('GET', '/api/admin/bookings')).status, 401);
  assert.equal((await ownerLogin(owner, temp2)).body.mustChange, true);
});

test('área do desenvolvedor: só quem está logado como dono cria a senha, sem código', async (t) => {
  const { db, server, call, newClient } = await start();
  t.after(() => server.close());
  assert.deepEqual((await call('GET', '/api/dev/me')).body, { setupDone: false, loggedIn: false, ownerLoggedIn: false });
  assert.equal((await call('POST', '/api/dev/owner-password')).status, 401);
  // Visitante não cria.
  assert.equal((await call('POST', '/api/dev/setup', { password: 'senhadev' })).status, 403);
  await login(db, call);
  assert.equal((await call('POST', '/api/dev/setup', { password: '123' })).status, 400);
  assert.equal((await call('POST', '/api/dev/setup', { password: 'senhadev' })).status, 200);
  // Só uma vez.
  assert.equal((await call('POST', '/api/dev/setup', { password: 'invasor' })).status, 409);
  const other = newClient();
  assert.equal((await other('POST', '/api/dev/login', { password: 'errada' })).status, 401);
  assert.equal((await other('POST', '/api/dev/login', { password: 'senhadev' })).status, 200);
  assert.equal((await other('GET', '/api/dev/status')).body.ownerLogin, OWNER);
  // Sessão do desenvolvedor não abre o painel do dono.
  assert.equal((await other('GET', '/api/admin/bookings')).status, 401);
});

test('bloqueia depois de muitas senhas erradas', async (t) => {
  const { server, call } = await start();
  t.after(() => server.close());
  for (let i = 0; i < 10; i++) await call('POST', '/api/client/login', { login: 'x@x.com', password: 'errada' });
  assert.equal((await call('POST', '/api/dev/login', { password: 'x' })).status, 429);
});

test('trocar a senha derruba o login em outros aparelhos', async (t) => {
  const { db, server, call, newClient } = await start();
  t.after(() => server.close());
  await login(db, call);
  const other = newClient();
  assert.equal((await ownerLogin(other, 'minhasenha')).status, 200);
  assert.equal((await other('GET', '/api/admin/bookings')).status, 200);
  await call('POST', '/api/admin/password', { currentPassword: 'minhasenha', newPassword: 'outrasenha' });
  assert.equal((await other('GET', '/api/admin/bookings')).status, 401);
  assert.equal((await call('GET', '/api/admin/bookings')).status, 200);
});

test('aprovação manual: reserva fica pendente, dono aceita ou recusa', async (t) => {
  const { db, server, call, newClient } = await start();
  t.after(() => server.close());
  await login(db, call);
  const { body: { settings } } = await call('GET', '/api/admin/settings');
  await call('PUT', '/api/admin/settings', { settings: { ...settings, requireApproval: true } });

  const { date, time } = await firstFreeSlot(call);
  const cli = newClient();
  await registerClient(cli, 'Ana');
  const created = await cli('POST', '/api/bookings', { date, time });
  assert.equal(created.body.booking.status, 'pending');

  // Pendente já segura o horário.
  const { body } = await call('GET', `/api/slots?date=${date}`);
  assert.equal(body.slots.find((s) => s.time === time).available, false);

  const id = created.body.booking.id;
  assert.equal((await call('POST', `/api/admin/bookings/${id}/accept`)).body.status, 'confirmed');
  const list = await call('GET', '/api/admin/bookings');
  assert.equal(list.body.bookings.find((b) => b.id === id).status, 'confirmed');

  // Cancelar libera o horário de novo.
  await call('DELETE', `/api/admin/bookings/${id}`);
  const after = await call('GET', `/api/slots?date=${date}`);
  assert.equal(after.body.slots.find((s) => s.time === time).available, true);
});

test('dia fechado some da agenda', async (t) => {
  const { db, server, call } = await start();
  t.after(() => server.close());
  await login(db, call);
  const { date } = await firstFreeSlot(call);
  await call('POST', '/api/admin/blocked', { date, reason: 'Feriado' });
  const { body } = await call('GET', `/api/slots?date=${date}`);
  assert.deepEqual(body.slots, []);
});

test('Google Agenda: mostra como não configurado sem credenciais', async (t) => {
  const { db, server, call } = await start();
  t.after(() => server.close());
  await login(db, call);
  const { body } = await call('GET', '/api/admin/google/status');
  assert.equal(body.configured, false);
  assert.equal(body.connected, false);
});

test('conta do cliente: cadastro, reserva vinculada, minhas reservas e cancelar', async (t) => {
  const { server, call, newClient } = await start();
  t.after(() => server.close());
  assert.equal((await call('POST', '/api/client/register', { name: 'Ana', phone: '123', email: 'ana@exemplo.com', password: 'senha123' })).status, 400);
  assert.equal((await call('POST', '/api/client/register', { name: 'Ana', phone: '11999990000', email: 'sem-arroba', password: 'senha123' })).status, 400);
  const reg = await call('POST', '/api/client/register', { name: 'Ana', phone: '(11) 99999-0000', email: 'Ana@Exemplo.com', password: 'senha123' });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.client.phone, '11999990000');
  assert.equal(reg.body.client.email, 'ana@exemplo.com');
  assert.equal((await newClient()('POST', '/api/client/register', { name: 'Outra', phone: '11 99999-0000', email: 'outra@exemplo.com', password: 'senha123' })).status, 409);
  assert.equal((await newClient()('POST', '/api/client/register', { name: 'Outra', phone: '11 98888-0000', email: 'ana@exemplo.com', password: 'senha123' })).status, 409);

  // Logado, a reserva usa os dados da conta.
  const { date, time } = await firstFreeSlot(call);
  const booked = await call('POST', '/api/bookings', { date, time });
  assert.equal(booked.status, 201);
  assert.equal(booked.body.booking.name, 'Ana');

  const mine = await call('GET', '/api/client/bookings');
  assert.equal(mine.body.bookings.length, 1);
  assert.equal(mine.body.bookings[0].canCancel, true);

  // Outra pessoa não cancela a reserva da Ana.
  const other = newClient();
  await registerClient(other, 'Bia');
  assert.equal((await other('DELETE', `/api/client/bookings/${booked.body.booking.id}`)).status, 404);

  assert.equal((await call('DELETE', `/api/client/bookings/${booked.body.booking.id}`)).status, 200);
  const { body } = await call('GET', `/api/slots?date=${date}`);
  assert.equal(body.slots.find((s) => s.time === time).available, true);
  assert.equal((await call('GET', '/api/client/bookings')).body.bookings[0].status, 'cancelled');

  // Login com telefone em outro formato ou com e-mail.
  const again = newClient();
  assert.equal((await again('POST', '/api/client/login', { login: '11999990000', password: 'errada' })).status, 401);
  assert.equal((await again('POST', '/api/client/login', { login: '(11) 99999-0000', password: 'senha123' })).status, 200);
  assert.equal((await newClient()('POST', '/api/client/login', { login: 'ANA@exemplo.com', password: 'senha123' })).status, 200);
});

test('dono gera senha provisória para cliente que esqueceu', async (t) => {
  const { db, server, call, newClient } = await start();
  t.after(() => server.close());
  const cli = newClient();
  const ana = await registerClient(cli, 'Ana');
  await login(db, call);
  const list = await call('GET', '/api/admin/clients');
  assert.equal(list.body.clients[0].name, 'Ana');
  const { body: { password: temp } } = await call('POST', `/api/admin/clients/${ana.id}/temp-password`);

  // Sessão antiga cai; senha antiga não vale; provisória exige troca.
  assert.equal((await cli('GET', '/api/client/bookings')).status, 401);
  assert.equal((await cli('POST', '/api/client/login', { login: ana.phone, password: 'senha123' })).status, 401);
  const r = await cli('POST', '/api/client/login', { login: ana.phone, password: temp });
  assert.equal(r.body.client.mustChange, true);
  assert.equal((await cli('GET', '/api/client/bookings')).status, 403);
  assert.equal((await cli('POST', '/api/client/password', { currentPassword: temp, newPassword: 'novasenha' })).status, 200);
  assert.equal((await cli('GET', '/api/client/bookings')).status, 200);
});

test('esqueci minha senha: link por e-mail cria nova senha', async (t) => {
  const { db, server, call, newClient } = await start();
  t.after(() => server.close());
  const mail = require('../src/mail');
  const sent = [];
  mail.setTransportFactory(() => ({ sendMail: async (m) => { sent.push(m); } }));
  t.after(() => mail.setTransportFactory(null));

  const cli = newClient();
  const ana = await registerClient(cli, 'Ana');

  // Sem e-mail configurado no /dev, avisa para falar com o estabelecimento.
  assert.equal((await newClient()('POST', '/api/client/forgot', { email: ana.email })).status, 503);

  // Desenvolvedor configura o e-mail.
  await login(db, call);
  await call('POST', '/api/dev/setup', { password: 'senhadev' });
  assert.equal((await call('PUT', '/api/dev/email', { provider: 'gmail', user: 'loja@gmail.com', pass: 'abcd efgh ijkl mnop' })).status, 200);
  const cfg = await call('GET', '/api/dev/email');
  assert.equal(cfg.body.host, 'smtp.gmail.com');
  assert.equal(cfg.body.pass, undefined); // senha nunca volta para a tela

  // E-mail desconhecido: mesma resposta, nenhum envio.
  const anon = newClient();
  assert.equal((await anon('POST', '/api/client/forgot', { email: 'ninguem@exemplo.com' })).status, 200);
  assert.equal(sent.length, 0);

  assert.equal((await anon('POST', '/api/client/forgot', { email: ana.email })).status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, ana.email);
  const token = sent[0].text.match(/token=([\w-]+)/)[1];

  assert.equal((await anon('POST', '/api/client/reset', { token: 'falso', newPassword: 'novasenha' })).status, 400);
  const reset = await anon('POST', '/api/client/reset', { token, newPassword: 'novasenha' });
  assert.equal(reset.status, 200);
  // Já fica logado; link não vale de novo; sessão antiga caiu; senha nova funciona.
  assert.equal((await anon('GET', '/api/client/bookings')).status, 200);
  assert.equal((await anon('POST', '/api/client/reset', { token, newPassword: 'outrasenha' })).status, 400);
  assert.equal((await cli('GET', '/api/client/bookings')).status, 401);
  assert.equal((await newClient()('POST', '/api/client/login', { login: ana.email, password: 'novasenha' })).status, 200);
});

test('primeiro acesso do dono pelo site, sem código: só o primeiro cadastro vale', async (t) => {
  const { server, call, newClient } = await start();
  t.after(() => server.close());
  assert.equal((await call('GET', '/api/owner/status')).body.needsSetup, true);
  assert.equal((await call('GET', '/api/admin/me')).body.needsSetup, true);
  assert.equal((await call('POST', '/api/owner/setup', { email: 'dono@loja.com', password: 'donosenha' })).status, 400);
  assert.equal((await call('POST', '/api/owner/setup', { businessName: 'Loja', email: 'nao-e-email', password: 'donosenha' })).status, 400);
  assert.equal((await call('POST', '/api/owner/setup', { businessName: 'Loja', email: 'dono@loja.com', password: '123' })).status, 400);
  const r = await call('POST', '/api/owner/setup', { businessName: 'Barbearia do Zé', phone: '(11) 3333-4444', email: 'Dono@Loja.com', password: 'donosenha' });
  assert.equal(r.status, 201);
  assert.equal(r.body.redirect, '/admin');
  assert.equal((await call('GET', '/api/info')).body.businessName, 'Barbearia do Zé');
  assert.equal((await call('GET', '/api/info')).body.phone, '(11) 3333-4444');
  // Já entra logado no painel.
  assert.equal((await call('GET', '/api/admin/bookings')).status, 200);
  assert.equal((await call('GET', '/api/owner/status')).body.needsSetup, false);
  // Ninguém mais consegue criar o acesso do dono.
  assert.equal((await newClient()('POST', '/api/owner/setup', { businessName: 'X', email: 'invasor@x.com', password: 'invasor1' })).status, 409);
  // Cliente não pode usar o e-mail do dono.
  assert.equal((await newClient()('POST', '/api/client/register', { name: 'X', phone: '11999990000', email: 'dono@loja.com', password: 'abcdef' })).status, 409);
});

test('login único: e-mail do dono no "Entrar" leva ao painel; cliente continua normal', async (t) => {
  const { server, call, newClient } = await start();
  t.after(() => server.close());
  await call('POST', '/api/owner/setup', { businessName: 'Loja', email: 'dono@loja.com', password: 'donosenha' });
  const owner = newClient();
  assert.equal((await owner('POST', '/api/client/login', { login: 'dono@loja.com', password: 'errada' })).status, 401);
  const ok = await owner('POST', '/api/client/login', { login: ' DONO@loja.com ', password: 'donosenha' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { owner: true, redirect: '/admin', mustChange: false });
  assert.equal((await owner('GET', '/api/admin/bookings')).status, 200);
  // Cliente comum cadastra e entra pela mesma tela.
  const cli = newClient();
  assert.equal((await cli('POST', '/api/client/register', { name: 'Ana', phone: '11988887777', email: 'ana@x.com', password: 'senhaana' })).status, 201);
  const c = await newClient()('POST', '/api/client/login', { login: 'ana@x.com', password: 'senhaana' });
  assert.equal(c.status, 200);
  assert.equal(c.body.client.name, 'Ana');
  assert.equal((await cli('GET', '/api/admin/bookings')).status, 401);
});

test('rotas protegidas: cliente não entra no painel, e dá para ser dono e cliente no mesmo navegador', async (t) => {
  const { server, call, newClient } = await start();
  t.after(() => server.close());
  await call('POST', '/api/owner/setup', { businessName: 'Loja', email: 'dono@loja.com', password: 'donosenha' });
  const browser = newClient();
  // Cliente logado não acessa nada do painel.
  await browser('POST', '/api/client/register', { name: 'Ana', phone: '11988887777', email: 'ana@x.com', password: 'senhaana' });
  for (const path of ['/api/admin/bookings', '/api/admin/settings', '/api/admin/clients', '/api/admin/holidays']) {
    assert.equal((await browser('GET', path)).status, 401, path);
  }
  assert.equal((await browser('GET', '/api/admin/me')).body.loggedIn, false);
  // Entra como dono no mesmo navegador: continua cliente também.
  await browser('POST', '/api/client/login', { login: 'dono@loja.com', password: 'donosenha' });
  assert.equal((await browser('GET', '/api/admin/me')).body.loggedIn, true);
  assert.equal((await browser('GET', '/api/admin/bookings')).status, 200);
  assert.equal((await browser('GET', '/api/client/me')).body.client.name, 'Ana');
  // E consegue reservar como cliente.
  const { date, time } = await firstFreeSlot(browser);
  assert.equal((await browser('POST', '/api/bookings', { date, time })).status, 201);
  // Sair do painel não tira a conta de cliente, e vice-versa.
  await browser('POST', '/api/admin/logout');
  assert.equal((await browser('GET', '/api/admin/bookings')).status, 401);
  assert.equal((await browser('GET', '/api/client/me')).body.client.name, 'Ana');
});

test('feriados: fecham a agenda, aparecem para o cliente e o dono pode abrir um', async (t) => {
  const { server, call } = await start();
  t.after(() => server.close());
  const { nowLocal, addDays } = require('../src/slots');
  const day = addDays(nowLocal().date, 2);
  fakeHolidays = [{ date: day, name: 'Feriado de teste' }];
  await call('POST', '/api/owner/setup', { businessName: 'Loja', email: 'dono@loja.com', password: 'donosenha' });
  let d = (await call('GET', '/api/days')).body.days.find((x) => x.date === day);
  assert.equal(d.holiday, 'Feriado de teste');
  assert.equal(d.free, 0);
  let slots = (await call('GET', `/api/slots?date=${day}`)).body;
  assert.equal(slots.holiday, 'Feriado de teste');
  assert.equal(slots.slots.length, 0);
  const { body: hol } = await call('GET', '/api/admin/holidays');
  assert.equal(hol.closeOnHolidays, true);
  assert.deepEqual(hol.holidays.find((h) => h.date === day), { date: day, name: 'Feriado de teste', closed: true });
  // Dono abre esse feriado.
  assert.equal((await call('PUT', `/api/admin/holidays/${day}`, { open: true })).status, 200);
  d = (await call('GET', '/api/days')).body.days.find((x) => x.date === day);
  assert.ok(d.free > 0);
  assert.equal(d.holiday, 'Feriado de teste');
  // Fecha de novo, depois desliga "fechar nos feriados" de vez.
  await call('PUT', `/api/admin/holidays/${day}`, { open: false });
  assert.equal((await call('GET', '/api/days')).body.days.find((x) => x.date === day).free, 0);
  const { body: { settings } } = await call('GET', '/api/admin/settings');
  await call('PUT', '/api/admin/settings', { settings: { ...settings, closeOnHolidays: false } });
  assert.ok((await call('GET', '/api/days')).body.days.find((x) => x.date === day).free > 0);
});

test('feriados calculados sem a BrasilAPI', () => {
  const { localHolidays } = require('../src/holidays');
  const list = localHolidays(2026);
  const names = Object.fromEntries(list.map((h) => [h.date, h.name]));
  assert.equal(names['2026-04-03'], 'Sexta-feira Santa'); // Páscoa em 5/4/2026
  assert.equal(names['2026-12-25'], 'Natal');
  assert.equal(names['2026-11-20'], 'Dia da consciência negra');
});

test('página do painel só abre para o dono; cliente e visitante voltam para o site', async (t) => {
  const { server, call, newClient } = await start();
  t.after(() => server.close());
  await call('POST', '/api/owner/setup', { businessName: 'Loja', email: 'dono@loja.com', password: 'donosenha' });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (path, cookie) => fetch(base + path, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  for (const path of ['/admin', '/admin.html', '/admin.js']) {
    const r = await get(path);
    assert.equal(r.status, 302, path);
    assert.equal(r.headers.get('location'), '/#conta');
  }
  // Cliente logado também não vê.
  const reg = await fetch(`${base}/api/client/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ana', phone: '11988887777', email: 'ana@x.com', password: 'senhaana' }) });
  const clientCookie = reg.headers.getSetCookie()[0].split(';')[0];
  assert.equal((await get('/admin', clientCookie)).status, 302);
  // Dono vê.
  const login = await fetch(`${base}/api/client/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'dono@loja.com', password: 'donosenha' }) });
  const ownerCookie = login.headers.getSetCookie()[0].split(';')[0];
  assert.equal((await get('/admin', ownerCookie)).status, 200);
  assert.equal((await get('/admin', `${clientCookie}; ${ownerCookie}`)).status, 200);
  void newClient;
});
