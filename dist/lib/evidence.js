// What an episode's events mean as evidence (DESIGN §3.5, KNOWLEDGE §4.1–4.2). Pure over the event
// log, the catalog and the params, so close_episode (which shows the result) and the projector (which
// stores it, and recomputes it on replay) always agree. Attribution is recomputed from the stored
// feature vector against the current catalog, so a catalog change re-attributes old submissions.
import { attribute } from './attribution.js';
import { approachesFor, transformsFor, transformTargetsFrom } from './catalog.js';
import { episodeEvents } from './events.js';
import { decides } from './leak.js';
import { foreignCounts, learnerNamed } from './sources.js';
import { isSimulationRecord } from './projector.js';
import { SAME_CODE } from './elsewhere.js';
import { DAY_MS, daysAfter } from './util.js';

const NO_EVIDENCE_REASONS = new Set(['parked', 'seen_before', 'no_first_step']);

/** Re-run attribution for a stored approach_attributed payload against the current catalog. */
export function reattribute(db, payload) {
  if (!payload || !payload.ok || !payload.features) {
    return { approach_id: 'UNKNOWN', matched: [], credited_nodes: [], credited_skill: null, rule: 'unknown' };
  }
  const approaches = approachesFor(db, payload.slug, { simulation: Boolean(payload.simulation) });
  return attribute({ features: payload.features, approaches });
}

/**
 * Was the session's transcript unauditable before this point (DESIGN §3.6.1 layer 2 self-check)? Only
 * in-session launches are audited by transcript source; an isolated `learnctl study` launch loads no other extension.
 * The rule chosen for an unauditable launch: its episodes are recorded, at most assisted(unaudited_context), with
 * weight 0 like agent_code, so they never move a level, the ability or a lapse; the re-test comes back soon.
 */
export function unauditedBefore(db, ep, beforeEventId) {
  if (ep.launch_mode !== 'in_session' || !ep.session_id) return false;
  return Boolean(db.prepare(`SELECT 1 FROM events WHERE type = 'foreign_context' AND session_id = ? AND event_id < ?
                               AND json_extract(payload, '$.kind') = 'unauditable' LIMIT 1`).get(ep.session_id, beforeEventId));
}

/**
 * The reason a close is stored with: what happened outranks how the learner left. Once the solution was shown the
 * episode is `revealed`, however it ends; after Accepted it is a solve, whether the learner stops, goes idle or leaves.
 */
export function closeReason(db, episodeId, reason) {
  const evs = episodeEvents(db, episodeId);
  if (evs.some((e) => e.type === 'reveal' && !e.payload.after_ac)) return 'revealed';
  if (['parked', 'abandoned'].includes(reason) && evs.some((e) => e.type === 'submission' && e.payload.verdict === 'AC')) return 'ac';
  return reason;
}

/**
 * The help a new attempt on this problem starts with, or null. A resumed problem is the same attempt, continued: when
 * the latest closed attempt was set aside after a plan, its help counts in the new one; when it was set aside before a
 * plan, what it had carried itself is passed on unchanged, however often that repeats. A redo after a closed result
 * starts clean. Stored in episode_started; read back by computeClose, the projector and the leak audit.
 * @returns {{provenance: string, assisted_reason: string|null, hint_level: number|null, episode_id: string}|null}
 */
export function carriedHelp(db, slug) {
  return helpOf(db, db.prepare('SELECT * FROM episodes WHERE slug = ? AND closed_ms IS NOT NULL ORDER BY started_ms DESC, phase_event_id DESC LIMIT 1').get(slug));
}

/**
 * The help a stored attempt started with, by what the attempt it continues counts for now. That can be less than when it
 * was stored: the judge answered later, or the log is replayed by rules that no longer count a finding.
 * @param {object|undefined} started payload of its episode_started event
 */
export function carriedOf(db, started) {
  const c = started?.carried;
  const from = c?.episode_id ? db.prepare('SELECT * FROM episodes WHERE episode_id = ? AND closed_ms IS NOT NULL').get(c.episode_id) : null;
  return from ? helpOf(db, from) : c || null;
}

