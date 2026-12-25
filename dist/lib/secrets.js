// The LeetCode cookie lives in the system's own store (DESIGN §3.6): Keychain on macOS, a file only this Windows
// user can decrypt (DPAPI), the Secret Service on Linux. Only the tutor and learnctl read it, and it reaches only the
// upstream child's environment. It goes to every store program through stdin: never argv, a plain-text file, a log
// or the agent.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SERVICE = 'leetcode-learn';
const accountFor = (site) => site === 'cn' ? 'LEETCODE_SESSION_CN' : 'LEETCODE_SESSION';
/** The characters a cookie value may have. None of them can end or quote a `security -i` command. */
const COOKIE = /^[\w.%+\/=~-]{1,4096}$/;
/** `security -i` splits a longer line, stores the first part and prints the rest. */
const MAX_SECURITY_LINE = 4000;

// Fixed scripts: the cookie or its ciphertext arrives on stdin. .NET classes only, because cmdlets may not load when
// Claude Code was started from another PowerShell.
const PS_START = "$ErrorActionPreference='Stop';[void][Reflection.Assembly]::LoadWithPartialName('System.Security');";
const PROTECT = PS_START + "$b=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd());[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser')))";
const UNPROTECT = PS_START + "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());[Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')))";

const STORES = { darwin: keychain, win32: dpapiFile, linux: secretService };

/** This system's store: {problem(), read(account), write(account, value)}. Options are for tests. */
function storeFor({ platform = process.platform, env = process.env, run = spawnSync, service = SERVICE } = {}) {
  if (env.LEARNCTL_NO_KEYCHAIN === '1') return null;
  return STORES[platform]?.({ env, run, service }) ?? null;
}

function keychain({ env, run, service }) {
  const read = (account) => output(run('security', ['find-generic-password', '-s', service, '-a', account, '-w'],
    { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }));
  return {
    problem: () => null,
    read,
    write(account, value) {
      const line = `add-generic-password -U -s ${service} -a ${account} -w ${value}\n`;
      if (line.length > MAX_SECURITY_LINE) return false;
      const add = () => run('security', ['-i'], { env, input: line, stdio: ['pipe', 'ignore', 'ignore'], timeout: 20_000 }).status === 0;
      if (!add()) return false;
      if (read(account) === value) return true;
      // An item another program created keeps its old access list, so `security` may replace the value but not read it.
      run('security', ['delete-generic-password', '-s', service, '-a', account], { env, stdio: 'ignore', timeout: 20_000 });
      return add();
    },
  };
}

/** The last decrypted file by path, so that a lookup before every upstream call does not start PowerShell. */
const decrypted = new Map();

function dpapiFile({ env, run }) {
  const powershell = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // Not under AppData: Windows can give a packaged app its own copy of that folder.
  const fileFor = (account) => path.join(env.USERPROFILE || os.homedir(), '.leetcode-learn', account + '.dpapi');
  const childEnv = Object.fromEntries(Object.entries(env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
  const script = (text, input) => output(run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', text],
    { env: childEnv, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 60_000, windowsHide: true })); // the first PowerShell after a boot is slow
  return {
    problem: () => existsSync(powershell) ? null : 'no_store',
    read(account) {
      const file = fileFor(account);
      let ciphertext;
      try { ciphertext = readFileSync(file, 'utf8'); } catch { return null; }
      if (decrypted.get(file)?.ciphertext !== ciphertext) {
        const value = script(UNPROTECT, ciphertext);
        if (!value) return null;
        decrypted.set(file, { ciphertext, value });
      }
      return decrypted.get(file).value;
    },
    write(account, value) {
      const ciphertext = script(PROTECT, value);
      if (!ciphertext) return false;
      const file = fileFor(account);
      const next = `${file}.${process.pid}.tmp`;
      try {
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(next, ciphertext, { mode: 0o600 });
        renameSync(next, file);
        return true;
      } catch {
        rmSync(next, { force: true });
        return false;
      }
    },
  };
}

function secretService({ env, run, service }) {
  const lookup = (account, options) => run('secret-tool', ['lookup', 'service', service, 'key', account],
    { env, encoding: 'utf8', ...options });
  return {
    problem() {
      const r = lookup('probe', { stdio: ['ignore', 'ignore', 'pipe'], timeout: 1500 });
      if (r.error?.code === 'ETIMEDOUT') return null; // a keyring waiting to be unlocked
      // "Not found" is exit 1 without a message; a missing program or keyring is anything else.
      return r.error || r.stderr?.trim() ? 'no_store' : null;
    },
    read: (account) => output(lookup(account, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 })),
    write: (account, value) => run('secret-tool', ['store', `--label=${service} ${account}`, 'service', service, 'key', account],
      { env, input: value, stdio: ['pipe', 'ignore', 'ignore'], timeout: 60_000 }).status === 0, // time to unlock the keyring
  };
}

const output = (r) => (r.status === 0 && r.stdout?.trim()) || null;

/** Read the cookie, or null when none is stored or this computer has no store. */
export function readCookie(site = 'global', options) {
  return storeFor(options)?.read(accountFor(site)) ?? null;
}

export function hasCookie(site, options) {
  return readCookie(site, options) !== null;
}

/** Why a cookie cannot be saved on this computer: 'no_store', or null when it can. */
export function storeProblem(options) {
  const store = storeFor(options);
  return store ? store.problem() : 'no_store';
}

/** Store or replace the cookie. @returns {boolean} true only when it reads back unchanged */
export function storeCookie(site, value, options) {
  const store = storeFor(options);
  if (!store || !COOKIE.test(value)) return false;
  return store.write(accountFor(site), value) && store.read(accountFor(site)) === value;
}
