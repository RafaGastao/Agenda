# Agenda

Site de agendamento de horários. O cliente escolhe um dia e um horário livre na aba **Horários** e faz a reserva. O dono do estabelecimento gerencia tudo por um painel no celular, e cada reserva aparece automaticamente no **Google Agenda** dele.

## O que tem

**Site do cliente** (`/`)
- Aba **Início** com nome, descrição, endereço e telefone do estabelecimento.
- Aba **Horários** com os próximos dias e os horários livres de cada dia. Horários ocupados ou que já passaram aparecem riscados.
- **É preciso ter conta para reservar**, assim o dono sempre sabe quem é quem. Se o cliente escolher um horário sem estar logado, o site pede para entrar ou criar conta e depois volta para o mesmo horário.
- Aba **Minha conta**: cadastro com nome, telefone, e-mail e senha; login pelo telefone ou e-mail; **Minhas reservas** com histórico e botão para cancelar as próximas.
- **Esqueci minha senha**: o cliente recebe por e-mail um link (válido por 1 hora) para criar uma senha nova.
- Dois clientes nunca conseguem reservar o mesmo horário.

**Painel do dono** (`/admin`, protegido por senha)
- **Reservas**: lista das próximas reservas, com botões para cancelar, aceitar ou recusar, ligar e avisar o cliente pelo WhatsApp.
- **Horários de atendimento**: dados do estabelecimento, duração de cada horário, antecedência mínima, quantos dias ficam abertos para reserva, expediente de cada dia da semana com pausa para almoço e a opção **Aprovar reservas manualmente**.
- **Folgas**: fechar dias específicos (feriados, férias).
- **Clientes**: lista de quem tem conta, com botão para gerar uma senha provisória (e mandar pelo WhatsApp) quando o cliente esquece a senha.
- **Google Agenda**: botão **Conectar com Google**.
- Dá para "instalar" o painel na tela inicial do celular (no navegador, "Adicionar à tela inicial").

**Aprovação manual (ligada por padrão)**: com ela ligada, a reserva chega como *Pendente*, o horário fica segurado, aparece no Google Agenda como "[Pendente] ..." e o dono toca em **Aceitar** ou **Recusar** no painel. Se o dono desligar essa opção, toda reserva é confirmada na hora.

## Rodar no computador

