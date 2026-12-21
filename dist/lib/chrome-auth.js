import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const ORIGIN = 'https://leetcode.com';
const LOGIN_URL = ORIGIN + '/accounts/login/';
const STATUS_URL = ORIGIN + '/graphql/';

function chromeMessage(socket, signal, subscribe, start = () => {}) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const listeners = new AbortController();
    const finish = (callback, value) => {
      listeners.abort();
      callback(value);
    };
    const receive = (value) => finish(resolve, value);
    const fail = () => finish(reject, new Error('Chrome connection did not complete.'));
    const options = { signal: listeners.signal };
    socket.addEventListener('error', fail, options);
    socket.addEventListener('close', fail, options);
    signal.addEventListener('abort', fail, options);
    subscribe(receive, fail, options);
    try { start(); } catch { fail(); }
  });
}

export async function connectChromeForRecovery({ signal }) {
  const activePort = path.join(os.homedir(), 'Library/Application Support/Google/Chrome/DevToolsActivePort');
  const [port, route] = (await readFile(activePort, { encoding: 'ascii', signal })).trim().split(/\r?\n/);
  if (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535 ||
      !/^\/devtools\/browser(?:\/[\w-]+)?$/.test(route)) throw new Error('Chrome debugging address unavailable.');

  signal.throwIfAborted();
  const socket = new WebSocket('ws://localhost:' + port + route);
  try {
    await chromeMessage(socket, signal, (receive, _fail, options) => socket.addEventListener('open', receive, options));
  } catch (error) {
    socket.close();
    throw error;
  }
  let id = 0;
  return {
    send(method, params, sessionId) {
      const request = { id: ++id, method, params, sessionId };
      return chromeMessage(socket, AbortSignal.timeout(5000), (receive, fail, options) => {
        socket.addEventListener('message', (event) => {
          let message;
          try { message = JSON.parse(event.data); } catch { return; }
          if (message.id !== request.id) return;
          if (message.error) fail();
          else receive(message.result);
        }, options);
      }, () => socket.send(JSON.stringify(request)));
    },
    close: () => socket.close(),
  };
}

function readyPage(value) {
  try {
    const url = new URL(value);
    return url.origin === ORIGIN && !url.pathname.startsWith('/accounts/');
  } catch { return false; }
}

/** Connect with Chrome's permission UI, then follow only the target created for this request. */
export async function recoverChromeSignIn({
  connect = connectChromeForRecovery, isActive, verify, store,
  signal = AbortSignal.timeout(5 * 60_000), intervalMs = 1000,
}) {
  let chrome;
  try {
    chrome = await connect({ signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]) });
  } catch {
    return 'no_connection';
  }
  try {
    if (signal.aborted || !isActive()) return 'cancelled';
    const { targetId } = await chrome.send('Target.createTarget', { url: LOGIN_URL, newWindow: true });
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
    let rejected;
    while (!signal.aborted && isActive()) {
      const { targetInfo } = await chrome.send('Target.getTargetInfo', { targetId });
      if (readyPage(targetInfo.url)) {
        const { cookies } = await chrome.send('Network.getCookies', { urls: [STATUS_URL] }, sessionId);
        const matching = cookies.filter(({ name, domain, secure, value }) =>
          name === 'LEETCODE_SESSION' && (domain === '.leetcode.com' || domain === 'leetcode.com') &&
          secure && !!value);
        const credential = matching.length === 1 ? matching[0].value : null;
        if (credential && credential !== rejected) {
          if (await verify(credential)) {
            const current = await chrome.send('Target.getTargetInfo', { targetId });
            if (signal.aborted || !isActive() || !readyPage(current.targetInfo.url)) return 'cancelled';
            return await store(credential) ? 'stored' : 'cancelled';
          }
          rejected = credential;
        }
      }
      await delay(intervalMs, undefined, { signal });
    }
    return signal.aborted ? 'expired' : 'cancelled';
  } catch {
    return signal.aborted ? 'expired' : 'unavailable';
  } finally {
    chrome.close();
  }
}
