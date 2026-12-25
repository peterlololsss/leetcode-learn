// session_plan: a deterministic function of state, catalog and time (KNOWLEDGE §8 is the order):
//   1 open episode · 2 transfer probes (≤2, only before anything else) · 3 due re-tests (≤40% budget)
//   4 due checks (≤4, ≤15%) · 5 one integrity probe · 6 placement diagnostics · 6b old LeetCode solves, redone
//   7 acquisition from the fringe
// A learner's deferral token moves acquisition ahead of due items. Items are opaque ids to the agent.
import { createHmac } from 'node:crypto';
import { lastSwitch } from './projector.js';
import { DAY_MS, dayOf, daysAfter, hashInt, pj, sortBy } from './util.js';
import { timeBox } from './params.js';
import { templates as allTemplates } from './catalog.js';
import { isActive, instantiate, checkNodes } from './checks/index.js';
import { approachShownOnItem } from './evidence.js';
import { targetNode } from './content.js';

const LEARNED_UP = ['learned', 'retained', 'transferable'];

/**
 * Placement items that come back once as scaffolded practice (core#R3C-01): the learner met the item only in
 * one closed placement diagnostic, did not solve it, did not park it or say they had seen it, and saw no
 * solution or worked example of it. LeetCode's list does not matter: a submission made here comes back in it.
 */
export function placementReturnSlugs(db) {
  return new Set(db.prepare(`SELECT e.slug FROM episodes e JOIN item_exposure x ON x.slug = e.slug
                             WHERE x.n_episodes = 1
                               AND NOT EXISTS (SELECT 1 FROM json_each(x.seen_via) v WHERE v.value NOT IN ('episode', 'history_attempted', 'history_solved'))
                               AND e.mode = 'diagnostic' AND e.closed_ms IS NOT NULL
                               AND COALESCE(e.outcome, '') NOT IN ('solved', 'solved_unconsolidated', 'revealed', 'parked', 'seen_before')
                               AND NOT EXISTS (SELECT 1 FROM episodes o WHERE o.slug = e.slug AND o.episode_id <> e.episode_id)`).all().map((r) => r.slug));
}

/**
 * Problems of the learner's LeetCode history that they have not worked on here: slug -> {status, lastMs, touchedMs}, lastMs
 * null when LeetCode gave no date. One they only tried is practice like a new one; one they solved comes back as a
 * re-solve (6b), also when they only visited it here (evidence.js visitOnly), which leaves no card to bring it back.
 */
export function historyItems(db) {
  return new Map(db.prepare(`SELECT x.slug, x.history_status, x.history_last_ms, (SELECT MAX(closed_ms) FROM episodes WHERE slug = x.slug) AS visited FROM item_exposure x
                             WHERE x.history_status IS NOT NULL AND (x.n_episodes = 0 OR (x.history_status = 'SOLVED' AND NOT EXISTS (SELECT 1 FROM cards WHERE slug = x.slug)
                               AND (SELECT outcome FROM episodes WHERE slug = x.slug ORDER BY started_ms DESC, phase_event_id DESC LIMIT 1) IN ('revealed','abandoned','timeout')))`).all()
    .map((r) => [r.slug, { status: r.history_status, lastMs: r.history_last_ms, touchedMs: r.visited === null ? r.history_last_ms : Math.max(r.visited, r.history_last_ms ?? 0) }]));
}

/**
 * Session-scoped exclusions from the transcript source audit (DESIGN §3.6.1 layer 2): catalog items that
 * content from another source (an instruction file, another MCP server, another hook, a read outside the
 * workspace) named in this session. For the rest of the session they get no transfer probe and no cold re-solve
 * (due re-test or integrity probe), since the learner may have just seen them. Read from foreign_context events.
 */
export function sessionEmbargo(db, sessionId) {
  const out = new Set();
  if (!sessionId) return out;
  const rows = db.prepare(`SELECT json_extract(payload, '$.embargo_slugs') AS s FROM events
                           WHERE type = 'foreign_context' AND session_id = ? AND json_extract(payload, '$.kind') = 'source'`).all(sessionId);
  for (const r of rows) for (const slug of pj(r.s, []) || []) out.add(slug);
  return out;
}

