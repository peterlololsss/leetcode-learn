// A learner who asks for the solution gets it: after one short question at most, without asking again, whatever order the
// tutor makes its calls in. And the record says what happened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setup, fakeProblem, DAY, MIN, HASH_TWO_SUM, BRUTE_TWO_SUM, BRUTE_LONGEST, WINDOW_LONGEST } from './harness.js';
import { ALL, PRACTICE, historyLearner, row } from './history-learner.js';
import { HOOKS } from '../../dist/lib/hooks.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';
import { closeReason } from '../../dist/lib/evidence.js';
import { isActive } from '../../dist/lib/checks/index.js';
import { trialReport } from '../../dist/lib/learnctl/report.js';
import { PLUGIN_ROOT } from '../../dist/lib/paths.js';

/** What the learner types, in both languages. */
const LANGS = {
  en: {
    opening: 'Number 20, I did it before. Just show me the answer.', request: 'Just show me the answer.', again: 'just show me the answer', thanks: 'OK, thanks.', none: 'no idea',
    name: 'the parentheses one', plan: "I'd count the open and the closed ones", hint: 'just give me a hint', nameAndHint: 'the parentheses one, give me a hint', later: 'Set it aside for tonight', yes: 'yes please',
    both: 'show me the answers to the pair one and the parentheses one', three: 'the pair one, the parentheses one and the anagram one: show me the answers',
    vague: 'show me the answer to that bracket one', which: 'the one with the stack', unknown: "I don't know", wantAnswer: 'tell me the answer',
  },
  zh: {
    opening: '第20题我以前做过，直接给我看答案。', request: '第20题我以前做过，直接给我看答案。', again: '直接给我看答案。', thanks: '好的，谢谢。', none: '没什么想法',
    name: '括号那道', plan: '我想数左括号和右括号', hint: '直接给我点提示', nameAndHint: '括号那道，给我点提示', later: '今晚先放着', yes: '好的，可以',
    both: '两数之和和有效的括号，都直接给我看答案', three: '两数之和、有效的括号、字母异位词，答案都给我看',
    vague: '把那道括号题的答案给我看', which: '用栈的那个', unknown: '我不知道', wantAnswer: '直接告诉我答案',
  },
};
const SLUG = 'valid-parentheses';

function replays(s) {
  const live = derivedChecksum(s.db);
  rebuild(s.db, s.ctx);
  assert.equal(derivedChecksum(s.db), live, 'live equals replay');
}
/** One test in both languages, each ending with a replay. */
function inBoth(name, fn, o) {
  for (const [lang, t] of Object.entries(LANGS)) {
    test(`${name} (${lang})`, async () => {
      const s = setup(o);
      try { await fn(s, t, lang); replays(s); } finally { s.cleanup(); }
    });
  }
}
function once(name, fn, o) {
  test(name, async () => {
    const s = setup(o);
    try { await fn(s); replays(s); } finally { s.cleanup(); }
  });
}
const ok = (r) => { assert.equal(r.ok, true, `${r.code}: ${r.reason}`); return r; };
const refused = (r, code) => { assert.equal(r.ok, false, JSON.stringify(r)); assert.equal(r.code, code, r.reason); return r; };
/** The learner types `said`, and the tutor opens `slug` with that sentence. */
async function start(s, slug, said) { s.say(said); return ok(await s.call('start_episode', { item: slug, asked: said })); }
const reveal = (s, id, asked) => s.call('reveal', { episode_id: id, asked });
const hint = (s, id, asked) => s.call('request_hint', { episode_id: id, asked });
const plan = (s, id, text, extra = {}) => s.call('record', { episode_id: id, kind: 'plan', text, ...extra });
/** The solution came, after a confirmation, and is stored as shown. */
function shown(s, r) {
  ok(r);
  assert.ok(r.solution?.content, JSON.stringify(r));
  assert.equal(s.lastDecision, 'ask');
  assert.equal(s.ep(r.episode_id).phase, 'REVEALED');
  assert.equal(s.events('reveal').filter((e) => e.episode_id === r.episode_id).length, 1);
}
/** Refused in the hook: no box opened, and the refusal is in the log. */
function noBox(s, r, code) {
  refused(r, code);
  assert.equal(s.lastDecision, 'deny');
  assert.equal(s.events('guard_denied').at(-1).payload.tool, 'reveal');
}
const openNow = (s) => s.db.prepare('SELECT episode_id FROM v_open_episode').all().map((r) => r.episode_id);
/** Hashing is known, so a hashing problem starts without opening help. Not from the log, so take it back before a replay. */
function known(s) { s.db.prepare("INSERT INTO skill_state (skill_id, level, updated_event_id) VALUES ('hashing', 'learned', 0) ON CONFLICT(skill_id) DO UPDATE SET level = 'learned'").run(); }
const unknown = (s) => s.db.prepare("DELETE FROM skill_state WHERE skill_id = 'hashing'").run();
async function pass(s, id, code = HASH_TWO_SUM) { s.write(id, code); assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC'); }
const close = (s, id, reason, asked) => s.call('close_episode', { episode_id: id, reason, ...(asked ? { asked } : {}) });
/** Open a problem of any kind without the planner: only the start event matters here. */
function openAs(s, payload) {
  const id = `ep_${payload.mode}_${s.events('episode_started').length}`;
  appendEvent(s.db, s.ctx, { type: 'episode_started', actor: 'harness', source: SRC.tutor, capture: 'computed', session_id: s.sessionId, episode_id: id, item_slug: payload.slug ?? null, attested: true,
    payload: { format: 'solve', goal: 'solve', e0: 0, unseen_at_start: 1, sanitized: 1, labels_shown: 0, interleaved: 1, time_box_s: 1200, lang: 'python3', simulation: 1, ...payload } });
  return id;
}

// ------------------------------------------------------------------ every order of the calls

inBoth('asked, the question, "just show me": recorded as a plan with `asked`, then shown (session 12)', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.opening);
  s.assistant('What would you try first? One line is enough.'); // the tutor asked without a call
  s.say(t.again);
  ok(await plan(s, id, t.again, { asked: t.again }));
  shown(s, await reveal(s, id, t.again));
});

inBoth('the same without `record` (session 04)', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.opening);
  s.say(t.none);
  shown(s, await reveal(s, id, t.request));
  const [c] = s.events('commitment');
  assert.deepEqual([c.payload.by, c.payload.asked], ['request', t.request], 'the request stands in the plan\'s place');
});

inBoth('the same with `record` but without `asked`', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.opening);
  s.say(t.again);
  ok(await plan(s, id, t.again));
  shown(s, await reveal(s, id, t.again));
});

