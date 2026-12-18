// Página pública: abas Início e Horários + reserva.
const $ = (sel) => document.querySelector(sel);
const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

let selectedDate = null;
let client = null; // conta do cliente logado (ou null)
let pendingTime = null; // horário escolhido antes de entrar na conta
let ownerNeedsSetup = false; // site novo: o dono ainda não criou o acesso
let ownerLoggedIn = false; // este navegador está no painel do dono

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function showMsg(el, text, ok) {
  el.innerHTML = `<div class="msg ${ok ? 'ok' : 'err'}">${esc(text)}</div>`;
}
let selectedTime = null;

function parts(dateStr) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  return { wd: WEEKDAYS[d.getUTCDay()], day: d.getUTCDate(), month: MONTHS[d.getUTCMonth()] };
}

function formatLong(dateStr) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  return d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
}

async function api(url, options) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Algo deu errado.');
  return data;
}

function showTab(name) {
  document.querySelectorAll('nav.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('main > section').forEach((s) => s.classList.toggle('hidden', s.id !== `tab-${name}`));
  if (name === 'horarios') loadDays();
  if (name === 'conta') renderAccount();
  history.replaceState(null, '', name === 'inicio' ? '/' : `#${name}`);
}

document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.go)));

async function loadInfo() {
  const info = await api('/api/info');
  document.title = `${info.businessName} - Agendamento`;
  $('#biz-name').textContent = info.businessName;
  $('#biz-desc').textContent = info.description;
  $('#biz-contact').textContent = [info.address, info.phone].filter(Boolean).join(' · ');
}

async function loadDays() {
  const { days } = await api('/api/days');
  const wrap = $('#days');
  wrap.innerHTML = '';
  const firstWithSlots = days.find((d) => d.free > 0);
  if (!selectedDate || !days.some((d) => d.date === selectedDate)) selectedDate = (firstWithSlots || days[0]).date;
  for (const d of days) {
    const p = parts(d.date);
    const btn = document.createElement('button');
    btn.className = `day${d.date === selectedDate ? ' active' : ''}${d.free === 0 ? ' full' : ''}`;
    btn.innerHTML = `<small>${p.wd}</small><strong>${p.day}</strong><small>${p.month} · ${d.free === 0 ? (d.holiday ? 'fechado' : 'lotado') : `${d.free} livres`}</small>${d.holiday ? '<small class="holiday">feriado</small>' : ''}`;
    if (d.holiday) btn.title = d.holiday;
    btn.addEventListener('click', () => {
      selectedDate = d.date;
      wrap.querySelectorAll('.day').forEach((el) => el.classList.remove('active'));
      btn.classList.add('active');
      loadSlots();
    });
    wrap.appendChild(btn);
  }
  wrap.querySelector('.day.active')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  loadSlots();
}

async function loadSlots() {
  const { slots, holiday } = await api(`/api/slots?date=${selectedDate}`);
  $('#slots-title').textContent = `Horários de ${formatLong(selectedDate)}${holiday ? ` · Feriado: ${holiday}` : ''}`;
  const wrap = $('#slots');
  wrap.innerHTML = '';
  $('#slots-empty').textContent = holiday && !slots.length ? `Feriado (${holiday}): fechado neste dia.` : 'Nenhum horário disponível neste dia.';
  $('#slots-empty').classList.toggle('hidden', slots.some((s) => s.available));
  for (const s of slots) {
    const btn = document.createElement('button');
    btn.className = 'slot';
    btn.textContent = s.time;
    btn.disabled = !s.available;
    btn.title = s.available ? 'Disponível' : 'Ocupado';
    btn.addEventListener('click', () => openModal(s.time));
    wrap.appendChild(btn);
  }
}

function openModal(time) {
  selectedTime = time;
  $('#modal-when').innerHTML = `<strong>${formatLong(selectedDate)}</strong> às <strong>${time}</strong>`;
  $('#form-msg').innerHTML = '';
  $('#confirm').disabled = false;
  // Precisa estar logado (e sem senha provisória) para reservar.
  const ready = client && !client.mustChange;
  $('#need-login').classList.toggle('hidden', !!ready);
  $('#booking-fields').classList.toggle('hidden', !ready);
  if (ready) $('#as-client').textContent = `Reservando como ${client.name} (${client.phone}).`;
  $('#modal').classList.remove('hidden');
  if (ready) $('#f-notes').focus();
}

function closeModal() {
  $('#modal').classList.add('hidden');
}

document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

