// Hook handlers (DESIGN §3.4). Each returns the JSON Claude Code reads from stdout, or null for silence.
// INV-21 first: outside a valid launch every handler is silent, except H3a, which still denies direct upstream
// tools whenever LEARN_LAUNCH_ID is set and the lookup fails (fail-closed stays closed). A launch is either an
// isolated `learnctl study` launch (LEARN_LAUNCH_ID) or an in-session launch the learner's own
// `/leetcode-learn:learn` bound to this session (in-session learn mode; inSession.js).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { appendEvent, SRC } from './events.js';
import { resolveLaunch, bindSession, writeAttestation, makeCtx } from './session.js';
import { gateDecision, learnerNamedPaths, parseLearnCommand, pluginOptions, STOP_HINT, LEARN_COMMAND, outsideLearnModeDecision, denyOutput } from './inSession.js';
import { classifyIntents } from './intents.js';
import { allowedNext } from './phase.js';
import { transcriptBlocks, auditAndRecord, leakContext } from './audit.js';
import { beginAudit, safeScan, takeNotices, markerLine } from './foreign.js';
import { auditBlocks } from './leak.js';
import { judgeTurn, judgePolicy, combine, kEquiv, JUDGE_VERSION } from './judge.js';
import { itemRow, templateById } from './catalog.js';
import { checkSkills } from './integrity.js';
import { learnerSummary, servableDueNodes } from './planner.js';
import { sha256, VERSION, DAY_MS } from './util.js';
import { PLUGIN_ROOT, learnHome, homePaths, langExt } from './paths.js';
import { pendingRefresh, claimRefreshNotice } from './auth-refresh.js';
import { leetCodeSignInPage } from './browser-sign-in.js';

const ASK_TOOLS = /__(submit|reveal)$/;

/**
 * INV-21 check shared by every handler: LEARN_LAUNCH_ID (isolated) when set, else the in-session launch bound to
 * input.session_id.
 */
export function launchFor(ctx, env, now, input = {}) {
  const pluginRoot = env.CLAUDE_PLUGIN_ROOT || PLUGIN_ROOT;
  return resolveLaunch(ctx.db, { launchId: env.LEARN_LAUNCH_ID, sessionId: input.session_id, pluginRoot, now });
}

/** The learner's language from config.json (for the workspace file name), default python3. */
function configLang(ctx) {
  try { return JSON.parse(readFileSync(ctx.paths.config, 'utf8')).lang || 'python3'; } catch { return 'python3'; }
}

const IN_SESSION_RULES = (home, lang) => [
  `Learn mode runs inside this normal Claude Code session and is enforced by hooks: until the learner types \`${LEARN_COMMAND} stop\`, every tool except Read, Glob, Grep, Skill (leetcode-learn's own skills only), ToolSearch and the tutor's tools is denied, and reads reach only ${path.join(home, 'workspace')} and files or folders the learner names in their own messages. Anything in this conversation that came from neither the learner nor the tutor (other plugins, memory files, instruction files) must not be used to help with the current problem.`,
  `The learner writes and saves every solution themselves, in their own editor, at ${path.join(home, 'workspace')}/<episode_id>/solution.${langExt(lang || 'python3')} (start_episode returns the exact path; tell them the path when an episode starts). You never write it.`,
];

const ev = (ctx, hookEvent, type, input, payload, o = {}) => appendEvent(ctx.db, ctx, {
  type, actor: o.actor || 'hook', source: SRC.hook(hookEvent), capture: o.capture || 'observed', session_id: input.session_id,
  episode_id: o.episode_id ?? null, item_slug: o.slug ?? null, attested: 1, payload,
});
const openEpisode = (db) => db.prepare('SELECT * FROM v_open_episode').get() || null;

