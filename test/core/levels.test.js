// The level "transferable" (INV-12, DESIGN §3.5): which solves carry it, in which order, and what a lapse takes away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLevel } from '../../dist/lib/levels.js';
import { DEFAULT_PARAMS } from '../../dist/lib/params.js';

const DAY = 86_400_000;
/** One closed problem of the pattern. `day` is when; the rest says how it differs from a solve alone and in time. */
function solve(day, mode, slug, { lapse = false, close_v = 2, ...ep } = {}) {
  return { kinds: new Set(['touch', lapse ? 'lapse' : 'success']),
    ep: { episode_id: `${slug}@${day}`, slug, mode, started_ms: day * DAY, closed_ms: day * DAY + 1000, outcome: 'solved', provenance: 'independent', evidence_w: 1, attested_all: 1,
      timed: 1, sanitized: 1, labels_shown: 0, interleaved: 1, unseen_at_start: mode === 'retrieval' ? 0 : 1, eligible_skills: 3, item_gap_days: null, simulation: 0, b_rating: 1600,
      pool: mode === 'transfer' ? 'transfer_reserve' : 'general', item_reviewed: 1, title_leaks_pattern: 0, content_leaks_pattern: 0, close_v, ...ep } };
}
const learned = [solve(0, 'acquisition', 'a'), solve(1, 'acquisition', 'b')];
const probe = (day, slug, o) => solve(day, 'transfer', slug, o);
/** A cold re-solve that shows "retained". */
const cold = (day, slug = 'a', o) => solve(day, 'retrieval', slug, { item_gap_days: 8, ...o });
const again = (day, slug = 'b', o) => solve(day, 'retrieval', slug, { item_gap_days: 2, ...o });
const result = (...eps) => computeLevel([...learned, ...eps], DEFAULT_PARAMS);
const level = (...eps) => result(...eps).level;

test('the two unseen problems and the solve after a pause count in every order', () => {
  assert.equal(level(probe(2, 'p'), probe(3, 'q')), 'learned');
  assert.equal(level(cold(9)), 'retained');
  assert.equal(level(probe(2, 'p'), probe(3, 'q'), cold(12)), 'transferable');
  assert.equal(level(probe(2, 'p'), cold(12), probe(13, 'q')), 'transferable');
  assert.equal(level(cold(9), probe(10, 'p'), probe(11, 'q')), 'transferable');
  const st = result(probe(2, 'p'), probe(3, 'q'), cold(12));
  assert.equal(st.transferable_at_ms, 12 * DAY + 1000);
  assert.deepEqual([st.level_evidence.retained, st.level_evidence.transferable], [['a@12'], ['p@2', 'q@3']]);
});

test('nothing less than that reaches it', () => {
  assert.equal(level(probe(2, 'p'), cold(12)), 'retained', 'one problem');
  assert.equal(level(probe(2, 'p'), probe(2.2, 'q'), cold(12)), 'retained', 'two on one day');
  assert.equal(level(probe(2, 'p'), probe(3, 'p'), cold(12)), 'retained', 'the same one twice');
  for (const o of [{ eligible_skills: 2 }, { timed: 0 }, { labels_shown: 1 }, { interleaved: 0 }, { unseen_at_start: 0 }, { pool: 'general' }, { item_reviewed: 0 }, { content_leaks_pattern: 1 }, { evidence_w: 0 }]) {
    assert.equal(level(probe(2, 'p'), probe(3, 'q', o), cold(12)), 'retained', JSON.stringify(o));
  }
  // Solved before "learned": it helps to reach that level, and counts once.
  assert.equal(computeLevel([solve(0, 'acquisition', 'a'), probe(1, 'p'), probe(2, 'q'), cold(12)], DEFAULT_PARAMS).level, 'retained');
});

test('a probe that shows "retained" is not also one of the two', () => {
  assert.equal(level(probe(9, 'p')), 'retained');
  assert.equal(level(probe(9, 'p'), probe(17, 'q')), 'retained');
  const st = result(probe(9, 'p'), probe(17, 'q'), cold(25));
  assert.equal(st.level, 'transferable');
  assert.deepEqual([st.level_evidence.retained, st.level_evidence.transferable], [['a@25'], ['p@9', 'q@17']]);
  assert.equal(level(probe(9, 'p'), probe(17, 'q'), probe(18, 'r')), 'transferable', 'or a third one');
});

test('a failed probe takes back the ones solved before it, at every level', () => {
  const failed = (day, slug) => probe(day, slug, { lapse: true });
  assert.equal(level(probe(2, 'p'), failed(3, 'q'), again(4), again(5, 'a'), cold(14), probe(15, 'r')), 'retained');
  assert.equal(level(cold(9), probe(10, 'p'), failed(11, 'q'), again(12), again(13, 'a'), probe(14, 'r')), 'retained');
  assert.equal(level(failed(2, 'o'), again(3), again(4, 'a'), probe(5, 'p'), probe(6, 'q'), cold(15)), 'transferable', 'two later ones count');
  assert.equal(level(cold(9), probe(10, 'p'), probe(11, 'q'), failed(30, 'r')), 'retained');
});

test('a failed re-test ends "retained", not what the unseen problems showed', () => {
  const failed = cold(20, 'b', { lapse: true });
  const before = [probe(2, 'p'), probe(3, 'q'), cold(12)];
  assert.equal(level(...before, failed), 'learned');
  assert.equal(level(...before, failed, again(22), again(23, 'a')), 'learned', 'a short pause does not bring it back');
  const st = result(...before, failed, again(22), again(23, 'a'), cold(32));
  assert.equal(st.level, 'transferable');
  assert.equal(st.transferable_at_ms, 32 * DAY + 1000, 'the next probes are counted from here');
  assert.equal(level(...before, failed, cold(21, 'a', { lapse: true }), again(22), again(23, 'a'), cold(32)), 'retained', 'two lapses in a row take everything');
});

test('while the pattern is fragile a solved probe counts, but no level rises', () => {
  const slip = solve(2, 'acquisition', 'c', { lapse: true });
  const st = result(slip, probe(3, 'p'));
  assert.deepEqual([st.level, st.fragile3], ['learned', true]);
  assert.equal(level(slip, probe(3, 'p'), probe(4, 'q'), cold(13)), 'transferable');
});

test('closes of earlier versions keep the level that their own rule gave', () => {
  const v1 = { close_v: 1 };
  const old = [cold(9, 'a', v1), probe(10, 'p', v1), probe(11, 'q', { ...v1, lapse: true }), again(12, 'b', v1), again(13, 'a', v1), probe(14, 'r', v1)];
  assert.equal(level(...old), 'transferable', 'that rule forgave a failed probe between two solved ones');
  assert.equal(level(...old, probe(30, 's', { lapse: true })), 'retained', 'and it is lost as usual');
  assert.equal(level(...old.slice(0, -1), probe(14, 'r')), 'retained', 'a problem closed now follows the rule of now');
  assert.equal(level(probe(2, 'p', v1), probe(3, 'q', v1), cold(12, 'a', v1)), 'transferable', 'and the order does not matter there either');
});
