// What the Chrome sign-in needs from this computer (DESIGN §3.6): where Chrome is, how to start it, whether it can
// work here, and what the learner is told.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { storeProblem } from './secrets.js';

export const SITES = { global: 'https://leetcode.com', cn: 'https://leetcode.cn' };

export function leetCodeSignInPage(site) {
  return SITES[site] && SITES[site] + '/accounts/login/';
}

const portFile = (install) => path.join(install.dataDir, 'DevToolsActivePort');

const INSTALLS = {
  darwin(env) {
    const home = env.HOME || os.homedir();
    const app = ['/Applications', path.join(home, 'Applications')].some((dir) => existsSync(path.join(dir, 'Google Chrome.app')));
    // Through `open`, Chrome is not a child of the app that runs Claude Code.
    return app ? [{ command: 'open', args: ['-b', 'com.google.Chrome'], dataDir: path.join(home, 'Library', 'Application Support', 'Google', 'Chrome') }] : [];
  },
  win32(env) {
    const local = env.LOCALAPPDATA || path.join(env.USERPROFILE || os.homedir(), 'AppData', 'Local');
    return [env.ProgramFiles, env['ProgramFiles(x86)'], local].filter(Boolean)
      .map((dir) => path.join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')).filter((exe) => existsSync(exe))
      .map((command) => ({ command, args: [], dataDir: path.join(local, 'Google', 'Chrome', 'User Data') }));
  },
  linux(env) {
    if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return [];
    const config = env.CHROME_CONFIG_HOME || env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config');
    const onPath = (name) => (env.PATH || '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, name)).find((file) => existsSync(file));
    const find = (names, profile) => {
      const command = names.map(onPath).find(Boolean);
      return command ? [{ command, args: [], dataDir: path.join(config, profile) }] : [];
    };
    const chrome = find(['google-chrome-stable', 'google-chrome'], 'google-chrome');
    if (!chrome.length && existsSync('/opt/google/chrome/chrome')) {
      chrome.push({ command: '/opt/google/chrome/chrome', args: [], dataDir: path.join(config, 'google-chrome') });
    }
    return [...chrome, ...find(['chromium', 'chromium-browser'], 'chromium')];
  },
};

/** The Chrome installs of this computer as {command, args, dataDir}; one that has allowed connections comes first. */
export function chromeInstalls({ platform = process.platform, env = process.env } = {}) {
  const installs = INSTALLS[platform]?.(env) ?? [];
  return [...installs.filter((i) => existsSync(portFile(i))), ...installs.filter((i) => !existsSync(portFile(i)))];
}

/** Chrome's own note of its debugging address: {port, route}. Throws when it cannot be read or is not one. */
export function debuggingAddress(install) {
  const [port, route] = readFileSync(portFile(install), 'ascii').trim().split(/\r?\n/);
  if (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535 ||
      !/^\/devtools\/browser(?:\/[\w-]+)?$/.test(route)) throw new Error('Chrome debugging address unavailable.');
  return { port, route };
}

/**
 * What the sign-in can do on this computer now. Cheap: it runs inside a hook.
 * @returns {'ready'|'setup'|'blocked'|'no_chrome'|'no_store'}
 */
export function signInPlan({ platform = process.platform, env = process.env, run } = {}) {
  if (storeProblem({ platform, env, run })) return 'no_store';
  const [install] = chromeInstalls({ platform, env });
  if (!install) return 'no_chrome';
  try {
    debuggingAddress(install);
    return 'ready';
  } catch (error) {
    return platform === 'darwin' && ['EPERM', 'EACCES'].includes(error.code) ? 'blocked' : 'setup';
  }
}

/** Start Chrome, or bring the running one forward. Resolves to whether the program started. */
export function startChrome({ command, args }, { launch = spawn } = {}) {
  return new Promise((resolve) => {
    const child = launch(command, args, { detached: true, stdio: 'ignore' });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}

/** How the last attempt ended, by outcome of the helper (auth-refresh.js endAttempt) or state of the request. */
export const PROBLEMS = {
  declined: "Last time, Chrome's request was not allowed, or was not answered in time.",
  closed: 'Last time, Chrome did not answer. Check that remote debugging is still on at chrome://inspect/#remote-debugging.',
  interrupted: 'Last time, the sign-in window closed before the sign-in was finished.',
  expired: 'Last time, the sign-in was not finished in time.',
  failed: 'Last time, the new sign-in could not be checked. Your connection or LeetCode may be down.',
  store_failed: 'You signed in, but the new sign-in could not be saved on this computer.',
  rejected: 'LeetCode did not accept the saved sign-in.',
  unavailable: 'The tutor could not reach LeetCode to check the sign-in.',
};

const AGAIN = 'LeetCode needs you to sign in again';

/**
 * The learner's notice for a blocked Run or Submit. `plan` is signInPlan's, or 'off' when the learner turned Chrome off.
 * `strict`: a `learnctl study` session, which has no plugin options.
 */
export function signInNotice({ plan, problem, site, command, platform = process.platform, strict = false }) {
  const page = leetCodeSignInPage(site);
  const option = strict ? '' : ` Sign in at ${page}, put the cookie in the plugin's LeetCode session cookie option, and reload the plugin.`
    + ' Claude Code then keeps it in a file in your home folder.';
  const text = {
    ready: `${AGAIN}. In Chrome, click Allow, then sign in in the window that opens. After that, ask for the Run or Submit again.`,
    setup: `${AGAIN}. First, in Chrome, open chrome://inspect/#remote-debugging and turn on remote debugging. You do this once. `
      + 'Then click Allow and sign in in the window that opens. After that, ask for the Run or Submit again.',
    blocked: `${AGAIN}, but macOS is blocking access to Chrome. In System Settings > Privacy & Security > Files & Folders, `
      + 'turn on Google Chrome under Claude Code (not Claude) in the desktop app, or under your terminal. Then click Allow in Chrome and sign in in the window that opens. '
      + 'After that, ask for the Run or Submit again.',
    no_chrome: `${AGAIN}, and Chrome was not found or cannot open here. Sign in at ${page} in any browser, then save the sign-in with this command:`,
    off: `${AGAIN}. Sign in at ${page}, then save the sign-in with this command:`,
    no_store: platform === 'win32'
      ? `${AGAIN}, but Windows PowerShell is not available to save it.${option}`
      : `${AGAIN}, but this computer has no keyring to save it in. Install secret-tool (package libsecret-tools on Debian and Ubuntu), `
        + `unlock your keyring, and ask for the Run or Submit again.${option && ' Or:' + option}`,
  }[plan];
  const tail = plan === 'no_store' ? '' : ['no_chrome', 'off'].includes(plan) ? '\n' + command : "\nWithout Chrome's help, use:\n" + command;
  return [PROBLEMS[problem], text].filter(Boolean).join(' ') + tail;
}
