// Integração com o Google Agenda: cada reserva vira um evento na agenda do dono.
// Usa a API REST do Google diretamente (OAuth 2.0), sem bibliotecas extras.
const crypto = require('node:crypto');
const { getKv, setKv } = require('./db');
const { TZ, toMinutes, fromMinutes } = require('./slots');

const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3';

function credentials() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

function calendarId() {
  return process.env.GOOGLE_CALENDAR_ID || 'primary';
}

async function status(db) {
  const saved = await getKv(db, 'google');
  return { configured: !!credentials(), connected: !!(saved && saved.refreshToken), calendarId: calendarId() };
}

/** Monta o link para o dono autorizar o acesso à agenda dele. */
async function authUrl(db, redirectUri) {
  const creds = credentials();
  if (!creds) throw new Error('GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET não configurados');
  const state = crypto.randomBytes(16).toString('hex');
  await setKv(db, 'googleOauthState', state);
  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
  return `${AUTH_URL}?${params}`;
}

async function postToken(body) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google OAuth: ${data.error_description || data.error || res.status}`);
  return data;
}

/** Troca o código de autorização pelo refresh token e salva. */
async function handleCallback(db, { code, state, redirectUri }) {
  const expected = await getKv(db, 'googleOauthState');
  if (!expected || state !== expected) throw new Error('Estado inválido; tente conectar de novo.');
  await setKv(db, 'googleOauthState', null);
  const creds = credentials();
  const data = await postToken({
    code,
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
  if (!data.refresh_token) throw new Error('O Google não devolveu refresh token; remova o acesso do app na conta Google e conecte de novo.');
  await setKv(db, 'google', { refreshToken: data.refresh_token });
  cachedToken = { token: data.access_token, expiresAt: Date.now() + (data.expires_in - 60) * 1000 };
}

async function disconnect(db) {
  await setKv(db, 'google', null);
  cachedToken = null;
}

let cachedToken = null;

async function accessToken(db) {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.token;
  const saved = await getKv(db, 'google');
  const creds = credentials();
  if (!saved || !saved.refreshToken || !creds) return null;
  const data = await postToken({
    refresh_token: saved.refreshToken,
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    grant_type: 'refresh_token',
  });
  cachedToken = { token: data.access_token, expiresAt: Date.now() + (data.expires_in - 60) * 1000 };
  return cachedToken.token;
}

async function api(db, method, path, body) {
  const token = await accessToken(db);
  if (!token) return null;
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204 || res.status === 410) return {};
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google Agenda: ${data.error?.message || res.status}`);
  return data;
}

function eventFor(settings, booking) {
  const step = Number(settings.slotMinutes) || 30;
  const endMin = Math.min(toMinutes(booking.time) + step, 23 * 60 + 59);
  return {
    summary: `${booking.status === 'pending' ? '[Pendente] ' : ''}${booking.name} - ${settings.businessName}`,
    description: [
      `Cliente: ${booking.name}`,
      `Telefone: ${booking.phone}`,
      booking.notes ? `Obs.: ${booking.notes}` : '',
      'Reserva feita pelo site.',
    ].filter(Boolean).join('\n'),
    start: { dateTime: `${booking.date}T${booking.time}:00`, timeZone: TZ },
    end: { dateTime: `${booking.date}T${fromMinutes(endMin)}:00`, timeZone: TZ },
    reminders: { useDefault: true },
  };
}

/** Cria o evento da reserva no Google Agenda e guarda o id. Nunca lança erro. */
async function syncBooking(db, settings, booking) {
  try {
    const created = await api(db, 'POST', `/calendars/${encodeURIComponent(calendarId())}/events`, eventFor(settings, booking));
    if (created && created.id) {
      await db.collection('bookings').updateOne({ id: booking.id }, { $set: { google_event_id: created.id } });
      return true;
    }
  } catch (err) {
    console.error(`Falha ao enviar reserva ${booking.id} ao Google Agenda:`, err.message);
  }
  return false;
}

/** Atualiza o evento (ex.: reserva pendente que foi aceita). Nunca lança erro. */
async function updateBooking(db, settings, booking) {
  if (!booking.google_event_id) return syncBooking(db, settings, booking);
  try {
    await api(db, 'PATCH', `/calendars/${encodeURIComponent(calendarId())}/events/${encodeURIComponent(booking.google_event_id)}`, eventFor(settings, booking));
    return true;
  } catch (err) {
    console.error(`Falha ao atualizar reserva ${booking.id} no Google Agenda:`, err.message);
    return false;
  }
}

/** Remove o evento da reserva cancelada. Nunca lança erro. */
async function removeBooking(db, booking) {
  if (!booking.google_event_id) return;
  try {
    await api(db, 'DELETE', `/calendars/${encodeURIComponent(calendarId())}/events/${encodeURIComponent(booking.google_event_id)}`);
  } catch (err) {
    console.error(`Falha ao remover reserva ${booking.id} do Google Agenda:`, err.message);
  }
}

module.exports = { status, authUrl, handleCallback, disconnect, syncBooking, updateBooking, removeBooking, eventFor };
