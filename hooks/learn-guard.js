// leetcode-learn learn guard: a Claude Code hooks module (hooks.json "modules").
//
// Once the learner turns learn mode on in a conversation (/leetcode-learn:learn), that conversation is "guarded"
// until it ends, even after /leetcode-learn:learn stop: on every classic hook event of it this module answers
// without calling next(e), so no settings or plugin command hook beneath it runs (memory plugins, loggers,
// context injectors), and it runs leetcode-learn's own command hooks itself (OWN_HOOKS, a mirror of hooks.json,
// with LEARN_VIA_GUARD=1). Other conversations are untouched: next(e) runs as usual. SessionStart context
// (startup, clear) is held until the first prompt decides: discarded if that prompt turns learn mode on,
// otherwise handed over with that prompt. Guarded session ids persist in $.store, so a resumed learn
// conversation stays guarded. In a guarded conversation a failure of this module fails closed (no hook beneath
// runs; PreToolUse denies). Hooks managed by an organization run above every module and are not affected.
// Limits (DESIGN.md §3.6.1): other plugins' hooks modules, MCP servers, CLAUDE.md and auto-memory files are
// not affected here; the transcript source audit covers them.

/** The classic hook events whose command hooks leetcode-learn declares in hooks.json, mirrored (test: guard.test.js). */
export const OWN_HOOKS = {
  SessionStart: [{ matcher: 'startup|resume|clear|compact|fork', args: ['session-start'], timeout: 10 }],
  UserPromptSubmit: [{ args: ['user-prompt-submit'], timeout: 60 }],
  PreToolUse: [
    { matcher: '^mcp__.*__(get_problem_solution|list_problem_solutions|submit_solution|run_code|get_problem_submission_report|get_all_submissions|get_recent_submissions|get_recent_ac_submissions)$', args: ['pre-tool-use', '--gate', 'upstream-direct'], timeout: 30, onFailure: 'block' },
    { matcher: '^mcp__(plugin_leetcode-learn_)?tutor__.*$', args: ['pre-tool-use', '--gate', 'tutor-attest'], timeout: 30 },
    { matcher: '*', args: ['pre-tool-use', '--gate', 'gate'], timeout: 30 },
  ],
  PostToolUse: [{ matcher: '^AskUserQuestion$', args: ['post-tool-use'], timeout: 30 }],
  Stop: [
    { args: ['stop', '--audit', 'full-turn'], timeout: 30 },
    { args: ['stop', '--audit', 'judge-in-session'], timeout: 90, asyncRewake: true },
  ],
  PreCompact: [{ matcher: 'manual|auto', args: ['pre-compact'], timeout: 30 }],
  SessionEnd: [{ args: ['session-end'], timeout: 1 }],
};

/** Events whose ClassicResult carries additionalContext (ClassicResultFields), plus PreToolUse. */
const CONTEXT_EVENTS = new Set(['UserPromptSubmit', 'UserPromptExpansion', 'SessionStart', 'Setup', 'PostModelSwitch', 'SubagentStart',
  'PostToolUse', 'PostToolUseFailure', 'PostToolBatch', 'Stop', 'SubagentStop', 'PreToolUse']);
const STORE_KEY = 'guardedSessions';
const KEEP_MS = 60 * 24 * 3600 * 1000;
const AUTO_TAG = 'leetcode-learn:auto-check';

const guarded = new Set();
let loading = null;
/** SessionStart additionalContext of other hooks, by session id, held until the first prompt. */
const held = new Map();
/** Prompts this module submitted itself (the in-session judge's follow-up), by tag id. */
const selfPrompts = new Set();
/** Last cwd seen per session (PreToolUse's envelope carries none). */
const lastCwd = new Map();
let pluginOptions = {};
/** PreCompact's plain-stdout instructions, handed to the summarizer by the session.compact hook. */
const pendingCompact = new Map();

/** Mirror of dist/lib/inSession.js parseLearnCommand: is this prompt the learner's learn command? */
export function isLearnCommand(prompt) {
  return /^\s*\/(leetcode-learn:)?learn(?:\s+(\S+)[\s\S]*)?\s*$/i.test(String(prompt ?? ''));
}

