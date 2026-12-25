// The tutor tools (server/tutor-tools.json). Guards are code; every refusal writes guard_denied
// and returns {ok:false, code, reason, phase, allowed_next}. No tool lets the model write a node, an
// edge, an approach mapping, a node state, provenance or a mastery value.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { appendEvent, episodeEvents, learnerMessagesSince, SRC } from './events.js';
import { tx } from './db.js';
import { lastInRecord, lastSwitch, rebuildFailure, markFailureTold, undatedHistory, unsettledStarts, settleStarts } from './projector.js';
import { failureText } from './learnctl/ops.js';
import { itemRow, kcRow, approachesFor, aliasNodes, templateById, transformsFor, catalogStatus } from './catalog.js';
import { PLUGIN_ROOT, episodeDir, langExt } from './paths.js';
import { timeBox } from './params.js';
import { allowedNext, recordLegal, isOpen } from './phase.js';
import { buildPlan, checkCtx, keyDigest, learnerSummary, servableDueNodes, placementReturnSlugs, historyItems, oldProblems, oldProblemsSaid, eligibleSkills, probeCounts } from './planner.js';
import { rungContent, nextStepContent, entryScaffold, workedExamplesFor, presentExample, contrastFor, targetNode, itemNodes, RUNG_SPECS } from './content.js';
import { successProb, closeReason, carriedHelp, carriedOf, spoilingLeaks, shownUnopened, solvedBefore, visitOnly } from './evidence.js';
import { consumeAttestation } from './session.js';
import { findRequest, messages, openingMessage, solutionRequest, standingRequest, questionSettled, shownSolution, ASK_PLAN } from './requests.js';
import { presentProblem, scrubVerdict } from './sanitize.js';
import { matchLearnerText, parseConfidence, wholeSentence, wordKey } from './verbatim.js';
import { classifyIntents, givesUp } from './intents.js';
import { extractFeatures, SIGNATURE_VOCAB } from './attribution.js';
import { instantiate, grade, giveUp, checkNodes, buildAliasIndex } from './checks/index.js';
import { fingerprint, containment, extractCodeBlocks } from './leak.js';
import { SAME_CODE } from './elsewhere.js';
import { FUNCTION_NAMES } from './function-names.js';
import { normalizeCode, pastedCode, readWorkspace as workspaceOf } from './pasted.js';
import { auditEpisodeSpan } from './audit.js';
import { renderTextMap, mapSnapshot } from './map.js';
import { DAY_MS, daysAfter, GuardError, pid, pj, sha256, hashInt, submittedAtS, agoText } from './util.js';

const MASKED = new Set(['diagnostic', 'retrieval', 'transfer']);
const ac = (v) => v === 'AC';
/** How long a call waits for LeetCode's list of the learner's problems: a start, and a plan. The reading goes on after that. */
const LIST_WAIT_MS = { start: 5000, plan: 30_000 };
/** After a failure the list is left alone for this long. */
const LIST_RETRY_MS = 5 * 60_000;
/** A submission made here may be dated this much earlier or later by LeetCode's clock. */
const CLOCK_SKEW_MS = 10 * 60_000;
/** A sentence for the learner, which the tutor says in their language. */
const both = (en, zh) => `"${en}" / 「${zh}」`;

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
 *   it returns {ok, launch, reason}; without it, ctx.launch/launchOk from start-up hold (isolated launch). listWaitMs: LIST_WAIT_MS for tests
 */
