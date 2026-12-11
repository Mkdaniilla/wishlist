import { parseProductUrl, detectStoreInfo, isSafeHttpUrl, normalizeUrl } from './parser.js';
import {
  detectDefaultRepoConfig,
  saveRepoConfig,
  loadSavedToken,
  saveToken,
  clearSavedToken,
  verifyGitHubAccess,
  fetchWishesFromGitHub,
  saveWishesToGitHub,
  uploadImageToGitHub,
  buildRawAssetFallback,
} from './github.js';
import {
  fetchReservedWishIds,
  reserveWishAnonymously,
  unreserveWishAnonymously,
  getMyReserveToken,
  getReservationProvider,
} from './reservations.js';

const DRAFT_STORAGE_KEY = 'wishlist_local_draft_v1';
const THEME_STORAGE_KEY = 'wishlist_theme_v1';

const PRIORITY_META = {
  high: { label: '🔥 Очень хочу', cls: 'priority-high', weight: 3 },
  medium: { label: '✨ Будет супер', cls: 'priority-medium', weight: 2 },
  low: { label: '💛 Пригодится', cls: 'priority-low', weight: 1 },
};

const STATUS_META = {
  available: { label: 'Свободно', badge: '' },
  reserved: { label: 'Забронировано', badge: '🎀 Забронировано' },
  gifted: { label: 'Подарено', badge: '🎁 Уже подарили' },
};

const OCCASION_EMOJI = [
  { re: /день\s*рожд|др/i, icon: '🎂' },
  { re: /нов(ый|ого)\s*год|рождеств/i, icon: '🎄' },
  { re: /просто\s*так|без\s*повода/i, icon: '✨' },
  { re: /дом|уют|интерьер/i, icon: '🏠' },
  { re: /техник|гаджет|электрон/i, icon: '💻' },
  { re: /книг|хобби|творч/i, icon: '📚' },
  { re: /одежд|стиль|красот/i, icon: '🧣' },
  { re: /путешеств|поездк/i, icon: '🧳' },
  { re: /спорт|здоров/i, icon: '🏃' },
];

const DEFAULT_DATA = {
  profile: {
    title: 'Мой Вишлист',
    ownerName: '',
    subtitle:
      'Собрал здесь идеи подарков, которые искренне порадуют. Любой подарок можно анонимно забронировать в один клик прямо на сайте — чтобы подарки не повторялись!',
    contactNote:
      'Нажмите «Забронировать» на карточке — для остальных подарок станет занятым, а кто именно его выбрал, останется сюрпризом ✨',
    currency: '₽',
    eventLabel: 'Ближайший повод',
    eventDate: '',
    occasions: ['День рождения', 'Новый год', 'Просто так', 'Для дома', 'Техника', 'Книги и хобби'],
    supabaseUrl: '',
    supabaseAnonKey: '',
    reservationWebhookUrl: '',
    parserProxyUrl: '',
  },
  wishes: [],
};

const state = {
  data: structuredClone(DEFAULT_DATA),
  mode: 'public', // 'public' | 'github' | 'draft'
  repoConfig: detectDefaultRepoConfig(),
  token: loadSavedToken(),
  sha: null,
  reservedIds: new Set(),
  reservationProvider: 'local',
  filters: {
    occasion: 'all',
    search: '',
    status: 'all',
    budget: 'all',
    sort: 'custom',
  },
  editingId: null,
  selectedOccasionsInForm: [],
  activeModal: null,
  activeGiftModalId: null,
  lastParsedUrl: '',
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeMediaUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const val = raw.trim();
  if (/^(\.\/)?assets\/[a-zA-Z0-9._/-]+$/.test(val)) return true;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(val)) return true;
  return isSafeHttpUrl(val);
}

function normalizeImagePath(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const val = raw.trim();
  if (!isSafeMediaUrl(val)) return '';
  return val.replace(/^\.\//, '');
}

function getOccasionIcon(name) {
  for (const item of OCCASION_EMOJI) {
    if (item.re.test(name)) return item.icon;
  }
  return '🎁';
}

function formatPrice(price, currency) {
  if (price === null || price === undefined || price === '' || Number.isNaN(Number(price))) {
    return null;
  }
  const num = Math.round(Number(price));
  const formatted = new Intl.NumberFormat('ru-RU').format(num);
  return `${formatted} ${currency || state.data.profile.currency || '₽'}`;
}

function pluralizeDays(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} день`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} дня`;
  return `${n} дней`;
}

function getWishAvailability(wish) {
  const isGifted = wish.status === 'gifted';
  const isOwnerReserved = wish.status === 'reserved';
  const isAnonReserved = state.reservedIds.has(wish.id);
  const isReservedByMe = isAnonReserved && Boolean(getMyReserveToken(wish.id));
  const isTaken = isGifted || isOwnerReserved || isAnonReserved;
  return {
    isGifted,
    isOwnerReserved,
    isAnonReserved,
    isReservedByMe,
    isTaken,
  };
}

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    toast.classList.add('hidden');
  }, 3000);
}

function launchConfetti() {
  const layer = $('confettiLayer');
  const colors = ['#d9623e', '#e59934', '#2c6b57', '#b84863', '#f4c668'];
  for (let i = 0; i < 24; i += 1) {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    piece.style.left = `${10 + Math.random() * 80}%`;
    piece.style.top = `${Math.random() * 25}%`;
    piece.style.background = colors[i % colors.length];
    piece.style.animationDelay = `${Math.random() * 0.25}s`;
    layer.appendChild(piece);
    setTimeout(() => piece.remove(), 1700);
  }
}

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  $('themeIcon').textContent = next === 'dark' ? '☀️' : '🌙';
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // Ignore storage errors
  }
}

function initTheme() {
  let saved = 'light';
  try {
    saved = localStorage.getItem(THEME_STORAGE_KEY) || 'light';
  } catch {
    saved = 'light';
  }
  applyTheme(saved);
}

function mergeDataWithDefaults(raw) {
  const profile = { ...DEFAULT_DATA.profile, ...(raw?.profile || {}) };
  if (!Array.isArray(profile.occasions) || profile.occasions.length === 0) {
    profile.occasions = [...DEFAULT_DATA.profile.occasions];
  }
  const wishes = Array.isArray(raw?.wishes) ? raw.wishes : [];
  return { profile, wishes };
}

