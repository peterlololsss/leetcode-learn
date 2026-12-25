// verbatim.js: is text attributed to the learner really their own words
// (INV-02), and what confidence did they state (record guard, tutor-tools.json).
// Pure functions, no dependencies, no side effects at import time.

/** Fraction of `text` tokens that must appear in one learner message. */
export const VERBATIM_THRESHOLD = 0.8;

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々〆]/gu;

/** NFKC, curly apostrophes to ASCII, lowercase. */
function fold(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/[‘’ʼ`]/g, "'")
    .toLowerCase();
}

/**
 * Tokenize: lowercase word tokens (letters and digits; decimals such as `0.7`
 * kept whole), each Han/Kana character as its own token, punctuation dropped.
 * Apostrophes inside words are removed (`don't` → `dont`). Full-width forms
 * are folded by NFKC first.
 * @param {string} text
 * @returns {string[]}
 */
export function tokens(text) {
  const s = fold(text)
    .replace(/(\p{L})'(\p{L})/gu, '$1$2')
    .replace(CJK_CHAR, ' $& ');
  return s.match(/\d+(?:\.\d+)+|[\p{L}\p{M}\p{N}]+/gu) || [];
}

/** Whitespace-normalized form used for the exact-quote test. */
function squash(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strip quote marks / trailing sentence punctuation a caller may have wrapped the quote in. */
function unwrap(s) {
  return s.replace(/^["'“”「『\s]+|["'“”」』\s]+$/g, '').trim();
}

function coverage(textTokens, msgTokens) {
  if (!textTokens.length) return 0;
  const bag = new Map();
  for (const t of msgTokens) bag.set(t, (bag.get(t) || 0) + 1);
  let hit = 0;
  for (const t of textTokens) {
    const n = bag.get(t) || 0;
    if (n > 0) {
      hit++;
      bag.set(t, n - 1);
    }
  }
  return hit / textTokens.length;
}

/**
 * Decide whether `text` is the learner's own words.
 *
 * Verbatim when either
 * - exact quote: after whitespace normalization (and NFKC, straight quotes),
 *   `text` (stripped of wrapping quote marks) is a contiguous substring of one
 *   message and has at least one token; score 1; or
 * - token coverage: at least 0.8 of `text`'s tokens (as a multiset, so a
 *   repeated word must be repeated by the learner) occur in one single message.
 *
 * Tokens from several messages are never pooled. `score` is the best
 * coverage over all messages (1 for an exact quote). `message_event_id` is the
 * id of the matching message, or null when the text is not verbatim. Ties go
 * to the most recent message (later in the array).
 * @param {string} text the text an agent attributes to the learner
 * @param {Array<{event_id: string|number, text: string}>} messages captured learner messages
 * @returns {{verbatim: boolean, message_event_id: string|number|null, score: number}}
 */
export function matchLearnerText(text, messages) {
  const none = { verbatim: false, message_event_id: null, score: 0 };
  const tt = tokens(text);
  if (!tt.length || !Array.isArray(messages) || !messages.length) return none;
  const quote = unwrap(squash(text));
  let best = { score: 0, id: null };
  for (const m of messages) {
    if (!m || typeof m.text !== 'string') continue;
    const sm = squash(m.text);
    if (quote && sm.includes(quote)) return { verbatim: true, message_event_id: m.event_id ?? null, score: 1 };
    const sc = coverage(tt, tokens(m.text));
    if (sc >= best.score) best = { score: sc, id: m.event_id ?? null };
  }
  const score = Math.round(best.score * 1e4) / 1e4;
  const verbatim = best.score >= VERBATIM_THRESHOLD;
  return { verbatim, message_event_id: verbatim ? best.id : null, score };
}

// ---------------------------------------------------------------------------
// Whole-sentence quotes
// ---------------------------------------------------------------------------

/** The letters and digits of a text, folded; for a text with none (a lone emoji), its pictographs. */
export function wordKey(text) {
  const s = fold(text);
  const words = s.match(/[\p{L}\p{M}\p{N}]+/gu) || s.match(/\p{Extended_Pictographic}/gu) || [];
  return words.join('');
}

/**
 * Is `asked` one or more complete, consecutive sentences of this learner message? Case, spacing, punctuation,
 * full-width forms and quote marks are ignored. A sentence ends at . ! ? ; 。 or a line break; a dot inside a number
 * does not end one. The check proves the words were said, never what they mean.
 * @param {string} asked
 * @param {string} message
 * @returns {{ok: boolean, full: string|null}} full: the complete sentence(s) around a partial quote, null when the
 *   words are not in the message at all
 */
export function wholeSentence(asked, message) {
  const want = wordKey(asked);
  if (!want) return { ok: false, full: null };
  const sentences = [];
  let end = 0;
  for (const raw of String(message ?? '').split(/(?<=[!?;！？；。…\n]|(?<!\d)\.|\.(?!\d))/u)) {
    const key = wordKey(raw);
    if (key) sentences.push({ raw, start: end, end: end += key.length });
  }
  const all = sentences.map((x) => wordKey(x.raw)).join('');
  let full = null;
  for (let i = all.indexOf(want); i >= 0; i = all.indexOf(want, i + 1)) {
    const j = i + want.length;
    if (sentences.some((x) => x.start === i) && sentences.some((x) => x.end === j)) return { ok: true, full: null };
    full ??= sentences.filter((x) => x.end > i && x.start < j).map((x) => x.raw).join('').trim();
  }
  return { ok: false, full };
}

// ---------------------------------------------------------------------------
// Confidence
// ---------------------------------------------------------------------------

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** Parse a Chinese numeral 0..100 (一百, 七十五, 十五, 五) or ASCII digits. */
function cnNumber(s) {
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if (s === '一百' || s === '百') return 100;
  const m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
  if (m) return (m[1] ? CN_DIGIT[m[1]] : 1) * 10 + (m[2] ? CN_DIGIT[m[2]] : 0);
  if (s.length === 1 && s in CN_DIGIT) return CN_DIGIT[s];
  return null;
}

// Context that marks a percent as a judge statistic, not a confidence.
const STAT_BEFORE = /(?:beat|beats|beating|faster than|slower than|better than|runtime|memory|passed|passing|pass rate|acceptance|accepted|ac rate|超过|击败|通过率|通过了)\D{0,12}$/i;
// Context that marks a fraction as a test count, not a confidence.
const COUNT_BEFORE = /(?:passed|passing|pass|got|failed|failing|tests?|cases?|通过|过了)\s*$/i;
const COUNT_AFTER = /^\s*(?:tests?|cases?|test cases|passed|correct|个|用例)/i;

/**
 * Remove spans that hold numbers that are never confidences: code blocks,
 * inline code, big-O / Θ / Ω expressions, exponents, comparisons and
 * assignments (`n <= 0.5`, `x = 0.7`), bracketed lists, and identifiers
 * followed by an index.
 */
function blank(s) {
  const sp = (m) => ' '.repeat(m.length);
  return s
    .replace(/```[\s\S]*?```/g, sp)
    .replace(/`[^`\n]*`/g, sp)
    .replace(/[oOΘθΩω]\s*\([^)]*\)/g, sp)
    .replace(/(?<!\S)\S*\^\S*/g, sp)
    .replace(/\[[^\]]*\]/g, sp)
    .replace(/[\w)\]]*\s*(?:<=|>=|==|!=|<|>|=)\s*[-\w.]*/g, sp)
    .replace(/(?<![\w.])[\w.]+\s*[*+]\s*[\w.]+/g, sp);
}

/**
 * Parse the confidence a learner stated in one message, as a number in [0,1].
 *
 * Recognized (after NFKC, so `６０％` reads as `60%`):
 * - percent: `70%`, `70 %`, `70 percent`, `70 per cent`, `70pct` (0..100);
 * - fraction: `7/10`, `7 out of 10`, `70/100` (denominator 10 or 100);
 * - decimal: `0.7`, `.7`, `1.0` (a bare decimal in [0,1]);
 * - Chinese: `七成` / `7成` (n/10), `百分之七十` / `百分之70`.
 * Hedges such as "about", "around", "~", "大概" are ignored.
 *
 * Not confidences (ignored): bare integers (`line 70`, `n is 100`), numbers in
 * code (fenced or inline), big-O / Θ / Ω expressions, exponents (`10^5`),
 * comparisons and assignments (`n <= 0.5`), bracketed lists, decimals outside
 * [0,1], percents after judge-statistic words ("beats 70%", "passed 80%"),
 * and fractions that count tests ("passed 7/10 tests").
 *
 * Returns null when nothing is recognized, or when two different values are
 * stated (`70% or 80%`, `60-70%`, `七八成`). Repeating the same value is fine.
 * @param {string} messageText
 * @returns {number|null}
 */
export function parseConfidence(messageText) {
  if (messageText == null) return null;
  const raw = String(messageText).normalize('NFKC').replace(/[‘’]/g, "'");
  const s = blank(raw);
  const values = [];
  const taken = [];
  const add = (v, start, end) => {
    if (!Number.isFinite(v) || v < 0 || v > 1) return;
    values.push(Math.round(v * 1e4) / 1e4);
    taken.push([start, end]);
  };
  const overlaps = (a, b) => taken.some(([x, y]) => a < y && b > x);
  let m;

  // ranges first: "60-70%", "60 to 70 percent", "60~70%", "七八成"
  const rangeRe = /(\d{1,3}(?:\.\d+)?)\s*(?:-|–|—|~|to|或|到|至)\s*(\d{1,3}(?:\.\d+)?)\s*(?:%|percent\b|per cent\b|pct\b)/gi;
  while ((m = rangeRe.exec(s))) {
    add(Number(m[1]) / 100, m.index, m.index + m[0].length);
    add(Number(m[2]) / 100, m.index, m.index + m[0].length);
  }
  const cnRangeRe = /([一二两三四五六七八九])([一二两三四五六七八九])成/g;
  while ((m = cnRangeRe.exec(s))) {
    add(CN_DIGIT[m[1]] / 10, m.index, m.index + m[0].length);
    add(CN_DIGIT[m[2]] / 10, m.index, m.index + m[0].length);
  }

  // percent
  const pctRe = /(?<![\d.])(\d{1,3}(?:\.\d+)?)\s*(?:%|percent\b|per cent\b|pct\b)/gi;
  while ((m = pctRe.exec(s))) {
    const end = m.index + m[0].length;
    if (overlaps(m.index, end)) continue;
    if (STAT_BEFORE.test(s.slice(Math.max(0, m.index - 30), m.index))) continue;
    const v = Number(m[1]);
    if (v <= 100) add(v / 100, m.index, end);
  }

  // 百分之N
  const cnPctRe = /百分之\s*(\d{1,3}(?:\.\d+)?|一百|[一二两三四五六七八九]?十[一二三四五六七八九]?|[零〇一二两三四五六七八九])/g;
  while ((m = cnPctRe.exec(s))) {
    const end = m.index + m[0].length;
    if (overlaps(m.index, end)) continue;
    if (STAT_BEFORE.test(s.slice(Math.max(0, m.index - 30), m.index))) continue;
    const v = cnNumber(m[1]);
    if (v != null && v <= 100) add(v / 100, m.index, end);
  }

  // N成
  // 七成五 is 75%. In 七成五个用例没过 the digit counts something else, so a digit needs a word after it that ends the number.
  const cnTenthRe = /(?<![\d.一二两三四五六七八九十])(\d{1,2}(?:\.\d)?|十|[零〇一二两三四五六七八九])成(?:(半|[二三四五六七八九\d]|一(?!会))(?=\s|$|[的吧左把信可概胜会能对是呢啊了，。,.!！?？;；、)）~…]))?/g;
  while ((m = cnTenthRe.exec(s))) {
    const end = m.index + m[0].length;
    if (overlaps(m.index, end)) continue;
    const v = cnNumber(m[1]);
    const more = v === 10 || !m[2] ? 0 : m[2] === '半' ? 5 : cnNumber(m[2]);
    if (v != null && v <= 10) add((v + more / 10) / 10, m.index, end);
  }

  // fractions: 7/10, 70/100, 7 out of 10
  const fracRe = /(?<![\d./])(\d{1,3}(?:\.\d+)?)\s*(?:\/|out of)\s*(10|100)(?![\d./])/gi;
  while ((m = fracRe.exec(s))) {
    const end = m.index + m[0].length;
    if (overlaps(m.index, end)) continue;
    if (COUNT_BEFORE.test(s.slice(Math.max(0, m.index - 12), m.index))) continue;
    if (COUNT_AFTER.test(s.slice(end, end + 16))) continue;
    const v = Number(m[1]) / Number(m[2]);
    add(v, m.index, end);
  }

  // bare decimals in [0,1]
  const decRe = /(?<![\w.\/])(0?\.\d+|1\.0+)(?![\w.%\/]|\s*(?:%|percent|成))/g;
  while ((m = decRe.exec(s))) {
    const end = m.index + m[0].length;
    if (overlaps(m.index, end)) continue;
    add(Number(m[1]), m.index, end);
  }

  const distinct = [...new Set(values)];
  return distinct.length === 1 ? distinct[0] : null;
}