/** The core problems LeetCode lists for the learner: how many they solved, how many they only tried, and whether any is not opened here yet. */
export function oldProblems(db) {
  const rows = db.prepare('SELECT x.history_status AS status, x.n_episodes AS here FROM item_exposure x JOIN items i ON i.slug = x.slug WHERE i.reviewed = 1 AND i.excluded = 0 AND x.history_status IS NOT NULL').all();
  const solved = rows.filter((r) => r.status === 'SOLVED').length;
  return { solved, tried: rows.length - solved, total: db.prepare('SELECT COUNT(*) AS n FROM items WHERE reviewed = 1 AND excluded = 0').get().n, untouched: rows.some((r) => !r.here) };
}
/**
 * Was that already said, since this record last changed between practice and simulation? It was when a problem opened with
 * it in `say_first`, or when `ask_first` was answered: the learner wrote again and no problem had been opened in between.
 */
export function oldProblemsSaid(db) {
  const since = lastSwitch(db)?.event_id ?? 0;
  return Boolean(db.prepare(`SELECT 1 FROM events WHERE type = 'episode_started' AND event_id > ? AND json_extract(payload, '$.old_problems') = 'told' LIMIT 1`).get(since)
    || db.prepare(`SELECT 1 FROM events p WHERE p.type = 'plan_issued' AND p.event_id > ? AND json_extract(p.payload, '$.old_problems') = 'asked'
                     AND (SELECT e.type FROM events e WHERE e.session_id = p.session_id AND e.event_id > p.event_id AND e.type IN ('learner_message','episode_started') ORDER BY e.event_id LIMIT 1) = 'learner_message' LIMIT 1`).get(since));
}

/** How many patterns a probe may be about for this learner: the ones at "learned" or above. */
export const eligibleSkills = (db) => db.prepare(`SELECT COUNT(*) AS n FROM skill_state ss JOIN skills k ON k.skill_id = ss.skill_id
                                                  WHERE k.in_scope = 1 AND ss.level IN ('learned','retained','transferable')`).get().n;

/**
 * Could a probe of this skill count towards "transferable" now? Few problems are kept for probes and none is new twice, so
 * none is used while the learner could still guess the pattern from a short list, or on the day of the skill's last probe.
 */
export function probeCounts(db, P, skillId, nowMs) {
  if (eligibleSkills(db) < P.transferable_min_eligible_skills) return false;
  const last = db.prepare("SELECT MAX(closed_ms) AS t FROM episodes WHERE mode = 'transfer' AND primary_skill = ?").get(skillId).t;
  return last === null || dayOf(last, P.tz_offset_min) !== dayOf(nowMs, P.tz_offset_min);
}

/** Opaque, stable id for a plan entry (HMAC keyed by the learner uuid, which the agent cannot read). */
export function plannedItemId(key, sessionId, e) {
  const h = createHmac('sha256', key).update([sessionId, e.kind, e.goal, e.slug, e.template_id, e.seed].join('|')).digest('hex');
  return 'pi_' + h.slice(0, 12);
}

/**
 * Build today's plan. `listUnread`: LeetCode's list may still name problems the record does not know, so nothing that needs a
 * problem new to the learner is planned (2 and 6); what else is planned counts as met before until the list says otherwise.
 * @returns {{items: object[], summary: object, deferred: boolean}}
 */
