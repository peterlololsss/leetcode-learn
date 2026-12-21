// The real entry points as processes: `tutor.js serve` over MCP stdio with the mock upstream,
// and `hook.js` reading hook JSON on stdin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { StdioClient } from '../../dist/lib/mcp.js';
import { makeCtx } from '../../dist/lib/session.js';
import { readCatalog, installCatalog } from '../../dist/lib/catalog.js';
import { CATALOG_DIR, PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { uuid } from '../../dist/lib/util.js';
import { getRefresh } from '../../dist/lib/auth-refresh.js';
import { setTimeout as delay } from 'node:timers/promises';

const MOCK = path.join(PLUGIN_ROOT, 'test', 'mock', 'leetcode-mock.js');

function home(simulation = true) {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-proc-'));
  const ctx = makeCtx({ home: dir });
  installCatalog(ctx.db, readCatalog(CATALOG_DIR));
  const launch = uuid();
  ctx.db.prepare(`INSERT INTO launches (launch_id, created_ms, agent, model_id, plugin_version, skill_tree_hash, plugin_root, expires_ms, simulation)
                  VALUES (?, ?, 'claude-code', 'test', '0.1.0', 'x', ?, ?, ?)`).run(launch, Date.now(), PLUGIN_ROOT, Date.now() + 3_600_000, Number(simulation));
  ctx.close();
  return { dir, launch };
}

test('tutor.js serve: lists its tools and plans a session through the mock upstream', async () => {
  const h = home();
  const client = new StdioClient(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'tutor.js'), 'serve'], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, LEARN_HOME: h.dir, LEARN_LAUNCH_ID: h.launch, TUTOR_UPSTREAM_ENTRY: MOCK, LEARNER_LANG: 'python3' },
  });
  try {
    await client.start();
    const tools = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ['auth_refresh', 'close_episode', 'note_hypothesis', 'record', 'request_hint', 'reveal', 'run', 'session_plan', 'start_episode', 'submit']);
    assert.ok(tools.every((t) => t.inputSchema.properties._attest), 'every tool accepts _attest');
    const res = await client.callTool('session_plan', {});
    const body = JSON.parse(res.content[0].text);
    assert.equal(body.ok, true, res.content[0].text);
    assert.ok(Array.isArray(body.items));
    const bad = await client.callTool('submit', { episode_id: 'nope' });
    assert.equal(bad.isError, true);
    assert.equal(JSON.parse(bad.content[0].text).ok, false);
  } finally {
    await client.close();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('tutor.js serve without a valid launch serves only the stub (INV-21)', async () => {
  const h = home();
  const client = new StdioClient(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'tutor.js'), 'serve'], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, LEARN_HOME: h.dir, LEARN_LAUNCH_ID: 'not-a-launch', TUTOR_UPSTREAM_ENTRY: MOCK },
  });
  try {
    await client.start();
    const res = await client.callTool('session_plan', {});
    assert.equal(JSON.parse(res.content[0].text).code, 'no_launch');
  } finally {
    await client.close();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('recover in the background after either auth refresh or auth set updates the credential', {
  skip: !['darwin', 'linux'].includes(process.platform), timeout: 15_000,
}, async () => {
  const h = home(false);
  const cookieFile = path.join(h.dir, 'fixture-cookie');
  const nextFile = path.join(h.dir, 'fixture-next-cookie');
  const command = process.platform === 'darwin' ? 'security' : 'secret-tool';
  writeFileSync(path.join(h.dir, command), [
    '#!/bin/sh',
    'case "$1" in',
    '  add-generic-password|store) cp "' + nextFile + '" "' + cookieFile + '" ;;',
    '  *) cat "' + cookieFile + '" ;;',
    'esac',
  ].join('\n'), { mode: 0o700 });
  const env = {
    PATH: h.dir + path.delimiter + process.env.PATH, HOME: h.dir, LEARN_HOME: h.dir,
    LEARN_LAUNCH_ID: h.launch, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, TUTOR_UPSTREAM_ENTRY: MOCK,
    LEARN_BROWSER_RECONNECT: '0', MOCK_COOKIE_PREFIX: 'fixture-valid-', MOCK_LOG: path.join(h.dir, 'mock.log'),
  };
  const sid = 'reauth-test';
  const hook = (event, input, args = []) => {
    const r = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'hook.js'), event, ...args],
      { env, input: JSON.stringify({ session_id: sid, ...input }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout ? JSON.parse(r.stdout) : null;
  };
  let callId = 0;
  const attest = (tool) => hook('pre-tool-use', { tool_name: 'mcp__tutor__' + tool, tool_use_id: 'test-' + (++callId), tool_input: {} },
    ['--gate', 'tutor-attest']);
  const client = new StdioClient(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'tutor.js'), 'serve'], { env });
  try {
    writeFileSync(path.join(h.dir, 'auth-refresh.pending'), 'legacy fixture');
    hook('session-start', { source: 'startup' });
    await client.start();
    for (let n = 1; n <= 2; n++) {
      writeFileSync(cookieFile, 'fixture-expired-' + n);
      const input = attest('session_plan').hookSpecificOutput.updatedInput;
      const result = await client.callTool('session_plan', input);
      const body = JSON.parse(result.content[0].text);
      assert.equal(body.ok, true);
      assert.equal(body.signed_in, false);
      const id = body.reauth.request_id;
      assert.deepEqual(body.reauth, { state: 'waiting_for_user', request_id: id });
      assert.equal(getRefresh(h.dir, id).state, 'waiting_for_user');
      assert.equal(attest('record').hookSpecificOutput.permissionDecision, 'allow');
      assert.ok(attest('submit').systemMessage);
      assert.equal(attest('submit').systemMessage, undefined);

      const cliArgs = [path.join(PLUGIN_ROOT, 'dist', 'learnctl.js'), 'auth', 'refresh', '--request', id];
      const cli = (...args) => spawnSync(process.execPath, [...cliArgs, ...args], { env, encoding: 'utf8' });
      assert.equal(cli('--status').stdout.trim(), 'waiting_for_user');
      if (n === 1) {
        assert.equal(cli('--later').status, 0);
        assert.equal(cli('--status').stdout.trim(), 'later');
        assert.equal(attest('submit').hookSpecificOutput.permissionDecision, 'ask');
      }
      writeFileSync(nextFile, 'fixture-valid-' + n);
      const updateArgs = n === 1 ? cliArgs : [cliArgs[0], 'auth', 'set', '--site', 'global'];
      const local = spawnSync('python3', ['-c', 'import os, pty, sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))',
        process.execPath, ...updateArgs], { env, encoding: 'utf8', input: '', timeout: 4000 });
      assert.equal(local.status, 0, local.stderr || local.stdout);
      assert.match(local.stdout, /Credential stored|Stored in the OS keychain/);
      assert.doesNotMatch(local.stdout + local.stderr, /fixture-valid-|fixture-expired-/);
      for (let i = 0; i < 35 && getRefresh(h.dir, id).state !== 'verified'; i++) await delay(100);
      assert.equal(cli('--status').stdout.trim(), 'verified');
      assert.equal(attest('submit').hookSpecificOutput.permissionDecision, 'ask');
    }
    const log = readFileSync(env.MOCK_LOG, 'utf8');
    assert.doesNotMatch(log, /submit_solution|fixture-valid-|fixture-expired-/);
  } finally {
    await client.close();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

function hook(args, input, env) {
  const r = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'hook.js'), ...args], { input: JSON.stringify(input), env, encoding: 'utf8' });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr };
}

