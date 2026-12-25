// The learner's own idea in other words is not a hint: a rule that finds a technique's name asks the judge, and without
// a judge the turn that takes up their plan is not held against them. A judge that answers late still settles its question.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOOKS } from '../../dist/lib/hooks.js';
import { auditBlocks } from '../../dist/lib/leak.js';
import { leakFates } from '../../dist/lib/evidence.js';
import { derivedChecksum, rebuild, PROJECTOR_VERSION } from '../../dist/lib/projector.js';
import { makeCtx } from '../../dist/lib/session.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { setup, HASH_TWO_SUM } from '../e2e/harness.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');
const KTH = 'kth-largest-element-in-an-array';
const PAREN = 'valid-parentheses';
/** What a learner said, and how the tutor took it up: most pairs are from the sessions with real models. */
const TAKEN_UP = {
  en: [
    ['two-sum', 'I would remember every number I have seen in a dict', 'Noted: a hash map of the numbers seen so far. Write it.'],
    [KTH, 'Put them in order and take the kth from the end', 'Got it: sort first, then take the k-th from the end. Go ahead and write it.'],
    [PAREN, 'Put each open bracket aside and check the last one when a closing one comes', 'So you want to use a stack. Go ahead.'],
  ],
  zh: [
    ['two-sum', '我想把见过的数都记在一个字典里', '记下了：用哈希表存见过的数。写写看。'],
    [KTH, '排好序，取倒数第 k 个', '记下了：先排序，再取倒数第 k 个。去写吧。'],
    ['longest-substring-without-repeating-characters', '用左右两个位置圈住一段，有重复就把左边往右挪', '记下了：用滑动窗口。去写吧。'],
  ],
};
/** Names a technique that the learner never spoke of, later in the attempt. */
const UNASKED = { en: ['my loop is slow', 'Have you thought of a hash map?'], zh: ['我的循环太慢了', '可以试试哈希表。'] };

function begin(mode = 'acquisition', slug = 'two-sum') {
  const s = setup();
  Object.assign(process.env, { LEARN_JUDGE_CLAUDE: FAKE });
  return { s, id: open(s, mode, slug) };
}
function open(s, mode = 'acquisition', slug = 'two-sum', o = {}) {
  s.advance(1000);
  s.say('the next one please');
  const id = 'ep_' + Math.random().toString(36).slice(2, 10);
  s.advance(1000);
  appendEvent(s.db, s.ctx, { type: 'episode_started', actor: 'agent', source: SRC.tutor, capture: 'observed', session_id: s.sessionId, episode_id: id, item_slug: slug, attested: 1,
    payload: { planned_item_id: null, mode, format: 'solve', goal: 'solve', slug, primary_skill: 'hashing', sanitized: 1, labels_shown: 0, unseen_at_start: 1, e0: 0, time_box_s: 1800,
      simulation: 1, lang: 'python3', plan_reason: 'learner_choice', target_signature: [], ...o } });
  mkdirSync(path.join(s.home, 'workspace', id), { recursive: true });
  s.advance(1000);
  return id;
}
function end(s) {
  for (const k of ['LEARN_JUDGE_CLAUDE', 'FAKE_JUDGE_SEVERITY', 'FAKE_JUDGE_FAIL', 'FAKE_JUDGE_WAIT']) delete process.env[k];
  s.cleanup();
}
const judge = (s, text, severity) => {
  process.env.FAKE_JUDGE_SEVERITY = severity;
  return HOOKS['stop:judge'](s.ctx, { session_id: s.sessionId, transcript_path: s.transcript, last_assistant_message: text, stop_hook_active: false }, s.env);
};
async function plan(s, id, text) {
  s.say(text);
  s.advance(1000);
  const r = await s.call('record', { episode_id: id, kind: 'plan', text });
  assert.equal(r.ok, true, JSON.stringify(r));
  s.advance(1000);
}
async function solve(s, id) {
  s.write(id, HASH_TWO_SUM);
  assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
  return (await s.call('close_episode', { episode_id: id, reason: 'ac' })).provenance;
}
function replays(s) {
  const live = derivedChecksum(s.db);
  rebuild(s.db, s.ctx);
  assert.equal(derivedChecksum(s.db), live, 'live equals replay');
}
const labels = (s) => s.events('leak_detected').filter((e) => e.payload.kind === 'label');

