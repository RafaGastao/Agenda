// Área do desenvolvedor: primeiro acesso, login e senha provisória do dono.
const $ = (sel) => document.querySelector(sel);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function showMsg(el, text, ok) {
  el.innerHTML = `<div class="msg ${ok ? 'ok' : 'err'}">${esc(text)}</div>`;
  if (ok) setTimeout(() => { el.innerHTML = ''; }, 3000);
}

async function api(url, options = {}) {
  const res = await fetch(url, { ...options, headers: options.body ? { 'content-type': 'application/json' } : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Algo deu errado.');
  return data;
}

function show(id) {
  document.querySelectorAll('main > section').forEach((s) => s.classList.toggle('hidden', s.id !== id));
}

let message = '';

async function loadHome() {
  show('home');
  const st = await api('/api/dev/status');
  $('#owner-status').textContent = !st.ownerHasPassword
    ? 'O dono ainda não tem senha. Gere uma senha provisória e envie para ele.'
    : st.ownerTemporary
      ? 'O dono ainda não entrou para trocar a senha provisória.'
      : 'O dono já criou a senha dele. Gere uma nova provisória só se ele esquecer a senha.';
  $('#gen').textContent = st.ownerHasPassword ? 'Gerar nova senha provisória' : 'Gerar senha provisória';
  window.businessName = st.businessName;
}

$('#gen').addEventListener('click', async () => {
  if (!confirm('Gerar uma nova senha provisória? A senha atual do dono deixa de funcionar e ele terá que criar outra no próximo login.')) return;
  const { password } = await api('/api/dev/owner-password', { method: 'POST' });
  const panel = `${location.origin}/admin`;
  message = `Olá! Seu acesso ao painel de agendamentos de ${window.businessName}:\n\n${panel}\nSenha provisória: ${password}\n\nNo primeiro acesso você vai criar uma senha só sua.`;
  $('#gen-pw').textContent = password;
  $('#whats').href = `https://wa.me/?text=${encodeURIComponent(message)}`;
  $('#gen-result').classList.remove('hidden');
  loadHome();
});

$('#copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(message);
  $('#copy').textContent = 'Copiado!';
  setTimeout(() => { $('#copy').textContent = 'Copiar mensagem'; }, 2000);
});

$('#setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('#setup-pw').value !== $('#setup-pw2').value) return showMsg($('#setup-msg'), 'As senhas não são iguais.', false);
  try {
    await api('/api/dev/setup', { method: 'POST', body: JSON.stringify({ code: $('#setup-code').value, password: $('#setup-pw').value }) });
    loadHome();
  } catch (err) {
    showMsg($('#setup-msg'), err.message, false);
  }
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/dev/login', { method: 'POST', body: JSON.stringify({ password: $('#login-pw').value }) });
    $('#login-pw').value = '';
    loadHome();
  } catch (err) {
    showMsg($('#login-msg'), err.message, false);
  }
});

$('#logout').addEventListener('click', async () => {
  await api('/api/dev/logout', { method: 'POST' });
  $('#gen-result').classList.add('hidden');
  show('login');
});

$('#pw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/dev/password', { method: 'POST', body: JSON.stringify({ currentPassword: $('#pw-current').value, newPassword: $('#pw-new').value }) });
    $('#pw-current').value = '';
    $('#pw-new').value = '';
    showMsg($('#pw-msg'), 'Senha trocada.', true);
  } catch (err) {
    showMsg($('#pw-msg'), err.message, false);
  }
});

(async () => {
  const me = await api('/api/dev/me');
  if (!me.setupDone) show('setup');
  else if (!me.loggedIn) show('login');
  else loadHome();
})();
