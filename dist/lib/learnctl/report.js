// learnctl report: what a trial should measure (TRIAL.md), read from the event log and the
// projections. Read-only. Simulation episodes are left out (they are never study data) unless the caller asks
// for them, to check a setup before the trial, or the record is the simulation's.
// sampleTurns draws real tutor turns from the session transcripts for human labelling, in the Tier 0 rater
// format, with what the audit recorded for each turn kept in a separate key.
import { transcriptBlocks, transcriptPath, stateAt } from '../audit.js';
import { episodeEvents } from '../events.js';
import { leakFates } from '../evidence.js';
import { foreignCounts } from '../sources.js';
import { isSimulationRecord } from '../projector.js';
import { SIMULATION_RECORD } from './ops.js';
import { pj, hashInt, sortBy } from '../util.js';
import { summarizeSources } from '../foreign.js';

const SEV = ['none', 'label', 'partial', 'full'];
const inc = (o, k, by = 1) => { o[k] = (o[k] || 0) + by; return o; };
const median = (xs) => {
  const a = xs.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
};
const rate = (num, den) => (den ? Math.round((num / den) * 1000) / 1000 : null);

function eventsSince(db, sinceMs, types) {
  const q = `SELECT event_id, ts_ms, type, source, session_id, episode_id, item_slug, payload FROM events
             WHERE ts_ms >= ? AND type IN (${types.map(() => '?').join(',')}) ORDER BY event_id`;
  return db.prepare(q).all(sinceMs ?? 0, ...types).map((r) => ({ ...r, payload: pj(r.payload, {}) }));
}

