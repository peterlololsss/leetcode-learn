// Asking for a hint, the solution or a stop: the tutor quotes the learner's whole sentence (`asked`), code checks the
// quote and that each message buys one thing, and how an attempt ends never erases the help it had.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, fakeProblem, DAY, MIN, HASH_TWO_SUM, BRUTE_TWO_SUM } from './harness.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';
import { rulesLine, stateLines } from '../../dist/lib/hooks.js';
import { finalizeSession } from '../../dist/lib/audit.js';
import { nextStepContent, targetNode } from '../../dist/lib/content.js';
import { approachesFor } from '../../dist/lib/catalog.js';
import { trialReport } from '../../dist/lib/learnctl/report.js';

const PLAN = 'try every pair';

/** Hashing is known, so a named hashing problem starts without opening help. */
function known(o = {}) {
  const s = setup(o);
  s.db.prepare(`INSERT INTO skill_state (skill_id, level, updated_event_id) VALUES ('hashing', 'learned', 0)
                ON CONFLICT(skill_id) DO UPDATE SET level = 'learned'`).run();
  return s;
}
async function open(s, opening = 'I want two-sum') {
  s.say(opening);
  const r = await s.call('start_episode', { item: 'two-sum' });
  assert.equal(r.ok, true, JSON.stringify(r));
  return { id: r.episode_id, started: r };
}
async function plan(s, id, extra = {}, text = PLAN) {
  s.say(text);
  const r = await s.call('record', { episode_id: id, kind: 'plan', text, ...extra });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
async function ask(s, id, tool, asked = 'please') {
  s.say(asked);
  return s.call(tool, { episode_id: id, asked });
}
async function hints(s, id, n) {
  for (let i = 0; i < n; i++) {
    const r = await ask(s, id, 'request_hint', `hint number ${i} please`);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
}
async function park(s, id) {
  s.say('Set it aside for tonight');
  const r = await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'Set it aside for tonight' });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
async function solve(s, id) {
  s.write(id, HASH_TWO_SUM);
  const r = await s.call('submit', { episode_id: id });
  assert.equal(r.verdict, 'AC', JSON.stringify(r));
  return s.call('close_episode', { episode_id: id, reason: 'ac' });
}
const nextDay = (s) => { s.advance(DAY); s.newSession(); };
const audited = (s) => s.assistant('All right.');
function replays(s) {
  const before = derivedChecksum(s.db);
  rebuild(s.db, s.ctx);
  assert.equal(derivedChecksum(s.db), before, 'replaying the log gives the same projections');
}

// ------------------------------------------------------------------ the quote

test('a partial quote is refused with the full sentence; a whole one passes whatever its case and punctuation', async () => {
  const s = known();
  try {
    const { id } = await open(s);
    await plan(s, id);
    for (const [said, quote, full] of [
      ["Please don't show me the answer yet.", 'show me the answer', "Please don't show me the answer yet."],
      ['If you give me a hint, does it count against me?', 'give me a hint', 'If you give me a hint, does it count against me?'],
      ["I'm not ready to stop here, let me try.", 'stop here', "I'm not ready to stop here, let me try."],
      ['先别给我看答案。我再想想', '给我看答案', '先别给我看答案。'],
      ['不要给我提示，我再想想。', '给我提示', '不要给我提示，我再想想。'],
    ]) {
      s.say(said);
      for (const [tool, args] of [['request_hint', {}], ['reveal', {}], ['close_episode', { reason: 'parked' }]]) {
        const r = await s.call(tool, { episode_id: id, asked: quote, ...args });
        assert.equal(r.code, 'partial_quote', `${tool}: ${JSON.stringify(r)}`);
        assert.ok(r.reason.includes(full), r.reason);
      }
    }
    s.say('This is slow. What’s the “trick” here?  I’m stuck!');
    let r = await s.call('request_hint', { episode_id: id, asked: "what's the \"trick\" here? I'm stuck" });
    assert.equal(r.ok, true, 'two whole sentences in a row, other quotes and case: ' + JSON.stringify(r));
    s.say('有点慢。给点思路吧！');
    s.say('ok');
    r = await s.call('request_hint', { episode_id: id, asked: '给点思路吧' });
    assert.equal(r.ok, true, 'the previous message counts: ' + JSON.stringify(r));
    s.say('one more hint'); s.say('wait'); s.say('hm');
    r = await s.call('request_hint', { episode_id: id, asked: 'one more hint' });
    assert.equal(r.code, 'no_learner_request', 'an older message does not');
  } finally { s.cleanup(); }
});

test('one message buys one thing; a request made with the plan buys the opening help', async () => {
  let s = setup();
  try {
    const { id } = await open(s);
    s.say('try every pair. Can I get a hint?');
    const r0 = await s.call('record', { episode_id: id, kind: 'plan', text: PLAN });
    assert.equal(r0.entry_scaffold, undefined, 'the plan alone releases nothing');
    let r = await s.call('request_hint', { episode_id: id, asked: 'Can I get a hint?' });
    assert.equal(r.entry_scaffold.rung, 4, JSON.stringify(r));
    r = await s.call('request_hint', { episode_id: id, asked: 'Can I get a hint?' });
    assert.equal(r.code, 'request_used');
    r = await ask(s, id, 'request_hint', 'a hint on this step?');
    assert.equal(r.ok, true, JSON.stringify(r));
    r = await s.call('request_hint', { episode_id: id, asked: 'a hint on this step?' });
    assert.equal(r.code, 'request_used');
  } finally { s.cleanup(); }
  s = known();
  try {
    const { id, started } = await open(s, 'two-sum: I tried every pair. Can I get a hint?');
    assert.equal(started.entry_scaffold, null);
    let r = await s.call('record', { episode_id: id, kind: 'plan', text: 'I tried every pair' });
    assert.equal(r.ok, true, 'the opening message holds the plan: ' + JSON.stringify(r));
    r = await s.call('request_hint', { episode_id: id, asked: 'Can I get a hint?' });
    assert.equal(r.ok, true, 'and the request: ' + JSON.stringify(r));
    assert.equal(r.hint.rung, 1);
  } finally { s.cleanup(); }
});

// ------------------------------------------------------------------ the solution

test('the solution: one question when they said nothing else, settled by any next message, then shown; recorded as revealed', async () => {
  const s = setup();
  try {
    const only = 'just show me the answer';
    const { id } = await open(s, `two-sum. ${only}`);
    let r = await s.call('reveal', { episode_id: id, asked: only });
    assert.equal(r.code, 'ask_plan_first', 'not in the turn that opened the problem');
    assert.equal(s.lastDecision, 'deny', 'and no box opens for it');
    r = await s.call('record', { episode_id: id, kind: 'plan', text: only, asked: only });
    assert.equal(r.code, 'ask_plan_first');
    r = await s.call('record', { episode_id: id, kind: 'plan', text: only, asked: only });
    assert.equal(r.code, 'ask_plan_first', 'a retry without a new message is still refused');
    s.say(only);
    r = await s.call('record', { episode_id: id, kind: 'plan', text: only, asked: only });
    assert.equal(r.ok, true, 'the same words are an answer to the question: ' + JSON.stringify(r));
    assert.equal(r.entry_scaffold, undefined);
    r = await s.call('reveal', { episode_id: id, asked: only });
    assert.equal(s.lastDecision, 'ask', 'the learner confirms');
    assert.equal(r.ok, true, JSON.stringify(r));
    s.assistant('Look up the partner of each number.');
    r = await s.call('close_episode', { episode_id: id, reason: 'revealed' });
    assert.equal(r.code, 'not_yet', 'not in the turn that shows it: ' + JSON.stringify(r));
    s.say('ah, a map');
    r = await s.call('close_episode', { episode_id: id, reason: 'revealed' });
    assert.equal(r.outcome, 'revealed');
    assert.equal(r.provenance, 'assisted(reveal)');
    assert.equal(r.next_retest_days, 1);
    replays(s);
  } finally { s.cleanup(); }
});

test('recording the request as the plan without `asked` neither skips the question nor asks it twice', async () => {
  const s = known();
  try {
    const { id } = await open(s, 'two-sum，看答案');
    await s.call('record', { episode_id: id, kind: 'plan', text: 'two-sum，看答案' });
    let r = await s.call('reveal', { episode_id: id, asked: 'two-sum，看答案' });
    assert.equal(r.code, 'ask_plan_first');
    s.say('没想法');
    r = await s.call('reveal', { episode_id: id, asked: 'two-sum，看答案' });
    assert.equal(r.ok, true, JSON.stringify(r));
  } finally { s.cleanup(); }
});

test('described work counts as the plan: the solution needs no question; "no idea" is enough too', async () => {
  for (const [said, text, asked] of [
    ['Nested loops time out, just show me the answer', 'Nested loops time out', 'Nested loops time out, just show me the answer'],
    ['No idea. Show me the answer.', 'No idea', 'Show me the answer.'],
  ]) {
    const s = setup();
    try {
      const { id } = await open(s);
      s.say(said);
      let r = await s.call('record', { episode_id: id, kind: 'plan', text, asked });
      assert.equal(r.ok, true, JSON.stringify(r));
      r = await s.call('reveal', { episode_id: id, asked });
      assert.equal(r.ok, true, JSON.stringify(r));
    } finally { s.cleanup(); }
  }
});

test('opening help is held back when they asked for the solution; going on alone is then a solve alone', async () => {
  const s = setup();
  try {
    const { id } = await open(s);
    s.say('Two loops are slow. Show me the solution.');
    const r = await s.call('record', { episode_id: id, kind: 'plan', text: 'Two loops are slow', asked: 'Show me the solution.' });
    assert.equal(r.entry_scaffold, undefined);
    assert.equal(s.events('hint_given').length, 0);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM item_exposure WHERE seen_via LIKE '%worked_example%'").get().n, 0, 'no other problem is marked as seen');
    assert.equal(s.ep(id).e0, 0);
    audited(s);
    const c = await solve(s, id);
    assert.equal(c.provenance, 'independent', JSON.stringify(c));
    replays(s);
  } finally { s.cleanup(); }
  const s2 = setup();
  try {
    const { id } = await open(s2);
    s2.say('Two loops are slow. Show me the solution.');
    await s2.call('record', { episode_id: id, kind: 'plan', text: 'Two loops are slow', asked: 'Show me the solution.' });
    const r = await ask(s2, id, 'request_hint', 'Actually just a hint');
    assert.equal(r.entry_scaffold.rung, 4, 'the first help on a new pattern is the opening help');
  } finally { s2.cleanup(); }
});

test('after the solution, however the attempt ends it is stored as revealed and comes back in a day', async () => {
  const ways = {
    stop: (s, id) => { s.say('stop here'); return s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'stop here' }); },
    seen: (s, id) => { s.say("I've seen this before"); return s.call('close_episode', { episode_id: id, reason: 'seen_before' }); },
    timeout: (s, id) => { s.advance(60 * MIN); return s.call('close_episode', { episode_id: id, reason: 'timeout' }); },
    idle: (s) => { s.advance(5 * 60 * MIN); return s.call('session_plan', {}); },
    end: (s) => finalizeSession(s.db, s.ctx, s.sessionId, { source: SRC.learnctl }),
  };
  for (const [name, leave] of Object.entries(ways)) {
    const s = setup();
    try {
      const { id } = await open(s);
      await plan(s, id);
      assert.equal((await ask(s, id, 'reveal', 'show me')).ok, true);
      await leave(s, id);
      const ep = s.ep(id);
      assert.equal(ep.outcome, 'revealed', name);
      assert.equal(ep.provenance + ':' + ep.assisted_reason, 'assisted:reveal', name);
      assert.equal(s.db.prepare("SELECT interval_days FROM cards WHERE slug = 'two-sum'").get()?.interval_days, 1, name);
      replays(s);
    } finally { s.cleanup(); }
  }
});

