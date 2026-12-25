// In-session learn mode: the plugin installed the standard way, switched on inside a normal Claude Code session by
// the learner's own `/leetcode-learn:learn`. This module holds the pure parts: the learn command, the fresh-session
// rule, the capability gate's allow/deny table and the plugin options. Hooks (hooks.js) and learnctl call them.
import { readFileSync, readdirSync, existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/** The plugin's namespaced learn command. */
export const LEARN_COMMAND = '/leetcode-learn:learn';
/** How to leave learn mode, for every message that names it. */
export const STOP_HINT = 'Type `/leetcode-learn:learn stop` to leave learn mode (or end the session).';

/** Tools the agent keeps in learn mode; everything else is denied by the PreToolUse gate. */
export const GATE_ALLOWED = new Set(['Read', 'Glob', 'Grep', 'Skill', 'ToolSearch']);
/** The tutor's tools as Claude Code names a plugin MCP server's tools (plugin:leetcode-learn:tutor). */
export const TUTOR_TOOL = /^mcp__plugin_leetcode-learn_tutor__[A-Za-z0-9_-]+$/;
/** The protocol skills: model-invocable only so learn mode can load them; never outside learn mode. */
export const PROTOCOL_SKILLS = new Set(['tutor-session', 'solve-episode', 'diagnose', 'retrieval-practice', 'transfer-probe', 'check-episode']);
const NOT_ON = 'leetcode-learn is not on in this session: the user has not typed /leetcode-learn:learn. Do not start any LeetCode tutoring; carry on with what the user asked. If they want to practise with leetcode-learn, tell them to open a new session (or type /clear) and type /leetcode-learn:learn as the first message.';

/**
 * Outside learn mode (no launch bound to this session), the plugin must never start by itself: deny the model's
 * own calls to the protocol skills and to the tutor's tools. A skill the user types is not a tool call and is not
 * affected. Returns null for every other tool.
 */
export function outsideLearnModeDecision(toolName, toolInput = {}) {
  const tool = String(toolName || '');
  if (TUTOR_TOOL.test(tool)) return { deny: true, reason: NOT_ON };
  if (tool === 'Skill') {
    const raw = String(toolInput?.skill ?? toolInput?.name ?? toolInput?.command ?? '').trim().replace(/^\//, '');
    const [plugin, name] = raw.includes(':') ? raw.split(':', 2) : [null, raw];
    if ((plugin === 'leetcode-learn') || (!plugin && PROTOCOL_SKILLS.has(name))) return { deny: true, reason: NOT_ON };
  }
  return null;
}
export function denyOutput(reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep']);
const STOP_WORDS = new Set(['stop', 'off', 'end', 'exit', 'quit']);

/**
 * The learner's typed learn command, or null. `/leetcode-learn:learn [stop]`, and best effort the bare `/learn [stop]`
 * (Claude Code may route a bare name to another plugin's command; the hook still sees the text).
 * @returns {{action: 'start'|'stop', namespaced: boolean}|null}
 */
export function parseLearnCommand(prompt) {
  const m = /^\s*\/(leetcode-learn:)?learn(?:\s+(\S+)[\s\S]*)?\s*$/i.exec(String(prompt ?? ''));
  if (!m) return null;
  const arg = (m[2] || '').toLowerCase();
  return { action: STOP_WORDS.has(arg) ? 'stop' : 'start', namespaced: Boolean(m[1]) };
}

/**
 * The fresh-session rule: learn mode starts only in a session with no assistant turn yet, so nothing the assistant
 * said or wrote earlier (for example code for the problem) sits in the context. A missing transcript is fresh.
 */
export function transcriptHasAssistantTurns(file) {
  if (!file || !existsSync(file)) return false;
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return false; }
  for (const line of text.split('\n')) {
    if (!line.includes('"assistant"')) continue;
    try {
      const o = JSON.parse(line);
      if (o && (o.type === 'assistant' || o.message?.role === 'assistant')) return true;
    } catch { /* partial line */ }
  }
  return false;
}

const unset = (v) => v === undefined || v === null || String(v).trim() === '' || String(v).includes('${');
const truthy = (v) => !unset(v) && ['1', 'true', 'yes', 'on'].includes(String(v).trim().toLowerCase());

const PLUGIN = 'leetcode-learn';
/**
 * The folder in Claude Code's `plugins/data` that a path names, or null for a path elsewhere. Either separator, in any
 * letter case, on every system.
 */
const dataFolder = (dir) => /(?:^|[\\/])plugins[\\/]+data[\\/]+([^\\/]+)[\\/]*$/i.exec(path.normalize(dir))?.[1] ?? null;
const othersData = (dir) => { const name = dataFolder(dir); return name !== null && !name.toLowerCase().startsWith(PLUGIN); };

/**
 * This plugin's own data folder as Claude Code passes it ($CLAUDE_PLUGIN_DATA), or null. In a shell inside Claude Code
 * the variable can hold another plugin's folder, for example when that plugin's hook exports it: that one is never used.
 */
export const ownPluginData = (env = process.env) => (unset(env.CLAUDE_PLUGIN_DATA) || othersData(env.CLAUDE_PLUGIN_DATA) ? null : env.CLAUDE_PLUGIN_DATA);

/**
 * Folders of other plugins that look like a learner's home. 0.3.0 could keep the record in one (see ownPluginData), and a
 * marketplace may list this plugin under another name. Only their names are read; nothing in them is opened.
 */
export function recordsElsewhere(env = process.env) {
  const user = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir();
  const roots = [path.join(env.CLAUDE_CONFIG_DIR || path.join(user, '.claude'), 'plugins', 'data')];
  if (!unset(env.CLAUDE_PLUGIN_DATA) && dataFolder(env.CLAUDE_PLUGIN_DATA) !== null) roots.unshift(path.dirname(path.resolve(env.CLAUDE_PLUGIN_DATA)));
  return [...new Set(roots)].flatMap((root) => { try { return readdirSync(root).map((name) => path.join(root, name)); } catch { return []; } })
    .filter((dir) => othersData(dir) && existsSync(path.join(dir, 'state.db')) && existsSync(path.join(dir, 'workspace')));
}

/** One sentence about them, or null. Only for the default home: one that the learner chose is where they want it. */
export function elsewhereText(env = process.env) {
  const dirs = env.LEARN_HOME ? [] : recordsElsewhere(env);
  return dirs.length ? `another plugin's folder holds what may be your record from an earlier version: ${dirs.join(', ')}. It was not opened or changed. To use it, set LEARN_HOME to that folder` : null;
}

/** Were this environment's CLAUDE_PLUGIN_* variables set for another plugin? Then its options are not this plugin's. */
export function ofOtherPlugin(env = process.env) {
  if (!unset(env.CLAUDE_PLUGIN_DATA)) return othersData(env.CLAUDE_PLUGIN_DATA);
  if (unset(env.CLAUDE_PLUGIN_ROOT)) return false;
  try { return JSON.parse(readFileSync(path.join(env.CLAUDE_PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).name !== PLUGIN; } catch { return false; }
}

/**
 * The plugin's userConfig values as hooks see them (CLAUDE_PLUGIN_OPTION_<KEY>). The cookie is deliberately not
 * read here: it reaches only the tutor, through .mcp.json.
 */
export function pluginOptions(env = process.env) {
  if (ofOtherPlugin(env)) return { upstream_entry: null, site: null, lang: null, premium: false, simulation: simulationOn(env) };
  const o = (k) => (unset(env[`CLAUDE_PLUGIN_OPTION_${k}`]) ? null : String(env[`CLAUDE_PLUGIN_OPTION_${k}`]).trim());
  return {
    upstream_entry: o('UPSTREAM_ENTRY'),
    site: o('SITE'),
    lang: o('LANGUAGE'),
    premium: truthy(env.CLAUDE_PLUGIN_OPTION_PREMIUM),
    simulation: simulationOn(env),
  };
}

/** Tier 0 simulation in plugin mode: the `simulation` option (hooks or the tutor's env) or LEARN_SIMULATION=1. */
export function simulationOn(env = process.env) {
  return env.LEARN_SIMULATION === '1' || (truthy(env.CLAUDE_PLUGIN_OPTION_SIMULATION) && !ofOtherPlugin(env)) || truthy(env.TUTOR_SIMULATION);
}

/** A value from the tutor's .mcp.json env, or null when the option is not set. */
export const optionValue = (v) => (unset(v) ? null : String(v).trim());

// ------------------------------------------------------------------ the capability gate

const real = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p, dir) => { const r = path.relative(dir, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
/** With forward slashes, which Node reads on every system. Elsewhere than on Windows a backslash is part of a name. */
const slashes = (p) => (process.platform === 'win32' ? String(p).replaceAll('\\', '/') : String(p));
const expand = (p, cwd) => {
  let s = slashes(p);
  if (s === '~' || s.startsWith('~/')) s = path.join(os.homedir(), s.slice(1));
  return path.resolve(cwd || process.cwd(), s);
};
/** The part of a glob pattern before its first wildcard segment. */
function staticPrefix(pattern) {
  const segs = pattern.split('/');
  const out = [];
  for (const s of segs) {
    if (/[*?[\]{}]/.test(s)) break;
    out.push(s);
  }
  const dir = out.join('/') || (pattern.startsWith('/') ? '/' : '.');
  return /^[A-Za-z]:$/.test(dir) ? dir + '/' : dir; // on Windows `C:` alone is the current folder of that drive
}

/**
 * Where a read tool would look: Read's file, Glob's and Grep's search root (an absolute Glob pattern counts).
 * @returns {{paths: string[], roots: string[]}} roots are searched recursively, paths are read
 */
export function readTargets(tool, input = {}, cwd) {
  const paths = [];
  const roots = [];
  if (tool === 'Read' || tool === 'NotebookRead') {
    if (input.file_path) paths.push(expand(input.file_path, cwd));
  } else if (tool === 'Glob') {
    // Glob lists names only; a recursive pattern from a directory that holds the home still counts as a search of it.
    const base = input.path ? expand(input.path, cwd) : expand('.', cwd);
    const pat = slashes(input.pattern || '');
    const target = path.isAbsolute(pat) || pat.startsWith('~') ? expand(staticPrefix(pat), cwd) : path.resolve(base, staticPrefix(pat));
    paths.push(target);
    if (pat.includes('**')) roots.push(target);
  } else if (tool === 'Grep') {
    roots.push(input.path ? expand(input.path, cwd) : expand('.', cwd));
  }
  return { paths, roots };
}

/**
 * The learner state a read must not reach: everything under the learner home except workspace/ (state.db, run/,
 * backups/, logs/, map/, config.json, params.json), as learner-session-settings.json denies it
 * in isolated sessions. A search root that contains the home would walk into it, so it is refused too. `homes` are all
 * the homes to protect: the real one and the simulation's, whichever this session uses.
 * @returns {string|null} why the read is refused, or null
 */
export function protectedReadReason(tool, input, { home, homes: all = [home], cwd }) {
  const homes = [...new Set(all.flatMap((h) => [path.resolve(h), real(h)]))];
  const { paths, roots } = readTargets(tool, input, cwd);
  for (const raw of [...paths, ...roots]) {
    for (const p of [...new Set([raw, real(raw)])]) {
      if (homes.some((h) => inside(p, h)) && !homes.some((h) => inside(p, path.join(h, 'workspace')))) return 'the learner state (outside workspace/) is not readable in learn mode';
    }
  }
  for (const raw of roots) {
    for (const p of [...new Set([raw, real(raw)])]) {
      for (const h of homes) {
        if (inside(h, p)) return `a search from ${p} would read the learner state; search inside the workspace or the problem files instead`;
      }
    }
  }
  return null;
}

/**
 * Is this read certainly inside the workspace? Only then does the gate answer for Claude Code, which would otherwise ask
 * the learner, because the workspace is not a folder of the session. Stricter than the scope above: a full path that
 * exists, judged by where it really leads, and no Glob pattern that could leave its folder. Anything else is left to Claude Code.
 */
function insideWorkspace(tool, input, home) {
  const pattern = tool === 'Glob' ? slashes(input.pattern || '') : '';
  if (/\.\.|[{(][^})]*\/|^~/.test(pattern)) return false;
  const given = slashes((tool === 'Read' ? input.file_path : input.path) || pattern);
  if (!path.isAbsolute(given)) return false;
  const { paths, roots } = readTargets(tool, input);
  try {
    const workspace = realpathSync(path.join(home, 'workspace'));
    return [...paths, ...roots].every((p) => inside(realpathSync(p), workspace));
  } catch { return false; }
}

/** A path-like token of learner text: absolute, ~/, ./ or ../, any token with a slash, or a bare file name with an extension. */
function pathTokens(text) {
  const out = [];
  for (let t of slashes(text).replace(/<\/?[a-z-]+>/g, ' ').split(/[\s'"`]+/)) {
    t = t.replace(/[.,;:!?)\]}>]+$/, '').replace(/^[(<\[{]+/, '');
    if (!t || t.length > 1024) continue;
    if (t.startsWith('/') || t.startsWith('~/') || t.includes('/') || /^[\w.-]+\.[A-Za-z0-9]{1,8}$/.test(t)) out.push(t);
  }
  return out;
}

/**
 * Files and folders the learner named in their own prompts of this conversation (transcript user text, not tool
 * results, skill bodies or hook context), as real paths that exist. Learn-mode reads may reach these besides the
 * workspace. A name that is the filesystem root, the user's home, or holds a learner home is ignored.
 * @returns {string[]}
 */
export function learnerNamedPaths(transcriptPath, { cwd, home, homes = home ? [home] : [] } = {}) {
  if (!transcriptPath || !existsSync(transcriptPath)) return [];
  let text;
  try { text = readFileSync(transcriptPath, 'utf8'); } catch { return []; }
  const named = new Set();
  const learnerHomes = homes.map(real);
  for (const line of text.split('\n')) {
    if (!line.includes('"user"')) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.type !== 'user' || o.isMeta || o.isCompactSummary || o.toolUseResult !== undefined || o.message?.role !== 'user') continue;
    const c = o.message.content;
    const texts = typeof c === 'string' ? [c] : Array.isArray(c) && c.length && c.every((b) => b?.type === 'text') ? c.map((b) => b.text) : [];
    for (const t of texts) {
      for (const tok of pathTokens(t)) {
        const p = expand(tok, cwd);
        if (!existsSync(p)) continue;
        const r = real(p);
        if (r === path.parse(r).root || r === real(os.homedir()) || learnerHomes.some((h) => inside(h, r))) continue;
        named.add(r);
      }
    }
  }
  return [...named];
}

/** Why a read reaches outside the workspace and the learner-named paths, or null. */
function outsideReadScopeReason(tool, input, { home, cwd, named }) {
  const allowed = [path.join(home, 'workspace'), ...named];
  const ok = (p) => allowed.some((a) => inside(p, a) || inside(real(p), real(a)));
  const { paths, roots } = readTargets(tool, input, cwd);
  for (const p of [...paths, ...roots]) {
    if (!ok(p)) return `reads reach only the learn workspace (${path.join(home, 'workspace')}) and files or folders the learner named in this conversation, so ${p} is not readable; ask the learner for the exact path if they want you to look at a file`;
  }
  return null;
}

/**
 * The confidence buttons: the one AskUserQuestion call learn mode allows, asked exactly as written here (zh or en),
 * so the dialog cannot carry anything else to the learner. The learner's pick is recorded by the PostToolUse hook
 * (learner_choice) and the tutor accepts it as the confidence for the plan. "Other" lets them type a number instead.
 */
export const CONFIDENCE_QUESTIONS = {
  zh: { question: '不看提示，你觉得自己能在限时内通过全部测试吗？', header: '预期', multiSelect: false, options: [
    { label: '不太可能', description: '约 20%' }, { label: '一半一半', description: '约 50%' }, { label: '很可能', description: '约 80%' }, { label: '说不准', description: '不填数字' }] },
  en: { question: 'Without hints, do you expect to pass all tests within the time limit?', header: 'Expect', multiSelect: false, options: [
    { label: 'Unlikely', description: 'about 20%' }, { label: '50/50', description: 'about 50%' }, { label: 'Likely', description: 'about 80%' }, { label: 'Not sure', description: 'no number' }] },
};
/** The chance each button stands for; "not sure" records no number. */
export const CONFIDENCE_VALUES = { 不太可能: 0.2, 一半一半: 0.5, 很可能: 0.8, 说不准: null, Unlikely: 0.2, '50/50': 0.5, Likely: 0.8, 'Not sure': null };

const sameQuestion = (q, c) => q && typeof q === 'object'
  && Object.keys(q).every((k) => ['question', 'header', 'multiSelect', 'options'].includes(k))
  && q.question === c.question && q.header === c.header && q.multiSelect === false
  && Array.isArray(q.options) && q.options.length === c.options.length
  && q.options.every((o, i) => o && Object.keys(o).every((k) => k === 'label' || k === 'description')
    && o.label === c.options[i].label && o.description === c.options[i].description);

/** Which confidence question an AskUserQuestion input is, or null when it is anything else (a model-filled answer included). */
export function confidenceQuestion(toolInput) {
  const t = toolInput || {};
  if (Object.keys(t).some((k) => k !== 'questions' && k !== 'metadata')) return null;
  if (!Array.isArray(t.questions) || t.questions.length !== 1) return null;
  return Object.values(CONFIDENCE_QUESTIONS).find((c) => sameQuestion(t.questions[0], c)) || null;
}

/**
 * The learner's answer to the confidence question, from the AskUserQuestion call as PostToolUse sees it (answers
 * keyed by question text, in the tool input or the tool response). A button gives its value; a typed "Other" answer
 * is kept as text for the tutor to parse. Null when there is no answer for that question.
 */
export function confidenceAnswer(toolInput, toolResponse) {
  const qs = Array.isArray(toolInput?.questions) ? toolInput.questions : [];
  const c = Object.values(CONFIDENCE_QUESTIONS).find((x) => qs.length === 1 && qs[0]?.question === x.question);
  if (!c) return null;
  const pick = (o) => (o && typeof o === 'object' && o.answers && typeof o.answers === 'object' ? o.answers[c.question] : undefined);
  let a = pick(toolResponse) ?? pick(toolInput);
  if (Array.isArray(a)) a = a.length === 1 ? a[0] : a.join(', ');
  if (typeof a !== 'string' || !a.trim()) return null;
  a = a.trim();
  if (Object.hasOwn(CONFIDENCE_VALUES, a) && c.options.some((o) => o.label === a)) return { label: a, value: CONFIDENCE_VALUES[a], typed: false };
  return { label: null, text: a, typed: true };
}

/** leetcode-learn's own skills: the only ones that load in learn mode. */
function ownSkill(toolInput) {
  const raw = String(toolInput?.skill ?? toolInput?.name ?? toolInput?.command ?? '').trim().replace(/^\//, '');
  const [plugin, name] = raw.includes(':') ? raw.split(':', 2) : [null, raw];
  return plugin === 'leetcode-learn' || (!plugin && PROTOCOL_SKILLS.has(name));
}

/**
 * The gate's decision for one tool call in learn mode. `named` are the paths the learner named (learnerNamedPaths);
 * with `named` absent the read scope is not checked (callers that cannot know them), only the learner state is.
 * `allow`: a read of the learner's workspace, which needs no question.
 * @returns {{deny: false, allow?: true}|{deny: true, reason: string, guard: string}}
 */
export function gateDecision(toolName, toolInput, { home, homes, cwd, named }) {
  const tool = String(toolName || '');
  if (TUTOR_TOOL.test(tool)) return { deny: false };
  if (tool === 'AskUserQuestion') {
    return confidenceQuestion(toolInput) ? { deny: false }
      : { deny: true, guard: 'learn_mode_ask', reason: `leetcode-learn learn mode: the only question with buttons is the confidence question, asked exactly as the learn-mode rules give it (no answers filled in). Ask anything else in plain text. ${STOP_HINT}` };
  }
  if (!GATE_ALLOWED.has(tool)) {
    return { deny: true, guard: 'learn_mode_tool', reason: `leetcode-learn learn mode: ${tool || 'this tool'} is turned off while learn mode is on; only reading files, skills and the tutor work. ${STOP_HINT}` };
  }
  if (tool === 'Skill' && !ownSkill(toolInput)) {
    return { deny: true, guard: 'learn_mode_skill', reason: `leetcode-learn learn mode: only leetcode-learn's own skills load while learn mode is on. ${STOP_HINT}` };
  }
  if (READ_TOOLS.has(tool)) {
    const why = protectedReadReason(tool, toolInput || {}, { home, homes, cwd }) || (named ? outsideReadScopeReason(tool, toolInput || {}, { home, cwd, named }) : null);
    if (why) return { deny: true, guard: 'learn_mode_read', reason: `leetcode-learn learn mode: ${why}. ${STOP_HINT}` };
    if (insideWorkspace(tool, toolInput || {}, home)) return { deny: false, allow: true };
  }
  return { deny: false };
}