function loadDraftFromStorage() {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    return raw ? mergeDataWithDefaults(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function saveDraftToStorage(data) {
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage errors
  }
}

function clearDraftStorage() {
  try {
    localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

async function refreshReservations() {
  const res = await fetchReservedWishIds(state.data.profile);
  state.reservationProvider = res.provider;
  if (res.ok) {
    state.reservedIds = res.reservedIds;
  }
}

async function loadInitialData() {
  const draft = loadDraftFromStorage();
  if (draft) {
    state.data = draft;
    state.mode = 'draft';
    await refreshReservations();
    renderAll();
    return;
  }

  try {
    const res = await fetch(`./data/wishes.json?v=${Math.floor(Date.now() / 30000)}`, {
      cache: 'no-cache',
    });
    if (res.ok) {
      const json = await res.json();
      state.data = mergeDataWithDefaults(json);
    }
  } catch {
    // Keep defaults if offline or missing file
  }

  if (state.token) {
    const check = await verifyGitHubAccess({ ...state.repoConfig, token: state.token });
    if (check.ok) {
      state.repoConfig.branch = check.branch;
      const gh = await fetchWishesFromGitHub({ ...state.repoConfig, token: state.token });
      if (gh.ok && gh.data) {
        state.data = mergeDataWithDefaults(gh.data);
        state.sha = gh.sha;
      }
      state.mode = 'github';
    }
  }

  await refreshReservations();
  renderAll();
}

function attachMediaFallbackHandlers(container) {
  const imgs = container.querySelectorAll('img[data-media-src]');
  imgs.forEach((img) => {
    img.addEventListener('error', () => {
      const orig = img.dataset.mediaSrc || '';
      if (!img.dataset.retriedRaw && orig.startsWith('assets/')) {
        const rawUrl = buildRawAssetFallback(orig, state.repoConfig);
        if (rawUrl) {
          img.dataset.retriedRaw = '1';
          img.src = rawUrl;
          return;
        }
      }
      const storeName = img.dataset.store || 'Подарок';
      const placeholder = document.createElement('div');
      placeholder.className = 'media-placeholder';
      placeholder.innerHTML = `<span class="media-placeholder-emoji">🎁</span><span class="media-placeholder-store">${escapeHtml(
        storeName
      )}</span>`;
      img.replaceWith(placeholder);
    });
  });
}

function renderHero() {
  const { profile, wishes } = state.data;
  const fullTitle = profile.ownerName
    ? `${profile.title} — ${profile.ownerName}`
    : profile.title || 'Мой Вишлист';

  document.title = fullTitle;
  $('topbarBrand').textContent = profile.ownerName ? `Вишлист · ${profile.ownerName}` : profile.title || 'Вишлист';
  $('heroTitle').textContent = fullTitle;
  $('heroSubtitle').textContent = profile.subtitle || DEFAULT_DATA.profile.subtitle;
  $('heroContactNote').textContent = profile.contactNote || DEFAULT_DATA.profile.contactNote;

  const countdownEl = $('countdownPill');
  if (profile.eventDate) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(`${profile.eventDate}T00:00:00`);
    const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
    const eventName = profile.eventLabel || 'Событие';
    if (!Number.isNaN(diffDays)) {
      if (diffDays === 0) {
        countdownEl.textContent = `🎉 ${eventName}: уже сегодня!`;
        countdownEl.classList.remove('hidden');
      } else if (diffDays === 1) {
        countdownEl.textContent = `✨ ${eventName}: уже завтра!`;
        countdownEl.classList.remove('hidden');
      } else if (diffDays > 1) {
        countdownEl.textContent = `🗓️ ${eventName}: через ${pluralizeDays(diffDays)}`;
        countdownEl.classList.remove('hidden');
      } else {
        countdownEl.classList.add('hidden');
      }
    } else {
      countdownEl.classList.add('hidden');
    }
  } else {
    countdownEl.classList.add('hidden');
  }

  const total = wishes.length;
  const free = wishes.filter((w) => !getWishAvailability(w).isTaken).length;
  const taken = total - free;
  $('statTotal').textContent = String(total);
  $('statFree').textContent = String(free);
  $('statGifted').textContent = String(taken);

  $('draftBanner').classList.toggle('hidden', state.mode !== 'draft');
  const adminBtn = $('openAdminBtn');
  const adminLabel = $('adminBtnLabel');
  if (state.mode === 'github') {
    adminBtn.classList.add('is-connected');
    adminLabel.textContent = 'Редактор';
  } else if (state.mode === 'draft') {
    adminBtn.classList.remove('is-connected');
    adminLabel.textContent = 'Черновик';
  } else {
    adminBtn.classList.remove('is-connected');
    adminLabel.textContent = 'Управление';
  }
}

function renderOccasionFilters() {
  const row = $('occasionsFilterRow');
  const occasionsFromWishes = new Set();
  for (const w of state.data.wishes) {
    for (const occ of w.occasions || []) {
      occasionsFromWishes.add(occ);
    }
  }
  const allOccasions = Array.from(new Set([...(state.data.profile.occasions || []), ...occasionsFromWishes]));

  const pills = [
    `<button type="button" class="occasion-pill ${
      state.filters.occasion === 'all' ? 'active' : ''
    }" data-occasion="all">✨ Все поводы</button>`,
    ...allOccasions.map(
      (occ) =>
        `<button type="button" class="occasion-pill ${
          state.filters.occasion === occ ? 'active' : ''
        }" data-occasion="${escapeHtml(occ)}">${getOccasionIcon(occ)} ${escapeHtml(occ)}</button>`
    ),
  ];

  row.innerHTML = pills.join('');
}

function getFilteredWishes() {
  const { occasion, search, status, budget, sort } = state.filters;
  const q = search.trim().toLowerCase();

  let list = state.data.wishes.map((w, idx) => ({ ...w, _index: idx }));

  if (occasion !== 'all') {
    list = list.filter((w) => Array.isArray(w.occasions) && w.occasions.includes(occasion));
  }

  if (status === 'available') {
    list = list.filter((w) => !getWishAvailability(w).isTaken);
  } else if (status === 'taken') {
    list = list.filter((w) => getWishAvailability(w).isTaken);
  }

  if (budget !== 'all') {
    list = list.filter((w) => {
      const p = Number(w.price);
      if (!Number.isFinite(p) || p <= 0) return false;
      if (budget === 'under2k') return p <= 2000;
      if (budget === '2k_10k') return p > 2000 && p <= 10000;
      if (budget === 'over10k') return p > 10000;
      return true;
    });
  }

  if (q) {
    list = list.filter((w) => {
      const hay = `${w.title || ''} ${w.note || ''} ${w.store || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }

  if (sort === 'priority') {
    list.sort((a, b) => {
      const wa = PRIORITY_META[a.priority || 'medium']?.weight || 2;
      const wb = PRIORITY_META[b.priority || 'medium']?.weight || 2;
      return wb - wa || a._index - b._index;
    });
  } else if (sort === 'price_asc') {
    list.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
  } else if (sort === 'price_desc') {
    list.sort((a, b) => (b.price ?? -1) - (a.price ?? -1));
  } else if (sort === 'newest') {
    list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  return list;
}

function renderWishesGrid() {
  const grid = $('wishesGrid');
  const empty = $('emptyState');
  const filtered = getFilteredWishes();

  if (state.data.wishes.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    $('emptyTitle').textContent = 'Список пока пустой';
    $('emptyDesc').textContent =
      'Нажмите кнопку ниже и вставьте ссылку на любой товар — название, фото и цена определятся автоматически!';
    $('emptyActionBtn').textContent = '✨ Добавить первый подарок';
    $('emptyActionBtn').dataset.action = 'open-admin';
    return;
  }

  if (filtered.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    $('emptyTitle').textContent = 'Ничего не нашлось';
    $('emptyDesc').textContent = 'Попробуйте выбрать другой повод, бюджет или очистить поиск.';
    $('emptyActionBtn').textContent = 'Сбросить фильтры';
    $('emptyActionBtn').dataset.action = 'reset-filters';
    return;
  }

  empty.classList.add('hidden');

  const isEditor = state.mode === 'github' || state.mode === 'draft';

  grid.innerHTML = filtered
    .map((wish, idx) => {
      const stagger = Math.min(idx, 12);
      const avail = getWishAvailability(wish);
      const priority = PRIORITY_META[wish.priority || 'medium'] || PRIORITY_META.medium;
      const priceStr = formatPrice(wish.price, wish.currency);
      const safeImage = normalizeImagePath(wish.image);
      const safeLink = isSafeHttpUrl(wish.url) ? wish.url : '';
      const storeLabel = wish.store || (safeLink ? detectStoreInfo(safeLink).name : 'Подарок');

      const mediaHtml = safeImage
        ? `<img src="${escapeHtml(safeImage)}" data-media-src="${escapeHtml(
            safeImage
          )}" data-store="${escapeHtml(storeLabel)}" alt="${escapeHtml(
            wish.title
          )}" loading="lazy" referrerpolicy="no-referrer" />`
        : `<div class="media-placeholder">
             <span class="media-placeholder-emoji">🎁</span>
             <span class="media-placeholder-store">${escapeHtml(storeLabel)}</span>
           </div>`;

      const occasionsHtml = (wish.occasions || [])
        .slice(0, 3)
        .map((occ) => `<span class="wish-tag">${getOccasionIcon(occ)} ${escapeHtml(occ)}</span>`)
        .join('');

      let ribbonText = '';
      if (avail.isGifted) ribbonText = '🎁 Уже подарили';
      else if (avail.isReservedByMe) ribbonText = '✅ Вы забронировали';
      else if (avail.isTaken) ribbonText = '🎀 Забронировано';

      let primaryActionHtml = '';
      if (!avail.isTaken) {
        primaryActionHtml = `<button type="button" class="btn btn-sm btn-primary" data-reserve-wish="${escapeHtml(
          wish.id
        )}">🎁 Я подарю</button>`;
      } else if (avail.isReservedByMe) {
        primaryActionHtml = `<button type="button" class="btn btn-sm btn-secondary" data-unreserve-wish="${escapeHtml(
          wish.id
        )}">Отменить</button>`;
      } else {
        primaryActionHtml = `<button type="button" class="btn btn-sm btn-secondary" data-open-gift="${escapeHtml(
          wish.id
        )}">Подробнее</button>`;
      }

      return `
        <article class="wish-card ${avail.isTaken ? 'is-taken' : ''}" style="--stagger:${stagger}" data-wish-id="${escapeHtml(wish.id)}">
          <div class="wish-media wish-media-clickable" data-open-gift="${escapeHtml(wish.id)}">
            ${mediaHtml}
            <div class="card-badges-top">
              <span class="priority-badge ${priority.cls}">${priority.label}</span>
              ${
                isEditor
                  ? `<button type="button" class="admin-quick-edit" data-edit-wish="${escapeHtml(
                      wish.id
                    )}" title="Редактировать">✏️ Изменить</button>`
                  : ''
              }
            </div>
            ${safeLink || wish.store ? `<span class="store-badge">${escapeHtml(storeLabel)}</span>` : ''}
            ${avail.isTaken ? `<div class="taken-ribbon"><span>${ribbonText}</span></div>` : ''}
          </div>

          <div class="wish-body">
            ${occasionsHtml ? `<div class="wish-occasions">${occasionsHtml}</div>` : ''}
            <h3 class="wish-title wish-media-clickable" data-open-gift="${escapeHtml(wish.id)}">${escapeHtml(
              wish.title
            )}</h3>
            ${wish.note ? `<p class="wish-note">${escapeHtml(wish.note)}</p>` : ''}

            <div class="wish-footer">
              <span class="wish-price ${priceStr ? '' : 'no-price'}">
                ${priceStr ? escapeHtml(priceStr) : 'Цена не указана'}
              </span>
              <div class="wish-actions">
                ${
                  safeLink
                    ? `<a href="${escapeHtml(
                        safeLink
                      )}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-outline" title="Открыть в магазине">↗</a>`
                    : ''
                }
                ${primaryActionHtml}
              </div>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  attachMediaFallbackHandlers(grid);
}

