const crypto = require('node:crypto');
const { MongoClient } = require('mongodb');

const DEFAULT_SETTINGS = {
  businessName: 'Meu Estabelecimento',
  description: 'Agende seu horário online, rápido e fácil.',
  address: '',
  phone: '',
  slotMinutes: 30,
  daysAhead: 30,
  minNoticeMinutes: 60,
  // true: reservas chegam como 'pendente' e o dono aceita ou recusa no painel
  requireApproval: true,
  // true: feriados nacionais (BrasilAPI) ficam fechados na agenda
  closeOnHolidays: true,
  // 0 = domingo ... 6 = sábado
  weekly: {
    0: { open: false, start: '09:00', end: '13:00', breakStart: '', breakEnd: '' },
    1: { open: true, start: '09:00', end: '18:00', breakStart: '12:00', breakEnd: '13:00' },
    2: { open: true, start: '09:00', end: '18:00', breakStart: '12:00', breakEnd: '13:00' },
    3: { open: true, start: '09:00', end: '18:00', breakStart: '12:00', breakEnd: '13:00' },
    4: { open: true, start: '09:00', end: '18:00', breakStart: '12:00', breakEnd: '13:00' },
    5: { open: true, start: '09:00', end: '18:00', breakStart: '12:00', breakEnd: '13:00' },
    6: { open: true, start: '09:00', end: '13:00', breakStart: '', breakEnd: '' },
  },
};

const DEFAULT_URI = 'mongodb://127.0.0.1:27017/agenda';

/**
 * Conecta ao MongoDB e prepara os índices. O nome do banco vem da própria
 * connection string (ex.: ...mongodb.net/agenda); se não tiver, usa "agenda".
 * Devolve o objeto Db do driver, com `db.client` para fechar a conexão.
 */
async function openDb(uri = DEFAULT_URI, dbName) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000 });
  await client.connect();
  const db = client.db(dbName || undefined);
  db.client = client;
  await Promise.all([
    db.collection('bookings').createIndex({ id: 1 }, { unique: true }),
    // Um horário só pode ter uma reserva ativa (pendente ou confirmada):
    // `slot` só existe enquanto a reserva está ativa.
    db.collection('bookings').createIndex({ slot: 1 }, { unique: true, partialFilterExpression: { slot: { $exists: true } } }),
    db.collection('bookings').createIndex({ date: 1, time: 1 }),
    db.collection('bookings').createIndex({ client_id: 1 }),
    db.collection('clients').createIndex({ id: 1 }, { unique: true }),
    db.collection('clients').createIndex({ phone: 1 }, { unique: true }),
    db.collection('clients').createIndex({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } }),
    db.collection('password_resets').createIndex({ client_id: 1 }),
  ]);
  return db;
}

async function closeDb(db) {
  await db.client.close();
}

/** Próximo número sequencial (ids de reservas e clientes continuam 1, 2, 3...). */
async function nextId(db, name) {
  const update = () => db.collection('counters').findOneAndUpdate(
    { _id: name },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  // Na primeira vez, dois pedidos simultâneos podem tentar criar o contador.
  const doc = await update().catch((err) => (isDuplicate(err) ? update() : Promise.reject(err)));
  return doc.seq;
}

/** Data/hora no mesmo formato que o site já usava ("2026-12-17 22:47:13", UTC). */
const nowText = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

const isDuplicate = (err) => err && err.code === 11000;

async function getKv(db, key) {
  const row = await db.collection('kv').findOne({ _id: key });
  return row ? row.value ?? undefined : undefined;
}

async function setKv(db, key, value) {
  await db.collection('kv').updateOne({ _id: key }, { $set: { value } }, { upsert: true });
}

async function getSettings(db) {
  const saved = (await getKv(db, 'settings')) || {};
  return { ...DEFAULT_SETTINGS, ...saved, weekly: { ...DEFAULT_SETTINGS.weekly, ...(saved.weekly || {}) } };
}

/** Segredo para assinar o cookie de login do painel. Gerado uma vez. */
async function getSessionSecret(db) {
  let secret = await getKv(db, 'sessionSecret');
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    // $setOnInsert: se duas instâncias subirem juntas, as duas ficam com o mesmo segredo.
    await db.collection('kv').updateOne({ _id: 'sessionSecret' }, { $setOnInsert: { value: secret } }, { upsert: true })
      .catch((err) => { if (!isDuplicate(err)) throw err; });
    secret = await getKv(db, 'sessionSecret');
  }
  return secret;
}

module.exports = {
  openDb, closeDb, nextId, nowText, isDuplicate, getKv, setKv, getSettings, getSessionSecret, DEFAULT_SETTINGS, DEFAULT_URI,
};
