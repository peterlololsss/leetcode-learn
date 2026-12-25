import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sandbox, initHome, listFiles, ROOT, MOCK } from './helpers.js';
import { treeHash, upstreamHash } from '../../dist/lib/integrity.js';
import { StdioClient } from '../../dist/lib/mcp.js';

const q = (home, sql, ...p) => {
  const db = new DatabaseSync(path.join(home, 'state.db'), { readOnly: true });
  try { return db.prepare(sql).all(...p); } finally { db.close(); }
};

test('study refuses to start until a core is chosen, except with --simulation', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const r = sb.run(['study', '--dry-run']);
    assert.equal(r.code, 1);
    assert.match(r.err, /no core is chosen/);
    assert.match(r.err, /--simulation/);
    assert.equal(q(sb.home, 'SELECT COUNT(*) AS n FROM launches')[0].n, 0);
  } finally {
    sb.cleanup();
  }
});

test('study --simulation --dry-run: launch row, read-only copy, mcp.json with only the tutor, absolute settings', () => {
  const sb = sandbox();
  try {
    initHome(sb, ['--site', 'cn']);
    const t0 = Date.now();
    const r = sb.run(['study', '--simulation', '--dry-run', '--model', 'test-model']);
    assert.equal(r.code, 0, r.err);
    const plan = JSON.parse(r.out);
    const id = plan.launch_id;
    assert.match(id, /^[0-9a-f-]{36}$/);
    const runDir = path.join(path.resolve(sb.home), 'run', id);
    const copy = realpathSync(path.join(runDir, 'plugin'));

    // launch row
    const row = q(sb.home, 'SELECT * FROM launches WHERE launch_id = ?', id)[0];
    assert.equal(row.agent, 'claude-code');
    assert.equal(row.model_id, 'test-model');
    assert.equal(row.plugin_version, JSON.parse(readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version);
    assert.equal(row.simulation, 1);
    assert.equal(row.closed_ms, null);
    assert.equal(row.session_id, null);
    assert.equal(realpathSync(row.plugin_root), copy);
    assert.equal(row.skill_tree_hash, treeHash(path.join(copy, 'skills')));
    const ttl = 12 * 3600_000;
    assert.ok(row.expires_ms - row.created_ms === ttl, 'expires = created + launch_ttl_hours');
    assert.ok(row.created_ms >= t0 - 1000 && row.created_ms <= Date.now() + 1000);

    // the copy: no test/, upstream/, or dotfiles other than .claude-plugin; files read-only
    const files = listFiles(copy);
    assert.ok(files.includes(path.join('dist', 'tutor.js')));
    assert.ok(files.includes(path.join('dist', 'hook.js')));
    assert.ok(files.includes(path.join('dist', 'learnctl.js')));
    assert.ok(files.includes(path.join('hooks', 'hooks.json')));
    assert.ok(files.includes(path.join('.claude-plugin', 'plugin.json')));
    assert.ok(files.some((f) => f.startsWith('skills' + path.sep)));
    assert.ok(!files.some((f) => f.startsWith('test' + path.sep)), 'no test/');
    assert.ok(!files.some((f) => f.startsWith('upstream' + path.sep)), 'no upstream/');
    assert.ok(!files.includes('.mcp.json'), 'no plugin-level .mcp.json');
    assert.ok(!files.some((f) => f.split(path.sep).some((p) => p.startsWith('.') && p !== '.claude-plugin')));
    for (const f of files) assert.equal(statSync(path.join(copy, f)).mode & 0o222, 0, `${f} is read-only`);
    assert.throws(() => writeFileSync(path.join(copy, 'dist', 'tutor.js'), 'x'));
    assert.equal(treeHash(path.join(copy, 'skills')), treeHash(path.join(ROOT, 'skills')));

    // mcp.json: only the tutor, run from the copy, with the env tutor.js reads
    const mcp = JSON.parse(readFileSync(path.join(runDir, 'mcp.json'), 'utf8'));
    assert.deepEqual(Object.keys(mcp.mcpServers), ['tutor']);
    const tutor = mcp.mcpServers.tutor;
    assert.equal(tutor.command, process.execPath);
    assert.deepEqual(tutor.args, [path.join(copy, 'dist', 'tutor.js'), 'serve']);
    assert.deepEqual(Object.keys(tutor.env).sort(), ['LEARNER_LANG', 'LEARN_HOME', 'LEARN_LAUNCH_ID', 'LEETCODE_PREMIUM', 'LEETCODE_SITE', 'TUTOR_UPSTREAM_ENTRY']);
    assert.equal(tutor.env.LEARN_LAUNCH_ID, id);
    assert.equal(tutor.env.LEARN_HOME, path.resolve(sb.home));
    assert.equal(tutor.env.TUTOR_UPSTREAM_ENTRY, MOCK, 'simulation uses the mock from the source root');
    assert.equal(tutor.env.LEETCODE_SITE, 'cn');
    assert.equal(tutor.env.LEETCODE_PREMIUM, 'false');
    assert.equal(tutor.env.LEARNER_LANG, 'python3');

    // settings.json: absolute paths, no placeholder
    const settingsText = readFileSync(path.join(runDir, 'settings.json'), 'utf8');
    assert.doesNotMatch(settingsText, /ABS_LEARN_HOME/);
    const settings = JSON.parse(settingsText);
    const reads = settings.permissions.deny.filter((d) => d.startsWith('Read('));
    assert.ok(reads.length >= 5);
    // Claude Code matches C:\Users\a as /c/Users/a.
    const abs = '//' + path.resolve(sb.home).replace(/^([A-Za-z]):/, (_, d) => d.toLowerCase()).replaceAll(path.sep, '/').replace(/^\/+/, '');
    for (const sub of ['state.db*', 'run/**', 'backups/**', 'logs/**', 'map/**']) assert.ok(reads.includes(`Read(${abs}/${sub})`), sub);
    assert.ok(reads.every((d) => d.startsWith('Read(//') && !d.startsWith('Read(///')));
    assert.ok(settings.permissions.ask.includes('mcp__tutor__submit'));
    assert.ok(settings.permissions.deny.includes('mcp__leetcode__*'));

    // command line
    assert.deepEqual(plan.command.slice(1), ['--plugin-dir', copy, '--strict-mcp-config', '--mcp-config', path.join(runDir, 'mcp.json'),
      '--tools', 'Read,Glob,Grep,Skill', '--settings', path.join(runDir, 'settings.json'), '--setting-sources', 'local', '--model', 'test-model']);
    assert.equal(plan.command[0], sb.env.LEARNCTL_CLAUDE_BIN);
    assert.equal(plan.cwd, path.join(path.resolve(sb.home), 'workspace'));
    assert.deepEqual(plan.env, { LEARN_HOME: path.resolve(sb.home), LEARN_LAUNCH_ID: id, LEETCODE_SITE: tutor.env.LEETCODE_SITE });

    // the skill version is recorded once
    assert.equal(q(sb.home, `SELECT value FROM meta WHERE key = 'skill_version'`)[0].value, row.skill_tree_hash);
    assert.equal(sb.run(['study', '--simulation', '--dry-run']).code, 0);
    assert.equal(q(sb.home, `SELECT COUNT(*) AS n FROM events WHERE type = 'skill_version_changed'`)[0].n, 1);
    assert.equal(q(sb.home, 'SELECT COUNT(*) AS n FROM launches')[0].n, 2);
  } finally {
    sb.cleanup();
  }
});

test('study passes LEARNCTL_PYTHON to the tutor MCP server, the only LEARNCTL_* variable it forwards (SEE-14)', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const r = sb.run(['study', '--simulation', '--dry-run'], { LEARNCTL_PYTHON: '/opt/example/bin/python3.12' });
    assert.equal(r.code, 0, r.err);
    const plan = JSON.parse(r.out);
    const env = JSON.parse(readFileSync(plan.mcp_config, 'utf8')).mcpServers.tutor.env;
    assert.equal(env.LEARNCTL_PYTHON, '/opt/example/bin/python3.12');
    assert.deepEqual(Object.keys(env).filter((k) => k.startsWith('LEARNCTL_')), ['LEARNCTL_PYTHON'], 'no other LEARNCTL_* setting reaches the tutor');
  } finally {
    sb.cleanup();
  }
});

