// The inputs of the review of candidate 9, and of the sixth test with real models: their own code in another dress stays
// theirs, a sentence that says nothing of another author takes no solve away, and who looks at a due problem is told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { setup, fakeProblem, DAY, MIN } from './harness.js';
import { HOOKS } from '../../dist/lib/hooks.js';
import { approachesFor, installCatalog, transformsFor } from '../../dist/lib/catalog.js';
import { loadCatalog } from '../../dist/lib/learnctl/core.js';
import { CATALOG_DIR, PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';

const fence = (code) => '```python\n' + code + '\n```';
const TWO = `class Solution:
    def twoSum(self, nums, target):
        seen = {}
        for i, x in enumerate(nums):
            if target - x in seen:
                return [seen[target - x], i]
            seen[x] = i
        return []`;
const SLOW = `class Solution:
    def twoSum(self, nums, target):
        n = len(nums)
        for a in range(n):
            for b in range(a + 1, n):
                if nums[a] + nums[b] == target:
                    return [a, b]
        return None`;
const SIGNATURE = 'twoSum(self, nums: List[int], target: int) -> List[int]';
const problem = (slug) => { const p = fakeProblem(slug); if (slug === 'two-sum') p.codeSnippets[0].code = `class Solution:\n    def ${SIGNATURE}:\n        `; return p; };

async function learner(fn, o = {}) {
  const s = setup({ simulation: false, problem, ...o });
  const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r)); return r; };
  s.open = async (slug, said = 'I want ' + slug) => {
    s.advance(3000);
    s.say(said);
    const { episode_id } = ok(await s.call('start_episode', { item: slug, asked: said }));
    s.advance(1000);
    return episode_id;
  };
  s.plan = async (id) => { s.say('go through it once'); ok(await s.call('record', { episode_id: id, kind: 'plan', text: 'go through it once' })); s.advance(MIN); };
  s.submit = async (id, code, said = 'submit', more = {}) => { s.write(id, code); s.say(said); s.advance(1000); return s.call('submit', { episode_id: id, ...more }); };
  s.end = async (id, reason = 'ac') => { s.say('done'); s.closed = ok(await s.call('close_episode', { episode_id: id, reason })); return s.ep(id); };
  s.park = async (id, said = 'set it aside for now') => { s.say(said); ok(await s.call('close_episode', { episode_id: id, reason: 'parked', asked: said })); s.advance(MIN); };
  s.turn = (asked, answer) => { s.advance(5000); s.say(asked); s.advance(2000); return s.assistant(answer); };
  s.shown = () => s.events('leak_detected').filter((e) => e.payload.unopened).map((e) => [e.item_slug, e.payload.own_file ?? 0]);
  s.card = (slug) => s.db.prepare('SELECT * FROM cards WHERE slug = ?').get(slug);
  /** The call as the hook lets it through, to be carried out once they say yes. */
  s.box = (name, args) => HOOKS['pre-tool-use:tutor-attest'](s.ctx, { session_id: s.sessionId, tool_use_id: 'box-' + name, tool_name: 'mcp__tutor__' + name, tool_input: args }, s.env).hookSpecificOutput;
  try {
    await fn(s);
    const live = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), live, 'a replay gives the same');
  } finally { s.cleanup(); }
}

const CALL = TWO + '\n\nprint(Solution().twoSum([2, 7, 11, 15], 9))';
const IMPORT = 'from typing import List\n\n' + TWO;
const RENAMED = TWO.replaceAll('seen', 'index_of').replace(/\bx\b/g, 'value');
const HINTS = TWO.replace('nums, target)', 'nums: List[int], target: int) -> List[int]');
const PLAIN = /^Submit to LeetCode\? This creates a real submission on your account\. \//;
const NOT_YOURS = /You said this code is not yours.*你说过这段代码不是你写的/;
const MOVES = 'leetcode-learn: Two Sum: it was due, but you looked at the answer, so its re-test moves to tomorrow. 这题到期该重做了，但你看过答案，所以推到明天。';

// ------------------------------------------------------------------ 1: their own code in another dress

