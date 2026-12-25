// The inputs of the last review of 0.3.1: what the tutor wrote is told from what the learner wrote line by line, a short
// word is no quote, a due re-test is no look, and a box left open does not end the attempt it asks about.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, fakeProblem, DAY, MIN } from './harness.js';
import { HOOKS } from '../../dist/lib/hooks.js';
import { approachShownOnItem } from '../../dist/lib/evidence.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';

const HOUR = 60 * MIN;
const fence = (code) => '```python\n' + code + '\n```';
const TWO = `class Solution:
    def twoSum(self, nums, target):
        seen = {}
        for i, x in enumerate(nums):
            if target - x in seen:
                return [seen[target - x], i]
            seen[x] = i
        return []`;
const WRONG = TWO.replaceAll('target - x', 'target + x');
const SLOW = `class Solution:
    def twoSum(self, nums, target):
        n = len(nums)
        for a in range(n):
            for b in range(a + 1, n):
                if nums[a] + nums[b] == target:
                    return [a, b]
        return None`;
const TOPK = `class Solution:
    def topKFrequent(self, nums, k):
        count = {}
        for x in nums:
            count[x] = count.get(x, 0) + 1
        buckets = [[] for _ in range(len(nums) + 1)]
        for x, c in count.items():
            buckets[c].append(x)
        out = []
        for c in range(len(buckets) - 1, 0, -1):
            for x in buckets[c]:
                out.append(x)
                if len(out) == k:
                    return out`;
const HALF = TOPK.split('\n').slice(0, 9).join('\n') + '\n        # stuck: how do I read them back?\n        return []';
const SIGNATURE = { 'two-sum': 'twoSum(self, nums: List[int], target: int) -> List[int]', 'top-k-frequent-elements': 'topKFrequent(self, nums: List[int], k: int) -> List[int]' };
const problem = (slug) => { const p = fakeProblem(slug); if (SIGNATURE[slug]) p.codeSnippets[0].code = `class Solution:\n    def ${SIGNATURE[slug]}:\n        `; return p; };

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

// ------------------------------------------------------------------ 1: their attempt, and the answer that is mostly the same

for (const [what, slug, begun, answer] of [['one wrong line', 'two-sum', WRONG, TWO], ['the first half', 'top-k-frequent-elements', HALF, TOPK]]) {
  for (const [lang, asked] of [['en', `just show me the answer to ${slug}`], ['zh', `${slug} 直接给我答案`]]) {
    test(`their file had ${what}, and the tutor writes the whole: that is the answer (${lang})`, () => learner(async (s) => {
      let id = await s.open(slug);
      await s.plan(id);
      s.write(id, begun);
      await s.park(id);
      assert.match(s.turn(asked, 'Here:\n' + fence(answer))?.systemMessage ?? '', /you saw the answer/);
      assert.deepEqual(s.shown(), [[slug, 0]]);
      id = await s.open(slug);
      await s.plan(id);
      assert.equal((await s.submit(id, answer)).verdict, 'AC');
      assert.equal((await s.end(id)).evidence_w, 0);
    }));
    test(`they had pasted ${what}, and the tutor writes the whole: that is the answer (${lang})`, () => learner(async (s) => {
      s.turn(`${lang === 'en' ? 'this is how far I got' : '我只写到这里'}\n${fence(begun)}\n${asked}`, 'Here:\n' + fence(answer));
      assert.deepEqual(s.shown(), [[slug, 0]]);
    }));
  }
}

test('LeetCode is down and the tutor is told to write one: it is recorded over the half-written file', () => {
  let down = false;
  return learner(async (s) => {
    const id = await s.open('top-k-frequent-elements');
    await s.plan(id);
    s.write(id, HALF);
    await s.park(id);
    s.restart();
    down = true;
    const asked = 'just show me the answer to top-k-frequent-elements';
    s.say(asked);
    const r = await s.call('start_episode', { item: 'top-k-frequent-elements', asked, wants: 'answer' });
    assert.equal(r.ok, true);
    assert.match(r.next, /Write a full solution of your own now/);
    s.advance(1000);
    s.assistant('My own:\n' + fence(TOPK));
    assert.deepEqual(s.shown(), [['top-k-frequent-elements', 0]]);
  }, { upstream: { async getProblem(slug) { if (down) throw new Error('fetch failed'); return problem(slug); } } });
});

