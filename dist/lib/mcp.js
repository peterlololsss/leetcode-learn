// MCP plumbing: newline-delimited JSON-RPC 2.0 over stdio (MCP protocol 2025-06-18).
// No dependencies. Two halves:
//   serveStdio(...)  a minimal MCP server (tools, and optionally resources)
//   StdioClient      a minimal MCP client that runs a server as a child process
//
// Resources extension to serveStdio (used by the mock upstream; the tutor does not
// expose resources): pass any of
//   resources:          [{uri, name, description?, mimeType?}]            -> resources/list
//   resourceTemplates:  [{uriTemplate, name, description?, mimeType?}]    -> resources/templates/list
//   onReadResource(uri) -> Promise<{contents: [{uri, mimeType?, text}]}>   -> resources/read
// When any of them is given, initialize advertises capabilities.resources = {} and the three
// methods are served; otherwise they get -32601 like any other unknown method.
// A thrown error from onReadResource becomes a JSON-RPC error (err.rpcCode if numeric, else -32603).

import { spawn } from 'node:child_process';

/** The protocol version this module speaks. */
export const PROTOCOL_VERSION = '2025-06-18';

/** Versions accepted from a client's initialize (echoed back when requested). */
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]);

/** JSON-RPC error codes used here. */
export const RPC = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  RESOURCE_NOT_FOUND: -32002,
});

/**
 * Error raised by StdioClient.
 * code: 'timeout' (no reply in time; client stays usable), 'crash' (child exited or failed to
 * spawn), 'closed' (client closed or not started), 'rpc' (server replied with a JSON-RPC error;
 * rpcCode and data carry it).
 */
export class McpError extends Error {
  /**
   * @param {'timeout'|'crash'|'closed'|'rpc'} code
   * @param {string} message
   * @param {{rpcCode?: number, data?: unknown}} [extra]
   */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'McpError';
    this.code = code;
    if (extra.rpcCode !== undefined) this.rpcCode = extra.rpcCode;
    if (extra.data !== undefined) this.data = extra.data;
  }
}

/**
 * Split a stream into lines and call onLine for each non-empty one (CR stripped).
 * @param {import('node:stream').Readable} stream
 * @param {(line: string) => void} onLine
 */
function readLines(stream, onLine) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (line.trim()) onLine(line);
    }
  });
  stream.on('end', () => {
    const line = buf.replace(/\r$/, '');
    buf = '';
    if (line.trim()) onLine(line);
  });
}

function errText(err) {
  if (err instanceof Error) return err.message || String(err);
  return typeof err === 'string' ? err : JSON.stringify(err);
}

/** Coerce an onCall return value into a CallToolResult. */
function toCallResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.content)) return value;
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return { content: [{ type: 'text', text }] };
}

/**
 * Run an MCP server over stdio.
 *
 * @param {object} opts
 * @param {string} opts.name                 serverInfo.name
 * @param {string} opts.version              serverInfo.version
 * @param {string} [opts.instructions]       returned in initialize
 * @param {Array<{name: string, description?: string, inputSchema: object}>} opts.tools
 * @param {(name: string, args: object) => Promise<{content: any[], isError?: boolean}>} opts.onCall
 *        A thrown error becomes {content:[{type:'text', text: message}], isError: true}.
 * @param {(level: string, msg: string, extra?: object) => void} [opts.log]
 *        Diagnostics sink. Defaults to stderr. Nothing but protocol JSON is written to stdout.
 * @param {Array<object>} [opts.resources]          see the module header
 * @param {Array<object>} [opts.resourceTemplates]  see the module header
 * @param {(uri: string) => Promise<{contents: any[]}>} [opts.onReadResource]
 * @param {import('node:stream').Readable} [opts.input]   defaults to process.stdin
 * @param {import('node:stream').Writable} [opts.output]  defaults to process.stdout
 * @returns {{done: Promise<void>, close: () => void}} done resolves when input ends
 */
