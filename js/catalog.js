// A missing row means a deletion only if it existed in the common snapshot.
export function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
}

const ids = (list) => list.map((w) => w.id);
const byId = (list) => new Map(list.map((w) => [w.id, w]));

export function validCatalog(data) {
  return data?.profile && typeof data.profile === 'object' && !Array.isArray(data.profile) &&
    Array.isArray(data.wishes) && data.wishes.every(w => typeof w?.id === 'string' && w.id &&
      typeof w.title === 'string') && byId(data.wishes).size === data.wishes.length;
}

export function mergeCatalog(base, local, remote) {
  const conflicts = [];
  function choose(before, mine, theirs, label) {
    if (same(before, mine)) return theirs;
    if (!same(before, theirs) && !same(mine, theirs)) conflicts.push(label);
    return mine;
  }
  function fields(before, mine, theirs, label) {
    const keys = new Set([...Object.keys(before), ...Object.keys(mine), ...Object.keys(theirs)]);
    const result = {};
    for (const key of keys) {
      const value = choose(before[key], mine[key], theirs[key], label);
      if (value !== undefined && key !== '__proto__') result[key] = value;
    }
    return result;
  }

  const original = byId(base.wishes);
  const edits = byId(local.wishes);
  const latest = byId(remote.wishes);
  const merged = new Map();
  for (const id of new Set([...edits.keys(), ...latest.keys()])) {
    const before = original.get(id);
    const mine = edits.get(id);
    const theirs = latest.get(id);
    const name = (mine || theirs).title;
    const value = before && mine && theirs
      ? fields(before, mine, theirs, name)
      : choose(before, mine, theirs, name);
    if (value) merged.set(id, value);
  }

  // Compare the ordering of common rows only. Place additions next to their neighbours.
  const shared = (data) => ids(data.wishes).filter(id => original.has(id) && edits.has(id) && latest.has(id));
  const order = [...choose(shared(base), shared(local), shared(remote), 'Порядок подарков')];
  for (const list of [remote.wishes, local.wishes]) {
    let insertAt = 0;
    for (const { id } of list) {
      if (!merged.has(id)) continue;
      const index = order.indexOf(id);
      if (index < 0) order.splice(insertAt++, 0, id);
      else insertAt = index + 1;
    }
  }
  const profile = fields(base.profile, local.profile, remote.profile, 'Настройки');
  return {
    data: { profile, wishes: order.map(id => merged.get(id)) },
    conflicts: [...new Set(conflicts)],
  };
}

export function describeChanges(remote, next) {
  const current = byId(remote.wishes);
  const after = byId(next.wishes);
  const lines = [];
  for (const gift of next.wishes) {
    if (!current.has(gift.id)) lines.push('Добавить — ' + gift.title);
    else if (!same(current.get(gift.id), gift)) lines.push('Изменить — ' + gift.title);
  }
  for (const gift of remote.wishes) {
    if (!after.has(gift.id)) lines.push('Удалить — ' + gift.title);
  }
  if (!same(ids(remote.wishes).filter(id => after.has(id)), ids(next.wishes).filter(id => current.has(id)))) {
    lines.push('Изменить порядок');
  }
  if (!same(remote.profile, next.profile)) lines.push('Изменить настройки');
  return lines;
}
