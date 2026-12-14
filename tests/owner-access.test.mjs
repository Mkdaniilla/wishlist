import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyGitHubAccess, OWNER_REPO } from '../js/github.js';

test('editor requires the signed-in owner of the fixed wishlist repository', async t => {
  const token = crypto.randomUUID();
  const config = { token, owner: 'different', repo: 'different', branch: 'other' };
  const account = { login: OWNER_REPO.owner.toLowerCase(), id: 101 };
  const repository = {
    full_name: `${OWNER_REPO.owner}/${OWNER_REPO.repo}`,
    owner: { id: account.id }, permissions: { push: true },
  };
  let user = account;
  let repo = repository;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === 'https://api.github.com/user') return Response.json(user);
    if (url === 'https://api.github.com/repos/Mkdaniilla/wishlist') return Response.json(repo);
    throw new Error('Unexpected endpoint');
  });
  const check = () => verifyGitHubAccess(config);
  const result = await check();
  assert.ok(result.ok);
  assert.equal(result.branch, 'main');
  user = { login: 'collaborator', id: 102 };
  assert.equal((await check()).ok, false);
  user = account;
  for (repo of [
    { ...repository, owner: { id: 102 } },
    { ...repository, full_name: 'different/wishlist' },
    { ...repository, permissions: { push: false } },
    { ...repository, permissions: {} },
  ]) assert.equal((await check()).ok, false);
});
