// Senha do painel do dono.
// - Quem publica o site define uma senha provisória (ADMIN_PASSWORD) e manda para o dono.
// - No primeiro login o dono é obrigado a trocar por uma senha dele.
// - A senha escolhida fica salva só como hash (scrypt) no banco; a provisória deixa de valer.
const crypto = require('node:crypto');
const { getKv, setKv } = require('./db');

const MIN_LENGTH = 6;

function hash(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
}

function safeEqual(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** true enquanto o dono ainda não trocou a senha provisória. */
function mustChange(db) {
  return !getKv(db, 'adminPassword');
}

/** Versão da senha: muda a cada troca e derruba sessões antigas. */
function version(db) {
  return getKv(db, 'passwordVersion') || 0;
}

function verify(db, password, tempPassword) {
  const saved = getKv(db, 'adminPassword');
  if (!saved) return safeEqual(String(password), String(tempPassword));
  return safeEqual(hash(String(password), saved.salt).hash, saved.hash);
}

function change(db, newPassword) {
  setKv(db, 'adminPassword', hash(newPassword));
  setKv(db, 'passwordVersion', version(db) + 1);
}

/** Volta a valer a senha provisória (o dono terá que trocar de novo). */
function reset(db) {
  setKv(db, 'adminPassword', null);
  setKv(db, 'passwordVersion', version(db) + 1);
}

module.exports = { MIN_LENGTH, mustChange, version, verify, change, reset };
