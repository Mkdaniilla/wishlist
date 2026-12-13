import {
  parseProductUrl,
  detectStoreInfo,
  isSafeHttpUrl,
  normalizeUrl,
  buildSpatialWatermark,
  isWishlistExtensionInstalled,
} from './parser.js';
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
  lastParsedUrl: '',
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
  const isAnonReserved = state.reservedIds.has(wish.id);
  const isReservedByMe = isAnonReserved && Boolean(getMyReserveToken(wish.id));
  const isTaken = isGifted || isOwnerReserved || isAnonReserved;
  return { isGifted, isOwnerReserved, isAnonReserved, isReservedByMe, isTaken };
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
      }
      state.mode = 'github';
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
  const fullTitle = profile.ownerName
    ? `${profile.title} — ${profile.ownerName}`
    : profile.title || 'Вишлист Даниила';

  document.title = fullTitle;
  $('topbarBrand').textContent = fullTitle;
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
  const list = Array.from(occSet).slice(0, 4);
  row.innerHTML = [
    `<button type="button" class="occasion-pill ${
      state.filters.occasion === 'all' ? 'active' : ''
    }" data-occasion="all">Все</button>`,
    ...list.map(
      (o) =>
        `<button type="button" class="occasion-pill ${
          state.filters.occasion === o ? 'active' : ''
        }" data-occasion="${escapeHtml(o)}">${getOccasionIcon(o)} ${escapeHtml(o)}</button>`
    ),
  ].join('');
}

