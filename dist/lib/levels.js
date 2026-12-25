// Ladder levels from evidence (INV-12, DESIGN §3.5, KNOWLEDGE §4.4). One function serves the 25
// skills and the laddered nodes (technique, ds, transform), so the same words mean the same evidence.
// Pure: the caller passes the node's evidence rows joined with their episodes, in log order.
import { DAY_MS, dayOf } from './util.js';

export const LEVELS = ['unseen', 'acquiring', 'learned', 'retained', 'transferable'];
export const rank = (l) => LEVELS.indexOf(l);

/**
 * The version of an `episode_closed` event (payload_v). 1: solved probes counted only when "retained" came first, and a
 * probe failed at "retained" did not take back the ones solved before it.
 */
export const CLOSE_V = 2;

/** An eligible success: independent judged AC with weight, attested. */
function eligible(ep) {
  return ep.provenance === 'independent' && ep.evidence_w > 0 && ep.attested_all === 1 &&
    (ep.outcome === 'solved' || ep.outcome === 'solved_unconsolidated');
}

/**
 * "transferable" asks for two kinds of evidence, in whatever order they come: a solve after a pause ("retained") and
 * solved probes, that is, problems kept back for this. Each kind ends with a lapse of its own type: a failed re-test
 * ends "retained", a failed probe takes the solved probes before it. No solve counts as both. A solved probe counts from
 * "learned" on, also while the node is fragile; the level itself rises only when it is not.
 * @param {Array<{kinds: Set<string>, ep: object}>} history  episodes bearing on the node, in log order;
 *   ep carries the episodes row plus item columns (b_rating, pool, item_reviewed, title_leaks_pattern, content_leaks_pattern)
 *   and close_v, the version of the event that closed it (CLOSE_V)
 * @param {object} params
 * @returns {{level, fragile3, n_success, n_fail, consecutive_lapses, learned_at_ms, retained_at_ms, transferable_at_ms,
 *            last_confirmed_ms, first_touched_ms, last_evidence_ms, level_evidence}}
 */
