// The LeetCode cookie lives in the OS keychain (DESIGN §3.6). It is read by the tutor only and passed
// only into the upstream child's environment: never argv, never a file, never a log, never the agent.
import { execFileSync, spawnSync } from 'node:child_process';

const SERVICE = 'leetcode-learn';
const ACCOUNT = 'LEETCODE_SESSION';

/** Read the cookie, or null when none is stored or no keychain is available. */
export function readCookie() {
  try {
    if (process.platform === 'darwin') {
      return execFileSync('security', ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
    }
    if (process.platform === 'linux') {
      return execFileSync('secret-tool', ['lookup', 'service', SERVICE, 'key', ACCOUNT], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
    }
  } catch { /* not stored */ }
  return null;
}

/**
 * Store or rotate the cookie with the platform tool, which prompts for it with hidden input, so the
 * value never passes through argv, this process or a shell history.
 * @returns {boolean} true on success
 */
export function storeCookieInteractive() {
  if (process.platform === 'darwin') {
    const r = spawnSync('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', ACCOUNT, '-w'], { stdio: 'inherit' });
    return r.status === 0;
  }
  if (process.platform === 'linux') {
    const r = spawnSync('secret-tool', ['store', '--label=leetcode-learn LEETCODE_SESSION', 'service', SERVICE, 'key', ACCOUNT], { stdio: 'inherit' });
    return r.status === 0;
  }
  return false;
}

export function hasCookie() {
  return readCookie() !== null;
}