function helpOf(db, ep) {
  if (!ep || ep.outcome !== 'parked') return null;
  const evs = episodeEvents(db, ep.episode_id);
  const inherited = carriedOf(db, evs.find((e) => e.type === 'episode_started')?.payload);
  if (!evs.some((e) => e.type === 'commitment')) return inherited;
  // The highest hint or leak level, not hint_level: that one is empty when another reason outranks the hints
  // (a missing leak audit, a leak, the solution).
  const level = Math.min(4, Math.max(ep.e0 || 0, ep.max_hint_rung || 0, ep.k_leak || 0));
  const revealed = ep.revealed_ms !== null || inherited?.assisted_reason === 'reveal';
  const contaminated = ep.provenance === 'contaminated';
  if (!contaminated && !revealed && ep.assisted_reason !== 'contrast' && level === 0) return null;
  return { provenance: contaminated ? ep.provenance : revealed ? 'assisted' : ep.provenance, assisted_reason: contaminated ? null : revealed ? 'reveal' : ep.assisted_reason,
    hint_level: level || null, episode_id: ep.episode_id };
}

/**
 * What became of each leak finding of one episode, from its events:
 *   answered  a word rule only raises a question (`needs_judge`): its finding is dropped once a successful judge call has
 *             read every block it rests on, whichever came first, and the judge's own finding counts instead. With the
 *             judge off or failed the finding stands. Blocks are matched by a hash of their text.
 *             A technique name (`label`) is dropped only when the judge found nothing; otherwise it was right, and stands
 *             also in practice. A finding that may only repeat the learner (`own_words`: a name in the turn that takes up
 *             their plan, or a check's answer that they wrote themselves) does not count until a judge confirms it.
 *             Neither does one in words only (`prose`) in the turn that opens the problem or takes up their plan.
 *   ignored   in practice, anything less than `full` from the judge or a word rule: ordinary tutoring is rated partial
 *             too often. It stays in the log for the report. In re-tests and probes it counts.
 *             Also content from another source that says nothing by today's rules (sources.js), in a record of an earlier version.
 *   stands    everything else: also the rules that decide by themselves (leak.js) and content from other sources.
 * Earlier versions also had the judge read the whole conversation after Accepted, and marked that call and its finding
 * with `conversation`. Its `full` was wrong too often (DESIGN §3.4.1), so such a call can clear a record but not spoil it:
 * its finding is left out here, and when it said `full` it answers nothing. When it said less, it still answers a word
 * rule's `full`, as it did when it was made.
 * @returns {{event: object, fate: 'stands'|'answered'|'ignored'}[]}
 */
export function leakFates(evs) {
  const practice = evs.find((e) => e.type === 'episode_started')?.payload.mode === 'acquisition';
  const reads = evs.filter((e) => e.type === 'model_call' && e.payload.purpose === 'leak_judge' && e.payload.ok && e.payload.refs
    && !(e.payload.conversation && e.payload.severity === 'full')).map((e) => ({ refs: new Set(e.payload.refs), whole: e.payload.conversation, none: e.payload.severity === 'none' }));
  const readsOf = (p) => (p.needs_judge && p.refs?.length ? reads.filter((r) => (p.severity === 'full' || !r.whole) && p.refs.every((x) => r.refs.has(x))) : []);
  const answered = (p) => readsOf(p).some((r) => r.none || p.kind !== 'label');
  // In the turn that handed out the plugin's own hint or opening help, a doubt about the wording is about that text.
  // A `full` no judge has read is excused only beside the opening help, which already counts as the biggest hint.
  const ownHelp = (p) => p.own_help >= 1 && p.kind !== 'label' && (p.needs_judge || p.source === 'judge') && (p.severity !== 'full' || p.own_help >= 3);
  const ignored = (p) => (p.source === 'foreign' ? !foreignCounts(p) : ownHelp(p) || ((p.own_words || p.prose) && !readsOf(p).length)
    || (practice && p.severity !== 'full' && p.kind !== 'label' && !decides(p)));
  return evs.filter((e) => e.type === 'leak_detected' && !e.payload.conversation).map((event) => ({ event, fate: answered(event.payload) ? 'answered' : ignored(event.payload) ? 'ignored' : 'stands' }));
}

