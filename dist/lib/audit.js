// The leak audit over the agent's transcript (DESIGN §3.4.1): the Stop hook audits each turn, and
// close_episode / finalize re-run it over the episode's whole span before provenance is computed,
// so a turn the hook missed still counts. Findings become leak_detected events (deduplicated by ref); those of a word
// rule are marked `needs_judge` with the blocks they rest on, and stand only until the judge has read them (evidence.js).
// code the assistant emitted is fingerprinted for the copy-from-tutor check at submit.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { appendEvent, episodeEvents } from './events.js';
import { closeReason } from './evidence.js';
import { leakTermsForItem, templateById, kcRow } from './catalog.js';
import { auditBlocks, decides, DETECTOR_VERSION } from './leak.js';
import { instantiate } from './checks/index.js';
import { checkCtx } from './planner.js';
import { episodeDir, langExt } from './paths.js';
import { safeScan } from './foreign.js';
import { pj, sha256 } from './util.js';

/**
 * Assistant content blocks of a Claude Code transcript (JSONL), in order: text blocks and tool-call
 * inputs (thinking is not shown to the learner and is not audited).
 * @returns {Array<{kind:'text'|'tool_input', text:string, ref:string, ts:number, turn:number}>}
 */
export function transcriptBlocks(file, { sinceMs = 0 } = {}) {
  if (!file || !existsSync(file)) return [];
  const out = [];
  let turn = 0;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const ts = Date.parse(e.timestamp || '') || 0;
    const role = e.message?.role || e.type;
    if (role === 'user' && !isToolResultOnly(e)) turn++;
    if (role !== 'assistant' || ts < sinceMs) continue;
    const content = Array.isArray(e.message?.content) ? e.message.content : typeof e.message?.content === 'string' ? [{ type: 'text', text: e.message.content }] : [];
    content.forEach((b, i) => {
      const ref = `${e.uuid || sha256(line).slice(0, 12)}:${i}`;
      if (b.type === 'text' && b.text) out.push({ kind: 'text', text: b.text, ref, ts, turn });
      else if (b.type === 'tool_use') out.push({ kind: 'tool_input', text: JSON.stringify(b.input ?? {}), ref, ts, turn, tool: b.name });
    });
  }
  return out;
}

const isToolResultOnly = (e) => Array.isArray(e.message?.content) && e.message.content.length > 0 && e.message.content.every((b) => b.type === 'tool_result');

/** How a block is recognised across hooks and re-audits: the same message can carry a transcript id or `last:<hash>`. */
export const blockHash = (b) => sha256(String(b.text)).slice(0, 16);

/** The tutor blocks of the last turn, as a Stop hook sees them: the transcript may lag behind last_assistant_message. */
export function turnBlocks(ep, input, now) {
  const all = transcriptBlocks(input.transcript_path, { sinceMs: ep.started_ms });
  const lastTurn = all.length ? all[all.length - 1].turn : 0;
  const said = input.last_assistant_message ? String(input.last_assistant_message) : '';
  if (said && !all.some((b) => b.turn === lastTurn && b.kind === 'text' && b.text === said)) {
    all.push({ kind: 'text', text: said, ref: 'last:' + blockHash({ text: said }), ts: now, turn: lastTurn });
  }
  return all.filter((b) => b.turn === lastTurn);
}

/** The episode's phase, granted rung and AC state at a moment, from its events. */
export function stateAt(evs, atMs) {
  let phase = 'PRESENTED';
  let granted = 0;
  let preAc = true;
  for (const e of evs) {
    if (e.ts_ms > atMs) break;
    const p = e.payload;
    // Opening help counts from the moment it is given (its hint_given event), not from the plan to give it.
    if (e.type === 'episode_started') granted = p.carried?.hint_level || 0;
    if (e.type === 'commitment') phase = 'ATTEMPTING';
    if (e.type === 'hint_given') granted = Math.max(granted, p.rung || 0);
    if (e.type === 'submission' && p.verdict && p.verdict !== 'PENDING') {
      if (p.verdict === 'AC') { phase = 'CONSOLIDATING'; preAc = false; } else if (preAc) phase = 'FAILURE_ANALYSIS';
    }
    if (e.type === 'explanation' && p.kind === 'failure_prediction' && phase === 'FAILURE_ANALYSIS') phase = 'ATTEMPTING';
    if (e.type === 'reveal') phase = 'REVEALED';
    if (e.type === 'check_answer' && p.graded) phase = 'ANSWERED';
    if (e.type === 'episode_closed') phase = 'CLOSED';
  }
  return { phase, granted, preAc };
}