// ------------------------------------------------------------------ leaving after Accepted

const LEAVE = {
  end: (s) => finalizeSession(s.db, s.ctx, s.sessionId, { source: SRC.learnctl }),
  idle: (s) => { s.advance(5 * 60 * MIN); return s.call('session_plan', {}); },
};
/** Accepted, with the closing questions still open. */
async function accepted(s, { help = 0 } = {}) {
  const { id } = await open(s);
  await plan(s, id);
  await hints(s, id, help);
  audited(s);
  s.write(id, HASH_TWO_SUM);
  assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
  return id;
}
const FIELDS = ['phase', 'close_reason', 'outcome', 'provenance', 'hint_level', 'assisted_reason', 'outcome_x', 'evidence_w', 'timed', 'timed_indep_ac', 'is_lapse', 'next_interval_days', 'approach_id', 'credited_nodes'];
/** Everything a close decides about the solve: the attempt, its card, its evidence rows and the level of the pattern. */
const stored = (s, id) => ({
  ep: Object.fromEntries(FIELDS.map((f) => [f, s.ep(id)[f]])),
  card: { ...s.db.prepare("SELECT interval_days, reps, lapses, last_outcome FROM cards WHERE slug = 'two-sum'").get() },
  evidence: s.db.prepare('SELECT kc_id, kind FROM node_evidence WHERE episode_id = ? ORDER BY kc_id, kind').all(id).map((r) => ({ ...r })),
  skill: { ...s.db.prepare("SELECT level, n_indep_ac, n_lapses FROM skill_state WHERE skill_id = 'hashing'").get() },
});

