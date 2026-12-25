// Every computed time and limit is a whole number: the INTEGER columns of the schema are strict and refuse a fraction,
// and a problem that cannot be closed stops every later tutor call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, DAY, MIN, HASH_TWO_SUM } from './harness.js';
import { derivedChecksum, rebuild, rebuildFailure } from '../../dist/lib/projector.js';
import { makeCtx } from '../../dist/lib/session.js';
import { DEFAULT_PARAMS, timeBox } from '../../dist/lib/params.js';

const extract = async () => ({ ok: true, extractor_version: 'fake', features: ['hash_map'], reachable: ['Solution.solve'] });
const card = (s) => s.db.prepare("SELECT * FROM cards WHERE slug = 'two-sum'").get();

/** Solve two-sum over time or with one level-1 hint, up to and including close_episode. */
async function solve(s, item, how, { close = true } = {}) {
  s.say('I want to do two sum');
  const id = (await s.call('start_episode', { item })).episode_id;
  s.say('I would remember each number I have seen');
  await s.call('record', { episode_id: id, kind: 'plan', text: 'I would remember each number I have seen' });
  s.write(id, 'class Solution:\n    x = 1\n');
  if (how === 'hint') { s.say('Give me a hint please.'); assert.equal((await s.call('request_hint', { episode_id: id, asked: 'Give me a hint please.' })).ok, true); }
  else for (let i = 0; i < 5; i++) { await s.call('run', { episode_id: id }); s.advance(9 * MIN); }
  s.write(id, HASH_TWO_SUM + `# ${id}\n`);
  assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
  s.say('It works because the other half was seen before');
  await s.call('record', { episode_id: id, kind: 'self_explanation', text: 'It works because the other half was seen before' });
  return close && s.call('close_episode', { episode_id: id, reason: 'ac' });
}

for (const how of ['over time', 'hint']) {
  test(`re-tests of one problem in a row, each solved ${how === 'hint' ? 'with one level-1 hint' : how}, always close`, async () => {
    const s = setup({ extract });
    try {
      await solve(s, 'two-sum', how);
      for (let i = 1; i <= 14; i++) {
        s.advance(Math.ceil(card(s).due_ms - s.now()) + 1000);
        s.newSession();
        await s.call('session_plan', {});
        const item = s.db.prepare("SELECT planned_item_id AS id FROM plan_items WHERE session_id = ? AND slug = 'two-sum' AND superseded = 0").get(s.sessionId)?.id;
        assert.ok(item, `re-test ${i} is planned`);
        assert.equal((await solve(s, item, how)).ok, true, `re-test ${i} closes`);
        assert.equal(card(s).last_outcome, 'slow_or_hinted1');
        assert.ok(Number.isInteger(card(s).due_ms));
      }
      assert.ok(card(s).interval_days > 10, 'the interval kept growing');
      const live = derivedChecksum(s.db);
      rebuild(s.db, s.ctx);
      assert.equal(derivedChecksum(s.db), live);
    } finally { s.cleanup(); }
  });
}

test('fractions in params.json give whole due dates and limits everywhere', async () => {
  const s = setup({ extract, settings: { max_diagnostics_per_session: 0 } });
  try {
    Object.assign(s.ctx.params, { card_first_days: 2.0000001, check_first_due_days: 1.0000001, check_mult_correct: 1.1, hypothesis_ttl_days: 0.3333333, transfer_reprobe_days: [0.1234567],
      retrieval_time_factor: 0.123, diagnostic_full_s: 700.5, time_box_s: { Easy: 600.4, Medium: 900.4, Hard: 1200.4 } });
    assert.equal((await solve(s, 'two-sum', 'hint')).ok, true);
    s.newSession();
    const id = (await s.call('session_plan', {})).ok;
    assert.equal(id, true);
    assert.equal((await s.call('note_hypothesis', { node: 'skill.hashing', kind: 'fluency_unverified', statement: 'They may know it only for this problem.' })).ok, true);
    for (const [table, column] of [['cards', 'due_ms'], ['kc_state', 'due_ms'], ['hypotheses', 'expires_ms'], ['episodes', 'time_box_s']]) {
      const rows = s.db.prepare(`SELECT ${column} AS v FROM ${table} WHERE ${column} IS NOT NULL`).all();
      assert.ok(rows.length && rows.every((r) => Number.isInteger(r.v)), `${table}.${column}`);
    }
    for (const mode of ['acquisition', 'diagnostic', 'retrieval', 'transfer']) assert.ok(Number.isInteger(timeBox(s.ctx.params, mode, 'Hard')), mode);
    assert.equal(timeBox(DEFAULT_PARAMS, 'acquisition', 'Easy'), 1200);
  } finally { s.cleanup(); }
});

test('a home that the fraction locked recovers when this version opens it: nothing is lost, and the problem closes', async () => {
  // 0.3.0 rolled the close back with its event, so its log ends with the accepted solve of the sixth re-test.
  const s = setup({ extract });
  let ctx;
  try {
    await solve(s, 'two-sum', 'over time');
    for (let i = 1; i <= 6; i++) {
      s.advance(Math.ceil(card(s).due_ms - s.now()) + 1000);
      s.newSession();
      await s.call('session_plan', {});
      const item = s.db.prepare("SELECT planned_item_id AS id FROM plan_items WHERE session_id = ? AND slug = 'two-sum' AND superseded = 0").get(s.sessionId).id;
      if (i < 6) await solve(s, item, 'over time');
      else await solve(s, item, 'over time', { close: false });
    }
    s.db.prepare("UPDATE projection_state SET projector_version = '0.3.0'").run();
    const log = () => s.db.prepare('SELECT * FROM events ORDER BY event_id').all();
    const before = log();
    const open = s.db.prepare('SELECT * FROM episodes WHERE closed_ms IS NULL').get();
    assert.ok(open.first_ac_ms, 'accepted, and not closed');
    s.advance(2 * DAY);
    ctx = makeCtx({ home: s.home, now: s.now });
    assert.equal(rebuildFailure(ctx.db), null);
    assert.deepEqual(log(), before, 'opening it changes no event');
    s.newSession();
    assert.equal((await s.call('session_plan', {})).ok, true, 'the next call closes it by the clock');
    const closed = s.ep(open.episode_id);
    assert.deepEqual([closed.outcome, closed.close_reason], ['solved', 'ac'], 'the solve counts');
    assert.ok(Math.abs(card(s).interval_days - 2 * 1.2 ** 6) < 1e-9);
    assert.deepEqual(log().slice(0, before.length), before, 'no event is lost');
  } finally { ctx?.close(); s.cleanup(); }
});
