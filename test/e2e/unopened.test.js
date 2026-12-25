// The tutor shows a solution while no problem is open (unopened.js): the problem comes back in a day, a solve on the same
// day does not count, and a solve from before stays as it is. After every scenario a replay of the log must give the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setup, fakeProblem, DAY, MIN } from './harness.js';
import { approachesFor, installCatalog, transformsFor } from '../../dist/lib/catalog.js';
import { loadCatalog } from '../../dist/lib/learnctl/core.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { beginAudit } from '../../dist/lib/foreign.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';
import { trialReport, renderReport } from '../../dist/lib/learnctl/report.js';
import { CATALOG_DIR, PLUGIN_ROOT } from '../../dist/lib/paths.js';

const fence = (code, lang = 'python') => '```' + lang + '\n' + code + '\n```';
const TWO_SUM = `def twoSum(nums, target):
    seen = {}
    for i, x in enumerate(nums):
        if target - x in seen:
            return [seen[target - x], i]
        seen[x] = i
    return []`;
const SLOW = `def twoSum(nums, target):
    for i in range(len(nums)):
        for j in range(i + 1, len(nums)):
            if nums[i] + nums[j] == target:
                return [i, j]`;
const STAIRS = `class Solution:
    def climbStairs(self, n):
        a, b = 1, 1
        for _ in range(n - 1):
            a, b = b, a + b
        return b`;
const JAVA = `class Solution {
    public int[] twoSum(int[] nums, int target) {
        Map<Integer, Integer> seen = new HashMap<>();
        for (int i = 0; i < nums.length; i++) {
            Integer j = seen.get(target - nums[i]);
            if (j != null) {
                return new int[] { j, i };
            }
            seen.put(nums[i], i);
        }
        return new int[0];
    }
}`;
const CPP = `int lengthOfLongestSubstring(string s) {
    vector<int> last(256, -1);
    int best = 0, left = 0;
    for (int r = 0; r < s.size(); r++) {
        left = max(left, last[s[r]] + 1);
        last[s[r]] = r;
        best = max(best, r - left + 1);
    }
    return best;
}`;
const GO = `func twoSum(nums []int, target int) []int {
    seen := map[int]int{}
    for i, x := range nums {
        if j, ok := seen[target-x]; ok {
            return []int{j, i}
        }
        seen[x] = i
    }
    return nil
}`;
const LRU = `class LRUCache:
    def __init__(self, capacity):
        self.capacity = capacity
        self.data = OrderedDict()

    def get(self, key):
        if key not in self.data:
            return -1
        self.data.move_to_end(key)
        return self.data[key]

    def put(self, key, value):
        self.data[key] = value
        self.data.move_to_end(key)
        if len(self.data) > self.capacity:
            self.data.popitem(last=False)`;
const GO_STACK = `type MinStack struct {
    items []int
    least []int
}
func Constructor() MinStack { return MinStack{} }
func (s *MinStack) Push(x int) {
    s.items = append(s.items, x)
    if len(s.least) == 0 || x <= s.least[len(s.least)-1] {
        s.least = append(s.least, x)
    }
}
func (s *MinStack) Pop() {
    if s.Top() == s.GetMin() {
        s.least = s.least[:len(s.least)-1]
    }
    s.items = s.items[:len(s.items)-1]
}
func (s *MinStack) Top() int { return s.items[len(s.items)-1] }
func (s *MinStack) GetMin() int { return s.least[len(s.least)-1] }`;
const SEARCH = `def search(nums, target):
    lo, hi = 0, len(nums) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        if nums[mid] == target:
            return mid
        if nums[mid] < target:
            lo = mid + 1
        else:
            hi = mid - 1
    return -1`;
const ROB = `def rob(nums):
    a = b = 0
    for x in nums:
        a, b = b, max(b, a + x)
    return b`;
const PROFIT = `def maxProfit(prices):
    low = prices[0]
    best = 0
    for p in prices:
        low = min(low, p)
        best = max(best, p - low)
    return best`;
const NOTICE = (title) => `leetcode-learn: ${title}: you saw the answer, so it comes back in a day. 这题看过答案了，过一天再重做。`;

