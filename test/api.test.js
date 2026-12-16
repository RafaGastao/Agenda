const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, setKv, getSettings } = require('../src/db');
const { createApp } = require('../src/app');
const password = require('../src/password');

async function start() {
  const db = openDb(':memory:');
  // Abre todos os dias, o dia inteiro, para os testes não dependerem do relógio.
  const s = getSettings(db);
  const weekly = {};
  for (let d = 0; d < 7; d++) weekly[d] = { open: true, start: '00:00', end: '23:59', breakStart: '', breakEnd: '' };
  setKv(db, 'settings', { ...s, weekly, minNoticeMinutes: 0, slotMinutes: 30, requireApproval: false });
  const app = createApp({ db });
  const server = await new Promise((resolve) => { const srv = app.listen(0, () => resolve(srv)); });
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

/** Desenvolvedor configura o /dev e gera a senha provisória do dono. */
async function devSetup(db, call) {
  const code = password.setupCode(db);
  await call('POST', '/api/dev/setup', { code, password: 'senhadev' });
  return (await call('POST', '/api/dev/owner-password')).body.password;
}

/** Dono entra com a provisória e troca para 'minhasenha'. */
async function login(db, call) {
  const temp = await devSetup(db, call);
  await call('POST', '/api/admin/login', { password: temp });
  await call('POST', '/api/admin/password', { currentPassword: temp, newPassword: 'minhasenha' });
}

async function firstFreeSlot(call) {
  const { body: { days } } = await call('GET', '/api/days');
  const day = days.find((d) => d.free > 0);
  const { body: { slots } } = await call('GET', `/api/slots?date=${day.date}`);
  // Pega um horário do fim do dia para não "vencer" durante o teste.
  return { date: day.date, time: slots.filter((s) => s.available).at(-1).time };
}

test('cliente reserva e o horário deixa de aparecer livre', async (t) => {
  const { db, server, call } = await start();
  t.after(() => server.close());
  const { date, time } = await firstFreeSlot(call);

  const ok = await call('POST', '/api/bookings', { date, time, name: 'Ana', phone: '11999999999' });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.booking.status, 'confirmed');

  const again = await call('POST', '/api/bookings', { date, time, name: 'Bia', phone: '11888888888' });
  assert.equal(again.status, 409);

  const { body } = await call('GET', `/api/slots?date=${date}`);
  assert.equal(body.slots.find((s) => s.time === time).available, false);
});

test('reserva exige nome e telefone', async (t) => {
  const { db, server, call } = await start();
  t.after(() => server.close());
  const { date, time } = await firstFreeSlot(call);
  const res = await call('POST', '/api/bookings', { date, time, name: '', phone: '' });
  assert.equal(res.status, 400);
});

test('painel exige login', async (t) => {
  const { db, server, call } = await start();
  t.after(() => server.close());
  assert.equal((await call('GET', '/api/admin/bookings')).status, 401);
  assert.equal((await call('POST', '/api/admin/login', { password: 'errada' })).status, 401);
  await login(db, call);
  assert.equal((await call('GET', '/api/admin/bookings')).status, 200);
});

test('senha provisória: dono é obrigado a trocar no primeiro login', async (t) => {
  const { db, server, call, newClient } = await start();
  t.after(() => server.close());
  const owner = newClient();
  // Sem senha gerada, o dono não entra.
  assert.equal((await owner('POST', '/api/admin/login', { password: 'qualquer' })).status, 401);

  const temp = await devSetup(db, call);
  assert.match(temp, /^[a-z2-9]{5}-[a-z2-9]{5}$/);
  const first = await owner('POST', '/api/admin/login', { password: temp });
  assert.equal(first.body.mustChange, true);
  // Antes de trocar, o painel fica bloqueado.
  const blocked = await owner('GET', '/api/admin/bookings');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.mustChange, true);

  // Regras da nova senha.
  assert.equal((await owner('POST', '/api/admin/password', { currentPassword: temp, newPassword: '123' })).status, 400);
  assert.equal((await owner('POST', '/api/admin/password', { currentPassword: 'errada', newPassword: 'minhasenha' })).status, 400);
  assert.equal((await owner('POST', '/api/admin/password', { currentPassword: temp, newPassword: temp })).status, 400);

  assert.equal((await owner('POST', '/api/admin/password', { currentPassword: temp, newPassword: 'minhasenha' })).status, 200);
  assert.equal((await owner('GET', '/api/admin/bookings')).status, 200);
  assert.equal((await owner('GET', '/api/admin/me')).body.mustChange, false);

  // A provisória não vale mais; a nova vale.
  assert.equal((await owner('POST', '/api/admin/login', { password: temp })).status, 401);
  const again = await owner('POST', '/api/admin/login', { password: 'minhasenha' });
  assert.equal(again.status, 200);
  assert.equal(again.body.mustChange, false);

  // Nova provisória (dono esqueceu a senha): derruba a sessão dele e exige troca de novo.
  const temp2 = (await call('POST', '/api/dev/owner-password')).body.password;
  assert.equal((await owner('GET', '/api/admin/bookings')).status, 401);
  assert.equal((await owner('POST', '/api/admin/login', { password: temp2 })).body.mustChange, true);
});

