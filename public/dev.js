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
    ? 'O dono ainda não criou o acesso. Na primeira vez que ele abrir o site, aparece a tela para ele criar e-mail e senha.'
    : st.ownerTemporary
      ? 'O dono ainda não entrou para trocar a senha provisória.'
      : `O dono já criou a senha dele${st.ownerLogin ? ` (entra pelo site com ${st.ownerLogin})` : ''}. Gere uma nova provisória só se ele esquecer a senha.`;
  $('#gen').textContent = 'Gerar nova senha provisória';
  $('#gen').classList.toggle('hidden', !st.ownerHasPassword);
  window.businessName = st.businessName;
  window.ownerLogin = st.ownerLogin;
  loadEmail();
}

$('#gen').addEventListener('click', async () => {
  if (!confirm('Gerar uma nova senha provisória? A senha atual do dono deixa de funcionar e ele terá que criar outra no próximo login.')) return;
  const { password } = await api('/api/dev/owner-password', { method: 'POST' });
  message = `Olá! Seu acesso ao painel de agendamentos de ${window.businessName}:\n\n${location.origin}/#conta\nE-mail: ${window.ownerLogin}\nSenha provisória: ${password}\n\nEntre pela aba Entrar. No primeiro acesso você vai criar uma senha só sua.`;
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
    await api('/api/dev/setup', { method: 'POST', body: JSON.stringify({ password: $('#setup-pw').value }) });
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

// ---------- E-mail ----------

async function loadEmail() {
  const c = await api('/api/dev/email');
  $('#email-status').innerHTML = c.configured
    ? `✅ Configurado com <strong>${esc(c.user)}</strong>.`
    : '⚠️ Ainda não configurado: o botão "Esqueci minha senha" dos clientes não funciona até você configurar.';
  $('#em-remove').classList.toggle('hidden', !c.configured);
  if (c.configured) {
    $('#em-user').value = c.user;
    $('#em-from').value = c.fromName || '';
    const provider = c.host === 'smtp.gmail.com' ? 'gmail' : c.host === 'smtp-mail.outlook.com' ? 'outlook' : 'outro';
    $('#em-provider').value = provider;
    $('#em-host').value = c.host;
    $('#em-port').value = c.port;
    $('#em-custom').classList.toggle('hidden', provider !== 'outro');
  }
}

$('#em-provider').addEventListener('change', () => {
  $('#em-custom').classList.toggle('hidden', $('#em-provider').value !== 'outro');
});

$('#email-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const provider = $('#em-provider').value;
  try {
    await api('/api/dev/email', {
      method: 'PUT',
      body: JSON.stringify({
        provider,
        host: provider === 'outro' ? $('#em-host').value : '',
        port: provider === 'outro' ? $('#em-port').value : '',
        user: $('#em-user').value,
        pass: $('#em-pass').value,
        fromName: $('#em-from').value,
      }),
    });
    $('#em-pass').value = '';
    showMsg($('#email-msg'), 'Salvo! Clique em "Enviar teste" para conferir.', true);
    loadEmail();
  } catch (err) {
    showMsg($('#email-msg'), err.message, false);
  }
});

$('#em-test').addEventListener('click', async () => {
  const to = prompt('Enviar e-mail de teste para:', $('#em-user').value);
  if (!to) return;
  $('#em-test').disabled = true;
  try {
    await api('/api/dev/email/test', { method: 'POST', body: JSON.stringify({ to }) });
    showMsg($('#email-msg'), `E-mail de teste enviado para ${to}.`, true);
  } catch (err) {
    showMsg($('#email-msg'), err.message, false);
  } finally {
    $('#em-test').disabled = false;
  }
});

$('#em-remove').addEventListener('click', async () => {
  if (!confirm('Remover a configuração de e-mail?')) return;
  await api('/api/dev/email', { method: 'DELETE' });
  ['#em-user', '#em-pass', '#em-from'].forEach((id) => { $(id).value = ''; });
  loadEmail();
});

(async () => {
  const me = await api('/api/dev/me');
  if (!me.setupDone) {
    show('setup');
    if (!me.ownerLoggedIn) {
      $('#setup-intro').innerHTML = 'Para criar a senha da área do desenvolvedor, <a href="/#conta">entre primeiro como dono no site</a> neste navegador e depois volte aqui.';
      $('#setup-form button').disabled = true;
    }
  }
  else if (!me.loggedIn) show('login');
  else loadHome();
})();