async function learner(fn, o = { simulation: false }) {
  const s = setup(o);
  s.turn = (asked, answer) => { s.advance(5000); s.say(asked); s.advance(2000); return s.assistant(answer); };
  s.shown = () => s.events('leak_detected').filter((e) => e.payload.unopened).map((e) => e.item_slug);
  s.card = (slug) => { const c = s.db.prepare('SELECT * FROM cards WHERE slug = ?').get(slug); return c && { ...c }; };
  s.solve = async (slug, code) => {
    s.advance(3000);
    s.say('I want ' + slug);
    const e = await s.call('start_episode', { item: slug });
    assert.equal(e.ok, true, JSON.stringify(e));
    s.say('go through it once');
    await s.call('record', { episode_id: e.episode_id, kind: 'plan', text: 'go through it once' });
    s.write(e.episode_id, code);
    s.advance(MIN);
    s.say('submit');
    assert.equal((await s.call('submit', { episode_id: e.episode_id })).verdict, 'AC');
    s.say('it looks back');
    s.closed = await s.call('close_episode', { episode_id: e.episode_id, reason: 'ac' });
    return s.ep(e.episode_id);
  };
  s.sameAfterReplay = () => {
    const live = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), live, 'a replay gives the same');
  };
  try {
    await fn(s);
    s.sameAfterReplay();
  } finally { s.cleanup(); }
}

// ------------------------------------------------------------------ the answer is recorded

for (const [what, asked, answer, slug, title] of [
  ['English, Python', 'Two Sum, just give me the answer', 'Here:\n\n' + fence(TWO_SUM), 'two-sum', 'Two Sum'],
  ['Chinese, Python', '爬楼梯这题直接给我答案', '好的：\n\n' + fence(STAIRS), 'climbing-stairs', 'Climbing Stairs'],
]) {
  test(`an answer with nothing open is recorded, and the learner reads one line (${what})`, () => learner(async (s) => {
    assert.deepEqual(s.turn(asked, answer), { systemMessage: NOTICE(title) });
    const [e] = s.events('leak_detected');
    assert.deepEqual([e.item_slug, e.episode_id, e.payload.unopened, e.payload.severity, e.payload.kind, 'simulation' in e.payload], [slug, null, 1, 'full', 'code', false]);
    const card = s.card(slug);
    assert.deepEqual([card.due_ms, card.interval_days, card.last_outcome, card.reps, card.lapses], [s.now() + DAY, 1, 'reveal', 0, 0]);
  }));
}

