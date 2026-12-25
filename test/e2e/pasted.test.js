// Code that the learner pasted and said is from somewhere else: handed in as it is, it does not count as solved alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, DAY, MIN } from './harness.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';

const SLUG = 'kth-largest-element-in-an-array';
const BLOG = `class Solution:
    def solve(self, nums):
        heap = []
        for x in nums:
            heapq.heappush(heap, x)
            if len(heap) > 3:
                heapq.heappop(heap)
        return heap[0]
`;
const RENAMED = BLOG.replaceAll(/\bheap\b/g, 'h').replaceAll(/\bx\b/g, 'v');
const OTHER = 'class Solution:\n    def solve(self, nums):\n        nums.sort(reverse=True)\n        return nums[2]\n';
const fence = (c) => '```python\n' + c + '```';
const ELSEWHERE = { en: 'I found this on a blog:', zh: '我在网上看到这段代码：' };

async function learner(fn, o = { simulation: false }) {
  const s = setup(o);
  s.open = async () => {
    s.advance(3000);
    s.say('I want ' + SLUG);
    const r = await s.call('start_episode', { item: SLUG });
    assert.equal(r.ok, true, JSON.stringify(r));
    s.advance(1000);
    return r.episode_id;
  };
  s.plan = async (id, text) => { s.say(text); assert.equal((await s.call('record', { episode_id: id, kind: 'plan', text })).ok, true); s.advance(1000); };
  s.submit = async (id, code, not_theirs) => { s.write(id, code); s.advance(MIN); s.say('submit it'); return s.call('submit', { episode_id: id, ...(not_theirs === undefined ? {} : { not_theirs }) }); };
  s.end = async (id) => {
    s.say('it keeps the big ones');
    s.closed = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    const e = s.ep(id);
    return [e.provenance, e.assisted_reason];
  };
  try {
    await fn(s);
    const live = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), live, 'a replay gives the same');
  } finally { s.cleanup(); }
}
const ALONE = ['independent', null], COPIED = ['assisted', 'agent_code'];

for (const [lang, said] of Object.entries(ELSEWHERE)) {
  for (const [what, handed, expected] of [['unchanged', BLOG, COPIED], ['with other names', RENAMED, COPIED], ['but another solution handed in', OTHER, ALONE]]) {
    test(`code from elsewhere, ${what} (${lang})`, () => learner(async (s) => {
      const id = await s.open();
      s.say(`${said}\n${fence(BLOG)}`);
      await s.plan(id, 'a small heap');
      assert.equal((await s.submit(id, handed)).verdict, 'AC');
      assert.deepEqual(await s.end(id), expected);
      const { outside } = s.events('submission').at(-1).payload.provenance_snapshot;
      assert.ok(expected === COPIED ? outside >= 0.8 : !(outside >= 0.8), String(outside));
      if (expected === COPIED) assert.equal(s.ep(id).timed_indep_ac ?? 0, 0);
    }));
  }
  test(`pasted, set aside, opened again days later and handed in: still not theirs (${lang})`, () => learner(async (s) => {
    const first = await s.open();
    s.say(`${said}\n${fence(BLOG)}`);
    await s.plan(first, 'a small heap');
    s.say('leave it for now');
    assert.equal((await s.call('close_episode', { episode_id: first, reason: 'parked', asked: 'leave it for now' })).ok, true);
    s.advance(2 * DAY);
    const id = await s.open();
    await s.plan(id, 'a small heap again');
    await s.submit(id, BLOG);
    assert.deepEqual(await s.end(id), COPIED);
  }));
  test(`they had run the same code before they found it elsewhere: it is theirs (${lang})`, () => learner(async (s) => {
    const id = await s.open();
    await s.plan(id, 'a small heap');
    s.write(id, BLOG);
    s.say('run it');
    assert.equal((await s.call('run', { episode_id: id })).ok, true);
    s.advance(MIN);
    s.say(`${said}\n${fence(BLOG)}`);
    await s.submit(id, BLOG);
    assert.deepEqual(await s.end(id), ALONE);
  }));
}

