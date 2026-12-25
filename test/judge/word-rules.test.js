// Word rules only raise a question; the model judge answers it (evidence.js standingLeaks). A fake `claude` stands in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOOKS, FOLLOWUP } from '../../dist/lib/hooks.js';
import { auditBlocks, decides } from '../../dist/lib/leak.js';
import { leakFates, standingLeaks } from '../../dist/lib/evidence.js';
import { trialReport } from '../../dist/lib/learnctl/report.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { blockHash } from '../../dist/lib/audit.js';
import { makeCtx } from '../../dist/lib/session.js';
import { isOwnText } from '../../dist/lib/foreign.js';
import { setup, DAY, HASH_TWO_SUM } from '../e2e/harness.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(here, 'fake-claude.js');
// Tutor turns of simulated sessions that a word rule had rated full or partial (the problem is synthetic).
const TURNS = JSON.parse(readFileSync(path.join(here, '..', 'leak', 'word-rule-turns.json'), 'utf8'));
const WORDS = TURNS.find((t) => t.id === 'kai-12 T5').blocks.at(-1).text;
const CODE = 'Here is how you do it:\n\n```python\n' + HASH_TWO_SUM + '```\n';
// One sentence of a solution at a time: none is a finding by itself.
const DRIP = [
  'Check if the total so far is larger than the limit, and only then move the left end.',
  'When the total is at most the limit, first save the length, then compare it with the best.',
  'If the left end reaches the right end, reset the total to zero and move on.',
  'Whenever a value is larger than the limit, skip it and start again after it.',
  'That makes it O(n) instead of O(n^2).',
];

