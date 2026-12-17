const path = require('node:path');
const { openDb } = require('./db');
const { createApp } = require('./app');
const password = require('./password');

const PORT = Number(process.env.PORT) || 3000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'agenda.db');

const db = openDb(DB_FILE);

// Esqueceu a senha da área do desenvolvedor? Rode uma vez com DEV_RESET=true:
// a senha é apagada e um novo código de instalação aparece no log.
if (process.env.DEV_RESET === 'true') {
  password.clear(db, 'dev');
  password.setupCode(db, { renew: true });
  console.warn('Senha do desenvolvedor apagada. Remova DEV_RESET depois de configurar de novo.');
}

if (!password.exists(db, 'dev')) {
  console.log('');
  console.log('==========================================================');
  console.log(' Primeiro acesso: abra /dev no navegador e use o código');
  console.log(` de instalação:  ${password.setupCode(db)}`);
  console.log('==========================================================');
  console.log('');
}

const app = createApp({ db, publicUrl: process.env.PUBLIC_URL?.replace(/\/$/, '') });

app.listen(PORT, () => {
  console.log(`Agenda rodando em http://localhost:${PORT}`);
  console.log(`Painel do dono: http://localhost:${PORT}/admin`);
  console.log(`Área do desenvolvedor: http://localhost:${PORT}/dev`);
});