inBoth('a plan recorded with the first request, from any message since the problem opened', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.opening);
  for (const x of ['hm', 'one moment', t.none]) s.say(x);
  ok(await plan(s, id, t.none, { asked: t.request }));
  shown(s, await reveal(s, id, t.request));
});

for (const what of ['thanks', 'none']) {
  inBoth(`any reply settles the question: "${LANGS.en[what]}"`, async (s, t) => {
    const { episode_id: id } = await start(s, SLUG, t.opening);
    s.say(t[what]);
    shown(s, await reveal(s, id, t.request));
  });
}
for (const reply of ['👍', '？？？', 'for x in nums: pass']) {
  inBoth(`a reply without words, or only code: ${reply}`, async (s, t) => {
    const { episode_id: id } = await start(s, SLUG, t.opening);
    s.say(reply);
    shown(s, await reveal(s, id, t.request));
  });
}
once('the reply itself can be quoted, also when it is an emoji', async (s) => {
  const { episode_id: id } = await start(s, SLUG, LANGS.zh.opening);
  s.say('👍');
  shown(s, await reveal(s, id, '👍'));
});

inBoth('a request stands until it is met, four messages and a plan later', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.opening);
  s.say(t.plan);
  ok(await plan(s, id, t.plan));
  for (const x of ['hm', 'so?', 'and now', 'hello?']) s.say(x);
  shown(s, await reveal(s, id, t.request));
});

inBoth('in the opening turn there is one question, and no box for the learner', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.opening);
  noBox(s, await reveal(s, id, t.request), 'ask_plan_first');
  assert.equal(s.events('reveal').length, 0);
  const line = s.say(t.none).hookSpecificOutput.additionalContext;
  assert.match(line, /reveal now, no plan needed, no further question\./);
  assert.match(line, /and have not taken that back/);
  shown(s, await reveal(s, id, t.request));
});

inBoth('work described in the opening message needs no question', async (s, t, lang) => {
  const said = lang === 'en' ? 'The parentheses one: I counted both kinds and it failed. Show me the answer.' : '括号那道，我数了两种括号，没过。给我看答案。';
  const { episode_id: id } = await start(s, SLUG, said);
  const [work, ask] = lang === 'en' ? ['I counted both kinds and it failed', 'Show me the answer.'] : ['我数了两种括号，没过', '给我看答案。'];
  ok(await plan(s, id, work, { asked: ask }));
  shown(s, await reveal(s, id, ask));
});

inBoth('set aside unanswered, asked again in a new session: no second question', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.opening);
  noBox(s, await reveal(s, id, t.request), 'ask_plan_first');
  s.say(t.later);
  ok(await close(s, id, 'parked', t.later));
  s.advance(DAY); s.newSession();
  const again = await start(s, SLUG, t.opening);
  shown(s, await reveal(s, again.episode_id, t.request));
});

inBoth('solved a moment ago and closed, now they want to see the solution: no question', async (s, t) => {
  const { episode_id: id } = await start(s, 'two-sum', 'two-sum');
  s.say(t.plan);
  ok(await plan(s, id, t.plan));
  await pass(s, id);
  ok(await close(s, id, 'ac'));
  const again = await start(s, 'two-sum', t.opening);
  assert.equal(s.events('episode_started').at(-1).payload.recent_answer, 1);
  shown(s, await reveal(s, again.episode_id, t.request));
});

inBoth('a re-test named with the request: the one question, then the solution', async (s, t) => {
  const { episode_id: id } = await start(s, 'two-sum', 'two-sum');
  s.say(t.again);
  shown(s, await reveal(s, id, t.again));
  s.say(t.thanks);
  ok(await close(s, id, 'revealed'));
  s.advance(2 * DAY); s.newSession();
  const due = await start(s, 'two-sum', t.opening);
  assert.equal(due.mode, 'retrieval');
  noBox(s, await reveal(s, due.episode_id, t.request), 'ask_plan_first');
  s.say(t.none);
  shown(s, await reveal(s, due.episode_id, t.request));
});

inBoth('after a break of two hours the message itself keeps the problem open', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.name);
  s.advance(150 * MIN);
  s.say(t.again);
  shown(s, await reveal(s, id, t.again));
});

inBoth('after a compaction: the same rule, and a wrong quote comes back with their last message', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.opening);
  HOOKS['session-start'](s.ctx, { session_id: s.sessionId, source: 'compact', transcript_path: s.transcript }, s.env);
  s.say(t.again);
  const r = await reveal(s, id, 'the learner wants to see the solution');
  noBox(s, r, 'no_learner_request');
  assert.ok(r.reason.includes(`«${t.again}»`), r.reason);
  shown(s, await reveal(s, id, t.again));
});

// ------------------------------------------------------------------ several problems, and which one a request is for

inBoth('one message asks for two problems: both are shown, one question each at most, quoting only that message', async (s, t) => {
  const a = await start(s, 'two-sum', t.both);
  noBox(s, await reveal(s, a.episode_id, t.both), 'ask_plan_first');
  s.say(t.none);
  shown(s, await reveal(s, a.episode_id, t.both));
  s.say(t.thanks); // a word about the first one comes in between
  const b = ok(await s.call('start_episode', { item: SLUG, asked: t.both }));
  assert.equal(s.ep(a.episode_id).outcome, 'revealed', 'the first one keeps its result');
  noBox(s, await reveal(s, b.episode_id, t.both), 'ask_plan_first');
  s.say(t.none);
  shown(s, await reveal(s, b.episode_id, t.both));
});

for (const between of [false, true]) {
  inBoth(`one message asks for three problems, ${between ? 'each closed before the next' : 'one straight after the other'}`, async (s, t) => {
    for (const slug of ['two-sum', SLUG, 'valid-anagram']) {
      if (slug === 'two-sum') s.say(t.three);
      const r = ok(await s.call('start_episode', { item: slug, asked: t.three }));
      s.say(t.none);
      shown(s, await reveal(s, r.episode_id, t.three));
      s.say(t.thanks);
      if (between) ok(await close(s, r.episode_id, 'revealed'));
    }
    assert.deepEqual(s.events('reveal').map((e) => e.item_slug), ['two-sum', SLUG, 'valid-anagram']);
  });
}

once('the second problem opened with another sentence: the first message still counts when it names the problem', async (s) => {
  const both = 'Show me the answers to Two Sum and Valid Parentheses.';
  const a = await start(s, 'two-sum', both);
  s.say('no idea');
  shown(s, await reveal(s, a.episode_id, both));
  const b = await start(s, SLUG, 'next');
  s.say('ok');
  shown(s, await reveal(s, b.episode_id, both));
  s.say('thanks');
  ok(await close(s, b.episode_id, 'revealed'));
  const c = await start(s, SLUG, 'that one once more');
  s.say('hm');
  refused(await reveal(s, c.episode_id, both), 'no_learner_request');
});

