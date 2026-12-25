// A scripted learner session: real tutor tools, real hook handlers, real catalog and projector,
// an in-process fake judge, a controllable clock. Nothing here touches LeetCode.
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeCtx } from '../../dist/lib/session.js';
import { readCatalog, installCatalog } from '../../dist/lib/catalog.js';
import { rebuild } from '../../dist/lib/projector.js';
import { createTutor } from '../../dist/lib/tools.js';
import { HOOKS } from '../../dist/lib/hooks.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { CATALOG_DIR, PLUGIN_ROOT, episodeDir } from '../../dist/lib/paths.js';
import { uuid } from '../../dist/lib/util.js';

export const T0 = Date.parse('2026-11-02T09:00:00Z');
export const MIN = 60_000;
export const DAY = 86_400_000;

/** A synthetic problem for any slug (never LeetCode text). The method is always `solve`. */
export function fakeProblem(slug) {
  return {
    questionId: '1', questionFrontendId: '1', title: slug.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' '), titleSlug: slug,
    content: `<p>Synthetic statement for <code>${slug}</code>.</p><p><strong>Follow-up:</strong> can you do better?</p>`,
    difficulty: 'Medium', isPaidOnly: false, topicTags: [{ name: 'Array', slug: 'array' }], hints: ['Look at what repeats.'],
    similarQuestions: '[]', stats: '{"acRate":"50.0%"}', exampleTestcases: '[1,2]', sampleTestCase: '[1,2]', metaData: '{"name":"solve"}',
    codeSnippets: [{ lang: 'Python3', langSlug: 'python3', code: 'class Solution:\n    def solve(self, nums):\n        pass\n' }],
  };
}

/** Verdict from a `# verdict: WA 3/10` comment in the code (default AC 10/10). */
function judge(code, { submit }) {
  const m = /#\s*verdict:\s*(\w+)(?:\s+(\d+)\/(\d+))?/.exec(code);
  const status = m ? m[1].toUpperCase() : 'AC';
  const passed = m && m[2] ? Number(m[2]) : status === 'AC' ? 10 : 3;
  const total = m && m[3] ? Number(m[3]) : 10;
  const failing = status === 'AC' ? null : { input: '[3,3]', expected: '[0,1]', actual: '[]' };
  return { status, passed, total, failing, runtime_ms: 40, memory_mb: 16, submission_id: submit ? Math.floor(Math.random() * 1e9) : null, error_class: null };
}

export function fakeUpstream(calls = [], problem = fakeProblem) {
  return {
    async getProblem(slug) { calls.push(['getProblem', slug]); return problem(slug); },
    async runCode({ code }) { calls.push(['runCode']); return judge(code, { submit: false }); },
    async submit({ code }) { calls.push(['submit']); return judge(code, { submit: true }); },
    async submissionReport() { calls.push(['submissionReport']); return { status: 'WA', passed: 3, total: 10, failing: { input: '[3,3]', expected: '[0,1]', actual: '[]' } }; },
    async listSolutions() { calls.push(['listSolutions']); return [{ topicId: '42', title: 'Reference' }]; },
    async getSolution() { calls.push(['getSolution']); return { topicId: '42', title: 'Reference', content: '```python\nclass Solution:\n    def solve(self, nums):\n        seen = {}\n        for i, x in enumerate(nums):\n            if 7 - x in seen:\n                return [seen[7 - x], i]\n            seen[x] = i\n```' }; },
    async userStatus() { return { isSignedIn: true }; },
    async problemProgress() { return { totalNum: 0, questions: [] }; },
  };
}

/**
 * A learner home with the seed catalog, a bound simulation launch and helpers.
 * @param {{audited?: boolean, simulation?: boolean, settings?: object, problem?: (slug: string) => object, upstream?: object, listWaitMs?: object}} [o] upstream: calls that answer in their own way
 */
