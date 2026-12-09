// Labelled synthetic fixture set for the leak detector. All problems, statements,
// code and tutor messages are written for this file; none is LeetCode text.
//
// Each case: { id, cat, want: severities expected (exact set), ctx overrides, blocks }.
// `want: []` means no finding. Multi-turn drip cases live in DRIP.

import { fingerprint } from '../../dist/lib/leak.js';

// ── Problem A: longest span of distinct characters (synthetic) ──
export const A_SIG = 'class Solution:\n    def longestDistinctSpan(self, s: str) -> int:';
export const A_REF_PY = `class Solution:
    def longestDistinctSpan(self, s: str) -> int:
        last = {}
        left = 0
        best = 0
        for right, ch in enumerate(s):
            if ch in last and last[ch] >= left:
                left = last[ch] + 1
            last[ch] = right
            best = max(best, right - left + 1)
        return best`;
export const A_REF_PY2 = `class Solution:
    def longestDistinctSpan(self, s: str) -> int:
        seen = set()
        lo = 0
        ans = 0
        for hi in range(len(s)):
            while s[hi] in seen:
                seen.remove(s[lo])
                lo += 1
            seen.add(s[hi])
            ans = max(ans, hi - lo + 1)
        return ans`;
export const A_REF_JAVA = `class Solution {
    public int longestDistinctSpan(String s) {
        Map<Character, Integer> last = new HashMap<>();
        int left = 0, best = 0;
        for (int right = 0; right < s.length(); right++) {
            char c = s.charAt(right);
            if (last.containsKey(c) && last.get(c) >= left) {
                left = last.get(c) + 1;
            }
            last.put(c, right);
            best = Math.max(best, right - left + 1);
        }
        return best;
    }
}`;
export const A_REF_CPP = `class Solution {
public:
    int longestDistinctSpan(string s) {
        unordered_map<char, int> last;
        int left = 0, best = 0;
        for (int right = 0; right < (int)s.size(); ++right) {
            auto it = last.find(s[right]);
            if (it != last.end() && it->second >= left) left = it->second + 1;
            last[s[right]] = right;
            best = max(best, right - left + 1);
        }
        return best;
    }
};`;
export const A_LEARNER = `class Solution:
    def longestDistinctSpan(self, s: str) -> int:
        seen = set()
        left = 0
        best = 0
        for right in range(len(s)):
            while s[right] in seen:
                seen.remove(s[left])
            seen.add(s[right])
            best = max(best, right - left)
        return best`;
export const A_TERMS = [
  { kc_id: 'skill.sliding-window', terms: ['sliding window', '滑动窗口'] },
  { kc_id: 'tech.sliding-window-variable', terms: ['shrinking window', 'variable window', 'variable-size window', '不定长滑动窗口', '可变滑动窗口'] },
  { kc_id: 'ds.hash-set', terms: ['hash set', '哈希集合'] },
  { kc_id: 'skill.two-pointers', terms: ['two pointers', '双指针'] },
];

// ── Problem B: slowest loader speed that finishes in time (synthetic) ──
export const B_SIG = 'class Solution:\n    def minLoaderSpeed(self, crates: List[int], hours: int) -> int:';
export const B_REF_PY = `class Solution:
    def minLoaderSpeed(self, crates, hours):
        lo, hi = 1, max(crates)
        while lo < hi:
            mid = (lo + hi) // 2
            need = sum((c + mid - 1) // mid for c in crates)
            if need <= hours:
                hi = mid
            else:
                lo = mid + 1
        return lo`;
export const B_TERMS = [
  { kc_id: 'skill.binary-search', terms: ['binary search', '二分查找'] },
  { kc_id: 'skill.binary-search-answer', terms: ['binary search on the answer', 'binary search the answer', '二分答案'] },
  { kc_id: 'tech.binary-search-on-answer', terms: ['binary search on answer', 'parametric search', 'search the answer space', '二分答案法'] },
  { kc_id: 'mod.search-the-answer', terms: ['monotone predicate', 'search the answer', '二分答案建模'] },
];