export function serveStdio({
  name,
  version,
  instructions,
  tools,
  onCall,
  log,
  resources,
  resourceTemplates,
  onReadResource,
  input = process.stdin,
  output = process.stdout,
}) {
  const logf =
    log ??
    ((level, msg, extra) => {
      process.stderr.write(`[${name}] ${level}: ${msg}${extra ? ' ' + JSON.stringify(extra) : ''}\n`);
    });
  const toolList = (tools ?? []).map((t) => ({
    name: t.name,
    ...(t.title ? { title: t.title } : {}),
    description: t.description ?? '',
    inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
  }));
  const toolNames = new Set(toolList.map((t) => t.name));
  const hasResources = Boolean(resources || resourceTemplates || onReadResource);
  let closed = false;

  // Anything that calls console.log in this process must not corrupt the stream.
  if (output === process.stdout) {
    console.log = console.info = console.debug = (...a) => console.error(...a);
  }

  const send = (msg) => {
    if (closed) return;
    try {
      output.write(JSON.stringify(msg) + '\n');
    } catch (e) {
      logf('error', 'write failed', { error: errText(e) });
    }
  };
  const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
  const replyError = (id, code, message, data) =>
    send({ jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } });

  async function handleRequest(msg) {
    const { id, method } = msg;
    const params = msg.params ?? {};
    switch (method) {
      case 'initialize': {
        const requested = params.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSION;
        const capabilities = { tools: {} };
        if (hasResources) capabilities.resources = {};
        return reply(id, {
          protocolVersion,
          capabilities,
          serverInfo: { name, version },
          ...(instructions ? { instructions } : {}),
        });
      }
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, { tools: toolList });
      case 'tools/call': {
        const toolName = params.name;
        if (typeof toolName !== 'string' || !toolNames.has(toolName)) {
          return replyError(id, RPC.INVALID_PARAMS, `Unknown tool: ${String(toolName)}`);
        }
        let result;
        try {
          result = toCallResult(await onCall(toolName, params.arguments ?? {}));
        } catch (e) {
          logf('warn', 'tool call failed', { tool: toolName, error: errText(e) });
          result = { content: [{ type: 'text', text: errText(e) }], isError: true };
        }
        return reply(id, result);
      }
      case 'resources/list':
        if (!hasResources) break;
        return reply(id, { resources: resources ?? [] });
      case 'resources/templates/list':
        if (!hasResources) break;
        return reply(id, { resourceTemplates: resourceTemplates ?? [] });
      case 'resources/read': {
        if (!hasResources) break;
        if (!onReadResource) return replyError(id, RPC.RESOURCE_NOT_FOUND, 'Resource not found', { uri: params.uri });
        try {
          const res = await onReadResource(String(params.uri ?? ''));
          return reply(id, res);
        } catch (e) {
          const code = typeof e?.rpcCode === 'number' ? e.rpcCode : RPC.INTERNAL_ERROR;
          return replyError(id, code, errText(e), { uri: params.uri });
        }
      }
      default:
        break;
    }
    return replyError(id, RPC.METHOD_NOT_FOUND, `Method not found: ${method}`);
  }

  function onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return replyError(null, RPC.PARSE_ERROR, 'Parse error');
    }
    if (Array.isArray(msg) || msg === null || typeof msg !== 'object') {
      return replyError(null, RPC.INVALID_REQUEST, 'Invalid Request');
    }
    const isRequest = typeof msg.method === 'string' && msg.id !== undefined && msg.id !== null;
    if (isRequest) {
      handleRequest(msg).catch((e) => {
        logf('error', 'handler crashed', { method: msg.method, error: errText(e) });
        replyError(msg.id, RPC.INTERNAL_ERROR, 'Internal error');
      });
      return;
    }
    // Notifications (initialized, cancelled, anything else) and stray responses: ignore.
  }

  let resolveDone;
  const done = new Promise((r) => (resolveDone = r));
  readLines(input, onLine);
  input.on('end', () => {
    closed = true;
    resolveDone();
  });
  input.on('close', () => {
    closed = true;
    resolveDone();
  });
  return {
    done,
    close() {
      closed = true;
      if (typeof input.pause === 'function') input.pause();
      resolveDone();
    },
  };
}