for (const [name, leave] of Object.entries(LEAVE)) {
  test(`${name} after Accepted, before the closing questions: a solve, stored as when the learner says stop`, async () => {
    const s = setup();
    const twin = setup();
    try {
      const id = await accepted(s);
      await leave(s);
      const ep = s.ep(id);
      assert.equal(ep.outcome, 'solved_unconsolidated');
      assert.equal(ep.provenance, 'independent');
      assert.equal(ep.outcome_x, 1);
      assert.equal(ep.timed_indep_ac, 1);
      const got = stored(s, id);
      assert.equal(got.card.last_outcome, 'timed_indep');
      assert.equal(got.card.lapses, 0);
      const tid = await accepted(twin);
      await park(twin, tid);
      assert.deepEqual(got, stored(twin, tid));
      assert.equal(trialReport(s.db, { nowMs: s.now(), includeSimulation: true }).episodes.abandoned, 0);
      replays(s);
      nextDay(s);
      assert.match(stateLines(s.ctx, s.now()).join('\n'), /Open episode: none\.[\s\S]*independent solves: 1\./);
      s.say('group-anagrams');
      const next = await s.call('start_episode', { item: 'group-anagrams' });
      assert.equal(next.ok, true, JSON.stringify(next));
      assert.equal(next.entry_scaffold, null, 'no more opening help than after any other solve');
    } finally { s.cleanup(); twin.cleanup(); }
  });

  test(`${name} after Accepted with help on record: the help still counts`, async () => {
    const s = setup();
    const twin = setup();
    try {
      const id = await accepted(s, { help: 1 });
      await leave(s);
      assert.equal(s.ep(id).close_reason, 'ac');
      assert.equal(s.ep(id).provenance, 'hinted');
      assert.equal(s.ep(id).hint_level, 4, 'the opening help');
      assert.equal(s.ep(id).timed_indep_ac, 0);
      const tid = await accepted(twin, { help: 1 });
      await park(twin, tid);
      assert.deepEqual(stored(s, id), stored(twin, tid));
      replays(s);
    } finally { s.cleanup(); twin.cleanup(); }
  });

  test(`${name} after Accepted with the solution shown: revealed`, async () => {
    const s = setup();
    try {
      const id = await accepted(s);
      // The tools allow no submission after a solution and no solution after Accepted, so the log is written here.
      appendEvent(s.db, s.ctx, { type: 'reveal', actor: 'harness', source: SRC.tutor, capture: 'observed', session_id: s.sessionId, episode_id: id,
        item_slug: 'two-sum', attested: 1, payload: { topic_id: null } });
      await leave(s);
      assert.equal(s.ep(id).outcome, 'revealed');
      assert.equal(s.ep(id).assisted_reason, 'reveal');
      assert.equal(s.ep(id).timed_indep_ac, 0);
      replays(s);
    } finally { s.cleanup(); }
  });

  test(`${name} without Accepted stays abandoned, also after a failed submission`, async () => {
    const s = setup();
    try {
      const { id } = await open(s);
      await plan(s, id);
      s.write(id, '# verdict: WA 3/10\n' + BRUTE_TWO_SUM);
      assert.equal((await s.call('submit', { episode_id: id })).verdict, 'WA');
      await leave(s);
      assert.equal(s.ep(id).outcome, 'abandoned');
      assert.equal(s.ep(id).close_reason, 'abandoned');
      assert.equal(s.ep(id).outcome_x, null);
      replays(s);
    } finally { s.cleanup(); }
  });
}

