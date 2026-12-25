// A learn session whose Claude Code went away without its SessionEnd hook, and the ones that must not be taken for it.
// Real processes stand in for claude: a hook gets their id as CLAUDE_PID.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { makeCtx } from '../../dist/lib/session.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { PLUGIN_ROOT } from '../../dist/lib/paths.js';

async function computer(run) {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-ended-'));
  const home = path.join(dir, 'home');
  const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, LEARN_HOME: home, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, LEARNCTL_NO_KEYCHAIN: '1', LEARNCTL_CLAUDE_JSON: path.join(dir, 'c.json'),
    LEARN_JUDGE_CLAUDE: path.join(dir, 'none'), CLAUDE_PLUGIN_OPTION_SIMULATION: 'true' };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const started = [];
  const node = (file, args, input, claude) => {
    const r = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'dist', file), ...args], { input, env: { ...env, ...(claude ? { CLAUDE_PID: String(claude.pid) } : {}) }, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const c = {
    home,
    async claude() { const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); started.push(p); await once(p, 'spawn'); return p; },
    async kill(p) { if (p.exitCode === null && p.signalCode === null) { p.kill('SIGKILL'); await once(p, 'exit'); } },
    hook: (event, input, claude) => { const out = node('hook.js', [event], JSON.stringify(input), claude); return out ? JSON.parse(out) : null; },
    /** Type the learn command in this session of this claude. */
    learn: (sid, claude, more = {}) => { const r = c.hook('user-prompt-submit', { session_id: sid, prompt: '/leetcode-learn:learn', ...more }, claude); return { on: r.decision !== 'block', text: r.reason ?? r.systemMessage }; },
    learnctl: (args) => node('learnctl.js', args, ''),
    write(run) { const ctx = makeCtx({ home }); try { return run(ctx); } finally { ctx.close(); } },
    open(sid) {
      c.write((ctx) => appendEvent(ctx.db, ctx, { type: 'episode_started', actor: 'harness', source: SRC.tutor, capture: 'computed', session_id: sid, episode_id: 'ep-' + sid, item_slug: 'two-sum', attested: 1,
        payload: { mode: 'acquisition', format: 'solve', slug: 'two-sum', sanitized: false, labels_shown: true, time_box_s: 1200, lang: 'python3', simulation: true, launch_mode: 'in_session' } }));
    },
    q(sql, ...p) { const db = new DatabaseSync(path.join(home, 'state.db'), { readOnly: true }); try { return db.prepare(sql).all(...p); } finally { db.close(); } },
    phase: (sid) => c.q('SELECT phase FROM episodes WHERE episode_id = ?', 'ep-' + sid)[0].phase,
  };
  try { await run(c); } finally {
    for (const p of started) await c.kill(p);
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('killed with a problem open: the next session starts at once and the problem is closed', () => computer(async (c) => {
  const first = await c.claude();
  assert.ok(c.learn('s1', first).on);
  c.open('s1');
  const second = await c.claude();
  const busy = c.learn('s2', second);
  assert.equal(busy.on, false, 'the first session is alive');
  assert.match(busy.text, /another session.*claude --resume s1/);
  assert.equal(c.phase('s1'), 'PRESENTED');
  assert.equal(c.q("SELECT closed_ms FROM launches WHERE session_id = 's1'")[0].closed_ms, null);

  await c.kill(first);
  const now = c.learn('s2', second);
  assert.ok(now.on, now.text);
  assert.match(now.text, /[Cc]losed the problem that an earlier session left open/);
  assert.equal(c.phase('s1'), 'ABANDONED');
  assert.equal(c.q("SELECT COUNT(*) AS n FROM events WHERE type = 'session_ended' AND session_id = 's1'")[0].n, 1);
  assert.equal(c.q("SELECT outcome FROM episodes WHERE episode_id = 'ep-s1'")[0].outcome, 'abandoned', 'as at the end of a session: it comes back later');
  assert.equal(c.hook('session-start', { session_id: 's1', source: 'resume' }, await c.claude()), null, 'the old session, resumed later, is not in learn mode');
}));

test('resumed in a new process: the session is alive although its first process is gone', () => computer(async (c) => {
  const first = await c.claude();
  c.learn('s1', first);
  c.open('s1');
  await c.kill(first);
  const resumed = await c.claude();
  assert.ok(c.hook('session-start', { session_id: 's1', source: 'resume' }, resumed));
  assert.equal(c.learn('s2', await c.claude()).on, false);
  // Its SessionStart hook was cut off: the next message records the process.
  await c.kill(resumed);
  const again = await c.claude();
  c.hook('user-prompt-submit', { session_id: 's1', prompt: 'hello' }, again);
  assert.equal(c.learn('s2', await c.claude()).on, false);
  assert.equal(c.phase('s1'), 'PRESENTED');
  await c.kill(again);
  assert.ok(c.learn('s2', await c.claude()).on);
}));

test('the process id of a killed session is in use again', () => computer(async (c) => {
  const claude = await c.claude();
  c.learn('s1', claude);
  c.open('s1');
  c.write((ctx) => ctx.db.prepare("UPDATE launch_processes SET started = 'an earlier start'").run());
  assert.ok(c.learn('s2', await c.claude()).on);
  assert.equal(c.phase('s1'), 'ABANDONED');
}));

test('the same process in a new conversation, when the host cut the SessionEnd hook off', () => computer(async (c) => {
  const claude = await c.claude();
  c.learn('s1', claude);
  c.open('s1');
  assert.ok(c.learn('s2', claude).on);
  assert.equal(c.phase('s1'), 'ABANDONED');
}));

test('a session that cannot be judged is left alone: an older learner home, or no process id', () => computer(async (c) => {
  c.learn('s1', await c.claude());
  c.open('s1');
  c.write((ctx) => ctx.db.exec('DROP TABLE launch_processes'));
  assert.equal(c.learn('s2', await c.claude()).on, false);
  c.learnctl(['finalize', '--sweep']);
  assert.equal(c.phase('s1'), 'PRESENTED');
  // The older home learns the process with the session's next message, and from then on it can be judged.
  const claude = await c.claude();
  c.hook('user-prompt-submit', { session_id: 's1', prompt: 'hello' }, claude);
  await c.kill(claude);
  c.learnctl(['finalize', '--sweep']);
  assert.equal(c.phase('s1'), 'ABANDONED', 'the sweep closes it too');

  assert.ok(c.learn('s3', null).on);
  c.open('s3');
  assert.equal(c.learn('s2', await c.claude()).on, false);
  assert.equal(c.phase('s3'), 'PRESENTED');
}));

test('macOS: a session of 0.3.0 that was killed, and the computer has another name since', { skip: process.platform !== 'darwin' }, () => computer(async (c) => {
  const claude = await c.claude();
  const transcript_path = path.join(c.home, '..', 's1.jsonl');
  writeFileSync(transcript_path, '');
  assert.ok(c.learn('s1', claude, { transcript_path }).on);
  c.open('s1');
  c.write((ctx) => ctx.db.prepare("UPDATE launch_processes SET place = 'darwin Old-Name'").run());
  assert.equal(c.learn('s2', await c.claude()).on, false, 'the first session is alive');
  await c.kill(claude);
  assert.ok(c.learn('s2', await c.claude()).on);
  assert.equal(c.phase('s1'), 'ABANDONED');
}));