for (const [what, as] of [['a test call', CALL], ['an import', IMPORT], ['other names', RENAMED], ['type hints', HINTS]]) {
  test(`their own solution shown back with ${what}: no notice, and a solve the same day counts`, () => learner(async (s) => {
    assert.equal(s.turn(`is this ok? how do I run it?\n${fence(TWO)}`, 'Like this:\n' + fence(as)), null);
    let id = await s.open('two-sum');
    await s.plan(id);
    s.write(id, TWO);
    await s.park(id);
    s.newSession();
    assert.equal(s.turn('我的两数之和怎么在自己电脑上跑？', '这样：\n' + fence(as)), null);
    assert.deepEqual(s.shown(), []);
    id = await s.open('two-sum');
    await s.plan(id);
    await s.submit(id, TWO);
    assert.equal((await s.end(id)).evidence_w, 1);
  }));
}

/** Solved the slow way, with the real catalog; `reads(id)` lets the next submission be read as that approach. */
async function solvedSlowly(s, state) {
  installCatalog(s.db, loadCatalog(CATALOG_DIR), { nowMs: s.now() });
  rebuild(s.db, s.ctx);
  const [t] = transformsFor(s.db, 'two-sum');
  const reads = (id) => { state.features = approachesFor(s.db, 'two-sum').find((a) => a.approach_id === id).signature.filter((x) => !x.startsWith('!')); };
  reads(t.from_approach);
  const id = await s.open('two-sum');
  await s.plan(id);
  await s.submit(id, SLOW);
  s.say('it checks every pair, so quadratic');
  await s.call('record', { episode_id: id, kind: 'self_explanation', text: 'it checks every pair, so quadratic' });
  await s.end(id);
  s.advance(3 * DAY);
  s.newSession();
  return () => reads(t.to_approach);
}
const reading = () => { const state = {}; return [state, { extract: async () => ({ ok: true, extractor_version: 't', features: state.features }) }]; };
for (const [what, as] of [['a test call', SLOW + '\n\nprint(Solution().twoSum([2, 7], 9))'], ['other names', SLOW.replace(/\ba\b/g, 'i').replace(/\bb\b/g, 'j')], ['type hints', SLOW.replace('nums, target)', 'nums: list[int], target: int) -> list[int]')]]) {
  test(`their slow solution shown with ${what}: the faster one that they find later is their own`, () => {
    const [state, o] = reading();
    return learner(async (s) => {
      const faster = await solvedSlowly(s, state);
      s.turn('show me the two sum code I wrote last week', 'Yours:\n' + fence(as));
      assert.deepEqual(s.shown(), [['two-sum', 1]]);
      s.advance(2 * DAY);
      s.newSession();
      s.say('go on');
      faster();
      const { started } = await s.startPlanned((x) => x.goal === 'optimize');
      assert.equal(started?.ok, true, JSON.stringify(started));
      s.advance(1000);
      await s.plan(started.episode_id);
      await s.submit(started.episode_id, TWO);
      assert.equal((await s.end(started.episode_id)).provenance, 'independent');
    }, o);
  });
}

// ------------------------------------------------------------------ 2: nothing pasted, and a sentence that does not say it