export function buildPlan(db, ctx, { sessionId, budgetMin, nowMs, deferTokenEventId = null, listUnread = false }) {
  const P = ctx.params;
  const sim = Boolean(ctx.simulation);
  const tie = (s) => hashInt(ctx.learnerUuid, s);
  const budget = budgetMin ?? P.budget_min_default;

  const items = db.prepare(`SELECT i.*, q.skill_id AS primary_skill FROM items i LEFT JOIN v_q q ON q.slug = i.slug AND q.role = 'primary'
                            WHERE i.excluded = 0`).all().filter((i) => !i.premium || ctx.premium)
    // In simulation the judge is the mock, which serves only a few problems; the tutor process sets ctx.simSlugs to them.
    .filter((i) => !(sim && ctx.simSlugs) || ctx.simSlugs.includes(i.slug));
  const bySlug = new Map(items.map((i) => [i.slug, i]));
  const exposed = new Set(db.prepare('SELECT slug FROM item_exposure').all().map((r) => r.slug));
  const exposedGroups = new Set(db.prepare(`SELECT DISTINCT i.variant_group AS g FROM items i JOIN item_exposure x ON x.slug = i.slug
                                            WHERE i.variant_group IS NOT NULL`).all().map((r) => r.g));
  const sessionEps = db.prepare('SELECT * FROM episodes WHERE session_id = ? ORDER BY started_ms').all(sessionId);
  const usedGroups = new Set(sessionEps.map((e) => bySlug.get(e.slug)?.variant_group).filter(Boolean));
  const usedSlugs = new Set(sessionEps.map((e) => e.slug).filter(Boolean));
  const skillState = new Map(db.prepare('SELECT * FROM skill_state').all().map((r) => [r.skill_id, r]));
  const skills = db.prepare('SELECT * FROM skills WHERE in_scope = 1 ORDER BY intro_rank').all();
  const skillRank = new Map(skills.map((s) => [s.skill_id, s.intro_rank]));
  const level = (s) => skillState.get(s)?.level || 'unseen';

  const placementBack = placementReturnSlugs(db);
  const embargo = sessionEmbargo(db, sessionId);
  const unseenOk = (i) => !exposed.has(i.slug) && !(i.variant_group && (exposedGroups.has(i.variant_group) || usedGroups.has(i.variant_group))) && !usedSlugs.has(i.slug);
  const reviewedOk = (i) => sim || i.reviewed === 1;
  const history = historyItems(db);
  const again = (i) => placementBack.has(i.slug) || history.get(i.slug)?.status === 'ATTEMPTED';
  const returnOk = (i) => again(i) && !usedSlugs.has(i.slug) && !(i.variant_group && usedGroups.has(i.variant_group));
  const plan = [];
  const add = (e) => {
    const item = e.slug ? bySlug.get(e.slug) : null;
    if (item?.variant_group) usedGroups.add(item.variant_group);
    if (e.slug) usedSlugs.add(e.slug);
    plan.push({ goal: 'solve', slug: null, template_id: null, seed: null, node: null, transform_kc: null, ...e });
  };
  const minutes = (mode, i) => Math.round(timeBox(P, mode, i?.lc_difficulty || 'Medium') / 60);

  // 2. Transfer probes: only while the session has had no other episode and no map view, and only when they can count.
  const mapViewed = db.prepare(`SELECT 1 FROM events WHERE type = 'map_viewed' AND session_id = ?`).get(sessionId);
  const nonProbe = sessionEps.some((e) => e.mode !== 'transfer');
  const probes = [];
  if (!nonProbe && !mapViewed && !listUnread) {
    const touched = new Set(sessionEps.map((e) => e.primary_skill).filter(Boolean));
    const cands = skills.filter((s) => {
      const st = skillState.get(s.skill_id);
      if (!st || touched.has(s.skill_id) || !probeCounts(db, P, s.skill_id, nowMs)) return false;
      if (st.level === 'learned' || st.level === 'retained') return true;
      return st.level === 'transferable' && st.next_transfer_probe_ms !== null && st.next_transfer_probe_ms <= nowMs;
    });
    for (const s of sortBy(cands, (x) => skillRank.get(x.skill_id), (x) => tie(x.skill_id))) {
      if (probes.length + sessionEps.length >= P.max_transfer) break;
      const practisedSurfaces = new Set(db.prepare(`SELECT DISTINCT i.surface FROM episodes e JOIN items i ON i.slug = e.slug
                                                    WHERE e.primary_skill = ? AND i.surface IS NOT NULL`).all(s.skill_id).map((r) => r.surface));
      const pool = items.filter((i) => i.pool === 'transfer_reserve' && i.primary_skill === s.skill_id && unseenOk(i) && reviewedOk(i) &&
        !i.title_leaks_pattern && !i.content_leaks_pattern && !embargo.has(i.slug));
      const pick = sortBy(pool, (i) => (practisedSurfaces.has(i.surface) ? 1 : 0), (i) => tie(i.slug))[0];
      if (pick) { probes.push(pick.slug); add({ kind: 'transfer', mode: 'transfer', format: 'solve', slug: pick.slug, reason: 'transfer:' + s.skill_id, skill: s.skill_id, est_min: minutes('transfer', pick) }); }
    }
  }

  // Due work (3–5), computed once; ordered after acquisition when the learner deferred.
  const due = [];
  let retestMin = 0;
  // One they worked on at LeetCode within the last day waits: today it would show nothing.
  const cards = db.prepare(`SELECT * FROM cards WHERE due_ms <= ? AND slug NOT IN (SELECT slug FROM item_exposure WHERE history_status = 'SOLVED' AND history_last_ms > ?)
                            ORDER BY due_ms, slug`).all(nowMs, daysAfter(nowMs, -P.card_first_days_after_l3_or_reveal));
  const retests = [];
  for (const c of cards) {
    const i = bySlug.get(c.slug);
    if (!i || placementBack.has(i.slug) || usedSlugs.has(i.slug) || (i.variant_group && usedGroups.has(i.variant_group)) || embargo.has(i.slug)) continue;
    const m = minutes('retrieval', i);
    if (retestMin + m > P.retest_budget_share * budget && retests.length > 0) break;
    retestMin += m;
    retests.push({ kind: 'retest', mode: 'retrieval', format: 'solve', slug: i.slug, reason: 'due_card', skill: i.primary_skill, est_min: m });
    usedSlugs.add(i.slug);
    if (i.variant_group) usedGroups.add(i.variant_group);
  }
  due.push(...interleave(retests));

  const tpls = allTemplates(db).filter((t) => isActive(t) && (sim || t.reviewed));
  const checksDone = sessionEps.filter((e) => e.format === 'check').length;
  const maxChecks = Math.max(0, Math.min(P.check_max_per_session, Math.floor((P.check_budget_share * budget) / P.check_minutes)) - checksDone);
  const dueNodes = db.prepare('SELECT kc_id FROM kc_state WHERE due_ms IS NOT NULL AND due_ms <= ? ORDER BY due_ms, kc_id').all(nowMs).map((r) => r.kc_id);
  let nChecks = 0;
  const takenChecks = new Set(); // embargo keys already in this plan: one plan never holds the same check twice
  for (const node of dueNodes) {
    if (nChecks >= maxChecks) break;
    const inst = pickCheck(db, ctx, tpls, node, nowMs, takenChecks);
    if (!inst) continue;
    due.push({ kind: 'check', mode: 'retrieval', format: 'check', template_id: inst.template.id, seed: inst.seed, node, reason: 'due_check', est_min: P.check_minutes });
    nChecks++;
  }

  let practicePerNode = null;
  const lonePractice = (i) => {
    if (!practicePerNode) {
      practicePerNode = new Map();
      for (const g of items) {
        if (g.pool !== 'general' || !reviewedOk(g)) continue;
        const n = targetNode(db, g.slug)?.kc_id;
        if (n) practicePerNode.set(n, [...(practicePerNode.get(n) || []), g.slug]);
      }
    }
    const n = targetNode(db, i.slug)?.kc_id;
    return Boolean(n) && practicePerNode.get(n)?.length === 1;
  };
  // 5. One integrity probe: a fragile node or the oldest open hypothesis.
  const integrity = integrityProbe(db, ctx, { items: items.filter((i) => !embargo.has(i.slug)), unseenOk, reviewedOk, tpls, nowMs, tie, skillState, takenChecks, lonePractice });
  if (integrity) {
    due.push(integrity);
    if (integrity.slug) usedSlugs.add(integrity.slug);
  }

  // 6. Placement diagnostics for skills with no evidence yet (no inference from structure).
  const goal = pj(db.prepare("SELECT value FROM settings WHERE key = 'goal_skills'").get()?.value, null);
  const maxDiag = pj(db.prepare("SELECT value FROM settings WHERE key = 'max_diagnostics_per_session'").get()?.value, 2);
  const everEp = new Set(db.prepare('SELECT DISTINCT primary_skill AS s FROM episodes WHERE primary_skill IS NOT NULL').all().map((r) => r.s));
  const prereqs = db.prepare('SELECT skill_id, after_skill_id FROM skill_intro_order').all();
  const prereqMet = (s) => prereqs.filter((r) => r.skill_id === s).every((r) => LEARNED_UP.includes(level(r.after_skill_id)));
  const diags = [];
  // The cap is per session: diagnostics already started in this session count, so asking for the plan again does
  // not add another maxDiag placements (core#FC-04).
  const diagsDone = sessionEps.filter((e) => e.mode === 'diagnostic').length;
  for (const s of skills) {
    if (listUnread || diags.length + diagsDone >= maxDiag) break;
    if (goal && !goal.includes(s.skill_id)) continue;
    if (skillState.has(s.skill_id) || everEp.has(s.skill_id) || !prereqMet(s.skill_id)) continue;
    const pool = items.filter((i) => i.pool === 'general' && i.primary_skill === s.skill_id && unseenOk(i) && reviewedOk(i));
    // A diagnostic item the learner solves (or is shown, parks or has seen before) never returns as practice, so it
    // should not be the only practice item of its technique (that technique would then get no scaffolded practice);
    // fall back when every candidate is one. An unsolved one comes back once as practice (placementReturnSlugs).
    const spare = pool.filter((i) => !lonePractice(i));
    const pick = sortBy(spare.length ? spare : pool, (i) => i.b_rating, (i) => tie(i.slug))[0];
    if (!pick) continue;
    diags.push({ kind: 'diagnostic', mode: 'diagnostic', format: 'solve', slug: pick.slug, reason: 'placement:' + s.skill_id, skill: s.skill_id, est_min: Math.round(P.diagnostic_full_s / 60) });
    usedSlugs.add(pick.slug);
  }

  // 6b. A problem they solved on LeetCode, redone from a blank file: only in a skill with nothing left to practise and not
  // yet retained, one per skill and session, within the re-test share of the session. The skill practised longest ago comes first.
  const old = [];
  const inGoal = (s) => !goal || goal.includes(s);
  const practised = new Map(db.prepare('SELECT primary_skill AS s, MAX(started_ms) AS t FROM episodes WHERE primary_skill IS NOT NULL GROUP BY primary_skill').all().map((r) => [r.s, r.t]));
  const waited = (h) => Boolean(h) && (h.touchedMs === null || h.touchedMs <= daysAfter(nowMs, -P.card_first_days));
  const redoOk = (i) => history.get(i.slug)?.status === 'SOLVED' && waited(history.get(i.slug)) && reviewedOk(i) && inGoal(i.primary_skill)
    && !usedSlugs.has(i.slug) && !(i.variant_group && usedGroups.has(i.variant_group)) && !embargo.has(i.slug);
  const redo = (i) => ({ kind: 'retest', mode: 'retrieval', format: 'solve', slug: i.slug, reason: 'history:' + i.primary_skill, skill: i.primary_skill, est_min: minutes('transfer', i) });
  const touchedNow = new Set([...sessionEps.map((e) => e.primary_skill), ...retests.map((e) => e.skill)]);
  const leftToPractise = (i) => i.pool === 'general' && reviewedOk(i) && (again(i) || (!exposed.has(i.slug) && !(i.variant_group && exposedGroups.has(i.variant_group))));
  for (const s of sortBy(skills, (x) => practised.get(x.skill_id) ?? 0, (x) => skillRank.get(x.skill_id))) {
    if (!inGoal(s.skill_id) || touchedNow.has(s.skill_id) || ['retained', 'transferable'].includes(level(s.skill_id)) || !prereqMet(s.skill_id)) continue;
    const mine = items.filter((i) => i.primary_skill === s.skill_id);
    if (mine.some(leftToPractise)) continue;
    const pick = sortBy(mine.filter(redoOk), (i) => Math.abs(i.b_rating - P.medium_b), (i) => tie(i.slug))[0];
    if (!pick) continue;
    const e = redo(pick);
    if (retestMin + e.est_min > P.retest_budget_share * budget && retests.length + old.length > 0) break;
    retestMin += e.est_min;
    old.push(e);
    usedSlugs.add(pick.slug);
    if (pick.variant_group) usedGroups.add(pick.variant_group);
  }

  // 7. Acquisition: an optimize follow-up, a parked item, a blocked new skill, or 2–4 fringe choices.
  const acq = acquisition(db, ctx, { items, bySlug, unseenOk, returnOk, reviewedOk, tie, sessionEps, nowMs, minutes, skillRank })
    .filter((e) => e.reason !== 'parked_resume' || !due.some((d) => d.slug === e.slug)); // set aside and due: it comes once

  // Nothing to solve so far? Then one they tried on LeetCode, else one they solved there, whatever the order of the skills.
  if (![...plan, ...due, ...diags, ...old, ...acq].some((e) => e.format === 'solve')) {
    const last = db.prepare('SELECT primary_skill AS s FROM episodes WHERE primary_skill IS NOT NULL ORDER BY started_ms DESC, phase_event_id DESC LIMIT 1').get()?.s;
    const first = (list) => sortBy(list, (i) => (i.primary_skill === last ? 1e15 : 0) + (practised.get(i.primary_skill) ?? 0), (i) => tie(i.slug))[0];
    const tried = first(items.filter((i) => history.get(i.slug)?.status === 'ATTEMPTED' && returnOk(i) && reviewedOk(i) && inGoal(i.primary_skill)));
    const solved = tried ? null : first(items.filter(redoOk));
    if (tried) acq.push({ kind: 'acquisition', mode: 'acquisition', format: 'solve', slug: tried.slug, reason: 'tried:' + tried.primary_skill, skill: tried.primary_skill, est_min: minutes('acquisition', tried) });
    if (solved) old.push(redo(solved));
  }

  const deferred = Boolean(deferTokenEventId);
  for (const e of deferred ? [...acq, ...due, ...diags, ...old] : [...due, ...diags, ...old, ...acq]) add(e);
  for (const e of plan) e.planned_item_id = plannedItemId(ctx.learnerUuid, sessionId, e);
  return { items: plan, summary: learnerSummary(db, nowMs, servableDueNodes(db, ctx, nowMs).length, cards.length), deferred };
}

