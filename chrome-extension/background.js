const WISHLIST_URL = 'https://mkdaniilla.github.io/wishlist/';

/**
 * Injected into a shop tab to read already-rendered product metadata.
 * Stops immediately and reports captcha=true if the site shows a challenge.
 */
function extractProductFromDom() {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const href = location.href || '';
  const pageTitle = document.title || '';
  const bodySample = (document.body?.innerText || '').slice(0, 700);

  const isCaptcha =
    /showcaptcha|checkcaptcha|smartcaptcha|antibot/i.test(href) ||
    Boolean(document.querySelector('form[action*="checkcaptcha"], .CheckboxCaptcha, #captcha-container')) ||
    /подтвердите,?\s*что\s*вы\s*не\s*робот|я\s*не\s*робот|just a moment|verify you are human/i.test(
      pageTitle + ' ' + bodySample
    );

  if (isCaptcha) {
    return { captcha: true, url: href };
  }

  const h1 = document.querySelector('h1');
  const ogTitle = document.querySelector('meta[property="og:title"]');
  let title = clean(
    (h1 && h1.innerText) ||
      (ogTitle && ogTitle.getAttribute('content')) ||
      pageTitle
  );
  title = title.replace(/\s*[|—–-]\s*(купить|Яндекс\s*Маркет|OZON|Wildberries).*$/i, '').trim();

  const parsePrice = (raw) => {
    if (!raw) return null;
    const s = String(raw).replace(/\u00A0/g, ' ').trim();
    if (!s || /×|сплит|месяц|мес\.|%|бонус|балл/i.test(s)) return null;
    const m = s.match(/(\d[\d\s.,]*)/);
    if (!m) return null;
    const num = m[1].replace(/\s+/g, '').replace(',', '.');
    const v = parseFloat(num);
    return Number.isFinite(v) && v > 0 && v < 100000000 ? Math.round(v) : null;
  };

  const detectCurr = (raw) => {
    const s = String(raw || '');
    if (/₽|руб/i.test(s)) return '₽';
    if (/\$|USD/i.test(s)) return '$';
    if (/€|EUR/i.test(s)) return '€';
    if (/₸|KZT/i.test(s)) return '₸';
    return '₽';
  };

  let price = null;
  let currency = '₽';

  const priceSelectors = [
    '[data-auto="price-value"]',
    '[data-auto="snippet-price-current"]',
    '[data-auto="mainPrice"]',
    '[data-widget="webPrice"] span',
    'ins.price-block__final-price',
    '.price-block__final-price',
    'meta[property="product:price:amount"]',
    '[itemprop="price"]',
  ];

  for (const sel of priceSelectors) {
    const nodes = document.querySelectorAll(sel);
    for (const el of nodes) {
      if (el.closest('del, s')) continue;
      const st = el.tagName !== 'META' ? getComputedStyle(el) : null;
      if (st?.textDecorationLine?.includes('line-through')) continue;
      const txt = el.getAttribute('content') || el.innerText || el.textContent || '';
      const candidate = parsePrice(txt);
      if (candidate !== null) {
        price = candidate;
        currency = detectCurr(txt);
        break;
      }
    }
    if (price !== null) break;
  }

  if (price === null) {
    let bestScore = -1;
    const all = document.querySelectorAll('span, div, strong, b, p');
    for (let i = 0; i < all.length && i < 1500; i += 1) {
      const node = all[i];
      if (node.children.length > 2) continue;
      const t = clean(node.innerText || '');
      if (!t || t.length > 24 || !/[₽$€₸]|руб/i.test(t)) continue;
      if (node.closest('del, s')) continue;
      const cs = getComputedStyle(node);
      if (cs.textDecorationLine?.includes('line-through')) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width < 10 || rect.top < 0 || rect.top > 950) continue;
      const pVal = parsePrice(t);
      if (pVal === null) continue;
      const fs = parseFloat(cs.fontSize) || 14;
      const score = fs * 2 - rect.top * 0.02;
      if (score > bestScore) {
        bestScore = score;
        price = pVal;
        currency = detectCurr(t);
      }
    }
  }

  let image = '';
  const imgSelectors = [
    '[data-auto="image-gallery"] img',
    '[data-zone-name="gallery"] img',
    '[data-widget="webGallery"] img',
    '.swiper-slide-active img',
    'main img',
  ];
  let bestArea = 0;

  for (const sel of imgSelectors) {
    const imgs = document.querySelectorAll(sel);
    for (const im of imgs) {
      const src = im.currentSrc || im.src || '';
      if (!/^https?:\/\//i.test(src)) continue;
      const r = im.getBoundingClientRect();
      if (r.width >= 140 && r.height >= 140) {
        const area = r.width * r.height;
        if (area > bestArea) {
          bestArea = area;
          image = src;
        }
      }
    }
    if (image) break;
  }

  if (!image) {
    for (const im of document.querySelectorAll('img')) {
      const src = im.currentSrc || im.src || '';
      if (!/^https?:\/\//i.test(src)) continue;
      const r = im.getBoundingClientRect();
      if (r.top >= -50 && r.top < 850 && r.width >= 160 && r.height >= 160) {
        const area = r.width * r.height;
        if (area > bestArea) {
          bestArea = area;
          image = src;
        }
      }
    }
  }

  if (!image) {
    const ogImg = document.querySelector('meta[property="og:image"]');
    if (ogImg) image = ogImg.getAttribute('content') || '';
  }

  const ogDesc = document.querySelector('meta[property="og:description"], meta[name="description"]');
  const description = ogDesc ? clean(ogDesc.getAttribute('content')).slice(0, 180) : '';

  return {
    captcha: false,
    title,
    price,
    currency,
    image,
    url: href,
    description,
    hasH1: Boolean(h1 && clean(h1.innerText)),
  };
}

function waitForTabLoad(tabId, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeoutMs);

    const listener = (id, info) => {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function parseViaUserTab(url) {
  let tab = null;
  try {
    tab = await chrome.tabs.create({ url, active: false });
    await waitForTabLoad(tab.id, 12000);

    let best = null;
    for (let attempt = 0; attempt < 9; attempt += 1) {
      const injected = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: extractProductFromDom,
      });
      const res = injected?.[0]?.result;
      if (res?.captcha) {
        // Bring the tab forward so the user can complete any verification themselves
        await chrome.tabs.update(tab.id, { active: true });
        return {
          ok: false,
          captcha: true,
          error:
            'Магазин запросил проверку (капчу) — пройдите её в открывшейся вкладке и нажмите «Распознать» снова.',
        };
      }
      best = res;
      if (res && res.hasH1 && (res.price !== null || res.image)) {
        break;
      }
      await sleep(400);
    }

    await chrome.tabs.remove(tab.id).catch(() => {});
    if (!best || (!best.title && !best.image)) {
      return { ok: false, error: 'Не удалось прочитать карточку товара.' };
    }
    return { ok: true, data: best };
  } catch (err) {
    if (tab?.id) {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
    return { ok: false, error: err?.message || 'Ошибка чтения вкладки' };
  }
}

async function fetchImageAsDataUrl(imageUrl) {
  try {
    const res = await fetch(imageUrl);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'PARSE_PRODUCT_URL') {
    parseViaUserTab(msg.url).then(sendResponse);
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
    });
    const res = injected?.[0]?.result;
    if (!res || res.captcha) {
      return;
    }
    const payload = {
      title: res.title,
      price: res.price,
      currency: res.currency,
      image: res.image,
      url: res.url,
      description: res.description,
    };
    await chrome.tabs.create({
      url: `${WISHLIST_URL}#prefill=${encodeURIComponent(JSON.stringify(payload))}`,
      active: true,
    });
  } catch {
    // Ignore restricted chrome:// tabs
  }
});
