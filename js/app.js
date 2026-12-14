import { mergeCatalog, same, describeChanges, validCatalog } from './catalog.js';
import {
  parseProductUrl,
  productUrlFromText,
  productKey,
  detectStoreInfo,
  isSafeHttpUrl,
  normalizeUrl,
  buildSpatialWatermark,
  isWishlistExtensionInstalled,
} from './parser.js?v=20261214f';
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
} from './github.js?v=20261214c';
import {
  fetchReservedWishIds,
  reserveWishAnonymously,
  unreserveWishAnonymously,
  getMyReserveToken,
  getReservationProvider,
} from './reservations.js?v=20261214d';
import { processBlobForCutout, tryCutoutRemoteImageUrl } from './cutout.js';
import { buildBookmarkletCode } from './bookmarklet.js';

const DRAFT_STORAGE_KEY = 'wishlist_local_draft_v1';
const THEME_STORAGE_KEY = 'wishlist_theme_v1';

const PRIORITY_META = {
  high: { label: '🔥 Очень хочу', cls: 'priority-high', weight: 3 },
  medium: { label: '✨ Будет супер', cls: 'priority-medium', weight: 2 },
  low: { label: '💛 Пригодится', cls: 'priority-low', weight: 1 },
};

const OCCASION_EMOJI = [
  { re: /день\s*рожд|др/i, icon: '🎂' },
  { re: /нов(ый|ого)\s*год|рождеств/i, icon: '🎄' },
  { re: /просто\s*так|без\s*повода/i, icon: '✨' },
  { re: /дом|уют|интерьер/i, icon: '🏠' },
  { re: /техник|гаджет|электрон/i, icon: '💻' },
  { re: /книг|хобби|творч|вело|спорт/i, icon: '🚴' },
];

const DEFAULT_DATA = {
  profile: {
    title: 'Вишлист Даниила',
    ownerName: '',
    subtitle:
      'Собрал здесь идеи подарков, которые искренне порадуют. Листайте вниз и бронируйте понравившийся подарок анонимно в один клик — чтобы подарки не повторялись!',
    contactNote:
      'Нажмите «Я подарю» на карточке — подарок отметится как занятый, а кто именно его выбрал, останется сюрпризом ✨',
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
  reservationsReady: false,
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
  activeSlideIndex: 0,
  transitionTimer: null,
  currentImageIsCutout: false,
  pendingPrefill: null,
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

function formatPriceParts(price, currency) {
  if (price === null || price === undefined || price === '' || Number.isNaN(Number(price))) {
    return null;
  }
  const num = Math.round(Number(price));
  return {
    num: new Intl.NumberFormat('ru-RU').format(num),
    curr: currency || state.data.profile.currency || '₽',
  };
}

function formatPrice(price, currency) {
  const parts = formatPriceParts(price, currency);
  return parts ? `${parts.num} ${parts.curr}` : null;
}

function getWishAvailability(wish) {
  const isGifted = wish.status === 'gifted';
  const isOwnerReserved = wish.status === 'reserved';
  const isUnknown = !state.reservationsReady && !isGifted && !isOwnerReserved;
  const isAnonReserved = state.reservationsReady && state.reservedIds.has(wish.id);
  const isReservedByMe = !isGifted && isAnonReserved && Boolean(getMyReserveToken(wish.id));
  const isTaken = isGifted || isOwnerReserved || isAnonReserved;
  return { isGifted, isOwnerReserved, isAnonReserved, isReservedByMe, isTaken, isUnknown };
}

function isCutoutImage(wish) {
  if (wish?.isCutout === true) return true;
  const img = String(wish?.image || '');
  if (/^data:image\/(webp|png);base64,/i.test(img)) return true;
  if (/\.png(\?|$)/i.test(img)) return true;
  return false;
}

function getWatermarkPair(wish) {
  if (wish?.watermark && String(wish.watermark).trim()) {
    const parts = String(wish.watermark).trim().split(/\s+/);
    if (parts.length >= 2) return [parts[0].toUpperCase(), parts.slice(1).join(' ').toUpperCase()];
    return [parts[0].toUpperCase(), (wish.store || 'GIFT').toUpperCase()];
  }
  return buildSpatialWatermark(wish?.title || '', wish?.store || '');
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
  const colors = ['#ef5b36', '#f0b24f', '#42b883', '#ffffff', '#ff8b6b'];
  for (let i = 0; i < 28; i += 1) {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    piece.style.left = `${8 + Math.random() * 84}%`;
    piece.style.top = `${Math.random() * 24}%`;
    piece.style.background = colors[i % colors.length];
    piece.style.animationDelay = `${Math.random() * 0.25}s`;
    layer.appendChild(piece);
    setTimeout(() => piece.remove(), 1700);
  }
}

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  $('themeToggleBtn').setAttribute('aria-pressed', String(next === 'dark'));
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

let draftSnapshot = null;
let draftBase = null;

function loadDraftFromStorage() {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!validCatalog(parsed)) throw new Error();
    draftSnapshot = raw;
    draftBase = validCatalog(parsed.base) ? parsed.base : null;
    return mergeDataWithDefaults(parsed);
  } catch {
    showToast('Черновик недоступен. Проверьте хранилище браузера.');
    return null;
  }
}

function saveDraftToStorage(data) {
  try {
    if (localStorage.getItem(DRAFT_STORAGE_KEY) !== draftSnapshot) {
      return { ok: false, error: 'Черновик изменён в другой вкладке. Скопируйте правки и обновите страницу.' };
    }
    const raw = JSON.stringify({ ...data, base: draftBase });
    localStorage.setItem(DRAFT_STORAGE_KEY, raw);
    draftSnapshot = raw;
    return { ok: true };
  } catch {
    return { ok: false, error: 'Не удалось записать черновик. Проверьте свободное место в браузере.' };
  }
}

function clearDraftStorage() {
  try {
    if (localStorage.getItem(DRAFT_STORAGE_KEY) !== draftSnapshot) return false;
    localStorage.removeItem(DRAFT_STORAGE_KEY);
    draftSnapshot = draftBase = null;
    return true;
  } catch {
    // Ignore
  }
}

let reservationReadId = 0;
let reservationBusy = false;

async function refreshReservations() {
  const requestId = ++reservationReadId;
  const { profile } = state.data;
  const res = await fetchReservedWishIds(profile);
  if (requestId !== reservationReadId || profile !== state.data.profile) return false;
  const changed = res.ok !== state.reservationsReady ||
    res.reservedIds.size !== state.reservedIds.size ||
    [...res.reservedIds].some((id) => !state.reservedIds.has(id));
  state.reservationProvider = res.provider;
  state.reservationsReady = res.ok;
  state.reservedIds = res.reservedIds;
  return changed;
}

// Reservation updates must not reset an open editor, its settings or the current gift.
function renderReservationChanges() {
  const active = $('spatialFeed').querySelector('.is-active');
  const id = active?.dataset.wishId;
  const scrollTop = active?.scrollTop;
  const idx = getFeedWishes().findIndex((wish) => wish.id === id);
  if (idx >= 0) state.activeSlideIndex = idx;
  renderSpatialFeed();
  if (idx >= 0) $('spatialFeed').querySelector('.is-active').scrollTop = scrollTop;
  renderOverviewModal();
  renderAdminList();
}

let checkingReservations = false;
async function checkReservationUpdates() {
  if (!reservationReadId || document.hidden || reservationBusy || checkingReservations) return;
  checkingReservations = true;
  try {
    if (await refreshReservations()) renderReservationChanges();
  } finally {
    checkingReservations = false;
  }
}

async function loadInitialData() {
  const draft = loadDraftFromStorage();
  if (draft) {
    state.data = draft;
    state.mode = 'draft';
    await refreshReservations();
    renderAll();
    await applyPendingPrefillIfReady();
    return;
  }

  try {
    const res = await fetch(`./data/wishes.json?v=${Date.now()}`, {
      cache: 'no-store',
    });
    if (res.ok) {
      const json = await res.json();
      state.data = mergeDataWithDefaults(json);
    }
  } catch {
    // Keep defaults
  }

  if (state.token) {
    const check = await verifyGitHubAccess({ ...state.repoConfig, token: state.token });
    if (check.ok) {
      state.repoConfig.branch = check.branch;
      const gh = await fetchWishesFromGitHub({ ...state.repoConfig, token: state.token });
      if (gh.ok && gh.data) {
        state.data = mergeDataWithDefaults(gh.data);
        state.sha = gh.sha;
        state.mode = 'github';
      } else {
        showToast(gh.error || 'Не удалось получить актуальный список с GitHub.');
      }
    }
  }

  await refreshReservations();
  renderAll();
  await applyPendingPrefillIfReady();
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
      const placeholder = document.createElement('div');
      placeholder.className = 'preview-empty-hint';
      placeholder.textContent = `🎁 ${img.dataset.store || 'Подарок'}`;
      img.replaceWith(placeholder);
    });
  });
}

