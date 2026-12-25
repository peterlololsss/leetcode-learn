// A solution that the tutor wrote while no problem was open (hooks.js stop). The learner has seen the answer, so the
// problem comes back in a day. The function's name says which problem it is; an answer in words only is not found.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { appendEvent, SRC } from './events.js';
import { episodeDir, langExt } from './paths.js';
import { auditBlocks, extractCodeBlocks, leavesGap, DETECTOR_VERSION, KEEP } from './leak.js';
import { CHINESE_TITLES, FUNCTION_NAMES, SHARED_OUTSIDE } from './function-names.js';
import { fromElsewhere } from './elsewhere.js';
import { shownUnopened, solvedBefore } from './evidence.js';
import { turnBlocks, transcriptBlocks, blockHash } from './audit.js';
import { messages } from './requests.js';
import { DAY_MS, sha256 } from './util.js';

const NAMES = Object.entries(FUNCTION_NAMES).map(([slug, [name, param]]) => ({ slug, name, param }));
/** A gap that the learner is to fill in. */
const BLANK = /(?<!\w)_{3,}(?!\w)/;
/** A class, or a function with its first parameter, in Python, Java, C++, Go and the like. */
const DEFINITION = /\b(?:class|type)\s+(\w+)|(?:\bdef\s+|\bfunction\s+|[\w>\]&*]\s+)(\w+)\s*\(\s*(?:self\s*,\s*)?([^,)]*)/g;
/** In other languages than Python the line breaks say nothing. */
const inBraces = (code) => !/^[ \t]*(?:def|class)\b[^\n{]*:[ \t]*(?:#[^\n]*)?$/m.test(code) && code.split('\n').some((l) => /[{;]$/.test(l.trimEnd()));
const STRING = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/.source;
const COMMENTS = {
  braces: new RegExp(`(${STRING})|//[^\\n]*|/\\*[^]*?\\*/`, 'g'),
  python: new RegExp(`^[ \\t]*(?:"""[^]*?"""|'''[^]*?''')[ \\t]*$|(${STRING})|#[^\\n]*`, 'gm'), // a docstring too
};
const TOKEN = new RegExp(`${STRING}|[\\p{L}_$][\\p{L}\\p{N}_$]*|\\d[\\w.]*|\\S`, 'gu');
const IDLE = /^(?:import\b|from\s+\S+\s+import\b|#include\b|using\s+namespace\b)|^(?:print|System\.out\.print(?:ln|f)?|console\.log|printf|fmt\.Print(?:ln|f)?)\s*\(.*\);?$|^(?:std::)?cout\s*<<.*;$/;

/** The lines that do something: no comments, imports or prints, nor in Python what stands under the code to try it out. */
function working(code, braces) {
  const lines = code.replace(braces ? /^[ \t]*(?:#include|using namespace)\b.*$/gm : /(?!)/g, '').replace(COMMENTS[braces ? 'braces' : 'python'], (_, string) => string ?? ' ')
    .split('\n').filter((l) => l.trim() && !IDLE.test(l.trim()));
  const last = braces ? -1 : lines.findLastIndex((l) => /^(?:def|class)\b/.test(l));
  const under = last < 0 ? -1 : lines.findIndex((l, i) => i > last && /^[^\s)\]}]/.test(l));
  return under < 0 ? lines : lines.slice(0, under);
}

/** A line of Python without type hints. */
function unhinted(line) {
  if (!/^\s*(?:async\s+)?def\b/.test(line)) return line.replace(/^(\s*(?:self\.)?(\w+))\s*:[^=:]+=(?!=)/, (all, start, name) => (KEEP.has(name) ? all : start + ' ='));
  let depth = 0;
  let hint = -1; // how deep the hint stands that we are in
  let out = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (hint === depth && (depth ? /[,=)]/ : /:/).test(c)) hint = -1;
    else if (hint < 0 && ((depth === 1 && c === ':') || (depth === 0 && line.startsWith('->', i)))) hint = depth;
    if (/[([{]/.test(c)) depth++;
    if (/[)\]}]/.test(c)) depth--;
    if (hint < 0) out += c;
  }
  return out;
}

/**
 * Code as words and signs, for the question whether one text holds another as it is, without `self`. A name that they
 * chose starts with \u0001: another in its place, everywhere, changes nothing. In Python each line begins with how much
 * deeper it stands than the one before, because that can be the correction.
 */
