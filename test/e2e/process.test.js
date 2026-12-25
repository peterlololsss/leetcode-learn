// The real entry points as processes: `tutor.js serve` over MCP stdio with the mock upstream,
// and `hook.js` reading hook JSON on stdin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { StdioClient } from '../../dist/lib/mcp.js';
import { makeCtx } from '../../dist/lib/session.js';
import { readCatalog, installCatalog } from '../../dist/lib/catalog.js';
import { CATALOG_DIR, PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { uuid } from '../../dist/lib/util.js';
import { getRefresh } from '../../dist/lib/auth-refresh.js';
import { upstreamHash } from '../../dist/lib/integrity.js';
import { fakeSystem } from './fake-system.js';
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
    env: { PATH: process.env.PATH, HOME: h.dir, USERPROFILE: h.dir, LEARNCTL_NO_KEYCHAIN: '1', LEARN_HOME: h.dir, LEARN_LAUNCH_ID: h.launch, TUTOR_UPSTREAM_ENTRY: MOCK, LEARNER_LANG: 'python3' },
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

test('tutor.js serve reads the learner\'s list from the LeetCode server, dates included', async () => {
  const h = home(false);
  const list = [{ titleSlug: 'two-sum', questionStatus: 'SOLVED', lastResult: 'AC', lastSubmittedAt: '2024-03-05T06:07:08+00:00', numSubmitted: 3 },
    { titleSlug: '3sum', questionStatus: 'ATTEMPTED', lastResult: 'WA', lastSubmittedAt: '2024-04-05T06:07:08+00:00', numSubmitted: 1 }];
  const client = new StdioClient(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'tutor.js'), 'serve'], {
    env: { ...fakeSystem(h.dir).env, LEARN_HOME: h.dir, LEARN_LAUNCH_ID: h.launch, TUTOR_UPSTREAM_ENTRY: MOCK, TUTOR_LEETCODE_SESSION: 'fixture-valid-1', MOCK_PROGRESS_JSON: JSON.stringify(list) },
  });
  try {
    await client.start();
    const body = JSON.parse((await client.callTool('session_plan', {})).content[0].text);
    assert.equal(body.signed_in, true, JSON.stringify(body));
    const ctx = makeCtx({ home: h.dir });
    const { items } = JSON.parse(ctx.db.prepare("SELECT payload FROM events WHERE type = 'history_imported'").get().payload);
    ctx.close();
    assert.deepEqual(items, [{ slug: 'two-sum', status: 'SOLVED', num_submitted: 3, last_submitted_s: Date.UTC(2024, 2, 5, 6, 7, 8) / 1000, last_ac: 1 },
      { slug: '3sum', status: 'ATTEMPTED', num_submitted: 1, last_submitted_s: Date.UTC(2024, 3, 5, 6, 7, 8) / 1000 }]);
  } finally {
    await client.close();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('tutor.js serve without a valid launch serves only the stub (INV-21)', async () => {
  const h = home();
  const client = new StdioClient(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'tutor.js'), 'serve'], {
    env: { PATH: process.env.PATH, HOME: h.dir, USERPROFILE: h.dir, LEARNCTL_NO_KEYCHAIN: '1', LEARN_HOME: h.dir, LEARN_LAUNCH_ID: 'not-a-launch', TUTOR_UPSTREAM_ENTRY: MOCK },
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

/** Run learnctl in a terminal, wait for its prompt, then type `value` and Enter. */
const TERMINAL = `
import os, pty, sys
pid, fd = pty.fork()
if pid == 0: os.execv(sys.argv[2], sys.argv[2:])
seen = b''
sent = False
while True:
    try: chunk = os.read(fd, 4096)
    except OSError: break
    if not chunk: break
    seen += chunk
    if not sent and b'not shown' in seen:
        os.write(fd, sys.argv[1].encode() + b'\\r')
        sent = True
sys.stdout.write(seen.decode())
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;

test('recover in the background after either auth refresh or auth set updates the credential', {
  skip: !['darwin', 'linux'].includes(process.platform), timeout: 60_000,
}, async () => {
  const h = home(false);
  const system = fakeSystem(h.dir);
  const config = path.join(h.dir, 'config.json');
  const pinned = JSON.stringify({ upstream_entry: MOCK, upstream_sha256: upstreamHash(MOCK), site: 'global' });
  writeFileSync(config, pinned);
  const env = {
    ...system.env, LEARN_HOME: h.dir,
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
      system.save('fixture-expired-' + n);
      const input = attest('session_plan').hookSpecificOutput.updatedInput;
      const result = await client.callTool('session_plan', input);
      const body = JSON.parse(result.content[0].text);
      assert.equal(body.ok, true);
      assert.equal(body.signed_in, false);
      const id = body.reauth.request_id;
      assert.deepEqual(body.reauth, { state: 'waiting_for_user', request_id: id });
      assert.equal(getRefresh(h.dir, id).state, 'waiting_for_user');
      assert.equal(attest('record').hookSpecificOutput.permissionDecision, 'allow');
      for (let i = 0; i < 2; i++) assert.match(attest('submit').systemMessage, /sign in again[^]*auth refresh --request/, 'every blocked call says what to do');

      const cliArgs = [path.join(PLUGIN_ROOT, 'dist', 'learnctl.js'), 'auth', 'refresh', '--request', id];
      const cli = (...args) => spawnSync(process.execPath, [...cliArgs, ...args], { env, encoding: 'utf8' });
      assert.equal(cli('--status').stdout.trim(), 'waiting_for_user');
      if (n === 1) {
        assert.equal(cli('--later').status, 0);
        assert.equal(cli('--status').stdout.trim(), 'later');
        assert.equal(attest('submit').hookSpecificOutput.permissionDecision, 'ask');
      }
      const type = (value, args) => spawnSync('python3', ['-c', TERMINAL, value, process.execPath, ...args], { env, encoding: 'utf8', timeout: 20_000 });
      const shown = [];
      if (n === 1) {
        const broken = path.join(h.dir, 'broken', 'index.js');
        mkdirSync(path.dirname(broken));
        writeFileSync(broken, 'process.exit(1)');
        for (const [upstream_entry, upstream_sha256, message] of [
          [MOCK, upstreamHash(MOCK), /did not accept this sign-in/],
          [broken, upstreamHash(broken), /could not be checked, so the saved one was not changed/],
          [MOCK, 'changed', /cannot be checked, so the saved one stays/],
        ]) {
          writeFileSync(config, JSON.stringify({ upstream_entry, upstream_sha256, site: 'global' }));
          const refused = type('fixture-wrong', cliArgs);
          assert.equal(refused.status, 1, refused.stderr);
          assert.match(refused.stdout, message);
          assert.equal(system.saved(), 'fixture-expired-1', 'the old cookie stays');
          assert.match(cli('--status').stdout, /^(waiting_for_user|later)$/m);
          shown.push(refused);
        }
        writeFileSync(config, pinned);
      }
      const local = type('fixture-valid-' + n + 'x'.repeat(2000), n === 1 ? cliArgs : [cliArgs[0], 'auth', 'set', '--site', 'global']);
      assert.equal(local.status, 0, local.stderr || local.stdout);
      assert.match(local.stdout, /Sign-in saved/);
      assert.equal(system.saved(), 'fixture-valid-' + n + 'x'.repeat(2000), 'a long cookie is saved whole');
      for (const r of [...shown, local]) assert.doesNotMatch(r.stdout + r.stderr, /fixture-/);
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
    const base = { PATH: process.env.PATH, HOME: h.dir, USERPROFILE: h.dir, LEARNCTL_NO_KEYCHAIN: '1', LEARN_HOME: h.dir };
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

test('the argument `not_theirs` goes from the tutor through the real hook to the real server unchanged', async () => {
  const h = home();
  const env = { PATH: process.env.PATH, HOME: h.dir, USERPROFILE: h.dir, LEARNCTL_NO_KEYCHAIN: '1', LEARN_HOME: h.dir, LEARN_LAUNCH_ID: h.launch, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, TUTOR_UPSTREAM_ENTRY: MOCK, LEARNER_LANG: 'python3' };
  const sid = 'paste-test';
  const client = new StdioClient(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'tutor.js'), 'serve'], { env });
  let n = 0;
  const say = (prompt) => hook(['user-prompt-submit'], { session_id: sid, prompt }, env);
  const call = async (name, args) => {
    const r = JSON.parse(hook(['pre-tool-use', '--gate', 'tutor-attest'], { session_id: sid, tool_use_id: 'toolu_' + (++n), tool_name: 'mcp__tutor__' + name, tool_input: args }, env).out).hookSpecificOutput;
    for (const [k, v] of Object.entries(args)) assert.deepEqual(r.updatedInput[k], v, k);
    const res = JSON.parse((await client.callTool(name, r.updatedInput)).content[0].text);
    assert.equal(res.ok, true, JSON.stringify(res));
    return res;
  };
  const code = 'class Solution:\n    def twoSum(self, nums, target):\n        spots = {}\n        for i, x in enumerate(nums):\n            if target - x in spots:\n                return [spots[target - x], i]\n            spots[x] = i\n';
  const quote = '这是我从题解区“扒”来的代码，\t比我的好';
  try {
    hook(['session-start'], { session_id: sid, source: 'startup' }, env);
    await client.start();
    assert.ok((await client.listTools()).find((t) => t.name === 'submit').inputSchema.properties.not_theirs);
    say('two-sum please');
    const e = await call('start_episode', { item: 'two-sum' });
    say('两层循环挨个试');
    await call('record', { episode_id: e.episode_id, kind: 'plan', text: '两层循环挨个试' });
    say(`${quote}：\n\`\`\`python\n${code}\`\`\``);
    writeFileSync(e.workspace_file, code);
    say('存进文件了，提交');
    const r = await call('submit', { episode_id: e.episode_id, not_theirs: quote });
    assert.match(r.next, /^Say this and no more about it/);
    const ctx = makeCtx({ home: h.dir });
    const p = JSON.parse(ctx.db.prepare("SELECT payload FROM events WHERE type = 'submission'").get().payload).provenance_snapshot;
    ctx.close();
    assert.ok(p.outside >= 0.8 && p.said_ref === p.outside_ref, JSON.stringify(p));
  } finally {
    await client.close();
    rmSync(h.dir, { recursive: true, force: true });
  }
});