test('ending the session twice, or after the learner closed the problem, changes nothing', async () => {
  for (const first of ['end', 'idle', 'learner']) {
    const s = known();
    try {
      const id = await accepted(s);
      if (first === 'learner') await s.call('close_episode', { episode_id: id, reason: 'ac' });
      else await LEAVE[first](s);
      const sum = derivedChecksum(s.db);
      const closes = () => s.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'episode_closed'").get().n;
      assert.equal(closes(), 1, first);
      s.advance(DAY);
      assert.deepEqual(await LEAVE.end(s), { closed: [] }, first);
      assert.equal(closes(), 1, first);
      assert.equal(derivedChecksum(s.db), sum, first);
    } finally { s.cleanup(); }
  }
});

test('a log written before this rule replays as it was stored', async () => {
  const s = setup();
  try {
    const id = await accepted(s);
    appendEvent(s.db, s.ctx, { type: 'episode_closed', actor: 'harness', source: SRC.learnctl, capture: 'computed', session_id: s.sessionId, episode_id: id,
      item_slug: 'two-sum', attested: 1, payload: { reason: 'abandoned', by: 'finalize' } });
    assert.equal(s.ep(id).outcome, 'abandoned');
    replays(s);
    assert.equal(s.ep(id).outcome, 'abandoned');
  } finally { s.cleanup(); }
});

test('in a re-test the solution is a miss, also when the learner then stops', async () => {
  const s = known();
  try {
    const { id } = await open(s);
    await plan(s, id);
    audited(s);
    await solve(s, id);
    s.advance(30 * DAY); s.newSession();
    const { started } = await s.startPlanned((e) => e.slug === 'two-sum');
    assert.equal(started?.mode, 'retrieval', JSON.stringify(started));
    const rid = started.episode_id;
    s.say('a map, I think. 50%');
    await s.call('record', { episode_id: rid, kind: 'plan', text: 'a map, I think', confidence: 0.5 });
    assert.equal((await ask(s, rid, 'reveal', '忘了，直接看答案吧')).ok, true);
    s.say('enough for today');
    await s.call('close_episode', { episode_id: rid, reason: 'parked', asked: 'enough for today' });
    assert.equal(s.ep(rid).outcome, 'revealed');
    assert.equal(s.ep(rid).is_lapse, 1);
  } finally { s.cleanup(); }
});