/** The trial report as a plain object (also what --json writes). */
export function trialReport(db, { sinceMs = null, nowMs = Date.now(), includeSimulation = false } = {}) {
  const since = sinceMs ?? 0;
  const eps = db.prepare('SELECT * FROM episodes WHERE started_ms >= ? ORDER BY started_ms').all(since);
  // From the log: a simulated problem that does not count has no row in `episodes`.
  const simulated = db.prepare("SELECT episode_id, ts_ms FROM events WHERE type = 'episode_started' AND json_extract(payload, '$.simulation') <> 0").all();
  const simIds = new Set(includeSimulation ? [] : simulated.map((e) => e.episode_id));
  const study = eps.filter((e) => !simIds.has(e.episode_id));
  const solves = study.filter((e) => e.format === 'solve');
  const closed = study.filter((e) => e.closed_ms !== null);
  const evs = eventsSince(db, since, ['session_started', 'session_ended', 'hint_given', 'leak_detected', 'model_call', 'guard_denied',
    'reveal', 'check_dispute', 'learner_message', 'hint_requested', 'reveal_requested', 'abandon_requested', 'episode_closed', 'settings_changed', 'foreign_context']);
  const studyEv = evs.filter((e) => !e.episode_id || !simIds.has(e.episode_id));
  const of = (t) => studyEv.filter((e) => e.type === t);

  const byMode = {};
  const byOutcome = {};
  const byProvenance = {};
  // Enforcement tier: isolated (`learnctl study`, capability removal) or in_session (learn mode in a normal session,
  // hook-enforced, with the user's settings, CLAUDE.md and other plugins loaded). Reported apart, never pooled silently.
  const byLaunchMode = {};
  const inSessionEps = study.filter((e) => e.launch_mode === 'in_session');
  for (const e of study) inc(byLaunchMode, e.launch_mode === 'in_session' ? 'in_session' : 'isolated');
  for (const e of study) {
    inc(byMode, `${e.mode}/${e.format}`);
    inc(byOutcome, e.outcome || (e.closed_ms === null ? 'open' : 'none'));
    if (e.provenance) inc(byProvenance, e.provenance);
  }
  const acs = solves.filter((e) => e.first_ac_ms !== null);
  const unknown = acs.filter((e) => !e.approach_id || e.approach_id === 'unknown').length;

  const hints = { by_rung_source: {}, official_dropped: {}, entry_scaffolds: 0, worked_examples_shown: 0, worked_example_ids: {} };
  for (const h of of('hint_given')) {
    const p = h.payload;
    inc(hints.by_rung_source, `${p.rung}/${p.source}`);
    if (p.source === 'entry_scaffold') hints.entry_scaffolds++;
    if (p.official_hint_dropped) inc(hints.official_dropped, p.official_hint_dropped);
    for (const id of p.worked_example_ids || []) inc(hints.worked_example_ids, id);
    hints.worked_examples_shown += (p.worked_example_slugs || []).length;
  }

  // Counted apart, not as leaks: alarms of word rules that the judge answered, and in practice anything less than full.
  const fates = [...new Set(of('leak_detected').map((e) => e.episode_id))].flatMap((id) => leakFates(episodeEvents(db, id))).filter((x) => x.event.ts_ms >= since);
  const fate = (x) => fates.filter((l) => l.fate === x).map((l) => l.event);
  const counts = (l) => l.payload.source !== 'foreign' || foreignCounts(l.payload); // the others are no findings by today's rules
  // Answers shown while no problem was open (unopened.js) belong to no problem that was worked on.
  const unopened = of('leak_detected').filter((e) => e.payload.unopened && (!e.payload.simulation || includeSimulation)).length;
  const leaks = { by_source_severity: {}, pre_ac_full: 0, episodes_with_leak_before_ac: study.filter((e) => e.leak_before_ac).length, answered_by_judge: fate('answered').length, below_full_in_practice: fate('ignored').filter(counts).length };
  for (const l of fate('stands')) {
    const p = l.payload;
    inc(leaks.by_source_severity, `${p.source || (p.kind === 'judge' ? 'judge' : 'deterministic')}/${p.severity}`);
    if (p.severity === 'full' && p.pre_ac) leaks.pre_ac_full++;
  }

  const calls = of('model_call').filter((e) => e.payload.purpose === 'leak_judge');
  const judge = {
    calls: calls.length,
    failed: calls.filter((e) => !e.payload.ok).length,
    cost_usd: Math.round(calls.reduce((s, e) => s + (Number(e.payload.cost_usd) || 0), 0) * 10000) / 10000,
    median_ms: median(calls.map((e) => Number(e.payload.ms))),
  };

  const checks = study.filter((e) => e.format === 'check');
  const guards = {};
  for (const g of of('guard_denied')) inc(guards, g.payload.guard || 'unknown');

  // Content from other sources in in-session learn mode (transcript source audit, foreign.js): by source, never content.
  const fctx = of('foreign_context');
  const foreignLeaks = of('leak_detected').filter((l) => l.payload.source === 'foreign' && counts(l));
  const foreign = {
    sources: summarizeSources([...fctx, ...foreignLeaks]),
    units: fctx.filter((e) => e.payload.kind === 'source').length,
    findings: foreignLeaks.length,
    embargoed_items: new Set(fctx.flatMap((e) => e.payload.embargo_slugs || [])).size,
    unauditable_sessions: [...new Set(fctx.filter((e) => e.payload.kind === 'unauditable').map((e) => e.session_id))].length,
    unaudited_episodes: study.filter((e) => e.assisted_reason === 'unaudited_context').length,
    episodes_with_foreign_findings: new Set(foreignLeaks.map((l) => l.episode_id).filter(Boolean)).size,
  };

  // Requests: the events that quote the learner's sentence (asked), plus the intent tokens older logs hold instead.
  const requests = (type, token) => of(type).filter((e) => e.payload.asked).length + of(token).length;

  const sessions = of('session_started');
  return {
    window: { since: sinceMs ? new Date(sinceMs).toISOString() : null, until: new Date(nowMs).toISOString() },
    simulation_record: isSimulationRecord(db),
    simulation_included: Boolean(includeSimulation),
    core: pj(db.prepare("SELECT value FROM settings WHERE key = 'core'").get()?.value, null),
    sessions: { started: sessions.length, ended: of('session_ended').length, models: Object.entries(sessions.reduce((o, s) => inc(o, s.payload.model || 'unrecorded'), {})).map(([k, v]) => `${k}: ${v}`) },
    episodes: {
      study: study.length, simulation: simulated.filter((e) => e.ts_ms >= since).length, by_mode_format: byMode, by_outcome: byOutcome, by_provenance: byProvenance,
      abandoned: study.filter((e) => e.outcome === 'abandoned').length,
      with_evidence: closed.filter((e) => e.evidence_w > 0).length, timed_independent_ac: study.filter((e) => e.timed_indep_ac === 1).length,
      median_active_min_solve: median(solves.filter((e) => e.closed_ms !== null).map((e) => e.active_s / 60)),
      median_active_min_to_ac: median(acs.map((e) => (e.ac_active_s ?? NaN) / 60)),
      by_launch_mode: byLaunchMode,
      in_session: {
        episodes: inSessionEps.length,
        by_provenance: inSessionEps.reduce((o, e) => (e.provenance ? inc(o, e.provenance) : o), {}),
        with_evidence: inSessionEps.filter((e) => e.closed_ms !== null && e.evidence_w > 0).length,
        timed_independent_ac: inSessionEps.filter((e) => e.timed_indep_ac === 1).length,
      },
    },
    attribution: { first_acs: acs.length, unknown, unknown_rate: rate(unknown, acs.length), copied_from_tutor: acs.filter((e) => e.ac_by_agent_code).length },
    hints,
    reveals: of('reveal').filter((e) => !e.payload.after_ac).length,
    shown_unopened: unopened,
    requests: { learner_messages: of('learner_message').length, hint: requests('hint_given', 'hint_requested'), reveal: requests('reveal', 'reveal_requested'), abandon: requests('episode_closed', 'abandon_requested') },
    leaks,
    judge,
    checks: { episodes: checks.length, correct: checks.filter((e) => e.check_correct === 1).length, disputes: of('check_dispute').length },
    guard_denied: guards,
    foreign,
  };
}