function getFilteredWishes() {
  const { occasion, search, status, budget, sort } = state.filters;
  const q = search.trim().toLowerCase();

  let list = state.data.wishes.map((w, idx) => ({ ...w, _index: idx }));

  if (occasion !== 'all') {
    list = list.filter((w) => Array.isArray(w.occasions) && w.occasions.includes(occasion));
  }

  if (status === 'available') {
    list = state.reservationsReady ? list.filter((w) => !getWishAvailability(w).isTaken) : [];
  } else if (status === 'mine') {
    list = list.filter((w) => getWishAvailability(w).isReservedByMe);
  } else if (status === 'taken') {
    list = list.filter((w) => getWishAvailability(w).isTaken);
  }

  if (budget !== 'all') {
    list = list.filter((w) => {
      const p = Number(w.price);
      if (budget === 'unknown') return !Number.isFinite(p) || p <= 0;
      if (!Number.isFinite(p) || p <= 0) return false;
      if (budget === 'under2k') return p <= 2000;
      if (budget === '2k_10k') return p > 2000 && p <= 10000;
      if (budget === 'over10k') return p > 10000;
      return true;
    });
  }

  if (q) {
    list = list.filter((w) => {
      const hay = `${w.title || ''} ${w.note || ''} ${w.description || ''} ${w.store || ''}`.toLowerCase();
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

function renderTopbar() {
  const { profile, wishes } = state.data;
  const name = profile.ownerName || 'Даниил Михайлов';
  const caption = profile.title === 'Вишлист Даниила' ? 'Вишлист' : profile.title || 'Вишлист';
  document.title = `${name} · ${caption}`;
  $('topbarBrand').textContent = name;
  $('brandCaption').textContent = caption;
  $('overviewCountLabel').textContent = `Список (${wishes.length})`;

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

  const row = $('occasionsFilterRow');
  const occSet = new Set();
  for (const w of wishes) {
    for (const o of w.occasions || []) occSet.add(o);
  }
  if (occSet.size === 0) {
    for (const o of (profile.occasions || []).slice(0, 3)) occSet.add(o);
  }
  const options = $('occasionFilter');
  options.replaceChildren(new Option('Все поводы', 'all'), ...Array.from(occSet, o => new Option(o, o)));
  options.value = state.filters.occasion;
  const list = Array.from(occSet);
  row.innerHTML = [
    `<button type="button" class="occasion-pill ${
      state.filters.occasion === 'all' ? 'active' : ''
    }" data-occasion="all">Все</button>`,
    ...list.map(
      (o) =>
        `<button type="button" class="occasion-pill ${
          state.filters.occasion === o ? 'active' : ''
        }" data-occasion="${escapeHtml(o)}">${escapeHtml(o)}</button>`
    ),
  ].join('');
}

function renderWelcomeSlide(isFilteredEmpty = false) {
  const { profile } = state.data;
  const unavailable = isFilteredEmpty && !state.reservationsReady && state.filters.status !== 'all';
  const fullTitle = profile.ownerName
    ? `${profile.title} — ${profile.ownerName}`
    : profile.title || 'Вишлист Даниила';

  const allTaken = isFilteredEmpty && state.reservationsReady &&
    ['all', 'available'].includes(state.filters.status) && state.data.wishes.every(w => getWishAvailability(w).isTaken);
  const btnText = allTaken ? 'ОТКРЫТЬ СПИСОК' : isFilteredEmpty ? 'СБРОСИТЬ ФИЛЬТРЫ' : '✨ ДОБАВИТЬ ПЕРВЫЙ ПОДАРОК';
  const btnAction = allTaken ? 'overview' : isFilteredEmpty ? 'reset-filters' : 'open-admin';

  return `
    <section class="spatial-slide is-visible" data-slide-index="0">
      <div class="slide-stage-grid">
        <article class="glass-product-card">
          <div class="card-top-bar">
            <span class="card-priority-pill">✨ Пространственный вишлист</span>
            <div class="card-top-icons">
              <button type="button" class="circle-icon-btn" data-hero-confetti="1" title="Праздничное конфетти">🎉</button>
            </div>
          </div>

          <h1 class="glass-title">${escapeHtml(fullTitle)}</h1>
          <p class="glass-price no-price">${
            allTaken ? 'Все подарки уже выбраны' :
            unavailable ? 'Не удалось проверить брони' :
              isFilteredEmpty ? 'По текущим фильтрам ничего не нашлось' : 'Пока нет добавленных подарков'
          }</p>
          <p class="glass-desc">${escapeHtml(
            allTaken ? 'В списке можно посмотреть свои брони и отменить их.' :
            unavailable ? 'Проверьте подключение и попробуйте снова.' :
            state.filters.status === 'mine' ? 'Здесь видны брони, сделанные в этом браузере.' :
            isFilteredEmpty
              ? 'Попробуйте выбрать другой повод или очистить поиск.'
              : profile.subtitle || DEFAULT_DATA.profile.subtitle
          )}</p>

          <div class="glass-specs-matrix">
            ${(profile.occasions || [])
              .slice(0, 6)
              .map(
                (occ, idx) =>
                  `<span class="glass-chip ${idx === 0 ? 'is-highlighted' : ''}">${getOccasionIcon(
                    occ
                  )} ${escapeHtml(occ)}</span>`
              )
              .join('')}
          </div>

          ${unavailable ? '<button type="button" class="cta-pill-dark" data-retry-reservations>Проверить снова</button>' : ''}
          <button type="button" class="cta-pill-dark" data-welcome-action="${btnAction}">
            ${btnText}
          </button>
        </article>

        <div class="spatial-product-stage">
          <div class="spatial-watermark" aria-hidden="true">
            <span class="wm-outline">WISH</span>
            <span class="wm-solid">LIST</span>
          </div>

          <button type="button" class="hero-gift-stage-btn" id="heroGiftBtn" title="Нажмите для конфетти!" aria-label="Анимированная коробка подарка">
            <svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <linearGradient id="boxGrad" x1="20" y1="45" x2="100" y2="108" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#EB7B55"/>
                  <stop offset="1" stop-color="#C94F2D"/>
                </linearGradient>
                <linearGradient id="ribbonGrad" x1="50" y1="20" x2="72" y2="108" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#F8C86A"/>
                  <stop offset="1" stop-color="#E59934"/>
                </linearGradient>
              </defs>
              <g class="gift-peek-glow">
                <circle cx="60" cy="46" r="18" fill="rgba(255, 207, 94, 0.52)"/>
                <path d="M60 30L63.8 39.5L73.5 40.3L66 46.8L68.4 56.5L60 51.2L51.6 56.5L54 46.8L46.5 40.3L56.2 39.5L60 30Z" fill="#FFE082"/>
              </g>
              <rect x="24" y="49" width="72" height="54" rx="12" fill="url(#boxGrad)"/>
              <rect x="53" y="49" width="14" height="54" fill="url(#ribbonGrad)"/>
              <g class="gift-lid">
                <rect x="19" y="34" width="82" height="19" rx="7" fill="#E06741"/>
                <rect x="53" y="34" width="14" height="19" fill="url(#ribbonGrad)"/>
                <path d="M59 35C49 20 34 20 33 28C32 35 47 36 59 35Z" fill="#F5B851"/>
                <path d="M61 35C71 20 86 20 87 28C88 35 73 36 61 35Z" fill="#F5B851"/>
                <circle cx="60" cy="34" r="5.5" fill="#FCE09B"/>
              </g>
            </svg>
          </button>

          <div class="table-halo-ring"></div>
        </div>
      </div>
    </section>
  `;
}

// The overview retains unavailable cards. The default carousel only offers free gifts.
function getFeedWishes() {
  const wishes = getFilteredWishes();
  return state.filters.status === 'all' ? wishes.filter(w => !getWishAvailability(w).isTaken) : wishes;
}

function renderSpatialFeed() {
  const feed = $('spatialFeed');
  const rail = $('verticalSlideRail');
  const dotsEl = $('railDots');
  const filtered = getFeedWishes();
  const isEditor = state.mode === 'github' || state.mode === 'draft';

  if (state.data.wishes.length === 0) {
    feed.innerHTML = renderWelcomeSlide(false);
    feed.querySelector('.spatial-slide')?.classList.add('is-active');
    rail.classList.add('hidden');
    bindSlideDynamicEvents(feed);
    return;
  }

  if (filtered.length === 0) {
    feed.innerHTML = renderWelcomeSlide(true);
    feed.querySelector('.spatial-slide')?.classList.add('is-active');
    rail.classList.add('hidden');
    bindSlideDynamicEvents(feed);
    return;
  }

  const safeActive = Math.max(0, Math.min(filtered.length - 1, state.activeSlideIndex));
  state.activeSlideIndex = safeActive;
  $('roomBackdrop').style.setProperty('--slide-idx', String(safeActive));

  feed.innerHTML = filtered
    .map((wish, idx) => {
      const avail = getWishAvailability(wish);
      const priority = PRIORITY_META[wish.priority || 'medium'] || PRIORITY_META.medium;
      const priceParts = formatPriceParts(wish.price, wish.currency);
      const safeImage = normalizeImagePath(wish.image);
      const safeLink = (!avail.isTaken || avail.isReservedByMe) && isSafeHttpUrl(wish.url) ? wish.url : '';
      const storeLabel = wish.store || (safeLink ? detectStoreInfo(safeLink).name : '');
      const [wmTop, wmBottom] = getWatermarkPair(wish);
      const cutout = isCutoutImage(wish);

      let topStatusHtml = '';
      let ctaHtml = `<button type="button" class="cta-pill-dark" data-reserve-wish="${escapeHtml(
        wish.id
      )}">🎁 Я ПОДАРЮ · ЗАБРОНИРОВАТЬ</button>`;
      let takenBadgeHtml = '';

      if (avail.isGifted) {
        topStatusHtml = '<span class="card-status-pill is-taken">🎁 Подарено</span>';
        ctaHtml =
          '<button type="button" class="cta-pill-dark is-taken" disabled>🎁 УЖЕ ПОДАРЕНО</button>';
        takenBadgeHtml = '<div class="taken-floating-badge">🎁 Уже подарили</div>';
      } else if (avail.isUnknown) {
        topStatusHtml = '<span class="card-status-pill is-taken">Бронь не проверена</span>';
        ctaHtml = '<button type="button" class="cta-pill-dark" data-retry-reservations>Проверить бронь снова</button>';
      } else if (avail.isReservedByMe) {
        topStatusHtml = '<span class="card-status-pill is-mine">✅ Ваша бронь</span>';
        ctaHtml = `<button type="button" class="cta-pill-dark is-mine" data-unreserve-wish="${escapeHtml(
          wish.id
        )}">✅ ВЫ ЗАБРОНИРОВАЛИ · ОТМЕНИТЬ</button>`;
        takenBadgeHtml = '<div class="taken-floating-badge">✅ Вы забронировали</div>';
      } else if (avail.isTaken) {
        topStatusHtml = '<span class="card-status-pill is-taken">🎀 Занято</span>';
        ctaHtml =
          '<button type="button" class="cta-pill-dark is-taken" disabled>🎀 ЗАБРОНИРОВАНО</button>';
        takenBadgeHtml = '<div class="taken-floating-badge">🎀 Забронировано</div>';
      }

      const productMediaHtml = safeImage
        ? `<div class="floating-product-wrap ${cutout ? 'is-cutout' : 'is-framed'}">
             <img class="floating-product-img" src="${escapeHtml(safeImage)}" data-media-src="${escapeHtml(
               safeImage
             )}" data-store="${escapeHtml(storeLabel || 'Подарок')}" alt="${escapeHtml(
               wish.title
             )}" loading="lazy" referrerpolicy="no-referrer" />
           </div>`
        : `<button type="button" class="hero-gift-stage-btn" data-hero-confetti="1" title="Подарок">
             <svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg">
               <rect x="24" y="49" width="72" height="54" rx="12" fill="#E06741"/>
               <rect x="53" y="49" width="14" height="54" fill="#F5B851"/>
               <g class="gift-lid">
                 <rect x="19" y="34" width="82" height="19" rx="7" fill="#EB7B55"/>
                 <rect x="53" y="34" width="14" height="19" fill="#F8C86A"/>
               </g>
             </svg>
           </button>`;

      return `
        <section class="spatial-slide ${idx === safeActive ? 'is-active' : ''} ${
          avail.isTaken ? 'is-taken' : ''
        }" data-slide-index="${idx}" data-wish-id="${escapeHtml(wish.id)}">
          <div class="slide-stage-grid">
            <article class="glass-product-card">
              <div class="card-top-bar">
                <div class="card-top-pills">
                  <span class="card-priority-pill ${priority.cls}">${priority.label}</span>
                  ${topStatusHtml}
                </div>
                <div class="card-top-icons">
                  ${state.mode === 'draft' ? '' : `<button type="button" class="circle-icon-btn" data-share-gift="${escapeHtml(wish.id)}" title="Скопировать ссылку на подарок" aria-label="Скопировать ссылку на подарок">
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M12 15V3m-5 5 5-5 5 5M5 13v7h14v-7"/>
                    </svg></button>`}

                  ${
                    isEditor
                      ? `<button type="button" class="circle-icon-btn" data-edit-wish="${escapeHtml(
                          wish.id
                        )}" title="Редактировать">✏️</button>`
                      : ''
                  }
                  ${
                    safeLink
                      ? `<a href="${escapeHtml(
                          safeLink
                        )}" target="_blank" rel="noopener noreferrer" class="circle-icon-btn" title="Открыть в магазине">↗</a>`
                      : ''
                  }
                </div>
              </div>

              <h1 class="glass-title">${escapeHtml(wish.title)}</h1>

              <div class="glass-price-row">
                ${
                  priceParts
                    ? `<div class="glass-price-pill">
                         <span class="price-num">${escapeHtml(priceParts.num)}</span>
                         <span class="price-curr">${escapeHtml(priceParts.curr)}</span>
                       </div>`
                    : '<span class="glass-price no-price">Цена по ссылке</span>'
                }
                ${storeLabel ? `<span class="glass-store-meta">${escapeHtml(storeLabel)}</span>` : ''}
              </div>

              ${
                wish.note || wish.description
                  ? `<p class="glass-desc">${escapeHtml(wish.note || wish.description)}</p>`
                  : `<p class="glass-desc">Идея из моего личного вишлиста. Можно анонимно забронировать в один клик, чтобы подарок не повторился.</p>`
              }

              ${ctaHtml}
              ${avail.isReservedByMe ? '<p class="reservation-note">Снять бронь можно только в этом браузере. Не очищайте данные сайта.</p>' : ''}

              ${
                safeLink
                  ? `<a href="${escapeHtml(
                      safeLink
                    )}" target="_blank" rel="noopener noreferrer" class="card-secondary-link">Открыть товар на ${escapeHtml(
                      storeLabel || 'сайте магазина'
                    )} ↗</a>`
                  : ''
              }
            </article>

            <div class="spatial-product-stage">
              <div class="spatial-watermark" aria-hidden="true">
                <span class="wm-outline">${escapeHtml(wmTop)}</span>
                <span class="wm-solid">${escapeHtml(wmBottom)}</span>
              </div>

              ${productMediaHtml}
              ${takenBadgeHtml}
              <div class="table-halo-ring"></div>
            </div>
          </div>

          ${
            idx === 0 && filtered.length > 1
              ? '<div class="scroll-cue">Листайте вниз, чтобы увидеть следующий подарок ↓</div>'
              : ''
          }
        </section>
      `;
    })
    .join('');

  // Render vertical dot rail
  if (filtered.length > 1) {
    rail.classList.remove('hidden');
    dotsEl.innerHTML = filtered
      .map((wish, idx) => {
        const avail = getWishAvailability(wish);
        return `<button type="button" class="rail-dot ${idx === safeActive ? 'active' : ''} ${
          avail.isTaken ? 'is-taken' : ''
        }" data-jump-slide="${idx}" title="${escapeHtml(wish.title)}" aria-label="${escapeHtml(
          wish.title
        )}"></button>`;
      })
      .join('');
  } else {
    rail.classList.add('hidden');
  }

  attachMediaFallbackHandlers(feed);
  bindSlideDynamicEvents(feed);
}

