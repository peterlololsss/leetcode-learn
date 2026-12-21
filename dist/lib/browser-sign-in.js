import { spawn } from 'node:child_process';

const LOGIN_PAGES = new Map([
  ['global', 'https://leetcode.com/accounts/login/'],
  ['cn', 'https://leetcode.cn/accounts/login/'],
]);

export function leetCodeSignInPage(site) {
  return LOGIN_PAGES.get(site);
}

export function launchChromeSignIn(site, { platform = process.platform, launch = spawn } = {}) {
  if (platform !== 'darwin' || site !== 'global') return Promise.resolve(false);

  return new Promise((resolve) => {
    // Chrome forwards this request to the ordinary browser session, even when other instances are open.
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const child = launch(chrome, ['--new-window', leetCodeSignInPage(site)], {
      detached: true, stdio: 'ignore',
    });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}
