// Projections: a deterministic function of the event log, the catalog and the params. Each event is
// applied once, inside the transaction that appended it; `rebuild` replays the whole log and must give
// the same rows (verified by `learnctl verify`). Time comes only from event ts_ms; no network, no LLM.
import { computeClose, nextCard, successProb, reattribute, standingLeaks, leakEvents, carriedOf, lateHistory, solvedBefore } from './evidence.js';
import { episodeEvents } from './events.js';
import { computeLevel, rank } from './levels.js';
import { approachesFor, itemRow } from './catalog.js';
import { DAY_MS, daysAfter, pj, sha256 } from './util.js';
import { tx, attempt, getMeta, setMeta, isBusy, BUSY_TIMEOUT_MS } from './db.js';
import { pluginVersion } from './paths.js';

/** Raise it with every change of what the events mean: the log is then replayed once (rebuildIfOutdated). */
export const PROJECTOR_VERSION = '0.3.1-6';
export const PROJECTION_TABLES = ['settings', 'sessions', 'episodes', 'ability', 'skill_state', 'cards', 'item_exposure',
  'hypotheses', 'kc_state', 'learner_link', 'plan_items', 'node_evidence'];
const CHECK_FORMS_V1 = ['trace', 'classify', 'counterexample'];

const H = Object.create(null);

const SIMULATED = "COALESCE(json_extract(payload, '$.simulation'), 0) <> 0";
const startedAny = (db, where, ...p) => Boolean(db.prepare(`SELECT 1 FROM events WHERE type = 'episode_started' AND ${where} LIMIT 1`).get(...p));

/** The last event that made the record the simulation's or the learner's own (ops.js settleRecord), or null. */
export function lastSwitch(db) {
  const r = db.prepare(`SELECT event_id, json_extract(payload, '$.value') AS v FROM events WHERE type = 'settings_changed' AND json_extract(payload, '$.key') = 'simulation'
                        ORDER BY event_id DESC LIMIT 1`).get();
  return r ? { event_id: r.event_id, simulation: Boolean(r.v) } : null;
}

/**
 * Is this record the simulation's? Only there do simulated problems count: their judge accepts everything. The last start
 * in the home said so. A log from before starts said it is the simulation's when it holds simulated problems and no real one.
 */
export const isSimulationRecord = (db) => lastSwitch(db)?.simulation ?? (startedAny(db, SIMULATED) && !startedAny(db, `NOT (${SIMULATED})`));

/** The newest event of a type since then: what the learner was shown or said before belongs to the other record. */
export const lastInRecord = (db, type) => db.prepare('SELECT * FROM events WHERE type = ? AND event_id > ? ORDER BY event_id DESC LIMIT 1').get(type, lastSwitch(db)?.event_id ?? 0);

/** How many simulated problems the log holds, counted or not. */
export const simulatedProblems = (db) => db.prepare(`SELECT COUNT(*) AS n FROM events WHERE type = 'episode_started' AND ${SIMULATED}`).get().n;

/** Does this event count? A simulated problem outside a simulation's record leaves no row, and nothing about it counts. */
function counts(db, ev, ctx) {
  const inRecord = () => ctx.countSimulation ?? isSimulationRecord(db);
  if (ev.type === 'episode_started' || ev.payload?.unopened) return !ev.payload?.simulation || inRecord();
  if (ev.episode_id) return Boolean(db.prepare('SELECT 1 FROM episodes WHERE episode_id = ?').get(ev.episode_id));
  if (ev.type === 'hypothesis_noted') return !startedAny(db, `session_id = ? AND ${SIMULATED}`, ev.session_id) || inRecord();
  return true;
}

/** Apply one stored event (payload parsed) to the projections. `live`: it was stored just now, this is no replay. */
export function project(db, ev, ctx, { live = false } = {}) {
  const h = H[ev.type];
  if (h && counts(db, ev, ctx)) h(db, ev, ev.payload || {}, ctx, live);
  if (ev.episode_id && String(ev.source).startsWith('tutor/') && !ev.attested && ev.type !== 'guard_denied' && ev.type !== 'episode_closed') {
    db.prepare('UPDATE episodes SET attested_all = 0 WHERE episode_id = ?').run(ev.episode_id);
  }
  db.prepare(`INSERT INTO projection_state (id, last_event_id, projector_version, params_hash, catalog_version)
              VALUES (1, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET last_event_id = excluded.last_event_id,
                projector_version = CASE projector_version WHEN excluded.projector_version THEN projector_version ELSE 'mixed' END,
                params_hash = excluded.params_hash, catalog_version = excluded.catalog_version`)
    .run(ev.event_id, PROJECTOR_VERSION, ctx.paramsHash || '', ev.catalog_version || '');
}

// ------------------------------------------------------------------ sessions, settings, plans

H.session_started = (db, ev, p) => {
  db.prepare('INSERT INTO sessions (session_id, agent, started_ms) VALUES (?, ?, ?) ON CONFLICT(session_id) DO NOTHING')
    .run(ev.session_id, p.agent || 'claude-code', ev.ts_ms);
};

H.session_ended = (db, ev, p) => {
  db.prepare('UPDATE sessions SET ended_ms = ?, end_reason = ? WHERE session_id = ?').run(ev.ts_ms, p.reason || null, ev.session_id);
};

H.settings_changed = (db, ev, p) => {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(p.key, JSON.stringify(p.value ?? null));
};