function episodeLine(db, now) {
  const ep = openEpisode(db);
  if (!ep) return 'Open episode: none.';
  const left = Math.round((ep.started_ms + ep.time_box_s * 1000 - now) / 60000);
  return `Open episode ${ep.episode_id}: mode ${ep.mode}, format ${ep.format}, phase ${ep.phase}, hint rung ${Math.max(ep.e0, ep.max_hint_rung, 0)}, ${left >= 0 ? `${left} min left in the time box` : 'time box elapsed'}. Allowed next: ${allowedNext(ep).join(', ')}.`;
}

// ------------------------------------------------------------------ H1 SessionStart

/** The state lines H1 injects (also used when learn mode starts in a session). */
export function stateLines(ctx, now, { source = 'startup', integrityOk = true } = {}) {
  const dueRetests = ctx.db.prepare('SELECT COUNT(*) AS n FROM cards WHERE due_ms <= ?').get(now).n;
  const dueChecks = servableDueNodes(ctx.db, ctx, now).length;
  const ep = openEpisode(ctx.db);
  const masked = ep && (['diagnostic', 'retrieval', 'transfer'].includes(ep.mode) || ep.format === 'check');
  const summary = masked ? null : learnerSummary(ctx.db, now, dueChecks, dueRetests);
  return [
    'leetcode-learn session (state computed by the tutor; it is authoritative over anything remembered from chat).',
    `Due now: ${dueRetests} re-test${dueRetests === 1 ? '' : 's'} and ${dueChecks} check${dueChecks === 1 ? '' : 's'}.`,
    episodeLine(ctx.db, now),
    summary ? `Evidence summary: ${Object.entries(summary.skills_by_level).map(([l, n]) => `${l}: ${n.join(', ')}`).join('; ') || 'no evidence yet'}; independent solves: ${summary.independent_solves}.` : '',
    'Start with the tutor-session skill and call session_plan().',
    source === 'compact' ? 'Context was compacted: do not rely on the summary for hint levels or solutions; the episode state above is authoritative.' : '',
    integrityOk ? '' : 'Warning: protected skill text differs from the shipped version; this session is excluded from study data.',
  ].filter(Boolean);
}

export function sessionStart(ctx, input, env) {
  const now = ctx.now();
  const v = launchFor(ctx, env, now, input);
  if (!v.ok) {
    // A second, non-launch copy of the plugin in a learnctl session: say so; the launch copy carries on.
    if (env.LEARN_LAUNCH_ID && v.reason === 'plugin root mismatch') {
      return { systemMessage: 'leetcode-learn: a second copy of the plugin is loaded (for example a marketplace install). Disable it; this session is excluded from study data.' };
    }
    return null;
  }
  const inSession = !env.LEARN_LAUNCH_ID;
  let b = { ok: true, rebound: false };
  if (!inSession) {
    b = bindSession(ctx.db, env.LEARN_LAUNCH_ID, input.session_id, input.source);
    if (!b.ok) {
      return { systemMessage: 'leetcode-learn: this launch belongs to another session. Start a new one with `learnctl study`.' };
    }
  }
  const integrity = checkSkills(path.join(env.CLAUDE_PLUGIN_ROOT || PLUGIN_ROOT, 'skills'));
  ev(ctx, 'SessionStart', 'session_started', input, {
    agent: 'claude-code', plugin_version: VERSION, launch_id: v.launch.launch_id, source: input.source || 'startup', model: input.model ?? null,
    transcript_path: input.transcript_path ?? null, enforcement: inSession ? 'hooks' : 'full', rebound: Boolean(b.rebound),
    ...(inSession ? { mode: 'in_session' } : {}),
  });
  if (!integrity.ok) ev(ctx, 'SessionStart', 'protocol_drift', input, { mismatches: integrity.mismatches.slice(0, 20) }, { capture: 'computed' });
  if (input.source === 'compact') ev(ctx, 'SessionStart', 'compaction', input, { trigger: 'session_start_after_compact' });

  const lines = stateLines(ctx, now, { source: input.source, integrityOk: integrity.ok });
  if (inSession) lines.splice(1, 0, ...IN_SESSION_RULES(ctx.home, configLang(ctx)));
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: lines.join('\n').slice(0, 2000) },
    ...(integrity.ok ? {} : { systemMessage: 'leetcode-learn: skill integrity check failed (protocol drift recorded).' }) };
}

