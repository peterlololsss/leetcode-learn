// What Claude Code writes into a session's transcript besides messages, and how far a text from there may count against
// a learner. foreign.js asks when it reads a transcript, evidence.js when it reads a stored finding, so records that an
// earlier version stored follow the same rules when the log is replayed. No dependencies but the finding's own rule.
//
// Claude Code calls the format internal, and adds kinds with every release. So the first rule is the structure, not a
// list of names: a line of the conversation has a `uuid` (and `parentUuid`, null for the first); a line without one is
// bookkeeping, which never reaches the model. Only user, assistant, attachment and system lines are judged by their type even without them.
//
//   'trusted'  Claude Code's or the learner's own: never foreign.
//   'solution' in the conversation, but nobody can say here who wrote it: every kind this version does not know, and
//              the known ones below. It counts only when it holds the real solution, never for a name, a technique
//              word or something that merely reads like a solution. A solve is not taken away on a guess.
//   'full'     a known carrier of text from elsewhere (instruction files, other hooks, …): every rule applies.
import { decides } from './leak.js';

/** The lines that can hold the conversation. */
export const CONVERSATION_TYPES = new Set(['user', 'assistant', 'attachment', 'system']);

/** Attachments with no text from the learner's files or from an extension: fixed text, names, counters, the model's own output. */
export const TRUSTED_ATTACHMENTS = new Set([
  'date', 'environment', 'model', 'auto_mode', 'auto_mode_rules', 'auto_mode_exit', 'permission_mode', 'permission-mode',
  'deferred_tools_delta', 'deferred_tools_record', 'skill_listing', 'agent_listing_delta', 'credential_org',
  'session_context', 'silent_turn_reminder', 'total_tokens_reminder', 'command_permissions', 'remote_session_change',
  'compact_file_reference', 'thinking_drop', 'ultra_effort_enter', 'ultra_effort_exit', 'read_truncation_notice',
  'task_status', 'plan_mode', 'plan_mode_exit', 'output_style', 'token_usage', 'budget_usd', 'max_turns_reminder',
  'max_turns_reached', 'batching_reminder_sent', 'bash_output_audience_note', 'hook_cancelled', 'inlined_image_paths',
  'structured_output', 'unknown_command_fallback',
]);
/** What the learner's editor sends: their open file and their selection. */
export const EDITOR_ATTACHMENTS = new Set(['opened_file_in_ide', 'selected_lines_in_ide']);
/** Attachments that foreign.js reads one by one, by what they carry. */
const READ_ATTACHMENTS = new Set(['instructions', 'nested_memory', 'mcp_instructions_delta', 'prompt_snapshot', 'hook_additional_context', 'hook_success',
  'hook_non_blocking_error', 'hook_blocking_error', 'hook_error_during_execution', 'hook_system_message', 'async_hook_response', 'invoked_skills',
  'file', 'edited_text_file', 'queued_command']);
/** Known, but their text may be anybody's: a goal, a task list, an agent's reminder. */
const SOLUTION_ATTACHMENTS = new Set(['critical_system_reminder', 'goal_status', 'task_reminder']);

/** System lines that are Claude Code's own notices, or the model's own summary. stop_hook_summary is read for hook output. */
export const TRUSTED_SYSTEM_SUBTYPES = new Set(['turn_duration', 'compact_boundary', 'microcompact_boundary', 'api_error',
  'informational', 'local_command', 'model_refusal_fallback', 'model_refusal_no_fallback', 'away_summary']);
const SOLUTION_SYSTEM_SUBTYPES = new Set(['subagent_file_changes', 'voice_call_talk']);

/** Bookkeeping lines seen in Claude Code up to 2.1.355. The structure decides; the names only let doctor say what is new, which would also show a change of that structure. */
export const BOOKKEEPING_TYPES = new Set([
  'agent-name', 'ai-title', 'api-request', 'api-request-blob', 'api-request-route', 'api-request-shape', 'artifact-autoreact-ledger',
  'artifact-comment-monitor', 'atis-latch', 'bridge-session', 'call-started', 'continued-in', 'cost-state', 'custom-title',
  'data-flow-incomplete', 'data-flow-records', 'denial-counts', 'derived-from', 'failed', 'file-history-delta', 'file-history-snapshot',
  'fork-context-ref', 'frame-link', 'history-suppression', 'last-prompt', 'launched', 'mode', 'permission-mode', 'queue-operation',
  'relocated', 'result', 'session-owner', 'started', 'summary', 'tag', 'tools-used',
]);

/** Is this line bookkeeping, by its structure or by its name? */
export const isBookkeeping = (e) => !CONVERSATION_TYPES.has(e.type) && (BOOKKEEPING_TYPES.has(e.type) || !e.uuid);

