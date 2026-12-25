// A fake Claude Code engine for the learn guard module: records its hooks, and runs leetcode-learn's real
// dist/hook.js for $.process.run (simulation only, temp learner home, no keychain).
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { register } from '../../hooks/learn-guard.js';


export function fakeEngine() {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-guard-'));
  const data = path.join(dir, 'plugins', 'data', 'leetcode-learn-leetcode-learn');
  const project = path.join(dir, 'project');
  mkdirSync(project, { recursive: true });
  // The host process's own environment: no plugin options in it, so they can only come from the module.
  const hostEnv = {
    PATH: process.env.PATH, HOME: path.join(dir, 'user-home'), USERPROFILE: path.join(dir, 'user-home'), LEARNCTL_NO_KEYCHAIN: '1', LEARNCTL_CLAUDE_JSON: path.join(dir, 'claude.json'),
    LEARNCTL_NOTIFY_DRY: '1', LEARN_JUDGE_CLAUDE: path.join(dir, 'no-claude'),
  };
  const hooks = {};
  const catches = {};
  const store = new Map();
  const runs = [];
  const toasts = [];
  const toastOptions = [];
  const logs = [];
  const submitted = [];
  const waits = [];
  let sid = 's1';
  const transcripts = {};
  const transcript = (s, lines = []) => {
    const f = path.join(dir, `${s}.jsonl`);
    writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + (lines.length ? '\n' : ''));
    transcripts[s] = f;
    return f;
  };
  const $ = {
    process: {
      hookEnv: async () => ({ CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: project, CLAUDE_CODE_SESSION_ID: sid }),
      run: async (argv, { env, stdin, timeoutMs }) => {
        runs.push({ argv, env, stdin: JSON.parse(stdin) });
        const r = spawnSync(argv[0] === 'node' ? process.execPath : argv[0], argv.slice(1), { input: stdin, env: { ...hostEnv, ...env }, encoding: 'utf8', timeout: timeoutMs + 60_000 });
        return { exitCode: r.status, stdout: r.stdout, stderr: r.stderr };
      },
    },
    store: { get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : undefined), set: async (k, v) => { store.set(k, JSON.stringify(v)); return { isSet: true }; } },
    session: { id: async () => sid, info: async () => ({ transcriptPath: transcripts[sid] }), waitUntil: (p) => { waits.push(p); } },
    ui: { toast: (t, options) => toasts.push(t) && toastOptions.push(options), log: (t) => logs.push(t) },
    prompt: { submit: async (a) => { submitted.push(a); } },
  };
  const on = (name, fn) => { hooks[name] = fn; return { catch: (h) => { catches[name] = h; } }; };
  register(on, { site: 'global', language: 'python3', premium: false, simulation: true, leetcode_session: 'SECRET-COOKIE' });
  /** Fire an event: returns the result and whether the hooks beneath ran. */
  const fire = async (name, e, beneath = {}) => {
    let ran = 0;
    const next = async (x) => { ran++; return typeof beneath === 'function' ? beneath(x) : beneath; };
    const result = await hooks[name]($, e, next);
    return { result, ran };
  };
  const base = (s, extra = {}) => ({ session_id: s, transcript_path: transcripts[s] ?? transcript(s), cwd: project, ...extra });
  return {
    dir, data: path.join(data, 'simulation'), project, hooks, catches, store, runs, toasts, toastOptions, logs, submitted, waits, fire, base, transcript,
    use(s) { sid = s; },
    cleanup: async () => { await Promise.allSettled(waits); rmSync(dir, { recursive: true, force: true }); },
  };
}