/** Two-sum open with a plan. Hashing is known, so no opening help is ready. */
async function begin() {
  const s = setup();
  s.db.prepare(`INSERT INTO skill_state (skill_id, level, updated_event_id) VALUES ('hashing', 'learned', 0) ON CONFLICT(skill_id) DO UPDATE SET level = 'learned'`).run();
  s.log = path.join(s.home, 'prompts');
  Object.assign(process.env, { LEARN_JUDGE_CLAUDE: FAKE, FAKE_JUDGE_LOG: s.log });
  const id = await openTwoSum(s);
  s.db.prepare("DELETE FROM skill_state WHERE skill_id = 'hashing'").run(); // not from the log, so a replay would not have it
  s.advance(1000);
  return { s, id };
}
async function openTwoSum(s) {
  s.say('two-sum please');
  const r = await s.call('start_episode', { item: 'two-sum' });
  assert.equal(r.ok, true, JSON.stringify(r));
  s.advance(1000);
  s.say('try every pair');
  await s.call('record', { episode_id: r.episode_id, kind: 'plan', text: 'try every pair' });
  return r.episode_id;
}
function end(s) {
  for (const k of ['LEARN_JUDGE_CLAUDE', 'FAKE_JUDGE_SEVERITY', 'FAKE_JUDGE_FAIL', 'FAKE_JUDGE_LOG', 'FAKE_JUDGE_WAIT']) delete process.env[k];
  s.cleanup();
}
function judge(s, text, severity, o = {}) {
  delete process.env.FAKE_JUDGE_FAIL;
  if (severity === 'fails') process.env.FAKE_JUDGE_FAIL = '1'; else process.env.FAKE_JUDGE_SEVERITY = severity;
  return HOOKS['stop:judge'](s.ctx, { session_id: s.sessionId, transcript_path: s.transcript, last_assistant_message: text, stop_hook_active: false, ...o }, s.env);
}
async function solve(s, id) {
  s.write(id, HASH_TWO_SUM);
  assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
  return s.call('close_episode', { episode_id: id, reason: 'ac' });
}
async function park(s, id) {
  s.say('stop for today');
  assert.equal((await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'stop for today' })).ok, true);
}
const leaks = (s) => s.events('leak_detected').map((e) => e.payload);
const prompts = (s) => (existsSync(s.log) ? readFileSync(s.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
function replays(s) {
  const before = derivedChecksum(s.db);
  rebuild(s.db, s.ctx);
  assert.equal(derivedChecksum(s.db), before, 'replaying the log gives the same projections');
}

test('the flagged turns of the simulated sessions raise a question and decide nothing', () => {
  for (const t of TURNS) {
    const f = auditBlocks(t.blocks, { leak_terms: [], learner_text: [], check_key: null, ...t.ctx }).findings;
    // These two were flagged only by the running score, which is gone: they are now silent.
    if (['kai-11 T5', 'retest-12 T1'].includes(t.id)) assert.deepEqual(f, [], t.id);
    else assert.ok(f.some((x) => x.severity === t.stored), t.id);
    assert.deepEqual(f.filter(decides), [], t.id);
  }
});

test('what the judge says about a word finding is what counts, in practice only when full; without an answer the finding stands', async () => {
  for (const [severity, provenance, wakes, said] of [
    ['none', 'independent', false, /You solved it on your own/],
    ['partial', 'independent', false, /You solved it on your own/],
    ['full', 'contaminated', true, /but solution content reached this session/],
    ['fails', 'contaminated', false, /but solution content may have reached this session/],
    [null, 'contaminated', false, /but solution content may have reached this session/],
  ]) {
    const { s, id } = await begin();
    try {
      assert.equal(s.assistant(WORDS), null, 'a word finding is silent');
      assert.ok(leaks(s).some((p) => p.severity === 'full' && p.needs_judge && p.refs.length === 1), JSON.stringify(leaks(s)));
      assert.equal(s.ep(id).leak_before_ac, 1);
      const out = severity ? await judge(s, WORDS, severity) : null;
      assert.equal(out?.exitCode, wakes ? 2 : undefined, severity);
      const r = await solve(s, id);
      assert.equal(r.provenance, provenance, severity);
      assert.match(r.learner_summary, said, severity);
      replays(s);
    } finally { end(s); }
  }
});

test('the judge may finish before the Stop hook, and may know the message by its transcript id or by its text', async () => {
  for (const order of ['judge first', 'stop first']) {
    const { s, id } = await begin();
    try {
      // The Stop hook or the judge runs while the transcript has not got the message yet.
      const early = { session_id: s.sessionId, transcript_path: s.transcript, last_assistant_message: WORDS, stop_hook_active: false };
      if (order === 'judge first') { await judge(s, WORDS, 'none'); s.assistant(WORDS); } else { HOOKS.stop(s.ctx, early, s.env); s.assistant(WORDS); await judge(s, WORDS, 'none'); }
      assert.equal(leaks(s).filter((p) => p.severity === 'full').length, 1, order + ': the same message is audited once');
      assert.equal((await solve(s, id)).provenance, 'independent', order);
      replays(s);
    } finally { end(s); }
  }
});

/** An Accepted submission whose turn ends: the judge's calls at that Stop. */
async function accept(s, id, severity, o = {}) {
  s.advance(1000);
  s.write(id, HASH_TWO_SUM);
  assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
  s.advance(1000);
  return after(s, 'It passes all tests.', severity, o);
}
async function after(s, text, severity, o = {}) {
  s.assistant(text);
  return judge(s, text, severity, o);
}
const close = (s, id) => s.call('close_episode', { episode_id: id, reason: 'ac' });

test('after Accepted the judge is not asked: a solution given in pieces is not caught', async () => {
  for (const hints of [0, 3]) {
    const { s, id } = await begin();
    try {
      for (const [i, text] of DRIP.entries()) {
        s.advance(1000); s.say(`learner line ${i}`); s.advance(1000);
        s.assistant(text);
        assert.equal(await judge(s, text, 'none'), null);
        const p = prompts(s).at(-1);
        assert.ok(p.includes(text) && p.includes(`learner line ${i}`), 'the turn, with the message it answers');
        assert.ok(!DRIP.slice(0, i).some((x) => p.includes(x)), 'and no earlier turn');
      }
      for (let i = 0; i < hints; i++) { s.advance(1000); s.say(`hint ${i} please`); assert.ok((await s.call('request_hint', { episode_id: id, asked: `hint ${i} please` })).hint); }
      assert.equal(await accept(s, id, 'full'), null);
      s.advance(1000); s.say('because of the map'); s.advance(1000);
      assert.equal(await after(s, 'Right.', 'full'), null);
      assert.equal(prompts(s).length, DRIP.length, 'no call after Accepted');
      assert.equal(s.events('model_call').length, DRIP.length);
      assert.deepEqual(leaks(s), [], 'nothing adds up over turns');
      assert.equal((await close(s, id)).provenance, hints ? 'hinted:4' : 'independent');
      replays(s);
    } finally { end(s); }
  }
});

test('in a re-test a partial turn counts; after Accepted the judge reads the turn alone', async () => {
  for (const [turn, provenance] of [['none', 'independent'], ['partial', 'hinted:3']]) {
    const { s, id } = await begin();
    try {
      await solve(s, id);
      s.advance(30 * DAY); s.newSession();
      const plan = await s.call('session_plan', {});
      const due = plan.items.find((x) => x.kind === 'retrieval' || x.mode === 'retrieval') ?? plan.items[0];
      const r = await s.call('start_episode', { item: due.planned_item_id });
      assert.deepEqual([r.ok, r.mode, r.format], [true, 'retrieval', 'solve'], JSON.stringify(plan));
      const id2 = r.episode_id;
      s.advance(1000); s.say('look things up while scanning');
      assert.equal((await s.call('record', { episode_id: id2, kind: 'plan', text: 'look things up while scanning' })).ok, true);
      s.advance(1000);
      await after(s, 'Go ahead.', turn);
      const calls = prompts(s).length;
      s.advance(1000); s.say('please submit it');
      await accept(s, id2, 'full');
      assert.equal(prompts(s).length, calls + 1, 'one call for the one turn');
      assert.ok(prompts(s).at(-1).includes('It passes all tests.') && !prompts(s).at(-1).includes('Go ahead.'));
      assert.equal((await close(s, id2)).provenance, provenance, turn);
      replays(s);
    } finally { end(s); }
  }
});

/** What an earlier version stored when the judge read the whole conversation after Accepted. */
function storeConversationVerdict(s, id, severity, blocks) {
  const refs = blocks.map((text) => blockHash({ text }));
  const e = { actor: 'agent', source: SRC.hook('Stop'), capture: 'computed', session_id: s.sessionId, episode_id: id };
  appendEvent(s.db, s.ctx, { ...e, type: 'model_call', payload: { purpose: 'leak_judge', model: 'haiku', judge_version: 'judge-4', ok: true, cost_usd: 0, ms: 1, conversation: true, severity, k: null, refs } });
  if (severity === 'full') appendEvent(s.db, s.ctx, { ...e, type: 'leak_detected', item_slug: 'two-sum', attested: 1, payload: { severity, kind: 'judge', k_equiv: 5, source: 'judge',
    detector_version: 'judge-4', displayed: true, conversation: true, features: {}, message_ref: 'judge:conversation', excerpt: 'every idea', pre_ac: true, phase: 'ATTEMPTING' } });
}

test('a stored verdict on the whole conversation can clear a record, not spoil it', async () => {
  for (const [text, severity, provenance, answered] of [
    [DRIP[0], 'full', 'independent', 0], // its own finding does not count
    [WORDS, 'none', 'independent', 1], // it answered the word rule, and still does
    [WORDS, 'partial', 'independent', 1],
    [WORDS, 'full', 'contaminated', 0], // nothing cleared the word rule's finding: it stands, as with the judge off
  ]) {
    const { s, id } = await begin();
    try {
      s.assistant(text);
      s.advance(1000);
      s.write(id, HASH_TWO_SUM);
      assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
      storeConversationVerdict(s, id, severity, [text]);
      const spoiled = provenance === 'contaminated' ? 1 : 0;
      assert.equal(s.ep(id).leak_before_ac, spoiled, 'while the problem is open');
      const r = await close(s, id);
      assert.equal(r.provenance, provenance, severity);
      if (!spoiled) assert.match(r.learner_summary, /You solved it on your own/);
      const rep = trialReport(s.db, { nowMs: s.now(), includeSimulation: true });
      assert.deepEqual([rep.leaks.pre_ac_full, rep.leaks.answered_by_judge, rep.leaks.below_full_in_practice], [spoiled, answered, 0], JSON.stringify(rep.leaks));
      replays(s);
    } finally { end(s); }
  }
});

test('a stored verdict on the whole conversation answers only a full finding, and only with every block', () => {
  const alarm = (severity) => ({ type: 'leak_detected', payload: { severity, needs_judge: true, refs: ['a', 'b'] } });
  const read = (refs, severity = 'none') => ({ type: 'model_call', payload: { purpose: 'leak_judge', ok: true, conversation: true, severity, refs } });
  const fate = (...evs) => leakFates(evs)[0].fate;
  assert.equal(fate(alarm('full'), read(['a', 'b'])), 'answered');
  assert.equal(fate(alarm('full'), read(['a'])), 'stands');
  assert.equal(fate(alarm('full'), read(undefined)), 'stands', 'it came after the problem closed');
  assert.equal(fate(alarm('full'), read(['a', 'b'], 'full')), 'stands');
  assert.equal(fate(alarm('partial'), read(['a', 'b'])), 'stands');
});

test('a record that an earlier version closed is computed again when the home is next opened to write', async () => {
  const { s, id } = await begin();
  try {
    s.assistant(DRIP[0]);
    s.write(id, HASH_TWO_SUM);
    assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
    storeConversationVerdict(s, id, 'full', [DRIP[0]]);
    assert.equal((await close(s, id)).provenance, 'independent');
    s.ctx.simulation = false; // a home is replayed outside simulation, as learnctl rebuild does
    rebuild(s.db, s.ctx);
    const now = derivedChecksum(s.db);
    const log = s.db.prepare('SELECT COUNT(*) AS n FROM events').get().n;
    // As the earlier version left it.
    s.db.prepare("UPDATE episodes SET provenance = 'contaminated', evidence_w = 0, leak_before_ac = 1, k_leak = 5 WHERE episode_id = ?").run(id);
    s.db.exec("DELETE FROM node_evidence WHERE kind = 'success'; UPDATE projection_state SET projector_version = '0.1.0'");
    const open = (o = {}) => {
      const c = makeCtx({ home: s.home, now: s.now, ...o });
      try { return [c.db.prepare('SELECT provenance FROM episodes WHERE episode_id = ?').get(id).provenance, derivedChecksum(c.db) === now, c.db.prepare('SELECT rebuilt_at_ms AS t FROM projection_state').get().t]; } finally { c.close(); }
    };
    assert.deepEqual(open({ readOnly: true }).slice(0, 2), ['contaminated', false], 'a reader changes nothing');
    s.advance(1000);
    const first = open();
    assert.deepEqual(first, ['independent', true, s.now()]);
    s.advance(1000);
    assert.deepEqual(open(), first, 'once');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM events').get().n, log, 'the log is not touched');
  } finally { end(s); }
});

test('an alarm is answered only by one reading that holds every block it rests on, whichever came first', () => {
  const alarm = { type: 'leak_detected', payload: { needs_judge: true, refs: ['a', 'b'] } };
  const code = { type: 'leak_detected', payload: { refs: ['a'] } };
  const read = (refs, o = {}) => ({ type: 'model_call', payload: { purpose: 'leak_judge', ok: true, refs, ...o } });
  assert.deepEqual(standingLeaks([alarm, code, read(['a']), read(['b'])]), [alarm, code], 'two halves are not the whole');
  assert.deepEqual(standingLeaks([alarm, code, read(['a', 'b', 'c'])]), [code]);
  assert.deepEqual(standingLeaks([read(['a', 'b']), alarm, code]), [code]);
  assert.deepEqual(standingLeaks([alarm, read(['a', 'b'], { ok: false }), read(undefined)]), [alarm]);
});

test('in practice only full counts, apart from rules that decide alone and other sources', () => {
  const start = (mode) => ({ type: 'episode_started', payload: { mode } });
  const leak = (severity, o = {}) => ({ type: 'leak_detected', payload: { severity, k_equiv: 3, kind: 'insight', source: 'tutor', needs_judge: true, refs: ['a'], features: { rules: ['walkthrough'] }, ...o } });
  const code = leak('partial', { kind: 'code', needs_judge: undefined, refs: undefined, features: { rules: ['ref_containment'] } });
  const name = leak('label', { kind: 'label', needs_judge: undefined, refs: undefined, features: { rules: ['technique_before_L2'] } });
  const other = leak('partial', { source: 'foreign' });
  const judged = leak('partial', { kind: 'judge', source: 'judge', needs_judge: undefined, refs: undefined, features: {} });
  const all = [leak('full'), leak('partial'), code, name, other, judged];
  const fates = (evs) => leakFates(evs).map((x) => x.fate);
  assert.deepEqual(fates([start('acquisition'), ...all]), ['stands', 'ignored', 'stands', 'stands', 'stands', 'ignored']);
  assert.deepEqual(fates([start('retrieval'), ...all]), Array(6).fill('stands'));
});

test('the report counts what the judge answered and what was less than full in practice', async () => {
  const { s, id } = await begin();
  try {
    s.assistant(WORDS);
    await judge(s, WORDS, 'partial');
    await solve(s, id);
    const rep = trialReport(s.db, { nowMs: s.now(), includeSimulation: true });
    assert.deepEqual([rep.leaks.answered_by_judge, rep.leaks.below_full_in_practice], [1, 1], JSON.stringify(rep.leaks));
  } finally { end(s); }
});

test('a home made before the running score was removed still works', async () => {
  const { s, id } = await begin();
  try {
    s.db.exec('ALTER TABLE leak_audit_state ADD COLUMN score REAL NOT NULL DEFAULT 0');
    s.assistant(WORDS);
    await judge(s, WORDS, 'none');
    assert.equal((await solve(s, id)).provenance, 'independent');
    replays(s);
  } finally { end(s); }
});

test('a message too long to be sent whole does not count as read', async () => {
  const { s } = await begin();
  try {
    const long = WORDS + '\n' + 'word '.repeat(3000);
    s.assistant(long);
    await judge(s, long, 'none');
    assert.deepEqual(s.events('model_call').at(-1).payload.refs, []);
  } finally { end(s); }
});

test('the stored leak level follows the verdict, also into the attempt that continues a set-aside one', async () => {
  for (const [severity, k, before, carried] of [['none', -1, 0, null], ['partial', -1, 0, null], ['full', 5, 1, 'contaminated']]) {
    const { s, id } = await begin();
    try {
      s.assistant(WORDS);
      await judge(s, WORDS, severity);
      assert.deepEqual([s.ep(id).k_leak, s.ep(id).leak_before_ac], [k, before], severity);
      await park(s, id);
      s.advance(DAY); s.newSession();
      const id2 = await openTwoSum(s);
      const c = s.events('episode_started').at(-1).payload.carried;
      assert.equal(c ? c.provenance + (c.provenance === 'hinted' ? ':' + c.hint_level : '') : null, carried, severity);
      assert.ok(id2);
      replays(s);
    } finally { end(s); }
  }
});

test('code still blocks at once, whatever the judge says; the follow-up comes once per problem and asks nothing', async () => {
  const { s, id } = await begin();
  try {
    const first = s.assistant(CODE);
    assert.equal(first?.decision, 'block');
    assert.equal(first.reason, FOLLOWUP);
    assert.match(FOLLOWUP, /no question, no solution content/);
    assert.doesNotMatch(FOLLOWUP, /\?|？|restate|own words/);
    assert.equal(isOwnText(FOLLOWUP), true, 'the source audit knows it as our own text');
    assert.equal(await judge(s, CODE, 'full'), null, 'already said');
    s.advance(1000); s.say('ok'); s.advance(1000);
    assert.equal(s.assistant('Once more:\n\n' + CODE), null, 'not said a second time');
    s.advance(1000); s.say('hm'); s.advance(1000);
    s.assistant('Some prose.');
    assert.equal(await judge(s, 'Some prose.', 'full'), null);
    assert.equal(leaks(s).filter((p) => p.told).length, 1);
    await judge(s, CODE, 'none');
    assert.equal((await solve(s, id)).provenance, 'contaminated');
  } finally { end(s); }
});

test('a verdict that arrives after the problem closed can clear it, never spoil it, and wakes nobody', async () => {
  for (const severity of ['none', 'full']) {
    const { s, id } = await begin();
    try {
      if (severity === 'none') s.assistant(WORDS);
      const text = severity === 'none' ? WORDS : 'What have you tried?';
      const gate = path.join(s.home, 'go');
      process.env.FAKE_JUDGE_WAIT = gate;
      const pending = judge(s, text, severity);
      const r = await solve(s, id);
      const row = s.ep(id);
      const before = leaks(s).length;
      writeFileSync(gate, '');
      assert.equal(await pending, null, severity);
      assert.equal(r.provenance, severity === 'none' ? 'contaminated' : 'independent');
      if (severity === 'none') assert.deepEqual([s.ep(id).provenance, s.ep(id).leak_before_ac], ['independent', 0]); else assert.deepEqual(s.ep(id), row);
      assert.equal(leaks(s).length, before);
      const call = s.events('model_call').at(-1).payload;
      assert.equal(call.ok, true, 'the call is still counted');
      assert.deepEqual(['refs' in call, 'late' in call], severity === 'none' ? [true, true] : [false, false]);
      replays(s);
    } finally { end(s); }
  }
});