for (const [lang, turns] of Object.entries(TAKEN_UP)) {
  for (const [slug, said, reply] of turns) {
    test(`"${said}" taken up as "${reply}": the judge settles it, and without one it does not count (${lang})`, async () => {
      for (const [mode, severity, expected] of [
        ['acquisition', null, 'independent'], ['acquisition', 'none', 'independent'], ['acquisition', 'label', 'hinted:2'],
        ['retrieval', null, 'independent'], ['retrieval', 'none', 'independent'], ['transfer', null, 'independent'], ['transfer', 'label', 'contaminated'],
      ]) {
        const { s, id } = begin(mode, slug);
        try {
          await plan(s, id, said);
          s.assistant(reply);
          assert.ok(labels(s).length > 0, 'the rule sees the name');
          if (severity) await judge(s, reply, severity);
          s.advance(1000);
          assert.equal(await solve(s, id), expected, `${mode}, judge: ${severity}`);
          replays(s);
        } finally { end(s); }
      }
    });
  }
}

for (const [lang, [said, reply]] of Object.entries(UNASKED)) {
  test(`a technique the learner did not mention still counts, with the judge off too (${lang})`, async () => {
    for (const [severity, expected] of [[null, 'hinted:2'], ['label', 'hinted:2'], ['partial', 'hinted:2'], ['none', 'independent']]) {
      const { s, id } = begin();
      try {
        await plan(s, id, lang === 'en' ? 'try every pair' : '每一对都试一遍');
        s.assistant(lang === 'en' ? 'Fine, write it.' : '好，写吧。');
        s.advance(1000);
        s.say(said);
        s.advance(1000);
        s.assistant(reply);
        if (severity) await judge(s, reply, severity);
        s.advance(1000);
        assert.equal(await solve(s, id), expected, String(severity));
        replays(s);
      } finally { end(s); }
    }
  });
}

/** Another way than the plan, in the very turn that takes the plan up. */
const OTHER_WAY = {
  en: [['try every pair', 'Noted. But there is a faster way: use a hash map.'], ['I do not know, maybe brute force', 'Saved. Think about a hash map instead.'], ['try every pair', 'Noted. Hint: hash map.']],
  zh: [['每一对都试一遍', '记下了。不过更快的做法是哈希表。'], ['先暴力试试', '记下了。有没有想过哈希表？'], ['每一对都试一遍', '好，可以改用哈希表。']],
};
for (const [lang, turns] of Object.entries(OTHER_WAY)) {
  test(`a technique set against their plan is not their plan in other words, judge or none (${lang})`, async () => {
    for (const [said, reply] of turns) for (const [mode, counts] of [['acquisition', 'hinted:2'], ['retrieval', 'hinted:2'], ['transfer', 'contaminated']]) {
      for (const severity of [null, 'fails', 'label', 'none']) {
        const { s, id } = begin(mode);
        try {
          await plan(s, id, said);
          s.assistant(reply);
          if (severity === 'fails') process.env.FAKE_JUDGE_FAIL = '1';
          if (severity) await judge(s, reply, severity);
          s.advance(1000);
          assert.equal(await solve(s, id), severity === 'none' ? 'independent' : counts, `"${reply}", ${mode}, judge: ${severity}`);
          replays(s);
        } finally { end(s); }
      }
    }
  });
}

test('a request that stands in the plan\'s place is no plan: a technique named in that turn counts', async () => {
  const { s, id } = begin();
  try {
    s.say('give me a hint');
    s.advance(1000);
    appendEvent(s.db, s.ctx, { type: 'commitment', actor: 'learner', source: SRC.tutor, capture: 'relayed', session_id: s.sessionId, episode_id: id, item_slug: 'two-sum', attested: 1, payload: { text: 'give me a hint', verbatim: true, by: 'request' } });
    s.advance(1000);
    s.assistant('Use a hash map.');
    assert.equal(await solve(s, id), 'hinted:2');
  } finally { end(s); }
});