$('#booking-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#form-msg');
  $('#confirm').disabled = true;
  try {
    const { booking } = await api('/api/bookings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        date: selectedDate,
        time: selectedTime,
        notes: $('#f-notes').value,
      }),
    });
    msg.innerHTML = booking.status === 'pending'
      ? '<div class="msg ok">Pedido enviado! Seu horário está reservado e aguarda a confirmação do estabelecimento.</div>'
      : '<div class="msg ok">Reserva confirmada! Te esperamos. 😊</div>';
    msg.innerHTML += '<p class="muted">Você pode ver ou cancelar em "Minha conta".</p>';
    $('#f-notes').value = '';
    setTimeout(() => { closeModal(); loadDays(); }, 2500);
  } catch (err) {
    msg.innerHTML = '';
    const div = document.createElement('div');
    div.className = 'msg err';
    div.textContent = err.message;
    msg.appendChild(div);
    $('#confirm').disabled = false;
    loadSlots();
  }
});

// ---------- Minha conta ----------

async function loadMe() {
  ({ client } = await api('/api/client/me'));
  // Dono e cliente podem estar logados juntos: o painel aparece como um link à parte.
  ownerLoggedIn = (await api('/api/admin/me').catch(() => ({}))).loggedIn === true;
  $('#panel-link').classList.toggle('hidden', !ownerLoggedIn);
  $('#tab-conta-btn').textContent = client ? `Minha conta (${client.name.split(' ')[0]})` : 'Entrar';
}

function formatShort(dateStr) {
  return new Date(`${dateStr}T12:00:00Z`).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
}

const STATUS = {
  pending: ['Aguardando confirmação', 'warn'],
  confirmed: ['Confirmada', ''],
  cancelled: ['Cancelada', 'muted'],
  rejected: ['Recusada', 'muted'],
};

/** Depois de entrar: volta para o horário que o cliente tinha escolhido. */
function afterLogin() {
  if (client && !client.mustChange && pendingTime) {
    const time = pendingTime;
    pendingTime = null;
    showTab('horarios');
    openModal(time);
    return true;
  }
  return false;
}

function showAccountPart(part) {
  $('#owner-setup').classList.toggle('hidden', part !== 'owner');
  $('#acc-guest').classList.toggle('hidden', part !== 'guest');
  $('#acc-pw').classList.toggle('hidden', part !== 'pw');
  $('#acc-user').classList.toggle('hidden', part !== 'user');
}

function showPasswordForm(forced) {
  showAccountPart('pw');
  $('#acc-pw-intro').textContent = forced
    ? 'Você entrou com uma senha provisória. Crie uma senha só sua para continuar.'
    : 'Escolha uma nova senha.';
  $('#acc-pw-cancel').classList.toggle('hidden', forced);
  $('#acc-pw-msg').innerHTML = '';
}

async function renderAccount() {
  if (ownerNeedsSetup) return showAccountPart('owner');
  if (!client) return showAccountPart('guest');
  if (client.mustChange) return showPasswordForm(true);
  showAccountPart('user');
  $('#acc-hello').textContent = `Olá, ${client.name}!`;
  $('#acc-phone').textContent = client.phone;
  const { bookings } = await api('/api/client/bookings');
  const wrap = $('#my-bookings');
  if (!bookings.length) { wrap.innerHTML = '<p class="muted">Você ainda não tem reservas.</p>'; return; }
  wrap.innerHTML = bookings.map((b) => {
    const [label, cls] = STATUS[b.status] || [b.status, 'muted'];
    return `<div class="list-item">
      <div>
        <strong>${formatShort(b.date)} às ${esc(b.time)}</strong><br>
        <span class="badge ${cls}">${label}</span>
        ${b.notes ? `<br><span class="muted">${esc(b.notes)}</span>` : ''}
      </div>
      ${b.canCancel ? `<button class="btn small danger" data-cancel="${b.id}">Cancelar</button>` : ''}
    </div>`;
  }).join('');
  wrap.querySelectorAll('[data-cancel]').forEach((btn) => btn.addEventListener('click', async () => {
    if (!confirm('Cancelar esta reserva?')) return;
    try {
      await api(`/api/client/bookings/${btn.dataset.cancel}`, { method: 'DELETE' });
    } catch (err) {
      alert(err.message);
    }
    renderAccount();
  }));
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/client/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: $('#l-login').value, password: $('#l-pw').value }),
    });
    // É o dono: vai direto para o painel dele.
    if (r.owner) { location.href = r.redirect; return; }
    ({ client } = r);
    if (client.mustChange) $('#c-current').value = $('#l-pw').value;
    $('#l-pw').value = '';
    await loadMe();
    if (!afterLogin()) renderAccount();
  } catch (err) {
    showMsg($('#login-msg'), err.message, false);
  }
});

