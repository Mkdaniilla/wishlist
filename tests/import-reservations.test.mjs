import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productUrlFromText, productKey, parsePriceValue, normalizeUrl } from '../js/parser.js';
import { reserveWishAnonymously, unreserveWishAnonymously } from '../js/reservations.js';

test('import accepts one product link, including text shared from a store', () => {
  const url = 'https://market.yandex.ru/card/jersey/123?sku=5';
  assert.equal(productUrlFromText('Велоджерси ' + url + '&utm_medium=share со скидкой'), url);
  assert.equal(productUrlFromText('shop.example/item'), 'https://shop.example/item');
  assert.equal(productUrlFromText(url + ' ' + url), null);
  assert.equal(productUrlFromText('javascript:alert(1)'), null);
  assert.equal(productUrlFromText('не ссылка'), null);
});

test('duplicate detection ignores attribution and retains variants', () => {
  const url = 'https://market.yandex.ru/card/pump/123456';
  assert.equal(productKey(url), productKey(url + '?nid=4&utm_source=social'));
  assert.notEqual(productKey(url), productKey(url + '?sku=1'));
  assert.equal(productKey('https://shop.example/x/?b=1&a=2'), productKey('https://shop.example/x?a=2&b=1'));
  assert.equal(normalizeUrl('javascript:void(0)'), null);
});

test('prices exclude instalments and discount percentages', () => {
  for (const value of ['2 490 ₽', '2.490,00', '2,490.00', 2490]) {
    assert.equal(parsePriceValue(value).price, 2490);
  }
  for (const value of ['4 × 500 ₽', '200 ₽ / мес.', '20%', '500 ₽ 900 ₽', 0, -1]) {
    assert.equal(parsePriceValue(value).price, null);
  }
});

test('only the original browser can send a cancellation with the matching key', async t => {
  const profile = { supabaseUrl: 'https://db.invalid', supabaseAnonKey: crypto.randomUUID() };
  const owner = new Map();
  let storage = owner;
  let cancelRequests = 0;
  let reserved;
  globalThis.window = { crypto };
  globalThis.localStorage = {
    getItem(key) { return storage.get(key); },
    setItem(key, value) { storage.set(key, value); },
    removeItem(key) { storage.delete(key); },
  };
  t.after(() => { delete globalThis.window; delete globalThis.localStorage; });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const data = JSON.parse(options.body);
    if (url.endsWith('/reservations')) {
      if (reserved) return new Response(null, { status: 409 });
      reserved = data;
      return new Response(null, { status: 201 });
    }
    assert.ok(url.endsWith('/rpc/unreserve_wish'));
    cancelRequests++;
    const match = data.p_wish_id === reserved.wish_id && data.p_token === reserved.cancel_token;
    if (match) reserved = null;
    return Response.json(match);
  });

  assert.ok((await reserveWishAnonymously('a', profile)).ok);
  storage = new Map();
  assert.ok((await reserveWishAnonymously('a', profile)).conflict);
  assert.ok(!(await unreserveWishAnonymously('a', profile)).ok);
  assert.equal(cancelRequests, 0);
  assert.ok(reserved);
  storage = owner;
  assert.ok((await unreserveWishAnonymously('a', profile)).ok);
  assert.equal(cancelRequests, 1);
  assert.equal(reserved, null);
});

test('a browser without storage cannot create a reservation it cannot cancel', async t => {
  globalThis.localStorage = { setItem() { throw new Error('Unavailable'); } };
  t.after(() => { delete globalThis.localStorage; });
  const request = t.mock.method(globalThis, 'fetch', () => new Response(null, { status: 201 }));
  const result = await reserveWishAnonymously('gift', {
    supabaseUrl: 'https://db.invalid', supabaseAnonKey: crypto.randomUUID(),
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /Бронь не создана/);
  assert.equal(request.mock.callCount(), 0);
});
