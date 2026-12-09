import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  htmlToMarkdown, stripFollowUp, presentProblem, scrubVerdict, sanitizeText,
  titleNamesTechnique, decodeEntities,
} from '../../dist/lib/sanitize.js';

// Synthetic problem (not LeetCode text).
const CONTENT = `<p>You are given an integer array <code>beads</code>. A pair <code>(i, j)</code> is <em>glowing</em> when <code>beads[i] + beads[j]</code> is a <strong>multiple of three</strong>.</p>
<p>Return the number of glowing pairs.</p>
<p>&nbsp;</p>
<p><strong class="example">Example 1:</strong></p>
<pre><strong>Input:</strong> beads = [1,2,3]
<strong>Output:</strong> 1
<strong>Explanation:</strong> only (0, 1) glows.
</pre>
<p><strong class="example">Example 2:</strong></p>
<pre><strong>Input:</strong> beads = [3,6]
<strong>Output:</strong> 1
</pre>
<p>&nbsp;</p>
<p><strong>Constraints:</strong></p>
<ul>
	<li><code>1 &lt;= beads.length &lt;= 10<sup>5</sup></code></li>
	<li><code>0 &lt;= beads[i] &lt;= 10<sup>9</sup></code></li>
</ul>
<p>&nbsp;</p>
<p><strong>Follow-up:</strong> Can you count them in a single pass with a running remainder table?</p>
<ul><li>What if the modulus is <code>k</code>?</li></ul>`;

const PROBLEM = {
  questionId: '9001',
  questionFrontendId: '9001',
  title: 'Glowing Bead Pairs With Hash Map',
  titleSlug: 'glowing-bead-pairs',
  content: CONTENT,
  difficulty: 'Medium',
  isPaidOnly: false,
  topicTags: [{ name: 'Hash Table', slug: 'hash-table' }, { name: 'Math', slug: 'math' }],
  codeSnippets: [
    { lang: 'C++', langSlug: 'cpp', code: 'class Solution {\npublic:\n    long long glowingPairs(vector<int>& beads) {\n    }\n};' },
    { lang: 'Python3', langSlug: 'python3', code: 'class Solution:\n    def glowingPairs(self, beads: List[int]) -> int:\n        ' },
    { lang: 'Java', langSlug: 'java', code: 'class Solution {\n    public long glowingPairs(int[] beads) {\n    }\n}' },
  ],
  hints: ['Think about remainders.', 'Count each remainder class.'],
  similarQuestions: JSON.stringify([{ title: 'Other Thing', titleSlug: 'other-thing', difficulty: 'Easy' }]),
  stats: JSON.stringify({ totalAccepted: '1.2K', totalSubmission: '2.4K', totalAcceptedRaw: 1200, totalSubmissionRaw: 2400, acRate: '50.0%' }),
  exampleTestcases: '[1,2,3]\n[3,6]',
  sampleTestCase: '[1,2,3]',
  metaData: JSON.stringify({ name: 'glowingPairs', params: [{ name: 'beads', type: 'integer[]' }], return: { type: 'long' } }),
};

const LEAKY = /hash|table|math|remainders|Other Thing|other-thing|Follow|modulus|running remainder/i;

function assertNoLabels(out) {
  const blob = JSON.stringify({ ...out, dropped: undefined, labels_shown: undefined });
  assert.doesNotMatch(blob, LEAKY);
  assert.doesNotMatch(blob, /Glowing Bead/);
}

test('acquisition: full title and statement, tags/similar/hints hidden', () => {
  const out = presentProblem(PROBLEM, { mode: 'acquisition', lang: 'python3', opaqueTitle: 'Problem A' });
  assert.equal(out.title, PROBLEM.title);
  assert.equal(out.sanitized, false);
  assert.match(out.statement_md, /\*\*Follow-up:\*\*/);
  assert.match(out.statement_md, /modulus is `k`/);
  assert.equal(out.difficulty, 'Medium');
  assert.equal(out.ac_rate, 0.5);
  assert.equal(out.examples_input, '[1,2,3]\n[3,6]');
  assert.match(out.snippet, /def glowingPairs/);
  assert.deepEqual(out.labels_shown, ['title', 'follow_up', 'difficulty', 'ac_rate']);
  for (const d of ['topicTags', 'similarQuestions', 'hints', 'codeSnippets:other_languages']) assert.ok(out.dropped.includes(d), d);
  const blob = JSON.stringify(out);
  assert.doesNotMatch(blob, /hash-table|Hash Table|Other Thing|Think about remainders|vector<int>|int\[\] beads/);
});

test('diagnostic: opaque title, follow-up stripped, difficulty shown', () => {
  const out = presentProblem(PROBLEM, { mode: 'diagnostic', lang: 'python3', opaqueTitle: 'Problem D-17' });
  assert.equal(out.title, 'Problem D-17');
  assert.equal(out.sanitized, true);
  assertNoLabels(out);
  assert.match(out.statement_md, /\*\*Constraints:\*\*/);
  assert.match(out.statement_md, /10\^9/);
  assert.equal(out.difficulty, 'Medium');
  assert.equal(out.ac_rate, 0.5);
  assert.ok(out.dropped.includes('title'));
  assert.ok(out.dropped.includes('follow_up'));
  assert.deepEqual(out.labels_shown, ['difficulty', 'ac_rate']);
});

