// Envio de e-mails (recuperação de senha). A conta de e-mail é configurada
// pela área do desenvolvedor (/dev) e fica salva no banco, não no código.
const nodemailer = require('nodemailer');
const { getKv, setKv } = require('./db');

const PRESETS = {
  gmail: { host: 'smtp.gmail.com', port: 465 },
  outlook: { host: 'smtp-mail.outlook.com', port: 587 },
};

async function getConfig(db) {
  return (await getKv(db, 'smtp')) || null;
}

/** Para mostrar no /dev sem expor a senha. */
async function publicConfig(db) {
  const c = await getConfig(db);
  return c ? { configured: true, host: c.host, port: c.port, user: c.user, fromName: c.fromName } : { configured: false };
}

async function saveConfig(db, input) {
  const preset = PRESETS[input.provider] || {};
  const current = (await getConfig(db)) || {};
  const config = {
    host: String(input.host || preset.host || '').trim(),
    port: Number(input.port || preset.port || 587),
    user: String(input.user || '').trim(),
    // Senha em branco = manter a atual.
    pass: String(input.pass || '').replace(/\s+/g, '') || current.pass || '',
    fromName: String(input.fromName || '').trim().slice(0, 80),
  };
  if (!config.host || !config.user || !config.pass) throw new Error('Preencha servidor, e-mail e senha de app.');
  await setKv(db, 'smtp', config);
  return config;
}

async function clearConfig(db) {
  await setKv(db, 'smtp', null);
}

const defaultFactory = (config) => nodemailer.createTransport({
  host: config.host,
  port: config.port,
  secure: config.port === 465,
  auth: { user: config.user, pass: config.pass },
});

// Permite trocar o transporte nos testes (null volta ao padrão).
let transportFactory = defaultFactory;
function setTransportFactory(fn) {
  transportFactory = fn || defaultFactory;
}

async function send(db, { to, subject, text }) {
  const config = await getConfig(db);
  if (!config) throw new Error('E-mail não configurado.');
  const from = config.fromName ? `"${config.fromName.replace(/"/g, '')}" <${config.user}>` : config.user;
  await transportFactory(config).sendMail({ from, to, subject, text });
}

module.exports = { getConfig, publicConfig, saveConfig, clearConfig, send, setTransportFactory };
