#!/usr/bin/env node
// `node dist/tutor.js serve`: the tutor MCP server (a proxy; the upstream LeetCode server is its stdio
// child). Two ways to be started:
//  - isolated: by Claude Code from the per-launch mcp.json that `learnctl study` writes (LEARN_LAUNCH_ID set);
//  - plugin (in-session learn mode): by Claude Code from the plugin's .mcp.json, in every session, with no launch.
//    It stays inert: every call resolves its launch from the hook-written attestation (`_attest`) and refuses
//    without an open in-session launch of that session. The learner home and the upstream open on first use.
// Env: LEARN_HOME (else CLAUDE_PLUGIN_DATA), LEARN_LAUNCH_ID, LEETCODE_SITE, LEARNER_LANG, LEETCODE_PREMIUM,
//      TUTOR_UPSTREAM_ENTRY, TUTOR_UPSTREAM_SHA256, TUTOR_UPSTREAM_COMMAND (tests only);
//      plugin mode reads TUTOR_SIMULATION and TUTOR_LEETCODE_SESSION (the plugin's options, from .mcp.json; an open
//      launch says itself whether it is a simulation, and in which learner home it lies) and takes
//      the upstream entry from config.json, where `learnctl learn start` pinned the upstream_entry option. (Claude Code
//      does not start a plugin server whose .mcp.json names an option without a value, so the optional entry is not
//      referenced there.)
import { existsSync, readFileSync } from 'node:fs';
import { serveStdio } from './lib/mcp.js';
import { createUpstream } from './lib/upstream.js';
import { lazyUpstream } from './lib/lazy-upstream.js';
import { createTutor, toolDefs } from './lib/tools.js';
import { makeCtx, validateLaunch, findInSessionLaunch, sessionHome } from './lib/session.js';
import { learnHome, homePaths, PLUGIN_ROOT, MOCK_UPSTREAM } from './lib/paths.js';
import { readCookie } from './lib/secrets.js';
import { upstreamHash } from './lib/integrity.js';
import { simulationOn, optionValue } from './lib/inSession.js';
import { VERSION } from './lib/util.js';
import { rebuildFailedText } from './lib/learnctl/ops.js';
import { pathToFileURL } from 'node:url';
import { createAuthRecovery, pendingForSite } from './lib/auth-refresh.js';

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

function childBaseEnv() {
  const childEnv = { PATH: env.PATH || '', HOME: env.HOME || '' };
  for (const k of Object.keys(env)) if (k.startsWith('MOCK_')) childEnv[k] = env[k]; // test-only knobs for the mock upstream
  return childEnv;
}

function makeUpstream(entry, site, cookie) {
  const childEnv = childBaseEnv();
  if (cookie) childEnv.LEETCODE_SESSION = cookie;
  return createUpstream({
    command: env.TUTOR_UPSTREAM_COMMAND || process.execPath,
    args: entry ? [entry] : [],
    env: childEnv,
    site,
    log: (level, msg) => { if (level === 'error') process.stderr.write(`upstream: ${msg}\n`); },
  });
}

function tutorRecovery(home, site, context, upstream, credential = () => readCookie(site)) {
  return createAuthRecovery({
    home, site, verify: async () => {
      if (!credential()) throw new Error('The updated credential is unavailable.');
      return (await upstream().userStatus()).isSignedIn;
    },
    isActive: (scope) => {
      const ctx = context();
      if (!ctx) return false;
      const valid = validateLaunch(ctx.db, scope.launch, { now: ctx.now(), pluginRoot: PLUGIN_ROOT });
      return valid.ok && !valid.launch.simulation && valid.launch.session_id === scope.session;
    },
  });
}

function openHome(home) {
  const ctx = makeCtx({ home });
  if (ctx.rebuildError) process.stderr.write(`tutor: ${rebuildFailedText(ctx.rebuildError)}\n`);
  return ctx;
}

function serveIsolated() {
  const ctx = openHome(learnHome(env));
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

  const site = env.LEETCODE_SITE || 'global';
  const recovery = tutorRecovery(ctx.home, site, () => ctx, () => upstream);
  const upstream = lazyUpstream(
    (cookie) => makeUpstream(entry, site, cookie),
    () => ctx.launchOk && !ctx.simulation ? readCookie(site) : null,
    { onAuthFailure: recovery.failed },
  );
  const tutor = createTutor(ctx, { upstream, recovery });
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
    recovery.close();
    try { await upstream.close(); } catch { /* already gone */ }
    ctx.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  server.done?.then(shutdown);
}