function renderAdminList() {
  const listEl = $('adminWishesList');
  $('adminWishCount').textContent = String(state.data.wishes.length);

  if (state.data.wishes.length === 0) {
    listEl.innerHTML =
      '<p class="muted-text">Здесь появятся ваши подарки. Вставьте первую ссылку в форму выше!</p>';
    return;
  }

  listEl.innerHTML = state.data.wishes
    .map((wish, idx) => {
      const priceStr = formatPrice(wish.price, wish.currency) || 'без цены';
      const avail = getWishAvailability(wish);
      let statusLabel = STATUS_META[wish.status || 'available']?.label || 'Свободно';
      if (avail.isAnonReserved && !avail.isGifted) {
        statusLabel = 'Забронировано гостем';
      }
      const safeImage = normalizeImagePath(wish.image);
      const thumbHtml = safeImage
        ? `<img class="admin-wish-thumb" src="${escapeHtml(safeImage)}" data-media-src="${escapeHtml(
            safeImage
          )}" data-store="${escapeHtml(wish.store || 'Подарок')}" alt="" referrerpolicy="no-referrer" />`
        : '<div class="admin-wish-thumb">🎁</div>';

      return `
        <div class="admin-wish-row" data-admin-id="${escapeHtml(wish.id)}">
          <div class="admin-wish-left">
            ${thumbHtml}
            <div class="admin-wish-info">
              <div class="admin-wish-title">${escapeHtml(wish.title)}</div>
              <div class="admin-wish-meta">${escapeHtml(priceStr)} · ${escapeHtml(
        wish.store || 'без магазина'
      )} · ${escapeHtml(statusLabel)}</div>
            </div>
          </div>
          <div class="admin-wish-actions">
            <button type="button" class="btn btn-sm btn-ghost" data-move-wish="${escapeHtml(
              wish.id
            )}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} title="Поднять выше">↑</button>
            <button type="button" class="btn btn-sm btn-ghost" data-move-wish="${escapeHtml(
              wish.id
            )}" data-dir="1" ${idx === state.data.wishes.length - 1 ? 'disabled' : ''} title="Опустить ниже">↓</button>
            <button type="button" class="btn btn-sm btn-secondary" data-toggle-status="${escapeHtml(
              wish.id
            )}">${wish.status === 'gifted' ? 'Свободно' : '🎁 Подарено'}</button>
            <button type="button" class="btn btn-sm btn-outline" data-edit-wish="${escapeHtml(
              wish.id
            )}">✏️</button>
            <button type="button" class="btn btn-sm btn-danger" data-delete-wish="${escapeHtml(
              wish.id
            )}" title="Удалить">🗑️</button>
          </div>
        </div>
      `;
    })
    .join('');

  attachMediaFallbackHandlers(listEl);
}

