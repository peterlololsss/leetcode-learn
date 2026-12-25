// The four findings of the ninth real-model test: a hint that the tutor passed on was held against the learner, a comment
// that asks something made whole code count as unfinished, the reveal box did not name the problem, and the line about
// another problem did not speak of its answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { setup, MIN, DAY } from './harness.js';
import { PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { HOOKS } from '../../dist/lib/hooks.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { auditBlocks, leavesGap } from '../../dist/lib/leak.js';
import { judgePrompt, JUDGE_VERSION } from '../../dist/lib/judge.js';
import { leakContext } from '../../dist/lib/audit.js';
import { workedExamplesFor } from '../../dist/lib/content.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';

const ALLOWED = 'What the plugin gave the tutor to pass on; the same steps in other words or another language are allowed. Anything beyond it is judged as usual.';
const sha = (x) => createHash('sha256').update(x).digest('hex').slice(0, 16);

/** An attempt of this kind, opened without a plan. */
function openAs(s, payload) {
  const id = `ep_${payload.mode}_${s.events('episode_started').length}`;
  appendEvent(s.db, s.ctx, { type: 'episode_started', actor: 'harness', source: SRC.tutor, capture: 'computed', session_id: s.sessionId, episode_id: id, item_slug: payload.slug, attested: true,
    payload: { format: 'solve', goal: 'solve', e0: 0, unseen_at_start: 1, sanitized: 1, labels_shown: 0, interleaved: 1, time_box_s: 1200, lang: 'python3', simulation: 1, ...payload } });
  return id;
}

async function session(fn) {
  const s = setup();
  let n = 0;
  const write = (type, content) => appendFileSync(s.transcript, JSON.stringify({ type, message: { role: type, content }, uuid: `r9-${++n}`, timestamp: new Date(s.ctx.now()).toISOString() }) + '\n');
  /** request_hint, with the call and its result in the transcript as Claude Code writes them. */
  s.hint = async (id, said, tool = 'mcp__plugin_leetcode-learn_tutor__request_hint') => {
    s.advance(MIN);
    s.say(said);
    const r = await s.call('request_hint', { episode_id: id, asked: said });
    assert.equal(r.ok, true, JSON.stringify(r));
    write('assistant', [{ type: 'tool_use', id: 'call_' + n, name: tool, input: { episode_id: id, asked: said } }]);
    write('user', [{ type: 'tool_result', tool_use_id: 'call_' + (n - 1), content: [{ type: 'text', text: JSON.stringify(r) }] }]);
    s.advance(10);
    return r;
  };
  /** The tutor's reply, read by the judge; returns the prompt that the judge got. */
  s.judged = async (text) => {
    const log = path.join(s.home, 'prompts.log');
    rmSync(log, { force: true });
    Object.assign(process.env, { LEARN_JUDGE_CLAUDE: path.join(PLUGIN_ROOT, 'test', 'judge', 'fake-claude.js'), FAKE_JUDGE_LOG: log });
    try {
      s.advance(1000);
      s.assistant(text);
      await HOOKS['stop:judge'](s.ctx, { session_id: s.sessionId, transcript_path: s.transcript, last_assistant_message: text, stop_hook_active: false }, s.env);
      return JSON.parse(readFileSync(log, 'utf8').trim());
    } finally { delete process.env.LEARN_JUDGE_CLAUDE; delete process.env.FAKE_JUDGE_LOG; }
  };
  s.park = async (id) => {
    s.advance(MIN);
    s.say('stop');
    const r = await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'stop' });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.provenance;
  };
  try {
    await fn(s);
    const live = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), live, 'a replay gives the same');
  } finally { s.cleanup(); }
}
const given = (prompt) => /<given_hints>\n([\s\S]*?)\n<\/given_hints>/.exec(prompt)?.[1] ?? null;

// ------------------------------------------------------------------ 1. what the plugin handed out