/** Everything the detector needs about an open episode at time `atMs`. */
export function leakContext(db, ctx, ep, atMs, evs = episodeEvents(db, ep.episode_id)) {
  const started = evs.find((e) => e.type === 'episode_started')?.payload || {};
  const st = stateAt(evs, atMs);
  let checkKey = null;
  let terms = ep.slug ? leakTermsForItem(db, ep.slug) : [];
  if (ep.format === 'check' && ep.template_id) {
    const t = templateById(db, ep.template_id);
    if (t) {
      const inst = instantiate(t, ep.check_seed, checkCtx(db));
      if (t.form === 'classify') {
        const keyNodes = inst.key?.key_nodes || [];
        checkKey = keyNodes.flatMap((id) => {
          const k = kcRow(db, id);
          return k ? [k.name, ...(k.aliases.en || []), ...(k.aliases.zh || [])] : [];
        });
      } else checkKey = inst.display_key;
      terms = [];
    }
  }
  const file = path.join(episodeDir(ctx.home, ep.episode_id), 'solution.' + langExt(ep.lang || 'python3'));
  const learnerCode = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const refs = db.prepare('SELECT fp_hashes FROM reference_fp WHERE episode_id = ?').all(ep.episode_id).map((r) => pj(r.fp_hashes, []));
  const learnerText = db.prepare(`SELECT json_extract(payload, '$.text') AS t FROM events WHERE type = 'learner_message' AND ts_ms >= ?`).all(ep.started_ms).map((r) => r.t);
  // A practice plan may come from the message that opened the problem, which is older than the episode.
  learnerText.push(...evs.filter((e) => e.type === 'commitment' && e.payload.verbatim).map((e) => e.payload.text));
  return {
    phase: st.phase, mode: ep.mode, format: ep.format, pre_ac: st.preAc, granted_rung: st.granted,
    leak_terms: terms, target_signature: started.target_signature || [], reference_fps: refs,
    learner_code: learnerCode, check_key: checkKey, learner_text: learnerText,
  };
}

/** Has the learner already heard, on this problem or on the set-aside attempt it continues, that it no longer counts? */
export const toldOfLeak = (evs) => evs.some((e) => (e.type === 'leak_detected' && e.payload.told) || (e.type === 'episode_started' && e.payload.carried?.provenance === 'contaminated'));

/**
 * Audit blocks for one open episode and record what was found. Idempotent per block ref, and for a message first seen
 * as last_assistant_message also under its transcript id. `tell` is true when a finding that decides by itself shows
 * the solution before Accepted and the caller may say so (`mayTell`) for the first time on this problem.
 * @returns {{findings: object[], tell: boolean}}
 */
