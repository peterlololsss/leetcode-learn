// The cookie store of every platform, with a fake program runner: nothing here reaches a real store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hasCookie, readCookie, storeCookie, storeProblem } from '../../dist/lib/secrets.js';

const COOKIE = 'fixture.' + 'a'.repeat(900);
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
const failed = { status: 1, stdout: '', stderr: '' };

/** Records every call and answers with `reply`. The cookie may appear only in a call's input. */
function runner(reply) {
  const calls = [];
  const run = (command, args, options) => {
    assert.ok(![command, ...args].some((a) => a.includes('fixture')), 'never in argv');
    assert.ok(!JSON.stringify(options.env).includes('fixture.'), 'never in the environment');
    calls.push({ command, args, options });
    return reply({ command, args, options }, calls.length);
  };
  return { calls, run };
}

test('macOS: `security` gets the cookie on stdin and it is read back', () => {
  let kept = null;
  const { calls, run } = runner(({ args, options }) => {
    if (args[0] !== '-i') return kept ? ok(kept + '\n') : failed;
    kept = options.input.split(' -w ')[1].trim();
    return ok();
  });
  const options = { platform: 'darwin', env: {}, run };
  assert.equal(readCookie('cn', options), null);
  assert.equal(storeCookie('cn', COOKIE, options), true);
  assert.equal(readCookie('cn', options), COOKIE);
  assert.equal(hasCookie('cn', options), true);
  assert.equal(storeProblem(options), null);
  assert.ok(calls.every((c) => c.command === 'security'));
  const write = calls.find((c) => c.args[0] === '-i');
  assert.deepEqual(write.args, ['-i']);
  assert.equal(write.options.input, `add-generic-password -U -s leetcode-learn -a LEETCODE_SESSION_CN -w ${COOKIE}\n`);
  assert.deepEqual(write.options.stdio, ['pipe', 'ignore', 'ignore'], 'its output could repeat the cookie');
  assert.deepEqual(calls[0].args, ['find-generic-password', '-s', 'leetcode-learn', '-a', 'LEETCODE_SESSION_CN', '-w']);
  assert.equal(calls.some((c) => c.args[0] === 'delete-generic-password'), false);
});

test('macOS: an item that another program created is made again when it cannot be read back', () => {
  let item = { value: 'old', readable: false };
  const { calls, run } = runner(({ args, options }) => {
    if (args[0] === '-i') { item = { value: options.input.split(' -w ')[1].trim(), readable: item?.readable ?? true }; return ok(); }
    if (args[0] === 'delete-generic-password') { item = null; return ok(); }
    return item?.readable ? ok(item.value) : failed;
  });
  assert.equal(storeCookie('global', COOKIE, { platform: 'darwin', env: {}, run }), true);
  assert.deepEqual(calls.map((c) => c.args[0]), ['-i', 'find-generic-password', 'delete-generic-password', '-i', 'find-generic-password']);
});

test('macOS: a refused write deletes nothing, and a second mismatch is a failure', () => {
  const refused = runner(() => failed);
  assert.equal(storeCookie('global', COOKIE, { platform: 'darwin', env: {}, run: refused.run }), false);
  assert.deepEqual(refused.calls.map((c) => c.args[0]), ['-i']);
  const wrong = runner(({ args }) => ok(args[0] === 'find-generic-password' ? 'cut' : ''));
  assert.equal(storeCookie('global', COOKIE, { platform: 'darwin', env: {}, run: wrong.run }), false);
});

test('a value that is not a cookie, or too long for the store, never starts a program', () => {
  const { calls, run } = runner(() => ok());
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const bad of ['', 'a b', 'a"b', "a'b", 'a\nb', 'a;b', 'a\\b', 'a'.repeat(4097)]) {
      assert.equal(storeCookie('global', bad, { platform, env: {}, run }), false, platform);
    }
  }
  assert.equal(storeCookie('global', 'a'.repeat(3990), { platform: 'darwin', env: {}, run }), false);
  assert.equal(calls.length, 0);
});