export function setup(o = {}) {
  const home = mkdtempSync(path.join(tmpdir(), 'll-e2e-'));
  let t = o.start ?? T0;
  const ctx = makeCtx({ home, now: () => t });
  installCatalog(ctx.db, readCatalog(CATALOG_DIR), { nowMs: t });
  ctx.simulation = o.simulation ?? true;
  ctx.lang = 'python3';
  rebuild(ctx.db, ctx);
  const launchId = uuid();
  const sessionId = 'sess-' + uuid().slice(0, 8);
  ctx.db.prepare(`INSERT INTO launches (launch_id, created_ms, agent, model_id, plugin_version, skill_tree_hash, plugin_root, expires_ms, simulation, session_id)
                  VALUES (?, ?, 'claude-code', 'test', '0.1.0', 'x', ?, ?, ?, ?)`).run(launchId, t, PLUGIN_ROOT, t + 365 * DAY, ctx.simulation ? 1 : 0, sessionId);
  ctx.launch = ctx.db.prepare('SELECT * FROM launches WHERE launch_id = ?').get(launchId);
  ctx.launchOk = true;
  for (const [key, value] of Object.entries(o.settings || { max_diagnostics_per_session: 0 })) {
    appendEvent(ctx.db, ctx, { type: 'settings_changed', actor: 'harness', source: SRC.learnctl, capture: 'observed', payload: { key, value } });
  }
  const calls = [];
  const upstream = { ...fakeUpstream(calls, o.problem), ...o.upstream };
  const newTutor = () => createTutor(ctx, { upstream, extract: o.extract, listWaitMs: o.listWaitMs, sleep: async (ms) => { s.slept.push(ms); t += ms; } });
  let tutor = newTutor();
  // No real Chrome profile, Chrome window or credential store, unless a test asks for one of its own.
  const env = { LEARN_LAUNCH_ID: launchId, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, PATH: process.env.PATH, HOME: home, USERPROFILE: home, LEARN_BROWSER_RECONNECT: '0', LEARNCTL_NO_KEYCHAIN: '1' };
  const transcript = path.join(home, 'transcript.jsonl');
  writeFileSync(transcript, '');
  HOOKS['session-start'](ctx, { session_id: sessionId, source: 'startup', transcript_path: transcript }, env);
  let n = 0;

  const s = {
    home, ctx, db: ctx.db, env, sessionId, launchId, calls, transcript, slept: [],
    now: () => t,
    /** The tutor process ends and another one takes over, in the same session. */
    restart() { tutor = newTutor(); },
    advance(ms) { t += ms; },
    /** The learner types a message (H2). */
    say(text) {
      appendFileSync(transcript, JSON.stringify({ type: 'user', message: { role: 'user', content: text }, uuid: uuid(), timestamp: new Date(t).toISOString() }) + '\n');
      return HOOKS['user-prompt-submit'](ctx, { session_id: s.sessionId, prompt: text, transcript_path: transcript }, env);
    },
    /** The assistant says something (transcript), then the Stop hook audits the turn. */
    assistant(text) {
      appendFileSync(transcript, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, uuid: uuid(), timestamp: new Date(t).toISOString() }) + '\n');
      return HOOKS.stop(ctx, { session_id: s.sessionId, transcript_path: transcript, last_assistant_message: text, stop_hook_active: false }, env);
    },
    /** A tutor tool call, attested by the PreToolUse hook unless attest=false. */
    async call(name, args = {}, { attest = true } = {}) {
      let input = args;
      if (attest) {
        const r = HOOKS['pre-tool-use:tutor-attest'](ctx, { session_id: s.sessionId, tool_use_id: 'toolu_' + (++n), tool_name: 'mcp__tutor__' + name, tool_input: args }, env);
        input = r.hookSpecificOutput.updatedInput;
        s.lastDecision = r.hookSpecificOutput.permissionDecision;
        s.lastBox = r.hookSpecificOutput.permissionDecisionReason;
        if (s.lastDecision === 'deny') return { ok: false, code: s.events('guard_denied').at(-1).payload.guard, reason: s.lastBox };
      }
      t += 1000;
      return tutor.onCall(name, input);
    },
    /** Write the learner's solution file for the open episode. */
    write(episodeId, code) { writeFileSync(path.join(episodeDir(home, episodeId), 'solution.py'), code); },
    ep(id) { return ctx.db.prepare('SELECT * FROM episodes WHERE episode_id = ?').get(id); },
    level(node) { return ctx.db.prepare('SELECT level FROM v_node_level WHERE kc_id = ?').get(node)?.level || 'unseen'; },
    events(type) { return ctx.db.prepare('SELECT * FROM events WHERE type = ? ORDER BY event_id').all(type).map((r) => ({ ...r, payload: JSON.parse(r.payload) })); },
    /** Plan, then start the first item whose plan entry matches `pred`. */
    async startPlanned(pred = () => true) {
      const plan = await s.call('session_plan', {});
      const items = ctx.db.prepare('SELECT * FROM plan_items WHERE session_id = ? AND superseded = 0 AND started_episode_id IS NULL ORDER BY position').all(s.sessionId);
      const entry = items.find(pred);
      if (!entry) return { plan, started: null };
      return { plan, entry, started: await s.call('start_episode', { item: entry.planned_item_id }) };
    },
    /** End this session and start a new one under a new launch (as `learnctl study` would). */
    newSession() {
      HOOKS['session-end'] && appendEvent(ctx.db, ctx, { type: 'session_ended', actor: 'hook', source: SRC.hook('SessionEnd'), capture: 'observed', session_id: s.sessionId, attested: 1, payload: { reason: 'test' } });
      ctx.db.prepare('UPDATE launches SET closed_ms = ? WHERE launch_id = ?').run(t, s.launchId);
      s.launchId = uuid();
      s.sessionId = 'sess-' + uuid().slice(0, 8);
      ctx.db.prepare(`INSERT INTO launches (launch_id, created_ms, agent, model_id, plugin_version, skill_tree_hash, plugin_root, expires_ms, simulation, session_id)
                      VALUES (?, ?, 'claude-code', 'test', '0.1.0', 'x', ?, ?, ?, NULL)`).run(s.launchId, t, PLUGIN_ROOT, t + 365 * DAY, ctx.simulation ? 1 : 0);
      s.env = { ...s.env, LEARN_LAUNCH_ID: s.launchId };
      env.LEARN_LAUNCH_ID = s.launchId;
      ctx.launch = ctx.db.prepare('SELECT * FROM launches WHERE launch_id = ?').get(s.launchId);
      HOOKS['session-start'](ctx, { session_id: s.sessionId, source: 'startup', transcript_path: transcript }, env);
      ctx.launch = ctx.db.prepare('SELECT * FROM launches WHERE launch_id = ?').get(s.launchId);
    },
    cleanup() { ctx.close(); rmSync(home, { recursive: true, force: true }); },
  };
  return s;
}

