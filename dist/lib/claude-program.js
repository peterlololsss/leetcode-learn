// The `claude` program to start, for the leak judge and `learnctl study`. `claude` on PATH is not enough: npm on Windows
// puts only scripts there, which Node cannot start without a shell, and with the desktop app alone it is not on PATH.
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { hostProcess } from './host-process.js';

const WIN = process.platform === 'win32';

/** An absolute path of a file that can be started without a shell. */
function starts(file) {
  try {
    if (!path.isAbsolute(file) || !statSync(file).isFile()) return false;
    if (WIN) return /\.exe$/i.test(file);
    accessSync(file, constants.X_OK);
    return true;
  } catch { return false; }
}

/** `claude`, `claude.exe`, or the native installer's claude/versions/<version>; never the desktop app `Claude` or `node`. */
const isClaude = (file) => Boolean(file) && (WIN ? /[\\/]claude\.exe$/i : /\/(?:claude(?:\.exe)?|claude\/versions\/[^/]+)$/).test(file) && starts(file);

/** The program that npm's (or pnpm's) claude.cmd in this folder starts. */
function behindScript(dir) {
  try {
    const m = /"%(?:~dp0|dp0%)\\?([^"%]+\.exe)"/i.exec(readFileSync(path.join(dir, 'claude.cmd'), 'utf8'));
    return m && path.resolve(dir, m[1]);
  } catch { return null; }
}

function onPath(env) {
  const key = Object.keys(env).find((k) => k === 'PATH' || (WIN && k.toUpperCase() === 'PATH'));
  for (const entry of String(env[key] || '').split(path.delimiter)) {
    const dir = WIN ? entry.replaceAll('"', '') : entry;
    if (!path.isAbsolute(dir)) continue; // a relative entry would mean the learner's project folder
    const found = (WIN ? [path.join(dir, 'claude.exe'), behindScript(dir)] : [path.join(dir, 'claude')]).find((f) => f && starts(f));
    if (found) return found;
  }
  return null;
}

/**
 * The program's path, or null when there is none. The cheap places come first; the Claude Code that runs this hook comes
 * last, because on Windows only PowerShell can say where its program is. `known`: that program, recorded when learn mode began.
 */
export function claudeProgram(env = process.env, { known = null } = {}) {
  if (env.LEARNCTL_CLAUDE_BIN) return env.LEARNCTL_CLAUDE_BIN;
  for (const from of [() => env.CLAUDE_CODE_EXECPATH, () => onPath(env), () => known, () => hostProcess(env)?.program]) {
    const file = from();
    if (isClaude(file)) return file;
  }
  return null;
}
