// Hook handlers (DESIGN §3.4). Each returns the JSON Claude Code reads from stdout, or null for silence.
// INV-21 first: outside a valid launch every handler is silent, except H3a, which still denies direct upstream
// tools whenever LEARN_LAUNCH_ID is set and the lookup fails (fail-closed stays closed). A launch is either an
// isolated `learnctl study` launch (LEARN_LAUNCH_ID) or an in-session launch the learner's own
// `/leetcode-learn:learn` bound to this session (in-session learn mode; inSession.js).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { appendEvent, episodeEvents, SRC } from './events.js';
import { resolveLaunch, findInSessionLaunch, bindSession, writeAttestation, makeCtx, sessionHome } from './session.js';
import { gateDecision, learnerNamedPaths, parseLearnCommand, pluginOptions, STOP_HINT, LEARN_COMMAND, outsideLearnModeDecision, denyOutput, confidenceAnswer } from './inSession.js';
import { parseConfidence } from './verbatim.js';
import { classifyIntents } from './intents.js';
import { allowedNext } from './phase.js';
import { turnBlocks, blockHash, auditAndRecord, ownHelpInTurn, toldOfLeak, leakContext, givenHints } from './audit.js';
import { beginAudit, safeScan, takeNotices, markerLine } from './foreign.js';
import { auditBlocks, decides, extractCodeBlocks } from './leak.js';
import { judgeClaude, judgeTurn, judgePolicy, readWhole, kEquiv, JUDGE_VERSION } from './judge.js';
import { titleHidden } from './sanitize.js';
import { launchProcesses, recordProcess } from './host-process.js';
import { getMeta, setMeta, openDb, tx } from './db.js';
import { standingLeaks, visitOnly } from './evidence.js';
import { rebuildOrKeep } from './projector.js';
import { itemRow, templateById } from './catalog.js';
import { checkSkills } from './integrity.js';
import { learnerSummary, servableDueNodes } from './planner.js';
import { messages, openedAt, solutionRequest, questionSettled, shownSolution } from './requests.js';
import { answerOwed, recordUnopened, solutionsShown, tells } from './unopened.js';
import { proseOf, SAME_CODE } from './elsewhere.js';
import { attemptMessages, pastedAny, pastedCode, readWorkspace } from './pasted.js';
import { GuardError, sha256, VERSION, DAY_MS } from './util.js';
import { PLUGIN_ROOT, learnHomes, homePaths, langExt } from './paths.js';
import { pendingRefresh, claimAttempt, attemptProblem } from './auth-refresh.js';
import { signInNotice, signInPlan } from './browser-sign-in.js';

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
  'For the confidence you may show buttons: AskUserQuestion with exactly the confidence question in the tutor-session skill (no other question gets buttons, and never fill in answers); the learner still types the plan.',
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
  return `Open episode ${ep.episode_id}: mode ${ep.mode}, format ${ep.format}, phase ${ep.phase}, hint rung ${Math.max(ep.max_hint_rung, 0)}${now > ep.started_ms + ep.time_box_s * 1000 ? ', time limit over' : ''}. Allowed next: ${allowedNext(ep).join(', ')}.`;
}

// ------------------------------------------------------------------ H1 SessionStart

/** The state lines H1 injects (also used when learn mode starts in a session). */
export function stateLines(ctx, now, { source = 'startup', integrityOk = true, simulation = false } = {}) {
  const dueRetests = ctx.db.prepare('SELECT COUNT(*) AS n FROM cards WHERE due_ms <= ?').get(now).n;
  const dueChecks = servableDueNodes(ctx.db, ctx, now).length;
  const ep = openEpisode(ctx.db);
  const masked = ep && (['diagnostic', 'retrieval', 'transfer'].includes(ep.mode) || ep.format === 'check');
  const summary = masked ? null : learnerSummary(ctx.db, now, dueChecks, dueRetests);
  return [
    'leetcode-learn session (state computed by the tutor; it is authoritative over anything remembered from chat).',
    simulation ? 'This is a simulation with a mock judge that accepts everything: nothing in it counts in the learner\'s real record. Say so when you speak of their progress.' : '',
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
  recordProcess(ctx.db, v.launch.launch_id, env, { fresh: input.source === 'resume' });
  const integrity = checkSkills(path.join(env.CLAUDE_PLUGIN_ROOT || PLUGIN_ROOT, 'skills'));
  ev(ctx, 'SessionStart', 'session_started', input, {
    agent: 'claude-code', plugin_version: VERSION, launch_id: v.launch.launch_id, source: input.source || 'startup', model: input.model ?? null,
    transcript_path: input.transcript_path ?? null, enforcement: inSession ? 'hooks' : 'full', rebound: Boolean(b.rebound),
    ...(inSession ? { mode: 'in_session' } : {}),
  });
  if (!integrity.ok) ev(ctx, 'SessionStart', 'protocol_drift', input, { mismatches: integrity.mismatches.slice(0, 20) }, { capture: 'computed' });
  if (input.source === 'compact') ev(ctx, 'SessionStart', 'compaction', input, { trigger: 'session_start_after_compact' });

  const lines = stateLines(ctx, now, { source: input.source, integrityOk: integrity.ok, simulation: Boolean(v.launch.simulation) });
  if (inSession) lines.splice(1, 0, ...IN_SESSION_RULES(ctx.home, configLang(ctx)));
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: lines.join('\n').slice(0, 4000) },
    ...(integrity.ok ? {} : { systemMessage: 'leetcode-learn: skill integrity check failed (protocol drift recorded).' }) };
}

