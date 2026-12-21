// Typed wrapper over the upstream LeetCode MCP server (jinzcdev/leetcode-mcp-server v1.4.0 / v1.5.x),
// run as a stdio child. The cookie travels only in the child's environment (LEETCODE_SESSION),
// never in argv or logs. Every upstream result is parsed: an `error` key is a failure even
// without isError (DESIGN §1.4).

import { McpError, StdioClient } from './mcp.js';

/** Client-side timeouts (ms). The upstream poll budget is set a little lower so it answers first. */
export const TIMEOUTS = Object.freeze({
  run: 60000,
  submit: 90000,
  read: 30000,
  start: 15000,
});
const POLL_MARGIN_MS = 5000;

/** Tools the run/submit loop needs; registered by upstream only when its CSRF fetch succeeded. */
export const AUTH_TOOLS = Object.freeze(['run_code', 'submit_solution', 'get_problem_submission_report', 'get_user_status', 'get_problem_progress']);

/** Learner language slug -> LeetCode solution-article tag slug (unverified against live data for non-python). */
const LANG_TAGS = {
  python3: 'python3',
  python: 'python',
  cpp: 'cpp',
  java: 'java',
  c: 'c',
  csharp: 'csharp',
  javascript: 'javascript',
  typescript: 'typescript',
  golang: 'go',
  go: 'go',
  rust: 'rust',
  kotlin: 'kotlin',
  swift: 'swift',
};

/**
 * Typed upstream failure.
 * code: 'timeout' | 'auth' | 'not_found' | 'upstream' | 'crash'
 */
