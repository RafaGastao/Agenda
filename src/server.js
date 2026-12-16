const path = require('node:path');
const { openDb } = require('./db');
const { createApp } = require('./app');

const PORT = Number(process.env.PORT) || 3000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'agenda.db');

let adminPassword = process.env.ADMIN_PASSWORD;
if (!adminPassword) {
  adminPassword = 'trocar123';
  console.warn('AVISO: ADMIN_PASSWORD não definida. Usando a senha padrão "trocar123". Defina uma senha antes de publicar!');
}

const db = openDb(DB_FILE);

// Esqueceu a senha? Rode uma vez com ADMIN_PASSWORD_RESET=true: volta a valer a
// senha provisória (ADMIN_PASSWORD) e o dono terá que trocar de novo no login.
if (process.env.ADMIN_PASSWORD_RESET === 'true') {
  require('./password').reset(db);
  console.warn('Senha do painel redefinida para a senha provisória (ADMIN_PASSWORD). Remova ADMIN_PASSWORD_RESET.');
}
const app = createApp({ db, adminPassword, publicUrl: process.env.PUBLIC_URL?.replace(/\/$/, '') });

app.listen(PORT, () => {
  console.log(`Agenda rodando em http://localhost:${PORT}`);
  console.log(`Painel do dono: http://localhost:${PORT}/admin`);
});
