// sanitize.js: turn the upstream LeetCode problem object into what the learner
// sees, masked by episode mode (DESIGN §2.4, §3.2; IMPLEMENTATION §4.4).
// Pure functions, no dependencies, no side effects at import time.

/** Episode modes whose presentation is sanitized (INV-09). */
export const MASKED_MODES = Object.freeze(['diagnostic', 'retrieval', 'transfer']);

/** All episode modes. */
export const MODES = Object.freeze(['diagnostic', 'acquisition', 'retrieval', 'transfer']);

/**
 * Default technique-naming phrases, used by `titleNamesTechnique` when the
 * caller has no catalog flag, and by `sanitizeText` when no terms are given.
 * Matched case-insensitively on word boundaries (ASCII) or as substrings (CJK).
 */
export const DEFAULT_TECHNIQUE_TERMS = Object.freeze([
  'two pointers', 'two pointer', 'sliding window', 'binary search', 'binary indexed tree',
  'segment tree', 'fenwick', 'trie', 'prefix tree', 'prefix sum', 'prefix sums',
  'union find', 'union-find', 'disjoint set', 'topological sort', 'topological',
  'dynamic programming', 'memoization', 'backtracking', 'greedy', 'heap', 'priority queue',
  'monotonic stack', 'monotonic queue', 'monotone stack', 'bfs', 'dfs',
  'breadth-first search', 'breadth first search', 'depth-first search', 'depth first search',
  'dijkstra', 'bellman-ford', 'floyd', 'kruskal', 'prim', 'bit manipulation', 'bitmask',
  'divide and conquer', 'hash map', 'hash table', 'hash set', 'linked list cycle',
  'kmp', 'rolling hash', 'rabin-karp', 'quickselect', 'merge sort', 'counting sort',
  'bucket sort', 'radix sort', 'minimum spanning tree', 'shortest path', 'line sweep',
  'sweep line', 'knapsack', 'lru cache', 'lfu cache', 'median finder',
  '双指针', '滑动窗口', '二分', '前缀和', '动态规划', '回溯', '贪心', '并查集', '拓扑排序',
  '单调栈', '单调队列', '字典树', '前缀树', '线段树', '树状数组', '堆', '优先队列',
  '广度优先', '深度优先', '哈希表', '位运算', '分治', '记忆化', '最短路', '最小生成树',
]);

/** Replacement put in place of a technique-naming phrase by `sanitizeText`. */
export const REDACTION = '[…]';

// ---------------------------------------------------------------------------
// HTML entities
// ---------------------------------------------------------------------------

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  le: '≤', ge: '≥', ne: '≠', times: '×', divide: '÷', minus: '−', plusmn: '±',
  hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  laquo: '«', raquo: '»', middot: '·', bull: '•', deg: '°', copy: '©', reg: '®', trade: '™',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', lArr: '⇐', rArr: '⇒',
  infin: '∞', sum: '∑', prod: '∏', radic: '√', asymp: '≈', equiv: '≡', sup2: '²', sup3: '³',
  frac12: '½', frac14: '¼', frac34: '¾', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ',
  epsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', sigma: 'σ', omega: 'ω',
  Theta: 'Θ', Omega: 'Ω', Delta: 'Δ', Sigma: 'Σ', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋',
  isin: '∈', notin: '∉', cap: '∩', cup: '∪', sube: '⊆', and: '∧', or: '∨', not: '¬',
};

/**
 * Decode HTML character references (named, decimal and hex).
 * Unknown named references are left as written.
 * @param {string} s
 * @returns {string}
 */
export function decodeEntities(s) {
  return String(s).replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);?/g, (m, body) => {
    if (body[0] === '#') {
      const cp = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return m;
      const ch = String.fromCodePoint(cp);
      return ch === ' ' ? ' ' : ch;
    }
    if (Object.hasOwn(NAMED_ENTITIES, body)) return NAMED_ENTITIES[body];
    return m;
  });
}

// ---------------------------------------------------------------------------
// HTML → tree
// ---------------------------------------------------------------------------

const VOID_TAGS = new Set(['br', 'img', 'hr', 'wbr', 'input', 'meta', 'link', 'source', 'col', 'area']);
const DROP_TAGS = new Set(['script', 'style', 'head', 'title', 'noscript', 'template', 'svg']);
const BLOCK_TAGS = new Set([
  'p', 'div', 'pre', 'ul', 'ol', 'li', 'blockquote', 'table', 'thead', 'tbody', 'tfoot', 'tr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'section', 'article', 'dl', 'dt', 'dd', 'figure',
]);