test('solved the slow way: a faster version beside theirs in one block counts as shown', () => learner(async (s) => {
  const id = await s.open('two-sum');
  await s.plan(id);
  await s.submit(id, SLOW);
  await s.end(id);
  s.advance(2 * DAY);
  s.turn('show me a faster version of two sum next to mine', fence('# yours\n' + SLOW + '\n\n# faster\n' + TWO));
  assert.ok(approachShownOnItem(s.db, 'two-sum', new Set(['x']), 1e9));
}));

const spaced = (c) => c.split('\n').map((l) => l.replace(' = ', '  =  ')).join('\n\n');
const noClass = (c) => c.split('\n').slice(1).join('\n').replace(/^ {4}/gm, '').replace('self, ', '');
for (const [what, as] of [['as it is', (c) => c], ['without the class line', noClass], ['with other spacing', spaced]]) {
  test(`their own code shown ${what} leaves no record, from the file or from a message`, () => learner(async (s) => {
    const id = await s.open('two-sum');
    await s.plan(id);
    s.write(id, SLOW);
    await s.park(id);
    assert.equal(s.turn('show me my code for two sum', fence(as(SLOW)))?.systemMessage, undefined);
    s.turn(`does this look fine?\n${fence(TWO)}`, 'Yours:\n' + fence(as(TWO)));
    s.turn(`这样写行吗？\n\n${TWO}`, '你的代码：\n' + fence(as(TWO)));
    assert.deepEqual(s.shown(), []);
  }));
}
for (const [what, begun] of [['by its indentation', TWO.replace('            seen[x] = i', '        seen[x] = i')], ['by taking a line out', TWO.replace('            seen[x] = i', '            seen[x] = i\n            break')]]) {
  test(`their file repaired only ${what} is the answer`, () => learner(async (s) => {
    const id = await s.open('two-sum');
    await s.plan(id);
    s.write(id, begun);
    await s.park(id);
    s.turn('just show me the answer to two sum', fence(TWO));
    assert.deepEqual(s.shown(), [['two-sum', 0]]);
  }));
}

// ------------------------------------------------------------------ 2 and 3: what counts as their sentence

const MINE = { en: 'here is what I have now, please submit it', zh: '这是我现在写的，帮我提交一下' };
for (const [lang, said] of Object.entries(MINE)) {
  for (const quote of ['no', 'n', 'None', 'N/A', 'the', 'return', 'return None', 'for a in range', 'return [a, b]', ...(lang === 'zh' ? ['我', '提交', '现在写'] : ['please', 'I have'])]) {
    test(`"${quote}" is no sentence of theirs: their own code stays theirs (${lang})`, () => learner(async (s) => {
      const id = await s.open('two-sum');
      await s.plan(id);
      const r = await s.submit(id, SLOW, `${said}:\n${fence(SLOW)}`, { not_theirs: quote });
      assert.equal(r.verdict, 'AC', JSON.stringify(r));
      assert.doesNotMatch(r.next, /somewhere else/);
      assert.equal((await s.end(id)).provenance, 'independent');
    }));
  }
}
for (const [said, quote] of [['Not mine.', 'not mine'], ['不是我写的', '不是我写的'], ['抄的', '抄的'], ['so my coworker sent me this one lol', 'my coworker sent me'], ['哦对了这个是同事甩给我的一份', '同事甩给我的']]) {
  test(`"${quote}" from "${said}" is enough`, () => learner(async (s) => {
    const id = await s.open('two-sum');
    await s.plan(id);
    s.say(`${said}\n${fence(SLOW)}`);
    await s.submit(id, SLOW, 'submit', { not_theirs: quote });
    assert.equal((await s.end(id)).assisted_reason, 'agent_code');
  }));
}
for (const [lang, asked, own] of [['en', 'submit it, that one is from a friend at work', 'I threw it away. This is my own version:'], ['zh', '提交吧，这份是同事给我的', '那份我不要了，这是我自己写的：']]) {
  test(`the first version was copied, the second they call their own: the old sentence says nothing about it (${lang})`, () => learner(async (s) => {
    const id = await s.open('two-sum');
    await s.plan(id);
    s.say(fence(SLOW));
    assert.equal((await s.submit(id, SLOW + '\n# verdict: WA 3/10', asked, { not_theirs: asked })).verdict, 'WA');
    s.say('it is too slow');
    await s.call('record', { episode_id: id, kind: 'failure_prediction', text: 'it is too slow' });
    s.advance(MIN);
    s.say(`${own}\n${fence(TWO)}`);
    assert.equal((await s.submit(id, TWO, 'submit', { not_theirs: asked })).verdict, 'AC');
    assert.equal((await s.end(id)).provenance, 'independent');
  }));
}