// ------------------------------------------------------------------ PostToolUse: the confidence buttons

/**
 * The learner's answer to the confidence question (AskUserQuestion, learn mode only). The gate let only the fixed
 * question through, without answers, so what comes back was picked or typed by the learner: recorded as their
 * learner_choice, which the tutor accepts as the plan's confidence (tools.js record kind=plan).
 */
export function postToolUse(ctx, input, env) {
  if (input.tool_name !== 'AskUserQuestion') return null;
  const v = launchFor(ctx, env, ctx.now(), input);
  if (!v.ok) return null;
  const a = confidenceAnswer(input.tool_input, input.tool_response);
  if (!a) return null;
  const value = a.typed ? parseConfidence(a.text) : a.value;
  const ep = openEpisode(ctx.db);
  ev(ctx, 'PostToolUse', 'learner_choice', input, { kind: 'confidence', label: a.label, text: a.typed ? a.text : null, value: value ?? null, typed: a.typed, tool_use_id: input.tool_use_id ?? null },
    { actor: 'learner', episode_id: ep?.episode_id, slug: ep?.slug });
  const said = a.typed ? `typed "${a.text.slice(0, 80)}"` : `picked "${a.label}"`;
  const line = a.typed && value === null
    ? `leetcode-learn: the learner ${said} on the confidence question, which states no single number. Record the plan without a confidence; do not ask again.`
    : `leetcode-learn: the learner ${said} on the confidence question: confidence=${value === null ? 'null (not sure)' : value}. Record it with their own typed plan: record(kind="plan", text=<their plan words>, confidence=${value === null ? 'null' : value}).`;
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: line } };
}

// ------------------------------------------------------------------ H2 UserPromptSubmit

const RULES = 'Rules: no technique names, steps or code beyond the granted rung (a generic definition of a term the learner asks about is fine); no verdict predictions; at most one question.';
const ON_REQUEST = " A request in any wording counts: act now, with the learner's whole sentence as `asked`. Refused, postponed or asked-about is not a request. Only discouraged: one push, using only what they already have.";
const RULES_BY_MODE = {
  acquisition: ON_REQUEST + ' On their reasoning say yes or no first; on whether the approach is right, only after a level 2+ hint. Never promise unrun code passes.',
  retrieval: ON_REQUEST + ' Do not say whether their reasoning is right before a level 2+ hint.',
  transfer: ON_REQUEST + ' Never say whether their reasoning or approach is right.',
};

/** The per-turn rules for the open episode; placement and short checks give no help at all. */
export function rulesLine(ep) {
  const help = ep.format === 'solve' ? RULES_BY_MODE[ep.mode] : null;
  return RULES + (help ?? ' No hints, no solution, no yes or no on their reasoning. A request to stop counts in any wording.' + (ep.format === 'check' ? ' If they do not know or want the answer, call reveal: it ends the check.' : ep.mode === 'diagnostic' ? ' If they ask for a hint or the solution, call request_hint or reveal: that is how the check ends.' : ''));
}

const OTHER_PROBLEM = 'If they want to do another problem instead, however briefly they name it (a bare number is a name): start_episode(slug, asked) sets this one aside and opens it. If they want the answer to another one: the same with wants="answer", then reveal. Comparing this one with another is not that.';
const ANSWER_NOW = ' If they want the solution, now or in the message that opened this problem, and have not taken that back: reveal now, no plan needed, no further question.';

/** Only once they pasted code: a tutor that has not loaded the skill reads it here. */
const NOT_THEIRS = ' If they said that code they pasted is not theirs: submit(episode_id, not_theirs=<that sentence of theirs>). Submit what they ask to submit, whoever wrote it.';

/** While nothing is open, what the learner reads about a problem reaches no record: the tutor is asked to open it first. */
const NONE_OPEN = ' What is said about a problem now is not recorded. To do one, or for help or an answer, however they name it: first start_episode(item=<titleSlug>, asked=<their whole sentence>, wants="answer" if they want the solution itself); then reveal shows it. '
  + 'Do not write a solution yourself unless start_episode says so. One they solved: open nothing; show its code or, with no file, your own. Do not ask for a path. General questions, comparing problems, and talking over one they solved or saw need no call.';

// The host delivers a finished background hook as a prompt that is this block, sometimes with its own reminder after it.
// The learner did not type it, so it is not stored as their words.
const HOST_BLOCK = /^\s*<task-notification>[\s\S]*?<\/task-notification>\s*(?:<system-reminder>[\s\S]*<\/system-reminder>\s*)?$/;

/** For the learner, when their message could not be stored: the tutor would refuse every quote of it. */
export const NOT_RECORDED = 'leetcode-learn: your last message was not recorded, so please send it again. 你的上一条消息没有记录下来，请再发一次。';

