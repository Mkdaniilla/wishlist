/**
 * Product URL recognition engine for static GitHub Pages wishlists.
 * Extracts title, image, price, currency, description, and store name
 * using OpenGraph, Schema.org JSON-LD, Microdata, Microlink, and CORS fallbacks.
 */

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'yclid',
  'ymclid',
  'gclid',
  'fbclid',
  'etext',
  'asbh',
  '_openstat',
  'from',
  'referrer',
  'sp_atk',
  'xptdk',
]);

const STORE_RULES = [
  { match: /(^|\.)ozon\.ru$/i, name: 'Ozon', badge: 'OZ' },
  { match: /(^|\.)(wildberries\.ru|wb\.ru)$/i, name: 'Wildberries', badge: 'WB' },
  { match: /(^|\.)(market\.yandex\.ru|ya\.cc)$/i, name: 'Яндекс Маркет', badge: 'ЯМ' },
  { match: /(^|\.)megamarket\.ru$/i, name: 'Мегамаркет', badge: 'ММ' },
  { match: /(^|\.)dns-shop\.ru$/i, name: 'DNS', badge: 'DNS' },
  { match: /(^|\.)mvideo\.ru$/i, name: 'М.Видео', badge: 'МВ' },
  { match: /(^|\.)eldorado\.ru$/i, name: 'Эльдорадо', badge: 'ЭЛ' },
  { match: /(^|\.)citilink\.ru$/i, name: 'Ситилинк', badge: 'СЛ' },
  { match: /(^|\.)goldapple\.ru$/i, name: 'Золотое Яблоко', badge: 'ЗЯ' },
  { match: /(^|\.)lamoda\.ru$/i, name: 'Lamoda', badge: 'LM' },
  { match: /(^|\.)chitai-gorod\.ru$/i, name: 'Читай-город', badge: 'ЧГ' },
  { match: /(^|\.)litres\.ru$/i, name: 'Литрес', badge: 'ЛТ' },
  { match: /(^|\.)labirint\.ru$/i, name: 'Лабиринт', badge: 'ЛБ' },
  { match: /(^|\.)aliexpress\./i, name: 'AliExpress', badge: 'ALI' },
  { match: /(^|\.)amazon\./i, name: 'Amazon', badge: 'AMZ' },
  { match: /(^|\.)apple\.com$/i, name: 'Apple', badge: 'APP' },
  { match: /(^|\.)store\.steampowered\.com$/i, name: 'Steam', badge: 'STM' },
  { match: /(^|\.)avito\.ru$/i, name: 'Авито', badge: 'АВ' },
  { match: /(^|\.)re-store\.ru$/i, name: 'restore:', badge: 'RS' },
  { match: /(^|\.)detmir\.ru$/i, name: 'Детский мир', badge: 'ДМ' },
  { match: /(^|\.)sportmaster\.ru$/i, name: 'Спортмастер', badge: 'СМ' },
  { match: /(^|\.)youtube\.com$|(^|\.)youtu\.be$/i, name: 'YouTube', badge: 'YT' },
];

const BLOCKED_TITLE_PATTERNS = [
  /just a moment/i,
  /attention required/i,
  /checking your browser/i,
  /verify you are human/i,
  /robot or human/i,
  /access denied/i,
  /403 forbidden/i,
  /404 not found/i,
  /page not found/i,
  /cloudflare/i,
  /antibot/i,
  /captcha/i,
  /showcaptcha/i,
  /доступ.*(?:ограничен|запрещ[её]н)|товар не найден|страница не найдена|ошибка доступа/i,
  /^(?:403|404|429|5\d\d)\b|temporarily unavailable/i,
  /подтвердите,?\s*что\s*вы\s*не\s*робот/i,
  /включите\s*javascript/i,
  /enable\s*javascript/i,
  /sorry,?\s*something went wrong/i,
  /please wait/i,
  /^yandex$/i,
  /^яндекс$/i,
  /^яндекс\s*маркет$/i,
  /^finds everything$/i,
];

const TITLE_SUFFIX_NOISE = [
  /\s+on\s+Steam$/i,
  /\s*[|—–-]\s*купить\s+по\s+выгодной\s+цене.*$/i,
  /\s*[|—–-]\s*купить\s+в\s+интернет-магазине.*$/i,
  /\s*[|—–-]\s*OZON.*$/i,
  /\s*[|—–-]\s*Wildberries.*$/i,
  /\s*[|—–-]\s*Яндекс\s*Маркет.*$/i,
  /\s*[|—–-]\s*интернет-магазин.*$/i,
  /\s*[|—–-]\s*DNS.*$/i,
  /\s*[|—–-]\s*М\.Видео.*$/i,
  /\s*[|—–-]\s*Золотое\s*Яблоко.*$/i,
  /\s*[|—–-]\s*Читай-город.*$/i,
  /\s*[|—–-]\s*Amazon\..*$/i,
];

