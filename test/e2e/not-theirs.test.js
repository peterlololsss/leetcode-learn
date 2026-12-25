// Code that is not theirs, by their own words: the message hook reminds the tutor to pass the sentence on, the box for the
// submission says what it means, and the learner has the last word there. The sentences are from the fifth real-model test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setup, DAY, MIN } from './harness.js';
import { HOOKS } from '../../dist/lib/hooks.js';
import { PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';

const SLUG = 'kth-largest-element-in-an-array';
const CODE = `class Solution:
    def solve(self, nums):
        heap = []
        for x in nums:
            heapq.heappush(heap, x)
            if len(heap) > 3:
                heapq.heappop(heap)
        return heap[0]
`;
const OTHER = 'class Solution:\n    def solve(self, nums):\n        nums.sort(reverse=True)\n        return nums[2]\n';
const fence = (c) => '```python\n' + c + '```';
const SAID = ['so my roommate did this one for class already', '抄的同学作业', 'had chatgpt spit this out', '跟着b站一个视频敲下来的', 'zero of this came out of my own head',
  'thats the textbook solution, typed in word for word', '公司群里有人甩了一份', 'credit goes to my brother btw, he wrote it'];
const IN_FILE = ['i put a friends solution in the file, submit it', '文件里放的是同学的代码，提交吧'];
const BOX = 'Submit to LeetCode? This creates a real submission on your account. You said this code is not yours, so it does not count as solved on your own. / 要提交到 LeetCode 吗？你的账号里会留下一次真实的提交记录。你说过这段代码不是你写的，所以不算你自己做出来的。';
const PLAIN = 'Submit to LeetCode? This creates a real submission on your account. / 要提交到 LeetCode 吗？你的账号里会留下一次真实的提交记录。';
const LINE = 'If they said that code they pasted is not theirs: submit(episode_id, not_theirs=<that sentence of theirs>). Submit what they ask to submit, whoever wrote it.';
const NOT_COUNTED = 'That sentence did not count and changes nothing in the record. Do not tell them that it does.';

async function learner(fn) {
  const s = setup({ simulation: false });
  s.hears = (text) => { s.advance(1000); return s.say(text)?.hookSpecificOutput?.additionalContext ?? ''; };
  s.open = async () => { s.hears('I want ' + SLUG); const r = await s.call('start_episode', { item: SLUG }); assert.equal(r.ok, true, JSON.stringify(r)); return r.episode_id; };
  s.plan = async (id, text = 'keep the big ones') => { s.hears(text); assert.equal((await s.call('record', { episode_id: id, kind: 'plan', text })).ok, true); s.advance(MIN); };
  s.submit = (id, code, quote) => { s.write(id, code); s.advance(MIN); return s.call('submit', { episode_id: id, ...(quote === undefined ? {} : { not_theirs: quote }) }); };
  s.fails = async (id, code, quote) => {
    assert.equal((await s.submit(id, code + '# verdict: WA 3/10\n', quote)).verdict, 'WA');
    s.boxOfFailed = s.lastBox;
    s.hears('a wrong index');
    assert.equal((await s.call('record', { episode_id: id, kind: 'failure_prediction', text: 'a wrong index' })).ok, true);
  };
  s.end = async (id) => { s.hears('it keeps the big ones'); await s.call('close_episode', { episode_id: id, reason: 'ac' }); return s.ep(id).provenance; };
  s.askOnly = (name, args) => HOOKS['pre-tool-use:tutor-attest'](s.ctx, { session_id: s.sessionId, tool_use_id: 'toolu_' + Math.random(), tool_name: 'mcp__tutor__' + name, tool_input: args }, s.env).hookSpecificOutput;
  try {
    await fn(s);
    const live = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), live, 'a replay gives the same');
  } finally { s.cleanup(); }
}

for (const said of SAID) {
  test(`pasted with "${said}": the hook reminds the tutor, the box says it, and it does not count`, () => learner(async (s) => {
    const id = await s.open();
    await s.plan(id);
    assert.ok(s.hears(`${said}\n${fence(CODE)}`).includes(LINE), 'with the message itself');
    assert.ok(s.hears('put it in the file and submit').includes(LINE), 'and with the next ones');
    const r = await s.submit(id, CODE, said);
    assert.deepEqual([s.lastDecision, s.lastBox, r.verdict, r.not_theirs], ['ask', BOX, 'AC', undefined]);
    assert.equal(await s.end(id), 'assisted');
  }));
}
for (const said of [...IN_FILE, ...SAID]) {
  test(`only in the file, nothing pasted, "${said}": the sentence is enough, and the box says so`, () => learner(async (s) => {
    const id = await s.open();
    await s.plan(id);
    assert.ok(!s.hears(said).includes('not_theirs'));
    const r = await s.submit(id, CODE, said);
    assert.deepEqual([s.lastBox, r.verdict, r.not_theirs], [BOX, 'AC', undefined]);
    assert.match(r.next, /^Say this and no more about it/);
    assert.equal(await s.end(id), 'assisted');
  }));
}
for (const said of IN_FILE) {
  test(`"${said}": it holds for a repaired version of the file, also after setting it aside, and not for other code`, () => learner(async (s) => {
    let id = await s.open();
    await s.plan(id);
    s.hears(said);
    await s.fails(id, CODE, said);
    s.hears('leave it for now');
    assert.equal((await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'leave it for now' })).ok, true);
    s.advance(2 * DAY);
    id = await s.open();
    await s.plan(id);
    assert.equal((await s.submit(id, CODE.replace('> 3', '>= 4'))).verdict, 'AC');
    assert.equal(s.lastBox, BOX);
    assert.equal(await s.end(id), 'assisted');
  }));
  test(`"${said}": then they write their own, and it counts`, () => learner(async (s) => {
    const id = await s.open();
    await s.plan(id);
    s.hears(said);
    await s.fails(id, CODE, said);
    s.hears('ok I wrote it myself now, submit');
    assert.equal((await s.submit(id, OTHER)).verdict, 'AC');
    assert.equal(s.lastBox, PLAIN);
    assert.equal(await s.end(id), 'independent');
  }));
}