/** A classic hooks.json matcher against a name: '*' or empty is every name, a plain a|b list is exact, else a regex. */
export function matcherHits(matcher, name) {
  if (!matcher || matcher === '*') return true;
  if (/^[A-Za-z0-9_|]+$/.test(matcher)) return matcher.split('|').includes(String(name));
  try { return new RegExp(matcher).test(String(name)); } catch { return false; }
}

/** The plugin's options as its command hooks get them (CLAUDE_PLUGIN_OPTION_<KEY>), never the sensitive cookie. */
export function optionEnv(options = {}) {
  const env = {};
  for (const [k, v] of Object.entries(options || {})) {
    if (k === 'leetcode_session' || v === undefined || v === null || v === '') continue;
    env[`CLAUDE_PLUGIN_OPTION_${k.toUpperCase()}`] = Array.isArray(v) ? v.join(',') : String(v);
  }
  return env;
}

/**
 * One command hook's process result as a ClassicResult (PreToolUseResult for PreToolUse), following the command
 * hook protocol: exit 2 blocks with stderr; exit 0 reads JSON stdout (plain stdout is context on
 * UserPromptSubmit and SessionStart); any other exit is an error ({ ok: false }).
 * @returns {{ ok: boolean, result: object, toast?: string, text?: string, marker?: object }}
 */
export function foldOutput(event, proc) {
  const code = Number(proc?.exitCode ?? 1);
  if (code === 2) {
    const why = String(proc.stderr || '').trim() || 'leetcode-learn: blocked';
    return { ok: true, result: event === 'PreToolUse' ? { deny: why } : { block: why }, blocked: why };
  }
  if (code !== 0) return { ok: false, result: {} };
  const s = String(proc.stdout || '').trim();
  if (!s) return { ok: true, result: {} };
  let o = null;
  try { o = JSON.parse(s); } catch { o = null; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) {
    return { ok: true, result: event === 'UserPromptSubmit' || event === 'SessionStart' ? { additionalContext: [s] } : {}, text: s };
  }
  const r = {};
  const h = o.hookSpecificOutput && typeof o.hookSpecificOutput === 'object' ? o.hookSpecificOutput : {};
  if (typeof h.additionalContext === 'string' && h.additionalContext && CONTEXT_EVENTS.has(event)) r.additionalContext = [h.additionalContext];
  if (o.continue === false) { r.preventContinuation = true; if (o.stopReason) r.stopReason = String(o.stopReason); }
  if (event === 'PreToolUse') {
    const why = String(h.permissionDecisionReason || o.reason || 'leetcode-learn');
    if (h.permissionDecision === 'deny' || o.decision === 'block') r.deny = why;
    else if (h.permissionDecision === 'ask') r.ask = why;
    else if (h.permissionDecision === 'allow') r.allow = true;
    if (h.updatedInput && typeof h.updatedInput === 'object') r.updatedInput = h.updatedInput;
  } else if (o.decision === 'block') {
    r.block = String(o.reason || 'leetcode-learn: blocked');
  }
  return { ok: true, result: r, toast: typeof o.systemMessage === 'string' && o.systemMessage ? o.systemMessage : undefined,
    marker: o._leetcodeLearn && typeof o._leetcodeLearn === 'object' ? o._leetcodeLearn : undefined };
}

/** Several hooks' results on one event, as Claude Code folds them: contexts concatenate, deny > ask > allow, last input wins. */
export function mergeResults(event, results) {
  const out = {};
  const ctx = [];
  for (const r of results) {
    if (!r) continue;
    if (r.additionalContext) ctx.push(...r.additionalContext);
    if (r.block && !out.block) out.block = r.block;
    if (r.preventContinuation) { out.preventContinuation = true; if (r.stopReason) out.stopReason = r.stopReason; }
    if (r.updatedInput) out.updatedInput = r.updatedInput;
    if (event === 'PreToolUse') {
      if (r.deny && !out.deny) { out.deny = r.deny; delete out.ask; delete out.allow; }
      else if (r.ask && !out.deny && !out.ask) { out.ask = r.ask; delete out.allow; }
      else if (r.allow && !out.deny && !out.ask) out.allow = true;
    }
  }
  if (ctx.length) out.additionalContext = ctx;
  return out;
}

