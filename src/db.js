const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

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

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      time TEXT NOT NULL,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'confirmed',
      google_event_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS bookings_slot_unique
      ON bookings(date, time) WHERE status IN ('pending', 'confirmed');
    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      email TEXT,
      salt TEXT NOT NULL,
      hash TEXT NOT NULL,
      temporary INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash TEXT PRIMARY KEY,
      client_id INTEGER NOT NULL REFERENCES clients(id),
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS blocked_days (
      date TEXT PRIMARY KEY,
      reason TEXT NOT NULL DEFAULT ''
    );
  `);
  // Bancos criados antes das contas de cliente.
  const cols = db.prepare('PRAGMA table_info(bookings)').all().map((c) => c.name);
  if (!cols.includes('client_id')) db.exec('ALTER TABLE bookings ADD COLUMN client_id INTEGER REFERENCES clients(id)');
  const clientCols = db.prepare('PRAGMA table_info(clients)').all().map((c) => c.name);
  if (!clientCols.includes('email')) db.exec('ALTER TABLE clients ADD COLUMN email TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS clients_email_unique ON clients(email) WHERE email IS NOT NULL');
  return db;
}

function getKv(db, key) {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : undefined;
}

function setKv(db, key, value) {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

function getSettings(db) {
  const saved = getKv(db, 'settings') || {};
  return { ...DEFAULT_SETTINGS, ...saved, weekly: { ...DEFAULT_SETTINGS.weekly, ...(saved.weekly || {}) } };
}

/** Segredo para assinar o cookie de login do painel. Gerado uma vez. */
function getSessionSecret(db) {
  let secret = getKv(db, 'sessionSecret');
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    setKv(db, 'sessionSecret', secret);
  }
  return secret;
}

module.exports = { openDb, getKv, setKv, getSettings, getSessionSecret, DEFAULT_SETTINGS };