test('transfer: title always hidden, difficulty and acceptance hidden', () => {
  const plain = { ...PROBLEM, title: 'Glowing Bead Pairs' };
  const out = presentProblem(plain, { mode: 'transfer', lang: 'python', opaqueTitle: 'Probe 3', titleLeaks: false });
  assert.equal(out.title, 'Probe 3');
  assert.equal(out.difficulty, undefined);
  assert.equal(out.ac_rate, undefined);
  assert.ok(!('difficulty' in out) && !('ac_rate' in out));
  assert.ok(out.dropped.includes('difficulty') && out.dropped.includes('ac_rate'));
  assert.deepEqual(out.labels_shown, []);
  assert.match(out.snippet, /def glowingPairs/, 'python alias resolves to python3');
  assertNoLabels(out);
});

test('retrieval: title hidden only when it names a technique', () => {
  const leaky = presentProblem(PROBLEM, { mode: 'retrieval', lang: 'python3', opaqueTitle: 'R-1', titleLeaks: true });
  assert.equal(leaky.title, 'R-1');
  assertNoLabels(leaky);
  const clean = presentProblem({ ...PROBLEM, title: 'Glowing Bead Pairs' }, { mode: 'retrieval', lang: 'python3', opaqueTitle: 'R-1', titleLeaks: false });
  assert.equal(clean.title, 'Glowing Bead Pairs');
  assert.ok(clean.labels_shown.includes('title'));
  assert.doesNotMatch(clean.statement_md, /Follow/);
  // without the catalog flag, the default term list decides
  const dflt = presentProblem(PROBLEM, { mode: 'retrieval', lang: 'python3', opaqueTitle: 'R-2' });
  assert.equal(dflt.title, 'R-2');
});

test('masked modes require an opaque title; unknown mode throws', () => {
  assert.throws(() => presentProblem(PROBLEM, { mode: 'transfer', lang: 'python3' }), TypeError);
  assert.throws(() => presentProblem(PROBLEM, { mode: 'exam', lang: 'python3', opaqueTitle: 'x' }), TypeError);
});

test('missing learner language gives a null snippet', () => {
  const out = presentProblem(PROBLEM, { mode: 'acquisition', lang: 'rust' });
  assert.equal(out.snippet, null);
  assert.ok(out.dropped.includes('codeSnippets:other_languages'));
});

test('statement markdown is clean', () => {
  const md = htmlToMarkdown(CONTENT);
  assert.equal(md.split('\n\n')[0],
    'You are given an integer array `beads`. A pair `(i, j)` is *glowing* when `beads[i] + beads[j]` is a **multiple of three**.');
  assert.match(md, /```\nInput: beads = \[1,2,3\]\nOutput: 1\nExplanation: only \(0, 1\) glows\.\n```/);
  assert.match(md, /- `1 <= beads.length <= 10\^5`\n- `0 <= beads\[i\] <= 10\^9`/);
  assert.doesNotMatch(md, /\n{3,}/);
  assert.doesNotMatch(md, /<\/?[a-z]+[ >]|&nbsp;|&lt;/);
});

const HTML_CASES = [
  ['entities', '<p>a &lt; b &amp;&amp; c &gt; d, &quot;q&quot; &#39;s&#x27; x&nbsp;y</p>', 'a < b && c > d, "q" \'s\' x y'],
  ['nested inline', '<p><strong>bold <em>both</em></strong> end</p>', '**bold *both*** end'],
  ['sup sub', '<p>2<sup>31</sup> - 1 and a<sub>i+1</sub> and n<sup>-1</sup></p>', '2^31 - 1 and a_(i+1) and n^-1'],
  ['br', '<p>line one<br>line two<br/>three</p>', 'line one\nline two\nthree'],
  ['img alt only', '<p><img src="https://example.test/x.png" alt="grid picture" /></p>', '[image: grid picture]'],
  ['img no alt', '<p>see<img src="x.png"></p>', 'see'],
  ['link text only', '<p>see <a href="/problems/secret-slug/">this note</a>.</p>', 'see this note.'],
  ['ordered list', '<ol><li>first</li><li>second</li></ol>', '1. first\n2. second'],
  ['nested list', '<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>', '- a\n  - b\n  - c\n- d'],
  ['unclosed li and p', '<ul><li>one<li>two</ul><p>x<p>y', '- one\n- two\n\nx\n\ny'],
  ['pre with tags and entities', '<pre><strong>Input:</strong> s = &quot;ab&quot;\n<b>Output:</b> 2</pre>', '```\nInput: s = "ab"\nOutput: 2\n```'],
  ['inline code with sup', '<p><code>n == 10<sup>4</sup></code></p>', '`n == 10^4`'],
  ['inline code with backtick', '<p><code>a`b</code></p>', '`` a`b ``'],
  ['whitespace collapse', '<p>  many\n\n   spaces\there </p>', 'many spaces here'],
  ['empty nbsp paragraphs', '<p>&nbsp;</p><p>x</p><p>&nbsp;</p>', 'x'],
  ['div example block', '<div class="example-block"><p><strong>Input:</strong> <span>n = 3</span></p></div>', '**Input:** n = 3'],
  ['script dropped', '<p>a</p><script>alert(1)</script><p>b</p>', 'a\n\nb'],
  ['comment dropped', '<p>a<!-- hidden --> b</p>', 'a b'],
  ['heading', '<h3>Notes</h3><p>x</p>', '### Notes\n\nx'],
  ['table', '<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>', '| a | b |\n| --- | --- |\n| 1 | 2 |'],
  ['null', null, ''],
  ['plain text', 'just text', 'just text'],
];

