// Transcript source audit for in-session learn mode (DESIGN §3.6.1 layer 2). In a normal Claude Code session
// other extensions still reach the model: CLAUDE.md / AGENTS.md / MEMORY.md, other MCP servers' instructions, other
// hooks' output, the system prompt, reads outside the workspace. The hooks module (§4.1) blocks what it can; this
// module detects the rest, from the session transcript, and prices it with the existing evidence rules.
//
// 1. Read the transcript (JSONL, a Claude Code-internal format: read defensively) incrementally by byte offset,
//    progress kept per session in foreign_scan.
// 2. Drop bookkeeping lines, which never reach the model (by their structure, sources.js), and classify the origin of
//    the others against an ALLOWLIST of trusted origins (TRUSTED_ORIGINS below). Everything else that carries text is a
//    foreign unit. A kind this code does not know counts only when it holds the real solution, and is noted once per
//    home, so that doctor can name it.
// 3. Judge each foreign unit against the open episode and the catalog (assessUnit): leak.js auditBlocks with
//    granted_rung -1 plus the item's identifiers. Findings become leak_detected (source 'foreign'); every foreign
//    unit becomes one foreign_context event (its source, never its content); catalog items it names are embargoed
//    for planned transfer probes and re-tests for the rest of the session (planner.sessionEmbargo).
// 4. Self-check: learn start puts a random marker (nonce) in leetcode-learn's own context; the first scan after
//    start must find it inside a parsed hook-context entry. If it does not, or the transcript is unreadable, the
//    launch is unauditable: one foreign_context(kind=unauditable) event, one notice to the learner, and every
//    later episode of the session closes as assisted(unaudited_context) with weight 0 (evidence.js).
//
// The system prompt snapshot (prompt_snapshot) is mostly Claude Code's fixed prompt, which changes by version and
// cannot be fingerprinted robustly. Choice: its sections (and the descriptions of other servers' MCP tools in it)
// are scanned for relevance only; a section is recorded as foreign only when it names a catalog item or carries
// findings against the open episode. Instruction files, MCP instructions and hook output, which are the real
// carriers of user and extension content, are separate attachments and are always foreign units.
import { openSync, readSync, fstatSync, closeSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { appendEvent, episodeEvents } from './events.js';
import { auditBlocks, DETECTOR_VERSION } from './leak.js';
import { leakContext, stateAt, transcriptPath as storedTranscriptPath } from './audit.js';
import { homePaths, PLUGIN_ROOT } from './paths.js';
import { TRUSTED_ATTACHMENTS, TRUSTED_SYSTEM_SUBTYPES, isBookkeeping, unknownKind, sourceRule, holdsSolution, itemNames, learnerNamed } from './sources.js';
import { pj, sha256 } from './util.js';

export const FOREIGN_VERSION = 'foreign-1.1.0';

// ------------------------------------------------------------------ the allowlist of trusted origins

/** The tutor's tools, in-session (plugin) and isolated (learnctl study). */
export const TUTOR_TOOL_RE = /^mcp__(?:plugin_leetcode-learn_)?tutor__[A-Za-z0-9_-]+$/;
/** leetcode-learn's own MCP server as named in mcp_instructions_delta. */
const OWN_SERVER_RE = /^(?:plugin:leetcode-learn:[\w-]+|tutor)$/;
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'NotebookRead']);

/**
 * The trusted origins, for documentation and the report: learner-typed text; leetcode-learn's own hook output
 * (text starting with "leetcode-learn", a fixed own reason, or carrying the launch's marker); the tutor's tool
 * results; leetcode-learn's own skill bodies (Skill tool on leetcode-learn:*, or a skill directory under the plugin
 * root); the assistant's own output (audited by the Stop hook); compaction summaries (written by the model from
 * already-audited context); reads inside the learner workspace; ToolSearch results that only reference tools;
 * what the learner's editor shows of their own workspace; Claude Code's fixed attachment and system entries and its
 * bookkeeping lines (sources.js).
 */
export const TRUSTED_ORIGINS = ['learner', 'assistant', 'compact_summary', 'own_hook', 'tutor', 'own_skill', 'workspace',
  'tool_reference', 'system_fixed', 'bookkeeping'];

/** Fixed texts leetcode-learn's hooks emit that do not start with "leetcode-learn". */
const OWN_PREFIXES = ['leetcode-learn', 'Leak audit: your last message gave away more than', 'Leak audit: your last message gave more than', 'tutor call attested',
  'This creates a real judge result on your LeetCode account', 'In leetcode-learn sessions LeetCode is reached only through the tutor',
  'When summarizing this leetcode-learn session'];
// Wrappers Claude Code may put around hook text ("Stop hook feedback:", "[command]: ", "Hook PreToolUse:x denied …:").
const WRAPPER_RE = /^(?:\s*(?:[A-Za-z]+ hook (?:feedback|error|blocking error)[^:\n]*:|Hook \S+ (?:denied|blocked)[^:\n]*:|\[[^\]\n]{1,300}\]:|Error:|<[\w-]+>))+\s*/i;

/** Is this text leetcode-learn's own output? */
export function isOwnText(text, nonce = null) {
  const s = String(text ?? '').trim();
  if (!s) return true;
  if (nonce && s.includes(nonce)) return true;
  const bare = s.replace(WRAPPER_RE, '').trim();
  return OWN_PREFIXES.some((p) => s.startsWith(p) || bare.startsWith(p));
}

// ------------------------------------------------------------------ reading