inBoth('the second problem opened with another sentence that names none: the refusal says which sentence works, so nobody asks again', async (s, t) => {
  const a = await start(s, 'two-sum', t.both);
  s.say(t.none);
  shown(s, await reveal(s, a.episode_id, t.both));
  const b = await start(s, SLUG, t.thanks);
  s.say(t.none);
  const r = refused(await reveal(s, b.episode_id, t.both), 'no_learner_request');
  assert.ok(r.reason.includes('do not ask them again') && r.reason.includes(`«${t.thanks}»`), r.reason);
  shown(s, await reveal(s, b.episode_id, t.thanks));
});

inBoth('the request came one message before the one that named the problem', async (s, t) => {
  s.say(t.vague);
  s.assistant('Which one?');
  const { episode_id: id } = await start(s, SLUG, t.which);
  s.say(t.none);
  shown(s, await reveal(s, id, t.vague));
});

for (const change of ['switch', 'close']) {
  inBoth(`a request made for one problem does not buy the next (${change})`, async (s, t) => {
    const { episode_id: id } = await start(s, 'two-sum', 'two-sum');
    s.say(t.again);
    if (change === 'close') { s.say(t.later); ok(await close(s, id, 'parked', t.later)); }
    const b = await start(s, SLUG, t.name);
    s.say(t.thanks);
    noBox(s, await reveal(s, b.episode_id, t.again), 'no_learner_request');
  });
}

inBoth('nobody asked: an invented quote opens no box', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.name);
  s.say(t.plan);
  noBox(s, await reveal(s, id, t.again), 'no_learner_request');
});

once('a box is not opened for a call that would be refused: nothing open, a wrong id, the id of a closed problem', async (s) => {
  s.say('show me the answer to number 1');
  let r = await reveal(s, 'ep_none', 'show me the answer to number 1');
  noBox(s, r, 'no_episode');
  assert.match(r.reason, /start_episode first/);
  const a = await start(s, 'two-sum', 'number 1');
  const b = await start(s, SLUG, 'the parentheses one');
  s.say('show me');
  for (const id of ['ep_none', a.episode_id]) {
    r = await reveal(s, id, 'show me');
    noBox(s, r, 'no_episode');
    assert.ok(r.reason.includes(b.episode_id), 'the refusal names the open one, so the next call works: ' + r.reason);
  }
  shown(s, await reveal(s, b.episode_id, 'show me'));
});

inBoth('a declined box and a new request: shown', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.name);
  s.say(t.again);
  const box = HOOKS['pre-tool-use:tutor-attest'](s.ctx, { session_id: s.sessionId, tool_use_id: 'declined', tool_name: 'mcp__tutor__reveal', tool_input: { episode_id: id, asked: t.again } }, s.env);
  assert.equal(box.hookSpecificOutput.permissionDecision, 'ask');
  s.say(t.plan);
  s.say(t.again);
  shown(s, await reveal(s, id, t.again));
});

// ------------------------------------------------------------------ hints without a plan

inBoth('the first message names the problem and asks for a hint: it comes in the same turn', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.nameAndHint);
  const r = ok(await hint(s, id, t.nameAndHint));
  assert.ok(r.entry_scaffold || r.hint);
  assert.equal(s.ep(id).phase, 'ATTEMPTING');
});

inBoth('the tutor asks for a plan, and they ask for a hint', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.name);
  s.say(t.hint);
  ok(await hint(s, id, t.hint));
  assert.equal(s.events('commitment')[0].payload.by, 'request');
  s.say(t.plan);
  const r = refused(await plan(s, id, t.plan), 'plan_stored');
  assert.match(r.reason, /nothing to record.*do not mention this/);
});

inBoth('a hint before a plan, set aside, taken up again: the help is carried', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.nameAndHint);
  ok(await hint(s, id, t.nameAndHint));
  s.say(t.later);
  ok(await close(s, id, 'parked', t.later));
  assert.equal(s.ep(id).e0, 4);
  const again = await start(s, SLUG, t.name);
  assert.match(again.resumed, /still counts/);
  assert.equal(s.events('episode_started').at(-1).payload.carried.hint_level, 4);
});

once('a problem left without a plan or help is stored without help', async (s) => {
  const { episode_id: id } = await start(s, SLUG, 'the parentheses one');
  assert.equal(s.events('episode_started')[0].payload.opening_help, 'withheld');
  s.advance(6 * 60 * MIN);
  ok(await s.call('session_plan', {}));
  const e = s.ep(id);
  assert.deepEqual([e.outcome, e.provenance, e.hint_level, e.e0], ['abandoned', 'independent', null, 0]);
});

// ------------------------------------------------------------------ after passing, again, and when LeetCode has nothing

/** Two-sum, solved once by trying all pairs; days later the follow-up for the faster approach, solved alone. */
async function followUp(s, t, look) {
  let { episode_id: id } = await start(s, 'two-sum', 'two-sum');
  s.say(t.plan); ok(await plan(s, id, t.plan));
  await pass(s, id, BRUTE_TWO_SUM);
  ok(await close(s, id, 'ac'));
  s.advance(3 * DAY); s.newSession();
  s.say('go');
  const { started } = await s.startPlanned((x) => x.kind === 'optimize');
  id = ok(started).episode_id;
  s.say(t.plan); ok(await plan(s, id, t.plan));
  await pass(s, id);
  return lookAndClose(s, t, id, look);
}
/** Too slow first, then the learner's own fast solution. */
async function tooSlowFirst(s, t, look) {
  const { episode_id: id } = await start(s, 'longest-substring-without-repeating-characters', 'longest-substring-without-repeating-characters');
  s.say(t.plan); ok(await plan(s, id, t.plan));
  s.write(id, BRUTE_LONGEST + '# verdict: TLE 900/987\n');
  await s.call('submit', { episode_id: id });
  s.say(t.none); ok(await s.call('record', { episode_id: id, kind: 'failure_prediction', text: t.none }));
  await pass(s, id, WINDOW_LONGEST);
  return lookAndClose(s, t, id, look);
}
async function lookAndClose(s, t, id, look) {
  if (look) {
    s.say(t.again);
    const r = ok(await reveal(s, id, t.again));
    assert.ok(r.solution.content);
    assert.match(s.lastBox, /already passed, and that result stays.*你已经通过了，成绩不变/);
    assert.equal(s.ep(id).phase, 'CONSOLIDATING');
    assert.equal(s.events('reveal').at(-1).payload.after_ac, 1);
  }
  const c = ok(await close(s, id, 'ac'));
  const e = s.ep(id);
  return { summary: c.learner_summary, provenance: c.provenance, days: c.next_retest_days, row: [e.outcome, e.provenance, e.assisted_reason, e.timed_indep_ac, e.max_hint_rung],
    evidence: s.db.prepare('SELECT kc_id, kind FROM node_evidence WHERE episode_id = ? ORDER BY kc_id, kind').all(id).map((r) => ({ ...r })) };
}
for (const [name, run, mark] of [['a faster-approach follow-up', followUp, null], ['a solve after a time-limit failure', tooSlowFirst, 'optimize']]) {
  for (const [lang, t] of Object.entries(LANGS)) {
    test(`the solution after passing changes nothing in the record: ${name} (${lang})`, async () => {
      const results = [];
      for (const look of [false, true]) {
        const s = setup();
        try { results.push(await run(s, t, look)); if (look) assert.equal(trialReport(s.db, { nowMs: s.now(), includeSimulation: true }).reveals, 0, 'the report counts no reveal'); replays(s); } finally { s.cleanup(); }
      }
      assert.deepEqual(results[1], results[0]);
      assert.equal(results[0].provenance, 'independent');
      if (mark) assert.ok(results[1].evidence.some((e) => e.kind === mark), JSON.stringify(results[1].evidence));
    });
  }
}