function parseAttrs(src) {
  const attrs = {};
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = re.exec(src))) attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  return attrs;
}

/** A quoted attribute value. The bare one below may not start as one: read both ways, a long broken tag would take hours. */
const QUOTED = String.raw`(?:"[^"]*"|'[^']*')(?=\s|/?>)`;
const TAG_RE = String.raw`<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|</\s*([A-Za-z][A-Za-z0-9-]*)\s*>`
  + String.raw`|<([A-Za-z][A-Za-z0-9-]*)((?:\s+[^\s=/>"']+(?:\s*=\s*(?:${QUOTED}|(?!${QUOTED})[^\s>]+))?)*)\s*(/?)>`;

/** Tolerant HTML parser: returns a root node {tag:'#root', children}. */
function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const re = new RegExp(TAG_RE, 'g');
  let last = 0;
  let m;
  let dropDepth = 0;
  let dropTag = null;
  const pushText = (t) => {
    if (!t || dropDepth) return;
    top().children.push({ tag: '#text', text: t });
  };
  while ((m = re.exec(html))) {
    pushText(html.slice(last, m.index));
    last = re.lastIndex;
    if (m[1]) {
      const name = m[1].toLowerCase();
      if (dropDepth) {
        if (name === dropTag && --dropDepth === 0) dropTag = null;
        continue;
      }
      // pop to the matching open tag, if any; ignore stray close tags
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === name) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const name = m[2].toLowerCase();
      if (dropDepth) {
        if (name === dropTag && !m[4]) dropDepth++;
        continue;
      }
      if (DROP_TAGS.has(name)) {
        if (!m[4]) {
          dropDepth = 1;
          dropTag = name;
        }
        continue;
      }
      // implicit closes: a new <p>/<li> closes an open one at the same level
      if (name === 'li') {
        for (let i = stack.length - 1; i > 0; i--) {
          const t = stack[i].tag;
          if (t === 'ul' || t === 'ol') break;
          if (t === 'li') {
            stack.length = i;
            break;
          }
        }
      }
      if (BLOCK_TAGS.has(name) && top().tag === 'p') stack.pop();
      const node = { tag: name, attrs: parseAttrs(m[3] || ''), children: [] };
      top().children.push(node);
      if (!VOID_TAGS.has(name) && !m[4]) stack.push(node);
    }
  }
  pushText(html.slice(last));
  return root;
}

// ---------------------------------------------------------------------------
// tree → Markdown
// ---------------------------------------------------------------------------

/** Plain text of a subtree (for pre/code), with sup/sub as ^ and _. */
function plainText(node) {
  if (node.tag === '#text') return decodeEntities(node.text).replace(/ /g, ' ');
  if (node.tag === 'br') return '\n';
  if (node.tag === 'img') return node.attrs.alt ? `[image: ${node.attrs.alt}]` : '';
  const inner = node.children.map(plainText).join('');
  if (node.tag === 'sup') return supText(inner);
  if (node.tag === 'sub') return subText(inner);
  if (BLOCK_TAGS.has(node.tag) && node.tag !== 'pre') return `${inner}\n`;
  return inner;
}

function supText(inner) {
  const t = inner.trim();
  if (!t) return '';
  return /^[\w.+-]+$/u.test(t) ? `^${t}` : `^(${t})`;
}
function subText(inner) {
  const t = inner.trim();
  if (!t) return '';
  return /^[\w.]+$/u.test(t) ? `_${t}` : `_(${t})`;
}

function wrapInline(marker, inner) {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
  if (!m[2]) return inner;
  return `${m[1]}${marker}${m[2]}${marker}${m[3]}`;
}

function inlineCode(text) {
  const t = text.replace(/\s*\n\s*/g, ' ');
  if (!t.trim()) return t;
  const ticks = t.includes('`') ? '``' : '`';
  const pad = ticks === '``' ? ' ' : '';
  return `${ticks}${pad}${t}${pad}${ticks}`;
}

// Sentinels for block boundaries in the intermediate string.
const PARA = '\u0000P\u0000';
const LINE = '\u0000L\u0000';

function renderChildren(node, ctx) {
  return node.children.map((c) => renderNode(c, ctx)).join('');
}