function renderOccasionSelectorInForm() {
  const container = $('wishOccasionsSelector');
  const options = state.data.profile.occasions || DEFAULT_DATA.profile.occasions;
  container.innerHTML = options
    .map((occ) => {
      const selected = state.selectedOccasionsInForm.includes(occ);
      return `<button type="button" class="select-chip ${selected ? 'selected' : ''}" data-form-occ="${escapeHtml(
        occ
      )}">${getOccasionIcon(occ)} ${escapeHtml(occ)}</button>`;
    })
    .join('');
}

function fillSettingsForm() {
  const { profile } = state.data;
  $('setTitleInput').value = profile.title || '';
  $('setOwnerInput').value = profile.ownerName || '';
  $('setSubtitleInput').value = profile.subtitle || '';
  $('setCurrencyInput').value = profile.currency || '₽';
  $('setContactNoteInput').value = profile.contactNote || '';
  $('setEventLabelInput').value = profile.eventLabel || '';
  $('setEventDateInput').value = profile.eventDate || '';
  $('setOccasionsInput').value = (profile.occasions || []).join(', ');
  $('setSupabaseUrlInput').value = profile.supabaseUrl || '';
  $('setSupabaseKeyInput').value = profile.supabaseAnonKey || '';
  $('setWebhookUrlInput').value = profile.reservationWebhookUrl || '';
  $('setProxyInput').value = profile.parserProxyUrl || '';

  const provider = getReservationProvider(profile);
  const badge = $('reservationModeBadge');
  if (provider === 'supabase') {
    badge.textContent = '🟢 Supabase (общее для всех)';
    badge.className = 'mode-badge is-shared';
  } else if (provider === 'webhook') {
    badge.textContent = '🟢 Свой Webhook (общее для всех)';
    badge.className = 'mode-badge is-shared';
  } else {
    badge.textContent = '🟡 Локальный режим (только этот браузер)';
    badge.className = 'mode-badge';
  }
}

function renderAdminChrome() {
  const isAuth = state.mode === 'github' || state.mode === 'draft';
  $('adminAuthView').classList.toggle('hidden', isAuth);
  $('adminWorkspaceView').classList.toggle('hidden', !isAuth);
  $('logoutAdminBtn').classList.toggle('hidden', !isAuth);
  $('syncGithubBtn').classList.toggle('hidden', state.mode !== 'github');

  if (state.mode === 'github') {
    $('adminConnectionBadge').textContent = `🟢 Подключено к GitHub: ${state.repoConfig.owner}/${state.repoConfig.repo} (${state.repoConfig.branch})`;
  } else if (state.mode === 'draft') {
    $('adminConnectionBadge').textContent =
      '🟡 Локальный черновик (сохраняется только в этом браузере)';
  } else {
    $('adminConnectionBadge').textContent = 'Войдите с помощью токена GitHub или откройте черновик';
  }

  $('ghOwnerInput').value = state.repoConfig.owner || '';
  $('ghRepoInput').value = state.repoConfig.repo || '';
  $('ghBranchInput').value = state.repoConfig.branch || 'main';
}

function renderAll() {
  renderHero();
  renderOccasionFilters();
  renderWishesGrid();
  renderAdminChrome();
  renderOccasionSelectorInForm();
  renderAdminList();
  fillSettingsForm();
  if (state.activeModal === 'giftModal' && state.activeGiftModalId) {
    populateGiftModal(state.activeGiftModalId);
  }
}

function openModal(modalId) {
  const el = $(modalId);
  el.classList.remove('hidden');
  state.activeModal = modalId;
  document.body.style.overflow = 'hidden';
}

function closeModal(modalId) {
  const el = $(modalId);
  el.classList.add('hidden');
  if (state.activeModal === modalId) {
    state.activeModal = null;
    if (modalId === 'giftModal') state.activeGiftModalId = null;
  }
  document.body.style.overflow = '';
}

async function handleReserveAction(wishId) {
  const wish = state.data.wishes.find((w) => w.id === wishId);
  if (!wish) return;

  const res = await reserveWishAnonymously(wishId, state.data.profile);
  if (!res.ok) {
    if (res.conflict) {
      await refreshReservations();
      renderAll();
    }
    showToast(res.error || 'Не удалось забронировать подарок');
    return;
  }

  state.reservedIds.add(wishId);
  renderAll();
  launchConfetti();
  showToast(`Вы анонимно забронировали «${wish.title}» 🎁`);
}

