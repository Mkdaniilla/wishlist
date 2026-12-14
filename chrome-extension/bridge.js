(() => {
  if (window !== window.top || !isWishlistPage(location.href)) return;
  try {
    document.documentElement.dataset.wishlistExt = '1';
  } catch {
    // Ignore
  }

  window.postMessage(
    { source: 'wishlist-ext', type: 'WISHLIST_EXT_READY' },
    window.location.origin
  );

  window.addEventListener('message', async (event) => {
    if (event.source !== window || event.origin !== location.origin || !isWishlistPage(location.href)) return;
    if (!document.querySelector('#wishForm #wishUrlInput')) return;
    const msg = event.data;
    if (!msg || msg.source !== 'wishlist-page') return;

    if (msg.type === 'WISHLIST_PARSE_URL') {
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'PARSE_PRODUCT_URL',
          url: msg.url,
        });
        window.postMessage(
          {
            source: 'wishlist-ext',
            type: 'WISHLIST_PARSE_RESULT',
            requestId: msg.requestId,
            result: res,
          },
          window.location.origin
        );
      } catch (err) {
        window.postMessage(
          {
            source: 'wishlist-ext',
            type: 'WISHLIST_PARSE_RESULT',
            requestId: msg.requestId,
            result: { ok: false, error: err?.message || 'Extension error' },
          },
          window.location.origin
        );
      }
    }

    if (msg.type === 'WISHLIST_FETCH_IMAGE') {
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'FETCH_IMAGE_DATA_URL',
          url: msg.url,
        });
        window.postMessage(
          {
            source: 'wishlist-ext',
            type: 'WISHLIST_FETCH_IMAGE_RESULT',
            requestId: msg.requestId,
            result: res,
          },
          window.location.origin
        );
      } catch (err) {
        window.postMessage(
          {
            source: 'wishlist-ext',
            type: 'WISHLIST_FETCH_IMAGE_RESULT',
            requestId: msg.requestId,
            result: { ok: false, error: err?.message || 'Image fetch error' },
          },
          window.location.origin
        );
      }
    }
  });
})();
