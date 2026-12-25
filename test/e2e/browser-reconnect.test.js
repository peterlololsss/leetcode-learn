// A blocked Run or Submit: what the hook says and starts, and the real detached helper against a fake Chrome.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { attemptProblem, beginAttempt, claimAttempt, endAttempt, getRefresh, moveRefresh, requestRefresh, watchRefresh } from '../../dist/lib/auth-refresh.js';
import { startBrowserReconnect, tutorAttest } from '../../dist/lib/hooks.js';
import { upstreamHash } from '../../dist/lib/integrity.js';
import { MOCK_UPSTREAM, PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { readCookie } from '../../dist/lib/secrets.js';
import { foldOutput } from '../../hooks/learn-guard.js';
import { setup } from './harness.js';
import { fakeChrome, fakeSystem } from './fake-system.js';

const CLI = path.join(PLUGIN_ROOT, 'dist', 'learnctl.js');

/** A real (not simulated) session with one pending request, and `run()`: a blocked Run through the hook. */
function blocked({ site = 'global', platform = 'darwin', plan = 'ready' } = {}) {
  const session = setup({ simulation: false, start: Date.now() });
  const request = requestRefresh(session.home, { launch: session.launchId, session: session.sessionId, site });
  const opened = [];
  const run = (env = {}) => tutorAttest(session.ctx, { tool_name: 'mcp__tutor__run', tool_use_id: 't', session_id: session.sessionId },
    { ...session.env, LEETCODE_SITE: site, LEARN_BROWSER_RECONNECT: '1', ...env },
    { platform, plan: () => plan, openReconnect: (home, id) => opened.push([home, id]) });
  return { session, request, opened, run };
}

for (const platform of ['darwin', 'win32', 'linux']) {
  for (const site of ['global', 'cn']) {
    test(`${platform}, ${site}: every blocked Run says what to do, and one helper starts`, () => {
      const { session, request, opened, run } = blocked({ platform, site });
      try {
        for (let i = 0; i < 3; i++) {
          const result = run();
          assert.equal(result.hookSpecificOutput.permissionDecision, 'deny');
          assert.equal(result.hookSpecificOutput.updatedInput, undefined, 'the call is not replayed');
          assert.match(result.systemMessage, /^leetcode-learn: LeetCode needs you to sign in again\. In Chrome, click Allow/);
          const command = result.systemMessage.split('\n').at(-1);
          const q = platform === 'win32' ? '"' : "'";
          assert.ok(command.startsWith(`node ${q}`) && command.endsWith(` auth refresh --request ${q}${request.id}${q} --home ${q}${session.home}${q}`), command);
          assert.deepEqual(foldOutput('PreToolUse', { exitCode: 0, stdout: JSON.stringify(result) }).result,
            { deny: 'leetcode-learn: LeetCode sign-in recovery is pending.' }, 'the model sees no link, path or command');
        }
        assert.deepEqual(opened, [[session.home, request.id]]);

        endAttempt(session.home, request.id, beginAttempt(session.home, request.id).helper, 'declined');
        assert.match(run().systemMessage, /^leetcode-learn: Last time, Chrome's request was not allowed, or was not answered in time\. LeetCode needs you/);
        assert.equal(opened.length, 2, 'and a new attempt starts');
        assert.doesNotMatch(run().systemMessage, /Last time/);
        assert.equal(opened.length, 2);
      } finally { session.cleanup(); }
    });
  }
}

test('a helper starts only when Chrome can finish the sign-in and the learner did not turn it off', () => {
  for (const plan of ['ready', 'setup', 'blocked', 'no_chrome', 'no_store']) {
    const { session, request, opened, run } = blocked({ plan, platform: 'linux' });
    try {
      assert.match(run({ LEARN_BROWSER_RECONNECT: '0' }).systemMessage, plan === 'no_store' ? /secret-tool/ : /then save the sign-in with this command/);
      assert.equal(opened.length, 0, 'turned off');
      endAttempt(session.home, request.id, beginAttempt(session.home, request.id).helper);
      run();
      assert.equal(opened.length, ['ready', 'setup', 'blocked'].includes(plan) ? 1 : 0, plan);
    } finally { session.cleanup(); }
  }
});

test('the notice follows the state of the request', () => {
  const { session, request, opened, run } = blocked();
  const move = (from, to) => assert.equal(moveRefresh(session.home, request.id, from, to), true);
  try {
    move('waiting_for_user', 'updating');
    assert.match(run().systemMessage, /is being updated/);
    move('updating', 'stored');
    assert.match(run().systemMessage, /Checking your new LeetCode sign-in/);
    assert.equal(run().hookSpecificOutput.permissionDecisionReason, 'leetcode-learn: Checking LeetCode sign-in.');
    assert.equal(opened.length, 0);
    move('stored', 'rejected');
    assert.match(run().systemMessage, /LeetCode did not accept the saved sign-in\. LeetCode needs you/);
    assert.equal(opened.length, 1);
    move('rejected', 'later');
    assert.equal(run().hookSpecificOutput.permissionDecision, 'allow', 'postponed: LeetCode itself answers');
  } finally { session.cleanup(); }
});

test('a plan that fails leaves the attempt unclaimed', () => {
  const { session, request } = blocked();
  try {
    assert.throws(() => tutorAttest(session.ctx, { tool_name: 'mcp__tutor__run', tool_use_id: 't', session_id: session.sessionId }, { ...session.env, LEETCODE_SITE: 'global' },
      { plan: () => { throw new Error('fixture'); }, openReconnect: () => assert.fail('no helper') }));
    assert.equal(claimAttempt(session.home, request.id), true);
  } finally { session.cleanup(); }
});

// ------------------------------------------------------------------ the real helper process

/** A blocked session on a fake computer whose Chrome is `chrome`. */
async function helperSession({ site = 'global', answer } = {}) {
  const chrome = await fakeChrome({ cookie: 'fixture-valid', origin: site === 'cn' ? 'https://leetcode.cn' : undefined, answer });
  const session = setup({ simulation: false, start: Date.now() });
  const system = fakeSystem(session.home);
  writeFileSync(system.portFile, chrome.address);
  writeFileSync(path.join(session.home, 'config.json'), JSON.stringify({ upstream_entry: MOCK_UPSTREAM, upstream_sha256: upstreamHash(MOCK_UPSTREAM), site }));
  const request = requestRefresh(session.home, { launch: session.launchId, session: session.sessionId, site });
  const args = [CLI, 'auth', 'refresh', '--request', request.id, '--home', session.home, '--browser', 'chrome'];
  return {
    chrome, session, system, request, state: () => getRefresh(session.home, request.id)?.state,
    helper: () => spawn(process.execPath, args, { env: system.env, stdio: 'ignore' }),
    async until(check, what) {
      for (let i = 0; i < 500; i++) { if (check()) return; await delay(100); }
      assert.fail(`timed out: ${what}; the request is '${this.state()}', Chrome was asked ${chrome.asked} times`);
    },
    async cleanup() { await chrome.close(); session.db.close(); rmSync(session.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); },
  };
}

for (const site of ['global', 'cn']) {
  test(`${site}: the detached helper outlives the hook, takes the cookie from Chrome and saves it`, { timeout: 60_000 }, async () => {
    const s = await helperSession({ site });
    try {
      const env = { ...s.system.env, CLAUDE_PLUGIN_OPTION_UPSTREAM_ENTRY: 'x', ANTHROPIC_API_KEY: 'fixture-key', LEARN_HOME: s.session.home,
        LEARN_LAUNCH_ID: s.session.launchId, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, LEETCODE_SITE: site };
      const hook = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'hook.js'), 'pre-tool-use', '--gate', 'tutor-attest'],
        { env, encoding: 'utf8', input: JSON.stringify({ session_id: s.session.sessionId, tool_name: 'mcp__tutor__submit', tool_use_id: 't', tool_input: {} }) });
      assert.match(JSON.parse(hook.stdout).systemMessage, /In Chrome, click Allow/, hook.stderr);
      assert.equal(s.chrome.asked, 0, 'the hook did not wait for Chrome');
      await s.until(() => s.state() === 'stored', 'the helper saves the cookie');
      assert.equal(readCookie(site, { env: s.system.env }), 'fixture-valid');
      assert.equal(s.system.started(), 0);
      assert.equal(s.chrome.calls.filter(([method]) => method === 'Target.createTarget').length, 1);
    } finally { await s.cleanup(); }
  });
}

