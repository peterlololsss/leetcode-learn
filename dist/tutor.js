#!/usr/bin/env node
// `node dist/tutor.js serve`: the tutor MCP server (a proxy; the upstream LeetCode server is its stdio
// child). Two ways to be started:
//  - isolated: by Claude Code from the per-launch mcp.json that `learnctl study` writes (LEARN_LAUNCH_ID set);
//  - plugin (in-session learn mode): by Claude Code from the plugin's .mcp.json, in every session, with no launch.
//    It stays inert: every call resolves its launch from the hook-written attestation (`_attest`) and refuses
//    without an open in-session launch of that session. The learner home and the upstream open on first use.
// Env: LEARN_HOME (else CLAUDE_PLUGIN_DATA), LEARN_LAUNCH_ID, LEETCODE_SITE, LEARNER_LANG, LEETCODE_PREMIUM,
//      TUTOR_UPSTREAM_ENTRY, TUTOR_UPSTREAM_SHA256, TUTOR_UPSTREAM_COMMAND (tests only);
//      plugin mode reads TUTOR_SIMULATION and TUTOR_LEETCODE_SESSION (the plugin's options, from .mcp.json) and takes
//      the upstream entry from config.json, where `learnctl learn start` pinned the upstream_entry option. (Claude Code
//      does not start a plugin server whose .mcp.json names an option without a value, so the optional entry is not
//      referenced there.)
import { existsSync, readFileSync } from 'node:fs';
import { serveStdio } from './lib/mcp.js';
import { createUpstream } from './lib/upstream.js';
import { createTutor, toolDefs } from './lib/tools.js';
import { makeCtx, validateLaunch, findInSessionLaunch } from './lib/session.js';
import { learnHome, homePaths, PLUGIN_ROOT, MOCK_UPSTREAM } from './lib/paths.js';
import { readCookie } from './lib/secrets.js';
import { upstreamHash } from './lib/integrity.js';
import { simulationOn, optionValue } from './lib/inSession.js';
import { VERSION } from './lib/util.js';
import { pathToFileURL } from 'node:url';

// Simulation plans only problems the mock judge serves. A launch copy (learnctl study) ships no test/, so no filter there.
const MOCK_SLUGS = existsSync(MOCK_UPSTREAM) ? (await import(pathToFileURL(MOCK_UPSTREAM).href)).MOCK_SLUGS : null;

if (process.argv[2] !== 'serve') {
  process.stderr.write('usage: node dist/tutor.js serve\n');
  process.exit(2);
}

const env = process.env;
const INSTRUCTIONS = 'leetcode-learn tutor. Follow the tutor-session skill. Every result carries allowed_next; a refusal is the protocol working, not an error to work around.';

if (env.LEARN_LAUNCH_ID) serveIsolated();
else servePlugin();

/** Start the upstream on first use and restart it once if it crashed; `getRaw` may create it lazily. */
function lazyUpstream(getRaw) {
  let starting = null;
  async function ready() {
    const raw = getRaw();
    if (raw.client && raw.client.alive) return;
    if (!starting) starting = raw.start().finally(() => { starting = null; });
    await starting;
  }
  return new Proxy({}, {
    get(_, prop) {
      const raw = getRaw();
      const val = raw[prop];
      if (typeof val !== 'function' || ['start', 'close', 'listToolNames', 'hasAuthTools'].includes(prop)) return typeof val === 'function' ? val.bind(raw) : val;
      return async (...a) => { await ready(); return val.apply(raw, a); };
    },
  });
}

function childBaseEnv() {
  const childEnv = { PATH: env.PATH || '', HOME: env.HOME || '' };
  for (const k of Object.keys(env)) if (k.startsWith('MOCK_')) childEnv[k] = env[k]; // test-only knobs for the mock upstream
  return childEnv;
}

