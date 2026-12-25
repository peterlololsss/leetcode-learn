#!/usr/bin/env node
// Mock of the upstream LeetCode MCP server (jinzcdev v1.4.0 tool and resource names, simplified
// schemas) for tests. Stdio MCP via dist/lib/mcp.js. Statements are short synthetic text written
// for this mock, not LeetCode's.
//
// Verdicts are scripted by a comment in the submitted code (first match wins):
//   # mock-verdict: AC | WA 41/58 | TLE | MLE | RE | CE      final verdict (default AC, total 58)
//   # mock-verdict: PENDING [WA 41/58]   submit returns state PENDING; get_problem_submission_report
//                                         then returns the final verdict given after PENDING (default AC)
//   # mock-verdict: SLEEP <ms> [WA 3/58]  wait <ms> before answering (exercise timeouts)
//   # mock-verdict: AUTH                  upstream-style {error, message} "not authenticated"
//   # mock-verdict: POLLTIMEOUT           upstream poll timeout error naming the submission's check URL
//   # mock-verdict: CRASH                 the process exits with code 3 mid-call
// Environment:
//   MOCK_SIGNED_IN=0        get_user_status reports signed out
//   MOCK_NO_AUTH=1          auth tools are not registered (as when upstream's CSRF fetch fails)
//   MOCK_PROGRESS_JSON      JSON array returned by get_problem_progress (default []), rows as leetcode.com gives them:
//                           {titleSlug, questionStatus: 'SOLVED', lastResult: 'AC', lastSubmittedAt: 'YYYY-MM-DDTHH:MM:SS+00:00', numSubmitted}
//   MOCK_LOG=<file>         append one JSON line per call; code is logged as length + sha256 only

import { appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { serveStdio } from '../../dist/lib/mcp.js';

const snippets = (method, params, ret) => {
  const py = `class Solution:\n    def ${method}(self, ${params.map((p) => `${p.name}: ${p.py}`).join(', ')}) -> ${ret.py}:\n        `;
  const cpp = `class Solution {\npublic:\n    ${ret.cpp} ${method}(${params.map((p) => `${p.cpp} ${p.name}`).join(', ')}) {\n        \n    }\n};`;
  const java = `class Solution {\n    public ${ret.java} ${method}(${params.map((p) => `${p.java} ${p.name}`).join(', ')}) {\n        \n    }\n}`;
  return [
    { lang: 'C++', langSlug: 'cpp', code: cpp },
    { lang: 'Java', langSlug: 'java', code: java },
    { lang: 'Python3', langSlug: 'python3', code: py },
  ];
};
const T = {
  intArr: { py: 'List[int]', cpp: 'vector<int>&', java: 'int[]', type: 'integer[]' },
  int: { py: 'int', cpp: 'int', java: 'int', type: 'integer' },
  str: { py: 'str', cpp: 'string', java: 'String', type: 'string' },
  bool: { py: 'bool', cpp: 'bool', java: 'boolean', type: 'boolean' },
  grid: { py: 'List[List[str]]', cpp: 'vector<vector<char>>&', java: 'char[][]', type: 'character[][]' },
  intList: { py: 'List[int]', cpp: 'vector<int>', java: 'int[]', type: 'integer[]' },
};
const P = (name, t) => ({ name, ...T[t], t });

/** Eight synthetic problems keyed by catalog slug. */
const SPECS = [
  {
    slug: 'two-sum', title: 'Two Sum', id: '1', difficulty: 'Easy', method: 'twoSum',
    params: [P('nums', 'intArr'), P('target', 'int')], ret: T.intList,
    tags: [['Array', 'array'], ['Hash Table', 'hash-table']],
    text: 'Given a list of integers and a goal value, report the positions of the two entries whose total equals the goal. Exactly one such pair exists.',
    cases: [['[3,8,1,5]', '9'], ['[4,4]', '8'], ['[2,7,6]', '13']], outs: ['[1,2]', '[0,1]', '[1,2]'],
    hints: ['Think about what partner each value needs.'], similar: ['3sum'],
  },
  {
    slug: 'longest-substring-without-repeating-characters', title: 'Longest Substring Without Repeating Characters', id: '3', difficulty: 'Medium', method: 'lengthOfLongestSubstring',
    params: [P('s', 'str')], ret: T.int,
    tags: [['Hash Table', 'hash-table'], ['String', 'string'], ['Sliding Window', 'sliding-window']],
    text: 'Find the length of the longest contiguous run of characters in a text in which no character occurs twice.',
    cases: [['"pqpqr"'], ['"zzzz"'], ['"abcdbe"']], outs: ['3', '1', '4'],
    hints: ['Keep a window that never contains a duplicate.'], similar: ['longest-repeating-character-replacement'],
  },
  {
    slug: 'fruit-into-baskets', title: 'Fruit Into Baskets', id: '904', difficulty: 'Medium', method: 'totalFruit',
    params: [P('fruits', 'intArr')], ret: T.int,
    tags: [['Array', 'array'], ['Hash Table', 'hash-table'], ['Sliding Window', 'sliding-window']],
    text: 'A row of plants each carries one kind of item. Walking right from any start, collect one item per plant while holding at most two kinds. Return the most items you can collect.',
    cases: [['[1,2,1]'], ['[0,1,2,2]'], ['[3,3,3,1,2,1,1,2,3,3,4]']], outs: ['3', '3', '5'],
    hints: ['A window with at most two distinct values.'], similar: ['longest-substring-without-repeating-characters'],
  },
  {
    slug: 'longest-repeating-character-replacement', title: 'Longest Repeating Character Replacement', id: '424', difficulty: 'Medium', method: 'characterReplacement',
    params: [P('s', 'str'), P('k', 'int')], ret: T.int,
    tags: [['Hash Table', 'hash-table'], ['String', 'string'], ['Sliding Window', 'sliding-window']],
    text: 'You may overwrite up to k characters of an uppercase text. Return the longest block of identical characters you can produce.',
    cases: [['"XYXY"', '2'], ['"XXYXYYX"', '1']], outs: ['4', '4'],
    hints: ['Track the most frequent letter inside the window.'], similar: ['fruit-into-baskets'],
  },
  {
    slug: 'valid-parentheses', title: 'Valid Parentheses', id: '20', difficulty: 'Easy', method: 'isValid',
    params: [P('s', 'str')], ret: T.bool,
    tags: [['String', 'string'], ['Stack', 'stack']],
    text: 'A text holds only the six bracket characters. Decide whether every opener is closed by the matching closer in the right order.',
    cases: [['"([])"'], ['"(]"'], ['"{}[]"']], outs: ['true', 'false', 'true'],
    hints: ['The most recent unmatched opener must close first.'], similar: [],
  },
  {
    slug: 'kth-largest-element-in-an-array', title: 'Kth Largest Element in an Array', id: '215', difficulty: 'Medium', method: 'findKthLargest',
    params: [P('nums', 'intArr'), P('k', 'int')], ret: T.int,
    tags: [['Array', 'array'], ['Heap (Priority Queue)', 'heap-priority-queue'], ['Quickselect', 'quickselect']],
    text: 'Return the value that would sit at position k if the list were ordered from largest to smallest (duplicates count separately).',
    cases: [['[5,1,4,2]', '2'], ['[7,7,3]', '3']], outs: ['4', '3'],
    hints: ['You do not need the whole list in order.'], similar: [],
  },
  {
    slug: 'number-of-islands', title: 'Number of Islands', id: '200', difficulty: 'Medium', method: 'numIslands',
    params: [P('grid', 'grid')], ret: T.int,
    tags: [['Array', 'array'], ['Depth-First Search', 'depth-first-search'], ['Breadth-First Search', 'breadth-first-search'], ['Matrix', 'matrix']],
    text: 'A map of "1" (land) and "0" (water) cells is given. Count the groups of land cells joined edge to edge.',
    cases: [['[["1","0"],["0","1"]]'], ['[["1","1"],["1","0"]]']], outs: ['2', '1'],
    hints: ['Mark every cell of a group when you first reach it.'], similar: [],
  },
  {
    slug: 'climbing-stairs', title: 'Climbing Stairs', id: '70', difficulty: 'Easy', method: 'climbStairs',
    params: [P('n', 'int')], ret: T.int,
    tags: [['Math', 'math'], ['Dynamic Programming', 'dynamic-programming']],
    text: 'Moving up a flight of n steps one or two at a time, how many distinct step sequences reach the top?',
    cases: [['2'], ['4']], outs: ['2', '5'],
    hints: ['The last move was either one step or two.'], similar: [],
  },
];

const bySlug = new Map(SPECS.map((s) => [s.slug, s]));

/** Full problem object, shaped like leetcode-query's `question` (problem:// resource). */
export function problemObject(s) {
  return {
    questionId: s.id,
    questionFrontendId: s.id,
    boundTopicId: null,
    title: s.title,
    titleSlug: s.slug,
    content: `<p>${s.text}</p><p><strong>Synthetic mock statement.</strong></p>`,
    isPaidOnly: false,
    difficulty: s.difficulty,
    likes: 100,
    dislikes: 10,
    similarQuestions: JSON.stringify(
      s.similar.map((slug) => ({ title: bySlug.get(slug)?.title ?? slug, titleSlug: slug, difficulty: bySlug.get(slug)?.difficulty ?? 'Medium' })),
    ),
    exampleTestcases: s.cases.map((c) => c.join('\n')).join('\n'),
    topicTags: s.tags.map(([name, slug]) => ({ name, slug, translatedName: null })),
    codeSnippets: snippets(s.method, s.params, s.ret),
    stats: JSON.stringify({ totalAccepted: '1M', totalSubmission: '2M', totalAcceptedRaw: 1000000, totalSubmissionRaw: 2000000, acRate: '50.0%' }),
    hints: s.hints,
    status: null,
    sampleTestCase: s.cases[0].join('\n'),
    metaData: JSON.stringify({ name: s.method, params: s.params.map((p) => ({ name: p.name, type: p.type })), return: { type: s.ret.type } }),
    judgerAvailable: true,
    judgeType: 'large',
    enableRunCode: true,
  };
}

function simplified(s) {
  const p = problemObject(s);
  return {
    titleSlug: s.slug, questionId: p.questionId, title: p.title, content: p.content, difficulty: p.difficulty,
    topicTags: p.topicTags.map((t) => t.slug), codeSnippets: p.codeSnippets, exampleTestcases: p.exampleTestcases,
    hints: p.hints, similarQuestions: JSON.parse(p.similarQuestions).slice(0, 3).map((q) => ({ titleSlug: q.titleSlug, difficulty: q.difficulty })),
  };
}

// --------------------------------------------------------------------------------------------

const env = process.env;
const LOG = env.MOCK_LOG;
const SIGNED_IN = env.MOCK_SIGNED_IN !== '0'
  && (!env.MOCK_COOKIE_PREFIX || (env.LEETCODE_SESSION || '').startsWith(env.MOCK_COOKIE_PREFIX));
const NO_AUTH = env.MOCK_NO_AUTH === '1';
const sha256 = (t) => createHash('sha256').update(String(t)).digest('hex');

function logLine(obj) {
  if (!LOG) return;
  try {
    appendFileSync(LOG, JSON.stringify({ ts: Date.now(), ...obj }) + '\n');
  } catch {}
}

function scrubArgs(args) {
  const out = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if (k === 'typedCode') {
      out.code_len = String(v).length;
      out.code_sha256 = sha256(v);
    } else out[k] = v;
  }
  return out;
}

