// In-session learn mode end to end, as processes: hook.js reading hook JSON (as Claude Code runs it from the
// installed plugin: CLAUDE_PLUGIN_ROOT and CLAUDE_PLUGIN_DATA set, no LEARN_LAUNCH_ID), learnctl learn start|stop,
// and tutor.js serve started from the plugin's .mcp.json (no launch in its env). Simulation only; no keychain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { StdioClient } from '../../dist/lib/mcp.js';
import { PLUGIN_ROOT, MOCK_UPSTREAM } from '../../dist/lib/paths.js';
import { upstreamHash } from '../../dist/lib/integrity.js';
import { getRefresh } from '../../dist/lib/auth-refresh.js';
import { trialReport, renderReport } from '../../dist/lib/learnctl/report.js';

const HOOK = path.join(PLUGIN_ROOT, 'dist', 'hook.js');
const LEARNCTL = path.join(PLUGIN_ROOT, 'dist', 'learnctl.js');
const TUTOR = path.join(PLUGIN_ROOT, 'dist', 'tutor.js');

/** A machine with the plugin installed: a plugin data dir (the learner home) and a hermetic environment. */
function machine({ simulation = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-plug-'));
  const pluginData = path.join(dir, 'plugins', 'data', 'leetcode-learn-leetcode-learn');
  const data = simulation ? path.join(pluginData, 'simulation') : pluginData; // the learner home
  const project = path.join(dir, 'project');
  mkdirSync(project, { recursive: true });
  const env = {
    PATH: process.env.PATH, HOME: path.join(dir, 'user-home'), USERPROFILE: path.join(dir, 'user-home'), CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, CLAUDE_PLUGIN_DATA: pluginData,
    LEARNCTL_NO_KEYCHAIN: '1', LEARNCTL_CLAUDE_JSON: path.join(dir, 'claude.json'), LEARNCTL_NOTIFY_DRY: '1', LEARN_JUDGE_CLAUDE: path.join(dir, 'no-claude'),
    CLAUDE_PLUGIN_OPTION_SITE: 'global', CLAUDE_PLUGIN_OPTION_LANGUAGE: 'python3', CLAUDE_PLUGIN_OPTION_PREMIUM: 'false',
    CLAUDE_PLUGIN_OPTION_SIMULATION: simulation ? 'true' : 'false',
  };
  let n = 0;
  const m = {
    dir, data, project, env,
    transcript(sid, lines = []) {
      const f = path.join(dir, `${sid}.jsonl`);
      writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + (lines.length ? '\n' : ''));
      return f;
    },
    hook(args, input, extra = {}) {
      const r = spawnSync(process.execPath, [HOOK, ...args], { input: JSON.stringify({ cwd: project, ...input }), env: { ...env, ...extra }, encoding: 'utf8', timeout: 60_000 });
      return { status: r.status, out: r.stdout.trim(), json: r.stdout.trim() ? JSON.parse(r.stdout) : null, err: r.stderr };
    },
    prompt(sid, prompt, extra = {}, transcriptLines = []) {
      return m.hook(['user-prompt-submit'], { session_id: sid, prompt, transcript_path: m.transcript(sid, transcriptLines), permission_mode: 'bypassPermissions' }, extra);
    },
    tool(sid, tool_name, tool_input = {}, gate = 'gate') {
      return m.hook(['pre-tool-use', '--gate', gate], { session_id: sid, tool_name, tool_input, tool_use_id: `toolu_${++n}` });
    },
    q(sql, ...p) {
      const db = new DatabaseSync(path.join(data, 'state.db'), { readOnly: true });
      try { return db.prepare(sql).all(...p); } finally { db.close(); }
    },
    learnctl(args, extra = {}) {
      const r = spawnSync(process.execPath, [LEARNCTL, ...args], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 60_000 });
      return { code: r.status, out: r.stdout, err: r.stderr };
    },
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
  return m;
}

const decision = (r) => r.json?.hookSpecificOutput?.permissionDecision ?? null;