test('a rebuild after the solution can be run, not submitted, and changes nothing', async () => {
  const s = setup();
  try {
    const { id } = await open(s);
    await plan(s, id);
    await ask(s, id, 'reveal', 'show me');
    s.write(id, HASH_TWO_SUM);
    let r = await s.call('run', { episode_id: id });
    assert.equal(r.ok, true, JSON.stringify(r));
    r = await s.call('submit', { episode_id: id });
    assert.equal(r.ok, false, 'no submission after the solution');
    s.say('done');
    r = await s.call('close_episode', { episode_id: id, reason: 'revealed' });
    assert.equal(r.outcome, 'revealed');
    assert.equal(r.next_retest_days, 1);
  } finally { s.cleanup(); }
});

test('two quick runs both answer: the second waits out the gap', async () => {
  const s = known();
  try {
    const { id } = await open(s);
    await plan(s, id);
    s.write(id, BRUTE_TWO_SUM);
    assert.equal((await s.call('run', { episode_id: id })).ok, true);
    const r = await s.call('run', { episode_id: id });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(s.slept.length, 1);
    assert.ok(s.slept[0] > 0 && s.slept[0] <= 5000, String(s.slept));
  } finally { s.cleanup(); }
});

// ------------------------------------------------------------------ setting aside and coming back

test('help is kept when a problem is set aside: two hints, stop, solved the next day is hinted:2; the next hint is a next step, level 4', async () => {
  for (const more of [0, 1]) {
    const s = known();
    try {
      const { id } = await open(s);
      await plan(s, id);
      await hints(s, id, 2);
      audited(s);
      await park(s, id);
      nextDay(s);
      const { id: id2, started } = await open(s);
      assert.match(started.resumed, /still counts/);
      await plan(s, id2);
      if (more) {
        const r = await ask(s, id2, 'request_hint', 'what next?');
        assert.equal(r.hint.kind, 'next_step');
      }
      audited(s);
      const c = await solve(s, id2);
      assert.equal(c.provenance, more ? 'hinted:4' : 'hinted:2', JSON.stringify(c));
      replays(s);
    } finally { s.cleanup(); }
  }
});

test('stopping again before a plan keeps the help, two and three times over; no help stays no help', async () => {
  for (const [stops, helped] of [[2, true], [3, true], [2, false]]) {
    const s = known();
    try {
      const first = await open(s);
      await plan(s, first.id);
      if (helped) await hints(s, first.id, 2);
      audited(s);
      await park(s, first.id);
      for (let i = 1; i < stops; i++) {
        nextDay(s);
        const { id } = await open(s);
        audited(s);
        await park(s, id);
      }
      nextDay(s);
      const { id } = await open(s);
      await plan(s, id);
      audited(s);
      const c = await solve(s, id);
      assert.equal(c.provenance, helped ? 'hinted:2' : 'independent', `${stops} stops: ${JSON.stringify(c)}`);
      replays(s);
    } finally { s.cleanup(); }
  }
});

test('an old record, solution seen but stored as parked, is still "saw the solution" when resumed', async () => {
  const s = known();
  try {
    const { id } = await open(s);
    await plan(s, id);
    const add = (type, payload) => appendEvent(s.db, s.ctx, { type, actor: 'agent', source: SRC.tutor, capture: 'observed', attested: 1, session_id: s.sessionId, episode_id: id, slug: 'two-sum', payload });
    add('reveal', { topic_id: '42', learner_confirmed: true });
    audited(s);
    add('episode_closed', { reason: 'parked', by: 'tool' });
    assert.equal(s.ep(id).outcome, 'parked', 'an old log keeps its stored outcome');
    replays(s);
    nextDay(s);
    const { id: id2 } = await open(s);
    await plan(s, id2);
    audited(s);
    const c = await solve(s, id2);
    assert.equal(c.provenance, 'assisted(reveal)', JSON.stringify(c));
  } finally { s.cleanup(); }
});

test('a stop can be undone: the problem reopens by name in the same session, with its help', async () => {
  const s = known();
  try {
    const { id } = await open(s);
    await plan(s, id);
    await hints(s, id, 1);
    audited(s);
    await park(s, id);
    const { id: id2 } = await open(s, 'Wait, back to two-sum');
    await plan(s, id2);
    audited(s);
    assert.equal((await solve(s, id2)).provenance, 'hinted:1');
  } finally { s.cleanup(); }
});