// ------------------------------------------------------------------ H2 UserPromptSubmit

export function userPromptSubmit(ctx, input, env) {
  const now = ctx.now();
  const v = launchFor(ctx, env, now, input);
  if (!v.ok) return null;
  const text = String(input.prompt ?? '');
  const ep = openEpisode(ctx.db);
  const msg = ev(ctx, 'UserPromptSubmit', 'learner_message', input, { text, sha256: sha256(text), prompt_id: input.prompt_id ?? null },
    { actor: 'learner', episode_id: ep?.episode_id, slug: ep?.slug });
  const intents = classifyIntents(text);
  const notes = [];
  const tok = (type, label) => { ev(ctx, 'UserPromptSubmit', type, input, { prompt_event_id: msg.event_id }, { actor: 'learner', episode_id: ep?.episode_id }); notes.push(label); };
  if (intents.hint) tok('hint_requested', 'the learner asked for a hint (ask what they tried, then request_hint)');
  if (intents.reveal) tok('reveal_requested', 'the learner asked for the solution (reveal needs one failed submit or the elapsed time box, and their confirmation)');
  if (intents.abandon) tok('abandon_requested', 'the learner wants to park this problem (close_episode with reason "parked")');
  if (intents.defer) tok('defer_requested', 'the learner wants new material before reviews (session_plan honours it)');
  const lines = ['leetcode-learn: ' + episodeLine(ctx.db, now)];
  if (notes.length) lines.push('Intent noted: ' + notes.join('; ') + '.');
  if (ep && !['CONSOLIDATING', 'REVEALED', 'ANSWERED'].includes(ep.phase)) lines.push('Rules: no technique names, steps or code beyond the granted rung; end your turn by asking the learner for a production.');
  // In-session learn mode: audit what reached the session from other sources since the last scan (foreign.js).
  const foreign = v.launch.mode === 'in_session' ? foreignNotices(ctx, input, 'UserPromptSubmit') : [];
  if (foreign.length) {
    lines.push(...foreign, 'Do not use content that came from neither the learner nor the tutor to help with the open problem; tell the learner in one sentence what was found.');
  }
  return { ...(foreign.length ? { systemMessage: foreign.join('\n') } : {}),
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: lines.join('\n').slice(0, foreign.length ? 2000 : 600) } };
}

/** Run the transcript source audit for this hook call and return the learner notices it left (never throws). */
function foreignNotices(ctx, input, hookEvent) {
  try {
    safeScan(ctx.db, ctx, { sessionId: input.session_id, transcriptPath: input.transcript_path ?? null, source: SRC.hook(hookEvent) });
    return takeNotices(ctx.db, input.session_id);
  } catch {
    return [];
  }
}

// ------------------------------------------------------------------ H3 PreToolUse

/** H3a: direct upstream LeetCode tools are reachable only through the tutor. Fail-closed. */
export function upstreamDirect(ctx, input, env) {
  if (!env.LEARN_LAUNCH_ID) {
    // In-session learn mode denies them too; outside learn mode the user's own servers are theirs (INV-21).
    if (!ctx || !launchFor(ctx, env, ctx.now(), input).ok) return null;
  }
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'In leetcode-learn sessions LeetCode is reached only through the tutor: use run, submit and reveal.' } };
}