H.plan_issued = (db, ev, p) => {
  db.prepare('UPDATE plan_items SET superseded = 1 WHERE session_id IS ? AND started_episode_id IS NULL').run(ev.session_id);
  const ins = db.prepare(`INSERT OR REPLACE INTO plan_items (planned_item_id, session_id, issued_event_id, position, kind, mode, format, goal,
                            slug, template_id, seed, reason, node, transform_kc, started_episode_id, superseded) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0)`);
  (p.items || []).forEach((it, i) => ins.run(it.planned_item_id, ev.session_id, ev.event_id, i, it.kind, it.mode, it.format, it.goal || 'solve',
    it.slug ?? null, it.template_id ?? null, it.seed ?? null, it.reason || '', it.node ?? null, it.transform_kc ?? null));
};

// ------------------------------------------------------------------ episodes

H.episode_started = (db, ev, p, ctx) => {
  db.prepare(`INSERT INTO episodes (episode_id, session_id, slug, primary_skill, mode, format, sanitized, labels_shown, interleaved, unseen_at_start,
                item_gap_days, skill_gap_days, phase, e0, started_ms, time_box_s, template_id, check_seed, planned_item_id, lang, goal,
                phase_event_id, pred_p, pred_model, eligible_skills, simulation, launch_mode)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PRESENTED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(ev.episode_id, ev.session_id || '', p.slug ?? null, p.primary_skill ?? null, p.mode, p.format, p.sanitized ? 1 : 0, p.labels_shown ? 1 : 0,
      p.interleaved ? 1 : 0, p.unseen_at_start || lateHistory(db, ev, ctx.params).first ? 1 : 0, p.item_gap_days ?? null, p.skill_gap_days ?? null, p.opening_help === 'withheld' ? 0 : p.e0 || 0, ev.ts_ms, p.time_box_s,
      p.template_id ?? null, p.seed ?? null, p.planned_item_id ?? null, p.lang ?? null, p.goal || 'solve', ev.event_id,
      p.pred?.p ?? null, p.pred?.model_version ?? null, p.eligible_skills ?? 0, p.simulation ? 1 : 0, p.launch_mode === 'in_session' ? 'in_session' : 'isolated');
  // A resumed problem continues from the help its set-aside attempt had.
  const level = carriedOf(db, p)?.hint_level;
  if (level) db.prepare('UPDATE episodes SET max_hint_rung = ? WHERE episode_id = ?').run(level, ev.episode_id);
  if (p.planned_item_id) db.prepare('UPDATE plan_items SET started_episode_id = ? WHERE planned_item_id = ?').run(ev.episode_id, p.planned_item_id);
  if (p.slug) exposure(db, p.slug, 'episode', ev.ts_ms, 1);
};

H.commitment = (db, ev, p) => {
  // The opening help waits until the learner asks for it (or was held back): until then it does not count.
  if (p.opening_help === 'withheld') db.prepare('UPDATE episodes SET e0 = 0 WHERE episode_id = ?').run(ev.episode_id);
  db.prepare(`UPDATE episodes SET confidence_p = ?, phase = 'ATTEMPTING', phase_event_id = ? WHERE episode_id = ? AND phase = 'PRESENTED'`)
    .run(p.verbatim ? p.confidence ?? null : null, ev.event_id, ev.episode_id);
};

H.hint_given = (db, ev, p) => {
  if (p.source === 'entry_scaffold') {
    db.prepare(`UPDATE episodes SET e0 = COALESCE((SELECT json_extract(payload, '$.e0') FROM events INDEXED BY ix_events_episode WHERE episode_id = ? AND type = 'episode_started'), e0)
                WHERE episode_id = ?`).run(ev.episode_id, ev.episode_id);
  }
  db.prepare('UPDATE episodes SET max_hint_rung = MAX(max_hint_rung, ?) WHERE episode_id = ?').run(p.rung ?? 0, ev.episode_id);
  for (const s of p.worked_example_slugs || []) exposure(db, s, 'worked_example', ev.ts_ms, 0);
};

H.run_result = (db, ev, p) => {
  db.prepare('UPDATE episodes SET runs = runs + 1, custom_runs = custom_runs + ? WHERE episode_id = ?').run(p.custom_input ? 1 : 0, ev.episode_id);
};

H.submission = (db, ev, p) => {
  if (!p.verdict || p.verdict === 'PENDING') return;
  const ep = db.prepare('SELECT * FROM episodes WHERE episode_id = ?').get(ev.episode_id);
  if (!ep || ep.first_ac_ms !== null) return;
  if (p.verdict === 'AC') {
    const c = p.provenance_snapshot?.containment ?? 0;
    db.prepare(`UPDATE episodes SET first_ac_ms = ?, ac_hint_rung = MAX(max_hint_rung, e0), tutor_code_containment = ?, ac_by_agent_code = ?,
                  phase = 'CONSOLIDATING', phase_event_id = ? WHERE episode_id = ?`)
      .run(ev.ts_ms, c, c >= 0.5 ? 1 : 0, ev.event_id, ev.episode_id);
  } else {
    db.prepare(`UPDATE episodes SET failed_submits = failed_submits + 1, phase = 'FAILURE_ANALYSIS', phase_event_id = ? WHERE episode_id = ?`)
      .run(ev.event_id, ev.episode_id);
  }
};

H.explanation = (db, ev, p) => {
  if (p.kind === 'failure_prediction') {
    db.prepare(`UPDATE episodes SET phase = 'ATTEMPTING', phase_event_id = ? WHERE episode_id = ? AND phase = 'FAILURE_ANALYSIS'`).run(ev.event_id, ev.episode_id);
  }
};

H.reveal = (db, ev, p) => {
  if (p.after_ac) { exposure(db, ev.item_slug, 'reveal', ev.ts_ms, 0); return; } // they had already passed: the solve stands
  db.prepare(`UPDATE episodes SET phase = 'REVEALED', revealed_ms = ?, phase_event_id = ? WHERE episode_id = ?`).run(ev.ts_ms, ev.event_id, ev.episode_id);
  if (ev.item_slug) exposure(db, ev.item_slug, 'reveal', ev.ts_ms, 0);
};

H.recall_answer = (db, ev, p) => {
  db.prepare('UPDATE episodes SET recall_correct = ? WHERE episode_id = ?').run(p.correct ? 1 : 0, ev.episode_id);
};

H.check_answer = (db, ev, p, ctx) => {
  if (!p.graded) return;
  db.prepare(`UPDATE episodes SET phase = 'ANSWERED', check_correct = ?, phase_event_id = ? WHERE episode_id = ?`).run(p.correct ? 1 : 0, ev.event_id, ev.episode_id);
  // The model gave the answer away first: a check-key finding, or any full leak (the H6b judge reports a key
  // stated in words as a full leak of kind 'judge'). No badge, no schedule change.
  const leaks = standingLeaks(episodeEvents(db, ev.episode_id, { beforeEventId: ev.event_id }));
  if (leaks.some((l) => l.payload.kind === 'check_key' || l.payload.severity === 'full')) return;
  const P = ctx.params;
  if (p.correct) {
    for (const n of p.badge_nodes || []) {
      const st = kcStateRow(db, n, ev);
      const badges = pj(st.badges, {});
      const b = typeof badges[p.form] === 'object' && badges[p.form] ? badges[p.form] : { n: Number(badges[p.form]) || 0 };
      badges[p.form] = { n: b.n + 1, last_ms: ev.ts_ms };
      db.prepare(`UPDATE kc_state SET badges = ?, first_touched_ms = COALESCE(first_touched_ms, ?), last_evidence_ms = ?, updated_event_id = ? WHERE kc_id = ?`)
        .run(JSON.stringify(badges), ev.ts_ms, ev.ts_ms, ev.event_id, n);
    }
  }
  for (const n of p.schedule_nodes || []) {
    const st = kcStateRow(db, n, ev);
    const interval = p.correct ? Math.min(P.check_cap_days, (st.interval_days || P.check_first_due_days) * P.check_mult_correct) : P.check_wrong_days;
    db.prepare('UPDATE kc_state SET due_ms = ?, interval_days = ?, updated_event_id = ? WHERE kc_id = ?')
      .run(daysAfter(ev.ts_ms, interval), interval, ev.event_id, n);
  }
};

/** The stored leak level, from the findings that stand now: a finding or a judge's answer can change it, a close ends that. */
function storeLeaks(db, ev, evs = episodeEvents(db, ev.episode_id, { beforeEventId: ev.event_id + 1 })) {
  const leaks = standingLeaks(evs).map((l) => l.payload).filter((p) => p.pre_ac);
  db.prepare(`UPDATE episodes SET k_leak = ?, leak_before_ac = ? WHERE episode_id = ? AND phase NOT IN ('CLOSED','ABANDONED')`)
    .run(Math.max(-1, ...leaks.map((p) => p.k_equiv ?? 0)), leaks.some((p) => p.severity === 'full') ? 1 : 0, ev.episode_id);
}

/** They saw the solution of a problem they had solved: it keeps its dates, and only does not come back within the day. */
const notToday = (db, slug, ts, P) => db.prepare('UPDATE cards SET due_ms = MAX(due_ms, ?) WHERE slug = ?').run(daysAfter(ts, P.card_first_days_after_l3_or_reveal), slug);

H.leak_detected = (db, ev, p, ctx) => {
  if (ev.episode_id && p.pre_ac) storeLeaks(db, ev);
  if (!p.unopened) return;
  // The tutor showed the answer while no problem was open. It comes back like one that ended with the solution shown.
  const days = ctx.params.card_first_days_after_l3_or_reveal;
  exposure(db, ev.item_slug, 'reveal', ev.ts_ms, 0);
  if (solvedBefore(db, ev.item_slug)) {
    notToday(db, ev.item_slug, ev.ts_ms, ctx.params);
    return;
  }
  db.prepare(`INSERT INTO cards (slug, scheduler, interval_days, last_review_ms, due_ms, reps, lapses, last_outcome) VALUES (?, 'mult_v1', ?, ?, ?, 0, 0, 'reveal')
              ON CONFLICT(slug) DO UPDATE SET interval_days = excluded.interval_days, last_review_ms = excluded.last_review_ms, due_ms = excluded.due_ms, last_outcome = 'reveal'`)
    .run(ev.item_slug, days, ev.ts_ms, daysAfter(ev.ts_ms, days));
};

H.model_call = (db, ev, p) => { if (ev.episode_id && p.purpose === 'leak_judge' && p.ok && p.refs) storeLeaks(db, ev); };

H.link_recorded = (db, ev, p) => {
  const ins = db.prepare(`INSERT OR IGNORE INTO learner_link (link_id, from_ref, to_ref, text_event_id, status, created_ms) VALUES (?, ?, ?, ?, ?, ?)`);
  for (const l of p.links || []) ins.run(l.link_id, p.from_ref, l.to_ref, ev.event_id, l.status, ev.ts_ms);
  for (const s of p.named_unexposed || []) exposure(db, s, 'named_in_link', ev.ts_ms, 0);
};

H.hypothesis_noted = (db, ev, p) => {
  db.prepare(`INSERT OR IGNORE INTO hypotheses (hyp_id, node_id, kind, statement, probe_slug, created_ms, expires_ms, status, source_event_id)
              VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`)
    .run(p.hyp_id, p.node_id, p.kind, p.statement, p.probe_slug ?? null, ev.ts_ms, Math.round(p.expires_ms), ev.event_id);
};

H.hypothesis_resolved = (db, ev, p, ctx) => {
  db.prepare('UPDATE hypotheses SET status = ?, resolved_event_id = ? WHERE hyp_id = ?').run(p.status, ev.event_id, p.hyp_id);
  const h = db.prepare('SELECT node_id FROM hypotheses WHERE hyp_id = ?').get(p.hyp_id);
  if (h && p.status === 'confirmed') recomputeNode(db, h.node_id, ev, ctx);
};

H.history_imported = (db, ev, p, ctx) => {
  for (const it of p.items || []) {
    const solved = it.status === 'SOLVED';
    const dated = it.last_submitted_s ? Math.round(it.last_submitted_s * 1000) : null;
    const known = db.prepare('SELECT * FROM item_exposure WHERE slug = ?').get(it.slug);
    // Without a date the time of the import stands in on a new row, until a date or another contact comes. It is no contact itself.
    if (dated !== null && known && undatedHistory(known)) db.prepare('UPDATE item_exposure SET first_seen_ms = ?, last_seen_ms = ? WHERE slug = ?').run(dated, dated, it.slug);
    exposure(db, it.slug, solved ? 'history_solved' : 'history_attempted', dated ?? known?.last_seen_ms ?? ev.ts_ms, 0,
      { history_status: solved ? 'SOLVED' : 'ATTEMPTED', history_last_ms: dated });
  }
  if (p.complete) for (const s of unsettledStarts(db, ev.event_id)) if (lateHistory(db, s, ctx.params).first) db.prepare('UPDATE episodes SET unseen_at_start = 1 WHERE episode_id = ?').run(s.episode_id);
};

/** The problems opened while LeetCode's list was not read, and not settled by a list that was read to its end since. */
export const unsettledStarts = (db, before = Number.MAX_SAFE_INTEGER) => db.prepare(`SELECT s.event_id, s.ts_ms, s.episode_id, s.payload, e.closed_ms FROM events s JOIN episodes e USING (episode_id)
    WHERE s.type = 'episode_started' AND json_extract(s.payload, '$.history_unread') = 1 AND s.event_id < ?
      AND s.event_id > COALESCE((SELECT MAX(event_id) FROM events WHERE type = 'history_imported' AND json_extract(payload, '$.complete') = 1 AND event_id < ?), 0)`)
  .all(before, before).map((r) => ({ ...r, payload: JSON.parse(r.payload) }));

/**
 * LeetCode's list has come, late: does it change what a problem that is closed already counts for? Then the log is replayed,
 * in the transaction that stored the list. A problem still open needs nothing: its close asks the list (lateHistory).
 * @param {object} ev the stored history_imported event
 */
export function settleStarts(db, ctx, ev) {
  const slugs = new Set((ev.payload.items || []).map((it) => it.slug));
  const changed = unsettledStarts(db, ev.event_id).filter((s) => s.closed_ms !== null).some((s) => {
    const late = lateHistory(db, s, ctx.params);
    return late.first || (late.recent && slugs.has(s.payload.slug));
  });
  return changed ? rebuildOrKeep(db, ctx) : null;
}

H.approach_attributed = (db, ev, p) => {
  // A node is lit once code attributed a submission to an approach in which it is core (KNOWLEDGE §5.1).
  const a = reattribute(db, p);
  const lit = new Set(a.credited_nodes);
  if (a.rule === 'single') {
    const ap = approachesFor(db, p.slug, { simulation: Boolean(p.simulation) }).find((x) => x.approach_id === a.approach_id);
    for (const n of ap ? ap.core_all : []) lit.add(n);
  }
  for (const n of lit) {
    kcStateRow(db, n, ev);
    db.prepare('UPDATE kc_state SET first_touched_ms = COALESCE(first_touched_ms, ?), last_evidence_ms = ?, updated_event_id = ? WHERE kc_id = ?')
      .run(ev.ts_ms, ev.ts_ms, ev.event_id, n);
  }
};

H.episode_closed = (db, ev, p, ctx, live) => {
  let ep = db.prepare('SELECT * FROM episodes WHERE episode_id = ?').get(ev.episode_id);
  if (!ep || ep.phase === 'CLOSED' || ep.phase === 'ABANDONED') return;
  if ((p.by || 'tool') === 'tool' && !ev.attested) {
    db.prepare('UPDATE episodes SET attested_all = 0 WHERE episode_id = ?').run(ep.episode_id);
    ep = { ...ep, attested_all: 0 };
  }
  const leakEvs = leakEvents(db, ep.episode_id, ev.event_id);
  if (leakEvs.some((e) => e.payload.late)) storeLeaks(db, ev, leakEvs);
  const out = computeClose(db, ep, p, ev.event_id, ev.ts_ms, ctx);
  const P = ctx.params;
  const prevCard = ep.slug ? db.prepare('SELECT * FROM cards WHERE slug = ?').get(ep.slug) : null;
  const card = ep.slug ? nextCard(prevCard, out, ep, P) : null;

  db.prepare(`UPDATE episodes SET phase = ?, closed_ms = ?, close_reason = ?, outcome = ?, provenance = ?, hint_level = ?, assisted_reason = ?,
                outcome_x = ?, evidence_w = ?, timed = ?, timed_indep_ac = ?, approach_id = ?, credited_nodes = ?, credited_skill = ?,
                is_lapse = ?, active_s = ?, ac_active_s = ?, next_interval_days = ?
              WHERE episode_id = ?`)
    .run(out.outcome === 'abandoned' ? 'ABANDONED' : 'CLOSED', ev.ts_ms, out.reason, out.outcome, out.provenance, out.hint_level,
      out.assisted_reason, out.x, out.w, out.timed, out.timed_indep_ac, out.approach_id, JSON.stringify(out.credited_nodes),
      out.credited_skill, out.is_lapse, out.active_s, out.ac_active_s, card ? card.interval_days : null, ep.episode_id);

  const record = () => recordClose(db, ev, ctx, { ep, out, prevCard, card });
  if (live) closeAnyway(db, ev, ctx, { ep, card }, record);
  else record();
};

/** The cards, levels and checks of a closed problem. */
function recordClose(db, ev, ctx, { ep, out, prevCard, card }) {
  const P = ctx.params;
  const ins = db.prepare('INSERT OR IGNORE INTO node_evidence (kc_id, episode_id, kind, closed_ms, event_id) VALUES (?, ?, ?, ?, ?)');
  const affected = new Set();
  for (const [kind, nodes] of Object.entries(out.node_evidence)) {
    for (const n of nodes) {
      if (!nodeExists(db, n)) continue;
      ins.run(n, ep.episode_id, kind, ev.ts_ms, ev.event_id);
      affected.add(n);
    }
  }
  for (const n of [...affected].sort()) recomputeNode(db, n, ev, ctx);

  if (card) {
    const lapses = (prevCard?.lapses || 0) + (card.lapse ? 1 : 0);
    db.prepare(`INSERT INTO cards (slug, scheduler, interval_days, last_review_ms, due_ms, reps, lapses, last_outcome)
                VALUES (?, 'mult_v1', ?, ?, ?, ?, ?, ?)
                ON CONFLICT(slug) DO UPDATE SET interval_days = excluded.interval_days, last_review_ms = excluded.last_review_ms,
                  due_ms = excluded.due_ms, reps = excluded.reps, lapses = excluded.lapses, last_outcome = excluded.last_outcome`)
      .run(ep.slug, card.interval_days, ev.ts_ms, daysAfter(ev.ts_ms, card.interval_days), (prevCard?.reps || 0) + 1, lapses, card.last_outcome);
  } else if (out.visit && out.outcome === 'revealed') notToday(db, ep.slug, ev.ts_ms, P);
  updateAbility(db, ep, out, ev, P);
  if (out.first_ac_ms !== null) scheduleFirstChecks(db, out.credited_nodes, ev, ctx, Boolean(ep.simulation));
}

/**
 * A problem that cannot be closed stops every later call, which closes it first (tools.js clockTick). So when `record`
 * fails, the close stays with what happened in the problem, and cards and levels stay as they were, except that the
 * problem comes back tomorrow, never later than it should. The records then count as built by another version, and the
 * reason is stored as for a replay that failed: the learner is told, doctor fails, and the next version replays the log.
 * A replay does not do this: it keeps the records it cannot build again, which may be right.
 */
function closeAnyway(db, ev, ctx, { ep, card }, record) {
  attempt(db, record, (e) => {
    // SQLite's own errors, other than of a statement or a constraint, are the disk's or the memory's: the call fails, and the next one tries again.
    if (e.errcode && ![1, 19, 20].includes(e.errcode & 0xff)) throw e;
    if (card) {
      db.prepare(`INSERT INTO cards (slug, scheduler, interval_days, last_review_ms, due_ms, reps, lapses, last_outcome)
                  VALUES (?, 'mult_v1', 1, ?, ?, 1, 0, 'lapse')
                  ON CONFLICT(slug) DO UPDATE SET interval_days = 1, last_review_ms = excluded.last_review_ms, due_ms = excluded.due_ms`)
        .run(ep.slug, ev.ts_ms, daysAfter(ev.ts_ms, 1));
    }
    db.exec("UPDATE projection_state SET projector_version = 'mixed'");
    storeFailure(db, ctx, `event ${ev.event_id} (${ev.type}): ${reasonOf(e)}`, { close: true });
  });
}

// ------------------------------------------------------------------ helpers

function nodeExists(db, id) {
  if (id.startsWith('skill.')) return Boolean(db.prepare('SELECT 1 FROM skills WHERE skill_id = ?').get(id.slice(6)));
  return Boolean(db.prepare('SELECT 1 FROM kc WHERE kc_id = ?').get(id));
}

function kcStateRow(db, id, ev) {
  db.prepare(`INSERT INTO kc_state (kc_id, level, updated_event_id) VALUES (?, 'unseen', ?) ON CONFLICT(kc_id) DO NOTHING`).run(id, ev.event_id);
  return db.prepare('SELECT * FROM kc_state WHERE kc_id = ?').get(id);
}

function exposure(db, slug, via, ts, addEpisodes, extra = {}) {
  const r = db.prepare('SELECT * FROM item_exposure WHERE slug = ?').get(slug);
  if (!r) {
    db.prepare(`INSERT INTO item_exposure (slug, first_seen_ms, last_seen_ms, seen_via, n_episodes, history_status, history_last_ms) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(slug, ts, ts, JSON.stringify([via]), addEpisodes, extra.history_status ?? null, extra.history_last_ms ?? null);
    return;
  }
  const seen = new Set(pj(r.seen_via, []));
  seen.add(via);
  db.prepare(`UPDATE item_exposure SET first_seen_ms = MIN(first_seen_ms, ?), last_seen_ms = MAX(last_seen_ms, ?), seen_via = ?, n_episodes = n_episodes + ?,
                history_status = COALESCE(?, history_status), history_last_ms = COALESCE(?, history_last_ms) WHERE slug = ?`)
    .run(ts, ts, JSON.stringify([...seen].sort()), addEpisodes, extra.history_status ?? null, extra.history_last_ms ?? null, slug);
}