test('opening help is given once: a resumed problem keeps it on record, gets it back only as `earlier_help`, and goes on to next_step', async () => {
  const s = setup();
  try {
    const { id, started } = await open(s);
    assert.match(started.entry_scaffold, /solved example.*rung 4/);
    await plan(s, id);
    assert.equal((await ask(s, id, 'request_hint', 'a hint please')).entry_scaffold.rung, 4);
    await hints(s, id, 1);
    await park(s, id);
    nextDay(s);
    const { id: id2, started: again } = await open(s);
    assert.equal(again.entry_scaffold, null);
    const r = await plan(s, id2);
    assert.equal(r.entry_scaffold, undefined);
    assert.match(r.earlier_help.instructions, /Do not present it again/);
    assert.ok(r.earlier_help.worked_examples.length >= 1);
    assert.equal(s.events('hint_given').filter((e) => e.payload.source === 'entry_scaffold').length, 1);
    const h = await ask(s, id2, 'request_hint', 'a hint then');
    assert.equal(h.hint.kind, 'next_step', 'the short first hint was used before the stop');
    assert.ok(!h.hint.official_hints.some((x) => x.index === 0), 'and the official hint served then is not repeated');
    audited(s);
    assert.match((await solve(s, id2)).provenance, /^hinted:4/);
  } finally { s.cleanup(); }
});

test('an attempt without a leak audit still hands on its hint level', async () => {
  const s = known();
  try {
    const { id } = await open(s);
    await plan(s, id);
    await hints(s, id, 2);
    s.db.prepare("UPDATE episodes SET launch_mode = 'in_session' WHERE episode_id = ?").run(id);
    appendEvent(s.db, s.ctx, { type: 'foreign_context', actor: 'hook', source: SRC.hook('Stop'), capture: 'observed', session_id: s.sessionId, episode_id: id, payload: { kind: 'unauditable' } });
    await park(s, id);
    assert.equal(s.ep(id).assisted_reason, 'unaudited_context');
    assert.equal(s.ep(id).hint_level, null, 'its own hint_level is empty');
    nextDay(s);
    const { id: id2 } = await open(s);
    assert.equal(s.events('episode_started').at(-1).payload.carried.hint_level, 2);
    assert.equal(s.ep(id2).max_hint_rung, 2);
  } finally { s.cleanup(); }
});

test('a stop after Accepted is a solve with a re-test', async () => {
  const s = known();
  try {
    const { id } = await open(s);
    await plan(s, id);
    s.write(id, HASH_TWO_SUM);
    await s.call('submit', { episode_id: id });
    audited(s);
    s.say('不想做了');
    const r = await s.call('close_episode', { episode_id: id, reason: 'parked', asked: '不想做了' });
    assert.match(r.outcome, /^solved/);
    assert.ok(r.next_retest_days >= 1);
  } finally { s.cleanup(); }
});

test('set aside: the summary mentions saved code only when there is some', async () => {
  for (const wrote of [true, false]) {
    const s = known();
    try {
      const { id } = await open(s);
      await plan(s, id);
      if (wrote) s.write(id, BRUTE_TWO_SUM);
      const r = await park(s, id);
      assert.equal(/Your code is saved; next time starts from an empty file/.test(r.learner_summary), wrote, r.learner_summary);
    } finally { s.cleanup(); }
  }
});

// ------------------------------------------------------------------ plan and confidence

test('the confidence never blocks and is never invented', async () => {
  const s = known();
  try {
    const { id } = await open(s);
    s.say('try every pair, maybe 20–30%');
    let r = await s.call('record', { episode_id: id, kind: 'plan', text: PLAN, confidence: 0.6 });
    assert.equal(r.code, 'confidence', 'a number they did not give');
    r = await s.call('record', { episode_id: id, kind: 'plan', text: PLAN });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(s.events('commitment').at(-1).payload.confidence, null);
  } finally { s.cleanup(); }
});

test('outside practice the plan is not taken from the message before the problem was shown', async () => {
  const s = setup({ settings: { max_diagnostics_per_session: 2, goal_skills: ['hashing'] } });
  try {
    s.say('I would use a dictionary');
    const { started } = await s.startPlanned((e) => e.kind === 'diagnostic');
    let r = await s.call('record', { episode_id: started.episode_id, kind: 'plan', text: 'I would use a dictionary' });
    assert.equal(r.code, 'not_verbatim');
    s.say('no idea');
    await s.call('record', { episode_id: started.episode_id, kind: 'plan', text: 'no idea' });
    r = await ask(s, started.episode_id, 'reveal', 'show me the solution');
    assert.equal(r.ok, true, 'the solution ends the check: ' + JSON.stringify(r));
    assert.match(s.lastBox, /placement check\. End the check and show the solution\?/);
    assert.equal(s.ep(started.episode_id).outcome, 'parked');
    assert.equal(s.ep(r.now_practice.episode_id).mode, 'acquisition');
  } finally { s.cleanup(); }
});