test('hook.js: silent outside learnctl; upstream tools denied fail-closed inside, even with a bad launch id', () => {
  const h = home();
  try {
    const base = { PATH: process.env.PATH, HOME: process.env.HOME, LEARN_HOME: h.dir };
    let r = hook(['pre-tool-use', '--gate', 'upstream-direct'], { session_id: 's', tool_name: 'mcp__leetcode__submit_solution', tool_input: {} }, base);
    assert.equal(r.status, 0);
    assert.equal(r.out, '', 'outside learnctl the user\'s own servers are theirs');
    r = hook(['pre-tool-use', '--gate', 'upstream-direct'], { session_id: 's', tool_name: 'mcp__leetcode__submit_solution', tool_input: {} }, { ...base, LEARN_LAUNCH_ID: 'bogus' });
    assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, 'deny');
    r = hook(['user-prompt-submit'], { session_id: 's', prompt: 'hint please' }, { ...base, LEARN_LAUNCH_ID: 'bogus', CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT });
    assert.equal(r.out, '', 'an invalid launch makes every other hook silent');
    r = hook(['session-start'], { session_id: 's1', source: 'startup' }, { ...base, LEARN_LAUNCH_ID: h.launch, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT });
    const ss = JSON.parse(r.out);
    assert.equal(ss.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.ok(ss.hookSpecificOutput.additionalContext.length <= 2000);
    r = hook(['pre-tool-use', '--gate', 'tutor-attest'], { session_id: 's1', tool_use_id: 'toolu_1', tool_name: 'mcp__tutor__submit', tool_input: { episode_id: 'e' } },
      { ...base, LEARN_LAUNCH_ID: h.launch, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT });
    const at = JSON.parse(r.out).hookSpecificOutput;
    assert.equal(at.permissionDecision, 'ask', 'submit keeps the learner confirmation');
    assert.equal(at.updatedInput.episode_id, 'e');
    assert.match(at.updatedInput._attest.nonce, /^[0-9a-f]{32}$/);
    r = hook(['session-start'], { session_id: 'other-session', source: 'startup' }, { ...base, LEARN_LAUNCH_ID: h.launch, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT });
    assert.match(JSON.parse(r.out).systemMessage, /another session/, 'a launch binds to one session');
  } finally { rmSync(h.dir, { recursive: true, force: true }); }
});