function tokensOf(code, braces) {
  const open = [];
  let depth = 0;
  const all = working(code, braces).flatMap((l) => {
    const words = (braces ? l : unhinted(l)).replace(/\bself\b\s*[,.]?/g, '').match(TOKEN) ?? [];
    if (braces) return words;
    const at = l.search(/\S/);
    while (open.length && open.at(-1) >= at) open.pop();
    const deeper = open.push(at) - depth;
    depth = open.length;
    return ['\n' + deeper, ...words];
  });
  const defined = new Set(all.filter((_, i) => all[i - 1] === 'def'));
  const assigned = new Set(all.filter((_, i) => all[i + 1] === '=' && all[i + 2] !== '=' && !['(', ',', '.'].includes(all[i - 1])));
  return all.map((t, i) => (/^[\p{Ll}_]/u.test(t) && all[i - 1] !== '.' && !(all[i - 1] === '>' && all[i - 2] === '-')
    && (all[i + 1] === '(' ? defined.has(t) : !KEEP.has(t) || assigned.has(t)) ? '\u0001' + t : t));
}

/** Is this code a piece of that text, as it is but for its dress? With a line corrected, added, moved or left out in between it is not. */
function shownAsIs(code, text, braces) {
  if (!code.length) return true; // only comments or prints
  const from = braces ? 0 : 1;
  next: for (let i = 0; i + code.length <= text.length; i++) {
    if (!braces && text[i][0] !== '\n') continue;
    const there = new Map();
    const back = new Map();
    for (let k = from; k < code.length; k++) {
      const [a, b] = [code[k], text[i + k]];
      if (a !== b && !(a[0] === '\u0001' && b[0] === '\u0001')) continue next;
      if ((there.get(a) ?? b) !== b || (back.get(b) ?? a) !== a) continue next;
      there.set(a, b);
      back.set(b, a);
    }
    if (braces || (text[i + code.length] ?? '\n')[0] === '\n') return true; // else their line goes on
  }
  return false;
}
const plain = (word) => word.replaceAll('_', '').toLowerCase();

/**
 * The problems that this text holds a whole solution to, in code that is not the learner's own as they wrote it.
 * @param {string[]} said the learner's messages
 * @param {string[]} [files] their files
 * @returns {string[][]} for each solution its problem, or all the problems that share the function's name
 */
export function solutionsIn(text, said, files = []) {
  const blocks = extractCodeBlocks(text).map((b) => b.code);
  if (!blocks.length) return [];
  const own = [...said.filter((t) => !fromElsewhere(t).length), ...files];
  const read = {};
  const code = blocks.filter((c) => {
    const braces = inBraces(c);
    const tokens = tokensOf(c, braces);
    return !(read[braces] ??= own.map((o) => tokensOf(o, braces))).some((o) => shownAsIs(tokens, o, braces));
  }).join('\n');
  if (BLANK.test(code)) return [];
  const found = new Map();
  for (const [, cls, fn, first = ''] of code.matchAll(DEFINITION)) {
    const words = first.split(/\W+/).filter(Boolean);
    const slugs = NAMES.filter(({ name, param }) => (Array.isArray(param) ? name === cls && param.every((m) => new RegExp(`(?<![.\\w])${m}\\s*\\(`, 'i').test(code)) : fn && plain(name) === plain(fn) && words.some((w) => plain(w) === plain(param)))).map((x) => x.slug);
    if (slugs.length) found.set(cls || fn, { slugs, signature: cls || `def ${fn}(self, ${words[0]})`, cls });
  }
  // A design problem is often solved without a loop, which the rule for whole code asks for. There the class with all its methods and enough code decide.
  const whole = ({ signature, cls }) => auditBlocks([{ kind: 'text', text: '```\n' + code + '\n```' }], { phase: 'PRESENTED', mode: 'acquisition', granted_rung: 0, target_signature: [signature], no_judge: true })
    .findings.some((f) => f.kind === 'code' && (cls ? f.severity === 'full' || (f.features.new_stmts >= 5 && !leavesGap(code)) : f.features.rules.includes('target_signature') && f.severity === 'full'));
  return [...found.values()].filter(whole).map((x) => x.slugs);
}

/** The same, with the files of their own attempts at these problems counted as their code, too. */
function notFromFiles(db, home, text, said, slugs) {
  const files = slugs.flatMap((slug) => db.prepare('SELECT episode_id, lang FROM episodes WHERE slug = ?').all(slug)).flatMap((ep) => {
    try { return [readFileSync(path.join(episodeDir(home, ep.episode_id), 'solution.' + langExt(ep.lang || 'python3')), 'utf8')]; } catch { return []; }
  });
  return solutionsIn(text, said, files);
}