/** The leak findings that count. */
export const standingLeaks = (evs) => leakFates(evs).filter((x) => x.fate === 'stands').map((x) => x.event);

/**
 * The standing leaks that spoil the attempt: a full one, a named technique in a transfer probe, a re-tested problem that
 * another source names, unless the learner named it (before `beforeEventId`).
 */
export function spoilingLeaks(db, ep, evs, beforeEventId) {
  const named = () => learnerNamed(db, evs.find((e) => e.type === 'episode_started'), beforeEventId);
  return standingLeaks(evs).filter(({ payload: p }) => p.pre_ac && (p.severity === 'full'
    || (ep.mode === 'transfer' && p.severity === 'label' && !(p.granted >= 2)) || (ep.mode === 'retrieval' && p.source === 'foreign' && p.kind === 'item_name' && !named())));
}

/**
 * The events that say what was given away in an attempt that closed at this event: its own, and a verdict of the judge
 * that came later (`late`, hooks.js judgeStop). This looks past the close, so such a verdict has the log replayed.
 */
export const leakEvents = (db, episodeId, closeEventId) => episodeEvents(db, episodeId).filter((e) => e.event_id < closeEventId || e.payload.late);

/**
 * A problem that was opened while LeetCode's list was not read (`history_unread`): what the list said about it since. It
 * counts as met before until the list was read to its end without it. This looks past the problem's own close, so when
 * the list says something about a closed one, the log is replayed (projector.js settleStarts).
 * @param {{event_id: number, ts_ms: number, payload: object}} started its episode_started event
 * @returns {{first: boolean, recent: boolean}} first: they had not met it; recent: they had solved it within the day before
 */
export function lateHistory(db, started, P) {
  if (!started?.payload.history_unread) return { first: false, recent: false };
  const settledBy = db.prepare("SELECT MIN(event_id) AS e FROM events WHERE type = 'history_imported' AND event_id > ? AND json_extract(payload, '$.complete') = 1").get(started.event_id).e;
  const rows = db.prepare(`SELECT j.value AS v FROM events e, json_each(e.payload, '$.items') j WHERE e.type = 'history_imported' AND e.event_id > ? AND e.event_id <= ?
                             AND json_extract(j.value, '$.slug') = ?`).all(started.event_id, settledBy ?? Number.MAX_SAFE_INTEGER, started.payload.slug)
    .map((r) => JSON.parse(r.v)).filter((r) => !r.only_here);
  const since = daysAfter(started.ts_ms, -P.card_first_days_after_l3_or_reveal);
  // LeetCode's clock may be a little ahead. What they did there later says nothing about this start.
  const before = (r) => r.last_submitted_s && r.last_submitted_s * 1000 > since && r.last_submitted_s * 1000 <= started.ts_ms + 10 * 60_000;
  return { first: settledBy !== null && !rows.length, recent: rows.some((r) => r.status === 'SOLVED' && before(r)) };
}

/** Was the faster approach of a transform ever shown on this item (contrast, reveal, L2+ hint)? */
export function approachShownOnItem(db, slug, approachIds, beforeEventId, closing = null) {
  const ids = typeof approachIds === 'string' ? new Set([approachIds]) : approachIds;
  const rows = db.prepare(`SELECT type, payload, episode_id FROM events WHERE item_slug = ? AND event_id < ? AND (episode_id IS NULL OR episode_id IN (SELECT episode_id FROM episodes))
                             AND type IN ('hint_given','reveal','explanation')`).all(slug, beforeEventId);
  for (const r of rows) {
    const p = JSON.parse(r.payload);
    if (r.type === 'reveal' && p.after_ac && r.episode_id === closing) continue; // seen after this solve had passed
    if (r.type === 'reveal') return true;
    if (r.type === 'hint_given' && (p.rung ?? 0) >= 2) return true;
    if (r.type === 'explanation' && p.contrast_shown && ids.has(p.contrast_shown)) return true;
  }
  return shownUnopened(db, slug, 0, beforeEventId, { ownFile: false }); // their own file showed them no other approach
}