function bindSlideDynamicEvents(container) {
  const heroBtn = container.querySelector('#heroGiftBtn');
  if (heroBtn) {
    heroBtn.addEventListener('click', () => {
      heroBtn.classList.add('is-popped');
      launchConfetti();
      setTimeout(() => heroBtn.classList.remove('is-popped'), 750);
    });
  }

  container.querySelectorAll('[data-hero-confetti]').forEach((btn) => {
    btn.addEventListener('click', launchConfetti);
  });
}

function scrollToSlide(index) {
  const feed = $('spatialFeed');
  const slides = Array.from(feed.querySelectorAll('.spatial-slide'));
  if (slides.length === 0) return;

  const clamped = Math.max(0, Math.min(slides.length - 1, index));
  const prevIdx = state.activeSlideIndex;
  if (clamped === prevIdx && slides[clamped]?.classList.contains('is-active')) {
    return;
  }

  const goingNext = clamped > prevIdx;
  const outgoing = slides[prevIdx];
  const incoming = slides[clamped];

  clearTimeout(state.transitionTimer);
  slides.forEach((s) => {
    s.classList.remove(
      'is-active',
      'enter-from-next',
      'enter-from-prev',
      'is-exiting-next',
      'is-exiting-prev'
    );
  });

  if (outgoing && outgoing !== incoming) {
    outgoing.classList.add(goingNext ? 'is-exiting-next' : 'is-exiting-prev');
  }

  if (incoming) {
    // Force reflow so rapid jumps re-trigger keyframes cleanly
    void incoming.offsetWidth;
    incoming.classList.add('is-active', goingNext ? 'enter-from-next' : 'enter-from-prev');
  }

  state.activeSlideIndex = clamped;
  $('roomBackdrop').style.setProperty('--slide-idx', String(clamped));

  document.querySelectorAll('.rail-dot').forEach((dot, dIdx) => {
    dot.classList.toggle('active', dIdx === clamped);
  });

  state.transitionTimer = setTimeout(() => {
    slides.forEach((s) => {
      s.classList.remove('is-exiting-next', 'is-exiting-prev', 'enter-from-next', 'enter-from-prev');
    });
  }, 750);
}

function renderOverviewModal() {
  const filtered = getFilteredWishes();
  const total = state.data.wishes.length;
  const free = state.data.wishes.filter((w) => !getWishAvailability(w).isTaken).length;
  const stats = $('overviewStatsLine');
  if (state.reservationsReady) {
    stats.textContent = state.filters.status === 'mine'
      ? 'Здесь видны брони, сделанные в этом браузере.'
      : `Всего подарков — ${total} · свободно — ${free}`;
  } else {
    stats.innerHTML = 'Не удалось проверить брони. <button type="button" class="btn btn-sm btn-outline" data-retry-reservations>Повторить</button>';
  }

  const grid = $('overviewGrid');
  if (filtered.length === 0) {
    grid.innerHTML = !state.reservationsReady && state.filters.status !== 'all'
      ? '<p class="muted-text">Для фильтра по статусу нужны актуальные данные о бронях.</p>'
      : '<p class="muted-text">Ничего не найдено по фильтрам.</p>';
    return;
  }

  grid.innerHTML = filtered
    .map((wish) => {
      const avail = getWishAvailability(wish);
      const priceStr = formatPrice(wish.price, wish.currency) || 'Без цены';
      const safeImage = normalizeImagePath(wish.image);
      return `
        <button type="button" class="overview-card${avail.isTaken ? ' is-taken' : ''}"
          data-open-wish="${escapeHtml(wish.id)}" ${avail.isTaken && !avail.isReservedByMe ? 'disabled' : ''}>
          <div class="overview-card-media">
            ${
              safeImage
                ? `<img src="${escapeHtml(safeImage)}" data-media-src="${escapeHtml(
                    safeImage
                  )}" data-store="${escapeHtml(wish.store || 'Подарок')}" alt="" referrerpolicy="no-referrer" />`
                : '<span style="font-size:2.4rem">🎁</span>'
            }
          </div>
          <div class="overview-card-body">
            <div class="overview-card-title">${escapeHtml(wish.title)}</div>
            <div class="overview-card-meta">
              <span class="overview-price-pill">${escapeHtml(priceStr)}</span>
              <span>${avail.isUnknown ? 'Нет данных о брони' : avail.isGifted ? '🎁 Подарено' : avail.isReservedByMe ? '✅ Ваша бронь' : avail.isTaken ? 'Забронировано' : '🟢 Свободно'}</span>
            </div>
          </div>
        </button>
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
      '<p class="muted-text">Здесь появятся ваши подарки. Вставьте первую ссылку выше!</p>';
    return;
  }

  listEl.innerHTML = state.data.wishes
    .map((wish, idx) => {
      const priceStr = formatPrice(wish.price, wish.currency) || 'без цены';
      const avail = getWishAvailability(wish);
      const statusLabel = avail.isUnknown ? 'Бронь не проверена' : avail.isGifted
        ? 'Подарено'
        : avail.isTaken
          ? 'Забронировано'
          : 'Свободно';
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
            )}" data-dir="-1" ${idx === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="btn btn-sm btn-ghost" data-move-wish="${escapeHtml(
              wish.id
            )}" data-dir="1" ${idx === state.data.wishes.length - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="btn btn-sm btn-secondary" data-toggle-status="${escapeHtml(
              wish.id
            )}">${wish.status === 'gifted' ? 'Свободно' : '🎁 Подарено'}</button>
            <button type="button" class="btn btn-sm btn-outline" data-edit-wish="${escapeHtml(
              wish.id
            )}">✏️</button>
            <button type="button" class="btn btn-sm btn-danger" data-delete-wish="${escapeHtml(
              wish.id
            )}">🗑️</button>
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
  $('setOwnerInput').value = profile.ownerName || 'Даниил Михайлов';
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
    badge.textContent = '🟡 Локальный режим';
    badge.className = 'mode-badge';
  }
}

