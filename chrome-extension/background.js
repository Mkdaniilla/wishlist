importScripts('wishlist-page.js');

const WISHLIST_URL = 'https://mkdaniilla.github.io/wishlist/';

// Self-contained because Chrome serializes the function into the tab's isolated world.
function extractProductFromDom(expectedUrl) {
  if (location.href !== expectedUrl) return null;
  const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const sample = clean(document.title + ' ' + (document.body?.innerText || '').slice(0, 700));
  const captcha = /showcaptcha|checkcaptcha|smartcaptcha|antibot/i.test(location.pathname) ||
    Boolean(document.querySelector('form[action*="checkcaptcha"], .CheckboxCaptcha, #captcha-container')) ||
    /подтвердите,?\s*что\s*вы\s*не\s*робот|я\s*не\s*робот|just a moment|verify you are human|checking your browser/i.test(sample);
  if (captcha || performance.getEntriesByType('navigation')[0]?.responseStatus >= 400 ||
    /доступ.{0,65}(ограничен|запрещ[её]н)|ошибка доступа|access denied|forbidden|товар не найден|страница не найдена|^(403|404|429|5\d\d)\b/i.test(sample)) {
    return { blocked: true, captcha };
  }

  const httpUrl = (value) => {
    if (!value || typeof value !== 'string') return '';
    try {
      const url = new URL(value, document.baseURI);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : '';
    } catch {
      return '';
    }
  };
  const unrelated = 'aside, nav, footer, del, s, [hidden], [aria-hidden="true"], [data-auto="snippet"], [data-auto="snippet-price-current"], [data-widget*="recommend" i], [data-zone-name*="recommend" i]';
  const meta = (selector) => clean(document.querySelector(selector)?.content);
  const products = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    if ([node['@type']].flat().some(t => /^(?:https?:\/\/schema.org\/)?(?:Product|IndividualProduct|Book|VideoGame)$/i.test(t))) {
      products.push(node);
    }
    visit(node.mainEntity);
    visit(node['@graph']);
  };
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      visit(JSON.parse(script.textContent));
    } catch {
      // Ignore malformed structured data.
    }
  }
  const matchesPage = (p) => httpUrl(p.url)?.split(/[?#]/)[0] === location.href.split(/[?#]/)[0];
  const matches = products.filter(matchesPage);
  const product = matches.length === 1 ? matches[0] : products.length === 1 ? products[0] : null;
  const h1 = document.querySelector('main h1, h1');
  const primaryTitle = clean(h1?.innerText || product?.name || meta('meta[property="og:title"]'));
  const title = (primaryTitle || clean(document.title)).replace(/\s*[|—–-]\s*(купить|Яндекс\s*Маркет|OZON|Wildberries).*$/i, '').trim();
  const description = clean(product?.description || meta('meta[property="og:description"], meta[name="description"]')).slice(0, 180);

  const parsePrice = (raw, currencyHint) => {
    const str = clean(raw);
    const units = { RUB: '₽', RUR: '₽', USD: '$', EUR: '€', KZT: '₸', BYN: 'BYN' };
    const amount = str.match(/^([$€₸₽])?\s*(\d+(?:[ .,]\d{3})*(?:[.,]\d{1,2})?)\s*(₽|руб\.?|RUB|RUR|\$|USD|€|EUR|₸|KZT|BYN)?$/i);
    if (!amount) return null;
    const number = amount[2].replace(/ /g, '').replace(/[.,](?=\d{3}(?:\D|$))/g, '').replace(',', '.');
    const price = Math.round(Number(number));
    if (!(price > 0 && price < 100000000)) return null;
    const unit = clean(amount[1] || amount[3] || currencyHint).toUpperCase();
    const currency = units[unit] || (/^РУБ/.test(unit) ? '₽' : unit);
    return { price, currency: currency || '₽', unverified: !Object.values(units).includes(currency) };
  };
  const metaCurrency = meta('meta[property="product:price:currency"], meta[property="og:price:currency"], head meta[itemprop="priceCurrency"]');
  const offers = [product?.offers || product].flat().filter(Boolean);
  const offer = offers.length === 1 ? offers[0] : null;
  const offerPrice = parsePrice(offer?.price ?? offer?.priceSpecification?.price, offer?.priceCurrency || offer?.priceSpecification?.priceCurrency);
  const metaPrice = parsePrice(meta('meta[property="product:price:amount"], meta[property="og:price:amount"], head meta[itemprop="price"]'), metaCurrency);
  const selectors = [
    '[data-auto="mainPrice"] [data-auto="price-value"], [data-auto="mainPrice"], [data-zone-name="price"] [data-auto="price-value"]',
    '[data-widget="webPrice"] ins, [data-widget="webPrice"] span, .price-block__final-price, .product-price__current',
    '[itemtype$="/Product"] [itemprop="price"], [data-zone-name="buybox" i] [data-auto="price-value"]',
  ];
  let domPrice = null;
  let ambiguous = false;
  const fallbackSelector = '[itemprop="price"], [data-auto="price-value"]';
  for (const selector of [...selectors, fallbackSelector]) {
    const values = [];
    for (const el of document.querySelectorAll(selector)) {
      if (el.closest(unrelated) || el.closest('head')) continue;
      const style = getComputedStyle(el);
      if (style.textDecorationLine.includes('line-through') || style.visibility === 'hidden') continue;
      if (el.tagName !== 'META' && !el.getClientRects().length) continue;
      const value = parsePrice(el.getAttribute('content') || el.innerText, metaCurrency);
      if (value) values.push(value);
    }
    if (!values.length) continue;
    domPrice = values[0];
    ambiguous = (selector === fallbackSelector && !offerPrice && !metaPrice) ||
      values.some(v => v.price !== domPrice.price || v.currency !== domPrice.currency);
    break;
  }
  const amount = offerPrice || metaPrice || domPrice;
  const conflicting = [offerPrice, metaPrice, domPrice].some(v => v &&
    (v.price !== amount.price || (!v.unverified && v.currency !== amount.currency)));

  const imageField = [product?.image].flat();
  let image = imageField.map(i => httpUrl(i?.contentUrl || i?.url || i?.['@id'] || i)).find(Boolean) ||
    httpUrl(meta('meta[property="og:image:secure_url"], meta[property="og:image"], meta[name="twitter:image"], head meta[itemprop="image"]'));
  if (!image) {
    const gallery = document.querySelectorAll('[data-auto="image-gallery"] img, [data-zone-name="gallery"] img, [data-widget="webGallery"] img, .product-page__slider img, img[itemprop="image"]');
    for (const img of gallery) {
      if (img.closest(unrelated)) continue;
      image = httpUrl(img.currentSrc || img.getAttribute('src')) || httpUrl(img.dataset.src);
      if (image) break;
    }
  }
  const needsReview = !primaryTitle || !title || !image || !amount || amount.unverified || conflicting || ambiguous ||
    (!product && products.length > 1) || offers.length > 1 ||
    /^(?:яндекс(?: маркет)?|ozon|wildberries|loading|загрузка|каталог)$/i.test(title);
  return {
    title, price: amount?.price ?? null, currency: amount?.currency || '₽',
    image, description, url: location.href, needsReview,
  };
}

function isHttpUrl(raw) {
  try {
    const url = new URL(raw);
    return typeof raw === 'string' && /^https?:$/.test(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

// Reuse only the same product and variant. Preserve meaningful query parameters.
function productKey(raw) {
  const u = new URL(raw);
  for (const key of [...u.searchParams.keys()]) {
    if (/^(utm_.*|yclid|ymclid|gclid|fbclid|etext|asbh|_openstat|from|referrer|sp_atk|xptdk)$/i.test(key)) {
      u.searchParams.delete(key);
    }
  }
  u.searchParams.sort();
  return u.origin + u.pathname.replace(/\/$/, '') + u.search + u.hash;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function parseViaUserTab(url, windowId) {
  const key = productKey(url);
  let ownedId;
  let keepOpen = false;
  try {
    const tabs = await chrome.tabs.query({ windowId });
    let tab = tabs.find(t => !t.discarded && isHttpUrl(t.url) && productKey(t.url) === key);
    if (!tab) {
      tab = await chrome.tabs.create({ url, windowId, active: false });
      ownedId = tab.id;
    }
    const deadline = Date.now() + 13000;
    let best;
    let attempts = 0;
    while (Date.now() < deadline && attempts < 12) {
      tab = await chrome.tabs.get(tab.id);
      if (tab.status !== 'complete' || !isHttpUrl(tab.url)) {
        await sleep(200);
        continue;
      }
      if (ownedId == null && productKey(tab.url) !== key) {
        return { ok: false, error: 'Страница товара изменилась. Повторите распознавание.' };
      }
      const [injected] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, func: extractProductFromDom, args: [tab.url],
      });
      const result = injected?.result;
      if (!result) return { ok: false, error: 'Страница товара изменилась. Повторите распознавание.' };
      if (result.blocked) {
        keepOpen = result.captcha;
        return {
          ok: false, blocked: true, captcha: result.captcha,
          error: result.captcha
            ? 'Магазин запросил проверку. Пройдите её во вкладке магазина и повторите распознавание.'
            : 'Магазин ограничил доступ или товар недоступен. Проверьте ссылку и заполните карточку вручную.',
        };
      }
      best = result;
      if (!best.needsReview) break;
      attempts++;
      await sleep(350);
    }
    if (!best || (!best.title && !best.image)) {
      return { ok: false, error: 'Не удалось прочитать карточку товара.' };
    }
    return { ok: true, data: best };
  } catch {
    return { ok: false, error: 'Не удалось прочитать вкладку магазина.' };
  } finally {
    if (ownedId != null && !keepOpen) await chrome.tabs.remove(ownedId).catch(() => {});
  }
}

async function fetchImageAsDataUrl(imageUrl) {
  try {
    const res = await fetch(imageUrl, { credentials: 'omit' });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    if (!res.headers.get('Content-Type')?.startsWith('image/')) return { ok: false };
    const blob = await res.blob();
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('FileReader failed'));
      reader.readAsDataURL(blob);
    });
    return { ok: true, dataUrl };
  } catch (err) {
    return { ok: false, error: err?.message || 'Fetch error' };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !isWishlistPage(sender.url) ||
      !isWishlistPage(sender.tab?.url) || !isHttpUrl(msg?.url)) return false;
  if (msg?.type === 'PARSE_PRODUCT_URL') {
    parseViaUserTab(msg.url, sender.tab.windowId).then(sendResponse);
    return true;
  }
  if (msg?.type === 'FETCH_IMAGE_DATA_URL') {
    fetchImageAsDataUrl(msg.url).then(sendResponse);
    return true;
  }
  return false;
});

// Toolbar button: add the currently open shop tab directly to the wishlist
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) return;
  try {
    const injected = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractProductFromDom,
      args: [tab.url],
    });
    const res = injected?.[0]?.result;
    if (!res || res.blocked) {
      return;
    }
    const payload = {
      title: res.title,
      price: res.price,
      currency: res.currency,
      image: res.image,
      url: res.url,
      description: res.description,
      needsReview: res.needsReview,
    };
    await chrome.tabs.create({
      url: `${WISHLIST_URL}#prefill=${encodeURIComponent(JSON.stringify(payload))}`,
      active: true,
    });
  } catch {
    // Ignore restricted chrome:// tabs
  }
});