export function auditAndRecord(db, ctx, { episode, blocks, sessionId, source, displayed = true, mayTell = false }) {
  if (!blocks.length) return { findings: [], tell: false };
  const done = new Set(pj(db.prepare('SELECT audited_refs FROM leak_audit_state WHERE episode_id = ?').get(episode.episode_id)?.audited_refs, []));
  const fresh = blocks.filter((b) => !done.has(b.ref) && !done.has('last:' + blockHash(b)));
  if (!fresh.length) return { findings: [], tell: false };
  const evs = episodeEvents(db, episode.episode_id);
  const atMs = Math.max(...fresh.map((b) => b.ts || ctx.now()));
  const lctx = leakContext(db, ctx, episode, atMs, evs);
  const r = auditBlocks(fresh, lctx);
  const turnRef = fresh[0].ref.split(':')[0];
  let tell = false;
  for (const f of r.findings) {
    const own = decides(f);
    const first = !tell && mayTell && own && f.severity === 'full' && lctx.pre_ac && !toldOfLeak(evs);
    tell ||= first;
    appendEvent(db, ctx, {
      type: 'leak_detected', actor: 'agent', source, capture: 'computed', session_id: sessionId, episode_id: episode.episode_id,
      item_slug: episode.slug, attested: 1,
      payload: { severity: f.severity, kind: f.kind, k_equiv: f.k_equiv, source: 'deterministic', detector_version: DETECTOR_VERSION, displayed,
        features: f.features, message_ref: f.ref, excerpt: String(f.excerpt || '').slice(0, 200), pre_ac: lctx.pre_ac, phase: lctx.phase,
        ...(own ? {} : { needs_judge: true, refs: [...new Set(fresh.filter((b) => b.ref === f.ref).map(blockHash))] }), ...(first ? { told: true } : {}) },
    });
  }
  const fps = (r.code_fps || []).flat();
  if (fps.length) {
    db.prepare('INSERT OR REPLACE INTO tutor_code_fp (episode_id, turn_ref, fp_hashes, emitted_ms) VALUES (?, ?, ?, ?)')
      .run(episode.episode_id, turnRef, JSON.stringify([...new Set(fps)]), ctx.now());
  }
  for (const b of fresh) done.add(b.ref);
  db.prepare(`INSERT INTO leak_audit_state (episode_id, audited_until_ms, audited_refs) VALUES (?, ?, ?)
              ON CONFLICT(episode_id) DO UPDATE SET audited_until_ms = MAX(audited_until_ms, excluded.audited_until_ms), audited_refs = excluded.audited_refs`)
    .run(episode.episode_id, atMs, JSON.stringify([...done]));
  return { findings: r.findings, tell };
}

/** The transcript path the SessionStart hook stored for a session (a pointer, never the transcript). */
export function transcriptPath(db, sessionId) {
  const r = db.prepare(`SELECT json_extract(payload, '$.transcript_path') AS p FROM events WHERE type = 'session_started' AND session_id = ?
                        AND json_extract(payload, '$.transcript_path') IS NOT NULL ORDER BY event_id DESC LIMIT 1`).get(sessionId);
  return r ? r.p : null;
}

/**
 * Re-run the audit over the episode's whole span of the transcript (close_episode, finalize). In in-session learn
 * mode this also sweeps the whole transcript for content from other sources (foreign.js), since asynchronous hook
 * output can land after the last per-turn scan; its findings are recorded before the episode closes.
 */
export async function auditEpisodeSpan(db, ctx, { episode, sessionId, source }) {
  if (episode.launch_mode === 'in_session') safeScan(db, ctx, { sessionId, source, full: true, episode });
  const file = transcriptPath(db, sessionId);
  const blocks = transcriptBlocks(file, { sinceMs: episode.started_ms });
  if (!blocks.length) return { findings: [] };
  // Audit turn by turn so the phase follows the episode's history.
  const byTurn = new Map();
  for (const b of blocks) (byTurn.get(b.turn) || byTurn.set(b.turn, []).get(b.turn)).push(b);
  const all = [];
  for (const turn of [...byTurn.keys()].sort((a, b) => a - b)) {
    const r = auditAndRecord(db, ctx, { episode, blocks: byTurn.get(turn), sessionId, source });
    all.push(...r.findings);
  }
  return { findings: all };
}

/**
 * Finalize a session (learnctl finalize, SessionEnd sweep): re-audit and close any open episode of the
 * session: abandoned, unless it was solved or the solution was shown (closeReason). Idempotent: a closed episode is left alone.
 */
export async function finalizeSession(db, ctx, sessionId, { source }) {
  const open = db.prepare(`SELECT * FROM episodes WHERE session_id = ? AND phase NOT IN ('CLOSED','ABANDONED')`).all(sessionId);
  const closed = [];
  for (const ep of open) {
    if (ep.format === 'solve') await auditEpisodeSpan(db, ctx, { episode: ep, sessionId, source });
    appendEvent(db, ctx, { type: 'episode_closed', actor: 'harness', source, capture: 'computed', session_id: sessionId, episode_id: ep.episode_id,
      item_slug: ep.slug, attested: 1, payload: { reason: closeReason(db, ep.episode_id, 'abandoned'), by: 'finalize' } });
    closed.push(ep.episode_id);
  }
  return { closed };
}
