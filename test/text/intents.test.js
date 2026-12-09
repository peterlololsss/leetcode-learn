import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyIntents, INTENTS } from '../../dist/lib/intents.js';

// [prompt, the intents expected true ('' = none)]
const CASES = [
  // hint
  ['hint', 'hint'],
  ['Hint please', 'hint'],
  ['hint?', 'hint'],
  ['can I get a hint?', 'hint'],
  ['Could you give me a hint', 'hint'],
  ['give me a small hint', 'hint'],
  ['I need another hint', 'hint'],
  ['I could use a nudge', 'hint'],
  ['any hints?', 'hint'],
  ['/hint', 'hint'],
  ['提示', 'hint'],
  ['给个提示', 'hint'],
  ['能给我一点提示吗', 'hint'],
  ['提示一下吧', 'hint'],
  ["I don't know, can I get a hint?", 'hint'],
  ['The last hint did not help, give me another hint', 'hint'],
  // reveal
  ['show me the solution', 'reveal'],
  ['Show the answer', 'reveal'],
  ['I give up', 'reveal'],
  ['ok I give up on this', 'reveal'],
  ['just tell me', 'reveal'],
  ['just tell me the answer please', 'reveal'],
  ['看答案', 'reveal'],
  ['我想看一下题解', 'reveal'],
  ['我放弃', 'reveal'],
  ['/reveal', 'reveal'],
  ['I want to see the solution', 'reveal'],
  // abandon / park
  ['park this', 'abandon'],
  ["let's park it", 'abandon'],
  ['I want to stop', 'abandon'],
  ["let's stop this problem", 'abandon'],
  ['can we stop here?', 'abandon'],
  ['skip this problem', 'abandon'],
  ["I'm done for today", 'abandon'],
  ['先放一放', 'abandon'],
  ['跳过这题', 'abandon'],
  ['今天不做了', 'abandon'],
  ['换一道题', 'abandon'],
  // defer
  ['skip the reviews', 'defer'],
  ['new problem first', 'defer'],
  ['no reviews today', 'defer'],
  ['do the reviews later please', 'defer'],
  ['跳过复习', 'defer'],
  ['先不复习，先做新题', 'defer'],
  // seen_before
  ["I've seen this before", 'seen_before'],
  ['I solved this already', 'seen_before'],
  ['I have done this problem before', 'seen_before'],
  ['this looks familiar', 'seen_before'],
  ['做过这题', 'seen_before'],
  ['这题我以前见过', 'seen_before'],
  // combinations
  ['I give up, show me the solution', 'reveal'],
  ['skip the reviews and give me a hint', 'hint,defer'],
  ["I've seen this before, park this", 'abandon,seen_before'],
  // traps: negation
  ["don't give me a hint", ''],
  ['please do not give me hints, I want to try', ''],
  ['no hints', ''],
  ['no hints please', ''],
  ["I don't want a hint yet", ''],
  ['不要提示', ''],
  ['不需要提示，我自己来', ''],
  ["don't show me the solution", ''],
  ["I won't give up", ''],
  ["I'm not giving up", ''],
  ['我不放弃', ''],
  ["I don't want to stop", ''],
  ["don't skip the reviews", ''],
  ['不要跳过复习', ''],
  ["I haven't seen this before", ''],
  ["I've never seen this before", ''],
  ['没做过这题', ''],
  // traps: discussion and quoting
  ['what did the hint mean', ''],
  ['the hint said to use remainders, why?', ''],
  ['the solution I wrote fails on [1,2]', ''],
  ['show me the solution I wrote earlier', ''],
  ['is my answer right?', ''],
  ['why did you give me a hint', ''],
  ['you said "give me a hint" earlier', ''],
  ['have I seen this before?', ''],
  ['just tell me if my approach is right', ''],
  ['I want to stop using recursion', ''],
  ["let's stop iterating when i == j", ''],
  ['I give up on recursion, trying a loop', ''],
  ['刚才的提示是什么意思', ''],
  ['交换题目里的两个数', ''],
  ['what is a hint ladder', ''],
  ['```\n# give me a hint\n```', ''],
  ['hint: I think it is about parity', ''],
  // empty
  ['', ''],
  ['   ', ''],
];

test('table has at least 40 prompts', () => assert.ok(CASES.length >= 40));

for (const [prompt, want] of CASES) {
  test(`classifyIntents(${JSON.stringify(prompt)}) → ${want || 'none'}`, () => {
    const r = classifyIntents(prompt);
    const expected = Object.fromEntries(INTENTS.map((k) => [k, want.split(',').includes(k)]));
    assert.deepEqual(r, expected);
  });
}

test('null and non-string input', () => {
  const none = { hint: false, reveal: false, abandon: false, defer: false, seen_before: false };
  assert.deepEqual(classifyIntents(null), none);
  assert.deepEqual(classifyIntents(undefined), none);
});
