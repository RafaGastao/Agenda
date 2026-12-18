// Painel do dono.
const $ = (sel) => document.querySelector(sel);
const DAY_NAMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function formatDate(dateStr) {
  return new Date(`${dateStr}T12:00:00Z`).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
}

function showMsg(el, text, ok) {
  el.innerHTML = `<div class="msg ${ok ? 'ok' : 'err'}">${esc(text)}</div>`;
  if (ok) setTimeout(() => { el.innerHTML = ''; }, 3000);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.endsWith('/login') && !url.endsWith('/password')) { showLogin(); throw new Error(data.error); }
  if (res.status === 403 && data.mustChange) { showChangePassword(true); throw new Error(data.error); }
  if (!res.ok) throw new Error(data.error || 'Algo deu errado.');
  return data;
}

// ---------- Login e abas ----------

function showLogin() {
  $('#nav').classList.add('hidden');
  document.querySelectorAll('main > section').forEach((s) => s.classList.toggle('hidden', s.id !== 'login'));
}

let forcedChange = false;

function showChangePassword(forced) {
  forcedChange = forced;
  $('#nav').classList.add('hidden');
  document.querySelectorAll('main > section').forEach((s) => s.classList.toggle('hidden', s.id !== 'change-pw'));
  $('#pw-title').textContent = forced ? 'Crie sua senha' : 'Trocar senha';
  $('#pw-intro').textContent = forced
    ? 'Este é seu primeiro acesso. Troque a senha provisória que você recebeu por uma senha só sua.'
    : 'A senha será trocada em todos os aparelhos.';
  $('#pw-cancel').classList.toggle('hidden', forced);
  $('#pw-msg').innerHTML = '';
  ($('#pw-current').value ? $('#pw-new') : $('#pw-current')).focus();
}

$('#open-pw').addEventListener('click', () => showChangePassword(false));
$('#pw-cancel').addEventListener('click', () => showTab('reservas'));

$('#pw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('#pw-new').value !== $('#pw-confirm').value) return showMsg($('#pw-msg'), 'As senhas novas não são iguais.', false);
  try {
    await api('/api/admin/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword: $('#pw-current').value, newPassword: $('#pw-new').value }),
    });
    ['#pw-current', '#pw-new', '#pw-confirm'].forEach((id) => { $(id).value = ''; });
    showTab('reservas');
  } catch (err) {
    showMsg($('#pw-msg'), err.message, false);
  }
});

const loaders = { reservas: loadBookings, expediente: loadSettings, folgas: () => Promise.all([loadBlocked(), loadHolidays()]), clientes: loadClients, google: loadGoogle };

function showTab(name) {
  $('#nav').classList.remove('hidden');
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('main > section').forEach((s) => s.classList.toggle('hidden', s.id !== `tab-${name}`));
  loaders[name]().catch(() => {});
}

document.querySelectorAll('#nav button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: $('#password').value }) });
    if (r.mustChange) $('#pw-current').value = $('#password').value;
    $('#password').value = '';
    if (r.mustChange) showChangePassword(true);
    else showTab('reservas');
  } catch (err) {
    showMsg($('#login-msg'), err.message, false);
  }
});

$('#logout').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST' });
  location.href = '/';
});

// ---------- Reservas ----------

let bizName = '';