function servePlugin() {
  const off = (reason) => ({ ok: false, code: 'no_launch', reason, phase: null, allowed_next: [] });
  const OFF = 'leetcode-learn learn mode is off in this session. The learner turns it on by typing /leetcode-learn:learn at the start of a fresh session (or after /clear).';
  const site = optionValue(env.LEETCODE_SITE) || 'global';
  const option = optionValue(env.TUTOR_LEETCODE_SESSION);

  // One tutor for each learner home and kind of session, opened on first use. The launch says which one a call needs, not
  // the simulation option this process started with: a conversation goes on as it began when the option changes.
  const open = new Map();
  function tutorOf(home, simulation) {
    const key = JSON.stringify([home, simulation]);
    if (!open.has(key)) open.set(key, openTutor(home, simulation));
    return open.get(key);
  }

  function openTutor(home, simulation) {
    const ctx = openHome(home);
    ctx.simSlugs = MOCK_SLUGS;
    ctx.launchOk = false;
    ctx.launch = null;
    let cfg = {};
    try { cfg = JSON.parse(readFileSync(ctx.paths.config, 'utf8')); } catch { /* defaults */ }
    ctx.lang = optionValue(env.LEARNER_LANG) || cfg.lang || 'python3';
    ctx.premium = (optionValue(env.LEETCODE_PREMIUM) ?? String(Boolean(cfg.premium))) === 'true';

    // Which upstream, checked once, on the first attested call: the mock in simulation, else the entry pinned in
    // config.json (learn start pins the plugin's upstream_entry option there), with the same tree hash.
    let pinnedEntry = null;
    let upstreamProblem;
    function checkUpstream() {
      if (upstreamProblem !== undefined) return upstreamProblem;
      upstreamProblem = null;
      if (simulation) return upstreamProblem;
      let pinned = null;
      try { pinned = JSON.parse(readFileSync(ctx.paths.config, 'utf8')); } catch { /* none */ }
      if (!pinned || !pinned.upstream_entry) upstreamProblem = 'no upstream entry is pinned in config.json';
      else if (!existsSync(pinned.upstream_entry) || upstreamHash(pinned.upstream_entry) !== pinned.upstream_sha256) upstreamProblem = 'the upstream tree does not match its pinned hash';
      else pinnedEntry = pinned.upstream_entry;
      return upstreamProblem;
    }

    // Tutor tools reach this proxy only after the Claude PreToolUse attestation is validated.
    const credential = () => simulation ? null : readCookie(site) || option;
    const recovery = tutorRecovery(home, site, () => ctx, () => upstream, credential);
    const upstream = lazyUpstream(
      (cookie) => makeUpstream(simulation ? MOCK_UPSTREAM : pinnedEntry, site, cookie),
      credential,
      { onAuthFailure: recovery.failed },
    );

    function launchFor(att) {
      // Seen live: a deferred tool called before ToolSearch loaded its schema reached the tutor without the hook's _attest.
      if (!att.attested) return { ok: false, reason: 'This tutor call carried no valid hook attestation, so it was refused and nothing happened. Call it again now, with the same arguments; if the tool was deferred, load it with ToolSearch first. If learn mode is off, the learner turns it on by typing /leetcode-learn:learn at the start of a fresh session.' };
      const r = findInSessionLaunch(ctx.db, att.sessionId, { pluginRoot: PLUGIN_ROOT, now: ctx.now() });
      if (!r.ok) return { ok: false, reason: OFF };
      if (r.launch.launch_id !== att.launchId || Boolean(r.launch.simulation) !== simulation) return { ok: false, reason: `${OFF} (The attestation names another launch.)` };
      const problem = checkUpstream();
      if (problem) return { ok: false, reason: `leetcode-learn: ${problem}. Fix it in /plugin (leetcode-learn, Configure options), then start learn mode again.` };
      return r;
    }

    return {
      checkUpstream, recovery,
      onCall: createTutor(ctx, { upstream, launchFor, recovery }).onCall,
      async close() {
        recovery.close();
        try { await upstream.close(); } catch { /* already gone */ }
        ctx.close();
      },
    };
  }

  // A sign-in entered in the plugin's options arrives with a restarted tutor, and no store announces it. The hook
  // refuses Run and Submit until it is checked, so check it now instead of waiting for a call.
  const real = learnHome(env, { simulation: false });
  if (option && existsSync(homePaths(real).db)) {
    try {
      if (pendingForSite(real, site).length && !readCookie(site)) {
        const t = tutorOf(real, false);
        if (!t.checkUpstream()) t.recovery.checkOnce();
      }
    } catch { /* the notice stays, and the next tutor call works as before */ }
  }

  const server = serveStdio({
    name: 'tutor',
    version: VERSION,
    instructions: INSTRUCTIONS,
    tools: toolDefs(),
    onCall: async (name, args) => {
      const { home, launch } = sessionHome(env, args?._attest?.session_id);
      const simulation = launch ? Boolean(launch.simulation) : simulationOn(env);
      // Never activated on this machine: no learner home is created by merely loading the plugin.
      const r = existsSync(homePaths(home).db) ? await tutorOf(home, simulation).onCall(name, args || {}) : off(OFF);
      return { content: [{ type: 'text', text: JSON.stringify(r) }], isError: r && r.ok === false };
    },
  });
  const shutdown = async () => {
    await Promise.all([...open.values()].map((t) => t.close()));
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  server.done?.then(shutdown);
}