/** Reorder so consecutive items have different primary skills where possible. */
function interleave(list) {
  const out = [];
  const rest = [...list];
  while (rest.length) {
    const prev = out[out.length - 1]?.skill;
    const k = rest.findIndex((e) => !prev || e.skill !== prev);
    out.push(rest.splice(k === -1 ? 0 : k, 1)[0]);
  }
  return out;
}

/** A check instance for a node: deterministic seed; never one whose answer was shown in the embargo window. */
export function pickCheck(db, ctx, tpls, node, nowMs, taken = new Set()) {
  const P = ctx.params;
  const since = nowMs - P.check_reissue_embargo_days * DAY_MS;
  const shown = db.prepare(`SELECT json_extract(payload, '$.template_id') AS t, json_extract(payload, '$.seed') AS s, json_extract(payload, '$.key_digest') AS k
                            FROM events WHERE type = 'check_answer' AND ts_ms >= ? AND json_extract(payload, '$.graded') = 1 AND episode_id IN (SELECT episode_id FROM episodes)`).all(since);
  const shownInst = new Set(shown.map((r) => `${r.t}:${r.s}`));
  const shownKeys = new Set(shown.map((r) => r.k).filter(Boolean));
  const covering = sortBy(tpls.filter((t) => t.nodes.includes(node)), (t) => hashInt(ctx.learnerUuid, node, t.id));
  for (const t of covering) {
    for (let k = 0; k < 64; k++) {
      const seed = hashInt(ctx.learnerUuid, t.id, node, k) % 1_000_000;
      if (shownInst.has(`${t.id}:${seed}`)) continue;
      let inst;
      try { inst = instantiate(t, seed, checkCtx(db)); } catch { break; }
      if (t.form === 'classify' && !checkNodes(t, seed).includes(node)) continue;
      const kd = keyDigest(t, inst);
      if (shownKeys.has(kd) || taken.has(kd)) { if (t.generator?.kind === 'fixed_task') break; continue; }
      taken.add(kd);
      return { template: t, seed };
    }
  }
  return null;
}

