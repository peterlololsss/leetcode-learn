// In-session learn mode, pure parts: the learn command, the fresh-session rule, the capability gate's table,
// the plugin options, the learner-home resolution, the v1 → v2 migration and the packaging files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, realpathSync, existsSync, statSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import { parseLearnCommand, transcriptHasAssistantTurns, gateDecision, learnerNamedPaths, pluginOptions, simulationOn, TUTOR_TOOL } from '../../dist/lib/inSession.js';
import { learnHome, PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { openDb, migrate, schemaVersion, SCHEMA_VERSION, OldSchemaError, NewSchemaError } from '../../dist/lib/db.js';
import { materializePlugin } from '../../dist/lib/learnctl/launch.js';

test('the learn command: namespaced and bare, start and stop, nothing else', () => {
  assert.deepEqual(parseLearnCommand('/leetcode-learn:learn'), { action: 'start', namespaced: true });
  assert.deepEqual(parseLearnCommand('  /leetcode-learn:learn  '), { action: 'start', namespaced: true });
  assert.deepEqual(parseLearnCommand('/leetcode-learn:learn stop'), { action: 'stop', namespaced: true });
  assert.deepEqual(parseLearnCommand('/leetcode-learn:learn OFF'), { action: 'stop', namespaced: true });
  assert.deepEqual(parseLearnCommand('/learn'), { action: 'start', namespaced: false });
  assert.deepEqual(parseLearnCommand('/learn stop'), { action: 'stop', namespaced: false });
  assert.deepEqual(parseLearnCommand('/leetcode-learn:learn two-sum please'), { action: 'start', namespaced: true });
  for (const p of ['/learning', '/leetcode-learn:learnx', 'learn', 'please /learn', '/leetcode-learn:report', '', null, 'I want to learn two-sum']) {
    assert.equal(parseLearnCommand(p), null, String(p));
  }
});

test('the fresh-session rule reads assistant turns from the transcript; a missing transcript is fresh', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-ins-'));
  try {
    const t = path.join(dir, 't.jsonl');
    assert.equal(transcriptHasAssistantTurns(null), false);
    assert.equal(transcriptHasAssistantTurns(path.join(dir, 'none.jsonl')), false);
    writeFileSync(t, [
      JSON.stringify({ type: 'system', subtype: 'init' }),
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'the word "assistant" in a user turn' } }),
      '{"type":"assistant", broken',
    ].join('\n') + '\n');
    assert.equal(transcriptHasAssistantTurns(t), false);
    writeFileSync(t, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'def solve(): ...' }] } }) + '\n', { flag: 'a' });
    assert.equal(transcriptHasAssistantTurns(t), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the gate: allow and deny table', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-gate-'));
  try {
    const home = path.join(dir, 'data', 'leetcode-learn');
    mkdirSync(path.join(home, 'workspace', 'ep_1'), { recursive: true });
    mkdirSync(path.join(home, 'run'), { recursive: true });
    writeFileSync(path.join(home, 'state.db'), '');
    const project = path.join(dir, 'project');
    mkdirSync(project);
    const o = { home, cwd: project };
    const allow = (tool, input = {}, oo = o) => assert.equal(gateDecision(tool, input, oo).deny, false, `${tool} ${JSON.stringify(input)} should be allowed`);
    const deny = (tool, input = {}, oo = o) => {
      const d = gateDecision(tool, input, oo);
      assert.equal(d.deny, true, `${tool} ${JSON.stringify(input)} should be denied`);
      assert.match(d.reason, /learn mode/);
      assert.match(d.reason, /\/leetcode-learn:learn stop/, 'a denial says how to leave learn mode');
      return d;
    };
    for (const t of ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Agent', 'Task', 'WebFetch', 'WebSearch', 'TodoWrite', 'CronCreate', 'ScheduleWakeup', 'KillShell', 'BashOutput', '',
      'mcp__leetcode__get_daily_challenge', 'mcp__LeetCode__submit_solution', 'mcp__plugin_other_tutor__session_plan', 'mcp__tutor__session_plan',
      'mcp__plugin_leetcode-learn_other__x', 'mcp__plugin_leetcode-learn_tutor']) {
      assert.equal(deny(t).guard, 'learn_mode_tool', t);
    }
    allow('ToolSearch', { query: 'select:WebFetch' });
    allow('Skill', { skill: 'leetcode-learn:tutor-session' });
    for (const t of ['session_plan', 'start_episode', 'submit', 'reveal', 'request_hint']) allow(`mcp__plugin_leetcode-learn_tutor__${t}`, { _attest: {} });
    // reads: the workspace and the user's own files yes; the learner state no
    allow('Read', { file_path: path.join(home, 'workspace', 'ep_1', 'solution.py') });
    allow('Read', { file_path: path.join(project, 'notes.md') }, { home, cwd: project }); // no read scope given: only the learner state is checked
    allow('Read', { file_path: path.join(project, 'notes.md') }, { home, cwd: project, named: [project] });
    for (const f of [path.join(project, 'notes.md'), path.join(PLUGIN_ROOT, 'catalog', 'items.json'), path.join(PLUGIN_ROOT, 'skills', 'tutor-session', 'SKILL.md')]) {
      assert.equal(deny('Read', { file_path: f }, { home, cwd: project, named: [] }).guard, 'learn_mode_read', 'outside the workspace and not named: ' + f);
    }
    deny('Grep', { pattern: 'x' }, { home, cwd: project, named: [] });
    allow('Grep', { pattern: 'x', path: path.join(home, 'workspace') }, { home, cwd: project, named: [] });
    // skills: leetcode-learn's own only
    allow('Skill', { skill: 'tutor-session' });
    for (const sk of ['other-plugin:helper', 'claude-mem:mem-search', 'helper']) assert.equal(deny('Skill', { skill: sk }).guard, 'learn_mode_skill', sk);
    for (const f of ['state.db', 'state.db-wal', 'config.json', 'catalog-audit.json', 'params.json', path.join('run', 'x', 'mcp.json'), path.join('backups', 'b.db'), path.join('logs', 'l'), path.join('map', 'index.html')]) {
      assert.equal(deny('Read', { file_path: path.join(home, f) }).guard, 'learn_mode_read', f);
    }
    deny('Read', { file_path: path.join(home, 'workspace', '..', 'state.db') });
    deny('Read', { file_path: 'state.db' }, { home, cwd: home });
    // a symlink in the project that leads into the learner state
    symlinkSync(path.join(home, 'state.db'), path.join(project, 'innocent.txt'));
    deny('Read', { file_path: path.join(project, 'innocent.txt') });
    // Grep reads contents: a root that holds the home is refused, a root inside the workspace is not
    allow('Grep', { pattern: 'def ', path: path.join(home, 'workspace') });
    allow('Grep', { pattern: 'def ' });
    deny('Grep', { pattern: 'verdict', path: home });
    deny('Grep', { pattern: 'verdict', path: dir });
    deny('Grep', { pattern: 'verdict' }, { home, cwd: dir });
    deny('Grep', { pattern: 'x', path: path.join(home, 'run') });
    // Glob lists names: only a recursive search from above the home, or a listing inside the state, is refused
    allow('Glob', { pattern: '**/*.py', path: path.join(home, 'workspace') });
    allow('Glob', { pattern: '*.py' }, { home, cwd: dir });
    deny('Glob', { pattern: '**/*' }, { home, cwd: dir });
    deny('Glob', { pattern: path.join(home, 'run', '*') });
    deny('Glob', { pattern: `${dir}/**/state.db` });
    allow('Glob', { pattern: `${path.join(home, 'workspace')}/**/*.py` });
    allow('Glob', { pattern: path.join(home, 'workspace', '**', '*.py') }, { home, cwd: project, named: [] });
    deny('Glob', { pattern: path.join(dir, '**', 'state.db') });
    deny('Glob', { pattern: path.join(path.parse(dir).root, '**', 'state.db') });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the gate answers for Claude Code only inside the workspace, wherever a path really leads', () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'll-allow-')));
  try {
    const home = path.join(dir, 'data', 'leetcode-learn');
    const ws = path.join(home, 'workspace');
    const ep = path.join(ws, 'ep_1');
    const file = path.join(ep, 'solution.py');
    const project = path.join(dir, 'project');
    mkdirSync(ep, { recursive: true });
    mkdirSync(project);
    mkdirSync(ws + '-other');
    for (const f of [file, path.join(home, 'state.db'), path.join(project, 'notes.md'), path.join(ws + '-other', 'x.py')]) writeFileSync(f, 'x');
    symlinkSync(project, path.join(ws, 'link'), 'junction');
    symlinkSync(ws, path.join(dir, 'way in'), 'junction');
    symlinkSync(home, path.join(dir, 'home link'), 'junction');
    const o = { home, cwd: project, named: [project] };
    const allowed = (tool, input, oo = o) => Boolean(gateDecision(tool, input, oo).allow);
    for (const [tool, input, oo] of [
      ['Read', { file_path: file }], ['Read', { file_path: path.join(ep, '..', 'ep_1', 'solution.py') }], ['Read', { file_path: path.join(dir, 'way in', 'ep_1', 'solution.py') }],
      ['Read', { file_path: file }, { ...o, home: path.join(dir, 'home link') }],
      ['Glob', { pattern: '**/*.py', path: ws }], ['Glob', { pattern: path.join(ws, '**', '*.py') }], ['Glob', { pattern: '*.{py,js}', path: ep }], ['Grep', { pattern: 'a/../b', path: ep }],
    ]) assert.equal(allowed(tool, input, oo), true, `${tool} ${JSON.stringify(input)}`);
    for (const [tool, input] of [
      ['Read', {}], ['Read', { file_path: path.join(project, 'notes.md') }], ['Read', { file_path: path.join(home, 'state.db') }],
      ['Read', { file_path: ep + path.sep + ['..', '..', 'state.db'].join(path.sep) }], ['Read', { file_path: path.join(ws + '-other', 'x.py') }],
      ['Read', { file_path: path.join(ws, 'link', 'notes.md') }], ['Read', { file_path: path.join(ws, 'link', 'not there') }], ['Read', { file_path: path.join(ep, 'not there') }],
      ['Read', { file_path: path.join('ep_1', 'solution.py') }],
      ['Glob', { pattern: '*', path: path.join(ws, 'link') }], ['Glob', { pattern: 'link/*', path: ws }], ['Glob', { pattern: '*/../../*', path: ws }], ['Glob', { pattern: `{${project},x}/*`, path: ws }],
      ['Glob', { pattern: '~/*', path: ws }], ['Glob', { pattern: path.join(project, '*'), path: ws }], ['Glob', { pattern: '*' }], ['Grep', { pattern: 'x' }], ['Grep', { pattern: 'x', path: home }], ['Grep', { pattern: 'x', path: path.join(ws, 'link') }],
      ['Write', { file_path: file }], ['Edit', { file_path: file }], ['MultiEdit', { file_path: file }], ['NotebookEdit', { notebook_path: file }], ['Bash', { command: `cat ${file}` }], ['PowerShell', { command: `cat ${file}` }], ['Skill', { skill: 'leetcode-learn:tutor-session' }], ['ToolSearch', {}],
    ]) assert.equal(allowed(tool, input), false, `${tool} ${JSON.stringify(input)}`);
    for (const t of ['Write', 'Edit', 'Bash']) assert.equal(gateDecision(t, { file_path: file }, o).deny, true, t);
    if (process.platform === 'win32') {
      assert.equal(allowed('Read', { file_path: file.toUpperCase() }), true, 'one file, whatever the letter case');
      assert.equal(allowed('Read', { file_path: file.replaceAll('\\', '/') }), true);
      for (const f of [path.join(home, 'STATE.DB'), `\\\\?\\${path.join(home, 'state.db')}`, `\\\\?\\${ep}\\..\\..\\state.db`, `${ep}/../..\\state.db`]) assert.equal(allowed('Read', { file_path: f }), false, f);
    } else assert.equal(allowed('Read', { file_path: ep + '\\..\\..\\state.db' }), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the gate names the tutor exactly as Claude Code names a plugin server\'s tools, and the attest hook matches them', () => {
  const hooks = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks;
  const mcp = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, '.mcp.json'), 'utf8')).mcpServers;
  const manifest = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual(Object.keys(mcp), ['tutor']);
  const name = `mcp__plugin_${manifest.name}_tutor__session_plan`;
  assert.ok(TUTOR_TOOL.test(name));
  const attest = hooks.PreToolUse.find((m) => m.hooks[0].args.includes('tutor-attest'));
  assert.ok(new RegExp(attest.matcher).test(name));
  assert.ok(new RegExp(attest.matcher).test('mcp__tutor__session_plan'), 'the isolated launch name still matches');
  const gate = hooks.PreToolUse.find((m) => m.hooks[0].args.includes('gate'));
  assert.equal(gate.matcher, '*');
  assert.ok(!gate.hooks[0].onFailure, 'the gate fails open: a broken hook must not block a normal session');
  const ups = hooks.UserPromptSubmit[0].hooks[0];
  assert.ok(ups.timeout >= 30, 'first activation runs init and core apply inside UserPromptSubmit');
  const judge = hooks.Stop.find((m) => m.hooks[0].args.includes('judge-in-session'));
  assert.equal(judge.hooks[0].asyncRewake, true);
  // the tutor's env comes from the plugin options; LEARN_HOME is not forced, so the hooks and the tutor resolve the same home
  const env = mcp.tutor.env;
  assert.equal(env.LEARN_HOME, undefined);
  assert.equal(env.TUTOR_UPSTREAM_ENTRY, undefined, 'Claude Code drops a plugin server whose env names an unset option; the tutor reads the pinned entry from config.json');
  for (const v of Object.values(env)) {
    const k = /\$\{user_config\.(\w+)\}/.exec(v)?.[1];
    if (k) assert.ok(manifest.userConfig[k].default !== undefined, `${k} has a default, so the server starts before the learner configures anything`);
  }
  assert.equal(env.TUTOR_LEETCODE_SESSION, '${user_config.leetcode_session}');
  assert.equal(env.TUTOR_SIMULATION, '${user_config.simulation}');
  for (const v of Object.values(env)) for (const m of v.matchAll(/\$\{user_config\.(\w+)\}/g)) assert.ok(manifest.userConfig[m[1]], `${m[1]} is declared`);
  assert.equal(manifest.userConfig.leetcode_session.sensitive, true);
  assert.equal(manifest.userConfig.upstream_entry.type, 'file');
});

