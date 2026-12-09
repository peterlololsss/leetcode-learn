import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { serveStdio, PROTOCOL_VERSION } from '../../dist/lib/mcp.js';

/** In-process server over PassThrough streams; returns a tiny line-based driver. */
function harness(extra = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const logs = [];
  const lines = [];
  const waiters = [];
  let buf = '';
  output.setEncoding('utf8');
  output.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      lines.push(line);
      waiters.shift()?.();
    }
  });
  const srv = serveStdio({
    name: 'dummy',
    version: '9.9.9',
    instructions: 'be nice',
    tools: [{ name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: { x: { type: 'string' } } } }, { name: 'boom', description: 'throws', inputSchema: { type: 'object' } }],
    onCall: async (name, args) => {
      if (name === 'boom') throw new Error('kaboom');
      return { content: [{ type: 'text', text: `echo:${args.x}` }] };
    },
    log: (level, msg) => logs.push([level, msg]),
    input,
    output,
    ...extra,
  });
  const next = async () => {
    if (!lines.length) await new Promise((r) => waiters.push(r));
    return JSON.parse(lines.shift());
  };
  const send = (obj) => input.write((typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n');
  const rpc = async (id, method, params) => {
    send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    return next();
  };
  return { srv, send, next, rpc, lines, logs, end: () => input.end() };
}

test('initialize returns protocol, capabilities, serverInfo, instructions', async () => {
  const h = harness();
  const r = await h.rpc(1, 'initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(r.id, 1);
  assert.equal(r.result.protocolVersion, '2025-06-18');
  assert.deepEqual(r.result.capabilities, { tools: {} });
  assert.deepEqual(r.result.serverInfo, { name: 'dummy', version: '9.9.9' });
  assert.equal(r.result.instructions, 'be nice');
  h.end();
  await h.srv.done;
});

test('initialize echoes another recent version, falls back on unknown ones', async () => {
  const h = harness();
  assert.equal((await h.rpc(1, 'initialize', { protocolVersion: '2025-03-26' })).result.protocolVersion, '2025-03-26');
  assert.equal((await h.rpc(2, 'initialize', { protocolVersion: '2024-11-05' })).result.protocolVersion, '2024-11-05');
  assert.equal((await h.rpc(3, 'initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-06-18');
  h.end();
});

test('ping, tools/list, tools/call, thrown errors, unknown tool', async () => {
  const h = harness();
  await h.rpc(1, 'initialize', { protocolVersion: PROTOCOL_VERSION });
  h.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.deepEqual((await h.rpc(2, 'ping')).result, {});
  const list = await h.rpc(3, 'tools/list');
  assert.deepEqual(list.result.tools.map((t) => t.name), ['echo', 'boom']);
  assert.equal(list.result.tools[0].inputSchema.type, 'object');
  const ok = await h.rpc(4, 'tools/call', { name: 'echo', arguments: { x: 'hi' } });
  assert.deepEqual(ok.result, { content: [{ type: 'text', text: 'echo:hi' }] });
  const bad = await h.rpc(5, 'tools/call', { name: 'boom', arguments: {} });
  assert.equal(bad.result.isError, true);
  assert.equal(bad.result.content[0].type, 'text');
  assert.match(bad.result.content[0].text, /kaboom/);
  const unknown = await h.rpc(6, 'tools/call', { name: 'nope', arguments: {} });
  assert.equal(unknown.error.code, -32602);
  h.end();
});

test('unknown methods get -32601; notifications and garbage are handled', async () => {
  const h = harness();
  const r = await h.rpc('abc', 'resources/list');
  assert.equal(r.id, 'abc');
  assert.equal(r.error.code, -32601);
  // Unknown notification: no reply. Then a parse error gets -32700 with id null.
  h.send({ jsonrpc: '2.0', method: 'notifications/whatever', params: {} });
  h.send('this is not json');
  const pe = await h.next();
  assert.equal(pe.error.code, -32700);
  assert.equal(pe.id, null);
  // Every line written is protocol JSON.
  const r2 = await h.rpc(7, 'ping');
  assert.equal(r2.id, 7);
  h.end();
  await h.srv.done;
  for (const l of h.lines) JSON.parse(l);
});

test('resources extension: templates/list, read, read errors', async () => {
  const h = harness({
    resourceTemplates: [{ uriTemplate: 'problem://{titleSlug}', name: 'problem-detail' }],
    onReadResource: async (uri) => {
      if (uri === 'problem://x') return { contents: [{ uri, text: '{"ok":1}' }] };
      const e = new Error('missing');
      e.rpcCode = -32002;
      throw e;
    },
  });
  const init = await h.rpc(1, 'initialize', { protocolVersion: PROTOCOL_VERSION });
  assert.deepEqual(init.result.capabilities, { tools: {}, resources: {} });
  const tl = await h.rpc(2, 'resources/templates/list');
  assert.equal(tl.result.resourceTemplates[0].uriTemplate, 'problem://{titleSlug}');
  assert.deepEqual((await h.rpc(3, 'resources/list')).result, { resources: [] });
  const rd = await h.rpc(4, 'resources/read', { uri: 'problem://x' });
  assert.equal(rd.result.contents[0].text, '{"ok":1}');
  const miss = await h.rpc(5, 'resources/read', { uri: 'problem://y' });
  assert.equal(miss.error.code, -32002);
  h.end();
});

test('requests run concurrently (ping answers during a slow call)', async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const h = harness({ onCall: async () => { await gate; return { content: [{ type: 'text', text: 'slow' }] }; } });
  h.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: {} } });
  const p = await h.rpc(2, 'ping');
  assert.equal(p.id, 2);
  release();
  const slow = await h.next();
  assert.equal(slow.id, 1);
  assert.equal(slow.result.content[0].text, 'slow');
  h.end();
});

test('non-content onCall results are wrapped as text', async () => {
  const h = harness({ onCall: async () => ({ a: 1 }) });
  const r = await h.rpc(1, 'tools/call', { name: 'echo', arguments: {} });
  assert.deepEqual(r.result, { content: [{ type: 'text', text: '{"a":1}' }] });
  h.end();
});
