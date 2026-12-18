const { openDb, DEFAULT_URI } = require('./db');
const { createApp } = require('./app');
const password = require('./password');

const PORT = Number(process.env.PORT) || 3000;
// Connection string do MongoDB (ex.: a do MongoDB Atlas). Sem ela, usa um
// MongoDB rodando no próprio computador.
const MONGODB_URI = process.env.MONGODB_URI || DEFAULT_URI;

async function main() {
  const db = await openDb(MONGODB_URI);

  // Esqueceu a senha da área do desenvolvedor? Rode uma vez com DEV_RESET=true:
  // a senha é apagada e um novo código de instalação aparece no log.
  if (process.env.DEV_RESET === 'true') {
    await password.clear(db, 'dev');
    await password.setupCode(db, { renew: true });
    console.warn('Senha do desenvolvedor apagada. Remova DEV_RESET depois de configurar de novo.');
  }

  if (!(await password.exists(db, 'dev'))) {
    console.log('');
    console.log('==========================================================');
    console.log(' Primeiro acesso: abra /dev no navegador e use o código');
    console.log(` de instalação:  ${await password.setupCode(db)}`);
    console.log('==========================================================');
    console.log('');
  }

  const app = await createApp({ db, publicUrl: process.env.PUBLIC_URL?.replace(/\/$/, '') });

  app.listen(PORT, () => {
    console.log(`Agenda rodando em http://localhost:${PORT}`);
    console.log(`Painel do dono: http://localhost:${PORT}/admin`);
    console.log(`Área do desenvolvedor: http://localhost:${PORT}/dev`);
  });
}

main().catch((err) => {
  console.error('Não foi possível iniciar:', err.message);
  if (/ECONNREFUSED|querySrv|Server selection timed out|bad auth|Authentication failed/i.test(err.message)) {
    console.error('Confira a variável MONGODB_URI (usuário, senha e liberação de IP no MongoDB Atlas).');
  }
  process.exit(1);
});