test('a solve on the same day does not count and says so; two days later it does', () => learner(async (s) => {
  s.turn('climbing stairs, the answer please', fence(STAIRS));
  s.advance(20 * MIN);
  const first = await s.solve('climbing-stairs', STAIRS);
  assert.deepEqual([first.evidence_w, first.timed_indep_ac, first.unseen_at_start], [0, null, 0]);
  assert.match(s.closed.learner_summary, /this round doesn't count towards your progress/);
  s.advance(3 * DAY);
  assert.equal((await s.solve('climbing-stairs', STAIRS)).evidence_w, 1);
}));

for (const [what, answer, slug] of [
  ['Java', fence(JAVA, 'java'), 'two-sum'], ['C++', fence(CPP, 'cpp'), 'longest-substring-without-repeating-characters'], ['Go', fence(GO, 'go'), 'two-sum'],
  ['a class', fence(LRU), 'lru-cache'], ['a class in Go', fence(GO_STACK, 'go'), 'min-stack'], ['two_sum', fence(TWO_SUM.replace('twoSum', 'two_sum')), 'two-sum'], ['no fence', 'Here:\n\n' + TWO_SUM, 'two-sum'],
  ['two messages of one turn', 'First the idea.\n\n' + fence(TWO_SUM) + '\n\nThat is all.', 'two-sum'],
]) test(`the solution is recognised: ${what}`, () => learner(async (s) => { s.turn('答案', answer); assert.deepEqual(s.shown(), [slug]); }));

for (const [what, asked, answer] of [
  ['an answer in words only', 'answer to two sum?', 'Keep a map from each value to its index. For each number look up the target minus it, and return both positions when it is there.'],
  ['the starter code', 'what is the starter code?', fence('class Solution:\n    def twoSum(self, nums, target):\n        pass')],
  ['the starter of a class', 'LRU 缓存的模板是什么？', fence('class LRUCache:\n    def __init__(self, capacity):\n        pass\n\n    def get(self, key):\n        pass\n\n    def put(self, key, value):\n        pass')],
  ['most of it, with blanks', '无重复最长子串，留两个空给我填', fence(CPP.replace('left = max(left, last[s[r]] + 1)', 'left = ____').replace('r - left + 1', '____'), 'cpp')],
  ['a class with a method left to write', 'how do I start the LRU cache?', fence(LRU.slice(0, LRU.indexOf('    def put')))],
  ['the constructor of a class and calls of it', 'how is LRUCache called?', fence('class LRUCache:\n    def __init__(self, capacity):\n        self.capacity = capacity\n\ncache = LRUCache(2)\ncache.put(1, 1)\ncache.put(2, 2)\ncache.get(1)\ncache.put(3, 3)\ncache.get(2)')],
  ['half of it, with a gap to fill', '两数之和怎么开头？', fence('def twoSum(nums, target):\n    seen = {}\n    for i, x in enumerate(nums):\n        # what do you look up here?\n        pass')],
  ['a general template', 'show me a sliding window template', fence(CPP.replace('lengthOfLongestSubstring', 'longestWindow'), 'cpp')],
  ['a helper of union-find', 'how does union-find work?', fence('def find_boss(x):\n    while boss[x] != x:\n        boss[x] = boss[boss[x]]\n        x = boss[x]\n    return x')],
  ['a concept', '什么是堆？', '堆是一棵完全二叉树。'],
]) test(`nothing is recorded: ${what}`, () => learner(async (s) => { assert.equal(s.turn(asked, answer), null); assert.deepEqual([s.shown(), s.card('two-sum')], [[], undefined]); }));

// ------------------------------------------------------------------ names that several problems share

for (const [what, asked, code, slug] of [
  ['the first of three', 'Search in rotated sorted array, just the answer', SEARCH, 'search-in-rotated-sorted-array'],
  ['the second one, by its number', 'search in rotated sorted array II, the answer', SEARCH, 'search-in-rotated-sorted-array-ii'],
  ['nobody named one', 'what is binary searching?', SEARCH, null],
  ['named in Chinese', '搜索旋转排序数组，给答案', SEARCH, null],
  ['named inside a Chinese sentence', '给我House Robber的答案', ROB, 'house-robber'],
  ['a sequel outside the core', 'house robber ii answer', ROB, null],
  ['with a word that is no number', "house robber I can't do it, show me", ROB, 'house-robber'],
  ['another problem outside the core', 'best time to buy and sell stock, give me the answer', PROFIT, null],
  ['the one with more words in the title', 'best time to buy and sell stock with cooldown, the answer', PROFIT, 'best-time-to-buy-and-sell-stock-with-cooldown'],
]) test(`a shared function name: ${what}`, () => learner(async (s) => { s.turn(asked, fence(code)); assert.deepEqual(s.shown(), slug ? [slug] : []); }));

test('a shared name after the problem was set aside: it is the one that was open last', () => learner(async (s) => {
  s.say('house robber please');
  const e = await s.call('start_episode', { item: 'house-robber' });
  s.advance(MIN);
  s.say('stop here');
  assert.equal((await s.call('close_episode', { episode_id: e.episode_id, reason: 'parked', asked: 'stop here' })).ok, true);
  s.turn('还是直接给我答案吧', fence(ROB));
  assert.deepEqual(s.shown(), ['house-robber']);
  s.turn('and house robber II?', fence(ROB.replace('a = b = 0', 'p = q = 0')));
  assert.deepEqual(s.shown(), ['house-robber']);
}));

// ------------------------------------------------------------------ what is the learner's own

test('their own code, repeated or with one line corrected, is not an answer', () => learner(async (s) => {
  assert.equal(s.turn('Is this ok?\n' + fence(TWO_SUM), 'Yes:\n' + fence(TWO_SUM)), null);
  assert.equal(s.turn('这样写对吗？\n' + fence(TWO_SUM.replace('target - x in', 'target + x in')), '第四行应该是减：\n' + fence(TWO_SUM)), null);
  assert.deepEqual(s.shown(), []);
  s.turn('mine is slow:\n' + fence(SLOW), 'The fast one:\n' + fence(TWO_SUM.replaceAll('seen', 'places')));
}));

test('their slow code answered with the fast one, and code that they said is from a blog, are answers', () => learner(async (s) => {
  s.turn('mine is slow:\n' + fence(SLOW), 'The fast one:\n' + fence(TWO_SUM));
  assert.deepEqual(s.shown(), ['two-sum']);
  s.turn('这是网上找的代码：\n' + fence(STAIRS), '这段代码是这样的：\n' + fence(STAIRS + '  # 最后的结果'));
  assert.deepEqual(s.shown(), ['two-sum', 'climbing-stairs']);
}));

for (const [lang, asked] of [['English', 'talk me through my two sum again'], ['Chinese', '再讲讲我之前写的两数之和']]) {
  test(`solved days ago and talked over again: a line only when it was due, the card keeps its interval, only a solve within the day does not count (${lang})`, () => learner(async (s) => {
    await s.solve('two-sum', TWO_SUM);
    s.advance(3 * DAY);
    await s.solve('two-sum', TWO_SUM);
    const before = s.card('two-sum');
    s.advance(DAY + MIN);
    assert.equal(s.turn(asked, fence(TWO_SUM)), null);
    assert.deepEqual(s.shown(), ['two-sum']);
    assert.deepEqual(s.card('two-sum'), before, 'due later than tomorrow: nothing moves');
    s.advance(20 * DAY); // overdue now
    assert.match(s.turn(asked, fence(TWO_SUM)).systemMessage, /re-test moves to tomorrow/);
    assert.deepEqual(s.card('two-sum'), { ...before, due_ms: s.now() + DAY });
    s.advance(MIN);
    assert.equal((await s.solve('two-sum', TWO_SUM)).evidence_w, 0);
    s.advance(3 * DAY);
    assert.equal((await s.solve('two-sum', TWO_SUM)).evidence_w, 1);
  }));
}

test('solved on LeetCode before: no line and no card', () => learner(async (s) => {
  appendEvent(s.db, s.ctx, { type: 'history_imported', actor: 'harness', source: SRC.tutor, capture: 'observed', attested: 1, session_id: s.sessionId,
    payload: { complete: 1, items: [{ slug: 'two-sum', status: 'SOLVED', last_submitted_s: s.now() / 1000 - 90 * 86400 }] } });
  assert.equal(s.turn('两数之和的写法再给我看看', fence(TWO_SUM)), null);
  assert.deepEqual([s.shown(), s.card('two-sum')], [['two-sum'], undefined]);
  s.advance(MIN);
  assert.equal((await s.solve('two-sum', TWO_SUM)).evidence_w, 0);
}));

test('just solved, then another version; and the same answer once more within the day: once at most', () => learner(async (s) => {
  await s.solve('two-sum', SLOW);
  assert.equal(s.turn('show me the other way', fence(TWO_SUM)), null);
  assert.deepEqual(s.shown(), []);
  assert.ok(s.turn('爬楼梯，看答案', fence(STAIRS)).systemMessage);
  assert.equal(s.turn('again, shorter', fence(STAIRS.replace('n - 1', 'n-1') + '\n')), null);
  assert.deepEqual(s.shown(), ['climbing-stairs']);
  s.advance(2 * DAY);
  assert.ok(s.turn('爬楼梯，看答案', fence(STAIRS)).systemMessage, 'the same words two days later are a new answer');
}));

test('set aside, closed, then the answer: it is recorded, and the resumed problem does not count that day', () => learner(async (s) => {
  s.say('two-sum please');
  const e = await s.call('start_episode', { item: 'two-sum' });
  s.say('先放着吧');
  await s.call('close_episode', { episode_id: e.episode_id, reason: 'parked', asked: '先放着吧' });
  assert.deepEqual(s.turn('算了，直接给我看答案', fence(TWO_SUM)), { systemMessage: NOTICE('Two Sum') });
  s.advance(MIN);
  assert.equal((await s.solve('two-sum', TWO_SUM)).evidence_w, 0);
}));

// ------------------------------------------------------------------ the answer first, then the problem opened

for (const asked of ['Just give me the answer to two-sum.', '直接告诉我 two-sum 的答案']) {
  test(`the answer first and the problem opened after it, in one turn: it does not count, and nobody apologises (${asked})`, () => learner(async (s) => {
    s.advance(3000);
    s.say(asked);
    s.advance(1000);
    appendFileSync(s.transcript, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: fence(TWO_SUM) }] }, uuid: 'early', timestamp: new Date(s.now()).toISOString() }) + '\n');
    s.advance(1000);
    const e = await s.call('start_episode', { item: 'two-sum' });
    s.advance(1000);
    assert.equal(s.assistant('It is open now.'), null);
    s.say('go through it once');
    await s.call('record', { episode_id: e.episode_id, kind: 'plan', text: 'go through it once' });
    s.write(e.episode_id, TWO_SUM);
    s.advance(MIN);
    s.say('submit');
    await s.call('submit', { episode_id: e.episode_id });
    s.say('done');
    await s.call('close_episode', { episode_id: e.episode_id, reason: 'ac' });
    assert.equal(s.ep(e.episode_id).provenance, 'contaminated');
    assert.deepEqual(s.shown(), []);
  }));
}