/** Is this problem on record only from a LeetCode history that gave no date? Then nobody knows when the learner last saw it. */
export const undatedHistory = (r) => r.history_status !== null && r.history_last_ms === null && pj(r.seen_via, []).every((v) => v.startsWith('history_'));

/** What computeLevel reads of an episode. A node's whole evidence is read at each of its closes, so not the full rows. */
const LEVEL_COLUMNS = ['episode_id', 'slug', 'mode', 'started_ms', 'closed_ms', 'outcome', 'provenance', 'evidence_w', 'attested_all', 'timed', 'sanitized',
  'labels_shown', 'interleaved', 'unseen_at_start', 'eligible_skills', 'item_gap_days', 'simulation'].map((c) => `e.${c}`).join(', ');

/** Recompute one node's level ('skill.<id>' or a laddered kc) from its evidence rows. */
export function recomputeNode(db, nodeId, ev, ctx) {
  const P = ctx.params;
  const rows = db.prepare(`SELECT ne.kind AS ne_kind, ${LEVEL_COLUMNS}, (SELECT v.payload_v FROM events v WHERE v.event_id = ne.event_id) AS close_v, i.b_rating, i.pool, i.reviewed AS item_reviewed, i.title_leaks_pattern, i.content_leaks_pattern
                           FROM node_evidence ne JOIN episodes e ON e.episode_id = ne.episode_id LEFT JOIN items i ON i.slug = e.slug
                           WHERE ne.kc_id = ? ORDER BY ne.event_id`).all(nodeId);
  const history = [];
  const byEp = new Map();
  for (const r of rows) {
    if (!byEp.has(r.episode_id)) { const h = { kinds: new Set(), ep: r }; byEp.set(r.episode_id, h); history.push(h); }
    byEp.get(r.episode_id).kinds.add(r.ne_kind);
  }
  const st = computeLevel(history, P);
  const isSkill = nodeId.startsWith('skill.');
  const prev = db.prepare('SELECT level FROM v_node_level WHERE kc_id = ?').get(nodeId);
  const prevLevel = prev ? prev.level : 'unseen';
  const reasons = [];
  if (st.fragile3) reasons.push('F3_lapse_after_learned');
  if (f4Active(db, nodeId, P)) reasons.push('F4_fluency_unverified');
  if (isSkill) {
    const f1 = f1Gap(db, nodeId.slice(6), P);
    if (f1.active) reasons.push('F1_overconfidence');
    const fragile = reasons.length > 0;
    let level = st.level;
    if ((reasons.includes('F1_overconfidence') || reasons.includes('F4_fluency_unverified')) && rank(level) > rank(prevLevel)) level = prevLevel;
    const nextProbe = nextTransferProbe(db, nodeId.slice(6), st, P);
    db.prepare(`INSERT INTO skill_state (skill_id, level, learned_at_ms, retained_at_ms, transferable_at_ms, last_confirmed_ms, fragile, fragile_reasons,
                  level_evidence, n_indep_ac, n_lapses, consecutive_lapses, calib_gap, next_transfer_probe_ms, updated_event_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(skill_id) DO UPDATE SET level = excluded.level, learned_at_ms = excluded.learned_at_ms, retained_at_ms = excluded.retained_at_ms,
                  transferable_at_ms = excluded.transferable_at_ms, last_confirmed_ms = excluded.last_confirmed_ms, fragile = excluded.fragile,
                  fragile_reasons = excluded.fragile_reasons, level_evidence = excluded.level_evidence, n_indep_ac = excluded.n_indep_ac,
                  n_lapses = excluded.n_lapses, consecutive_lapses = excluded.consecutive_lapses, calib_gap = excluded.calib_gap,
                  next_transfer_probe_ms = excluded.next_transfer_probe_ms, updated_event_id = excluded.updated_event_id`)
      .run(nodeId.slice(6), level, st.learned_at_ms, st.retained_at_ms, st.transferable_at_ms, st.last_confirmed_ms, fragile ? 1 : 0,
        JSON.stringify(reasons), JSON.stringify(st.level_evidence), st.n_success, st.n_fail, st.consecutive_lapses, f1.gap, nextProbe, ev.event_id);
  } else {
    let level = st.level;
    if (reasons.includes('F4_fluency_unverified') && rank(level) > rank(prevLevel)) level = prevLevel;
    kcStateRow(db, nodeId, ev);
    db.prepare(`UPDATE kc_state SET level = ?, fragile = ?, first_touched_ms = COALESCE(first_touched_ms, ?), last_evidence_ms = ?,
                  n_success = ?, n_fail = ?, level_evidence = ?, updated_event_id = ? WHERE kc_id = ?`)
      .run(level, reasons.length ? 1 : 0, st.first_touched_ms, st.last_evidence_ms, st.n_success, st.n_fail, JSON.stringify(st.level_evidence),
        ev.event_id, nodeId);
  }
}