/** Link do WhatsApp com mensagem pronta para o cliente. */
function whatsappLink(b, accepted) {
  let digits = String(b.phone).replace(/\D/g, '');
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`; // número brasileiro sem DDI
  const when = `${formatDate(b.date)} às ${b.time}`;
  const text = accepted
    ? `Olá, ${b.name}! Sua reserva em ${bizName} para ${when} está confirmada. Até lá!`
    : `Olá, ${b.name}! Infelizmente não conseguiremos atender em ${when}. Pode escolher outro horário no nosso site?`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

async function loadBookings() {
  const [{ bookings }, info] = await Promise.all([api('/api/admin/bookings'), api('/api/info')]);
  bizName = info.businessName;
  const wrap = $('#bookings');
  if (!bookings.length) { wrap.innerHTML = '<p class="muted">Nenhuma reserva por enquanto.</p>'; return; }
  // Pendentes primeiro, depois por data.
  bookings.sort((a, b) => (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1));
  wrap.innerHTML = bookings.map((b) => {
    const pending = b.status === 'pending';
    return `
    <div class="list-item">
      <div>
        <strong>${formatDate(b.date)} às ${esc(b.time)}</strong>
        ${pending ? '<span class="badge warn">Pendente</span>' : ''}
        ${b.synced ? '<span class="badge">no Google Agenda</span>' : ''}<br>
        ${esc(b.name)} · <a href="tel:${esc(b.phone)}">${esc(b.phone)}</a>
        ${b.notes ? `<br><span class="muted">${esc(b.notes)}</span>` : ''}
        ${pending ? '' : `<br><a href="${esc(whatsappLink(b, true))}" target="_blank" rel="noopener" class="muted">Avisar confirmação no WhatsApp</a>`}
      </div>
      <div style="flex:0;display:flex;flex-direction:column;gap:6px">
        ${pending ? `<button class="btn small" data-accept="${b.id}">Aceitar</button>` : ''}
        <button class="btn small danger" data-cancel="${b.id}" data-pending="${pending ? 1 : ''}">${pending ? 'Recusar' : 'Cancelar'}</button>
      </div>
    </div>`;
  }).join('');
  wrap.querySelectorAll('[data-accept]').forEach((btn) => btn.addEventListener('click', async () => {
    const b = bookings.find((x) => String(x.id) === btn.dataset.accept);
    await api(`/api/admin/bookings/${b.id}/accept`, { method: 'POST' });
    if (confirm('Reserva aceita! Quer avisar o cliente pelo WhatsApp?')) window.open(whatsappLink(b, true), '_blank');
    loadBookings();
  }));
  wrap.querySelectorAll('[data-cancel]').forEach((btn) => btn.addEventListener('click', async () => {
    const b = bookings.find((x) => String(x.id) === btn.dataset.cancel);
    const question = btn.dataset.pending ? 'Recusar esta reserva?' : 'Cancelar esta reserva?';
    if (!confirm(`${question} O horário volta a ficar livre no site.`)) return;
    await api(`/api/admin/bookings/${b.id}`, { method: 'DELETE' });
    if (confirm('Quer avisar o cliente pelo WhatsApp?')) window.open(whatsappLink(b, false), '_blank');
    loadBookings();
  }));
}

// ---------- Expediente ----------

async function loadSettings() {
  const { settings: s } = await api('/api/admin/settings');
  $('#s-name').value = s.businessName;
  $('#s-desc').value = s.description;
  $('#s-address').value = s.address;
  $('#s-phone').value = s.phone;
  $('#s-slot').value = s.slotMinutes;
  $('#s-ahead').value = s.daysAhead;
  $('#s-notice').value = s.minNoticeMinutes;
  $('#s-approval').checked = !!s.requireApproval;
  $('#s-holidays').checked = s.closeOnHolidays !== false;
  // Mostra de segunda a domingo.
  $('#week').innerHTML = [1, 2, 3, 4, 5, 6, 0].map((d) => {
    const w = s.weekly[d];
    return `<tr data-day="${d}">
      <td>${DAY_NAMES[d]}</td>
      <td><input type="checkbox" name="open" ${w.open ? 'checked' : ''}></td>
      <td><input type="time" name="start" value="${esc(w.start)}"></td>
      <td><input type="time" name="end" value="${esc(w.end)}"></td>
      <td><input type="time" name="breakStart" value="${esc(w.breakStart)}"></td>
      <td><input type="time" name="breakEnd" value="${esc(w.breakEnd)}"></td>
    </tr>`;
  }).join('');
}

$('#settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const weekly = {};
  document.querySelectorAll('#week tr').forEach((tr) => {
    const get = (n) => tr.querySelector(`[name="${n}"]`);
    weekly[tr.dataset.day] = {
      open: get('open').checked,
      start: get('start').value,
      end: get('end').value,
      breakStart: get('breakStart').value,
      breakEnd: get('breakEnd').value,
    };
  });
  try {
    await api('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          businessName: $('#s-name').value,
          description: $('#s-desc').value,
          address: $('#s-address').value,
          phone: $('#s-phone').value,
          slotMinutes: Number($('#s-slot').value),
          daysAhead: Number($('#s-ahead').value),
          minNoticeMinutes: Number($('#s-notice').value),
          requireApproval: $('#s-approval').checked,
          closeOnHolidays: $('#s-holidays').checked,
          weekly,
        },
      }),
    });
    showMsg($('#settings-msg'), 'Salvo!', true);
  } catch (err) {
    showMsg($('#settings-msg'), err.message, false);
  }
});

// ---------- Folgas ----------

async function loadBlocked() {
  const { blocked } = await api('/api/admin/blocked');
  const wrap = $('#blocked');
  if (!blocked.length) { wrap.innerHTML = '<p class="muted">Nenhum dia fechado.</p>'; return; }
  wrap.innerHTML = blocked.map((b) => `
    <div class="list-item">
      <div><strong>${formatDate(b.date)}</strong> ${b.reason ? `<span class="muted">· ${esc(b.reason)}</span>` : ''}</div>
      <button class="btn small secondary" data-unblock="${esc(b.date)}">Reabrir</button>
    </div>`).join('');
  wrap.querySelectorAll('[data-unblock]').forEach((btn) => btn.addEventListener('click', async () => {
    await api(`/api/admin/blocked/${btn.dataset.unblock}`, { method: 'DELETE' });
    loadBlocked();
  }));
}

async function loadHolidays() {
  const { closeOnHolidays, holidays } = await api('/api/admin/holidays');
  $('#holidays-intro').textContent = closeOnHolidays
    ? 'Os feriados ficam fechados na agenda. Se quiser atender em algum, toque em Abrir.'
    : 'Você está atendendo nos feriados. Para fechar todos, ligue "Fechar nos feriados nacionais" em Horários de atendimento.';
  const wrap = $('#holidays');
  if (!holidays.length) { wrap.innerHTML = '<p class="muted">Nenhum feriado encontrado.</p>'; return; }
  wrap.innerHTML = holidays.map((h) => `
    <div class="list-item">
      <div><strong>${formatDate(h.date)}</strong> <span class="muted">· ${esc(h.name)}</span><br>
        <span class="badge ${h.closed ? 'muted' : ''}">${h.closed ? 'Fechado' : 'Aberto'}</span></div>
      ${closeOnHolidays ? `<button class="btn small secondary" data-holiday="${esc(h.date)}" data-open="${h.closed ? '1' : ''}">${h.closed ? 'Abrir' : 'Fechar'}</button>` : ''}
    </div>`).join('');
  wrap.querySelectorAll('[data-holiday]').forEach((btn) => btn.addEventListener('click', async () => {
    await api(`/api/admin/holidays/${btn.dataset.holiday}`, { method: 'PUT', body: JSON.stringify({ open: !!btn.dataset.open }) });
    loadHolidays();
  }));
}

$('#block-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  await api('/api/admin/blocked', { method: 'POST', body: JSON.stringify({ date: $('#b-date').value, reason: $('#b-reason').value }) });
  $('#b-date').value = '';
  $('#b-reason').value = '';
  loadBlocked();
});

// ---------- Clientes ----------

function waNumber(phone) {
  let digits = String(phone).replace(/\D/g, '');
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  return digits;
}

async function loadClients() {
  const { clients } = await api('/api/admin/clients');
  const wrap = $('#clients');
  if (!clients.length) { wrap.innerHTML = '<p class="muted">Nenhum cliente criou conta ainda.</p>'; return; }
  wrap.innerHTML = clients.map((c) => `
    <div class="list-item">
      <div>
        <strong>${esc(c.name)}</strong><br>
        <a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>${c.email ? ` · <a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ''}
        <span class="muted"> · ${c.bookings} reserva(s) ativa(s)</span>
      </div>
      <button class="btn small secondary" data-temp="${c.id}">Senha provisória</button>
    </div>`).join('');
  wrap.querySelectorAll('[data-temp]').forEach((btn) => btn.addEventListener('click', async () => {
    if (!confirm('Gerar uma senha provisória? A senha atual do cliente deixa de funcionar.')) return;
    const r = await api(`/api/admin/clients/${btn.dataset.temp}/temp-password`, { method: 'POST' });
    const text = `Olá, ${r.name}! Sua senha provisória para entrar no site de agendamento de ${bizName || 'nosso estabelecimento'} é: ${r.password}\nNo primeiro acesso você vai criar uma senha nova.\n${location.origin}/#conta`;
    $('#client-msg').innerHTML = `<div class="msg ok">Senha provisória de ${esc(r.name)}: <strong style="font-family:monospace;font-size:1.1rem">${esc(r.password)}</strong><br>
      <a href="https://wa.me/${waNumber(r.phone)}?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">Enviar pelo WhatsApp</a></div>`;
  }));
}

