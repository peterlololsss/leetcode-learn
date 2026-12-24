import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lazyUpstream } from '../../dist/lib/lazy-upstream.js';

test('reloads a replacement credential while an existing call finishes', async () => {
  let credential = null;
  const started = [];
  const closed = [];
  const pending = Promise.withResolvers();
  const upstream = lazyUpstream((secret) => ({
    async start() { started.push(secret); this.client = { alive: true }; },
    async close() { closed.push(secret); },
    async userStatus() { return { isSignedIn: Boolean(secret) }; },
    async run() { return pending.promise; },
  }), () => credential);
  try {
    assert.deepEqual(started, []);
    assert.deepEqual(await upstream.userStatus(), { isSignedIn: false });
    credential = 'first-fixture';
    assert.deepEqual(await upstream.userStatus(), { isSignedIn: true });
    const oldCall = upstream.run();
    credential = 'replacement-fixture';
    const afterRotation = await Promise.all([upstream.userStatus(), upstream.userStatus()]);
    assert.deepEqual(afterRotation, [{ isSignedIn: true }, { isSignedIn: true }]);
    assert.deepEqual(started, [null, 'first-fixture', 'replacement-fixture']);
    assert.deepEqual(closed, [null]);
    pending.resolve('finished');
    assert.equal(await oldCall, 'finished');
    assert.deepEqual(closed, [null, 'first-fixture']);
    credential = null;
    assert.deepEqual(await upstream.userStatus(), { isSignedIn: false });
  } finally {
    pending.resolve('finished');
    await upstream.close();
  }
  assert.deepEqual(closed, [null, 'first-fixture', 'replacement-fixture', null]);
});

test('an ambiguous submit error checks sign-in without replaying the submit', async () => {
  let signedIn = true;
  let submitted = 0;
  let recoveryRequests = 0;
  const ambiguous = Object.assign(new Error('not authenticated or blocked (status 403)'), { code: 'upstream' });
  const upstream = lazyUpstream(() => ({
    async start() { this.client = { alive: true }; },
    async close() {},
    async userStatus() { return { isSignedIn: signedIn }; },
    async submit() { submitted++; throw ambiguous; },
  }), () => 'fixture', { onAuthFailure: () => recoveryRequests++ });
  try {
    await assert.rejects(upstream.submit(), (error) => error === ambiguous);
    assert.equal(recoveryRequests, 0);
    signedIn = false;
    await assert.rejects(upstream.submit(), (error) => error === ambiguous);
    assert.equal(recoveryRequests, 1);
    assert.equal(submitted, 2);
  } finally { await upstream.close(); }
});
