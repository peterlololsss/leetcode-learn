import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioClient, McpError } from '../../dist/lib/mcp.js';
import { createUpstream, UpstreamError } from '../../dist/lib/upstream.js';

const here = dirname(fileURLToPath(import.meta.url));
const MOCK = join(here, '..', 'mock', 'leetcode-mock.js');
const COOKIE = 'test-cookie-value-abcdef0123456789';
const tmp = mkdtempSync(join(tmpdir(), 'lc-mcp-test-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const baseEnv = (extra = {}) => ({ PATH: process.env.PATH ?? '', ...extra });
const mk = (extra = {}, opts = {}) => createUpstream({ command: process.execPath, args: [MOCK], env: baseEnv(extra), site: 'global', ...opts });

describe('StdioClient against the mock', () => {
  test('start, listTools, readResource, templates, ping, close', async () => {
    const c = new StdioClient(process.execPath, [MOCK], { env: baseEnv() });
    const init = await c.start();
    assert.equal(init.protocolVersion, '2025-06-18');
    assert.equal(c.serverInfo.version, '1.4.0-mock');
    const names = (await c.listTools()).map((t) => t.name);
    for (const n of ['run_code', 'submit_solution', 'get_problem_submission_report', 'list_problem_solutions', 'get_problem_solution', 'get_user_status', 'get_problem_progress', 'get_problem']) assert.ok(names.includes(n), n);
    const t = await c.listResourceTemplates();
    assert.ok(t.some((x) => x.uriTemplate === 'problem://{titleSlug}'));
    const r = await c.readResource('problem://two-sum');
    assert.equal(JSON.parse(r.contents[0].text).problem.titleSlug, 'two-sum');
    assert.deepEqual(await c.ping(), {});
    await assert.rejects(c.request('nope/method', {}), (e) => e instanceof McpError && e.code === 'rpc' && e.rpcCode === -32601);
    await c.close();
    assert.equal(c.alive, false);
    await assert.rejects(c.ping(), (e) => e.code === 'closed');
  });

  test('call timeout rejects and the client stays usable', async () => {
    const c = new StdioClient(process.execPath, [MOCK], { env: baseEnv() });
    await c.start();
    const t0 = Date.now();
    await assert.rejects(
      c.callTool('run_code', { titleSlug: 'two-sum', lang: 'python3', typedCode: '# mock-verdict: SLEEP 2000\n' }, { timeoutMs: 200 }),
      (e) => e instanceof McpError && e.code === 'timeout',
    );
    assert.ok(Date.now() - t0 < 1500);
    const ok = await c.callTool('get_user_status', {}, { timeoutMs: 5000 });
    assert.equal(JSON.parse(ok.content[0].text).status.isSignedIn, true);
    await c.close();
  });

  test('child crash rejects pending calls and later calls', async () => {
    const c = new StdioClient(process.execPath, [MOCK], { env: baseEnv() });
    await c.start();
    const slow = c.callTool('run_code', { titleSlug: 'two-sum', lang: 'python3', typedCode: '# mock-verdict: SLEEP 5000\n' }, { timeoutMs: 10000 });
    const crash = c.callTool('run_code', { titleSlug: 'two-sum', lang: 'python3', typedCode: '# mock-verdict: CRASH\n' }, { timeoutMs: 10000 });
    await assert.rejects(slow, (e) => e.code === 'crash');
    await assert.rejects(crash, (e) => e.code === 'crash');
    assert.equal(c.exited.code, 3);
    await assert.rejects(c.ping(), (e) => e.code === 'crash');
    await c.close();
  });

  test('spawn failure is a crash, not a hang', async () => {
    const c = new StdioClient('/nonexistent/binary-xyz', [], { env: {} });
    await assert.rejects(c.start({ timeoutMs: 3000 }), (e) => e.code === 'crash');
  });

  test('the child gets only the given env', async () => {
    process.env.LC_TEST_PARENT_ONLY = 'leak';
    const log = join(tmp, 'env.log');
    const c = new StdioClient(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.env))`], { env: { ONLY: '1' } });
    await c.start({ timeoutMs: 2000 }).catch(() => {});
    await c.close();
    delete process.env.LC_TEST_PARENT_ONLY;
    const seen = JSON.parse(readFileSync(log, 'utf8'));
    assert.equal(seen.ONLY, '1');
    assert.equal(seen.LC_TEST_PARENT_ONLY, undefined);
    assert.equal(seen.HOME, undefined);
  });
});

describe('createUpstream round trips against the mock', () => {
  let up;
  const logFile = join(tmp, 'mock.log');
  before(async () => {
    up = mk({ LEETCODE_SESSION: COOKIE, MOCK_LOG: logFile, MOCK_PROGRESS_JSON: JSON.stringify([{ titleSlug: 'two-sum', questionStatus: 'SOLVED' }, { titleSlug: 'climbing-stairs', questionStatus: 'ATTEMPTED' }]) });
    const s = await up.start();
    assert.ok(s.toolNames.includes('submit_solution'));
  });
  after(async () => up.close());

  test('listToolNames and hasAuthTools', async () => {
    const names = await up.listToolNames();
    assert.ok(names.includes('run_code'));
    assert.equal(up.hasAuthTools(), true);
  });

  test('getProblem returns the problem object with the expected fields', async () => {
    const p = await up.getProblem('fruit-into-baskets');
    assert.equal(p.titleSlug, 'fruit-into-baskets');
    assert.equal(p.questionFrontendId, '904');
    assert.equal(p.isPaidOnly, false);
    assert.equal(JSON.parse(p.metaData).name, 'totalFruit');
    assert.match(JSON.parse(p.stats).acRate, /%$/);
    assert.ok(Array.isArray(JSON.parse(p.similarQuestions)));
    assert.deepEqual(p.codeSnippets.map((s) => s.langSlug).sort(), ['cpp', 'java', 'python3']);
    assert.ok(p.exampleTestcases.length > 0);
    await assert.rejects(up.getProblem('no-such-problem'), (e) => e instanceof UpstreamError && e.code === 'not_found');
  });

  test('all eight mock problems resolve', async () => {
    for (const slug of ['two-sum', 'longest-substring-without-repeating-characters', 'fruit-into-baskets', 'longest-repeating-character-replacement', 'valid-parentheses', 'kth-largest-element-in-an-array', 'number-of-islands', 'climbing-stairs']) {
      assert.equal((await up.getProblem(slug)).titleSlug, slug);
    }
  });

  test('runCode AC and WA', async () => {
    const ac = await up.runCode({ slug: 'two-sum', lang: 'python3', code: 'class Solution: pass\n' });
    assert.equal(ac.status, 'AC');
    assert.equal(ac.passed, ac.total);
    const wa = await up.runCode({ slug: 'two-sum', lang: 'python3', code: '# mock-verdict: WA 1/3\n', input: '[1,2]\n3\n[5,5]\n10' });
    assert.equal(wa.status, 'WA');
    assert.equal(wa.total, 2);
    assert.equal(wa.passed, 1);
    assert.deepEqual(wa.failing, { input: '[5,5]\n10', expected: 'expected_1', actual: 'wrong_1' });
  });

  test('submit: each scripted status', async () => {
    const ac = await up.submit({ slug: 'two-sum', lang: 'python3', code: 'x = 1\n' });
    assert.equal(ac.status, 'AC');
    assert.equal(ac.total, 58);
    assert.equal(ac.passed, 58);
    assert.ok(ac.submission_id);
    const wa = await up.submit({ slug: 'two-sum', lang: 'python3', code: '# mock-verdict: WA 41/58\n' });
    assert.equal(wa.status, 'WA');
    assert.equal(wa.passed, 41);
    assert.ok(wa.failing.input && wa.failing.expected !== null && wa.failing.actual !== null);
    for (const s of ['TLE', 'MLE', 'RE', 'CE']) {
      const v = await up.submit({ slug: 'valid-parentheses', lang: 'python3', code: `# mock-verdict: ${s}\n` });
      assert.equal(v.status, s);
    }
  });

  test('submit PENDING, then the report gives the final verdict without code', async () => {
    const v = await up.submit({ slug: 'climbing-stairs', lang: 'python3', code: '# mock-verdict: PENDING WA 10/58\nprint("unique-code-marker")\n' });
    assert.equal(v.status, 'PENDING');
    assert.ok(v.submission_id);
    const r = await up.submissionReport(v.submission_id);
    assert.equal(r.status, 'WA');
    assert.equal(r.passed, 10);
    assert.ok(!JSON.stringify(r).includes('unique-code-marker'));
    await assert.rejects(up.submissionReport(1), (e) => e.code === 'not_found');
  });

  test('a poll timeout on submit returns PENDING with the submission id', async () => {
    const v = await up.submit({ slug: 'two-sum', lang: 'python3', code: '# mock-verdict: POLLTIMEOUT\n' });
    assert.equal(v.status, 'PENDING');
    assert.equal(typeof v.submission_id, 'number');
    await assert.rejects(up.runCode({ slug: 'two-sum', lang: 'python3', code: '# mock-verdict: POLLTIMEOUT\n' }), (e) => e.code === 'timeout');
  });

  test('upstream {error, message} payloads become typed errors', async () => {
    await assert.rejects(up.submit({ slug: 'two-sum', lang: 'python3', code: '# mock-verdict: AUTH\n' }), (e) => e instanceof UpstreamError && e.code === 'auth');
    await assert.rejects(up.runCode({ slug: 'nope', lang: 'python3', code: 'x' }), (e) => e.code === 'not_found');
  });

  test('listSolutions and getSolution', async () => {
    const list = await up.listSolutions('two-sum', 'python3');
    assert.equal(list.length, 3);
    for (const a of list) assert.equal(typeof a.topicId, 'string');
    const sol = await up.getSolution(list[0].topicId);
    assert.match(sol.content, /```python3\n/);
    await assert.rejects(up.getSolution('999999'), (e) => e.code === 'not_found');
  });

  test('userStatus and problemProgress', async () => {
    assert.deepEqual(await up.userStatus(), { isSignedIn: true, username: 'mock_learner' });
    const p = await up.problemProgress({ offset: 0, limit: 10 });
    assert.equal(p.totalNum, 2);
    assert.deepEqual(p.questions.map((q) => q.titleSlug), ['two-sum', 'climbing-stairs']);
    const p2 = await up.problemProgress({ offset: 1, limit: 10 });
    assert.equal(p2.questions.length, 1);
  });

  test('wrapper sent the right upstream args; the log has no code text and no cookie', () => {
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const ls = lines.find((l) => l.tool === 'list_problem_solutions');
    assert.equal(ls.args.orderBy, 'MOST_VOTES');
    assert.deepEqual(ls.args.tagSlugs, ['python3']);
    assert.equal(ls.args.limit, 3);
    const run = lines.find((l) => l.tool === 'run_code');
    assert.equal(run.args.timeoutMs, 55000);
    assert.equal(lines.find((l) => l.tool === 'submit_solution').args.timeoutMs, 85000);
    assert.equal(typeof run.args.code_len, 'number');
    assert.match(run.args.code_sha256, /^[0-9a-f]{64}$/);
    const raw = readFileSync(logFile, 'utf8');
    assert.ok(!raw.includes('typedCode'));
    assert.ok(!raw.includes('unique-code-marker'));
    assert.ok(!raw.includes(COOKIE));
  });

  test('the cookie env var never appears in argv', () => {
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const start = lines.find((l) => l.event === 'start');
    assert.equal(start.has_session, true, 'cookie reached the child via env');
    assert.deepEqual(start.argv, ['--site', 'global']);
    const spawnargs = up.client.child.spawnargs;
    assert.ok(spawnargs.every((a) => !a.includes(COOKIE)));
  });
});

describe('createUpstream edge cases', () => {
  test('refuses a cookie in argv', () => {
    assert.throws(() => createUpstream({ command: process.execPath, args: [MOCK, '--session', COOKIE], env: {} }), UpstreamError);
    assert.throws(() => createUpstream({ command: process.execPath, args: [MOCK, `--x=${COOKIE}`], env: { LEETCODE_SESSION: COOKIE } }), UpstreamError);
  });

  test('signed out, and auth tools missing', async () => {
    const out = mk({ MOCK_SIGNED_IN: '0' });
    await out.start();
    assert.deepEqual(await out.userStatus(), { isSignedIn: false, username: null });
    await assert.rejects(out.submit({ slug: 'two-sum', lang: 'python3', code: 'x' }), (e) => e.code === 'auth');
    await out.close();
    for (const [secret, code] of [[COOKIE, 'upstream'], ['', 'auth']]) {
      const noAuth = mk({ MOCK_NO_AUTH: '1', LEETCODE_SESSION: secret });
      await noAuth.start();
      try {
        assert.equal(noAuth.hasAuthTools(), false);
        await assert.rejects(noAuth.runCode({ slug: 'two-sum', lang: 'python3', code: 'x' }), (e) => e.code === code && /does not expose/.test(e.message));
        assert.equal((await noAuth.getProblem('two-sum')).title, 'Two Sum');
      } finally { await noAuth.close(); }
    }
  });

  test('client-side timeout and crash map to UpstreamError codes', async () => {
    const up = mk({}, { timeouts: { run: 300 } });
    await up.start();
    await assert.rejects(up.runCode({ slug: 'two-sum', lang: 'python3', code: '# mock-verdict: SLEEP 3000\n' }), (e) => e instanceof UpstreamError && e.code === 'timeout');
    assert.equal((await up.userStatus()).isSignedIn, true);
    await assert.rejects(up.submit({ slug: 'two-sum', lang: 'python3', code: '# mock-verdict: CRASH\n' }), (e) => e.code === 'crash');
    await assert.rejects(up.userStatus(), (e) => e.code === 'crash');
    await up.close();
  });

  test('start failure is typed', async () => {
    const up = createUpstream({ command: '/nonexistent/node-xyz', args: [], env: {} });
    await assert.rejects(up.start(), (e) => e instanceof UpstreamError && e.code === 'crash');
    assert.ok(!existsSync('/nonexistent/node-xyz'));
  });
});