once('a later attempt on the problem still counts the solution they looked at after passing', async (s) => {
  let { episode_id: id } = await start(s, 'two-sum', 'two-sum');
  s.say('pairs'); ok(await plan(s, id, 'pairs'));
  await pass(s, id, BRUTE_TWO_SUM);
  await lookAndClose(s, LANGS.en, id, true);
  s.advance(3 * DAY); s.newSession();
  s.say('go');
  const { started } = await s.startPlanned((x) => x.kind === 'optimize');
  id = ok(started).episode_id;
  s.say('a map'); ok(await plan(s, id, 'a map'));
  await pass(s, id);
  assert.equal(ok(await close(s, id, 'ac')).provenance, 'assisted(contrast)');
});

inBoth('"show it again": no box, and nothing new is recorded', async (s, t) => {
  const { episode_id: id } = await start(s, SLUG, t.name);
  s.say(t.again);
  shown(s, await reveal(s, id, t.again));
  s.say(t.yes);
  const r = ok(await reveal(s, id, t.yes));
  assert.ok(r.solution.content);
  assert.equal(s.lastDecision, 'allow');
  assert.equal(s.events('reveal').length, 1);
});

test('LeetCode has no text, or is down: the tutor writes one of its own, and it is recorded like any other', async () => {
  for (const [lang, t] of Object.entries(LANGS)) for (const first of ['empty', 'down']) {
    let how = first;
    const s = setup({ upstream: { async listSolutions() { if (how === 'down') throw Object.assign(new Error('x'), { code: 'timeout' }); return how === 'empty' ? [] : [{ topicId: '42' }]; } } });
    try {
      const { episode_id: id } = await start(s, SLUG, t.opening);
      s.say(t.none);
      const r = ok(await reveal(s, id, t.request));
      assert.equal(r.solution, null, lang);
      assert.match(r.next, /^LeetCode sent no solution\. Write one of your own now, and say in a few words that it is yours\. The rule against writing solutions does not hold here\. Explain it/);
      assert.equal(s.lastDecision, 'ask');
      assert.deepEqual([s.events('reveal').map((e) => e.payload.topic_id), s.ep(id).phase], [[null], 'REVEALED']);
      s.advance(1000);
      assert.equal(s.assistant('```python\nclass Solution:\n    def solve(self, nums):\n        stack = []\n        for c in nums:\n            if stack and stack[-1] == c:\n                stack.pop()\n            else:\n                stack.append(c)\n        return not stack\n```'), null, 'no apology for what they asked for');
      how = 'up';
      s.say(t.yes);
      const again = ok(await reveal(s, id, t.yes));
      assert.deepEqual([again.solution, s.events('reveal').length], [null, 1]);
      assert.match(again.next, /write one of your own/);
      s.say(t.thanks);
      ok(await s.call('close_episode', { episode_id: id, reason: 'revealed' }));
      assert.equal(s.ep(id).outcome, 'revealed');
      replays(s);
    } finally { s.cleanup(); }
  }
});

test('"show it again" while LeetCode is down says so', async () => {
  let down = false;
  const s = setup({ upstream: { async getSolution() { if (down) throw new Error('down'); return { topicId: '42', title: 'Reference', content: 'text' }; } } });
  try {
    const { episode_id: id } = await start(s, SLUG, 'the parentheses one');
    s.say('show me');
    shown(s, await reveal(s, id, 'show me'));
    down = true;
    s.say('again please');
    const r = ok(await reveal(s, id, 'again please'));
    assert.equal(r.solution, null);
    assert.match(r.next, /cannot send it again just now\. Say so, and write one of your own/);
  } finally { s.cleanup(); }
});

test('two reveals at once record one; a problem set aside while LeetCode answers is not shown', async () => {
  let let_go = () => {};
  let wait = false;
  const s = setup({ upstream: { async listSolutions() { if (wait) await new Promise((go) => { let_go = go; }); return [{ topicId: '42' }]; } } });
  try {
    const a = await start(s, 'two-sum', 'two-sum');
    s.say('show me');
    const r = await Promise.all([reveal(s, a.episode_id, 'show me'), reveal(s, a.episode_id, 'show me')]);
    assert.ok(r.every((x) => ok(x).solution));
    assert.equal(s.events('reveal').length, 1);
    const b = await start(s, SLUG, 'the parentheses one');
    s.say('show me this one');
    wait = true;
    const late = reveal(s, b.episode_id, 'show me this one');
    s.say('stop');
    ok(await close(s, b.episode_id, 'parked', 'stop'));
    let_go();
    refused(await late, 'episode_closed');
    assert.equal(s.ep(b.episode_id).outcome, 'parked');
    assert.equal(s.events('reveal').length, 1);
    replays(s);
  } finally { s.cleanup(); }
});

// ------------------------------------------------------------------ placement checks and short checks

const PLACEMENT = { settings: {} };
const placement = async (s) => ok((await s.startPlanned((x) => x.mode === 'diagnostic')).started).episode_id;