async function handleUnreserveAction(wishId) {
  const res = await unreserveWishAnonymously(wishId, state.data.profile);
  if (!res.ok) {
    showToast(res.error || 'Не удалось снять бронь');
    return;
  }

  state.reservedIds.delete(wishId);
  renderAll();
  showToast('Бронь снята — подарок снова свободен ✨');
}

function populateGiftModal(wishId) {
  const wish = state.data.wishes.find((w) => w.id === wishId);
  if (!wish) return;
  state.activeGiftModalId = wishId;

  const avail = getWishAvailability(wish);
  const safeImage = normalizeImagePath(wish.image);
  const safeLink = isSafeHttpUrl(wish.url) ? wish.url : '';
  const storeLabel = wish.store || (safeLink ? detectStoreInfo(safeLink).name : 'Подарок');
  const priceStr = formatPrice(wish.price, wish.currency) || 'Цена не указана';

  const mediaEl = $('giftModalMedia');
  if (safeImage) {
    mediaEl.innerHTML = `<img src="${escapeHtml(safeImage)}" data-media-src="${escapeHtml(
      safeImage
    )}" data-store="${escapeHtml(storeLabel)}" alt="${escapeHtml(
      wish.title
    )}" referrerpolicy="no-referrer" />`;
    attachMediaFallbackHandlers(mediaEl);
  } else {
    mediaEl.innerHTML = `<div class="media-placeholder">
      <span class="media-placeholder-emoji">🎁</span>
      <span class="media-placeholder-store">${escapeHtml(storeLabel)}</span>
    </div>`;
  }

  const priority = PRIORITY_META[wish.priority || 'medium'] || PRIORITY_META.medium;
  const badges = [`<span class="priority-badge ${priority.cls}">${priority.label}</span>`];
  if (avail.isGifted) badges.push('<span class="wish-tag">🎁 Уже подарили</span>');
  else if (avail.isReservedByMe) badges.push('<span class="wish-tag">✅ Вы забронировали</span>');
  else if (avail.isTaken) badges.push('<span class="wish-tag">🎀 Забронировано</span>');

  for (const occ of wish.occasions || []) {
    badges.push(`<span class="wish-tag">${getOccasionIcon(occ)} ${escapeHtml(occ)}</span>`);
  }
  $('giftModalBadges').innerHTML = badges.join('');

  $('giftModalTitle').textContent = wish.title;
  $('giftModalPrice').textContent = priceStr;
  $('giftModalStore').textContent = storeLabel ? `· ${storeLabel}` : '';

  const noteEl = $('giftModalNote');
  if (wish.note) {
    noteEl.textContent = `💬 Пожелание: ${wish.note}`;
    noteEl.classList.remove('hidden');
  } else {
    noteEl.classList.add('hidden');
  }

  const descEl = $('giftModalDesc');
  if (wish.description) {
    descEl.textContent = wish.description;
    descEl.classList.remove('hidden');
  } else {
    descEl.classList.add('hidden');
  }

  const statusBadge = $('giftReserveStatusBadge');
  const reserveBtn = $('modalReserveBtn');
  const unreserveBtn = $('modalUnreserveBtn');

  if (!avail.isTaken) {
    statusBadge.classList.add('hidden');
    reserveBtn.classList.remove('hidden');
    unreserveBtn.classList.add('hidden');
    $('giftReserveHint').textContent =
      'Отметьте подарок в один клик — другие гости увидят, что он уже занят, а автор списка не узнает, кто именно его подарит.';
  } else if (avail.isReservedByMe) {
    statusBadge.textContent = '✅ Вы анонимно забронировали этот подарок';
    statusBadge.className = 'reserve-status-pill is-mine';
    reserveBtn.classList.add('hidden');
    unreserveBtn.classList.remove('hidden');
    $('giftReserveHint').textContent =
      'Бронь закреплена за вашим браузером. Если планы поменялись, её можно отменить в любой момент.';
  } else {
    statusBadge.textContent = avail.isGifted
      ? '🎁 Этот подарок уже подарили'
      : '🎀 Кто-то уже забронировал этот подарок';
    statusBadge.className = 'reserve-status-pill is-taken';
    reserveBtn.classList.add('hidden');
    unreserveBtn.classList.add('hidden');
    $('giftReserveHint').textContent =
      'Посмотрите другие свободные идеи из списка — наверняка там есть что-то классное!';
  }

  reserveBtn.onclick = () => handleReserveAction(wish.id);
  unreserveBtn.onclick = () => handleUnreserveAction(wish.id);

  const storeBtn = $('giftStoreLinkBtn');
  if (safeLink) {
    storeBtn.href = safeLink;
    storeBtn.classList.remove('hidden');
  } else {
    storeBtn.classList.add('hidden');
  }
}

function openGiftModal(wishId) {
  populateGiftModal(wishId);
  openModal('giftModal');
}

function updateImagePreview(urlOrPath) {
  const box = $('wishImagePreviewBox');
  const clean = normalizeImagePath(urlOrPath);
  if (!clean) {
    box.innerHTML =
      '<span class="muted-text small">Подсказка: можно скопировать картинку товара в буфер и нажать <strong>Ctrl+V</strong> прямо здесь.</span>';
    return;
  }
  box.innerHTML = `<img src="${escapeHtml(clean)}" data-media-src="${escapeHtml(
    clean
  )}" data-store="Превью" alt="Превью" referrerpolicy="no-referrer" />
  <span class="muted-text small">Изображение прикреплено. Можно заменить ссылкой или новым фото.</span>`;
  attachMediaFallbackHandlers(box);
}

function resetWishForm() {
  state.editingId = null;
  state.lastParsedUrl = '';
  $('wishForm').reset();
  $('wishCurrencyInput').value = state.data.profile.currency || '₽';
  $('wishPriorityInput').value = 'medium';
  $('wishStatusInput').value = 'available';
  $('wishFormHeading').textContent = '✨ Добавить подарок по ссылке';
  $('saveWishBtn').textContent = '💾 Сохранить подарок';
  $('cancelEditBtn').classList.add('hidden');
  $('parseStatusBox').classList.add('hidden');
  $('wishFormFeedback').classList.add('hidden');
  state.selectedOccasionsInForm = [];
  renderOccasionSelectorInForm();
  updateImagePreview('');
}

