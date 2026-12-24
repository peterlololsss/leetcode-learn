// A computer of this platform inside one temp folder: a fake `security` or `secret-tool` (Windows uses its real DPAPI
// store, whose file lands in the folder), a Chrome install that cannot open a window, and a server that speaks enough
// of Chrome's debugging protocol. The real credential store, Chrome profile and Chrome are out of reach.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Where Chrome lives on each platform, under one folder that stands for the whole computer. */
export const INSTALL_LAYOUT = {
  darwin: (dir) => ({
    env: { HOME: dir },
    program: path.join(dir, 'Applications', 'Google Chrome.app', 'fixture'),
    dataDir: path.join(dir, 'Library', 'Application Support', 'Google', 'Chrome'),
  }),
  win32: (dir) => ({
    env: { ProgramFiles: path.join(dir, 'Program Files'), LOCALAPPDATA: path.join(dir, 'Local') },
    program: path.join(dir, 'Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    dataDir: path.join(dir, 'Local', 'Google', 'Chrome', 'User Data'),
  }),
  linux: (dir) => ({
    env: { HOME: dir, PATH: dir, DISPLAY: ':0' },
    program: path.join(dir, 'google-chrome-stable'),
    dataDir: path.join(dir, '.config', 'google-chrome'),
  }),
};

/** @returns {{env, saved(), started()}} the environment, the raw saved cookie (null on Windows), and how often Chrome was started */
export function fakeSystem(dir) {
  const cookieFile = path.join(dir, 'fixture-cookie');
  const startLog = path.join(dir, 'chrome-started');
  const program = (name, lines) => writeFileSync(path.join(dir, name), ['#!/bin/sh', ...lines].join('\n'), { mode: 0o700 });
  if (process.platform !== 'win32') {
    program('security', ['case "$1" in',
      '  -i) read -r line; printf %s "${line##* -w }" > "' + cookieFile + '" ;;',
      '  delete-generic-password) rm -f "' + cookieFile + '" ;;',
      '  *) cat "' + cookieFile + '" ;;', 'esac']);
    program('secret-tool', ['case "$1" in',
      '  store) cat > "' + cookieFile + '" ;;',
      '  *) cat "' + cookieFile + '" 2>/dev/null ;;', 'esac']);
    for (const name of ['open', 'google-chrome-stable']) program(name, ['echo started >> "' + startLog + '"']);
  }
  const layout = INSTALL_LAYOUT[process.platform](dir);
  mkdirSync(layout.dataDir, { recursive: true });
  if (process.platform !== 'linux') {
    mkdirSync(path.dirname(layout.program), { recursive: true });
    writeFileSync(layout.program, '');
  }
  const system = Object.fromEntries(['SystemRoot', 'TEMP', 'TMP'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  return {
    env: { ...system, ...layout.env, PATH: dir + path.delimiter + process.env.PATH, HOME: dir, USERPROFILE: dir },
    portFile: path.join(layout.dataDir, 'DevToolsActivePort'),
    saved: () => existsSync(cookieFile) ? readFileSync(cookieFile, 'utf8') : null,
    save: (value) => writeFileSync(cookieFile, value),
    started: () => existsSync(startLog) ? readFileSync(startLog, 'utf8').trim().split('\n').length : 0,
  };
}

/**
 * Chrome's debugging server. `answer`: 'allow', 'never' (the learner does not answer) or 'refuse' (no window).
 * The window it opens is signed in to `site` with `cookie`.
 */
export async function fakeChrome({ cookie, origin = 'https://leetcode.com', answer = 'allow' }) {
  const sockets = new Set();
  const calls = [];
  const chrome = { calls, asked: 0, answer };
  const results = {
    'Target.createTarget': () => ({ targetId: 'opened-window' }),
    'Target.attachToTarget': () => ({ sessionId: 'opened-session' }),
    'Target.getTargetInfo': () => ({ targetInfo: { url: origin + '/' } }),
    'Network.getCookies': () => ({ cookies: [{ name: 'LEETCODE_SESSION', domain: '.' + new URL(origin).hostname, secure: true, value: cookie }] }),
  };
  const server = createServer();
  server.on('connection', (s) => { sockets.add(s); s.on('error', () => {}); s.on('close', () => sockets.delete(s)); });
  server.on('upgrade', (request, socket) => {
    chrome.asked++;
    if (chrome.answer === 'refuse') return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    if (chrome.answer === 'never') return undefined;
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 6) {
        const long = (buffer[1] & 0x7f) === 126;
        const start = long ? 4 : 2;
        const length = long ? buffer.readUInt16BE(2) : buffer[1] & 0x7f;
        const end = start + 4 + length;
        if (buffer.length < end) return;
        const mask = buffer.subarray(start, start + 4);
        const text = buffer.subarray(start + 4, end).map((b, i) => b ^ mask[i % 4]);
        const opcode = buffer[0] & 0x0f;
        buffer = buffer.subarray(end);
        if (opcode === 8) { socket.end(Buffer.from([0x88, 0])); return; }
        if (opcode !== 1) continue;
        const { id, method, params } = JSON.parse(Buffer.from(text).toString());
        calls.push([method, params]);
        const reply = Buffer.from(JSON.stringify({ id, result: results[method]() }));
        const head = reply.length < 126 ? Buffer.from([0x81, reply.length]) : Buffer.from([0x81, 126, reply.length >> 8, reply.length & 0xff]);
        socket.write(Buffer.concat([head, reply]));
      }
    });
    return undefined;
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  chrome.address = `${server.address().port}\n/devtools/browser/fixture\n`;
  chrome.drop = () => { for (const s of sockets) s.destroy(); };
  chrome.close = () => { chrome.drop(); return new Promise((resolve) => { server.close(resolve); }); };
  return chrome;
}