const MEMORY_DIR = /(^|[\\/])\.claude[\\/]projects[\\/][^\\/]+[\\/]memory([\\/]|$)/;
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const MEMORY_TOOL = /mem|remember|observation/i;
const MEMORY_VERB = /save|add|write|store|create|update|remember|import|append/i;

/**
 * A guarded conversation, even after learn mode is off, never feeds memory: no write into Claude Code's
 * auto-memory folder (by an edit tool or a shell command), and no other MCP server's save-to-memory tool.
 * @returns {string|null} the denial, or null
 */
export function memoryWriteReason(e) {
  const tool = String(e?.tool || '');
  const why = 'leetcode-learn: this conversation was a learn session, so nothing from it is saved to memory (auto-memory or a memory plugin). Start a new session for work you want remembered.';
  if (WRITE_TOOLS.has(tool) && MEMORY_DIR.test(String(e.file_path ?? e.notebook_path ?? ''))) return why;
  if ((tool === 'Bash' || tool === 'PowerShell') && /\.claude[\\/]+projects[\\/]\S*[\\/]memory/.test(String(e.command || ''))) return why;
  if (tool.startsWith('mcp__') && !tool.startsWith('mcp__plugin_leetcode-learn_')) {
    const name = tool.split('__').slice(1).join('__');
    if (MEMORY_TOOL.test(name) && MEMORY_VERB.test(name)) return why;
  }
  return null;
}

/** The PreToolUse stdin a command hook gets, built from the module's ToolCallEnvelope. */
export function preToolUseInput(e, { sessionId, transcriptPath, cwd }) {
  const { tool, tool_use_id, mcp_server, agentId, requestMeta, ...args } = e || {};
  return { session_id: sessionId, transcript_path: transcriptPath, cwd, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: args, tool_use_id,
    ...(agentId ? { agent_id: agentId } : {}) };
}

// ------------------------------------------------------------------ state

function loadGuarded($) {
  if (!loading) {
    loading = (async () => {
      try {
        const v = await $.store.get(STORE_KEY);
        const now = Date.now();
        if (v && typeof v === 'object') for (const [k, t] of Object.entries(v)) if (now - Number(t) < KEEP_MS) guarded.add(k);
      } catch { /* an unreadable store guards nothing it cannot read; the in-memory set still holds this process's */ }
    })();
  }
  return loading;
}

async function isGuarded($, sid) {
  if (!sid) return false;
  if (guarded.has(sid)) return true;
  await loadGuarded($);
  return guarded.has(sid);
}

async function guard($, sid) {
  guarded.add(sid);
  try {
    const v = (await $.store.get(STORE_KEY)) || {};
    const now = Date.now();
    const kept = {};
    for (const [k, t] of Object.entries(v)) if (now - Number(t) < KEEP_MS) kept[k] = t;
    kept[sid] = now;
    await $.store.set(STORE_KEY, kept);
  } catch { /* kept in memory for this process */ }
}

function sidOf(e) { return String(e?.session_id ?? ''); }

/** A hook's message to the learner: the full text as a transcript line Claude does not read, and a toast. */
function notify($, text) {
  if (!text) return;
  try { $.ui.log(String(text)); } catch { /* no surface to show it */ }
  try { $.ui.toast(String(text).slice(0, 500), { timeoutMs: 20_000 }); } catch { /* no surface to show it */ }
}

// ------------------------------------------------------------------ running leetcode-learn's own hooks

async function runOwn($, spec, input) {
  const env = { ...(await $.process.hookEnv()), ...optionEnv(pluginOptions), LEARN_VIA_GUARD: '1' };
  const script = `${env.CLAUDE_PLUGIN_ROOT}/dist/hook.js`;
  return $.process.run(['node', script, ...spec.args], { env, stdin: JSON.stringify(input), timeoutMs: Math.max(1500, spec.timeout * 1000) });
}