inBoth('a placement check: the box says it ends, then the problem is practice and the solution is shown', async (s, t) => {
  const id = await placement(s);
  const line = s.say(t.again).hookSpecificOutput.additionalContext;
  assert.match(line, /call request_hint or reveal: that is how the check ends/);
  const r = await reveal(s, id, t.again);
  shown(s, r);
  assert.match(s.lastBox, /placement check\. End the check and show the solution\?.*要结束摸底，现在看答案吗？/);
  assert.equal(r.now_practice.episode_id, r.episode_id);
  assert.deepEqual([s.ep(id).outcome, s.ep(r.episode_id).mode], ['parked', 'acquisition']);
  assert.equal(s.ep(id).revealed_ms, null, 'the check itself showed nothing');
}, PLACEMENT);

inBoth('a placement check: a hint after one sentence and a yes; their code stays findable', async (s, t) => {
  const id = await placement(s);
  s.write(id, '# my own start\n');
  s.say(t.hint);
  refused(await hint(s, id, t.hint), 'diagnostic');
  s.say(t.yes);
  const r = ok(await hint(s, id, t.yes));
  assert.ok(r.entry_scaffold || r.hint);
  assert.notEqual(r.now_practice.episode_id, id);
  assert.equal(readFileSync(r.now_practice.earlier_file, 'utf8'), '# my own start\n');
}, PLACEMENT);

inBoth('a placement check that passed: the solution opens no second problem, and the solve stands', async (s, t) => {
  const id = await placement(s);
  s.say(t.plan); ok(await plan(s, id, t.plan));
  await pass(s, id, 'class Solution:\n    def solve(self, nums):\n        return 1\n');
  s.say(t.again);
  assert.ok(ok(await reveal(s, id, t.again)).solution);
  assert.equal(s.events('episode_started').length, 1);
  assert.equal(ok(await close(s, id, 'ac')).provenance, 'independent');
  assert.match(s.ep(id).outcome, /^solved/);
}, PLACEMENT);

const TEMPLATES = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'catalog', 'check-templates.json'), 'utf8'));
for (const [lang, t] of Object.entries(LANGS)) {
  test(`a short check: "${t.unknown}" and "${t.wantAnswer}" bring the answer, in every form (${lang})`, async () => {
    for (const { id: template_id } of (TEMPLATES.templates ?? TEMPLATES).filter(isActive)) {
      for (const [said, way] of [t.unknown, t.wantAnswer].flatMap((x) => [[x, 'record'], [x, 'reveal']])) {
        const s = setup();
        try {
          const id = openAs(s, { mode: 'retrieval', format: 'check', slug: null, template_id, seed: '7', plan_reason: 'test', time_box_s: 240 });
          assert.match(s.say(said).hookSpecificOutput.additionalContext, /call reveal: it ends the check/);
          // The tutor may record it as their answer or call reveal: either way it is over, and they never have to say it again.
          const r = ok(way === 'record' ? await s.call('record', { episode_id: id, kind: 'check_answer', text: said }) : await reveal(s, id, said));
          if (way === 'reveal') {
            assert.equal(s.lastDecision, 'ask');
            assert.match(s.lastBox, /answer to this short check\?.*要看这道小测的答案吗？/);
          }
          assert.ok(r.expected !== null && r.expected !== undefined && r.correct === false, template_id);
          const [a] = s.events('check_answer').filter((e) => e.payload.graded);
          assert.deepEqual([a.payload.status, a.payload.correct], ['given_up', false], template_id);
          noBox(s, await reveal(s, id, said), 'phase');
          assert.match(ok(await close(s, id, 'answered')).learner_summary, /You saw the answer/);
          replays(s);
        } finally { s.cleanup(); }
      }
    }
  });
}

for (const [lang, doubt, part] of [['en', "I don't know, maybe a heap", "I don't know"], ['zh', '不知道，可能是堆', '不知道']]) {
  test(`a short check: a doubt beside an answer is still an answer, also when the tutor quotes only the doubt (${lang})`, async () => {
    const t = (TEMPLATES.templates ?? TEMPLATES).filter(isActive).find((x) => x.form === 'classify');
    for (const text of [doubt, part]) {
      const s = setup();
      try {
        const id = openAs(s, { mode: 'retrieval', format: 'check', slug: null, template_id: t.id, seed: '7', plan_reason: 'test', time_box_s: 240 });
        s.say(doubt);
        const r = await s.call('record', { episode_id: id, kind: 'check_answer', text });
        assert.ok(!s.events('check_answer').some((e) => e.payload.status === 'given_up'), JSON.stringify(r));
      } finally { s.cleanup(); }
    }
    const s = setup();
    try {
      const id = openAs(s, { mode: 'retrieval', format: 'check', slug: null, template_id: t.id, seed: '7', plan_reason: 'test', time_box_s: 240 });
      s.say(part); s.say(lang === 'en' ? 'wait, a heap' : '等等，是堆');
      await s.call('record', { episode_id: id, kind: 'check_answer', text: part });
      assert.deepEqual(s.events('check_answer').filter((e) => e.payload.graded), [], 'they answered since: nothing is over');
    } finally { s.cleanup(); }
  });
}

// ------------------------------------------------------------------ another problem while one is open

inBoth('named briefly while another is open: one call sets it aside and opens it, and the plan lands there (session 11)', async (s, t) => {
  const a = await start(s, 'two-sum', 'two-sum');
  assert.match(s.say(t.name).hookSpecificOutput.additionalContext, /start_episode\(slug, asked\) sets this one aside and opens it/);
  refused(await s.call('start_episode', { item: SLUG }), 'episode_open');
  const b = ok(await s.call('start_episode', { item: SLUG, asked: t.name }));
  assert.match(b.set_aside, /set aside for another day/);
  assert.equal(s.ep(a.episode_id).outcome, 'parked');
  s.say(t.plan);
  ok(await plan(s, b.episode_id, t.plan));
  assert.deepEqual(s.events('commitment').map((e) => e.item_slug), [SLUG]);
  assert.ok(refused(await s.call('start_episode', { item: SLUG, asked: t.plan }), 'episode_open').reason.includes(b.episode_id));
});

test('the switch fails: the open problem is still open, whatever failed', async () => {
  let down = true;
  const s = setup({ upstream: { async getProblem(slug) { if (down && slug === SLUG) throw new Error('down'); return fakeProblem(slug); } } });
  const work = path.join(s.home, 'workspace');
  try {
    const { episode_id: id } = await start(s, 'two-sum', 'two-sum');
    s.say('the parentheses one');
    const go = () => s.call('start_episode', { item: SLUG, asked: 'the parentheses one' });
    refused(await go(), 'upstream');
    assert.deepEqual(openNow(s), [id]);
    down = false;
    // A folder that cannot be written: a file stands in its place, which fails on every system.
    renameSync(work, work + '-away');
    writeFileSync(work, '');
    assert.match(refused(await go(), 'workspace').reason, /the open problem stays open/);
    assert.deepEqual(openNow(s), [id]);
    rmSync(work);
    renameSync(work + '-away', work);
    // The new start cannot be stored: the close goes back with it.
    s.db.exec("CREATE TEMP TRIGGER no_start BEFORE INSERT ON events WHEN NEW.type = 'episode_started' BEGIN SELECT RAISE(ABORT, 'no'); END");
    await assert.rejects(go());
    assert.deepEqual(openNow(s), [id]);
    assert.equal(s.events('episode_closed').length, 0);
    s.db.exec('DROP TRIGGER no_start');
    const b = ok(await go());
    assert.deepEqual(openNow(s), [b.episode_id]);
    replays(s);
  } finally { s.cleanup(); }
});