export function isSafeHttpUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let candidate = raw.trim();
  if (!candidate) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  try {
    const url = new URL(candidate);
    if (url.username || url.password || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
      return null;
    }
    for (const key of Array.from(url.searchParams.keys())) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) {
        url.searchParams.delete(key);
      }
    }
    return url.toString();
  } catch {
    return null;
  }
}

// Store share sheets can include a title and description alongside the URL.
export function productUrlFromText(text) {
  const raw = text.trim();
  const links = raw.match(/https?:\/\/[^\s<>"«»]+/gi);
  if (links && (links.length !== 1 || /^[a-z][\w+.-]*:(?!\/\/)/i.test(raw))) return null;
  const clean = normalizeUrl(links?.[0] || raw);
  return clean && new URL(clean).hostname.includes('.') ? clean : null;
}

// Compare product identities, keeping explicit variant selections.
export function productKey(raw) {
  const normalized = normalizeUrl(raw);
  if (!normalized) return '';
  const u = new URL(normalized);
  const host = u.host.replace(/^www\./, '');
  const id = host === 'market.yandex.ru' ? u.pathname.match(/^\/card\/[^/]+\/(\d+)\/?$/)?.[1]
    : host === 'ozon.ru' ? u.pathname.match(/^\/product\/(?:[^/]*-)?(\d+)\/?$/)?.[1]
    : host === 'wildberries.ru' ? u.pathname.match(/^\/catalog\/(\d+)\/detail\.aspx$/)?.[1] : null;
  if (id) {
    const variant = ['sku', 'size', 'color', 'variant', 'offerid'].map(k => u.searchParams.get(k) || '');
    return JSON.stringify([host, id, ...variant]);
  }
  u.searchParams.sort();
  return host + u.pathname.replace(/\/$/, '') + u.search + u.hash;
}

export function detectStoreInfo(rawUrl) {
  try {
    const { hostname } = new URL(rawUrl);
    const cleanHost = hostname.replace(/^www\./i, '');
    for (const rule of STORE_RULES) {
      if (rule.match.test(cleanHost)) {
        return { name: rule.name, host: cleanHost, badge: rule.badge };
      }
    }
    const label = cleanHost.split('.')[0] || cleanHost;
    return {
      name: cleanHost,
      host: cleanHost,
      badge: label.slice(0, 3).toUpperCase(),
    };
  } catch {
    return { name: 'Магазин', host: '', badge: 'WEB' };
  }
}

function isBlockedOrGenericTitle(title, storeName) {
  if (!title) return true;
  const trimmed = title.trim();
  if (trimmed.length < 3) return true;
  if (BLOCKED_TITLE_PATTERNS.some((re) => re.test(trimmed))) return true;
  const normalizedTitle = trimmed.toLowerCase();
  const normalizedStore = (storeName || '').toLowerCase();
  if (normalizedStore && normalizedTitle === normalizedStore) return true;
  if (/^(ozon|wildberries|wb|яндекс маркет|dns|amazon|aliexpress)$/i.test(trimmed)) {
    return true;
  }
  return false;
}

function cleanProductTitle(rawTitle) {
  if (!rawTitle) return '';
  let title = rawTitle.replace(/\s+/g, ' ').trim();
  title = title.replace(/^купить\s+/i, '');
  for (const pattern of TITLE_SUFFIX_NOISE) {
    title = title.replace(pattern, '');
  }
  return title.trim();
}

function cleanProductDescription(rawDesc) {
  if (!rawDesc) return '';
  let desc = String(rawDesc).replace(/\s+/g, ' ').trim();
  if (/купить\s+.*(недорого|выгодн|доставк|интернет-магазин)/i.test(desc)) {
    // Strip leading SEO marketing spam sentence if possible
    const parts = desc.split(/(?<=[.!])\s+/);
    const filtered = parts.filter((p) => !/доставк|низким ценам|выгодной цене|интернет-магазин/i.test(p));
    desc = filtered.join(' ').trim();
  }
  return desc.slice(0, 220);
}

export function buildSpatialWatermark(title, store = '') {
  const words = String(title || '')
    .replace(/[«»"'()[\],.:;!?/]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  const generic = new Set(['BLACK', 'WHITE', 'BLUE', 'RED', 'GREEN', 'PINK', 'GOLD', 'SILVER', 'GRAY', 'GREY', 'ONE', 'TWO', 'THREE']);
  // Prefer crisp brand/model tokens (Latin or alphanumeric) if present, else clean short words
  const brandTokens = words.filter(
    (w) => /^[A-Za-z0-9-]+$/.test(w) && w.length <= 12 && !generic.has(w.toUpperCase())
  );
  if (brandTokens.length >= 2) {
    return [brandTokens[0].toUpperCase(), brandTokens[1].toUpperCase()];
  }
  if (brandTokens.length === 1) {
    const other = words.find((w) => w !== brandTokens[0] && w.length <= 11) || store || 'GIFT';
    return [brandTokens[0].toUpperCase(), other.toUpperCase().slice(0, 12)];
  }
  if (words.length >= 2) {
    return [words[0].toUpperCase().slice(0, 12), words[1].toUpperCase().slice(0, 12)];
  }
  if (words.length === 1) {
    return [
      (store || 'GIFT').toUpperCase().slice(0, 12),
      words[0].toUpperCase().slice(0, 12),
    ];
  }
  return ['WISH', 'LIST'];
}

const RU_MARKETPLACE_HOSTS =
  /(^|\.)(market\.yandex\.ru|ozon\.ru|wildberries\.ru|wb\.ru|megamarket\.ru|avito\.ru|dns-shop\.ru|mvideo\.ru|eldorado\.ru|citilink\.ru|goldapple\.ru|lamoda\.ru|chitai-gorod\.ru|detmir\.ru|sportmaster\.ru)$/i;

const LATIN_KEEP_WORDS = new Set([
  'apple', 'iphone', 'ipad', 'macbook', 'airpods', 'watch', 'sony', 'samsung',
  'xiaomi', 'huawei', 'honor', 'lenovo', 'asus', 'acer', 'dell', 'hp', 'msi',
  'lg', 'bosch', 'philips', 'dyson', 'nike', 'adidas', 'puma', 'reebok',
  'new', 'balance', 'asics', 'zara', 'uniqlo', 'lego', 'steam', 'nintendo',
  'switch', 'playstation', 'xbox', 'jbl', 'marshall', 'bose', 'sennheiser',
  'logitech', 'razer', 'keychron', 'delonghi', 'tefal', 'braun', 'garmin',
  'ztto', 'giyo', 'ssy', 'ufo', 'helmet', 'fox', 'giro', 'bell', 'poc', 'leatt',
  'shimano', 'sram', 'rockshox', 'pro', 'max', 'mini', 'plus', 'ultra', 'air',
  'lite', 'neo', 'se', 'usb', 'type', 'wifi', 'bluetooth', 'ssd', 'hdd',
  'led', 'rgb', 'oled', 'qled', 'hdr', 'smart', 'home', 'kit', 'set', 'black',
  'white', 'blue', 'red', 'green', 'pink', 'gold', 'silver', 'gray', 'grey',
  'av', 'fv', 'gp', 'mtb', 'bmx', 'enduro', 'trail', 'one', 'two', 'three',
]);

function looksEnglishOrBrand(lower) {
  if (/[wq]/.test(lower)) return true;
  if (/th|ee|oo|ea|ph|gh|ck|wh|qu/.test(lower)) return true;
  // Bare 'c' outside 'ch'/'sch' is never produced by Russian URL transliteration
  const withoutCh = lower.replace(/s?ch/g, '');
  if (withoutCh.includes('c')) return true;
  return false;
}

function translitRussianWord(word) {
  const lower = word.toLowerCase();
  if (lower === 'avfv') return 'AV/FV';
  if (lower === 'grud') return 'грудь';
  if (/\d/.test(lower)) return word.toUpperCase();
  // Keep 2-4 letter consonant-only acronyms (ssy, gp, usb, etc.) uppercase
  if (lower.length >= 2 && lower.length <= 4 && !/[aeiou]/i.test(lower)) {
    return word.toUpperCase();
  }
  if (LATIN_KEEP_WORDS.has(lower)) {
    return lower.length <= 3 && !/^(new|red|air|max|pro|one|two|fox|poc|av|fv|gp|set|kit|home)$/.test(lower)
      ? lower.toUpperCase()
      : lower.charAt(0).toUpperCase() + lower.slice(1);
  }
  if (looksEnglishOrBrand(lower)) {
    return word.charAt(0).toUpperCase() + word.slice(1);
  }

  let s = lower;
  // Common Russian ending patterns first
  s = s.replace(/yye$/g, 'ые')
       .replace(/iye$/g, 'ие')
       .replace(/oye$/g, 'ое')
       .replace(/aya$/g, 'ая')
       .replace(/ykh$/g, 'ых')
       .replace(/ikh$/g, 'их')
       .replace(/ogo$/g, 'ого')
       .replace(/ego$/g, 'его');

  const multi = [
    ['shch', 'щ'], ['sch', 'щ'], ['yo', 'ё'], ['zh', 'ж'], ['ch', 'ч'],
    ['sh', 'ш'], ['yu', 'ю'], ['ya', 'я'], ['kh', 'х'], ['ts', 'ц'],
    ['ye', 'е'], ['ey', 'ей'], ['iy', 'ий'], ['oy', 'ой'], ['ay', 'ай'],
    ['uy', 'уй'], ['yy', 'ый'],
  ];
  for (const [lat, cyr] of multi) {
    s = s.split(lat).join(cyr);
  }

  const single = {
    a: 'а', b: 'б', v: 'в', g: 'г', d: 'д', e: 'е', z: 'з', i: 'и',
    j: 'й', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', p: 'п', r: 'р',
    s: 'с', t: 'т', u: 'у', f: 'ф', h: 'х', c: 'ц', y: 'й', x: 'кс',
  };
  let out = '';
  for (const ch of s) {
    out += single[ch] || ch;
  }
  return out;
}

export function extractTitleFromUrlSlug(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const segments = url.pathname
      .split('/')
      .map((s) => decodeURIComponent(s))
      .filter(Boolean);

    const ignored = new Set([
      'product',
      'products',
      'catalog',
      'item',
      'items',
      'goods',
      'p',
      'dp',
      'card',
      'detail.aspx',
      'app',
      'ru',
      'en',
    ]);

    let best = '';
    for (const seg of segments) {
      if (ignored.has(seg.toLowerCase())) continue;
      if (/^\d+$/.test(seg)) continue;
      if (seg.includes('-') || seg.includes('_')) {
        if (seg.length > best.length) best = seg;
      }
    }

    if (!best) return '';
    const cleaned = best
      .replace(/\.(html?|aspx|php)$/i, '')
      .replace(/[-_]\d{5,}$/, '')
      .replace(/[-_]+/g, ' ')
      .trim();

    if (!cleaned || cleaned.length < 3) return '';

    const isRuHost = RU_MARKETPLACE_HOSTS.test(url.hostname.replace(/^www\./i, ''));
    const hasCyrillic = /[а-яё]/i.test(cleaned);
    if (isRuHost && !hasCyrillic) {
      const words = cleaned.split(/\s+/).map(translitRussianWord);
      const joined = words.join(' ').trim().replace(/\b916\s+(дюйм)/gi, '9/16 $1');
      return joined.charAt(0).toUpperCase() + joined.slice(1);
    }

    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  } catch {
    return '';
  }
}

export function normalizeCurrency(rawCurrency) {
  if (!rawCurrency) return '₽';
  const val = String(rawCurrency).trim().toUpperCase();
  if (val === 'RUB' || val === 'RUR' || val === '₽' || val.includes('РУБ')) return '₽';
  if (val === 'USD' || val === '$') return '$';
  if (val === 'EUR' || val === '€') return '€';
  if (val === 'KZT' || val === '₸') return '₸';
  if (val === 'BYN') return 'BYN';
  if (val === 'GBP' || val === '£') return '£';
  return val.slice(0, 5);
}

export function parsePriceValue(raw) {
  if (raw === null || raw === undefined) return { price: null, currency: null };
  if (typeof raw === 'number') {
    return { price: Number.isFinite(raw) && raw >= 0.5 && raw <= 100000000 ? Math.round(raw) : null, currency: null };
  }
  const str = String(raw).replace(/[\u00A0\u202f]/g, ' ').trim();
  if (/сплит|месяц|мес\.|рассроч|балл|бонус|%|×|^\s*[-−]|[₽$€₸].*\d/i.test(str.replace(/^[$€₸]\s*/, ''))) {
    return { price: null, currency: null };
  }
  if (!str) return { price: null, currency: null };

  let detectedCurrency = null;
  if (/₽|RUB|RUR|руб/i.test(str)) detectedCurrency = '₽';
  else if (/\$|USD/i.test(str)) detectedCurrency = '$';
  else if (/€|EUR/i.test(str)) detectedCurrency = '€';
  else if (/₸|KZT/i.test(str)) detectedCurrency = '₸';

  // Extract first numeric price group like "12 990.50" or "4,990"
  const match = str.match(/(\d[\d\s.,]*\d|\d+)/);
  if (!match) return { price: null, currency: detectedCurrency };

  let numStr = match[1].replace(/\s+/g, '');
  // Handle decimal comma/dot vs thousands separator
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(numStr)) {
    numStr = numStr.replace(/,/g, '');
  } else if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(numStr)) {
    numStr = numStr.replace(/\./g, '').replace(',', '.');
  } else if (/^\d+\.\d{2}$/.test(numStr) || /^\d+,\d{2}$/.test(numStr)) {
    numStr = numStr.replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(numStr)) {
    numStr = numStr.replace(/\./g, '');
  } else {
    numStr = numStr.replace(/,/g, '.');
  }

  const parsed = Number(numStr);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 100000000) {
    return { price: null, currency: detectedCurrency };
  }
  return { price: Math.round(parsed), currency: detectedCurrency };
}

