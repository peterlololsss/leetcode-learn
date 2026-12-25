// A simulation keeps its own learner home. Everything here runs as Claude Code runs the installed plugin: hook.js, the
// tutor and learnctl as processes, with CLAUDE_PLUGIN_DATA and the plugin's options in the environment. The mock judge
// stands in for LeetCode in the "real" sessions too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { StdioClient } from '../../dist/lib/mcp.js';
import { PLUGIN_ROOT, MOCK_UPSTREAM, learnHome, learnHomes } from '../../dist/lib/paths.js';
import { gateDecision, learnerNamedPaths } from '../../dist/lib/inSession.js';
import { learnerSettings } from '../../dist/lib/learnctl/launch.js';

const file = (...p) => path.join(PLUGIN_ROOT, 'dist', ...p);

/** One computer with the plugin installed in a folder whose name has a space and other letters. */
function machine() {
  const dir = mkdtempSync(path.join(tmpdir(), 'll 模拟-'));
  const real = path.join(dir, 'données 学习', 'leetcode-learn');
  const sim = path.join(real, 'simulation');
  const project = path.join(dir, 'project');
  mkdirSync(project, { recursive: true });
  const base = {
    PATH: process.env.PATH, HOME: path.join(dir, 'user-home'), USERPROFILE: path.join(dir, 'user-home'), CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, CLAUDE_PLUGIN_DATA: real,
    LEARNCTL_NO_KEYCHAIN: '1', LEARNCTL_CLAUDE_JSON: path.join(dir, 'claude.json'), LEARNCTL_NOTIFY_DRY: '1', LEARN_JUDGE_CLAUDE: path.join(dir, 'no-claude'),
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  };
  /** What a process gets while the simulation option is on or off. */
  const env = (on, extra = {}) => ({ ...base, CLAUDE_PLUGIN_OPTION_SITE: 'global', CLAUDE_PLUGIN_OPTION_LANGUAGE: 'python3', CLAUDE_PLUGIN_OPTION_PREMIUM: 'false',
    CLAUDE_PLUGIN_OPTION_UPSTREAM_ENTRY: MOCK_UPSTREAM, CLAUDE_PLUGIN_OPTION_SIMULATION: String(on), ...extra });
  let n = 0;
  const run = (js, args, input, e) => spawnSync(process.execPath, [file(js), ...args], { input, env: e, encoding: 'utf8', timeout: 60_000 });
  const m = {
    dir, real, sim, project, base,
    hook(on, args, input, extra) {
      const r = run('hook.js', args, JSON.stringify({ cwd: project, ...input }), env(on, extra));
      return r.stdout.trim() ? JSON.parse(r.stdout) : null;
    },
    prompt: (on, sid, prompt, extra) => m.hook(on, ['user-prompt-submit'], { session_id: sid, prompt }, extra),
    tool: (on, sid, tool_name, tool_input = {}, gate = 'gate') => m.hook(on, ['pre-tool-use', '--gate', gate], { session_id: sid, tool_name, tool_input, tool_use_id: `toolu_${++n}` }),
    learnctl(on, args, extra) {
      const r = run('learnctl.js', args, '', on === null ? { ...base, ...extra } : env(on, extra));
      return { code: r.status, out: r.stdout, err: r.stderr };
    },
    q(home, sql, ...p) {
      const db = new DatabaseSync(path.join(home, 'state.db'), { readOnly: true });
      try { return db.prepare(sql).all(...p); } finally { db.close(); }
    },
    async tutor(on, fn) {
      const c = new StdioClient(process.execPath, [file('tutor.js'), 'serve'], { env: { ...base, TUTOR_LEETCODE_SESSION: '', LEETCODE_SITE: 'global', LEARNER_LANG: 'python3',
        LEETCODE_PREMIUM: 'false', TUTOR_SIMULATION: String(on) } });
      await c.start({ timeoutMs: 15_000 });
      const call = async (hooksOn, sid, name, args = {}) => {
        const o = m.tool(hooksOn, sid, `mcp__plugin_leetcode-learn_tutor__${name}`, args, 'tutor-attest');
        return JSON.parse((await c.callTool(name, o?.hookSpecificOutput.updatedInput ?? args, { timeoutMs: 30_000 })).content[0].text);
      };
      try { return await fn(call); } finally { await c.close(); }
    },
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
  return m;
}
const decision = (r) => r?.hookSpecificOutput?.permissionDecision ?? null;
const isOn = (r) => /learn mode is ON/.test(r?.hookSpecificOutput?.additionalContext ?? '');

test('which home: an explicit one as it is, else the default one, and a folder of its own inside it for a simulation', () => {
  const data = path.resolve('/p/data');
  assert.equal(learnHome({ CLAUDE_PLUGIN_DATA: data, CLAUDE_PLUGIN_OPTION_SIMULATION: 'true' }), path.join(data, 'simulation'));
  assert.equal(learnHome({ CLAUDE_PLUGIN_DATA: data, TUTOR_SIMULATION: 'true' }), path.join(data, 'simulation'));
  assert.equal(learnHome({ CLAUDE_PLUGIN_DATA: data, CLAUDE_PLUGIN_OPTION_SIMULATION: '${user_config.simulation}' }), data);
  assert.equal(learnHome({ CLAUDE_PLUGIN_DATA: data }, { simulation: true }), path.join(data, 'simulation'));
  assert.equal(learnHome({ LEARN_HOME: '/a/home', CLAUDE_PLUGIN_DATA: data, TUTOR_SIMULATION: 'true' }), path.resolve('/a/home'));
  assert.deepEqual(learnHomes({ CLAUDE_PLUGIN_DATA: data }), [data, path.join(data, 'simulation')]);
  assert.deepEqual(learnHomes({ LEARN_HOME: '/a/home', CLAUDE_PLUGIN_DATA: data }), [path.resolve('/a/home')]);
});

test('a simulation leaves the real home untouched, and says that it does not count', async () => {
  const m = machine();
  try {
    const on = m.prompt(true, 's1', '/leetcode-learn:learn');
    assert.ok(isOn(on), JSON.stringify(on));
    assert.match(on.systemMessage, /learn mode on \(simulation\)/);
    assert.match(on.systemMessage, /does not count in your real record.*不会计入/);
    assert.ok(on.hookSpecificOutput.additionalContext.includes(path.join(m.sim, 'workspace')));
    assert.equal(existsSync(path.join(m.real, 'state.db')), false, 'no real record was made');
    m.prompt(true, 's1', 'I want to study two-sum today');
    await m.tutor(true, async (call) => {
      const started = await call(true, 's1', 'start_episode', { item: 'two-sum' });
      assert.equal(started.ok, true, JSON.stringify(started));
      assert.ok(started.workspace_file.startsWith(path.join(m.sim, 'workspace')) || JSON.stringify(started).includes('simulation'), 'the file is in the simulation\'s workspace');
    });
    m.hook(true, ['session-end'], { session_id: 's1', reason: 'other' });

    assert.ok(isOn(m.prompt(false, 's2', '/leetcode-learn:learn')), 'the first real start');
    assert.equal(m.q(m.real, "SELECT COUNT(*) AS n FROM events WHERE type = 'episode_started'")[0].n, 0);
    assert.equal(m.q(m.real, 'SELECT COUNT(*) AS n FROM item_exposure')[0].n, 0);
    assert.equal(m.q(m.sim, 'SELECT COUNT(*) AS n FROM episodes')[0].n, 1);
  } finally { m.cleanup(); }
});

for (const started of [true, false]) {
  test(`the option is switched ${started ? 'off' : 'on'} in an open ${started ? 'simulation' : 'real'} conversation: it goes on as it began`, async () => {
    const m = machine();
    const [own, other] = started ? [m.sim, m.real] : [m.real, m.sim];
    const now = !started; // the option's value from here on
    try {
      assert.ok(isOn(m.prompt(started, 's1', '/leetcode-learn:learn')));
      assert.equal(decision(m.tool(now, 's1', 'Bash', { command: 'ls' })), 'deny', 'the gate stays');
      assert.match(m.prompt(now, 's1', 'I want to study two-sum today').hookSpecificOutput.additionalContext, /Open episode/);
      assert.match(m.hook(now, ['session-start'], { session_id: 's1', source: 'compact' }).hookSpecificOutput.additionalContext, /leetcode-learn session/);
      // Claude Code may restart the tutor with the new value, or keep the one that runs.
      for (const tutorOption of [now, started]) {
        await m.tutor(tutorOption, async (call) => {
          const plan = await call(now, 's1', 'session_plan');
          assert.equal(plan.ok, true, JSON.stringify(plan));
        });
      }
      await m.tutor(now, async (call) => assert.equal((await call(now, 's1', 'start_episode', { item: 'two-sum' })).ok, true));
      assert.equal(m.q(own, 'SELECT simulation FROM episodes')[0].simulation, started ? 1 : 0, 'the problem is what the conversation is');
      assert.equal(existsSync(path.join(other, 'state.db')), false, 'nothing was written to the other home');

      const again = m.prompt(now, 's1', '/leetcode-learn:learn');
      assert.match(again.systemMessage, /it already was/);
      assert.equal(/\(simulation\)/.test(again.systemMessage), started);
      assert.match(m.prompt(now, 's1', '/leetcode-learn:learn stop').systemMessage, /1 open episode/);
      assert.equal(m.tool(now, 's1', 'Bash', { command: 'ls' }), null);
      assert.ok(isOn(m.prompt(now, 's2', '/leetcode-learn:learn')), 'the next conversation follows the option');
      assert.equal(m.q(other, 'SELECT simulation FROM launches')[0].simulation, now ? 1 : 0);
    } finally { m.cleanup(); }
  });
}

test('SessionEnd closes the launch in the home it is in, whatever the option says now', () => {
  const m = machine();
  try {
    m.prompt(true, 's1', '/leetcode-learn:learn');
    m.hook(false, ['session-end'], { session_id: 's1', reason: 'other' });
    assert.notEqual(m.q(m.sim, 'SELECT closed_ms FROM launches')[0].closed_ms, null);
  } finally { m.cleanup(); }
});

test('no read reaches the state of either home, from either kind of session', () => {
  const m = machine();
  try {
    m.prompt(true, 's1', '/leetcode-learn:learn');
    m.prompt(false, 's2', '/leetcode-learn:learn');
    for (const h of [m.real, m.sim]) {
      mkdirSync(path.join(h, 'workspace', 'ep_x'), { recursive: true });
      writeFileSync(path.join(h, 'workspace', 'ep_x', 'solution.py'), 'x');
    }
    const homes = [m.real, m.sim];
    for (const [home, other] of [[m.real, m.sim], [m.sim, m.real]]) {
      const named = [m.dir]; // even where the learner named a folder above
      const d = (tool, input, o = {}) => gateDecision(tool, input, { home, homes, cwd: m.project, named, ...o });
      for (const h of homes) {
        for (const f of ['state.db', 'config.json', path.join('logs', 'x'), 'setup-log.md']) assert.equal(d('Read', { file_path: path.join(h, f) }).deny, true, `${home} -> ${h}/${f}`);
        assert.equal(d('Grep', { pattern: 'x', path: h }).deny, true);
      }
      assert.equal(d('Grep', { pattern: 'x', path: path.dirname(m.real) }).deny, true, 'a search above both');
      assert.equal(d('Glob', { pattern: '**/*.db', path: m.dir }).deny, true);
      assert.deepEqual(d('Read', { file_path: path.join(home, 'workspace', 'ep_x', 'solution.py') }), { deny: false, allow: true });
      assert.equal(d('Read', { file_path: path.join(other, 'workspace', 'ep_x', 'solution.py') }, { named: [] }).deny, true, 'the other workspace is outside the scope');
    }
    for (const [on, sid] of [[true, 's1'], [false, 's2']]) for (const h of homes) assert.equal(decision(m.tool(on, sid, 'Read', { file_path: path.join(h, 'state.db') })), 'deny');

    const t = path.join(m.dir, 't.jsonl');
    writeFileSync(t, JSON.stringify({ type: 'user', message: { role: 'user', content: 'look in ./ and ../' } }));
    assert.equal(learnerNamedPaths(t, { cwd: m.project, homes }).length, 1, 'a folder that holds a home is not opened by its name');
  } finally { m.cleanup(); }
});

test('strict mode denies the state of both default homes', () => {
  const data = path.resolve('/p/my data');
  const deny = learnerSettings([data, path.join(data, 'simulation')]).permissions.deny;
  const rule = (h, f) => `Read(//${(process.platform === 'win32' ? h.replace(/^([A-Za-z]):/, (_, d) => d.toLowerCase()).replaceAll('\\', '/') : h).replace(/^\/+/, '')}/${f})`;
  for (const h of [data, path.join(data, 'simulation')]) for (const f of ['state.db*', 'run/**', 'backups/**', 'logs/**', 'map/**']) assert.ok(deny.includes(rule(h, f)), rule(h, f));
});

test('report, map, status and doctor follow the option and say whose record they show', () => {
  const m = machine();
  try {
    m.prompt(true, 's1', '/leetcode-learn:learn');
    m.prompt(false, 's2', '/leetcode-learn:learn');
    for (const cmd of ['report', 'map', 'status', 'due', 'doctor']) {
      const sim = m.learnctl(true, [cmd]);
      assert.match(sim.out + sim.err, /simulation's (own )?record/i, `${cmd} in simulation: ${sim.out}${sim.err}`);
      const real = m.learnctl(false, [cmd]);
      assert.doesNotMatch(real.out + real.err, /simulation's (own )?record/i, `${cmd} outside`);
    }
    assert.match(readFileSync(path.join(m.sim, 'map', 'index.html'), 'utf8'), /simulation/i);
    assert.doesNotMatch(readFileSync(path.join(m.real, 'map', 'index.html'), 'utf8'), /simulation/i);
    // The skills pass the option as Claude Code writes it into them.
    for (const s of ['report', 'map', 'doctor']) assert.match(readFileSync(path.join(PLUGIN_ROOT, 'skills', s, 'SKILL.md'), 'utf8'), /CLAUDE_PLUGIN_OPTION_SIMULATION='\$\{user_config\.simulation\}'/);
  } finally { m.cleanup(); }
});

test('the simulation starts with the learner\'s settings, and gives nothing back', () => {
  const m = machine();
  try {
    m.prompt(false, 's1', '/leetcode-learn:learn');
    const cfg = JSON.parse(readFileSync(path.join(m.real, 'config.json'), 'utf8'));
    writeFileSync(path.join(m.real, 'config.json'), JSON.stringify({ ...cfg, leak_judge: false, later_setting: { a: 1 }, upstream_entry: '/a/real/server.js', upstream_sha256: 'real' }));
    writeFileSync(path.join(m.real, 'params.json'), '{"consolidation_cap_min": 6}');
    m.prompt(true, 's2', '/leetcode-learn:learn');
    const sim = JSON.parse(readFileSync(path.join(m.sim, 'config.json'), 'utf8'));
    assert.equal(sim.leak_judge, false);
    assert.deepEqual(sim.later_setting, { a: 1 });
    assert.equal(sim.upstream_entry, MOCK_UPSTREAM);
    assert.equal(readFileSync(path.join(m.sim, 'params.json'), 'utf8'), '{"consolidation_cap_min": 6}');
  } finally { m.cleanup(); }
  const n = machine();
  try {
    n.prompt(true, 's1', '/leetcode-learn:learn');
    writeFileSync(path.join(n.sim, 'params.json'), '{}');
    n.prompt(false, 's2', '/leetcode-learn:learn');
    assert.equal(existsSync(path.join(n.real, 'params.json')), false);
  } finally { n.cleanup(); }
});

test('a start in a home of its own leaves the scheduler\'s files of the default homes alone', () => {
  const m = machine();
  try {
    m.prompt(false, 's1', '/leetcode-learn:learn');
    m.hook(false, ['session-end'], { session_id: 's1', reason: 'other' });
    const tick = path.join(m.real, 'tick.mjs');
    writeFileSync(tick, '// of the installed plugin');
    const other = path.join(m.dir, 'another home');
    const r = m.learnctl(true, ['learn', 'start', '--home', other, '--session', 's2', '--plugin-root', PLUGIN_ROOT, '--simulation', '--json']);
    assert.equal(JSON.parse(r.out).ok, true, r.out + r.err);
    assert.ok(existsSync(path.join(other, 'tick.mjs')));
    assert.equal(readFileSync(tick, 'utf8'), '// of the installed plugin');
  } finally { m.cleanup(); }
});

test('after a compaction the last instruction arrives, however long the summary is', () => {
  const m = machine();
  try {
    m.prompt(true, 's1', '/leetcode-learn:learn');
    const db = new DatabaseSync(path.join(m.sim, 'state.db'));
    db.exec(`INSERT INTO skill_state (skill_id, level, fragile, fragile_reasons, level_evidence, n_indep_ac, n_lapses, consecutive_lapses, updated_event_id)
             SELECT skill_id, 'acquiring', 1, '[]', '{}', 0, 0, 0, 1 FROM skills`);
    db.close();
    const text = m.hook(true, ['session-start'], { session_id: 's1', source: 'compact' }).hookSpecificOutput.additionalContext;
    assert.ok(text.length > 2000, `${text.length} characters`);
    assert.match(text, /do not rely on the summary for hint levels or solutions; the episode state above is authoritative\.$/);
  } finally { m.cleanup(); }
});

test('the scheduler\'s file acts on the home it lies in, and a simulation is never announced', () => {
  const m = machine();
  try {
    m.prompt(false, 's1', '/leetcode-learn:learn');
    m.hook(false, ['session-end'], { session_id: 's1', reason: 'other' });
    const tick = path.join(m.real, 'tick.mjs');
    writeFileSync(tick, '// of an earlier version, whose folder is gone');
    m.prompt(true, 's2', '/leetcode-learn:learn');
    assert.match(readFileSync(tick, 'utf8'), /learnctl/, 'a simulation start also points the real entry at this version');
    const db = new DatabaseSync(path.join(m.sim, 'state.db'));
    db.exec("INSERT INTO cards (slug, scheduler, interval_days, last_review_ms, due_ms, reps, lapses, last_outcome) VALUES ('two-sum', 'mult_v1', 1, 1, 2, 1, 0, 'timed_indep')");
    db.close();
    const r = spawnSync(process.execPath, [path.join(m.sim, 'tick.mjs')], { env: m.base, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /no notification: .*simulation/);
    assert.ok(existsSync(path.join(m.sim, 'backups')));
  } finally { m.cleanup(); }
});

test('learnctl study --simulation without a chosen home makes the simulation\'s own and leaves the real one alone', () => {
  const m = machine();
  const strict = path.join(m.base.HOME, '.leetcode-learn');
  try {
    const e = { CLAUDE_PLUGIN_DATA: '' };
    const r = m.learnctl(null, ['study', '--simulation', '--dry-run'], e);
    assert.equal(r.code, 0, r.err);
    const plan = JSON.parse(r.out);
    assert.equal(plan.env.LEARN_HOME, path.join(strict, 'simulation'));
    assert.match(r.err, /record of its own.*simulation/);
    assert.equal(existsSync(path.join(strict, 'state.db')), false);
    const deny = JSON.parse(readFileSync(plan.settings, 'utf8')).permissions.deny.join('\n');
    assert.equal(deny.match(/state\.db\*/g).length >= 2, true, deny);

    const explicit = path.join(m.dir, 'chosen');
    assert.equal(m.learnctl(null, ['init', '--home', explicit, '--upstream', MOCK_UPSTREAM], e).code, 0);
    const own = JSON.parse(m.learnctl(null, ['study', '--simulation', '--dry-run', '--home', explicit], e).out);
    assert.equal(own.env.LEARN_HOME, explicit);
  } finally { m.cleanup(); }
});

test('sign-in commands always mean the real home', () => {
  const m = machine();
  try {
    m.prompt(true, 's1', '/leetcode-learn:learn');
    m.prompt(false, 's2', '/leetcode-learn:learn');
    writeFileSync(path.join(m.sim, 'config.json'), 'not json');
    const r = m.learnctl(true, ['auth', 'refresh', '--request', 'none']);
    assert.match(r.err, /Recovery request expired/);
    assert.match(m.learnctl(true, ['auth', 'set']).err, /interactive terminal/, 'it read the real configuration');
  } finally { m.cleanup(); }
});