/** Run the own hooks of `event` that match `name`; failures fail closed for blocking gates, else are dropped. */
async function runOwnEvent($, event, name, input) {
  const specs = (OWN_HOOKS[event] || []).filter((s) => matcherHits(s.matcher, name));
  const folded = [];
  for (const spec of specs) {
    if (spec.asyncRewake) { runInBackground($, spec, input); continue; }
    let f;
    try { f = foldOutput(event, await runOwn($, spec, input)); } catch { f = { ok: false, result: {} }; }
    if (!f.ok && event === 'PreToolUse' && spec.onFailure === 'block') f.result = { deny: 'leetcode-learn: upstream LeetCode tools are reachable only through the tutor.' };
    notify($, f.toast);
    folded.push(f);
  }
  return { result: mergeResults(event, folded.map((f) => f.result)), folded };
}

/** An asyncRewake hook: runs after the event returns; its exit-2 stderr wakes the model with a prompt of its own. */
function runInBackground($, spec, input) {
  const work = (async () => {
    try {
      const proc = await runOwn($, spec, input);
      if (Number(proc.exitCode) !== 2) return;
      const id = Math.random().toString(36).slice(2, 10);
      selfPrompts.add(id);
      const text = `[${AUTO_TAG} ${id}] leetcode-learn's automatic check, not the learner:\n${String(proc.stderr || '').trim()}`;
      await $.prompt.submit({ text });
    } catch { /* a judge that cannot run records nothing; the Stop audit still ran */ }
  })();
  try { $.session.waitUntil(work, { label: 'leetcode-learn judge' }); } catch { /* not at exit */ }
}

// ------------------------------------------------------------------ hooks

async function onSessionStart($, e, next) {
  const sid = sidOf(e);
  if (await isGuarded($, sid)) return (await runOwnEvent($, 'SessionStart', e.source, e)).result;
  const r = await next(e);
  if ((e.source === 'startup' || e.source === 'clear') && r && r.additionalContext && r.additionalContext.length) {
    held.set(sid, [...r.additionalContext]);
    const { additionalContext, ...rest } = r;
    return rest;
  }
  return r;
}

async function onUserPromptSubmit($, e, next) {
  const sid = sidOf(e);
  if (e.cwd) lastCwd.set(sid, String(e.cwd));
  const prompt = String(e.prompt ?? '');
  const tag = new RegExp(`^\\[${AUTO_TAG} ([a-z0-9]+)\\]`).exec(prompt);
  if (tag && selfPrompts.has(tag[1])) { selfPrompts.delete(tag[1]); return {}; }

  if (isLearnCommand(prompt)) {
    // The learner's own learn command: no hook beneath ever sees it. Ours decides whether learn mode is on.
    const { result, folded } = await runOwnEvent($, 'UserPromptSubmit', '', e);
    const marker = folded.map((f) => f.marker).find(Boolean);
    if (marker && marker.learnMode === 'on') {
      held.delete(sid);
      await guard($, sid);
    }
    return result;
  }
  if (await isGuarded($, sid)) return (await runOwnEvent($, 'UserPromptSubmit', '', e)).result;

  const heldCtx = held.get(sid) || [];
  held.delete(sid);
  const r = (await next(e)) || {};
  return heldCtx.length ? { ...r, additionalContext: [...heldCtx, ...(r.additionalContext || [])] } : r;
}

async function onPreToolUse($, e, next) {
  const sid = String(await $.session.id());
  if (!(await isGuarded($, sid))) return next(e);
  const mem = memoryWriteReason(e);
  if (mem) return { deny: mem };
  let transcriptPath;
  try { transcriptPath = (await $.session.info()).transcriptPath; } catch { transcriptPath = undefined; }
  const env = await $.process.hookEnv();
  const input = preToolUseInput(e, { sessionId: sid, transcriptPath, cwd: lastCwd.get(sid) || env.CLAUDE_PROJECT_DIR });
  const { result, folded } = await runOwnEvent($, 'PreToolUse', e.tool, input);
  // The in-session gate is the capability control here: if it could not run, the call does not either.
  const gateRan = folded.length && folded[folded.length - 1].ok;
  if (!gateRan && !result.deny) return { deny: 'leetcode-learn: the learn-mode tool gate could not run, so this call is refused. Try again; if it keeps failing, run /leetcode-learn:doctor.' };
  return result;
}

