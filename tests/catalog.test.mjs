import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeCatalog, describeChanges, validCatalog } from '../js/catalog.js';

function catalog() {
  return {
    profile: { title: 'Вишлист', occasions: ['Хобби'] },
    wishes: ['a', 'b', 'c', 'd'].map(id => ({ id, title: id, price: null })),
  };
}

const ids = data => data.wishes.map(w => w.id);

test('two tabs retain the new gift and the edited price', () => {
  const local = catalog(), remote = catalog();
  remote.wishes.unshift({ id: 'e', title: 'Новый' });
  local.wishes[3].price = 1234;
  const { data, conflicts } = mergeCatalog(catalog(), local, remote);
  assert.deepEqual(ids(data), ['e', 'a', 'b', 'c', 'd']);
  assert.equal(data.wishes[4].price, 1234);
  assert.deepEqual(conflicts, []);
  assert.equal(remote.wishes[4].price, null);
});

test('draft additions, deletion, edits and order merge with independent changes', () => {
  const local = catalog(), remote = catalog();
  local.wishes.splice(1, 1);
  local.wishes.reverse();
  local.wishes[0].price = 50;
  local.wishes.unshift({ id: 'x', title: 'Камера' });
  remote.wishes[3].title = 'Шлем';
  remote.profile.title = 'Новый список';
  const { data, conflicts } = mergeCatalog(catalog(), local, remote);
  assert.deepEqual(ids(data), ['x', 'd', 'c', 'a']);
  assert.deepEqual(data.wishes[1], { id: 'd', title: 'Шлем', price: 50 });
  assert.equal(data.profile.title, remote.profile.title);
  assert.deepEqual(conflicts, []);
  assert.equal(describeChanges(remote, data).length, 4);
});

test('deleting all gifts keeps concurrent additions', () => {
  const local = catalog(), remote = catalog();
  local.wishes.length = 0;
  remote.wishes.push({ id: 'e', title: 'Педали' });
  assert.deepEqual(ids(mergeCatalog(catalog(), local, remote).data), ['e']);
});

test('overlapping edits and delete-versus-edit require confirmation', () => {
  const local = catalog(), remote = catalog();
  local.wishes[0].price = 10;
  remote.wishes[0].price = 20;
  local.wishes.pop();
  remote.wishes[3].price = 30;
  local.profile.title = 'Один';
  remote.profile.title = 'Два';
  assert.deepEqual(mergeCatalog(catalog(), local, remote).conflicts, ['a', 'd', 'Настройки']);
});

test('a retry after a lost acknowledgement does not duplicate a gift', () => {
  const local = catalog();
  local.wishes.unshift({ id: 'e', title: 'Новый' });
  const result = mergeCatalog(catalog(), local, structuredClone(local));
  assert.deepEqual(result, { data: local, conflicts: [] });
});

test('unrelated settings and concurrent reorders', () => {
  const local = catalog(), remote = catalog();
  local.wishes.reverse();
  remote.wishes.push(remote.wishes.shift());
  local.profile.title = 'Новый';
  remote.profile.occasions.push('Спорт');
  const { data, conflicts } = mergeCatalog(catalog(), local, remote);
  assert.deepEqual(conflicts, ['Порядок подарков']);
  assert.deepEqual(data.profile, { title: 'Новый', occasions: ['Хобби', 'Спорт'] });
});

test('malformed catalog and duplicate IDs cannot be written', () => {
  const local = catalog();
  assert.ok(validCatalog(local));
  local.wishes.push(local.wishes[0]);
  assert.ok(!validCatalog(local));
  assert.ok(!validCatalog({ profile: {}, wishes: [null] }));
});
