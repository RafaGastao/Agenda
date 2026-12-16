// Cálculo de horários disponíveis. Datas são 'YYYY-MM-DD' e horas 'HH:MM',
// sempre no fuso horário do estabelecimento (TZ, padrão America/Sao_Paulo).

const TZ = process.env.TZ_ESTABELECIMENTO || 'America/Sao_Paulo';

function toMinutes(hhmm) {
  if (!/^\d{2}:\d{2}$/.test(hhmm || '')) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function fromMinutes(min) {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

/** Data e hora atuais no fuso do estabelecimento. */
function nowLocal(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function isValidDate(str) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str || '')) return false;
  const d = new Date(`${str}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === str;
}

function weekday(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay();
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Todos os horários do dia segundo o expediente (sem olhar reservas). */
function dailySlots(settings, dateStr) {
  const day = settings.weekly[weekday(dateStr)];
  if (!day || !day.open) return [];
  const start = toMinutes(day.start);
  const end = toMinutes(day.end);
  const step = Number(settings.slotMinutes) || 30;
  if (start == null || end == null || step <= 0) return [];
  const bStart = toMinutes(day.breakStart);
  const bEnd = toMinutes(day.breakEnd);
  const out = [];
  for (let t = start; t + step <= end; t += step) {
    const overlapsBreak = bStart != null && bEnd != null && t < bEnd && t + step > bStart;
    if (!overlapsBreak) out.push(fromMinutes(t));
  }
  return out;
}

/**
 * Horários do dia com disponibilidade.
 * @returns {{time: string, available: boolean}[]}
 */
function slotsForDate({ settings, dateStr, bookedTimes, blocked, now = nowLocal() }) {
  if (!isValidDate(dateStr) || blocked) return [];
  const lastDay = addDays(now.date, Number(settings.daysAhead) || 30);
  if (dateStr < now.date || dateStr > lastDay) return [];
  const booked = new Set(bookedTimes);
  const notice = Number(settings.minNoticeMinutes) || 0;
  return dailySlots(settings, dateStr).map((time) => {
    const tooSoon = dateStr === now.date && toMinutes(time) < now.minutes + notice;
    return { time, available: !tooSoon && !booked.has(time) };
  });
}

module.exports = { TZ, toMinutes, fromMinutes, nowLocal, isValidDate, weekday, addDays, dailySlots, slotsForDate };