export class UpstreamError extends Error {
  /**
   * @param {'timeout'|'auth'|'not_found'|'upstream'|'crash'} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'UpstreamError';
    this.code = code;
  }
}

/**
 * Classify an upstream error message.
 * @param {string} message
 * @returns {'timeout'|'auth'|'not_found'|'upstream'}
 */
export function classifyErrorMessage(message) {
  const m = String(message ?? '');
  if (/timed out|timeout/i.test(m)) return 'timeout';
  if (!/\bor blocked\b/i.test(m) && /\b(?:unauthorized|authentication required|not authenticated|not logged in|not signed in|session (?:has )?expired|invalid (?:session|credentials)|(?:status|HTTP) 401)\b/i.test(m)) return 'auth';
  if (/not found|status 404|does not exist|no such/i.test(m)) return 'not_found';
  return 'upstream';
}

/** Never let a cookie value reach a log or error string. */
function redact(text, secret) {
  let s = String(text ?? '');
  if (secret && secret.length >= 8) s = s.split(secret).join('[redacted]');
  return s.replace(/LEETCODE_SESSION=[^;\s"]+/g, 'LEETCODE_SESSION=[redacted]').slice(0, 500);
}

// ---------------------------------------------------------------------------------------------
// normalizeVerdict

const CODE_STATUS = { 10: 'AC', 11: 'WA', 12: 'MLE', 13: 'OLE', 14: 'TLE', 15: 'RE', 20: 'CE' };
const MSG_STATUS = [
  [/^accepted$/i, 'AC'],
  [/^wrong answer$/i, 'WA'],
  [/^memory limit exceeded$/i, 'MLE'],
  [/^output limit exceeded$/i, 'OLE'],
  [/^time limit exceeded$/i, 'TLE'],
  [/^runtime error$/i, 'RE'],
  [/^compile error$/i, 'CE'],
];

/** Map the camelCase submissionDetails shape (get_problem_submission_report) onto /check/ keys. */
function fromSubmissionDetail(d) {
  return {
    state: 'SUCCESS',
    status_code: d.statusCode,
    status_msg: d.statusDisplay,
    total_correct: d.totalCorrect,
    total_testcases: d.totalTestcases,
    runtime_error: d.runtimeError,
    full_runtime_error: d.runtimeError,
    compile_error: d.compileError,
    full_compile_error: d.compileError,
    last_testcase: d.lastTestcase,
    expected_output: d.expectedOutput,
    code_output: d.codeOutput,
    status_runtime: d.runtimeDisplay ?? d.runtime,
    status_memory: d.memoryDisplay,
    memory: typeof d.memory === 'number' ? d.memory : undefined,
    submission_id: d.id,
  };
}

function parseRuntimeMs(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const m = String(v).match(/([\d.]+)\s*(ms|s)?/i);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] && m[2].toLowerCase() === 's' ? n * 1000 : n;
}

function parseMemoryMb(statusMemory, memory) {
  if (statusMemory) {
    const m = String(statusMemory).match(/([\d.]+)\s*(KB|MB|GB)?/i);
    if (m) {
      const n = Number(m[1]);
      const unit = (m[2] ?? 'MB').toUpperCase();
      return unit === 'KB' ? Math.round((n / 1024) * 10) / 10 : unit === 'GB' ? n * 1024 : n;
    }
  }
  if (typeof memory === 'number' && Number.isFinite(memory) && memory > 0) {
    // /check/ reports bytes; very small numbers are already MB.
    return memory > 10000 ? Math.round((memory / 1e6) * 10) / 10 : memory;
  }
  return null;
}

function intOrNull(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function str(v) {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return v.join('\n');
  return String(v);
}

function errorClassFrom(text, fallback) {
  const t = String(text ?? '');
  const m =
    t.match(/\b([A-Z][A-Za-z0-9_]*(?:Error|Exception))\b/) ||
    t.match(/AddressSanitizer:\s*([a-z0-9-]+)/i) ||
    t.match(/\b(Segmentation fault|stack overflow|Aborted)\b/i);
  return m ? m[1] : fallback;
}

/** Split a run's newline-joined input into one string per test case, if it divides evenly. */
function splitCases(input, n) {
  if (!input || !n) return null;
  const lines = String(input).split('\n');
  if (lines.length % n !== 0) return null;
  const per = lines.length / n;
  const out = [];
  for (let i = 0; i < n; i++) out.push(lines.slice(i * per, (i + 1) * per).join('\n'));
  return out;
}

/**
 * Normalize a LeetCode /check/ payload (run or submit), a submissionDetails object, or an upstream
 * `{error, message}` payload into the tutor's verdict shape. Pure.
 *
 * Run results (interpret_solution) report status_code 10 when the code ran; correctness comes from
 * correct_answer and code_answer vs expected_code_answer, so a run with correct_answer=false is WA.
 *
 * @param {object|null|undefined} check
 * @returns {{status: 'AC'|'WA'|'TLE'|'MLE'|'OLE'|'RE'|'CE'|'PENDING'|'ERROR', passed: number|null,
 *   total: number|null, failing: {input: string|null, expected: string|null, actual: string|null}|null,
 *   runtime_ms: number|null, memory_mb: number|null, submission_id: string|number|null,
 *   error_class: string|null, error_text: string|null}}
 */
export function normalizeVerdict(check) {
  const v = {
    status: 'ERROR',
    passed: null,
    total: null,
    failing: null,
    runtime_ms: null,
    memory_mb: null,
    submission_id: null,
    error_class: null,
    error_text: null,
  };
  if (!check || typeof check !== 'object') {
    v.error_class = 'upstream';
    v.error_text = 'empty verdict payload';
    return v;
  }
  if (check.error !== undefined && check.status_code === undefined && check.state === undefined) {
    const message = typeof check.message === 'string' ? check.message : String(check.error);
    v.error_class = classifyErrorMessage(`${check.error} ${message}`);
    v.error_text = message.slice(0, 500);
    return v;
  }
  if (check.statusCode !== undefined && check.status_code === undefined) check = fromSubmissionDetail(check);

  v.submission_id = check.submission_id ?? check.id ?? null;
  const state = typeof check.state === 'string' ? check.state.toUpperCase() : undefined;
  if (state === 'PENDING' || state === 'STARTED' || (state === undefined && check.status_code === undefined && !check.status_msg)) {
    v.status = 'PENDING';
    return v;
  }

  let status = CODE_STATUS[Number(check.status_code)];
  if (!status && typeof check.status_msg === 'string') {
    const hit = MSG_STATUS.find(([re]) => re.test(check.status_msg.trim()));
    if (hit) status = hit[1];
  }
  if (!status) {
    v.error_class = check.status_msg ? String(check.status_msg) : `status_code ${check.status_code}`;
    v.error_text = str(check.full_runtime_error ?? check.runtime_error ?? check.status_msg);
    return v;
  }

  const isRun = Array.isArray(check.code_answer) || check.correct_answer !== undefined || Array.isArray(check.expected_code_answer);
  v.passed = intOrNull(check.total_correct);
  v.total = intOrNull(check.total_testcases);

  if (isRun && status === 'AC') {
    const got = Array.isArray(check.code_answer) ? check.code_answer : [];
    const exp = Array.isArray(check.expected_code_answer) ? check.expected_code_answer : [];
    const n = v.total ?? (exp.length || got.length || null);
    if (v.total === null) v.total = n;
    let firstBad = -1;
    if (exp.length) {
      for (let i = 0; i < Math.max(exp.length, got.length); i++) {
        if (got[i] !== exp[i]) {
          firstBad = i;
          break;
        }
      }
    }
    if (v.passed === null && exp.length) v.passed = exp.filter((e, i) => got[i] === e).length;
    const wrong = check.correct_answer === false || (check.correct_answer === undefined && firstBad >= 0);
    if (wrong) {
      status = 'WA';
      const idx = firstBad >= 0 ? firstBad : 0;
      const cases = splitCases(check.input_formatted ?? check.input, n);
      v.failing = {
        input: cases ? cases[idx] : str(check.input_formatted ?? check.input),
        expected: exp[idx] ?? null,
        actual: got[idx] ?? null,
      };
    } else if (v.passed === null && v.total !== null) {
      v.passed = v.total;
    }
  } else if (status === 'WA' || status === 'TLE' || status === 'MLE' || status === 'OLE' || status === 'RE') {
    const input = str(check.input_formatted ?? check.last_testcase ?? check.input);
    const expected = str(check.expected_output ?? (Array.isArray(check.expected_code_answer) ? check.expected_code_answer[0] : undefined));
    const actual = status === 'WA' ? str(check.code_output ?? (Array.isArray(check.code_answer) ? check.code_answer[0] : undefined)) : null;
    if (input !== null || expected !== null || actual !== null) v.failing = { input, expected, actual };
  }
  if (status === 'AC' && !isRun && v.passed === null && v.total !== null) v.passed = v.total;

  if (status === 'RE') {
    const text = str(check.full_runtime_error ?? check.runtime_error);
    v.error_text = text ? text.slice(0, 2000) : null;
    v.error_class = errorClassFrom(text, 'RuntimeError');
  } else if (status === 'CE') {
    const text = str(check.full_compile_error ?? check.compile_error);
    v.error_text = text ? text.slice(0, 2000) : null;
    v.error_class = errorClassFrom(text, 'CompileError');
    v.passed = null;
  }

  if (status === 'AC' || status === 'WA') {
    v.runtime_ms = parseRuntimeMs(check.status_runtime ?? check.display_runtime);
    v.memory_mb = parseMemoryMb(check.status_memory, check.memory);
  }
  v.status = status;
  return v;
}

// ---------------------------------------------------------------------------------------------
// createUpstream

function parseToolText(result, secret) {
  const item = Array.isArray(result?.content) ? result.content.find((c) => c?.type === 'text') : null;
  if (!item) throw new UpstreamError('upstream', 'upstream returned no text content');
  if (result.isError) {
    throw new UpstreamError(classifyErrorMessage(item.text), redact(item.text, secret));
  }
  let data;
  try {
    data = JSON.parse(item.text);
  } catch {
    throw new UpstreamError('upstream', `upstream returned non-JSON text: ${redact(item.text, secret).slice(0, 120)}`);
  }
  if (data && typeof data === 'object' && data.error !== undefined) {
    const message = typeof data.message === 'string' ? data.message : String(data.error);
    throw new UpstreamError(classifyErrorMessage(`${data.error} ${message}`), redact(message, secret));
  }
  return data;
}

function mapClientError(e, what, secret) {
  if (e instanceof UpstreamError) return e;
  if (e instanceof McpError) {
    if (e.code === 'timeout') return new UpstreamError('timeout', `${what}: ${e.message}`);
    if (e.code === 'crash' || e.code === 'closed') return new UpstreamError('crash', `${what}: ${e.message}`);
    if (e.code === 'rpc') {
      const code = classifyErrorMessage(e.message);
      return new UpstreamError(code === 'timeout' ? 'upstream' : code, `${what}: ${redact(e.message, secret)}`);
    }
  }
  return new UpstreamError('upstream', `${what}: ${redact(e?.message ?? e, secret)}`);
}

/**
 * Create a wrapper around the upstream server.
 *
 * @param {object} opts
 * @param {string} opts.command               e.g. process.execPath
 * @param {string[]} [opts.args]              e.g. ['<vendored>/build/index.js']; `--site <site>` is appended
 *                                            unless present. `--session`/`-c` are refused (cookie in argv).
 * @param {Record<string,string>} [opts.env]  the child's whole environment; put the cookie in LEETCODE_SESSION
 * @param {'global'|'cn'} [opts.site]
 * @param {string} [opts.cwd]
 * @param {(level: string, msg: string, extra?: object) => void} [opts.log]  never receives the cookie
 * @param {Partial<typeof TIMEOUTS>} [opts.timeouts]
 */
export function createUpstream({ command, args = [], env = {}, site = 'global', cwd, log, timeouts = {} }) {
  const secret = env.LEETCODE_SESSION;
  const argv = [...args];
  if (argv.some((a) => a === '--session' || a === '-c' || String(a).startsWith('--session='))) {
    throw new UpstreamError('upstream', 'refusing to pass the session cookie in argv; use env.LEETCODE_SESSION');
  }
  if (secret && argv.some((a) => String(a).includes(secret))) {
    throw new UpstreamError('upstream', 'refusing to pass the session cookie in argv');
  }
  if (site && !argv.some((a) => a === '--site' || a === '-s' || String(a).startsWith('--site='))) argv.push('--site', site);
  const T = { ...TIMEOUTS, ...timeouts };
  const logf = log ? (level, msg, extra) => log(level, redact(msg, secret), extra) : () => {};

  let client = null;
  let toolNames = null;

  const ensure = () => {
    if (!client || !client.alive) throw new UpstreamError('crash', 'upstream is not running');
    return client;
  };

  async function call(tool, args, timeoutMs) {
    const c = ensure();
    if (toolNames && !toolNames.includes(tool)) {
      const code = AUTH_TOOLS.includes(tool) && !secret ? 'auth' : 'upstream';
      throw new UpstreamError(code, `upstream does not expose ${tool}${code === 'auth' ? ' (UPSTREAM_AUTH_UNAVAILABLE)' : ''}`);
    }
    let result;
    try {
      result = await c.callTool(tool, args, { timeoutMs });
    } catch (e) {
      throw mapClientError(e, tool, secret);
    }
    return parseToolText(result, secret);
  }

  function pollBudget(clientMs) {
    return Math.max(1000, clientMs - POLL_MARGIN_MS);
  }

  /** A submit whose /check/ polling timed out still has a submission id in the check URL. */
  function pendingFromPollTimeout(err) {
    const m = String(err.message).match(/submissions\/detail\/(\d+)\/check/);
    if (err.code === 'timeout' && m) {
      return { ...normalizeVerdict({ state: 'PENDING' }), submission_id: Number(m[1]) };
    }
    return null;
  }

  return {
    /** The underlying StdioClient (for diagnostics/tests). */
    get client() {
      return client;
    },
    /** Spawn, initialize and read tools/list. Throws UpstreamError('crash'|'timeout'). */
    async start() {
      if (client?.alive) return { toolNames: [...toolNames] };
      client = new StdioClient(command, argv, { env, cwd, log: logf });
      try {
        await client.start({ timeoutMs: T.start });
        toolNames = (await client.listTools({ timeoutMs: T.start })).map((t) => t.name);
      } catch (e) {
        await client.close().catch(() => {});
        throw mapClientError(e, 'start', secret);
      }
      return { toolNames: [...toolNames] };
    },
    async close() {
      if (client) await client.close();
    },
    /** True when the authenticated run/submit tools are registered. */
    hasAuthTools() {
      return Boolean(toolNames) && ['run_code', 'submit_solution'].every((t) => toolNames.includes(t));
    },
    /** Fresh tools/list names. */
    async listToolNames() {
      try {
        toolNames = (await ensure().listTools({ timeoutMs: T.start })).map((t) => t.name);
      } catch (e) {
        throw mapClientError(e, 'tools/list', secret);
      }
      return [...toolNames];
    },
    /**
     * Full problem object from resources/read problem://<slug>.
     * @param {string} slug
     */
    async getProblem(slug) {
      let res;
      try {
        res = await ensure().readResource(`problem://${slug}`, { timeoutMs: T.read });
      } catch (e) {
        throw mapClientError(e, 'getProblem', secret);
      }
      const text = res?.contents?.find((c) => typeof c?.text === 'string')?.text;
      if (text === undefined) throw new UpstreamError('upstream', 'problem resource had no text');
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new UpstreamError('upstream', 'problem resource was not JSON');
      }
      if (data?.error !== undefined) {
        const message = typeof data.message === 'string' ? data.message : String(data.error);
        throw new UpstreamError(classifyErrorMessage(message), redact(message, secret));
      }
      if (!data?.problem) throw new UpstreamError('not_found', `problem ${slug} not found`);
      return data.problem;
    },
    /**
     * Run code against sample or custom input. Returns a normalized verdict.
     * @param {{slug: string, lang: string, code: string, input?: string}} p
     */
    async runCode({ slug, lang, code, input }) {
      const args = { titleSlug: slug, lang, typedCode: code, timeoutMs: pollBudget(T.run) };
      if (input !== undefined && input !== null) args.dataInput = String(input);
      const data = await call('run_code', args, T.run);
      return normalizeVerdict(data.check);
    },
    /**
     * Submit for judging. Never retried here (not idempotent). A poll timeout with a known
     * submission id returns {status: 'PENDING', submission_id}; reconcile with submissionReport.
     * @param {{slug: string, lang: string, code: string}} p
     */
    async submit({ slug, lang, code }) {
      try {
        const data = await call('submit_solution', { titleSlug: slug, lang, typedCode: code, timeoutMs: pollBudget(T.submit) }, T.submit);
        const v = normalizeVerdict(data.check);
        if (v.submission_id === null && data.start?.submission_id !== undefined) v.submission_id = data.start.submission_id;
        return v;
      } catch (e) {
        const pending = e instanceof UpstreamError ? pendingFromPollTimeout(e) : null;
        if (pending) return pending;
        throw e;
      }
    },
    /**
     * Verdict for one submission (reconciles PENDING). The source code in the report is dropped.
     * @param {number|string} id
     */
    async submissionReport(id) {
      const data = await call('get_problem_submission_report', { id: Number(id) }, T.read);
      const detail = data?.detail;
      if (!detail) throw new UpstreamError('not_found', `submission ${id} not found`);
      const v = normalizeVerdict(detail);
      if (v.submission_id === null) v.submission_id = Number(id);
      return v;
    },
    /**
     * Top community solution articles for one language (metadata only).
     * @param {string} slug
     * @param {string} lang
     * @param {number} [limit]
     * @returns {Promise<Array<{topicId: string, title: string|null, slug: string|null}>>}
     */
    async listSolutions(slug, lang, limit = 3) {
      const tag = LANG_TAGS[lang] ?? lang;
      const data = await call(
        'list_problem_solutions',
        { questionSlug: slug, limit, orderBy: 'MOST_VOTES', tagSlugs: tag ? [tag] : [] },
        T.read,
      );
      const articles = data?.solutionArticles?.articles ?? [];
      return articles
        .filter((a) => a && a.topicId !== undefined && a.topicId !== null)
        .slice(0, limit)
        .map((a) => ({ topicId: String(a.topicId), title: a.title ?? null, slug: a.slug ?? null }));
    },
    /**
     * One solution article. Content is returned for the guarded reveal path only; never log it.
     * @param {string|number} topicId
     * @returns {Promise<{topicId: string, title: string|null, content: string, tags: string[]}>}
     */
    async getSolution(topicId) {
      const data = await call('get_problem_solution', { topicId: String(topicId) }, T.read);
      const s = data?.solution;
      if (!s || typeof s.content !== 'string') throw new UpstreamError('not_found', `solution ${topicId} not found`);
      return {
        topicId: String(topicId),
        title: s.title ?? null,
        content: s.content,
        tags: Array.isArray(s.tags) ? s.tags.map((t) => t?.slug).filter(Boolean) : [],
      };
    },
    /** @returns {Promise<{isSignedIn: boolean, username: string|null}>} */
    async userStatus() {
      const data = await call('get_user_status', {}, T.read);
      const s = data?.status;
      if (typeof s?.isSignedIn !== 'boolean') throw new UpstreamError('upstream', 'LeetCode returned an invalid sign-in status.');
      return { isSignedIn: s.isSignedIn, username: s.username || null };
    },
    /**
     * @param {{offset?: number, limit?: number}} [p]
     * @returns {Promise<{totalNum: number|null, questions: Array<object>}>}
     */
    async problemProgress({ offset = 0, limit = 100 } = {}) {
      const data = await call('get_problem_progress', { offset, limit }, T.read);
      const q = data?.questions;
      if (Array.isArray(q)) return { totalNum: q.length, questions: q };
      return { totalNum: q?.totalNum ?? null, questions: Array.isArray(q?.questions) ? q.questions : [] };
    },
  };
}
