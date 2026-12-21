import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { launchChromeSignIn, leetCodeSignInPage } from '../../dist/lib/browser-sign-in.js';
import { getRefresh, moveRefresh, requestRefresh } from '../../dist/lib/auth-refresh.js';
import { tutorAttest } from '../../dist/lib/hooks.js';
import { setup } from './harness.js';
import { recoverChromeSignIn } from '../../dist/lib/chrome-auth.js';
import { foldOutput } from '../../hooks/learn-guard.js';

test('the hook opens one new Chrome window per international recovery request', () => {
  const session = setup({ simulation: false, start: Date.now() });
  try {
    const scope = { launch: session.launchId, session: session.sessionId, site: 'global' };
    const request = requestRefresh(session.home, scope);
    const opened = [];
    const options = { platform: 'darwin', openReconnect: (home, id) => opened.push({ home, id }) };
    const tool = { tool_name: 'mcp__tutor__submit', session_id: session.sessionId };
    const env = { ...session.env, LEETCODE_SITE: 'global' };
    const first = tutorAttest(session.ctx, tool, env, options);
    assert.equal(first.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(first.hookSpecificOutput.updatedInput, undefined);
    assert.match(first.systemMessage, /^leetcode-learn: If Chrome asks, click Allow\./);
    assert.match(first.systemMessage, /new LeetCode window/);
    assert.match(first.systemMessage, /No reply needed/);
    assert.match(first.systemMessage, /node .*learnctl\.js.* auth refresh --request .* --home /);
    const folded = foldOutput('PreToolUse', { exitCode: 0, stdout: JSON.stringify(first) });
    assert.equal(folded.toast, first.systemMessage);
    assert.deepEqual(folded.result, { deny: 'leetcode-learn: LeetCode sign-in recovery is pending.' });
    assert.equal(getRefresh(session.home, request.id).state, 'waiting_for_user');
    const second = tutorAttest(session.ctx, tool, env, options);
    assert.equal(second.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(second.systemMessage, undefined);
    assert.doesNotMatch(second.hookSpecificOutput.permissionDecisionReason, /Terminal|--request/);
    assert.deepEqual(opened, [{ home: session.home, id: request.id }]);

    assert.equal(moveRefresh(session.home, request.id, 'waiting_for_user', 'verified'), true);
    const next = requestRefresh(session.home, scope);
    assert.notEqual(next.id, request.id);
    tutorAttest(session.ctx, tool, { ...env, LEARN_BROWSER_RECONNECT: '0' }, options);
    assert.equal(opened.length, 1);

    const cnRequest = requestRefresh(session.home, { ...scope, site: 'cn' });
    const cn = tutorAttest(session.ctx, tool, { ...env, LEETCODE_SITE: 'cn' }, options);
    assert.match(cn.systemMessage, new RegExp(cnRequest.id));
    assert.match(cn.systemMessage, /https:\/\/leetcode\.cn\/accounts\/login\//);
    assert.doesNotMatch(cn.hookSpecificOutput.permissionDecisionReason, /https:|Terminal|--request/);
    assert.equal(opened.length, 1);
  } finally { session.cleanup(); }
});

test('the real CLI shows the official login URL and keeps credential recovery pending', () => {
  const session = setup({ simulation: false, start: Date.now() });
  try {
    const request = requestRefresh(session.home, { launch: session.launchId, session: session.sessionId, site: 'cn' });
    const cli = fileURLToPath(new URL('../../dist/learnctl.js', import.meta.url));
    const args = [cli, 'auth', 'refresh', '--request', request.id, '--home', session.home, '--browser', 'manual'];
    const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^https:\/\/leetcode\.cn\/accounts\/login\/$/m);
    assert.match(result.stdout, /Open the official LeetCode sign-in page/);
    assert.doesNotMatch(result.stdout, /localhost|127\.0\.0\.1|\/problems\/|extension/);
    assert.equal(getRefresh(session.home, request.id).state, 'waiting_for_user');

    assert.equal(moveRefresh(session.home, request.id, 'waiting_for_user', 'stored'), true);
    const stored = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.equal(stored.status, 1);
    assert.match(stored.stderr, /already updating or verified/);
  } finally { session.cleanup(); }
});

test('sign-in links are restricted to configured LeetCode sites', () => {
  assert.equal(leetCodeSignInPage('global'), 'https://leetcode.com/accounts/login/');
  assert.equal(leetCodeSignInPage('cn'), 'https://leetcode.cn/accounts/login/');
  assert.equal(leetCodeSignInPage('foreign'), undefined);
});

test('the Chrome launcher sends one ordinary new-window request to the installed browser', async () => {
  const calls = [];
  const launch = (...args) => {
    calls.push(args);
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => child.emit('spawn'));
    return child;
  };
  assert.equal(await launchChromeSignIn('global', { platform: 'darwin', launch }), true);
  assert.deepEqual(calls, [[
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--new-window', 'https://leetcode.com/accounts/login/'],
    { detached: true, stdio: 'ignore' },
  ]]);
  assert.equal(await launchChromeSignIn('cn', { platform: 'darwin', launch }), false);
  assert.equal(await launchChromeSignIn('global', { platform: 'linux', launch }), false);
  assert.equal(await launchChromeSignIn('global', { platform: 'win32', launch }), false);
  assert.equal(calls.length, 1);
});

test('Chrome launch failure leaves the official URL available to the caller', async () => {
  const launch = () => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('error', new Error('Chrome is not installed')));
    return child;
  };
  assert.equal(await launchChromeSignIn('global', { platform: 'darwin', launch }), false);
  assert.equal(leetCodeSignInPage('global'), 'https://leetcode.com/accounts/login/');
});

