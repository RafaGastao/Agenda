// Página pública: abas Início e Horários + reserva.
const $ = (sel) => document.querySelector(sel);
const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

let selectedDate = null;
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
    btn.innerHTML = `<small>${p.wd}</small><strong>${p.day}</strong><small>${p.month} · ${d.free === 0 ? 'lotado' : `${d.free} livres`}</small>`;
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
  const { slots } = await api(`/api/slots?date=${selectedDate}`);
  $('#slots-title').textContent = `Horários de ${formatLong(selectedDate)}`;
  const wrap = $('#slots');
  wrap.innerHTML = '';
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
  $('#booking-form').classList.remove('done');
  $('#modal').classList.remove('hidden');
  $('#f-name').focus();
}

function closeModal() {
  $('#modal').classList.add('hidden');
}

$('#cancel').addEventListener('click', closeModal);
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
        name: $('#f-name').value,
        phone: $('#f-phone').value,
        notes: $('#f-notes').value,
      }),
    });
    msg.innerHTML = booking.status === 'pending'
      ? '<div class="msg ok">Pedido enviado! Seu horário está reservado e aguarda a confirmação do estabelecimento.</div>'
      : '<div class="msg ok">Reserva confirmada! Te esperamos. 😊</div>';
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

loadInfo().catch(() => {});
showTab(location.hash === '#horarios' ? 'horarios' : 'inicio');