test('the environment of the helper is an allow-list', async () => {
  const session = setup({ simulation: false, start: Date.now() });
  const file = path.join(session.home, 'seen-env');
  const root = path.join(session.home, 'plugin');
  try {
    mkdirSync(path.join(root, 'dist'), { recursive: true });
    writeFileSync(path.join(root, 'dist', 'learnctl.js'), `require('fs').writeFileSync(${JSON.stringify(file)}, JSON.stringify(process.env))`);
    startBrowserReconnect(session.home, 'id', { PATH: process.env.PATH, HOME: session.home, USERPROFILE: session.home, GTK_IM_MODULE: 'fcitx', XDG_CURRENT_DESKTOP: 'GNOME',
      CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_OPTION_LEETCODE_SESSION: 'secret', ANTHROPIC_API_KEY: 'secret', LEARN_LAUNCH_ID: 'l' });
    for (let i = 0; i < 100 && !existsSync(file); i++) await delay(50);
    await delay(100);
    const seen = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(seen.GTK_IM_MODULE, 'fcitx');
    assert.equal(seen.XDG_CURRENT_DESKTOP, 'GNOME');
    assert.doesNotMatch(JSON.stringify(seen), /secret|CLAUDE_PLUGIN|LEARN_LAUNCH_ID/);
  } finally { session.cleanup(); }
});