test('plugin options and simulation as hooks and the tutor see them; unset or unsubstituted values are unset', () => {
  assert.deepEqual(pluginOptions({}), { upstream_entry: null, site: null, lang: null, premium: false, simulation: false });
  const o = pluginOptions({ CLAUDE_PLUGIN_OPTION_UPSTREAM_ENTRY: '/x/build/index.js', CLAUDE_PLUGIN_OPTION_SITE: 'cn', CLAUDE_PLUGIN_OPTION_LANGUAGE: 'python3',
    CLAUDE_PLUGIN_OPTION_PREMIUM: 'true', CLAUDE_PLUGIN_OPTION_SIMULATION: 'false', CLAUDE_PLUGIN_OPTION_LEETCODE_SESSION: 'secret' });
  assert.deepEqual(o, { upstream_entry: '/x/build/index.js', site: 'cn', lang: 'python3', premium: true, simulation: false });
  assert.ok(!JSON.stringify(o).includes('secret'), 'hooks never read the cookie option');
  assert.equal(pluginOptions({ CLAUDE_PLUGIN_OPTION_UPSTREAM_ENTRY: '${user_config.upstream_entry}' }).upstream_entry, null);
  assert.equal(simulationOn({ LEARN_SIMULATION: '1' }), true);
  assert.equal(simulationOn({ CLAUDE_PLUGIN_OPTION_SIMULATION: 'true' }), true);
  assert.equal(simulationOn({ TUTOR_SIMULATION: 'true' }), true);
  assert.equal(simulationOn({ TUTOR_SIMULATION: '${user_config.simulation}' }), false);
  assert.equal(simulationOn({ TUTOR_SIMULATION: 'false' }), false);
});

