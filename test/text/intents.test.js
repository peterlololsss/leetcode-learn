import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyIntents, INTENTS } from '../../dist/lib/intents.js';

// [prompt, the intents expected true ('' = none)]
const CASES = [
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
  ['skip the reviews and give me a hint', 'defer'],
  ["I've seen this before, park this", 'seen_before'],
  // the tutor, not this list, reads a request for a hint, the solution or a stop
  ['hint please', ''],
  ['show me the solution', ''],
  ['I give up', ''],
  ['我放弃', ''],
  ['park this', ''],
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
  const none = { defer: false, seen_before: false };
  assert.deepEqual(classifyIntents(null), none);
  assert.deepEqual(classifyIntents(undefined), none);
});