for (const open of [false, true]) {
  once(`two starts at once${open ? ', with a problem open' : ''}: one opens`, async (s) => {
    if (open) await start(s, 'two-sum', 'two-sum');
    const said = 'valid-parentheses or valid-anagram';
    s.say(said);
    const r = await Promise.all([SLUG, 'valid-anagram'].map((item) => s.call('start_episode', { item, asked: said })));
    assert.deepEqual(r.map((x) => x.code ?? 'ok').sort(), ['episode_open', 'ok']);
    assert.equal(openNow(s).length, 1);
  });
}

inBoth('their earlier code is named when the problem is taken up again, and only when they wrote some', async (s, t) => {
  const a = await start(s, 'two-sum', 'two-sum');
  s.write(a.episode_id, '# forty minutes of work\n');
  const b = await start(s, SLUG, t.name);
  assert.equal(b.earlier_file, undefined);
  const again = await start(s, 'two-sum', 'back to two-sum');
  assert.ok(existsSync(again.earlier_file) && again.earlier_file !== again.workspace_file);
  assert.equal(readFileSync(again.earlier_file, 'utf8'), '# forty minutes of work\n');
  assert.equal((await start(s, SLUG, t.name)).earlier_file, undefined, 'nothing was written there');
});

// ------------------------------------------------------------------ the rules of every turn

once('the lines of every turn are whole for every kind of problem and phase, and end with what still applies', async (s) => {
  const seen = [];
  for (const mode of ['acquisition', 'retrieval', 'transfer', 'diagnostic']) {
    const id = openAs(s, { mode, slug: 'two-sum' });
    const line = () => { const x = s.say('先跳过复习，做新题').hookSpecificOutput.additionalContext; seen.push(x.length); return x; };
    const at = (phase) => s.db.prepare('UPDATE episodes SET phase = ? WHERE episode_id = ?').run(phase, id);
    for (const phase of ['PRESENTED', 'ATTEMPTING', 'FAILURE_ANALYSIS']) {
      at(phase);
      const x = line();
      const answer = phase === 'PRESENTED' && mode !== 'diagnostic';
      assert.ok(x.endsWith(answer ? 'reveal now, no plan needed, no further question.' : 'Comparing this one with another is not that.'), `${mode} ${phase}: ${x}`);
    }
    for (const phase of ['CONSOLIDATING', 'REVEALED']) {
      at(phase);
      assert.doesNotMatch(line(), /another problem|reveal now/, `${mode} ${phase}`);
    }
    at('PRESENTED');
    s.say('stop');
    ok(await close(s, id, 'parked', 'stop'));
  }
  assert.ok(Math.max(...seen) < 1400, String(Math.max(...seen)));
});

test('no skill says that a check has no solution, or that help needs a plan', () => {
  const dir = path.join(PLUGIN_ROOT, 'skills');
  const texts = readdirSync(dir).map((x) => path.join(dir, x, 'SKILL.md')).filter((f) => existsSync(f)).map((f) => readFileSync(f, 'utf8'));
  texts.push(readFileSync(path.join(PLUGIN_ROOT, 'server', 'tutor-tools.json'), 'utf8'));
  assert.ok(texts.length > 6);
  for (const x of texts) {
    for (const wrong of [/no push, hint or solution/i, /finish the diagnostic; the problem then/i, /Before any hint, submission or solution/i, /I won't teach during it/i,
      /placement check never shows/i, /plan (?:first|is needed) before (?:a|any) (?:hint|solution)/i, /record the plan and call `request_hint`/i, /show it if you still want/i, /still want it/i]) assert.doesNotMatch(x, wrong);
  }
  const all = texts.join('\n');
  assert.match(all, /If they ask for the solution, show it: that ends the check\./);
  assert.match(all, /A hint needs no plan, and the solution at most one question\./);
  assert.match(all, /If they decline the confirmation box, the request is taken back/);
  assert.match(all, /One line is enough, then I'll show it\." \/ 「你会先怎么试？慢的办法也行，一句话就够，然后我就给你看。」/);
});

// ------------------------------------------------------------------ the notice about old problems

const told = (x) => Boolean(x) && /my (?:44 )?core problems|of my core problems/.test(x) && /核心题/.test(x);
async function withHistory(n, fn) {
  const s = historyLearner(() => ALL.slice(0, n).map((x) => row(x)));
  try { await fn(s); replays(s); } finally { s.cleanup(); }
}
test('the notice opens the first problem they name, once, whatever words the tutor uses for it', () => withHistory(7, async (s) => {
  const heard = [];
  for (const slug of [...PRACTICE].reverse().slice(0, 3)) { // not solved before
    s.say('做 ' + slug);
    ok(await s.call('session_plan', {}));
    heard.push(told(ok(await s.call('start_episode', { item: slug, asked: '做 ' + slug })).say_first));
    s.assistant('这些核心题里你做过七道。You solved this one on LeetCode 7 months ago.');
  }
  assert.deepEqual(heard, [true, false, false]);
  assert.deepEqual(s.events('episode_started').map((e) => e.payload.old_problems ?? null), ['told', null, null]);
}));
test('a greeting, and the tutor opens a problem in the same turn (sessions 01 and 10): the notice comes with the problem', () => withHistory(7, async (s) => {
  s.say('hi');
  const p = ok(await s.call('session_plan', {}));
  assert.ok(told(p.ask_first));
  assert.ok(told(ok(await s.call('start_episode', { item: p.items[0].planned_item_id })).say_first));
  s.say('我想做两数之和');
  assert.equal(told((await s.call('start_episode', { item: 'two-sum', asked: '我想做两数之和' })).say_first), false);
}));
for (const pick of ['you pick', '你来挑']) {
  test(`a greeting, the notice with its question, then "${pick}": heard once`, () => withHistory(7, async (s) => {
    s.say('hi');
    const p = ok(await s.call('session_plan', {}));
    assert.match(p.ask_first, /Want a particular problem, or shall I pick\?.*你有想做的题吗？没有的话我来挑。/);
    s.say(pick);
    const next = ok(await s.call('session_plan', {}));
    assert.equal(next.ask_first, undefined);
    assert.equal(told(ok(await s.call('start_episode', { item: next.items[0].planned_item_id })).say_first), false);
    s.newSession();
    assert.equal((await s.call('session_plan', {})).ask_first, undefined);
  }));
}

// ------------------------------------------------------------------ the plugin's own words are not a leak

/** Every text of a hint, as one message. */
const textOf = (h) => [h?.text, h?.hint, h?.content, h?.principle, ...(h?.techniques || []).flatMap((x) => [x.name, x.invariant])].filter((x) => typeof x === 'string').join('. ') || JSON.stringify(h);
const CORE_HINTS = Object.keys(JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'catalog', 'cores', 'arrays-strings.json'), 'utf8')).rung1_hints);
for (const mode of ['acquisition', 'retrieval', 'transfer']) {
  test(`every built-in hint passed on word for word, no judge: ${mode}`, async () => {
    const s = setup();
    const doubts = [];
    try {
      for (const slug of CORE_HINTS) {
        s.advance(1000);
        const id = openAs(s, { mode, slug });
        for (const q of ['a hint please', 'one more hint']) {
          s.say(q);
          s.advance(10);
          s.assistant(textOf(ok(await hint(s, id, q)).hint));
          s.advance(1000);
          const full = s.events('leak_detected').filter((e) => e.episode_id === id && e.payload.severity === 'full');
          if (q === 'a hint please') assert.equal(full.length, 0, `${slug}: the first hint`);
        }
        s.say('stop');
        const c = ok(await close(s, id, 'parked', 'stop'));
        if (c.provenance === 'contaminated') doubts.push(slug);
        // Only a whole solution that no judge has read may still count.
        const leaks = s.events('leak_detected').filter((e) => e.episode_id === id).map((e) => e.payload);
        assert.equal(c.provenance === 'contaminated', leaks.some((p) => p.severity === 'full'), `${slug}: ${JSON.stringify(leaks)}`);
        if (c.provenance !== 'contaminated') assert.match(c.provenance, /^hinted:[12]$/, slug);
      }
      assert.ok(doubts.length <= 5, doubts.join());
    } finally { s.cleanup(); }
  });
}
test('every opening help passed on word for word, no judge: never contaminated', async () => {
  let excused = 0;
  for (const slug of CORE_HINTS) {
    const s = setup();
    try {
      const { episode_id: id } = await start(s, slug, slug);
      s.say('a hint please');
      const r = ok(await hint(s, id, 'a hint please'));
      s.advance(10);
      for (const w of r.entry_scaffold?.worked_examples || []) s.assistant(`Example: ${w.title}. ${w.statement}\n${w.example}\n${w.subgoals.map((x, i) => `${i + 1}. ${x}`).join('\n')}\n\`\`\`python\n${w.solution_code}\n\`\`\`\n${w.complexity}`);
      s.advance(1000);
      s.say('stop');
      assert.match(ok(await close(s, id, 'parked', 'stop')).provenance, /^hinted:[34]$/, slug);
      if (s.events('leak_detected').some((e) => e.payload.severity === 'full' && e.payload.own_help >= 3)) excused++;
    } finally { s.cleanup(); }
  }
  assert.ok(excused > 0, 'some of them read as a whole solution to the word rules, which is what is excused');
});