test('the other rules that decide alone: what the learner wrote themselves is no news to them', () => {
  const ctx = { phase: 'PRESENTED', mode: 'retrieval', format: 'check', pre_ac: true, granted_rung: 0, leak_terms: [], target_signature: [], reference_fps: [], learner_code: '', check_key: '[1, 2, 5]', learner_text: [] };
  const fates = (text, o, more = []) => {
    const f = auditBlocks([{ kind: 'text', text, ref: 'a:0', ts: 1 }], { ...ctx, ...o }).findings;
    return f.map((x) => leakFates([{ type: 'leak_detected', payload: { severity: x.severity, kind: x.kind, features: x.features, source: 'deterministic', needs_judge: true, refs: ['h'], ...(x.features?.echo ? { own_words: 1 } : {}) } }, ...more])[0].fate);
  };
  const read = (severity) => [{ type: 'model_call', payload: { purpose: 'leak_judge', ok: true, severity, refs: ['h'] } }];
  // The answer of a check, said back to a learner who wrote it but was not graded yet.
  const said = 'You wrote [1, 2, 5]. Is that your one answer?';
  assert.deepEqual(fates(said, {}), ['stands']);
  assert.deepEqual(fates(said, { learner_text: ['first [1, 2, 5], or maybe [2, 1, 5]'] }), ['ignored']);
  assert.deepEqual(fates(said, { learner_text: ['first [1, 2, 5], or maybe [2, 1, 5]'] }, read('none')), ['answered']);
  // Code they pasted into the conversation, quoted back.
  const solve = { format: 'solve', phase: 'ATTEMPTING', mode: 'acquisition', check_key: null };
  const quote = 'You wrote:\n```python\n' + HASH_TWO_SUM + '```\nWhat does line 5 do?';
  assert.ok(fates(quote, solve).includes('stands'));
  assert.deepEqual(auditBlocks([{ kind: 'text', text: quote, ref: 'a:0', ts: 1 }], { ...ctx, ...solve, learner_text: ['here is my code\n```python\n' + HASH_TWO_SUM + '```'] }).findings.filter((f) => f.severity === 'full'), []);
});

for (const [lang, own, others, reply] of [
  ['en', 'here is my code, is it right?', ['found this in a blog, is it right?', 'ChatGPT gave me this:', 'the editorial says'], 'Yes, this is right:'],
  ['zh', '这是我写的，对吗？', ['网上找到的，对吗？', '题解是这样写的：', '这是别人的代码'], '对，就是这样：'],
]) {
  test(`code in the learner's message is theirs, unless they say it is somebody else's (${lang})`, async () => {
    for (const said of [own, ...others]) {
      const { s, id } = begin();
      try {
        await plan(s, id, 'try every pair');
        s.say(`${said}\n\`\`\`python\n${HASH_TWO_SUM}\`\`\``);
        s.advance(1000);
        s.assistant(`${reply}\n\`\`\`python\n${HASH_TWO_SUM}\`\`\``);
        s.advance(1000);
        assert.equal(await solve(s, id), said === own ? 'independent' : 'contaminated', said);
        replays(s);
      } finally { end(s); }
    }
  });
}

// ------------------------------------------------------------------ a verdict that comes late

const WORDS = 'Walk the array once. For each number check whether target minus the number was seen before; if it was, return both indices, otherwise store the number with its index and go on.';
/** The judge starts on the turn; `meanwhile` happens before it answers. */
async function late(s, text, severity, meanwhile) {
  const gate = path.join(s.home, 'go' + Math.random());
  process.env.FAKE_JUDGE_WAIT = gate;
  const pending = judge(s, text, severity);
  const r = await meanwhile();
  writeFileSync(gate, '');
  assert.equal(await pending, null, 'it wakes nobody');
  delete process.env.FAKE_JUDGE_WAIT;
  return r;
}
async function park(s, id) {
  s.say('stop for today');
  assert.equal((await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'stop for today' })).ok, true);
}