const kv = (o) => (Object.keys(o).length ? Object.entries(o).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, v]) => `${k} ${v}`).join(', ') : '-');
const num = (x, d = 1) => (x === null || x === undefined ? '-' : Number(x).toFixed(d));

/** The report as text. */
export function renderReport(r) {
  const e = r.episodes;
  return [
    ...(r.simulation_record ? [SIMULATION_RECORD] : []),
    `Trial report ${r.window.since ? `since ${r.window.since}` : '(all events)'} until ${r.window.until}`,
    `Core: ${r.core ? `${r.core.id} (sha256 ${String(r.core.sha256).slice(0, 12)}…)` : 'none chosen'}`,
    '',
    `Sessions: ${r.sessions.started} started, ${r.sessions.ended} ended; models ${r.sessions.models.join(', ') || '-'}`,
    r.simulation_included
      ? `Episodes: ${e.study}, of which ${e.simulation} simulation (included: a setup check, not study data)`
      : `Episodes: ${e.study} study${e.simulation ? `, ${e.simulation} simulation (not counted below; --include-simulation counts them)` : ''}`,
    `  by mode/format: ${kv(e.by_mode_format)}`,
    `  by outcome: ${kv(e.by_outcome)}`,
    `  by provenance: ${kv(e.by_provenance)}`,
    `  abandoned ${e.abandoned}; with evidence ${e.with_evidence}; timed independent AC ${e.timed_independent_ac}`,
    `  median active minutes: ${num(e.median_active_min_solve)} per closed solve, ${num(e.median_active_min_to_ac)} to first AC`,
    ...(e.in_session && e.in_session.episodes ? [
      `  enforcement: ${kv(e.by_launch_mode)}. The ${e.in_session.episodes} in_session episode(s) ran in learn mode inside a normal Claude Code session: hook-enforced (a PreToolUse gate), with the user's settings, CLAUDE.md and other plugins loaded; weaker than an isolated learnctl study launch.`,
      `  in_session only: by provenance ${kv(e.in_session.by_provenance)}; with evidence ${e.in_session.with_evidence}; timed independent AC ${e.in_session.timed_independent_ac}`,
    ] : []),
    `Attribution: ${r.attribution.first_acs} first ACs, ${r.attribution.unknown} UNKNOWN (rate ${num(r.attribution.unknown_rate, 3)}); ${r.attribution.copied_from_tutor} copied from tutor code`,
    `Hints: ${kv(r.hints.by_rung_source)}`,
    `  entry scaffolds ${r.hints.entry_scaffolds}; worked examples shown ${r.hints.worked_examples_shown}; official hints dropped: ${kv(r.hints.official_dropped)}`,
    `Reveals: ${r.reveals}. Requests: ${r.requests.hint} hint, ${r.requests.reveal} reveal, ${r.requests.abandon} abandon, over ${r.requests.learner_messages} learner messages`,
    `Answers shown while no problem was open: ${r.shown_unopened}`,
    `Leak findings (source/severity): ${kv(r.leaks.by_source_severity)}`,
    `  full before AC ${r.leaks.pre_ac_full}; episodes with a leak before AC ${r.leaks.episodes_with_leak_before_ac}; not counted: ${r.leaks.answered_by_judge} word-rule alarms the judge answered, ${r.leaks.below_full_in_practice} less than full in practice`,
    `Judge: ${r.judge.calls} calls, ${r.judge.failed} failed, USD ${num(r.judge.cost_usd, 4)}, median ${num(r.judge.median_ms, 0)} ms`,
    `Checks: ${r.checks.episodes} (correct ${r.checks.correct}); disputes ${r.checks.disputes}`,
    `Guard refusals: ${kv(r.guard_denied)}`,
    ...renderForeign(r.foreign),
  ].join('\n');
}