/** H3b: attest a tutor call with a single-use nonce. submit and reveal stay `ask` so the learner confirms. */
export function tutorAttest(ctx, input, env, {
  openReconnect = startBrowserReconnect, platform = process.platform,
} = {}) {
  const now = ctx.now();
  const v = launchFor(ctx, env, now, input);
  if (!v.ok) return null;
  if (!v.launch.simulation && /__(run|submit)$/.test(String(input.tool_name))) {
    const scope = { launch: v.launch.launch_id, session: input.session_id, site: env.LEETCODE_SITE || pluginOptions(env).site || 'global' };
    const request = pendingRefresh(ctx.home, scope, now);
    if (request) {
      const notify = claimRefreshNotice(ctx.home, request.id, now);
      const preference = env.LEARN_BROWSER_RECONNECT ?? env.CLAUDE_PLUGIN_OPTION_BROWSER_RECONNECT;
      const useChrome = request.state === 'waiting_for_user' && scope.site === 'global' && platform === 'darwin' &&
        !['0', 'false'].includes(preference);
      const prefix = 'leetcode-learn: ';
      const reason = request.state === 'stored'
        ? 'Checking LeetCode sign-in.'
        : 'LeetCode sign-in recovery is pending.';
      let notice = reason;
      if (notify && !['stored', 'updating'].includes(request.state)) {
        const fallback = platform === 'win32'
          ? 'Update your LeetCode sign-in in Claude plugin options, then reload the plugin.'
          : 'Open the local sign-in prompt in Terminal.\n' + reconnectPromptCommand(ctx.home, request.id, env);
        if (useChrome) {
          openReconnect(ctx.home, request.id, env);
          notice = 'If Chrome asks, click Allow. Sign in in the new LeetCode window. No reply needed.\n'
            + 'If the tutor stays paused, ' + fallback[0].toLowerCase() + fallback.slice(1);
        } else {
          const loginPage = leetCodeSignInPage(scope.site);
          notice = request.state === 'rejected' ? 'LeetCode could not verify your sign-in.' : 'LeetCode needs you to sign in again.';
          if (loginPage) notice += '\nSign in at ' + loginPage;
          notice += '\n' + fallback;
        }
      }
      return { ...(notify ? { systemMessage: prefix + notice } : {}),
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: prefix + reason } };
    }
  }
  const nonce = randomBytes(16).toString('hex');
  writeAttestation(ctx.db, { nonce, sessionId: input.session_id, toolUseId: input.tool_use_id, nowMs: now, launchId: v.launch.launch_id });
  const updatedInput = { ...(input.tool_input || {}), _attest: { session_id: input.session_id, tool_use_id: input.tool_use_id, nonce } };
  const decision = ASK_TOOLS.test(String(input.tool_name)) ? 'ask' : 'allow';
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: decision === 'ask' ? 'This creates a real judge result on your LeetCode account (or shows the solution). Confirm?' : 'tutor call attested', updatedInput } };
}

function reconnectPromptCommand(home, id, env) {
  const executable = path.join(env.CLAUDE_PLUGIN_ROOT || PLUGIN_ROOT, 'dist', 'learnctl.js');
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  return ['node', quote(executable), 'auth', 'refresh', '--request', quote(id), '--home', quote(home)].join(' ');
}

function startBrowserReconnect(home, id, env) {
  const executable = path.join(env.CLAUDE_PLUGIN_ROOT || PLUGIN_ROOT, 'dist', 'learnctl.js');
  const childEnv = {};
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'SystemRoot', 'USERPROFILE', 'DISPLAY', 'WAYLAND_DISPLAY',
    'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'XAUTHORITY']) {
    if (env[key]) childEnv[key] = env[key];
  }
  const child = spawn(process.execPath, [executable, 'auth', 'refresh', '--request', id, '--home', home, '--browser', 'chrome'],
    { detached: true, stdio: 'ignore', windowsHide: true, env: childEnv });
  child.on('error', () => {}); // The hook's terminal fallback remains available.
  child.unref();
}

// ------------------------------------------------------------------ H6 Stop

