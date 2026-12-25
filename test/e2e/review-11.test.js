// The inputs of the review of candidate 11 and of the eighth real-model test: a problem that cannot be opened. The tutor
// says with wants="answer" that they want the solution itself; nothing guesses it from the sentence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, fakeProblem, DAY, MIN } from './harness.js';
import { FUNCTION_NAMES, SHARED_OUTSIDE } from '../../dist/lib/function-names.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';

const fence = (code) => '```python\n' + code + '\n```';
/** Whole code to a problem of the list, as far as the plugin can tell: the name, the first parameter and enough statements. */
const BODY = ['best = 0', 'for i in range(10):', '    if i > best:', '        best = i', '    else:', '        best += 1', 'return best'];
const codeFor = (slug) => {
  const [name, param] = FUNCTION_NAMES[slug];
  const method = (n, args) => [`    def ${n}(self${args}):`, ...BODY.map((l) => '        ' + l)];
  return [`class ${Array.isArray(param) ? name : 'Solution'}:`, ...(Array.isArray(param) ? ['__init__', ...param].flatMap((m) => method(m, ', x')) : method(name, `, ${param}`))].join('\n');
};
const problem = (slug) => { const p = fakeProblem(slug); const [n, f] = FUNCTION_NAMES[slug] ?? []; if (typeof f === 'string') p.codeSnippets[0].code = `class Solution:\n    def ${n}(self, ${f}):\n        `; return p; };

/** A learner's session, with LeetCode down while `s.down` is true. */
async function learner(fn, o = {}) {
  let s;
  s = setup({ simulation: false, problem, upstream: { async getProblem(slug) { if (s?.down) throw new Error('fetch failed'); return problem(slug); } }, ...o });
  s.down = false;
  s.open = async (slug, said = 'I want ' + slug) => {
    s.advance(3000);
    s.say(said);
    const r = await s.call('start_episode', { item: slug, asked: said });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.episode_id;
  };
  s.want = (item, asked, more = { wants: 'answer' }) => s.call('start_episode', { item, asked, ...more });
  s.line = (text) => { s.advance(5000); return s.say(text).hookSpecificOutput.additionalContext; };
  s.show = (code) => { s.advance(1000); return s.assistant('Mine:\n' + fence(code)); };
  s.shown = () => s.events('leak_detected').filter((e) => e.payload.unopened).map((e) => e.item_slug);
  s.openNow = () => s.db.prepare('SELECT episode_id AS id FROM episodes WHERE closed_ms IS NULL').all().map((r) => r.id);
  try {
    await fn(s);
    const live = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), live, 'a replay gives the same');
  } finally { s.cleanup(); }
}
const ORDER = /^They asked for the answer, and they get it in this reply/;
const OWED = /They asked for the answer to /;

// ------------------------------------------------------------------ who wants to practise

const PRACTICE = [
  ['house-robber', "give me house robber and I'll write the code"], ['two-sum', 'I want to try two sum first, then see the solution'],
  ['house-robber', 'give me a clue about the solution to house robber'], ['two-sum', 'hide the answer, I want to do two sum'],
  ['two-sum', 'show me the code I wrote yesterday for two sum'], ['two-sum', '我要写两数之和的代码'], ['house-robber', '给我打家劫舍，我来写代码'],
  ['house-robber', '给我打家劫舍，答案先不看'], ['house-robber', '给我一点解法的线索'], ['two-sum', 'two sum, just give me the answer'],
];
for (const [slug, said] of PRACTICE) {
  test(`without \`wants\` nothing is ordered and nothing is set aside: ${said}`, () => learner(async (s) => {
    for (const [item, down, code] of [[slug, true, 'upstream'], ['best-time-to-buy-and-sell-stock', false, 'unknown_item']]) {
      s.down = down;
      s.say(said);
      let r = await s.want(item, said, {});
      assert.deepEqual([r.ok, r.code], [false, code]);
      assert.match(r.reason, / If they want its answer, call again with wants="answer"\.$/);
      assert.doesNotMatch(r.reason, /write a|does not hold|parked/i);
      s.down = false;
      const id = await s.open('climbing-stairs');
      s.down = down;
      s.advance(MIN);
      s.say(said);
      r = await s.want(item, said, {});
      assert.deepEqual([r.ok, r.code], [false, code]);
      assert.doesNotMatch(r.reason, /write a|does not hold|parked/i);
      assert.deepEqual(s.openNow(), [id], 'the open problem stays');
      s.advance(MIN);
      s.say('enough');
      await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'enough' });
      assert.doesNotMatch(s.line('hm'), OWED);
    }
  }));
}