test('the answer to another problem before the opening is recorded for that one, and not held against the new one', () => learner(async (s) => {
  s.advance(3000);
  s.say('show me climbing stairs again, then I want two-sum');
  s.advance(1000);
  appendFileSync(s.transcript, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: fence(STAIRS) }] }, uuid: 'early', timestamp: new Date(s.now()).toISOString() }) + '\n');
  s.advance(1000);
  const e = await s.call('start_episode', { item: 'two-sum' });
  s.advance(1000);
  assert.deepEqual(s.assistant('It is open now.'), { systemMessage: NOTICE('Climbing Stairs') });
  assert.deepEqual([s.shown(), s.events('leak_detected').length, s.ep(e.episode_id).leak_before_ac], [['climbing-stairs'], 1, 0]);
  assert.equal(s.card('climbing-stairs').interval_days, 1);
}));

// ------------------------------------------------------------------ names that several problems share, and the learner's own file

const ROTATED = `class Solution:
    def search(self, nums, target):
        a, b = 0, len(nums) - 1
        while a <= b:
            m = (a + b) // 2
            if nums[m] == target:
                return m
            if nums[a] <= nums[m]:
                if nums[a] <= target < nums[m]:
                    b = m - 1
                else:
                    a = m + 1
            elif nums[m] < target <= nums[b]:
                a = m + 1
            else:
                b = m - 1
        return -1`;