/** Did the tutor show a solution to this problem while none was open (unopened.js)? One shown in a simulation counts only in its record. */
export const shownUnopened = (db, slug, sinceMs, beforeEventId = Number.MAX_SAFE_INTEGER, { ownFile = true } = {}) => Boolean(db.prepare(`SELECT 1 FROM events
    WHERE type = 'leak_detected' AND item_slug = ? AND ts_ms > ? AND event_id < ? AND json_extract(payload, '$.unopened') = 1
      AND (? OR json_extract(payload, '$.own_file') IS NULL) AND (json_extract(payload, '$.simulation') IS NULL OR ?) LIMIT 1`).get(slug, sinceMs, beforeEventId, ownFile ? 1 : 0, isSimulationRecord(db) ? 1 : 0));

/** Did they solve this problem before, here or on LeetCode? */
export const solvedBefore = (db, slug) => solvedHere(db, slug)
  || Boolean(db.prepare("SELECT 1 FROM item_exposure WHERE slug = ? AND history_status = 'SOLVED'").get(slug));
export const solvedHere = (db, slug) => Boolean(db.prepare('SELECT 1 FROM episodes WHERE slug = ? AND first_ac_ms IS NOT NULL LIMIT 1').get(slug));

/** The set-aside attempt that this one goes on from, with the events that opened and closed it, or null. */
export function setAsideBefore(db, ep) {
  const before = db.prepare(`SELECT e.*, s.event_id AS opened_event, c.event_id AS closed_event FROM episodes e JOIN events s ON s.episode_id = e.episode_id AND s.type = 'episode_started'
                               JOIN events c ON c.episode_id = e.episode_id AND c.type = 'episode_closed'
                             WHERE e.slug = ? AND s.event_id < (SELECT event_id FROM events WHERE episode_id = ? AND type = 'episode_started') ORDER BY s.event_id DESC LIMIT 1`).get(ep.slug, ep.episode_id);
  return before?.outcome === 'parked' ? before : null;
}

/**
 * Did they only come back to a problem they had solved before, without handing anything in? Then nothing was measured:
 * what they reached on it stays. The due re-test is no such visit, also when it was set aside and goes on, or when a
 * look that was set aside is taken up again after the problem became due. A follow-up asks for another way, not for that.
 */
export function visitOnly(db, ep, evs = episodeEvents(db, ep.episode_id)) {
  if (ep.format !== 'solve' || ep.mode !== 'acquisition' || evs.some((e) => e.type === 'submission') || !solvedBefore(db, ep.slug)
    || (ep.goal !== 'optimize' && db.prepare('SELECT 1 FROM cards WHERE slug = ? AND due_ms <= ?').get(ep.slug, ep.started_ms))) return false;
  for (let at = ep; at; at = setAsideBefore(db, at)) if (at.mode === 'retrieval') return false;
  return true;
}

/**
 * Compute everything closing an episode decides.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} ep         the episodes row before close
 * @param {{reason: string}} close
 * @param {number} closeEventId  events before this id belong to the episode
 * @param {number} closeTs
 * @param {object} ctx        {params}
 */