function renderAdminChrome() {
  $('logoutAdminBtn').textContent = state.mode === 'draft' ? 'Закрыть' : 'Выйти';
  const isAuth = state.mode === 'github' || state.mode === 'draft';
  $('adminAuthView').classList.toggle('hidden', isAuth);
  $('adminWorkspaceView').classList.toggle('hidden', !isAuth);
  $('logoutAdminBtn').classList.toggle('hidden', !isAuth);
  $('syncGithubBtn').classList.toggle('hidden', state.mode !== 'github');

  if (state.mode === 'github') {
    $('adminConnectionBadge').textContent = `🟢 Подключено: ${state.repoConfig.owner}/${state.repoConfig.repo} (${state.repoConfig.branch})`;
  } else if (state.mode === 'draft') {
    $('adminConnectionBadge').textContent = '🟡 Локальный черновик (сохраняется в этом браузере)';
  } else {
    $('adminConnectionBadge').textContent = 'Войдите с GitHub-токеном или откройте черновик';
  }

  $('ghOwnerInput').value = state.repoConfig.owner || '';
  $('ghRepoInput').value = state.repoConfig.repo || '';
  $('ghBranchInput').value = state.repoConfig.branch || 'main';

  const authHint = $('prefillAuthHint');
  if (state.pendingPrefill && !isAuth) {
    authHint.textContent = `📌 Товар «${state.pendingPrefill.title || 'с вкладки'}» уже считан! Подключитесь к GitHub или откройте черновик, чтобы сохранить его.`;
    authHint.classList.remove('hidden');
  } else {
    authHint.classList.add('hidden');
  }

  const bmLink = $('bookmarkletLink');
  if (bmLink) {
    bmLink.setAttribute('href', buildBookmarkletCode(window.location.href));
  }

  const extBadge = $('extStatusBadge');
  if (extBadge) {
    if (isWishlistExtensionInstalled()) {
      extBadge.textContent = 'Расширение подключено. Если магазин требует вход, откройте товар в соседней вкладке и вставьте его ссылку.';
    } else {
      extBadge.innerHTML = 'Если магазин скрывает цену или фото, используйте <a href="https://github.com/Mkdaniilla/wishlist/tree/main/chrome-extension" target="_blank" rel="noopener noreferrer">расширение</a> или перетащите «В вишлист» на панель закладок.';
    }
  }
}

async function fillFormFromPrefill(payload) {
  if (!payload || typeof payload !== 'object') return;
  resetWishForm();
  showWishEditor(true);
  $('cancelEditBtn').classList.remove('hidden');
  switchAdminTab('wishes');
  openModal('adminModal');

  const cleanUrl = payload.url ? normalizeUrl(String(payload.url)) || '' : '';
  const storeName = cleanUrl ? detectStoreInfo(cleanUrl).name : '';
  const title = String(payload.title || '').trim();
  const priceNum = Number(payload.price);
  const hasPrice = Number.isFinite(priceNum) && priceNum > 0;
  const currency = ['₽', '$', '€', '₸', 'BYN'].includes(payload.currency)
    ? payload.currency
    : state.data.profile.currency || '₽';
  const imageUrl = isSafeHttpUrl(payload.image) ? String(payload.image).trim() : '';

  if (cleanUrl) {
    $('editUrlInput').value = cleanUrl;
  }
  if (storeName) $('wishStoreInput').value = storeName;
  if (title) {
    $('wishTitleInput').value = title;
    const [w1, w2] = buildSpatialWatermark(title, storeName);
    $('wishWatermarkInput').value = `${w1} ${w2}`;
  }
  if (hasPrice) $('wishPriceInput').value = String(Math.round(priceNum));
  $('wishCurrencyInput').value = currency;
  if (payload.description) $('wishNoteInput').value = String(payload.description).trim();

  const box = $('editorStatusBox');
  box.textContent = `📌 Загружено с открытой вкладки (${storeName || 'сайт'}): проверьте поля и нажмите «Сохранить в вишлист».`;
  box.className = 'parse-status is-success';

  if (imageUrl) {
    $('wishImageInput').value = imageUrl;
    updateEditorSpatialPreview();
    if ($('autoCutoutCheck').checked) {
      box.textContent = '📌 Данные загружены с вкладки! Пробую вырезать белый фон у фото...';
      const revision = ++imageRevision;
      const cutOk = await attemptRemoteCutout(imageUrl, revision);
      if (revision !== imageRevision) return;
      box.textContent = cutOk
        ? '✨ Товар, точная цена и вырезанное фото готовы! Нажмите «Сохранить в вишлист».'
        : `📌 Загружено с вкладки (${storeName || 'сайт'})! Нажмите «Сохранить в вишлист».`;
      box.className = 'parse-status is-success';
    }
  } else {
    updateEditorSpatialPreview();
  }
}

async function applyPendingPrefillIfReady() {
  if (!state.pendingPrefill) return;
  if (state.mode === 'github' || state.mode === 'draft') {
    const payload = state.pendingPrefill;
    state.pendingPrefill = null;
    renderAdminChrome();
    await fillFormFromPrefill(payload);
  } else {
    renderAdminChrome();
    openModal('adminModal');
  }
}

function resetFilters() {
  state.filters = { occasion: 'all', search: '', status: 'all', budget: 'all', sort: 'custom' };
  $('searchInput').value = '';
  $('statusFilter').value = 'all';
  $('budgetFilter').value = 'all';
  $('sortSelect').value = 'custom';
  state.activeSlideIndex = 0;
}

function openWishById(id) {
  const wish = state.data.wishes.find(w => w.id === id);
  if (!wish) return showToast('Подарка больше нет в списке');
  const avail = getWishAvailability(wish);
  if (avail.isTaken && !avail.isReservedByMe) {
    showToast(avail.isGifted ? 'Этот подарок уже подарили' : 'Этот подарок уже забронирован');
    return;
  }
  if (avail.isReservedByMe && state.filters.status !== 'mine') {
    state.filters.status = 'mine';
    $('statusFilter').value = 'mine';
    renderSpatialFeed();
    renderOverviewModal();
  }
  const index = getFeedWishes().findIndex(w => w.id === id);
  if (index >= 0) scrollToSlide(index);
}

function openGiftLink() {
  const id = new URLSearchParams(location.hash.slice(1)).get('gift');
  if (!id) return;
  resetFilters();
  renderTopbar();
  renderSpatialFeed();
  renderOverviewModal();
  openWishById(id);
}

async function shareLink(id) {
  const url = new URL(location.href);
  url.hash = id ? 'gift=' + encodeURIComponent(id) : '';
  try {
    await navigator.clipboard.writeText(url.href);
    showToast(id ? 'Ссылка на подарок скопирована!' : 'Ссылка на вишлист скопирована!');
  } catch {
    window.prompt('Скопируйте ссылку', url.href);
  }
}

function capturePrefillFromHash() {
  const hash = window.location.hash || '';
  if (!hash.startsWith('#prefill=')) return;
  try {
    const rawJson = decodeURIComponent(hash.slice('#prefill='.length));
    const parsed = JSON.parse(rawJson);
    if (parsed && typeof parsed === 'object') {
      state.pendingPrefill = parsed;
    }
  } catch {
    showToast('Не удалось прочитать данные закладки');
  }
  history.replaceState(null, '', window.location.pathname + window.location.search);
}

function renderAll() {
  renderTopbar();
  renderSpatialFeed();
  renderOverviewModal();
  renderAdminChrome();
  renderOccasionSelectorInForm();
  renderAdminList();
  fillSettingsForm();
}

function openModal(modalId) {
  $(modalId).classList.remove('hidden');
  state.activeModal = modalId;
}

function closeModal(modalId) {
  if (saving) return;
  $(modalId).classList.add('hidden');
  if (state.activeModal === modalId) state.activeModal = null;
  if (modalId === 'adminModal') {
    resetWishForm();
  }
}