function renderWelcomeSlide(isFilteredEmpty = false) {
  const { profile } = state.data;
  const fullTitle = profile.ownerName
    ? `${profile.title} — ${profile.ownerName}`
    : profile.title || 'Вишлист Даниила';

  const btnText = isFilteredEmpty ? 'СБРОСИТЬ ФИЛЬТРЫ' : '✨ ДОБАВИТЬ ПЕРВЫЙ ПОДАРОК';
  const btnAction = isFilteredEmpty ? 'reset-filters' : 'open-admin';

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
            isFilteredEmpty ? 'По текущим фильтрам ничего не нашлось' : 'Пока нет добавленных подарков'
          }</p>
          <p class="glass-desc">${escapeHtml(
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

function renderSpatialFeed() {
  const feed = $('spatialFeed');
  const rail = $('verticalSlideRail');
  const dotsEl = $('railDots');
  const filtered = getFilteredWishes();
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
      const safeLink = isSafeHttpUrl(wish.url) ? wish.url : '';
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
              ? '<div class="scroll-cue">Крутите колесо мыши ↓ — товары сменятся прямо в комнате</div>'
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
  $('overviewStatsLine').textContent = `${total} идей · ${free} свободно`;

  const grid = $('overviewGrid');
  if (filtered.length === 0) {
    grid.innerHTML = '<p class="muted-text">Ничего не найдено по фильтрам.</p>';
    return;
  }

  grid.innerHTML = filtered
    .map((wish, idx) => {
      const avail = getWishAvailability(wish);
      const priceStr = formatPrice(wish.price, wish.currency) || 'Без цены';
      const safeImage = normalizeImagePath(wish.image);
      return `
        <button type="button" class="overview-card" data-jump-slide="${idx}">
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
              <span>${avail.isGifted ? '🎁 Подарено' : avail.isTaken ? '🎀 Занято' : '🟢 Свободно'}</span>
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
      const statusLabel = avail.isGifted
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
    badge.textContent = '🟡 Локальный режим';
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
      extBadge.innerHTML =
        '🟢 <strong>Расширение Chrome подключено!</strong> Можете просто вставлять ссылки Яндекс Маркета, Ozon или WB прямо в поле ниже — цена и фото подгрузятся сами.';
    } else {
      extBadge.innerHTML =
        'Чтобы просто вставлять ссылку в поле ниже и цена/фото подгружались сами: подключите расширение из папки <code>chrome-extension</code> в Chrome (или перетащите кнопку <strong>📌 В вишлист</strong> на панель закладок).';
    }
  }
}

async function fillFormFromPrefill(payload) {
  if (!payload || typeof payload !== 'object') return;
  resetWishForm();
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
    $('wishUrlInput').value = cleanUrl;
    state.lastParsedUrl = cleanUrl;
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

  const box = $('parseStatusBox');
  box.textContent = `📌 Загружено с открытой вкладки (${storeName || 'сайт'}): проверьте поля и нажмите «Сохранить в вишлист».`;
  box.className = 'parse-status is-success';

  if (imageUrl) {
    $('wishImageInput').value = imageUrl;
    updateEditorSpatialPreview();
    if ($('autoCutoutCheck').checked) {
      box.textContent = '📌 Данные загружены с вкладки! Пробую вырезать белый фон у фото...';
      const cutOk = await attemptRemoteCutout(imageUrl);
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
  $(modalId).classList.add('hidden');
  if (state.activeModal === modalId) state.activeModal = null;
  if (modalId === 'adminModal' && state.editingId) {
    resetWishForm();
  }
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
    showToast(res.error || 'Не удалось забронировать');
    return;
  }

  state.reservedIds.add(wishId);
  const keepIdx = state.activeSlideIndex;
  renderAll();
  scrollToSlide(keepIdx);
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
  const keepIdx = state.activeSlideIndex;
  renderAll();
  scrollToSlide(keepIdx);
  showToast('Бронь снята — подарок снова свободен ✨');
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
      '<span class="preview-empty-hint">Здесь появится фото товара на фоне комнаты · можно вставить скриншот через <strong>Ctrl+V</strong></span>';
    return;
  }

  box.innerHTML = `<img src="${escapeHtml(clean)}" data-media-src="${escapeHtml(
    clean
  )}" data-store="${escapeHtml($('wishStoreInput').value || 'Подарок')}" alt="Превью" referrerpolicy="no-referrer" />`;
  attachMediaFallbackHandlers(box);
}

function resetWishForm() {
  state.editingId = null;
  state.lastParsedUrl = '';
  state.currentImageIsCutout = false;
  $('wishForm').reset();
  $('autoCutoutCheck').checked = true;
  $('wishCurrencyInput').value = state.data.profile.currency || '₽';
  $('wishPriorityInput').value = 'medium';
  $('wishStatusInput').value = 'available';
  $('wishFormHeading').textContent = '✨ Добавить подарок по ссылке';
  $('saveWishBtn').textContent = '💾 Сохранить в вишлист';
  $('saveAsNewBtn')?.classList.add('hidden');
  $('cancelEditBtn').classList.add('hidden');
  $('parseStatusBox').classList.add('hidden');
  $('wishFormFeedback').classList.add('hidden');
  state.selectedOccasionsInForm = [];
  renderOccasionSelectorInForm();
  updateEditorSpatialPreview();
}

function startEditingWish(wishId) {
  const wish = state.data.wishes.find((w) => w.id === wishId);
  if (!wish) return;

  state.editingId = wish.id;
  state.lastParsedUrl = wish.url || '';
  state.currentImageIsCutout = Boolean(wish.isCutout);
  $('wishFormHeading').textContent = '✏️ Редактировать подарок';
  $('saveWishBtn').textContent = '💾 Обновить подарок';
  $('saveAsNewBtn')?.classList.remove('hidden');
  $('cancelEditBtn').classList.remove('hidden');

  $('wishUrlInput').value = wish.url || '';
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

async function persistChanges(commitMessage) {
  if (state.mode === 'github') {
    const res = await saveWishesToGitHub(
      { ...state.repoConfig, token: state.token },
      state.data,
      commitMessage,
      state.sha
    );
    if (!res.ok) {
      if (res.conflict && res.remoteData) {
        state.data = mergeDataWithDefaults(res.remoteData);
        state.sha = res.remoteSha;
        renderAll();
      }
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
    reader.readAsDataURL(blob);
  });
}

async function attemptRemoteCutout(imageUrl) {
  if (!imageUrl || !isSafeHttpUrl(imageUrl)) return false;
  const box = $('parseStatusBox');
  box.textContent = '✂️ Вырезаю белый фон, чтобы товар парил в комнате...';
  box.className = 'parse-status';

  const cut = await tryCutoutRemoteImageUrl(imageUrl);
  if (!cut.ok || !cut.blob) {
    state.currentImageIsCutout = false;
    return false;
  }

  const storedPath = await storeProcessedBlob(cut.blob, $('wishTitleInput').value || 'gift');
  if (storedPath && isSafeMediaUrl(storedPath)) {
    $('wishImageInput').value = storedPath;
    state.currentImageIsCutout = true;
    updateEditorSpatialPreview();
    return true;
  }
  return false;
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
  box.textContent = 'Распознаю название, картинку и цену товара...';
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
  if (parsed.title) {
    $('wishTitleInput').value = parsed.title;
    const [w1, w2] = buildSpatialWatermark(parsed.title, parsed.store);
    $('wishWatermarkInput').value = `${w1} ${w2}`;
  }
  if (parsed.price !== null) $('wishPriceInput').value = String(parsed.price);
  if (parsed.currency) $('wishCurrencyInput').value = parsed.currency;
  if (parsed.description && !$('wishNoteInput').value.trim()) {
    $('wishNoteInput').value = parsed.description;
  }

  state.currentImageIsCutout = false;
  box.textContent = parsed.statusMessage;
  box.className = `parse-status ${parsed.blocked || !parsed.image ? 'is-warn' : 'is-success'}`;

  if (parsed.image) {
    $('wishImageInput').value = parsed.image;
    updateEditorSpatialPreview();
    if ($('autoCutoutCheck').checked) {
      box.textContent = `${parsed.statusMessage} Пробую убрать белый фон...`;
      const cutSuccess = await attemptRemoteCutout(parsed.image);
      if (cutSuccess) {
        box.textContent = `Готово! Распознали товар с ${parsed.store} и красиво вырезали фон ✨`;
        box.className = 'parse-status is-success';
      } else {
        box.textContent = parsed.statusMessage;
        box.className = 'parse-status is-success';
      }
    }
  } else {
    updateEditorSpatialPreview();
  }
}

async function handleImageUploadOrPaste(fileOrBlob, nameHint = 'gift') {
  if (!fileOrBlob) return;
  const preview = $('wishImagePreviewBox');
  preview.innerHTML = '<span class="preview-empty-hint">⏳ Обрабатываю изображение...</span>';

  let finalBlob = fileOrBlob;
  let isCutout = false;

  if ($('autoCutoutCheck').checked) {
    const cutRes = await processBlobForCutout(fileOrBlob);
    if (cutRes.cutoutDone && cutRes.blob) {
      finalBlob = cutRes.blob;
      isCutout = true;
    }
  }

  const stored = await storeProcessedBlob(finalBlob, nameHint);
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

  $('openOverviewBtn').addEventListener('click', () => {
    renderOverviewModal();
    openModal('overviewModal');
  });

  const openAdmin = async () => {
    renderAdminChrome();
    openModal('adminModal');
    if (state.mode === 'github' && !state.editingId) {
      const remote = await fetchWishesFromGitHub({ ...state.repoConfig, token: state.token });
      if (remote.ok && remote.data && remote.sha && remote.sha !== state.sha) {
        state.data = mergeDataWithDefaults(remote.data);
        state.sha = remote.sha;
        renderAll();
      }
    }
  };

  $('openAdminBtn').addEventListener('click', openAdmin);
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
    const card = e.target.closest('[data-jump-slide]');
    if (!card) return;
    const idx = Number(card.dataset.jumpSlide);
    closeModal('overviewModal');
    scrollToSlide(idx);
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
    const welcomeBtn = e.target.closest('[data-welcome-action]');
    if (welcomeBtn) {
      if (welcomeBtn.dataset.welcomeAction === 'reset-filters') {
        state.filters = { occasion: 'all', search: '', status: 'all', budget: 'all', sort: 'custom' };
        $('searchInput').value = '';
        $('statusFilter').value = 'all';
        $('budgetFilter').value = 'all';
        $('sortSelect').value = 'custom';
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
      handleReserveAction(reserveBtn.dataset.reserveWish);
      return;
    }

    const unreserveBtn = e.target.closest('[data-unreserve-wish]');
    if (unreserveBtn) {
      handleUnreserveAction(unreserveBtn.dataset.unreserveWish);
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
    await applyPendingPrefillIfReady();
  });

  $('enterDraftModeBtn').addEventListener('click', async () => {
    state.mode = 'draft';
    saveDraftToStorage(state.data);
    renderAll();
    showToast('Открыт режим локального черновика');
    await applyPendingPrefillIfReady();
  });

  $('logoutAdminBtn').addEventListener('click', () => {
    clearSavedToken();
    state.token = '';
    state.sha = null;
    if (state.mode === 'github') state.mode = 'public';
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
    capturePrefillFromHash();
    await applyPendingPrefillIfReady();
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

  $('wishTitleInput').addEventListener('input', updateEditorSpatialPreview);
  $('wishStoreInput').addEventListener('input', updateEditorSpatialPreview);
  $('wishWatermarkInput').addEventListener('input', updateEditorSpatialPreview);
  $('wishImageInput').addEventListener('input', () => {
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
      const ok = await attemptRemoteCutout(val);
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
  $('saveAsNewBtn')?.addEventListener('click', () => {
    state.editingId = null;
    $('wishForm').requestSubmit();
  });

  $('wishForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('wishTitleInput').value.trim();
    if (!title) return;

    const rawUrl = $('wishUrlInput').value.trim();
    const cleanUrl = rawUrl ? normalizeUrl(rawUrl) || '' : '';
    const rawPrice = $('wishPriceInput').value.trim();
    const price = rawPrice === '' ? null : Math.max(0, Math.round(Number(rawPrice)));
    const image = normalizeImagePath($('wishImageInput').value);
    const specs = $('wishSpecsInput')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const wishPayload = {
      id: state.editingId || `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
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
      saveBtn.textContent = state.editingId ? '💾 Обновить подарок' : '💾 Сохранить в вишлист';
      feedback.textContent = saved.error;
      feedback.className = 'inline-alert error';
      return;
    }

    if (!state.editingId) state.activeSlideIndex = 0;
    resetWishForm();
    renderAll();
    launchConfetti();
    showToast(
      state.mode === 'github'
        ? 'Подарок сохранён в GitHub! На сайте обновится через ~20 сек.'
        : 'Подарок добавлен в сцену!'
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

  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const prevProfile = structuredClone(state.data.profile);

    const occasionsList = $('setOccasionsInput')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    state.data.profile = {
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
  capturePrefillFromHash();
  bindEvents();
  loadInitialData();

  if (window.location.hash === '#admin') {
    renderAdminChrome();
    openModal('adminModal');
  }
}

init();