$('#owner-setup').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('#o-pw').value !== $('#o-pw2').value) return showMsg($('#owner-setup-msg'), 'As senhas não são iguais.', false);
  try {
    const r = await api('/api/owner/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        businessName: $('#o-biz').value, address: $('#o-address').value, phone: $('#o-phone').value,
        email: $('#o-email').value, password: $('#o-pw').value,
      }),
    });
    location.href = r.redirect;
  } catch (err) {
    showMsg($('#owner-setup-msg'), err.message, false);
  }
});

$('#register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/client/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: $('#r-name').value, phone: $('#r-phone').value, email: $('#r-email').value, password: $('#r-pw').value }),
    });
    $('#r-pw').value = '';
    await loadMe();
    if (!afterLogin()) renderAccount();
  } catch (err) {
    showMsg($('#register-msg'), err.message, false);
  }
});

$('#acc-pw').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/client/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ currentPassword: $('#c-current').value, newPassword: $('#c-new').value }),
    });
    $('#c-current').value = '';
    $('#c-new').value = '';
    await loadMe();
    if (!afterLogin()) renderAccount();
  } catch (err) {
    showMsg($('#acc-pw-msg'), err.message, false);
  }
});

$('#acc-pw-cancel').addEventListener('click', () => renderAccount());
$('#acc-open-pw').addEventListener('click', () => showPasswordForm(false));
$('#acc-logout').addEventListener('click', async () => {
  await api('/api/client/logout', { method: 'POST' });
  await loadMe();
  renderAccount();
});
$('#go-login').addEventListener('click', () => {
  pendingTime = selectedTime;
  closeModal();
  showTab('conta');
});

// Entrar / Criar conta / Esqueci minha senha (uma tela de cada vez)
const AUTH_TEXT = {
  login: ['Que bom ver você!', 'Entre para reservar e acompanhar seus horários.'],
  register: ['Crie sua conta', 'Leva menos de um minuto.'],
  forgot: ['Esqueceu a senha?', 'Sem problema, a gente te ajuda.'],
};

function showAuth(mode) {
  ['login', 'register', 'forgot'].forEach((m) => $(`#${m}-form`).classList.toggle('hidden', m !== mode));
  $('#auth-switch').classList.toggle('hidden', mode === 'forgot');
  document.querySelectorAll('#auth-switch [data-auth]').forEach((b) => b.classList.toggle('active', b.dataset.auth === mode));
  [$('#auth-title').textContent, $('#auth-sub').textContent] = AUTH_TEXT[mode];
  ['#login-msg', '#register-msg', '#forgot-msg'].forEach((id) => { $(id).innerHTML = ''; });
}

document.querySelectorAll('#auth-switch [data-auth]').forEach((b) => b.addEventListener('click', () => showAuth(b.dataset.auth)));
document.querySelectorAll('[data-auth-go]').forEach((a) => a.addEventListener('click', (e) => {
  e.preventDefault();
  showAuth(a.dataset.authGo);
}));

document.querySelectorAll('.show-pw').forEach((btn) => btn.addEventListener('click', () => {
  const input = document.getElementById(btn.dataset.show);
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  btn.textContent = show ? 'Ocultar' : 'Mostrar';
}));

$('#open-forgot').addEventListener('click', (e) => {
  e.preventDefault();
  showAuth('forgot');
  $('#fg-email').focus();
});

$('#close-forgot').addEventListener('click', (e) => {
  e.preventDefault();
  showAuth('login');
});

$('#forgot-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/client/forgot', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: $('#fg-email').value }),
    });
    showMsg($('#forgot-msg'), r.message, true);
  } catch (err) {
    showMsg($('#forgot-msg'), err.message, false);
  }
});

loadInfo().catch(() => {});
Promise.all([
  loadMe().catch(() => {}),
  api('/api/owner/status').then((r) => { ownerNeedsSetup = r.needsSetup; }).catch(() => {}),
]).finally(() => {
  const tab = location.hash.slice(1);
  // Site acabou de ser publicado: abre direto a tela para o dono criar o acesso.
  if (ownerNeedsSetup) return showTab('conta');
  showTab(['horarios', 'conta'].includes(tab) ? tab : 'inicio');
});