/** Parse `# mock-verdict: ...` from code. */
export function parseScript(code) {
  const m = String(code ?? '').match(/mock-verdict:\s*([^\n]*)/i);
  const words = m ? m[1].trim().split(/\s+/).filter(Boolean) : [];
  const script = { status: 'AC', passed: null, total: 58, pending: false, sleepMs: 0, special: null };
  let i = 0;
  while (i < words.length) {
    const w = words[i].toUpperCase();
    if (w === 'PENDING') script.pending = true;
    else if (w === 'SLEEP') script.sleepMs = Number(words[++i]) || 0;
    else if (w === 'AUTH' || w === 'POLLTIMEOUT' || w === 'CRASH') script.special = w;
    else if (['AC', 'WA', 'TLE', 'MLE', 'OLE', 'RE', 'CE'].includes(w)) script.status = w;
    else if (/^\d+\/\d+$/.test(w)) {
      const [a, b] = w.split('/').map(Number);
      script.passed = a;
      script.total = b;
    } else if (w.startsWith('#') || w.startsWith('//')) break;
    i++;
  }
  if (script.passed === null) script.passed = script.status === 'AC' ? script.total : script.status === 'CE' ? 0 : Math.max(0, script.total - 17);
  return script;
}

const CODES = { AC: [10, 'Accepted'], WA: [11, 'Wrong Answer'], MLE: [12, 'Memory Limit Exceeded'], OLE: [13, 'Output Limit Exceeded'], TLE: [14, 'Time Limit Exceeded'], RE: [15, 'Runtime Error'], CE: [20, 'Compile Error'] };
const FAIL_CASE = { input: '[1,2,3]\n4', expected: '[0,2]', actual: '[]' };

