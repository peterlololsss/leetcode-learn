// Alias index and alias matching for classify answers.
//
// Normalizer (`normalizeAlias`), applied identically to catalog aliases and to
// learner text:
//   1. Unicode NFKC (full-width letters, digits and punctuation become ASCII),
//      then lower case.
//   2. Apostrophes are deleted ("Kahn's" -> "kahns", "don't" -> "dont").
//   3. Every other character that is not a letter, a digit or a Han character
//      (hyphens, underscores, slashes, "+", "::", brackets, full stops, CJK
//      punctuation, ...) becomes a space.
//   4. Tokens: runs of Latin letters/digits are one token each; every Han
//      character is its own token. Chinese is otherwise kept as is.
//   5. Join: one space between two Latin tokens, no space next to a Han token
//      ("min-heap" -> "min heap", "LRU缓存" -> "lru缓存", "小顶堆" -> "小顶堆").
// The compact form removes every space ("priority queue" -> "priorityqueue"),
// so "PriorityQueue", "priority-queue" and "priority queue" all meet.

const HAN = /\p{Script=Han}/u;
const TOKEN_RE = /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu;

/**
 * Split text into normalized tokens.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  const s = String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’‘`´]/g, '')
    .replace(/[^\p{L}\p{N}\p{Script=Han}]+/gu, ' ');
  const out = [];
  for (const m of s.matchAll(TOKEN_RE)) {
    // A Latin run can be glued to Han characters ("lru缓存"); the regex already
    // splits Han characters out one by one.
    out.push(m[0]);
  }
  return out;
}

/**
 * Join tokens with the normalizer's spacing rule.
 * @param {string[]} toks
 * @returns {string}
 */
export function joinTokens(toks) {
  let s = '';
  for (let i = 0; i < toks.length; i++) {
    if (i > 0 && !HAN.test(toks[i]) && !HAN.test(toks[i - 1])) s += ' ';
    s += toks[i];
  }
  return s;
}

/**
 * Normalize one alias or phrase (see the file header).
 * @param {string} text
 * @returns {string}
 */
export function normalizeAlias(text) {
  return joinTokens(tokenize(text));
}

/** @param {string} normalized @returns {string} the compact (space-free) form */
export const compactAlias = (normalized) => normalized.replace(/ /g, '');

/**
 * Name variants indexed besides the full name: the name without its
 * parenthetical, the parenthetical itself, and the parts of a name split on
 * " / " (spaced slash): "Binary heap (priority queue)" also yields "binary
 * heap" and "priority queue"; "Ordered map / balanced BST" yields "ordered map"
 * and "balanced bst".
 * @param {string} name
 * @returns {string[]}
 */
export function nameVariants(name) {
  const out = new Set([name]);
  const m = name.match(/^(.*?)\s*\(([^)]*)\)\s*(.*)$/);
  if (m) {
    out.add(`${m[1]} ${m[3]}`.trim());
    out.add(m[2]);
  }
  for (const v of [...out]) if (v.includes(' / ')) for (const part of v.split(' / ')) out.add(part);
  return [...out].filter((v) => v.trim());
}

/**
 * Build the alias index from kc-graph nodes: every English and Chinese alias,
 * the node name and its variants (see `nameVariants`), each under its
 * normalized form and its compact form.
 * @param {Array<{id: string, name?: string, aliases?: {en?: string[], zh?: string[]}}>} nodes
 * @returns {Map<string, string[]>} normalized alias -> kc ids (sorted, unique)
 */
export function buildAliasIndex(nodes) {
  const idx = new Map();
  const add = (key, id) => {
    if (!key) return;
    const ids = idx.get(key) ?? [];
    if (!ids.includes(id)) { ids.push(id); ids.sort(); }
    idx.set(key, ids);
  };
  for (const n of nodes ?? []) {
    if (!n || !n.id || n.kind === 'area') continue;
    const phrases = [
      ...(n.name ? nameVariants(n.name) : []),
      ...(n.aliases?.en ?? []),
      ...(n.aliases?.zh ?? []),
    ];
    for (const p of phrases) {
      const norm = normalizeAlias(p);
      add(norm, n.id);
      add(compactAlias(norm), n.id);
    }
  }
  return idx;
}

const maxLenCache = new WeakMap();
function maxTokens(index) {
  let m = maxLenCache.get(index);
  if (m === undefined) {
    m = 1;
    for (const k of index.keys()) m = Math.max(m, tokenize(k).length);
    maxLenCache.set(index, m);
  }
  return m;
}

/**
 * Single-word aliases that are also ordinary words ("set" as a verb,
 * "counting" in prose). A weak mention counts only when the answer has no
 * strong mention.
 */
export const WEAK_ALIASES = new Set([
  'set', 'counting', 'count', 'map', 'list', 'stack', 'queue', 'array', 'string', 'tree',
  'graph', 'sort', 'search', 'sum', 'index', 'table', 'node', 'in degree',
  '集合', '计数',
]);

const ARTICLES = new Set(['a', 'an', 'the', 'use', 'using', '用', '一', '个']);
const NEG_EN = ['not', 'no', 'never', 'without', 'instead of', 'rather than', 'isnt', 'dont', 'not need', 'no need for'];
const NEG_ZH = ['不是', '不用', '而不是', '不要', '不需要', '而非', '无需', '没有', '不必'];

function negatedBefore(toks, j) {
  const prev = toks.slice(Math.max(0, j - 3), j);
  if (!prev.length) return false;
  const lastLatin = !HAN.test(prev[prev.length - 1]);
  if (lastLatin) {
    const en = prev.filter((t) => !HAN.test(t)).join(' ');
    return NEG_EN.some((p) => en === p || en.endsWith(' ' + p));
  }
  const zh = prev.join('');
  return NEG_ZH.some((p) => zh.endsWith(p));
}

/** A mention is negated when a negation phrase ends right before it, optionally followed by up to 3 fillers ("not a", "不用"). */
function isNegated(toks, i) {
  let j = i;
  if (negatedBefore(toks, j)) return true;
  while (j > 0 && ARTICLES.has(toks[j - 1]) && i - j < 3) {
    j--;
    if (negatedBefore(toks, j)) return true;
  }
  return false;
}

/**
 * Find node mentions in a learner's text: longest match first, left to right,
 * non-overlapping, on token boundaries (a window matches by its normalized or
 * its compact form).
 * @param {string} text
 * @param {Map<string, string[]>} index from buildAliasIndex
 * @returns {Array<{alias: string, ids: string[], start: number, weak: boolean, negated: boolean}>}
 */
export function findMentions(text, index) {
  const toks = tokenize(text);
  const maxLen = maxTokens(index);
  const out = [];
  let i = 0;
  while (i < toks.length) {
    let hit = null;
    for (let len = Math.min(maxLen, toks.length - i); len >= 1 && !hit; len--) {
      const win = toks.slice(i, i + len);
      const key = joinTokens(win);
      const ids = index.get(key) ?? index.get(compactAlias(key));
      if (ids) hit = { alias: key, ids: ids.slice(), start: i, len };
    }
    if (hit) {
      out.push({
        alias: hit.alias,
        ids: hit.ids,
        start: hit.start,
        weak: WEAK_ALIASES.has(hit.alias),
        negated: isNegated(toks, i),
      });
      i += hit.len;
    } else i++;
  }
  return out;
}