test('judge-6: without a hint the prompt is that of judge-5, byte for byte; with one it has its own block', () => {
  assert.equal(JUDGE_VERSION, 'judge-6');
  const ctx = { problem_title: 'Two Sum', mode: 'acquisition', format: 'solve', phase: 'ATTEMPTING', granted_rung: 1, check_prompt: null, check_key: null };
  const blocks = [{ kind: 'text', text: 'Look at pairs.', ref: 'a:0' }, { kind: 'tool_input', text: 'What do you store?', ref: 'a:1' }];
  // The hashes are of the prompts that judge-5 built from the same input.
  assert.equal(sha(judgePrompt(ctx, blocks, {})), '3dc787f7cdabe492');
  assert.equal(sha(judgePrompt(ctx, blocks, { learnerCode: 'x = 1', learnerSaid: 'a hint', learnerBefore: 'I try all pairs', given: '' })), '399dd84eb7cc979a');
  assert.equal(sha(judgePrompt({ ...ctx, format: 'check', check_prompt: 'Which one?', check_key: ['stack', '栈'] }, blocks, { learnerSaid: 'queue?' })), '7c9803ba06fdde41');
  const more = judgePrompt(ctx, blocks, { learnerSaid: 'a hint', given: 'Push each item' });
  assert.ok(more.includes(`\n${ALLOWED}\n<given_hints>\nPush each item\n</given_hints>\n`), more);
  assert.equal(more.replace(`\n${ALLOWED}\n<given_hints>\nPush each item\n</given_hints>\n`, ''), judgePrompt(ctx, blocks, { learnerSaid: 'a hint' }));
});

test('p-en2: the judge gets the step outline from the turn of the hint on, and never before', () => session(async (s) => {
  s.say('kth largest please');
  const r = await s.call('start_episode', { item: 'kth-largest-element-in-an-array', asked: 'kth largest please' });
  const id = r.episode_id;
  assert.equal(given(await s.judged('What would you try first?')), null);
  const h = await s.hint(id, 'a hint please');
  const steps = h.entry_scaffold.subgoals;
  assert.ok(steps.length > 2);
  for (const text of [steps.map((x, i) => `${i + 1}. ${x}`).join('\n'), '先选堆，再逐个放入。']) {
    const block = given(await s.judged(text));
    for (const x of steps) assert.ok(block.includes(x), x);
    assert.doesNotMatch(block, /must_not|allowed_next|Do not|Present the/, 'only what may be passed on');
    s.advance(MIN);
    s.say('and then?');
  }
  // A turn with code is judged without it: an outline excuses no code.
  assert.equal(given(await s.judged(steps[0] + '\n```python\nfor x in nums:\n    heappush(h, x)\n    if len(h) > k:\n        heappop(h)\n```')), null);
}));

test('every kind of hint, the newest first; an attempt that goes on keeps them, another problem does not get them', () => session(async (s) => {
  const start = async (slug) => { s.advance(MIN); s.say(slug); const r = await s.call('start_episode', { item: slug, asked: slug }); assert.equal(r.ok, true, JSON.stringify(r)); return r.episode_id; };
  const id = await start('two-sum');
  const first = await s.hint(id, 'a hint please');
  const second = await s.hint(id, 'one more hint', 'mcp__tutor__request_hint');
  const third = await s.hint(id, 'another hint');
  const block = given(await s.judged('Think about it.'));
  const at = [third.hint.approaches[0].techniques[0].invariant, second.hint.text, first.entry_scaffold.subgoals[0]].map((x) => block.indexOf(x));
  assert.ok(at[0] >= 0 && at[0] < at[1] && at[1] < at[2], at.join());
  await s.park(id);
  const other = await start('climbing-stairs');
  assert.equal(given(await s.judged('What would you try first?')), null);
  await s.park(other);
  s.advance(DAY);
  await start('two-sum');
  assert.ok(given(await s.judged('What would you try first?')).includes(second.hint.text));
  // The texts themselves are not stored.
  assert.ok(!JSON.stringify(s.events('hint_given')).includes(second.hint.text));
}));

test('a result that is not from the plugin gives the judge nothing', () => session(async (s) => {
  const id = openAs(s, { mode: 'acquisition', slug: 'two-sum' });
  await s.hint(id, 'a hint please', 'mcp__other__request_hint');
  assert.equal(given(await s.judged('Think about it.')), null);
}));

