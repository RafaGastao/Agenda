// Feriados nacionais, buscados na BrasilAPI (https://brasilapi.com.br/api/feriados/v1/ANO).
// A lista de cada ano fica guardada no banco por 30 dias. Se a BrasilAPI estiver
// fora do ar, o site calcula os feriados nacionais sozinho, para nunca ficar sem.
const { getKv, setKv } = require('./db');

const API = 'https://brasilapi.com.br/api/feriados/v1';
const CACHE_DAYS = 30;

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher). */
function easter(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

/** Feriados nacionais calculados aqui mesmo (usado quando a BrasilAPI não responde). */
function localHolidays(year) {
  const shift = (date, days) => new Date(date.getTime() + days * 864e5).toISOString().slice(0, 10);
  const e = easter(year);
  const list = [
    [`${year}-01-01`, 'Confraternização mundial'],
    [shift(e, -2), 'Sexta-feira Santa'],
    [`${year}-04-21`, 'Tiradentes'],
    [`${year}-05-01`, 'Dia do trabalho'],
    [`${year}-09-07`, 'Independência do Brasil'],
    [`${year}-10-12`, 'Nossa Senhora Aparecida'],
    [`${year}-11-02`, 'Finados'],
    [`${year}-11-15`, 'Proclamação da República'],
    [`${year}-12-25`, 'Natal'],
  ];
  if (year >= 2024) list.push([`${year}-11-20`, 'Dia da consciência negra']);
  return list.map(([date, name]) => ({ date, name })).sort((x, y) => x.date.localeCompare(y.date));
}

async function fetchFromApi(year) {
  const res = await fetch(`${API}/${year}`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`BrasilAPI respondeu ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('Resposta inesperada da BrasilAPI');
  return data
    .filter((h) => /^\d{4}-\d{2}-\d{2}$/.test(h?.date || '') && h.name)
    .map((h) => ({ date: h.date, name: String(h.name).slice(0, 80) }));
}

/**
 * @param {import('mongodb').Db} db
 * @param {(year: number) => Promise<{date: string, name: string}[]>} [fetchYear] troca a BrasilAPI (usado nos testes)
 */
function createHolidays(db, fetchYear = fetchFromApi) {
  const pending = new Map(); // evita buscar o mesmo ano duas vezes ao mesmo tempo

  async function forYear(year) {
    const key = `holidays:${year}`;
    const cached = await getKv(db, key);
    if (cached && cached.until > Date.now()) return cached.list;
    if (!pending.has(year)) {
      pending.set(year, (async () => {
        try {
          const list = await fetchYear(year);
          await setKv(db, key, { list, until: Date.now() + CACHE_DAYS * 864e5 });
          return list;
        } catch (err) {
          console.warn(`Feriados de ${year}: não consegui falar com a BrasilAPI (${err.message}). Usando a lista calculada.`);
          return cached?.list || localHolidays(year);
        } finally {
          pending.delete(year);
        }
      })());
    }
    return pending.get(year);
  }

  /** Feriados entre duas datas (inclusive), como Map data -> nome. */
  async function between(from, to) {
    const years = [];
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) years.push(y);
    const lists = await Promise.all(years.map(forYear));
    const out = new Map();
    for (const h of lists.flat()) if (h.date >= from && h.date <= to) out.set(h.date, h.name);
    return out;
  }

  return { forYear, between };
}

module.exports = { createHolidays, localHolidays, easter };