// ---------- Google Agenda ----------

async function loadGoogle() {
  const st = await api('/api/admin/google/status');
  const wrap = $('#google-status');
  if (!st.configured) {
    wrap.innerHTML = `<p>A conexão com o Google ainda não foi configurada no servidor.</p>
      <p class="muted">Quem publicou o site precisa definir GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET (veja o README).</p>`;
  } else if (!st.connected) {
    wrap.innerHTML = `<p>Conecte sua conta Google para que cada nova reserva apareça automaticamente no Google Agenda do seu celular.</p>
      <a class="btn" href="/api/admin/google/connect">Conectar com Google</a>`;
  } else {
    wrap.innerHTML = `<p>✅ Conectado. Toda nova reserva vira um evento no seu Google Agenda, e reservas canceladas são removidas de lá.</p>
      <div class="row">
        <div style="flex:0"><button class="btn secondary" id="g-sync">Reenviar pendentes</button></div>
        <div style="flex:0"><button class="btn danger" id="g-disconnect">Desconectar</button></div>
      </div>`;
    $('#g-sync').addEventListener('click', async () => {
      const r = await api('/api/admin/google/sync', { method: 'POST' });
      showMsg($('#google-msg'), r.pending ? `${r.synced} enviadas, ${r.pending} com erro.` : `${r.synced} reservas enviadas.`, !r.pending);
    });
    $('#g-disconnect').addEventListener('click', async () => {
      if (!confirm('Desconectar o Google Agenda? Novas reservas deixarão de aparecer lá.')) return;
      await api('/api/admin/google/disconnect', { method: 'POST' });
      loadGoogle();
    });
  }
}

// ---------- Início ----------

(async () => {
  const params = new URLSearchParams(location.search);
  const g = params.get('google');
  const { loggedIn, mustChange, needsSetup } = await api('/api/admin/me');
  if (needsSetup) { location.href = '/#conta'; return; } // primeiro acesso é feito na página inicial
  if (!loggedIn) return showLogin();
  if (mustChange) return showChangePassword(true);
  if (g) {
    history.replaceState(null, '', '/admin');
    showTab('google');
    const texts = {
      conectado: ['Google Agenda conectado com sucesso!', true],
      cancelado: ['Conexão cancelada.', false],
      erro: ['Não foi possível conectar. Tente de novo.', false],
      'nao-configurado': ['O servidor ainda não tem as credenciais do Google.', false],
    };
    const [text, ok] = texts[g] || texts.erro;
    showMsg($('#google-msg'), text, ok);
  } else {
    showTab('reservas');
  }
})();