function submitCheck(script, subId, s, lang) {
  const [code, msg] = CODES[script.status];
  const c = {
    state: 'SUCCESS', status_code: code, status_msg: msg, lang, run_success: script.status !== 'CE',
    question_id: s.id, submission_id: String(subId), finished: true, task_finish_time: Date.now(),
    total_correct: script.status === 'CE' ? null : script.passed, total_testcases: script.status === 'CE' ? null : script.total,
    status_runtime: 'N/A', status_memory: 'N/A', memory: 0, runtime_percentile: null, memory_percentile: null,
  };
  if (script.status === 'AC') Object.assign(c, { status_runtime: '52 ms', runtime_percentile: 81.25, status_memory: '17.4 MB', memory: 17400000, memory_percentile: 40.5 });
  if (script.status === 'WA') Object.assign(c, { input_formatted: FAIL_CASE.input, input: FAIL_CASE.input, last_testcase: FAIL_CASE.input, expected_output: FAIL_CASE.expected, code_output: FAIL_CASE.actual, std_output: '', status_runtime: '40 ms', status_memory: '17.0 MB', memory: 17000000 });
  if (script.status === 'TLE' || script.status === 'MLE' || script.status === 'OLE') Object.assign(c, { last_testcase: FAIL_CASE.input, expected_output: FAIL_CASE.expected });
  if (script.status === 'RE') Object.assign(c, { last_testcase: FAIL_CASE.input, expected_output: FAIL_CASE.expected, runtime_error: 'IndexError: list index out of range', full_runtime_error: 'IndexError: list index out of range\n    Line 4 in solve (Solution.py)' });
  if (script.status === 'CE') Object.assign(c, { compile_error: 'Line 3: SyntaxError: invalid syntax', full_compile_error: 'Line 3: SyntaxError: invalid syntax\n    def f(:\n          ^' });
  return c;
}

function runCheck(script, s, lang, dataInput) {
  const caseLines = s.params.length;
  const inputText = dataInput ?? s.cases.map((c) => c.join('\n')).join('\n');
  const lines = inputText.split('\n');
  const n = Math.max(1, Math.floor(lines.length / caseLines));
  const expected = Array.from({ length: n }, (_, i) => (dataInput === undefined ? s.outs[i] : `expected_${i}`) ?? `expected_${i}`);
  const c = { state: 'SUCCESS', lang, question_id: s.id, submission_id: `runcode_mock_${Date.now()}`, finished: true, input: inputText, input_formatted: inputText, std_output_list: [''] };
  if (script.status === 'AC' || script.status === 'WA') {
    const passed = script.status === 'AC' ? n : Math.min(script.passed, n - 1);
    const answers = expected.map((e, i) => (i < passed ? e : `wrong_${i}`));
    Object.assign(c, {
      status_code: 10, status_msg: 'Accepted', run_success: true, correct_answer: script.status === 'AC',
      total_correct: passed, total_testcases: n, code_answer: answers, expected_code_answer: expected,
      status_runtime: '0 ms', status_memory: '16.9 MB', memory: 16900000,
    });
    return c;
  }
  const sc = submitCheck(script, 0, s, lang);
  delete sc.submission_id;
  return { ...c, ...sc, code_answer: [], expected_code_answer: expected, correct_answer: false, total_testcases: n, total_correct: script.status === 'CE' ? null : 0 };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });
const submissions = new Map();
let nextSubmission = 1700000001;