// ------------------------------------------------------------------ 4: a due re-test that was set aside before it was due

async function dueAfterALook(s) {
  for (let i = 0; i < 2; i++) {
    const id = await s.open('two-sum');
    await s.plan(id);
    await s.submit(id, TWO);
    await s.end(id);
    s.advance(DAY + MIN);
  }
  await s.park(await s.open('two-sum'));
  s.advance(5 * DAY);
  assert.ok(s.card('two-sum').due_ms < s.now(), 'it is due');
  return s.card('two-sum').lapses;
}
for (const asked of ['I want two-sum, just show me the answer', '两数之和 two-sum 直接给我答案']) {
  test(`looked at and set aside, due since: "${asked}" is a missed re-test`, () => learner(async (s) => {
    const lapses = await dueAfterALook(s);
    const id = await s.open('two-sum', asked);
    assert.equal((await s.call('reveal', { episode_id: id, asked })).ok, true);
    assert.doesNotMatch(s.lastBox, /stays/);
    s.advance(1000);
    await s.end(id, 'revealed');
    assert.deepEqual([s.card('two-sum').lapses, s.card('two-sum').interval_days], [lapses + 1, 1]);
  }));
}
test('looked at and set aside, due since: time running out is a missed re-test', () => learner(async (s) => {
  const lapses = await dueAfterALook(s);
  const id = await s.open('two-sum');
  await s.plan(id);
  s.advance(HOUR);
  await s.end(id, 'timeout');
  assert.equal(s.card('two-sum').lapses, lapses + 1);
}));

// ------------------------------------------------------------------ 5: the box left open

for (const hours of [2, 5, 11.99]) {
  test(`submit, yes after ${hours} hours: it is handed in, and the time at the box is no effort`, () => learner(async (s) => {
    const id = await s.open('two-sum');
    await s.plan(id);
    s.write(id, TWO);
    s.say('submit');
    const { updatedInput } = s.box('submit', { episode_id: id });
    s.advance(hours * HOUR);
    assert.equal((await s.call('submit', updatedInput, { attest: false })).verdict, 'AC');
    const e = await s.end(id);
    assert.deepEqual([e.outcome, e.provenance, e.attested_all, e.timed_indep_ac], ['solved_unconsolidated', 'independent', 1, 1]);
    assert.ok(e.active_s < 10 * 60, String(e.active_s));
  }));
  test(`reveal, yes after ${hours} hours: it is shown`, () => learner(async (s) => {
    const id = await s.open('two-sum');
    s.say('show me the solution');
    const { updatedInput } = s.box('reveal', { episode_id: id, asked: 'show me the solution' });
    s.advance(hours * HOUR);
    const r = await s.call('reveal', updatedInput, { attest: false });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal((await s.end(id, 'revealed')).outcome, 'revealed');
  }));
}
test('after 12.1 hours the yes is too old, and without one the clock closes it as before', () => learner(async (s) => {
  let id = await s.open('two-sum');
  await s.plan(id);
  s.write(id, TWO);
  s.say('submit');
  const { updatedInput } = s.box('submit', { episode_id: id });
  s.advance(12.1 * HOUR);
  assert.equal((await s.call('submit', updatedInput, { attest: false })).ok, false);
  assert.equal(s.events('submission').length, 0);
  s.advance(DAY);
  id = await s.open('two-sum');
  s.advance(3 * HOUR);
  assert.equal((await s.call('submit', { episode_id: id }, { attest: false })).ok, false);
  assert.equal(s.ep(id).outcome, 'abandoned');
}));

// ------------------------------------------------------------------ 6: titles with signs in them

for (const title of ['Pow(x, n)', 'Insert Delete GetRandom O(1)', 'Insert Delete GetRandom O(1) - Duplicates allowed']) {
  test(`"${title}" opens by its title`, () => learner(async (s) => {
    s.advance(3000);
    s.say(`I want ${title}`);
    const r = await s.call('start_episode', { item: title, asked: `I want ${title}` });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(s.db.prepare('SELECT title FROM items WHERE slug = ?').get(s.ep(r.episode_id).slug).title, title);
  }));
}