export function computeClose(db, ep, close, closeEventId, closeTs, ctx) {
  const P = ctx.params;
  const evs = episodeEvents(db, ep.episode_id, { beforeEventId: closeEventId });
  const start = evs.find((e) => e.type === 'episode_started') || { payload: {} };
  const started = start.payload;
  const reason = close.reason;
  const isCheck = ep.format === 'check';

  const subs = evs.filter((e) => e.type === 'submission' && e.payload.verdict && e.payload.verdict !== 'PENDING');
  const firstAC = subs.find((s) => s.payload.verdict === 'AC') || null;
  const failedBeforeAC = subs.filter((s) => s.payload.verdict !== 'AC' && (!firstAC || s.event_id < firstAC.event_id)).length;
  const attribBySub = new Map(evs.filter((e) => e.type === 'approach_attributed').map((e) => [e.payload.submission_event_id, e.payload]));
  const attrOf = (sub) => (sub && attribBySub.has(sub.event_id) ? reattribute(db, attribBySub.get(sub.event_id)) : null);

  // Active time: inter-event gaps, each capped.
  const cap = P.active_gap_cap_s * 1000;
  let active = 0;
  let acActive = null;
  let prev = null;
  for (const e of evs) {
    if (prev !== null) active += Math.min(Math.max(0, (e.payload.box_ms ?? e.ts_ms) - prev), cap); // a confirmation box left open is no effort
    prev = e.ts_ms;
    if (firstAC && e.event_id === firstAC.event_id) acActive = active;
  }
  if (prev !== null) active += Math.min(Math.max(0, closeTs - prev), cap);
  const timed = firstAC ? (acActive <= ep.time_box_s * 1000 ? 1 : 0) : null;

  // Help and leaks.
  const hints = evs.filter((e) => e.type === 'hint_given');
  const carried = carriedOf(db, started); // help from the set-aside attempt this one continues
  const kGranted = Math.max(ep.e0 || 0, carried?.hint_level || 0, ...hints.map((h) => h.payload.rung ?? 0));
  const leakEvs = leakEvents(db, ep.episode_id, closeEventId);
  const leaks = standingLeaks(leakEvs).filter((e) => e.payload.pre_ac);
  const kLeak = Math.max(0, ...leaks.filter((l) => l.payload.severity !== 'full').map((l) => l.payload.k_equiv ?? 0));
  const spoiled = spoilingLeaks(db, ep, leakEvs, closeEventId).length > 0 || (ep.mode === 'transfer' && ep.labels_shown === 1);
  const unaudited = unauditedBefore(db, ep, closeEventId);
  const reveal = evs.some((e) => e.type === 'reveal' && !e.payload.after_ac) || carried?.assisted_reason === 'reveal';
  const selfExpl = evs.some((e) => e.type === 'explanation' && e.payload.kind === 'self_explanation' && e.payload.verbatim);

  // Attribution of the first AC, and transforms.
  const ac = attrOf(firstAC);
  const transforms = ep.slug ? transformsFor(db, ep.slug) : [];
  let contrastAssisted = carried?.assisted_reason === 'contrast';
  if (ep.goal === 'optimize' && started.transform_kc) {
    const t = transforms.find((x) => x.kc_id === started.transform_kc);
    if (t && approachShownOnItem(db, ep.slug, transformTargetsFrom(db, ep.slug, t.from_approach), closeEventId, ep.episode_id)) contrastAssisted = true;
  }

  // Provenance (DESIGN §3.5): contaminated > assisted(agent_code) > assisted(unaudited_context) > assisted(reveal) > assisted(contrast)
  // > hinted:k > independent.
  let provenance;
  let assisted_reason = null;
  let hint_level = null;
  const kEff = Math.max(kGranted, kLeak);
  const { containment = 0, outside = 0 } = firstAC?.payload.provenance_snapshot ?? {}; // the tutor's code, and code they pasted from elsewhere
  if (spoiled || carried?.provenance === 'contaminated') provenance = 'contaminated';
  else if (firstAC && (containment >= P.agent_code_containment || outside >= SAME_CODE)) { provenance = 'assisted'; assisted_reason = 'agent_code'; }
  else if (unaudited) { provenance = 'assisted'; assisted_reason = 'unaudited_context'; }
  else if (reveal) { provenance = 'assisted'; assisted_reason = 'reveal'; }
  else if (contrastAssisted) { provenance = 'assisted'; assisted_reason = 'contrast'; }
  else if (kEff >= 1) { provenance = 'hinted'; hint_level = Math.min(kEff, 4); }
  else provenance = 'independent';
  if (ep.attested_all !== 1 && provenance === 'independent') {
    // Unattested evidence never satisfies a gate: it stays visible, weight 0.
  }

  // Outcome.
  let outcome;
  if (reason === 'ac') outcome = ep.mode === 'acquisition' && !selfExpl && ep.format === 'solve' ? 'solved_unconsolidated' : 'solved';
  else if (reason === 'answered') outcome = 'answered';
  else if (reason === 'revealed') outcome = 'revealed';
  else if (reason === 'abandoned' || reason === 'session_lost') outcome = 'abandoned';
  else outcome = reason;

  // Outcome score x and weight w.
  let x = null;
  let w = 0;
  // Within a day of working on it or having help on it, a solve shows what they remember, not what they can do.
  const recent = started.recent_answer === 1 || lateHistory(db, start, P).recent;
  const visit = visitOnly(db, ep, evs);
  const excluded = visit || provenance === 'contaminated' || assisted_reason === 'agent_code' || assisted_reason === 'unaudited_context' || recent;
  if (!isCheck && !excluded && !NO_EVIDENCE_REASONS.has(reason) && outcome !== 'abandoned') {
    const pen = P.x_failed_submit_penalty * Math.min(failedBeforeAC, P.x_failed_submit_max) + (timed === 0 ? P.x_over_time_penalty : 0);
    if (firstAC) {
      if (provenance === 'independent') x = Math.max(P.x_independent_floor, P.x_independent - pen);
      else if (provenance === 'hinted') x = Math.max(0, P.x_hinted[hint_level] - pen);
      else if (assisted_reason === 'contrast') x = Math.max(0, P.x_hinted[3] - pen);
      else x = 0;
    } else x = 0;
    w = ep.labels_shown === 1 ? P.w_labels_shown : 1;
  }
  if (ep.attested_all !== 1) w = 0;
  const timedIndep = isCheck || recent || visit ? null : (provenance === 'independent' && firstAC && timed === 1 ? 1 : 0);

  // Transform evidence (KNOWLEDGE §4.2).
  const transform_evidence = [];
  if (firstAC && ac && provenance === 'independent' && w > 0) {
    for (const t of transforms) {
      // Only a confident attribution can be the faster to-approach; a weak match may still be the
      // slower from-approach of an earlier TLE (KNOWLEDGE §4.1, weak rule).
      if (ac.rule !== 'single' || ac.approach_id !== t.to_approach) continue;
      const shown = approachShownOnItem(db, ep.slug, transformTargetsFrom(db, ep.slug, t.from_approach), closeEventId, ep.episode_id);
      if (shown) continue;
      const tleFrom = subs.some((s) => s.event_id < firstAC.event_id && s.payload.verdict === 'TLE' && attrOf(s)?.approach_id === t.from_approach);
      const optimizeGoal = ep.goal === 'optimize' && started.transform_kc === t.kc_id;
      if (tleFrom || optimizeGoal) { transform_evidence.push({ kc_id: t.kc_id, kind: 'optimize' }); continue; }
      const fromFails = db.prepare('SELECT passes FROM item_approach WHERE slug = ? AND approach_id = ?').get(ep.slug, t.from_approach)?.passes === 'false';
      if (failedBeforeAC === 0 && ep.unseen_at_start === 1 && fromFails) transform_evidence.push({ kc_id: t.kc_id, kind: 'success' });
    }
  }

  // Node evidence: touch / success / optimize / lapse.
  const touch = new Set();
  const success = new Set();
  const optimize = new Set();
  const lapse = new Set();
  if (!isCheck && !started.outside_core) { // nobody reviewed what a problem outside the core shows
    if (ep.primary_skill) touch.add('skill.' + ep.primary_skill);
    for (const s of subs) {
      const a = attrOf(s);
      if (!a) continue;
      for (const n of a.credited_nodes) touch.add(n);
      if (a.credited_skill) touch.add('skill.' + a.credited_skill);
    }
    for (const t of transform_evidence) touch.add(t.kc_id);
    const eligibleAC = firstAC && provenance === 'independent' && w > 0 && !NO_EVIDENCE_REASONS.has(reason);
    if (eligibleAC && ac) {
      for (const n of ac.credited_nodes) success.add(n);
      if (ac.credited_skill) success.add('skill.' + ac.credited_skill);
    }
    for (const t of transform_evidence) (t.kind === 'optimize' ? optimize : success).add(t.kc_id);

    // Lapses come only from judged outcomes, never from parked / seen_before / no_first_step.
    const slowOrHelped = firstAC && (provenance !== 'independent' || timed === 0);
    const judgedFailure = reason === 'timeout' || reason === 'revealed' || (reason === 'ac' && slowOrHelped);
    if (judgedFailure && !excluded) {
      const lastFail = [...subs].reverse().find((s) => s.payload.verdict !== 'AC' && attrOf(s)?.rule === 'single');
      const src = ac || (lastFail ? attrOf(lastFail) : null);
      const targets = new Set(src ? src.credited_nodes : []);
      targets.add('skill.' + ((src && src.credited_skill) || ep.primary_skill || ''));
      targets.delete('skill.');
      for (const n of targets) {
        // The first re-solve here of a problem from their LeetCode history can only be a lapse of a level they hold here.
        if ((ep.mode === 'retrieval' && !started.history) || ep.mode === 'transfer' || levelAtLeastLearned(db, n)) lapse.add(n);
      }
    }
  }

  const is_lapse = lapse.size > 0 ? 1 : 0;
  return {
    reason, outcome, provenance, assisted_reason, hint_level, k_eff: kEff, x, w, timed, timed_indep_ac: timedIndep,
    failed_submits: failedBeforeAC, active_s: Math.round(active / 1000), ac_active_s: acActive === null ? null : Math.round(acActive / 1000),
    approach_id: ac ? ac.approach_id : null, credited_nodes: ac ? ac.credited_nodes : [], credited_skill: ac ? ac.credited_skill : null,
    transform_evidence, is_lapse, repeat: started.repeat === 1, recent, visit,
    node_evidence: { touch: [...touch].sort(), success: [...success].sort(), optimize: [...optimize].sort(), lapse: [...lapse].sort() },
    first_ac_ms: firstAC ? firstAC.ts_ms : null,
  };
}

