// Shared helpers for the learnctl tests: a temp LEARN_HOME per test, a hermetic environment (no real
// keychain, no real ~/.claude.json, no real claude, no network), and a CLI runner.
import { mkdtempSync, rmSync, writeFileSync, chmodSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..', '..');
export const LEARNCTL = path.join(ROOT, 'dist', 'learnctl.js');
export const MOCK = path.join(ROOT, 'test', 'mock', 'leetcode-mock.js');

/** A fresh sandbox: {dir, home, env, run(args, extraEnv), cleanup()}. */
export function sandbox() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'learnctl-test-'));
  const home = path.join(dir, 'learn-home');
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: path.join(dir, 'user-home'), USERPROFILE: path.join(dir, 'user-home'),
    LEARN_HOME: home,
    LEARNCTL_NO_KEYCHAIN: '1',
    LEARNCTL_CLAUDE_JSON: path.join(dir, 'claude.json'),
    LEARNCTL_CLAUDE_BIN: path.join(dir, 'no-such-claude'),
    LEARNCTL_NOTIFY_DRY: '1',
  };
  const run = (args, extra = {}) => {
    const r = spawnSync(process.execPath, [LEARNCTL, ...args], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 120_000 });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const cleanup = () => {
    // launch copies are read-only files; their directories stay writable, so rm works
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, home, env, run, cleanup };
}

/** init against the mock upstream; asserts success. */
export function initHome(sb, extra = []) {
  const r = sb.run(['init', '--upstream', MOCK, ...extra]);
  if (r.code !== 0) throw new Error(`init failed (${r.code}): ${r.err}${r.out}`);
  return r;
}

/** Every file under dir (relative paths). */
export function listFiles(dir, rel = '') {
  const out = [];
  for (const name of readdirSync(path.join(dir, rel))) {
    const r = rel ? path.join(rel, name) : name;
    const st = statSync(path.join(dir, r));
    if (st.isDirectory()) out.push(...listFiles(dir, r));
    else out.push(r);
  }
  return out;
}

export { writeFileSync, chmodSync };
