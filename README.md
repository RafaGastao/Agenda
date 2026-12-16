# Agenda

Site de agendamento de horários. O cliente escolhe um dia e um horário livre na aba **Horários** e faz a reserva. O dono do estabelecimento gerencia tudo por um painel no celular, e cada reserva aparece automaticamente no **Google Agenda** dele.

## O que tem

**Site do cliente** (`/`)
- Aba **Início** com nome, descrição, endereço e telefone do estabelecimento.
- Aba **Horários** com os próximos dias e os horários livres de cada dia. Horários ocupados ou que já passaram aparecem riscados.
- Reserva com nome, telefone e observação. Dois clientes nunca conseguem reservar o mesmo horário.

**Painel do dono** (`/admin`, protegido por senha)
- **Reservas**: lista das próximas reservas, com botões para cancelar, aceitar ou recusar, ligar e avisar o cliente pelo WhatsApp.
- **Horários de atendimento**: dados do estabelecimento, duração de cada horário, antecedência mínima, quantos dias ficam abertos para reserva, expediente de cada dia da semana com pausa para almoço e a opção **Aprovar reservas manualmente**.
- **Folgas**: fechar dias específicos (feriados, férias).
- **Google Agenda**: botão **Conectar com Google**.
- Dá para "instalar" o painel na tela inicial do celular (no navegador, "Adicionar à tela inicial").

**Aprovação manual (ligada por padrão)**: com ela ligada, a reserva chega como *Pendente*, o horário fica segurado, aparece no Google Agenda como "[Pendente] ..." e o dono toca em **Aceitar** ou **Recusar** no painel. Se o dono desligar essa opção, toda reserva é confirmada na hora.

## Rodar no computador

Precisa do [Node.js](https://nodejs.org) 22.13 ou mais novo.

```bash
npm install
ADMIN_PASSWORD=minhasenha npm start
```

Abra http://localhost:3000 (site) e http://localhost:3000/admin (painel).

Testes: `npm test`.

## Configurações (variáveis de ambiente)

| Variável | Para que serve |
| --- | --- |
| `ADMIN_PASSWORD` | Senha **provisória** do painel, que você manda para o dono. **Obrigatório definir ao publicar.** |
| `ADMIN_PASSWORD_RESET` | Use `true` uma vez se o dono esquecer a senha (veja abaixo). |
| `PORT` | Porta do servidor (padrão 3000). |
| `DB_FILE` | Onde salvar o banco SQLite (padrão `data/agenda.db`). |
| `PUBLIC_URL` | Endereço público do site, ex.: `https://minhaagenda.onrender.com`. Usado no login do Google. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Credenciais do Google (passo a passo abaixo). |
| `GOOGLE_CALENDAR_ID` | Opcional. Agenda onde criar os eventos (padrão: a agenda principal do dono). |
| `TZ_ESTABELECIMENTO` | Fuso horário (padrão `America/Sao_Paulo`). |

## Senha do dono

1. Defina `ADMIN_PASSWORD` com uma senha provisória e mande para o dono.
2. No primeiro login em `/admin`, o painel obriga o dono a criar uma senha só dele (mínimo 6 caracteres). A provisória deixa de funcionar.
3. A senha do dono fica guardada só como hash (ninguém consegue ler). Ele pode trocar quando quiser no botão **Trocar senha**; ao trocar, os outros aparelhos são desconectados.

**Esqueceu a senha?** Reinicie o servidor uma vez com `ADMIN_PASSWORD_RESET=true`. A senha provisória (`ADMIN_PASSWORD`) volta a valer e o dono cria uma nova no próximo login. Depois remova essa variável.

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

Qualquer serviço que rode Node.js com um disco persistente serve. Exemplo com o [Render](https://render.com):

1. **New > Web Service**, conecte este repositório.
2. Build command: `npm install`. Start command: `npm start`.
3. Adicione um **Disk** (ex.: montado em `/var/data`) e defina `DB_FILE=/var/data/agenda.db`. Sem disco, as reservas se perdem a cada deploy.
4. Defina `ADMIN_PASSWORD`, `PUBLIC_URL` e as variáveis do Google.

## Como funciona por dentro

- `src/server.js`: inicia o servidor.
- `src/app.js`: rotas da API (site público, painel e Google).
- `src/slots.js`: cálculo dos horários livres.
- `src/google.js`: login com Google (OAuth) e criação/remoção de eventos.
- `src/db.js`: banco SQLite (nativo do Node, sem instalar nada).
- `public/`: páginas do site (`index.html`) e do painel (`admin.html`).