test('outside learn mode the installed plugin is inert and creates nothing', () => {
  const m = machine();
  try {
    assert.equal(m.hook(['session-start'], { session_id: 's0', source: 'startup' }).out, '');
    assert.equal(m.prompt('s0', 'write me a two-sum solution').out, '');
    for (const t of ['Bash', 'Write', 'mcp__leetcode__submit_solution']) assert.equal(m.tool('s0', t).out, '', t);
    assert.equal(m.tool('s0', 'mcp__leetcode__submit_solution', {}, 'upstream-direct').out, '', 'the user\'s own LeetCode server is theirs outside learn mode');
    assert.equal(m.hook(['stop'], { session_id: 's0' }).out, '');
    assert.equal(m.hook(['session-end'], { session_id: 's0' }).out, '');
    assert.equal(existsSync(m.data), false, 'no learner home until the learner starts learn mode');
  } finally { m.cleanup(); }
});

test('start: first run sets up the home, chooses the reviewed built-in core, binds a launch; the gate then denies', () => {
  const m = machine();
  try {
    const r = m.prompt('s1', '/leetcode-learn:learn');
    assert.equal(r.status, 0, r.err);
    const ctxText = r.json.hookSpecificOutput.additionalContext;
    assert.match(ctxText, /learn mode is ON/);
    assert.match(ctxText, /tutor-session skill/);
    assert.match(ctxText, /session_plan\(\)/);
    assert.ok(ctxText.includes(path.join(m.data, 'workspace')), 'the context names the workspace');
    assert.match(r.json.systemMessage, /learn mode on/);
    assert.match(r.json.systemMessage, /loaded the built-in problem set/, 'the learner is told the built-in core was loaded');
    assert.doesNotMatch(r.json.systemMessage, /provisional|person/, 'no person-review label');
    assert.match(ctxText, /Setup: chose the built-in core .*checked by models and automated tests/, 'Claude gets the full setup note');
    assert.match(r.json.systemMessage, /Created the simulation's learning data in .*Details: .*setup-log\.md/, 'the learner is told what was created, where, and where the details are');
    assert.ok(existsSync(path.join(m.data, 'setup-log.md')), 'the details file exists');
    assert.match(r.json.systemMessage, /capture protection is not active/, 'run as a plain command hook (no guard module), the learner is told other hooks still run');
    assert.match(ctxText, /capture protection is not active/);
    assert.equal(r.json._leetcodeLearn, undefined, 'the machine field is the guard\'s only');

    const l = m.q('SELECT * FROM launches')[0];
    assert.equal(l.mode, 'in_session');
    assert.equal(l.session_id, 's1', 'bound at once');
    assert.equal(l.simulation, 1);
    assert.equal(realpathSync(l.plugin_root), realpathSync(PLUGIN_ROOT));
    assert.equal(l.closed_ms, null);
    const core = JSON.parse(m.q("SELECT value FROM settings WHERE key = 'core'")[0].value);
    assert.deepEqual(Object.keys(core).sort(), ['id', 'sha256'], 'core use records only which core');
    assert.equal(core.id, 'arrays-strings');
    assert.ok(!existsSync(path.join(m.data, 'catalog-audit.json')), 'no audit overlay');
    assert.deepEqual(JSON.parse(m.q('SELECT reviewed_cores FROM catalog_versions')[0].reviewed_cores), ['arrays-strings'], 'install marked the reviewed core');
    const ss = m.q(`SELECT payload FROM events WHERE type = 'session_started' AND session_id = 's1'`).map((x) => JSON.parse(x.payload));
    assert.equal(ss.length, 1);
    assert.equal(ss[0].enforcement, 'hooks');
    assert.equal(ss[0].mode, 'in_session');
    assert.equal(ss[0].launch_id, l.launch_id);

    // the gate, in this session only
    for (const t of ['Bash', 'Write', 'Edit', 'Agent', 'WebFetch', 'mcp__leetcode__get_daily_challenge', 'mcp__github__create_issue']) {
      const d = m.tool('s1', t, { command: 'echo hi', file_path: path.join(m.project, 'x.py') });
      assert.equal(decision(d), 'deny', t);
      assert.match(d.json.hookSpecificOutput.permissionDecisionReason, /\/leetcode-learn:learn stop/);
    }
    assert.equal(decision(m.tool('s1', 'Read', { file_path: path.join(m.data, 'state.db') })), 'deny');
    assert.equal(decision(m.tool('s1', 'Grep', { pattern: 'x' }, 'gate')), 'deny', 'the project folder is outside the read scope until the learner names it');
    assert.equal(decision(m.tool('s1', 'Skill', { skill: 'other-plugin:helper' })), 'deny', 'other plugins\' skills do not load in learn mode');
    assert.equal(m.tool('s1', 'Read', { file_path: path.join(m.data, 'workspace', 'ep_x', 'solution.py') }).out, '');
    mkdirSync(path.join(m.data, 'workspace', 'ep_y'));
    writeFileSync(path.join(m.data, 'workspace', 'ep_y', 'solution.py'), 'x');
    assert.equal(decision(m.tool('s1', 'Read', { file_path: path.join(m.data, 'workspace', 'ep_y', 'solution.py') })), 'allow', 'Claude Code does not ask the learner about their own file');
    assert.equal(m.tool('s-other', 'Read', { file_path: path.join(m.data, 'workspace', 'ep_y', 'solution.py') }).out, '', 'outside learn mode the plugin says nothing');
    assert.equal(m.tool('s1', 'ToolSearch', { query: 'select:WebFetch' }).out, '');
    assert.equal(m.tool('s1', 'Skill', { skill: 'leetcode-learn:tutor-session' }).out, '');
    assert.equal(m.tool('s1', 'mcp__plugin_leetcode-learn_tutor__session_plan').out, '');
    assert.equal(decision(m.tool('s1', 'mcp__leetcode__submit_solution', {}, 'upstream-direct')), 'deny', 'H3a denies direct upstream tools in learn mode');
    const denied = m.q(`SELECT payload FROM events WHERE type = 'guard_denied'`).map((x) => JSON.parse(x.payload));
    assert.ok(denied.some((p) => p.guard === 'learn_mode_tool' && p.tool === 'Bash'));
    assert.ok(denied.some((p) => p.guard === 'learn_mode_read'));
    // another session on the same machine is untouched
    assert.equal(m.tool('s-other', 'Bash', { command: 'ls' }).out, '');
    assert.equal(m.prompt('s-other', 'hello').out, '');

    // tutor calls are attested with the launch
    const at = m.tool('s1', 'mcp__plugin_leetcode-learn_tutor__submit', { episode_id: 'e' }, 'tutor-attest').json.hookSpecificOutput;
    assert.equal(at.permissionDecision, 'ask', 'submit keeps the learner confirmation');
    assert.equal(m.q('SELECT launch_id FROM hook_attestations WHERE nonce = ?', at.updatedInput._attest.nonce)[0].launch_id, l.launch_id);

    // learner turns are captured as in a learnctl session
    const p = m.prompt('s1', 'I would like a hint please', {}, [{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } }]);
    assert.match(p.json.hookSpecificOutput.additionalContext, /Open episode/);
    assert.equal(m.q(`SELECT COUNT(*) AS n FROM events WHERE type = 'learner_message' AND session_id = 's1'`)[0].n, 1);
    assert.equal(m.q(`SELECT COUNT(*) AS n FROM events WHERE type = 'hint_requested' AND session_id = 's1'`)[0].n, 0, 'the tutor reads the request; the hook writes no hint token');

    // typing the command again in the same session: already on, nothing new
    const again = m.prompt('s1', '/leetcode-learn:learn', {}, [{ type: 'assistant', message: { role: 'assistant', content: [] } }]);
    assert.match(again.json.systemMessage, /already/);
    assert.equal(m.q('SELECT COUNT(*) AS n FROM launches')[0].n, 1);

    // resume / compact: SessionStart re-injects the state for the bound session; nothing for other sessions
    const rs = m.hook(['session-start'], { session_id: 's1', source: 'compact' });
    assert.match(rs.json.hookSpecificOutput.additionalContext, /learn mode|hooks/i);
    assert.match(rs.json.hookSpecificOutput.additionalContext, /Context was compacted/);
    assert.equal(m.hook(['session-start'], { session_id: 's2', source: 'startup' }).out, '');

    // stop: the launch closes, session_ended is recorded, the gate lifts
    const st = m.prompt('s1', '/leetcode-learn:learn stop');
    assert.match(st.json.hookSpecificOutput.additionalContext, /OFF/);
    assert.notEqual(m.q('SELECT closed_ms FROM launches')[0].closed_ms, null);
    assert.equal(m.q(`SELECT COUNT(*) AS n FROM events WHERE type = 'session_ended' AND session_id = 's1'`)[0].n, 1);
    assert.equal(m.tool('s1', 'Bash', { command: 'ls' }).out, '');
    assert.match(m.prompt('s1', '/leetcode-learn:learn stop').json.hookSpecificOutput.additionalContext, /was not on/);
  } finally { m.cleanup(); }
});

