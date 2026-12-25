#!/usr/bin/env node
// `node dist/hook.js <event> [--gate g] [--audit a]`: the one dispatcher every hook calls.
// Reads the hook input JSON on stdin, writes the hook output JSON on stdout. Gates that protect evidence
// fail closed (upstream-direct denies on any error); everything else fails open, because the tutor
// re-checks the same invariant in code.
// Two kinds of session: a `learnctl study` launch (LEARN_LAUNCH_ID set) and a normal session, where the plugin is
// inert until the learner types /leetcode-learn:learn (in-session learn mode, bound to the session id).
import { existsSync } from 'node:fs';
import { HOOKS, learnCommand, otherVersionHome, afterUpdate, notRecorded } from './lib/hooks.js';
import { HomeError, MESSAGE_WAIT_MS } from './lib/db.js';
import { makeCtx, findInSessionLaunch, endedByUpdate, sessionHome } from './lib/session.js';
import { learnHome, homePaths } from './lib/paths.js';
import { parseLearnCommand, outsideLearnModeDecision, denyOutput } from './lib/inSession.js';

const args = process.argv.slice(2);
const event = args[0];
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const audit = flag('--audit');
const key = event === 'pre-tool-use' ? `pre-tool-use:${flag('--gate')}` : event === 'stop' && (audit === 'judge' || audit === 'judge-in-session') ? `stop:${audit}` : event;
// Fail closed only inside a learnctl launch: in a normal session an error must not block the user's own tools.
const failClosed = key === 'pre-tool-use:upstream-direct' && Boolean(process.env.LEARN_LAUNCH_ID);
/** Handlers that only ever act in in-session learn mode. */
const IN_SESSION_ONLY = new Set(['pre-tool-use:gate', 'stop:judge-in-session']);

function out(obj) {
  if (!obj) return;
  if (obj.exitCode) { if (obj.stderr) process.stderr.write(obj.stderr); process.exitCode = obj.exitCode; return; }
  if (typeof obj.text === 'string' && Object.keys(obj).length === 1) process.stdout.write(obj.text);
  else process.stdout.write(JSON.stringify(obj));
}

/** Is learn mode on in this session now (an open in_session launch bound to it)? */
function learnModeOn(input, env) {
  const { home } = sessionHome(env, input.session_id);
  if (!existsSync(homePaths(home).db)) return false;
  const ctx = makeCtx({ home, replay: false, upgrade: false });
  try {
    return findInSessionLaunch(ctx.db, String(input.session_id || ''), { pluginRoot: env.CLAUDE_PLUGIN_ROOT || null, now: ctx.now() }).ok;
  } finally { ctx.close(); }
}

const GUARD_MISSING = 'leetcode-learn: capture protection is not active in this conversation: this Claude Code did not load the plugin\'s hooks module (hooks/learn-guard.js), so other plugins\' hooks, for example a memory plugin, still run here and can record it.';

/**
 * The learn command's result, plus what the learn guard needs. Run by the guard (LEARN_VIA_GUARD=1): a machine field
 * saying whether learn mode is now on, which the guard reads and never passes on. Run as a plain command hook: the
 * guard is not loaded, so a start says so to the learner and to Claude.
 */
function guardNote(res, input, env) {
  if (!res || res.exitCode) return res;
  let on = false;
  try { on = learnModeOn(input, env); } catch { on = false; }
  if (env.LEARN_VIA_GUARD === '1') return { ...res, _leetcodeLearn: { learnMode: on ? 'on' : 'off' } };
  if (!on) return res;
  const h = res.hookSpecificOutput || { hookEventName: 'UserPromptSubmit', additionalContext: '' };
  return { ...res, systemMessage: [res.systemMessage, GUARD_MISSING].filter(Boolean).join('\n'),
    hookSpecificOutput: { ...h, additionalContext: [h.additionalContext, `${GUARD_MISSING} Tell the learner this once.`].filter(Boolean).join('\n') } };
}

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const input = raw.trim() ? JSON.parse(raw) : {};
  const handler = HOOKS[key];
  if (!handler) return;
  const env = process.env;
  let home;
  if (env.LEARN_LAUNCH_ID) {
    home = learnHome(env);
    if (IN_SESSION_ONLY.has(key)) return; // a learnctl launch: --tools is the control, and its copy carries the judge hook
  } else {
    // A normal session. The learner's own learn command starts or stops learn mode.
    if (key === 'user-prompt-submit' && parseLearnCommand(input.prompt)) {
      out(guardNote(learnCommand(input, env), input, env));
      return;
    }
    // Never activated on this machine: nothing to open, nothing to say (INV-21). The model still may not start the
    // tutor by itself.
    ({ home } = sessionHome(env, input.session_id));
    if (!existsSync(homePaths(home).db)) {
      if (key === 'pre-tool-use:gate') { const o = outsideLearnModeDecision(input.tool_name, input.tool_input); if (o) out(denyOutput(o.reason)); }
      return;
    }
  }
  let ctx;
  try {
    ctx = makeCtx({ home, replay: false, upgrade: false, ...(key === 'user-prompt-submit' ? { busyMs: MESSAGE_WAIT_MS } : {}) });
  } catch (e) {
    if (failClosed) out(HOOKS[key](null, input, env));
    else if (e instanceof HomeError && !env.LEARN_LAUNCH_ID) out(otherVersionHome(key, input, home));
    else if (key === 'user-prompt-submit' && (env.LEARN_LAUNCH_ID || env.LEARN_VIA_GUARD === '1')) out(notRecorded()); // a learn conversation
    return;
  }
  try {
    if (!env.LEARN_LAUNCH_ID && key !== 'session-end' && endedByUpdate(ctx.db, String(input.session_id || ''), { pluginRoot: env.CLAUDE_PLUGIN_ROOT, now: ctx.now() })) out(afterUpdate(key, input));
    else out(await handler(ctx, input, env));
  } finally {
    ctx.close();
  }
}

main().catch((e) => {
  if (failClosed) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'leetcode-learn: upstream LeetCode tools are reachable only through the tutor.' } }));
  } else if (process.env.LEARN_HOOK_DEBUG) {
    process.stderr.write(`leetcode-learn hook ${key}: ${e.stack || e.message}\n`);
  }
  process.exit(0);
});