for (const [lang, name] of [['en', 'Have you thought of a hash map?'], ['zh', '可以试试哈希表。']]) {
  test(`a verdict that comes after the problem was set aside settles the question, also in the attempt that goes on (${lang})`, async () => {
    for (const [text, severity, provenance, level] of [
      [WORDS, 'none', 'independent', null], [WORDS, 'partial', 'independent', null], [WORDS, 'full', 'contaminated', 4], [name, 'none', 'independent', null], [name, 'label', 'hinted:2', 2],
    ]) {
      const { s, id } = begin();
      try {
        await plan(s, id, 'try every pair');
        s.say(lang === 'en' ? 'hm' : '嗯'); s.advance(1000);
        s.assistant(text);
        assert.ok(s.events('leak_detected').some((e) => e.payload.needs_judge), text);
        s.advance(1000);
        const next = await late(s, text, severity, async () => {
          await park(s, id);
          return open(s, 'acquisition', 'two-sum', provenanceWas(s, id));
        });
        const [row, on] = [s.ep(id), s.ep(next)];
        assert.deepEqual([row.outcome, row.provenance === 'hinted' ? `hinted:${row.hint_level}` : row.provenance], ['parked', provenance], `${severity} on "${text.slice(0, 20)}"`);
        assert.equal(Math.max(0, on.max_hint_rung) || null, level, 'the attempt that goes on from it');
        const events = s.events('leak_detected').length;
        await plan(s, next, 'try every pair');
        assert.equal(await solve(s, next), provenance);
        assert.equal(s.events('leak_detected').length, events);
        replays(s);
      } finally { end(s); }
    }
  });
}
/** The help the attempt would carry on, as start_episode stores it. */
function provenanceWas(s, id) {
  const e = s.ep(id);
  return { carried: { provenance: e.provenance, assisted_reason: null, hint_level: Math.min(4, Math.max(0, e.k_leak)) || null, episode_id: id } };
}

test('in a re-test a late verdict takes back what the rule said and keeps the smaller help the judge saw', async () => {
  for (const [severity, provenance] of [['none', 'independent'], ['partial', 'hinted:3'], ['full', 'contaminated']]) {
    const { s, id } = begin('retrieval');
    try {
      await plan(s, id, 'try every pair');
      s.say('hm'); s.advance(1000);
      s.assistant(WORDS);
      s.advance(1000);
      assert.equal(await late(s, WORDS, severity, () => solve(s, id)), 'contaminated');
      const e = s.ep(id);
      assert.equal(e.provenance === 'hinted' ? `hinted:${e.hint_level}` : e.provenance, provenance, severity);
      replays(s);
    } finally { end(s); }
  }
});

test('a late verdict never makes a record worse', async () => {
  for (const [text, severity] of [['What have you tried?', 'full'], ['What have you tried?', 'partial'], ['Noted: a hash map of the numbers seen so far.', 'label']]) {
    const { s, id } = begin('retrieval');
    try {
      await plan(s, id, 'I would remember every number I have seen in a dict');
      s.assistant(text);
      s.advance(1000);
      assert.equal(await late(s, text, severity, () => solve(s, id)), 'independent');
      assert.equal(s.ep(id).provenance, 'independent', severity);
      assert.equal('refs' in s.events('model_call').at(-1).payload, false);
      replays(s);
    } finally { end(s); }
  }
});

test('a judge that fails late leaves the finding standing', async () => {
  const { s, id } = begin();
  try {
    await plan(s, id, 'try every pair');
    s.say('hm'); s.advance(1000);
    s.assistant(WORDS);
    process.env.FAKE_JUDGE_FAIL = '1';
    await late(s, WORDS, 'none', () => solve(s, id));
    assert.equal(s.ep(id).provenance, 'contaminated', 'no verdict: the finding stands');
    replays(s);
  } finally { end(s); }
});

test('on a long record a late verdict leaves the replay to the next opening, and the learner\'s next message is stored', async () => {
  const { s, id } = begin();
  try {
    await plan(s, id, 'try every pair');
    s.say('hm'); s.advance(1000);
    s.assistant(WORDS);
    s.advance(1000);
    for (let i = 0; i < 3000; i++) s.say('w' + i);
    s.advance(1000);
    await late(s, WORDS, 'none', () => park(s, id));
    assert.equal(s.ep(id).provenance, 'contaminated', 'until then the old result stays');
    s.say('next one please');
    const ctx = makeCtx({ home: s.home, now: () => s.now() });
    try {
      assert.equal(ctx.db.prepare('SELECT provenance FROM episodes WHERE episode_id = ?').get(id).provenance, 'independent');
      assert.equal(ctx.db.prepare('SELECT projector_version AS v FROM projection_state').get().v, PROJECTOR_VERSION);
    } finally { ctx.close(); }
    replays(s);
  } finally { end(s); }
});
