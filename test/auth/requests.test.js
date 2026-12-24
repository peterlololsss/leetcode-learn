// The life of a recovery request: one helper at a time, how an attempt ends, and several sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  attemptProblem, beginAttempt, claimAttempt, endAttempt, getRefresh, holdAttempt, moveRefresh, pendingRefresh, recordCredentialUpdate, requestRefresh,
} from '../../dist/lib/auth-refresh.js';

const MIN = 60_000;
const T = Date.parse('2026-12-01T09:00:00Z');
const scope = (session) => ({ launch: 'l', session, site: 'global' });

function withHome(fn) {
  const home = mkdtempSync(path.join(tmpdir(), 'll-auth-'));
  try { return fn(home); } finally { rmSync(home, { recursive: true, force: true }); }
}

test('one helper at a time, and a killed one makes room for the next', () => withHome((home) => {
  const { id } = requestRefresh(home, scope('s'), T);
  assert.equal(claimAttempt(home, id, T), true);
  assert.equal(claimAttempt(home, id, T + 1000), false, 'the first helper is starting');
  const first = beginAttempt(home, id, T + 1000);
  assert.ok(first.helper);
  assert.equal(beginAttempt(home, id, T + 2000), null, 'a second helper does not run');
  assert.equal(holdAttempt(home, id, first.helper, T + 25_000), true);
  assert.equal(claimAttempt(home, id, T + 50_000), false, 'it renewed its claim');

  // Killed: nothing renews the claim, and nothing was reported.
  assert.equal(claimAttempt(home, id, T + 56_000), true);
  const second = beginAttempt(home, id, T + 57_000);
  assert.ok(second);
  assert.equal(holdAttempt(home, id, first.helper, T + 58_000), false, 'a first helper that wakes up must stop');
  endAttempt(home, id, first.helper, 'failed', T + 58_000);
  assert.equal(attemptProblem(home, id), null, 'and cannot speak for the second');
  assert.equal(holdAttempt(home, id, second.helper, T + 59_000), true);
}));

test('a claim and the end of an attempt give the learner the full time again', () => withHome((home) => {
  const { id, expires } = requestRefresh(home, scope('s'), T);
  assert.equal(expires, T + 10 * MIN);
  claimAttempt(home, id, T + 9 * MIN);
  assert.equal(getRefresh(home, id, T + 9 * MIN).expires, T + 19 * MIN);
  const { helper, expires: deadline } = beginAttempt(home, id, T + 9 * MIN);
  assert.equal(deadline, T + 19 * MIN);
  endAttempt(home, id, helper, 'expired', deadline - 5000);
  assert.equal(getRefresh(home, id, deadline).expires, deadline - 5000 + 10 * MIN);
  assert.equal(attemptProblem(home, id), 'expired');
  assert.equal(claimAttempt(home, id, deadline), true, 'the next blocked call starts again at once');
  assert.equal(attemptProblem(home, id), null, 'and the reason is told once');
}));

for (const state of ['rejected', 'unavailable']) {
  test(`an attempt from ${state} can save again`, () => withHome((home) => {
    const { id } = requestRefresh(home, scope('s'), T);
    moveRefresh(home, id, 'waiting_for_user', state, T);
    assert.equal(claimAttempt(home, id, T), true);
    const { helper } = beginAttempt(home, id, T);
    assert.equal(holdAttempt(home, id, helper, T), true);
    assert.equal(moveRefresh(home, id, 'waiting_for_user', 'updating', T), true);
    assert.equal(holdAttempt(home, id, helper, T), false);
  }));
}

test('postponed, updating and stored requests start no helper', () => withHome((home) => {
  const { id } = requestRefresh(home, scope('s'), T);
  for (const [from, to] of [['waiting_for_user', 'updating'], ['updating', 'stored'], ['stored', 'later']]) {
    moveRefresh(home, id, from, to, T);
    assert.equal(claimAttempt(home, id, T), false, to);
    assert.equal(beginAttempt(home, id, T), null, to);
  }
}));

test('a helper killed while saving holds the site for about three minutes only', () => withHome((home) => {
  const a = requestRefresh(home, scope('a'), T);
  const b = requestRefresh(home, scope('b'), T);
  assert.equal(moveRefresh(home, a.id, 'waiting_for_user', 'updating', T), true);
  assert.equal(moveRefresh(home, b.id, 'waiting_for_user', 'updating', T + MIN), false);
  assert.equal(pendingRefresh(home, scope('a'), T + 3 * MIN), undefined, 'the next Run goes through and asks for a new request');
  assert.equal(moveRefresh(home, b.id, 'waiting_for_user', 'updating', T + 3 * MIN), true);
  assert.notEqual(requestRefresh(home, scope('a'), T + 3 * MIN).id, a.id);
}));

test('a new request starts without the problem of an expired one', () => withHome((home) => {
  const { id } = requestRefresh(home, scope('s'), T);
  recordCredentialUpdate(home, 'global', T);
  claimAttempt(home, id, T);
  endAttempt(home, id, beginAttempt(home, id, T).helper, 'closed', T);
  const next = requestRefresh(home, scope('s'), T + 11 * MIN);
  assert.notEqual(next.id, id);
  assert.equal(attemptProblem(home, next.id), null);
}));