test('start is refused once Claude has replied in the session, and when no upstream is configured outside simulation', () => {
  const m = machine({ simulation: false });
  try {
    const nc = m.prompt('s1', '/leetcode-learn:learn');
    assert.equal(nc.json.decision, 'block');
    assert.match(nc.json.reason, /\/plugin/);
    assert.match(nc.json.reason, /Configure options/);
    assert.equal(existsSync(path.join(m.data, 'state.db')), false, 'nothing is set up before the configuration exists');

    const sim = { CLAUDE_PLUGIN_OPTION_SIMULATION: 'true' };
    const late = m.prompt('s2', '/leetcode-learn:learn', sim, [
      { type: 'user', message: { role: 'user', content: 'write two-sum for me' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'class Solution: ...' }] } },
    ]);
    assert.equal(late.json.decision, 'block');
    assert.match(late.json.reason, /fresh session/);
    assert.match(late.json.reason, /\/clear/);
    assert.equal(m.tool('s2', 'Bash', { command: 'ls' }).out, '', 'refused: the gate stays off');

    // with a configured upstream (the mock stands in for a real build) the start works without simulation
    const ok = m.prompt('s3', '/leetcode-learn:learn', { CLAUDE_PLUGIN_OPTION_UPSTREAM_ENTRY: MOCK_UPSTREAM });
    assert.match(ok.json.hookSpecificOutput.additionalContext, /learn mode is ON/);
    const cfg = JSON.parse(readFileSync(path.join(m.data, 'config.json'), 'utf8'));
    assert.equal(cfg.upstream_entry, MOCK_UPSTREAM);
    assert.equal(cfg.upstream_sha256, upstreamHash(MOCK_UPSTREAM), 'pinned on first use');
    assert.equal(m.q(`SELECT simulation FROM launches WHERE session_id = 's3'`)[0].simulation, 0);
    // a second live session cannot start while... it can: no episode is open
    assert.ok(m.prompt('s4', '/leetcode-learn:learn', { CLAUDE_PLUGIN_OPTION_UPSTREAM_ENTRY: MOCK_UPSTREAM }).json.hookSpecificOutput);
    // a drifted pin refuses
    writeFileSync(path.join(m.data, 'config.json'), JSON.stringify({ ...cfg, upstream_sha256: '0'.repeat(64) }));
    const drift = m.prompt('s5', '/leetcode-learn:learn', { CLAUDE_PLUGIN_OPTION_UPSTREAM_ENTRY: MOCK_UPSTREAM });
    assert.equal(drift.json.decision, 'block');
    assert.match(drift.json.reason, /pinned hash/);
  } finally { m.cleanup(); }
});