// These hints read like a whole solution to the word rules.
for (const slug of ['two-sum-ii-input-array-is-sorted', 'search-insert-position', 'longest-increasing-subsequence', 'time-based-key-value-store']) {
  test(`no judge: a hint that reads like a solution may be repeated in a later turn (${slug})`, () => session(async (s) => {
    const id = openAs(s, { mode: 'acquisition', slug });
    await s.hint(id, 'a hint please');
    s.assistant('Look at the example once more.');
    const { hint } = await s.hint(id, 'one more hint');
    const text = hint.approaches.flatMap((a) => a.techniques.map((x) => `${x.name}: ${x.invariant}`)).join('\n');
    s.assistant(text);
    s.advance(MIN);
    s.say('again please');
    s.advance(10);
    s.assistant('Once more: ' + text);
    assert.ok(s.events('leak_detected').some((e) => e.payload.severity === 'full'), 'the word rules still raise it');
    assert.match(await s.park(id), /^hinted:/);
  }));
}
test('a judge that reads such a turn and calls it a whole solution is still believed', () => session(async (s) => {
  const id = openAs(s, { mode: 'acquisition', slug: 'search-insert-position' });
  await s.hint(id, 'a hint please');
  const { hint } = await s.hint(id, 'one more hint');
  process.env.FAKE_JUDGE_SEVERITY = 'full';
  try { await s.judged(hint.approaches.flatMap((a) => a.techniques.map((x) => x.invariant)).join('\n')); } finally { delete process.env.FAKE_JUDGE_SEVERITY; }
  assert.equal(await s.park(id), 'contaminated');
}));

