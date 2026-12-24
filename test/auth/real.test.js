// Off unless asked for: this platform's real credential store and real Chrome, with fake values only.
//   LEARN_REAL_STORE=1   one round trip under a service name of its own (on Windows a folder of its own), removed after
//   LEARN_REAL_CHROME=1  headless Chrome with a throwaway profile, a fake cookie and no network
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromeInstalls, debuggingAddress } from '../../dist/lib/browser-sign-in.js';
import { openChrome, recoverChromeSignIn } from '../../dist/lib/chrome-auth.js';
import { readCookie, storeCookie, storeProblem } from '../../dist/lib/secrets.js';

const off = (name) => process.env[name] !== '1' && `set ${name}=1 to run it`;

test('the real store of this computer keeps and replaces a fake cookie', { skip: off('LEARN_REAL_STORE'), timeout: 180_000 }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-store-'));
  const service = `leetcode-learn-test-${process.pid}`;
  const calls = [];
  let hide = false;
  // `hide`: the first read-back fails, as for an item made by another program, without the box macOS would show.
  const run = (command, args, options) => {
    calls.push(args[0]);
    if (hide && args[0] === 'find-generic-password') { hide = false; return { status: 1, stdout: '' }; }
    return spawnSync(command, args, options);
  };
  const options = { service, run, env: { ...process.env, USERPROFILE: dir } };
  try {
    assert.equal(storeProblem(options), null);
    assert.equal(readCookie('global', options), null);
    for (const value of ['fixture.short', 'fixture.' + 'aZ9_%+/=~-'.repeat(350), 'fixture.again']) {
      assert.equal(storeCookie('global', value, options), true);
      assert.equal(readCookie('global', options), value);
    }
    if (process.platform === 'darwin') {
      hide = true;
      calls.length = 0;
      assert.equal(storeCookie('global', 'fixture.remade', options), true);
      assert.deepEqual(calls, ['-i', 'find-generic-password', 'delete-generic-password', '-i', 'find-generic-password']);
      assert.equal(readCookie('global', options), 'fixture.remade');
    }
    assert.equal(readCookie('cn', options), null, 'each site has its own entry');
  } finally {
    if (process.platform === 'darwin') spawnSync('security', ['delete-generic-password', '-s', service, '-a', 'LEETCODE_SESSION'], { stdio: 'ignore' });
    if (process.platform === 'linux') spawnSync('secret-tool', ['clear', 'service', service, 'key', 'LEETCODE_SESSION'], { stdio: 'ignore' });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('real Chrome: the helper opens one window and takes only the cookie of its site', { skip: off('LEARN_REAL_CHROME'), timeout: 120_000 }, async () => {
  const command = process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : chromeInstalls({ env: process.platform === 'linux' ? { ...process.env, DISPLAY: process.env.DISPLAY || ':0' } : process.env })[0]?.command;
  assert.ok(command && existsSync(command), 'Chrome is installed');
  const dataDir = mkdtempSync(path.join(tmpdir(), 'll-profile-'));
  const chrome = spawn(command, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dataDir}`, '--host-resolver-rules=MAP * ~NOTFOUND',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--use-mock-keychain', '--password-store=basic',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'about:blank'], { stdio: 'ignore' });
  const install = { dataDir };
  try {
    for (let i = 0; i < 300; i++) { try { debuggingAddress(install); break; } catch { await delay(100); } }
    const signal = AbortSignal.timeout(60_000);
    const learner = await openChrome(debuggingAddress(install), signal);
    const cookies = [['https://leetcode.com', '.leetcode.com', 'fixture.com'], ['https://leetcode.cn', '.leetcode.cn', 'fixture.cn']]
      .map(([url, domain, value]) => ({ url, domain, value, name: 'LEETCODE_SESSION', secure: true, httpOnly: true }));
    await learner.send('Storage.setCookies', { cookies });
    for (const [site, origin] of [['global', 'https://leetcode.com'], ['cn', 'https://leetcode.cn']]) {
      const pages = async () => (await learner.send('Target.getTargets', {})).targetInfos.filter((t) => t.type === 'page');
      const before = (await pages()).map((t) => t.targetId);
      const seen = [];
      const stored = [];
      const recovery = recoverChromeSignIn({
        site, signal, isActive: () => true, installs: () => [install], start: () => assert.fail('it is running'), intervalMs: 100,
        verify: async (value) => { seen.push(value); return true; }, store: (value) => { stored.push(value); return 'stored'; },
      });
      // The learner signs in: the window leaves the sign-in page.
      let opened = [];
      for (let i = 0; i < 100 && !opened.length; i++) { await delay(100); opened = (await pages()).filter((t) => !before.includes(t.targetId)); }
      assert.equal(opened.length, 1);
      await delay(500);
      assert.deepEqual(seen, [], 'nothing is read on the sign-in page');
      const { sessionId } = await learner.send('Target.attachToTarget', { targetId: opened[0].targetId, flatten: true });
      await learner.send('Page.navigate', { url: origin + '/problemset/' }, sessionId);
      assert.equal(await recovery, 'stored');
      const own = 'fixture.' + (site === 'cn' ? 'cn' : 'com');
      assert.deepEqual(stored, [own]);
      // Without a network the page fails to load, and Chrome then reports an empty address for a moment. The helper
      // checks again before it saves, so the same value may be read twice, but never one of the other site.
      assert.deepEqual([...new Set(seen)], [own]);
    }
    assert.ok(readFileSync(path.join(dataDir, 'DevToolsActivePort'), 'ascii'));
    await learner.send('Browser.close', {}).catch(() => {});
    learner.close();
  } finally {
    chrome.kill();
    if (chrome.exitCode === null && chrome.signalCode === null) await once(chrome, 'exit');
    // Chrome's other processes may still write for a moment. rmSync's own retries do not look for new files.
    for (let left = 40; ; left--) {
      try { rmSync(dataDir, { recursive: true, force: true }); break; } catch (error) { if (!left) throw error; }
      await delay(250);
    }
  }
});