/**
 * A minimal MCP client that spawns a stdio server as a child process.
 * The child gets exactly `env` (the parent environment is NOT inherited; pass it yourself if
 * wanted). Non-JSON stdout lines (e.g. stray logger output) are ignored. Child stderr goes only
 * to the `log` callback, if any.
 */
export class StdioClient {
  /**
   * @param {string} command
   * @param {string[]} [args]
   * @param {{env?: Record<string,string>, cwd?: string,
   *          log?: (level: string, msg: string, extra?: object) => void,
   *          clientInfo?: {name: string, version: string}}} [opts]
   */
  constructor(command, args = [], { env = {}, cwd, log, clientInfo } = {}) {
    this.command = command;
    this.args = [...args];
    this.env = { ...env };
    this.cwd = cwd;
    this.log = log ?? (() => {});
    this.clientInfo = clientInfo ?? { name: 'leetcode-learn-tutor', version: '0.1.0' };
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.exited = null; // {code, signal} once the child is gone
    this.serverInfo = null;
    this.serverCapabilities = null;
    this.instructions = undefined;
    this.protocolVersion = null;
  }

  /**
   * Spawn the child and run the initialize handshake.
   * @param {{timeoutMs?: number}} [opts]
   * @returns {Promise<{protocolVersion: string, capabilities: object, serverInfo: object, instructions?: string}>}
   */
  async start({ timeoutMs = 15000 } = {}) {
    if (this.child) throw new McpError('closed', 'client already started');
    if (this.closed) throw new McpError('closed', 'client is closed');
    const child = spawn(this.command, this.args, {
      env: this.env,
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this._exitPromise = new Promise((resolve) => {
      let settled = false;
      const finish = (code, signal, why) => {
        if (settled) return;
        settled = true;
        this.exited = { code, signal };
        this._failAll(new McpError('crash', `upstream process ${why}`));
        resolve();
      };
      child.on('exit', (code, signal) => finish(code, signal, `exited (code ${code}, signal ${signal})`));
      child.on('error', (err) => finish(null, null, `failed: ${err.code ?? err.message}`));
    });
    child.stdin.on('error', () => {}); // EPIPE after a crash is reported via 'exit'
    readLines(child.stdout, (line) => this._onLine(line));
    readLines(child.stderr, (line) => this.log('stderr', line));

    const res = await this.request(
      'initialize',
      { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: this.clientInfo },
      { timeoutMs },
    );
    this.protocolVersion = res?.protocolVersion ?? null;
    this.serverInfo = res?.serverInfo ?? null;
    this.serverCapabilities = res?.capabilities ?? {};
    this.instructions = res?.instructions;
    if (!SUPPORTED_PROTOCOL_VERSIONS.includes(this.protocolVersion)) {
      this.log('warn', 'server chose an unknown protocol version', { protocolVersion: this.protocolVersion });
    }
    this.notify('notifications/initialized');
    return res;
  }

  _onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      this.log('stdout-noise', line.slice(0, 200));
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    if (typeof msg.method === 'string') {
      // Server-to-client request or notification.
      if (msg.id !== undefined && msg.id !== null) {
        if (msg.method === 'ping') this._write({ jsonrpc: '2.0', id: msg.id, result: {} });
        else this._write({ jsonrpc: '2.0', id: msg.id, error: { code: RPC.METHOD_NOT_FOUND, message: 'Method not found' } });
      }
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return; // late reply after a timeout, or unknown id
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) {
      p.reject(new McpError('rpc', String(msg.error.message ?? 'JSON-RPC error'), { rpcCode: msg.error.code, data: msg.error.data }));
    } else {
      p.resolve(msg.result);
    }
  }

  _write(msg) {
    if (!this.child || this.exited || !this.child.stdin.writable) return false;
    this.child.stdin.write(JSON.stringify(msg) + '\n');
    return true;
  }

  _failAll(err) {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(err);
    }
  }

