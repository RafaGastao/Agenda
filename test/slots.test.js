const test = require('node:test');
const assert = require('node:assert/strict');
const { dailySlots, slotsForDate, isValidDate } = require('../src/slots');
const { DEFAULT_SETTINGS } = require('../src/db');

const settings = { ...DEFAULT_SETTINGS, slotMinutes: 60, minNoticeMinutes: 60, daysAhead: 30 };
// 2027-01-04 é segunda-feira; 2027-01-03 é domingo.
const now = { date: '2027-01-04', minutes: 10 * 60 + 15 };

test('gera horários do expediente pulando a pausa do almoço', () => {
  assert.deepEqual(dailySlots(settings, '2027-01-04'), ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00', '17:00']);
});

test('dia fechado não tem horários', () => {
  assert.deepEqual(dailySlots(settings, '2027-01-03'), []);
});

test('horários ocupados e muito próximos ficam indisponíveis', () => {
  const slots = slotsForDate({ settings, dateStr: '2027-01-04', bookedTimes: ['13:00'], blocked: false, now });
  const free = slots.filter((s) => s.available).map((s) => s.time);
  assert.deepEqual(free, ['14:00', '15:00', '16:00', '17:00']);
});

test('dias bloqueados, passados ou muito à frente não têm horários', () => {
  assert.deepEqual(slotsForDate({ settings, dateStr: '2027-01-05', bookedTimes: [], blocked: true, now }), []);
  assert.deepEqual(slotsForDate({ settings, dateStr: '2027-01-01', bookedTimes: [], blocked: false, now }), []);
  assert.deepEqual(slotsForDate({ settings, dateStr: '2027-03-01', bookedTimes: [], blocked: false, now }), []);
});

test('valida datas', () => {
  assert.ok(isValidDate('2027-02-28'));
  assert.ok(!isValidDate('2027-02-30'));
  assert.ok(!isValidDate('amanhã'));
});

test('evento do Google Agenda tem horário, duração e marca de pendente', () => {
  const { eventFor } = require('../src/google');
  const ev = eventFor({ ...settings, businessName: 'Barbearia' }, { date: '2027-01-04', time: '09:30', name: 'Ana', phone: '119', notes: '', status: 'pending' });
  assert.equal(ev.summary, '[Pendente] Ana - Barbearia');
  assert.equal(ev.start.dateTime, '2027-01-04T09:30:00');
  assert.equal(ev.end.dateTime, '2027-01-04T10:30:00');
  assert.equal(ev.start.timeZone, 'America/Sao_Paulo');
});
