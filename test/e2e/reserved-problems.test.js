// The problems kept back for "transferable": handed out only when a solve can count, so that a learner who solves
// everything reaches the level. On the built-in core, outside a simulation, with a clock and a judge of our own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyLearner } from './history-learner.js';
import { DAY, MIN } from './harness.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';
import { CLOSE_V } from '../../dist/lib/levels.js';

const SKILLS = ['hashing', 'two-pointers', 'sliding-window', 'prefix-sum', 'binary-search', 'stack'];
const setLevel = (s, skills, level = 'learned') => {
  for (const k of skills) s.db.prepare(`INSERT INTO skill_state (skill_id, level, updated_event_id) VALUES (?, ?, 0) ON CONFLICT(skill_id) DO UPDATE SET level = excluded.level`).run(k, level);
};
const probes = async (s) => { await s.call('session_plan', {}); return s.planned().filter((e) => e.mode === 'transfer'); };
const skillOf = (e) => e.reason.replace('transfer:', '');

/** Every planned problem solved alone and in time, for so many days, or until the learner holds the level in all six patterns. */
async function perfect(s, { gap, per, days }) {
  const t0 = s.now();
  const counted = [];
  for (let n = 0; s.now() - t0 < days * DAY; n++) {
    for (let i = 0; i < per; i++) {
      await s.call('session_plan', {});
      const e = s.planned().find((x) => x.format === 'solve');
      if (!e) break;
      const r = await s.call('start_episode', { item: e.planned_item_id });
      assert.equal(r.ok, true, r.reason);
      assert.equal((await s.work(r)).ok, true);
      if (e.mode === 'transfer') counted.push(s.ep(r.episode_id).eligible_skills);
      s.advance(3 * MIN);
    }
    if (SKILLS.every((k) => s.level('skill.' + k) === 'transferable')) break;
    const g = gap(n);
    if (g) s.nextDay(g); else { s.advance(9 * 60 * MIN); s.newSession(); }
  }
  return counted;
}

for (const [rhythm, o] of Object.entries({
  'three problems every day': { gap: () => 1, per: 3, days: 120 },
  'twice a day': { gap: (n) => (n % 2 ? 0 : 1), per: 2, days: 120 },
  'four problems twice a week': { gap: (n) => (n % 2 ? 3 : 4), per: 4, days: 250 },
})) {
  test(`who solves everything alone reaches "transferable" in all six patterns: ${rhythm}`, async () => {
    const s = historyLearner(() => []);
    try {
      const counted = await perfect(s, o);
      assert.deepEqual(SKILLS.map((k) => s.level('skill.' + k)), SKILLS.map(() => 'transferable'));
      assert.ok(counted.every((n) => n >= 3), 'no reserved problem was used up while it could not count: ' + counted);
      const live = derivedChecksum(s.db);
      rebuild(s.db, s.ctx);
      assert.equal(derivedChecksum(s.db), live);
    } finally { s.cleanup(); }
  });
}

test('reserved problems wait until three patterns are learned, and one pattern gets at most one a day', async () => {
  const s = historyLearner(() => []);
  try {
    setLevel(s, ['hashing', 'two-pointers']);
    assert.deepEqual(await probes(s), []);
    setLevel(s, ['stack']);
    const [first, second] = await probes(s);
    assert.deepEqual([skillOf(first), skillOf(second)], ['hashing', 'two-pointers']);
    await s.work(await s.call('start_episode', { item: first.planned_item_id }));
    setLevel(s, ['hashing', 'two-pointers', 'stack']);
    s.advance(5 * 60 * MIN); // the same day
    s.newSession();
    assert.ok(!(await probes(s)).some((e) => skillOf(e) === 'hashing'));
    s.nextDay();
    assert.ok((await probes(s)).some((e) => skillOf(e) === 'hashing'));
  } finally { s.cleanup(); }
});

test('a planned reserved problem is not opened once a level fell and it could no longer count', async () => {
  const s = historyLearner(() => []);
  try {
    setLevel(s, ['hashing', 'two-pointers', 'stack']);
    const [first] = await probes(s);
    setLevel(s, ['stack'], 'acquiring');
    const r = await s.call('start_episode', { item: first.planned_item_id });
    assert.deepEqual([r.ok, r.code], [false, 'stale_plan']);
    assert.equal(s.exposure(first.slug), undefined, 'it is still new to them');
  } finally { s.cleanup(); }
});

test('a close says by which rule it counts, which changes nothing for a learner who never failed', async () => {
  const s = historyLearner(() => []);
  try {
    await perfect(s, { gap: () => 1, per: 3, days: 60 });
    assert.ok(s.events('episode_closed').every((e) => e.payload_v === CLOSE_V));
    const read = () => ({ cards: s.db.prepare('SELECT * FROM cards ORDER BY slug').all(), episodes: s.db.prepare('SELECT * FROM episodes ORDER BY episode_id').all(), levels: s.levels() });
    const now = read();
    s.db.exec('DROP TRIGGER events_no_update; UPDATE events SET payload_v = 1');
    rebuild(s.db, s.ctx);
    assert.deepEqual(read(), now);
  } finally { s.cleanup(); }
});