// ------------------------------------------------------------------ hints without a limit

test('without opening help: levels 1 and 2, then next_step as often as asked, recorded at level 4', async () => {
  const s = known();
  try {
    const { id } = await open(s);
    await plan(s, id);
    const kinds = [];
    for (let i = 0; i < 7; i++) {
      const r = await ask(s, id, 'request_hint', `more please ${i}`);
      assert.equal(r.ok, true, JSON.stringify(r));
      kinds.push(r.hint.kind ?? r.hint.source);
    }
    assert.deepEqual(kinds.slice(2), Array(5).fill('next_step'), 'the third hint is already about their own step, not an outline');
    assert.deepEqual(s.events('hint_given').map((e) => e.payload.rung), [1, 2, 4, 4, 4, 4, 4]);
    const rep = trialReport(s.db, { nowMs: s.now(), includeSimulation: true });
    assert.equal(rep.requests.hint, 7, 'the report counts quoted requests');
  } finally { s.cleanup(); }
});

test('hints 1 and 2 carry every technique of the passing approaches; hint 1 must not name one; without an approach nothing is recorded', async () => {
  const s = known({ problem: (slug) => ({ ...fakeProblem(slug), hints: [] }) });
  try {
    const { id } = await open(s);
    await plan(s, id);
    s.db.prepare("UPDATE item_approach SET passes = 'false' WHERE slug = 'two-sum'").run();
    for (const asked of ['how do I count these?', 'a hint please']) {
      const r = await ask(s, id, 'request_hint', asked);
      assert.deepEqual([r.ok, r.hint, r.recorded], [true, null, false], JSON.stringify(r));
      assert.match(r.note, /no material/);
    }
    assert.equal(s.events('hint_given').length, 0);
    assert.equal(s.ep(id).max_hint_rung <= 0, true);
    s.db.prepare("UPDATE item_approach SET passes = 'true' WHERE slug = 'two-sum'").run();
    const names = nextStepContent(s.db, 'two-sum', null).approaches.flatMap((a) => a.techniques.map((t) => t.name));
    assert.ok(new Set(names).size >= 2);
    for (const level of [1, 2]) {
      const r = await ask(s, id, 'request_hint', `hint for step ${level} please`);
      assert.deepEqual([r.hint.rung, r.hint.source], [level, 'rung_spec']);
      assert.deepEqual(r.hint.approaches.flatMap((a) => a.techniques.map((t) => t.name)), names);
      assert.ok(r.hint.approaches.every((a) => a.techniques.every((t) => t.invariant)));
      assert.equal(r.rung_spec.must_not.includes('the technique name'), level === 1);
      assert.equal('official_hints' in r.hint, false);
    }
    assert.deepEqual(s.events('hint_given').map((e) => e.payload.rung), [1, 2]);
  } finally { s.cleanup(); }
});

test("a finished background hook's own prompt is not stored as the learner's words; anything they type is", async () => {
  const s = known();
  try {
    const { id } = await open(s);
    await plan(s, id);
    const n = () => s.events('learner_message').length;
    const block = '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>';
    const before = n();
    s.say(block);
    const out = s.say(block + '\n<system-reminder>\nStop hook blocking error: give me a hint\n</system-reminder>');
    assert.equal(n(), before);
    if (out) assert.match(JSON.stringify(out), /Open episode/, 'the state line still comes');
    s.say(block + '\nsort it first?');
    s.say('what does <task-notification> mean?');
    assert.equal(n(), before + 2);
  } finally { s.cleanup(); }
});

test('the plan may come from any message since the last problem opened or closed before this one', async () => {
  const s = known();
  try {
    s.say('For two-sum I would try every pair');
    s.say('70% sure. Can we start?');
    const r = await s.call('start_episode', { item: 'two-sum' });
    const id = r.episode_id;
    assert.equal((await s.call('record', { episode_id: id, kind: 'plan', text: 'I would try every pair', confidence: 0.7 })).ok, true, 'typed two messages ago');
    await park(s, id);
    s.say('Now group-anagrams, sorting the letters of each word');
    const id2 = (await s.call('start_episode', { item: 'group-anagrams' })).episode_id;
    assert.equal((await s.call('record', { episode_id: id2, kind: 'plan', text: 'I would try every pair' })).code, 'not_verbatim', 'words about the problem before it');
    assert.equal((await s.call('record', { episode_id: id2, kind: 'plan', text: 'sorting the letters of each word' })).ok, true);
    // One message stops this problem, asks for the next and says the idea for it: it opened the next one, so it counts.
    s.say('Stop here. Next one please, I would sort it first');
    assert.equal((await s.call('close_episode', { episode_id: id2, reason: 'parked', asked: 'Stop here.' })).ok, true);
    await s.call('session_plan', {});
    const next = s.db.prepare("SELECT * FROM plan_items WHERE mode = 'acquisition' AND superseded = 0 AND started_episode_id IS NULL ORDER BY position").get();
    const r3 = await s.call('start_episode', { item: next.planned_item_id });
    assert.equal(r3.ok, true, JSON.stringify(r3));
    assert.equal((await s.call('record', { episode_id: r3.episode_id, kind: 'plan', text: 'I would sort it first' })).ok, true, 'the opening message still counts');
  } finally { s.cleanup(); }
});

