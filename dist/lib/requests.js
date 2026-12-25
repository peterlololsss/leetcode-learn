// What the learner asked for, checked in one place for the tutor's calls and for the confirmation box, so the box never
// opens for a call that would then be refused.
import { episodeEvents } from './events.js';
import { wholeSentence, wordKey } from './verbatim.js';
import { GuardError } from './util.js';
import { solvedHere } from './evidence.js';

export const ASK_PLAN = 'If their message also says what they tried, record only that part as the plan and call this again. Otherwise ask the one question: what would they try first, even a slow way? One line is enough. After their next message call this again with the same sentence, unless that message takes the request back.';

/** The learner's messages of this session, newest first. */
export const messages = (db, sessionId, from) => db.prepare(`SELECT event_id, json_extract(payload, '$.text') AS text FROM events
  WHERE type = 'learner_message' AND session_id = ? AND event_id >= ? ORDER BY event_id DESC`).all(sessionId, from);

/** Is `asked` one or more whole sentences of this message? A message without words, such as "👍", is quoted as a whole. */
const quotes = (asked, text) => wholeSentence(asked, text).ok || (!wordKey(asked) && String(asked).trim() === String(text).trim());

/** The first of `msgs` that holds `asked` as whole sentences and is newer than `spentUpTo`. */
export function findRequest(msgs, asked, spentUpTo = 0) {
  let partial = null;
  let spent = false;
  for (const m of msgs) {
    const r = wholeSentence(asked, m.text);
    const ok = quotes(asked, m.text);
    if (ok && m.event_id > spentUpTo) return { asked, ask_event_id: m.event_id };
    spent ||= ok;
    partial ??= r.full;
  }
  if (spent) throw new GuardError('request_used', 'That message was already acted on. Wait for the learner to ask again, in any words.');
  if (partial) throw new GuardError('partial_quote', `Quote the whole sentence: «${partial}». If it is a request, call again with it.`);
  throw new GuardError('no_learner_request', "`asked` must be the learner's own whole sentence. If they did not ask, do not call this."
    + (msgs[0] ? ` Their last message was: «${String(msgs[0].text).slice(0, 300)}»` : ''));
}

const startedOf = (db, ep) => episodeEvents(db, ep.episode_id).find((e) => e.type === 'episode_started').payload;
export const openedAt = (db, ep) => db.prepare("SELECT event_id AS e FROM events WHERE episode_id = ? AND type = 'episode_started'").get(ep.episode_id).e;

/**
 * May the one question before the solution ("What would you try first?") no longer be asked? It may only while the
 * learner has not written anything since the problem opened, and not again on a problem they left unfinished or, but for
 * its due re-test, solved here.
 */
export function questionSettled(db, ep) {
  return Boolean(db.prepare("SELECT 1 FROM events WHERE type = 'learner_message' AND event_id > ? LIMIT 1").get(openedAt(db, ep))
    || (ep.mode !== 'retrieval' && solvedHere(db, ep.slug))
    || startedOf(db, ep).recent_answer === 1 // they solved it, or had its answer, within the last day
    || db.prepare("SELECT 1 FROM episodes WHERE slug = ? AND episode_id <> ? AND outcome IN ('parked','abandoned','timeout') LIMIT 1").get(ep.slug, ep.episode_id));
}

/**
 * The first message that can speak about the problem this event opened: every message since the previous problem opened
 * or closed, and the message quoted to open it, which may be older when it named several problems.
 */
export function openingMessage(db, sessionId, started) {
  const before = db.prepare("SELECT COALESCE(MAX(event_id), 0) AS e FROM events WHERE type = 'learner_message' AND session_id = ? AND event_id < ?").get(sessionId, started.event_id).e;
  const problem = db.prepare("SELECT COALESCE(MAX(event_id), 0) AS e FROM events WHERE type IN ('episode_started','episode_closed') AND session_id = ? AND event_id < ?").get(sessionId, started.event_id).e;
  return Math.min(before, problem + 1, started.ask ?? Infinity);
}

/**
 * The learner's sentence that asks for the solution of the open problem, or a GuardError. A request stands from the message
 * that opened the problem until it is met. An older one counts when it names this problem by its title: it may have asked
 * for several, and another was opened first.
 */
export function standingRequest(db, ep, asked, sessionId) {
  const from = openingMessage(db, sessionId, { event_id: openedAt(db, ep), ask: startedOf(db, ep).ask_event_id });
  const all = messages(db, sessionId, 0);
  const own = all.filter((m) => m.event_id >= from);
  try { return findRequest(own, asked); } catch (e) {
    const older = e.code === 'no_learner_request' && all.find((m) => m.event_id < from && quotes(asked, m.text));
    if (!older) throw e;
    const item = ep.slug && db.prepare('SELECT slug, title FROM items WHERE slug = ?').get(ep.slug);
    const met = db.prepare("SELECT 1 FROM events WHERE type = 'reveal' AND item_slug = ? AND json_extract(payload, '$.ask_event_id') >= ? LIMIT 1").get(ep.slug, older.event_id);
    const said = String(asked).toLowerCase();
    if (item && !met && (said.includes(item.slug) || said.includes(item.title.toLowerCase()))) return { asked, ask_event_id: older.event_id };
    const naming = own.at(-1);
    throw new GuardError('no_learner_request', 'That sentence is older than the message that opened this problem, so it may be about another one. If it asked for the solution of this one too, '
      + (naming ? `do not ask them again: call this again with the sentence they opened this one with: «${String(naming.text).slice(0, 300)}»` : 'say so and ask for a yes.') + ' If it did not, do not call this.');
  }
}

/** The same, once the one question before the solution is settled. No plan is needed. In a short check it is the answer they ask for. */
export function solutionRequest(db, ep, asked, sessionId) {
  const ask = standingRequest(db, ep, asked, sessionId);
  if (ep.format !== 'solve') return ask;
  const plan = episodeEvents(db, ep.episode_id).find((e) => e.type === 'commitment')?.payload.text;
  if (ep.mode !== 'diagnostic' && !questionSettled(db, ep) && (plan === undefined || wordKey(plan) === wordKey(asked))) throw new GuardError('ask_plan_first', ASK_PLAN);
  return ask;
}

/** The solution that was already shown on this problem, or null. */
export const shownSolution = (db, ep) => episodeEvents(db, ep.episode_id).findLast((e) => e.type === 'reveal') ?? null;