function serveIsolated() {
  const ctx = makeCtx({ home: learnHome(env) });
  ctx.simSlugs = MOCK_SLUGS;
  const v = validateLaunch(ctx.db, env.LEARN_LAUNCH_ID, { pluginRoot: PLUGIN_ROOT, now: Date.now() });
  ctx.launchOk = v.ok;
  ctx.launch = v.launch || null;
  ctx.simulation = Boolean(v.launch && v.launch.simulation);
  ctx.lang = env.LEARNER_LANG || 'python3';
  ctx.premium = env.LEETCODE_PREMIUM === 'true';

  const entry = env.TUTOR_UPSTREAM_ENTRY || '';
  let upstreamProblem = null;
  if (v.ok && !entry) upstreamProblem = 'TUTOR_UPSTREAM_ENTRY is not set';
  if (v.ok && entry && env.TUTOR_UPSTREAM_SHA256 && upstreamHash(entry) !== env.TUTOR_UPSTREAM_SHA256) upstreamProblem = 'the upstream tree does not match its pinned hash';
  if (upstreamProblem) {
    ctx.launchOk = false;
    process.stderr.write(`tutor: refusing to start: ${upstreamProblem}\n`);
  }

  // The cookie goes only into the child's environment. In Tier 0 simulation against the mock there is none.
  const cookie = ctx.launchOk && !ctx.simulation ? readCookie() : null;
  const childEnv = childBaseEnv();
  if (cookie) childEnv.LEETCODE_SESSION = cookie;
  const raw = createUpstream({
    command: env.TUTOR_UPSTREAM_COMMAND || process.execPath,
    args: entry ? [entry] : [],
    env: childEnv,
    site: env.LEETCODE_SITE || 'global',
    log: (level, msg) => { if (level === 'error') process.stderr.write(`upstream: ${msg}\n`); },
  });
  const upstream = lazyUpstream(() => raw);
  const tutor = createTutor(ctx, { upstream });
  const server = serveStdio({
    name: 'tutor',
    version: VERSION,
    instructions: INSTRUCTIONS,
    tools: tutor.tools,
    onCall: async (name, args) => {
      const r = await tutor.onCall(name, args || {});
      return { content: [{ type: 'text', text: JSON.stringify(r) }], isError: r && r.ok === false };
    },
  });
  const shutdown = async () => {
    try { await raw.close(); } catch { /* already gone */ }
    ctx.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  server.done?.then(shutdown);
}

function servePlugin() {
  const home = learnHome(env);
  const simulation = simulationOn(env);
  const off = (reason) => ({ ok: false, code: 'no_launch', reason, phase: null, allowed_next: [] });
  const OFF = 'leetcode-learn learn mode is off in this session. The learner turns it on by typing /leetcode-learn:learn at the start of a fresh session (or after /clear).';
  let ctx = null;
  let tutor = null;
  let raw = null;
  let upstreamProblem;

  // Which upstream, checked once, on the first attested call: the mock in simulation, else the entry pinned in
  // config.json (learn start pins the plugin's upstream_entry option there), with the same tree hash.
  let pinnedEntry = null;
  function checkUpstream() {
    if (upstreamProblem !== undefined) return upstreamProblem;
    upstreamProblem = null;
    if (simulation) return upstreamProblem;
    let cfg = null;
    try { cfg = JSON.parse(readFileSync(homePaths(home).config, 'utf8')); } catch { /* none */ }
    if (!cfg || !cfg.upstream_entry) upstreamProblem = 'no upstream entry is pinned in config.json';
    else if (!existsSync(cfg.upstream_entry) || upstreamHash(cfg.upstream_entry) !== cfg.upstream_sha256) upstreamProblem = 'the upstream tree does not match its pinned hash';
    else pinnedEntry = cfg.upstream_entry;
    return upstreamProblem;
  }

  function getRaw() {
    if (raw) return raw;
    // The cookie goes only into the child's environment: the plugin's sensitive option, else the OS keychain.
    // Read here, on the first upstream call of an attested in-session launch, never at start-up.
    const childEnv = childBaseEnv();
    if (!simulation) {
      const cookie = optionValue(env.TUTOR_LEETCODE_SESSION) || readCookie();
      if (cookie) childEnv.LEETCODE_SESSION = cookie;
    }
    const entry = simulation ? MOCK_UPSTREAM : pinnedEntry;
    raw = createUpstream({
      command: env.TUTOR_UPSTREAM_COMMAND || process.execPath,
      args: entry ? [entry] : [],
      env: childEnv,
      site: optionValue(env.LEETCODE_SITE) || 'global',
      log: (level, msg) => { if (level === 'error') process.stderr.write(`upstream: ${msg}\n`); },
    });
    return raw;
  }

  function launchFor(att) {
    // Seen live: a deferred tool called before ToolSearch loaded its schema reached the tutor without the hook's _attest.
    if (!att.attested) return { ok: false, reason: 'This tutor call carried no valid hook attestation, so it was refused. If the tool was deferred, load it with ToolSearch and call it again. If learn mode is off, the learner turns it on by typing /leetcode-learn:learn at the start of a fresh session.' };
    const r = findInSessionLaunch(ctx.db, att.sessionId, { pluginRoot: PLUGIN_ROOT, now: ctx.now() });
    if (!r.ok) return { ok: false, reason: OFF };
    if (r.launch.launch_id !== att.launchId) return { ok: false, reason: `${OFF} (The attestation names another launch.)` };
    if (Boolean(r.launch.simulation) !== simulation) return { ok: false, reason: 'The simulation option changed after learn mode started; the learner should restart Claude Code (or run /reload-plugins) and start learn mode again.' };
    const problem = checkUpstream();
    if (problem) return { ok: false, reason: `leetcode-learn: ${problem}. Fix it in /plugin (leetcode-learn, Configure options), then start learn mode again.` };
    return r;
  }

  function ensureTutor() {
    if (tutor) return tutor;
    ctx = makeCtx({ home });
    ctx.simSlugs = MOCK_SLUGS;
    ctx.launchOk = false;
    ctx.launch = null;
    let cfg = {};
    try { cfg = JSON.parse(readFileSync(ctx.paths.config, 'utf8')); } catch { /* defaults */ }
    ctx.lang = optionValue(env.LEARNER_LANG) || cfg.lang || 'python3';
    ctx.premium = (optionValue(env.LEETCODE_PREMIUM) ?? String(Boolean(cfg.premium))) === 'true';
    tutor = createTutor(ctx, { upstream: lazyUpstream(getRaw), launchFor });
    return tutor;
  }

  const server = serveStdio({
    name: 'tutor',
    version: VERSION,
    instructions: INSTRUCTIONS,
    tools: toolDefs(),
    onCall: async (name, args) => {
      // Never activated on this machine: no learner home is created by merely loading the plugin.
      const r = existsSync(homePaths(home).db) ? await ensureTutor().onCall(name, args || {}) : off(OFF);
      return { content: [{ type: 'text', text: JSON.stringify(r) }], isError: r && r.ok === false };
    },
  });
  const shutdown = async () => {
    try { if (raw) await raw.close(); } catch { /* already gone */ }
    ctx?.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  server.done?.then(shutdown);
}