test('learner home: LEARN_HOME, else the plugin data directory, else ~/.leetcode-learn', () => {
  assert.equal(learnHome({ LEARN_HOME: '/a/home', CLAUDE_PLUGIN_DATA: '/p/data' }), path.resolve('/a/home'));
  assert.equal(learnHome({ CLAUDE_PLUGIN_DATA: '/p/data' }), path.resolve('/p/data'));
  assert.equal(learnHome({}), path.join(homedir(), '.leetcode-learn'));
});

test('migrate creates a new state.db, keeps a current one, and touches none with another schema', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-mig-'));
  try {
    const file = path.join(dir, 'state.db');
    let db = openDb(file);
    assert.equal(migrate(db), true);
    assert.equal(migrate(db), false, 'a current file is kept');
    for (const [v, type, text] of [[SCHEMA_VERSION - 1, OldSchemaError, /from an earlier version.*It is kept/], [SCHEMA_VERSION + 1, NewSchemaError, /newer version.*Nothing was changed/]]) {
      db.exec(`PRAGMA user_version = ${v}`);
      db.close();
      db = openDb(file);
      assert.throws(() => migrate(db), (e) => e instanceof type && text.test(e.message) && !/delete/.test(e.message));
      assert.equal(schemaVersion(db), v);
    }
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a learnctl study copy keeps bin/ and every skill but drops .mcp.json and the plugin options', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-copy-'));
  try {
    const copy = path.join(dir, 'plugin');
    materializePlugin(PLUGIN_ROOT, copy);
    const m = JSON.parse(readFileSync(path.join(copy, '.claude-plugin', 'plugin.json'), 'utf8'));
    const src = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
    assert.ok(src.userConfig, 'the installed plugin has options');
    assert.equal(m.userConfig, undefined, 'the isolated copy has none');
    const { userConfig, ...rest } = src;
    assert.deepEqual(m, rest);
    assert.equal(statSync(path.join(copy, '.claude-plugin', 'plugin.json')).mode & 0o222, 0, 'read-only');
    assert.equal(existsSync(path.join(copy, '.mcp.json')), false);
    assert.ok(existsSync(path.join(copy, 'bin', 'learnctl')));
    assert.ok(existsSync(path.join(copy, 'skills', 'learn', 'SKILL.md')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the marketplace at the package root lists the plugin by a relative source', () => {
  // The marketplace sits at the published repository's root (the plugin itself) or two levels up in the working tree.
  const root = [PLUGIN_ROOT, path.join(PLUGIN_ROOT, '..', '..')].map((d) => realpathSync(d))
    .find((d) => existsSync(path.join(d, '.claude-plugin', 'marketplace.json')));
  assert.ok(root, 'a marketplace.json lists the plugin');
  const mk = JSON.parse(readFileSync(path.join(root, '.claude-plugin', 'marketplace.json'), 'utf8'));
  assert.equal(mk.name, 'leetcode-learn');
  assert.ok(mk.owner.name);
  const entry = mk.plugins.find((p) => p.name === 'leetcode-learn');
  assert.ok(entry.source.startsWith('./'));
  assert.equal(realpathSync(path.join(root, entry.source)), realpathSync(PLUGIN_ROOT));
  const skill = readFileSync(path.join(PLUGIN_ROOT, 'skills', 'learn', 'SKILL.md'), 'utf8');
  assert.match(skill, /disable-model-invocation: true/, 'only the learner starts learn mode');
  for (const s of ['report', 'map', 'doctor']) assert.match(readFileSync(path.join(PLUGIN_ROOT, 'skills', s, 'SKILL.md'), 'utf8'), /\$\{CLAUDE_PLUGIN_ROOT\}\/bin\/learnctl" /);
});

test('the HTML map says how much evidence came from in-session learn mode, and says nothing when none did', async () => {
  const { makeCtx } = await import('../../dist/lib/session.js');
  const { readCatalog, installCatalog } = await import('../../dist/lib/catalog.js');
  const { renderHtmlMap } = await import('../../dist/lib/map.js');
  const { CATALOG_DIR } = await import('../../dist/lib/paths.js');
  const dir = mkdtempSync(path.join(tmpdir(), 'll-map-'));
  const ctx = makeCtx({ home: dir, now: () => 1_800_000_000_000 });
  try {
    installCatalog(ctx.db, readCatalog(CATALOG_DIR));
    assert.doesNotMatch(renderHtmlMap(ctx.db, { nowMs: ctx.now() }), /Where the evidence came from/);
    const ins = (id, mode, sim = 0) => ctx.db.prepare(`INSERT INTO episodes (episode_id, session_id, slug, mode, format, sanitized, labels_shown, unseen_at_start, phase, started_ms,
      time_box_s, closed_ms, simulation, launch_mode) VALUES (?, 's', 'two-sum', 'acquisition', 'solve', 0, 0, 1, 'CLOSED', 1, 1500, 2, ?, ?)`).run(id, sim, mode);
    ins('ep_a', 'isolated');
    ins('ep_b', 'in_session', 1);
    assert.doesNotMatch(renderHtmlMap(ctx.db, { nowMs: ctx.now() }), /Where the evidence came from/, 'simulation episodes are not evidence');
    ins('ep_c', 'in_session');
    const html = renderHtmlMap(ctx.db, { nowMs: ctx.now() });
    assert.match(html, /Where the evidence came from/);
    assert.match(html, /1 of 2 episode\(s\) ran in learn mode inside a normal Claude Code session/);
  } finally { ctx.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('outside learn mode the model cannot start the tutor: protocol skills and tutor tools are denied, everything else is left alone', async () => {
  const { outsideLearnModeDecision } = await import('../../dist/lib/inSession.js');
  for (const skill of ['tutor-session', 'leetcode-learn:tutor-session', '/leetcode-learn:solve-episode', 'diagnose', 'leetcode-learn:learn']) {
    assert.ok(outsideLearnModeDecision('Skill', { skill })?.deny, skill);
  }
  assert.ok(outsideLearnModeDecision('mcp__plugin_leetcode-learn_tutor__session_plan', {})?.deny);
  for (const [tool, input] of [['Skill', { skill: 'other-plugin:review' }], ['Skill', { skill: 'review' }], ['Bash', { command: 'ls' }], ['Read', { file_path: '/x' }], ['mcp__leetcode__get_problem', {}]]) {
    assert.equal(outsideLearnModeDecision(tool, input), null, `${tool} ${JSON.stringify(input)}`);
  }
});

test('learnerNamedPaths: only paths the learner typed, that exist, and never the root, the home or the learner state', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-named-'));
  try {
    const home = path.join(dir, 'data', 'leetcode-learn');
    mkdirSync(path.join(home, 'workspace'), { recursive: true });
    const project = path.join(dir, 'project');
    mkdirSync(path.join(project, 'sub'), { recursive: true });
    writeFileSync(path.join(project, 'notes.md'), 'x');
    writeFileSync(path.join(project, 'sub', 'a.py'), 'x');
    writeFileSync(path.join(project, 'secret.txt'), 'x');
    const t = path.join(dir, 't.jsonl');
    const rows = [
      { type: 'user', message: { role: 'user', content: `please look at notes.md and ${path.join(project, 'sub')}/, also /, ~ and ${home}` } },
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: './sub/a.py, and /does/not/exist' }] } },
      { type: 'user', isMeta: true, message: { role: 'user', content: `skill body mentions ${path.join(project, 'secret.txt')}` } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: path.join(project, 'secret.txt') }] } },
      { type: 'attachment', attachment: { type: 'hook_additional_context', content: [path.join(project, 'secret.txt')] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: path.join(project, 'secret.txt') }] } },
    ];
    writeFileSync(t, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const named = learnerNamedPaths(t, { cwd: project, home }).sort();
    const r = (p) => realpathSync(p);
    assert.deepEqual(named, [r(path.join(project, 'notes.md')), r(path.join(project, 'sub')), r(path.join(project, 'sub', 'a.py'))].sort());
    assert.deepEqual(learnerNamedPaths(path.join(dir, 'missing.jsonl'), { cwd: project, home }), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the learner sees learn start setup in one short sentence, with where it was made and a details file', async () => {
  const { shortSetup, logSetup, tildePath } = await import('../../dist/lib/hooks.js');
  const os = await import('node:os');
  const notes = ['created the learner home at /h (state.db, catalog, config)', 'pinned the upstream entry from the plugin options: /a/very/long/path/build/index.js',
    'chose the built-in core "arrays-strings" (the problem set and its approaches, checked by models and automated tests; learnctl core list shows it)'];
  const home = path.join(os.homedir(), '.claude', 'plugins', 'data', 'leetcode-learn-x');
  const s = shortSetup(notes, { learnerHome: home, logFile: path.join(home, 'setup-log.md') });
  assert.equal(s, 'Created your learning data in ~/.claude/plugins/data/leetcode-learn-x; saved your LeetCode server; loaded the built-in problem set. Details: ~/.claude/plugins/data/leetcode-learn-x/setup-log.md'.replaceAll(/~\S+/g, (p) => p.replaceAll('/', path.sep)));
  assert.ok(!s.includes('/a/very'), 'the upstream path stays in the details file');
  assert.equal(shortSetup([]), '');
  assert.match(shortSetup(['protected skill text differs from the shipped version; this session is excluded from study data']), /^Protected skill text differs/);
  assert.equal(tildePath('/elsewhere/x'), '/elsewhere/x');

  const dir = mkdtempSync(path.join(tmpdir(), 'll-setup-'));
  try {
    const f = logSetup(dir, notes, Date.UTC(2026, 11, 10));
    const text = readFileSync(f, 'utf8');
    for (const n of notes) assert.ok(text.includes(`- ${n}`), 'every note is kept in full');
    logSetup(dir, ['pinned the upstream entry from the plugin options: /x'], Date.UTC(2026, 11, 11));
    assert.equal(readFileSync(f, 'utf8').match(/^## /gm).length, 2, 'later starts append');
    assert.equal(logSetup(dir, [], 0), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