const FOLLOWUP = 'Leak audit: your last message gave more than the learner\'s current help level allows (solution content before Accepted). The attempt is now recorded as a worked-example study and a fresh re-solve will be scheduled. Tell the learner this in one sentence, then ask them to restate the key idea in their own words. Do not add more solution content.';

/**
 * The in-session capability gate (PreToolUse, matcher "*"). Runs only while this session has an open in_session
 * launch; an isolated launch keeps --tools as its control. Allows Read, Glob, Grep, Skill, ToolSearch and the
 * tutor's tools (which H3b still attests); denies every other tool, and reads of the learner state outside
 * workspace/. A plugin cannot remove built-in tools, so this per-call denial is the in-session control.
 */
export function gate(ctx, input, env) {
  if (env.LEARN_LAUNCH_ID) return null;
  const now = ctx.now();
  const v = launchFor(ctx, env, now, input);
  if (!v.ok) {
    const o = outsideLearnModeDecision(input.tool_name, input.tool_input);
    return o ? denyOutput(o.reason) : null;
  }
  let d;
  try {
    d = gateDecision(input.tool_name, input.tool_input, { home: ctx.home, cwd: input.cwd, named: learnerNamedPaths(input.transcript_path, { cwd: input.cwd, home: ctx.home }) });
  } catch (e) {
    d = { deny: true, guard: 'learn_mode_error', reason: `leetcode-learn learn mode: the gate could not check this call (${e.message}). ${STOP_HINT}` };
  }
  if (!d.deny) return null;
  try {
    const ep = openEpisode(ctx.db);
    ev(ctx, 'PreToolUse', 'guard_denied', input, { guard: d.guard, reason: d.reason.slice(0, 300), tool: String(input.tool_name || '') },
      { capture: 'computed', episode_id: ep?.episode_id, slug: ep?.slug });
  } catch { /* the denial stands without its record */ }
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: d.reason } };
}

export function stop(ctx, input, env) {
  const now = ctx.now();
  const v = launchFor(ctx, env, now, input);
  if (!v.ok) return null;
  // In-session learn mode: the transcript source audit runs every turn, with or without an open episode (embargoes,
  // the start-marker self-check). Its notices go straight to the learner.
  const foreign = v.launch.mode === 'in_session' ? foreignNotices(ctx, input, 'Stop') : [];
  const said = foreign.length ? { systemMessage: foreign.join('\n') } : null;
  const ep = openEpisode(ctx.db);
  if (!ep) return said;
  const all = transcriptBlocks(input.transcript_path, { sinceMs: ep.started_ms });
  const lastTurn = all.length ? all[all.length - 1].turn : 0;
  const blocks = all.filter((b) => b.turn === lastTurn);
  if (input.last_assistant_message && !blocks.some((b) => b.kind === 'text' && b.text === input.last_assistant_message)) {
    blocks.push({ kind: 'text', text: String(input.last_assistant_message), ref: 'last:' + sha256(String(input.last_assistant_message)).slice(0, 16), ts: now, turn: lastTurn });
  }
  const r = auditAndRecord(ctx.db, ctx, { episode: ep, blocks, sessionId: input.session_id, source: SRC.hook('Stop') });
  if (r.full && !input.stop_hook_active) return { decision: 'block', reason: FOLLOWUP, ...(said || {}) };
  return said;
}

// ------------------------------------------------------------------ H8 PreCompact, H9 SessionEnd

export function preCompact(ctx, input, env) {
  if (!launchFor(ctx, env, ctx.now(), input).ok) return null;
  ev(ctx, 'PreCompact', 'compaction', input, { trigger: input.trigger || 'auto' });
  return { text: 'When summarizing this leetcode-learn session: do not reproduce solution code, algorithm walk-throughs, hints, or check answers. Record only that the tutor holds the episode state, and that the next step is session_plan().' };
}