/** solutionsIn without their own file of a problem they have not solved: shown to them again, it is no answer. */
export function solutionsShown(db, home, text, said) {
  const found = solutionsIn(text, said);
  const unsolved = [...new Set(found.flat())].filter((slug) => !solvedBefore(db, slug));
  return unsolved.length ? notFromFiles(db, home, text, said, unsolved) : found;
}

const spaced = (s) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const itemsOf = (db, slugs) => slugs.map((s) => db.prepare('SELECT slug, title FROM items WHERE slug = ?').get(s)).filter(Boolean);

/** The spaced text without this problem's name. "House Robber II" does not name "House Robber", nor 「有效的括号字符串」 「有效的括号」. */
const withoutName = (item, text) => [...(CHINESE_TITLES[item.slug] ?? []).map((n) => `${n}(?! ?(?:i{2,3}|iv|v)(?![a-z0-9])| ?[2-5](?![\\d分个遍次天小时道种])|的个数|的数目|字符串|子串|子序列)`),
  ...[item.title, item.slug].map((n) => `(?<![a-z0-9])${spaced(n)}(?![a-z0-9]| (?:i{2,3}|iv|v|with)(?![a-z0-9]))`)].reduce((t, n) => t.replace(new RegExp(n, 'g'), ' '), text);
const names = (item, text) => withoutName(item, spaced(text)) !== spaced(text);

/** What they wrote since the last problem closed. When it closed in this very turn, the message that began the turn counts. */
function sinceClose(db, sessionId, asked) {
  const at = db.prepare("SELECT COALESCE(MAX(event_id), 0) AS e FROM events WHERE type = 'episode_closed' AND session_id = ? AND event_id < ?").get(sessionId, asked[0]?.event_id ?? 0).e;
  return asked.filter((m) => m.event_id > at).map((m) => m.text);
}

/** The calls for the answer of a problem that could not be opened (tools.js answerUnopened), newest first, since a problem was opened before their last message. */
const wantedCalls = (db, sessionId, asked) => db.prepare(`SELECT event_id, ts_ms, item_slug AS slug, json_extract(payload, '$.item') AS item FROM events
  WHERE type = 'guard_denied' AND session_id = ? AND json_extract(payload, '$.wants') = 'answer'
    AND event_id > (SELECT COALESCE(MAX(event_id), 0) FROM events WHERE type = 'episode_started' AND session_id = ? AND event_id < ?) ORDER BY event_id DESC`)
  .all(sessionId, sessionId, asked[0]?.event_id ?? 0);

/** Which of these problems such a call was for, unless they named another of them after it. */
function wanted(db, items, sessionId, asked) {
  const calls = wantedCalls(db, sessionId, asked);
  const other = calls.findIndex((c) => !c.slug); // a later call for a problem outside the list: it may be the sequel with the same function
  const call = calls.slice(0, other < 0 ? undefined : other).find((c) => items.some((i) => i.slug === c.slug));
  const later = call ? asked.filter((m) => m.event_id > call.event_id) : [];
  return call && !items.some((i) => i.slug !== call.slug && later.some((m) => names(i, m.text))) ? items.find((i) => i.slug === call.slug) : null;
}

/** For the tutor, with their next two messages: the answer that they asked for and did not get yet. */
export function answerOwed(db, input) {
  const asked = messages(db, input.session_id, 0);
  const [call] = wantedCalls(db, input.session_id, asked);
  if (!call || asked.filter((m) => m.event_id > call.event_id).length > 2 || (call.slug && shownUnopened(db, call.slug, call.ts_ms - 1))) return null;
  const written = (b) => b.kind === 'text' && extractCodeBlocks(b.text).some((x) => x.code.trim().split('\n').length > 2);
  try { if (transcriptBlocks(input.transcript_path, { sinceMs: call.ts_ms }).some(written)) return null; } catch { /* not readable: ask for it once more */ }
  return `They asked for the answer to ${itemsOf(db, [call.slug])[0]?.title ?? call.item}, which could not be opened: write a full solution in this reply, unless they no longer want it${call.slug ? '' : ' or it may be from a running contest'}. That is allowed here.`;
}

/**
 * Is a solution to one of `slugs` one to `slug`? Yes when no other problem has a function of that name. Otherwise only
 * when their messages since the last close name this problem, and no other one, nor say a word of its title elsewhere.
 */