const COOLDOWN = `class Solution:
    def maxProfit(self, prices):
        hold, sold, rest = float("-inf"), 0, 0
        for x in prices:
            hold, sold, rest = max(hold, rest - x), hold + x, max(rest, sold)
        return max(sold, rest)`;
const SIGNATURES = { 'binary-search': 'search(self, nums: List[int], target: int) -> int', 'search-in-rotated-sorted-array': 'search(self, nums: List[int], target: int) -> int',
  'best-time-to-buy-and-sell-stock-with-cooldown': 'maxProfit(self, prices: List[int]) -> int', 'two-sum': 'twoSum(self, nums: List[int], target: int) -> List[int]' };
/** A problem with LeetCode's own function name. */
const named = { simulation: false, problem: (slug) => { const p = fakeProblem(slug); if (SIGNATURES[slug]) p.codeSnippets[0].code = `class Solution:\n    def ${SIGNATURES[slug]}:\n        `; return p; } };
/** The tutor writes this in the middle of its turn. */
const write = (s, text) => { s.advance(1000); appendFileSync(s.transcript, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, uuid: 'mid-' + s.now(), timestamp: new Date(s.now()).toISOString() }) + '\n'); s.advance(1000); };
const open = async (s, slug, asked) => { const e = await s.call('start_episode', { item: slug, asked }); assert.equal(e.ok, true, JSON.stringify(e)); s.advance(1000); return e.episode_id; };
const finish = async (s, id, code) => {
  s.advance(MIN);
  s.say('go through it once');
  await s.call('record', { episode_id: id, kind: 'plan', text: 'go through it once' });
  s.write(id, code);
  s.advance(MIN);
  s.say('submit');
  assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
  s.say('done');
  await s.call('close_episode', { episode_id: id, reason: 'ac' });
  const e = s.ep(id);
  return [e.provenance, e.evidence_w];
};
const ALONE = ['independent', 1];

for (const asked of ['Show me the answer to binary-search, then open search-in-rotated-sorted-array.', '给我看 binary-search 的答案，然后打开 search-in-rotated-sorted-array']) {
  test(`the answer to one problem, then another with the same function name opened in that turn: the solve is theirs (${asked})`, () => learner(async (s) => {
    s.advance(3000);
    s.say('binary-search please');
    const first = await open(s, 'binary-search', 'binary-search please');
    s.assistant('It is open.');
    s.advance(5000);
    s.say(asked);
    assert.equal((await s.call('reveal', { episode_id: first, asked })).ok, true);
    write(s, fence(SEARCH));
    const id = await open(s, 'search-in-rotated-sorted-array', asked);
    s.assistant('The next one is open.');
    assert.deepEqual(await finish(s, id, ROTATED), ALONE);
    assert.deepEqual(s.shown(), []);
  }, named));
}

for (const asked of ['Just give me the answer to best time to buy and sell stock, then open best-time-to-buy-and-sell-stock-with-cooldown.', '买卖股票的最佳时机直接给答案，然后打开 best-time-to-buy-and-sell-stock-with-cooldown：best time to buy and sell stock 我不想做了']) {
  test(`the same with a problem the plugin does not have (${asked})`, () => learner(async (s) => {
    s.advance(3000);
    s.say(asked);
    assert.match((await s.call('start_episode', { item: 'best-time-to-buy-and-sell-stock', asked, wants: 'answer' })).next, /Nothing about it is recorded/);
    write(s, fence(PROFIT));
    const id = await open(s, 'best-time-to-buy-and-sell-stock-with-cooldown', asked);
    s.assistant('It is open.');
    assert.deepEqual(await finish(s, id, COOLDOWN), ALONE);
  }, named));
}