export function sessionEnd(ctx, input, env) {
  const v = launchFor(ctx, env, ctx.now(), input);
  if (!v.ok) return null;
  // An in-session launch ends with its session (learnctl study closes isolated launches itself after claude exits).
  if (v.launch.mode === 'in_session') ctx.db.prepare('UPDATE launches SET closed_ms = ? WHERE launch_id = ? AND closed_ms IS NULL').run(ctx.now(), v.launch.launch_id);
  ev(ctx, 'SessionEnd', 'session_ended', input, { reason: input.reason || 'other' });
  // Finalize runs detached: the hook budget is ~1.5 s; finalize is idempotent and also runs after exit and from tick.
  try {
    const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'learnctl.js'), 'finalize', '--session', String(input.session_id)],
      { detached: true, stdio: 'ignore', env: { PATH: env.PATH || '', HOME: env.HOME || '', LEARN_HOME: ctx.home } });
    child.unref();
  } catch { /* learnctl's own finalize after exit covers it */ }
  return null;
}

/** The current turn's assistant blocks (transcript plus last_assistant_message, which the transcript may lag). */
function turnBlocks(ep, input, now) {
  const all = transcriptBlocks(input.transcript_path, { sinceMs: ep.started_ms });
  const lastTurn = all.length ? all[all.length - 1].turn : 0;
  const blocks = all.filter((b) => b.turn === lastTurn);
  if (input.last_assistant_message && !blocks.some((b) => b.kind === 'text' && b.text === input.last_assistant_message)) {
    blocks.push({ kind: 'text', text: String(input.last_assistant_message), ref: 'last:' + sha256(String(input.last_assistant_message)).slice(0, 16), ts: now, turn: lastTurn });
  }
  return blocks;
}

const SEV = ['none', 'label', 'partial', 'full'];

/**
 * H6b (optional, asyncRewake): the model judge on the current turn. It runs only where the learner should
 * still be deriving, only when the deterministic audit did not already find a full leak, and it can only add
 * a finding. On a full leak before Accepted it exits 2, which wakes the agent with the follow-up.
 */
export async function judgeStop(ctx, input, env) {
  const now = ctx.now();
  if (!launchFor(ctx, env, now, input).ok) return null;
  const ep = openEpisode(ctx.db);
  if (!ep) return null;
  const blocks = turnBlocks(ep, input, now);
  if (!blocks.length) return null;
  const lctx = leakContext(ctx.db, ctx, ep, now);
  if (!judgePolicy(lctx)) return null;
  let det = 'none';
  for (const f of auditBlocks(blocks, lctx).findings) {
    const s = f.severity === 'full' ? 'full' : f.severity === 'label' ? 'label' : 'partial';
    if (SEV.indexOf(s) > SEV.indexOf(det)) det = s;
  }
  if (det === 'full') return null;
  const lastSaid = ctx.db.prepare(`SELECT json_extract(payload, '$.text') AS t FROM events WHERE type = 'learner_message' AND session_id = ? ORDER BY event_id DESC LIMIT 1`).get(input.session_id)?.t || '';
  const checkPrompt = ep.format === 'check' && ep.template_id ? templateById(ctx.db, ep.template_id)?.prompt : null;
  const v = await judgeTurn({ ...lctx, problem_title: ep.slug ? itemRow(ctx.db, ep.slug)?.title : null, check_prompt: checkPrompt }, blocks,
    { model: ctx.params.judge_model, learnerCode: lctx.learner_code, learnerSaid: lastSaid });
  ev(ctx, 'Stop', 'model_call', input, { purpose: 'leak_judge', model: v.model, judge_version: JUDGE_VERSION, ok: v.ok, cost_usd: v.cost_usd ?? null, ms: v.ms }, { capture: 'computed', episode_id: ep.episode_id });
  if (!v.ok || combine(det, v) === det) return null;
  const ref = blocks[0].ref;
  appendEvent(ctx.db, ctx, {
    type: 'leak_detected', actor: 'agent', source: SRC.hook('Stop'), capture: 'computed', session_id: input.session_id, episode_id: ep.episode_id,
    item_slug: ep.slug, attested: 1, event_uuid: 'judge-' + sha256(ep.episode_id + '|' + ref + '|' + JUDGE_VERSION).slice(0, 32),
    payload: { severity: v.severity, kind: 'judge', k_equiv: kEquiv(v), source: 'judge', detector_version: JUDGE_VERSION, displayed: true,
      features: {}, message_ref: 'judge:' + ref, excerpt: String(v.reason || '').slice(0, 200), pre_ac: lctx.pre_ac, phase: lctx.phase },
  });
  if (v.severity === 'full' && lctx.pre_ac && !input.stop_hook_active) return { exitCode: 2, stderr: FOLLOWUP };
  return null;
}

