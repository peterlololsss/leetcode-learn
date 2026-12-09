// In-session learn mode: the plugin installed the standard way, switched on inside a normal Claude Code session by
// the learner's own `/leetcode-learn:learn`. This module holds the pure parts: the learn command, the fresh-session
// rule, the capability gate's allow/deny table and the plugin options. Hooks (hooks.js) and learnctl call them.
import { readFileSync, existsSync, realpathSync } from 'node:fs';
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

/**
 * The plugin's userConfig values as hooks see them (CLAUDE_PLUGIN_OPTION_<KEY>). The cookie is deliberately not
 * read here: it reaches only the tutor, through .mcp.json.
 */
export function pluginOptions(env = process.env) {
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
  return env.LEARN_SIMULATION === '1' || truthy(env.CLAUDE_PLUGIN_OPTION_SIMULATION) || truthy(env.TUTOR_SIMULATION);
}

/** A value from the tutor's .mcp.json env, or null when the option is not set. */
export const optionValue = (v) => (unset(v) ? null : String(v).trim());

// ------------------------------------------------------------------ the capability gate

const real = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p, dir) => { const r = path.relative(dir, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const expand = (p, cwd) => {
  let s = String(p);
  if (s === '~' || s.startsWith('~/')) s = path.join(os.homedir(), s.slice(1));
  return path.resolve(cwd || process.cwd(), s);
};
/** The part of a glob pattern before its first wildcard segment. */
function staticPrefix(pattern) {
  const segs = String(pattern).split('/');
  const out = [];
  for (const s of segs) {
    if (/[*?[\]{}]/.test(s)) break;
    out.push(s);
  }
  return out.join('/') || (String(pattern).startsWith('/') ? '/' : '.');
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
    const pat = String(input.pattern || '');
    const target = pat.startsWith('/') || pat.startsWith('~') ? expand(staticPrefix(pat), cwd) : path.resolve(base, staticPrefix(pat));
    paths.push(target);
    if (pat.includes('**')) roots.push(target);
  } else if (tool === 'Grep') {
    roots.push(input.path ? expand(input.path, cwd) : expand('.', cwd));
  }
  return { paths, roots };
}

/**
 * The learner state a read must not reach: everything under the learner home except workspace/ (state.db, run/,
 * backups/, logs/, map/, config.json, catalog-audit.json, params.json), as learner-session-settings.json denies it
 * in isolated sessions. A search root that contains the home would walk into it, so it is refused too.
 * @returns {string|null} why the read is refused, or null
 */
export function protectedReadReason(tool, input, { home, cwd }) {
  const homes = [...new Set([path.resolve(home), real(home)])];
  const { paths, roots } = readTargets(tool, input, cwd);
  for (const raw of [...paths, ...roots]) {
    for (const p of [...new Set([raw, real(raw)])]) {
      for (const h of homes) {
        if (inside(p, h) && !inside(p, path.join(h, 'workspace'))) return 'the learner state (outside workspace/) is not readable in learn mode';
      }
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

/** A path-like token of learner text: absolute, ~/, ./ or ../, any token with a slash, or a bare file name with an extension. */
function pathTokens(text) {
  const out = [];
  for (let t of String(text).replace(/<\/?[a-z-]+>/g, ' ').split(/[\s'"`]+/)) {
    t = t.replace(/[.,;:!?)\]}>]+$/, '').replace(/^[(<\[{]+/, '');
    if (!t || t.length > 1024) continue;
    if (t.startsWith('/') || t.startsWith('~/') || t.includes('/') || /^[\w.-]+\.[A-Za-z0-9]{1,8}$/.test(t)) out.push(t);
  }
  return out;
}

/**
 * Files and folders the learner named in their own prompts of this conversation (transcript user text, not tool
 * results, skill bodies or hook context), as real paths that exist. Learn-mode reads may reach these besides the
 * workspace. A name that is the filesystem root, the user's home, or holds the learner home is ignored.
 * @returns {string[]}
 */
export function learnerNamedPaths(transcriptPath, { cwd, home } = {}) {
  if (!transcriptPath || !existsSync(transcriptPath)) return [];
  let text;
  try { text = readFileSync(transcriptPath, 'utf8'); } catch { return []; }
  const named = new Set();
  const learnerHome = home ? real(home) : null;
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
        if (r === path.parse(r).root || r === real(os.homedir()) || (learnerHome && inside(learnerHome, r))) continue;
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

/** leetcode-learn's own skills: the only ones that load in learn mode. */
function ownSkill(toolInput) {
  const raw = String(toolInput?.skill ?? toolInput?.name ?? toolInput?.command ?? '').trim().replace(/^\//, '');
  const [plugin, name] = raw.includes(':') ? raw.split(':', 2) : [null, raw];
  return plugin === 'leetcode-learn' || (!plugin && PROTOCOL_SKILLS.has(name));
}

/**
 * The gate's decision for one tool call in learn mode. `named` are the paths the learner named (learnerNamedPaths);
 * with `named` absent the read scope is not checked (callers that cannot know them), only the learner state is.
 * @returns {{deny: false}|{deny: true, reason: string, guard: string}}
 */
export function gateDecision(toolName, toolInput, { home, cwd, named }) {
  const tool = String(toolName || '');
  if (TUTOR_TOOL.test(tool)) return { deny: false };
  if (!GATE_ALLOWED.has(tool)) {
    return { deny: true, guard: 'learn_mode_tool', reason: `leetcode-learn learn mode: ${tool || 'this tool'} is turned off while learn mode is on; only reading files, skills and the tutor work. ${STOP_HINT}` };
  }
  if (tool === 'Skill' && !ownSkill(toolInput)) {
    return { deny: true, guard: 'learn_mode_skill', reason: `leetcode-learn learn mode: only leetcode-learn's own skills load while learn mode is on. ${STOP_HINT}` };
  }
  if (READ_TOOLS.has(tool)) {
    const why = protectedReadReason(tool, toolInput || {}, { home, cwd }) || (named ? outsideReadScopeReason(tool, toolInput || {}, { home, cwd, named }) : null);
    if (why) return { deny: true, guard: 'learn_mode_read', reason: `leetcode-learn learn mode: ${why}. ${STOP_HINT}` };
  }
  return { deny: false };
}
