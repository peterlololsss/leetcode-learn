import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseIntList, parseIntListOrToken, parseIntPairList, parseIntAnswer, parseJsonInput, parseNodeAlias,
} from '../../dist/lib/checks/parsers.js';
import { COUNTEREXAMPLES } from '../../dist/lib/checks/refs.js';
import { aliasIndex } from './helpers.js';

const ok = (r, v) => { assert.equal(r.status, 'ok', JSON.stringify(r)); assert.deepEqual(r.value, v); };

test('int_list: formatting variants read the same list', () => {
  for (const s of ['[1, 3, 9]', '1 3 9', '1,3,9', '1, 3 and 9', '1 -> 3 -> 9', '1 → 3 → 9', '[1,3,9].', 'The array is [1, 3, 9].',
    'Answer: 1 3 9', '１，３，９', '1; 3; 9', 'after the last operation: [1,3,9] (so [1, 3, 9])', 'step 5: [1, 3, 9]']) {
    ok(parseIntList(s), [1, 3, 9]);
  }
  ok(parseIntList('[-1, 6, -1]'), [-1, 6, -1]);
  ok(parseIntList('16 6 14 -1'), [16, 6, 14, -1]);
  ok(parseIntList('[]'), []);
  ok(parseIntList('it is empty'), []);
  ok(parseIntList('[5]'), [5]);
  ok(parseIntList('答案是 [2，4，6]'), [2, 4, 6]);
});

test('int_list: two different candidates are ambiguous; junk is unparseable', () => {
  assert.equal(parseIntList('[3, 7] then later [1, 3, 9]').status, 'ambiguous');
  assert.equal(parseIntList('either 1 3 9 or maybe 9 3 1? I think the first').status, 'ambiguous');
  ok(parseIntList('after 2 pops it is 1 3 9'), [1, 3, 9]);
  assert.equal(parseIntList('push 7, 3 gives 3 7; at the end 1 3 9').status, 'ambiguous');
  assert.equal(parseIntList('I do not know').status, 'unparseable');
  assert.equal(parseIntList('').status, 'unparseable');
  assert.equal(parseIntList('x1 y2 1.5').status, 'unparseable');
});

test('int_list with the cycle token', () => {
  ok(parseIntListOrToken('cycle', 'cycle'), 'cycle');
  ok(parseIntListOrToken("There's a cycle.", 'cycle'), 'cycle');
  ok(parseIntListOrToken('有环', 'cycle'), 'cycle');
  ok(parseIntListOrToken('No complete ordering exists.', 'cycle'), 'cycle');
  ok(parseIntListOrToken('cycle: 1 -> 2 -> 4 -> 1', 'cycle'), 'cycle');
  ok(parseIntListOrToken('no cycle; the order is 0 3 1 2', 'cycle'), [0, 3, 1, 2]);
  ok(parseIntListOrToken('无环，顺序 0 3 1 2', 'cycle'), [0, 3, 1, 2]);
  ok(parseIntListOrToken('3, 4, 0, 1', 'cycle'), [3, 4, 0, 1]);
  assert.equal(parseIntListOrToken('0 1 2 3 or maybe a cycle', 'cycle').status, 'ambiguous');
  assert.equal(parseIntListOrToken('acyclic', 'cycle').status, 'unparseable');
});

test('int_pair_list: pairs then final lo, in several notations', () => {
  const want = { pairs: [[0, 9], [0, 4], [3, 4]], final: 3 };
  for (const s of [
    '(0, 9), (0, 4), (3, 4), 3',
    '(0,9) (0,4) (3,4) -> 3',
    '[[0, 9], [0, 4], [3, 4]], 3',
    'lo=0 hi=9; lo=0 hi=4; lo=3 hi=4; final lo = 3',
    '0 9, 0 4, 3 4, 3',
    'pass 1: (0, 9)\npass 2: (0, 4)\npass 3: (3, 4)\nfinal lo = 3',
    '1. (0, 9)\n2. (0, 4)\n3. (3, 4)\nfinal: 3',
    '(0, 9), (0, 4), (3, 4); final lo = 3. So the answer is 3.',
  ]) ok(parseIntPairList(s), want);
  ok(parseIntPairList('(0, 9), (0, 4)'), { pairs: [[0, 9], [0, 4]], final: null });
  assert.equal(parseIntPairList('(0, 9), (0, 4), then 3 or 4').status, 'ambiguous');
  assert.equal(parseIntPairList('no idea').status, 'unparseable');
});