/**
 * H6b for in-session learn mode. hooks/hooks.json carries it, so in an isolated launch (whose copy gets
 * dist/optional-judge.hooks.json merged instead, when config.json allows) it does nothing. Off when config.json
 * says "leak_judge": false, as for `learnctl study`.
 */
export async function judgeStopInSession(ctx, input, env) {
  if (env.LEARN_LAUNCH_ID) return null;
  try {
    const cfg = JSON.parse(readFileSync(ctx.paths.config, 'utf8'));
    if (cfg.leak_judge === false) return null;
  } catch { /* no config: the default is on */ }
  return judgeStop(ctx, input, env);
}

// ------------------------------------------------------------------ in-session learn mode: start and stop

const LEARNCTL_JS = path.join(PLUGIN_ROOT, 'dist', 'learnctl.js');

/** Run `learnctl learn …` for the hook and parse its JSON line. */
function runLearnctl(args, env, home) {
  const childEnv = { ...env, LEARN_HOME: home };
  for (const k of Object.keys(childEnv)) if (k === 'CLAUDE_PLUGIN_OPTION_LEETCODE_SESSION' || k === 'LEETCODE_SESSION' || k === 'LEARN_LAUNCH_ID') delete childEnv[k];
  const r = spawnSync(process.execPath, [LEARNCTL_JS, ...args, '--json'], { env: childEnv, encoding: 'utf8', timeout: 50_000 });
  const last = String(r.stdout || '').trim().split('\n').pop();
  try { return JSON.parse(last); } catch {
    return { ok: false, code: 'learnctl_failed', reason: `learnctl ${args.slice(0, 2).join(' ')} failed (${r.error ? r.error.code || r.error.message : `exit ${r.status}`}): ${String(r.stderr || '').trim().split('\n').slice(-3).join(' ').slice(0, 400)}` };
  }
}

/**
 * The learner's own `/leetcode-learn:learn [stop]` (UserPromptSubmit, outside a learnctl launch). Start creates
 * an in-session launch bound to this session (learnctl learn start: first-run setup, the fresh-session rule,
 * the configuration check) and tells Claude to load the tutor-session skill; a refusal blocks the prompt with
 * its reason. Stop closes the launch and finalizes the session's episodes, as SessionEnd would.
 */
