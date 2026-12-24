// After the worked-example entry scaffold (e0 = 4), the learner can ask for hints on this problem without limit or
// waiting: first its short reviewed or official hint, then next_step material; all recorded at rung 4.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, MIN, BRUTE_TWO_SUM } from './harness.js';

async function startScaffolded(s) {
  s.say('I want to learn with two-sum');
  const r = await s.call('start_episode', { item: 'two-sum' });
  assert.match(r.entry_scaffold, /rung 4/);
  const id = r.episode_id;
  s.say('My plan: try every pair. Confidence 30%');
  const c = await s.call('record', { episode_id: id, kind: 'plan', text: 'try every pair', confidence: 0.3 });
  assert.equal(c.entry_scaffold, undefined, 'nothing is given before they ask');
  s.say('Can I get some help?');
  const h = (await s.call('request_hint', { episode_id: id, asked: 'Can I get some help?' })).entry_scaffold;
  assert.equal(h.rung, 4);
  assert.equal('hints_left' in h, false, 'hints are not counted');
  assert.match(h.say_once, /^Start with one plain sentence: .*biggest hint.*solved with help\.$/);
  return id;
}

test('after the worked examples: the short first hint, then next_step every time, with no wait and no limit', async () => {
  const s = setup();
  try {
    const id = await startScaffolded(s);
    const asks = ['hint please', '还是卡着，给点思路', 'What am I missing?', 'another idea?', 'one more', 'and again, please'];
    for (const [i, asked] of asks.entries()) {
      s.say(asked);
      const r = await s.call('request_hint', { episode_id: id, asked });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal('hints_left' in r, false);
      if (i === 0) assert.equal(r.hint.rung, 1, 'the first hint is this problem\'s own short one');
      else assert.equal(r.hint.kind, 'next_step');
    }
    const given = s.events('hint_given').slice(1).map((e) => e.payload);
    assert.deepEqual(given.map((p) => p.rung), [4, 4, 4, 4, 4, 4], 'recorded at the opening help\'s rung');
    assert.deepEqual(given.map((p) => p.asked), asks);
    assert.equal(s.ep(id).max_hint_rung, 4);
  } finally { s.cleanup(); }
});

test('the close result carries a plain summary for the learner', async () => {
  const s = setup();
  try {
    const id = await startScaffolded(s);
    s.write(id, BRUTE_TWO_SUM);
    const sub = await s.call('submit', { episode_id: id });
    assert.equal(sub.verdict, 'AC');
    const r = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(r.learner_summary, /with help|with hints/);
    assert.match(r.learner_summary, /about 30%/);
    assert.doesNotMatch(r.learner_summary, /provenance|hinted:|assisted|rung|time box/);
  } finally { s.cleanup(); }
});