function resolveImageUrl(candidate, baseUrl) {
  if (!candidate || typeof candidate !== 'string') return '';
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.startsWith('data:')) return '';
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
      return resolved.toString();
    }
    return '';
  } catch {
    return '';
  }
}

function findProductInJsonLd(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findProductInJsonLd(item);
      if (found) return found;
    }
    return null;
  }

  const rawType = node['@type'];
  const types = Array.isArray(rawType) ? rawType : [rawType];
  const isProductType = types.some((t) =>
    typeof t === 'string' && /^(Product|IndividualProduct|Book|VideoGame|Offer)$/i.test(t)
  );

  if (isProductType) {
    return node;
  }

  if (node['@graph']) {
    const found = findProductInJsonLd(node['@graph']);
    if (found) return found;
  }
  if (node.mainEntity) {
    const found = findProductInJsonLd(node.mainEntity);
    if (found) return found;
  }
  return null;
}

function extractImageFromJsonLd(imageField, baseUrl) {
  if (!imageField) return '';
  if (typeof imageField === 'string') return resolveImageUrl(imageField, baseUrl);
  if (Array.isArray(imageField) && imageField.length > 0) {
    return extractImageFromJsonLd(imageField[0], baseUrl);
  }
  if (typeof imageField === 'object') {
    return resolveImageUrl(imageField.url || imageField.contentUrl || imageField['@id'] || '', baseUrl);
  }
  return '';
}