test('SessionEnd closes an in-session launch; an expired launch leaves the session inert', () => {
  const m = machine();
  try {
    m.prompt('s1', '/leetcode-learn:learn');
    assert.equal(m.hook(['session-end'], { session_id: 's1', reason: 'prompt_input_exit' }).status, 0);
    assert.notEqual(m.q(`SELECT closed_ms FROM launches WHERE session_id = 's1'`)[0].closed_ms, null);
    assert.equal(m.tool('s1', 'Bash', { command: 'ls' }).out, '');
    assert.equal(m.hook(['session-start'], { session_id: 's1', source: 'resume' }).out, '', 'a closed launch is not resumed');

    m.prompt('s2', '/leetcode-learn:learn');
    assert.equal(decision(m.tool('s2', 'Bash', { command: 'ls' })), 'deny');
    const db = new DatabaseSync(path.join(m.data, 'state.db'));
    db.prepare(`UPDATE launches SET expires_ms = 1 WHERE session_id = 's2'`).run();
    db.close();
    assert.equal(m.tool('s2', 'Bash', { command: 'ls' }).out, '');
  } finally { m.cleanup(); }
});

test('the isolated launch ignores the in-session hooks (gate, in-session judge)', () => {
  const m = machine();
  try {
    m.prompt('s1', '/leetcode-learn:learn');
    const iso = { LEARN_LAUNCH_ID: 'some-launch', LEARN_HOME: m.data };
    assert.equal(m.hook(['pre-tool-use', '--gate', 'gate'], { session_id: 's1', tool_name: 'Bash', tool_input: {} }, iso).out, '');
    assert.equal(m.hook(['stop', '--audit', 'judge-in-session'], { session_id: 's1' }, iso).out, '');
  } finally { m.cleanup(); }
});