/** What the prompt hook says then: the learner reads it, and Claude does not act on words that the tutor does not have. */
export const notRecorded = () => ({ systemMessage: NOT_RECORDED, hookSpecificOutput: { hookEventName: 'UserPromptSubmit',
  additionalContext: "leetcode-learn: the learner's last message was not recorded, so the tutor would refuse it. Call no tool and do not act on it: ask them in one sentence to send it again." } });

export function userPromptSubmit(ctx, input, env) {
  const now = ctx.now();
  const v = launchFor(ctx, env, now, input);
  if (!v.ok) return null;
  const text = String(input.prompt ?? '');
  const ep = openEpisode(ctx.db);
  const typed = !HOST_BLOCK.test(text);
  let msg;
  try {
    msg = typed && ev(ctx, 'UserPromptSubmit', 'learner_message', input, { text, sha256: sha256(text), prompt_id: input.prompt_id ?? null },
      { actor: 'learner', episode_id: ep?.episode_id, slug: ep?.slug });
  } catch {
    return notRecorded(); // another process held the lock all the time, or the disk is full
  }
  recordProcess(ctx.db, v.launch.launch_id, env); // a launch from before processes were recorded, or a resume whose hook was cut off
  const intents = typed ? classifyIntents(text) : {};
  const lines = ['leetcode-learn: ' + episodeLine(ctx.db, now) + (!ep && typed ? NONE_OPEN : '')];
  const owed = !ep && typed && answerOwed(ctx.db, input);
  if (owed) lines.push(owed);
  if (intents.defer) {
    ev(ctx, 'UserPromptSubmit', 'defer_requested', input, { prompt_event_id: msg.event_id }, { actor: 'learner', episode_id: ep?.episode_id });
    lines.push('Intent noted: the learner wants new material before reviews (session_plan honours it).');
  }
  if (ep && !['CONSOLIDATING', 'REVEALED', 'ANSWERED'].includes(ep.phase)) lines.push(rulesLine(ep));
  if (ep && ep.format === 'solve' && !['CONSOLIDATING', 'REVEALED'].includes(ep.phase)) lines.push(OTHER_PROBLEM + (ep.phase === 'PRESENTED' && ep.mode !== 'diagnostic' && questionSettled(ctx.db, ep) ? ANSWER_NOW : '')
    + (typed && pastedAny(ctx.db, ep) ? NOT_THEIRS : ''));
  // In-session learn mode: audit what reached the session from other sources since the last scan (foreign.js).
  const foreign = v.launch.mode === 'in_session' ? foreignNotices(ctx, input, 'UserPromptSubmit') : [];
  if (foreign.length) {
    lines.push(...foreign, 'Do not use content that came from neither the learner nor the tutor to help with the open problem; tell the learner in one sentence what was found.');
  }
  const said = [...foreign, ...judgeOffNotice(ctx, v.launch, input)];
  return { ...(said.length ? { systemMessage: said.join('\n') } : {}),
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: lines.join('\n').slice(0, foreign.length ? 2800 : 1400) } };
}

/** For the learner, once per launch: only the rules look for answer leaks, because the judge cannot be started. */
export const JUDGE_OFF = 'leetcode-learn: the second check for answer leaks is off in this session, because Claude Code could not be started for it. The built-in rules still check every message. To see why, type /leetcode-learn:doctor in another session. '
  + '第二道答案泄露检查没能启动，这次只用内置规则检查。想看原因，请在另一个会话里输入 /leetcode-learn:doctor。';