export const HASH_TWO_SUM = `class Solution:
    def solve(self, nums, target):
        seen = {}
        for i, x in enumerate(nums):
            if target - x in seen:
                return [seen[target - x], i]
            seen[x] = i
        return []
`;

export const BRUTE_TWO_SUM = `class Solution:
    def solve(self, nums, target):
        n = len(nums)
        for i in range(n):
            for j in range(i + 1, n):
                if nums[i] + nums[j] == target:
                    return [i, j]
        return []
`;

export const WINDOW_LONGEST = `class Solution:
    def solve(self, s):
        last = {}
        best = 0
        left = 0
        for right, ch in enumerate(s):
            if ch in last and last[ch] >= left:
                left = last[ch] + 1
            last[ch] = right
            best = max(best, right - left + 1)
        return best
`;

/** A correct solution per hashing diagnostic item, so attribution has something real to read. */
export const HASHING_SOLUTIONS = {
  get 'two-sum'() { return HASH_TWO_SUM; },
  'contains-duplicate': `class Solution:
    def solve(self, nums):
        seen = set()
        for x in nums:
            if x in seen:
                return True
            seen.add(x)
        return False
`,
  'missing-number': `class Solution:
    def solve(self, nums):
        seen = set(nums)
        for x in range(len(nums) + 1):
            if x not in seen:
                return x
        return -1
`,
  'single-number': `from collections import Counter
class Solution:
    def solve(self, nums):
        counts = Counter(nums)
        for x, c in counts.items():
            if c == 1:
                return x
        return None
`,
  'valid-anagram': `from collections import Counter
class Solution:
    def solve(self, s, t):
        return Counter(s) == Counter(t)
`,
  'first-unique-character-in-a-string': `from collections import Counter
class Solution:
    def solve(self, s):
        counts = Counter(s)
        for i, c in enumerate(s):
            if counts[c] == 1:
                return i
        return -1
`,
  'pairs-of-songs-with-total-durations-divisible-by-60': `class Solution:
    def solve(self, time):
        seen = {}
        pairs = 0
        for t in time:
            r = t % 60
            pairs += seen.get((60 - r) % 60, 0)
            seen[r] = seen.get(r, 0) + 1
        return pairs
`,
};

export const BRUTE_LONGEST = `class Solution:
    def solve(self, s):
        best = 0
        for i in range(len(s)):
            seen = set()
            for j in range(i, len(s)):
                if s[j] in seen:
                    break
                seen.add(s[j])
                best = max(best, j - i + 1)
        return best
`;