function renderNode(node, ctx) {
  const tag = node.tag;
  if (tag === '#text') {
    return decodeEntities(node.text).replace(/ /g, ' ').replace(/[ \t\r\n\f]+/g, ' ');
  }
  switch (tag) {
    case 'br':
      return LINE;
    case 'hr':
      return `${PARA}---${PARA}`;
    case 'img':
      return node.attrs.alt ? `[image: ${node.attrs.alt.trim()}]` : '';
    case 'strong':
    case 'b':
      return wrapInline('**', renderChildren(node, ctx));
    case 'em':
    case 'i':
      return wrapInline('*', renderChildren(node, ctx));
    case 'code':
    case 'tt':
    case 'kbd':
    case 'samp':
      return inlineCode(plainText(node));
    case 'sup':
      return supText(renderChildren(node, ctx));
    case 'sub':
      return subText(renderChildren(node, ctx));
    case 'a':
      // link text only: hrefs can point at other problems (INV-09)
      return renderChildren(node, ctx);
    case 'pre': {
      const body = plainText(node).replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
      const fence = body.includes('```') ? '````' : '```';
      return `${PARA}${fence}\n${body.split('\n').join(LINE_RAW)}\n${fence}${PARA}`.replace(/\n/g, LINE_RAW);
    }
    case 'ul':
    case 'ol': {
      const depth = ctx.listDepth;
      let n = Number.parseInt(node.attrs.start, 10);
      if (!Number.isFinite(n)) n = 1;
      const items = [];
      for (const c of node.children) {
        if (c.tag === '#text' && !c.text.trim()) continue;
        const marker = tag === 'ol' ? `${n++}. ` : '- ';
        const body = finish(c.tag === 'li' ? renderChildren(c, { ...ctx, listDepth: depth + 1 }) : renderNode(c, { ...ctx, listDepth: depth + 1 }));
        if (!body) continue;
        const tight = body.replace(/\n{2,}/g, '\n');
        const indent = ' '.repeat(marker.length);
        const lines = tight.split('\n');
        items.push(marker + lines.map((l, i) => (i === 0 || !l ? l : indent + l)).join('\n'));
      }
      if (!items.length) return '';
      return `${PARA}${items.join('\n').replace(/\n/g, LINE_RAW)}${PARA}`;
    }
    case 'li':
      // li outside a list
      return `${PARA}- ${finish(renderChildren(node, ctx)).replace(/\n/g, LINE_RAW)}${PARA}`;
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
      const text = finish(renderChildren(node, ctx)).replace(/\n+/g, ' ');
      return text ? `${PARA}${'#'.repeat(Number(tag[1]))} ${text}${PARA}` : '';
    }
    case 'blockquote': {
      const body = finish(renderChildren(node, ctx));
      return body ? `${PARA}${body.split('\n').map((l) => (l ? `> ${l}` : '>')).join(LINE_RAW)}${PARA}` : '';
    }
    case 'table':
      return renderTable(node, ctx);
    default:
      if (BLOCK_TAGS.has(tag)) return `${PARA}${renderChildren(node, ctx)}${PARA}`;
      return renderChildren(node, ctx);
  }
}

// A raw newline that must survive whitespace collapsing (inside pre / lists).
const LINE_RAW = '\u0000R\u0000';

function collectRows(node, rows = []) {
  for (const c of node.children || []) {
    if (c.tag === 'tr') rows.push(c);
    else if (c.tag !== '#text') collectRows(c, rows);
  }
  return rows;
}

function renderTable(node, ctx) {
  const rows = collectRows(node).map((tr) =>
    tr.children
      .filter((c) => c.tag === 'td' || c.tag === 'th')
      .map((c) => finish(renderChildren(c, ctx)).replace(/\n+/g, ' ').replace(/\|/g, '\\|')),
  );
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r) => [...r, ...Array(width - r.length).fill('')];
  const lines = [`| ${pad(rows[0]).join(' | ')} |`, `|${' --- |'.repeat(width)}`];
  for (const r of rows.slice(1)) lines.push(`| ${pad(r).join(' | ')} |`);
  return `${PARA}${lines.join(LINE_RAW)}${PARA}`;
}

