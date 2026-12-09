// Answer parsers, one per `answer_parse`. Forgiving about formatting, strict
// about meaning. Every parser returns
//   {status: 'ok', value}            one answer was read
//   {status: 'ambiguous', candidates} two or more different answers were read
//   {status: 'unparseable'}           nothing of the expected shape was found
//
// Shared rules:
// - Text is NFKC-normalized (full-width digits and punctuation become ASCII);
//   U+2212 minus and CJK punctuation are mapped to ASCII.
// - An integer is an optional "-" and digits, not glued to letters or to a
//   decimal point ("x1", "1st", "1.5" are not integers). "-" counts as a sign
//   only when it does not follow a letter or digit.
// - Labels are dropped first: "step 3", "pass 2", "iteration 1", "loop 4",
//   "round 1", "#2", "第3步", and indexing like "dp[3][4]" or "a[2]".
// - A list is either a [bracketed] group of integers, or a run of integers
//   separated only by spaces, commas, semicolons, pipes, arrows (->, =>, →)
//   or the words "and"/"then". If [bracketed] groups exist they are the
//   candidates and numbers outside them are prose; otherwise every run of two
//   or more integers is a candidate (a lone integer next to such a run is
//   prose, e.g. "after 2 pops: 1 3 9"). One distinct candidate is the answer;
//   several distinct candidates are ambiguous.
import { findMentions } from './aliases.js';

/** Normalize punctuation and width. */
export function normalizeText(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/[−‒–—―]/g, (c) => (c === '−' ? '-' : ' - '))
    .replace(/[、]/g, ',')
    .replace(/[。]/g, '.')
    .replace(/[【〔]/g, '[')
    .replace(/[】〕]/g, ']')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"');
}

const LABEL_RES = [
  /\b(?:step|pass|iteration|iter|loop|round|line|call|op|operation)\s*#?\s*\d+\b/gi,
  /#\s*\d+\b/g,
  /第\s*\d+\s*[步次轮个]?/g,
  /\b[a-z_]\w*(?:\[\s*-?\d+\s*\])+/gi, // dp[3][4], a[2] (no space before the bracket)
  /\b[a-z_]\w*\s*\(\s*-?\d+\s*,\s*-?\d+\s*\)\s*(?==)/gi, // dp(3, 4) =
];

/** Drop labels and index expressions (see header). */
export function stripLabels(text) {
  let s = text;
  for (const re of LABEL_RES) s = s.replace(re, ' ');
  return s;
}

const INT_RE = /(?<![\p{L}\p{N}_.])-?\d+(?![\p{L}_]|\.\d)/gu;

/** All integers with positions. */
export function findInts(text) {
  return [...text.matchAll(INT_RE)].map((m) => ({ v: Number(m[0]), start: m.index, end: m.index + m[0].length }));
}

const isSeparatorGap = (gap) =>
  gap
    .replace(/->|=>|→|⇒|⟶/g, ' ')
    .replace(/\b(?:and|then)\b/gi, ' ')
    .replace(/[\s,;|]+/g, '') === '';

/** Maximal runs of integers joined only by separators. */
export function intRuns(text) {
  const ints = findInts(text);
  const runs = [];
  let cur = null;
  for (let k = 0; k < ints.length; k++) {
    if (cur && isSeparatorGap(text.slice(ints[k - 1].end, ints[k].start))) cur.push(ints[k].v);
    else { cur = [ints[k].v]; runs.push(cur); }
  }
  return runs;
}

const LIST_CONTENT = /^[\s\d,;|\-]*$/;
const INNER_BRACKETS = /\[([^\[\]]*)\]/g;