test('int_pair_list: a trailing lo == hi pair is the end state, read as the final lo (templates#T3)', () => {
  const want = { pairs: [[0, 9], [0, 4], [3, 4]], final: 3 };
  for (const s of [
    '(0, 9), (0, 4), (3, 4), (3, 3); final lo = 3',
    '(0, 9), (0, 4), (3, 4), (3, 3)',
    '0 9, 0 4, 3 4, 3 3',
    'lo=0 hi=9; lo=0 hi=4; lo=3 hi=4; lo=3 hi=3',
  ]) ok(parseIntPairList(s), want);
  // A different final value, or an end pair that is not last, is kept as written (and grades wrong).
  ok(parseIntPairList('(0, 9), (0, 4), (3, 4), (3, 3); final lo = 4'), { pairs: [[0, 9], [0, 4], [3, 4], [3, 3]], final: 4 });
  ok(parseIntPairList('(0, 9), (3, 3), (3, 4), 3'), { pairs: [[0, 9], [3, 3], [3, 4]], final: 3 });
  ok(parseIntPairList('(3, 3)'), { pairs: [[3, 3]], final: null });
});

test('int_pair_list: mid written beside each state is working, not answer; unpairable shapes are asked again (templates#R3-3)', () => {
  const want = { pairs: [[0, 9], [0, 4], [3, 4]], final: 3 };
  for (const s of [
    '(0, 9) mid = 4; (0, 4) mid = 2; (3, 4) mid = 3; final lo = 3',
    'lo=0 hi=9 mid=4; lo=0 hi=4 mid=2; lo=3 hi=4 mid=3; final lo=3',
    '(0, 9) mid=(0+9)//2=4; (0, 4) mid=(0+4)//2=2; (3, 4) mid=(3+4)//2=3; final lo = 3',
    '(0, 9), (0, 4), (3, 4); final lo = 3 because a[3] = 34 >= 27',
    '(0, 9), (0, 4), (3, 4); final lo = 3; 3 iterations',
    '0 9, 0 4, 3 4, 3 (I computed mid each time)',
  ]) ok(parseIntPairList(s), want);
  ok(parseIntPairList('(0, 9) mid = 4; (0, 4) mid = 2; (3, 4) mid = 3; final lo = 4'), { ...want, final: 4 });
  // A "lo hi mid" table or two separate lists cannot be paired by position: ask again rather than grade.
  for (const s of [
    'lo hi mid\n0 9 4\n0 4 2\n3 4 3\nfinal lo = 3',
    'lo | hi | mid\n0 | 9 | 4\n0 | 4 | 2\n3 | 4 | 3\nfinal lo = 3',
    'lo: 0, 0, 3; hi: 9, 4, 4; final lo = 3',
  ]) assert.equal(parseIntPairList(s).status, 'ambiguous', s);
  // Only a number straight after "final" is the labelled final value; other remarks keep their earlier verdict.
  assert.equal(parseIntPairList('(0, 9), (0, 4), (3, 4); finally, after 4 passes, lo = 3').status, 'ambiguous');
  assert.equal(parseIntPairList('(0, 9), (0, 4), (3, 4); final hi = 4, lo = 3').status, 'ambiguous');
});

test('int: one integer, labels and indexing ignored', () => {
  ok(parseIntAnswer('3'), 3);
  ok(parseIntAnswer('dp[5][4] = 3'), 3);
  ok(parseIntAnswer('It is 3, I am sure: 3.'), 3);
  ok(parseIntAnswer('three'), 3);
  ok(parseIntAnswer('三'), 3);
  assert.equal(parseIntAnswer('2 or 3').status, 'ambiguous');
  assert.equal(parseIntAnswer('不知道').status, 'unparseable');
});

const F = (ref) => COUNTEREXAMPLES[ref].fields;

test('json_input: objects, arrays and literals', () => {
  const coin = F('ref.coin_greedy_vs_dp');
  const want = { coins: [1, 3, 4], amount: 6 };
  for (const s of [
    '{"coins": [1, 3, 4], "amount": 6}',
    "{'coins': [1, 3, 4], 'amount': 6}",
    '{coins: [1,3,4], amount: 6}',
    'Try {"amount": 6, "coins": [4, 3, 1]} — wait, same thing: {"coins":[1,3,4],"amount":6}'.replace('[4, 3, 1]', '[1, 3, 4]'),
    '[[1, 3, 4], 6]',
    '[6, [1, 3, 4]]',
    'coins = [1, 3, 4], amount = 6',
    'coins 1,3,4 and amount 6',
    'coin set {1, 3, 4}, amount: 6',
    '[1, 3, 4] with 6',
    'coins [1,3,4]; target 6',
  ]) ok(parseJsonInput(s, coin), want);
  ok(parseJsonInput('{"coins": [1, 3, 4], "amount": "6"}', coin), want);
  ok(parseJsonInput('{"coins": [1, 2], "amount": 6.5}', coin), { coins: [1, 2], amount: 6.5 }); // parsed; the grader rejects it
  const win = F('ref.window_count_vs_prefix');
  ok(parseJsonInput('nums = [1, -1, 1], k = 1', win), { nums: [1, -1, 1], k: 1 });
  ok(parseJsonInput('{"arr": [1,-1,1], "k": 1}', win), { nums: [1, -1, 1], k: 1 });
  ok(parseJsonInput('array 1 -1 1, k = 1', win), { nums: [1, -1, 1], k: 1 });
  const bs = F('ref.bs_step_capped');
  ok(parseJsonInput('a = [1, 2], t = 1', bs), { a: [1, 2], t: 1 });
  ok(parseJsonInput('{"a": [1, 2], "t": 1}', bs), { a: [1, 2], t: 1 });
});