test('área do desenvolvedor: código de instalação e login', async (t) => {
  const { db, server, call, newClient } = await start();
  t.after(() => server.close());
  assert.deepEqual((await call('GET', '/api/dev/me')).body, { setupDone: false, loggedIn: false });
  assert.equal((await call('POST', '/api/dev/owner-password')).status, 401);
  assert.equal((await call('POST', '/api/dev/setup', { code: 'ERRADO', password: 'senhadev' })).status, 400);
  const code = password.setupCode(db);
  assert.equal((await call('POST', '/api/dev/setup', { code, password: 'senhadev' })).status, 200);
  // Código só vale uma vez.
  assert.equal((await newClient()('POST', '/api/dev/setup', { code, password: 'invasor' })).status, 409);
  const other = newClient();
  assert.equal((await other('POST', '/api/dev/login', { password: 'errada' })).status, 401);
  assert.equal((await other('POST', '/api/dev/login', { password: 'senhadev' })).status, 200);
  assert.equal((await other('GET', '/api/dev/status')).body.ownerHasPassword, false);
  // Sessão do desenvolvedor não abre o painel do dono.
  assert.equal((await other('GET', '/api/admin/bookings')).status, 401);
});

test('bloqueia depois de muitas senhas erradas', async (t) => {
  const { server, call } = await start();
  t.after(() => server.close());
  for (let i = 0; i < 10; i++) await call('POST', '/api/dev/setup', { code: 'X', password: 'senhadev' });
  assert.equal((await call('POST', '/api/admin/login', { password: 'x' })).status, 429);
});

test('trocar a senha derruba o login em outros aparelhos', async (t) => {
  const { db, server, call, newClient } = await start();
  t.after(() => server.close());
  await login(db, call);
  const other = newClient();
  assert.equal((await other('POST', '/api/admin/login', { password: 'minhasenha' })).status, 200);
  assert.equal((await other('GET', '/api/admin/bookings')).status, 200);
  await call('POST', '/api/admin/password', { currentPassword: 'minhasenha', newPassword: 'outrasenha' });
  assert.equal((await other('GET', '/api/admin/bookings')).status, 401);
  assert.equal((await call('GET', '/api/admin/bookings')).status, 200);
});

test('aprovação manual: reserva fica pendente, dono aceita ou recusa', async (t) => {
  const { db, server, call } = await start();
  t.after(() => server.close());
  await login(db, call);
  const { body: { settings } } = await call('GET', '/api/admin/settings');
  await call('PUT', '/api/admin/settings', { settings: { ...settings, requireApproval: true } });

  const { date, time } = await firstFreeSlot(call);
  const created = await call('POST', '/api/bookings', { date, time, name: 'Ana', phone: '11999999999' });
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
  assert.equal((await call('POST', '/api/client/register', { name: 'Ana', phone: '123', password: 'senha123' })).status, 400);
  const reg = await call('POST', '/api/client/register', { name: 'Ana', phone: '(11) 99999-0000', password: 'senha123' });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.client.phone, '11999990000');
  assert.equal((await newClient()('POST', '/api/client/register', { name: 'Outra', phone: '11 99999-0000', password: 'senha123' })).status, 409);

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
  await other('POST', '/api/client/register', { name: 'Bia', phone: '11888880000', password: 'senha123' });
  assert.equal((await other('DELETE', `/api/client/bookings/${booked.body.booking.id}`)).status, 404);

  assert.equal((await call('DELETE', `/api/client/bookings/${booked.body.booking.id}`)).status, 200);
  const { body } = await call('GET', `/api/slots?date=${date}`);
  assert.equal(body.slots.find((s) => s.time === time).available, true);
  assert.equal((await call('GET', '/api/client/bookings')).body.bookings[0].status, 'cancelled');

  // Login com telefone em outro formato.
  const again = newClient();
  assert.equal((await again('POST', '/api/client/login', { phone: '11999990000', password: 'errada' })).status, 401);
  assert.equal((await again('POST', '/api/client/login', { phone: '(11) 99999-0000', password: 'senha123' })).status, 200);
});

test('reservar sem conta continua funcionando', async (t) => {
  const { server, call } = await start();
  t.after(() => server.close());
  const { date, time } = await firstFreeSlot(call);
  const res = await call('POST', '/api/bookings', { date, time, name: 'Sem Conta', phone: '11977770000' });
  assert.equal(res.status, 201);
  assert.equal((await call('GET', '/api/client/bookings')).status, 401);
});

test('dono gera senha provisória para cliente que esqueceu', async (t) => {
  const { db, server, call, newClient } = await start();
  t.after(() => server.close());
  const cli = newClient();
  const reg = await cli('POST', '/api/client/register', { name: 'Ana', phone: '11999990000', password: 'senha123' });
  await login(db, call);
  const list = await call('GET', '/api/admin/clients');
  assert.equal(list.body.clients[0].name, 'Ana');
  const { body: { password: temp } } = await call('POST', `/api/admin/clients/${reg.body.client.id}/temp-password`);

  // Sessão antiga cai; senha antiga não vale; provisória exige troca.
  assert.equal((await cli('GET', '/api/client/bookings')).status, 401);
  assert.equal((await cli('POST', '/api/client/login', { phone: '11999990000', password: 'senha123' })).status, 401);
  const r = await cli('POST', '/api/client/login', { phone: '11999990000', password: temp });
  assert.equal(r.body.client.mustChange, true);
  assert.equal((await cli('GET', '/api/client/bookings')).status, 403);
  assert.equal((await cli('POST', '/api/client/password', { currentPassword: temp, newPassword: 'novasenha' })).status, 200);
  assert.equal((await cli('GET', '/api/client/bookings')).status, 200);
});