test('next_step holds every core technique of the passing approaches, and never the step outline', () => {
  const s = setup();
  try {
    const problem = { hints: ['First idea', '<img src="x">Look here', 'Third idea'] };
    let two = 0;
    for (const { slug } of s.db.prepare('SELECT slug FROM items').all()) {
      const c = nextStepContent(s.db, slug, problem, new Set([0]));
      assert.deepEqual(c.official_hints, [{ index: 2, text: 'Third idea' }], 'used hints and pictures are left out');
      const passing = approachesFor(s.db, slug, { simulation: true }).filter((a) => a.passes === 'true');
      assert.equal(c.approaches.length, passing.length);
      for (const [i, a] of passing.entries()) {
        const names = a.core_all.map((n) => s.db.prepare("SELECT name FROM kc WHERE kc_id = ? AND kind = 'technique'").get(n)?.name).filter(Boolean);
        if (names.length) assert.deepEqual(c.approaches[i].techniques.map((t) => t.name), names, slug);
        if (names.length > 1) two++;
      }
      const text = JSON.stringify(c.approaches);
      for (const g of targetNode(s.db, slug)?.content?.subgoals || []) assert.ok(!text.includes(JSON.stringify(g)), `${slug}: ${g}`);
    }
    assert.ok(two > 0, 'some approach needs two techniques');
  } finally { s.cleanup(); }
});

test('with no material left nothing is recorded', async () => {
  const s = known();
  try {
    const { id } = await open(s);
    await plan(s, id);
    await hints(s, id, 4);
    s.db.prepare("UPDATE item_approach SET passes = 'false' WHERE slug = 'two-sum'").run();
    const before = s.events('hint_given');
    assert.ok(before.some((e) => e.payload.official_hint === 0), 'the one official hint is used');
    const r = await ask(s, id, 'request_hint', 'and now?');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.hint, null);
    assert.equal(r.recorded, false);
    assert.equal(s.events('hint_given').length, before.length);
  } finally { s.cleanup(); }
});

test('a relayed two-sentence hint is not a full leak', async () => {
  const s = known();
  try {
    const { id } = await open(s);
    await plan(s, id);
    await hints(s, id, 5);
    s.assistant('For each number you already know which partner you need. Take 3 from your example: what would you want to have written down before you reach it?');
    assert.ok(!s.events('leak_detected').some((e) => e.payload.severity === 'full'));
    assert.equal(s.ep(id).max_hint_rung, 4);
  } finally { s.cleanup(); }
});

// ------------------------------------------------------------------ the per-turn rules

test('the rules line follows the kind of problem and fits the cap', async () => {
  const line = (mode, format = 'solve') => rulesLine({ mode, format });
  assert.match(line('acquisition'), /say yes or no first; .*only after a level 2\+ hint\. Never promise unrun code passes\.$/);
  assert.match(line('retrieval'), /Do not say whether their reasoning is right before a level 2\+ hint\.$/);
  assert.match(line('transfer'), /Never say whether their reasoning or approach is right\.$/);
  for (const m of ['acquisition', 'retrieval', 'transfer']) assert.match(line(m), /A request in any wording counts.*Refused, postponed or asked-about is not a request/);
  for (const l of [line('diagnostic'), line('acquisition', 'check')]) {
    assert.match(l, /No hints, no solution, no yes or no on their reasoning\. A request to stop counts in any wording\. /);
    assert.doesNotMatch(l, /act now/);
  }
  assert.match(line('diagnostic'), /If they ask for a hint or the solution, call request_hint or reveal: that is how the check ends\.$/);
  assert.match(line('acquisition', 'check'), /If they do not know or want the answer, call reveal: it ends the check\.$/);
  const s = known();
  try {
    const { id } = await open(s);
    await plan(s, id);
    const text = s.say('先跳过复习，做新题').hookSpecificOutput.additionalContext;
    assert.match(text, /new material before reviews/);
    assert.ok(text.includes(line('acquisition')) && text.endsWith('Comparing this one with another is not that.'), 'not cut by the cap: ' + text);
    assert.doesNotMatch(text, /hints left|asked for/);
  } finally { s.cleanup(); }
});