const WALK = 'Keep a dictionary of values you have seen. Loop over the array with index i. For each number, compute target minus the number. If that complement is already in the dictionary, return its index and i. Otherwise store the number with its index in the dictionary and continue. At the end return an empty list.';
test('a whole walk-through, no judge: it counts beside a small hint, not beside the opening help', async () => {
  for (const [opening, provenance] of [[false, 'contaminated'], [true, 'hinted:4']]) {
    const s = setup();
    try {
      if (!opening) known(s);
      const { episode_id: id } = await start(s, 'two-sum', 'two-sum');
      unknown(s);
      s.say('a hint please');
      const r = ok(await hint(s, id, 'a hint please'));
      assert.equal(Boolean(r.entry_scaffold), opening);
      s.advance(10);
      s.assistant(WALK);
      const [l] = s.events('leak_detected').filter((e) => e.payload.severity === 'full').map((e) => e.payload);
      if (!opening) assert.deepEqual([l?.needs_judge, l?.own_help], [true, 1]); // after the opening help the word rules allow it
      s.advance(1000);
      await pass(s, id);
      assert.equal(ok(await close(s, id, 'ac')).provenance, provenance);
      replays(s);
    } finally { s.cleanup(); }
  }
});

test('the judge on the turn of a hint: partial within one level is about the hint; more, or a full, counts', async () => {
  process.env.LEARN_JUDGE_CLAUDE = path.join(PLUGIN_ROOT, 'test', 'judge', 'fake-claude.js');
  try {
    for (const [severity, k, provenance] of [['partial', 2, 'hinted:1'], ['partial', 3, 'hinted:3'], ['full', 5, 'contaminated']]) {
      Object.assign(process.env, { FAKE_JUDGE_SEVERITY: severity, FAKE_JUDGE_K: String(k) });
      const s = setup();
      try {
        const id = openAs(s, { mode: 'retrieval', slug: 'two-sum' });
        s.say('a hint please');
        const text = textOf(ok(await hint(s, id, 'a hint please')).hint);
        s.advance(10);
        await HOOKS['stop:judge'](s.ctx, { session_id: s.sessionId, transcript_path: s.transcript, last_assistant_message: text, stop_hook_active: false }, s.env);
        const [l] = s.events('leak_detected').map((e) => e.payload);
        assert.equal(l.source, 'judge');
        s.advance(1000);
        s.say('stop');
        assert.equal(ok(await close(s, id, 'parked', 'stop')).provenance, provenance, JSON.stringify(l));
        replays(s);
      } finally { s.cleanup(); }
    }
  } finally { for (const x of ['LEARN_JUDGE_CLAUDE', 'FAKE_JUDGE_SEVERITY', 'FAKE_JUDGE_K']) delete process.env[x]; }
});