test('a planned problem that the tutor opens by itself: the refusal has no word about answers or solutions', () => learner(async (s) => {
  s.say('hi');
  await s.call('session_plan', {});
  const item = s.db.prepare("SELECT planned_item_id AS id FROM plan_items WHERE session_id = ? AND superseded = 0 AND format = 'solve' ORDER BY position").get(s.sessionId).id;
  s.down = true;
  for (const args of [{}, { asked: 'hi' }]) {
    const r = await s.call('start_episode', { item, ...args });
    assert.deepEqual([r.ok, r.reason], [false, 'LeetCode is unavailable right now: fetch failed.']);
  }
  s.say('two-sum');
  assert.equal((await s.call('start_episode', { item: 'two-sum' })).reason, 'LeetCode is unavailable right now: fetch failed.');
  // The learner wants the answer of that planned one, and the tutor does not know its name yet.
  const { title } = s.db.prepare('SELECT i.title FROM items i JOIN plan_items p ON p.slug = i.slug WHERE p.planned_item_id = ?').get(item);
  s.say('the first one, just show it');
  assert.ok((await s.want(item, 'the first one, just show it')).next.includes(`Write a full solution of your own to ${title} now`));
}, { simulation: true, settings: {} }));

test('`wants` needs their sentence: without it, or with one that they did not type, nothing changes', () => learner(async (s) => {
  const id = await s.open('climbing-stairs');
  s.down = true;
  s.say('two-sum, show it');
  assert.equal((await s.call('start_episode', { item: 'two-sum', wants: 'answer' })).code, 'episode_open');
  assert.equal((await s.want('two-sum', 'two-sum, the answer please')).code, 'no_learner_request');
  assert.equal((await s.want('two-sum', 'two-sum')).code, 'partial_quote');
  assert.deepEqual(s.openNow(), [id]);
  s.advance(MIN);
  s.say('enough');
  await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'enough' });
  s.say('two-sum, show it');
  assert.match((await s.call('start_episode', { item: 'two-sum', wants: 'answer' })).reason, / Call again with their whole sentence as `asked`\.$/);
  assert.equal(s.events('guard_denied').filter((e) => e.payload.wants).length, 0);
}));

// ------------------------------------------------------------------ who wants the answer, in any words

const REQUESTS = [
  ['valid-parentheses', 'number 20, just the answer pls'], ['valid-parentheses', 'that parentheses one, just show me the answer'], ['house-robber', '198, just show me the answer'],
  ['kth-largest-element-in-an-array', 'could you write out the solution to kth largest element in an array'], ['house-robber', '打家劫舍我懒得写，你写好给我看'],
  ['number-of-islands', 'can i peek at a full solution for number of islands real quick'], ['number-of-islands', 'number of islands.. brain is fried, dump it here'],
  ['two-sum', 'whatever you got, dump it'], ['climbing-stairs', '不想做这个了，爬楼梯的直接甩上来吧'], ['house-robber', '没思路，来一份'], ['valid-parentheses', 'no clue, post it'],
];
for (const [slug, said] of REQUESTS) {
  test(`with \`wants\` the order comes, and the answer is recorded: ${said}`, () => learner(async (s) => {
    s.down = true;
    s.say(said);
    const r = await s.want(slug, said);
    assert.match(r.next, ORDER);
    assert.match(r.next, /The plugin records by itself that they saw it/);
    const [stored] = s.events('guard_denied');
    assert.deepEqual([stored.item_slug, stored.payload.guard, stored.payload.wants, stored.payload.asked, stored.episode_id], [slug, 'upstream', 'answer', said, null]);
    assert.match(s.show(codeFor(slug)).systemMessage, /you saw the answer, so it comes back in a day/);
    assert.deepEqual(s.shown(), [slug]);
    // Their own solve ten minutes later is no evidence, and the problem comes back in a day.
    s.down = false;
    s.advance(10 * MIN);
    const id = await s.open(slug);
    s.say('go through it');
    await s.call('record', { episode_id: id, kind: 'plan', text: 'go through it' });
    s.advance(MIN);
    s.write(id, codeFor(slug));
    s.say('submit');
    assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
    s.say('done');
    await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.equal(s.ep(id).evidence_w, 0);
    assert.ok(s.db.prepare('SELECT due_ms FROM cards WHERE slug = ?').get(slug).due_ms <= s.now() + DAY + MIN);
  }));
}