/** Due nodes a check can be served for now, each check counted once: what every "checks due" count shows. */
export function servableDueNodes(db, ctx, nowMs) {
  const tpls = allTemplates(db).filter((t) => isActive(t) && (ctx.simulation || t.reviewed));
  const taken = new Set();
  return db.prepare('SELECT kc_id FROM kc_state WHERE due_ms IS NOT NULL AND due_ms <= ? ORDER BY due_ms, kc_id').all(nowMs)
    .map((r) => r.kc_id).filter((n) => pickCheck(db, ctx, tpls, n, nowMs, taken));
}

/** What the re-issue embargo tracks: the instance, or for classify the operation profile (its key). */
export function keyDigest(t, inst) {
  if (t.form === 'classify') return `${t.id}:profile:${inst.meta.profile_id ?? inst.display_key}`;
  // Every seed of a fixed task is the same task, and grading it shows a passing example.
  if (t.generator?.kind === 'fixed_task') return `${t.id}:fixed`;
  return inst.instance_id;
}

/** Catalog lookups the check engine needs. */
export function checkCtx(db) {
  const names = new Map(db.prepare('SELECT kc_id, name FROM kc').all().map((r) => [r.kc_id, r.name]));
  return { nodeName: (id) => names.get(id) || id };
}

function integrityProbe(db, ctx, { items, unseenOk, reviewedOk, tpls, nowMs, tie, skillState, takenChecks, lonePractice }) {
  const targets = [];
  const hyps = db.prepare(`SELECT * FROM hypotheses WHERE status = 'open' AND expires_ms > ? ORDER BY created_ms`).all(nowMs);
  for (const h of hyps) targets.push({ node: h.node_id, reason: 'integrity:hyp:' + h.hyp_id });
  for (const [s, st] of skillState) if (st.fragile) targets.push({ node: 'skill.' + s, reason: 'integrity:fragile:skill.' + s });
  for (const r of db.prepare('SELECT kc_id FROM kc_state WHERE fragile = 1 ORDER BY kc_id').all()) targets.push({ node: r.kc_id, reason: 'integrity:fragile:' + r.kc_id });
  for (const t of targets) {
    if (!t.node.startsWith('skill.')) {
      const inst = pickCheck(db, ctx, tpls, t.node, nowMs, takenChecks);
      if (inst) return { kind: 'integrity', mode: 'retrieval', format: 'check', template_id: inst.template.id, seed: inst.seed, node: t.node, reason: t.reason, est_min: ctx.params.check_minutes };
    }
    const skill = t.node.startsWith('skill.') ? t.node.slice(6) : null;
    const core = skill ? null : new Set(db.prepare(`SELECT DISTINCT slug FROM approach_kc WHERE kc_id = ? AND role = 'core'`).all(t.node).map((r) => r.slug));
    const pool = items.filter((i) => i.pool === 'general' && unseenOk(i) && reviewedOk(i) && (skill ? i.primary_skill === skill : core.has(i.slug)));
    const spare = pool.filter((i) => !lonePractice(i));
    const pick = sortBy(spare.length ? spare : pool, (i) => Math.abs(i.b_rating - ctx.params.medium_b), (i) => tie(i.slug))[0];
    if (pick) return { kind: 'integrity', mode: 'retrieval', format: 'solve', slug: pick.slug, node: t.node, reason: t.reason, skill: pick.primary_skill, est_min: Math.round(timeBox(ctx.params, 'retrieval', pick.lc_difficulty) / 60) };
  }
  return null;
}

