// Finding Chrome, the plan and the notices on every platform, in temp folders; and the helper's outcomes with a fake Chrome.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromeInstalls, debuggingAddress, leetCodeSignInPage, signInNotice, signInPlan, startChrome, PROBLEMS } from '../../dist/lib/browser-sign-in.js';
import { recoverChromeSignIn } from '../../dist/lib/chrome-auth.js';
import { INSTALL_LAYOUT, fakeChrome } from '../e2e/fake-system.js';

const storeThere = () => ({ status: 1, stdout: '', stderr: '' });
const ADDRESS = '9333\n/devtools/browser/0a1b-2c\n';

/** A computer of `platform` with a store and no Chrome yet. */
function computer(platform, fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-chrome-'));
  const layout = INSTALL_LAYOUT[platform](dir);
  const env = { HOME: dir, USERPROFILE: dir, SystemRoot: path.join(dir, 'Windows'), ...layout.env };
  const put = (file, text = '') => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
  put(path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  try { return fn({ dir, env, put, ...layout, options: { platform, env, run: storeThere } }); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

for (const platform of ['darwin', 'win32', 'linux']) {
  // The machine's own Chrome in /Applications or /opt would also be found.
  const own = { darwin: '/Applications/Google Chrome.app', linux: '/opt/google/chrome/chrome' }[platform];
  test(`${platform}: the plan follows Chrome and its port file`, () => computer(platform, ({ put, program, dataDir, options }) => {
    if (!own || !existsSync(own)) assert.equal(signInPlan(options), 'no_chrome');
    put(program);
    const [install] = chromeInstalls(options);
    assert.equal(install.dataDir, dataDir);
    assert.deepEqual([install.command, install.args], platform === 'darwin' ? ['open', ['-b', 'com.google.Chrome']] : [program, []]);
    assert.equal(signInPlan(options), 'setup');
    const file = path.join(dataDir, 'DevToolsActivePort');
    put(file, 'not an address');
    assert.equal(signInPlan(options), 'setup');
    put(file, ADDRESS);
    assert.equal(signInPlan(options), 'ready');
    assert.deepEqual(debuggingAddress(install), { port: '9333', route: '/devtools/browser/0a1b-2c' });
    if (process.platform !== 'win32' && process.getuid() !== 0) {
      chmodSync(file, 0);
      assert.equal(signInPlan(options), platform === 'darwin' ? 'blocked' : 'setup');
    }
    assert.equal(signInPlan({ ...options, env: { ...options.env, LEARNCTL_NO_KEYCHAIN: '1' } }), 'no_store', 'the store comes first');
  }));
}

test('Windows: a per-user Chrome; Linux: Chromium, custom folders, and no desktop', () => {
  computer('win32', ({ dir, put, options }) => {
    const exe = path.join(dir, 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe');
    put(exe);
    assert.deepEqual(chromeInstalls(options).map((i) => i.command), [exe]);
  });
  computer('linux', ({ dir, env, put, program, options }) => {
    put(path.join(dir, 'chromium'));
    const chromium = chromeInstalls(options).at(-1);
    assert.equal(chromium.dataDir, path.join(dir, '.config', 'chromium'));
    put(program);
    assert.equal(chromeInstalls(options)[0].command, program);
    put(path.join(chromium.dataDir, 'DevToolsActivePort'), ADDRESS);
    assert.equal(chromeInstalls(options)[0].command, chromium.command, 'the one that allowed connections comes first');
    assert.equal(chromeInstalls({ platform: 'linux', env: { ...env, XDG_CONFIG_HOME: '/x' } })[0].dataDir, path.join('/x', 'google-chrome'));
    assert.equal(chromeInstalls({ platform: 'linux', env: { ...env, XDG_CONFIG_HOME: '/x', CHROME_CONFIG_HOME: '/y' } })[0].dataDir, path.join('/y', 'google-chrome'));
    assert.deepEqual(chromeInstalls({ platform: 'linux', env: { ...env, DISPLAY: '' } }), []);
  });
  assert.deepEqual(chromeInstalls({ platform: 'freebsd', env: {} }), []);
});

test('Chrome is started detached, and a failed start is reported', async () => {
  const calls = [];
  const launch = (event) => (...args) => {
    calls.push(args);
    const child = Object.assign(new EventEmitter(), { unref() {} });
    queueMicrotask(() => child.emit(event, new Error('fixture')));
    return child;
  };
  const install = { command: 'open', args: ['-b', 'com.google.Chrome'] };
  assert.equal(await startChrome(install, { launch: launch('spawn') }), true);
  assert.deepEqual(calls, [['open', ['-b', 'com.google.Chrome'], { detached: true, stdio: 'ignore' }]]);
  assert.equal(await startChrome(install, { launch: launch('error') }), false);
});

test('sign-in links are restricted to configured LeetCode sites', () => {
  assert.equal(leetCodeSignInPage('global'), 'https://leetcode.com/accounts/login/');
  assert.equal(leetCodeSignInPage('cn'), 'https://leetcode.cn/accounts/login/');
  assert.equal(leetCodeSignInPage('foreign'), undefined);
});

test('the notice of every case names the step that helps', () => {
  const notice = (plan, extra = {}) => signInNotice({ plan, site: 'global', command: 'THE-COMMAND', platform: 'linux', ...extra });
  assert.match(notice('ready'), /click Allow, then sign in[^]*\nTHE-COMMAND$/);
  assert.match(notice('setup'), /chrome:\/\/inspect\/#remote-debugging[^]*\nTHE-COMMAND$/);
  assert.match(notice('blocked'), /macOS is blocking access[^]*Files & Folders[^]*\nTHE-COMMAND$/);
  assert.match(notice('blocked'), /under Claude Code \(not Claude\) in the desktop app, or under your terminal/, 'the entry that macOS checks');
  for (const problem of [undefined, ...Object.keys(PROBLEMS)]) assert.ok(('leetcode-learn: ' + notice('blocked', { problem })).indexOf('\nWithout') <= 500, 'the steps fit the toast (learn-guard.js)');
  for (const plan of ['no_chrome', 'off']) assert.match(notice(plan, { site: 'cn' }), /https:\/\/leetcode\.cn\/accounts\/login\/[^]*\nTHE-COMMAND$/);
  assert.match(notice('no_store'), /secret-tool[^]*LeetCode session cookie option[^]*keeps it in a file in your home folder/);
  assert.match(notice('no_store', { platform: 'win32' }), /Windows PowerShell[^]*LeetCode session cookie option[^]*in a file in your home folder/);
  for (const platform of ['linux', 'win32']) {
    assert.doesNotMatch(notice('no_store', { platform }), /THE-COMMAND/, 'the command could not save it either');
    assert.doesNotMatch(notice('no_store', { platform, strict: true }), /option|plugin/, 'learnctl study has no plugin options');
  }
  for (const [problem, text] of Object.entries(PROBLEMS)) assert.ok(notice('ready', { problem }).startsWith(text + ' LeetCode needs you'));
});

// ------------------------------------------------------------------ the helper

function chromeFixture(urls, values = [], domain = '.leetcode.com') {
  const calls = [];
  const open = async () => ({
    async send(method, params, sessionId) {
      calls.push([method, params, sessionId]);
      switch (method) {
        case 'Target.createTarget': return { targetId: 'opened-window' };
        case 'Target.attachToTarget': return { sessionId: 'opened-session' };
        case 'Target.getTargetInfo': {
          if (!urls.length) throw new Error('No such target');
          return { targetInfo: { url: urls.shift() } };
        }
        case 'Network.getCookies': return { cookies: [{ name: 'LEETCODE_SESSION', domain, secure: true, value: values.shift() }] };
        default: throw new Error('Unexpected Chrome command');
      }
    },
    close: () => calls.push(['close']),
  });
  return { open, calls };
}

/** recoverChromeSignIn on a computer whose port file is there, without any real Chrome. */
async function recover(options) {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-helper-'));
  writeFileSync(path.join(dir, 'DevToolsActivePort'), options.address ?? ADDRESS);
  try {
    return await recoverChromeSignIn({
      site: 'global', isActive: () => true, signal: AbortSignal.timeout(10_000), intervalMs: 1,
      installs: () => [{ dataDir: dir }], start: () => assert.fail('Chrome must not be started'),
      verify: () => assert.fail('nothing to verify'), store: () => assert.fail('nothing to store'), ...options,
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

for (const [site, origin] of [['global', 'https://leetcode.com'], ['cn', 'https://leetcode.cn']]) {
  test(`${site}: an existing session in the new window is verified and stored once`, async () => {
    const { open, calls } = chromeFixture([origin + '/', origin + '/'], ['fixture-valid'], '.' + new URL(origin).hostname);
    const outcomes = [];
    assert.equal(await recover({ site, open,
      verify: async (cookie) => { outcomes.push(['verify', cookie]); return true; },
      store: (cookie) => { outcomes.push(['store', cookie]); return 'stored'; } }), 'stored');
    assert.deepEqual(outcomes, [['verify', 'fixture-valid'], ['store', 'fixture-valid']]);
    assert.deepEqual(calls, [
      ['Target.createTarget', { url: origin + '/accounts/login/', newWindow: true }, undefined],
      ['Target.attachToTarget', { targetId: 'opened-window', flatten: true }, undefined],
      ['Target.getTargetInfo', { targetId: 'opened-window' }, undefined],
      ['Network.getCookies', { urls: [origin + '/graphql/'] }, 'opened-session'],
      ['Target.getTargetInfo', { targetId: 'opened-window' }, undefined],
      ['close'],
    ]);
  });
}

test('the helper waits for the login, and for a replacement after a refused cookie', async () => {
  const site = 'https://leetcode.com/';
  const { open, calls } = chromeFixture([site + 'accounts/login/', 'https://accounts.google.com/', 'https://leetcode.cn/', site, site, site, site],
    ['fixture-rejected', 'fixture-rejected', 'fixture-valid']);
  const checked = [];
  assert.equal(await recover({ open, verify: async (cookie) => { checked.push(cookie); return cookie === 'fixture-valid'; },
    store: (cookie) => { assert.equal(cookie, 'fixture-valid'); return 'stored'; } }), 'stored');
  assert.deepEqual(checked, ['fixture-rejected', 'fixture-valid']);
  assert.equal(calls.filter(([method]) => method === 'Target.createTarget').length, 1);
  assert.equal(calls.findIndex(([method]) => method === 'Network.getCookies'), 6);
});

test('a cookie of the other site is not taken', async () => {
  const { open } = chromeFixture(Array(3).fill('https://leetcode.cn/'), Array(3).fill('fixture-other'), '.leetcode.com');
  assert.equal(await recover({ site: 'cn', open }), 'interrupted');
});

test('every way to end without a new sign-in has its own outcome', async () => {
  const at = (n) => Array(n).fill('https://leetcode.com/');
  assert.equal(await recover({ open: chromeFixture(['https://leetcode.com/accounts/login/']).open }), 'interrupted', 'the window was closed');
  assert.equal(await recover({ open: chromeFixture(at(1), ['v']).open, verify: async () => { throw new Error('offline'); } }), 'failed');
  assert.equal(await recover({ open: chromeFixture(at(2), ['v']).open, verify: async () => true, store: () => 'store_failed' }), 'store_failed');

  let active = true;
  const cancelled = chromeFixture(at(2), ['v']);
  assert.equal(await recover({ open: cancelled.open, isActive: () => active, verify: async () => { active = false; return true; } }), 'cancelled');
  assert.deepEqual(cancelled.calls.at(-1), ['close']);

  const waiting = chromeFixture(Array(1000).fill('https://leetcode.com/accounts/login/'));
  assert.equal(await recover({ open: waiting.open, signal: AbortSignal.timeout(20), intervalMs: 5 }), 'expired');
  assert.deepEqual(waiting.calls.at(-1), ['close']);
});

test('over a real socket: Allow connects; a closed Chrome is started once; a late refusal is not asked again', async () => {
  const chrome = await fakeChrome({ cookie: 'fixture-valid' });
  const { address } = chrome;
  try {
    const good = { address, verify: async () => true, store: () => 'stored' };
    assert.equal(await recover(good), 'stored');

    // Chrome without a window refuses at once; starting it helps.
    chrome.answer = 'refuse';
    let starts = 0;
    assert.equal(await recover({ ...good, intervalMs: 20, start: async () => { starts++; setTimeout(() => { chrome.answer = 'allow'; }, 60); return true; } }), 'stored');
    assert.equal(starts, 1);

    chrome.answer = 'refuse';
    starts = 0;
    assert.equal(await recover({ address, intervalMs: 5, closedMs: 60, start: async () => { starts++; return false; } }), 'closed');
    assert.equal(starts, 1);

    // The learner needs a moment to refuse.
    chrome.answer = 'never';
    chrome.asked = 0;
    const refused = recover({ address, answerMs: 50 });
    while (!chrome.asked) await new Promise((resolve) => { setTimeout(resolve, 5); });
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    chrome.drop();
    assert.equal(await refused, 'declined');
    assert.equal(chrome.asked, 1);

    // An unanswered question ends with the request.
    assert.equal(await recover({ address, signal: AbortSignal.timeout(50) }), 'expired');
    const ended = new AbortController();
    setTimeout(() => ended.abort(), 50);
    assert.equal(await recover({ address, signal: ended.signal, isActive: () => false }), 'cancelled');
  } finally { await chrome.close(); }
});

test('remote debugging turned on during the request is picked up without another Run', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-helper-'));
  const { open } = chromeFixture(Array(2).fill('https://leetcode.com/'), ['fixture-valid']);
  try {
    setTimeout(() => writeFileSync(path.join(dir, 'DevToolsActivePort'), ADDRESS), 30);
    assert.equal(await recover({ open, installs: () => [{ dataDir: dir }], intervalMs: 5, verify: async () => true, store: () => 'stored' }), 'stored');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