export function computeLevel(history, params) {
  const st = {
    level: 'unseen', fragile3: false, n_success: 0, n_fail: 0, consecutive_lapses: 0,
    learned_at_ms: null, retained_at_ms: null, transferable_at_ms: null, last_confirmed_ms: null,
    first_touched_ms: null, last_evidence_ms: null,
    level_evidence: { learned: [], retained: [], transferable: [] },
  };
  let succ = [];            // eligible successes since the last reset of `learned`
  let paused = [];          // solves after a pause since "retained" was reached: any of them carries it
  let probes = [];          // solved probes since "learned" and since the last failed probe
  const early = { probes: [], met: false }; // closes before CLOSE_V 2, by their own rule: no old record loses the level
  let clear = { n: 0, retest: false };
  let lastTouchMs = null;

  for (const { kinds, ep } of history) {
    const gapDays = lastTouchMs === null ? null : (ep.started_ms - lastTouchMs) / DAY_MS;
    if (st.first_touched_ms === null) st.first_touched_ms = ep.closed_ms;
    st.last_evidence_ms = ep.closed_ms;
    if (st.level === 'unseen') st.level = 'acquiring';

    if (kinds.has('lapse')) {
      st.n_fail++;
      st.consecutive_lapses++;
      if (rank(st.level) >= rank('learned')) { st.fragile3 = true; clear = { n: 0, retest: false }; }
      if (ep.mode === 'retrieval' && rank(st.level) >= rank('retained')) {
        st.level = 'learned'; st.level_evidence.retained = []; st.level_evidence.transferable = [];
        paused = []; early.probes = []; early.met = false;
      }
      if (ep.mode === 'transfer') {
        probes = [];
        if (st.level === 'transferable') { st.level = 'retained'; st.level_evidence.transferable = []; }
        if (early.met) { early.probes = []; early.met = false; }
      }
      if (st.consecutive_lapses >= 2 && rank(st.level) >= rank('learned')) {
        st.level = 'acquiring'; succ = []; paused = []; probes = []; early.probes = []; early.met = false;
        st.level_evidence = { learned: [], retained: [], transferable: [] };
      }
    } else if ((kinds.has('success') || kinds.has('optimize')) && eligible(ep)) {
      st.consecutive_lapses = 0;
      st.n_success++;
      if (st.fragile3 && ep.timed) {
        clear.n++;
        if (ep.mode === 'retrieval' || ep.mode === 'transfer') clear.retest = true;
        if (clear.n >= 2 && clear.retest) st.fragile3 = false;
      }
      succ.push(ep);
      const probe = rank(st.level) >= rank('learned') && transferGate(ep, params);
      if (probe) probes.push(ep);
      if (!st.fragile3) {
        if (rank(st.level) < rank('learned')) {
          if (learnedGate(succ, params)) {
            st.level = 'learned'; st.learned_at_ms = ep.closed_ms; st.last_confirmed_ms = ep.closed_ms;
            st.level_evidence.learned = succ.map((e) => e.episode_id);
          }
        } else {
          if (probe && rank(st.level) >= rank('retained')) {
            st.last_confirmed_ms = ep.closed_ms;
            if (ep.close_v < CLOSE_V) { early.probes.push(ep); early.met ||= enoughProbes(early.probes, params); }
          }
          if (retainedGate(ep, gapDays, params)) {
            paused.push(ep);
            if (st.level === 'learned') {
              st.level = 'retained'; st.retained_at_ms = ep.closed_ms; st.last_confirmed_ms = ep.closed_ms;
              st.level_evidence.retained = [ep.episode_id];
            }
          }
          if (st.level === 'retained') {
            const others = (p) => probes.filter((e) => e !== p);
            const carrier = paused.find((p) => enoughProbes(others(p), params));
            if (carrier || early.met) {
              st.level = 'transferable'; st.transferable_at_ms = ep.closed_ms; st.last_confirmed_ms = ep.closed_ms;
              if (carrier) st.level_evidence.retained = [carrier.episode_id];
              st.level_evidence.transferable = (carrier ? others(carrier) : early.probes).map((e) => e.episode_id);
            }
          }
        }
      }
    }
    lastTouchMs = ep.closed_ms;
  }
  return st;
}

/** learned: independent AC on >= 2 distinct items, >= 1 sanitized, >= 1 of about Medium difficulty. */
export function learnedGate(succ, params) {
  const slugs = new Set(succ.map((e) => e.slug));
  return slugs.size >= 2 && succ.some((e) => e.sanitized === 1) && succ.some((e) => (e.b_rating ?? 0) >= params.medium_b);
}

/** retained: a timed, sanitized independent AC: a cold re-solve >= 7 d after last seeing the item and
 *  >= 2 d after last practising the node, or a transfer/diagnostic solve >= 7 d after last practice. */
export function retainedGate(ep, gapDays, params) {
  if (ep.timed !== 1 || ep.sanitized !== 1) return false;
  if (ep.mode === 'retrieval') {
    return (ep.item_gap_days ?? 0) >= params.retained_item_gap_days && gapDays !== null && gapDays >= params.retained_skill_gap_days;
  }
  if (ep.mode === 'transfer' || ep.mode === 'diagnostic') {
    return gapDays !== null && gapDays >= params.retained_transfer_skill_gap_days;
  }
  return false;
}

/** Two different problems on two different days (params). */
function enoughProbes(eps, params) {
  return new Set(eps.map((e) => e.slug)).size >= params.transferable_successes &&
    new Set(eps.map((e) => dayOf(e.closed_ms, params.tz_offset_min))).size >= params.transferable_days;
}

/** A success that counts toward transferable (diagnostic episodes never do). */
export function transferGate(ep, params) {
  const reviewedRow = ep.item_reviewed === 1 || ep.simulation === 1;
  return ep.mode === 'transfer' && ep.timed === 1 && ep.sanitized === 1 && ep.labels_shown === 0 && ep.interleaved === 1 &&
    ep.unseen_at_start === 1 && reviewedRow && ep.pool === 'transfer_reserve' && !ep.title_leaks_pattern && !ep.content_leaks_pattern &&
    (ep.eligible_skills ?? 0) >= params.transferable_min_eligible_skills;
}