function startEditingWish(wishId) {
  const wish = state.data.wishes.find((w) => w.id === wishId);
  if (!wish) return;

  state.editingId = wish.id;
  state.lastParsedUrl = wish.url || '';
  $('wishFormHeading').textContent = '✏️ Редактировать подарок';
  $('saveWishBtn').textContent = '💾 Обновить подарок';
  $('cancelEditBtn').classList.remove('hidden');

  $('wishUrlInput').value = wish.url || '';
  $('wishTitleInput').value = wish.title || '';
  $('wishPriceInput').value = wish.price ?? '';
  $('wishCurrencyInput').value = wish.currency || state.data.profile.currency || '₽';
  $('wishStoreInput').value = wish.store || '';
  $('wishImageInput').value = wish.image || '';
  $('wishPriorityInput').value = wish.priority || 'medium';
  $('wishStatusInput').value = wish.status || 'available';
  $('wishNoteInput').value = wish.note || '';

  state.selectedOccasionsInForm = Array.isArray(wish.occasions) ? [...wish.occasions] : [];
  renderOccasionSelectorInForm();
  updateImagePreview(wish.image || '');
  switchAdminTab('wishes');
  openModal('adminModal');
  $('wishForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function persistChanges(commitMessage) {
  if (state.mode === 'github') {
    const res = await saveWishesToGitHub(
      { ...state.repoConfig, token: state.token },
      state.data,
      commitMessage,
      state.sha
    );
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    state.sha = res.sha;
    return { ok: true };
  }

  if (state.mode === 'draft') {
    saveDraftToStorage(state.data);
    return { ok: true };
  }

  return { ok: false, error: 'Сначала войдите в панель управления.' };
}

async function runUrlRecognition(force = false) {
  const raw = $('wishUrlInput').value.trim();
  if (!raw) return;

  const clean = normalizeUrl(raw);
  if (!clean) {
    const box = $('parseStatusBox');
    box.textContent = 'Похоже, это не ссылка. Введите адрес вида https://...';
    box.className = 'parse-status is-error';
    return;
  }

  if (!force && clean === state.lastParsedUrl) return;
  state.lastParsedUrl = clean;
  $('wishUrlInput').value = clean;

  const btn = $('parseUrlBtn');
  const btnText = $('parseBtnText');
  const box = $('parseStatusBox');

  btn.disabled = true;
  btnText.textContent = '⏳ Читаю...';
  box.textContent = 'Ищу название, фото и цену на странице товара...';
  box.className = 'parse-status';

  const parsed = await parseProductUrl(clean, {
    customProxyUrl: state.data.profile.parserProxyUrl || '',
  });

  btn.disabled = false;
  btnText.textContent = '🪄 Распознать';

  if (!parsed.ok) {
    box.textContent = parsed.error;
    box.className = 'parse-status is-error';
    return;
  }

  if (parsed.store) $('wishStoreInput').value = parsed.store;
  if (parsed.title) $('wishTitleInput').value = parsed.title;
  if (parsed.price !== null) $('wishPriceInput').value = String(parsed.price);
  if (parsed.currency) $('wishCurrencyInput').value = parsed.currency;
  if (parsed.image) {
    $('wishImageInput').value = parsed.image;
    updateImagePreview(parsed.image);
  }

  box.textContent = parsed.statusMessage;
  box.className = `parse-status ${parsed.blocked || !parsed.image ? 'is-warn' : 'is-success'}`;
}

async function handleImageUploadOrPaste(fileOrBlob, nameHint = 'gift') {
  if (!fileOrBlob) return;

  if (state.mode === 'github') {
    const box = $('wishImagePreviewBox');
    box.innerHTML = '<span class="muted-text small">⏳ Сжимаю и загружаю фото в GitHub...</span>';
    const res = await uploadImageToGitHub({ ...state.repoConfig, token: state.token }, fileOrBlob, nameHint);
    if (!res.ok) {
      showToast(res.error || 'Не удалось загрузить картинку');
      updateImagePreview($('wishImageInput').value);
      return;
    }
    $('wishImageInput').value = res.path;
    updateImagePreview(res.path);
    showToast('Фото загружено в репозиторий!');
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = String(reader.result || '');
    if (isSafeMediaUrl(dataUrl)) {
      $('wishImageInput').value = dataUrl;
      updateImagePreview(dataUrl);
      showToast('Фото добавлено в черновик!');
    } else {
      showToast('Поддерживаются PNG, JPEG, WebP или GIF');
    }
  };
  reader.readAsDataURL(fileOrBlob);
}

function switchAdminTab(tabName) {
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.adminTab === tabName);
  });
  $('tabWishes').classList.toggle('hidden', tabName !== 'wishes');
  $('tabSettings').classList.toggle('hidden', tabName !== 'settings');
}