function progressList() {
  try {
    const v = JSON.parse(env.MOCK_PROGRESS_JSON ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function articleFor(s, k) {
  return { title: `Mock approach ${k + 1} for ${s.title}`, topicId: Number(s.id) * 1000 + k + 1, summary: `Synthetic summary ${k + 1}.`, slug: `mock-approach-${k + 1}`, canSee: true, hasVideoArticle: false, articleUrl: `https://example.invalid/${s.slug}/${k + 1}` };
}

const obj = (props, required = []) => ({ type: 'object', properties: props, required });
const S = { type: 'string' };
const N = { type: 'number' };

const PUBLIC_TOOLS = [
  { name: 'get_daily_challenge', description: 'mock', inputSchema: obj({}) },
  { name: 'get_problem', description: 'mock', inputSchema: obj({ titleSlug: S }, ['titleSlug']) },
  { name: 'search_problems', description: 'mock', inputSchema: obj({ searchKeywords: S, limit: N, offset: N }) },
  { name: 'get_user_profile', description: 'mock', inputSchema: obj({ username: S }, ['username']) },
  { name: 'list_problem_solutions', description: 'mock', inputSchema: obj({ questionSlug: S, limit: N, skip: N, orderBy: S, userInput: S, tagSlugs: { type: 'array', items: S } }, ['questionSlug']) },
  { name: 'get_problem_solution', description: 'mock', inputSchema: obj({ topicId: S }, ['topicId']) },
];
const AUTH_TOOLS = [
  { name: 'get_user_status', description: 'mock', inputSchema: obj({}) },
  { name: 'get_problem_submission_report', description: 'mock', inputSchema: obj({ id: N }, ['id']) },
  { name: 'get_problem_progress', description: 'mock', inputSchema: obj({ offset: N, limit: N, questionStatus: S, difficulty: { type: 'array', items: S } }) },
  { name: 'get_all_submissions', description: 'mock', inputSchema: obj({ limit: N, offset: N, questionSlug: S }) },
  { name: 'run_code', description: 'mock', inputSchema: obj({ titleSlug: S, lang: S, typedCode: S, dataInput: S, timeoutMs: N, pollIntervalMs: N }, ['titleSlug', 'lang', 'typedCode']) },
  { name: 'submit_solution', description: 'mock', inputSchema: obj({ titleSlug: S, lang: S, typedCode: S, timeoutMs: N, pollIntervalMs: N }, ['titleSlug', 'lang', 'typedCode']) },
];

async function onCall(name, args) {
  logLine({ tool: name, args: scrubArgs(args) });
  switch (name) {
    case 'get_problem': {
      const s = bySlug.get(args.titleSlug);
      if (!s) return text({ error: 'Failed to fetch problem', message: `Problem ${args.titleSlug} not found` });
      return text({ titleSlug: s.slug, problem: simplified(s) });
    }
    case 'get_daily_challenge':
      return text({ challenge: { date: '2026-11-20', link: '/problems/two-sum/', question: simplified(SPECS[0]) } });
    case 'search_problems':
      return text({ problems: { total: SPECS.length, questions: SPECS.map((s) => ({ titleSlug: s.slug, title: s.title, difficulty: s.difficulty })) } });
    case 'get_user_profile':
      return text({ username: args.username, profile: { username: args.username } });
    case 'list_problem_solutions': {
      const s = bySlug.get(args.questionSlug);
      const all = s ? [0, 1, 2].map((k) => articleFor(s, k)) : [];
      const limit = Number(args.limit ?? 10);
      const skip = Number(args.skip ?? 0);
      return text({ questionSlug: args.questionSlug, solutionArticles: { totalNum: all.length, hasNextPage: false, articles: all.slice(skip, skip + limit) } });
    }
    case 'get_problem_solution': {
      const id = Number(args.topicId);
      const s = SPECS.find((x) => Math.floor((id - 1) / 1000) === Number(x.id));
      const k = (id - 1) % 1000;
      if (!s || k > 2) return text({ topicId: args.topicId, solution: null });
      const content = `Synthetic mock article ${k + 1} for ${s.slug}.\n\n\`\`\`python3\nclass Solution:\n    def ${s.method}(self, *args):\n        return None  # mock body ${k + 1}\n\`\`\`\n`;
      return text({ topicId: args.topicId, solution: { title: articleFor(s, k).title, slug: `mock-approach-${k + 1}`, content, tags: [{ slug: 'python3' }], topic: { id } } });
    }
    case 'get_user_status':
      return text({ status: { isSignedIn: SIGNED_IN, username: SIGNED_IN ? 'mock_learner' : '', avatar: '', isAdmin: false } });
    case 'get_problem_progress': {
      const list = progressList();
      const offset = Number(args.offset ?? 0);
      const limit = Number(args.limit ?? 100);
      return text({ filters: { offset, limit }, questions: { totalNum: list.length, questions: list.slice(offset, offset + limit) } });
    }
    case 'get_all_submissions':
      return text({ submissions: [] });
    case 'get_problem_submission_report': {
      const sub = submissions.get(Number(args.id));
      if (!sub) return text({ error: `Submission ${args.id} not found` });
      const c = submitCheck(sub.final, sub.id, sub.problem, sub.lang);
      return text({
        submissionId: Number(args.id),
        detail: {
          id: sub.id, statusCode: c.status_code, runtime: c.status_runtime, runtimeDisplay: c.status_runtime, runtimePercentile: c.runtime_percentile,
          memory: c.status_memory, memoryDisplay: c.status_memory, memoryPercentile: c.memory_percentile, code: sub.code, timestamp: Math.floor(Date.now() / 1000),
          lang: { name: sub.lang, verboseName: sub.lang }, question: { questionId: sub.problem.id, titleSlug: sub.problem.slug },
          runtimeError: c.runtime_error ?? null, compileError: c.compile_error ?? null, lastTestcase: c.last_testcase ?? '', codeOutput: c.code_output ?? '',
          expectedOutput: c.expected_output ?? '', totalCorrect: c.total_correct, totalTestcases: c.total_testcases, stdOutput: '',
        },
      });
    }
    case 'run_code':
    case 'submit_solution': {
      const isSubmit = name === 'submit_solution';
      const label = isSubmit ? 'Failed to submit solution' : 'Failed to run code';
      const s = bySlug.get(args.titleSlug);
      if (!s) return text({ error: label, message: `Problem ${args.titleSlug} not found` });
      if (!SIGNED_IN) return text({ error: label, message: 'Authentication required' });
      const script = parseScript(args.typedCode);
      if (script.sleepMs) await sleep(script.sleepMs);
      if (script.special === 'CRASH') process.exit(3);
      if (script.special === 'AUTH') return text({ error: label, message: 'Authentication required to submit solution' });
      const lang = String(args.lang ?? 'python3');
      if (!isSubmit) {
        if (script.special === 'POLLTIMEOUT') return text({ error: label, message: 'Polling timed out for https://leetcode.com/submissions/detail/runcode_mock/check/' });
        const check = runCheck(script, s, lang, args.dataInput);
        return text({ titleSlug: s.slug, questionId: s.id, start: { interpret_id: check.submission_id, test_case: check.input }, checkUrl: 'https://example.invalid/check/', check });
      }
      const id = nextSubmission++;
      submissions.set(id, { id, final: script, problem: s, lang, code: String(args.typedCode) });
      if (script.special === 'POLLTIMEOUT') return text({ error: label, message: `Polling timed out for https://leetcode.com/submissions/detail/${id}/check/` });
      const check = script.pending ? { state: 'PENDING', submission_id: String(id) } : submitCheck(script, id, s, lang);
      return text({ titleSlug: s.slug, questionId: s.id, start: { submission_id: id }, checkUrl: `https://leetcode.com/submissions/detail/${id}/check/`, check });
    }
    default:
      throw new Error(`mock: unhandled tool ${name}`);
  }
}

async function onReadResource(uri) {
  logLine({ method: 'resources/read', uri });
  const m = uri.match(/^problem:\/\/(.+)$/);
  if (m) {
    const s = bySlug.get(decodeURIComponent(m[1]));
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify({ titleSlug: m[1], problem: s ? problemObject(s) : null }) }] };
  }
  const sm = uri.match(/^solution:\/\/(.+)$/);
  if (sm) {
    const r = await onCall('get_problem_solution', { topicId: sm[1] });
    return { contents: [{ uri, mimeType: 'application/json', text: r.content[0].text }] };
  }
  const err = new Error(`Resource ${uri} not found`);
  err.rpcCode = -32002;
  throw err;
}

/** Slugs this mock serves. */
export const MOCK_SLUGS = SPECS.map((s) => s.slug);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  logLine({ event: 'start', argv: process.argv.slice(2), has_session: Boolean(env.LEETCODE_SESSION) });
  // Like the real server, a stray non-JSON line on stdout; the client must ignore it.
  process.stdout.write('mock-upstream: starting (non-JSON noise line)\n');
  const { done } = serveStdio({
    name: 'LeetCode MCP Server (mock)',
    version: '1.4.0-mock',
    tools: NO_AUTH ? PUBLIC_TOOLS : [...PUBLIC_TOOLS, ...AUTH_TOOLS],
    onCall,
    resourceTemplates: [
      { uriTemplate: 'problem://{titleSlug}', name: 'problem-detail', mimeType: 'application/json' },
      { uriTemplate: 'solution://{topicId}', name: 'problem-solution', mimeType: 'application/json' },
    ],
    onReadResource,
    log: () => {},
  });
  done.then(() => process.exit(0));
}
