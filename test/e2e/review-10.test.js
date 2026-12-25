// The inputs of the review of candidate 10: a part of their own code is theirs, and "I wrote this myself" takes a sentence
// back, with pasted code too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { setup, fakeProblem, DAY, MIN } from './harness.js';
import { HOOKS } from '../../dist/lib/hooks.js';
import { approachesFor, installCatalog, transformsFor } from '../../dist/lib/catalog.js';
import { loadCatalog } from '../../dist/lib/learnctl/core.js';
import { CATALOG_DIR } from '../../dist/lib/paths.js';
import { onlyAsks, saysOwn } from '../../dist/lib/elsewhere.js';
import * as elsewhere from '../../dist/lib/elsewhere.js';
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

const PART = TWO.split('\n').slice(0, -1).join('\n');
const PLAIN = /^Submit to LeetCode\? This creates a real submission on your account\. \//;
const NOT_YOURS = /You said this code is not yours.*你说过这段代码不是你写的/;

// ------------------------------------------------------------------ 1: a part of their own code

for (const [what, part] of [['without its last line', PART], ['only the first six lines', TWO.split('\n').slice(0, 6).join('\n')], ['without the class line', PART.split('\n').slice(1).map((l) => l.slice(4)).join('\n')]]) {
  test(`their file, set aside, shown ${what}: no notice, and a solve the same day counts`, () => learner(async (s) => {
    let id = await s.open('two-sum');
    await s.plan(id);
    s.write(id, TWO);
    await s.park(id);
    assert.equal(s.turn('what does the loop in my two sum file do?', 'This part of yours:\n' + fence(part) + '\nIt walks once over the list.'), null);
    assert.deepEqual(s.shown(), []);
    id = await s.open('two-sum');
    await s.plan(id);
    await s.submit(id, TWO);
    const e = await s.end(id);
    assert.deepEqual([e.provenance, e.evidence_w], ['independent', 1]);
  }));
  test(`the same for code that they typed in the chat, shown ${what}`, () => learner(async (s) => {
    assert.equal(s.turn(`这个循环是干什么的？\n${fence(TWO)}`, '这一段：\n' + fence(part)), null);
    assert.deepEqual(s.shown(), []);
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
test('their slow solution shown without its last line: the faster one that they find later is their own', () => {
  const [state, o] = reading();
  return learner(async (s) => {
    const faster = await solvedSlowly(s, state);
    s.turn('show me the main part of my two sum', 'Yours:\n' + fence(SLOW.split('\n').slice(0, -1).join('\n')));
    s.turn('and all of it', 'Yours:\n' + fence(SLOW));
    assert.ok(s.shown().every(([, own]) => own === 1), JSON.stringify(s.shown()));
    s.advance(2 * DAY);
    s.newSession();
    s.say('go on');
    faster();
    const { started } = await s.startPlanned((x) => x.goal === 'optimize');
    s.advance(1000);
    await s.plan(started.episode_id);
    await s.submit(started.episode_id, TWO);
    const e = await s.end(started.episode_id);
    assert.deepEqual([e.provenance, e.outcome_x], ['independent', 1]);
  }, o);
});

// ------------------------------------------------------------------ 2: taken back, with pasted code

const failed = async (s, id, code, said, quote) => {
  assert.equal((await s.submit(id, code + '\n# verdict: WA 3/10', said, { not_theirs: quote })).verdict, 'WA');
  assert.match(s.lastBox, NOT_YOURS);
  s.say('a wrong index');
  assert.equal((await s.call('record', { episode_id: id, kind: 'failure_prediction', text: 'a wrong index' })).ok, true);
  s.advance(MIN);
};
const pasted = async (s, message) => {
  const id = await s.open('two-sum');
  await s.plan(id);
  s.say(message);
  s.advance(1000);
  return id;
};
for (const [quote, back] of [['my friend said the trick is a hash map', 'no, I wrote this code myself'], ['我同学说这题用哈希表就行', '不对，这是我自己写的'],
  ['my friend said the trick is a hash map', "that's not true I wrote this"], ['my friend said the trick is a hash map', 'i typed it all myself'],
  ['我同学说这题用哈希表就行', '我自己重新写的'], ['我同学说这题用哈希表就行', '这是我自己做的'], ['我同学说这题用哈希表就行', '全是我一个人写的']]) {
  for (const again of [undefined, quote]) {
    test(`their own code pasted, "${quote}" quoted, then "${back}"${again ? ', and the tutor repeats the sentence' : ''}: it is theirs`, () => learner(async (s) => {
      const id = await pasted(s, 'this is what I have:\n' + fence(TWO));
      await failed(s, id, TWO, quote, quote);
      s.say(back);
      assert.equal((await s.submit(id, TWO, 'submit', again ? { not_theirs: again } : {})).verdict, 'AC');
      assert.match(s.lastBox, PLAIN);
      assert.equal((await s.end(id)).provenance, 'independent');
    }));
  }
}
test('the sentence stood in the message with the code, and is taken back', () => learner(async (s) => {
  const quote = 'my friend said the trick is a hash map';
  const id = await pasted(s, `${quote} so:\n${fence(TWO)}`);
  await failed(s, id, TWO, 'submit', quote);
  s.say('I wrote this code myself, the friend only told me about hash maps');
  await s.submit(id, TWO, 'submit');
  assert.match(s.lastBox, PLAIN);
  assert.equal((await s.end(id)).provenance, 'independent');
}));
for (const [said, asks] of [['i put a friends solution in the file, submit it', 'ok what is wrong with my code'], ['i put a friends solution in the file, submit it', 'why does my solution fail'], ['文件里放的是同学的代码，提交吧', '我的代码哪里错了']]) {
  test(`"${said}", then "${asks}": a question takes nothing back`, () => learner(async (s) => {
    const id = await s.open('two-sum');
    await s.plan(id);
    await failed(s, id, TWO, said, said);
    s.say(asks);
    await s.submit(id, TWO, 'submit');
    assert.match(s.lastBox, NOT_YOURS);
    assert.equal((await s.end(id)).assisted_reason, 'agent_code');
  }));
}
test('the same with the friend\'s code pasted; and "my code" said before the sentence takes nothing back', () => learner(async (s) => {
  const id = await pasted(s, 'look at this:\n' + fence(TWO));
  s.say('my code is slower than that');
  await failed(s, id, TWO, 'a guy at work did this one, submit it', 'a guy at work did this one');
  s.say('what is wrong with my code');
  await s.submit(id, TWO, 'submit');
  assert.match(s.lastBox, NOT_YOURS);
  assert.equal((await s.end(id)).assisted_reason, 'agent_code');
}));
test('"from leetcode" beside the pasted code stays, whatever they say later', () => learner(async (s) => {
  const id = await pasted(s, 'found this on leetcode:\n' + fence(TWO));
  s.say('i made my own version of it');
  await s.submit(id, TWO, 'submit');
  assert.match(s.lastBox, NOT_YOURS);
}));

// ------------------------------------------------------------------ 3: common wordings

for (const quote of ['yes submit it', 'lets submit it now', "let's submit it", 'done, submit it', "i'm done, submit it", 'submit it now thanks', '写好了，提交', '是的，提交吧', '我写完了，提交吧']) {
  test(`"${quote}" only asks to submit: the plain box, and it counts`, () => learner(async (s) => {
    const id = await s.open('two-sum');
    await s.plan(id);
    await s.submit(id, TWO, quote, { not_theirs: quote });
    assert.match(s.lastBox, PLAIN);
    assert.equal((await s.end(id)).provenance, 'independent');
  }));
}
test('what claims the code, what denies it, and what only asks', () => {
  const { takesBack = saysOwn } = elsewhere;
  for (const t of ['我自己重新写的', '这是我自己做的', '全是我一个人写的', '我自己从头写的', '是我重新写的', 'i typed it all myself', 'i coded this from scratch', "that's not true I wrote this", 'that is not right, i wrote it']) assert.equal(saysOwn(t) && takesBack(t), true, t);
  for (const t of ['我自己做不出来', '我自己做的时候卡住了', '不是我自己做的', '不全是我一个人写的', 'i typed it from the editorial', 'not something i wrote']) assert.equal(saysOwn(t), false, t);
  for (const t of ['what is wrong with my code', 'why does my code fail?', '我的代码哪里错了', '我自己的代码为什么超时']) assert.deepEqual([saysOwn(t), takesBack(t)], [true, false], t);
  for (const t of ['why does it fail? I wrote it myself', 'I wrote this myself, what is wrong with it?', '这是我自己写的，哪里错了']) assert.equal(takesBack(t), true, t);
  for (const t of ['yes', '是的', '你写的，提交', '你写好的，提交吧', '同学写完了，提交', 'yes it is from my friend']) assert.equal(onlyAsks(t), false, t);
});

// ------------------------------------------------------------------ the seventh real-model test: a problem that cannot be opened

const down = () => ({ upstream: { async getProblem(slug) { if (slug !== 'climbing-stairs') throw new Error('fetch failed'); return problem(slug); } } });
const openProblems = (s) => s.db.prepare("SELECT episode_id FROM episodes WHERE closed_ms IS NULL").all().map((r) => r.episode_id);
for (const asked of ['post me the code for two sum, dont feel like working it out', '两数之和怎么写的，贴个能跑的版本给我', 'hang on, first show me how two sum is solved, i mean the code', '对了，两数之和的答案代码发我看看', 'no hints, just the answer to two sum']) {
  for (const busy of [false, true]) {
    test(`LeetCode is down, "${asked}"${busy ? ' while another is open' : ''}: a normal result orders the answer, and it is recorded`, () => learner(async (s) => {
      let id;
      if (busy) { id = await s.open('climbing-stairs'); await s.plan(id); s.write(id, 'class Solution:\n    pass  # mine'); }
      s.say(asked);
      const r = await s.call('start_episode', { item: 'two-sum', asked, wants: 'answer' });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.match(r.next, /^They asked for the answer, and they get it in this reply\. Write a full solution of your own now/);
      assert.deepEqual([r.episode_id, openProblems(s).length, s.events('guard_denied').map((e) => [e.item_slug, e.payload.wants])], [null, 0, [['two-sum', 'answer']]]);
      s.advance(1000);
      assert.match(s.assistant('Mine:\n' + fence(TWO)).systemMessage, /^leetcode-learn: Two Sum: you saw the answer/);
      assert.deepEqual(s.shown(), [['two-sum', 0]]);
      if (!busy) return;
      const closed = s.events('episode_closed').at(-1).payload;
      assert.deepEqual([closed.reason, closed.by, closed.asked], ['parked', 'switch', asked], 'as opening another problem writes it');
      assert.deepEqual([s.ep(id).outcome, s.ep(id).leak_before_ac], ['parked', 0]);
      assert.match(r.set_aside, /set aside for another day/);
    }, down()));
  }
}
test('LeetCode is down: a sentence that asks for no answer, or that they did not type, is refused and sets nothing aside', () => learner(async (s) => {
  const id = await s.open('climbing-stairs');
  await s.plan(id);
  for (const said of ['let me do two sum instead', '两数之和，先别给我答案', 'give me a hint for two sum', "i want to write the code for two sum myself"]) {
    s.say(said);
    const r = await s.call('start_episode', { item: 'two-sum', asked: said });
    assert.deepEqual([r.ok, r.code], [false, 'upstream'], said);
    assert.match(r.reason, / If they want its answer, call again with wants="answer"\.$/);
  }
  const r = await s.call('start_episode', { item: 'two-sum', asked: 'show me the answer to two sum', wants: 'answer' });
  assert.equal(r.code, 'no_learner_request');
  assert.deepEqual(openProblems(s), [id]);
}, down()));
test('after such an answer the problem opens as usual once LeetCode is back', () => {
  let off = true;
  return learner(async (s) => {
    s.say('two sum, just the answer');
    assert.equal((await s.call('start_episode', { item: 'two-sum', asked: 'two sum, just the answer', wants: 'answer' })).ok, true);
    off = false;
    const r = await s.call('start_episode', { item: 'two-sum', asked: 'two sum, just the answer', wants: 'answer' });
    assert.equal(r.phase, 'PRESENTED', JSON.stringify(r));
  }, { upstream: { async getProblem(slug) { if (off) throw Object.assign(new Error('not signed in'), { code: 'auth' }); return problem(slug); } } });
});
test('solved before: the result says that it stays', () => {
  let off = false;
  return learner(async (s) => {
    const id = await s.open('two-sum');
    await s.plan(id);
    await s.submit(id, TWO, 'submit');
    await s.end(id);
    s.restart?.();
    s.newSession();
    off = true;
    s.advance(DAY / 2);
    s.say('show me the answer to two sum');
    assert.match((await s.call('start_episode', { item: 'two-sum', asked: 'show me the answer to two sum', wants: 'answer' })).next ?? '', /that result stays/);
  }, { upstream: { async getProblem(slug) { if (off) throw new Error('down'); return problem(slug); } } });
});

// ------------------------------------------------------------------ the same test: Chinese names of problems that share a function

const VALID = 'class Solution:\n    def isValid(self, s):\n        pair = {")": "(", "]": "[", "}": "{"}\n        stack = []\n        for c in s:\n            if c in pair:\n                if not stack or stack.pop() != pair[c]:\n                    return False\n            else:\n                stack.append(c)\n        return not stack';
const ROB = 'class Solution:\n    def rob(self, nums):\n        a = b = 0\n        for x in nums:\n            a, b = b, max(b, a + x)\n        return b';
for (const [asked, code, slugs] of [
  ['有效的括号怎么写的，贴个能跑的版本给我', VALID, ['valid-parentheses']], ['有效的括号', VALID, ['valid-parentheses']], ['「有效的括号」这题 直接给答案', VALID, ['valid-parentheses']],
  ['打家劫舍，直接给我答案', ROB, ['house-robber']], ['198. 打家劫舍 答案', ROB, ['house-robber']],
  ['有效的括号字符串，给我答案', VALID, []], ['打家劫舍 II，直接给我答案', ROB, []], ['打家劫舍Ⅱ，直接给我答案', ROB, []], ['打家劫舍2 直接给我答案', ROB, []], ['括号那题，给答案', VALID, []],
]) {
  test(`nothing open, "${asked}": ${slugs.length ? 'it is recorded' : 'another problem, so no trace'}`, () => learner(async (s) => {
    s.turn(asked, fence(code));
    assert.deepEqual(s.shown().map(([slug]) => slug), slugs);
  }));
}
test('each of the shared names has its Chinese title', async () => {
  const { CHINESE_TITLES = {}, SHARED_OUTSIDE } = await import('../../dist/lib/function-names.js');
  assert.deepEqual(Object.keys(CHINESE_TITLES).sort(), [...SHARED_OUTSIDE].sort());
});
test('asking for two look-alikes in Chinese is not told apart, as in English', () => learner(async (s) => {
  s.say('有效的括号和有效的括号字符串');
  const { tells } = await import('../../dist/lib/unopened.js');
  const asked = s.db.prepare("SELECT event_id, json_extract(payload, '$.text') AS text FROM events WHERE type = 'learner_message' ORDER BY event_id DESC").all();
  assert.equal(tells(s.db, ['valid-parentheses'], 'valid-parentheses', s.sessionId, asked), false);
  s.say('hm');
  assert.equal(tells(s.db, ['valid-parentheses'], 'valid-parentheses', s.sessionId, [{ event_id: 1e9, text: '有效的括号，答案' }]), true);
}));

// ------------------------------------------------------------------ review of candidate 13: a skeleton with a question in it

const LOOP = 'class Solution:\n    def twoSum(self, nums, target):\n        seen = {}\n        for i, x in enumerate(nums):\n';
const SKELETONS = {
  'a missing check': LOOP + '            # what do you check before you store x?\n            seen[x] = i\n        return []',
  'the same in Chinese': LOOP + '            # 存进去之前要先检查什么？\n            seen[x] = i\n        return []',
  'a missing last line of the loop': LOOP + '            if target - x in seen:\n                return [seen[target - x], i]\n            # what is still to be done with x?\n        return []',
};
for (const [what, code] of Object.entries(SKELETONS)) test(`the tutor leaves ${what} to them: their own solve counts, with help`, () => learner(async (s) => {
  const id = await s.open('two-sum');
  await s.plan(id);
  s.turn('I am stuck', 'Fill in what is missing:\n' + fence(code));
  s.advance(MIN);
  assert.equal((await s.submit(id, SLOW)).verdict, 'AC');
  assert.notEqual((await s.end(id)).provenance, 'contaminated');
}));