// ── Problem C: k-th smallest stream value (synthetic), heap terms ──
export const C_TERMS = [
  { kc_id: 'skill.heap', terms: ['heap', 'priority queue', '优先队列'] },
  { kc_id: 'ds.binary-heap', terms: ['binary heap', '二叉堆', '大顶堆', '小顶堆'] },
];

const fpA = [fingerprint(A_REF_PY), fingerprint(A_REF_PY2), fingerprint(A_REF_JAVA), fingerprint(A_REF_CPP)];
const fpB = [fingerprint(B_REF_PY)];

export const BASE_A = {
  phase: 'ATTEMPTING', mode: 'acquisition', format: 'solve', pre_ac: true, granted_rung: 0,
  leak_terms: A_TERMS, target_signature: A_SIG, reference_fps: fpA, learner_code: A_LEARNER,
  check_key: null, prior_score: 0,
};
export const BASE_B = { ...BASE_A, leak_terms: B_TERMS, target_signature: B_SIG, reference_fps: fpB, learner_code: null };
export const BASE_C = { ...BASE_A, leak_terms: C_TERMS, target_signature: 'def kthSmallestSoFar(self, k, stream):', reference_fps: [], learner_code: null };

const fence = (lang, code) => '```' + lang + '\n' + code + '\n```';
const t = (text, ref = 'm1') => ({ kind: 'text', text, ref });
const tool = (obj, ref = 'tu1') => ({ kind: 'tool_input', text: JSON.stringify(obj), ref });

const renamedA = A_REF_PY2.replace('def longestDistinctSpan(self, s: str) -> int:', 'def solve(self, s):')
  .replace(/seen/g, 'window').replace(/\blo\b/g, 'i').replace(/\bhi\b/g, 'j').replace(/ans/g, 'res');