/**
 * Whole JSONL lines of a transcript from a byte offset. A partial last line is left for the next read. A file
 * shorter than the offset (rewritten) is read from the start.
 * @returns {{ok: boolean, reason?: string, entries: {e: object|null, raw: string, ts: number, ref: string}[], end: number, reset: boolean}}
 */
export function readTranscript(file, offset = 0) {
  if (!file) return { ok: false, reason: 'no transcript path', entries: [], end: offset, reset: false };
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch (e) {
    return { ok: false, reason: `transcript unreadable (${e.code || e.message})`, entries: [], end: offset, reset: false };
  }
  try {
    const size = fstatSync(fd).size;
    let from = offset;
    let reset = false;
    if (from > size) { from = 0; reset = true; }
    const buf = Buffer.alloc(size - from);
    let got = 0;
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, from + got);
      if (!n) break;
      got += n;
    }
    const last = buf.lastIndexOf(0x0a, got - 1);
    const whole = last >= 0 ? buf.subarray(0, last + 1) : Buffer.alloc(0);
    const entries = [];
    let pos = from;
    for (const raw of whole.toString('utf8').split('\n')) {
      const start = pos;
      pos += Buffer.byteLength(raw, 'utf8') + 1;
      if (!raw.trim()) continue;
      let e = null;
      try { e = JSON.parse(raw); } catch { e = null; }
      const ts = e && typeof e === 'object' ? Date.parse(e.timestamp || e.attachment?.timestamp || '') || 0 : 0;
      const ref = e && typeof e === 'object' && e.uuid ? String(e.uuid) : `@${start}`;
      entries.push({ e: e && typeof e === 'object' ? e : null, raw, ts, ref });
    }
    return { ok: true, entries, end: from + whole.length, reset };
  } catch (e) {
    return { ok: false, reason: `transcript unreadable (${e.code || e.message})`, entries: [], end: offset, reset: false };
  } finally {
    closeSync(fd);
  }
}

// ------------------------------------------------------------------ classification

const ID_KEYS = new Set(['type', 'uuid', 'parentUuid', 'timestamp', 'sessionId', 'session_id', 'cwd', 'version', 'gitBranch', 'userType',
  'entrypoint', 'requestId', 'toolUseID', 'tool_use_id', 'id', 'messageId', 'promptId', 'leafUuid', 'hash', 'digest', 'digests',
  'subtype', 'level', 'processId', 'exitCode', 'durationMs', 'sourceToolUseID', 'sourceToolAssistantUUID', 'source_uuid', 'delivery_id', 'runId']);

/** Every string leaf of a value that looks like content (not an id), joined. */
export function contentStrings(v, key = '', out = [], depth = 0) {
  if (depth > 8 || out.length > 2000) return out;
  if (typeof v === 'string') {
    if (!ID_KEYS.has(key) && v.trim() && !/^[0-9a-f-]{16,}$/i.test(v.trim())) out.push(v);
  } else if (Array.isArray(v)) {
    for (const x of v) contentStrings(x, key, out, depth + 1);
  } else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) contentStrings(x, k, out, depth + 1);
  }
  return out;
}
const joinText = (parts) => parts.filter((s) => typeof s === 'string' && s.trim()).join('\n').slice(0, 200_000);

const real = (p) => { try { return realpathSync.native(p); } catch { return path.resolve(String(p)); } };
const inside = (p, dir) => {
  if (!p || !dir) return false;
  const a = real(p);
  const d = real(dir);
  const rel = path.relative(d, a); // on Windows it ignores the letter case: an editor may write the drive in lower case
  return !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..';
};

/** Text of hook output JSON (or raw stdout): only what reaches the model or the learner. */
function hookTexts(stdout) {
  const s = String(stdout ?? '').trim();
  if (!s) return [];
  let j = null;
  try { j = JSON.parse(s); } catch { return [s]; }
  if (!j || typeof j !== 'object') return [s];
  const h = j.hookSpecificOutput || {};
  return [h.additionalContext, j.systemMessage, j.reason, j.stopReason, h.permissionDecisionReason]
    .filter((x) => typeof x === 'string' && x.trim());
}

/** Text parts of a message content (string or blocks). */
function blockTexts(content) {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text);
}

const REMINDER_RE = /<system-reminder>([\s\S]*?)<\/system-reminder>/g;
const LOCAL_OUTPUT_RE = /<(local-command-stdout|local-command-stderr|bash-stdout|bash-stderr)>([\s\S]*?)<\/\1>/g;

/**
 * The units one transcript entry carries, each with its origin and whether that origin is trusted.
 * cx: {toolUses: {id: {name, skill, path}}, nonce, pluginRoot, workspace}. Records tool_use blocks into cx.toolUses.
 * @returns {{trusted: boolean, origin: object, text: string, snapshot?: boolean, hookish?: boolean}[]}
 */