function levelAtLeastLearned(db, nodeId) {
  const r = db.prepare('SELECT level FROM v_node_level WHERE kc_id = ?').get(nodeId);
  return r ? ['learned', 'retained', 'transferable'].includes(r.level) : false;
}

/** v1 multiplicative re-test schedule for one item (DESIGN §3.5). Returns null when the card is unchanged. */
export function nextCard(prev, out, ep, P) {
  if (ep.format !== 'solve') return null;
  if (out.visit || NO_EVIDENCE_REASONS.has(out.reason)) return null;
  const first = !prev;
  // A solve before the problem was due, because they asked for it, or one that does not count, leaves the gap as it was.
  const keep = !first && (out.recent || (out.repeat && ep.started_ms < prev.due_ms));
  const grow = (m) => (first ? P.card_first_days : keep ? prev.interval_days : Math.min(P.card_cap_days, prev.interval_days * m));
  let interval;
  let last;
  if (out.assisted_reason === 'reveal' || out.outcome === 'revealed') { interval = P.card_first_days_after_l3_or_reveal; last = 'reveal'; }
  else if (out.outcome === 'timeout' || out.outcome === 'abandoned') { interval = out.outcome === 'abandoned' ? 1 : P.card_lapse_days; last = 'lapse'; }
  else if (out.provenance === 'contaminated' || out.assisted_reason === 'agent_code' || out.assisted_reason === 'unaudited_context' || out.assisted_reason === 'contrast') { interval = P.card_lapse_days; last = 'lapse'; }
  else if (out.provenance === 'independent') {
    if (out.timed === 1 && out.failed_submits < 2) { interval = grow(P.card_mult_timed_indep); last = 'timed_indep'; }
    else { interval = grow(P.card_mult_slow_or_hinted1); last = 'slow_or_hinted1'; }
  } else if (out.provenance === 'hinted') {
    if (out.hint_level === 1) { interval = grow(P.card_mult_slow_or_hinted1); last = 'slow_or_hinted1'; }
    else { interval = out.hint_level >= 3 ? P.card_first_days_after_l3_or_reveal : P.card_lapse_days; last = 'lapse'; }
  } else { interval = P.card_lapse_days; last = 'lapse'; }
  if (out.outcome === 'solved_unconsolidated' && !keep) interval = Math.min(interval, P.card_unconsolidated_days);
  return { interval_days: interval, last_outcome: last, lapse: out.is_lapse === 1 || last === 'lapse' || last === 'reveal' };
}

/** Elo-scale logistic success probability (shadow-mode ability). */
export function successProb(theta, b, bSd = 0) {
  const q = Math.LN10 / 400;
  const g = 1 / Math.sqrt(1 + (3 * q * q * bSd * bSd) / (Math.PI * Math.PI));
  return 1 / (1 + Math.pow(10, (-g * (theta - b)) / 400));
}

export const daysBetween = (a, b) => (b - a) / DAY_MS;
