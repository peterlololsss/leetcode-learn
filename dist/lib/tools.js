// The nine tutor tools (server/tutor-tools.json). Guards are code; every refusal writes guard_denied
// and returns {ok:false, code, reason, phase, allowed_next}. No tool lets the model write a node, an
// edge, an approach mapping, a node state, provenance or a mastery value.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { appendEvent, episodeEvents, learnerMessagesSince, SRC } from './events.js';
import { itemRow, kcRow, approachesFor, aliasNodes, templateById, transformsFor, catalogStatus } from './catalog.js';
import { PLUGIN_ROOT, episodeDir, langExt } from './paths.js';
import { timeBox } from './params.js';
import { allowedNext, recordLegal, isOpen } from './phase.js';
import { buildPlan, checkCtx, keyDigest, learnerSummary, servableDueNodes, placementReturnSlugs } from './planner.js';
import { rungContent, entryScaffold, workedExamplesFor, presentExample, contrastFor, targetNode, itemNodes, RUNG_SPECS } from './content.js';
import { successProb, approachShownOnItem } from './evidence.js';
import { consumeAttestation } from './session.js';
import { presentProblem, scrubVerdict } from './sanitize.js';
import { matchLearnerText, parseConfidence, tokens as textTokens } from './verbatim.js';
import { classifyIntents } from './intents.js';
import { extractFeatures, SIGNATURE_VOCAB } from './attribution.js';
import { instantiate, grade, checkNodes, buildAliasIndex } from './checks/index.js';
import { fingerprint, containment, extractCodeBlocks } from './leak.js';
import { auditEpisodeSpan } from './audit.js';
import { renderTextMap, mapSnapshot } from './map.js';
import { DAY_MS, GuardError, pid, pj, sha256, hashInt } from './util.js';

const MASKED = new Set(['diagnostic', 'retrieval', 'transfer']);
const ac = (v) => v === 'AC';

/** Tool definitions for tools/list, with the shared _attest schema resolved. */
export function toolDefs() {
  const spec = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'server', 'tutor-tools.json'), 'utf8'));
  const resolve = (o) => {
    if (Array.isArray(o)) return o.map(resolve);
    if (o && typeof o === 'object') {
      if (o.$ref === '#/attestSchema') return structuredClone(spec.attestSchema);
      return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, resolve(v)]));
    }
    return o;
  };
  return spec.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: resolve(t.inputSchema) }));
}

/**
 * @param {object} ctx  from session.makeCtx, plus {launch, launchOk, simulation, premium, lang}
 * @param {{upstream: object, extract?: Function, launchFor?: Function}} deps  launchFor(attestation) resolves the
 *   launch per call (in-session learn mode, where the tutor starts with every session and has no LEARN_LAUNCH_ID):
 *   it returns {ok, launch, reason}; without it, ctx.launch/launchOk from start-up hold (isolated launch).
 */