/** The kind of a line when this version does not know it, or null: {where: 'line'|'attachment'|'system', name, conversation}. */
export function unknownKind(e) {
  const kind = (where, name, conversation = true) => ({ where, name: String(name || 'unnamed').slice(0, 60), conversation });
  if (e.type === 'attachment') {
    const t = e.attachment?.type;
    return TRUSTED_ATTACHMENTS.has(t) || EDITOR_ATTACHMENTS.has(t) || READ_ATTACHMENTS.has(t) || SOLUTION_ATTACHMENTS.has(t) ? null : kind('attachment', t);
  }
  if (e.type === 'system') return e.subtype === 'stop_hook_summary' || TRUSTED_SYSTEM_SUBTYPES.has(e.subtype) || SOLUTION_SYSTEM_SUBTYPES.has(e.subtype) ? null : kind('system', e.subtype);
  return CONVERSATION_TYPES.has(e.type) || BOOKKEEPING_TYPES.has(e.type) ? null : kind('line', e.type, !isBookkeeping(e));
}

/**
 * How far a text of this origin may count. `ref` is the stored reference of its line: '@<offset>' when it had no uuid.
 * @returns {'trusted'|'solution'|'full'}
 */
export function sourceRule(origin, ref = '') {
  const o = origin || {};
  if (o.kind === 'entry') return BOOKKEEPING_TYPES.has(o.type) || String(ref).startsWith('@') ? 'trusted' : 'solution';
  if (o.kind === 'attachment') {
    // An earlier version stored what the editor sent without the file's path, so nobody can say whether it was their own file.
    if (TRUSTED_ATTACHMENTS.has(o.type) || EDITOR_ATTACHMENTS.has(o.type)) return 'trusted';
    return READ_ATTACHMENTS.has(o.type) ? 'full' : 'solution';
  }
  if (o.kind === 'system') return TRUSTED_SYSTEM_SUBTYPES.has(o.subtype) ? 'trusted' : 'solution';
  if (o.kind === 'unparsed_line' || (o.kind === 'file' && o.via && (o.via === 'opened_file_in_ide' || !o.path))) return 'solution';
  return 'full';
}

/** Does this finding compare the text with the real solution? */
export const holdsSolution = (f) => f.kind === 'code' && decides(f);

/** Does a stored finding about text from elsewhere count, by today's rules? */
export function foreignCounts(p) {
  const rule = sourceRule(p.origin, String(p.message_ref || '').replace(/^foreign:/, ''));
  return rule === 'full' || (rule === 'solution' && holdsSolution(p));
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Patterns that name one catalog item: slug, title, frontend id. */
export function itemNames(r) {
  const res = [];
  if (r.slug.includes('-')) res.push(new RegExp(`(?<![\\w-])${esc(r.slug)}(?![\\w-])`, 'i'));
  const title = String(r.title || '').trim();
  if (title) {
    const body = esc(title).replace(/\s+/g, '\\s+');
    // Short plain titles are everyday phrases ("Missing Number", "Subsets"): matched only with the title's own
    // capitalisation. Titles of three or more words, or with digits or punctuation, match in any case.
    const distinctive = title.split(/\s+/).length >= 3 || /[^A-Za-z\s]/.test(title);
    res.push(new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, distinctive ? 'iu' : 'u'));
  }
  if (Number.isInteger(r.question_id) && r.question_id > 0) {
    res.push(new RegExp(`(?:\\bleetcode|\\blc|力扣|\\bproblem|\\bquestion|第)\\s*(?:no\\.?|#)?\\s*0*${r.question_id}(?!\\d)`, 'i'));
  }
  return res;
}

/**
 * Did the learner themselves name the problem of this attempt: by opening it by name, or in a message of its session
 * before `beforeEventId`? Then its name tells them nothing, wherever else it stands.
 * @param {{session_id: string, item_slug: string, payload: object}} started its episode_started event
 */
export function learnerNamed(db, started, beforeEventId = Number.MAX_SAFE_INTEGER) {
  if (!started) return false;
  if (!started.payload.planned_item_id) return true;
  const item = db.prepare('SELECT slug, title, question_id FROM items WHERE slug = ?').get(started.payload.slug);
  if (!item) return false;
  const res = itemNames(item);
  const title = String(item.title || '').toLowerCase();
  return db.prepare("SELECT json_extract(payload, '$.text') AS t FROM events WHERE type = 'learner_message' AND session_id = ? AND event_id < ?").all(started.session_id, beforeEventId)
    .some(({ t }) => t && (res.some((re) => re.test(t)) || (title && String(t).toLowerCase().includes(title))));
}
