/**
 * Generates a self-contained browser bookmarklet URL that extracts
 * product title, live visible price, currency, main image, and URL
 * from any open shop tab (including Yandex Market, Ozon, Wildberries)
 * and sends them to the wishlist via #prefill=...
 */

export function buildBookmarkletCode(targetWishlistUrl) {
  const cleanTarget = String(targetWishlistUrl || '').split('#')[0].split('?')[0];

  /* Note: No single-line // comments inside fn, so pasting into a 1-line bookmark URL field never breaks. */
  const fn = function (TARGET) {
    try {
      var clean = function (s) {
        return String(s || '').replace(/\s+/g, ' ').trim();
      };

      var h1 = document.querySelector('h1');
      var ogTitle = document.querySelector('meta[property="og:title"]');
      var title = clean(
        (h1 && h1.innerText) ||
          (ogTitle && ogTitle.getAttribute('content')) ||
          document.title
      );
      title = title.replace(/\s*[|—–-]\s*(купить|Яндекс\s*Маркет|OZON|Wildberries).*$/i, '').trim();

      var parsePrice = function (raw) {
        if (!raw) return null;
        var s = String(raw).replace(/\u00A0/g, ' ').trim();
        if (!s || /×|сплит|месяц|мес\.|%|бонус|балл/i.test(s)) return null;
        var m = s.match(/(\d[\d\s.,]*)/);
        if (!m) return null;
        var num = m[1].replace(/\s+/g, '').replace(',', '.');
        var v = parseFloat(num);
        return isFinite(v) && v > 0 && v < 100000000 ? Math.round(v) : null;
      };

      var detectCurr = function (raw) {
        var s = String(raw || '');
        if (/₽|руб/i.test(s)) return '₽';
        if (/\$|USD/i.test(s)) return '$';
        if (/€|EUR/i.test(s)) return '€';
        if (/₸|KZT/i.test(s)) return '₸';
        return '₽';
      };

      var price = null;
      var currency = '₽';

      var priceSelectors = [
        '[data-auto="price-value"]',
        '[data-auto="snippet-price-current"]',
        '[data-auto="mainPrice"]',
        '[data-widget="webPrice"] span',
        'ins.price-block__final-price',
        '.price-block__final-price',
        'meta[property="product:price:amount"]',
        '[itemprop="price"]',
      ];

      for (var i = 0; i < priceSelectors.length; i++) {
        var nodes = document.querySelectorAll(priceSelectors[i]);
        for (var j = 0; j < nodes.length; j++) {
          var el = nodes[j];
          if (el.closest('del, s')) continue;
          var style = el.tagName !== 'META' ? getComputedStyle(el) : null;
          if (style && style.textDecorationLine && style.textDecorationLine.indexOf('line-through') !== -1) {
            continue;
          }
          var txt = el.getAttribute('content') || el.innerText || el.textContent || '';
          var candidate = parsePrice(txt);
          if (candidate !== null) {
            price = candidate;
            currency = detectCurr(txt);
            break;
          }
        }
        if (price !== null) break;
      }

      if (price === null) {
        var bestScore = -1;
        var all = document.querySelectorAll('span, div, strong, b, p');
        for (var k = 0; k < all.length && k < 1500; k++) {
          var node = all[k];
          if (node.children.length > 2) continue;
          var t = clean(node.innerText || '');
          if (!t || t.length > 24 || !/[₽$€₸]|руб/i.test(t)) continue;
          if (node.closest('del, s')) continue;
          var cs = getComputedStyle(node);
          if (cs.textDecorationLine && cs.textDecorationLine.indexOf('line-through') !== -1) continue;
          var rect = node.getBoundingClientRect();
          if (rect.width < 10 || rect.top < 0 || rect.top > 900) continue;
          var pVal = parsePrice(t);
          if (pVal === null) continue;
          var fs = parseFloat(cs.fontSize) || 14;
          var score = fs * 2 - rect.top * 0.02;
          if (score > bestScore) {
            bestScore = score;
            price = pVal;
            currency = detectCurr(t);
          }
        }
      }

      var image = '';
      var imgSelectors = [
        '[data-auto="image-gallery"] img',
        '[data-zone-name="gallery"] img',
        '[data-widget="webGallery"] img',
        '.swiper-slide-active img',
        'main img',
      ];
      var bestArea = 0;
      for (var sIdx = 0; sIdx < imgSelectors.length; sIdx++) {
        var imgs = document.querySelectorAll(imgSelectors[sIdx]);
        for (var mIdx = 0; mIdx < imgs.length; mIdx++) {
          var im = imgs[mIdx];
          var src = im.currentSrc || im.src || '';
          if (!/^https?:\/\//i.test(src)) continue;
          var r = im.getBoundingClientRect();
          if (r.width >= 140 && r.height >= 140) {
            var area = r.width * r.height;
            if (area > bestArea) {
              bestArea = area;
              image = src;
            }
          }
        }
        if (image) break;
      }

      if (!image) {
        var pageImgs = document.querySelectorAll('img');
        for (var pIdx = 0; pIdx < pageImgs.length; pIdx++) {
          var pim = pageImgs[pIdx];
          var psrc = pim.currentSrc || pim.src || '';
          if (!/^https?:\/\//i.test(psrc)) continue;
          var pr = pim.getBoundingClientRect();
          if (pr.top >= -50 && pr.top < 850 && pr.width >= 160 && pr.height >= 160) {
            var pa = pr.width * pr.height;
            if (pa > bestArea) {
              bestArea = pa;
              image = psrc;
            }
          }
        }
      }

      if (!image) {
        var ogImg = document.querySelector('meta[property="og:image"]');
        if (ogImg) image = ogImg.getAttribute('content') || '';
      }

      var ogDesc = document.querySelector('meta[property="og:description"], meta[name="description"]');
      var description = ogDesc ? clean(ogDesc.getAttribute('content')).slice(0, 180) : '';

      var payload = {
        title: title,
        price: price,
        currency: currency,
        image: image,
        url: location.href,
        description: description,
      };

      window.open(
        TARGET + '#prefill=' + encodeURIComponent(JSON.stringify(payload)),
        '_blank'
      );
    } catch (err) {
      alert('Не удалось прочитать товар со страницы: ' + (err && err.message ? err.message : err));
    }
  };

  var body = fn.toString().replace(/[\r\n]+/g, ' ');
  return 'javascript:(' + body + ')(' + JSON.stringify(cleanTarget) + ');';
}