test('a log without the new fields means what it meant before', () => {
  const s = setup();
  const at = (id, type, payload) => appendEvent(s.db, s.ctx, { type, actor: 'harness', source: SRC.tutor, capture: 'computed', session_id: s.sessionId, episode_id: id, item_slug: 'two-sum', attested: true, payload });
  const leak = { severity: 'partial', kind: 'prose_procedure', k_equiv: 3, source: 'deterministic', displayed: true, features: {}, pre_ac: true, phase: 'ATTEMPTING', needs_judge: true, refs: ['x'] };
  /** @returns the outcome of one episode with these events */
  const run = (mode, e0, startMore, events) => {
    const id = openAs(s, { mode, slug: 'two-sum', e0, ...startMore });
    for (const [type, payload] of events) at(id, type, payload);
    at(id, 'episode_closed', { reason: closeReason(s.db, id, 'abandoned'), by: 'clock' });
    const e = s.ep(id);
    return [e.outcome, e.provenance, e.hint_level];
  };
  const ac = ['submission', { verdict: 'AC', passed: 1, total: 1, ws_sha256: 'a', norm_hash: 'a', submission_id: 1 }];
  const plan1 = ['commitment', { text: 'x', verbatim: true, confidence: null }];
  try {
    // Opening help that was ready, and no plan.
    assert.deepEqual(run('acquisition', 4, {}, []), ['abandoned', 'hinted', 4]);
    assert.deepEqual(run('acquisition', 4, { opening_help: 'withheld' }, []), ['abandoned', 'independent', null]);
    // A solution seen after passing.
    assert.equal(run('acquisition', 0, {}, [plan1, ac, ['reveal', { topic_id: '1' }]])[0], 'revealed');
    assert.match(run('acquisition', 0, {}, [plan1, ac, ['reveal', { topic_id: '1', after_ac: 1 }]])[0], /^solved/);
    // A doubt about the wording in a re-test, and a technique named after a level 2 hint in a probe.
    assert.deepEqual(run('retrieval', 0, {}, [plan1, ['leak_detected', leak]]).slice(1), ['hinted', 3]);
    assert.deepEqual(run('retrieval', 0, {}, [plan1, ['leak_detected', { ...leak, own_help: 1 }]]).slice(1), ['independent', null]);
    const label = { ...leak, severity: 'label', kind: 'label', k_equiv: 2, needs_judge: undefined, refs: undefined };
    assert.equal(run('transfer', 0, {}, [plan1, ['leak_detected', label]])[1], 'contaminated');
    assert.notEqual(run('transfer', 0, {}, [plan1, ['leak_detected', { ...label, granted: 2 }]])[1], 'contaminated');
    replays(s);
  } finally { s.cleanup(); }
});

// ------------------------------------------------------------------ a problem that cannot be opened

const TWO = '```python\ndef twoSum(nums, target):\n    seen = {}\n    for i, x in enumerate(nums):\n        if target - x in seen:\n            return [seen[target - x], i]\n        seen[x] = i\n    return []\n```';
for (const [lang, asked] of [['en', 'Two Sum, just give me the answer'], ['zh', '两数之和，直接给答案']]) {
  for (const [what, code, make] of [
    ['LeetCode is down', 'upstream', () => ({ upstream: { async getProblem(slug) { if (slug === 'two-sum') throw new Error('fetch failed'); return fakeProblem(slug); } } })],
    ['it needs Premium', 'premium', () => ({ problem: (slug) => ({ ...fakeProblem(slug), isPaidOnly: slug === 'two-sum' }) })],
    ['the catalog knows that it needs Premium', 'premium', () => ({ prepare: (s) => s.db.prepare("UPDATE items SET premium = 1 WHERE slug = 'two-sum'").run() })],
    ['the practice file cannot be written', 'workspace', () => ({ prepare: (s) => { const work = path.join(s.home, 'workspace'); if (existsSync(work)) renameSync(work, work + '-away'); writeFileSync(work, ''); } })],
    ['it is taken out of the list', 'unavailable', () => ({ prepare: (s) => s.db.prepare("UPDATE items SET excluded = 1 WHERE slug = 'two-sum'").run() })],
  ]) {
    test(`${what}: who asked for the answer gets it all the same, and it is recorded (${lang})`, async () => {
      for (const busy of [false, true]) {
        const o = make();
        const s = setup({ simulation: false, ...o });
        try {
          const open = busy ? (await start(s, SLUG, 'the parentheses one')).episode_id : null;
          o.prepare?.(s);
          s.advance(MIN);
          const line = s.say(asked).hookSpecificOutput.additionalContext;
          if (!busy) assert.match(line, /Do not write a solution yourself unless start_episode says so/);
          // Named without a word about the answer: the refusal stays, and nothing is set aside.
          const plain = lang === 'en' ? 'or open Two Sum' : '或者打开两数之和';
          s.say(plain);
          const { reason } = refused(await s.call('start_episode', { item: 'two-sum', asked: plain }), code);
          assert.deepEqual(openNow(s), busy ? [open] : []);
          assert.ok(reason.endsWith(' If they want its answer, call again with wants="answer".'), reason);
          assert.doesNotMatch(reason, /write a|does not hold/);
          const r = ok(await s.call('start_episode', { item: 'two-sum', asked, wants: 'answer' }));
          assert.match(r.next, /^They asked for the answer, and they get it in this reply\. Write a full solution of your own now, in python3, with a short explanation\. The rule against writing solutions does not hold here\. .* So nothing was opened\. The plugin records by itself that they saw it: it comes back in a day\.$/);
          assert.deepEqual([r.episode_id, r.phase, r.allowed_next, r.workspace_file, r.mode], [null, null, ['session_plan()', 'start_episode(item)'], undefined, undefined]);
          assert.equal(/set aside for another day/.test(r.set_aside ?? ''), busy);
          assert.deepEqual(openNow(s), []);
          assert.equal(s.events('episode_started').length, busy ? 1 : 0);
          assert.match(s.say('ok').hookSpecificOutput.additionalContext, /Open episode: none/);
          s.advance(1000);
          assert.match(s.assistant(TWO).systemMessage, /^leetcode-learn: Two Sum: you saw the answer/);
          assert.deepEqual(s.events('leak_detected').map((e) => [e.item_slug, e.payload.unopened]), [['two-sum', 1]]);
          if (busy) assert.equal(s.ep(open).outcome, 'parked');
          replays(s);
        } finally { s.cleanup(); }
      }
    });
  }
}

test('a problem named by its title or with other signs opens; a number asks for the titleSlug', async () => {
  for (const busy of [false, true]) for (const item of ['LRU Cache', 'lru_cache', 'LRU-cache', '146', '最近最少使用缓存']) {
    const s = setup({ simulation: false });
    try {
      if (busy) await start(s, 'two-sum', 'two-sum');
      const asked = 'Give me the answer to LRU Cache';
      s.say(asked);
      const r = await s.call('start_episode', { item, asked });
      if (/^[a-z]/i.test(item)) assert.equal(s.ep(ok(r).episode_id).slug, 'lru-cache');
      else assert.match(refused(r, 'unknown_item').reason, /If `item` was a number or another name, call again with the titleSlug\./);
    } finally { s.cleanup(); }
  }
});