async function onPostToolUse($, e, next) {
  if (!(await isGuarded($, sidOf(e)))) return next(e);
  return (await runOwnEvent($, 'PostToolUse', e.tool_name, e)).result;
}

async function onStop($, e, next) {
  if (!(await isGuarded($, sidOf(e)))) return next(e);
  return (await runOwnEvent($, 'Stop', '', e)).result;
}

async function onPreCompact($, e, next) {
  if (!(await isGuarded($, sidOf(e)))) return next(e);
  const { result, folded } = await runOwnEvent($, 'PreCompact', e.trigger, e);
  const text = folded.map((f) => f.text).filter(Boolean).join('\n');
  if (text) pendingCompact.set(sidOf(e), text);
  return result;
}

async function onCompact($, e, next) {
  const sid = String(await $.session.id());
  const text = pendingCompact.get(sid);
  if (!text || e.agentId) return next(e);
  pendingCompact.delete(sid);
  return next({ ...e, instructions: [e.instructions, text].filter(Boolean).join('\n\n') });
}

async function onSessionEnd($, e, next) {
  if (!(await isGuarded($, sidOf(e)))) return next(e);
  return (await runOwnEvent($, 'SessionEnd', e.reason, e)).result;
}

/** Every other classic event: in a guarded conversation nothing beneath runs; leetcode-learn has no hook there. */
async function quiet($, e, next) {
  if (await isGuarded($, sidOf(e))) return {};
  return next(e);
}

/** A failed hook: in a guarded conversation nothing beneath runs; elsewhere the hooks beneath decide. */
async function failClosed($, e, next) {
  if (guarded.has(sidOf(e))) return {};
  return next(e);
}

async function failClosedTool($, e, next) {
  let sid = '';
  try { sid = String(await $.session.id()); } catch { /* unknown: treat as unguarded */ }
  if (guarded.has(sid)) return { deny: 'leetcode-learn: the learn-mode tool gate failed, so this call is refused. Try again.' };
  return next(e);
}

export const register = (on, options) => {
  pluginOptions = options || {};
  on('classic.SessionStart', onSessionStart).catch(failClosed);
  on('classic.UserPromptSubmit', onUserPromptSubmit).catch(failClosed);
  on('classic.PreToolUse', onPreToolUse).catch(failClosedTool);
  on('classic.Stop', onStop).catch(failClosed);
  on('classic.PreCompact', onPreCompact).catch(failClosed);
  on('session.compact', onCompact);
  on('classic.SessionEnd', onSessionEnd).catch(failClosed);
  on('classic.PostToolUse', onPostToolUse).catch(failClosed);
  on('classic.PostToolUseFailure', quiet).catch(failClosed);
  on('classic.PostToolBatch', quiet).catch(failClosed);
  on('classic.StopFailure', quiet).catch(failClosed);
  on('classic.SubagentStart', quiet).catch(failClosed);
  on('classic.SubagentStop', quiet).catch(failClosed);
  on('classic.PostCompact', quiet).catch(failClosed);
  on('classic.Notification', quiet).catch(failClosed);
  on('classic.PermissionRequest', quiet).catch(failClosed);
  on('classic.PermissionDenied', quiet).catch(failClosed);
  on('classic.UserPromptExpansion', quiet).catch(failClosed);
  on('classic.MessageDisplay', quiet).catch(failClosed);
  on('classic.PreModelSwitch', quiet).catch(failClosed);
  on('classic.PostModelSwitch', quiet).catch(failClosed);
  on('classic.InstructionsLoaded', quiet).catch(failClosed);
  on('classic.FileChanged', quiet).catch(failClosed);
  on('classic.CwdChanged', quiet).catch(failClosed);
  on('classic.DirectoryAdded', quiet).catch(failClosed);
  on('classic.ConfigChange', quiet).catch(failClosed);
  on('classic.TaskCreated', quiet).catch(failClosed);
  on('classic.TaskCompleted', quiet).catch(failClosed);
  on('classic.TeammateIdle', quiet).catch(failClosed);
  on('classic.Elicitation', quiet).catch(failClosed);
  on('classic.ElicitationResult', quiet).catch(failClosed);
  on('classic.Interrupt', quiet).catch(failClosed);
};
