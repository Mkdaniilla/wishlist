// Shared by the content script and the extension service worker.
function isWishlistPage(raw) {
  try {
    const url = new URL(raw);
    const published = url.origin === 'https://mkdaniilla.github.io';
    const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
    const wishlistPath = ['/wishlist/', '/wishlist/index.html'].includes(url.pathname);
    return (published && wishlistPath) ||
      (local && (wishlistPath || ['/', '/index.html'].includes(url.pathname)));
  } catch {
    return false;
  }
}