export function createTutor(ctx, deps) {
  const { db } = ctx;
  const P = ctx.params;
  const up = deps.upstream;
  const extract = deps.extract || ((code, o) => extractFeatures(code, o));
  const problems = new Map();      // slug -> problem object, in memory only (never stored)
  const withheld = new Map();      // submission event id -> failing case, in memory only
  let sessionImportDone = null;

  const now = () => ctx.now();
  // Provenance: an episode run under an in-session launch says so (hook-enforced, in a normal session).
  const inSessionTag = () => (ctx.launch?.mode === 'in_session' ? { launch_mode: 'in_session' } : {});
  const openEp = () => db.prepare('SELECT * FROM v_open_episode').get() || null;
  const epById = (id) => db.prepare('SELECT * FROM episodes WHERE episode_id = ?').get(id) || null;

  function emit(c, type, payload, o = {}) {
    return appendEvent(db, ctx, {
      type, actor: o.actor || 'harness', source: SRC.tutor, capture: o.capture || 'computed',
      session_id: c.sessionId, episode_id: o.episode_id ?? null, item_slug: o.slug ?? null, attested: c.attested, payload,
    });
  }
  const guard = (cond, code, reason, extra) => { if (!cond) throw new GuardError(code, reason, extra); };

  async function problem(slug) {
    if (!problems.has(slug)) problems.set(slug, await up.getProblem(slug));
    return problems.get(slug);
  }

  function result(ep, extra = {}) {
    const fresh = ep ? epById(ep.episode_id) : openEp();
    const hasSE = fresh ? hasSelfExplanation(fresh.episode_id) : false;
    return { ok: true, episode_id: fresh?.episode_id ?? null, phase: fresh?.phase ?? null, allowed_next: allowedNext(fresh && isOpen(fresh.phase) ? fresh : null, { hasSelfExplanation: hasSE }), ...extra };
  }
  const hasSelfExplanation = (id) => Boolean(db.prepare(`SELECT 1 FROM events WHERE episode_id = ? AND type = 'explanation'
                                                          AND json_extract(payload, '$.kind') = 'self_explanation' AND json_extract(payload, '$.verbatim') = 1`).get(id));

  function requireEpisode(args) {
    const ep = epById(args.episode_id);
    guard(ep, 'no_episode', 'No such episode.');
    guard(isOpen(ep.phase), 'episode_closed', 'This episode is closed.');
    const open = openEp();
    guard(open && open.episode_id === ep.episode_id, 'not_open_episode', 'Another episode is open.');
    return ep;
  }

  /** The learner's own words: an exact quote or >= 0.8 of the text's tokens in one learner message since the phase began. */
  function verbatim(c, text, afterEventId) {
    const msgs = learnerMessagesSince(db, c.sessionId, afterEventId).reverse(); // latest first: ties go to the newest message
    const m = matchLearnerText(text, msgs);
    const msg = m.verbatim ? msgs.find((x) => x.event_id === m.message_event_id) : null;
    const matches = msgs.filter((x) => matchLearnerText(text, [x]).verbatim);
    return { ...m, message: msg ? msg.text : null, matches };
  }

  /** An unconsumed intent token written by the UserPromptSubmit hook from one of the last learner turns. */
  function token(c, type, consumerType) {
    const turns = db.prepare(`SELECT event_id FROM events WHERE type = 'learner_message' AND session_id = ? ORDER BY event_id DESC LIMIT ?`)
      .all(c.sessionId, P.token_max_turns_back + 1).map((r) => r.event_id);
    if (!turns.length) return null;
    const minTurn = Math.min(...turns);
    const toks = db.prepare(`SELECT event_id FROM events WHERE type = ? AND session_id = ? AND json_extract(payload, '$.prompt_event_id') >= ?
                             ORDER BY event_id DESC`).all(type, c.sessionId, minTurn);
    for (const t of toks) {
      const used = db.prepare(`SELECT 1 FROM events WHERE type IN (${consumerType.map(() => '?').join(',')}) AND json_extract(payload, '$.token_event_id') = ?`)
        .get(...consumerType, t.event_id);
      if (!used) return t.event_id;
    }
    return null;
  }

  function readWorkspace(ep) {
    const f = path.join(episodeDir(ctx.home, ep.episode_id), 'solution.' + langExt(ep.lang));
    const code = existsSync(f) ? readFileSync(f, 'utf8') : '';
    return { file: f, code, sha: sha256(code), norm: sha256(normalizeCode(code)) };
  }

  // INV-18: at 2τ with no activity the episode is abandoned by the clock.
  function clockTick(c) {
    const ep = openEp();
    if (!ep) return;
    const last = db.prepare('SELECT MAX(ts_ms) AS t FROM events WHERE episode_id = ?').get(ep.episode_id).t || ep.started_ms;
    if (now() - last >= P.abandon_idle_factor * ep.time_box_s * 1000) {
      emit({ ...c, attested: false }, 'episode_closed', { reason: 'abandoned', by: 'clock' }, { episode_id: ep.episode_id, slug: ep.slug });
    }
  }

  // ------------------------------------------------------------------ session_plan

  async function ensureSessionImports(c) {
    let signedIn = null;
    try {
      const st = await up.userStatus();
      signedIn = Boolean(st && st.isSignedIn);
      if (signedIn && sessionImportDone !== c.sessionId) {
        const known = new Set(db.prepare('SELECT slug FROM items').all().map((r) => r.slug));
        const seen = new Map(db.prepare('SELECT slug, history_status FROM item_exposure').all().map((r) => [r.slug, r.history_status]));
        const fresh = [];
        for (let offset = 0; offset < 5000; offset += 100) {
          const page = await up.problemProgress({ offset, limit: 100 });
          const qs = page?.questions || [];
          for (const q of qs) {
            const slug = q.titleSlug || q.slug;
            const status = String(q.questionStatus || q.status || '').toUpperCase().includes('SOLVED') || q.status === 'ac' ? 'SOLVED' : 'ATTEMPTED';
            if (known.has(slug) && seen.get(slug) !== status && !(seen.get(slug) === 'SOLVED')) {
              fresh.push({ slug, status, num_submitted: q.numSubmitted ?? null, last_submitted_s: q.lastSubmittedAt ? Math.floor(Number(q.lastSubmittedAt)) : null });
            }
          }
          if (qs.length < 100) break;
        }
        if (fresh.length) emit(c, 'history_imported', { items: fresh }, { capture: 'observed', actor: 'harness' });
        sessionImportDone = c.sessionId;
      }
    } catch (e) {
      if (e.code === 'auth') signedIn = false;
    }
    return { signedIn };
  }

  function unstartedProbe(c) {
    return db.prepare(`SELECT 1 FROM plan_items WHERE session_id = ? AND kind = 'transfer' AND superseded = 0 AND started_episode_id IS NULL`).get(c.sessionId);
  }

  async function session_plan(args, c) {
    const { signedIn } = await ensureSessionImports(c);
    if ((args.view || 'plan') === 'map') return mapView(args, c);
    const open = openEp();
    const deferTok = token(c, 'defer_requested', ['plan_issued']);
    const plan = buildPlan(db, ctx, { sessionId: c.sessionId, budgetMin: args.budget_min, nowMs: now(), deferTokenEventId: deferTok });
    emit(c, 'plan_issued', { items: plan.items.map(stripForLog), defer_token_event_id: deferTok, budget_min: args.budget_min ?? P.budget_min_default });
    const masked = open && (MASKED.has(open.mode) || open.format === 'check');
    return result(open, {
      open_episode: open ? { episode_id: open.episode_id, phase: open.phase, minutes_left: Math.max(0, Math.round((open.started_ms + open.time_box_s * 1000 - now()) / 60000)) } : null,
      items: plan.items.map((e) => ({ planned_item_id: e.planned_item_id, est_min: e.est_min, ...(e.reason.startsWith('fringe:') ? { choice: e.topic } : {}) })),
      deferred: plan.deferred,
      summary: masked ? 'The summary is shown after the open problem is closed.' : plan.summary,
      signed_in: signedIn,
      note: signedIn === false ? 'LeetCode is signed out. You can continue with the local plan.' : undefined,
    });
  }
  const stripForLog = (e) => ({ planned_item_id: e.planned_item_id, kind: e.kind, mode: e.mode, format: e.format, goal: e.goal, slug: e.slug,
    template_id: e.template_id, seed: e.seed, node: e.node, transform_kc: e.transform_kc, reason: e.reason });

  function mapView(args, c) {
    if (unstartedProbe(c)) throw new GuardError('after_probes', "The map comes after today's first problems.");
    const planned = db.prepare(`SELECT 1 FROM events WHERE type = 'plan_issued' AND session_id = ?`).get(c.sessionId);
    if (!planned) {
      const plan = buildPlan(db, ctx, { sessionId: c.sessionId, nowMs: now() });
      if (plan.items.some((e) => e.kind === 'transfer')) throw new GuardError('after_probes', "The map comes after today's first problems. Call session_plan() first.");
    }
    const lastSA = db.prepare(`SELECT ts_ms FROM events WHERE type = 'self_assessment' ORDER BY event_id DESC LIMIT 1`).get();
    const needSA = !lastSA || now() - lastSA.ts_ms > P.map_review_cycle_days * DAY_MS;
    let differences = [];
    let after = false;
    if (needSA) {
      if (!args.self_assessment) {
        return result(null, { needs_self_assessment: true, ask: 'Before showing the map: from memory, which recently practised topics feel solid, and what connects to what? (The learner may say "skip".)' });
      }
      const sess = db.prepare(`SELECT MIN(event_id) AS e FROM events WHERE session_id = ?`).get(c.sessionId).e || 0;
      const v = verbatim(c, args.self_assessment, sess - 1);
      guard(v.verbatim, 'not_verbatim', 'The self-assessment must be the learner\'s own words; ask them to type it.');
      const skipped = /^\s*(skip|跳过)\s*[.!。]?\s*$/i.test(args.self_assessment);
      emit(c, 'self_assessment', { text: args.self_assessment, verbatim: true, matched_message_ref: v.message_event_id, skipped }, { actor: 'learner', capture: 'relayed' });
      after = true;
      if (!skipped) differences = selfAssessmentDiff(args.self_assessment);
    }
    const open = openEp();
    const masked = open && (MASKED.has(open.mode) || open.format === 'check') && open.slug ? itemNodes(db, open.slug) : new Set();
    if (open && open.format === 'check' && open.template_id) for (const n of templateById(db, open.template_id)?.nodes || []) masked.add(n);
    const prev = db.prepare(`SELECT payload FROM events WHERE type = 'map_viewed' ORDER BY event_id DESC LIMIT 1`).get();
    const dueChecks = servableDueNodes(db, ctx, now()).length;
    const text = renderTextMap(db, { maskedNodes: masked, previousLevels: prev ? pj(prev.payload, {}).snapshot : undefined, dueChecks, nowMs: now() });
    const snapshot = mapSnapshot(db);
    emit(c, 'map_viewed', { view: 'text', after_self_assessment: after, nodes_shown_hash: sha256(text), snapshot });
    return result(null, { map: text, differences, html: 'The learner can open the full graph with `learnctl map`, outside this session.' });
  }

  function selfAssessmentDiff(text) {
    const index = buildAliasIndex(aliasNodes(db));
    const norm = String(text).toLowerCase();
    const named = new Set();
    for (const [alias, ids] of index) if (alias.length >= 3 && norm.includes(alias)) ids.forEach((i) => named.add(i));
    const out = [];
    for (const id of [...named].sort().slice(0, 8)) {
      const lv = db.prepare('SELECT level FROM v_node_level WHERE kc_id = ?').get(id)?.level || 'unseen';
      const lastCheck = db.prepare(`SELECT json_extract(payload, '$.correct') AS c FROM events WHERE type = 'check_answer' AND json_extract(payload, '$.graded') = 1
                                     AND EXISTS (SELECT 1 FROM json_each(json_extract(payload, '$.badge_nodes')) j WHERE j.value = ?) ORDER BY event_id DESC LIMIT 1`).get(id);
      const name = kcRow(db, id)?.name || id;
      if (!['learned', 'retained', 'transferable'].includes(lv) || (lastCheck && !lastCheck.c)) {
        out.push(`You named ${name} as solid; the evidence shows level ${lv}${lastCheck && !lastCheck.c ? ', and the last check on it was wrong' : ''}.`);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ start_episode

  async function start_episode(args, c) {
    guard(!openEp(), 'episode_open', 'Close or resume the open episode first.');
    let entry = db.prepare(`SELECT * FROM plan_items WHERE planned_item_id = ?`).get(args.item);
    if (entry) {
      guard(entry.session_id === c.sessionId && !entry.superseded && !entry.started_episode_id, 'stale_plan', 'This planned item is no longer current; call session_plan().');
    } else {
      const item = itemRow(db, args.item);
      guard(item, 'unknown_item', 'Use a planned_item_id from session_plan(), or a problem slug the learner chose.');
      const sinceEp = db.prepare(`SELECT COALESCE(MAX(event_id), 0) AS e FROM events WHERE type IN ('episode_closed','episode_started') AND session_id = ?`).get(c.sessionId).e;
      const named = learnerMessagesSince(db, c.sessionId, sinceEp).some((m) => {
        const t = String(m.text).toLowerCase();
        return t.includes(item.slug) || t.includes(item.title.toLowerCase());
      });
      guard(named, 'not_learner_choice', 'A problem slug is accepted only when the learner named that problem themselves.');
      entry = { kind: 'acquisition', mode: 'acquisition', format: 'solve', goal: 'solve', slug: item.slug, reason: 'learner_choice', planned_item_id: null };
    }
    const sessionEps = db.prepare('SELECT mode FROM episodes WHERE session_id = ?').all(c.sessionId);
    if (entry.mode === 'transfer') {
      const mapViewed = db.prepare(`SELECT 1 FROM events WHERE type = 'map_viewed' AND session_id = ?`).get(c.sessionId);
      guard(!mapViewed && !sessionEps.some((e) => e.mode !== 'transfer'), 'probe_order', 'This item can only start before any other problem, check or map view in a session; call session_plan().');
    }
    if (entry.format === 'check') return startCheck(entry, c);

    const item = itemRow(db, entry.slug);
    guard(item && !item.excluded, 'unavailable', 'This item is not available.');
    guard(!item.premium || ctx.premium, 'premium', 'This problem needs LeetCode Premium.');
    const exposure = db.prepare('SELECT * FROM item_exposure WHERE slug = ?').get(item.slug);
    const placementBack = entry.mode === 'acquisition' && placementReturnSlugs(db).has(item.slug);
    const unseenRequired = ['acquisition', 'transfer', 'diagnostic'].includes(entry.mode) && entry.goal !== 'optimize' && entry.reason !== 'parked_resume' && !placementBack;
    guard(!(unseenRequired && exposure), 'seen', 'The learner has met this problem before; it comes back as a re-test instead.');
    if (entry.mode === 'transfer') guard((ctx.simulation || item.audited) && !item.title_leaks_pattern && !item.content_leaks_pattern, 'not_probe_eligible', 'Not eligible as a probe.');
    let prob;
    try { prob = await problem(item.slug); } catch (e) { throw new GuardError('upstream', 'LeetCode is unavailable right now: ' + (e.code || e.message)); }
    guard(!(prob?.isPaidOnly && !ctx.premium), 'premium', 'This problem needs LeetCode Premium.');

    const lang = ctx.lang || 'python3';
    const episodeId = pid('ep');
    const pres = presentProblem(prob, { mode: entry.mode, lang, opaqueTitle: `Problem ${episodeId.slice(3, 7).toUpperCase()}`, titleLeaks: item.title_leaks_pattern === 1 });
    const dir = episodeDir(ctx.home, episodeId);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'solution.' + langExt(lang));
    writeFileSync(file, pres.snippet || '');
    const skill = item.primary_skill;
    const e0 = entry.mode === 'acquisition' && entry.goal !== 'optimize' ? rpsiE0(skill) : 0;
    const timeBoxS = timeBox(P, entry.mode, item.lc_difficulty);
    const lastSessEp = db.prepare('SELECT primary_skill FROM episodes WHERE session_id = ? ORDER BY started_ms DESC LIMIT 1').get(c.sessionId);
    const sameSkillToday = db.prepare('SELECT 1 FROM episodes WHERE session_id = ? AND primary_skill = ?').get(c.sessionId, skill);
    const lastSkillEp = db.prepare('SELECT MAX(closed_ms) AS t FROM episodes WHERE primary_skill = ? AND closed_ms IS NOT NULL').get(skill)?.t;
    const g = db.prepare("SELECT mu, var FROM ability WHERE component = 'global'").get() || { mu: P.ability_prior_mu, var: P.ability_prior_sd ** 2 };
    const s = skill ? db.prepare('SELECT mu, var FROM ability WHERE component = ?').get(skill) : null;
    const eligibleSkills = db.prepare(`SELECT COUNT(*) AS n FROM skill_state ss JOIN skills k ON k.skill_id = ss.skill_id
                                       WHERE k.in_scope = 1 AND ss.level IN ('learned','retained','transferable')`).get().n;
    const labelsShown = pres.labels_shown.includes('title') && item.title_leaks_pattern === 1 ? 1 : 0;
    const startedPayload = {
      planned_item_id: entry.planned_item_id, mode: entry.mode, format: 'solve', goal: entry.goal, slug: item.slug, sanitized: pres.sanitized ? 1 : 0,
      labels_shown: labelsShown, interleaved: !lastSessEp || (lastSessEp.primary_skill !== skill && !sameSkillToday) ? 1 : 0,
      unseen_at_start: exposure ? 0 : 1, item_gap_days: exposure ? (now() - exposure.last_seen_ms) / DAY_MS : null,
      skill_gap_days: lastSkillEp ? (now() - lastSkillEp) / DAY_MS : null, primary_skill: skill, e0, time_box_s: timeBoxS,
      workspace_path: file, lang, transform_kc: entry.transform_kc ?? null, eligible_skills: eligibleSkills, simulation: ctx.simulation ? 1 : 0, ...inSessionTag(),
      pred: { p: successProb(g.mu + (s ? s.mu : 0), item.b_rating, item.b_sd), b: item.b_rating, b_sd: item.b_sd, model_version: 'shadow-glicko-1' },
      plan_reason: entry.reason, problem_hash: sha256(String(prob?.content || '')), starter_hash: sha256(pres.snippet || ''),
      target_signature: signatureLines(pres.snippet),
    };
    emit(c, 'episode_started', startedPayload, { episode_id: episodeId, slug: item.slug });
    await fingerprintReferences(episodeId, item.slug, lang);
    return result({ episode_id: episodeId }, {
      mode: entry.mode, format: 'solve', goal: entry.goal,
      title: pres.title, statement: pres.statement_md, starter_code: pres.snippet, difficulty: pres.difficulty,
      workspace_file: file, time_box_min: Math.round(timeBoxS / 60),
      entry_scaffold: e0 > 0 ? `An entry scaffold (rung ${e0}) is released after the learner's plan is recorded.` : null,
      note: entry.goal === 'optimize' ? 'The learner has an accepted slower approach on this problem. A faster approach exists; they derive it. Do not name or hint at it.' : undefined,
    });
  }

  /** Rule R-PSI (DESIGN §2.4), computed in code from the learner's state on the item's primary skill. */
  function rpsiE0(skill) {
    if (!skill) return 0;
    const st = db.prepare('SELECT * FROM skill_state WHERE skill_id = ?').get(skill);
    const diag = db.prepare(`SELECT * FROM episodes WHERE primary_skill = ? AND mode = 'diagnostic' AND closed_ms IS NOT NULL ORDER BY closed_ms DESC LIMIT 1`).get(skill);
    const viable = diag ? diagnosticViable(diag, skill) : false;
    const lastAcq = db.prepare(`SELECT * FROM episodes WHERE primary_skill = ? AND mode = 'acquisition' AND closed_ms IS NOT NULL ORDER BY closed_ms DESC LIMIT 1`).get(skill);
    if ((!st || st.level === 'unseen' || (diag && !viable)) && !(st && st.n_indep_ac > 0) && !lastAcq) return viable ? 0 : 4;
    if (!lastAcq) return 0;
    if (['revealed', 'abandoned', 'timeout'].includes(lastAcq.outcome)) return Math.min(4, Math.max(3, lastAcq.e0 + 1));
    if (['solved', 'solved_unconsolidated'].includes(lastAcq.outcome) && lastAcq.max_hint_rung <= lastAcq.e0) return Math.max(0, lastAcq.e0 - 1);
    return lastAcq.e0;
  }

  /** A first step is viable iff the learner's verbatim plan names a lexicon term of the skill, or a run/submit passed >= 1 test. */
  function diagnosticViable(ep, skill) {
    const evs = episodeEvents(db, ep.episode_id);
    if (evs.some((e) => (e.type === 'run_result' || e.type === 'submission') && (e.payload.passed ?? 0) >= 1)) return true;
    const plan = evs.find((e) => e.type === 'commitment' && e.payload.verbatim);
    if (!plan) return false;
    const terms = [];
    for (const r of db.prepare(`SELECT aliases FROM kc WHERE kc_id = ? OR parent_id = ?`).all('skill.' + skill, 'skill.' + skill)) {
      const a = pj(r.aliases, {});
      terms.push(...(a.en || []), ...(a.zh || []));
    }
    const t = String(plan.payload.text).toLowerCase();
    return terms.some((x) => x.length >= 3 && t.includes(String(x).toLowerCase()));
  }

  async function fingerprintReferences(episodeId, slug, lang) {
    try {
      const list = await up.listSolutions(slug, lang, 3);
      for (const s of (list || []).slice(0, 3)) {
        const art = await up.getSolution(s.topicId);
        const blocks = extractCodeBlocks(String(art?.content || ''));
        const hashes = [...new Set(blocks.flatMap((b) => fingerprint(b.code)))];
        if (hashes.length) {
          db.prepare('INSERT OR REPLACE INTO reference_fp (episode_id, source, fp_hashes, created_ms) VALUES (?, ?, ?, ?)')
            .run(episodeId, 'community:' + s.topicId, JSON.stringify(hashes), now());
        }
      }
    } catch { /* fewer references: the detector still has the other features */ }
  }

  function startCheck(entry, c) {
    const t = templateById(db, entry.template_id);
    guard(t, 'unknown_check', 'Unknown check template.');
    const inst = instantiate(t, entry.seed, checkCtx(db));
    const episodeId = pid('ep');
    emit(c, 'episode_started', {
      planned_item_id: entry.planned_item_id, mode: 'retrieval', format: 'check', goal: 'solve', slug: null, template_id: t.id, seed: entry.seed,
      node: entry.node, sanitized: 1, labels_shown: 0, interleaved: 1, unseen_at_start: 1, e0: 0, time_box_s: t.time_box_s || 240,
      simulation: ctx.simulation ? 1 : 0, ...inSessionTag(), plan_reason: entry.reason, form: t.form,
    }, { episode_id: episodeId });
    return result({ episode_id: episodeId }, { mode: 'retrieval', format: 'check', form: t.form, prompt: inst.prompt, time_box_min: Math.round((t.time_box_s || 240) / 60) });
  }

  // ------------------------------------------------------------------ record

  async function record(args, c) {
    const ep = requireEpisode(args);
    const hasSE = hasSelfExplanation(ep.episode_id);
    guard(recordLegal(ep, args.kind, { hasSelfExplanation: hasSE }), 'phase', `record(kind=${args.kind}) is not legal in ${ep.phase}.`);
    const v = verbatim(c, args.text, ep.phase_event_id);
    const learnerOnly = ['plan', 'failure_prediction', 'check_answer', 'link', 'check_dispute', 'recall_answer'];
    if (!v.verbatim && learnerOnly.includes(args.kind)) {
      throw new GuardError('not_verbatim', "This must be the learner's own words, typed by them since this step began. Ask them to type it.");
    }
    const base = { text: args.text, verbatim: v.verbatim, matched_message_ref: v.message_event_id };
    const o = { episode_id: ep.episode_id, slug: ep.slug, actor: 'learner', capture: 'relayed' };

    if (args.kind === 'plan') {
      // The confidence must be parsed from the same learner message that holds the plan.
      const withConf = v.matches.find((m) => {
        const p = parseConfidence(m.text);
        return p !== null && typeof args.confidence === 'number' && Math.abs(p - args.confidence) < 0.005;
      });
      guard(withConf, 'confidence', 'Ask the learner for a confidence (e.g. "70%") in the same message as their plan; the number must be the one they typed.');
      const parsed = parseConfidence(withConf.text);
      emit(c, 'commitment', { ...base, matched_message_ref: withConf.event_id, confidence: parsed }, o);
      if (ep.e0 > 0) return result(ep, { entry_scaffold: await releaseScaffold(ep, c) });
      return result(ep);
    }
    if (args.kind === 'failure_prediction') {
      emit(c, 'explanation', { ...base, kind: 'failure_prediction' }, o);
      return result(ep, { failing_case: await releaseFailingCase(ep) });
    }
    if (args.kind === 'self_explanation' || args.kind === 'restatement') {
      let contrast;
      let contrastShown = null;
      if (args.kind === 'self_explanation' && v.verbatim && !hasSE && ep.phase === 'CONSOLIDATING' && ep.mode === 'acquisition') {
        const acSub = acSubmission(ep);
        const att = acSub ? db.prepare(`SELECT json_extract(payload, '$.approach_id') AS a FROM events WHERE type = 'approach_attributed'
                                        AND json_extract(payload, '$.submission_event_id') = ?`).get(acSub.event_id)?.a : null;
        const cf = contrastFor(db, ep.slug, att || null);
        contrast = cf.contrast;
        contrastShown = cf.contrast ? cf.contrast.approach_id : null;
      }
      emit(c, 'explanation', { ...base, kind: args.kind, contrast_shown: contrastShown }, o);
      return result(ep, contrast !== undefined ? { contrast_approach: contrast } : {});
    }
    if (args.kind === 'check_answer') return checkAnswer(ep, args, v, c, o);
    if (args.kind === 'check_dispute') { emit(c, 'check_dispute', base, o); return result(ep, { noted: 'The dispute is recorded and audited outside the session; the grade stands.' }); }
    if (args.kind === 'link') return recordLink(ep, args, v, c, o);
    if (args.kind === 'recall_answer') {
      const index = buildAliasIndex(aliasNodes(db));
      const norm = args.text.toLowerCase();
      const hit = [...index].find(([a, ids]) => a.length >= 3 && norm.includes(a) && ids.includes('skill.' + ep.primary_skill));
      emit(c, 'recall_answer', { ...base, pattern_id: hit ? 'skill.' + ep.primary_skill : null, correct: Boolean(hit) }, o);
      return result(ep, { correct: Boolean(hit) });
    }
    throw new GuardError('kind', 'Unknown kind.');
  }

  const acSubmission = (ep) => db.prepare(`SELECT event_id FROM events WHERE episode_id = ? AND type = 'submission'
                                           AND json_extract(payload, '$.verdict') = 'AC' ORDER BY event_id LIMIT 1`).get(ep.episode_id);

  // Worked examples are curated on the technique node and covered by the catalog audit (KNOWLEDGE §3.5).
  // None is fetched at run time: a community solution is unvetted, and the upstream may be down.
  async function releaseScaffold(ep, c) {
    const examples = ep.e0 >= 4 ? workedExamplesFor(db, ep.slug, 2, ctx.learnerUuid) : [];
    const sc = entryScaffold(db, ep.slug, ep.e0, examples.length);
    emit(c, 'hint_given', { rung: sc.rung, source: 'entry_scaffold', worked_example_slugs: examples.map((e) => e.slug), worked_example_ids: examples.map((e) => e.id) },
      { episode_id: ep.episode_id, slug: ep.slug });
    return { ...sc, worked_examples: examples.map(presentExample) };
  }

  async function releaseFailingCase(ep) {
    const last = db.prepare(`SELECT event_id, payload FROM events WHERE episode_id = ? AND type = 'submission' AND json_extract(payload, '$.verdict') <> 'AC'
                             ORDER BY event_id DESC LIMIT 1`).get(ep.episode_id);
    if (!last) return null;
    if (withheld.has(last.event_id)) return withheld.get(last.event_id);
    const p = pj(last.payload, {});
    if (!p.submission_id) return null;
    try { const v = await up.submissionReport(p.submission_id); return v.failing || null; } catch { return null; }
  }

  function checkAnswer(ep, args, v, c, o) {
    const t = templateById(db, ep.template_id);
    const graded = db.prepare(`SELECT 1 FROM events WHERE episode_id = ? AND type = 'check_answer' AND json_extract(payload, '$.graded') = 1`).get(ep.episode_id);
    if (graded) {
      emit(c, 'check_answer', { ...v, text: args.text, graded: false, template_id: t.id, seed: ep.check_seed }, o);
      return result(ep, { graded: false, note: 'Only the first answer is graded.' });
    }
    const g = grade(t, ep.check_seed, args.text, { ...checkCtx(db), aliasIndex: buildAliasIndex(aliasNodes(db)), node: (id) => kcRow(db, id) });
    if (g.status === 'unparseable') throw new GuardError('unparseable', 'That answer could not be read in the form the check asks for; ask the learner for one answer in that form.');
    if (g.status === 'ambiguous') {
      emit(c, 'check_answer', { text: args.text, verbatim: true, matched_message_ref: v.message_event_id, graded: false, status: 'ambiguous', template_id: t.id, seed: ep.check_seed }, o);
      // A trace written as a table or one line per pass is not a second candidate: say which form to send (templates#FT-3).
      const note = t.answer_parse === 'int_pair_list'
        ? 'The answer could not be read as one list of (lo, hi) pairs followed by the final lo. Ask the learner to send it again as bracketed pairs and then the final lo, leaving out mid and any other numbers; do not correct or complete the answer for them.'
        : 'The answer contains more than one candidate; ask the learner for a single answer.';
      return result(ep, { graded: false, ambiguous: true, note });
    }
    const inst = instantiate(t, ep.check_seed, checkCtx(db));
    const startedNode = episodeEvents(db, ep.episode_id).find((e) => e.type === 'episode_started')?.payload.node;
    const badge = checkNodes(t, ep.check_seed);
    emit(c, 'check_answer', {
      text: args.text, verbatim: true, matched_message_ref: v.message_event_id, template_id: t.id, seed: ep.check_seed, form: t.form,
      parsed_answer: g.parsed, graded: true, status: 'graded', correct: Boolean(g.correct), grader_version: 'checks-1',
      badge_nodes: badge, schedule_nodes: startedNode ? [startedNode] : badge, key_digest: keyDigest(t, inst),
      elapsed_s: Math.round((now() - ep.started_ms) / 1000),
    }, o);
    return result(ep, { correct: Boolean(g.correct), expected: g.expected, rule: g.rule, note: 'Checks give badges, never levels.' });
  }

  function recordLink(ep, args, v, c, o) {
    const index = buildAliasIndex(aliasNodes(db));
    const text = args.text;
    const norm = text.toLowerCase();
    const named = new Set();
    for (const [alias, ids] of index) if (alias.length >= 3 && norm.includes(alias)) for (const id of ids) named.add('kc:' + id);
    for (const it of db.prepare('SELECT slug, title FROM items').all()) {
      if (it.slug === ep.slug) continue;
      if (norm.includes(it.title.toLowerCase()) || norm.includes(it.slug)) named.add('item:' + it.slug);
    }
    const acSub = acSubmission(ep);
    const attPayload = acSub ? db.prepare(`SELECT payload FROM events WHERE type = 'approach_attributed' AND json_extract(payload, '$.submission_event_id') = ?`).get(acSub.event_id) : null;
    const cores = new Set();
    const aps = approachesFor(db, ep.slug, { simulation: true });
    const attId = attPayload ? pj(attPayload.payload, {}).approach_id : null;
    for (const a of aps) if (!attId || attId === 'UNKNOWN' || a.approach_id === attId) a.core_all.forEach((n) => cores.add(n));
    const links = [];
    const unexposed = [];
    const feedback = [];
    let i = 0;
    for (const ref of [...named].sort()) {
      const id = `${ep.episode_id}:${i++}`;
      if (ref.startsWith('item:')) {
        const slug = ref.slice(5);
        const seen = db.prepare('SELECT 1 FROM item_exposure WHERE slug = ?').get(slug);
        const theirCores = new Set(approachesFor(db, slug, { simulation: true }).flatMap((a) => a.core_all));
        const shared = [...cores].filter((n) => theirCores.has(n));
        links.push({ link_id: id, to_ref: ref, status: shared.length ? 'supported' : 'unsupported' });
        if (!seen) { unexposed.push(slug); feedback.push({ to: 'a problem you named', result: 'noted' }); continue; }
        const title = itemRow(db, slug)?.title;
        feedback.push({ to: title, result: shared.length ? 'supported' : 'unsupported', shared: shared.length ? kcRow(db, shared[0])?.name : undefined });
      } else {
        const node = ref.slice(3);
        const supported = cores.has(node) || [...cores].some((cn) => db.prepare(`SELECT 1 FROM kc_edge WHERE (from_kc = ? AND to_kc = ?) OR (from_kc = ? AND to_kc = ?)`).get(cn, node, node, cn));
        links.push({ link_id: id, to_ref: ref, status: supported ? 'supported' : 'unsupported' });
        const k = kcRow(db, node);
        feedback.push({ to: k?.name, result: supported ? 'supported' : 'unsupported', shared: supported ? k?.content?.summary : undefined });
      }
    }
    emit(c, 'link_recorded', { text, verbatim: true, matched_message_ref: v.message_event_id, from_ref: 'item:' + ep.slug, links, named_unexposed: unexposed }, o);
    return result(ep, { links: feedback, note: links.length ? 'Links are the learner\'s own map edges; they are never evidence.' : 'No catalog node or problem title was recognised in that answer.' });
  }

  // ------------------------------------------------------------------ request_hint

  async function request_hint(args, c) {
    const ep = requireEpisode(args);
    guard(ep.format === 'solve', 'format', 'Hints exist only for solve episodes.');
    guard(ep.mode !== 'diagnostic', 'diagnostic', 'Diagnostics give no hints beyond L0.');
    guard(['ATTEMPTING', 'FAILURE_ANALYSIS'].includes(ep.phase), 'phase', 'A plan with confidence comes first, and hints end at Accepted.');
    const tok = token(c, 'hint_requested', ['hint_given']);
    guard(tok, 'no_learner_request', 'Hints are released only after the learner asked for one in their own message.');
    const v = verbatim(c, args.tried, ep.phase_event_id);
    guard(v.verbatim, 'not_verbatim', "`tried` must be the learner's own account of what they tried.");
    const hints = episodeEvents(db, ep.episode_id).filter((e) => e.type === 'hint_given');
    const last = hints[hints.length - 1];
    const k = Math.max(ep.e0, ep.max_hint_rung, 0);
    const rung = k + 1;
    guard(rung <= 4, 'max_rung', 'No hint rung is left; the solution is available only through reveal.');
    if (last && last.payload.tried) {
      const a = new Set(textTokens(last.payload.tried));
      const b = textTokens(args.tried);
      const overlap = b.length ? b.filter((x) => a.has(x)).length / b.length : 1;
      guard(overlap < 0.9, 'repeat_tried', 'Ask what the learner tried since the last hint.');
    }
    const sinceMs = last ? last.ts_ms : (db.prepare(`SELECT ts_ms FROM events WHERE episode_id = ? AND type = 'commitment' ORDER BY event_id LIMIT 1`).get(ep.episode_id)?.ts_ms ?? ep.started_ms);
    const waited = (now() - sinceMs) / 1000 >= P.hint_min_delay_s[rung];
    const failKind = P.hint_unlock_by_failure[rung];
    const lastNorm = last ? last.payload.norm_at_grant : null;
    const failedSince = (type) => db.prepare(`SELECT payload FROM events WHERE episode_id = ? AND type = ? AND ts_ms > ?`).all(ep.episode_id, type, sinceMs)
      .map((r) => pj(r.payload, {})).some((p) => p.verdict && p.verdict !== 'AC' && p.norm_hash && p.norm_hash !== lastNorm);
    let unlocked = waited || (failKind && failedSince(failKind === 'run' ? 'run_result' : 'submission'));
    if (rung === 4 && P.hint_l4_needs_failed_submit) unlocked = waited && failedSince('submission');
    guard(unlocked, 'not_yet', `The next hint unlocks after more time on the problem${failKind ? ` or a new failed ${failKind} on changed code` : ''}.`);
    const prob = await problem(ep.slug).catch(() => null);
    let content;
    let sibling = null;
    let exampleId = null;
    let dropped = null;
    if (rung === 4) {
      const ex = workedExamplesFor(db, ep.slug, 1, ctx.learnerUuid)[0] || null;
      sibling = ex?.slug || null;
      exampleId = ex?.id || null;
      content = { rung, source: ex ? 'curated' : 'rung_spec', worked_example: ex ? presentExample(ex) : null,
        subgoals: targetNode(db, ep.slug)?.content?.subgoals || [], must_not: RUNG_SPECS[4].must_not,
        instructions: ex ? 'Present the worked example with its subgoal labels, then ask the learner to map each step onto their problem.'
          : 'No curated worked example exists for this technique. Do not improvise one: offer the subgoal skeleton again and ask which subgoal is blocking.' };
    } else {
      ({ official_hint_dropped: dropped = null, ...content } = rungContent(db, ep.slug, rung, prob));
    }
    const ws = readWorkspace(ep);
    emit(c, 'hint_given', { rung, source: content.source, token_event_id: tok, sibling_slug: sibling, tried: args.tried, norm_at_grant: ws.norm,
      worked_example_slugs: sibling ? [sibling] : [], ...(exampleId ? { worked_example_ids: [exampleId] } : {}), ...(dropped ? { official_hint_dropped: dropped } : {}) },
      { episode_id: ep.episode_id, slug: ep.slug });
    return result(ep, { hint: content, rung_spec: RUNG_SPECS[rung] });
  }

  // ------------------------------------------------------------------ run / submit

  function rateLimit(ep, { submit = false } = {}) {
    const last = db.prepare(`SELECT MAX(ts_ms) AS t FROM events WHERE type IN ('run_result','submission')`).get().t;
    guard(!last || now() - last >= P.judge_min_interval_s * 1000, 'rate_limit', 'Wait a few seconds between judge calls.');
    if (submit) {
      const n = db.prepare(`SELECT COUNT(*) AS n FROM events WHERE type = 'submission' AND ts_ms > ?`).get(now() - 3_600_000).n;
      guard(n < P.submits_per_hour, 'rate_limit', 'The hourly submission limit is reached.');
    }
  }

  async function run(args, c) {
    const ep = requireEpisode(args);
    guard(ep.format === 'solve', 'format', 'Nothing to run in this episode.');
    guard(['ATTEMPTING', 'FAILURE_ANALYSIS', 'CONSOLIDATING'].includes(ep.phase), 'phase', 'Record the plan and confidence first.');
    rateLimit(ep);
    const ws = readWorkspace(ep);
    guard(ws.code.trim().length > 0, 'empty', 'The solution file is empty.');
    let v;
    try { v = await up.runCode({ slug: ep.slug, lang: ep.lang, code: ws.code, input: args.input }); } catch (e) { throw new GuardError('upstream', 'The judge is unavailable: ' + (e.code || e.message)); }
    emit(c, 'run_result', { verdict: v.status, passed: v.passed ?? null, total: v.total ?? null, ws_sha256: ws.sha, norm_hash: ws.norm, custom_input: Boolean(args.input) },
      { episode_id: ep.episode_id, slug: ep.slug, actor: 'judge', capture: 'observed' });
    return result(ep, { verdict: scrubVerdict(v) });
  }

  async function submit(args, c) {
    const ep = requireEpisode(args);
    guard(ep.format === 'solve', 'format', 'Nothing to submit in this episode.');
    guard(ep.phase !== 'PRESENTED', 'no_commitment', 'Record the plan and confidence first.');
    guard(ep.phase !== 'FAILURE_ANALYSIS', 'predict_first', "Record the learner's predicted cause of the last failure first.");
    guard(ep.phase !== 'CONSOLIDATING', 'after_ac', 'This episode is already Accepted; a further submit needs a new episode.');
    guard(ep.phase === 'ATTEMPTING', 'phase', 'Submitting is not possible in this phase.');
    rateLimit(ep, { submit: true });
    await reconcilePending(ep, c);
    const ws = readWorkspace(ep);
    guard(ws.code.trim().length > 0, 'empty', 'The solution file is empty.');
    const prev = db.prepare(`SELECT json_extract(payload, '$.ws_sha256') AS h FROM events WHERE episode_id = ? AND type = 'submission' ORDER BY event_id DESC LIMIT 1`).get(ep.episode_id);
    guard(!prev || prev.h !== ws.sha, 'unchanged', 'The file is identical to the previous submission.');
    // Copy-from-tutor: containment of the file in code the assistant emitted this episode.
    const emitted = new Set(db.prepare('SELECT fp_hashes FROM tutor_code_fp WHERE episode_id = ?').all(ep.episode_id).flatMap((r) => pj(r.fp_hashes, [])));
    const fp = fingerprint(ws.code);
    const cont = emitted.size ? containment(fp, [...emitted]) : 0;
    const feats = ep.lang === 'python3' || ep.lang === 'python' ? await extract(ws.code, { entry: null }).catch(() => null) : null;
    let v;
    try { v = await up.submit({ slug: ep.slug, lang: ep.lang, code: ws.code }); } catch (e) { throw new GuardError('upstream', 'The judge is unavailable: ' + (e.code || e.message) + '. The submission may exist on LeetCode; it is reconciled on the next call.'); }
    const sub = emit(c, 'submission', submissionPayload(v, ws, cont), { episode_id: ep.episode_id, slug: ep.slug, actor: 'judge', capture: 'observed' });
    if (v.status !== 'PENDING') attributeSubmission(ep, sub, feats, c);
    else pendingFeatures.set(String(v.submission_id), feats);
    const fresh = epById(ep.episode_id);
    if (v.status === 'AC') return result(fresh, { verdict: 'AC', runtime_ms: v.runtime_ms ?? null, next: 'Consolidate: ask the learner the consolidation questions.' });
    if (v.status === 'PENDING') return result(fresh, { verdict: 'PENDING', note: 'The judge has not finished; the verdict is reconciled on the next call.' });
    withheld.set(sub.event_id, v.failing || null);
    return result(fresh, { verdict: v.status, passed: v.passed ?? null, total: v.total ?? null, note: 'The failing case is released after the learner records their predicted cause.' });
  }
  const pendingFeatures = new Map();

  function submissionPayload(v, ws, cont) {
    return {
      verdict: v.status, passed: v.passed ?? null, total: v.total ?? null, error_class: v.error_class ?? null, runtime_ms: v.runtime_ms ?? null,
      failing_case_digest: v.failing ? sha256(JSON.stringify(v.failing)) : null, ws_sha256: ws.sha, norm_hash: ws.norm,
      provenance_snapshot: { containment: Number(cont.toFixed(3)) }, submission_id: v.submission_id ?? null,
    };
  }

  function attributeSubmission(ep, sub, feats, c) {
    const payload = {
      submission_event_id: sub.event_id, slug: ep.slug, extractor_version: feats?.extractor_version ?? null, ok: Boolean(feats?.ok),
      features: feats?.ok ? feats.features : null, simulation: Boolean(ctx.simulation), catalog_version: catalogStatus(db)?.catalog_version ?? null,
      vocabulary: SIGNATURE_VOCAB,
    };
    emit(c, 'approach_attributed', payload, { episode_id: ep.episode_id, slug: ep.slug });
  }

  async function reconcilePending(ep, c) {
    const pend = db.prepare(`SELECT event_id, payload FROM events WHERE episode_id = ? AND type = 'submission' AND json_extract(payload, '$.verdict') = 'PENDING'`).all(ep.episode_id);
    for (const r of pend) {
      const p = pj(r.payload, {});
      const done = db.prepare(`SELECT 1 FROM events WHERE episode_id = ? AND type = 'submission' AND json_extract(payload, '$.submission_id') = ? AND json_extract(payload, '$.verdict') <> 'PENDING'`).get(ep.episode_id, p.submission_id);
      if (done || !p.submission_id) continue;
      try {
        const v = await up.submissionReport(p.submission_id);
        if (v.status === 'PENDING') continue;
        const sub = emit(c, 'submission', { ...submissionPayload(v, { sha: p.ws_sha256, norm: p.norm_hash }, p.provenance_snapshot?.containment ?? 0), reconciled: true },
          { episode_id: ep.episode_id, slug: ep.slug, actor: 'judge', capture: 'observed' });
        attributeSubmission(ep, sub, pendingFeatures.get(String(p.submission_id)) || null, c);
      } catch { /* try again next call */ }
    }
  }

  // ------------------------------------------------------------------ reveal

  async function reveal(args, c) {
    const ep = requireEpisode(args);
    guard(ep.format === 'solve' && ['ATTEMPTING', 'FAILURE_ANALYSIS'].includes(ep.phase), 'phase', 'A reveal is possible only during an attempt.');
    const tok = token(c, 'reveal_requested', ['reveal']);
    guard(tok, 'no_learner_request', 'The solution is shown only after the learner asked for it in their own words.');
    const started = episodeEvents(db, ep.episode_id).find((e) => e.type === 'episode_started').payload;
    const failedReal = db.prepare(`SELECT payload FROM events WHERE episode_id = ? AND type = 'submission'`).all(ep.episode_id)
      .map((r) => pj(r.payload, {})).some((p) => p.verdict && !['AC', 'CE', 'PENDING'].includes(p.verdict) && p.ws_sha256 !== started.starter_hash);
    const elapsed = now() - ep.started_ms >= ep.time_box_s * 1000;
    guard(failedReal || elapsed, 'not_unlocked', 'The solution unlocks after one failed submission of a compiling, changed file, or when the time box ends.');
    let list;
    let art = null;
    try {
      list = await up.listSolutions(ep.slug, ep.lang, 3);
      art = list && list[0] ? await up.getSolution(list[0].topicId) : null;
    } catch (e) { throw new GuardError('upstream', 'LeetCode could not serve a solution: ' + (e.code || e.message)); }
    emit(c, 'reveal', { topic_id: art?.topicId ?? list?.[0]?.topicId ?? null, token_event_id: tok, learner_confirmed: true }, { episode_id: ep.episode_id, slug: ep.slug });
    const node = targetNode(db, ep.slug);
    return result(ep, {
      solution: art ? { title: art.title, content: art.content } : null,
      subgoals: node?.content?.subgoals || [],
      next: 'Ask the learner to restate the key idea in their own words, then close with reason "revealed". A fresh re-solve is scheduled.',
    });
  }

  // ------------------------------------------------------------------ close_episode

  async function close_episode(args, c) {
    const ep = requireEpisode(args);
    const evs = episodeEvents(db, ep.episode_id);
    const r = args.reason;
    let tok = null;
    if (r === 'ac') {
      if (ep.format === 'recall') guard(evs.some((e) => e.type === 'recall_answer'), 'no_answer', 'Record the recall answer first.');
      else guard(ep.format === 'solve' && evs.some((e) => e.type === 'submission' && ac(e.payload.verdict)), 'no_ac', 'reason=ac needs an Accepted submission in this episode.');
    } else if (r === 'answered') guard(ep.format === 'check' && evs.some((e) => e.type === 'check_answer' && e.payload.graded), 'no_answer', 'reason=answered needs a graded check answer.');
    else if (r === 'revealed') guard(evs.some((e) => e.type === 'reveal'), 'no_reveal', 'Nothing was revealed.');
    else if (r === 'parked') { tok = token(c, 'abandon_requested', ['episode_closed']); guard(tok, 'no_learner_request', 'Parking needs the learner to say so in their own words.'); }
    else if (r === 'seen_before') {
      const msgs = learnerMessagesSince(db, c.sessionId, evs[0]?.event_id ?? 0);
      guard(msgs.some((m) => classifyIntents(m.text).seen_before), 'no_learner_request', 'The learner must say themselves that they have seen this problem.');
    } else if (r === 'no_first_step') guard(ep.mode === 'diagnostic', 'mode', 'no_first_step is for diagnostics only.');
    else if (r === 'timeout') guard(now() - ep.started_ms >= ep.time_box_s * 1000, 'not_yet', 'The time box has not ended.');
    else throw new GuardError('reason', 'Unknown reason.');
    if (ep.format === 'solve') await auditEpisodeSpan(db, ctx, { episode: ep, sessionId: c.sessionId, source: SRC.tutor });
    const before = levelsOf(db);
    emit(c, 'episode_closed', { reason: r, by: 'tool', token_event_id: tok }, { episode_id: ep.episode_id, slug: ep.slug });
    const after = epById(ep.episode_id);
    const deltas = diffLevels(before, levelsOf(db));
    resolveIntegrityProbe(after, c);
    const card = after.slug ? db.prepare('SELECT * FROM cards WHERE slug = ?').get(after.slug) : null;
    let followUp = null;
    if (after.approach_id && after.slug && ['solved', 'solved_unconsolidated'].includes(after.outcome)) {
      const t = transformsFor(db, after.slug).find((x) => x.from_approach === after.approach_id);
      // Offered whether or not the faster approach was shown on the item: if it was, the follow-up is practice and its provenance is assisted(contrast).
      if (t) followUp = 'A faster approach exists for this problem; it is offered as a follow-up in a later session.';
    }
    return {
      ok: true, episode_id: after.episode_id, phase: after.phase, allowed_next: allowedNext(null),
      outcome: after.outcome, provenance: after.provenance + (after.hint_level ? `:${after.hint_level}` : '') + (after.assisted_reason ? `(${after.assisted_reason})` : ''),
      predicted_vs_actual: after.confidence_p !== null && after.format === 'solve' ? `stated ${Math.round(after.confidence_p * 100)}% · independent timed solve: ${after.timed_indep_ac ? 'yes' : 'no'}` : null,
      next_retest_days: card ? Math.round(card.interval_days * 10) / 10 : null,
      level_changes: deltas,
      check: after.format === 'check' ? { correct: Boolean(after.check_correct), note: 'Checks give badges, never levels.' } : undefined,
      follow_up: followUp,
    };
  }

  function resolveIntegrityProbe(ep, c) {
    const pi = ep.planned_item_id ? db.prepare('SELECT reason FROM plan_items WHERE planned_item_id = ?').get(ep.planned_item_id) : null;
    if (!pi || !pi.reason.startsWith('integrity:hyp:')) return;
    const hypId = pi.reason.slice('integrity:hyp:'.length);
    const ok = ep.format === 'check' ? ep.check_correct === 1 : ep.timed_indep_ac === 1;
    if (['parked', 'seen_before', 'abandoned'].includes(ep.outcome)) return;
    emit(c, 'hypothesis_resolved', { hyp_id: hypId, status: ok ? 'discarded' : 'confirmed', cites_event_ids: [] });
  }

  // ------------------------------------------------------------------ note_hypothesis

  function note_hypothesis(args, c) {
    const nodeOk = args.node.startsWith('skill.') ? db.prepare('SELECT 1 FROM skills WHERE skill_id = ?').get(args.node.slice(6)) : kcRow(db, args.node);
    guard(nodeOk, 'unknown_node', 'Use a catalog node id: skill.<id> or a KC id such as ds.binary-heap.');
    guard(String(args.statement).length <= 280, 'too_long', 'At most 280 characters.');
    const cites = args.cites || [];
    if (args.kind === 'misconception') {
      const ok = cites.some((u) => {
        const e = db.prepare('SELECT type, payload FROM events WHERE event_uuid = ?').get(u);
        if (!e) return false;
        const p = pj(e.payload, {});
        return (e.type === 'submission' && p.verdict && p.verdict !== 'AC') || (e.type === 'check_answer' && p.graded && !p.correct);
      });
      guard(ok, 'no_cite', 'A misconception must cite a failing submission or an incorrect check answer (event uuid).');
    }
    const hypId = pid('hyp');
    emit(c, 'hypothesis_noted', { hyp_id: hypId, node_id: args.node, kind: args.kind, statement: args.statement, cites_event_ids: cites,
      expires_ms: now() + P.hypothesis_ttl_days * DAY_MS }, { actor: 'agent', capture: 'relayed' });
    return result(null, { hyp_id: hypId, note: 'Noted. It only schedules a later probe; it is never evidence and expires in 14 days.' });
  }

  // ------------------------------------------------------------------ dispatch

  async function auth_refresh(_args, c) {
    guard(c.attested, 'no_attestation', 'Reconnecting requires an attested tool call.');
    if (ctx.simulation) return { ok: true, status: 'simulation' };
    try {
      const status = await up.userStatus();
      return { ok: true, status: status.isSignedIn ? 'signed_in' : 'auth_required' };
    } catch (e) {
      return { ok: true, status: e.code === 'auth' ? 'auth_required' : 'unavailable' };
    }
  }

  const HANDLERS = { auth_refresh, session_plan, start_episode, record, request_hint, run, submit, reveal, close_episode, note_hypothesis };

  async function onCall(name, rawArgs = {}) {
    const args = { ...rawArgs };
    const att = consumeAttestation(db, args._attest, { nowMs: now(), maxAgeS: P.attest_max_age_s });
    delete args._attest;
    if (deps.launchFor) {
      // In-session: the launch comes only from the hook-written attestation row, never from the call's arguments.
      const r = deps.launchFor(att);
      ctx.launch = r.ok ? r.launch : null;
      ctx.launchOk = Boolean(r.ok);
      ctx.simulation = Boolean(r.ok && r.launch.simulation);
      if (!r.ok) return { ok: false, code: 'no_launch', reason: r.reason || 'leetcode-learn learn mode is off in this session. The learner turns it on by typing /leetcode-learn:learn in a fresh session.', phase: null, allowed_next: [] };
    }
    const sessionId = att.sessionId || ctx.launch?.session_id || 'unbound';
    const c = { sessionId, attested: att.attested };
    if (!ctx.launchOk) {
      return { ok: false, code: 'no_launch', reason: 'leetcode-learn runs only inside `learnctl study`. Start with `learnctl study`.', phase: null, allowed_next: [] };
    }
    if (!HANDLERS[name]) return { ok: false, code: 'unknown_tool', reason: 'Unknown tool.', phase: null, allowed_next: [] };
    const dispatch = async () => {
      try {
        clockTick(c);
        return await HANDLERS[name](args, c);
      } catch (e) {
        if (!(e instanceof GuardError)) throw e;
        const open = openEp();
        try { emit(c, 'guard_denied', { guard: e.code, reason: e.reason, tool: name }, { episode_id: open?.episode_id ?? null, slug: open?.slug ?? null }); } catch { /* best effort */ }
        return { ok: false, code: e.code, reason: e.reason, phase: open?.phase ?? null, allowed_next: allowedNext(open, { hasSelfExplanation: open ? hasSelfExplanation(open.episode_id) : false }), ...e.extra };
      }
    };
    return deps.recovery ? deps.recovery.run(ctx.launch, sessionId, dispatch) : dispatch();
  }

  return { onCall, tools: toolDefs() };
}

/** Method signature lines of the starter snippet, for the leak detector's target-signature feature. */
export function signatureLines(snippet) {
  return String(snippet || '').split('\n').map((l) => l.trim())
    .filter((l) => /^def\s+\w+\s*\(/.test(l) || /^(public|private|protected)?\s*[\w<>\[\],\s]+\s+\w+\s*\([^)]*\)\s*\{?$/.test(l) && !/^(class|struct|if|for|while|return)\b/.test(l));
}

/** Code normalized for "changed code" checks: comments and blank lines dropped, whitespace collapsed. */
export function normalizeCode(code) {
  return String(code).split('\n').map((l) => l.replace(/#.*$|\/\/.*$/, '').trim()).filter(Boolean).join('\n').replace(/\s+/g, ' ');
}

function levelsOf(db) {
  return new Map(db.prepare('SELECT kc_id, level FROM v_node_level').all().map((r) => [r.kc_id, r.level]));
}

function diffLevels(a, b) {
  const out = [];
  for (const [k, v] of b) if ((a.get(k) || 'unseen') !== v) out.push({ node: k, from: a.get(k) || 'unseen', to: v });
  return out.sort((x, y) => x.node.localeCompare(y.node));
}

export const _test = { normalizeCode, hashInt };