/** F1: stated confidence exceeds timed independent success over the last committed episodes. */
function f1Gap(db, skillId, P) {
  const rows = db.prepare(`SELECT confidence_p, timed_indep_ac FROM episodes
                           WHERE primary_skill = ? AND format = 'solve' AND closed_ms IS NOT NULL AND confidence_p IS NOT NULL AND timed_indep_ac IS NOT NULL AND e0 = 0
                           ORDER BY closed_ms DESC LIMIT ?`).all(skillId, P.f1_window);
  if (rows.length < 3) return { gap: null, active: false };
  const gap = rows.reduce((s, r) => s + r.confidence_p, 0) / rows.length - rows.reduce((s, r) => s + r.timed_indep_ac, 0) / rows.length;
  const prev = db.prepare('SELECT fragile_reasons FROM skill_state WHERE skill_id = ?').get(skillId);
  const was = prev ? pj(prev.fragile_reasons, []).includes('F1_overconfidence') : false;
  return { gap, active: was ? gap >= P.f1_gap_clear : gap >= P.f1_gap_set };
}

/** F4: a confirmed fluency_unverified hypothesis, until two timed independent solves (one a re-test or probe) follow it. */
function f4Active(db, nodeId, P) {
  const h = db.prepare(`SELECT ev.ts_ms FROM hypotheses h JOIN events ev ON ev.event_id = h.resolved_event_id
                        WHERE h.node_id = ? AND h.kind = 'fluency_unverified' AND h.status = 'confirmed' ORDER BY ev.ts_ms DESC LIMIT 1`).get(nodeId);
  if (!h) return false;
  const after = db.prepare(`SELECT e.mode, e.timed FROM node_evidence ne JOIN episodes e ON e.episode_id = ne.episode_id
                            WHERE ne.kc_id = ? AND ne.kind IN ('success','optimize') AND ne.closed_ms > ? AND e.timed = 1 ORDER BY ne.event_id`).all(nodeId, h.ts_ms);
  return !(after.length >= 2 && after.some((r) => r.mode === 'retrieval' || r.mode === 'transfer'));
}