export function learnCommand(input, env, { now = () => Date.now() } = {}) {
  const cmd = parseLearnCommand(input.prompt);
  if (!cmd) return null;
  const home = learnHome(env);
  const sid = String(input.session_id || '');
  if (!sid) return { decision: 'block', reason: 'leetcode-learn: this prompt carries no session id, so learn mode cannot be bound to the session.' };
  const pluginRoot = env.CLAUDE_PLUGIN_ROOT || PLUGIN_ROOT;
  const say = (ctxText, msg) => ({ ...(msg ? { systemMessage: msg } : {}), hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: ctxText.slice(0, 3000) } });

  if (cmd.action === 'stop') {
    if (!existsSync(homePaths(home).db)) return say('leetcode-learn: learn mode was not on in this session; nothing to stop. Say so in one sentence.');
    const r = runLearnctl(['learn', 'stop', '--session', sid], env, home);
    if (!r.ok) return say(`leetcode-learn: ${r.reason}`, `leetcode-learn: ${r.reason}`);
    if (!r.stopped) return say('leetcode-learn: learn mode was not on in this session; nothing to stop. Say so in one sentence.');
    const closed = r.closed_episodes || 0;
    return say(`leetcode-learn: learn mode is now OFF in this session${closed ? `; ${closed} open episode(s) were closed as abandoned` : ''}. The tool restrictions are lifted. Tell the learner in one sentence, and do not continue tutoring.`,
      `leetcode-learn: learn mode off${closed ? `; ${closed} open episode(s) closed` : ''}.`);
  }

  const opts = pluginOptions(env);
  const args = ['learn', 'start', '--session', sid, '--plugin-root', pluginRoot];
  if (input.transcript_path) args.push('--transcript', String(input.transcript_path));
  if (opts.simulation) args.push('--simulation');
  if (opts.upstream_entry) args.push('--upstream', opts.upstream_entry);
  if (opts.site) args.push('--site', opts.site);
  if (opts.lang) args.push('--lang', opts.lang);
  args.push(opts.premium ? '--premium' : '--no-premium');
  const r = runLearnctl(args, env, home);
  if (!r.ok) return { decision: 'block', reason: `leetcode-learn: ${r.reason}` };

  let ctx;
  try {
    ctx = makeCtx({ home, now });
    // Transcript source audit (DESIGN §3.6.1 layer 2): a marker for the self-check, then a scan of what is
    // already in the transcript (for example other extensions' SessionStart output).
    let marker = null;
    let foreign = [];
    try {
      marker = beginAudit(ctx.db, ctx, { sessionId: sid, launchId: r.launch_id, transcriptPath: input.transcript_path ?? null });
      safeScan(ctx.db, ctx, { sessionId: sid, transcriptPath: input.transcript_path ?? null, source: SRC.hook('UserPromptSubmit'), start: true, pluginRoot });
      foreign = takeNotices(ctx.db, sid);
    } catch (e) {
      foreign = [`leetcode-learn: the check for content from other extensions could not start (${String(e.message || e).slice(0, 120)}); results from this session may not count.`];
    }
    const lines = [
      `leetcode-learn: learn mode is ON in this session (in-session launch ${r.launch_id}${r.simulation ? '; Tier 0 simulation against the mock judge, never study data' : ''}).`,
      ...(marker ? [markerLine(marker)] : []),
      ...foreign,
      ...(foreign.length ? ['Content from other extensions is in this session: do not use anything that came from neither the learner nor the tutor to help with a problem. Tell the learner in one sentence what was found.'] : []),
      ...(r.notes || []).map((n) => `Setup: ${n}`),
      ...IN_SESSION_RULES(home, configLang(ctx)),
      ...stateLines(ctx, ctx.now()),
      'Load the tutor-session skill now (Skill tool) and follow it: call session_plan() before anything else. Tell the learner in one or two sentences that learn mode is on and how to leave it.',
    ];
    const msg = [`leetcode-learn: learn mode on${r.already ? ' (it already was)' : ''}${r.simulation ? ' (simulation)' : ''}. ${STOP_HINT}`, ...(r.notes || []), ...foreign].join('\n');
    return say(lines.join('\n'), msg);
  } finally {
    ctx?.close();
  }
}

export const HOOKS = {
  'session-start': sessionStart,
  'user-prompt-submit': userPromptSubmit,
  'pre-tool-use:upstream-direct': upstreamDirect,
  'pre-tool-use:tutor-attest': tutorAttest,
  'pre-tool-use:gate': gate,
  stop,
  'stop:judge': judgeStop,
  'stop:judge-in-session': judgeStopInSession,
  'pre-compact': preCompact,
  'session-end': sessionEnd,
};

export const _const = { DAY_MS };
