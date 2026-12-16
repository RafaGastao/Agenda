const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, setKv, getSettings } = require('../src/db');
const { createApp } = require('../src/app');

async function start() {
  const db = openDb(':memory:');
  // Abre todos os dias, o dia inteiro, para os testes não dependerem do relógio.
  const s = getSettings(db);
  const weekly = {};
  for (let d = 0; d < 7; d++) weekly[d] = { open: true, start: '00:00', end: '23:59', breakStart: '', breakEnd: '' };
  setKv(db, 'settings', { ...s, weekly, minNoticeMinutes: 0, slotMinutes: 30, requireApproval: false });
  const app = createApp({ db, adminPassword: 'segredo' });
  const server = await new Promise((resolve) => { const srv = app.listen(0, () => resolve(srv)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  // Cada "cliente" guarda o próprio cookie, como um aparelho diferente.
  const newClient = () => {
    let cookie = '';
    return async (method, path, body) => {
      const res = await fetch(base + path, {
        method,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
  };
  return { db, server, call: newClient(), newClient };
}

/** Login com a senha provisória e troca para 'minhasenha'. */
async function login(call) {
  await call('POST', '/api/admin/login', { password: 'segredo' });
  await call('POST', '/api/admin/password', { currentPassword: 'segredo', newPassword: 'minhasenha' });
}

async function firstFreeSlot(call) {
  const { body: { days } } = await call('GET', '/api/days');
  const day = days.find((d) => d.free > 0);
  const { body: { slots } } = await call('GET', `/api/slots?date=${day.date}`);
  // Pega um horário do fim do dia para não "vencer" durante o teste.
  return { date: day.date, time: slots.filter((s) => s.available).at(-1).time };
}

test('cliente reserva e o horário deixa de aparecer livre', async (t) => {
  const { server, call } = await start();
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
  const { server, call } = await start();
  t.after(() => server.close());
  const { date, time } = await firstFreeSlot(call);
  const res = await call('POST', '/api/bookings', { date, time, name: '', phone: '' });
  assert.equal(res.status, 400);
});

test('painel exige login', async (t) => {
  const { server, call } = await start();
  t.after(() => server.close());
  assert.equal((await call('GET', '/api/admin/bookings')).status, 401);
  assert.equal((await call('POST', '/api/admin/login', { password: 'errada' })).status, 401);
  await login(call);
  assert.equal((await call('GET', '/api/admin/bookings')).status, 200);
});

test('senha provisória: dono é obrigado a trocar no primeiro login', async (t) => {
  const { server, call } = await start();
  t.after(() => server.close());
  const first = await call('POST', '/api/admin/login', { password: 'segredo' });
  assert.equal(first.body.mustChange, true);
  // Antes de trocar, o painel fica bloqueado.
  const blocked = await call('GET', '/api/admin/bookings');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.mustChange, true);

  // Regras da nova senha.
  assert.equal((await call('POST', '/api/admin/password', { currentPassword: 'segredo', newPassword: '123' })).status, 400);
  assert.equal((await call('POST', '/api/admin/password', { currentPassword: 'errada', newPassword: 'minhasenha' })).status, 400);
  assert.equal((await call('POST', '/api/admin/password', { currentPassword: 'segredo', newPassword: 'segredo' })).status, 400);

  assert.equal((await call('POST', '/api/admin/password', { currentPassword: 'segredo', newPassword: 'minhasenha' })).status, 200);
  assert.equal((await call('GET', '/api/admin/bookings')).status, 200);
  assert.equal((await call('GET', '/api/admin/me')).body.mustChange, false);

  // A provisória não vale mais; a nova vale.
  assert.equal((await call('POST', '/api/admin/login', { password: 'segredo' })).status, 401);
  const again = await call('POST', '/api/admin/login', { password: 'minhasenha' });
  assert.equal(again.status, 200);
  assert.equal(again.body.mustChange, false);
});

test('trocar a senha derruba o login em outros aparelhos', async (t) => {
  const { server, call, newClient } = await start();
  t.after(() => server.close());
  await login(call);
  const other = newClient();
  assert.equal((await other('POST', '/api/admin/login', { password: 'minhasenha' })).status, 200);
  assert.equal((await other('GET', '/api/admin/bookings')).status, 200);
  await call('POST', '/api/admin/password', { currentPassword: 'minhasenha', newPassword: 'outrasenha' });
  assert.equal((await other('GET', '/api/admin/bookings')).status, 401);
  assert.equal((await call('GET', '/api/admin/bookings')).status, 200);
});

test('aprovação manual: reserva fica pendente, dono aceita ou recusa', async (t) => {
  const { server, call } = await start();
  t.after(() => server.close());
  await login(call);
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
  const { server, call } = await start();
  t.after(() => server.close());
  await login(call);
  const { date } = await firstFreeSlot(call);
  await call('POST', '/api/admin/blocked', { date, reason: 'Feriado' });
  const { body } = await call('GET', `/api/slots?date=${date}`);
  assert.deepEqual(body.slots, []);
});

test('Google Agenda: mostra como não configurado sem credenciais', async (t) => {
  const { server, call } = await start();
  t.after(() => server.close());
  await login(call);
  const { body } = await call('GET', '/api/admin/google/status');
  assert.equal(body.configured, false);
  assert.equal(body.connected, false);
});
