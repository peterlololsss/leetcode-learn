import { setTimeout as delay } from 'node:timers/promises';
import { chromeInstalls, debuggingAddress, leetCodeSignInPage, startChrome, SITES } from './browser-sign-in.js';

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

/** Open Chrome's debugging socket. While Chrome asks the learner, this stays pending. */
export async function openChrome({ port, route }, signal) {
  signal.throwIfAborted();
  const socket = new WebSocket('ws://127.0.0.1:' + port + route);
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

/** Try until Chrome answers, for as long as the request lasts. @returns the connection, 'declined' or 'closed' */
async function connectToChrome({ installs, start, open, signal, intervalMs, answerMs, closedMs }) {
  let started = null;
  while (true) {
    signal.throwIfAborted();
    const [install] = installs();
    let address = null;
    try { address = debuggingAddress(install); } catch { /* the notice told the learner what to turn on */ }
    if (address) {
      const asked = Date.now();
      try {
        return await open(address, signal);
      } catch {
        signal.throwIfAborted();
        // The WebSocket API hides why Chrome refused, but nobody answers its question this fast: Chrome is closed (it
        // leaves the file behind) or has no window. A key press can refuse as fast; then Chrome only asks again.
        if (Date.now() - asked >= answerMs) return 'declined';
        if (started === null) {
          started = Date.now();
          await start(install);
        } else if (Date.now() - started >= closedMs) return 'closed';
      }
    }
    await delay(intervalMs, undefined, { signal });
  }
}

/**
 * Connect with Chrome's permission UI, then follow only the target created for this request.
 * `store` answers 'stored', 'cancelled' or 'store_failed'. `signal` ends the request.
 * @returns {Promise<'stored'|'cancelled'|'expired'|'declined'|'closed'|'interrupted'|'failed'|'store_failed'>}
 */
export async function recoverChromeSignIn({
  site, isActive, verify, store, signal,
  installs = chromeInstalls, start = startChrome, open = openChrome,
  intervalMs = 1000, answerMs = 1000, closedMs = 30_000,
}) {
  const origin = SITES[site];
  const host = new URL(origin).hostname;
  const readyPage = (value) => {
    try {
      const url = new URL(value);
      return url.origin === origin && !url.pathname.startsWith('/accounts/');
    } catch { return false; }
  };
  const stopped = () => isActive() ? 'expired' : 'cancelled';
  let chrome;
  try {
    chrome = await connectToChrome({ installs, start, open, signal, intervalMs, answerMs, closedMs });
    if (typeof chrome === 'string') return chrome;
    if (!isActive()) return 'cancelled';
    const { targetId } = await chrome.send('Target.createTarget', { url: leetCodeSignInPage(site), newWindow: true });
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
    const onSite = async () => readyPage((await chrome.send('Target.getTargetInfo', { targetId })).targetInfo.url);
    let rejected;
    while (!signal.aborted && isActive()) {
      if (await onSite()) {
        const { cookies } = await chrome.send('Network.getCookies', { urls: [origin + '/graphql/'] }, sessionId);
        const matching = cookies.filter(({ name, domain, secure, value }) =>
          name === 'LEETCODE_SESSION' && (domain === '.' + host || domain === host) && secure && !!value);
        const credential = matching.length === 1 ? matching[0].value : null;
        if (credential && credential !== rejected) {
          let accepted;
          try { accepted = await verify(credential); } catch { return signal.aborted ? stopped() : 'failed'; }
          if (!accepted) rejected = credential;
          else if (await onSite()) return signal.aborted || !isActive() ? stopped() : await store(credential);
        }
      }
      await delay(intervalMs, undefined, { signal });
    }
    return stopped();
  } catch {
    return signal.aborted ? stopped() : 'interrupted';
  } finally {
    if (typeof chrome === 'object') chrome.close();
  }
}
