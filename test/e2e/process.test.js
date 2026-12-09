// The real entry points as processes: `tutor.js serve` over MCP stdio with the mock upstream,
// and `hook.js` reading hook JSON on stdin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { StdioClient } from '../../dist/lib/mcp.js';
import { makeCtx } from '../../dist/lib/session.js';
import { readCatalog, installCatalog } from '../../dist/lib/catalog.js';
import { CATALOG_DIR, PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { uuid } from '../../dist/lib/util.js';

const MOCK = path.join(PLUGIN_ROOT, 'test', 'mock', 'leetcode-mock.js');

function home() {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-proc-'));
  const ctx = makeCtx({ home: dir });
  installCatalog(ctx.db, readCatalog(CATALOG_DIR));
  const launch = uuid();
  ctx.db.prepare(`INSERT INTO launches (launch_id, created_ms, agent, model_id, plugin_version, skill_tree_hash, plugin_root, expires_ms, simulation)
                  VALUES (?, ?, 'claude-code', 'test', '0.1.0', 'x', ?, ?, 1)`).run(launch, Date.now(), PLUGIN_ROOT, Date.now() + 3_600_000);
  ctx.close();
  return { dir, launch };
}

test('tutor.js serve: lists the nine tools and plans a session through the mock upstream', async () => {
  const h = home();
  const client = new StdioClient(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'tutor.js'), 'serve'], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, LEARN_HOME: h.dir, LEARN_LAUNCH_ID: h.launch, TUTOR_UPSTREAM_ENTRY: MOCK, LEARNER_LANG: 'python3' },
  });
  try {
    await client.start();
    const tools = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ['close_episode', 'note_hypothesis', 'record', 'request_hint', 'reveal', 'run', 'session_plan', 'start_episode', 'submit']);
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