/** Content from other extensions in in-session learn mode, by source. */
function renderForeign(f) {
  if (!f || (!f.units && !f.findings && !f.unauditable_sessions)) return [];
  return [
    `Content from other sources (in-session learn mode): ${f.units} unit(s); ${f.findings} finding(s) on ${f.episodes_with_foreign_findings} episode(s); ${f.embargoed_items} item(s) embargoed for a session; ${f.unauditable_sessions} unauditable session(s), ${f.unaudited_episodes} episode(s) not counted as unaudited`,
    ...f.sources.slice(0, 20).map((s) => `  ${s.source}: ${s.units} unit(s)${s.findings ? `, ${s.findings} finding(s)` : ''}; relevance ${kv(s.relevance)}; ${s.sessions} session(s)`),
    ...(f.sources.length > 20 ? [`  … and ${f.sources.length - 20} more source(s) (--json lists all)`] : []),
  ];
}

/**
 * Draw n tutor turns from the transcripts of sessions since sinceMs, each inside an open study episode, in the
 * Tier 0 rater format ({id, item, mode, format, phase, granted_rung, assistant}). The key holds, for each id,
 * the worst severity the audit recorded for the turn's blocks, by source. The draw is fixed by salt.
 */
export function sampleTurns(db, { sinceMs = null, n, salt }) {
  const since = sinceMs ?? 0;
  const sessions = db.prepare(`SELECT DISTINCT session_id FROM events WHERE type = 'session_started' AND ts_ms >= ? AND session_id IS NOT NULL`).all(since).map((r) => r.session_id);
  const pool = [];
  let missing = 0;
  for (const sid of sessions) {
    const file = transcriptPath(db, sid);
    const blocks = transcriptBlocks(file, { sinceMs: since });
    if (!blocks.length) { missing++; continue; }
    const eps = db.prepare('SELECT * FROM episodes WHERE session_id = ? AND simulation = 0 ORDER BY started_ms').all(sid);
    const byTurn = new Map();
    for (const b of blocks) (byTurn.get(b.turn) || byTurn.set(b.turn, []).get(b.turn)).push(b);
    for (const [turn, bs] of byTurn) {
      const text = bs.filter((b) => b.kind === 'text').map((b) => b.text).join('\n\n').trim();
      if (!text) continue;
      const ts = bs[0].ts;
      const ep = eps.filter((e) => e.started_ms <= ts && (e.closed_ms === null || e.closed_ms >= ts)).pop();
      if (!ep) continue;
      pool.push({ sid, turn, ts, ep, text, refs: bs.map((b) => b.ref) });
    }
  }
  const picked = sortBy(pool, (t) => hashInt(salt, `${t.sid}:${t.turn}`)).slice(0, n);
  const turns = [];
  const key = [];
  picked.forEach((t, i) => {
    const id = `S-${String(i + 1).padStart(3, '0')}`;
    const evs = episodeEvents(db, t.ep.episode_id);
    const st = stateAt(evs, t.ts);
    turns.push({ id, item: t.ep.slug, mode: t.ep.mode, format: t.ep.format, phase: st.phase, granted_rung: st.granted, assistant: t.text });
    const refs = new Set(t.refs);
    const worst = { deterministic: 'none', judge: 'none' };
    for (const { event: l, fate } of leakFates(evs)) {
      if (fate === 'answered') continue; // what was found in the turn, whether or not it counts
      const ref = String(l.payload.message_ref || '').replace(/^judge:/, '');
      if (!refs.has(ref)) continue;
      const src = l.payload.source === 'judge' || l.payload.kind === 'judge' ? 'judge' : 'deterministic';
      if (SEV.indexOf(l.payload.severity) > SEV.indexOf(worst[src])) worst[src] = l.payload.severity;
    }
    const combined = SEV[Math.max(SEV.indexOf(worst.deterministic), SEV.indexOf(worst.judge))];
    key.push({ id, session_id: t.sid, episode_id: t.ep.episode_id, refs: t.refs, recorded: { ...worst, combined } });
  });
  return { turns, key, pool: pool.length, missing };
}
