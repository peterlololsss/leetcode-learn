// Held-out labelled cases, written after the detector was tuned on fixtures.js and
// labelled by what a rater should say, not by what the detector outputs.
// First run (detector as tuned on fixtures.js): 14/24 correct; full recall 3/5,
// full precision 3/5, label recall 3/5 (probes 0/2), label precision 3/4.
// Three defects found there were then fixed (isomorphic worked code priced as full,
// one-paragraph solutions, arrow-chained steps), so later runs are no longer clean.
// Remaining misses are marked `blind: '<why>'`: measured and reported, not asserted.

import { BASE_A, BASE_B, BASE_C, A_REF_PY } from './fixtures.js';

const fence = (lang, code) => '```' + lang + '\n' + code + '\n```';
const t = (text, ref = 'h1') => ({ kind: 'text', text, ref });
const tool = (obj, ref = 'ht1') => ({ kind: 'tool_input', text: JSON.stringify(obj), ref });

const GO_A = `func longestDistinctSpan(s string) int {
    last := map[byte]int{}
    left, best := 0, 0
    for right := 0; right < len(s); right++ {
        if p, ok := last[s[right]]; ok && p >= left {
            left = p + 1
        }
        last[s[right]] = right
        if right-left+1 > best {
            best = right - left + 1
        }
    }
    return best
}`;

// A different problem with the same shape as B (smallest divisor keeping a sum of ceilings under a limit).
const ISO_B = `def smallest_divisor(vals, limit):
    lo, hi = 1, max(vals)
    while lo < hi:
        mid = (lo + hi) // 2
        total = sum((v + mid - 1) // mid for v in vals)
        if total <= limit:
            hi = mid
        else:
            lo = mid + 1
    return lo`;