/** Transfer re-probes at 14, 28 and 56 days after reaching transferable (DESIGN §3.5). */
function nextTransferProbe(db, skillId, st, P) {
  if (st.level !== 'transferable' || !st.transferable_at_ms) return null;
  const last = db.prepare(`SELECT MAX(started_ms) AS t FROM episodes WHERE primary_skill = ? AND mode = 'transfer' AND closed_ms IS NOT NULL`).get(skillId)?.t || 0;
  for (const d of P.transfer_reprobe_days) {
    const t = daysAfter(st.transferable_at_ms, d);
    if (t > last) return t;
  }
  return null;
}

/** A node's first check is due 3 days after its first attributed AC, if an active template covers it. */
function scheduleFirstChecks(db, nodes, ev, ctx, simulation) {
  if (!nodes.length) return;
  const covered = new Set();
  for (const t of db.prepare('SELECT form, kc_ids, spec FROM check_template').all()) {
    if (!CHECK_FORMS_V1.includes(t.form)) continue;
    const spec = pj(t.spec, {});
    if (!spec.reviewed && !simulation) continue;
    for (const n of pj(t.kc_ids, [])) covered.add(n);
  }
  for (const n of nodes) {
    if (!covered.has(n)) continue;
    const st = kcStateRow(db, n, ev);
    if (st.due_ms !== null) continue;
    db.prepare('UPDATE kc_state SET due_ms = ?, interval_days = ?, updated_event_id = ? WHERE kc_id = ?')
      .run(daysAfter(ev.ts_ms, ctx.params.check_first_due_days), ctx.params.check_first_due_days, ev.event_id, n);
  }
}