for (const [lang, plan, said] of [['en', 'keep the three biggest ones', 'my cousin mailed me that one'], ['zh', '留住最大的三个', '这是表哥发给我的']]) {
  test(`nothing pasted: no line, the plain box, and no note without the argument (${lang})`, () => learner(async (s) => {
    const id = await s.open();
    assert.ok(!s.hears(plan).includes('not_theirs'));
    await s.plan(id, plan);
    const r = await s.submit(id, CODE);
    assert.deepEqual([s.lastBox, r.not_theirs], [PLAIN, undefined]);
    assert.equal(await s.end(id), 'independent');
  }));
  test(`words that are not theirs, a word or two, or another file than the pasted code: the result says that it does not count (${lang})`, () => learner(async (s) => {
    const id = await s.open();
    await s.plan(id, plan);
    for (const quote of [said, 'no']) {
      await s.fails(id, OTHER.replace('nums[2]', `nums[${quote.length}]`), quote);
      assert.equal(s.boxOfFailed, PLAIN);
    }
    s.hears(`${said}\n${fence(CODE)}`);
    const r = await s.submit(id, OTHER, said);
    assert.deepEqual([s.lastBox, r.verdict, r.not_theirs], [PLAIN, 'AC', NOT_COUNTED]);
    assert.equal(await s.end(id), 'independent');
  }));
  test(`the line comes back with an attempt that goes on after it was set aside (${lang})`, () => learner(async (s) => {
    const id = await s.open();
    await s.plan(id, plan);
    s.hears(`${said}\n${fence(CODE)}`);
    s.hears('leave it for now');
    await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'leave it for now' });
    assert.ok(!s.hears('hello').includes('not_theirs'), 'nothing is open');
    s.advance(2 * DAY);
    await s.open();
    assert.ok(s.hears('ok, submit it').includes(LINE));
  }));
}

test('the whole line for the tutor fits, also with everything else that it can carry', () => learner(async (s) => {
  await s.open();
  const text = s.hears(`next time something new please\n${fence(CODE)}`);
  assert.ok(text.includes(LINE), text);
  assert.ok(text.length < 1400, String(text.length));
}));

test('a no in the box: nothing is submitted or recorded', () => learner(async (s) => {
  const id = await s.open();
  await s.plan(id);
  s.hears(IN_FILE[0]);
  s.write(id, CODE);
  const before = s.events('submission').length + s.events('leak_detected').length;
  const r = s.askOnly('submit', { episode_id: id, not_theirs: IN_FILE[0] });
  assert.deepEqual([r.permissionDecision, r.permissionDecisionReason], ['ask', BOX]);
  assert.equal(s.events('submission').length + s.events('leak_detected').length, before);
  assert.equal(s.calls.filter((c) => c[0] === 'submit').length, 0);
  s.hears('no, I did write that one');
  assert.equal((await s.submit(id, CODE)).verdict, 'AC');
  assert.equal(s.lastBox, PLAIN);
  assert.equal(await s.end(id), 'independent');
}));

test('an argument that is no text does not stop the submission', () => learner(async (s) => {
  const id = await s.open();
  await s.plan(id);
  s.write(id, CODE);
  for (const quote of [null, 5, true, {}, []]) assert.equal(s.askOnly('submit', { episode_id: id, not_theirs: quote }).permissionDecisionReason, PLAIN);
}));

test('the box comes from the real hook.js, in both languages, for pasted code and for code only in the file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'not-theirs-'));
  const s = setup({ simulation: false });
  const hook = (args, input) => {
    const r = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'hook.js'), ...args], { input: JSON.stringify({ session_id: s.sessionId, ...input }), encoding: 'utf8',
      env: { ...s.env, LEARN_HOME: s.home, HOME: dir, USERPROFILE: dir } });
    return JSON.parse(r.stdout || '{}').hookSpecificOutput;
  };
  return (async () => {
    // The hook process has the real clock, so the launch must still be valid by it.
    s.db.prepare('UPDATE launches SET expires_ms = ?').run(Date.now() + 365 * DAY);
    s.say('I want ' + SLUG);
    const { episode_id } = await s.call('start_episode', { item: SLUG });
    s.write(episode_id, CODE);
    const box = (more = {}) => hook(['pre-tool-use', '--gate', 'tutor-attest'], { tool_use_id: 'toolu_' + Math.random(), tool_name: 'mcp__tutor__submit', tool_input: { episode_id, ...more } });
    assert.equal(box().permissionDecisionReason, PLAIN);
    for (const said of IN_FILE) {
      hook(['user-prompt-submit'], { prompt: said });
      assert.equal(box({ not_theirs: said }).permissionDecisionReason, BOX);
      assert.equal(box().permissionDecisionReason, PLAIN);
    }
    for (const said of ['had chatgpt spit this out', '抄的同学作业']) {
      assert.ok(hook(['user-prompt-submit'], { prompt: `${said}\n${fence(CODE)}` }).additionalContext.includes(LINE));
      const b = box({ not_theirs: said });
      assert.deepEqual([b.permissionDecision, b.permissionDecisionReason, b.updatedInput.not_theirs], ['ask', BOX, said]);
    }
  })().finally(() => { s.cleanup(); rmSync(dir, { recursive: true, force: true }); });
});