async function changeReservation(wishId, cancel, button) {
  const wish = state.data.wishes.find((w) => w.id === wishId);
  if (!wish || reservationBusy || !state.reservationsReady) return;
  const avail = getWishAvailability(wish);
  if (cancel ? !avail.isReservedByMe : avail.isTaken) return;

  reservationBusy = true;
  ++reservationReadId; // A read started before this write must not undo it.
  button.disabled = true;
  button.textContent = cancel ? 'Снимаем бронь…' : 'Бронируем…';
  const { profile } = state.data;
  try {
    const action = cancel ? unreserveWishAnonymously : reserveWishAnonymously;
    const res = await action(wishId, profile);
    if (!res.ok || profile !== state.data.profile) {
      await refreshReservations();
      if (!res.ok) showToast(res.error || 'Не удалось изменить бронь');
    } else if (cancel) {
      state.reservedIds.delete(wishId);
      if (['mine', 'taken'].includes(state.filters.status)) {
        state.filters.status = 'all';
        $('statusFilter').value = 'all';
        state.activeSlideIndex = Math.max(0, getFeedWishes().findIndex(w => w.id === wishId));
      }
      showToast('Бронь снята');
    } else {
      state.reservedIds.add(wishId);
      if (res.canCancel === false) {
        showToast('Бронь создана, но браузер не сохранил данные для отмены.');
      } else {
        launchConfetti();
        showToast(res.provider === 'local'
          ? 'Пробная бронь видна только в этом браузере.'
          : 'Подарок забронирован. Для отмены откройте «Список» → «Мои брони».');
      }
    }
  } catch {
    state.reservationsReady = false;
    showToast('Не удалось подтвердить статус брони. Проверьте его снова.');
  } finally {
    reservationBusy = false;
    renderReservationChanges();
  }
}

function updateEditorSpatialPreview() {
  const box = $('wishImagePreviewBox');
  const clean = normalizeImagePath($('wishImageInput').value);
  const [wmTop, wmBottom] = getWatermarkPair({
    title: $('wishTitleInput').value,
    store: $('wishStoreInput').value,
    watermark: $('wishWatermarkInput').value,
  });
  $('previewWmTop').textContent = wmTop;
  $('previewWmBottom').textContent = wmBottom;

  if (!clean) {
    box.innerHTML =
      '<span class="preview-empty-hint">Здесь появится фото товара · можно вставить скриншот через <strong>Ctrl+V</strong></span>';
    return;
  }

  box.innerHTML = `<img src="${escapeHtml(clean)}" data-media-src="${escapeHtml(
    clean
  )}" data-store="${escapeHtml($('wishStoreInput').value || 'Подарок')}" alt="Превью" referrerpolicy="no-referrer" />`;
  attachMediaFallbackHandlers(box);
}

// Each recognition owns its own set of edits. Photo work can also be
// superseded independently, e.g. when a file is chosen while the URL loads.
let pendingRecognition = null;
let importRevision = 0;
let imageRevision = 0;

function cancelEditorWork() {
  pendingRecognition = null;
  imageRevision++;
  $('parseUrlBtn').disabled = false;
  $('parseBtnText').textContent = '🪄 Распознать';
  $('editorStatusBox').classList.add('hidden');
}

function cancelImport() {
  importRevision++;
  $('parseStatusBox').classList.add('hidden');
}

function showWishEditor(open) {
  cancelImport();
  $('wishForm').classList.toggle('hidden', open);
  $('editWishForm').classList.toggle('hidden', !open);
  $('adminModal').querySelector('.modal-admin').scrollTop = 0;
}

function resetWishForm() {
  showWishEditor(false);
  $('wishForm').reset();
  newWishIdentity = null;
  cancelEditorWork();
  state.editingId = null;
  state.currentImageIsCutout = false;
  const autoCutout = $('autoCutoutCheck').checked;
  $('editWishForm').reset();
  $('autoCutoutCheck').checked = autoCutout;
  $('wishCurrencyInput').value = state.data.profile.currency || '₽';
  $('wishPriorityInput').value = 'medium';
  $('wishStatusInput').value = 'available';
  $('wishFormHeading').textContent = 'Подарок из вкладки';
  $('saveWishBtn').textContent = '💾 Сохранить в вишлист';
  $('saveAsNewBtn')?.classList.add('hidden');
  $('cancelEditBtn').classList.add('hidden');
  $('wishFormFeedback').classList.add('hidden');
  state.selectedOccasionsInForm = [];
  renderOccasionSelectorInForm();
  updateEditorSpatialPreview();
}

function startEditingWish(wishId) {
  const wish = state.data.wishes.find((w) => w.id === wishId);
  if (!wish) return;

  cancelEditorWork();
  $('wishFormFeedback').classList.add('hidden');
  newWishIdentity = null;
  state.editingId = wish.id;
  showWishEditor(true);
  state.currentImageIsCutout = Boolean(wish.isCutout);
  $('wishFormHeading').textContent = '✏️ Редактировать подарок';
  $('saveWishBtn').textContent = '💾 Обновить подарок';
  $('saveAsNewBtn')?.classList.remove('hidden');
  $('cancelEditBtn').classList.remove('hidden');

  $('editUrlInput').value = wish.url || '';
  $('wishTitleInput').value = wish.title || '';
  $('wishPriceInput').value = wish.price ?? '';
  $('wishCurrencyInput').value = wish.currency || state.data.profile.currency || '₽';
  $('wishStoreInput').value = wish.store || '';
  $('wishImageInput').value = wish.image || '';
  $('wishWatermarkInput').value = wish.watermark || '';
  $('wishSpecsInput').value = Array.isArray(wish.specs) ? wish.specs.join(', ') : '';
  $('wishPriorityInput').value = wish.priority || 'medium';
  $('wishStatusInput').value = wish.status || 'available';
  $('wishNoteInput').value = wish.note || wish.description || '';

  state.selectedOccasionsInForm = Array.isArray(wish.occasions) ? [...wish.occasions] : [];
  renderOccasionSelectorInForm();
  updateEditorSpatialPreview();
  switchAdminTab('wishes');
  openModal('adminModal');
}

let saving = false;
let newWishIdentity = null;

function confirmConflicts(conflicts) {
  return !conflicts.length || window.confirm([
    'Эти данные также изменились на GitHub.',
    ...conflicts,
    'ОК — использовать ваши значения в спорных полях. Отмена — ничего не записывать.',
  ].join('\n'));
}

// Only install a catalogue together with the exact revision it came from.
async function persistChanges(commitMessage, next) {
  if (saving) return { ok: false, error: 'Подождите окончания сохранения.' };
  if (state.mode === 'draft') {
    const result = saveDraftToStorage(next);
    if (result.ok) state.data = next;
    return result;
  }
  if (state.mode !== 'github' || !state.sha) {
    return { ok: false, error: 'Сначала загрузите список с GitHub.' };
  }

  saving = true;
  $('adminModal').inert = true;
  const config = { ...state.repoConfig, token: state.token };
  try {
    let result = await saveWishesToGitHub(config, next, commitMessage, state.sha);
    if (result.conflict) {
      const fresh = await fetchWishesFromGitHub(config);
      if (!fresh.ok || !fresh.data) return { ok: false, error: fresh.error || 'Список на GitHub недоступен.' };
      const latest = mergeDataWithDefaults(fresh.data);
      const added = next.wishes.find(w => !state.data.wishes.some(prev => prev.id === w.id));
      if (added && duplicateWish(latest.wishes, added.url, added.id)) {
        return { ok: false, error: 'Этот подарок уже добавлен в другой вкладке. Обновите список из GitHub.' };
      }
      const merged = mergeCatalog(state.data, next, latest);
      if (!confirmConflicts(merged.conflicts)) {
        return { ok: false, error: 'Запись отменена. Ваши правки остались в форме.' };
      }
      next = merged.data;
      result = same(latest, next) ? fresh : await saveWishesToGitHub(config, next, commitMessage, fresh.sha);
    }
    if (!result.ok) return result;
    if (!result.sha) throw new Error();
    const profileChanged = !same(state.data.profile, next.profile);
    state.data = next;
    state.sha = result.sha;
    if (profileChanged) await refreshReservations();
    return { ok: true };
  } catch {
    return { ok: false, error: 'Нет подтверждения от GitHub. Проверьте соединение и повторите сохранение.' };
  } finally {
    saving = false;
    $('adminModal').inert = false;
  }
}

async function publishDraft(config, remote, draft) {
  const latest = mergeDataWithDefaults(remote.data);
  // Legacy drafts have no common ancestor. Never infer deletions from missing rows.
  const base = draftBase || { profile: latest.profile, wishes: [] };
  const merged = mergeCatalog(base, draft, latest);
  if (!remote.data) merged.data = draft;
  const changes = describeChanges(latest, merged.data);
  if (changes.length || !remote.data) {
    const lines = [`Опубликовать черновик в ${config.owner}/${config.repo} (${config.branch})?`, ...changes];
    if (!draftBase) lines.push('Старый черновик. Пропущенные подарки останутся на GitHub.');
    if (!window.confirm(lines.join('\n')) || !confirmConflicts(merged.conflicts)) {
      return { ok: false, error: 'Публикация отменена. Черновик сохранён.' };
    }
    const written = await saveWishesToGitHub(config, merged.data, 'Sync draft wishlist to GitHub', remote.sha);
    if (!written.ok) return written;
    const verified = await fetchWishesFromGitHub(config);
    if (!verified.ok || !same(verified.data, merged.data)) {
      return { ok: false, error: 'Не удалось подтвердить публикацию. Черновик сохранён.' };
    }
    remote = verified;
  }
  if (!clearDraftStorage()) {
    return { ok: false, error: 'Проверьте черновик в другой вкладке. Локальные данные сохранены.' };
  }
  return remote;
}

async function storeProcessedBlob(blob, nameHint) {
  if (state.mode === 'github') {
    const uploaded = await uploadImageToGitHub(
      { ...state.repoConfig, token: state.token },
      blob,
      nameHint
    );
    if (uploaded.ok) return uploaded.path;
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = reader.onabort = () => resolve('');
    reader.readAsDataURL(blob);
  });
}

async function attemptRemoteCutout(imageUrl, revision) {
  if (!imageUrl || !isSafeHttpUrl(imageUrl)) return false;
  const box = $('editorStatusBox');
  box.textContent = '✂️ Убираю белый фон...';
  box.className = 'parse-status';

  const cut = await tryCutoutRemoteImageUrl(imageUrl);
  if (revision !== imageRevision) return false;
  if (!cut.ok || !cut.blob) {
    state.currentImageIsCutout = false;
    return false;
  }

  const storedPath = await storeProcessedBlob(cut.blob, $('wishTitleInput').value || 'gift');
  if (revision !== imageRevision) return false;
  if (storedPath && isSafeMediaUrl(storedPath)) {
    $('wishImageInput').value = storedPath;
    state.currentImageIsCutout = true;
    updateEditorSpatialPreview();
    return true;
  }
  return false;
}