Precisa do [Node.js](https://nodejs.org) 20.19 ou mais novo e de um banco **MongoDB**. O mais fácil é usar o mesmo banco grátis do MongoDB Atlas (veja "Publicar na internet") e colocar a connection string em `MONGODB_URI`. Sem `MONGODB_URI`, o site procura um MongoDB rodando no próprio computador (`mongodb://127.0.0.1:27017/agenda`).

```bash
npm install
MONGODB_URI="mongodb+srv://..." npm start
```

Abra http://localhost:3000 (site), http://localhost:3000/admin (painel do dono) e http://localhost:3000/dev (área do desenvolvedor).

Testes: `npm test` (precisam de um MongoDB local, ou defina `MONGODB_TEST_URI`; cada teste cria e apaga um banco próprio).

## Configurações (variáveis de ambiente)

| Variável | Para que serve |
| --- | --- |
| `DEV_RESET` | Use `true` uma vez se você esquecer a senha da área do desenvolvedor (veja abaixo). |
| `PORT` | Porta do servidor (padrão 3000). |
| `MONGODB_URI` | Connection string do MongoDB, ex.: `mongodb+srv://usuario:senha@cluster0.xxxxx.mongodb.net/agenda`. O nome depois da última `/` é o nome do banco (padrão `agenda`). |
| `PUBLIC_URL` | Endereço público do site, ex.: `https://minhaagenda.onrender.com`. Usado no login do Google. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Credenciais do Google (passo a passo abaixo). |
| `GOOGLE_CALENDAR_ID` | Opcional. Agenda onde criar os eventos (padrão: a agenda principal do dono). |
| `TZ_ESTABELECIMENTO` | Fuso horário (padrão `America/Sao_Paulo`). |

## Senhas (nada fica no código)

Nenhuma senha fica no código nem no GitHub. Elas são criadas dentro do próprio site e guardadas no banco só como hash (ninguém consegue ler).

**Sua senha (área do desenvolvedor, `/dev`)**
1. Na primeira vez que o servidor sobe, ele mostra no log um **código de instalação** (ex.: `15931A50`).
2. Abra `/dev`, digite o código e crie a sua senha. O código só vale uma vez.

**Senha do dono**
1. Em `/dev`, clique em **Gerar senha provisória**. A senha aparece uma única vez, com botões para copiar a mensagem ou mandar pelo WhatsApp.
2. No primeiro login em `/admin`, o dono é obrigado a criar uma senha só dele. A provisória deixa de funcionar.
3. O dono pode trocar a senha quando quiser no botão **Trocar senha**; ao trocar, os outros aparelhos dele são desconectados.
4. Se o dono esquecer a senha, gere uma nova provisória em `/dev`.

**Senha dos clientes**: o cliente usa o botão **Esqueci minha senha** e recebe um link por e-mail. Para isso funcionar, configure em `/dev` a conta de e-mail que vai mandar as mensagens (veja abaixo). Se o cliente não tiver acesso ao e-mail, o dono ainda pode gerar uma senha provisória na aba **Clientes** do painel.

**Esqueceu a sua senha do `/dev`?** Reinicie o servidor uma vez com `DEV_RESET=true`: um novo código de instalação aparece no log. Depois remova essa variável.

Depois de 10 senhas erradas, o site bloqueia novas tentativas daquele endereço por 15 minutos.

## E-mail de recuperação de senha

Em `/dev`, no quadro **E-mail de recuperação de senha**:

1. Escolha o provedor (Gmail, Outlook ou outro SMTP).
2. Digite o e-mail que vai enviar as mensagens (de preferência um e-mail do estabelecimento).
3. No Gmail, use uma **senha de app**, não a senha normal: ative a verificação em duas etapas na conta Google e crie a senha em https://myaccount.google.com/apppasswords.
4. Clique em **Salvar** e depois em **Enviar teste** para conferir.

A senha do e-mail fica salva no banco do servidor (nunca no código) e não aparece mais na tela depois de salva.

## Conectar ao Google Agenda

Isso é feito **uma vez por quem publica o site**. Depois o dono só aperta "Conectar com Google" no painel.

1. Entre em https://console.cloud.google.com e crie um projeto (ex.: "Agenda").
2. Em **APIs e serviços > Biblioteca**, procure **Google Calendar API** e clique em **Ativar**.
3. Em **APIs e serviços > Tela de permissão OAuth** (ou "Google Auth Platform"):
   - Tipo de usuário: **Externo**.
   - Preencha o nome do app e seu e-mail.
   - Em **Usuários de teste**, adicione o e-mail Gmail do dono do estabelecimento.
4. Em **APIs e serviços > Credenciais > Criar credenciais > ID do cliente OAuth**:
   - Tipo: **Aplicativo da Web**.
   - Em **URIs de redirecionamento autorizados**, coloque: `https://SEU-SITE/api/admin/google/callback` (e `http://localhost:3000/api/admin/google/callback` para testar no computador).
5. Copie o **ID do cliente** e a **Chave secreta** para as variáveis `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` e reinicie o servidor.
6. No painel do dono, aba **Google Agenda**, clique em **Conectar com Google**, escolha a conta e clique em **Permitir**.

Pronto: cada nova reserva vira um evento no Google Agenda do dono (e no celular dele, se o app Google Agenda estiver com a mesma conta). Reservas canceladas ou recusadas são apagadas de lá.

> Enquanto o app estiver em modo "Teste" no Google, só os e-mails cadastrados como usuários de teste conseguem conectar, e o Google pode pedir para conectar de novo a cada 7 dias. Para não ter isso, publique o app na tela de permissão OAuth.

## Publicar na internet

O banco fica no **MongoDB Atlas** (plano grátis M0) e o site no **Render** (plano grátis). Assim as reservas e senhas não se perdem quando o Render reinicia ou faz deploy.

**1. Criar o banco no MongoDB Atlas**
1. Crie uma conta em [mongodb.com/atlas](https://www.mongodb.com/atlas) e crie um cluster **M0 (Free)**. Escolha uma região perto do Render (ex.: AWS / N. Virginia se o Render estiver em Virginia/Ohio).
2. Em **Database Access**, crie um usuário com senha (use só letras e números na senha, para não precisar escapar caracteres na URL).
3. Em **Network Access**, clique em **Add IP Address** e libere `0.0.0.0/0` (o Render grátis não tem IP fixo).
4. Em **Connect > Drivers**, copie a connection string. Troque `<db_password>` pela senha do usuário e coloque o nome do banco antes do `?`, assim: `mongodb+srv://usuario:senha@cluster0.xxxxx.mongodb.net/agenda?retryWrites=true&w=majority`.

**2. Subir o site no Render**
1. **New > Web Service**, conecte este repositório. Plano **Free**.
2. Build command: `npm install`. Start command: `npm start`.
3. Em **Environment**, crie `MONGODB_URI` com a connection string do passo anterior e `PUBLIC_URL` com o endereço do site (ex.: `https://minhaagenda.onrender.com`). Se for usar o Google Agenda, crie também as variáveis do Google.
4. Depois do deploy, veja o código de instalação no **Logs** do Render e abra `/dev` para criar sua senha.

> No plano grátis, o Render "dorme" depois de 15 minutos sem visitas e o primeiro acesso depois disso demora uns 30 a 60 segundos. Os dados ficam guardados no Atlas, nada se perde.

## Como funciona por dentro

- `src/server.js`: inicia o servidor.
- `src/app.js`: rotas da API (site público, painel e Google).
- `src/slots.js`: cálculo dos horários livres.
- `src/google.js`: login com Google (OAuth) e criação/remoção de eventos.
- `src/password.js`: senhas do desenvolvedor e do dono (hash scrypt).
- `src/clients.js`: contas de cliente, "Minhas reservas" e recuperação de senha.
- `src/mail.js`: envio de e-mails (configurado em `/dev`).
- `src/db.js`: conexão com o MongoDB, índices e configurações salvas.
- `public/`: páginas do site (`index.html`), do painel do dono (`admin.html`) e da área do desenvolvedor (`dev.html`).
