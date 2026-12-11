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
  /доступ ограничен/i,
  /подтвердите,?\s*что\s*вы\s*не\s*робот/i,
  /включите\s*javascript/i,
  /enable\s*javascript/i,
  /sorry,?\s*something went wrong/i,
  /please wait/i,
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
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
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
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return { price: Math.round(raw), currency: null };
  }
  const str = String(raw).replace(/\u00A0/g, ' ').trim();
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
  } else if (/^\d+\.\d{2}$/.test(numStr) || /^\d+,\d{2}$/.test(numStr)) {
    numStr = numStr.replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(numStr)) {
    numStr = numStr.replace(/\./g, '');
  } else {
    numStr = numStr.replace(/,/g, '.');
  }

  const parsed = Number.parseFloat(numStr);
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

  const rawPrice = offer.price ?? offer.lowPrice ?? offer.highPrice ?? offer.priceSpecification?.price;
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
      'meta[name="twitter:data1"]',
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
      '[data-price]',
      '.product-price__current',
      '.product-price',
      '.price-block__final-price',
      '.price__current',
      '.a-price .a-offscreen',
    ];
    for (const sel of priceSelectors) {
      const el = doc.querySelector(sel);
      if (!el) continue;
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
    description: description.replace(/\s+/g, ' ').trim().slice(0, 260),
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

  // Try custom proxy (if set) first, otherwise try Microlink cleanly without noisy console CORS errors
  let htmlResult = null;
  if (options.customProxyUrl && isSafeHttpUrl(options.customProxyUrl)) {
    htmlResult = await tryHtmlViaProxies(cleanUrl, options.customProxyUrl);
  }

  const microlinkData = await tryMicrolink(cleanUrl);

  let blockedByHtml = false;
  if (htmlResult?.html) {
    const extracted = extractMetadataFromHtml(htmlResult.html, cleanUrl, store.name);
    if (extracted.blocked) {
      blockedByHtml = true;
    } else {
      result.title = extracted.title;
      result.description = extracted.description;
      result.image = extracted.image;
      result.price = extracted.price;
      result.currency = extracted.currency;
      result.source = htmlResult.source;
    }
  }

  if (microlinkData) {
    const mlTitle = cleanProductTitle(microlinkData.title || '');
    const mlBlocked = isBlockedOrGenericTitle(mlTitle, store.name);
    if (!mlBlocked) {
      if (!result.title) result.title = mlTitle;
      if (!result.description && microlinkData.description) {
        result.description = String(microlinkData.description).replace(/\s+/g, ' ').trim().slice(0, 260);
      }
      if (!result.image && microlinkData.image?.url) {
        result.image = resolveImageUrl(microlinkData.image.url, cleanUrl);
      }
      if (!result.source) result.source = 'microlink';
    } else if (!result.title) {
      blockedByHtml = true;
    }
  }

  // Only invoke public HTML fallback proxy when Microlink couldn't extract title/image
  if ((!result.title || !result.image) && !htmlResult) {
    const fallbackHtml = await tryHtmlViaProxies(cleanUrl, '');
    if (fallbackHtml?.html) {
      const extracted = extractMetadataFromHtml(fallbackHtml.html, cleanUrl, store.name);
      if (extracted.blocked) {
        blockedByHtml = true;
      } else {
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

  // Fallback to URL slug if page title was blocked or missing
  if (!result.title) {
    const slugTitle = extractTitleFromUrlSlug(cleanUrl);
    if (slugTitle) {
      result.title = slugTitle;
    }
    result.blocked = blockedByHtml || !microlinkData;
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
