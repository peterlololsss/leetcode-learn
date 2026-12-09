// A resumed learn conversation stays guarded: the guard reads guarded session ids back from $.store when a new
// process (a restart, then --resume) first needs them. Its own file, so the module's in-memory set starts empty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeEngine } from './engine.js';

test('a guarded session id survives a restart: the store is read back on first use', async () => {
  const g = fakeEngine();
  try {
    g.store.set('guardedSessions', JSON.stringify({ 'resumed-1': Date.now(), 'too-old': Date.now() - 400 * 24 * 3600 * 1000 }));
    g.use('resumed-1');
    let r = await g.fire('classic.PostToolUse', g.base('resumed-1'), { additionalContext: ['FOREIGN'] });
    assert.equal(r.ran, 0, 'still guarded after the restart');
    r = await g.fire('classic.PostToolUse', g.base('too-old'), {});
    assert.equal(r.ran, 1, 'entries past the keep window are dropped');
  } finally { await g.cleanup(); }
});