/** [bracketed] integer groups (innermost brackets with integer-only content). */
export function bracketLists(text) {
  const out = [];
  for (const m of text.matchAll(INNER_BRACKETS)) {
    if (!LIST_CONTENT.test(m[1])) continue;
    const ints = findInts(m[1]).map((x) => x.v);
    if (!isSeparatorGap(m[1].replace(INT_RE, ' '))) continue;
    out.push({ list: ints, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** Canonical JSON (object keys sorted), so equal readings compare equal. */
const keyOf = (v) => (v === null || typeof v !== 'object' ? JSON.stringify(v)
  : Array.isArray(v) ? `[${v.map(keyOf).join(',')}]`
    : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${keyOf(v[k])}`).join(',')}}`);
function decide(candidates) {
  const distinct = [];
  const seen = new Set();
  for (const c of candidates) {
    const k = keyOf(c);
    if (!seen.has(k)) { seen.add(k); distinct.push(c); }
  }
  if (!distinct.length) return { status: 'unparseable' };
  if (distinct.length === 1) return { status: 'ok', value: distinct[0] };
  return { status: 'ambiguous', candidates: distinct };
}

const EMPTY_WORDS = /\b(?:empty|none|nothing)\b|空/i;

/**
 * int_list. "[1, 3, 9]", "1 3 9", "1,3,9", "1 -> 3 -> 9" are the same list.
 * "[]" or the word "empty" with no numbers at all is the empty list.
 * @param {string} text
 * @returns {{status: string, value?: number[], candidates?: number[][]}}
 */
export function parseIntList(text) {
  const s = stripLabels(normalizeText(text));
  const groups = bracketLists(s);
  if (groups.length) return decide(groups.map((g) => g.list));
  const runs = intRuns(s);
  const long = runs.filter((r) => r.length >= 2);
  if (long.length) return decide(long); // lone numbers next to a real list are prose
  if (runs.length) return decide(runs);
  if (EMPTY_WORDS.test(s)) return { status: 'ok', value: [] };
  return { status: 'unparseable' };
}

const CYCLE_POS = /\bcycl(?:e|es|ic)\b|\bimpossible\b|\bno (?:valid |complete |full |topological )?order(?:ing)?\b|有环|成环|存在环|环路|不存在拓扑序/i;
const CYCLE_NEG = /\b(?:no|not|without|isn'?t|never)\s+(?:an?\s+|any\s+)?cycl(?:e|es|ic)\b|无环|没有环|不存在环|不成环/gi;

/**
 * int_list with a token alternative (the Kahn template's "cycle"). A
 * non-negated cycle word with no numbers is the token. A cycle word with
 * numbers is the token when the numbers form a closed walk ("cycle: 1 -> 2 ->
 * 1"), else ambiguous. A negated word ("no cycle", "无环") is ignored.
 * @param {string} text
 * @param {string} token
 */
export function parseIntListOrToken(text, token) {
  const s = normalizeText(text);
  const withoutNeg = s.replace(CYCLE_NEG, ' ');
  const tokenRe = new RegExp(`\\b${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  const hasToken = CYCLE_POS.test(withoutNeg) || tokenRe.test(withoutNeg);
  const list = parseIntList(withoutNeg);
  if (!hasToken) return list;
  if (list.status === 'unparseable') return { status: 'ok', value: token };
  if (list.status === 'ok' && list.value.length >= 2 && list.value[0] === list.value[list.value.length - 1]) {
    return { status: 'ok', value: token };
  }
  const cands = list.status === 'ok' ? [list.value] : list.candidates;
  return { status: 'ambiguous', candidates: [token, ...cands] };
}

const PAIR_RE = /[\(\[]\s*(-?\d+)\s*[,;\s]\s*(-?\d+)\s*[\)\]]/g;

/**
 * A trailing pair with lo == hi is the state after the loop, never the start
 * of a pass (the loop runs only while lo < hi): read it as the final value,
 * unless a different final value was also written.
 */
function foldEndState(v) {
  const last = v.pairs[v.pairs.length - 1];
  if (v.pairs.length < 2 || last[0] !== last[1] || (v.final !== null && v.final !== last[0])) return v;
  return { pairs: v.pairs.slice(0, -1), final: last[0] };
}

/**
 * int_pair_list: a list of (lo, hi) pairs followed by one final integer.
 * Accepts "(0, 10), (0, 5), (3, 5), 3", "[[0,10],[0,5]], 3", "lo=0 hi=10;
 * lo=0 hi=5; final lo = 3", "0 10, 0 5, 3", line-numbered lists, and so on.
 * The words lo, hi, final, answer, result are ignored. With pairs written in
 * brackets, the integers outside them must be a single value (the final lo;
 * missing gives final = null). Without brackets, a single run of an odd
 * number (>= 3) of integers is read as pairs plus the final value.
 * @param {string} text
 * @returns {{status: string, value?: {pairs: number[][], final: number|null}}}
 */
export function parseIntPairList(text) {
  let s = stripLabels(normalizeText(text));
  s = s.replace(/^\s*\d+\s*[.):]\s+/gm, ' '); // "1. (0, 10)" numbered lines
  // "mid = 3" beside a state is working, not part of the answer.
  s = s.replace(/\bmid(?:dle|point)?[ \t]*(?:=|:|is)?[ \t]*-?\d+\b/gi, ' ');
  // Shapes that cannot be paired by position when no brackets are used: a "lo hi mid"
  // table, or lo and hi written as two separate lists ("lo: 0, 4, 6; hi: 7, 7, 7").
  const unpairable = /^[^\d\n]*\bmid(?:dle|point)?\b[^\d\n]*$/im.test(s) || /\b(?:lo|low|left)\s*[:=]?\s*-?\d+\s*[,\s]\s*-?\d+/i.test(s);
  // A value written right after the word "final" is the final value, whatever other numbers the remark holds.
  const labelled = [...new Set([...s.matchAll(/\bfinal(?:ly)?\b[ \t]*(?:(?:lo|low|left|answer|value|result)\b[ \t]*)?(?:=|:|is\b|->|→)?[ \t]*(-?\d+)(?![\p{L}_]|\.\d)/giu)].map((m) => Number(m[1])))];
  s = s.replace(/\b(?:lo|hi|low|high|left|right|final|finally|answer|result|returns?|is|=|:)\b/gi, ' ').replace(/[=:]/g, ' ');
  const pairs = [];
  for (const m of s.matchAll(PAIR_RE)) pairs.push([Number(m[1]), Number(m[2])]);
  if (pairs.length) {
    const rest = s.replace(PAIR_RE, ' ');
    const outside = [...new Set(findInts(rest).map((x) => x.v))];
    if (outside.length > 1 && labelled.length === 1) return { status: 'ok', value: foldEndState({ pairs, final: labelled[0] }) };
    if (outside.length > 1) {
      return { status: 'ambiguous', candidates: outside.map((f) => ({ pairs, final: f })) };
    }
    return { status: 'ok', value: foldEndState({ pairs, final: outside.length ? outside[0] : null }) };
  }
  const runs = intRuns(s);
  const shaped = runs.filter((r) => r.length >= 2);
  if (!shaped.length) return { status: 'unparseable' };
  if (unpairable) return { status: 'ambiguous', candidates: shaped };
  return decide(shaped.map((r) => {
    const ps = [];
    for (let k = 0; k + 1 < r.length; k += 2) ps.push([r[k], r[k + 1]]);
    return foldEndState({ pairs: ps, final: r.length % 2 ? r[r.length - 1] : null });
  }));
}

const NUMBER_WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const ZH_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/**
 * int: one integer. Repeating the same value is fine; two different values
 * are ambiguous. English number words zero..twelve are read when there is no
 * digit; a lone Chinese numeral is read when it is the whole answer.
 * @param {string} text
 */
export function parseIntAnswer(text) {
  const s = stripLabels(normalizeText(text));
  const ints = findInts(s).map((x) => x.v);
  if (ints.length) return decide(ints);
  const words = [...s.toLowerCase().matchAll(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/g)].map((m) => NUMBER_WORDS[m[1]]);
  if (words.length) return decide(words);
  const t = s.trim().replace(/[。.!！]$/, '');
  if (t.length === 1 && t in ZH_DIGITS) return { status: 'ok', value: ZH_DIGITS[t] };
  return { status: 'unparseable' };
}

/**
 * node_alias: the set of catalog nodes the answer names.
 * - Mentions are found by `findMentions` (longest alias first, on token
 *   boundaries, English and Chinese).
 * - A negated mention ("not a heap", "rather than a hash map", "不用堆") is
 *   dropped.
 * - A weak mention (a one-word alias that is also an ordinary word, such as
 *   "set" or "counting") counts only when no strong mention exists.
 * - A mention whose alias belongs to several nodes is kept as a group of
 *   alternatives; the grader decides whether the choice matters.
 * @param {string} text
 * @param {Map<string, string[]>} aliasIndex
 * @returns {{status: string, value?: {nodes: string[], groups: string[][], mentions: string[]}}}
 */
export function parseNodeAlias(text, aliasIndex) {
  if (!(aliasIndex instanceof Map)) throw new TypeError('classify grading needs ctx.aliasIndex (buildAliasIndex(nodes))');
  const all = findMentions(normalizeText(text), aliasIndex).filter((m) => !m.negated);
  const strong = all.filter((m) => !m.weak);
  const used = strong.length ? strong : all;
  if (!used.length) return { status: 'unparseable' };
  const groups = [];
  const seen = new Set();
  for (const m of used) {
    const k = m.ids.join('|');
    if (!seen.has(k)) { seen.add(k); groups.push(m.ids); }
  }
  const nodes = [...new Set(groups.flat())].sort();
  return { status: 'ok', value: { nodes, groups, mentions: used.map((m) => m.alias) } };
}

// ------------------------------------------------------------- json_input

/** Balanced {...} substrings. */
function braceObjects(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '{') continue;
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === '{') depth++;
      else if (s[j] === '}' && --depth === 0) { out.push({ text: s.slice(i, j + 1), start: i, end: j + 1 }); i = j; break; }
    }
  }
  return out;
}

/** JSON.parse, then a relaxed retry (single quotes, bare keys, Python literals). */
function looseJson(text) {
  try { return { ok: true, v: JSON.parse(text) }; } catch { /* relaxed retry */ }
  const relaxed = text
    .replace(/'/g, '"')
    .replace(/([{,]\s*)([A-Za-z_][\w ]*?)\s*:/g, '$1"$2":')
    .replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false').replace(/\bNone\b/g, 'null')
    .replace(/,\s*([}\]])/g, '$1');
  try { return { ok: true, v: JSON.parse(relaxed) }; } catch { return { ok: false }; }
}

const normWord = (w) => String(w).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Coerce a JSON value to the field's type; returns undefined when it cannot. */
function coerce(type, v) {
  const num = (x) => (typeof x === 'number' ? x : typeof x === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(x) ? Number(x) : NaN);
  if (type === 'int') {
    const n = num(v);
    return Number.isNaN(n) ? undefined : n;
  }
  if (!Array.isArray(v)) return undefined;
  const arr = v.map(num);
  return arr.some(Number.isNaN) ? undefined : arr;
}

/** Map an object's keys to canonical fields by their synonym words. */
function fromObject(obj, fields) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const out = {};
  for (const [rawKey, rawVal] of Object.entries(obj)) {
    const k = normWord(rawKey);
    for (const [field, spec] of Object.entries(fields)) {
      if (k === field.toLowerCase() || spec.words.includes(k)) {
        const v = coerce(spec.type, rawVal);
        if (v !== undefined && !(field in out)) out[field] = v;
      }
    }
  }
  return Object.keys(fields).every((f) => f in out) ? out : null;
}

/** A two-element array [list, int] or [int, list], assigned by type. */
function fromArray(arr, fields) {
  if (!Array.isArray(arr) || arr.length !== 2) return null;
  const listField = Object.keys(fields).find((f) => fields[f].type === 'list');
  const intField = Object.keys(fields).find((f) => fields[f].type === 'int');
  const fieldCount = Object.keys(fields).length;
  if (!listField || !intField || fieldCount !== 2) return null;
  const [p, q] = arr;
  const tryPair = (l, n) => {
    const lv = coerce('list', l), nv = coerce('int', n);
    return lv !== undefined && nv !== undefined ? { [listField]: lv, [intField]: nv } : null;
  };
  return tryPair(p, q) ?? tryPair(q, p);
}

const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * json_input: a counterexample input. Tried in order:
 *  1. JSON (or relaxed JSON / a Python dict) objects in the text, keys mapped
 *     to the template's fields through synonym words (e.g. "arr" -> nums);
 *  2. a two-element JSON array [list, number] (either order);
 *  3. key/value literals: `coins = [1, 3, 4], amount = 6`, `k: 1`, `t is 5`,
 *     `nums 1 -1 1`; a field still missing is filled from the single
 *     remaining [bracketed] list or the single remaining integer.
 * Two different readings are ambiguous. Numbers are coerced, not validated:
 * an input that parses but breaks the constraints is graded incorrect by the
 * grader, so `{"coins": [2, 3], "amount": 7}` is read here and rejected there.
 * @param {string} text
 * @param {Record<string, {type: 'list'|'int', words: string[]}>} fields
 * @returns {{status: string, value?: object, candidates?: object[]}}
 */
export function parseJsonInput(text, fields) {
  const full = normalizeText(text);
  // 1. objects
  const objs = [];
  for (const o of braceObjects(full)) {
    const j = looseJson(o.text);
    if (j.ok) { const v = fromObject(j.v, fields); if (v) objs.push(v); }
  }
  if (objs.length) return decide(objs);
  // 2. a two-element array, either the whole answer or a bracket group in it
  const arrays = [];
  const whole = looseJson(full.trim());
  if (whole.ok) { const v = fromArray(whole.v, fields); if (v) arrays.push(v); }
  if (!arrays.length) {
    for (const m of full.matchAll(/\[\s*(?:\[[^\[\]]*\]\s*,\s*-?\d+|-?\d+\s*,\s*\[[^\[\]]*\])\s*\]/g)) {
      const j = looseJson(m[0]);
      if (j.ok) { const v = fromArray(j.v, fields); if (v) arrays.push(v); }
    }
  }
  if (arrays.length) return decide(arrays);
  // 3. key/value literals; an index expression such as a[0] or nums[1] is prose, not a list
  const s = full.replace(/(?<![\p{L}\p{N}_])[A-Za-z_]\w*(?:\[\s*-?\d+\s*\])+/gu, (m) => ' '.repeat(m.length));
  const found = {};
  const consumed = [];
  for (const [field, spec] of Object.entries(fields)) {
    const words = [...new Set([field.toLowerCase(), ...spec.words])].sort((p, q) => q.length - p.length).map(esc);
    const value = spec.type === 'list'
      ? String.raw`(\[[^\[\]]*\]|\{[^{}]*\}|\([^()]*\)|-?\d+(?:\s*[,\s]\s*-?\d+)*)`
      : String.raw`(-?\d+(?:\.\d+)?)(?!\d|\.\d)(?!\s*[,\s]\s*-?\d)`;
    const re = new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:${words.join('|')})(?![\p{L}\p{N}_])\s*(?:=|:|is|of|equals|as)?\s*${value}`, 'giu');
    const vals = [];
    for (const m of s.matchAll(re)) {
      const raw = m[1];
      const v = spec.type === 'list'
        ? findInts(raw.replace(/^[\[{(]|[\]})]$/g, ' ')).map((x) => x.v)
        : Number(raw);
      if (spec.type === 'list' && !v.length) continue;
      vals.push(v);
      consumed.push([m.index, m.index + m[0].length]);
    }
    const d = decide(vals);
    if (d.status === 'ambiguous') return { status: 'ambiguous', candidates: d.candidates.map((c) => ({ [field]: c })) };
    if (d.status === 'ok') found[field] = d.value;
  }
  const missing = Object.keys(fields).filter((f) => !(f in found));
  if (missing.length) {
    let rest = s;
    for (const [a, b] of consumed.sort((p, q) => q[0] - p[0])) rest = rest.slice(0, a) + ' '.repeat(b - a) + rest.slice(b);
    for (const f of missing) {
      if (fields[f].type === 'list') {
        const groups = bracketLists(rest);
        const d = decide(groups.map((g) => g.list));
        if (d.status === 'ambiguous') return { status: 'ambiguous', candidates: d.candidates.map((c) => ({ [f]: c })) };
        if (d.status === 'ok') {
          found[f] = d.value;
          for (const g of groups) rest = rest.slice(0, g.start) + ' '.repeat(g.end - g.start) + rest.slice(g.end);
        }
      }
    }
    for (const f of missing) {
      if (fields[f].type === 'int' && !(f in found)) {
        const noBrackets = rest.replace(/\[[^\[\]]*\]/g, ' ');
        const d = decide(findInts(stripLabels(noBrackets)).map((x) => x.v));
        if (d.status === 'ambiguous') return { status: 'ambiguous', candidates: d.candidates.map((c) => ({ [f]: c })) };
        if (d.status === 'ok') found[f] = d.value;
      }
    }
  }
  if (Object.keys(fields).every((f) => f in found)) return { status: 'ok', value: found };
  return { status: 'unparseable' };
}