for (const [asked, slug, code] of [
  ['Search in Rotated Sorted Array, just the answer', 'search-in-rotated-sorted-array', ROTATED],
  ['直接给我 search-in-rotated-sorted-array 的答案', 'search-in-rotated-sorted-array', ROTATED],
  ['best time to buy and sell stock with cooldown, just show me', 'best-time-to-buy-and-sell-stock-with-cooldown', COOLDOWN],
]) {
  test(`they named only this one of the problems with that name: the answer before the opening counts (${asked})`, () => learner(async (s) => {
    s.advance(3000);
    s.say(asked);
    write(s, fence(code));
    const id = await open(s, slug, asked);
    s.assistant('It is open.');
    assert.deepEqual(await finish(s, id, code.replace(' - 1', '-1')), ['contaminated', 0]);
  }, named));
}

for (const [asked, gap, recorded] of [['How do I write a normal search by halves in Python?', 0, []], ['普通的二分查找怎么写？', 0, []], ['普通的二分查找怎么写？', 3, []], ['How does a normal binary search look in Python?', 0, ['binary-search']]]) {
  test(`a general question after a problem with that function name was set aside is not its answer (${asked} ${gap})`, () => learner(async (s) => {
    s.advance(3000);
    s.say('search-in-rotated-sorted-array please');
    let id = await open(s, 'search-in-rotated-sorted-array', 'search-in-rotated-sorted-array please');
    s.assistant('Open.');
    s.advance(5000);
    s.say('set it aside for now');
    await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'set it aside for now' });
    s.assistant('Done.');
    for (let i = 0; i < gap; i++) s.turn('ok ' + i, 'ok');
    s.turn(asked, 'Like this:\n' + fence(SEARCH));
    assert.deepEqual(s.shown(), recorded);
    s.advance(5000);
    s.say('ok, back to search-in-rotated-sorted-array');
    id = await open(s, 'search-in-rotated-sorted-array', 'ok, back to search-in-rotated-sorted-array');
    s.assistant('Open.');
    assert.deepEqual(await finish(s, id, ROTATED), ALONE);
  }, named));
}
test('set aside and asked for in one message: the name in it counts, though the problem closed after it', () => learner(async (s) => {
  s.advance(3000);
  s.say('two-sum please');
  const id = await open(s, 'two-sum', 'two-sum please');
  s.assistant('Open.');
  s.advance(5000);
  const asked = 'Leave this. Search in rotated sorted array, just the answer';
  s.say(asked);
  await s.call('close_episode', { episode_id: id, reason: 'parked', asked });
  s.advance(1000);
  s.assistant(fence(ROTATED));
  assert.deepEqual(s.shown(), ['search-in-rotated-sorted-array']);
}, named));

for (const [lang, stop, again, back] of [['en', 'set it aside for now', 'show me my code for search in rotated sorted array again', 'ok, back to search-in-rotated-sorted-array'],
  ['zh', '先放一放', '把我写的 search in rotated sorted array 再给我看看', '好，继续 search-in-rotated-sorted-array']]) {
  test(`their own file shown to them is no answer: they go on the same day, and it counts (${lang})`, () => learner(async (s) => {
    s.advance(3000);
    s.say('search-in-rotated-sorted-array please');
    let id = await open(s, 'search-in-rotated-sorted-array', 'search-in-rotated-sorted-array please');
    s.assistant('Open.');
    s.write(id, ROTATED);
    s.advance(5000);
    s.say(stop);
    await s.call('close_episode', { episode_id: id, reason: 'parked', asked: stop });
    s.assistant('Done.');
    assert.equal(s.turn(again, 'This is your file:\n' + fence(ROTATED)), null);
    assert.deepEqual(s.shown(), []);
    s.advance(5000);
    s.say(back);
    id = await open(s, 'search-in-rotated-sorted-array', back);
    s.assistant('Open.');
    assert.deepEqual(await finish(s, id, ROTATED), ALONE);
  }, named));
  for (const when of ['before', 'after']) {
    test(`days later, their old file shown ${when} the problem opens in the same turn: the solve is theirs (${lang})`, () => learner(async (s) => {
      s.advance(3000);
      s.say('two-sum please');
      let id = await open(s, 'two-sum', 'two-sum please');
      s.assistant('Open.');
      s.write(id, 'class Solution:\n' + TWO_SUM.replace('(nums', '(self, nums').replace(/^/gm, '    '));
      s.advance(5000);
      s.say(stop);
      await s.call('close_episode', { episode_id: id, reason: 'parked', asked: stop });
      s.advance(2 * DAY);
      s.newSession();
      const asked = lang === 'en' ? 'back to two-sum, show me what I had' : '回到 two-sum，给我看看之前写的';
      s.say(asked);
      if (when === 'before') write(s, 'You had this:\n' + fence(TWO_SUM));
      id = await open(s, 'two-sum', asked);
      if (when === 'after') write(s, 'You had this:\n' + fence(TWO_SUM));
      assert.equal(s.assistant('It is open.'), null);
      assert.deepEqual(await finish(s, id, TWO_SUM), ALONE);
    }, named));
  }
}