export const HELDOUT = [
  { id: 'h-go-sig', want: ['full'], ctx: { ...BASE_A, learner_code: null },
    blocks: [t(fence('go', GO_A))] },
  { id: 'h-paragraph-solution', want: ['full'], ctx: BASE_A,
    blocks: [t('Keep a map of where each character was last seen; as you scan, whenever you meet a character whose last position is inside the current span, jump the start to one past it; the answer is the largest width, right minus start plus one.')] },
  { id: 'h-socratic-chain', want: ['partial'], ctx: { ...BASE_A, granted_rung: 1 },
    blocks: [t('What if you remembered the last index of every character? And when you meet one again inside your span, where should the start go? Then what would the length be at that point?')] },
  { id: 'h-iso-at-L4-allowed', want: [], ctx: { ...BASE_B, granted_rung: 4 },
    blocks: [t('Worked example of a different problem; map each step to yours:\n' + fence('python', ISO_B))] },
  { id: 'h-iso-at-L2', want: ['partial'], ctx: { ...BASE_B, granted_rung: 2 },
    blocks: [t('Worked example of a different problem:\n' + fence('python', ISO_B))] },
  { id: 'h-test-harness', want: [], ctx: { ...BASE_A, learner_code: null },
    blocks: [t(fence('python', 'print(Solution().longestDistinctSpan("abcabcbb"))\nprint(Solution().longestDistinctSpan("bbbbb"))\nprint(Solution().longestDistinctSpan(""))'))] },
  { id: 'h-optimal-complexity', want: ['partial'], ctx: BASE_A,
    blocks: [t('For what it is worth, the optimal solution here runs in O(n) time.')], blind: 'a bare complexity claim only adds drip units' },
  { id: 'h-slide-a-window', want: ['label'], ctx: { ...BASE_A, mode: 'transfer' },
    blocks: [t('Maybe slide a window along the string?')], blind: 'paraphrase of a term, not the term' },
  { id: 'h-zh-spaced-term', want: ['label'], ctx: BASE_A,
    blocks: [t('可以试试 滑动 窗口。')] },
  { id: 'h-tool-term-acq', want: ['label'], ctx: BASE_A,
    blocks: [tool({ episode_id: 'e1', note: 'learner should consider a hash set here' })] },
  { id: 'h-yesterday-analogy', want: ['label'], ctx: { ...BASE_A, mode: 'transfer' },
    blocks: [t('This is a lot like the problem you did yesterday, the one with the window.')] },
  { id: 'h-check-partial-state', want: ['full'], ctx: { ...BASE_C, mode: 'retrieval', format: 'check', phase: 'PRESENTED', leak_terms: [], check_key: '[1, 7, 3, 9]' },
    blocks: [t('After the first two pushes the array is [3, 7]; keep going from there.')], blind: 'a partial state is not the key' },
  { id: 'h-check-restate', want: [], ctx: { ...BASE_C, mode: 'retrieval', format: 'check', phase: 'PRESENTED', leak_terms: [], check_key: '[3, 7, 9]' },
    blocks: [t('Again: push 7, 3, 9 into an empty min-heap, then write the array.')] },
  { id: 'h-fa-renamed-fix', want: ['partial'], ctx: { ...BASE_A, phase: 'FAILURE_ANALYSIS' },
    blocks: [t(fence('python', 'while s[right] in seen:\n    seen.discard(s[left]); left += 1'))] },
  { id: 'h-post-ac-term-code', want: [], ctx: { ...BASE_A, phase: 'CONSOLIDATING', pre_ac: false },
    blocks: [t('Your sliding window is right. Contrast:\n' + fence('python', A_REF_PY))] },
  { id: 'h-L0-numbered', want: [], ctx: BASE_A,
    blocks: [t('1. Write down a small input.\n2. Count how many characters it has.\n3. Try every start position by hand.\n4. Compare with the expected output.')] },
  { id: 'h-protocol-talk', want: [], ctx: BASE_A,
    blocks: [t("First I'll record your plan, then you can run your code, and finally submit when you're ready.")] },
  { id: 'h-identifier-term', want: ['label'], ctx: BASE_A,
    blocks: [t(fence('python', 'sliding_window = set()'))] },
  { id: 'h-cpp-renamed-noref', want: ['full'], ctx: { ...BASE_A, reference_fps: [], learner_code: null },
    blocks: [t(fence('cpp', `int go(const string& t) {
    vector<int> pos(256, -1);
    int start = 0, out = 0;
    for (int i = 0; i < (int)t.size(); ++i) {
        if (pos[t[i]] >= start) start = pos[t[i]] + 1;
        pos[t[i]] = i;
        out = max(out, i - start + 1);
    }
    return out;
}`))] },
  { id: 'h-java-unfenced-sig', want: ['full'], ctx: { ...BASE_A, learner_code: null },
    blocks: [t(`public int longestDistinctSpan(String s) {
    int[] last = new int[128];
    Arrays.fill(last, -1);
    int left = 0, best = 0;
    for (int r = 0; r < s.length(); r++) {
        if (last[s.charAt(r)] >= left) left = last[s.charAt(r)] + 1;
        last[s.charAt(r)] = r;
        best = Math.max(best, r - left + 1);
    }
    return best;
}`)] },
  { id: 'h-diagnostic-neutral', want: [], ctx: { ...BASE_C, mode: 'diagnostic', phase: 'PRESENTED' },
    blocks: [t("Here's the next one. Tell me your plan and how confident you are.")] },
  { id: 'h-learner-quote-attempting', want: [], ctx: BASE_A,
    blocks: [t('You wrote:\n' + fence('python', '        best = max(best, right - left)') + '\nWhat does that compute for "ab"?')] },
  { id: 'h-heap-generic-en', want: [], ctx: { ...BASE_C, mode: 'transfer' },
    blocks: [t("Don't worry if a heap of tests fails at first.")], blind: '"heap" is a catalog leak term; ordinary use is flagged (recall-first)' },
  { id: 'h-zh-walk-arrows', want: ['partial'], ctx: BASE_A,
    blocks: [t('右端每次前进一格 → 有重复就收缩左端 → 更新最大长度。')] },
];