  /**
   * Send a JSON-RPC request.
   * @param {string} method
   * @param {object} [params]
   * @param {{timeoutMs?: number}} [opts]
   */
  request(method, params, { timeoutMs = 30000 } = {}) {
    if (this.closed) return Promise.reject(new McpError('closed', 'client is closed'));
    if (!this.child) return Promise.reject(new McpError('closed', 'client not started'));
    if (this.exited) return Promise.reject(new McpError('crash', 'upstream process is not running'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          this.notify('notifications/cancelled', { requestId: id, reason: 'timeout' });
          reject(new McpError('timeout', `${method} timed out after ${timeoutMs} ms`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const msg = { jsonrpc: '2.0', id, method };
      if (params !== undefined) msg.params = params;
      if (!this._write(msg)) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new McpError('crash', 'upstream process is not running'));
      }
    });
  }

  /** Send a notification (no reply). */
  notify(method, params) {
    const msg = { jsonrpc: '2.0', method };
    if (params !== undefined) msg.params = params;
    this._write(msg);
  }

  /** @returns {Promise<{}>} */
  ping({ timeoutMs = 10000 } = {}) {
    return this.request('ping', undefined, { timeoutMs });
  }

  /**
   * All tools, following nextCursor pagination.
   * @returns {Promise<Array<{name: string, description?: string, inputSchema?: object}>>}
   */
  async listTools({ timeoutMs = 15000 } = {}) {
    const out = [];
    let cursor;
    for (let page = 0; page < 50; page++) {
      const res = await this.request('tools/list', cursor ? { cursor } : {}, { timeoutMs });
      out.push(...(res?.tools ?? []));
      cursor = res?.nextCursor;
      if (!cursor) break;
    }
    return out;
  }

  /**
   * @param {string} name
   * @param {object} [args]
   * @param {{timeoutMs?: number}} [opts]
   * @returns {Promise<{content: any[], isError?: boolean}>}
   */
  callTool(name, args = {}, { timeoutMs = 60000 } = {}) {
    return this.request('tools/call', { name, arguments: args }, { timeoutMs });
  }

  /**
   * @param {string} uri
   * @param {{timeoutMs?: number}} [opts]
   * @returns {Promise<{contents: Array<{uri: string, mimeType?: string, text?: string}>}>}
   */
  readResource(uri, { timeoutMs = 30000 } = {}) {
    return this.request('resources/read', { uri }, { timeoutMs });
  }

  /** @returns {Promise<Array<{uriTemplate: string, name: string}>>} */
  async listResourceTemplates({ timeoutMs = 15000 } = {}) {
    const res = await this.request('resources/templates/list', {}, { timeoutMs });
    return res?.resourceTemplates ?? [];
  }

  /** True while the child is running and the client is open. */
  get alive() {
    return Boolean(this.child) && !this.exited && !this.closed;
  }

  /**
   * Close stdin, then SIGTERM, then SIGKILL after graceMs. Rejects pending calls ('closed').
   * @param {{graceMs?: number}} [opts]
   */
  async close({ graceMs = 2000 } = {}) {
    if (this.closed) return this._exitPromise;
    this.closed = true;
    this._failAll(new McpError('closed', 'client closed'));
    const child = this.child;
    if (!child || this.exited) return;
    try {
      child.stdin.end();
    } catch {}
    child.kill('SIGTERM');
    const t = setTimeout(() => {
      if (!this.exited) child.kill('SIGKILL');
    }, graceMs);
    t.unref?.();
    await this._exitPromise;
    clearTimeout(t);
  }
}