function downloadWishesJson() {
  const blob = new Blob([JSON.stringify(state.data, null, 2) + '\n'], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'wishes.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function bindEvents() {
  const heroGiftBtn = $('heroGiftBtn');
  if (heroGiftBtn) {
    heroGiftBtn.addEventListener('click', () => {
      heroGiftBtn.classList.add('is-popped');
      launchConfetti();
      setTimeout(() => heroGiftBtn.classList.remove('is-popped'), 750);
    });
  }

  $('themeToggleBtn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  $('sharePageBtn').addEventListener('click', async () => {
    const url = window.location.href.split('#')[0];
    try {
      await navigator.clipboard.writeText(url);
      showToast('Ссылка на вишлист скопирована!');
    } catch {
      showToast('Скопируйте адрес из строки браузера');
    }
  });

  const openAdmin = () => {
    renderAdminChrome();
    openModal('adminModal');
  };

  $('openAdminBtn').addEventListener('click', openAdmin);
  $('footerAdminBtn').addEventListener('click', openAdmin);
  $('bannerAdminBtn').addEventListener('click', () => {
    state.mode = 'public';
    renderAdminChrome();
    openModal('adminModal');
  });

  $('discardDraftBtn').addEventListener('click', async () => {
    clearDraftStorage();
    state.mode = 'public';
    state.data = structuredClone(DEFAULT_DATA);
    await loadInitialData();
    showToast('Черновик сброшен');
  });

  $('occasionsFilterRow').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-occasion]');
    if (!btn) return;
    state.filters.occasion = btn.dataset.occasion;
    renderOccasionFilters();
    renderWishesGrid();
  });

  $('searchInput').addEventListener('input', (e) => {
    state.filters.search = e.target.value;
    renderWishesGrid();
  });

  $('statusFilter').addEventListener('change', (e) => {
    state.filters.status = e.target.value;
    renderWishesGrid();
  });

  $('budgetFilter').addEventListener('change', (e) => {
    state.filters.budget = e.target.value;
    renderWishesGrid();
  });

  $('sortSelect').addEventListener('change', (e) => {
    state.filters.sort = e.target.value;
    renderWishesGrid();
  });

  $('emptyActionBtn').addEventListener('click', (e) => {
    const action = e.currentTarget.dataset.action;
    if (action === 'reset-filters') {
      state.filters = { occasion: 'all', search: '', status: 'all', budget: 'all', sort: 'custom' };
      $('searchInput').value = '';
      $('statusFilter').value = 'all';
      $('budgetFilter').value = 'all';
      $('sortSelect').value = 'custom';
      renderOccasionFilters();
      renderWishesGrid();
    } else {
      openAdmin();
    }
  });

  // Grid clicks
  $('wishesGrid').addEventListener('click', (e) => {
    const editBtn = e.target.closest('[data-edit-wish]');
    if (editBtn) {
      e.stopPropagation();
      startEditingWish(editBtn.dataset.editWish);
      return;
    }

    const reserveBtn = e.target.closest('[data-reserve-wish]');
    if (reserveBtn) {
      handleReserveAction(reserveBtn.dataset.reserveWish);
      return;
    }

    const unreserveBtn = e.target.closest('[data-unreserve-wish]');
    if (unreserveBtn) {
      handleUnreserveAction(unreserveBtn.dataset.unreserveWish);
      return;
    }

    const openBtn = e.target.closest('[data-open-gift]');
    if (openBtn) {
      openGiftModal(openBtn.dataset.openGift);
    }
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.activeModal) {
      closeModal(state.activeModal);
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      openAdmin();
    }
  });

  $('githubAuthForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const owner = $('ghOwnerInput').value.trim();
    const repo = $('ghRepoInput').value.trim();
    const branch = $('ghBranchInput').value.trim() || 'main';
    const token = $('ghTokenInput').value.trim();
    const remember = $('rememberTokenCheck').checked;

    const errBox = $('ghAuthError');
    const btn = $('connectGithubBtn');
    errBox.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Проверяю доступ...';

    const check = await verifyGitHubAccess({ owner, repo, branch, token });
    if (!check.ok) {
      btn.disabled = false;
      btn.textContent = 'Подключиться и открыть';
      errBox.textContent = check.error;
      errBox.classList.remove('hidden');
      return;
    }

    state.repoConfig = { owner, repo, branch: check.branch };
    state.token = token;
    saveRepoConfig(state.repoConfig);
    saveToken(token, remember);

    const draft = loadDraftFromStorage();
    const remote = await fetchWishesFromGitHub({ ...state.repoConfig, token });
    if (remote.ok && remote.data) {
      state.sha = remote.sha;
      const remoteMerged = mergeDataWithDefaults(remote.data);
      if (draft && draft.wishes.length > 0) {
        const existingIds = new Set(remoteMerged.wishes.map((w) => w.id));
        const newFromDraft = draft.wishes.filter((w) => !existingIds.has(w.id));
        state.data = {
          profile: remoteMerged.wishes.length === 0 ? draft.profile : remoteMerged.profile,
          wishes: [...newFromDraft, ...remoteMerged.wishes],
        };
        const synced = await saveWishesToGitHub(
          { ...state.repoConfig, token },
          state.data,
          'Sync draft wishlist to GitHub',
          state.sha
        );
        if (synced.ok) {
          state.sha = synced.sha;
          clearDraftStorage();
        }
      } else {
        state.data = remoteMerged;
        clearDraftStorage();
      }
    } else if (draft) {
      state.data = draft;
    }

    state.mode = 'github';
    btn.disabled = false;
    btn.textContent = 'Подключиться и открыть';
    $('ghTokenInput').value = '';
    await refreshReservations();
    renderAll();
    showToast(`Подключено к ${owner}/${repo}!`);
  });

  $('enterDraftModeBtn').addEventListener('click', () => {
    state.mode = 'draft';
    saveDraftToStorage(state.data);
    renderAll();
    showToast('Открыт режим локального черновика');
  });

  $('logoutAdminBtn').addEventListener('click', () => {
    clearSavedToken();
    state.token = '';
    state.sha = null;
    if (state.mode === 'github') {
      state.mode = 'public';
    }
    resetWishForm();
    renderAll();
    showToast('Вы вышли из панели управления');
  });

  $('syncGithubBtn').addEventListener('click', async () => {
    if (state.mode !== 'github') return;
    const remote = await fetchWishesFromGitHub({ ...state.repoConfig, token: state.token });
    if (remote.ok && remote.data) {
      state.data = mergeDataWithDefaults(remote.data);
      state.sha = remote.sha;
      await refreshReservations();
      renderAll();
      showToast('Список обновлён из GitHub');
    } else {
      showToast(remote.error || 'Не удалось обновить');
    }
  });

  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchAdminTab(btn.dataset.adminTab));
  });

  $('parseUrlBtn').addEventListener('click', () => runUrlRecognition(true));
  $('wishUrlInput').addEventListener('paste', () => {
    setTimeout(() => runUrlRecognition(false), 60);
  });
  $('wishUrlInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runUrlRecognition(true);
    }
  });

  $('wishImageInput').addEventListener('input', (e) => updateImagePreview(e.target.value));
  $('wishImageFileInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleImageUploadOrPaste(file, $('wishTitleInput').value || 'gift');
    e.target.value = '';
  });

  $('wishForm').addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const file = item.getAsFile();
        if (file) handleImageUploadOrPaste(file, $('wishTitleInput').value || 'gift');
        return;
      }
    }
  });

  $('wishOccasionsSelector').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-form-occ]');
    if (!chip) return;
    const occ = chip.dataset.formOcc;
    if (state.selectedOccasionsInForm.includes(occ)) {
      state.selectedOccasionsInForm = state.selectedOccasionsInForm.filter((x) => x !== occ);
    } else {
      state.selectedOccasionsInForm.push(occ);
    }
    renderOccasionSelectorInForm();
  });

  $('cancelEditBtn').addEventListener('click', resetWishForm);

  $('wishForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('wishTitleInput').value.trim();
    if (!title) return;

    const rawUrl = $('wishUrlInput').value.trim();
    const cleanUrl = rawUrl ? normalizeUrl(rawUrl) || '' : '';
    const rawPrice = $('wishPriceInput').value.trim();
    const price = rawPrice === '' ? null : Math.max(0, Math.round(Number(rawPrice)));
    const image = normalizeImagePath($('wishImageInput').value);

    const wishPayload = {
      id: state.editingId || `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      title,
      url: cleanUrl,
      price: Number.isFinite(price) ? price : null,
      currency: $('wishCurrencyInput').value || state.data.profile.currency || '₽',
      store: $('wishStoreInput').value.trim() || (cleanUrl ? detectStoreInfo(cleanUrl).name : ''),
      image,
      occasions: [...state.selectedOccasionsInForm],
      priority: $('wishPriorityInput').value || 'medium',
      status: $('wishStatusInput').value || 'available',
      note: $('wishNoteInput').value.trim(),
      createdAt:
        (state.editingId && state.data.wishes.find((w) => w.id === state.editingId)?.createdAt) ||
        new Date().toISOString(),
    };

    const previousWishes = structuredClone(state.data.wishes);
    if (state.editingId) {
      const idx = state.data.wishes.findIndex((w) => w.id === state.editingId);
      if (idx !== -1) state.data.wishes[idx] = wishPayload;
    } else {
      state.data.wishes.unshift(wishPayload);
    }

    const saveBtn = $('saveWishBtn');
    const feedback = $('wishFormFeedback');
    feedback.classList.add('hidden');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Сохраняю...';

    const saved = await persistChanges(
      state.editingId ? `Update wish: ${title}` : `Add wish: ${title}`
    );

    saveBtn.disabled = false;
    if (!saved.ok) {
      state.data.wishes = previousWishes;
      saveBtn.textContent = state.editingId ? '💾 Обновить подарок' : '💾 Сохранить подарок';
      feedback.textContent = saved.error;
      feedback.className = 'inline-alert error';
      return;
    }

    resetWishForm();
    renderAll();
    launchConfetti();
    showToast(
      state.mode === 'github'
        ? 'Подарок сохранён в GitHub! На сайте обновится через ~20 сек.'
        : 'Подарок сохранён в черновик!'
    );
  });

  $('adminWishesList').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-wish]');
    if (editBtn) {
      startEditingWish(editBtn.dataset.editWish);
      return;
    }

    const delBtn = e.target.closest('[data-delete-wish]');
    if (delBtn) {
      const id = delBtn.dataset.deleteWish;
      const target = state.data.wishes.find((w) => w.id === id);
      if (!target) return;
      const prev = structuredClone(state.data.wishes);
      state.data.wishes = state.data.wishes.filter((w) => w.id !== id);
      const saved = await persistChanges(`Remove wish: ${target.title}`);
      if (!saved.ok) {
        state.data.wishes = prev;
        showToast(saved.error);
        return;
      }
      renderAll();
      showToast('Подарок удалён');
      return;
    }

    const toggleBtn = e.target.closest('[data-toggle-status]');
    if (toggleBtn) {
      const id = toggleBtn.dataset.toggleStatus;
      const item = state.data.wishes.find((w) => w.id === id);
      if (!item) return;
      const prevStatus = item.status;
      item.status = item.status === 'gifted' ? 'available' : 'gifted';
      const saved = await persistChanges(`Toggle status for: ${item.title}`);
      if (!saved.ok) {
        item.status = prevStatus;
        showToast(saved.error);
        return;
      }
      renderAll();
      showToast(item.status === 'gifted' ? 'Отмечено как подаренное 🎁' : 'Снова свободно ✨');
      return;
    }

    const moveBtn = e.target.closest('[data-move-wish]');
    if (moveBtn) {
      const id = moveBtn.dataset.moveWish;
      const dir = Number(moveBtn.dataset.dir);
      const idx = state.data.wishes.findIndex((w) => w.id === id);
      const nextIdx = idx + dir;
      if (idx < 0 || nextIdx < 0 || nextIdx >= state.data.wishes.length) return;
      const prev = structuredClone(state.data.wishes);
      [state.data.wishes[idx], state.data.wishes[nextIdx]] = [
        state.data.wishes[nextIdx],
        state.data.wishes[idx],
      ];
      const saved = await persistChanges('Reorder wishlist items');
      if (!saved.ok) {
        state.data.wishes = prev;
        showToast(saved.error);
        return;
      }
      renderAll();
    }
  });

  $('exportJsonBtn').addEventListener('click', downloadWishesJson);

  $('copySqlBtn').addEventListener('click', async () => {
    const sql = $('supabaseSqlCode').textContent || '';
    try {
      await navigator.clipboard.writeText(sql);
      showToast('SQL-код для Supabase скопирован!');
    } catch {
      showToast('Скопируйте SQL-код вручную');
    }
  });

  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const prevProfile = structuredClone(state.data.profile);

    const occasionsList = $('setOccasionsInput')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    state.data.profile = {
      title: $('setTitleInput').value.trim() || 'Мой Вишлист',
      ownerName: $('setOwnerInput').value.trim(),
      subtitle: $('setSubtitleInput').value.trim(),
      currency: $('setCurrencyInput').value || '₽',
      contactNote: $('setContactNoteInput').value.trim(),
      eventLabel: $('setEventLabelInput').value.trim(),
      eventDate: $('setEventDateInput').value,
      occasions: occasionsList.length > 0 ? occasionsList : [...DEFAULT_DATA.profile.occasions],
      supabaseUrl: $('setSupabaseUrlInput').value.trim(),
      supabaseAnonKey: $('setSupabaseKeyInput').value.trim(),
      reservationWebhookUrl: $('setWebhookUrlInput').value.trim(),
      parserProxyUrl: $('setProxyInput').value.trim(),
    };

    const btn = $('saveSettingsBtn');
    const feedback = $('settingsFeedback');
    feedback.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Сохраняю...';

    const saved = await persistChanges('Update wishlist settings');
    btn.disabled = false;
    btn.textContent = '💾 Сохранить настройки';

    if (!saved.ok) {
      state.data.profile = prevProfile;
      feedback.textContent = saved.error;
      feedback.className = 'inline-alert error';
      return;
    }

    await refreshReservations();
    feedback.textContent =
      state.mode === 'github'
        ? 'Настройки сохранены в GitHub!'
        : 'Настройки сохранены в черновике!';
    feedback.className = 'inline-alert success';
    renderAll();
  });
}

function init() {
  initTheme();
  bindEvents();
  loadInitialData();

  if (window.location.hash === '#admin') {
    renderAdminChrome();
    openModal('adminModal');
  }
}

init();
