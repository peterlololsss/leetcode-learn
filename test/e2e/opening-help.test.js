// Opening help on a new pattern is ready from the start, waits until the learner asks for help, and counts only then.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, DAY, MIN, HASH_TWO_SUM, BRUTE_TWO_SUM } from './harness.js';
import { stateLines } from '../../dist/lib/hooks.js';
import { leakContext } from '../../dist/lib/audit.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';

async function start(s, item = 'two-sum') {
  s.say(`I want ${item}`);
  const r = await s.call('start_episode', { item });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
async function said(s, tool, args, text) {
  s.say(text);
  return s.call(tool, { ...args, [tool === 'record' ? 'text' : 'asked']: text });
}
const scaffolds = (s) => s.events('hint_given').filter((e) => e.payload.source === 'entry_scaffold');
function replays(s) {
  const before = derivedChecksum(s.db);
  rebuild(s.db, s.ctx);
  assert.equal(derivedChecksum(s.db), before, 'replaying the log gives the same projections');
}

test('「我放弃」 as the plan gives nothing; 「给点提示」 then gives the opening help, once', async () => {
  const s = setup();
  try {
    const r0 = await start(s);
    assert.match(r0.entry_scaffold, /two solved examples of other problems \(rung 4\), is ready\. It is given only when they ask/);
    const id = r0.episode_id;
    let r = await said(s, 'record', { episode_id: id, kind: 'plan' }, '我放弃');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal('entry_scaffold' in r, false);
    assert.match(r.opening_help, /Not given yet and not counted/);
    assert.equal(s.events('hint_given').length, 0);
    assert.equal(s.ep(id).e0, 0);
    r = await said(s, 'request_hint', { episode_id: id }, '给点提示');
    assert.equal(r.entry_scaffold.worked_examples.length, 2, JSON.stringify(r));
    assert.equal(scaffolds(s)[0].payload.asked, '给点提示');
    assert.equal(s.ep(id).e0, 4);
    r = await said(s, 'request_hint', { episode_id: id }, '再给一点提示');
    assert.equal('entry_scaffold' in r, false);
    assert.ok(r.hint);
    assert.equal(scaffolds(s).length, 1);
    s.write(id, HASH_TWO_SUM);
    await s.call('submit', { episode_id: id });
    r = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.equal(r.provenance, 'hinted:4');
    replays(s);
  } finally { s.cleanup(); }
});

test('solved without asking, on a problem whose opening help was ready: stored as solved alone', async () => {
  const s = setup();
  try {
    const id = (await start(s)).episode_id;
    await said(s, 'record', { episode_id: id, kind: 'plan' }, 'remember the numbers seen so far');
    s.write(id, HASH_TWO_SUM);
    await s.call('submit', { episode_id: id });
    const r = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.equal(r.provenance, 'independent', JSON.stringify(r));
    assert.match(r.learner_summary, /You solved it on your own/);
    replays(s);
    s.advance(DAY); s.newSession();
    assert.equal((await start(s, 'group-anagrams')).entry_scaffold, null, 'the next problem of the pattern starts without it');
  } finally { s.cleanup(); }
});

test('ended without help or a solve: the same help is ready on that problem and on the next one of the pattern', async () => {
  for (const [how, next] of [['parked', 'two-sum'], ['parked', 'group-anagrams'], ['abandoned', 'group-anagrams']]) {
    const s = setup();
    try {
      const id = (await start(s)).episode_id;
      await said(s, 'record', { episode_id: id, kind: 'plan' }, 'no idea');
      if (how === 'parked') await said(s, 'close_episode', { episode_id: id, reason: 'parked' }, 'stop here for today');
      else { s.advance(3 * 60 * MIN); await s.call('session_plan', {}); }
      assert.equal(s.ep(id).outcome, how);
      s.advance(DAY); s.newSession();
      const r = await start(s, next);
      assert.match(r.entry_scaffold ?? '', /two solved examples/, next);
      assert.equal(r.resumed, undefined, 'no help to carry over');
      await said(s, 'record', { episode_id: r.episode_id, kind: 'plan' }, 'still no idea');
      assert.equal((await said(s, 'request_hint', { episode_id: r.episode_id }, 'a hint please')).entry_scaffold.rung, 4, next);
      replays(s);
    } finally { s.cleanup(); }
  }
});

test('before and after the plan the help level is what they were given, not what is ready', async () => {
  const s = setup();
  try {
    const id = (await start(s)).episode_id;
    const granted = () => leakContext(s.db, s.ctx, s.ep(id), s.now()).granted_rung;
    assert.equal(granted(), 0);
    assert.match(stateLines(s.ctx, s.now()).join('\n'), /phase PRESENTED, hint rung 0\./);
    await said(s, 'record', { episode_id: id, kind: 'plan' }, 'no idea');
    assert.equal(granted(), 0);
    await said(s, 'request_hint', { episode_id: id }, 'a hint please');
    assert.equal(granted(), 4);
    assert.match(stateLines(s.ctx, s.now()).join('\n'), /hint rung 4\./);
  } finally { s.cleanup(); }
});

test('the time limit is said once, with the real minutes, and never counted down: only its end is stated', async () => {
  const s = setup();
  try {
    const r0 = await start(s);
    const id = r0.episode_id;
    assert.equal(r0.time_box_min, 20);
    assert.equal(r0.say_once, '"The time limit is 20 minutes. You can go on after that." / 「限时 20 分钟，过了也可以接着做。」');
    s.advance(5 * MIN);
    const line = () => stateLines(s.ctx, s.now()).find((l) => l.startsWith('Open episode'));
    assert.doesNotMatch(line(), /\bmin\b|time/);
    assert.deepEqual((await s.call('session_plan', {})).open_episode, { episode_id: id, phase: 'PRESENTED', time_limit_over: false });
    s.advance(20 * MIN);
    assert.match(line(), /, time limit over\. Allowed next/);
    assert.equal((await s.call('session_plan', {})).open_episode.time_limit_over, true);
  } finally { s.cleanup(); }
});

test('the message that asked for the submission may already hold the diagnosis; an older one may not', async () => {
  const s = setup();
  try {
    const id = (await start(s)).episode_id;
    await said(s, 'record', { episode_id: id, kind: 'plan' }, 'every pair, though repeated numbers worry me');
    s.write(id, BRUTE_TWO_SUM + '# verdict: WA 3/10\n');
    s.say('Submit it. I expect it to miss repeated numbers');
    assert.equal((await s.call('submit', { episode_id: id })).verdict, 'WA');
    let r = await s.call('record', { episode_id: id, kind: 'failure_prediction', text: 'repeated numbers worry me' });
    assert.equal(r.code, 'not_verbatim', 'said before the submission was asked for');
    r = await s.call('record', { episode_id: id, kind: 'failure_prediction', text: 'I expect it to miss repeated numbers' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(r.failing_case);
  } finally { s.cleanup(); }
});
