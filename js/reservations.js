/**
 * Anonymous visitor reservation manager.
 * Supports:
 * 1) Supabase (recommended shared real-time DB with safe RLS & unreserve RPC)
 * 2) Custom Webhook (Google Apps Script / Cloudflare Worker)
 * 3) Local browser fallback (for local preview before connecting shared storage)
 */

const MY_TOKENS_KEY = 'wishlist_my_reserve_tokens_v1';
const LOCAL_RES_KEY = 'wishlist_local_reservations_v1';

function generateToken() {
  if (window.crypto?.randomUUID) {
    return window.crypto.randomUUID();
  }
  const bytes = window.crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export function loadMyReserveTokens() {
  try {
    const raw = localStorage.getItem(MY_TOKENS_KEY);
    const map = raw ? JSON.parse(raw) : null;
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  } catch {
    return {};
  }
}

function saveMyReserveToken(wishId, token) {
  const map = loadMyReserveTokens();
  if (token) {
    map[wishId] = token;
  } else {
    delete map[wishId];
  }
  try {
    localStorage.setItem(MY_TOKENS_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

export function getMyReserveToken(wishId) {
  return loadMyReserveTokens()[wishId] || '';
}

function loadLocalReservations() {
  try {
    const raw = localStorage.getItem(LOCAL_RES_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveLocalReservations(map) {
  try {
    localStorage.setItem(LOCAL_RES_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

export function getReservationProvider(profile) {
  if (profile?.supabaseUrl?.trim() && profile?.supabaseAnonKey?.trim()) {
    return 'supabase';
  }
  if (profile?.reservationWebhookUrl?.trim()) {
    return 'webhook';
  }
  return 'local';
}

function supabaseHeaders(apiKey) {
  const key = apiKey.trim();
  const headers = {
    apikey: key,
    'Content-Type': 'application/json',
  };
  // Legacy anon JWT keys work in Authorization; new sb_publishable_ keys must only go in apikey
  if (!key.startsWith('sb_')) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

function cleanBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

export async function fetchReservedWishIds(profile) {
  const provider = getReservationProvider(profile);

  if (provider === 'supabase') {
    try {
      const base = cleanBaseUrl(profile.supabaseUrl);
      const res = await fetch(`${base}/rest/v1/reservations?select=wish_id`, {
        headers: supabaseHeaders(profile.supabaseAnonKey),
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        return { ok: false, provider, reservedIds: new Set(), error: `Supabase HTTP ${res.status}` };
      }
      const rows = await res.json();
      if (!Array.isArray(rows) || rows.some((row) => typeof row?.wish_id !== 'string')) {
        return { ok: false, provider, reservedIds: new Set(), error: 'Некорректные данные о бронях' };
      }
      const set = new Set(rows.map((r) => r.wish_id));
      return { ok: true, provider, reservedIds: set };
    } catch {
      return { ok: false, provider, reservedIds: new Set(), error: 'Не удалось загрузить брони из Supabase' };
    }
  }

  if (provider === 'webhook') {
    try {
      const res = await fetch(cleanBaseUrl(profile.reservationWebhookUrl), {
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        return { ok: false, provider, reservedIds: new Set(), error: `Webhook HTTP ${res.status}` };
      }
      const data = await res.json();
      const ids = data?.reservedIds;
      if (data?.ok === false || !Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
        return { ok: false, provider, reservedIds: new Set(), error: 'Некорректные данные о бронях' };
      }
      return { ok: true, provider, reservedIds: new Set(ids) };
    } catch {
      return { ok: false, provider, reservedIds: new Set(), error: 'Не удалось загрузить брони с сервера' };
    }
  }

  const localMap = loadLocalReservations();
  return {
    ok: true,
    provider: 'local',
    reservedIds: new Set(Object.keys(localMap)),
  };
}

// Check browser storage before creating a shared reservation that needs a local key.
function canStoreCancellationKey(wishId) {
  const probe = MY_TOKENS_KEY + ':check';
  try {
    const value = '0'.repeat(wishId.length + 64);
    localStorage.setItem(probe, value);
    const readable = localStorage.getItem(probe) === value;
    localStorage.removeItem(probe);
    return readable;
  } catch {
    return false;
  }
}

export async function reserveWishAnonymously(wishId, profile) {
  if (!canStoreCancellationKey(wishId)) {
    return { ok: false, error: 'Бронь не создана. Разрешите браузеру сохранять данные сайта для отмены брони.' };
  }
  const provider = getReservationProvider(profile);
  const cancelToken = generateToken();

  if (provider === 'supabase') {
    try {
      const base = cleanBaseUrl(profile.supabaseUrl);
      const res = await fetch(`${base}/rest/v1/reservations`, {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        headers: {
          ...supabaseHeaders(profile.supabaseAnonKey),
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({
          wish_id: wishId,
          cancel_token: cancelToken,
        }),
      });

      if (res.status === 409) {
        return {
          ok: false,
          conflict: true,
          error: 'Кто-то только что уже забронировал этот подарок!',
        };
      }
      if (!res.ok) {
        return { ok: false, error: `Ошибка бронирования (${res.status})` };
      }

      return { ok: true, provider, canCancel: saveMyReserveToken(wishId, cancelToken) };
    } catch {
      return { ok: false, error: 'Не удалось подключиться к Supabase для бронирования.' };
    }
  }

  if (provider === 'webhook') {
    try {
      const res = await fetch(cleanBaseUrl(profile.reservationWebhookUrl), {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'reserve',
          wishId,
          cancelToken,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.conflict) {
        return {
          ok: false,
          conflict: true,
          error: 'Кто-то только что уже забронировал этот подарок!',
        };
      }
      if (!res.ok || data?.ok === false) {
        return { ok: false, error: data?.error || 'Не удалось забронировать подарок.' };
      }
      return { ok: true, provider, canCancel: saveMyReserveToken(wishId, cancelToken) };
    } catch {
      return { ok: false, error: 'Ошибка соединения с сервером бронирования.' };
    }
  }

  // Local mode
  const localMap = loadLocalReservations();
  if (localMap[wishId]) {
    return {
      ok: false,
      conflict: true,
      error: 'Этот подарок уже забронирован.',
    };
  }
  localMap[wishId] = { reservedAt: new Date().toISOString() };
  if (!saveLocalReservations(localMap)) return { ok: false, error: 'Не удалось сохранить бронь в этом браузере.' };
  return { ok: true, provider, canCancel: saveMyReserveToken(wishId, cancelToken) };
}

export async function unreserveWishAnonymously(wishId, profile) {
  const provider = getReservationProvider(profile);
  const cancelToken = getMyReserveToken(wishId);
  if (!cancelToken) {
    return { ok: false, error: 'Отменить бронь можно только в браузере, где она была создана.' };
  }

  if (provider === 'supabase') {
    try {
      const base = cleanBaseUrl(profile.supabaseUrl);
      const res = await fetch(`${base}/rest/v1/rpc/unreserve_wish`, {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        headers: supabaseHeaders(profile.supabaseAnonKey),
        body: JSON.stringify({
          p_wish_id: wishId,
          p_token: cancelToken,
        }),
      });
      if (!res.ok) {
        return { ok: false, error: `Не удалось снять бронь (${res.status})` };
      }
      const removed = await res.json();
      if (removed !== true) {
        if (removed === false && getMyReserveToken(wishId) === cancelToken) saveMyReserveToken(wishId, null);
        return { ok: false, error: 'Бронь уже снята или создана с другого устройства.' };
      }
      if (getMyReserveToken(wishId) === cancelToken) saveMyReserveToken(wishId, null);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Ошибка сети при снятии брони.' };
    }
  }

  if (provider === 'webhook') {
    try {
      const res = await fetch(cleanBaseUrl(profile.reservationWebhookUrl), {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'unreserve',
          wishId,
          cancelToken,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        return { ok: false, error: data?.error || 'Не удалось снять бронь.' };
      }
      if (getMyReserveToken(wishId) === cancelToken) saveMyReserveToken(wishId, null);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Ошибка сети при снятии брони.' };
    }
  }

  const localMap = loadLocalReservations();
  delete localMap[wishId];
  if (!saveLocalReservations(localMap)) return { ok: false, error: 'Не удалось снять бронь в этом браузере.' };
  saveMyReserveToken(wishId, null);
  return { ok: true };
}