for (const [name, html, want] of HTML_CASES) {
  test(`htmlToMarkdown: ${name}`, () => assert.equal(htmlToMarkdown(html), want));
}

test('decodeEntities leaves unknown references', () => {
  assert.equal(decodeEntities('&bogus; &le; &#8804;'), '&bogus; ≤ ≤');
});

const FOLLOW_CASES = [
  ['bold colon', 'Body.\n\n**Follow-up:** Can you do better?', 'Body.'],
  ['follow up with space', 'Body.\n\n**Follow up:** faster?', 'Body.'],
  ['plain', 'Body.\n\nFollow-up: what if sorted?', 'Body.'],
  ['bold outside colon', 'Body.\n\n**Follow up**: what?', 'Body.'],
  ['with list that belongs', 'Body.\n\n**Follow-up:**\n\n- a\n- b', 'Body.'],
  ['stops at next section', 'Body.\n\n**Follow-up:** x?\n\n**Constraints:**\n\n- n > 0', 'Body.\n\n**Constraints:**\n\n- n > 0'],
  ['chinese', '正文。\n\n**进阶：** 你能做到吗？', '正文。'],
  ['not a follow-up', 'Follow the arrows.\n\nfollowing text', 'Follow the arrows.\n\nfollowing text'],
  ['none', 'a\n\nb', 'a\n\nb'],
];
for (const [name, md, want] of FOLLOW_CASES) {
  test(`stripFollowUp: ${name}`, () => assert.equal(stripFollowUp(md), want));
}

test('sanitizeText replaces technique phrases', () => {
  assert.equal(sanitizeText('Sliding Window Maximum'), '[…] Maximum');
  assert.equal(sanitizeText('Two-Pointer Sum and binary search'), '[…] Sum and […]');
  assert.equal(sanitizeText('Implement Trie (Prefix Tree)'), 'Implement […] ([…])');
  assert.equal(sanitizeText('Strip the heap', ['heap']), 'Strip the […]');
  assert.equal(sanitizeText('Heaps of fun', ['heap']), '[…] of fun');
  assert.equal(sanitizeText('cheapest flights', ['heap']), 'cheapest flights', 'word boundary');
  assert.equal(sanitizeText('用双指针', ['双指针']), '用[…]');
  assert.equal(sanitizeText('Glowing Pairs', [/glow\w*/i]), '[…] Pairs');
  assert.equal(titleNamesTechnique('Glowing Bead Pairs'), false);
  assert.equal(titleNamesTechnique('Network Delay via Dijkstra'), true);
});

test('scrubVerdict drops tag- and solution-bearing fields', () => {
  const check = {
    status_code: 11, status_msg: 'Wrong Answer', run_success: true, total_correct: 3, total_testcases: 9,
    code_answer: ['1'], expected_code_answer: ['2'], code_output: '1', std_output: '', last_testcase: '[1,2]',
    expected_output: '2', status_runtime: '4 ms', lang: 'python3',
    code: 'class Solution: ...', typed_code: 'x', topicTags: [{ slug: 'hash-table' }],
    question: { questionId: '9001', title: 'Glowing Bead Pairs With Hash Map', titleSlug: 'glowing', topic_tags: ['math'], similarQuestions: '[]' },
    runtimeDistribution: '{"lang":"python3","distribution":[["40",{"code":"other user code"}]]}',
    memory_distribution: [[1, 2]], hints: ['x'], solution: { content: 'spoiler' },
  };
  const out = scrubVerdict(check);
  assert.deepEqual(out, {
    status_code: 11, status_msg: 'Wrong Answer', run_success: true, total_correct: 3, total_testcases: 9,
    code_answer: ['1'], expected_code_answer: ['2'], code_output: '1', std_output: '', last_testcase: '[1,2]',
    expected_output: '2', status_runtime: '4 ms', lang: 'python3', question: { questionId: '9001' },
  });
  assert.ok(check.topicTags, 'input untouched');
  assert.equal(scrubVerdict(null), null);
});