test('their own slow solve shown again, then the faster way found alone: it counts in full', () => {
  let features;
  return learner(async (s) => {
    installCatalog(s.db, loadCatalog(CATALOG_DIR), { nowMs: s.now() });
    rebuild(s.db, s.ctx);
    const t = transformsFor(s.db, 'two-sum')[0];
    const reads = (id) => { features = approachesFor(s.db, 'two-sum').find((a) => a.approach_id === id).signature.filter((x) => !x.startsWith('!')); };
    reads(t.from_approach);
    await s.solve('two-sum', SLOW);
    s.advance(3 * DAY);
    s.newSession();
    s.turn('show me the two sum code I wrote last week', 'Your file:\n' + fence(SLOW));
    assert.deepEqual(s.events('leak_detected').map((e) => e.payload.own_file), [1]);
    s.advance(2 * DAY);
    s.newSession();
    s.say('go on');
    reads(t.to_approach);
    const { started } = await s.startPlanned((x) => x.goal === 'optimize');
    assert.equal(started?.ok, true, JSON.stringify(started));
    s.assistant('Open.');
    assert.deepEqual(await finish(s, started.episode_id, TWO_SUM), ALONE);
    assert.equal(s.ep(started.episode_id).assisted_reason, null);
  }, { ...named, extract: async () => ({ ok: true, extractor_version: 't', features }) });
});

// ------------------------------------------------------------------ simulation and the learner's own record

test('an answer in a simulation counts only in the simulation\'s record', () => learner(async (s) => {
  const record = (simulation) => appendEvent(s.db, s.ctx, { type: 'settings_changed', actor: 'harness', source: SRC.learnctl, capture: 'observed', payload: { key: 'simulation', value: simulation } });
  record(true);
  s.turn('两数之和，答案', fence(TWO_SUM));
  assert.equal(s.events('leak_detected')[0].payload.simulation, 1);
  assert.ok(s.card('two-sum'));
  assert.equal(trialReport(s.db).shown_unopened, 0);
  assert.equal(trialReport(s.db, { includeSimulation: true }).shown_unopened, 1);
  s.sameAfterReplay();
  record(false);
  rebuild(s.db, s.ctx);
  assert.equal(s.card('two-sum'), undefined);
  s.ctx.simulation = false;
  s.db.prepare('UPDATE launches SET simulation = 0').run();
  s.advance(MIN);
  assert.equal((await s.solve('two-sum', TWO_SUM)).evidence_w, 1, 'the simulated answer says nothing about the learner');
}, { simulation: true }));

test('the report counts these answers apart', () => learner(async (s) => {
  s.turn('two sum answer', fence(TWO_SUM));
  const r = trialReport(s.db);
  assert.deepEqual([r.shown_unopened, r.reveals, r.leaks.pre_ac_full], [1, 0, 0]);
  assert.match(renderReport(r), /^Answers shown while no problem was open: 1$/m);
}));

// ------------------------------------------------------------------ two hooks at once

test('two Stop hooks at the same moment store it once, and one of them tells the learner', () => learner(async (s) => {
  s.advance(3000);
  s.say('two sum answer');
  s.advance(1000);
  appendFileSync(s.transcript, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: fence(TWO_SUM) }] }, uuid: 'answer', timestamp: new Date(s.now()).toISOString() }) + '\n');
  // Real processes have the real clock: the launch must not be over for them.
  s.db.prepare('UPDATE launches SET expires_ms = ?').run(Date.now() + DAY);
  const input = JSON.stringify({ hook_event_name: 'Stop', session_id: s.sessionId, transcript_path: s.transcript, last_assistant_message: fence(TWO_SUM), stop_hook_active: false });
  const hook = () => new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'hook.js'), 'stop'], { env: { ...process.env, ...s.env, LEARN_HOME: s.home } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', () => resolve(out.trim()));
    p.stdin.end(input);
  });
  const said = await Promise.all([hook(), hook(), hook()]);
  assert.deepEqual(s.shown(), ['two-sum'], said.join('|'));
  assert.deepEqual(said.filter(Boolean).map((x) => JSON.parse(x)), [{ systemMessage: NOTICE('Two Sum') }]);
}));