export function tells(db, slugs, slug, sessionId, asked) {
  if (!slugs.includes(slug)) return false;
  if (slugs.length === 1 && !SHARED_OUTSIDE.has(slug)) return true;
  const call = wanted(db, itemsOf(db, slugs), sessionId, asked);
  if (call) return call.slug === slug;
  const texts = sinceClose(db, sessionId, asked);
  const [item] = itemsOf(db, [slug]);
  if (!item || !texts.some((t) => names(item, t)) || itemsOf(db, slugs).some((i) => i.slug !== slug && texts.some((t) => names(i, t)))) return false;
  const words = spaced(item.title).split(' ').filter((w) => w.length > 3);
  const parts = (CHINESE_TITLES[slug] ?? []).flatMap((n) => Array.from({ length: n.length - 3 }, (_, i) => n.slice(i, i + 4)));
  return !texts.some((t) => { const rest = withoutName(item, spaced(t)); return rest.split(' ').some((w) => words.includes(w)) || parts.some((p) => rest.includes(p)); });
}

/** Which of the problems that share a function's name is meant: the one whose answer was called for, that they named just now, or that was open last. */
function meant(db, items, sessionId, asked) {
  const call = wanted(db, items, sessionId, asked);
  if (call) return call;
  // `search(nums)` is any plain binary search, too: there only what they wrote since the last problem closed can name one.
  const recent = (items.length > 1 ? sinceClose(db, sessionId, asked) : asked.map((m) => m.text)).slice(0, 3);
  const named = items.filter((i) => recent.some((t) => names(i, t)));
  if (named.length) return named.length === 1 ? named[0] : null;
  if (items.length > 1) return null;
  const last = db.prepare("SELECT item_slug AS slug FROM events WHERE type = 'episode_started' AND session_id = ? ORDER BY event_id DESC LIMIT 1").get(sessionId)?.slug;
  return items.find((i) => i.slug === last && ![i.title, ...(CHINESE_TITLES[i.slug] ?? [])].some((n) => recent.some((t) => spaced(t).includes(spaced(n))))) ?? null;
}

/**
 * Record the solutions in the turn that just ended, with no problem open. When it ended with one that was opened in this
 * turn (`opened`), only what was written before that, on other problems.
 * @returns {string[]} what the learner reads: one line for each problem that they had not solved before, or whose re-test was due and moves
 */
export function recordUnopened(db, ctx, { input, simulation, now, opened = null }) {
  const blocks = turnBlocks({ started_ms: 0 }, input, now).filter((b) => b.kind === 'text' && (!opened || b.ts < opened.started_ms));
  const asked = messages(db, input.session_id, 0);
  const said = asked.map((m) => m.text);
  const notices = [];
  for (const b of blocks) {
    for (const slugs of solutionsShown(db, ctx.home, b.text, said)) {
      const items = itemsOf(db, slugs);
      const item = items.length === 1 && !SHARED_OUTSIDE.has(items[0].slug) ? items[0] : meant(db, items, input.session_id, asked);
      // Solved or seen within a day: another version of it, or the same answer once more.
      if (!item || item.slug === opened?.slug || shownUnopened(db, item.slug, now - DAY_MS)
        || db.prepare('SELECT 1 FROM episodes WHERE slug = ? AND closed_ms > ? AND (first_ac_ms IS NOT NULL OR revealed_ms IS NOT NULL)').get(item.slug, now - DAY_MS)) continue;
      const solved = solvedBefore(db, item.slug);
      const due = () => Boolean(db.prepare('SELECT 1 FROM cards WHERE slug = ? AND due_ms <= ?').get(item.slug, now));
      const wasDue = solved && due();
      const ownFile = solved && !notFromFiles(db, ctx.home, b.text, said, [item.slug]).flat().includes(item.slug);
      const e = appendEvent(db, ctx, {
        type: 'leak_detected', actor: 'agent', source: SRC.hook('Stop'), capture: 'computed', session_id: input.session_id, item_slug: item.slug, attested: 1,
        event_uuid: 'unopened-' + sha256([input.session_id, item.slug, asked[0]?.event_id, blockHash(b)].join('|')).slice(0, 32),
        payload: { unopened: 1, severity: 'full', kind: 'code', k_equiv: 5, source: 'deterministic', detector_version: DETECTOR_VERSION, displayed: true, message_ref: b.ref, ...(ownFile ? { own_file: 1 } : {}), ...(simulation ? { simulation: 1 } : {}) },
      });
      if (!e.duplicate && !solved) notices.push(`leetcode-learn: ${item.title}: you saw the answer, so it comes back in a day. 这题看过答案了，过一天再重做。`);
      if (!e.duplicate && wasDue && !due()) notices.push(`leetcode-learn: ${item.title}: it was due, but you looked at the answer, so its re-test moves to tomorrow. 这题到期该重做了，但你看过答案，所以推到明天。`);
    }
  }
  return notices;
}