const byName = Object.groupBy(Object.keys(FUNCTION_NAMES), (slug) => FUNCTION_NAMES[slug][0].toLowerCase());
const SHARED = [...new Set([...SHARED_OUTSIDE, ...Object.values(byName).filter((v) => v.length > 1).flat()])];
test('each name that several problems share: a number or a nickname is enough, because the call says which one', async () => {
  assert.equal(SHARED.length, 27);
  for (const slug of SHARED) {
    for (const said of ['number 20, just the answer', '那道题直接给我答案']) {
      await learner(async (s) => {
        s.down = true;
        s.say(said);
        assert.match((await s.want(slug, said)).next, /The plugin records by itself/);
        s.show(codeFor(slug));
        assert.deepEqual(s.shown(), [slug], slug);
      });
    }
  }
});

test('the call decides only for its own problem, and a name typed after it wins', () => learner(async (s) => {
  s.down = true;
  s.say('the search one, answer');
  await s.want('search-in-rotated-sorted-array', 'the search one, answer');
  s.line('no, Binary Search, show me that');
  s.show(codeFor('binary-search'));
  assert.deepEqual(s.shown(), ['binary-search']);
  s.line('and the parentheses thing?');
  s.show(codeFor('valid-parentheses'));
  assert.deepEqual(s.shown(), ['binary-search'], 'no call was for that one');
}));

test('two answers in one sentence: each belongs to its own call', () => learner(async (s) => {
  s.down = true;
  const said = '20 and 198, just the answers';
  s.say(said);
  await s.want('valid-parentheses', said);
  await s.want('house-robber', said);
  s.show(codeFor('valid-parentheses') + '\n\n' + codeFor('house-robber'));
  assert.deepEqual(s.shown().sort(), ['house-robber', 'valid-parentheses']);
}));

test('LeetCode comes back in the same turn: the code written before the start counts on the problem that opened', () => learner(async (s) => {
  s.down = true;
  s.say('20, just the answer');
  await s.want('valid-parentheses', '20, just the answer');
  s.advance(1000);
  const { appendFileSync } = await import('node:fs');
  appendFileSync(s.transcript, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: fence(codeFor('valid-parentheses')) }] }, uuid: 'x', timestamp: new Date(s.now()).toISOString() }) + '\n');
  s.down = false;
  s.advance(1000);
  const r = await s.want('valid-parentheses', '20, just the answer');
  assert.equal(r.phase, 'PRESENTED', JSON.stringify(r));
  s.advance(1000);
  s.assistant('It is open now.');
  assert.equal(s.ep(r.episode_id).leak_before_ac, 1);
}));

// ------------------------------------------------------------------ the line with their next messages