function extractOfferPriceFromJsonLd(offersField) {
  if (!offersField) return { price: null, currency: null };
  const offer = Array.isArray(offersField) ? offersField[0] : offersField;
  if (!offer || typeof offer !== 'object') return { price: null, currency: null };

  if ((Array.isArray(offersField) && offersField.length > 1) ||
      (offer.lowPrice != null && offer.highPrice != null && Number(offer.lowPrice) !== Number(offer.highPrice))) {
    return { price: null, currency: null, needsReview: true };
  }
  const rawPrice = offer.price ?? offer.priceSpecification?.price ??
    (offer.lowPrice != null && offer.highPrice != null ? offer.lowPrice : null);
  const rawCurrency = offer.priceCurrency ?? offer.priceSpecification?.priceCurrency;
  const parsed = parsePriceValue(rawPrice);
  return {
    price: parsed.price,
    currency: rawCurrency ? normalizeCurrency(rawCurrency) : parsed.currency,
  };
}

export function extractMetadataFromHtml(html, pageUrl, storeName) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const getMeta = (selectors) => {
    for (const sel of selectors) {
      const el = doc.querySelector(sel);
      const val = el?.getAttribute('content') || el?.getAttribute('value') || el?.getAttribute('href');
      if (val && val.trim()) return val.trim();
    }
    return '';
  };

  let title = '';
  let description = '';
  let image = '';
  let price = null;
  let currency = null;

  let needsReview = false;
  // 1. JSON-LD Product schema
  const ldScripts = doc.querySelectorAll('script[type="application/ld+json"]');
  for (const script of ldScripts) {
    try {
      const parsed = JSON.parse(script.textContent || '');
      const product = findProductInJsonLd(parsed);
      if (product) {
        if (product.name && !title) title = String(product.name);
        if (product.description && !description) description = String(product.description);
        if (!image) image = extractImageFromJsonLd(product.image, pageUrl);
        if (price === null) {
          const offerData = extractOfferPriceFromJsonLd(product.offers || product);
          needsReview ||= Boolean(offerData.needsReview);
          price = offerData.price;
          currency = offerData.currency;
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  // 2. OpenGraph / Twitter / standard Meta tags
  if (!title) {
    title = getMeta([
      'meta[property="og:title"]',
      'meta[name="twitter:title"]',
      'meta[itemprop="name"]',
    ]) || doc.querySelector('title')?.textContent?.trim() || '';
  }

  if (!description) {
    description = getMeta([
      'meta[property="og:description"]',
      'meta[name="twitter:description"]',
      'meta[name="description"]',
    ]);
  }

  if (!image) {
    const rawImg = getMeta([
      'meta[property="og:image:secure_url"]',
      'meta[property="og:image"]',
      'meta[name="twitter:image"]',
      'meta[name="twitter:image:src"]',
      'meta[itemprop="image"]',
      'link[rel="image_src"]',
    ]);
    image = resolveImageUrl(rawImg, pageUrl);
  }

  if (price === null) {
    const rawMetaPrice = getMeta([
      'meta[property="product:price:amount"]',
      'meta[property="og:price:amount"]',
      'meta[itemprop="price"]',
      'meta[name="product:price:amount"]',
    ]);
    const parsed = parsePriceValue(rawMetaPrice);
    price = parsed.price;
    const rawMetaCurr = getMeta([
      'meta[property="product:price:currency"]',
      'meta[property="og:price:currency"]',
      'meta[itemprop="priceCurrency"]',
    ]);
    currency = rawMetaCurr ? normalizeCurrency(rawMetaCurr) : parsed.currency;
  }

  // 3. Microdata / common DOM price selectors
  if (price === null) {
    const priceSelectors = [
      '[itemprop="price"]',
      '[data-auto="mainPrice"]',
      '[data-auto="price-value"]',
      '[data-widget="webPrice"] ins',
      '[data-price]',
      '.product-price__current',
      '.product-price',
      '.price-block__final-price',
      '.price__current',
      '.a-price .a-offscreen',
    ];
    for (const sel of priceSelectors) {
      const el = doc.querySelector(sel);
      if (!el || el.closest('del, s, [hidden]')) continue;
      const candidate = el.getAttribute('content') || el.getAttribute('data-price') || el.textContent;
      const parsed = parsePriceValue(candidate);
      if (parsed.price !== null) {
        price = parsed.price;
        currency = parsed.currency || currency;
        break;
      }
    }
  }

  // Check for anti-bot challenge pages
  const bodySnippet = (doc.body?.textContent || '').slice(0, 600);
  const looksBlocked =
    isBlockedOrGenericTitle(title, storeName) ||
    /verify you are human|just a moment|cloudflare|подтвердите,?\s*что\s*вы\s*не\s*робот/i.test(bodySnippet);

  if (looksBlocked) {
    return {
      blocked: true,
      title: '',
      description: '',
      image: '',
      price: null,
      currency: null,
    };
  }

  return {
    blocked: false,
    title: cleanProductTitle(title),
    needsReview,
    description: cleanProductDescription(description),
    image,
    price,
    currency,
  };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function tryMicrolink(targetUrl) {
  try {
    const endpoint = `https://api.microlink.io/?url=${encodeURIComponent(targetUrl)}&meta=true`;
    const res = await fetchWithTimeout(endpoint, {}, 7500);
    if (!res.ok) return null;
    const json = await res.json();
    if (json.status !== 'success' || !json.data) return null;
    return json.data;
  } catch {
    return null;
  }
}

async function tryYouTubeOEmbed(targetUrl) {
  try {
    const parsed = new URL(targetUrl);
    if (!/youtube\.com$|youtu\.be$/i.test(parsed.hostname)) return null;
    const res = await fetchWithTimeout(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(targetUrl)}&format=json`,
      {},
      5000
    );
    if (!res.ok) return null;
    const data = await res.json();
    return {
      title: data.title || '',
      image: data.thumbnail_url || '',
      description: data.author_name ? `Автор: ${data.author_name}` : '',
      price: null,
      currency: null,
    };
  } catch {
    return null;
  }
}

async function tryHtmlViaProxies(targetUrl, customProxyUrl = '') {
  const providers = [];

  if (customProxyUrl && isSafeHttpUrl(customProxyUrl)) {
    const sep = customProxyUrl.includes('?') ? '&' : '?';
    providers.push({
      name: 'custom',
      fetchHtml: async () => {
        const res = await fetchWithTimeout(`${customProxyUrl}${sep}url=${encodeURIComponent(targetUrl)}`, {}, 6500);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          const j = await res.json();
          return j.contents || j.html || '';
        }
        return await res.text();
      },
    });
  }

  providers.push({
    name: 'allorigins',
    fetchHtml: async () => {
      const res = await fetchWithTimeout(
        `https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`,
        {},
        5000
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return data?.contents || '';
    },
  });

  for (const provider of providers) {
    try {
      const html = await provider.fetchHtml();
      if (html && html.length > 200) {
        return { html, source: provider.name };
      }
    } catch {
      // Try next fallback proxy
    }
  }
  return null;
}

export function isWishlistExtensionInstalled() {
  return typeof document !== 'undefined' && document.documentElement?.dataset?.wishlistExt === '1';
}

function parseUrlViaExtension(targetUrl, timeoutMs = 16000) {
  return new Promise((resolve) => {
    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      clearTimeout(timer);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ok: false, error: 'Таймаут чтения вкладки расширением.' });
    }, timeoutMs);

    const onMessage = (event) => {
      if (event.source !== window) return;
      const msg = event.data;
      if (
        !msg ||
        msg.source !== 'wishlist-ext' ||
        msg.type !== 'WISHLIST_PARSE_RESULT' ||
        msg.requestId !== requestId
      ) {
        return;
      }
      if (settled) return;
      settled = true;
      cleanup();
      resolve(msg.result || { ok: false, error: 'Пустой ответ расширения.' });
    };

    window.addEventListener('message', onMessage);
    window.postMessage(
      {
        source: 'wishlist-page',
        type: 'WISHLIST_PARSE_URL',
        requestId,
        url: targetUrl,
      },
      window.location.origin
    );
  });
}

/**
 * Main entry point: parses a product URL and returns best-effort metadata.
 */
export async function parseProductUrl(rawUrl, options = {}) {
  const cleanUrl = normalizeUrl(rawUrl);
  if (!cleanUrl) {
    return {
      ok: false,
      error: 'Пожалуйста, введите корректную ссылку (например, https://...)',
    };
  }

  const store = detectStoreInfo(cleanUrl);
  const result = {
    ok: true,
    cleanUrl,
    store: store.name,
    storeHost: store.host,
    title: '',
    description: '',
    image: '',
    price: null,
    currency: null,
    blocked: false,
    source: '',
    statusMessage: '',
  };

  // Fast path for YouTube oEmbed
  const yt = await tryYouTubeOEmbed(cleanUrl);
  if (yt && yt.title) {
    result.title = yt.title;
    result.image = yt.image;
    result.description = yt.description;
    result.source = 'youtube-oembed';
    result.statusMessage = 'Распознано через YouTube';
    return result;
  }

  // If the user installed the local Chrome extension, parse via their own browser session first!
  if (isWishlistExtensionInstalled()) {
    const extRes = await parseUrlViaExtension(cleanUrl);
    if (extRes?.ok && extRes.data) {
      const d = extRes.data;
      result.title = cleanProductTitle(String(d.title || ''));
      if (isBlockedOrGenericTitle(result.title, store.name)) {
        result.title = '';
        result.blocked = true;
        result.statusMessage = 'Магазин не показал карточку товара. Проверьте ссылку.';
        return result;
      }
      result.description = cleanProductDescription(d.description || '');
      result.image = isSafeHttpUrl(d.image) ? d.image : '';
      result.price = parsePriceValue(d.price).price;
      result.needsReview = d.needsReview === true;
      result.currency = d.currency ? normalizeCurrency(d.currency) : '₽';
      result.source = 'chrome-extension';
      if (result.title && result.image && result.price !== null) {
        result.statusMessage = `Отлично! Распознано с ${store.name} через расширение: название, фото и цена.`;
      } else if (result.title) {
        result.statusMessage = `Распознали с ${store.name} через расширение. Проверьте поля перед сохранением.`;
      }
      return result;
    }
    if (extRes?.captcha || extRes?.blocked) {
      result.blocked = true;
      result.title = extractTitleFromUrlSlug(cleanUrl);
      result.statusMessage =
        extRes.error ||
        `${store.name} запросил капчу в открывшейся вкладке — пройдите её там и нажмите «Распознать» снова.`;
      return result;
    }
  }

  // Try custom proxy (if set) first, otherwise try Microlink cleanly without noisy console CORS errors
  let htmlResult = null;
  if (options.customProxyUrl && isSafeHttpUrl(options.customProxyUrl)) {
    htmlResult = await tryHtmlViaProxies(cleanUrl, options.customProxyUrl);
  }

  let blockedByHtml = false;
  if (htmlResult?.html) {
    const extracted = extractMetadataFromHtml(htmlResult.html, cleanUrl, store.name);
    if (extracted.blocked) {
      blockedByHtml = true;
    } else {
      result.needsReview = extracted.needsReview;
      result.title = extracted.title;
      result.description = extracted.description;
      result.image = extracted.image;
      result.price = extracted.price;
      result.currency = extracted.currency;
      result.source = htmlResult.source;
    }
  }

  const microlinkData = !blockedByHtml && (!result.title || !result.image || !result.price)
    ? await tryMicrolink(cleanUrl) : null;
  if (microlinkData) {
    const mlFinalUrl = String(microlinkData.url || '');
    const mlRedirectedToCaptcha = /showcaptcha|captcha|challenge|antibot/i.test(mlFinalUrl);
    const mlTitle = cleanProductTitle(microlinkData.title || '');
    const mlBlocked = mlRedirectedToCaptcha || isBlockedOrGenericTitle(mlTitle, store.name);
    if (!mlBlocked) {
      if (!result.title) result.title = mlTitle;
      if (!result.description && microlinkData.description) {
        result.description = cleanProductDescription(microlinkData.description);
      }
      if (!result.image && microlinkData.image?.url) {
        result.image = resolveImageUrl(microlinkData.image.url, cleanUrl);
      }
      const amount = microlinkData.price;
      const parsed = parsePriceValue(amount?.amount ?? amount?.value ?? amount);
      if (!result.price && parsed.price) {
        result.price = parsed.price;
        result.currency = normalizeCurrency(amount?.currency || microlinkData.currency || parsed.currency);
      }
      if (!result.source) result.source = 'microlink';
    } else if (mlRedirectedToCaptcha || (mlTitle && BLOCKED_TITLE_PATTERNS.some(re => re.test(mlTitle)))) {
      blockedByHtml = true;
    }
  }

  // Only invoke public HTML fallback proxy when Microlink failed without hitting a CAPTCHA
  if ((!result.title || !result.image || !result.price) && !htmlResult && !blockedByHtml) {
    const fallbackHtml = await tryHtmlViaProxies(cleanUrl, '');
    if (fallbackHtml?.html) {
      const extracted = extractMetadataFromHtml(fallbackHtml.html, cleanUrl, store.name);
      if (extracted.blocked) {
        blockedByHtml = true;
      } else {
        result.needsReview = extracted.needsReview;
        if (!result.title && extracted.title) result.title = extracted.title;
        if (!result.description && extracted.description) result.description = extracted.description;
        if (!result.image && extracted.image) result.image = extracted.image;
        if (result.price === null && extracted.price !== null) {
          result.price = extracted.price;
          result.currency = extracted.currency;
        }
        if (!result.source) result.source = fallbackHtml.source;
      }
    }
  }

  if (blockedByHtml) result.blocked = true;
  // Fallback to URL slug if page title was blocked or missing
  if (!result.title) {
    const slugTitle = extractTitleFromUrlSlug(cleanUrl);
    if (slugTitle) {
      result.title = slugTitle;
    }
    result.blocked = true;
  }

  if (result.title && result.image && result.price !== null) {
    result.statusMessage = `Отлично! Распознано с ${store.name}: название, фото и цена.`;
  } else if (result.title && result.image) {
    result.statusMessage = `Нашли название и фото (${store.name}). Уточните цену, если нужно.`;
  } else if (result.title && result.blocked) {
    result.statusMessage = `${store.name} защищён от авточтения — подтянули название из ссылки. Добавьте цену и фото (можно просто Ctrl+V картинку!).`;
  } else if (result.title) {
    result.statusMessage = `Распознали название (${store.name}). Добавьте цену или фото при желании.`;
  } else {
    result.blocked = true;
    result.statusMessage = `${store.name} ограничил авточтение. Ссылка сохранена — заполните название, цену и вставьте фото (можно через Ctrl+V).`;
  }

  return result;
}