function judgeOffNotice(ctx, launch, input) {
  if (getMeta(ctx.db, 'judge_off_told') === launch.launch_id) return [];
  const last = ctx.db.prepare(`SELECT json_extract(payload, '$.not_started') AS why FROM events WHERE type = 'model_call' AND session_id = ? ORDER BY event_id DESC LIMIT 1`).get(input.session_id);
  if (!last?.why) return [];
  try { setMeta(ctx.db, 'judge_off_told', launch.launch_id); } catch { return []; } // said with the next message
  return [JUDGE_OFF];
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

/** What the confirmation box says, in both languages: the hook has no reliable way to know the learner's. */
const CONFIRM = {
  submit: 'Submit to LeetCode? This creates a real submission on your account. / 要提交到 LeetCode 吗？你的账号里会留下一次真实的提交记录。',
  submit_not_theirs: 'Submit to LeetCode? This creates a real submission on your account. You said this code is not yours, so it does not count as solved on your own. / 要提交到 LeetCode 吗？你的账号里会留下一次真实的提交记录。你说过这段代码不是你写的，所以不算你自己做出来的。',
  reveal: "Show the solution to {title}? This problem will be recorded as 'saw the solution' and comes back in a day to redo from a blank file. / 现在看 {title} 的答案吗？这道题会记为「看过答案」，过一天会再拿出来，从空白文件重做。",
  reveal_solved: 'Show the solution to {title}? You solved this problem before, and that result stays. / 现在看 {title} 的答案吗？这道题你以前做出来过，成绩不变。',
  reveal_check: "This problem is a placement check. End the check and show the solution? It will be recorded as 'saw the solution' and comes back in a day to redo from a blank file. / 这道是用来摸底的题。要结束摸底，现在看答案吗？这道题会记为「看过答案」，过一天会再拿出来，从空白文件重做。",
  reveal_answer: 'Show the answer to this short check? It counts as not known yet, and one like it comes back soon. / 要看这道小测的答案吗？这次会记为还不会，过两天再考一次类似的。',
  reveal_after: 'Show a reference solution to {title}? You have already passed, and that result stays. / 要看一份 {title} 的参考答案吗？你已经通过了，成绩不变。',
};

/** The box with the name of the problem, so that a wrong one is noticed; without it where the mode hides the title. */
function boxText(db, ep, box) {
  const item = ep?.slug ? itemRow(db, ep.slug) : null;
  const named = item && !titleHidden(ep.mode, () => item.title_leaks_pattern === 1);
  return CONFIRM[box]?.replace(/ to \{title\}| \{title\} 的/g, (m) => (named ? m.replace('{title}', () => item.title) : ''));
}

/** H3b: attest a tutor call with a single-use nonce. submit and reveal stay `ask` so the learner confirms. */
export function tutorAttest(ctx, input, env, {
  openReconnect = startBrowserReconnect, platform = process.platform, plan = signInPlan,
} = {}) {
  const now = ctx.now();
  const v = launchFor(ctx, env, now, input);
  if (!v.ok) return null;
  if (!v.launch.simulation && /__(run|submit)$/.test(String(input.tool_name))) {
    const scope = { launch: v.launch.launch_id, session: input.session_id, site: env.LEETCODE_SITE || pluginOptions(env).site || 'global' };
    const request = pendingRefresh(ctx.home, scope, now);
    if (request) {
      const prefix = 'leetcode-learn: ';
      const reason = request.state === 'stored' ? 'Checking LeetCode sign-in.' : 'LeetCode sign-in recovery is pending.';
      return { systemMessage: prefix + blockedNotice(ctx.home, request, env, { openReconnect, platform, plan, now }),
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: prefix + reason } };
    }
  }
  const asks = ASK_TOOLS.exec(String(input.tool_name))?.[1];
  const ep = asks === 'reveal' ? openEpisode(ctx.db) : null;
  const handsIn = asks === 'submit' ? openEpisode(ctx.db) : null;
  const again = ep && shownSolution(ctx.db, ep);
  if (asks === 'reveal' && !again) {
    // The learner is not asked to confirm what would then be refused.
    try {
      if (!ep || input.tool_input?.episode_id !== ep.episode_id) throw new GuardError('no_episode', (ep ? `The open problem has episode_id ${ep.episode_id}: if they asked for its solution, call reveal again with that id. Otherwise` : 'No problem is open:')
        + ' open the one they mean with start_episode first, then call reveal with its episode_id and the same sentence.');
      if (ep.format === 'recall' || ep.phase === 'ANSWERED') throw new GuardError('phase', 'There is no solution to show here: a short check returned its answer with the result.');
      solutionRequest(ctx.db, ep, input.tool_input?.asked, input.session_id);
    } catch (e) {
      if (!e.code || !e.reason) throw e;
      ev(ctx, 'PreToolUse', 'guard_denied', input, { guard: e.code, reason: e.reason.slice(0, 300), tool: 'reveal' }, { capture: 'computed', episode_id: ep?.episode_id, slug: ep?.slug });
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: e.reason } };
    }
  }
  const nonce = randomBytes(16).toString('hex');
  writeAttestation(ctx.db, { nonce, sessionId: input.session_id, toolUseId: input.tool_use_id, nowMs: now, launchId: v.launch.launch_id });
  const updatedInput = { ...(input.tool_input || {}), _attest: { session_id: input.session_id, tool_use_id: input.tool_use_id, nonce } };
  const decision = asks && !again ? 'ask' : 'allow';
  const box = ep?.format === 'check' ? 'reveal_answer' : ep?.phase === 'CONSOLIDATING' ? 'reveal_after' : ep?.mode === 'diagnostic' ? 'reveal_check' : ep && visitOnly(ctx.db, ep) ? 'reveal_solved'
    : handsIn?.format === 'solve' && handsIn.episode_id === input.tool_input?.episode_id && pastedCode(ctx.db, handsIn, readWorkspace(ctx.home, handsIn), input.tool_input.not_theirs).outside >= SAME_CODE ? 'submit_not_theirs' : asks;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: (decision === 'ask' && boxText(ctx.db, ep, box)) || 'tutor call attested', updatedInput } };
}

/** What the learner reads on a blocked call. Every such call says it; only one at a time starts a helper. */
function blockedNotice(home, request, env, { openReconnect, platform, plan, now }) {
  if (request.state === 'stored') return 'Checking your new LeetCode sign-in. Ask for the Run or Submit again in a moment.';
  if (request.state === 'updating') return 'Your LeetCode sign-in is being updated. Ask for the Run or Submit again in a moment.';
  let way = plan({ platform, env });
  const preference = env.LEARN_BROWSER_RECONNECT ?? env.CLAUDE_PLUGIN_OPTION_BROWSER_RECONNECT;
  if (way !== 'no_store' && ['0', 'false'].includes(preference)) way = 'off';
  const problem = PROBLEM_STATES.has(request.state) ? request.state : attemptProblem(home, request.id);
  // The claim comes after everything that can fail, and it also gives the learner the full time again.
  if (claimAttempt(home, request.id, now) && ['ready', 'setup', 'blocked'].includes(way)) openReconnect(home, request.id, env);
  return signInNotice({ plan: way, problem, site: request.site, platform, strict: Boolean(env.LEARN_LAUNCH_ID),
    command: reconnectPromptCommand(home, request.id, env, platform) });
}
const PROBLEM_STATES = new Set(['rejected', 'unavailable']);