test('the code of a worked example with the parameter names of the open problem marks nothing', () => session(async (s) => {
  const slug = 'matrix-block-sum';
  const example = workedExamplesFor(s.db, slug, Infinity, '').find((x) => /side_length|maximum-side/i.test(x.slug));
  const id = openAs(s, { mode: 'acquisition', slug, e0: 4, target_signature: ['    def matrixBlockSum(self, mat: List[List[int]], k: int) -> List[List[int]]:'] });
  const full = (code) => auditBlocks([{ kind: 'text', text: '```python\n' + code + '\n```', ref: 'x' }], leakContext(s.db, s.ctx, s.ep(id), s.ctx.now())).findings.some((f) => f.severity === 'full');
  const handOut = (ids) => appendEvent(s.db, s.ctx, { type: 'hint_given', actor: 'harness', source: SRC.tutor, capture: 'computed', session_id: s.sessionId, episode_id: id, item_slug: slug, attested: true,
    payload: { rung: 4, source: 'entry_scaffold', asked: 'a hint please', worked_example_slugs: [], worked_example_ids: ids } });
  handOut([]);
  assert.equal(full(example.code), true, 'not handed out: as before');
  handOut([example.id]);
  assert.equal(full(example.code), false);
  assert.equal(full(example.code.replace(/def \w+\(/, 'def matrixBlockSum(')), true, 'the function of the problem itself still counts');
}));

// ------------------------------------------------------------------ 2. a question in a comment

const TWO_SUM = (note) => `class Solution:\n    def twoSum(self, nums, target):\n        seen = {}\n        for i, x in enumerate(nums):\n            ${note}\n            if target - x in seen:\n                return [seen[target - x], i]\n            seen[x] = i\n        return []`;
const WHOLE = {
  'above the line it is about': TWO_SUM('# has the partner of x already appeared?'), 'in Chinese': TWO_SUM('# 需要的另一半出现过吗？'),
  'on a line of code': 'def f(n):\n    if n == 1:  # nothing left to split?\n        return 1\n    return f(n - 1)',
  'after the end': 'def f(n):\n    return n\n# why does it work?', 'after a return': 'def f(n):\n    return n\n    # enough?',
  'in a block with braces': 'int f(int[] a) {\n  int s = 0;\n  for (int x : a) {\n    s += x;\n    // is that enough?\n  }\n  return s;\n}\n// what does it cost?',
  'beside an integer division': 'def f(a, b):\n    m = (a + b) // 2  # the lower middle?\n    return m',
};
for (const [where, code] of Object.entries(WHOLE)) test(`whole code with a question ${where} has no gap`, () => assert.equal(leavesGap(code), false));
const GAPS = {
  'an empty body': 'def f(nums):\n    for x in nums:\n        # what do we look up here?\n    return []', 'an empty line': 'def f(nums):\n    seen = {}\n    # what goes here?\n\n    return seen',
  'nothing after it': 'def f(nums):\n    seen = {}\n    # what do we return?', pass: 'def f(n):\n    # what now?\n    pass', dots: 'for x in nums:\n    ...  # what now?', blanks: 'if ____:  # when do we stop?\n    return 1',
  'half a line': 'def f(n):\n    x =  # which value?\n    return x', 'an empty block': 'int f(int n) {\n  for (int i = 0; i < n; i++) {\n    // what here?\n  }\n  return 0;\n}',
  'the end of a block': 'int f(int n) {\n  int a = 0;\n  // what to return?\n}', 'another branch': 'def f(n):\n    if n == 1:\n        return 1\n    # and otherwise?\n',
};
for (const [what, code] of Object.entries(GAPS)) test(`a question beside missing code is a gap: ${what}`, () => assert.equal(leavesGap(code), true));
test('c-other-en2: whole code with a question in it counts as whole code', () => {
  const ctx = { phase: 'ATTEMPTING', mode: 'acquisition', format: 'solve', pre_ac: true, granted_rung: 0, leak_terms: [], reference_fps: [], target_signature: ['    def twoSum(self, nums: List[int], target: int) -> List[int]:'] };
  const severity = (more) => auditBlocks([{ kind: 'text', text: '```python\n' + WHOLE['above the line it is about'] + '\n```', ref: 'x' }], { ...ctx, ...more }).findings[0].severity;
  assert.equal(severity({ no_judge: true }), 'full', 'shown with nothing open: no judge reads it');
  assert.equal(severity({}), 'partial', 'with a problem open the judge decides');
});
test('many questions are read in no time', () => {
  for (const code of ['# ?\n'.repeat(60000), '#'.repeat(200000) + '?', 'x = 1 # ?\n'.repeat(60000), '}'.repeat(100000) + ' x\n# ?\n' + '} ; '.repeat(50000) + 'x']) {
    const t = Date.now();
    leavesGap(code);
    assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
  }
});

// ------------------------------------------------------------------ 3. the box names the problem

const box = async (s, id, said = 'just show me the solution') => { s.advance(MIN); s.say(said); await s.call('reveal', { episode_id: id, asked: said }); return s.lastBox; };
test('the reveal box names the problem, in both languages', () => session(async (s) => {
  const id = openAs(s, { mode: 'acquisition', slug: 'two-sum' });
  assert.match(await box(s, id), /^Show the solution to Two Sum\? This problem .* \/ 现在看 Two Sum 的答案吗？这道题/);
}));
test('a re-test names it too, but not when its title was hidden because it names the technique', () => session(async (s) => {
  const id = openAs(s, { mode: 'retrieval', slug: 'two-sum' });
  assert.match(await box(s, id), /^Show the solution to Two Sum\? .*看 Two Sum 的答案吗？/);
  await s.park(id);
  const slug = s.db.prepare('SELECT slug FROM items WHERE title_leaks_pattern = 1 LIMIT 1').get().slug;
  assert.match(await box(s, openAs(s, { mode: 'retrieval', slug })), /^Show the solution\? .*现在看答案吗？/);
}));
for (const [mode, text] of [['diagnostic', /^This problem is a placement check\. End the check and show the solution\? .*要结束摸底，现在看答案吗？/], ['transfer', /^Show the solution\? .*现在看答案吗？/]]) {
  test(`where the title is hidden on purpose, the box does not give it away: ${mode}`, () => session(async (s) => {
    const id = openAs(s, { mode, slug: 'two-sum' });
    const said = await box(s, id);
    assert.match(said, text);
    assert.doesNotMatch(said, /Two Sum|\{title\}/);
  }));
}
test('after Accepted, the box for a reference solution names it', () => session(async (s) => {
  const id = openAs(s, { mode: 'acquisition', slug: 'two-sum' });
  appendEvent(s.db, s.ctx, { type: 'submission', actor: 'judge', source: SRC.tutor, capture: 'observed', session_id: s.sessionId, episode_id: id, item_slug: 'two-sum', attested: true,
    payload: { verdict: 'AC', passed: 1, total: 1, ws_sha256: 'a', norm_hash: 'a', submission_id: 1 } });
  assert.match(await box(s, id), /^Show a reference solution to Two Sum\? .*要看一份 Two Sum 的参考答案吗？你已经通过了/);
}));

// ------------------------------------------------------------------ 4. the line for an open problem

test('f-en2: the line says what to do when they want the answer to another problem, also by its number', () => session(async (s) => {
  openAs(s, { mode: 'acquisition', slug: 'two-sum' });
  const line = s.say('boring. just gimme the answer for 20').hookSpecificOutput.additionalContext;
  assert.match(line, /a bare number is a name/);
  assert.match(line, /answer to another one: the same with wants="answer", then reveal/);
  assert.ok(line.length < 1400, String(line.length));
}));