test('Linux: `secret-tool` gets the cookie on stdin', () => {
  let kept = '';
  const { calls, run } = runner(({ args, options }) => {
    if (args[0] === 'store') kept = options.input;
    return ok(kept);
  });
  const options = { platform: 'linux', env: {}, run };
  assert.equal(storeCookie('global', COOKIE, options), true);
  assert.equal(calls[0].command, 'secret-tool');
  assert.deepEqual(calls[0].args, ['store', '--label=leetcode-learn LEETCODE_SESSION', 'service', 'leetcode-learn', 'key', 'LEETCODE_SESSION']);
  assert.equal(calls[0].options.input, COOKIE);
  assert.deepEqual(calls[1].args, ['lookup', 'service', 'leetcode-learn', 'key', 'LEETCODE_SESSION']);
  assert.equal(storeCookie('global', COOKIE, { ...options, run: runner(({ args }) => ok(args[0] === 'lookup' ? 'other' : '')).run }), false);
});

test('Linux: a missing program or keyring is `no_store`; not found and a locked keyring are not', () => {
  const problem = (r) => storeProblem({ platform: 'linux', env: {}, run: runner(() => r).run });
  assert.equal(problem({ status: 1, stderr: '' }), null);
  assert.equal(problem({ status: null, stderr: '', error: { code: 'ETIMEDOUT' } }), null);
  assert.equal(problem({ status: null, error: { code: 'ENOENT' } }), 'no_store');
  assert.equal(problem({ status: 1, stderr: 'secret-tool: Cannot autolaunch D-Bus' }), 'no_store');
});

test('Windows: PowerShell encrypts stdin to a file of this user, and an unchanged file is decrypted once', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-dpapi-'));
  try {
    const env = { SystemRoot: path.join(dir, 'Windows'), USERPROFILE: path.join(dir, 'user'), psModulePath: 'x', LOCALAPPDATA: path.join(dir, 'local') };
    const powershell = path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const { calls, run } = runner(({ args, options }) => ok(args.at(-1).includes('::Protect(')
      ? Buffer.from(options.input).toString('base64') : Buffer.from(options.input, 'base64').toString()));
    const options = { platform: 'win32', env, run };
    assert.equal(storeProblem(options), 'no_store');
    mkdirSync(path.dirname(powershell), { recursive: true });
    writeFileSync(powershell, '');
    assert.equal(storeProblem(options), null);

    assert.equal(readCookie('global', options), null);
    assert.equal(calls.length, 0, 'no file, no PowerShell');
    assert.equal(storeCookie('global', COOKIE, options), true);
    const file = path.join(env.USERPROFILE, '.leetcode-learn', 'LEETCODE_SESSION.dpapi');
    assert.equal(readFileSync(file, 'utf8'), Buffer.from(COOKIE).toString('base64'));
    assert.equal(existsSync(env.LOCALAPPDATA), false, 'nothing under AppData');
    assert.deepEqual(calls.map((c) => c.command), [powershell, powershell]);
    assert.deepEqual(calls[0].args.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']);
    assert.equal('psModulePath' in calls[0].options.env, false);
    assert.equal(calls[0].options.windowsHide, true);

    for (let i = 0; i < 3; i++) assert.equal(readCookie('global', options), COOKIE);
    assert.equal(calls.length, 2, 'the same ciphertext is not decrypted again');
    writeFileSync(file, Buffer.from('fixture.other').toString('base64'));
    assert.equal(readCookie('global', options), 'fixture.other');
    assert.equal(calls.length, 3);

    assert.equal(storeCookie('global', COOKIE, { ...options, run: () => failed }), false);
    assert.equal(readCookie('global', options), 'fixture.other', 'a failed write leaves the old file');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an unknown system and LEARNCTL_NO_KEYCHAIN=1 have no store and start nothing', () => {
  const { calls, run } = runner(() => ok(COOKIE));
  for (const options of [{ platform: 'freebsd', env: {}, run }, { platform: 'darwin', env: { LEARNCTL_NO_KEYCHAIN: '1' }, run }]) {
    assert.equal(storeProblem(options), 'no_store');
    assert.equal(readCookie('global', options), null);
    assert.equal(storeCookie('global', COOKIE, options), false);
  }
  assert.equal(calls.length, 0);
});