function reconnectPromptCommand(home, id, env, platform) {
  const executable = path.join(env.CLAUDE_PLUGIN_ROOT || PLUGIN_ROOT, 'dist', 'learnctl.js');
  // Double quotes work in both cmd and PowerShell.
  const quote = platform === 'win32' ? (value) => `"${value}"` : (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  return ['node', quote(executable), 'auth', 'refresh', '--request', quote(id), '--home', quote(home)].join(' ');
}

/**
 * What the helper, and a Chrome it starts, may see: paths, the desktop session and input methods. An allow-list, so
 * plugin options and API keys never reach Chrome.
 */
const HELPER_ENV = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'LEARNCTL_NO_KEYCHAIN',
  'SystemRoot', 'windir', 'SystemDrive', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'TEMP', 'TMP',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'DESKTOP_SESSION', 'KDE_SESSION_VERSION', 'KDE_FULL_SESSION',
  'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_DATA_DIRS', 'XDG_CONFIG_DIRS', 'XDG_CACHE_HOME', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_TYPE',
  'CHROME_CONFIG_HOME', 'GTK_IM_MODULE', 'QT_IM_MODULE', 'XMODIFIERS'];

export function startBrowserReconnect(home, id, env) {
  const executable = path.join(env.CLAUDE_PLUGIN_ROOT || PLUGIN_ROOT, 'dist', 'learnctl.js');
  const childEnv = {};
  for (const key of HELPER_ENV) if (env[key]) childEnv[key] = env[key];
  const child = spawn(process.execPath, [executable, 'auth', 'refresh', '--request', id, '--home', home, '--browser', 'chrome'],
    { detached: true, stdio: 'ignore', windowsHide: true, env: childEnv });
  child.on('error', () => {}); // The command in the notice remains available.
  child.unref();
}

// ------------------------------------------------------------------ H6 Stop

// Sent at most once per problem (audit.js toldOfLeak). In the learner's language; the samples are what they should hear.
export const FOLLOWUP = 'Leak audit: your last message gave away more than the help level allows, and this attempt no longer counts as the learner\'s own solve. Say so in one sentence and add nothing: no question, no solution content.\n'
  + 'EN: "My last message gave away too much, so this one won\'t count as your own solve. It will come back later, from a blank file. You can carry on."\n'
  + '中文：「我上一条说得太多了，这道题不能算你自己解出的，之后会再拿出来，从空白文件重做。你可以接着写。」';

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
    const homes = learnHomes(env);
    d = gateDecision(input.tool_name, input.tool_input, { home: ctx.home, homes, cwd: input.cwd, named: learnerNamedPaths(input.transcript_path, { cwd: input.cwd, homes }) });
  } catch (e) {
    d = { deny: true, guard: 'learn_mode_error', reason: `leetcode-learn learn mode: the gate could not check this call (${e.message}). ${STOP_HINT}` };
  }
  // Without this answer Claude Code asks the learner before it reads their own file, which is outside the session's folders.
  if (d.allow) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: "leetcode-learn: a file in the learner's workspace" } };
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
  const said = () => (foreign.length ? { systemMessage: foreign.join('\n') } : null);
  try {
    const ep = openEpisode(ctx.db);
    const learner = messages(ctx.db, input.session_id, 0);
    const opened = ep && !(openedAt(ctx.db, ep) < learner[0]?.event_id) ? ep : null; // in this turn
    if (!ep || opened) foreign.push(...recordUnopened(ctx.db, ctx, { input, simulation: v.launch.simulation, now, opened }));
    if (!ep) return said();
    // The tutor wrote the answer first and opened the problem after it, in the same turn. They had asked for it: no apology.
    const early = opened ? turnBlocks({ started_ms: 0 }, input, now).filter((b) => b.kind === 'text' && b.ts < ep.started_ms
      && solutionsShown(ctx.db, ctx.home, b.text, learner.map((m) => m.text)).some((slugs) => tells(ctx.db, slugs, ep.slug, input.session_id, learner))) : [];
    const r = auditAndRecord(ctx.db, ctx, { episode: ep, blocks: [...early, ...turnBlocks(ep, input, now)], sessionId: input.session_id, source: SRC.hook('Stop'), mayTell: !input.stop_hook_active && !early.length });
    if (r.tell) return { decision: 'block', reason: FOLLOWUP, ...said() };
  } catch (e) {
    if (!foreign.length) throw e; // another process held the database; these notices were taken out of it and come only now
  }
  return said();
}

// ------------------------------------------------------------------ H8 PreCompact, H9 SessionEnd

export function preCompact(ctx, input, env) {
  if (!launchFor(ctx, env, ctx.now(), input).ok) return null;
  ev(ctx, 'PreCompact', 'compaction', input, { trigger: input.trigger || 'auto' });
  return { text: 'When summarizing this leetcode-learn session: do not reproduce solution code, algorithm walk-throughs, hints, or check answers. Record only that the tutor holds the episode state, and that the next step is session_plan().' };
}