function chromeFixture(urls, values = []) {
  const calls = [];
  const connect = async () => ({
    async send(method, params, sessionId) {
      calls.push([method, params, sessionId]);
      switch (method) {
        case 'Target.createTarget': return { targetId: 'opened-window' };
        case 'Target.attachToTarget': return { sessionId: 'opened-session' };
        case 'Target.getTargetInfo': return { targetInfo: { url: urls.shift() } };
        case 'Network.getCookies': return { cookies: [{
          name: 'LEETCODE_SESSION', domain: '.leetcode.com', secure: true, value: values.shift(),
        }] };
        default: throw new Error('Unexpected Chrome command');
      }
    },
    close: () => calls.push(['close']),
  });
  return { connect, calls };
}

test('Chrome recovery verifies an existing session in the new window and stores it once', async () => {
  const { connect, calls } = chromeFixture(['https://leetcode.com/', 'https://leetcode.com/'], ['fixture-valid']);
  const outcomes = [];
  const result = await recoverChromeSignIn({
    connect, isActive: () => true,
    verify: async (cookie) => { outcomes.push(['verify', cookie]); return true; },
    store: (cookie) => { outcomes.push(['store', cookie]); return true; },
  });
  assert.equal(result, 'stored');
  assert.deepEqual(outcomes, [['verify', 'fixture-valid'], ['store', 'fixture-valid']]);
  assert.deepEqual(calls, [
    ['Target.createTarget', { url: 'https://leetcode.com/accounts/login/', newWindow: true }, undefined],
    ['Target.attachToTarget', { targetId: 'opened-window', flatten: true }, undefined],
    ['Target.getTargetInfo', { targetId: 'opened-window' }, undefined],
    ['Network.getCookies', { urls: ['https://leetcode.com/graphql/'] }, 'opened-session'],
    ['Target.getTargetInfo', { targetId: 'opened-window' }, undefined],
    ['close'],
  ]);
});

test('Chrome recovery waits for login and a replacement after a rejected credential', async () => {
  const { connect, calls } = chromeFixture([
    'https://leetcode.com/accounts/login/', 'https://accounts.google.com/',
    'https://leetcode.com/', 'https://leetcode.com/', 'https://leetcode.com/', 'https://leetcode.com/',
  ], ['fixture-rejected', 'fixture-rejected', 'fixture-valid']);
  const checked = [];
  const stored = [];
  const result = await recoverChromeSignIn({
    connect, isActive: () => true, intervalMs: 1,
    verify: async (cookie) => { checked.push(cookie); return cookie === 'fixture-valid'; },
    store: (cookie) => { stored.push(cookie); return true; },
  });
  assert.equal(result, 'stored');
  assert.deepEqual(checked, ['fixture-rejected', 'fixture-valid']);
  assert.deepEqual(stored, ['fixture-valid']);
  assert.equal(calls.filter(([method]) => method === 'Target.createTarget').length, 1);
  assert.equal(calls.findIndex(([method]) => method === 'Network.getCookies'), 5);
});

test('Chrome denial, cancellation and timeout do not store a credential', async () => {
  const canNeverVerify = () => assert.fail('Verification should not be attempted.');
  const store = () => assert.fail('A cancelled recovery must not store a credential.');
  assert.equal(await recoverChromeSignIn({
    connect: async () => { throw new Error('Chrome refused the connection'); },
    isActive: () => true, verify: canNeverVerify, store,
  }), 'no_connection');

  const cancelled = chromeFixture(['https://leetcode.com/', 'https://leetcode.com/'], ['fixture-valid']);
  let active = true;
  assert.equal(await recoverChromeSignIn({
    connect: cancelled.connect, isActive: () => active, store,
    verify: async () => { active = false; return true; },
  }), 'cancelled');
  assert.deepEqual(cancelled.calls.at(-1), ['close']);

  const timeout = chromeFixture(['https://leetcode.com/accounts/login/']);
  const controller = new AbortController();
  const result = recoverChromeSignIn({
    connect: timeout.connect, isActive: () => true, verify: canNeverVerify, store,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 5);
  assert.equal(await result, 'expired');
  assert.deepEqual(timeout.calls.at(-1), ['close']);
});