test('json_input: ambiguity and junk', () => {
  const coin = F('ref.coin_greedy_vs_dp');
  assert.equal(parseJsonInput('{"coins": [1, 3, 4], "amount": 6} or {"coins": [1, 5, 6], "amount": 10}', coin).status, 'ambiguous');
  assert.equal(parseJsonInput('coins = [1, 3, 4], amount = 6, or amount = 10', coin).status, 'ambiguous');
  assert.equal(parseJsonInput('[1, 3, 4] and 6 or 7', coin).status, 'ambiguous');
  assert.equal(parseJsonInput('greedy fails for some coin systems', coin).status, 'unparseable');
  assert.equal(parseJsonInput('{"coins": [1, 3, 4]}', coin).status, 'unparseable', 'a missing field is not an input');
  assert.equal(parseJsonInput('', coin).status, 'unparseable');
});

test('json_input: an explained answer is read, not made ambiguous by index expressions or sentence ends (templates#T6)', () => {
  const bs = F('ref.bs_step_capped');
  ok(parseJsonInput('a = [1, 2], t = 1 because a[0] <= 1 so lo stays at 0', bs), { a: [1, 2], t: 1 });
  ok(parseJsonInput('a = [1, 2], t = 1. lo = 0, hi = 1, mid = 0 forever', bs), { a: [1, 2], t: 1 });
  const win = F('ref.window_count_vs_prefix');
  ok(parseJsonInput('nums = [1, -1, 1], k = 1. It returns 2, the right count is 3.', win), { nums: [1, -1, 1], k: 1 });
  const tp = F('ref.two_pointer_vs_hash');
  ok(parseJsonInput('nums = [3, 2, 1] target = 5 since nums[0] + nums[1] = 5', tp), { nums: [3, 2, 1], target: 5 });
  // Two different inputs are still ambiguous, and a decimal is still read whole.
  assert.equal(parseJsonInput('a = [1,2], t = 1, or a = [3,4], t = 3', bs).status, 'ambiguous');
  ok(parseJsonInput('a = [1, 2], t = 1.5', bs), { a: [1, 2], t: 1.5 });
});

test('node_alias: English and Chinese aliases, names and compact forms', () => {
  const nodes = (s) => { const r = parseNodeAlias(s, aliasIndex); assert.equal(r.status, 'ok', s); return r.value.nodes; };
  assert.ok(nodes('A min-heap').includes('ds.binary-heap'));
  assert.ok(nodes('I would use a PriorityQueue').includes('ds.binary-heap'));
  assert.ok(nodes('priority queue').includes('ds.binary-heap'));
  assert.ok(nodes('heap').includes('skill.heap'));
  assert.deepEqual(nodes('小顶堆'), ['ds.binary-heap']);
  assert.ok(nodes('用优先队列').includes('skill.heap'));
  assert.deepEqual(nodes('TreeMap'), ['ds.ordered-map']);
  assert.deepEqual(nodes('a balanced BST'), ['ds.ordered-map']);
  assert.deepEqual(nodes('有序集合'), ['ds.ordered-map']);
  assert.deepEqual(nodes('hashmap'), ['ds.hash-map']);
  assert.deepEqual(nodes('Hash-Map'), ['ds.hash-map']);
  assert.deepEqual(nodes('哈希映射'), ['ds.hash-map']);
  assert.deepEqual(nodes('LRU缓存'), ['tech.design-lru']);
  assert.deepEqual(nodes('a hash map plus a doubly linked list').sort(), ['ds.hash-map', 'ds.linked-list-doubly']);
  assert.deepEqual(nodes('hash map plus doubly linked list'), ['tech.design-lru']);
  assert.ok(nodes('a trie').includes('skill.trie'));
  assert.ok(nodes('前缀树').includes('skill.trie'));
});

test('node_alias: negation, weak words, junk', () => {
  const r = parseNodeAlias('not a hash map, I would use a min-heap', aliasIndex);
  assert.deepEqual(r.value.nodes, ['ds.binary-heap']);
  assert.deepEqual(parseNodeAlias('不用哈希映射，用小顶堆', aliasIndex).value.nodes, ['ds.binary-heap']);
  // "set" as a verb does not count next to a real structure name
  assert.deepEqual(parseNodeAlias('I would set up a TreeMap', aliasIndex).value.nodes, ['ds.ordered-map']);
  // a weak alias alone still counts
  assert.deepEqual(parseNodeAlias('a set', aliasIndex).value.nodes, ['ds.hash-set']);
  assert.equal(parseNodeAlias('no idea, sorry', aliasIndex).status, 'unparseable');
  assert.equal(parseNodeAlias('not a heap', aliasIndex).status, 'unparseable');
  assert.throws(() => parseNodeAlias('heap', null));
});