for (const state of ['rejected', 'unavailable']) {
  test(`a full recovery from ${state}, also for a second waiting session`, { timeout: 60_000 }, async () => {
    const s = await helperSession();
    const other = requestRefresh(s.session.home, { launch: s.session.launchId, session: 'other', site: 'global' });
    const stops = [];
    try {
      assert.equal(moveRefresh(s.session.home, s.request.id, 'waiting_for_user', state), true);
      const [code] = await once(s.helper(), 'exit');
      assert.equal(code, 0);
      assert.equal(s.state(), 'stored');
      for (const request of [s.request, other]) {
        stops.push(watchRefresh({ home: s.session.home, request, isActive: () => true, verify: async () => true, intervalMs: 10 }));
      }
      await s.until(() => s.state() === 'verified' && getRefresh(s.session.home, other.id).state === 'verified', 'both sessions accept it');
    } finally { for (const stop of stops) stop(); await s.cleanup(); }
  });
}

test('a killed helper leads to a new attempt; a second one never runs beside it', { timeout: 60_000 }, async () => {
  const s = await helperSession({ answer: 'never' });
  try {
    const first = s.helper();
    await s.until(() => s.chrome.asked === 1, 'Chrome asks');
    const [second] = await once(s.helper(), 'exit');
    assert.equal(second, 1);
    assert.equal(s.chrome.asked, 1, 'the second helper did not ask');
    assert.equal(claimAttempt(s.session.home, s.request.id), false);
    first.kill('SIGKILL');
    await once(first, 'exit');
    assert.equal(claimAttempt(s.session.home, s.request.id, Date.now() + 31_000), true, 'the next blocked Run starts another');
  } finally { await s.cleanup(); }
});

test('postponing ends a helper that waits for the learner; a save that fails is reported and keeps the request', { timeout: 60_000 }, async () => {
  const s = await helperSession({ answer: 'never' });
  try {
    const waiting = s.helper();
    await s.until(() => s.chrome.asked === 1, 'Chrome asks');
    assert.equal(moveRefresh(s.session.home, s.request.id, 'waiting_for_user', 'later'), true);
    const [code] = await once(waiting, 'exit');
    assert.equal(code, 1);
    assert.equal(attemptProblem(s.session.home, s.request.id), null);
    assert.equal(s.state(), 'later');
  } finally { await s.cleanup(); }
  if (process.platform === 'win32') return;
  const f = await helperSession();
  try {
    for (const name of ['security', 'secret-tool']) {
      writeFileSync(path.join(f.session.home, name), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    }
    const [code] = await once(f.helper(), 'exit');
    assert.equal(code, 1);
    assert.equal(attemptProblem(f.session.home, f.request.id), 'store_failed');
    assert.equal(f.state(), 'waiting_for_user');
  } finally { await f.cleanup(); }
});

test('the real CLI shows the official login URL and keeps credential recovery pending', () => {
  const session = setup({ simulation: false, start: Date.now() });
  try {
    const request = requestRefresh(session.home, { launch: session.launchId, session: session.sessionId, site: 'cn' });
    const args = [CLI, 'auth', 'refresh', '--request', request.id, '--home', session.home, '--browser', 'manual'];
    const result = spawnSync(process.execPath, args, { env: session.env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^https:\/\/leetcode\.cn\/accounts\/login\/$/m);
    assert.match(result.stdout, /Open the official LeetCode sign-in page/);
    assert.doesNotMatch(result.stdout, /localhost|127\.0\.0\.1|\/problems\/|extension/);
    assert.equal(getRefresh(session.home, request.id).state, 'waiting_for_user');

    assert.equal(moveRefresh(session.home, request.id, 'waiting_for_user', 'stored'), true);
    const stored = spawnSync(process.execPath, args, { env: session.env, encoding: 'utf8' });
    assert.equal(stored.status, 1);
    assert.match(stored.stderr, /already updating or verified/);
  } finally { session.cleanup(); }
});