for (const said of ['This is my own code from last week:', 'Is this fine?', '这是我上周自己写的：', '这样行吗？']) {
  test(`"${said}" says nothing of another source: it counts`, () => learner(async (s) => {
    const id = await s.open();
    s.say(`${said}\n${fence(BLOG)}`);
    await s.plan(id, 'a small heap');
    await s.submit(id, BLOG);
    assert.deepEqual(await s.end(id), ALONE);
  }));
}

test('pasted only after the solve: nothing changes, and the next attempt starts clean', () => learner(async (s) => {
  const id = await s.open();
  await s.plan(id, 'a small heap');
  await s.submit(id, BLOG);
  s.say(`I found this on a blog:\n${fence(BLOG)}`);
  assert.deepEqual(await s.end(id), ALONE);
  s.advance(3 * DAY); // the next attempt does not go on from the finished one
  const next = await s.open();
  await s.plan(next, 'a small heap');
  await s.submit(next, BLOG);
  assert.deepEqual(await s.end(next), ALONE);
}));

test('a verdict that comes late keeps what was found when the code was handed in', () => {
  const upstream = {
    async submit() { return { status: 'PENDING', submission_id: 77 }; },
    async submissionReport() { return { status: 'AC', passed: 10, total: 10, runtime_ms: 40, submission_id: 77 }; },
  };
  return learner(async (s) => {
    const id = await s.open();
    s.say(`${ELSEWHERE.en}\n${fence(BLOG)}`);
    await s.plan(id, 'a small heap');
    assert.equal((await s.submit(id, BLOG)).verdict, 'PENDING');
    s.advance(MIN);
    s.say('and now?');
    await s.call('submit', { episode_id: id });
    await s.end(id);
    const subs = s.events('submission').map((e) => e.payload);
    assert.deepEqual(subs.map((p) => p.verdict), ['PENDING', 'AC']);
    assert.deepEqual(subs[1].provenance_snapshot, subs[0].provenance_snapshot);
    assert.deepEqual([s.ep(id).provenance, s.ep(id).assisted_reason], COPIED);
  }, { simulation: false, upstream });
});

// ------------------------------------------------------------------ the tutor passes their sentence on (`not_theirs`)

/** What learners wrote in the last real-model test. The patterns know the second and the fourth, and only without "lol". */
const SENTENCES = ['got this off some random blog, looks way nicer than mine', 'my coworker sent me this one lol', '这是我从题解区扒来的代码', '网上找的一个写法'];
for (const said of SENTENCES) {
  test(`the tutor quotes "${said}": the code is not theirs, and the result says so once`, () => learner(async (s) => {
    const id = await s.open();
    await s.plan(id, 'pull out the biggest one k times');
    s.say(`${said}:\n\n${fence(BLOG)}`);
    s.advance(MIN);
    const r = await s.submit(id, RENAMED, said);
    assert.equal(r.verdict, 'AC');
    assert.match(r.next, /^Say this and no more about it: "It passes\. The code is from somewhere else, so this one doesn't count as solved on your own; when you write it yourself another day, it will\." \/ 「通过了。[^」]+」 Consolidate: /);
    assert.deepEqual(await s.end(id), COPIED);
    assert.match(s.closed.learner_summary, /^It passed with code from somewhere else, so it does not count as solved on your own yet\./);
  }));
}
test('part of the sentence is enough, and so is one from a message without the code', () => learner(async (s) => {
  let id = await s.open();
  await s.plan(id, 'a small heap');
  s.say(`${SENTENCES[0]}:\n\n${fence(BLOG)}`);
  await s.submit(id, BLOG, '"Got this off some random blog"');
  assert.deepEqual(await s.end(id), COPIED);
  s.advance(3 * DAY);
  id = await s.open();
  await s.plan(id, '用小顶堆');
  s.say(fence(BLOG));
  s.advance(MIN);
  s.say('哦对了，同事甩给我的');
  await s.submit(id, BLOG, '哦对了，同事甩给我的');
  assert.deepEqual(await s.end(id), COPIED);
}));