test('the line comes with the next two messages while the answer is owed, and not with the third', () => learner(async (s) => {
  s.down = true;
  s.say('198, just show me the answer');
  await s.want('house-robber', '198, just show me the answer');
  s.assistant('I cannot do that.');
  for (const text of ['so?', '答案呢']) {
    const line = s.line(text);
    assert.match(line, /They asked for the answer to House Robber, which could not be opened: write a full solution in this reply, unless they no longer want it\. That is allowed here\./);
    assert.ok(line.length < 1400);
    s.assistant('What would you try first?\n```\nrob(nums)\n```');
  }
  assert.doesNotMatch(s.line('hello?'), OWED);
}));
test('the line ends when the code came, whoever knows its name, and when a problem opens', () => learner(async (s) => {
  s.down = true;
  for (const [item, code] of [['house-robber', codeFor('house-robber')], ['best-time-to-buy-and-sell-stock', 'def maxProfit(prices):\n    a = b = 0\n    return b']]) {
    const said = `${item}, only the answer`;
    s.advance(MIN);
    s.say(said);
    await s.want(item, said);
    s.assistant('No.');
    assert.match(s.line('hm'), OWED);
    s.show(code);
    assert.doesNotMatch(s.line('thanks'), OWED);
  }
  s.say('two-sum, the answer');
  await s.want('two-sum', 'two-sum, the answer');
  assert.match(s.line('hm'), /answer to Two Sum/);
  s.down = false;
  const id = await s.open('climbing-stairs');
  assert.doesNotMatch(s.line('ok'), OWED);
  s.say('enough');
  await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'enough' });
  assert.doesNotMatch(s.line('ok'), OWED);
}));
test('the line for a problem outside the list keeps the contest rule; a background hook and another session get no line', () => learner(async (s) => {
  const said = 'best time to buy and sell stock, answer please';
  s.say(said);
  assert.match((await s.want('best-time-to-buy-and-sell-stock', said)).next, /unless it may be from a running contest.*Nothing about it is recorded/);
  assert.equal(s.events('guard_denied')[0].item_slug, null);
  assert.doesNotMatch(s.say('<task-notification>\n<status>completed</status>\n</task-notification>').hookSpecificOutput.additionalContext, OWED);
  assert.match(s.line('well?'), /answer to best-time-to-buy-and-sell-stock, which .* unless they no longer want it or it may be from a running contest\./);
  s.newSession();
  assert.doesNotMatch(s.line('well?'), OWED);
}));

// ------------------------------------------------------------------ `wants` with a problem that opens, and with one that is open

test('a problem that opens: `wants` only says that reveal comes next, and the box is asked as ever', () => learner(async (s) => {
  s.say('two sum, just the answer');
  const r = await s.want('two-sum', 'two sum, just the answer');
  assert.equal(r.phase, 'PRESENTED');
  assert.match(r.next, /call reveal with their sentence now/);
  assert.deepEqual([s.events('guard_denied').length, s.events('reveal').length], [0, 0]);
  s.say('no idea');
  assert.equal((await s.call('reveal', { episode_id: r.episode_id, asked: 'two sum, just the answer' })).ok, true);
  assert.equal(s.lastDecision, 'ask');
}));
test('the solution of a placement check while LeetCode is down: the same order, and the check is set aside', () => learner(async (s) => {
  const { started } = await s.startPlanned((x) => x.mode === 'diagnostic');
  assert.equal(started.ok, true, JSON.stringify(started));
  s.restart();
  s.down = true;
  s.say('just show me the solution');
  const r = await s.call('reveal', { episode_id: started.episode_id, asked: 'just show me the solution' });
  assert.equal(s.lastDecision, 'ask');
  assert.match(r.next, ORDER);
  assert.deepEqual([s.openNow(), s.events('reveal').length], [[], 0]);
}, { simulation: true, settings: {} }));

// Review of candidate 12: the sequel outside the list has the same function, and the later call was for that one.
test('a later call for a problem outside the list: its answer is not recorded for the one in the list', () => learner(async (s) => {
  s.down = true;
  const said = 'just show me the answer to House Robber II';
  s.say(said);
  await s.want('house-robber', said);
  assert.match((await s.want('house-robber-ii', said)).next, /Nothing about it is recorded/);
  s.show(codeFor('house-robber'));
  assert.deepEqual(s.shown(), []);
  // The one in the list, asked for after that, is recorded.
  s.line('and 198, just the answer');
  await s.want('house-robber', 'and 198, just the answer');
  s.show(codeFor('house-robber'));
  assert.deepEqual(s.shown(), ['house-robber']);
}));