/** Resolve sentinels and tidy whitespace into final Markdown. */
function finish(s) {
  const paras = s.split(PARA).map((p) =>
    p
      .split(LINE)
      .map((line) =>
        line
          .split(LINE_RAW)
          .map((seg, i, arr) => (arr.length > 1 ? seg.replace(/[ \t]+$/, '') : seg.replace(/[ \t]+/g, ' ').trim()))
          .join('\n'),
      )
      .map((l) => (l.includes('\n') ? l : l.trim()))
      .join('\n')
      .replace(/^\n+|\n+$/g, ''),
  );
  return paras
    .filter((p) => p.trim() !== '')
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n');
}

/**
 * Convert statement HTML (the tags LeetCode statements use) to clean Markdown.
 * Handles p, div, pre (fenced block, inner tags stripped), code, strong/b, em/i,
 * ul/ol/li (nested), sup (`^`), sub (`_`), br, img (alt text only), a (text only),
 * headings, tables, blockquote, and HTML entities. Link targets and image URLs
 * are dropped on purpose.
 * @param {string} html
 * @returns {string}
 */
export function htmlToMarkdown(html) {
  if (html == null) return '';
  const tree = parseHtml(String(html));
  return finish(renderChildren(tree, { listDepth: 0 })).trim();
}

// ---------------------------------------------------------------------------
// Follow-up stripping
// ---------------------------------------------------------------------------