for (const [lang, said] of Object.entries({ en: "I'd keep the three biggest ones", zh: '我想留住最大的三个' })) {
  test(`the tutor is wrong and quotes a sentence that says nothing of the kind: their own code, pasted, stays theirs (${lang})`, () => learner(async (s) => {
    const id = await s.open();
    await s.plan(id, said);
    s.say(`${lang === 'en' ? 'this is my own' : '这是我自己写的'}\n${fence(BLOG)}`);
    const r = await s.submit(id, BLOG, said);
    assert.equal(r.verdict, 'AC');
    assert.equal(r.next, 'Consolidate: ask the learner the consolidation questions.');
    assert.deepEqual(await s.end(id), ALONE);
    assert.match(s.closed.learner_summary, /^You solved it on your own/);
  }));
  test(`pasted something and wrote something else: a quote takes nothing away (${lang})`, () => learner(async (s) => {
    const id = await s.open();
    const from = SENTENCES[lang === 'en' ? 0 : 2];
    s.say(`${from}\n${fence(BLOG)}`);
    await s.plan(id, said);
    s.say(`${said}\n${fence(OTHER)}`); // their own, pasted, too: the quoted sentence stands beside the other code
    await s.submit(id, OTHER, from);
    assert.deepEqual(await s.end(id), ALONE);
  }));
  test(`words that they did not write, an empty quote or a long one: ignored, and never refused (${lang})`, () => learner(async (s) => {
    const id = await s.open();
    s.say(fence(BLOG));
    await s.plan(id, said);
    for (const [i, quote] of [lang === 'en' ? 'I copied it from a website' : '我是从网上抄来的', '', '...', 'x'.repeat(5000), null].entries()) {
      const r = await s.submit(id, BLOG + (i < 4 ? `# verdict: WA 3/10 ${i}\n` : ''), quote);
      assert.equal(r.verdict, i < 4 ? 'WA' : 'AC', JSON.stringify(r));
      s.advance(MIN);
      s.say('a wrong index');
      if (i < 4) assert.equal((await s.call('record', { episode_id: id, kind: 'failure_prediction', text: 'a wrong index' })).ok, true);
    }
    assert.deepEqual(await s.end(id), ALONE);
  }));
}

test('the tutor forgets the argument: the patterns still find what they know, and what was found stays for a corrected file', () => learner(async (s) => {
  let id = await s.open();
  await s.plan(id, 'a small heap');
  s.say(`网上找的一个写法：\n${fence(BLOG)}`);
  assert.match((await s.submit(id, BLOG)).next, /^Say this/);
  assert.deepEqual(await s.end(id), COPIED);
  s.advance(3 * DAY);
  id = await s.open();
  await s.plan(id, 'a small heap');
  s.say(`${SENTENCES[0]}\n${fence(BLOG)}`);
  assert.equal((await s.submit(id, BLOG + '# verdict: WA 3/10\n', SENTENCES[0])).verdict, 'WA');
  s.say('a wrong index');
  await s.call('record', { episode_id: id, kind: 'failure_prediction', text: 'a wrong index' });
  s.advance(MIN);
  assert.equal((await s.submit(id, BLOG)).verdict, 'AC');
  assert.deepEqual(await s.end(id), COPIED);
}));

test('they had handed in the same code before they found it elsewhere: a quote does not take it from them', () => learner(async (s) => {
  const id = await s.open();
  await s.plan(id, 'a small heap');
  s.write(id, BLOG);
  s.say('run it');
  assert.equal((await s.call('run', { episode_id: id })).ok, true);
  s.advance(MIN);
  s.say(`my coworker sent me this one lol\n${fence(BLOG)}`);
  await s.submit(id, BLOG, 'my coworker sent me this one lol');
  assert.deepEqual(await s.end(id), ALONE);
}));