function acquisition(db, ctx, { items, bySlug, unseenOk, returnOk, reviewedOk, tie, sessionEps, nowMs, minutes, skillRank }) {
  const P = ctx.params;
  const out = [];
  // Optimize follow-up: an accepted slower approach on an item with a transform (the one unseen-rule exception).
  const accepted = db.prepare(`SELECT e.slug, e.approach_id, MAX(e.closed_ms) AS t FROM episodes e
                               WHERE e.outcome IN ('solved','solved_unconsolidated') AND e.approach_id IS NOT NULL GROUP BY e.slug, e.approach_id`).all();
  const lastEventId = db.prepare('SELECT COALESCE(MAX(event_id), 0) + 1 AS n FROM events').get().n;
  for (const a of accepted) {
    if (out.length) break;
    for (const t of db.prepare('SELECT * FROM item_transform WHERE slug = ? AND from_approach = ?').all(a.slug, a.approach_id)) {
      const done = db.prepare(`SELECT 1 FROM episodes WHERE slug = ? AND approach_id = ? AND outcome IN ('solved','solved_unconsolidated')`).get(a.slug, t.to_approach);
      const tried = db.prepare(`SELECT 1 FROM episodes WHERE slug = ? AND goal = 'optimize'`).get(a.slug);
      if (done || tried) continue; // if the faster approach was shown on the item, the follow-up is still offered; provenance prices it (assisted(contrast))
      if (sessionEps.some((e) => e.slug === a.slug)) continue;
      const i = bySlug.get(a.slug);
      out.push({ kind: 'optimize', mode: 'acquisition', format: 'solve', goal: 'optimize', slug: a.slug, transform_kc: t.kc_id, reason: 'optimize:' + t.kc_id, skill: i?.primary_skill, est_min: minutes('acquisition', i) });
      break;
    }
  }
  // A parked item comes back (also an exception to the unseen rule; it is not unseen at start).
  const parked = db.prepare(`SELECT e.slug FROM episodes e WHERE e.outcome = 'parked'
                             AND NOT EXISTS (SELECT 1 FROM episodes l WHERE l.slug = e.slug AND l.started_ms > e.started_ms) ORDER BY e.closed_ms LIMIT 1`).get();
  if (parked && bySlug.has(parked.slug) && !sessionEps.some((e) => e.slug === parked.slug)) {
    const i = bySlug.get(parked.slug);
    out.push({ kind: 'acquisition', mode: 'acquisition', format: 'solve', slug: i.slug, reason: 'parked_resume', skill: i.primary_skill, est_min: minutes('acquisition', i) });
  }
  // A new skill's first 1–2 items are blocked: continue it before offering other topics.
  const lastAcq = db.prepare(`SELECT primary_skill FROM episodes WHERE mode = 'acquisition' AND closed_ms IS NOT NULL AND primary_skill IS NOT NULL
                              ORDER BY closed_ms DESC LIMIT 1`).get();
  const fringe = db.prepare('SELECT f.kc_id, f.parent_id, k.name FROM v_frontier f JOIN kc k ON k.kc_id = f.kc_id').all();
  const coreItems = (kc) => {
    const slugs = new Set(db.prepare(`SELECT ak.slug FROM approach_kc ak JOIN item_approach a ON a.slug = ak.slug AND a.approach_id = ak.approach_id
                                      WHERE ak.kc_id = ? AND ak.role = 'core' AND a.passes <> 'false'`).all(kc).map((r) => r.slug));
    return items.filter((i) => slugs.has(i.slug) && i.pool === 'general' && (unseenOk(i) || returnOk(i)) && reviewedOk(i) && targetNode(db, i.slug)?.kc_id === kc);
  };
  // Within a skill, the technique whose easiest open item is easiest comes first; the per-learner hash breaks ties only.
  const easiest = (f) => Math.min(99999, ...coreItems(f.kc_id).map((i) => (i.primary_skill === f.parent_id?.slice(6) ? 0 : 1) * 10000 + i.b_rating));
  const ordered = sortBy(fringe, (f) => (skillRank.get(f.parent_id?.slice(6)) ?? 99) * 1e6 + easiest(f), (f) => tie(f.kc_id));
  if (lastAcq) {
    const n = db.prepare(`SELECT COUNT(*) AS n FROM episodes WHERE primary_skill = ? AND mode = 'acquisition' AND closed_ms IS NOT NULL`).get(lastAcq.primary_skill).n;
    if (n < P.new_skill_blocked_items) {
      const t = ordered.find((f) => f.parent_id === 'skill.' + lastAcq.primary_skill);
      const pick = t && sortBy(coreItems(t.kc_id).filter((i) => i.primary_skill === lastAcq.primary_skill), (i) => i.b_rating, (i) => tie(i.slug))[0];
      if (pick) {
        out.push({ kind: 'acquisition', mode: 'acquisition', format: 'solve', slug: pick.slug, reason: 'blocked:' + t.kc_id, skill: pick.primary_skill, topic: t.name, est_min: minutes('acquisition', pick) });
        return out;
      }
    }
  }
  const seenSkills = new Set();
  for (const f of ordered) {
    if (out.filter((e) => e.reason.startsWith('fringe:')).length >= P.fringe_choices_max) break;
    const parentSkill = f.parent_id?.startsWith('skill.') ? f.parent_id.slice(6) : null;
    if (parentSkill && seenSkills.has(parentSkill)) continue; // one choice per skill keeps the options distinct
    const cand = coreItems(f.kc_id);
    const pick = sortBy(cand, (i) => (i.primary_skill === parentSkill ? 0 : 1) * 10000 + i.b_rating, (i) => tie(i.slug))[0];
    if (!pick || out.some((e) => e.slug === pick.slug)) continue;
    if (parentSkill) seenSkills.add(parentSkill);
    out.push({ kind: 'acquisition', mode: 'acquisition', format: 'solve', slug: pick.slug, reason: 'fringe:' + f.kc_id, skill: pick.primary_skill, topic: f.name, est_min: minutes('acquisition', pick) });
  }
  return out;
}

/** Evidence-derived summary (no conversation-derived content). Due checks are a count only. */
export function learnerSummary(db, nowMs, dueChecks, dueRetests) {
  const rows = db.prepare(`SELECT s.name, ss.level, ss.fragile FROM skills s JOIN skill_state ss ON ss.skill_id = s.skill_id WHERE s.in_scope = 1 ORDER BY s.intro_rank`).all();
  const by = {};
  for (const r of rows) (by[r.level] ||= []).push(r.name + (r.fragile ? ' (fragile)' : ''));
  const indep = db.prepare(`SELECT COUNT(*) AS n FROM episodes WHERE provenance = 'independent' AND evidence_w > 0 AND outcome IN ('solved','solved_unconsolidated')`).get().n;
  return { skills_by_level: by, independent_solves: indep, due_retests: dueRetests, due_checks: dueChecks };
}