function duplicateWish(list, url, exceptId = null) {
  const key = productKey(url);
  return key && list.find(w => w.id !== exceptId && productKey(w.url) === key);
}

function imageLoads(url) {
  return new Promise(resolve => {
    const img = new Image();
    const timer = setTimeout(() => resolve(false), 6000);
    img.referrerPolicy = 'no-referrer';
    img.onload = img.onerror = () => {
      clearTimeout(timer);
      resolve(img.naturalWidth > 1 && img.naturalHeight > 1);
    };
    img.src = url;
  });
}

function createWishIdentity() {
  return {
    id: `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
  };
}

function importStatus(message, status = '') {
  const box = $('parseStatusBox');
  box.textContent = message;
  box.className = `parse-status ${status}`;
}

function finishGiftSave(title) {
  if (!state.editingId) resetFilters();
  resetWishForm();
  renderAll();
  importStatus(state.mode === 'github'
    ? `«${title}» сохранён. Сайт обновится после публикации.`
    : `«${title}» добавлен в черновик.`, 'is-success');
  launchConfetti();
  showToast(state.mode === 'github' ? 'Подарок сохранён в GitHub' : 'Подарок сохранён в черновике');
}

async function importGift() {
  const input = $('wishUrlInput');
  if (saving || !input.value.trim() || !input.getClientRects().length) return;
  const revision = ++importRevision;
  const url = productUrlFromText(input.value);
  if (!url) return importStatus('Вставьте одну ссылку на страницу товара.', 'is-error');
  input.value = url;
  const mode = state.mode;
  const current = () => revision === importRevision && state.mode === mode &&
    state.activeModal === 'adminModal' && input.value === url && input.getClientRects().length;
  const duplicate = () => duplicateWish(state.data.wishes, url);
  const alreadyAdded = () => importStatus('Уже в списке. Повторно не добавляю.', 'is-warn');
  if (duplicate()) return alreadyAdded();
  importStatus('Загружаю название, цену и фото…');
  try {
    const product = await parseProductUrl(url, { customProxyUrl: state.data.profile.parserProxyUrl || '' });
    if (!current()) return;
    const missing = [];
    if (!product.title) missing.push('название');
    if (!Number.isFinite(product.price) || product.price < 1) missing.push('цену');
    if (!isSafeHttpUrl(product.image)) missing.push('фото');
    if (!product.ok || product.blocked || product.needsReview || missing.length ||
        (product.currency && !['₽', '$', '€', '₸', 'BYN'].includes(product.currency))) {
      const reason = product.blocked ? 'Магазин не открыл карточку товара.'
        : product.needsReview || !missing.length ? 'Не удалось определить точную цену.'
        : `Магазин не показал ${missing.join(', ')}.`;
      const retry = isWishlistExtensionInstalled()
        ? 'Откройте товар в соседней вкладке и нажмите Enter здесь.'
        : 'Для таких ссылок подключите расширение в настройках и повторите вставку.';
      return importStatus(`${reason} ${retry}`, 'is-warn');
    }
    importStatus('Проверяю фотографию…');
    const loaded = await imageLoads(product.image);
    if (!current()) return;
    if (!loaded) return importStatus('Фото не открывается. Проверьте ссылку и нажмите Enter.', 'is-warn');
    if (duplicate()) return alreadyAdded();
    const wish = {
      ...createWishIdentity(), url, title: product.title, price: Math.round(product.price),
      currency: product.currency || state.data.profile.currency || '₽',
      store: product.store, image: product.image, note: product.description || '',
      watermark: buildSpatialWatermark(product.title, product.store).join(' '),
      isCutout: false, specs: [], occasions: [], priority: 'medium', status: 'available',
    };
    importStatus('Сохраняю подарок…');
    const saved = await persistChanges(`Add wish: ${wish.title}`, {
      ...state.data, wishes: [wish, ...state.data.wishes],
    });
    if (!saved.ok) return importStatus(saved.error, 'is-error');
    finishGiftSave(wish.title);
  } catch {
    if (current()) importStatus('Не удалось загрузить товар. Нажмите Enter, чтобы повторить.', 'is-error');
  }
}

async function runUrlRecognition() {
  const raw = $('editUrlInput').value.trim();
  if (!raw) return;

  const clean = normalizeUrl(raw);
  if (!clean) {
    const box = $('editorStatusBox');
    box.textContent = 'Похоже, это не ссылка. Введите адрес вида https://...';
    box.className = 'parse-status is-error';
    return;
  }

  const edited = new Set();
  pendingRecognition = edited;
  const revision = ++imageRevision;
  $('editUrlInput').value = clean;

  const btn = $('parseUrlBtn');
  const btnText = $('parseBtnText');
  const box = $('editorStatusBox');

  btn.disabled = true;
  btnText.textContent = '⏳ Читаю...';
  box.textContent = 'Распознаю название, картинку и цену товара...';
  box.className = 'parse-status';

  let parsed;
  try {
    parsed = await parseProductUrl(clean, {
      customProxyUrl: state.data.profile.parserProxyUrl || '',
    });
  } catch {
    parsed = { ok: false, error: 'Не удалось распознать товар. Попробуйте ещё раз или заполните поля вручную.' };
  }

  if (pendingRecognition !== edited) return;
  btn.disabled = false;
  btnText.textContent = '🪄 Распознать';

  if (!parsed.ok) {
    box.textContent = parsed.error;
    box.className = 'parse-status is-error';
    return;
  }

  if (parsed.store && !edited.has('wishStoreInput')) $('wishStoreInput').value = parsed.store;
  if (parsed.title && !edited.has('wishTitleInput')) {
    $('wishTitleInput').value = parsed.title;
    if (!edited.has('wishWatermarkInput')) {
      const [w1, w2] = buildSpatialWatermark(parsed.title, $('wishStoreInput').value);
      $('wishWatermarkInput').value = `${w1} ${w2}`;
    }
  }
  if (!edited.has('wishPriceInput') && !edited.has('wishCurrencyInput')) {
    if (parsed.price !== null) $('wishPriceInput').value = String(parsed.price);
    if (parsed.currency) $('wishCurrencyInput').value = parsed.currency;
  }
  if (parsed.description && !edited.has('wishNoteInput') && !$('wishNoteInput').value.trim()) {
    $('wishNoteInput').value = parsed.description;
  }

  if (revision !== imageRevision || edited.has('wishImageInput')) {
    box.textContent = 'Оставили ваше фото. Проверьте поля и сохраните вручную.';
    box.className = 'parse-status is-warn';
    updateEditorSpatialPreview();
    return;
  }
  box.textContent = parsed.statusMessage;
  box.className = `parse-status ${parsed.blocked || !parsed.image ? 'is-warn' : 'is-success'}`;

  if (parsed.image) {
    state.currentImageIsCutout = false;
    $('wishImageInput').value = parsed.image;
    updateEditorSpatialPreview();
    if ($('autoCutoutCheck').checked) {
      await attemptRemoteCutout(parsed.image, revision).catch(() => false);
      if (revision !== imageRevision) return;
    }
  } else {
    updateEditorSpatialPreview();
  }

  const missing = [];
  if (!parsed.title) missing.push('название');
  if (!parsed.price || parsed.price < 1) missing.push('цену');
  if (!parsed.image) missing.push('фото');
  if (parsed.blocked || parsed.needsReview || missing.length || (parsed.currency && !$('wishCurrencyInput').value)) {
    box.textContent = parsed.blocked ? parsed.statusMessage :
      missing.length ? `Не удалось получить ${missing.join(', ')}. Заполните недостающие поля и сохраните вручную.`
        : 'Проверьте цену, валюту и фото, затем нажмите «Сохранить».';
    box.className = 'parse-status is-warn';
    return;
  }
  box.textContent = 'Название, цена и фото загружены. Проверьте карточку перед сохранением.';
  box.className = 'parse-status is-success';
}

async function handleImageUploadOrPaste(fileOrBlob, nameHint = 'gift') {
  if (!fileOrBlob) return;
  const revision = ++imageRevision;
  $('editorStatusBox').classList.add('hidden');
  const preview = $('wishImagePreviewBox');
  preview.innerHTML = '<span class="preview-empty-hint">⏳ Обрабатываю изображение...</span>';

  let finalBlob = fileOrBlob;
  let isCutout = false;

  if ($('autoCutoutCheck').checked) {
    const cutRes = await processBlobForCutout(fileOrBlob).catch(() => null);
    if (revision !== imageRevision) return;
    if (!cutRes) {
      updateEditorSpatialPreview();
      showToast('Не удалось открыть фото. Попробуйте другой файл.');
      return;
    }
    if (cutRes.cutoutDone && cutRes.blob) {
      finalBlob = cutRes.blob;
      isCutout = true;
    }
  }

  const stored = await storeProcessedBlob(finalBlob, nameHint);
  if (revision !== imageRevision) return;
  if (stored && isSafeMediaUrl(stored)) {
    $('wishImageInput').value = stored;
    state.currentImageIsCutout = isCutout;
    updateEditorSpatialPreview();
    showToast(isCutout ? 'Фото добавлено и фон вырезан ✂️' : 'Фото добавлено!');
  } else {
    updateEditorSpatialPreview();
    showToast('Не удалось обработать фото');
  }
}

function switchAdminTab(tabName) {
  if (tabName !== 'wishes') cancelImport();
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
  const portrait = $('portraitDialog');
  $('openPortrait').addEventListener('click', () => {
    portrait.showModal();
    state.activeModal = portrait.id;
  });
  portrait.addEventListener('click', (event) => {
    if (event.target === portrait) portrait.close();
  });
  portrait.addEventListener('close', () => {
    if (state.activeModal === portrait.id) state.activeModal = null;
  });

  window.addEventListener('focus', checkReservationUpdates);
  document.addEventListener('visibilitychange', checkReservationUpdates);
  window.addEventListener('online', checkReservationUpdates);
  setInterval(checkReservationUpdates, 10000);
  document.addEventListener('click', async (e) => {
    const retry = e.target.closest('[data-retry-reservations]');
    if (!retry) return;
    retry.disabled = true;
    const label = retry.textContent;
    retry.textContent = 'Проверяем…';
    await checkReservationUpdates();
    retry.disabled = false;
    retry.textContent = label;
    if (!state.reservationsReady) showToast('Сервис бронирования пока недоступен');
  });
  $('themeToggleBtn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  $('sharePageBtn').addEventListener('click', () => shareLink());

  $('openOverviewBtn').addEventListener('click', () => {
    renderOverviewModal();
    openModal('overviewModal');
    checkReservationUpdates();
  });

  const openAdmin = async () => {
    renderAdminChrome();
    openModal('adminModal');
    if (!saving && state.mode === 'github' && !state.editingId) {
      const original = state.data;
      const remote = await fetchWishesFromGitHub({ ...state.repoConfig, token: state.token });
      if (saving || state.mode !== 'github' || original !== state.data || state.editingId) return;
      if (remote.ok && remote.data && remote.sha && remote.sha !== state.sha) {
        state.data = mergeDataWithDefaults(remote.data);
        state.sha = remote.sha;
        renderAll();
      }
    }
  };

  $('openAdminBtn').addEventListener('click', openAdmin);
  $('bannerAdminBtn').addEventListener('click', () => {
    renderAdminChrome();
    $('adminAuthView').classList.remove('hidden');
    $('adminWorkspaceView').classList.add('hidden');
    $('logoutAdminBtn').classList.add('hidden');
    openModal('adminModal');
  });

  $('discardDraftBtn').addEventListener('click', async () => {
    if (!window.confirm('Удалить локальный черновик?')) return;
    if (!clearDraftStorage()) return showToast('Черновик изменён в другой вкладке. Обновите страницу.');
    state.mode = 'public';
    state.data = structuredClone(DEFAULT_DATA);
    await loadInitialData();
    showToast('Черновик сброшен');
  });

  // Topbar occasions filter
  $('occasionsFilterRow').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-occasion]');
    if (!btn) return;
    state.filters.occasion = btn.dataset.occasion;
    state.activeSlideIndex = 0;
    renderTopbar();
    renderSpatialFeed();
    renderOverviewModal();
  });

  // Overview search/filter controls
  $('searchInput').addEventListener('input', (e) => {
    state.filters.search = e.target.value;
    state.activeSlideIndex = 0;
    renderSpatialFeed();
    renderOverviewModal();
  });

  $('occasionFilter').addEventListener('change', (e) => {
    state.filters.occasion = e.target.value;
    state.activeSlideIndex = 0;
    renderTopbar();
    renderSpatialFeed();
    renderOverviewModal();
  });

  $('statusFilter').addEventListener('change', (e) => {
    state.filters.status = e.target.value;
    state.activeSlideIndex = 0;
    renderSpatialFeed();
    renderOverviewModal();
  });

  $('budgetFilter').addEventListener('change', (e) => {
    state.filters.budget = e.target.value;
    state.activeSlideIndex = 0;
    renderSpatialFeed();
    renderOverviewModal();
  });

  $('sortSelect').addEventListener('change', (e) => {
    state.filters.sort = e.target.value;
    state.activeSlideIndex = 0;
    renderSpatialFeed();
    renderOverviewModal();
  });

  $('overviewGrid').addEventListener('click', (e) => {
    const card = e.target.closest('[data-open-wish]');
    if (!card || card.disabled) return;
    closeModal('overviewModal');
    openWishById(card.dataset.openWish);
  });

  // Right vertical rail navigation
  $('railPrevBtn').addEventListener('click', () => scrollToSlide(state.activeSlideIndex - 1));
  $('railNextBtn').addEventListener('click', () => scrollToSlide(state.activeSlideIndex + 1));
  $('railDots').addEventListener('click', (e) => {
    const dot = e.target.closest('[data-jump-slide]');
    if (!dot) return;
    scrollToSlide(Number(dot.dataset.jumpSlide));
  });

  // Main spatial feed actions
  $('spatialFeed').addEventListener('click', (e) => {
    const giftLink = e.target.closest('[data-share-gift]');
    if (giftLink) return shareLink(giftLink.dataset.shareGift);
    const welcomeBtn = e.target.closest('[data-welcome-action]');
    if (welcomeBtn) {
      if (welcomeBtn.dataset.welcomeAction === 'overview') {
        resetFilters();
        renderAll();
        openModal('overviewModal');
      } else if (welcomeBtn.dataset.welcomeAction === 'reset-filters') {
        resetFilters();
        renderAll();
      } else {
        openAdmin();
      }
      return;
    }

    const editBtn = e.target.closest('[data-edit-wish]');
    if (editBtn) {
      startEditingWish(editBtn.dataset.editWish);
      return;
    }

    const reserveBtn = e.target.closest('[data-reserve-wish]');
    if (reserveBtn) {
      changeReservation(reserveBtn.dataset.reserveWish, false, reserveBtn);
      return;
    }

    const unreserveBtn = e.target.closest('[data-unreserve-wish]');
    if (unreserveBtn) {
      changeReservation(unreserveBtn.dataset.unreserveWish, true, unreserveBtn);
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
    if (portrait.open) return;
    if (e.key === 'Escape' && state.activeModal) {
      closeModal(state.activeModal);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      openAdmin();
      return;
    }
    if (!state.activeModal && (e.key === 'ArrowDown' || e.key === 'PageDown')) {
      e.preventDefault();
      scrollToSlide(state.activeSlideIndex + 1);
    } else if (!state.activeModal && (e.key === 'ArrowUp' || e.key === 'PageUp')) {
      e.preventDefault();
      scrollToSlide(state.activeSlideIndex - 1);
    }
  });

  // Smooth scroll-triggered transitions on wheel/trackpad and touch swipe
  let wheelLocked = false;
  let wheelDeltaAcc = 0;
  let wheelResetTimer = null;

  window.addEventListener(
    'wheel',
    (e) => {
      if (state.activeModal) return;
      if (e.target.closest('.modal-card, .topbar-occasions, .rail-dots')) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const slides = $('spatialFeed').querySelectorAll('.spatial-slide');
      if (slides.length <= 1) return;

      e.preventDefault();
      if (wheelLocked) return;

      wheelDeltaAcc += e.deltaY;
      clearTimeout(wheelResetTimer);
      wheelResetTimer = setTimeout(() => {
        wheelDeltaAcc = 0;
      }, 140);

      if (Math.abs(wheelDeltaAcc) >= 20) {
        const dir = wheelDeltaAcc > 0 ? 1 : -1;
        wheelDeltaAcc = 0;
        wheelLocked = true;
        scrollToSlide(state.activeSlideIndex + dir);
        setTimeout(() => {
          wheelLocked = false;
        }, 480);
      }
    },
    { passive: false }
  );

  // Touch swipe up/down support for mobile spatial transitions
  let touchStartY = null;
  let touchStartX = null;
  $('spatialFeed').addEventListener(
    'touchstart',
    (e) => {
      if (state.activeModal || e.touches.length !== 1) return;
      touchStartY = e.touches[0].clientY;
      touchStartX = e.touches[0].clientX;
    },
    { passive: true }
  );
  $('spatialFeed').addEventListener(
    'touchend',
    (e) => {
      if (touchStartY === null || state.activeModal) return;
      const touch = e.changedTouches[0];
      const dy = touchStartY - touch.clientY;
      const dx = Math.abs(touchStartX - touch.clientX);
      touchStartY = null;
      touchStartX = null;
      if (Math.abs(dy) > 48 && Math.abs(dy) > dx * 1.4) {
        const activeSlide = $('spatialFeed').querySelector('.spatial-slide.is-active');
        if (activeSlide) {
          const atTop = activeSlide.scrollTop <= 2;
          const atBottom = activeSlide.scrollTop + activeSlide.clientHeight >= activeSlide.scrollHeight - 4;
          if ((dy > 0 && !atBottom) || (dy < 0 && !atTop)) return;
        }
        scrollToSlide(state.activeSlideIndex + (dy > 0 ? 1 : -1));
      }
    },
    { passive: true }
  );

  // GitHub Auth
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

    if (saving) return;
    saving = true;
    $('adminModal').inert = true;
    const fail = (message) => {
      errBox.textContent = message;
      errBox.classList.remove('hidden');
    };
    try {
      const config = { owner, repo, branch, token };
      const check = await verifyGitHubAccess(config);
      if (!check.ok) return fail(check.error);
      config.branch = check.branch;
      let remote = await fetchWishesFromGitHub(config);
      if (!remote.ok) return fail(remote.error);
      if (state.mode === 'draft') {
        if (localStorage.getItem(DRAFT_STORAGE_KEY) !== draftSnapshot) {
          return fail('Черновик изменился в другой вкладке. Обновите страницу.');
        }
        remote = await publishDraft(config, remote, state.data);
        if (!remote.ok) return fail(remote.error);
      }
      if (!remote.data || !remote.sha) return fail('Список отсутствует. Проверьте ветку или создайте черновик.');

      state.repoConfig = { owner, repo, branch: check.branch };
      state.token = token;
      saveRepoConfig(state.repoConfig);
      saveToken(token, remember);
      state.data = mergeDataWithDefaults(remote.data);
      state.sha = remote.sha;
      state.mode = 'github';
      $('ghTokenInput').value = '';
      await refreshReservations();
      renderAll();
      showToast(`Подключено к ${owner}/${repo}!`);
    } catch {
      fail('Не удалось подтвердить запись на GitHub. Повторите подключение.');
      return;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Подключиться и открыть';
      saving = false;
      $('adminModal').inert = false;
    }
    await applyPendingPrefillIfReady();
  });

  $('enterDraftModeBtn').addEventListener('click', async () => {
    if (state.mode !== 'draft') {
      draftBase = state.data;
      const stored = saveDraftToStorage(state.data);
      if (!stored.ok) return showToast(stored.error);
      state.mode = 'draft';
    }
    renderAll();
    showToast('Открыт режим локального черновика');
    await applyPendingPrefillIfReady();
  });

  $('logoutAdminBtn').addEventListener('click', () => {
    clearSavedToken();
    state.token = '';
    state.sha = null;
    if (state.mode === 'draft') {
      closeModal('adminModal');
      showToast('Черновик сохранён на этом устройстве');
      return;
    }
    state.mode = 'public';
    resetWishForm();
    renderAll();
    showToast('Вы вышли из панели управления');
  });

  $('syncGithubBtn').addEventListener('click', async () => {
    if (state.mode !== 'github' || saving) return;
    if (state.editingId) return showToast('Сохраните или отмените редактирование перед обновлением.');
    const original = state.data;
    const remote = await fetchWishesFromGitHub({ ...state.repoConfig, token: state.token });
    if (saving || state.data !== original || state.mode !== 'github' || state.editingId) return;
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

  $('bookmarkletLink')?.addEventListener('click', (e) => {
    e.preventDefault();
    showToast('Перетащите эту кнопку на панель закладок браузера (Ctrl+Shift+B)!');
  });

  $('copyBookmarkletBtn')?.addEventListener('click', async () => {
    const code = buildBookmarkletCode(window.location.href);
    try {
      await navigator.clipboard.writeText(code);
      showToast('Код закладки скопирован! Создайте закладку в браузере и вставьте в поле URL.');
    } catch {
      showToast('Перетащите зелёную кнопку на панель закладок');
    }
  });

  window.addEventListener('message', (event) => {
    if (event.source === window && event.data?.source === 'wishlist-ext' && event.data?.type === 'WISHLIST_EXT_READY') {
      renderAdminChrome();
    }
  });

  window.addEventListener('hashchange', async () => {
    if (saving) return;
    openGiftLink();
    capturePrefillFromHash();
    await applyPendingPrefillIfReady();
  });

  $('wishUrlInput').addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text/plain');
    if (!e.isTrusted || !text || !/[\r\n]/.test(text)) return;
    // URL inputs strip line breaks, which can join a shared product name to its link.
    e.preventDefault();
    e.target.value = text.replace(/[\r\n]+/g, ' ');
    cancelImport();
    importGift();
  });
  $('wishUrlInput').addEventListener('input', (e) => {
    cancelImport();
    if (e.isTrusted && e.inputType === 'insertFromPaste') importGift();
  });
  $('wishForm').addEventListener('submit', (e) => {
    e.preventDefault();
    importGift();
  });

  $('parseUrlBtn').addEventListener('click', runUrlRecognition);
  $('editWishForm').addEventListener('input', (e) => {
    if (e.target.id === 'editUrlInput') {
      cancelEditorWork();
      if (e.inputType === 'insertFromPaste') runUrlRecognition();
    } else {
      pendingRecognition?.add(e.target.id);
    }
  });
  $('editUrlInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runUrlRecognition();
    }
  });

  $('wishTitleInput').addEventListener('input', updateEditorSpatialPreview);
  $('wishStoreInput').addEventListener('input', updateEditorSpatialPreview);
  $('wishWatermarkInput').addEventListener('input', updateEditorSpatialPreview);
  $('wishImageInput').addEventListener('input', () => {
    imageRevision++;
    $('editorStatusBox').classList.add('hidden');
    state.currentImageIsCutout = false;
    updateEditorSpatialPreview();
  });

  $('cutoutNowBtn').addEventListener('click', async () => {
    const val = $('wishImageInput').value.trim();
    if (!val) {
      showToast('Сначала укажите или вставьте картинку');
      return;
    }
    if (isSafeHttpUrl(val)) {
      const revision = ++imageRevision;
      const ok = await attemptRemoteCutout(val, revision);
      if (revision !== imageRevision) return;
      $('editorStatusBox').classList.add('hidden');
      showToast(ok ? 'Белый фон вырезан ✂️' : 'Фон сложный или защищён CORS — оставил в стеклянной рамке');
    } else {
      showToast('Картинка уже обработана локально');
    }
  });

  $('wishImageFileInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleImageUploadOrPaste(file, $('wishTitleInput').value || 'gift');
    e.target.value = '';
  });

  $('editWishForm').addEventListener('paste', (e) => {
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
  $('saveAsNewBtn')?.addEventListener('click', () => {
    state.editingId = null;
    $('editWishForm').requestSubmit();
  });

  $('editWishForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('wishTitleInput').value.trim();
    if (saving || !title) return;
    cancelEditorWork();

    const rawUrl = $('editUrlInput').value.trim();
    const cleanUrl = rawUrl ? normalizeUrl(rawUrl) || '' : '';
    if (rawUrl && !cleanUrl) return showToast('Проверьте ссылку на магазин.');
    if (duplicateWish(state.data.wishes, cleanUrl, state.editingId)) {
      return showToast('Этот подарок уже есть в списке.');
    }
    const rawPrice = $('wishPriceInput').value.trim();
    const price = rawPrice === '' ? null : Math.max(0, Math.round(Number(rawPrice)));
    const image = normalizeImagePath($('wishImageInput').value);
    const specs = $('wishSpecsInput')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (!state.editingId) newWishIdentity ??= createWishIdentity();
    const existing = state.data.wishes.find(w => w.id === state.editingId);
    if (state.editingId && !existing) return showToast('Карточка удалена. Добавьте её как новую.');
    const wishPayload = {
      ...(existing || newWishIdentity),
      title,
      url: cleanUrl,
      price: Number.isFinite(price) ? price : null,
      currency: $('wishCurrencyInput').value || state.data.profile.currency || '₽',
      store: $('wishStoreInput').value.trim() || (cleanUrl ? detectStoreInfo(cleanUrl).name : ''),
      image,
      isCutout: state.currentImageIsCutout || isCutoutImage({ image }),
      watermark: $('wishWatermarkInput').value.trim(),
      specs,
      occasions: [...state.selectedOccasionsInForm],
      priority: $('wishPriorityInput').value || 'medium',
      status: $('wishStatusInput').value || 'available',
      note: $('wishNoteInput').value.trim(),
    };
    const wishes = existing
      ? state.data.wishes.map(w => w.id === existing.id ? wishPayload : w)
      : [wishPayload, ...state.data.wishes];

    const saveBtn = $('saveWishBtn');
    const feedback = $('wishFormFeedback');
    feedback.classList.add('hidden');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Сохраняю...';

    const saved = await persistChanges(
      state.editingId ? `Update wish: ${title}` : `Add wish: ${title}`,
      { ...state.data, wishes }
    );

    saveBtn.disabled = false;
    if (!saved.ok) {
      saveBtn.textContent = state.editingId ? '💾 Обновить подарок' : '💾 Сохранить в вишлист';
      feedback.textContent = saved.error;
      feedback.className = 'inline-alert error';
      $('editorStatusBox').textContent = saved.error;
      $('editorStatusBox').className = 'parse-status is-error';
      return;
    }

    finishGiftSave(title);
  });

  $('adminWishesList').addEventListener('click', async (e) => {
    if (!e.target.closest('button')) return;
    const editBtn = e.target.closest('[data-edit-wish]');
    if (editBtn) {
      startEditingWish(editBtn.dataset.editWish);
      return;
    }
    if (state.editingId) return showToast('Сначала сохраните или отмените редактирование.');

    const delBtn = e.target.closest('[data-delete-wish]');
    if (delBtn) {
      const id = delBtn.dataset.deleteWish;
      const target = state.data.wishes.find((w) => w.id === id);
      if (!target) return;
      if (!window.confirm(`Удалить «${target.title}»?`)) return;
      const wishes = state.data.wishes.filter(w => w.id !== id);
      const saved = await persistChanges(`Remove wish: ${target.title}`, { ...state.data, wishes });
      if (!saved.ok) {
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
      const status = item.status === 'gifted' ? 'available' : 'gifted';
      const wishes = state.data.wishes.map(w => w.id === id ? { ...w, status } : w);
      const saved = await persistChanges(`Toggle status for: ${item.title}`, { ...state.data, wishes });
      if (!saved.ok) {
        showToast(saved.error);
        return;
      }
      renderAll();
      showToast(status === 'gifted' ? 'Отмечено как подаренное 🎁' : 'Снова свободно ✨');
      return;
    }

    const moveBtn = e.target.closest('[data-move-wish]');
    if (moveBtn) {
      const id = moveBtn.dataset.moveWish;
      const dir = Number(moveBtn.dataset.dir);
      const idx = state.data.wishes.findIndex((w) => w.id === id);
      const nextIdx = idx + dir;
      if (idx < 0 || nextIdx < 0 || nextIdx >= state.data.wishes.length) return;
      const wishes = [...state.data.wishes];
      [wishes[idx], wishes[nextIdx]] = [wishes[nextIdx], wishes[idx]];
      const saved = await persistChanges('Reorder wishlist items', { ...state.data, wishes });
      if (!saved.ok) {
        showToast(saved.error);
        return;
      }
      renderAll();
    }
  });

  $('exportJsonBtn').addEventListener('click', downloadWishesJson);

  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.editingId) return showToast('Сначала завершите редактирование подарка.');

    const occasionsList = $('setOccasionsInput')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const profile = {
      ...state.data.profile,
      title: $('setTitleInput').value.trim() || 'Вишлист Даниила',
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

    const saved = await persistChanges('Update wishlist settings', { ...state.data, profile });
    btn.disabled = false;
    btn.textContent = '💾 Сохранить настройки';

    if (!saved.ok) {
      feedback.textContent = saved.error;
      feedback.className = 'inline-alert error';
      return;
    }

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
  capturePrefillFromHash();
  bindEvents();
  loadInitialData().then(openGiftLink);

  if (window.location.hash === '#admin') {
    renderAdminChrome();
    openModal('adminModal');
  }
}

init();