/** A tutor started as the plugin's .mcp.json starts it: no LEARN_LAUNCH_ID, the plugin options in env. */
function pluginTutor(m, extra = {}) {
  return new StdioClient(process.execPath, [TUTOR, 'serve'], {
    env: { PATH: m.env.PATH, HOME: m.env.HOME, USERPROFILE: m.env.HOME, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, CLAUDE_PLUGIN_DATA: m.env.CLAUDE_PLUGIN_DATA, LEARNCTL_NO_KEYCHAIN: '1',
      TUTOR_LEETCODE_SESSION: '', LEETCODE_SITE: 'global', LEARNER_LANG: 'python3',
      LEETCODE_PREMIUM: 'false', TUTOR_SIMULATION: 'true', ...extra },
  });
}
const body = (res) => JSON.parse(res.content[0].text);

test('the plugin tutor: inert without a learner home; refuses calls without a valid attestation; serves the bound launch', async () => {
  const m = machine();
  let c = pluginTutor(m);
  try {
    await c.start({ timeoutMs: 15000 });
    assert.equal((await c.listTools({ timeoutMs: 15000 })).length, 10);
    assert.equal(body(await c.callTool('session_plan', {}, { timeoutMs: 15000 })).code, 'no_launch');
    assert.equal(existsSync(m.data), false, 'loading the plugin creates no learner home');
    await c.close();

    m.prompt('s1', '/leetcode-learn:learn');
    c = pluginTutor(m);
    await c.start({ timeoutMs: 15000 });
    // no attestation, a forged one, one for another session: all refused
    assert.equal(body(await c.callTool('session_plan', {}, { timeoutMs: 15000 })).code, 'no_launch');
    const forged = body(await c.callTool('session_plan', { _attest: { session_id: 's1', tool_use_id: 'toolu_x', nonce: 'f'.repeat(32) } }, { timeoutMs: 15000 }));
    assert.equal(forged.code, 'no_launch');
    const other = m.tool('s-other', 'mcp__plugin_leetcode-learn_tutor__session_plan', {}, 'tutor-attest');
    assert.equal(other.out, '', 'no attestation outside learn mode');

    // the hook's attestation: served
    const att = (args = {}, name = 'session_plan') => m.tool('s1', `mcp__plugin_leetcode-learn_tutor__${name}`, args, 'tutor-attest').json.hookSpecificOutput.updatedInput;
    const plan = body(await c.callTool('session_plan', att(), { timeoutMs: 30000 }));
    assert.equal(plan.ok, true, JSON.stringify(plan).slice(0, 300));
    // a replayed nonce is refused
    const once = att();
    assert.equal(body(await c.callTool('session_plan', once, { timeoutMs: 30000 })).ok, true);
    assert.equal(body(await c.callTool('session_plan', once, { timeoutMs: 30000 })).code, 'no_launch');
    // the confirmation box stayed open for a while: the attestation is older, the answer still counts
    const late = att();
    const older = new DatabaseSync(path.join(m.data, 'state.db'));
    older.prepare('UPDATE hook_attestations SET created_ms = created_ms - 3600000 WHERE nonce = ?').run(late._attest.nonce);
    older.close();
    assert.equal(body(await c.callTool('session_plan', late, { timeoutMs: 30000 })).ok, true, 'an hour later');

    // start an episode: it is tagged in_session
    // a learner-chosen problem the mock judge knows (the learner names it, as the hook records)
    m.prompt('s1', 'I want to study two-sum today', {}, [{ type: 'assistant', message: { role: 'assistant', content: [] } }]);
    const started = body(await c.callTool('start_episode', att({ item: 'two-sum' }, 'start_episode'), { timeoutMs: 30000 }));
    assert.equal(started.ok, true, JSON.stringify(started).slice(0, 300));
    const ep = m.q('SELECT * FROM episodes WHERE episode_id = ?', started.episode_id)[0];
    assert.equal(ep.launch_mode, 'in_session');
    assert.equal(ep.session_id, 's1');
    const evp = JSON.parse(m.q(`SELECT payload FROM events WHERE type = 'episode_started' AND episode_id = ?`, started.episode_id)[0].payload);
    assert.equal(evp.launch_mode, 'in_session');
    assert.ok(evp.workspace_path.startsWith(path.join(m.data, 'workspace')));

    // another session cannot start learn mode while this episode is open
    const busy = m.prompt('s2', '/leetcode-learn:learn');
    assert.equal(busy.json.decision, 'block');
    assert.match(busy.json.reason, /another session/);

    // the report keeps in-session evidence apart
    const db = new DatabaseSync(path.join(m.data, 'state.db'), { readOnly: true });
    try {
      const rep = trialReport(db, { includeSimulation: true });
      assert.equal(rep.episodes.by_launch_mode.in_session, 1);
      assert.equal(rep.episodes.in_session.episodes, 1);
      assert.match(renderReport(rep), /hook-enforced/);
    } finally { db.close(); }

    // stop: the open episode is finalized, and the tutor refuses the closed launch
    const st = m.prompt('s1', '/leetcode-learn:learn stop');
    assert.match(st.json.systemMessage, /1 open episode/);
    assert.equal(m.q('SELECT phase FROM episodes WHERE episode_id = ?', started.episode_id)[0].phase, 'ABANDONED');
    assert.equal(m.tool('s1', 'mcp__plugin_leetcode-learn_tutor__session_plan', {}, 'tutor-attest').out, '');
    const forgedAfter = body(await c.callTool('session_plan', { _attest: once._attest }, { timeoutMs: 15000 }));
    assert.equal(forgedAfter.code, 'no_launch');
  } finally {
    await c.close();
    m.cleanup();
  }
});