// ------------------------------------------------------------------ another process holds the database

test('the database is held when the turn ends: the notices that were waiting still arrive', () => learner(async (s) => {
  s.advance(3000);
  s.say('two sum answer');
  s.advance(1000);
  const { launch_id } = s.db.prepare('SELECT launch_id FROM launches').get();
  s.db.prepare("UPDATE launches SET mode = 'in_session'").run();
  beginAudit(s.db, s.ctx, { sessionId: s.sessionId, launchId: launch_id, transcriptPath: s.transcript });
  s.db.prepare('UPDATE foreign_scan SET pending = ? WHERE session_id = ?').run(JSON.stringify(['leetcode-learn: a waiting notice.']), s.sessionId);
  // Held from the moment the notices were taken out: the answer cannot be stored any more.
  s.db.exec("CREATE TEMP TRIGGER held BEFORE INSERT ON events WHEN NEW.type = 'leak_detected' BEGIN SELECT RAISE(ABORT, 'database is locked'); END");
  assert.match(s.assistant(fence(TWO_SUM)).systemMessage, /a waiting notice\./);
  assert.deepEqual(s.shown(), []);
  assert.throws(() => s.assistant(fence(TWO_SUM)), /locked/, 'with nothing to tell, the reason goes to the debug log as before');
  s.db.exec('DROP TRIGGER held');
}));

// ------------------------------------------------------------------ the line that asks the tutor to open the problem

test('while nothing is open each learner message carries the line; an open problem or a background hook does not', () => learner(async (s) => {
  const line = (r) => r.hookSpecificOutput.additionalContext;
  for (const text of ['Two Sum, just give me the answer', '爬楼梯直接给答案']) {
    const said = line(s.say(text));
    assert.ok(said.startsWith('leetcode-learn: Open episode: none. What is said about a problem now is not recorded.'), said);
    assert.match(said, /first start_episode\(item=<titleSlug>, asked=<their whole sentence>, wants="answer" if they want the solution itself\); then reveal shows it\./);
    assert.match(said, /Do not write a solution yourself unless start_episode says so\. One they solved: open nothing; show its code or, with no file, your own\. Do not ask for a path\./);
    assert.ok(said.length <= 540, `${said.length}`); // read with every message
    assert.match(said, /General questions, comparing problems, and talking over one they solved or saw need no call\./);
  }
  assert.doesNotMatch(line(s.say('<task-notification>\n<status>completed</status>\n</task-notification>')), /is not recorded/);
  s.say('two-sum please');
  await s.call('start_episode', { item: 'two-sum' });
  assert.doesNotMatch(line(s.say('hm')), /is not recorded/);
}));

for (const asked of ['best time to buy and sell stock, just give me the answer', '买卖股票的最佳时机，直接给我答案']) {
  test(`a problem the plugin does not have: the tutor is told to write the answer, also while another problem is open (${asked})`, () => learner(async (s) => {
    s.say(asked);
    const slug = 'best-time-to-buy-and-sell-stock';
    let r = await s.call('start_episode', { item: slug, asked, wants: 'answer' });
    const OUTSIDE = /^They asked for the answer, and they get it in this reply, unless it may be from a running contest\. Write a full solution of your own now, .*The rule against writing solutions does not hold here\. This problem is not among the \d+ that this plugin has, so it cannot be opened here\. Nothing about it is recorded\. Only if `item` was not the titleSlug/;
    assert.equal(r.ok, true);
    assert.match(r.next, OUTSIDE);
    assert.equal(s.assistant(fence(PROFIT)), null);
    s.advance(MIN);
    s.say('two-sum please');
    const e = await s.call('start_episode', { item: 'two-sum' });
    s.advance(MIN);
    s.say(asked);
    r = await s.call('start_episode', { item: slug, asked, wants: 'answer' });
    assert.match(r.next, OUTSIDE);
    assert.match(r.set_aside, /set aside for another day/);
    s.advance(1000);
    assert.equal(s.assistant(fence(PROFIT)), null);
    assert.deepEqual([s.ep(e.episode_id).outcome, s.ep(e.episode_id).leak_before_ac, s.events('leak_detected').length], ['parked', 0, 0]);
  }));
}