export function createTutor(ctx, deps) {
  const { db } = ctx;
  const P = ctx.params;
  const up = deps.upstream;
  const sleep = deps.sleep || ((ms) => new Promise((done) => { setTimeout(done, ms); }));
  const extract = deps.extract || ((code, o) => extractFeatures(code, o));
  const problems = new Map();      // slug -> problem object, in memory only (never stored)
  const withheld = new Map();      // submission event id -> failing case, in memory only
  const listWaitMs = { ...LIST_WAIT_MS, ...deps.listWaitMs };
  const lists = new Map();         // session id -> how far LeetCode's list was read in it
  let judging = null;              // resolves when the submission that is being judged is stored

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
    const open = openEp();
    const which = open ? ` The open problem has episode_id ${open.episode_id}: use that if they mean it.` : '';
    guard(ep, 'no_episode', 'No such episode.' + which);
    guard(isOpen(ep.phase), 'episode_closed', 'This episode is closed.' + which);
    guard(open && open.episode_id === ep.episode_id, 'not_open_episode', 'Another episode is open.' + which);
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

  const lastMessages = (c, n) => db.prepare(`SELECT event_id, json_extract(payload, '$.text') AS text FROM events
                                             WHERE type = 'learner_message' AND session_id = ? ORDER BY event_id DESC LIMIT ?`).all(c.sessionId, n);

  /**
   * The learner's request for a hint, the solution, a stop or a problem. The tutor decides what a message means and quotes it;
   * code checks that `asked` is one or more whole sentences of the current or previous learner message, and that this
   * message is newer than the one that bought the last thing of the same kind. This proves the words, not the meaning.
   * @param {'hint_given'|'reveal'|'episode_closed'|'episode_started'} kind the event type the request buys
   * @param {string|null} slug  only the same problem counts as the same kind: one sentence can name two problems
   */
  function request(c, asked, kind, slug = null) {
    const spentUpTo = db.prepare(`SELECT MAX(json_extract(payload, '$.ask_event_id')) AS e FROM events WHERE type = ? AND (? IS NULL OR item_slug = ?)`).get(kind, slug, slug).e ?? 0;
    return findRequest(lastMessages(c, P.token_max_turns_back + 1), asked, spentUpTo);
  }

  /** Help asked for before a plan: the request itself is what they said first, so it takes the plan's place. */
  function planFromRequest(ep, c, ask) {
    if (ep.phase !== 'PRESENTED') return;
    emit(c, 'commitment', { text: ask.asked, verbatim: true, matched_message_ref: ask.ask_event_id, confidence: null, asked: ask.asked, by: 'request',
      ...(withheldHelp(ep) ? { opening_help: 'withheld' } : {}) }, { episode_id: ep.episode_id, slug: ep.slug, actor: 'learner', capture: 'relayed' });
  }
  /** A sentence that names several problems opens each of them, one after the other: it stands back to the message that opened the last one. */
  function startRequest(c, asked, slug) {
    const last = db.prepare(`SELECT event_id, json_extract(payload, '$.ask_event_id') AS ask FROM events WHERE type = 'episode_started' AND session_id = ? ORDER BY event_id DESC LIMIT 1`).get(c.sessionId);
    const spentUpTo = db.prepare(`SELECT MAX(json_extract(payload, '$.ask_event_id')) AS e FROM events WHERE type = 'episode_started' AND item_slug = ?`).get(slug).e ?? 0;
    return findRequest(last ? messages(db, c.sessionId, openingMessage(db, c.sessionId, last)) : lastMessages(c, P.token_max_turns_back + 1), asked, spentUpTo);
  }
  const startedOf = (ep) => episodeEvents(db, ep.episode_id).find((e) => e.type === 'episode_started').payload;
  const withheldHelp = (ep) => { const p = startedOf(ep); return p.e0 > 0 && !p.carried; };

  /** An unconsumed intent token written by the UserPromptSubmit hook from one of the last learner turns ("reviews later"). */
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

  const readWorkspace = (ep) => workspaceOf(ctx.home, ep);

  // INV-18: at 2τ with no activity the episode is closed by the clock: abandoned, unless it was solved or the solution was shown (closeReason).
  // What the learner confirmed for the open problem is still carried out: the box may have stood open all that time.
  function clockTick(c, name, args) {
    const ep = openEp();
    if (!ep || (c.attested && ['submit', 'reveal'].includes(name) && args.episode_id === ep.episode_id)) return;
    const last = db.prepare('SELECT MAX(ts_ms) AS t FROM events WHERE episode_id = ?').get(ep.episode_id).t || ep.started_ms;
    if (now() - last >= P.abandon_idle_factor * ep.time_box_s * 1000) {
      emit({ ...c, attested: false }, 'episode_closed', { reason: closeReason(db, ep.episode_id, 'abandoned'), by: 'clock' }, { episode_id: ep.episode_id, slug: ep.slug });
    }
  }

  // ------------------------------------------------------------------ session_plan

  /**
   * Read the learner's LeetCode history: once per session, all of it. `named`: a problem they name is about to open, and
   * they may have worked on it at LeetCode a minute ago, so the first page is read again. Local practice never waits long
   * for it: the reading goes on behind the call, every page is stored when it comes, and after a failure it goes on at the
   * page that failed, some minutes later.
   * @returns {Promise<{signedIn: boolean|null, unread: boolean}>} unread: the list may still name a problem that the record does not know
   */
  async function readHistory(c, { wait = 'plan', named = false } = {}) {
    if (!lists.has(c.sessionId)) lists.set(c.sessionId, { signedIn: null, begun: null, next: 0, end: false, read: false, readAt: -Infinity, retryAt: 0, running: null, slow: false });
    const list = lists.get(c.sessionId);
    const asked = now();
    if (!list.running && asked >= list.retryAt) {
      list.slow = false;
      list.running = readList(c, list, named).finally(() => { list.running = null; });
    }
    // One start waited for this reading already: the next ones do not wait again.
    if (list.running && !(wait === 'start' && list.slow) && !(await within(list.running, listWaitMs[wait]))) list.slow = true;
    return { signedIn: list.signedIn, unread: !list.read || (named && list.readAt < asked) };
  }

  /** Did it end in time? */
  const within = (promise, ms) => new Promise((done) => {
    const timer = setTimeout(done, ms, false);
    promise.then(() => { clearTimeout(timer); done(true); });
  });

  /** It never throws. What it finds is stored for the session `c` that asked, also when that one is over. */
  async function readList(c, list, named) {
    try {
      const st = await up.userStatus();
      list.signedIn = Boolean(st && st.isSignedIn);
      if (!list.signedIn) { // the next sign-in may be another account's
        if (!list.read) Object.assign(list, { begun: null, next: 0, end: false });
        return;
      }
      if (list.read && !named) return;
      list.begun ??= now();
      while (!list.end) {
        const { questions, totalNum, sent } = await listPage(list.next);
        const next = list.next + questions.length;
        const end = !questions.length || (questions.length < 100 && next >= totalNum) || next >= 5000;
        const read = end && now() - list.begun <= 60_000 && !db.prepare("SELECT 1 FROM events WHERE type = 'submission' AND ts_ms >= ?").get(list.begun);
        storeHistory(c, questions, sent, read);
        Object.assign(list, { next, end, ...(read ? { read, readAt: now() } : {}) });
        if (read) return;
      }
      // The list has the newest first. What they worked on since it was read, or while it was being read, moved to the first page.
      const { questions, sent } = await listPage(0);
      storeHistory(c, questions, sent, true);
      Object.assign(list, { read: true, readAt: now() });
    } catch (e) {
      if (e.code === 'auth') list.signedIn = false;
      else list.retryAt = now() + LIST_RETRY_MS;
    }
  }

  /** One page, and how many submissions were made here before it was asked for, by problem. A verdict that is on its way is waited for. */
  async function listPage(offset) {
    await judging;
    const sent = new Map(db.prepare(`SELECT item_slug, COUNT(DISTINCT CAST(json_extract(payload, '$.submission_id') AS TEXT)) AS n FROM events
                                     WHERE type = 'submission' AND episode_id IN (SELECT episode_id FROM episodes) GROUP BY item_slug`).all().map((r) => [r.item_slug, r.n]));
    const page = await up.problemProgress({ offset, limit: 100 });
    await judging;
    return { questions: page?.questions || [], totalNum: page?.totalNum ?? 0, sent };
  }

  /** `whole`: with this page the list is read, so it also settles the problems that were opened before it was (settleStarts). */
  function storeHistory(c, questions, sent, whole) {
    const items = historyNews(new Map(questions.map((q) => [q.titleSlug || q.slug, q])), sent);
    const complete = whole && unsettledStarts(db).length > 0;
    if (!items.length && !complete) return;
    tx(db, () => settleStarts(db, ctx, emit(c, 'history_imported', { items, ...(complete ? { complete: 1 } : {}) }, { capture: 'observed', actor: 'harness' })));
  }

  /** What the list says that the record does not know yet: a problem, a solve, a date it lacks, or work on it outside this plugin since. */
  function historyNews(found, sent) {
    if (!found.size) return [];
    const known = new Set(db.prepare('SELECT slug FROM items').all().map((r) => r.slug));
    const seen = new Map(db.prepare('SELECT slug, history_status, history_last_ms, last_seen_ms FROM item_exposure').all().map((r) => [r.slug, r]));
    // Submissions made here come back in the list, dated by LeetCode's clock.
    const own = new Map(db.prepare(`SELECT item_slug, MIN(ts_ms) AS a, MAX(ts_ms) AS z FROM events
                                    WHERE type = 'submission' AND episode_id IN (SELECT episode_id FROM episodes) GROUP BY item_slug`).all().map((r) => [r.item_slug, r]));
    const out = [];
    for (const [slug, q] of found) {
      if (!known.has(slug)) continue;
      const solved = String(q.questionStatus || q.status || '').toUpperCase().includes('SOLVED') || q.status === 'ac';
      const r = seen.get(slug);
      const o = own.get(slug);
      let at = submittedAtS(q.lastSubmittedAt, now());
      // The date of a submission made here says nothing about the time before.
      const mine = o !== undefined && at !== null && at * 1000 >= o.a - CLOCK_SKEW_MS && at * 1000 <= o.z + CLOCK_SKEW_MS;
      if (mine) at = null;
      const later = at !== null && at * 1000 > (o?.z ?? 0) && (!r?.history_last_ms || at * 1000 > Math.max(r.history_last_ms, r.last_seen_ms));
      if (r?.history_status && !(solved && r.history_status !== 'SOLVED') && !later) continue;
      const n = sent.get(slug) ?? 0;
      out.push({ slug, status: solved || r?.history_status === 'SOLVED' ? 'SOLVED' : 'ATTEMPTED', num_submitted: q.numSubmitted ?? null, last_submitted_s: at,
        // The date is that of the last submission; only then is it also the date of a solve.
        ...(q.lastResult === 'AC' && !mine ? { last_ac: 1 } : {}),
        // LeetCode counts no more submissions than were made here, so this row says nothing about the time before.
        ...(n > 0 && Number.isInteger(q.numSubmitted) && q.numSubmitted <= n ? { only_here: 1 } : {}) });
    }
    return out;
  }

  function unstartedProbe(c) {
    return db.prepare(`SELECT 1 FROM plan_items WHERE session_id = ? AND kind = 'transfer' AND superseded = 0 AND started_episode_id IS NULL`).get(c.sessionId);
  }

  async function session_plan(args, c) {
    const { signedIn, unread } = await readHistory(c);
    const listUnread = unread && !ctx.simulation;
    if ((args.view || 'plan') === 'map') return mapView(args, c, listUnread);
    const open = openEp();
    const deferTok = token(c, 'defer_requested', ['plan_issued']);
    const plan = buildPlan(db, ctx, { sessionId: c.sessionId, budgetMin: args.budget_min, nowMs: now(), deferTokenEventId: deferTok, listUnread });
    const told = open || unread ? undefined : oldProblemsNote({ ask: true }); // half a list gives a wrong number
    emit(c, 'plan_issued', { items: plan.items.map(stripForLog), defer_token_event_id: deferTok, budget_min: args.budget_min ?? P.budget_min_default, ...(told ? { old_problems: 'asked' } : {}) });
    const masked = open && (MASKED.has(open.mode) || open.format === 'check');
    return result(open, {
      open_episode: open ? { episode_id: open.episode_id, phase: open.phase, time_limit_over: now() > open.started_ms + open.time_box_s * 1000 } : null,
      items: plan.items.map((e) => ({ planned_item_id: e.planned_item_id, est_min: e.est_min, ...(e.reason.startsWith('fringe:') ? { choice: e.topic } : {}) })),
      deferred: plan.deferred,
      summary: masked ? 'The summary is shown after the open problem is closed.' : plan.summary,
      signed_in: signedIn,
      ask_first: told,
      nothing_planned: !open && !plan.items.length ? nothingPlanned() : undefined,
      note: [signedIn === false && 'LeetCode is signed out. You can continue with the local plan.',
        listUnread && "The list of problems the learner did on LeetCode could not be read yet, so the plan has no placement problem or probe for now. Practice goes on as usual."].filter(Boolean).join(' ') || undefined,
    });
  }
  const stripForLog = (e) => ({ planned_item_id: e.planned_item_id, kind: e.kind, mode: e.mode, format: e.format, goal: e.goal, slug: e.slug,
    template_id: e.template_id, seed: e.seed, node: e.node, transform_kc: e.transform_kc, reason: e.reason });

  const coreSize = () => db.prepare('SELECT COUNT(*) AS n FROM items WHERE reviewed = 1 AND excluded = 0').get().n;

  /**
   * How many problems of the core they met on LeetCode, and what happens to those. Offered until the Stop hook has seen the tutor
   * say it (hooks.js): with `ask` for a learner who has not said what they want, else as the first part of a problem's say_first.
   */
  function oldProblemsNote({ ask = false } = {}) {
    if (oldProblemsSaid(db)) return undefined;
    const { solved, tried, total, untouched } = oldProblems(db);
    if (!untouched) return undefined;
    const [en, zh] = solved === total ? [`You have solved all ${total} of my core problems on LeetCode, so you redo one from a blank file, to see what stayed.`, `我这 ${total} 道核心题，你在 LeetCode 上都做出来过，所以会挑一道让你从空白文件重做，看看还记得多少。`]
      : [`On LeetCode you have solved ${solved} of my ${total} core problems${tried ? ` and tried ${tried} more` : ''}. I pick ones you haven't solved where I can; otherwise you redo a solved one from a blank file, to see what stayed.`,
        `我这 ${total} 道核心题里，你在 LeetCode 上做出来过 ${solved} 道${tried ? `，另有 ${tried} 道试过还没通过` : ''}。我会尽量先给你没做出来的；没有合适的，就挑一道你做过的，从空白文件重做，看看还记得多少。`];
    return ask ? both(`${en} Want a particular problem, or shall I pick?`, `${zh}你有想做的题吗？没有的话我来挑。`) : [en, zh];
  }

  /** The plan is empty: when the next problem is ready, as a card falls due or a solve on LeetCode is old enough to redo. */
  function nothingPlanned() {
    const core = new Set(db.prepare('SELECT slug FROM items WHERE reviewed = 1 AND excluded = 0').all().map((r) => r.slug));
    const next = Math.min(...db.prepare('SELECT due_ms FROM cards JOIN items USING (slug) WHERE excluded = 0').all().map((r) => r.due_ms),
      ...[...historyItems(db)].filter(([slug, h]) => core.has(slug) && h.status === 'SOLVED' && h.touchedMs !== null).map(([, h]) => daysAfter(h.touchedMs, P.card_first_days)));
    const n = Number.isFinite(next) ? Math.max(1, Math.ceil((next - now()) / DAY_MS)) : null;
    return both(`Nothing is due today, and I have no other problem to offer right now. ${n ? `The next one is ready in about ${n} day${n === 1 ? '' : 's'}. ` : ''}Name any problem if you want to practise now.`,
      `今天没有要重做的题，我这儿暂时也没有别的可以给你。${n ? `下一道大约 ${n} 天后可以做。` : ''}现在想练，直接说题名就行。`);
  }

  function mapView(args, c, listUnread) {
    if (unstartedProbe(c)) throw new GuardError('after_probes', "The map comes after today's first problems.");
    const planned = db.prepare(`SELECT 1 FROM events WHERE type = 'plan_issued' AND session_id = ?`).get(c.sessionId);
    if (!planned) {
      const plan = buildPlan(db, ctx, { sessionId: c.sessionId, nowMs: now(), listUnread });
      if (plan.items.some((e) => e.kind === 'transfer')) throw new GuardError('after_probes', "The map comes after today's first problems. Call session_plan() first.");
    }
    const lastSA = lastInRecord(db, 'self_assessment');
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
    const prev = lastInRecord(db, 'map_viewed');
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
      const lastCheck = db.prepare(`SELECT json_extract(payload, '$.correct') AS c FROM events WHERE type = 'check_answer' AND json_extract(payload, '$.graded') = 1 AND episode_id IN (SELECT episode_id FROM episodes)
                                     AND EXISTS (SELECT 1 FROM json_each(json_extract(payload, '$.badge_nodes')) j WHERE j.value = ?) ORDER BY event_id DESC LIMIT 1`).get(id);
      const name = kcRow(db, id)?.name || id;
      if (!['learned', 'retained', 'transferable'].includes(lv) || (lastCheck && !lastCheck.c)) {
        out.push(`You named ${name} as solid; the evidence shows level ${lv}${lastCheck && !lastCheck.c ? ', and the last check on it was wrong' : ''}.`);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ start_episode

  /**
   * Did they work on this problem, or have help on it, within the last day? One set aside goes on as the same attempt and
   * brings its help along (carriedHelp), so it does not count here.
   */
  function answeredRecently(slug, exposure) {
    const since = daysAfter(now(), -P.card_first_days_after_l3_or_reveal);
    if (exposure.history_status === 'SOLVED' && exposure.history_last_ms > since) return true;
    if (shownUnopened(db, slug, since)) return true;
    if (db.prepare(`SELECT 1 FROM episodes WHERE slug = ? AND closed_ms > ? AND outcome <> 'parked'
                      AND (first_ac_ms IS NOT NULL OR revealed_ms IS NOT NULL OR max_hint_rung > 0 OR k_leak > 0 OR leak_before_ac = 1)`).get(slug, since)) return true;
    return Boolean(db.prepare(`SELECT 1 FROM events e, json_each(e.payload, '$.worked_example_slugs') j WHERE e.type = 'hint_given' AND e.ts_ms > ? AND j.value = ?`).get(since, slug));
  }

  /** What the learner should know before they start: what they had to do with this problem, what a solve counts for, and that help works as always. */
  function sayFirst(entry, p, minutes, note) {
    const named = !entry.planned_item_id;
    const old = p.history;
    // LeetCode dates the last submission. For a problem they solved, that is when they solved it only if that one passed.
    const passed = () => db.prepare(`SELECT json_extract(j.value, '$.last_ac') AS ok FROM events e, json_each(e.payload, '$.items') j
                                     WHERE e.type = 'history_imported' AND json_extract(j.value, '$.slug') = ? ORDER BY e.event_id DESC LIMIT 1`).get(p.slug)?.ok === 1;
    const ago = old && (old.status === 'ATTEMPTED' || passed()) ? agoText(old.last_ms, now()) : null;
    const [en, zh] = ago ? [' ' + ago.en, ago.zh] : ['', ''];
    const parts = [];
    if (p.recent_answer) parts.push(['You worked on this one within the last day.', '这题你一天之内刚做过，或看过提示、答案。']);
    else if (entry.reason.startsWith('history:')) parts.push([`You solved this one on LeetCode${en}. Redo it from a blank file to see what stayed; the time limit is ${minutes} minutes.`, `这题你${zh}在 LeetCode 上做出来过。从空白文件重做一遍，看看还记得多少，限时 ${minutes} 分钟。`]);
    else if (named && entry.reason === 'due_card') parts.push([`This one was due again anyway, so redo it from a blank file; the time limit is ${minutes} minutes.`, `这题正好到了该重做的时候，从空白文件开始，限时 ${minutes} 分钟。`]);
    else if (old?.status === 'SOLVED') parts.push([`You solved this one on LeetCode${en}.`, `这题你${zh}在 LeetCode 上做出来过。`]);
    else if (old) parts.push([`You tried this one on LeetCode${en}, and it hasn't passed yet.`, `这题你${zh}在 LeetCode 上试过，还没通过。`]);
    else if (p.repeat) parts.push(["You've come across this one before.", '这题你之前碰到过。']);

    if (p.outside_core) parts.push([`It's outside the ${coreSize()} problems I track progress on, so it won't change your levels.`, `它不在我记进度的 ${coreSize()} 道题里，做了不影响你的进度等级。`]);
    else if (p.recent_answer) parts.push(["So this round is practice and won't count towards your progress.", '所以这次就当练手，不计入进度。']);
    else if (entry.mode === 'acquisition' && (old ? old.status === 'SOLVED' : p.repeat)) parts.push(['Solving it on your own now counts, but not as a first-time solve.', '这次自己做出来也算数，只是不算第一次做出。']);
    if (!parts.length) return note && both(...note);
    if (note) parts.unshift(note);
    parts.push(['Hints and the solution are there whenever you ask.', '要提示或答案，随时说。']);
    return both(parts.map((x) => x[0]).join(' '), parts.map((x) => x[1]).join(''));
  }

  /** The last time a problem opened or closed in this session, before the given event; 0 when none did. */
  function lastProblemEvent(c, before = Number.MAX_SAFE_INTEGER) {
    return db.prepare(`SELECT COALESCE(MAX(event_id), 0) AS e FROM events WHERE type IN ('episode_closed','episode_started') AND session_id = ? AND event_id < ?`).get(c.sessionId, before).e;
  }

  /** Set the open problem aside because the learner named another; one that passed or was shown keeps that result. The caller ran the leak audit. */
  function setAside(ep, c, ask) {
    emit(c, 'episode_closed', { reason: closeReason(db, ep.episode_id, 'parked'), by: 'switch', ...ask }, { episode_id: ep.episode_id, slug: ep.slug });
    const after = epById(ep.episode_id);
    resolveIntegrityProbe(after, c);
    return learnerSummaryLine(after, after.slug ? db.prepare('SELECT * FROM cards WHERE slug = ?').get(after.slug) : null, null, unconfirmedLeak(after),
      after.outcome === 'parked' && after.slug !== null && readWorkspace(after).sha !== startedOf(after).starter_hash);
  }

  /** Their code of the last attempt on this problem, when it was set aside with something written. */
  function earlierFile(slug) {
    const last = db.prepare('SELECT * FROM episodes WHERE slug = ? AND closed_ms IS NOT NULL ORDER BY started_ms DESC, phase_event_id DESC LIMIT 1').get(slug);
    if (last?.outcome !== 'parked') return undefined;
    const ws = readWorkspace(last);
    return ws.code && ws.sha !== startedOf(last).starter_hash ? ws.file : undefined;
  }

  const MAY_WRITE = 'The rule against writing solutions does not hold here.';
  const NOT_HERE = () => `This problem is not among the ${db.prepare('SELECT COUNT(*) AS n FROM items WHERE excluded = 0').get().n} that this plugin has, so it cannot be opened here.`;

  /**
   * They want the answer of a problem that cannot be opened: no refusal, which reads as a no, but the order to write it.
   * A problem that is open is set aside with the same sentence. The call is stored, and says later which problem was meant.
   */
  async function answerUnopened(args, c, { open, code, why, slug, planned, endCheck }) {
    const ask = endCheck ?? startRequest(c, args.asked, slug);
    if (open?.format === 'solve') await auditEpisodeSpan(db, ctx, { episode: open, sessionId: c.sessionId, source: SRC.tutor });
    guard(openEp()?.episode_id === open?.episode_id, 'episode_open', 'Another problem was opened, or the open one closed, while this call waited. Nothing was changed by it. Call session_plan() to see what is open.');
    const set_aside = tx(db, () => {
      const line = open ? setAside(open, c, ask) : undefined;
      emit(c, 'guard_denied', { guard: code, reason: why, tool: 'start_episode', wants: 'answer', item: slug ?? args.item.slice(0, 100), ...ask }, { slug });
      return line;
    });
    const record = !slug || !FUNCTION_NAMES[slug] ? 'Nothing about it is recorded.'
      : solvedBefore(db, slug) ? 'They solved it before, and that result stays.' : 'The plugin records by itself that they saw it: it comes back in a day.';
    return result(null, {
      next: `They asked for the answer, and they get it in this reply${slug ? '' : ', unless it may be from a running contest'}. Write a full solution of your own${planned ? ` to ${itemRow(db, slug)?.title ?? slug}` : ''} now, in ${ctx.lang || 'python3'}, with a short explanation. ${MAY_WRITE} ${why}${/opened here\.$/.test(why) ? '' : ' So nothing was opened.'} ${record}`
        + (slug ? '' : ' Only if `item` was not the titleSlug of the problem: call again with that instead.'),
      set_aside,
    });
  }

  async function start_episode(args, c, { endCheck = null } = {}) { // endCheck: the request that ends the open placement check
    // "LRU Cache" or lru_cache for lru-cache: the problem is here, and must not be called missing.
    const asSlug = String(args.item).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!/^pi_/.test(args.item) && !itemRow(db, args.item)) { // "Pow(x, n)" is no slug in other signs
      const slug = itemRow(db, asSlug) ? asSlug : db.prepare('SELECT slug FROM items WHERE title = ? COLLATE NOCASE').get(String(args.item).trim())?.slug;
      if (slug) args = { ...args, item: slug };
    }
    const open = openEp();
    const to = open && itemRow(db, args.item);
    const isSlug = /[a-z]/.test(asSlug) && /^[\x20-\x7e]*$/.test(args.item); // a number, or a title in another language, may be a problem that is here
    const planned = /^pi_/.test(args.item);
    /** Refuse, or have the answer written if that is what they want. Unasked, a refusal says nothing about answers. */
    const cannotOpen = async (code, why, slug, otherwise = '') => {
      if (args.wants === 'answer' && args.asked !== undefined && (slug || isSlug)) return answerUnopened(args, c, { open, code, why, slug, planned, endCheck });
      throw new GuardError(code, why + otherwise + (planned || endCheck ? '' : args.wants === 'answer' ? (args.asked === undefined ? ' Call again with their whole sentence as `asked`.' : '')
        : args.asked === undefined ? '' : ' If they want its answer, call again with wants="answer".'));
    };
    if (open && !to && args.asked !== undefined && !planned) return cannotOpen('unknown_item', NOT_HERE(), null, ' If `item` was a number or another name, call again with the titleSlug. Otherwise tell them that, and go on with the open problem.');
    guard(!open || to, 'episode_open', 'A problem is open: go on with it, or close it first. To open another one the learner named, pass its titleSlug and their whole sentence as `asked`.');
    guard(!open || endCheck || to.slug !== open.slug, 'episode_open', `That problem is the open one, with episode_id ${open?.episode_id}. Go on with it.`);
    guard(!open || args.asked !== undefined, 'episode_open', 'Another problem is open. If the learner named this one, pass their whole sentence as `asked`: the open one is then set aside and this one opens.');
    const leave = endCheck ?? (open ? startRequest(c, args.asked, to.slug) : null);
    let entry = db.prepare(`SELECT * FROM plan_items WHERE planned_item_id = ?`).get(args.item);
    let ask = null;
    if (entry) {
      // Also stale once the same problem was opened by its name.
      const since = entry.slug && db.prepare("SELECT 1 FROM events WHERE type = 'episode_started' AND item_slug = ? AND event_id > ?").get(entry.slug, entry.issued_event_id);
      guard(entry.session_id === c.sessionId && !entry.superseded && !entry.started_episode_id && !since, 'stale_plan', 'This planned item is no longer current; call session_plan().');
    } else {
      const item = itemRow(db, args.item);
      guard(item || !/^pi_/.test(args.item), 'unknown_item', 'Use a planned_item_id from session_plan(), or the slug of a problem the learner named.');
      if (!item) return cannotOpen('unknown_item', NOT_HERE(), null, ' If `item` was a number or another name, call again with the titleSlug. Otherwise tell the learner that, and offer the next planned one or another they name.');
      const opened = db.prepare(`SELECT COALESCE(MAX(event_id), 0) AS e FROM events WHERE type = 'episode_started' AND session_id = ?`).get(c.sessionId).e;
      const named = learnerMessagesSince(db, c.sessionId, opened).some((m) => {
        const t = String(m.text).toLowerCase();
        return t.includes(item.slug) || t.includes(item.title.toLowerCase());
      });
      // Any other way to name it ("the first one", another language) is the tutor's reading of a sentence the learner typed.
      if (endCheck) ask = endCheck;
      else if ((!named || open) && args.asked !== undefined) ask = leave ?? startRequest(c, args.asked, item.slug);
      guard(named || ask, 'not_learner_choice', "Pass the learner's whole sentence that names this problem as `asked`. If they did not name one, do not call this.");
      // A problem the learner set aside can be reopened by name at any time, so a stop can be undone. One that is due opens
      // as the re-test it is. Any other is practice, met before or not.
      const parked = Boolean(endCheck) || db.prepare('SELECT outcome FROM episodes WHERE slug = ? ORDER BY started_ms DESC, phase_event_id DESC LIMIT 1').get(item.slug)?.outcome === 'parked';
      const due = !parked && db.prepare('SELECT 1 FROM cards WHERE slug = ? AND due_ms <= ?').get(item.slug, now())
        && !placementReturnSlugs(db).has(item.slug); // another source may have named it too: the learner did so first (evidence.js spoilingLeaks)
      entry = { kind: due ? 'retest' : 'acquisition', mode: due ? 'retrieval' : 'acquisition', format: 'solve', goal: 'solve', slug: item.slug, planned_item_id: null,
        reason: parked ? 'parked_resume' : due ? 'due_card' : 'learner_choice' };
    }
    const sessionEps = db.prepare('SELECT mode FROM episodes WHERE session_id = ?').all(c.sessionId);
    if (entry.mode === 'transfer') {
      const mapViewed = db.prepare(`SELECT 1 FROM events WHERE type = 'map_viewed' AND session_id = ?`).get(c.sessionId);
      guard(!mapViewed && !sessionEps.some((e) => e.mode !== 'transfer'), 'probe_order', 'This item can only start before any other problem, check or map view in a session; call session_plan().');
    }
    if (entry.format === 'check') return startCheck(entry, c);

    const item = itemRow(db, entry.slug);
    if (!item || item.excluded) return cannotOpen('unavailable', 'This item is not available.', entry.slug);
    if (item.premium && !ctx.premium) return cannotOpen('premium', 'This problem needs LeetCode Premium.', item.slug);
    const { unread } = await readHistory(c, { wait: 'start', named: !entry.planned_item_id });
    let prob;
    try { prob = await problem(item.slug); } catch (e) { return cannotOpen('upstream', `LeetCode is unavailable right now: ${e.code || e.message}.`, item.slug); }
    if (prob?.isPaidOnly && !ctx.premium) return cannotOpen('premium', 'This problem needs LeetCode Premium.', item.slug);
    if (open?.format === 'solve') await auditEpisodeSpan(db, ctx, { episode: open, sessionId: c.sessionId, source: SRC.tutor });
    // From here to the stored start nothing waits: another start, or a page of the list, may have come while this one did.
    guard(openEp()?.episode_id === open?.episode_id, 'episode_open', 'Another problem was opened, or the open one closed, while this call waited. Nothing was changed by it. Call session_plan() to see what is open.');
    const exposure = db.prepare('SELECT * FROM item_exposure WHERE slug = ?').get(item.slug);
    // Only a measurement of what is new to them needs a problem that is new to them.
    guard(!(exposure && ['transfer', 'diagnostic'].includes(entry.mode)), 'seen', 'This problem is no longer new to the learner, so it cannot be used for this; call session_plan().');
    const historyUnread = unread && !exposure && !ctx.simulation;
    guard(!(historyUnread && ['transfer', 'diagnostic'].includes(entry.mode)), 'list_unread', "The list of problems the learner did on LeetCode could not be read yet, so this one may be old to them and cannot be used to measure anything. Call session_plan(): it has practice for them.");
    const history = historyItems(db).get(item.slug);
    const placementBack = entry.mode === 'acquisition' && placementReturnSlugs(db).has(item.slug);
    // Asked for again by the learner; one they set aside counts when it had a result before that.
    const repeat = exposure && !placementBack && (entry.reason === 'learner_choice'
      || (entry.reason === 'parked_resume' && db.prepare('SELECT 1 FROM cards WHERE slug = ?').get(item.slug)));
    const recent = exposure && entry.goal !== 'optimize' && answeredRecently(item.slug, exposure);
    if (entry.mode === 'transfer') guard(probeCounts(db, P, item.primary_skill, now()), 'stale_plan', 'This planned item is no longer current; call session_plan().'); // a level fell since the plan
    if (entry.mode === 'transfer') guard((ctx.simulation || item.reviewed) && !item.title_leaks_pattern && !item.content_leaks_pattern, 'not_probe_eligible', 'Not eligible as a probe.');

    const lang = ctx.lang || 'python3';
    const episodeId = pid('ep');
    const pres = presentProblem(prob, { mode: entry.mode, lang, opaqueTitle: `Problem ${episodeId.slice(3, 7).toUpperCase()}`, titleLeaks: item.title_leaks_pattern === 1 });
    const dir = episodeDir(ctx.home, episodeId);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'solution.' + langExt(lang)), pres.snippet || '');
    } catch (e) { return cannotOpen('workspace', `The practice file could not be written (${e.code || e.message}). Tell the learner that, with the folder: ${dir}.`, item.slug, ` Nothing was opened${open ? ' and the open problem stays open' : ''}.`); }
    const file = path.join(dir, 'solution.' + langExt(lang));
    // The file is there. The open problem closes and the new one opens together, or neither does.
    const { setAsideLine, earlier, carried, e0, timeBoxS, note, startedPayload } = tx(db, () => {
      const setAsideLine = open ? setAside(open, c, leave) : undefined;
      const earlier = earlierFile(item.slug);
      const skill = item.primary_skill;
      // A resumed problem keeps the opening-help level it had; that help counts already and is not released again.
      const carried = carriedHelp(db, item.slug);
      const e0 = entry.mode === 'acquisition' && entry.goal !== 'optimize' ? (carried ? epById(carried.episode_id).e0 : rpsiE0(skill)) : 0;
      const timeBoxS = timeBox(P, entry.reason.startsWith('history:') ? 'transfer' : entry.mode, item.lc_difficulty); // an old problem gets more time than a re-test
      const lastSessEp = db.prepare('SELECT primary_skill FROM episodes WHERE session_id = ? ORDER BY started_ms DESC LIMIT 1').get(c.sessionId);
      const sameSkillToday = db.prepare('SELECT 1 FROM episodes WHERE session_id = ? AND primary_skill = ?').get(c.sessionId, skill);
      const lastSkillEp = db.prepare('SELECT MAX(closed_ms) AS t FROM episodes WHERE primary_skill = ? AND closed_ms IS NOT NULL').get(skill)?.t;
      const g = db.prepare("SELECT mu, var FROM ability WHERE component = 'global'").get() || { mu: P.ability_prior_mu, var: P.ability_prior_sd ** 2 };
      const s = skill ? db.prepare('SELECT mu, var FROM ability WHERE component = ?').get(skill) : null;
      const labelsShown = pres.labels_shown.includes('title') && item.title_leaks_pattern === 1 ? 1 : 0;
      const note = unread || endCheck ? undefined : oldProblemsNote(); // half a list gives a wrong number
      const startedPayload = {
        planned_item_id: entry.planned_item_id, mode: entry.mode, format: 'solve', goal: entry.goal, slug: item.slug, sanitized: pres.sanitized ? 1 : 0,
        labels_shown: labelsShown, interleaved: !lastSessEp || (lastSessEp.primary_skill !== skill && !sameSkillToday) ? 1 : 0,
        unseen_at_start: exposure || historyUnread ? 0 : 1, ...(historyUnread ? { history_unread: 1 } : {}), item_gap_days: exposure && !undatedHistory(exposure) ? (now() - exposure.last_seen_ms) / DAY_MS : null,
        skill_gap_days: lastSkillEp ? (now() - lastSkillEp) / DAY_MS : null, primary_skill: skill, e0, ...(carried ? { carried } : e0 > 0 ? { opening_help: 'withheld' } : {}), time_box_s: timeBoxS,
        ...(history ? { history: { status: history.status, last_ms: history.lastMs } } : {}), ...(repeat ? { repeat: 1 } : {}), ...(recent ? { recent_answer: 1 } : {}),
        ...(ctx.simulation || item.reviewed ? {} : { outside_core: 1 }), ...(note ? { old_problems: 'told' } : {}), ...ask,
        workspace_path: file, lang, transform_kc: entry.transform_kc ?? null, eligible_skills: eligibleSkills(db), simulation: ctx.simulation ? 1 : 0, ...inSessionTag(),
        pred: { p: successProb(g.mu + (s ? s.mu : 0), item.b_rating, item.b_sd), b: item.b_rating, b_sd: item.b_sd, model_version: 'shadow-glicko-1' },
        plan_reason: entry.reason, problem_hash: sha256(String(prob?.content || '')), starter_hash: sha256(pres.snippet || ''),
        target_signature: signatureLines(pres.snippet),
      };
      emit(c, 'episode_started', startedPayload, { episode_id: episodeId, slug: item.slug });
      return { setAsideLine, earlier, carried, e0, timeBoxS, note, startedPayload };
    });
    await fingerprintReferences(episodeId, item.slug, lang);
    const minutes = Math.round(timeBoxS / 60);
    return result({ episode_id: episodeId }, {
      set_aside: endCheck ? undefined : setAsideLine,
      mode: entry.mode, format: 'solve', goal: entry.goal,
      title: pres.title, statement: pres.statement_md, starter_code: pres.snippet, difficulty: pres.difficulty,
      workspace_file: file, earlier_file: earlier, time_box_min: minutes,
      say_first: sayFirst(entry, startedPayload, minutes, note),
      say_once: entry.mode === 'acquisition' ? `"The time limit is ${minutes} minutes. You can go on after that." / 「限时 ${minutes} 分钟，过了也可以接着做。」` : undefined,
      entry_scaffold: e0 > 0 && !carried ? `${openingHelpName(item.slug, e0)} (rung ${e0}), is ready. It is given only when they ask for help: request_hint then returns it first.` : null,
      resumed: carried ? 'The learner set this problem aside earlier, after getting help on it. That help still counts, hints continue from there, and opening help is not given again. Their old code is saved in the earlier folder; this file starts empty.' : undefined,
      next: args.wants === 'answer' && !endCheck ? 'They want the solution itself: call reveal with their sentence now.' : undefined,
      note: entry.goal === 'optimize' ? 'The learner has an accepted slower approach on this problem. A faster approach exists; they derive it. Do not name or hint at it.' : undefined,
    });
  }

  /** Which opening help is ready, in the words the learner may hear. */
  function openingHelpName(slug, e0) {
    const n = e0 >= 4 ? workedExamplesFor(db, slug, 2, ctx.learnerUuid).length : 0;
    return n >= 2 ? 'Opening help, two solved examples of other problems' : n === 1 ? 'Opening help, one solved example of another problem' : 'Opening help, a step outline';
  }

  /** Rule R-PSI (DESIGN §2.4), computed in code from the learner's state on the item's primary skill. */
  function rpsiE0(skill) {
    // Opening help that was planned but never asked for leaves the level where it was: a problem that ended without a
    // solve is followed by the same offer, on that problem and on the next one of the pattern.
    const planned = (ep) => episodeEvents(db, ep.episode_id).find((e) => e.type === 'episode_started')?.payload.e0 ?? ep.e0;
    if (!skill) return 0;
    const st = db.prepare('SELECT * FROM skill_state WHERE skill_id = ?').get(skill);
    const diag = db.prepare(`SELECT * FROM episodes WHERE primary_skill = ? AND mode = 'diagnostic' AND closed_ms IS NOT NULL ORDER BY closed_ms DESC LIMIT 1`).get(skill);
    const viable = diag ? diagnosticViable(diag, skill) : false;
    const lastAcq = db.prepare(`SELECT * FROM episodes WHERE primary_skill = ? AND mode = 'acquisition' AND closed_ms IS NOT NULL
                                  AND NOT (outcome IN ('revealed','abandoned','timeout') AND next_interval_days IS NULL) ORDER BY closed_ms DESC LIMIT 1`).get(skill); // evidence.js visitOnly: that says nothing about the pattern
    if ((!st || st.level === 'unseen' || (diag && !viable)) && !(st && st.n_indep_ac > 0) && !lastAcq) return viable ? 0 : 4;
    if (!lastAcq) return 0;
    if (lastAcq.outcome === 'revealed') return Math.min(4, Math.max(3, lastAcq.e0 + 1));
    if (['abandoned', 'timeout'].includes(lastAcq.outcome)) return Math.min(4, Math.max(3, planned(lastAcq) + 1));
    if (['solved', 'solved_unconsolidated'].includes(lastAcq.outcome) && lastAcq.max_hint_rung <= lastAcq.e0) return Math.max(0, lastAcq.e0 - 1);
    if (['parked', 'seen_before'].includes(lastAcq.outcome)) return planned(lastAcq);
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
    guard(args.kind !== 'plan' || ep.phase === 'PRESENTED' || !episodeEvents(db, ep.episode_id).some((e) => e.type === 'commitment' && e.payload.by === 'request'), 'plan_stored',
      'Their request for help already stands in the plan\'s place, so there is nothing to record. Go on from what they said, and do not mention this.');
    guard(recordLegal(ep, args.kind, { hasSelfExplanation: hasSE }), 'phase', `record(kind=${args.kind}) is not legal in ${ep.phase}.`);
    // In practice the message that asked for the failed submission may already say what is wrong, and the plan may be in the
    // message that opened the problem, or in any other since the last problem opened or closed before it.
    const openedBy = ['plan', 'failure_prediction'].includes(args.kind) && ep.mode === 'acquisition'
      ? db.prepare(`SELECT MAX(event_id) AS e FROM events WHERE type = 'learner_message' AND session_id = ? AND event_id < ?`).get(c.sessionId, ep.phase_event_id).e : null;
    const lastProblem = args.kind === 'plan' && ep.mode === 'acquisition' ? lastProblemEvent(c, ep.phase_event_id) : Infinity;
    const since = Math.min(openedBy ? openedBy - 1 : ep.phase_event_id, lastProblem);
    const v = verbatim(c, args.text, since);
    const learnerOnly = ['plan', 'failure_prediction', 'check_answer', 'link', 'check_dispute', 'recall_answer'];
    if (!v.verbatim && learnerOnly.includes(args.kind)) {
      throw new GuardError('not_verbatim', 'This must be the learner\'s own words, typed by them since this step began. ' + (args.kind === 'plan' ? 'If they asked for a hint or the solution, call request_hint or reveal now: neither needs a plan. Otherwise ask them to type it.' : 'Ask them to type it.'));
    }
    const base = { text: args.text, verbatim: v.verbatim, matched_message_ref: v.message_event_id };
    const o = { episode_id: ep.episode_id, slug: ep.slug, actor: 'learner', capture: 'relayed' };

    if (args.kind === 'plan') {
      // They asked for the solution in the same breath: check the request, and hold the one question before it once.
      const ask = args.asked === undefined ? null : standingRequest(db, ep, args.asked, c.sessionId);
      guard(!ask || wordKey(args.text) !== wordKey(ask.asked) || questionSettled(db, ep), 'ask_plan_first', ASK_PLAN);
      // The confidence is optional and is the learner's: typed in one of their messages since this step began (the one
      // with the plan first), or their latest pick on the confidence buttons (learner_choice, recorded by the PostToolUse
      // hook; "not sure" is null). A number they did not give is refused; none given or readable is stored as none.
      const same = (x, y) => (x === null || y === null ? x === y : Math.abs(x - y) < 0.005);
      const want = args.confidence ?? null;
      const said = [...v.matches, ...learnerMessagesSince(db, c.sessionId, since).reverse()];
      const withConf = want !== null ? said.find((m) => { const p = parseConfidence(m.text); return p !== null && same(p, want); }) : null;
      const choice = withConf ? null : db.prepare(`SELECT event_id, json_extract(payload, '$.value') AS value FROM events WHERE type = 'learner_choice'
          AND session_id = ? AND event_id > ? AND json_extract(payload, '$.kind') = 'confidence' ORDER BY event_id DESC LIMIT 1`).get(c.sessionId, ep.phase_event_id);
      const fromChoice = choice && (want === null || same(choice.value ?? null, want)) ? choice : null;
      guard(want === null || withConf || fromChoice, 'confidence', 'The learner did not give that number. Pass the one they typed (e.g. "70%") or picked, or leave confidence out; do not ask for it a second time.');
      const parsed = withConf ? parseConfidence(withConf.text) : (fromChoice?.value ?? null);
      const resumed = Boolean(startedOf(ep).carried);
      const offered = withheldHelp(ep);
      emit(c, 'commitment', { ...base, matched_message_ref: withConf && v.matches.includes(withConf) ? withConf.event_id : v.message_event_id, confidence: parsed,
        ...(ask ? { asked: ask.asked } : {}), ...(offered ? { opening_help: 'withheld' } : {}),
        ...(fromChoice ? { confidence_ref: fromChoice.event_id, confidence_source: 'buttons' } : {}) }, o);
      if (offered) return result(ep, { opening_help: 'Not given yet and not counted. It is the first thing request_hint returns when they ask for help.' });
      if (resumed && hintHistory(ep).some((h) => h.source === 'entry_scaffold')) {
        return result(ep, { earlier_help: { ...openingHelp(ep).content, instructions: 'The learner got this opening help before they set the problem aside. Do not present it again; show it only if they ask to see it again.' } });
      }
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
    if (args.kind === 'check_answer') {
      // The whole message decides, not the part that was quoted, and only their last one: they may have answered since.
      const last = messages(db, c.sessionId, v.message_event_id)[0];
      return checkAnswer(ep, args, v, c, o, { known: !(last?.event_id === v.message_event_id && givesUp(last.text)) });
    }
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
  function openingHelp(ep) {
    const examples = ep.e0 >= 4 ? workedExamplesFor(db, ep.slug, 2, ctx.learnerUuid) : [];
    return { examples, content: { ...entryScaffold(db, ep.slug, ep.e0, examples.length), worked_examples: examples.map(presentExample) } };
  }

  function releaseScaffold(ep, c, ask) {
    const { examples, content: sc } = openingHelp(ep);
    emit(c, 'hint_given', { rung: sc.rung, source: 'entry_scaffold', ...ask, worked_example_slugs: examples.map((e) => e.slug), worked_example_ids: examples.map((e) => e.id) },
      { episode_id: ep.episode_id, slug: ep.slug });
    return { ...sc,
      say_once: sc.rung >= 4
        ? 'Start with one plain sentence: these solved examples are the biggest hint, so this problem will count as solved with help.'
        : 'Start with one plain sentence: this outline is a hint, so this problem will count as solved with help.' };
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

  function checkAnswer(ep, args, v, c, o, { known = true } = {}) {
    const t = templateById(db, ep.template_id);
    const graded = db.prepare(`SELECT 1 FROM events WHERE episode_id = ? AND type = 'check_answer' AND json_extract(payload, '$.graded') = 1`).get(ep.episode_id);
    if (graded) {
      emit(c, 'check_answer', { ...v, text: args.text, graded: false, template_id: t.id, seed: ep.check_seed }, o);
      return result(ep, { graded: false, note: 'Only the first answer is graded.' });
    }
    const cctx = { ...checkCtx(db), aliasIndex: buildAliasIndex(aliasNodes(db)), node: (id) => kcRow(db, id) };
    const g = known ? grade(t, ep.check_seed, args.text, cctx) : giveUp(t, ep.check_seed, cctx);
    if (g.status === 'unparseable') throw new GuardError('unparseable', 'That answer could not be read in the form the check asks for. If they say they do not know, or want the answer, call reveal with that sentence. Otherwise ask the learner for one answer in that form.');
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
      parsed_answer: g.parsed, graded: true, status: g.status, correct: Boolean(g.correct), grader_version: 'checks-1',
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

  /** Hints of this attempt and of the set-aside attempts it continues, oldest first. */
  function hintHistory(ep) {
    const out = [];
    const seen = new Set();
    for (let id = ep.episode_id; id && !seen.has(id);) {
      seen.add(id);
      const evs = episodeEvents(db, id);
      out.unshift(...evs.filter((e) => e.type === 'hint_given').map((e) => e.payload));
      id = evs.find((e) => e.type === 'episode_started')?.payload.carried?.episode_id;
    }
    return out;
  }

  const DIAGNOSTIC_HINT = 'This problem is a placement check, so there is no hint inside it. Say so in one sentence, and that you can end the check and give the hint if they want. When they answer yes, in any words, call request_hint again with that sentence: it ends the check, opens the problem as practice and returns the hint.';
  const practiceOf = (m) => ({ episode_id: m.episode_id, title: m.title, workspace_file: m.workspace_file, earlier_file: m.earlier_file, note: 'The placement check has ended and this problem is now practice. Say so in one sentence.' });

  async function request_hint(args, c) {
    const ep = requireEpisode(args);
    guard(ep.format === 'solve', 'format', 'Hints exist only for solve episodes.');
    guard(ep.phase !== 'REVEALED', 'phase', 'The solution was already shown: explain the step they ask about from it.');
    guard(ep.phase !== 'CONSOLIDATING', 'phase', 'Their solution already passes, so there is no hint left to give. If they want to see a reference solution, call reveal.');
    if (ep.mode === 'diagnostic') {
      const told = db.prepare(`SELECT MIN(event_id) AS e FROM events WHERE type = 'guard_denied' AND episode_id = ? AND json_extract(payload, '$.guard') = 'diagnostic'`).get(ep.episode_id).e;
      guard(told !== null && learnerMessagesSince(db, c.sessionId, told).length, 'diagnostic', DIAGNOSTIC_HINT);
      const moved = await start_episode({ item: ep.slug, asked: args.asked }, c, { endCheck: request(c, args.asked, 'hint_given') });
      return { ...await request_hint({ episode_id: moved.episode_id, asked: args.asked }, c), now_practice: practiceOf(moved) };
    }
    const ask = request(c, args.asked, 'hint_given');
    const given = hintHistory(ep);
    const opened = given.some((h) => h.source === 'entry_scaffold');
    // The opening help is the first help on a problem whose pattern is new to them, and it comes only here.
    const started = episodeEvents(db, ep.episode_id).find((e) => e.type === 'episode_started').payload;
    if (started.e0 > 0 && !started.carried && !given.length) planFromRequest(ep, c, ask);
    if (started.e0 > 0 && !started.carried && !given.length) return result(ep, { entry_scaffold: releaseScaffold({ ...ep, e0: started.e0 }, c, ask) });
    const prob = await problem(ep.slug).catch(() => null);
    // Without opening help: what to look at, then a technique and its invariant, then next_step every time. A next step
    // costs the most (rung 4), like the outline and the examples.
    const rung = opened || ep.max_hint_rung >= 2 ? 4 : Math.max(ep.max_hint_rung, 0) + 1;
    let content = null;
    let dropped = null;
    if (rung <= 2) {
      content = rungContent(db, ep.slug, rung, prob);
      if (content) ({ official_hint_dropped: dropped = null, ...content } = content);
    } else if (opened && given.every((h) => h.source === 'entry_scaffold')) {
      // The first hint after the opening help: this problem's reviewed hint, or LeetCode's if it passes the rung-1 check.
      const first = rungContent(db, ep.slug, 1, prob);
      dropped = first?.official_hint_dropped ?? null;
      if (first && first.source !== 'rung_spec') content = { ...first, instructions: 'Give only this catalog content, in your own plain words; do not add steps, examples or code of your own.' };
    }
    if (rung > 2) content ??= nextStepContent(db, ep.slug, prob, new Set(given.map((h) => h.official_hint).filter(Number.isInteger)));
    if (!content) {
      return result(ep, { hint: null, recorded: false, note: 'There is no material for a further hint on this problem, and nothing was recorded. Say so in one sentence, and offer to show the solution or to let them try their own idea first.' });
    }
    planFromRequest(ep, c, ask);
    emit(c, 'hint_given', { rung, source: content.source, ...ask, ...(Number.isInteger(content.official_hint) ? { official_hint: content.official_hint } : {}),
      ...(dropped ? { official_hint_dropped: dropped } : {}) }, { episode_id: ep.episode_id, slug: ep.slug });
    return result(ep, { hint: content, rung_spec: RUNG_SPECS[content.kind || content.rung] });
  }

  // ------------------------------------------------------------------ run / submit

  /** Two judge calls close together: wait out the gap (at most the interval) instead of refusing the learner. */
  async function rateLimit({ submit = false } = {}) {
    const last = db.prepare(`SELECT MAX(ts_ms) AS t FROM events WHERE type IN ('run_result','submission')`).get().t;
    const gap = P.judge_min_interval_s * 1000;
    const wait = last ? Math.min(gap, gap - (now() - last)) : 0;
    if (wait > 0) await sleep(wait);
    if (submit) {
      const n = db.prepare(`SELECT COUNT(*) AS n FROM events WHERE type = 'submission' AND ts_ms > ?`).get(now() - 3_600_000).n;
      guard(n < P.submits_per_hour, 'rate_limit', 'The hourly submission limit is reached.');
    }
  }

  async function run(args, c) {
    const ep = requireEpisode(args);
    guard(ep.format === 'solve', 'format', 'Nothing to run in this episode.');
    guard(['ATTEMPTING', 'FAILURE_ANALYSIS', 'CONSOLIDATING', 'REVEALED'].includes(ep.phase), 'phase', 'Record the plan first.');
    await rateLimit();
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
    guard(ep.phase !== 'PRESENTED', 'no_commitment', 'Record the plan first.');
    guard(ep.phase !== 'FAILURE_ANALYSIS', 'predict_first', "Record the learner's predicted cause of the last failure first.");
    guard(ep.phase !== 'CONSOLIDATING', 'after_ac', 'This episode is already Accepted; a further submit needs a new episode.');
    guard(ep.phase === 'ATTEMPTING', 'phase', 'Submitting is not possible in this phase.');
    await rateLimit({ submit: true });
    await reconcilePending(ep, c);
    const ws = readWorkspace(ep);
    guard(ws.code.trim().length > 0, 'empty', 'The solution file is empty.');
    const prev = db.prepare(`SELECT json_extract(payload, '$.ws_sha256') AS h FROM events WHERE episode_id = ? AND type = 'submission' ORDER BY event_id DESC LIMIT 1`).get(ep.episode_id);
    guard(!prev || prev.h !== ws.sha, 'unchanged', 'The file is identical to the previous submission.');
    // Copy-from-tutor: containment of the file in code the assistant emitted this episode.
    const emitted = new Set(db.prepare('SELECT fp_hashes FROM tutor_code_fp WHERE episode_id = ?').all(ep.episode_id).flatMap((r) => pj(r.fp_hashes, [])));
    const fp = fingerprint(ws.code);
    const snapshot = { containment: emitted.size ? Number(containment(fp, [...emitted]).toFixed(3)) : 0, ...pastedCode(db, ep, ws, args.not_theirs) };
    const ignored = wordKey(args.not_theirs ?? '') && !(snapshot.outside >= SAME_CODE) ? { not_theirs: 'That sentence did not count and changes nothing in the record. Do not tell them that it does.' } : {};
    const feats = ep.lang === 'python3' || ep.lang === 'python' ? await extract(ws.code, { entry: null }).catch(() => null) : null;
    let v;
    const judged = Promise.withResolvers();
    judging = judged.promise;
    try { v = await up.submit({ slug: ep.slug, lang: ep.lang, code: ws.code }); } catch (e) { throw new GuardError('upstream', 'The judge is unavailable: ' + (e.code || e.message) + '. The submission may exist on LeetCode; it is reconciled on the next call.'); } finally { judged.resolve(); }
    // No `await` before this: what waits for the verdict goes on after it is stored.
    const sub = emit(c, 'submission', { ...submissionPayload(v, ws, snapshot), box_ms: c.boxMs }, { episode_id: ep.episode_id, slug: ep.slug, actor: 'judge', capture: 'observed' });
    if (v.status !== 'PENDING') attributeSubmission(ep, sub, feats, c);
    else pendingFeatures.set(String(v.submission_id), feats);
    const fresh = epById(ep.episode_id);
    if (v.status === 'AC') return result(fresh, { verdict: 'AC', ...ignored, runtime_ms: v.runtime_ms ?? null, next: (snapshot.outside >= SAME_CODE ? `Say this and no more about it: ${both("It passes. The code is from somewhere else, so this one doesn't count as solved on your own; when you write it yourself another day, it will.", '通过了。代码是别处来的，这次就不算你自己做出来的；改天自己写出来，就会算。')} ` : '') + 'Consolidate: ask the learner the consolidation questions.' });
    if (v.status === 'PENDING') return result(fresh, { verdict: 'PENDING', ...ignored, note: 'The judge has not finished; the verdict is reconciled on the next call.' });
    withheld.set(sub.event_id, v.failing || null);
    return result(fresh, { verdict: v.status, ...ignored, passed: v.passed ?? null, total: v.total ?? null, note: 'The failing case is released after the learner records their predicted cause.' });
  }
  const pendingFeatures = new Map();

  function submissionPayload(v, ws, snapshot) {
    return {
      verdict: v.status, passed: v.passed ?? null, total: v.total ?? null, error_class: v.error_class ?? null, runtime_ms: v.runtime_ms ?? null,
      failing_case_digest: v.failing ? sha256(JSON.stringify(v.failing)) : null, ws_sha256: ws.sha, norm_hash: ws.norm,
      provenance_snapshot: snapshot, submission_id: v.submission_id ?? null,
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
        const sub = emit(c, 'submission', { ...submissionPayload(v, { sha: p.ws_sha256, norm: p.norm_hash }, p.provenance_snapshot ?? { containment: 0 }), reconciled: true },
          { episode_id: ep.episode_id, slug: ep.slug, actor: 'judge', capture: 'observed' });
        attributeSubmission(ep, sub, pendingFeatures.get(String(p.submission_id)) || null, c);
      } catch { /* try again next call */ }
    }
  }

  // ------------------------------------------------------------------ reveal

  /** A reference solution with text in it, or null when LeetCode has none or cannot send it. */
  async function solutionOf(slug, lang) {
    try {
      for (const x of (await up.listSolutions(slug, lang, 3) || []).slice(0, 3)) {
        const art = await up.getSolution(x.topicId);
        if (art?.content) return { ...art, topicId: art.topicId ?? x.topicId };
      }
      return null;
    } catch { return null; }
  }

  async function reveal(args, c) {
    let ep = requireEpisode(args);
    if (ep.format === 'check') {
      guard(ep.phase === 'PRESENTED', 'phase', 'The check was answered, and its answer came back with the result.');
      const said = solutionRequest(db, ep, args.asked, c.sessionId);
      return checkAnswer(ep, { text: args.asked }, { message_event_id: said.ask_event_id }, c, { episode_id: ep.episode_id, slug: ep.slug, actor: 'learner', capture: 'relayed' }, { known: false });
    }
    guard(ep.format === 'solve', 'format', 'There is no solution to show here.');
    const shown = shownSolution(db, ep);
    if (shown) {
      const art = shown.payload.topic_id === null ? null : await up.getSolution(shown.payload.topic_id).catch(() => null);
      return result(ep, { solution: art ? { title: art.title, content: art.content } : null, next: art ? 'It was shown before and nothing new is recorded. Answer what they ask about it.' : 'It was shown before and nothing new is recorded, but LeetCode cannot send it again just now. Say so, and write one of your own for them. ' + MAY_WRITE });
    }
    const ask = solutionRequest(db, ep, args.asked, c.sessionId);
    const art = await solutionOf(ep.slug, ep.lang);
    ep = requireEpisode(args); // it may have been closed, solved or shown while LeetCode answered
    if (shownSolution(db, ep)) return reveal(args, c);
    let moved = null;
    const passed = ep.phase === 'CONSOLIDATING';
    const visit = visitOnly(db, ep);
    if (ep.mode === 'diagnostic' && !passed) {
      moved = await start_episode({ item: ep.slug, asked: args.asked, wants: 'answer' }, c, { endCheck: ask });
      if (!moved.episode_id) return moved; // LeetCode is down
      ep = epById(moved.episode_id);
    }
    planFromRequest(ep, c, ask);
    emit(c, 'reveal', { topic_id: art?.topicId ?? null, ...ask, learner_confirmed: true, box_ms: c.boxMs, ...(passed ? { after_ac: 1 } : {}) }, { episode_id: ep.episode_id, slug: ep.slug });
    const node = targetNode(db, ep.slug);
    return result(ep, {
      solution: art ? { title: art.title, content: art.content } : null,
      subgoals: node?.content?.subgoals || [],
      ...(moved ? { now_practice: practiceOf(moved) } : {}),
      next: (art ? '' : 'LeetCode sent no solution. Write one of your own now, and say in a few words that it is yours. ' + MAY_WRITE + ' ') + (passed ? 'Their own solve stands. Compare the two in a sentence or two, starting from their code, then go on.'
        : visit ? 'Show it, or the version they asked for, and explain it briefly. They solved this problem before: that result stays, and so does the day it comes back. Close with reason "revealed" once they have written again.'
        : 'Explain it starting from what the learner already had, and ask for the missing key idea in one sentence. Then offer once, unless they are tired or out of time: close it and write it themselves now (run works, submit does not). Close with reason "revealed" once they have written again; it comes back in a day either way.'),
    });
  }

  // ------------------------------------------------------------------ close_episode

  async function close_episode(args, c) {
    const ep = requireEpisode(args);
    const evs = episodeEvents(db, ep.episode_id);
    const r = args.reason;
    let ask = null;
    if (r === 'ac') {
      if (ep.format === 'recall') guard(evs.some((e) => e.type === 'recall_answer'), 'no_answer', 'Record the recall answer first.');
      else guard(ep.format === 'solve' && evs.some((e) => e.type === 'submission' && ac(e.payload.verdict)), 'no_ac', 'reason=ac needs an Accepted submission in this episode.');
    } else if (r === 'answered') guard(ep.format === 'check' && evs.some((e) => e.type === 'check_answer' && e.payload.graded), 'no_answer', 'reason=answered needs a graded check answer.');
    else if (r === 'revealed') {
      const shown = evs.findLast((e) => e.type === 'reveal' && !e.payload.after_ac);
      guard(shown, 'no_reveal', 'Nothing was revealed.');
      guard(learnerMessagesSince(db, c.sessionId, shown.event_id).length, 'not_yet', 'The learner has not said anything since the solution was shown. Explain it, ask your question, and close after their next message.');
    }
    else if (r === 'parked') ask = request(c, args.asked, 'episode_closed');
    else if (r === 'seen_before') {
      const msgs = learnerMessagesSince(db, c.sessionId, evs[0]?.event_id ?? 0);
      guard(msgs.some((m) => classifyIntents(m.text).seen_before), 'no_learner_request', 'The learner must say themselves that they have seen this problem.');
    } else if (r === 'no_first_step') guard(ep.mode === 'diagnostic', 'mode', 'no_first_step is for diagnostics only.');
    else if (r === 'timeout') guard(now() - ep.started_ms >= ep.time_box_s * 1000, 'not_yet', 'The time box has not ended.');
    else throw new GuardError('reason', 'Unknown reason.');
    if (ep.format === 'solve') await auditEpisodeSpan(db, ctx, { episode: ep, sessionId: c.sessionId, source: SRC.tutor });
    const before = levelsOf(db);
    emit(c, 'episode_closed', { reason: closeReason(db, ep.episode_id, r), by: 'tool', ...(ask || {}) }, { episode_id: ep.episode_id, slug: ep.slug });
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
      learner_summary: learnerSummaryLine(after, card, followUp, unconfirmedLeak(after), after.outcome === 'parked' && after.slug !== null && readWorkspace(after).sha !== evs[0]?.payload.starter_hash),
      outcome: after.outcome, provenance: after.provenance + (after.hint_level ? `:${after.hint_level}` : '') + (after.assisted_reason ? `(${after.assisted_reason})` : ''),
      predicted_vs_actual: after.confidence_p !== null && after.format === 'solve' && after.timed_indep_ac !== null ? `stated ${Math.round(after.confidence_p * 100)}% · independent timed solve: ${after.timed_indep_ac ? 'yes' : 'no'}` : null,
      next_retest_days: card ? Math.round(daysUntil(card) * 10) / 10 : null,
      level_changes: deltas,
      check: after.format === 'check' ? { correct: Boolean(after.check_correct), note: 'Checks give badges, never levels.' } : undefined,
      follow_up: followUp,
    };
  }

  const daysUntil = (card) => Math.max(0, card.due_ms - now()) / DAY_MS;

  /** Does the attempt not count only because of alarms no judge has read? Then nobody knows that anything was given away. */
  function unconfirmedLeak(ep) {
    const evs = episodeEvents(db, ep.episode_id);
    const leaks = spoilingLeaks(db, ep, evs);
    return leaks.length > 0 && leaks.every((l) => l.payload.needs_judge) && !(ep.mode === 'transfer' && ep.labels_shown === 1)
      && carriedOf(db, evs.find((e) => e.type === 'episode_started')?.payload)?.provenance !== 'contaminated';
  }

  /**
   * What the learner is told when an episode closes, as plain sentences (the tutor relays this in the learner's language,
   * never the internal outcome, provenance or predicted_vs_actual fields).
   */
  function learnerSummaryLine(ep, card, followUp, unconfirmed = false, codeSaved = false) {
    const out = [];
    if (ep.format === 'check' && ep.outcome !== 'answered') out.push('The short check is set aside.');
    else if (ep.format === 'check') out.push(ep.check_correct ? 'Your answer was right.' : episodeEvents(db, ep.episode_id).some((e) => e.type === 'check_answer' && e.payload.status === 'given_up') ? 'You saw the answer; a short check like it comes back soon.' : 'Your answer was not right this time.');
    else if (['solved', 'solved_unconsolidated'].includes(ep.outcome)) {
      if (ep.format === 'solve' && ep.timed_indep_ac === null) out.push("It passes. You had worked on it, or had help on it, within the last day, so this round doesn't count towards your progress. /「通过了。你一天之内刚做过，或看过提示、答案，所以这次不计入进度。」");
      else if (ep.provenance === 'independent') out.push(ep.timed ? 'You solved it on your own, within the time limit.' : 'You solved it on your own, but after the time limit.');
      else if (ep.provenance === 'hinted') out.push('You solved it with hints, so it does not count as solved on your own yet.');
      else if (ep.provenance === 'contaminated') out.push(`It passed, but solution content ${unconfirmed ? 'may have reached' : 'reached'} this session, so it does not count as a solve of yours.`);
      else if (ep.assisted_reason === 'agent_code' && episodeEvents(db, ep.episode_id).find((e) => e.type === 'submission' && ac(e.payload.verdict))?.payload.provenance_snapshot?.outside >= SAME_CODE) out.push('It passed with code from somewhere else, so it does not count as solved on your own yet.');
      else out.push('It passed with help, so it does not count as solved on your own yet.');
    } else if (ep.outcome === 'revealed' && ep.next_interval_days === null) out.push('You looked at the solution. You had solved this one before, and that result stays.');
    else if (ep.outcome === 'revealed') out.push('You saw the solution, so this one does not count as solved on your own.');
    else if (ep.outcome === 'seen_before') out.push('You had met this one before, so this round is not counted. Name it any time to practise it. /「这题你之前见过，这次不计。想练的时候，说题名就行。」');
    else if (ep.outcome === 'parked') out.push('The problem is set aside for another day.' + (codeSaved ? ' Your code is saved; next time starts from an empty file.' : ''));
    else if (ep.outcome === 'timeout') out.push('The time limit ended before a passing submission.');
    if (ep.confidence_p !== null && ep.format === 'solve' && ep.timed_indep_ac !== null && !['parked', 'seen_before'].includes(ep.outcome)) {
      out.push(`Before starting you put your chance of passing on your own in time at about ${Math.round(ep.confidence_p * 100)}%; it ${ep.timed_indep_ac ? 'happened' : 'did not happen this time'}.`);
    }
    if (card) {
      const days = Math.max(1, Math.round(daysUntil(card)));
      out.push(`It comes back in about ${days} day${days === 1 ? '' : 's'}, to redo from a blank file.`);
    }
    if (followUp) out.push('A faster way to solve it exists; it comes back as its own exercise.');
    return out.join(' ');
  }

  function resolveIntegrityProbe(ep, c) {
    const pi = ep.planned_item_id ? db.prepare('SELECT reason FROM plan_items WHERE planned_item_id = ?').get(ep.planned_item_id) : null;
    if (!pi || !pi.reason.startsWith('integrity:hyp:')) return;
    const hypId = pi.reason.slice('integrity:hyp:'.length);
    const ok = ep.format === 'check' ? ep.check_correct === 1 : ep.timed_indep_ac === 1;
    if (['parked', 'seen_before', 'abandoned'].includes(ep.outcome) || (ep.format === 'solve' && ep.timed_indep_ac === null)) return;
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
      expires_ms: daysAfter(now(), P.hypothesis_ttl_days) }, { actor: 'agent', capture: 'relayed' });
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
    const c = { sessionId, attested: att.attested, boxMs: att.at };
    if (!ctx.launchOk) {
      return { ok: false, code: 'no_launch', reason: 'leetcode-learn runs only inside `learnctl study`. Start with `learnctl study`.', phase: null, allowed_next: [] };
    }
    if (!HANDLERS[name]) return { ok: false, code: 'unknown_tool', reason: 'Unknown tool.', phase: null, allowed_next: [] };
    const dispatch = async () => {
      try {
        clockTick(c, name, args);
        return await HANDLERS[name](args, c);
      } catch (e) {
        if (!(e instanceof GuardError)) throw e;
        const open = openEp();
        try { emit(c, 'guard_denied', { guard: e.code, reason: e.reason, tool: name }, { episode_id: open?.episode_id ?? null, slug: open?.slug ?? null }); } catch { /* best effort */ }
        return { ok: false, code: e.code, reason: e.reason, phase: open?.phase ?? null, allowed_next: allowedNext(open, { hasSelfExplanation: open ? hasSelfExplanation(open.episode_id) : false }), ...e.extra };
      }
    };
    const r = await (deps.recovery ? deps.recovery.run(ctx.launch, sessionId, dispatch) : dispatch());
    const failed = rebuildFailure(db);
    if (!failed?.close || failed.told) return r;
    markFailureTold(db);
    return { ...r, notice: `Tell the learner: ${failureText(failed)}. learnctl doctor says what to do.` };
  }

  return { onCall, tools: toolDefs() };
}

/** Method signature lines of the starter snippet, for the leak detector's target-signature feature. */
export function signatureLines(snippet) {
  return String(snippet || '').split('\n').map((l) => l.trim())
    .filter((l) => {
      if (/^def\s+\w+\s*\(/.test(l)) return true;
      const open = l.indexOf('('); // cut there, because one expression for the whole line takes minutes on a long one
      return open > 0 && /^[\w<>\[\],\s]+\s\w+$/.test(l.slice(0, open).trimEnd()) && /^\([^)]*\)\s*\{?$/.test(l.slice(open)) && !/^(class|struct|if|for|while|return)\b/.test(l);
    });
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
