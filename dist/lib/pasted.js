// Is the code in the learner's file theirs? They may have pasted it from elsewhere and said so, or said that somebody
// else's code is in the file. The hook asks before the confirmation box, the tutor when it submits: both ask here.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { episodeEvents } from './events.js';
import { setAsideBefore } from './evidence.js';
import { fromElsewhere, onlyAsks, proseOf, saysOwn, takesBack, SAME_CODE } from './elsewhere.js';
import { containment, extractCodeBlocks, fingerprint } from './leak.js';
import { episodeDir, langExt } from './paths.js';
import { messages, openedAt, openingMessage } from './requests.js';
import { sha256 } from './util.js';
import { tokens, wholeSentence, wordKey } from './verbatim.js';

/** Code normalized for "changed code" checks: comments and blank lines dropped, whitespace collapsed. */
export function normalizeCode(code) {
  return String(code).split('\n').map((l) => l.replace(/#.*$|\/\/.*$/, '').trim()).filter(Boolean).join('\n').replace(/\s+/g, ' ');
}

export function readWorkspace(home, ep) {
  const f = path.join(episodeDir(home, ep.episode_id), 'solution.' + langExt(ep.lang));
  const code = existsSync(f) ? readFileSync(f, 'utf8') : '';
  return { file: f, code, sha: sha256(code), norm: sha256(normalizeCode(code)) };
}

/** The learner's messages of this attempt, newest first, with those of the set-aside ones it continues. */
export function attemptMessages(db, ep) {
  const said = [];
  for (let at = ep, until = Infinity; at;) {
    const started = openedAt(db, at);
    const { ask_event_id: ask } = episodeEvents(db, at.episode_id).find((e) => e.type === 'episode_started').payload;
    said.push(...messages(db, at.session_id, openingMessage(db, at.session_id, { event_id: started, ask })).filter((m) => m.event_id <= until));
    at = setAsideBefore(db, at);
    until = at?.closed_event;
  }
  return said;
}

const codeIn = (m) => extractCodeBlocks(m.text).map((b) => b.code);
/** Did they paste code in this attempt? */
export const pastedAny = (db, ep) => attemptMessages(db, ep).some((m) => codeIn(m).length);

/**
 * How much of the file is code that is not theirs, by their own words. That they said so is found by the patterns
 * (elsewhere.js), or by the tutor, who quotes their sentence (`quote`) and is believed only when the words are theirs and
 * the file is the pasted code: in the message with these words, or, without code there, in any that does not call it their
 * own. When they pasted no code at all, their sentence is about the file, unless it calls the code their own or only asks to
 * submit it. The box for the submission says so, and they have the last word: there, and later by calling the code theirs.
 * Only what the patterns find beside pasted code stays.
 * What was found stands for a later version of the same file. A file they had run or handed in before is theirs,
 * unless it was found then not to be.
 * @returns {{outside?: number, outside_ref?: number, said_ref?: number, outside_fp?: number[]}} it counts from SAME_CODE on; outside_fp: the file's fingerprint, when they pasted no code to compare a later version with
 */
export function pastedCode(db, ep, ws, quote) {
  const fp = fingerprint(ws.code);
  const said = attemptMessages(db, ep);
  const share = (prints) => Math.max(0, ...prints.map((p) => Number(containment(fp, p).toFixed(3))));
  const shareOf = (codes) => share(codes.map((code) => fingerprint(code)));
  const words = wordKey(quote ?? '');
  // A word or two ("no", "none") is in almost any message. Two Chinese characters are about one word.
  const long = tokens(quote).reduce((n, t) => n + (/\p{Script=Han}/u.test(t) ? 0.5 : 1), 0) > 2;
  const quoted = words && !onlyAsks(quote) ? said.filter((m) => { const prose = proseOf(m.text); return long ? wordKey(prose).includes(words) : wholeSentence(quote, prose).ok; }) : [];
  const foundBefore = db.prepare(`SELECT json_extract(payload, '$.provenance_snapshot') AS p FROM events WHERE item_slug = ? AND type = 'submission'
                                     AND json_extract(payload, '$.provenance_snapshot.outside') >= ?`).all(ep.slug, SAME_CODE).map((r) => JSON.parse(r.p));
  const takenBack = (ref) => said.some((m) => m.event_id > ref && takesBack(m.text));
  // About the file: a word or two must say it by themselves ("not mine"), and a sentence that was already used speaks only of the file it was used for.
  const ref = quoted[0]?.event_id;
  if (ref && !said.some((m) => codeIn(m).length) && (long ? !saysOwn(quote) : fromElsewhere(`${quote}\n\`\`\`\nx\n\`\`\``).length)
    && !foundBefore.some((p) => p.outside_ref === ref) && !takenBack(ref)) return { outside: 1, outside_ref: ref, said_ref: ref, outside_fp: fp };
  const withCode = quoted.filter((m) => codeIn(m).length);
  const told = new Set((!ref || takenBack(ref) ? [] : withCode.length ? withCode : said.filter((m) => !saysOwn(m.text))).map((m) => m.event_id));
  const copied = (norm) => db.prepare(`SELECT 1 FROM events WHERE item_slug = ? AND type = 'submission' AND json_extract(payload, '$.norm_hash') = ? AND json_extract(payload, '$.provenance_snapshot.outside') >= ? LIMIT 1`).get(ep.slug, norm, SAME_CODE);
  let best = {};
  for (const m of said) {
    const earlier = foundBefore.filter((p) => p.outside_ref === m.event_id && !takenBack(p.said_ref ?? p.outside_ref));
    let found = { outside: shareOf(fromElsewhere(m.text)), outside_ref: m.event_id };
    if (found.outside < SAME_CODE && (told.has(m.event_id) || earlier.length)) {
      const outside = Math.max(shareOf(codeIn(m)), share(earlier.map((p) => p.outside_fp ?? [])));
      if (outside >= SAME_CODE) found = { outside, outside_ref: m.event_id, ...(told.has(m.event_id) ? { said_ref: quoted[0].event_id } : {}) };
    }
    if (found.outside <= (best.outside ?? 0)) continue;
    if (!db.prepare(`SELECT 1 FROM events WHERE item_slug = ? AND event_id < ? AND type IN ('run_result','submission') AND json_extract(payload, '$.norm_hash') = ? LIMIT 1`).get(ep.slug, m.event_id, ws.norm)
      || copied(ws.norm)) best = found;
  }
  return best;
}