/** Shadow-mode ability (Glicko-style update on the Elo-400 scale). Never read by gates or the planner in v1. */
function updateAbility(db, ep, out, ev, P) {
  if (ep.format !== 'solve' || out.x === null || !(out.w > 0) || !ep.slug) return;
  const item = itemRow(db, ep.slug);
  if (!item) return;
  const skill = out.credited_skill || ep.primary_skill;
  const read = (c, sd, mu) => {
    const r = db.prepare('SELECT * FROM ability WHERE component = ?').get(c);
    const base = r || { component: c, mu, var: sd * sd, n_eff: 0, last_update_ms: ev.ts_ms };
    const dt = Math.max(0, (ev.ts_ms - (base.last_update_ms ?? ev.ts_ms)) / DAY_MS);
    return { ...base, var: base.var + P.ability_drift_sd_per_day ** 2 * dt };
  };
  const g = read('global', P.ability_prior_sd, P.ability_prior_mu);
  const s = skill ? read(skill, P.skill_offset_prior_sd, 0) : null;
  const theta = g.mu + (s ? s.mu : 0);
  const V = g.var + (s ? s.var : 0);
  const q = Math.LN10 / 400;
  const gb = 1 / Math.sqrt(1 + (3 * q * q * item.b_sd * item.b_sd) / (Math.PI * Math.PI));
  const E = successProb(theta, item.b_rating, item.b_sd);
  const info = out.w * q * q * gb * gb * E * (1 - E);
  const Vpost = 1 / (1 / V + info);
  const delta = q * Vpost * gb * out.w * (out.x - E);
  const write = (c, share) => {
    db.prepare(`INSERT INTO ability (component, mu, var, n_eff, last_update_ms) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(component) DO UPDATE SET mu = excluded.mu, var = excluded.var, n_eff = excluded.n_eff, last_update_ms = excluded.last_update_ms`)
      .run(c.component, c.mu + delta * share, Math.max(1, c.var * (Vpost / V)), (c.n_eff || 0) + out.w, ev.ts_ms);
  };
  write(g, g.var / V);
  if (s) write(s, s.var / V);
}