test('the plugin tutor serves a launch as what it is, whatever the simulation option says in its own process', async () => {
  const m = machine();
  const c = pluginTutor(m, { TUTOR_SIMULATION: 'false' });
  try {
    m.prompt('s1', '/leetcode-learn:learn');
    await c.start({ timeoutMs: 15000 });
    const att = m.tool('s1', 'mcp__plugin_leetcode-learn_tutor__session_plan', {}, 'tutor-attest').json.hookSpecificOutput.updatedInput;
    const r = body(await c.callTool('session_plan', att, { timeoutMs: 30000 }));
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    assert.equal(existsSync(path.join(m.env.CLAUDE_PLUGIN_DATA, 'state.db')), false, 'the real home stays untouched');
  } finally {
    await c.close();
    m.cleanup();
  }
});

test('learnctl learn start|stop from a terminal, and --help', () => {
  const m = machine();
  try {
    const env = { LEARN_HOME: path.join(m.dir, 'home') };
    const usage = m.learnctl(['learn', 'start'], env);
    assert.equal(usage.code, 2);
    const j = m.learnctl(['learn', 'start', '--session', 't1', '--simulation', '--json'], env);
    assert.equal(j.code, 0, j.err);
    const r = JSON.parse(j.out.trim());
    assert.equal(r.ok, true);
    assert.equal(r.first_run, true);
    assert.equal(r.home, path.resolve(env.LEARN_HOME), 'LEARN_HOME wins over CLAUDE_PLUGIN_DATA');
    assert.equal(existsSync(m.data), false);
    const stop = m.learnctl(['learn', 'stop', '--session', 't1'], env);
    assert.equal(stop.code, 0);
    assert.match(stop.out, /learn mode stopped/);
    assert.equal(m.learnctl(['learn', 'start', '--help']).code, 0);
  } finally { m.cleanup(); }
});