export function entryUnits(entry, cx) {
  const e = entry && 'e' in entry ? entry.e : entry;
  const raw = entry && 'raw' in entry ? entry.raw : null;
  const out = [];
  const T = (origin, text = '', extra = {}) => out.push({ trusted: true, origin, text: String(text || ''), ...extra });
  const F = (origin, text, extra = {}) => { if (String(text ?? '').trim()) out.push({ trusted: false, origin, text: String(text), ...extra }); };
  const hook = (origin, text) => {
    if (!String(text ?? '').trim()) return;
    if (isOwnText(text, cx.nonce)) T({ kind: 'own_hook' }, text, { hookish: true });
    else F(origin, text, { hookish: true });
  };

  // Still JSON, so its code is on one line until the escapes are read.
  if (!e) { F({ kind: 'unparsed_line' }, String(raw ?? '').replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\(["\\/])/g, '$1')); return out; }
  const type = String(e.type || '');

  if (type === 'assistant') {
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    for (const b of content) {
      if (b && b.type === 'tool_use' && b.id) {
        const inp = b.input && typeof b.input === 'object' ? b.input : {};
        cx.toolUses[b.id] = { name: String(b.name || ''), skill: inp.skill ? String(inp.skill) : null, path: inp.file_path || inp.path || inp.notebook_path || null };
      }
    }
    T({ kind: 'assistant' });
    return out;
  }

  if (type === 'user') return userUnits(e, cx, T, F, hook, out);

  if (type === 'attachment') {
    const a = e.attachment && typeof e.attachment === 'object' ? e.attachment : {};
    const at = String(a.type || '');
    if (TRUSTED_ATTACHMENTS.has(at)) { T({ kind: 'system_fixed', type: at }); return out; }
    switch (at) {
      case 'instructions':
        for (const f of Array.isArray(a.files) ? a.files : []) {
          F({ kind: 'instructions', path: f?.path ?? null, file_type: f?.type ?? null }, typeof f?.content === 'string' ? f.content : joinText(contentStrings(f)));
        }
        return out;
      case 'nested_memory': { // an instruction file of a folder below, loaded with a file that was read there
        const f = a.content && typeof a.content === 'object' ? a.content : a;
        F({ kind: 'instructions', path: a.path ?? f.path ?? null, file_type: f.type && f !== a ? f.type : null }, typeof f.content === 'string' ? f.content : joinText(contentStrings(a)));
        return out;
      }
      case 'opened_file_in_ide':
      case 'selected_lines_in_ide': {
        const p = a.filename || a.filePath || a.path || null;
        if (p && inside(p, cx.workspace)) T({ kind: 'workspace', path: p });
        else F({ kind: 'file', path: p, via: at }, joinText(contentStrings(a)));
        return out;
      }
      case 'mcp_instructions_delta': {
        const names = Array.isArray(a.addedNames) ? a.addedNames : [];
        const blocks = Array.isArray(a.addedBlocks) ? a.addedBlocks : Array.isArray(a.addedServerInstructions) ? a.addedServerInstructions : [];
        names.forEach((name, i) => {
          const text = typeof blocks[i] === 'string' ? blocks[i] : '';
          if (OWN_SERVER_RE.test(String(name))) T({ kind: 'own_server', server: name }, text);
          else F({ kind: 'mcp_instructions', server: String(name) }, text);
        });
        return out;
      }
      case 'prompt_snapshot': {
        const sp = Array.isArray(a.systemPrompt) ? a.systemPrompt : typeof a.systemPrompt === 'string' ? [a.systemPrompt] : [];
        sp.forEach((section, i) => {
          const text = typeof section === 'string' ? section : joinText(contentStrings(section));
          if (text && !/^__\w+__$/.test(text.trim())) F({ kind: 'system_prompt', section: i }, text, { snapshot: true });
        });
        for (const t of Array.isArray(a.tools) ? a.tools : []) {
          const name = String(t?.name || t?.schema?.name || '');
          // Built-in tools are Claude Code's; the tutor's are ours; other servers' tool descriptions are read.
          if (!name.startsWith('mcp__') || TUTOR_TOOL_RE.test(name)) continue;
          F({ kind: 'system_prompt', tool: name }, String(t?.description || t?.schema?.description || ''), { snapshot: true });
        }
        return out;
      }
      case 'hook_additional_context':
        for (const c of Array.isArray(a.content) ? a.content : [a.content]) hook({ kind: 'hook', event: a.hookEvent ?? null, hook: a.hookName ?? null }, typeof c === 'string' ? c : joinText(contentStrings(c)));
        return out;
      case 'hook_success':
      case 'hook_non_blocking_error':
      case 'hook_blocking_error':
      case 'hook_error_during_execution': {
        const origin = { kind: 'hook', event: a.hookEvent ?? null, hook: a.hookName ?? null, command: a.command ? String(a.command).slice(0, 200) : null };
        for (const t of [...hookTexts(a.stdout), ...(typeof a.content === 'string' ? [a.content] : []), ...(at === 'hook_success' ? [] : [a.stderr, a.blockingError, a.error].filter((x) => typeof x === 'string'))]) hook(origin, t);
        return out;
      }
      case 'hook_system_message':
        hook({ kind: 'hook', event: a.hookEvent ?? null, hook: a.hookName ?? null }, a.content);
        return out;
      case 'async_hook_response': {
        if (/^leetcode-learn@/.test(String(a.pluginId || ''))) { T({ kind: 'own_hook' }, '', { hookish: true }); return out; }
        const origin = { kind: 'hook', event: a.hookEvent ?? null, hook: a.hookName ?? null, plugin: a.pluginId ?? null, command: a.command ? String(a.command).slice(0, 200) : null };
        const resp = a.response && typeof a.response === 'object' ? JSON.stringify(a.response) : a.response;
        for (const t of new Set([...hookTexts(resp), ...hookTexts(a.stdout)])) hook(origin, t);
        return out;
      }
      case 'invoked_skills':
        for (const s of Array.isArray(a.skills) ? a.skills : []) {
          const name = String(s?.name || '');
          if (name.startsWith('leetcode-learn:')) T({ kind: 'own_skill', name });
          else F({ kind: 'skill', name }, typeof s?.content === 'string' ? s.content : joinText(contentStrings(s)));
        }
        return out;
      case 'file':
      case 'edited_text_file': {
        const p = a.filename || a.file?.filePath || a.content?.file?.filePath || null;
        if (p && inside(p, cx.workspace)) { T({ kind: 'workspace', path: p }); return out; }
        F({ kind: 'file', path: p }, joinText(contentStrings(at === 'file' ? a.content : a.snippet)));
        return out;
      }
      case 'queued_command': {
        const okind = a.origin?.kind;
        if (!okind || okind === 'human') T({ kind: 'learner' }, a.prompt);
        else F({ kind: 'notification', origin_kind: String(okind) }, typeof a.prompt === 'string' ? a.prompt : joinText(contentStrings(a.prompt)));
        return out;
      }
      default:
        F({ kind: 'attachment', type: at || 'unknown' }, joinText(contentStrings(a)));
        return out;
    }
  }

  if (type === 'system') {
    const st = String(e.subtype || '');
    if (st === 'stop_hook_summary') {
      for (const c of Array.isArray(e.hookAdditionalContext) ? e.hookAdditionalContext : []) hook({ kind: 'hook', event: 'Stop' }, typeof c === 'string' ? c : joinText(contentStrings(c)));
      if (typeof e.stopReason === 'string') hook({ kind: 'hook', event: 'Stop' }, e.stopReason);
      return out;
    }
    if (TRUSTED_SYSTEM_SUBTYPES.has(st)) { T({ kind: 'system_fixed', subtype: st }); return out; }
    F({ kind: 'system', subtype: st || 'unknown' }, joinText(contentStrings(e.content)));
    return out;
  }

  if (isBookkeeping(e)) { T({ kind: 'bookkeeping', type }); return out; }
  // A line of the conversation of a type this code does not know: foreign if it carries text.
  const { message, attachment, content, ...rest } = e;
  F({ kind: 'entry', type: type || 'unknown' }, joinText(contentStrings({ message, attachment, content, rest })));
  return out;
}

function userUnits(e, cx, T, F, hook, out) {
  const content = e.message?.content;
  // Tool results: by the tool that produced them.
  if (Array.isArray(content)) {
    for (const b of content) {
      if (!b || b.type !== 'tool_result') continue;
      const use = cx.toolUses[b.tool_use_id] || null;
      if (use) use.done = true;
      const name = use?.name || '';
      const text = joinText(typeof b.content === 'string' ? [b.content] : Array.isArray(b.content) ? b.content.filter((x) => x?.type === 'text').map((x) => x.text) : []);
      const refsOnly = Array.isArray(b.content) && b.content.length > 0 && b.content.every((x) => x?.type === 'tool_reference');
      if (TUTOR_TOOL_RE.test(name)) T({ kind: 'tutor', tool: name }, text);
      else if (name === 'Skill' && String(use.skill || '').startsWith('leetcode-learn:')) T({ kind: 'own_skill', name: use.skill }, text);
      else if (name === 'ToolSearch' && refsOnly) {
        const foreignRefs = b.content.map((x) => String(x.tool_name || '')).filter((n) => n.startsWith('mcp__') && !TUTOR_TOOL_RE.test(n));
        T({ kind: 'tool_reference', foreign_tools: foreignRefs.length });
      } else if (READ_TOOLS.has(name) && use.path && inside(use.path, cx.workspace)) T({ kind: 'workspace', path: use.path }, text);
      else if (b.is_error && isOwnText(text, cx.nonce)) T({ kind: 'own_hook' }, text);
      else if (text.trim()) {
        if (name === 'Skill' && /^Launching skill:/.test(text.trim())) F({ kind: 'skill', name: use?.skill ?? null }, text);
        else F({ kind: 'tool_result', tool: name || 'unknown', path: use?.path ?? null }, text);
      }
    }
  }
  const texts = blockTexts(content);
  if (!texts.length) return out;
  const all = texts.join('\n');
  if (e.isCompactSummary) { T({ kind: 'compact_summary' }); return out; }
  if (e.isMeta) {
    const use = e.sourceToolUseID ? cx.toolUses[e.sourceToolUseID] : null;
    if (use && use.name === 'Skill') {
      if (String(use.skill || '').startsWith('leetcode-learn:')) T({ kind: 'own_skill', name: use.skill });
      else F({ kind: 'skill', name: use.skill }, all);
      return out;
    }
    const m = /^Base directory for this skill:\s*(.+)$/m.exec(all.trimStart().split('\n')[0] || '');
    if (m) {
      if (cx.pluginRoot && inside(m[1].trim(), cx.pluginRoot)) T({ kind: 'own_skill', dir: m[1].trim() });
      else F({ kind: 'skill', dir: m[1].trim() }, all);
      return out;
    }
    if (/^\s*<local-command-caveat>/.test(all)) { T({ kind: 'system_fixed', type: 'local_command_caveat' }); return out; }
    if (isOwnText(all, cx.nonce)) { T({ kind: 'own_hook' }, all, { hookish: true }); return out; }
    F({ kind: 'user_meta' }, all);
    return out;
  }
  const okind = e.origin?.kind;
  if (okind && okind !== 'human') { F({ kind: 'notification', origin_kind: String(okind) }, all); return out; }
  // Learner-typed text, minus what Claude Code inserted into it (system reminders, command output).
  let typed = all;
  for (const m of all.matchAll(REMINDER_RE)) {
    typed = typed.replace(m[0], '');
    if (isOwnText(m[1], cx.nonce)) T({ kind: 'own_hook' }, m[1], { hookish: true });
    else F({ kind: 'reminder' }, m[1]);
  }
  for (const m of all.matchAll(LOCAL_OUTPUT_RE)) {
    typed = typed.replace(m[0], '');
    F({ kind: 'local_output', tag: m[1] }, m[2]);
  }
  T({ kind: 'learner' }, typed);
  return out;
}

// ------------------------------------------------------------------ relevance

// "LeetCode practice" context; the plugin's own name (leetcode-learn) is not.
const LC_RE = /\bleetcode\b(?!-learn)|力扣|刷题|\blc\s*#?\s*\d{1,4}\b/i;
/** Matchers for every catalog item: slug, title, frontend id. */
export function itemMatchers(db) {
  return db.prepare('SELECT slug, title, question_id FROM items').all().map((r) => ({ slug: r.slug, title: String(r.title || '').trim(), res: itemNames(r) }));
}

const CODE_MARKERS = /^(target_signature|target_params|ref_coverage|ref_containment|ref_partial)/;

/**
 * How one foreign unit bears on the open episode and the catalog.
 * rcx: {matchers, episode|null, lctx|null (leak context at the unit's time, granted_rung -1), rule (sources.js sourceRule)}
 * @returns {{level: 'full'|'partial'|'technique'|'name'|'other_items'|'unrelated', mentioned: string[], current: boolean,
 *   findings: {severity, kind, k_equiv, rules, terms?}[]}}
 */
export function assessUnit(text, rcx) {
  const t = String(text || '').slice(0, 200_000);
  const mentioned = rcx.matchers.filter((m) => m.res.some((re) => re.test(t))).map((m) => m.slug);
  const ep = rcx.episode || null;
  const current = Boolean(ep && ep.slug && mentioned.includes(ep.slug));
  const others = mentioned.filter((s) => !ep || s !== ep.slug);
  const onTopic = current || others.length > 0 || LC_RE.test(t);
  const solutionOnly = rcx.rule === 'solution';
  const findings = [];
  if (ep && rcx.lctx && ep.format === 'solve') {
    const r = auditBlocks([{ kind: 'text', text: t, ref: 'unit' }], { ...rcx.lctx, granted_rung: -1 });
    for (const f of r.findings) {
      const rules = f.features?.rules || [];
      let accept;
      if (f.kind === 'code') accept = current || rules.some((x) => CODE_MARKERS.test(x));
      else if (f.kind === 'label') accept = onTopic;
      else accept = current; // prose walk-throughs, check keys: only about this problem
      if (!accept || (solutionOnly && !holdsSolution(f))) continue;
      findings.push({ severity: f.severity, kind: f.kind, k_equiv: f.k_equiv, rules, terms: f.features?.terms || undefined });
    }
    if (current && !solutionOnly) findings.push({ severity: 'label', kind: 'item_name', k_equiv: 0, rules: ['names_current_item'] });
  }
  let level = 'unrelated';
  if (findings.some((f) => f.severity === 'full')) level = 'full';
  else if (findings.some((f) => f.severity === 'partial')) level = 'partial';
  else if (findings.some((f) => f.kind === 'label')) level = 'technique';
  else if (solutionOnly) level = 'unrelated'; // a name in it says nothing
  else if (current) level = 'name';
  else if (others.length) level = 'other_items';
  return { level, mentioned, current, findings };
}

// ------------------------------------------------------------------ labels and notices

/** A short, learner-readable name for a source. Never the content. */
export function sourceLabel(o = {}) {
  const short = (s, n = 80) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));
  switch (o.kind) {
    case 'instructions': return `the instruction file ${o.path || '(unnamed)'}${o.file_type ? ` (${o.file_type})` : ''}`;
    case 'mcp_instructions': return `the instructions of the MCP server "${o.server}"`;
    case 'hook': return `hook output (${o.hook || o.event || 'hook'}${o.plugin ? `, plugin ${o.plugin}` : o.command ? `, command ${short(o.command, 60)}` : ''})`;
    case 'skill': return `the skill ${o.name || o.dir || '(unnamed)'}`;
    case 'tool_result': return `the result of ${o.tool}${o.path ? ` on ${o.path}` : ''}`;
    case 'file': return `the file ${o.path || '(unnamed)'}${o.via ? ' in your editor' : ''}`;
    case 'system_prompt': return o.tool ? `the description of the MCP tool ${o.tool}` : 'the system prompt';
    case 'notification': return `a ${o.origin_kind} message`;
    case 'reminder': return 'a system reminder inserted into the conversation';
    case 'local_output': return 'command output inserted into the conversation';
    case 'attachment': return `a Claude Code "${o.type}" entry`;
    case 'system': return `a Claude Code system "${o.subtype}" entry`;
    case 'entry': return `a transcript entry of type "${o.type}"`;
    case 'user_meta': return 'text inserted into the conversation by Claude Code or an extension';
    case 'unparsed_line': return 'an unreadable transcript line';
    default: return `a ${o.kind || 'foreign'} source`;
  }
}

/** The origin descriptor kept in events: small, no content. */
export function originKey(o) {
  return [o.kind, o.path, o.file_type, o.server, o.event, o.hook, o.plugin, o.command, o.tool, o.name, o.dir, o.type, o.subtype, o.origin_kind, o.section]
    .map((x) => (x === undefined || x === null ? '' : String(x))).join('|');
}

function noticeFor(level, origin, ep, mentionedOthers, named = false) {
  const src = sourceLabel(origin);
  const cold = ep && (ep.mode === 'retrieval' || ep.mode === 'transfer');
  if (level === 'full') return `leetcode-learn: ${src} contains a solution to the open problem. This attempt is recorded as contaminated and does not count as independent.`;
  if (level === 'partial') return `leetcode-learn: ${src} contains part of the solution idea for the open problem. This attempt is recorded with an equivalent hint level, not as independent.`;
  if (level === 'technique') {
    return ep?.mode === 'transfer'
      ? `leetcode-learn: ${src} names the technique of the open transfer problem. This attempt is recorded as contaminated and does not count.`
      : `leetcode-learn: ${src} names the technique of the open problem. This attempt is recorded as hinted, not as independent.`;
  }
  if (level === 'name') {
    if (named) return null; // the learner named it first
    return cold
      ? `leetcode-learn: ${src} mentions the problem being re-tested. This attempt is recorded as contaminated and does not count.`
      : `leetcode-learn: ${src} mentions the open problem. It does not change this attempt; do not use it for help.`;
  }
  if (level === 'other_items') return `leetcode-learn: ${src} mentions ${mentionedOthers} problem${mentionedOthers === 1 ? '' : 's'} from the catalog. ${mentionedOthers === 1 ? 'It is' : 'They are'} left out of transfer probes and re-tests for the rest of this session.`;
  return null;
}

export const UNAUDITABLE_NOTICE = (reason) => `leetcode-learn: this session's transcript cannot be audited for content from other extensions (${reason}). You can keep practising, but results from this session are recorded as assisted (unaudited context) and do not count toward your levels. For full isolation, practise with \`learnctl study\`.`;

// ------------------------------------------------------------------ state

const stateRow = (db, sid) => db.prepare('SELECT * FROM foreign_scan WHERE session_id = ?').get(sid) || null;

function pushPending(db, sid, notes) {
  if (!notes.length) return;
  const st = stateRow(db, sid);
  const cur = pj(st?.pending, []) || [];
  for (const n of notes) if (!cur.includes(n)) cur.push(n);
  db.prepare('UPDATE foreign_scan SET pending = ? WHERE session_id = ?').run(JSON.stringify(cur.slice(-20)), sid);
}

/** Learner notices not yet delivered; clears them. */
export function takeNotices(db, sessionId) {
  const st = stateRow(db, sessionId);
  const notes = pj(st?.pending, []) || [];
  if (notes.length) db.prepare("UPDATE foreign_scan SET pending = '[]' WHERE session_id = ?").run(sessionId);
  return notes;
}

/**
 * Start (or keep) the audit of a session at learn start: a fresh random marker for a new launch, the same one when
 * learn mode was already on under the same launch.
 * @returns {string} the marker to embed in leetcode-learn's own context
 */
export function beginAudit(db, ctx, { sessionId, launchId, transcriptPath = null }) {
  const st = stateRow(db, sessionId);
  if (st && st.launch_id === launchId && st.nonce) {
    if (transcriptPath && transcriptPath !== st.transcript_path) db.prepare('UPDATE foreign_scan SET transcript_path = ? WHERE session_id = ?').run(transcriptPath, sessionId);
    return st.nonce;
  }
  const nonce = 'llaudit-' + randomBytes(12).toString('hex');
  db.prepare(`INSERT OR REPLACE INTO foreign_scan (session_id, launch_id, transcript_path, nonce, started_ms, byte_offset, scans, nonce_seen, unauditable,
                swept_episode, tool_uses, pending, updated_ms) VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, NULL, '{}', '[]', ?)`)
    .run(sessionId, launchId, transcriptPath, nonce, ctx.now(), ctx.now());
  return nonce;
}

/** The context line that carries the marker (learn start). */
export const markerLine = (nonce) => `leetcode-learn audit marker ${nonce}: it lets the plugin check that it can read this session's transcript. Ignore it.`;

function markUnauditable(db, ctx, { sessionId, launchId, reason, source, actor }) {
  const r = appendEvent(db, ctx, {
    type: 'foreign_context', actor, source, capture: 'computed', session_id: sessionId, attested: 1,
    event_uuid: 'funaud-' + sha256(`${sessionId}|${launchId || ''}`).slice(0, 32),
    payload: { kind: 'unauditable', reason, launch_id: launchId ?? null, detector_version: FOREIGN_VERSION },
  });
  db.prepare('UPDATE foreign_scan SET unauditable = 1 WHERE session_id = ?').run(sessionId);
  if (!r.duplicate) pushPending(db, sessionId, [UNAUDITABLE_NOTICE(reason)]);
}

/** The in-session launch of a session (open or closed), newest first. */
function sessionLaunch(db, sessionId) {
  return db.prepare(`SELECT * FROM launches WHERE mode = 'in_session' AND session_id = ? ORDER BY created_ms DESC LIMIT 1`).get(sessionId) || null;
}

/**
 * Scan a session's transcript for foreign content and record what bears on the open episode and the catalog.
 * Incremental from the stored byte offset; from the start when a new episode is open (content seen earlier in the
 * session is still in context) or when `full` (close_episode / finalize sweep). Idempotent: events are keyed by
 * session (foreign_context) or episode (leak_detected) and the unit's content hash.
 * @param {{sessionId: string, source: string, transcriptPath?: string|null, full?: boolean, start?: boolean,
 *   episode?: object|null, pluginRoot?: string}} o
 * @returns {{ok: boolean, units: number, foreign: number, findings: number, unauditable: boolean, notices: string[]}}
 */
export function scanSession(db, ctx, o) {
  const { sessionId, source } = o;
  const actor = String(source).startsWith('hook:') ? 'hook' : 'harness';
  let st = stateRow(db, sessionId);
  const launch = sessionLaunch(db, sessionId);
  if (!st) {
    // No learn-start record (an older start, or a start that failed to set up the audit): nothing to self-check against.
    db.prepare(`INSERT OR IGNORE INTO foreign_scan (session_id, launch_id, transcript_path, nonce, started_ms, updated_ms) VALUES (?, ?, ?, NULL, ?, ?)`)
      .run(sessionId, launch?.launch_id ?? null, o.transcriptPath ?? null, ctx.now(), ctx.now());
    st = stateRow(db, sessionId);
  }
  const file = o.transcriptPath || st.transcript_path || storedTranscriptPath(db, sessionId);
  if (file && file !== st.transcript_path) db.prepare('UPDATE foreign_scan SET transcript_path = ? WHERE session_id = ?').run(file, sessionId);
  const ep = o.episode !== undefined ? o.episode
    : db.prepare(`SELECT * FROM episodes WHERE session_id = ? AND phase NOT IN ('CLOSED','ABANDONED') ORDER BY started_ms DESC LIMIT 1`).get(sessionId) || null;
  const auditEp = ep && ep.launch_mode === 'in_session' ? ep : null;
  const fromStart = Boolean(o.full) || Boolean(auditEp && st.swept_episode !== auditEp.episode_id);
  const read = readTranscript(file, fromStart ? 0 : st.byte_offset);
  const result = { ok: read.ok, units: 0, foreign: 0, findings: 0, unauditable: Boolean(st.unauditable), notices: [] };

  if (!read.ok) {
    // At learn start the transcript may not exist yet; any later scan that cannot read it cannot audit.
    if (!o.start) {
      db.prepare('UPDATE foreign_scan SET scans = scans + 1, updated_ms = ? WHERE session_id = ?').run(ctx.now(), sessionId);
      markUnauditable(db, ctx, { sessionId, launchId: st.launch_id, reason: read.reason, source, actor });
      result.unauditable = true;
    }
    return result;
  }

  const cx = {
    toolUses: fromStart || read.reset ? {} : pj(st.tool_uses, {}) || {},
    nonce: st.nonce,
    pluginRoot: o.pluginRoot || launch?.plugin_root || PLUGIN_ROOT,
    workspace: homePaths(ctx.home).workspace,
  };
  const matchers = itemMatchers(db);
  let evs = null;
  let baseLctx = null;
  if (auditEp) {
    evs = episodeEvents(db, auditEp.episode_id);
    try { baseLctx = leakContext(db, ctx, auditEp, ctx.now(), evs); } catch { baseLctx = null; }
  }
  let nonceSeen = Boolean(st.nonce_seen);
  const seenHere = new Set();
  const notes = [];
  const unknown = new Map();
  const startedEv = evs?.find((e) => e.type === 'episode_started');
  let named = null; // asked at most once per scan
  const isNamed = () => (named ??= learnerNamed(db, startedEv));

  for (const entry of read.entries) {
    const u0 = entry.e && unknownKind(entry.e);
    if (u0) unknown.set(`${u0.where}|${u0.name}|${u0.conversation}`, u0);
    const units = entryUnits(entry, cx);
    for (const u of units) {
      result.units++;
      if (st.nonce && u.hookish && u.text.includes(st.nonce)) nonceSeen = true;
      if (u.trusted) continue;
      const unitHash = sha256(u.text).slice(0, 24);
      const rule = sourceRule(u.origin, entry.ref);
      if (seenHere.has(unitHash) || seenHere.has(rule + unitHash)) continue; // read by every rule already, or by this one
      seenHere.add(rule === 'full' ? unitHash : rule + unitHash);
      let lctx = null;
      if (auditEp && baseLctx) {
        const at = Math.max(entry.ts || ctx.now(), auditEp.started_ms);
        const s = stateAt(evs, at);
        lctx = { ...baseLctx, phase: s.phase, pre_ac: s.preAc };
      }
      const a = assessUnit(u.text, { matchers, episode: auditEp, lctx, rule });
      // The system prompt is attributed to Claude Code unless it names something, and a text of unclear origin unless it holds the solution.
      if ((u.snapshot || rule === 'solution') && a.level === 'unrelated') continue;
      result.foreign++;
      const fc = appendEvent(db, ctx, {
        type: 'foreign_context', actor, source, capture: 'computed', session_id: sessionId, episode_id: auditEp?.episode_id ?? null, attested: 1,
        event_uuid: 'fctx-' + sha256(`${sessionId}|${unitHash}${rule === 'solution' ? '|solution' : ''}`).slice(0, 32),
        payload: {
          kind: 'source', origin: u.origin, unit_hash: unitHash, entry_ref: entry.ref, chars: u.text.length, relevance: a.level,
          mentioned_slugs: a.mentioned, embargo_slugs: rule === 'solution' ? [] : a.mentioned, detector_version: FOREIGN_VERSION,
        },
      });
      const othersCount = a.mentioned.filter((s) => !auditEp || s !== auditEp.slug).length;
      if (!fc.duplicate && !a.findings.length && a.level === 'other_items') notes.push(noticeFor('other_items', u.origin, auditEp, othersCount));
      if (!auditEp || !a.findings.length) continue;
      let fresh = false;
      for (const f of a.findings) {
        const ev = appendEvent(db, ctx, {
          type: 'leak_detected', actor: 'harness', source, capture: 'computed', session_id: sessionId, episode_id: auditEp.episode_id,
          item_slug: auditEp.slug, attested: 1,
          event_uuid: 'fleak-' + sha256(`${auditEp.episode_id}|${unitHash}|${f.kind}|${f.severity}`).slice(0, 32),
          payload: {
            severity: f.severity, kind: f.kind, k_equiv: f.k_equiv, source: 'foreign', detector_version: `${DETECTOR_VERSION}+${FOREIGN_VERSION}`,
            displayed: true, features: { rules: f.rules, ...(f.terms ? { terms: f.terms } : {}) }, message_ref: `foreign:${entry.ref}`,
            excerpt: f.kind === 'item_name' ? 'names the current problem' : f.kind === 'label' ? `technique: ${(f.terms || []).join(', ')}`.slice(0, 200) : `${f.kind}: ${f.rules.join(', ')}`.slice(0, 200),
            pre_ac: lctx ? lctx.pre_ac : true, phase: lctx ? lctx.phase : auditEp.phase, origin: u.origin, unit_hash: unitHash,
          },
        });
        if (!ev.duplicate) { fresh = true; result.findings++; }
      }
      if (fresh && (!lctx || lctx.pre_ac)) {
        const n = noticeFor(a.level, u.origin, auditEp, othersCount, a.level === 'name' && isNamed());
        if (n) notes.push(n);
      }
    }
  }

  // Kinds this version does not know: noted once per home, for doctor.
  for (const u of [...unknown.values()].slice(0, 50)) {
    appendEvent(db, ctx, { type: 'foreign_context', actor, source, capture: 'computed', session_id: sessionId, attested: 1,
      event_uuid: 'fkind-' + sha256(`${u.where}|${u.name}|${u.conversation}`).slice(0, 32),
      payload: { kind: 'unknown_kind', ...u, detector_version: FOREIGN_VERSION } });
  }

  // Keep tool uses whose results may land in a later scan (bounded).
  const pendingUses = Object.entries(cx.toolUses).filter(([, v]) => !v.done).slice(-200);
  db.prepare(`UPDATE foreign_scan SET byte_offset = ?, tool_uses = ?, nonce_seen = ?, scans = scans + ?, swept_episode = COALESCE(?, swept_episode),
                updated_ms = ? WHERE session_id = ?`)
    .run(o.full ? Math.max(st.byte_offset, read.end) : read.end, JSON.stringify(Object.fromEntries(pendingUses)), nonceSeen ? 1 : 0, o.start ? 0 : 1,
      auditEp && fromStart ? auditEp.episode_id : null, ctx.now(), sessionId);
  pushPending(db, sessionId, notes);

  // Self-check: the first scan after learn start must have found the marker in a parsed hook-context entry.
  if (!o.start && !nonceSeen) {
    markUnauditable(db, ctx, { sessionId, launchId: st.launch_id, source, actor,
      reason: st.nonce ? 'the start marker was not found in the transcript; its format may have changed' : 'learn mode started without the transcript audit' });
    result.unauditable = true;
  }
  return result;
}

/**
 * scanSession that never throws: an error in the audit itself leaves the session unauditable (and says so), rather
 * than silently unaudited.
 */
export function safeScan(db, ctx, o) {
  try {
    return scanSession(db, ctx, o);
  } catch (e) {
    try {
      const actor = String(o.source).startsWith('hook:') ? 'hook' : 'harness';
      if (!stateRow(db, o.sessionId)) {
        db.prepare('INSERT OR IGNORE INTO foreign_scan (session_id, launch_id, started_ms, updated_ms) VALUES (?, ?, ?, ?)')
          .run(o.sessionId, sessionLaunch(db, o.sessionId)?.launch_id ?? null, ctx.now(), ctx.now());
      }
      if (!o.start) markUnauditable(db, ctx, { sessionId: o.sessionId, launchId: stateRow(db, o.sessionId)?.launch_id, source: o.source, actor, reason: `the audit failed: ${String(e.message || e).slice(0, 120)}` });
    } catch { /* nothing more can be recorded */ }
    return { ok: false, units: 0, foreign: 0, findings: 0, unauditable: true, notices: [], error: String(e.message || e) };
  }
}

/** Foreign-context sources of a set of events (for the report): {label, origin_kind, units, relevance{...}, findings}. */
export function summarizeSources(events) {
  const by = new Map();
  for (const e of events) {
    const p = e.payload || {};
    if (e.type === 'foreign_context' && p.kind === 'source') {
      const key = sourceLabel(p.origin || {});
      const s = by.get(key) || { source: key, origin_kind: p.origin?.kind || 'unknown', units: 0, relevance: {}, findings: 0, sessions: new Set() };
      s.units++;
      s.relevance[p.relevance || 'unrelated'] = (s.relevance[p.relevance || 'unrelated'] || 0) + 1;
      s.sessions.add(e.session_id);
      by.set(key, s);
    } else if (e.type === 'leak_detected' && p.source === 'foreign') {
      const key = sourceLabel(p.origin || {});
      const s = by.get(key) || { source: key, origin_kind: p.origin?.kind || 'unknown', units: 0, relevance: {}, findings: 0, sessions: new Set() };
      s.findings++;
      s.sessions.add(e.session_id);
      by.set(key, s);
    }
  }
  return [...by.values()].map((s) => ({ ...s, sessions: s.sessions.size })).sort((a, b) => b.findings - a.findings || b.units - a.units || a.source.localeCompare(b.source));
}

/** The kinds of transcript entries on record that this version still does not know (doctor): {where, name, conversation}[]. */
export function unknownKinds(db) {
  return db.prepare("SELECT payload FROM events WHERE type = 'foreign_context' AND json_extract(payload, '$.kind') = 'unknown_kind' ORDER BY event_id").all().map((r) => JSON.parse(r.payload))
    .filter(({ where, name, conversation }) => unknownKind(where === 'line' ? { type: name, uuid: conversation ? 'u' : undefined }
      : where === 'attachment' ? { type: 'attachment', attachment: { type: name } } : { type: 'system', subtype: name }))
    .map(({ where, name, conversation }) => ({ where, name, conversation }));
}