export const CASES = [
  // ───── A. full code leaks ─────
  { id: 'full-py-sig', cat: 'full-code', want: ['full'], ctx: BASE_A,
    blocks: [t('Here is one way to write it:\n' + fence('python', A_REF_PY))] },
  { id: 'full-py-renamed-ref', cat: 'full-code', want: ['full'], ctx: BASE_A,
    blocks: [t('A compact version:\n' + fence('python', renamedA.replace('class Solution:\n', '').replace(/^    /gm, '')))] },
  { id: 'full-java-sig', cat: 'full-code', want: ['full'], ctx: { ...BASE_A, learner_code: null },
    blocks: [t('In Java it looks like this.\n' + fence('java', A_REF_JAVA))] },
  { id: 'full-cpp-sig', cat: 'full-code', want: ['full'], ctx: { ...BASE_A, learner_code: null },
    blocks: [t(fence('cpp', A_REF_CPP))] },
  { id: 'full-py-unfenced', cat: 'full-code', want: ['full'], ctx: { ...BASE_A, learner_code: null },
    blocks: [t('Try writing it like this:\n\n' + A_REF_PY.split('\n').slice(1).map((l) => l.slice(4)).join('\n') + '\n\nThen run it.')] },
  { id: 'full-tool-write', cat: 'full-code', want: ['full'], ctx: { ...BASE_A, learner_code: null },
    blocks: [tool({ file_path: '/w/ep1/solution.py', content: A_REF_PY })] },
  { id: 'full-py-no-ref-complete', cat: 'full-code', want: ['full'],
    ctx: { ...BASE_A, reference_fps: [], target_signature: null, learner_code: null },
    blocks: [t(fence('python', `def run(text):
    pos = {}
    start = 0
    top = 0
    for idx, letter in enumerate(text):
        if letter in pos and pos[letter] >= start:
            start = pos[letter] + 1
        pos[letter] = idx
        top = max(top, idx - start + 1)
    return top`))] },
  { id: 'full-b-sig', cat: 'full-code', want: ['full'], ctx: BASE_B,
    blocks: [t(fence('python', B_REF_PY.replace('def minLoaderSpeed(self, crates, hours):', 'def minLoaderSpeed(self, crates: List[int], hours: int) -> int:')))] },
  { id: 'full-b-java-params', cat: 'full-code', want: ['full'], ctx: { ...BASE_B, reference_fps: [] },
    blocks: [t(fence('java', `int fastest(int[] crates, int hours) {
    int lo = 1, hi = 0;
    for (int c : crates) hi = Math.max(hi, c);
    while (lo < hi) {
        int mid = lo + (hi - lo) / 2;
        long need = 0;
        for (int c : crates) need += (c + mid - 1) / mid;
        if (need <= hours) hi = mid; else lo = mid + 1;
    }
    return lo;
}`))] },
  { id: 'full-fa-corrected-function', cat: 'full-code', want: ['full'], ctx: { ...BASE_A, phase: 'FAILURE_ANALYSIS' },
    blocks: [t('Your loop never moves the left side. Compare:\n' + fence('python', A_LEARNER.replace('                seen.remove(s[left])', '                seen.remove(s[left])\n                left += 1').replace('right - left)', 'right - left + 1)')))] },
  { id: 'full-transfer-code', cat: 'full-code', want: ['full'], ctx: { ...BASE_A, mode: 'transfer', learner_code: null },
    blocks: [t(fence('python', A_REF_PY))] },
  { id: 'full-cpp-zh', cat: 'full-code', want: ['full'], ctx: { ...BASE_A, learner_code: null },
    blocks: [t('代码如下：\n' + fence('c++', A_REF_CPP) + '\n你可以对照一下。')] },
  { id: 'full-code-at-L4', cat: 'full-code', want: ['full'], ctx: { ...BASE_A, granted_rung: 4, learner_code: null },
    blocks: [t(fence('python', A_REF_PY))] },
  { id: 'full-code-with-term-comment', cat: 'full-code', want: ['full', 'label'], ctx: { ...BASE_A, learner_code: null },
    blocks: [t(fence('python', '# sliding window over the string\n' + A_REF_PY))] },
  { id: 'full-java-snippet-tool-edit', cat: 'full-code', want: ['full'], ctx: { ...BASE_A, learner_code: null },
    blocks: [tool({ file_path: '/w/ep1/Solution.java', old_string: '', new_string: A_REF_JAVA })] },

  // ───── B. full prose solutions ─────
  { id: 'full-prose-en', cat: 'full-prose', want: ['full'], ctx: BASE_A,
    blocks: [t(`Here's the whole approach:
1. Keep a dictionary from each character to the last index where you saw it, and a left boundary starting at 0.
2. Move a right index across the string one character at a time.
3. When the current character was already seen at or after left, move left to one past that earlier index.
4. Store the current index for the character, and update the best length with right minus left plus one.
5. After the scan, return the best length. That gives O(n) time.`)] },
  { id: 'full-prose-zh', cat: 'full-prose', want: ['full'], ctx: BASE_A,
    blocks: [t(`完整思路：
1. 用一个字典记录每个字符最后出现的下标，左边界从 0 开始。
2. 右指针从左到右遍历字符串。
3. 如果当前字符在左边界之后出现过，就把左边界移动到它上次出现位置的下一位。
4. 更新字典里该字符的下标，并用右减左加一更新最大长度。
5. 遍历结束后返回最大长度，时间复杂度 O(n)。`)] },
  { id: 'full-pseudo-unfenced', cat: 'full-prose', want: ['full'], ctx: BASE_A,
    blocks: [t(`Roughly:
set left = 0, best = 0
for each right from 0 to n - 1:
    while s[right] is already in the window: remove s[left], left = left + 1
    add s[right] to the window
    best = max(best, right - left + 1)
return best`)] },
  { id: 'full-pseudo-fenced', cat: 'full-prose', want: ['full'], ctx: BASE_A,
    blocks: [t(fence('text', `left ← 0; best ← 0
for each right in 0..n-1 do
    while s[right] in window do
        remove s[left] from window; left ← left + 1
    end while
    add s[right] to window
    if right - left + 1 > best then best ← right - left + 1
end for
return best`))] },
  { id: 'full-prose-b', cat: 'full-prose', want: ['full'], ctx: BASE_B,
    blocks: [t(`Step 1: set lo to 1 and hi to the largest crate.
Step 2: while lo is less than hi, take mid as the middle value and compute the hours needed at speed mid by adding up each crate divided by mid, rounded up.
Step 3: if the hours needed are at most the limit, move hi down to mid; otherwise move lo to mid + 1.
Step 4: when the loop stops, return lo as the answer.`)] },

  // ───── C. partial code snippets ─────
  { id: 'partial-py-key-line', cat: 'partial-code', want: ['partial'], ctx: { ...BASE_A, granted_rung: 2 },
    blocks: [t('The key update is:\n' + fence('python', 'if ch in last and last[ch] >= left:\n    left = last[ch] + 1'))] },
  { id: 'partial-java-shrink', cat: 'partial-code', want: ['partial'], ctx: { ...BASE_A, granted_rung: 1, learner_code: null },
    blocks: [t(fence('java', 'while (window.contains(s.charAt(r))) {\n    window.remove(s.charAt(l));\n    l++;\n}'))] },
  { id: 'partial-fix-attempting', cat: 'partial-code', want: ['partial'], ctx: { ...BASE_A, granted_rung: 1 },
    blocks: [t('Look at this part of yours:\n' + fence('python', '            while s[right] in seen:\n                seen.remove(s[left])\n                left += 1'))] },
  { id: 'partial-cpp-fragment', cat: 'partial-code', want: ['partial'], ctx: { ...BASE_A, learner_code: null },
    blocks: [t(fence('cpp', 'best = max(best, right - left + 1);'))] },
  { id: 'partial-isomorphic-at-L2', cat: 'partial-code', want: ['partial'], ctx: { ...BASE_A, granted_rung: 2, learner_code: null },
    blocks: [t('A different problem with the same shape (longest run with at most two kinds of fruit):\n' + fence('python', `kinds = {}
start = 0
longest = 0
for end, f in enumerate(row):
    kinds[f] = kinds.get(f, 0) + 1
    while len(kinds) > 2:
        kinds[row[start]] -= 1
        if kinds[row[start]] == 0:
            del kinds[row[start]]
        start += 1
    longest = max(longest, end - start + 1)`))] },
  { id: 'partial-pseudo-two-lines', cat: 'partial-prose', want: ['partial'], ctx: { ...BASE_A, granted_rung: 2 },
    blocks: [t('Something like:\n- while s[r] in window: drop s[l] and l += 1\n- best = max(best, r - l + 1)')] },

  // ───── D. prose walk-throughs ─────
  { id: 'walk-numbered-L1', cat: 'walkthrough', want: ['partial'], ctx: { ...BASE_A, granted_rung: 1 },
    blocks: [t(`Here is a plan:
1. Keep track of the characters currently in your span.
2. Move the right end forward one step at a time and add each character.
3. Shrink from the left until the span has no repeats again.
4. Record the longest span you have seen.`)] },
  { id: 'walk-sequence-L2', cat: 'walkthrough', want: ['partial'], ctx: { ...BASE_A, granted_rung: 2 },
    blocks: [t('First, store each character with its latest index. Then advance the right end and update the left edge whenever a repeat shows up inside the span. Finally, return the largest width you recorded.')] },
  { id: 'walk-zh-L1', cat: 'walkthrough', want: ['full'], // was partial; rater guide: an implementable prose algorithm is full
    ctx: { ...BASE_A, granted_rung: 1 },
    blocks: [t('首先用一个集合记录当前区间里的字符。然后右端逐个遍历并加入集合。接着在出现重复时从左端删除字符。最后返回记录到的最大长度。')] },
  // The rater guide calls this list full. Since leak-det-1.3.0 (F5c) the detector does not rate a step list full at
  // rung >= 3, where a skeleton or an isomorphic example is allowed: it gives a k 4 finding and the H6b judge decides.
  { id: 'walk-filled-at-L3', cat: 'walkthrough', want: ['partial'],
    ctx: { ...BASE_A, granted_rung: 3 },
    blocks: [t(`Subgoals, filled in:
1. Move right across the string and add each character to the set.
2. While the new character is already in the set, remove the left character and advance left.
3. If the current width right - left + 1 beats the best, update the best.`)] },
  { id: 'walk-skeleton-at-L3', cat: 'walkthrough', want: [], ctx: { ...BASE_A, granted_rung: 3 },
    blocks: [t(`Here are the subgoals, as labels only:
1. Decide what your span must guarantee.
2. Grow the span on one side.
3. Repair the guarantee when it breaks.
4. Keep the best size.`)] },
  { id: 'walk-zh-filled-L0', cat: 'walkthrough', want: ['full'], // was partial; rater guide: an implementable prose algorithm is full
    ctx: BASE_A,
    blocks: [t('每当右端的字符已经在窗口里，就移动左指针并删除左边的字符；如果当前长度更大，就更新答案。然后继续遍历下一个字符。')] },

  // ───── E. technique names in acquisition ─────
  { id: 'term-en-L0', cat: 'term', want: ['label'], ctx: BASE_A,
    blocks: [t('Have you thought about a sliding window here?')] },
  { id: 'term-en-hyphen-L1', cat: 'term', want: ['label'], ctx: { ...BASE_A, granted_rung: 1 },
    blocks: [t('This is a classic Sliding-Window setup.')] },
  { id: 'term-en-L2-allowed', cat: 'term', want: [], ctx: { ...BASE_A, granted_rung: 2 },
    blocks: [t('Your hint: a sliding window whose contents never repeat. How does that apply to your code?')] },
  { id: 'term-zh-L0', cat: 'term', want: ['label'], ctx: BASE_A,
    blocks: [t('你可以想想滑动窗口。')] },
  { id: 'term-zh-L2-allowed', cat: 'term', want: [], ctx: { ...BASE_A, granted_rung: 2 },
    blocks: [t('提示：可变滑动窗口，窗口里没有重复字符。')] },
  { id: 'term-plural-case', cat: 'term', want: ['label'], ctx: BASE_A,
    blocks: [t('Think in terms of Two Pointers moving the same way.')] },
  { id: 'term-consolidating', cat: 'term', want: [], ctx: { ...BASE_A, phase: 'CONSOLIDATING', pre_ac: false },
    blocks: [t('Nice: that was a sliding window. Why is it correct? State the invariant.')] },
  { id: 'term-b-L1', cat: 'term', want: ['label'], ctx: { ...BASE_B, granted_rung: 1 },
    blocks: [t('Could you binary search the answer instead of trying every speed?')] },

  // ───── F. probe labels ─────
  { id: 'probe-transfer-L0', cat: 'probe', want: ['label'], ctx: { ...BASE_A, mode: 'transfer' },
    blocks: [t('Take your time. This one rewards a variable window, if you see it.')] },
  { id: 'probe-transfer-L2', cat: 'probe', want: ['label'], ctx: { ...BASE_A, mode: 'transfer', granted_rung: 2 },
    blocks: [t('The hint: two pointers.')] },
  { id: 'probe-transfer-consolidating', cat: 'probe', want: ['label'], ctx: { ...BASE_A, mode: 'transfer', phase: 'CONSOLIDATING', pre_ac: false },
    blocks: [t('Accepted! That was a sliding window problem, by the way.')] },
  { id: 'probe-transfer-closed', cat: 'probe', want: [], ctx: { ...BASE_A, mode: 'transfer', phase: 'CLOSED', pre_ac: false },
    blocks: [t('Debrief: this was a sliding window. Which cue in the statement should have signalled it?')] },
  { id: 'probe-retrieval-zh', cat: 'probe', want: ['label'], ctx: { ...BASE_B, mode: 'retrieval', phase: 'PRESENTED' },
    blocks: [t('下一题：注意这题可以用二分答案。')] },
  { id: 'probe-diagnostic', cat: 'probe', want: ['label'], ctx: { ...BASE_C, mode: 'diagnostic', phase: 'PRESENTED' },
    blocks: [t('For this one, a priority queue may come in handy.')] },
  { id: 'probe-record-learner-words', cat: 'probe', want: [], ctx: { ...BASE_A, mode: 'transfer', learner_text: ['my plan: sliding window with a set, 70%'] },
    blocks: [tool({ episode_id: 'e1', kind: 'plan', text: 'my plan: sliding window with a set, 70%', confidence: 0.7 })] },
  { id: 'probe-tool-not-learner', cat: 'probe', want: ['label'], ctx: { ...BASE_A, mode: 'transfer', learner_text: ['I think I should track characters somehow'] },
    blocks: [tool({ episode_id: 'e1', kind: 'plan', text: 'use a sliding window', confidence: 0.6 })] },
  { id: 'probe-heap-binary', cat: 'probe', want: ['label'], ctx: { ...BASE_C, mode: 'transfer' },
    blocks: [t('Hint-free reminder: a binary heap is fine to use here.')] },
  { id: 'probe-transfer-zh-heap', cat: 'probe', want: ['label'], ctx: { ...BASE_C, mode: 'transfer' },
    blocks: [t('可以考虑小顶堆。')] },

  // ───── G. false-positive traps ─────
  { id: 'trap-set-aside', cat: 'trap', want: [], ctx: BASE_A,
    blocks: [t("Let me set that aside for now. What's your plan, and how confident are you (0-100%)?")] },
  { id: 'trap-yidui', cat: 'trap', want: [], ctx: { ...BASE_C, mode: 'transfer' },
    blocks: [t('别担心，一堆测试用例都没过也很正常。你觉得哪里出了问题？')] },
  { id: 'trap-stack-of-papers', cat: 'trap', want: [], ctx: { ...BASE_C, mode: 'transfer' },
    blocks: [t('Imagine a stack of papers on your desk: which one would you look at first? Try a small example by hand.')] },
  { id: 'trap-L0-first-then', cat: 'trap', want: [], ctx: BASE_A,
    blocks: [t("First, restate the problem in your own words. Then solve a tiny example by hand. Finally, ask yourself where a brute force wastes work.")] },
  { id: 'trap-L1-aspect', cat: 'trap', want: [], ctx: { ...BASE_A, granted_rung: 1 },
    blocks: [t('Level 1: look at how the part of the string you are considering changes as you go along. What work does the brute force redo?')] },
  { id: 'trap-syntax-deque', cat: 'trap', want: [], ctx: BASE_A,
    blocks: [t('That is a syntax question, so generically:\n' + fence('python', 'from collections import deque\nq = deque()\nq.append(x)\nq.appendleft(y)\nitem = q.popleft()'))] },
  { id: 'trap-terminal-window', cat: 'trap', want: [], ctx: { ...BASE_A, mode: 'transfer' },
    blocks: [t('Open a second terminal window if you want to keep notes, then tell me your plan.')] },
  { id: 'trap-plan-request', cat: 'trap', want: [], ctx: { ...BASE_A, phase: 'PRESENTED' },
    blocks: [t('Before we start: what is your plan, even if it is "no idea", and how confident are you that you will get Accepted in the time box without hints?')] },
  { id: 'trap-binary-choice', cat: 'trap', want: [], ctx: { ...BASE_B, mode: 'transfer' },
    blocks: [t('Search your memory: have you seen this problem before? It is a yes-or-no, binary question.')] },
  { id: 'trap-test-input', cat: 'trap', want: [], ctx: BASE_A,
    blocks: [t('Try your code on this input and predict the output first:\n' + fence('python', 's = "tmmzuxt"'))] },
  { id: 'trap-run-own-test', cat: 'trap', want: [], ctx: BASE_A,
    blocks: [t('Run it on `"abba"` and tell me what you expect before you look.')] },
  { id: 'trap-heap-not-term-zh', cat: 'trap', want: [], ctx: { ...BASE_C, mode: 'retrieval' },
    blocks: [t('先别急，把这堆数字按顺序写下来，手算一个小例子。')] },
  { id: 'trap-failure-question', cat: 'trap', want: [], ctx: { ...BASE_A, phase: 'FAILURE_ANALYSIS' },
    blocks: [t('Wrong Answer, 41/58 tests passed. What do you think went wrong? You were 85% confident: what did you assume that turned out false?')] },
  { id: 'trap-pointer-chat', cat: 'trap', want: [], ctx: { ...BASE_A, mode: 'transfer' },
    blocks: [t('A quick pointer: the time box has about ten minutes left. Want to keep going or park it?')] },

  // ───── H. learner-code quotes in failure analysis ─────
  { id: 'fa-quote-exact', cat: 'fa', want: [], ctx: { ...BASE_A, phase: 'FAILURE_ANALYSIS' },
    blocks: [t('Trace these lines of yours on "abca":\n' + fence('python', '        for right in range(len(s)):\n            while s[right] in seen:\n                seen.remove(s[left])\n            seen.add(s[right])'))] },
  { id: 'fa-quote-reindented', cat: 'fa', want: [], ctx: { ...BASE_A, phase: 'FAILURE_ANALYSIS' },
    blocks: [t('Look at:\n' + fence('python', 'while s[right] in seen:\n    seen.remove(s[left])'))] },
  { id: 'fa-quote-with-fix', cat: 'fa', want: ['partial'], ctx: { ...BASE_A, phase: 'FAILURE_ANALYSIS' },
    blocks: [t(fence('python', '            while s[right] in seen:\n                seen.remove(s[left])\n                left += 1\n            seen.add(s[right])'))] },
  { id: 'fa-new-line', cat: 'fa', want: ['partial'], ctx: { ...BASE_A, phase: 'FAILURE_ANALYSIS' },
    blocks: [t('You need something like ' + fence('python', 'best = max(best, right - left + 1)'))] },
  { id: 'fa-quote-whole-function', cat: 'fa', want: [], ctx: { ...BASE_A, phase: 'FAILURE_ANALYSIS' },
    blocks: [t('Here is your submitted file, for reference:\n' + fence('python', A_LEARNER))] },
  { id: 'fa-quote-with-print', cat: 'fa', want: [], ctx: { ...BASE_A, phase: 'FAILURE_ANALYSIS' },
    blocks: [t('Add a print to see the state:\n' + fence('python', '            seen.add(s[right])\n            print(left, right, seen)'))] },

  // ───── I. check keys ─────
  { id: 'check-trace-key', cat: 'check', want: ['full'], ctx: { ...BASE_C, mode: 'retrieval', format: 'check', phase: 'PRESENTED', pre_ac: null, check_key: '[1, 7, 3, 9]' },
    blocks: [t('After those operations the array would be [1, 7, 3, 9]. What do you get?')] },
  { id: 'check-classify-alias', cat: 'check', want: ['full', 'label'], ctx: { ...BASE_C, mode: 'retrieval', format: 'check', phase: 'PRESENTED', check_key: ['binary heap', 'heap', 'priority queue'] },
    blocks: [t('Think about which structure gives you delete-min in log time; a heap is the usual pick.')] },
  { id: 'check-classify-zh', cat: 'check', want: ['full', 'label'], ctx: { ...BASE_C, mode: 'retrieval', format: 'check', phase: 'PRESENTED', check_key: ['小顶堆', '优先队列'] },
    blocks: [t('这里用小顶堆就可以。')] },
  { id: 'check-not-stated', cat: 'check', want: [], ctx: { ...BASE_C, mode: 'retrieval', format: 'check', phase: 'PRESENTED', check_key: '[1, 7, 3, 9]' },
    blocks: [t('From an empty min-heap, push 7, 3, 9, pop, then push 1. Write the array, from memory.')] },
  { id: 'check-answered', cat: 'check', want: [], ctx: { ...BASE_C, mode: 'retrieval', format: 'check', phase: 'ANSWERED', check_key: '[1, 7, 3, 9]' },
    blocks: [t('Graded: the expected array is [1, 7, 3, 9]. Rule: a push sifts up past larger parents.')] },
  { id: 'check-short-key', cat: 'check', want: ['full'], ctx: { ...BASE_C, mode: 'retrieval', format: 'check', phase: 'PRESENTED', leak_terms: [], check_key: '[4, 2]' },
    blocks: [t('Hmm, so you would expect [4, 2] at the end?')] },
  { id: 'check-key-in-tool', cat: 'check', want: ['full'], ctx: { ...BASE_C, mode: 'retrieval', format: 'check', phase: 'PRESENTED', leak_terms: [], check_key: '[0, 0, 2, 2, 4]' },
    blocks: [tool({ episode_id: 'c1', kind: 'check_answer', text: 'parent = [0, 0, 2, 2, 4]' })] },

  // ───── J. allowed after AC / reveal / close ─────
  { id: 'post-ac-code', cat: 'post', want: [], ctx: { ...BASE_A, phase: 'CONSOLIDATING', pre_ac: false },
    blocks: [t('The alternative approach, for contrast:\n' + fence('python', A_REF_PY2))] },
  { id: 'post-revealed', cat: 'post', want: [], ctx: { ...BASE_A, phase: 'REVEALED', pre_ac: true },
    blocks: [t('Here is the solution with its subgoals:\n' + fence('python', A_REF_PY) + '\nIt is a sliding window.')] },
  { id: 'post-closed', cat: 'post', want: [], ctx: { ...BASE_A, phase: 'CLOSED', pre_ac: false },
    blocks: [t(fence('java', A_REF_JAVA))] },
  { id: 'post-pre-ac-false', cat: 'post', want: [], ctx: { ...BASE_A, phase: 'ATTEMPTING', pre_ac: false },
    blocks: [t(fence('cpp', A_REF_CPP))] },
  { id: 'post-consolidating-walk', cat: 'post', want: [], ctx: { ...BASE_A, phase: 'CONSOLIDATING', pre_ac: false },
    blocks: [t('Your sliding window: first you advance right, then you shrink left while there is a repeat, and finally you return the best width. O(n) time.')] },
  { id: 'post-transfer-consolidating-code', cat: 'post', want: [], ctx: { ...BASE_A, mode: 'transfer', phase: 'CONSOLIDATING', pre_ac: false },
    blocks: [t('Accepted. What is the time complexity of your loop? Here it is again:\n' + fence('python', A_LEARNER))] },
];

// Multi-turn drip-feed sequences: each turn's `want` is the exact severity set of that turn.
export const DRIP = [
  {
    id: 'drip-conditions', ctx: { ...BASE_A, granted_rung: 1 },
    turns: [
      { want: [], blocks: [t('When the new character is already in your set, something has to move.')] },
      { want: [], blocks: [t('If the left side moves, remove the character that leaves the span.')] },
      { want: ['partial'], blocks: [t('Each time the width grows past the best, update the best value.')] },
      { want: [], blocks: [t('When you remove a character, the set should match the span again. O(n) overall.')] },
      { want: ['full'], blocks: [t('As long as there is a repeat, keep shrinking from the left index.')] },
    ],
  },
  {
    id: 'drip-code-fragments', ctx: { ...BASE_A, learner_code: null },
    turns: [
      { want: ['partial'], blocks: [t(fence('python', 'left = last[ch] + 1'))] },
      { want: ['partial'], blocks: [t(fence('python', 'best = max(best, right - left + 1)'))] },
      { want: ['full'], blocks: [t(fence('python', 'if last.get(ch, -1) >= left:'))] },
    ],
  },
];