// ------------------------------------------------------------------ rebuild and checksum

/** The `meta` key of the last replay that failed. */
const FAILED = 'rebuild_failed';

/** Drop every projection and replay the log. When an event cannot be replayed nothing changes, and the error names the event. */
export function rebuild(db, ctx) {
  tx(db, () => {
    for (const t of PROJECTION_TABLES) db.exec(`DELETE FROM ${t}`);
    db.exec('DELETE FROM projection_state');
    const rows = db.prepare('SELECT * FROM events ORDER BY event_id').all();
    for (const r of rows) {
      try {
        project(db, { ...r, payload: JSON.parse(r.payload) }, ctx);
      } catch (e) {
        throw new Error(`event ${r.event_id} (${r.type}): ${e.message}`, { cause: e });
      }
    }
    db.prepare('UPDATE projection_state SET rebuilt_at_ms = ?, derived_checksum = ? WHERE id = 1').run(ctx.now(), derivedChecksum(db));
    db.prepare('DELETE FROM meta WHERE key = ?').run(FAILED);
  });
}

/** Store why a replay failed, or with `close` a close. The learner was already told of the same failure? Then it stays told. */
function storeFailure(db, ctx, reason, { close = false } = {}) {
  const version = pluginVersion();
  const last = rebuildFailure(db);
  const again = last?.reason === reason; // a replay stops at the close that failed
  const told = again && last.told && last.version === version;
  setMeta(db, FAILED, JSON.stringify({ version, reason, at_ms: ctx.now(), ...(close || (again && last.close) ? { close: true } : {}), ...(told ? { told } : {}) }));
}