const FOLLOW_UP_RE = /^[\s>*_#-]*(?:follow[\s-]*ups?|进阶)\s*(?:[:：.\-—]|\*|$)/i;
const SECTION_RE = /^[\s>]*(?:#{1,6}\s|\*\*[^*\n]{1,40}[:：]?\*\*\s*(?:$|[:：])|\*\*[^*\n]{1,40}[:：]\*\*|(?:example|constraints?|notes?|示例|提示|说明|注意)\s*\d*\s*[:：])/i;

/**
 * Drop "Follow-up" / "Follow up" / "进阶" paragraphs from Markdown, together
 * with the blocks that belong to them: everything after the Follow-up
 * paragraph up to the next section label (a heading, a bold label such as
 * `**Constraints:**` or `**Example 2:**`) or the end.
 * @param {string} md
 * @returns {string}
 */
export function stripFollowUp(md) {
  return stripFollowUpDetailed(md).md;
}

/**
 * Like `stripFollowUp`, but also says whether anything was removed.
 * @param {string} md
 * @returns {{md: string, stripped: boolean}}
 */
export function stripFollowUpDetailed(md) {
  const blocks = String(md ?? '').split(/\n{2,}/);
  const out = [];
  let skipping = false;
  let stripped = false;
  for (const b of blocks) {
    const firstLine = b.split('\n')[0];
    if (FOLLOW_UP_RE.test(firstLine)) {
      skipping = true;
      stripped = true;
      continue;
    }
    if (skipping && SECTION_RE.test(firstLine)) skipping = false;
    if (!skipping) out.push(b);
  }
  return { md: out.join('\n\n').trim(), stripped };
}

// ---------------------------------------------------------------------------
// Technique-naming text
// ---------------------------------------------------------------------------

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

function termRegex(term) {
  if (term instanceof RegExp) return new RegExp(term.source, term.flags.includes('g') ? term.flags : `${term.flags}g`);
  const t = String(term).trim();
  const body = t.split(/[\s-]+/).map(escapeRe).join('[\\s-]*');
  if (CJK_RE.test(t)) return new RegExp(body, 'giu');
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}s?(?![\\p{L}\\p{N}])`, 'giu');
}

/**
 * Replace technique-naming phrases in a string with `[…]`.
 * @param {string} text
 * @param {Array<string|RegExp>} [terms=DEFAULT_TECHNIQUE_TERMS] phrases (case-insensitive,
 *   whole-word for Latin text, hyphen/space-insensitive) or regular expressions
 * @returns {string}
 */
export function sanitizeText(text, terms = DEFAULT_TECHNIQUE_TERMS) {
  if (text == null) return '';
  let s = String(text);
  const list = [...(terms || [])].sort((a, b) => String(b).length - String(a).length);
  for (const t of list) {
    if (!t || (typeof t === 'string' && !t.trim())) continue;
    s = s.replace(termRegex(t), REDACTION);
  }
  return s.replace(/(?:\[…\][\s-]*){2,}/g, `${REDACTION} `).replace(/\s{2,}/g, ' ').trim();
}

/**
 * True when the title contains a technique-naming phrase.
 * @param {string} title
 * @param {Array<string|RegExp>} [terms=DEFAULT_TECHNIQUE_TERMS]
 * @returns {boolean}
 */
export function titleNamesTechnique(title, terms = DEFAULT_TECHNIQUE_TERMS) {
  return sanitizeText(title, terms) !== String(title ?? '').replace(/\s{2,}/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// presentProblem
// ---------------------------------------------------------------------------

const LANG_ALIASES = {
  python: 'python3', py: 'python3', python3: 'python3', 'c++': 'cpp', cpp: 'cpp', java: 'java',
  javascript: 'javascript', js: 'javascript', typescript: 'typescript', ts: 'typescript',
  go: 'golang', golang: 'golang', 'c#': 'csharp', csharp: 'csharp', rust: 'rust', c: 'c',
  kotlin: 'kotlin', swift: 'swift', ruby: 'ruby', scala: 'scala', php: 'php',
};

function pickSnippet(snippets, lang) {
  if (!Array.isArray(snippets) || !snippets.length || !lang) return null;
  const want = String(lang).toLowerCase();
  const slug = LANG_ALIASES[want] || want;
  const hit =
    snippets.find((s) => String(s.langSlug).toLowerCase() === want) ||
    snippets.find((s) => String(s.langSlug).toLowerCase() === slug) ||
    snippets.find((s) => String(s.lang).toLowerCase() === want);
  return hit ? hit.code : null;
}

function parseJson(v) {
  if (v == null) return null;
  if (typeof v === 'object') return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

function acRateOf(stats) {
  const s = parseJson(stats);
  if (!s) return undefined;
  if (typeof s.acRate === 'string') {
    const m = /([\d.]+)\s*%/.exec(s.acRate);
    if (m) return Math.round(Number(m[1]) * 10) / 1000;
  }
  if (typeof s.acRate === 'number') return s.acRate > 1 ? s.acRate / 100 : s.acRate;
  const acc = Number(s.totalAcceptedRaw);
  const sub = Number(s.totalSubmissionRaw);
  if (Number.isFinite(acc) && Number.isFinite(sub) && sub > 0) return Math.round((acc / sub) * 1000) / 1000;
  return undefined;
}

/** Does this mode show an opaque name instead of the title? `leaks()`: does the title name the technique? */
export const titleHidden = (mode, leaks) => mode === 'diagnostic' || mode === 'transfer' || (mode === 'retrieval' && leaks());

/**
 * Build what the learner sees for an episode.
 *
 * - All modes: statement as Markdown; only the learner-language snippet;
 *   `topicTags` and `similarQuestions` never shown (acquisition reveals them
 *   after AC elsewhere); official `hints` never shown (served by the ladder).
 * - Masked modes (diagnostic, retrieval, transfer): Follow-up paragraphs
 *   stripped; title replaced by `opaqueTitle` (diagnostic and transfer always;
 *   retrieval when `titleLeaks`, which defaults to `titleNamesTechnique(title)`).
 * - Transfer: difficulty and acceptance rate hidden.
 *
 * @param {object} problem upstream `problem://` object
 * @param {object} opts
 * @param {'diagnostic'|'acquisition'|'retrieval'|'transfer'} opts.mode
 * @param {string} opts.lang learner language (langSlug such as `python3`, or an alias such as `python`)
 * @param {string} [opts.opaqueTitle] label used when the title is hidden (required in masked modes)
 * @param {boolean} [opts.titleLeaks] catalog flag: the title names a technique (retrieval)
 * @param {Array<string|RegExp>} [opts.terms] technique phrases for the default `titleLeaks` check
 * @returns {{title: string, statement_md: string, snippet: string|null, difficulty?: string,
 *   ac_rate?: number, examples_input?: string, sanitized: boolean, labels_shown: string[], dropped: string[]}}
 *   `ac_rate` is a fraction in [0,1]. `labels_shown` lists the label-bearing fields passed through
 *   (subset of title, difficulty, ac_rate, follow_up); `dropped` lists what was withheld.
 */
export function presentProblem(problem, opts = {}) {
  const { mode, lang, opaqueTitle, titleLeaks, terms } = opts;
  if (!MODES.includes(mode)) throw new TypeError(`presentProblem: unknown mode ${JSON.stringify(mode)}`);
  const p = problem || {};
  const masked = MASKED_MODES.includes(mode);
  const dropped = [];
  const labels_shown = [];

  // title
  const hideTitle = titleHidden(mode, () => (typeof titleLeaks === 'boolean' ? titleLeaks : titleNamesTechnique(p.title, terms)));
  if (hideTitle && !(typeof opaqueTitle === 'string' && opaqueTitle.trim())) {
    throw new TypeError('presentProblem: opaqueTitle is required when the title is hidden');
  }
  const title = hideTitle ? opaqueTitle : String(p.title ?? '');
  if (hideTitle) dropped.push('title');
  else labels_shown.push('title');

  // statement
  let statement_md = htmlToMarkdown(p.content ?? '');
  if (masked) {
    const r = stripFollowUpDetailed(statement_md);
    statement_md = r.md;
    if (r.stripped) dropped.push('follow_up');
  } else if (stripFollowUpDetailed(statement_md).stripped) {
    labels_shown.push('follow_up');
  }

  // labels never presented by this function
  if (Array.isArray(p.topicTags) ? p.topicTags.length : p.topicTags) dropped.push('topicTags');
  const sim = parseJson(p.similarQuestions);
  if (Array.isArray(sim) ? sim.length : sim) dropped.push('similarQuestions');
  if (Array.isArray(p.hints) ? p.hints.length : p.hints) dropped.push('hints');

  // snippet
  const snippet = pickSnippet(p.codeSnippets, lang);
  if (Array.isArray(p.codeSnippets) && p.codeSnippets.length > (snippet == null ? 0 : 1)) dropped.push('codeSnippets:other_languages');

  const out = { title, statement_md, snippet };

  if (mode === 'transfer') {
    if (p.difficulty != null) dropped.push('difficulty');
    if (p.stats != null) dropped.push('ac_rate');
  } else {
    if (p.difficulty != null) {
      out.difficulty = p.difficulty;
      labels_shown.push('difficulty');
    }
    const ac = acRateOf(p.stats);
    if (ac !== undefined) {
      out.ac_rate = ac;
      labels_shown.push('ac_rate');
    }
  }

  const ex = p.exampleTestcases ?? p.sampleTestCase;
  if (typeof ex === 'string' && ex.length) out.examples_input = ex;

  out.sanitized = masked;
  out.labels_shown = labels_shown;
  out.dropped = dropped;
  return out;
}

// ---------------------------------------------------------------------------
// scrubVerdict
// ---------------------------------------------------------------------------

// Keys whose values are labels or solution-bearing (compared lowercased, with _ and - removed).
const SCRUB_KEYS = new Set([
  'topictags', 'tags', 'tag', 'similarquestions', 'similarquestionlist', 'hints', 'hint',
  'solution', 'solutions', 'solutionarticle', 'article', 'articles', 'communitysolutions',
  'runtimedistribution', 'memorydistribution', 'runtimedist', 'memorydist',
  'code', 'typedcode', 'submissioncode', 'samplecode', 'codesnippets', 'codesnippet',
  'title', 'titleslug', 'questiontitle', 'questiontitleslug', 'translatedtitle',
  'companytags', 'notes', 'flagtype', 'topicid', 'topicslug',
]);

function normKey(k) {
  return String(k).toLowerCase().replace(/[_-]/g, '');
}

/**
 * Remove tag-bearing and solution-bearing fields from a judge result
 * (run / submit check, submission report), recursively. Kept: verdict fields
 * such as `status_msg`, `run_success`, `total_correct`, `total_testcases`,
 * `code_answer`, `expected_code_answer`, `code_output`, `std_output`,
 * `last_testcase`, `expected_output`, compile/runtime errors, runtime and memory.
 * Dropped: topic/company tags, similar questions, hints, solutions/articles,
 * runtime/memory distributions (they carry other users' code), any `code` /
 * `typed_code` field (learner code is never returned), and titles/slugs
 * (they can name the technique). Strings are left as they are; the caller may
 * pass them through `sanitizeText`.
 * @param {object} check
 * @returns {object} a new object; the input is not modified
 */
export function scrubVerdict(check) {
  const walk = (v, depth) => {
    if (depth > 20) return undefined;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1)).filter((x) => x !== undefined);
    if (v && typeof v === 'object') {
      const o = {};
      for (const [k, val] of Object.entries(v)) {
        if (SCRUB_KEYS.has(normKey(k))) continue;
        const w = walk(val, depth + 1);
        if (w !== undefined) o[k] = w;
      }
      return o;
    }
    return v;
  };
  if (check == null || typeof check !== 'object') return check;
  return walk(check, 0);
}