test('the plugin tutor outside simulation runs the upstream pinned in config.json, with the cookie option only in its env', async () => {
  const m = machine({ simulation: false });
  const log = path.join(m.dir, 'mock.log');
  const c = pluginTutor(m, { TUTOR_SIMULATION: 'false', TUTOR_LEETCODE_SESSION: 'fake-test-cookie', MOCK_LOG: log });
  try {
    const st = m.prompt('s1', '/leetcode-learn:learn', { CLAUDE_PLUGIN_OPTION_UPSTREAM_ENTRY: MOCK_UPSTREAM });
    assert.match(st.json.hookSpecificOutput.additionalContext, /learn mode is ON/);
    assert.ok(!JSON.stringify(st.json).includes('fake-test-cookie'));
    await c.start({ timeoutMs: 15000 });
    const att = m.tool('s1', 'mcp__plugin_leetcode-learn_tutor__session_plan', {}, 'tutor-attest').json.hookSpecificOutput.updatedInput;
    const r = body(await c.callTool('session_plan', att, { timeoutMs: 30000 }));
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    assert.ok(!JSON.stringify(r).includes('fake-test-cookie'));
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.find((x) => x.event === 'start').has_session, true, 'the cookie reached the upstream child');
    assert.ok(!readFileSync(log, 'utf8').includes('fake-test-cookie'));
    for (const f of ['config.json', 'state.db']) assert.ok(!readFileSync(path.join(m.data, f)).includes('fake-test-cookie'), `${f} never holds the cookie`);
  } finally {
    await c.close();
    m.cleanup();
  }
});

test('without a credential store, a cookie entered in the plugin option is checked once when the tutor restarts', { timeout: 60_000 }, async () => {
  const m = machine({ simulation: false });
  const upstream = { CLAUDE_PLUGIN_OPTION_UPSTREAM_ENTRY: MOCK_UPSTREAM };
  const tutor = (cookie) => pluginTutor(m, { TUTOR_SIMULATION: 'false', TUTOR_LEETCODE_SESSION: cookie, MOCK_COOKIE_PREFIX: 'fixture-valid-' });
  const run = () => m.tool('s1', 'mcp__plugin_leetcode-learn_tutor__run', {}, 'tutor-attest').json;
  let c = tutor('');
  try {
    m.prompt('s1', '/leetcode-learn:learn', upstream);
    await c.start({ timeoutMs: 15000 });
    const plan = body(await c.callTool('session_plan', m.tool('s1', 'mcp__plugin_leetcode-learn_tutor__session_plan', {}, 'tutor-attest').json.hookSpecificOutput.updatedInput, { timeoutMs: 30000 }));
    assert.equal(plan.reauth.state, 'waiting_for_user');
    assert.match(run().systemMessage, /put the cookie in the plugin's LeetCode session cookie option, and reload the plugin/);

    // No tutor call between the reload and the next Run: the blocked Run never reaches the tutor.
    for (const [cookie, expected] of [['fixture-old', 'rejected'], ['fixture-valid-1', 'verified']]) {
      await c.close();
      c = tutor(cookie);
      await c.start({ timeoutMs: 15000 });
      for (let i = 0; i < 100 && getRefresh(m.data, plan.reauth.request_id).state !== expected; i++) await delay(100);
      assert.equal(getRefresh(m.data, plan.reauth.request_id).state, expected);
      if (expected === 'rejected') assert.match(run().systemMessage, /did not accept the saved sign-in/);
      else assert.equal(run().hookSpecificOutput.permissionDecision, 'allow');
    }
  } finally {
    await c.close();
    m.cleanup();
  }
});
