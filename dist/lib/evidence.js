// What an episode's events mean as evidence (DESIGN §3.5, KNOWLEDGE §4.1–4.2). Pure over the event
// log, the catalog and the params, so close_episode (which shows the result) and the projector (which
// stores it, and recomputes it on replay) always agree. Attribution is recomputed from the stored
// feature vector against the current catalog, so a catalog change re-attributes old submissions.
import { attribute } from './attribution.js';
import { approachesFor, transformsFor, transformTargetsFrom, itemRow } from './catalog.js';
import { episodeEvents } from './events.js';
import { DAY_MS } from './util.js';

const NO_EVIDENCE_REASONS = new Set(['parked', 'seen_before', 'no_first_step']);

/** Re-run attribution for a stored approach_attributed payload against the current catalog. */
export function reattribute(db, payload) {
  if (!payload || !payload.ok || !payload.features) {
    return { approach_id: 'UNKNOWN', matched: [], credited_nodes: [], credited_skill: null, rule: 'unknown' };
  }
  const item = itemRow(db, payload.slug);
  const approaches = approachesFor(db, payload.slug, { simulation: Boolean(payload.simulation) });
  return attribute({
    features: payload.features,
    approaches,
    item: { audited: Boolean(item && item.audited), approaches_complete: Boolean(item && item.approaches_complete) },
  });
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

/** Was the faster approach of a transform ever shown on this item (contrast, reveal, L2+ hint)? */
export function approachShownOnItem(db, slug, approachIds, beforeEventId) {
  const ids = typeof approachIds === 'string' ? new Set([approachIds]) : approachIds;
  const rows = db.prepare(`SELECT type, payload FROM events WHERE item_slug = ? AND event_id < ?
                             AND type IN ('hint_given','reveal','explanation')`).all(slug, beforeEventId);
  for (const r of rows) {
    const p = JSON.parse(r.payload);
    if (r.type === 'reveal') return true;
    if (r.type === 'hint_given' && (p.rung ?? 0) >= 2) return true;
    if (r.type === 'explanation' && p.contrast_shown && ids.has(p.contrast_shown)) return true;
  }
  return false;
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
  const started = (evs.find((e) => e.type === 'episode_started') || { payload: {} }).payload;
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
    if (prev !== null) active += Math.min(e.ts_ms - prev, cap);
    prev = e.ts_ms;
    if (firstAC && e.event_id === firstAC.event_id) acActive = active;
  }
  if (prev !== null) active += Math.min(Math.max(0, closeTs - prev), cap);
  const timed = firstAC ? (acActive <= ep.time_box_s * 1000 ? 1 : 0) : null;

  // Help and leaks.
  const hints = evs.filter((e) => e.type === 'hint_given');
  const kGranted = Math.max(ep.e0 || 0, 0, ...hints.map((h) => h.payload.rung ?? 0));
  const leaks = evs.filter((e) => e.type === 'leak_detected' && e.payload.pre_ac);
  const fullLeak = leaks.some((l) => l.payload.severity === 'full');
  const kLeak = Math.max(0, ...leaks.filter((l) => l.payload.severity !== 'full').map((l) => l.payload.k_equiv ?? 0));
  const labelInTransfer = ep.mode === 'transfer' && (ep.labels_shown === 1 || leaks.some((l) => l.payload.severity === 'label'));
  // Content from another source that names the current problem (transcript source audit) spoils a test of memory:
  // a re-test (retrieval) as well as a transfer probe (where it is a label).
  const foreignNameCold = ep.mode === 'retrieval' && leaks.some((l) => l.payload.source === 'foreign' && l.payload.kind === 'item_name');
  const unaudited = unauditedBefore(db, ep, closeEventId);
  const reveal = evs.find((e) => e.type === 'reveal') || null;
  const selfExpl = evs.some((e) => e.type === 'explanation' && e.payload.kind === 'self_explanation' && e.payload.verbatim);

  // Attribution of the first AC, and transforms.
  const ac = attrOf(firstAC);
  const transforms = ep.slug ? transformsFor(db, ep.slug) : [];
  let contrastAssisted = false;
  if (ep.goal === 'optimize' && started.transform_kc) {
    const t = transforms.find((x) => x.kc_id === started.transform_kc);
    if (t && approachShownOnItem(db, ep.slug, transformTargetsFrom(db, ep.slug, t.from_approach), closeEventId)) contrastAssisted = true;
  }

  // Provenance (DESIGN §3.5): contaminated > assisted(agent_code) > assisted(unaudited_context) > assisted(reveal) > assisted(contrast)
  // > hinted:k > independent.
  let provenance;
  let assisted_reason = null;
  let hint_level = null;
  const kEff = Math.max(kGranted, kLeak);
  const containment = firstAC ? (firstAC.payload.provenance_snapshot?.containment ?? 0) : 0;
  if (fullLeak || labelInTransfer || foreignNameCold) provenance = 'contaminated';
  else if (firstAC && containment >= P.agent_code_containment) { provenance = 'assisted'; assisted_reason = 'agent_code'; }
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
  const excluded = provenance === 'contaminated' || assisted_reason === 'agent_code' || assisted_reason === 'unaudited_context';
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
  const timedIndep = isCheck ? null : (provenance === 'independent' && firstAC && timed === 1 ? 1 : 0);

  // Transform evidence (KNOWLEDGE §4.2).
  const transform_evidence = [];
  if (firstAC && ac && provenance === 'independent' && w > 0) {
    for (const t of transforms) {
      // Only a confident attribution can be the faster to-approach; a weak match may still be the
      // slower from-approach of an earlier TLE (KNOWLEDGE §4.1, weak rule).
      if (ac.rule !== 'single' || ac.approach_id !== t.to_approach) continue;
      const shown = approachShownOnItem(db, ep.slug, transformTargetsFrom(db, ep.slug, t.from_approach), closeEventId);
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
  if (!isCheck) {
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
        if (ep.mode === 'retrieval' || ep.mode === 'transfer' || levelAtLeastLearned(db, n)) lapse.add(n);
      }
    }
  }

  const is_lapse = lapse.size > 0 ? 1 : 0;
  return {
    reason, outcome, provenance, assisted_reason, hint_level, k_eff: kEff, x, w, timed, timed_indep_ac: timedIndep,
    failed_submits: failedBeforeAC, active_s: Math.round(active / 1000), ac_active_s: acActive === null ? null : Math.round(acActive / 1000),
    approach_id: ac ? ac.approach_id : null, credited_nodes: ac ? ac.credited_nodes : [], credited_skill: ac ? ac.credited_skill : null,
    transform_evidence, is_lapse,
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
  if (NO_EVIDENCE_REASONS.has(out.reason)) return null;
  const first = !prev;
  const grow = (m) => (first ? P.card_first_days : Math.min(P.card_cap_days, prev.interval_days * m));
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
  if (out.outcome === 'solved_unconsolidated') interval = Math.min(interval, P.card_unconsolidated_days);
  return { interval_days: interval, last_outcome: last, lapse: out.is_lapse === 1 || last === 'lapse' || last === 'reveal' };
}

/** Elo-scale logistic success probability (shadow-mode ability). */
export function successProb(theta, b, bSd = 0) {
  const q = Math.LN10 / 400;
  const g = 1 / Math.sqrt(1 + (3 * q * q * bSd * bSd) / (Math.PI * Math.PI));
  return 1 / (1 + Math.pow(10, (-g * (theta - b)) / 400));
}

export const daysBetween = (a, b) => (b - a) / DAY_MS;
