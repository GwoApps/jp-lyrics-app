import assert from 'node:assert/strict';
import test from 'node:test';
import { getCurrentAccount, refreshCurrentAccount, setSignedOutAccount, subscribeCurrentAccount } from './current-account.ts';

function response(identity: string, authenticated = true) {
  return Response.json({ authenticated, email: 'reader@example.test', name: 'Reader', isAdmin: false }, {
    headers: { 'X-Offline-Identity': identity },
  });
}

test('the auth refresh shares one no-store request and late readers reuse its parsed identity', async (t) => {
  const fetchSpy = t.mock.method(globalThis, 'fetch', async () => response('u-first'));
  const updates: (string | null | undefined)[] = [];
  const unsubscribe = subscribeCurrentAccount(() => updates.push(getCurrentAccount()?.offlineIdentity));
  try {
    const request = refreshCurrentAccount();
    assert.equal(refreshCurrentAccount(), request);
    const account = await request;
    assert.equal(account.user?.email, 'reader@example.test');
    assert.equal(account.offlineIdentity, 'u-first');
    assert.equal(getCurrentAccount(), account);
    assert.equal(fetchSpy.mock.callCount(), 1);
    assert.deepEqual(fetchSpy.mock.calls[0].arguments, ['/api/me', { cache: 'no-store' }]);
    assert.deepEqual(updates, ['u-first']);
    await refreshCurrentAccount();
    assert.equal(fetchSpy.mock.callCount(), 2, 'an explicit later refresh must still reach the server');
  } finally {
    unsubscribe();
  }
});

test('a failed refresh does not publish an old identity or prevent a later recovery', async (t) => {
  const fetchSpy = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await assert.rejects(refreshCurrentAccount());
  assert.equal(getCurrentAccount(), null);
  fetchSpy.mock.mockImplementation(async () => response('u-recovered'));
  assert.equal((await refreshCurrentAccount()).offlineIdentity, 'u-recovered');
});

test('a completed logout supersedes a delayed response from the previous account', async (t) => {
  const { promise, resolve } = Promise.withResolvers<Response>();
  const fetchSpy = t.mock.method(globalThis, 'fetch', () => promise);
  const delayed = refreshCurrentAccount();
  setSignedOutAccount();
  assert.deepEqual(getCurrentAccount(), { user: null, offlineIdentity: 'anon' });
  fetchSpy.mock.mockImplementation(async () => response('u-new'));
  const newer = refreshCurrentAccount();
  resolve(response('u-previous'));
  await assert.rejects(delayed);
  assert.equal((await newer).offlineIdentity, 'u-new');
  assert.equal(getCurrentAccount()?.offlineIdentity, 'u-new');
});
