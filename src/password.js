// Senhas do site. Nada fica no código nem em variáveis de ambiente:
// tudo é salvo no banco, só como hash (scrypt).
//
// Duas contas:
// - 'dev'   : você (quem cuida do site). Criada no primeiro acesso a /dev com o
//             código de instalação que aparece no log do servidor.
// - 'owner' : o dono do estabelecimento. Você gera uma senha provisória em /dev
//             e manda para ele; no primeiro login ele é obrigado a trocar.
const crypto = require('node:crypto');
const { getKv, setKv } = require('./db');

const MIN_LENGTH = 6;

function hash(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(String(password), salt, 64).toString('hex') };
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const saved = (db, who) => getKv(db, `password:${who}`);

function exists(db, who) {
  return !!saved(db, who);
}

/** Dono ainda está com a senha provisória? */
function isTemporary(db, who) {
  const s = saved(db, who);
  return !!(s && s.temporary);
}

/** Versão da senha: muda a cada troca e derruba sessões antigas. */
function version(db, who) {
  return getKv(db, `passwordVersion:${who}`) || 0;
}

function verify(db, who, password) {
  const s = saved(db, who);
  if (!s) return false;
  return safeEqual(hash(password, s.salt).hash, s.hash);
}

function set(db, who, password, { temporary = false } = {}) {
  setKv(db, `password:${who}`, { ...hash(password), temporary });
  setKv(db, `passwordVersion:${who}`, version(db, who) + 1);
}

function clear(db, who) {
  setKv(db, `password:${who}`, null);
  setKv(db, `passwordVersion:${who}`, version(db, who) + 1);
}

/** Senha provisória fácil de digitar no celular (sem 0/O, 1/l/I). */
function generateTemporary() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(10);
  let out = '';
  for (let i = 0; i < 10; i++) out += chars[bytes[i] % chars.length];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}

/** Código de instalação da área do desenvolvedor (mostrado no log do servidor). */
function setupCode(db, { renew = false } = {}) {
  let code = getKv(db, 'devSetupCode');
  if (!code || renew) {
    code = crypto.randomBytes(4).toString('hex').toUpperCase();
    setKv(db, 'devSetupCode', code);
  }
  return code;
}

function checkSetupCode(db, code) {
  const expected = getKv(db, 'devSetupCode');
  return !!expected && safeEqual(String(code).trim().toUpperCase(), expected);
}

function consumeSetupCode(db) {
  setKv(db, 'devSetupCode', null);
}

module.exports = {
  hash, safeEqual, MIN_LENGTH, exists, isTemporary, version, verify, set, clear,
  generateTemporary, setupCode, checkSetupCode, consumeSetupCode,
};