test('a chosen core its review covers launches without --simulation and pins the configured upstream hash', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    assert.equal(sb.run(['core', 'use', '--id', 'arrays-strings']).code, 0);
    const r = sb.run(['study', '--dry-run']);
    assert.equal(r.code, 0, r.err);
    const plan = JSON.parse(r.out);
    const mcp = JSON.parse(readFileSync(plan.mcp_config, 'utf8'));
    assert.equal(mcp.mcpServers.tutor.env.TUTOR_UPSTREAM_ENTRY, MOCK);
    assert.equal(mcp.mcpServers.tutor.env.TUTOR_UPSTREAM_SHA256, upstreamHash(MOCK));
    assert.equal(q(sb.home, 'SELECT simulation FROM launches WHERE launch_id = ?', plan.launch_id)[0].simulation, 0);

    // a drifted pin refuses the launch
    const cfgPath = path.join(sb.home, 'config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    writeFileSync(cfgPath, JSON.stringify({ ...cfg, upstream_sha256: '0'.repeat(64) }));
    const bad = sb.run(['study', '--dry-run']);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /pinned hash/);
  } finally {
    sb.cleanup();
  }
});

test('the tutor started from the written mcp.json accepts the launch (INV-21), and refuses it once closed', async () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const plan = JSON.parse(sb.run(['study', '--simulation', '--dry-run']).out);
    const t = JSON.parse(readFileSync(plan.mcp_config, 'utf8')).mcpServers.tutor;
    const call = async () => {
      const c = new StdioClient(t.command, t.args, { env: { PATH: sb.env.PATH, HOME: sb.env.HOME, USERPROFILE: sb.env.HOME, ...t.env } });
      try {
        await c.start({ timeoutMs: 15000 });
        const names = (await c.listTools({ timeoutMs: 15000 })).map((x) => x.name);
        const res = await c.callTool('session_plan', {}, { timeoutMs: 30000 });
        return { names, body: JSON.parse(res.content[0].text) };
      } finally {
        await c.close();
      }
    };
    const open = await call();
    assert.ok(open.names.includes('session_plan'));
    assert.notEqual(open.body.code, 'no_launch', JSON.stringify(open.body).slice(0, 300));

    const db = new DatabaseSync(path.join(sb.home, 'state.db'));
    db.prepare('UPDATE launches SET closed_ms = ? WHERE launch_id = ?').run(Date.now(), plan.launch_id);
    db.close();
    const closed = await call();
    assert.equal(closed.body.code, 'no_launch');
  } finally {
    sb.cleanup();
  }
});