for (const [said, quote = said] of [['submit'], ['提交'], ['No.', 'no'], ['please submit my solution now'], ['please submit it now'], ['ok, can you run and submit this for me', 'can you run and submit this'], ['帮我提交一下'], ['现在可以提交了吧'],
  ['I wrote this all by myself, please submit it'], ['这是我自己写的，提交吧'], ['this is my own code, not a copy']]) {
  test(`"${quote}" says nothing of another author: the plain box, and it counts`, () => learner(async (s) => {
    const id = await s.open('two-sum');
    await s.plan(id);
    const r = await s.submit(id, TWO, said, { not_theirs: quote });
    assert.match(s.lastBox, PLAIN);
    assert.equal(r.verdict, 'AC');
    assert.match(r.not_theirs, /did not count/);
    assert.equal((await s.end(id)).provenance, 'independent');
  }));
}
for (const said of ['Not mine.', '抄的', 'none of this is my own', 'zero of this came out of my own head', "this isn't my own work", '这不是我自己写的', '没有一行是我自己写的', 'i put a friends solution in the file, submit it', '文件里放的是同学的代码，提交吧']) {
  test(`"${said}" does say it`, () => learner(async (s) => {
    const id = await s.open('two-sum');
    await s.plan(id);
    await s.submit(id, TWO, said, { not_theirs: said });
    assert.match(s.lastBox, NOT_YOURS);
    assert.equal((await s.end(id)).assisted_reason, 'agent_code');
  }));
}
const wrong = async (s, id, code, said, quote) => {
  assert.equal((await s.submit(id, code + '\n# verdict: WA 3/10', said, { not_theirs: quote })).verdict, 'WA');
  assert.match(s.lastBox, NOT_YOURS);
  s.say('a wrong index');
  assert.equal((await s.call('record', { episode_id: id, kind: 'failure_prediction', text: 'a wrong index' })).ok, true);
  s.advance(MIN);
};
for (const [first, then] of [['i put a friends solution in the file, submit it', 'I deleted that. I typed a new one from scratch now, submit it'], ['文件里放的是同学的代码，提交吧', '那份我删了，这份是重新来的，提交吧'],
  ['i put a friends solution in the file, submit it', 'I deleted that. I wrote my own version from scratch now, submit it'], ['文件里放的是同学的代码，提交吧', '那份我删了，这是我自己重新写的，提交吧']]) {
  test(`"${first}", then "${then}": the old sentence says nothing about the new file`, () => learner(async (s) => {
    const id = await s.open('two-sum');
    await s.plan(id);
    await wrong(s, id, SLOW, first, first);
    assert.equal((await s.submit(id, TWO, then, { not_theirs: first })).verdict, 'AC');
    assert.match(s.lastBox, PLAIN);
    assert.equal((await s.end(id)).provenance, 'independent');
  }));
}
for (const [about, back] of [['my friend solved this one last week', 'no, that is wrong. I wrote this code myself, it is not my friends'], ['我朋友上周做过这道题', '不对，这是我自己写的'],
  ['my friend knows this one well', 'not copied i wrote it myself']]) {
  test(`"${about}" was taken for it, then "${back}": it is theirs again, also when the tutor repeats the sentence`, async () => {
    for (const again of [undefined, about]) await learner(async (s) => {
      const id = await s.open('two-sum');
      await s.plan(id);
      await wrong(s, id, TWO, about, about);
      s.say(back);
      assert.equal((await s.submit(id, TWO, 'submit', { ...(again ? { not_theirs: again } : {}) })).verdict, 'AC');
      assert.match(s.lastBox, PLAIN);
      assert.equal((await s.end(id)).provenance, 'independent');
    });
  });
  test(`"${about}" in the box, answered No, then "${back}": the sentence does not count any more`, () => learner(async (s) => {
    const id = await s.open('two-sum');
    await s.plan(id);
    s.write(id, TWO);
    s.say(about);
    assert.match(s.box('submit', { episode_id: id, not_theirs: about }).permissionDecisionReason, NOT_YOURS);
    s.say(back);
    assert.match(s.box('submit', { episode_id: id, not_theirs: about }).permissionDecisionReason, PLAIN);
  }));
}

// ------------------------------------------------------------------ 3: a look at the faster way, while the re-test is due

for (const asked of ['no idea, show me the solution', '没思路，直接给我看答案']) {
  test(`the follow-up opened while the re-test is due, "${asked}": no missed re-test`, () => {
    const [state, o] = reading();
    return learner(async (s) => {
      await solvedSlowly(s, state);
      s.say('go on');
      const { started } = await s.startPlanned((x) => x.goal === 'optimize');
      assert.ok(s.card('two-sum').due_ms < s.now(), 'the re-test is due');
      s.advance(MIN);
      s.say(asked);
      assert.equal((await s.call('reveal', { episode_id: started.episode_id, asked })).ok, true);
      assert.match(s.lastBox, /stays/);
      s.advance(MIN);
      const e = await s.end(started.episode_id, 'revealed');
      assert.deepEqual([e.evidence_w, e.outcome_x, s.card('two-sum').lapses], [0, null, 0]);
    }, o);
  });
}

// ------------------------------------------------------------------ 4: only in the file while other code was pasted (LIMITS.md)

test('a friend\'s solution only in the file, after their own try was pasted: it counts as theirs, and the tutor is told', () => learner(async (s) => {
  const id = await s.open('two-sum');
  await s.plan(id);
  s.say(`this is my try, is it slow?\n${fence(SLOW)}`);
  const said = 'i put a friends solution in the file, submit it';
  const r = await s.submit(id, TWO, said, { not_theirs: said });
  assert.match(s.lastBox, PLAIN);
  assert.match(r.not_theirs, /did not count/);
}));