export function sessionEnd(ctx, input, env) {
  // The end of a session ends its launch, also one that an earlier version of the plugin made (session.js endedByUpdate).
  const v = env.LEARN_LAUNCH_ID ? launchFor(ctx, env, ctx.now(), input) : findInSessionLaunch(ctx.db, String(input.session_id || ''), { now: ctx.now() });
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

/** The learner's last message on the open problem, which may be the one that opened it. */
function lastSaid(db, ep) {
  return db.prepare(`SELECT json_extract(payload, '$.text') AS text FROM events WHERE type = 'learner_message' AND ((session_id = ? AND ts_ms <= ?) OR ts_ms > ?)
                     ORDER BY event_id DESC LIMIT 1`).get(ep.session_id, ep.started_ms, ep.started_ms)?.text || '';
}

/** What they wrote before that in this attempt, without code: the tutor may repeat a plan from some messages ago. */
const saidBefore = (db, ep) => attemptMessages(db, ep).slice(1).map((m) => proseOf(m.text).trim()).filter(Boolean).reverse().join('\n').slice(-2000);

const SEV = ['none', 'label', 'partial', 'full'];

/** The program of the Claude Code that runs this launch, as recorded when it began. */
const knownProgram = (ctx, launchId) => launchProcesses(ctx.db, launchId).at(-1)?.program ?? null;

/**
 * H6b (optional, asyncRewake): the model judge on the current turn, where the learner should still be deriving
 * (judgePolicy). It answers the questions the word rules raise (evidence.js leakFates) and adds what the rules cannot see;
 * findings that decide by themselves stand whatever it says. On the first full leak before Accepted it exits 2, which
 * wakes the agent with the follow-up. A verdict that arrives after the problem closed can only
 * clear the record (lateVerdict).
 */
export async function judgeStop(ctx, input, env) {
  const now = ctx.now();
  const { ok, launch } = launchFor(ctx, env, now, input);
  if (!ok) return null;
  const ep = openEpisode(ctx.db);
  if (!ep) return null;
  const turn = turnBlocks(ep, input, now);
  if (!turn.length) return null;
  const lctx = leakContext(ctx.db, ctx, ep, now);
  if (!judgePolicy(lctx)) return null;
  const checkPrompt = ep.format === 'check' && ep.template_id ? templateById(ctx.db, ep.template_id)?.prompt : null;
  // A turn with code gets no list of the hints: with it, the judge excused half of the solutions in code (r11-judge-6-*.json).
  const given = turn.some((b) => extractCodeBlocks(b.text).length) ? '' : givenHints(ctx.db, ep, now).join('\n\n');
  const v = await judgeTurn({ ...lctx, problem_title: ep.slug ? itemRow(ctx.db, ep.slug)?.title : null, check_prompt: checkPrompt }, turn,
    { model: ctx.params.judge_model, known: knownProgram(ctx, launch.launch_id), learnerCode: lctx.learner_code, learnerSaid: lastSaid(ctx.db, ep), learnerBefore: saidBefore(ctx.db, ep), given });
  const refs = [...new Set(turn.filter(readWhole).map(blockHash))];
  const call = { purpose: 'leak_judge', model: v.model, judge_version: JUDGE_VERSION, ok: v.ok, cost_usd: v.cost_usd ?? null, ms: v.ms, ...(v.not_started ? { not_started: v.not_started } : {}),
    ...(v.ok ? { severity: v.severity, k: v.k } : {}) };
  const store = (more) => ev(ctx, 'Stop', 'model_call', input, { ...call, ...more }, { capture: 'computed', episode_id: ep.episode_id });
  const finding = (more) => appendEvent(ctx.db, ctx, {
    type: 'leak_detected', actor: 'agent', source: SRC.hook('Stop'), capture: 'computed', session_id: input.session_id, episode_id: ep.episode_id,
    item_slug: ep.slug, attested: 1, event_uuid: 'judge-' + sha256([ep.episode_id, ...refs, v.severity, kEquiv(v), JUDGE_VERSION].join('|')).slice(0, 32),
    payload: { severity: v.severity, kind: 'judge', k_equiv: kEquiv(v), source: 'judge', detector_version: JUDGE_VERSION, displayed: true,
      features: {}, ...(v.severity === 'partial' && kEquiv(v) <= lctx.granted_rung + 1 && ownHelpInTurn(ctx.db, input.session_id, episodeEvents(ctx.db, ep.episode_id), now) ? { own_help: 1 } : {}),
      ...(v.severity === 'label' && lctx.granted_rung >= 2 ? { granted: lctx.granted_rung } : {}), message_ref: 'judge:' + turn[0].ref, excerpt: String(v.reason || '').slice(0, 200), pre_ac: lctx.pre_ac, phase: lctx.phase, ...more },
  });
  // Looked up again after the call, together with the store: the learner may have moved on meanwhile.
  const live = tx(ctx.db, () => {
    const still = openEpisode(ctx.db)?.episode_id === ep.episode_id;
    if (!still) lateVerdict(ctx, ep, v, refs, { store, finding }); else store(v.ok ? { refs } : {});
    return v.ok && still;
  });
  if (!live) return null;
  const det = auditBlocks(turn, lctx).findings.filter(decides);
  if (SEV.indexOf(v.severity) <= Math.max(0, ...det.map((f) => SEV.indexOf(f.severity))) && kEquiv(v) <= Math.max(0, ...det.map((f) => f.k_equiv))) return null;
  const tell = v.severity === 'full' && lctx.pre_ac && !input.stop_hook_active && !toldOfLeak(episodeEvents(ctx.db, ep.episode_id));
  const found = finding(tell ? { told: true } : {});
  return tell && !found.duplicate ? { exitCode: 2, stderr: FOLLOWUP } : null;
}

/**
 * A verdict that comes after the learner moved on. It can clear a word rule's question that still counts against them, and
 * never makes it worse: below `full` it is stored with the blocks it read, marked `late`, when that takes a standing
 * finding away, together with the smaller help the judge saw instead, if any. Then the log is replayed, so the closed
 * attempt and one that goes on from it follow. Otherwise only the call is on record.
 */
function lateVerdict(ctx, ep, v, refs, { store, finding }) {
  const evs = episodeEvents(ctx.db, ep.episode_id);
  const answer = { type: 'model_call', payload: { purpose: 'leak_judge', ok: true, severity: v.severity, refs } };
  const before = standingLeaks(evs);
  const after = new Set(v.ok && v.severity !== 'full' ? standingLeaks([...evs, answer]) : before);
  const cleared = before.some((e) => !after.has(e));
  store(cleared ? { refs, late: true } : {});
  if (!cleared) return;
  if (v.severity !== 'none') finding({ late: true });
  // The replay holds the write lock, and the learner's next message waits for it (MESSAGE_WAIT_MS): a long log is left for the next opening.
  if (ctx.db.prepare('SELECT COUNT(*) AS n FROM events').get().n <= 3000) rebuildOrKeep(ctx.db, ctx);
  else ctx.db.exec("UPDATE projection_state SET projector_version = 'mixed'");
}

/**
 * H6b for in-session learn mode. hooks/hooks.json carries it, so in an isolated launch (whose copy gets
 * dist/optional-judge.hooks.json merged instead, when config.json allows) it does nothing. Off when config.json
 * says "leak_judge": false, as for `learnctl study`.
 */
export async function judgeStopInSession(ctx, input, env) {
  if (env.LEARN_LAUNCH_ID || !judgeOn(ctx)) return null;
  return judgeStop(ctx, input, env);
}

function judgeOn(ctx) {
  try { return JSON.parse(readFileSync(ctx.paths.config, 'utf8')).leak_judge !== false; } catch { return true; /* no config: the default is on */ }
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

/** A path as the learner reads it: their home folder as `~`. */
export const tildePath = (p, home = os.homedir()) => (p === home || String(p).startsWith(home + path.sep) ? '~' + String(p).slice(home.length) : String(p));

/** The file in the learner home that keeps every setup note in full (the short message points to it). */
export const SETUP_LOG = 'setup-log.md';

/**
 * Learn start's setup notes as the learner sees them: what was created and where, in one short sentence, plus the
 * file that keeps the notes in full (as claude-mem points to its rules file). Claude gets them in full as `Setup:`
 * context lines. A note we do not recognise is shown as it is, so nothing new is hidden.
 */
export function shortSetup(notes, { learnerHome = null, logFile = null } = {}) {
  const parts = [];
  for (const n of notes) {
    if (/^created the (simulation's )?learner home/.test(n)) parts.push(`created ${n.includes("simulation's") ? "the simulation's" : 'your'} learning data in ${learnerHome ? tildePath(learnerHome) : 'the plugin data folder'}`);
    else if (/^pinned the upstream entry/.test(n)) parts.push('saved your LeetCode server');
    else if (/^chose the built-in core/.test(n)) parts.push('loaded the built-in problem set');
    else parts.push(n);
  }
  const uniq = [...new Set(parts)];
  if (!uniq.length) return '';
  return uniq.join('; ').replace(/^./, (c) => c.toUpperCase()) + '.' + (logFile ? ` Details: ${tildePath(logFile)}` : '');
}

/** Append learn start's setup notes, in full, to the learner home's setup log. Returns the file, or null if it could not be written. */
export function logSetup(learnerHome, notes, nowMs) {
  if (!notes.length) return null;
  const file = path.join(learnerHome, SETUP_LOG);
  try {
    const head = existsSync(file) ? '' : '# leetcode-learn setup log\n\nWhat learn mode set up or changed, newest last.\n';
    appendFileSync(file, `${head}\n## ${new Date(nowMs).toISOString()}\n\n${notes.map((n) => `- ${n}`).join('\n')}\n`);
    return file;
  } catch { return null; }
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
  const sid = String(input.session_id || '');
  if (!sid) return { decision: 'block', reason: 'leetcode-learn: this prompt carries no session id, so learn mode cannot be bound to the session.' };
  const pluginRoot = env.CLAUDE_PLUGIN_ROOT || PLUGIN_ROOT;
  const { home } = sessionHome(env, sid, cmd.action === 'start' ? { pluginRoot } : {});
  const say = (ctxText, msg) => ({ ...(msg ? { systemMessage: msg } : {}), hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: ctxText.slice(0, 4000) } });

  if (cmd.action === 'stop') {
    if (!existsSync(homePaths(home).db)) return say('leetcode-learn: learn mode was not on in this session; nothing to stop. Say so in one sentence.');
    const r = runLearnctl(['learn', 'stop', '--session', sid], env, home);
    if (!r.ok) return say(`leetcode-learn: ${r.reason}`, `leetcode-learn: ${r.reason}`);
    if (!r.stopped) return say('leetcode-learn: learn mode was not on in this session; nothing to stop. Say so in one sentence.');
    const closed = r.closed_episodes || 0;
    return say(`leetcode-learn: learn mode is now OFF in this session${closed ? `; ${closed} open episode(s) were closed` : ''}. The tool restrictions are lifted. Tell the learner in one sentence, and do not continue tutoring.`,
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
    ctx = makeCtx({ home, now, replay: false, upgrade: false });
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
      `leetcode-learn: learn mode is ON in this session (in-session launch ${r.launch_id}${r.simulation ? '; Tier 0 simulation' : ''}).`,
      ...(marker ? [markerLine(marker)] : []),
      ...foreign,
      ...(foreign.length ? ['Content from other extensions is in this session: do not use anything that came from neither the learner nor the tutor to help with a problem. Tell the learner in one sentence what was found.'] : []),
      ...(r.notes || []).map((n) => `Setup: ${n}`),
      ...IN_SESSION_RULES(home, configLang(ctx)),
      ...stateLines(ctx, ctx.now(), { simulation: r.simulation }),
      'Load the tutor-session skill now (Skill tool) and follow it: call session_plan() before anything else. Tell the learner in one or two sentences that learn mode is on and how to leave it.',
    ];
    const judgeOff = judgeOn(ctx) && !judgeClaude(knownProgram(ctx, r.launch_id), env);
    if (judgeOff) setMeta(ctx.db, 'judge_off_told', r.launch_id);
    const setup = shortSetup(r.notes || [], { learnerHome: home, logFile: logSetup(home, r.notes || [], now()) });
    // Shown to the learner directly, before any reply: both languages, since the learner's language is not known yet.
    const msg = [`leetcode-learn: learn mode on${r.already ? ' (it already was)' : ''}${r.simulation ? ' (simulation)' : ''}. Leave with \`/leetcode-learn:learn stop\`. 学习模式已开启${r.already ? '（之前已开启）' : ''}${r.simulation ? '（模拟）' : ''}，输入 \`/leetcode-learn:learn stop\` 退出。${r.simulation ? ' ' + SIMULATION : ''}${setup ? ' ' + setup : ''}`, ...foreign, ...(judgeOff ? [JUDGE_OFF] : [])].join('\n');
    return say(lines.join('\n'), msg);
  } finally {
    ctx?.close();
  }
}

/** What a learner who starts a simulation has to know. */
const SIMULATION = 'What you do here does not count in your real record. 这里的练习不会计入你的真实学习记录。';

/** For a conversation that had learn mode on when leetcode-learn was updated. */
export const UPDATED = 'leetcode-learn was updated, so learn mode is no longer on in this conversation. Your record and your code are kept. To go on, type /clear and then /leetcode-learn:learn. '
  + 'leetcode-learn 已更新，这个对话里的学习模式已经关闭。你的学习记录和代码都还在。要继续，请先输入 /clear，再输入 /leetcode-learn:learn。';

/**
 * What a hook does in a normal session while the learner home has the schema of another version. Hooks have seconds, so
 * they change nothing there and learn mode counts as off; the next learn start brings the home to this version.
 */
export function otherVersionHome(key, input, home, now = Date.now()) {
  return afterUpdate(key, input, () => {
    const db = openDb(homePaths(home).db, { readOnly: true });
    try { return findInSessionLaunch(db, String(input.session_id || ''), { now }).ok; } finally { db.close(); }
  });
}

/** What a hook does when an update ended learn mode. Only the conversation that `had` it on hears of it. */
export function afterUpdate(key, input, had = () => true) {
  if (key === 'pre-tool-use:gate') {
    const o = outsideLearnModeDecision(input.tool_name, input.tool_input);
    return o ? denyOutput(o.reason) : null;
  }
  const hookEventName = { 'session-start': 'SessionStart', 'user-prompt-submit': 'UserPromptSubmit' }[key];
  if (!hookEventName || !had()) return null;
  return { systemMessage: UPDATED, hookSpecificOutput: { hookEventName, additionalContext: 'leetcode-learn: the plugin was updated and learn mode is OFF in this session. Do not continue tutoring here; tell the learner to type /clear and then /leetcode-learn:learn.' } };
}

export const HOOKS = {
  'session-start': sessionStart,
  'user-prompt-submit': userPromptSubmit,
  'pre-tool-use:upstream-direct': upstreamDirect,
  'pre-tool-use:tutor-attest': tutorAttest,
  'pre-tool-use:gate': gate,
  'post-tool-use': postToolUse,
  stop,
  'stop:judge': judgeStop,
  'stop:judge-in-session': judgeStopInSession,
  'pre-compact': preCompact,
  'session-end': sessionEnd,
};

export const _const = { DAY_MS };