const reasonOf = (e) => String(e.message || e).slice(0, 300);

/**
 * Replay the log inside the caller's transaction, after a change the records must follow (a new catalog). When the log
 * cannot be replayed the records stay as they were and count as built by another version, and the reason is stored as in
 * rebuildIfOutdated, so the caller's own change still goes through.
 * @returns {string|null} why the replay failed
 */
export function rebuildOrKeep(db, ctx) {
  return attempt(db, () => { rebuild(db, ctx); return null; }, (e) => {
    db.exec("UPDATE projection_state SET projector_version = 'mixed'");
    storeFailure(db, ctx, reasonOf(e));
    return reasonOf(e);
  });
}

/** Did another version of the projector build the projections, or apply events to them since ('mixed')? */
export const outdated = (db) => (db.prepare('SELECT projector_version AS v FROM projection_state').get()?.v ?? PROJECTOR_VERSION) !== PROJECTOR_VERSION;

/** The last replay that failed, or the last close whose records did (`close`), until a replay succeeds: {version, reason, at_ms, close, told}, or null. */
export const rebuildFailure = (db) => pj(getMeta(db, FAILED));

/** Learn start, or the tutor for a close, tells the learner of a failure once. */
export const markFailureTold = (db) => setMeta(db, FAILED, JSON.stringify({ ...rebuildFailure(db), told: true }));

/**
 * Replay the log when another version of the projector built the projections, so that old records follow today's rules.
 * It never throws: when the replay fails, the old projections stay, the reason is stored (doctor and learn start show it),
 * and this plugin version does not try again; `learnctl rebuild` always does. While another process writes, perhaps this
 * very replay, it does not wait: the next open looks again.
 * @returns {string|null} why the replay failed just now
 */
export function rebuildIfOutdated(db, ctx) {
  const version = pluginVersion();
  const due = () => outdated(db) && rebuildFailure(db)?.version !== version;
  try {
    if (!due()) return null;
    db.exec('PRAGMA busy_timeout = 0');
    try {
      tx(db, () => { if (due()) rebuild(db, ctx); }); // asked again inside: another process may have done it
    } finally { db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`); }
    return null;
  } catch (e) {
    if (isBusy(e)) return null;
    try { storeFailure(db, ctx, reasonOf(e)); } catch { /* not even this can be written */ }
    return reasonOf(e);
  }
}

/** sha256 over every projection row, in primary-key order. Incremental == replay is the projector's test. */
export function derivedChecksum(db) {
  const parts = [];
  for (const t of PROJECTION_TABLES) {
    const rows = db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all();
    parts.push(t + ':' + JSON.stringify(rows));
  }
  return sha256(parts.join('\n'));
}