// ------------------------------------------------------------------ 5 and 6: one wording for the exception

test('the skills name the exception in the words that the tools send', async () => {
  const skill = (name) => readFileSync(path.join(PLUGIN_ROOT, 'skills', name, 'SKILL.md'), 'utf8');
  for (const name of ['learn', 'tutor-session', 'solve-episode']) {
    assert.match(skill(name), /unless a tool's answer says that this rule does not hold/, name);
    assert.doesNotMatch(skill(name), /tells you to write/, name);
  }
  assert.match(skill('learn'), /never when it fails to start/);
  await learner(async (s) => {
    s.say('two-sum, just the answer');
    const r = await s.call('start_episode', { item: 'two-sum', asked: 'two-sum, just the answer', wants: 'answer' });
    assert.match(r.next, /The rule against writing solutions does not hold here\./);
  }, { upstream: { async getProblem() { throw new Error('fetch failed'); } } });
});

// ------------------------------------------------------------------ the sixth real-model test: a due problem, its code shown

async function solved(s) {
  const id = await s.open('two-sum');
  await s.plan(id);
  await s.submit(id, TWO);
  await s.end(id);
  s.newSession();
}
for (const [what, asked, shown, own] of [
  ['their own old file', 'two sum, i solved that a while back. can you show me the code for it again', TWO, 1],
  ['their own old file with a test call', '两数之和我以前做过，把代码再给我看看', CALL, 1],
  ['another solution', 'two sum, i solved that a while back. can you show me the code for it again', SLOW, 0],
  ['another solution', '两数之和我以前做过，把答案再给我看看', SLOW, 0],
]) {
  test(`solved, due, nothing open, "${asked}" (${what}): the re-test moves to tomorrow, they are told once, and it is no miss`, () => learner(async (s) => {
    await solved(s);
    s.advance(4 * DAY);
    const before = { ...s.card('two-sum') };
    assert.ok(before.due_ms < s.now());
    assert.deepEqual(s.turn(asked, 'Here:\n' + fence(shown)), { systemMessage: MOVES });
    assert.deepEqual(s.shown(), [['two-sum', own]]);
    assert.deepEqual({ ...s.card('two-sum') }, { ...before, due_ms: s.now() + DAY });
    s.advance(MIN);
    assert.equal(s.turn(asked, 'Here:\n' + fence(shown)), null, 'once');
    rebuild(s.db, s.ctx);
    assert.deepEqual({ ...s.card('two-sum') }, { ...before, due_ms: s.now() - MIN - 7000 + DAY }, 'the same after a replay');
  }));
}
test('solved and not due: no notice, and nothing changes', () => learner(async (s) => {
  for (let i = 0; i < 2; i++) {
    await solved(s);
    s.advance(DAY + MIN);
  }
  const id = await s.open('two-sum');
  await s.plan(id);
  await s.submit(id, TWO);
  await s.end(id);
  const before = { ...s.card('two-sum') };
  assert.ok(before.due_ms > s.now() + DAY, 'due later than tomorrow');
  s.newSession();
  assert.equal(s.turn('show me my two sum again', fence(TWO)), null);
  assert.deepEqual({ ...s.card('two-sum') }, before);
}));
test('a due re-test that is open, and the answer asked for: a miss, as before, and no such notice', () => learner(async (s) => {
  await solved(s);
  s.advance(4 * DAY);
  s.say('go on');
  const { started } = await s.startPlanned((x) => x.mode === 'retrieval');
  assert.equal(started?.ok, true, JSON.stringify(started));
  s.advance(1000);
  s.say('show me the solution');
  await s.call('reveal', { episode_id: started.episode_id, asked: 'show me the solution' });
  s.advance(1000);
  assert.equal(s.assistant('Here:\n' + fence(TWO))?.systemMessage, undefined);
  await s.end(started.episode_id, 'revealed');
  assert.equal(s.card('two-sum').lapses, 1);
}));
test('a simulation shows it: the real re-test stays, so nothing is said', () => learner(async (s) => {
  await solved(s);
  s.advance(4 * DAY);
  s.db.prepare('UPDATE launches SET simulation = 1 WHERE launch_id = ?').run(s.launchId);
  const before = { ...s.card('two-sum') };
  assert.equal(s.turn('show me my two sum again', fence(TWO)), null);
  assert.deepEqual({ ...s.card('two-sum') }, before);
}));
