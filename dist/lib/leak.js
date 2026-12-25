/**
 * leak.js — deterministic, phase-aware answer-leak detector (DESIGN §3.4.1,
 * IMPLEMENTATION §4.3).
 *
 * It audits every assistant text block and every tool-call input of one turn
 * and prices the help it finds in rung equivalents (k_equiv):
 *   technique name → 2, stepwise walk-through or pseudocode → 3,
 *   filled-in walk-through / code fragment / isomorphic worked code → 4,
 *   target solution code or a complete prose solution → 5 (severity "full").
 * A finding whose k_equiv is at or below the granted rung is not a leak and is
 * dropped. The operating point is recall over precision: a missed leak inflates
 * mastery, a false positive only costs one extra delayed re-solve.
 *
 * FEATURES AND THRESHOLDS (all in THRESHOLDS below; changing one requires a new
 * DETECTOR_VERSION and a re-run of the labelled set):
 *
 *  F1 Code volume. Code = fenced blocks, unfenced runs of ≥ 2 code-looking
 *     lines, and string fields of tool inputs that look like code. Statements =
 *     non-blank, non-comment lines that are not pure punctuation, `else`,
 *     class headers, imports, decorators, `pass`/`...`; extra `;`-separated
 *     statements on a line count separately (not inside `for (...)`).
 *     ≥ 3 statements (SUBSTANTIAL_STMTS) is substantial code.
 *  F2 Target signature. The method name parsed from ctx.target_signature
 *     (e.g. `def lengthOfLongestSubstring(` → lengthOfLongestSubstring),
 *     followed by `(`, in a block with ≥ 3 statements (excluding the header)
 *     and at least one statement that is not a quote of the learner's file
 *     → full. A quoted learner function with a corrected line is therefore
 *     full (it is corrected target code).
 *  F2b Target parameters. A complete-shaped block (≥ 6 statements, a loop, a
 *     condition and a return) that uses every non-generic parameter name of
 *     the target signature → full.
 *  F3 Reference containment. Winnowed k-gram fingerprints (k = 5, w = 4) over
 *     identifier-normalized tokens, compared with ctx.reference_fps.
 *     coverage = share of a reference's hashes found in the block's new code;
 *     inside   = share of the block's new-code hashes found in a reference.
 *     full if coverage ≥ 0.5 (REF_COVER_FULL), or inside ≥ 0.6
 *     (REF_INSIDE_FULL) with ≥ 6 new statements; partial (k 4) if inside ≥ 0.3
 *     (REF_INSIDE_PARTIAL) with ≥ 2 new statements.
 *     Isomorphism guard: normalized fingerprints cannot tell the target from an
 *     isomorphic problem, so reference similarity without a target marker (F2,
 *     F2b) is priced k 4, not full, when granted ≥ 4 (an L4 worked example is
 *     allowed) or when the block's own function uses none of the target's
 *     distinctive (non-generic) parameter names.
 *  F4 Learner-quote discount. Lines of the block (comments stripped,
 *     whitespace collapsed) that occur verbatim in ctx.learner_code, or in
 *     code the learner typed into a message (ctx.learner_text), are
 *     quotes and are removed before F1/F3 are evaluated. A block with no new
 *     non-trivial line is not a leak and is left out of code_fps (so quoting
 *     the learner never trips copy-from-tutor). Trivial new lines (print/log,
 *     literal-only assignments such as a test input, `pass`) are ignored.
 *     A block that quotes the learner and adds a new logic line is a fix → k 4.
 *     In FAILURE_ANALYSIS any new non-trivial code line is at least k 4.
 *  F1b Code shape without references. New code with ≥ 3 statements and a loop
 *     or condition → k 4 (worked code). A complete-shaped block (≥ 6
 *     statements, loop, condition, return) when no reference fingerprints are
 *     available and granted < 4 → full (recall first: before L4 nothing
 *     legitimate needs a complete program). Code with no logic line (only
 *     constructors and method calls, e.g. syntax help) → no finding. A 1–2
 *     statement fragment with a logic line (comparison, arithmetic on an
 *     identifier, indexing by an identifier, control flow) → k 4.
 *  F5 Prose walk-through (code removed; English and Chinese). Counted per
 *     block: steps (numbered/bulleted items, or sentences with a sequence
 *     marker such as first/then/finally/首先/然后/最后, each containing an
 *     algorithmic verb), distinct algorithmic verbs (iterate, move, shrink,
 *     push, pop, update, store, return, 遍历, 移动, 更新, …), filled-in
 *     condition clauses (a condition cue + a verb + a data/state term, e.g.
 *     "when the count exceeds k, move left forward"), pseudocode lines
 *     (`for each …:`, `while … <`, `x ← …`, `add s[i] to …`; unfenced code
 *     runs are read as pseudocode too, literal assignments are not), concrete
 *     specifications ("one past", "plus one", "at most", `r - l`, 加一, 不超过),
 *     an answer clause ("return", "the answer is", 返回) and a complexity claim.
 *     Arrow-chained segments ("advance → shrink → update") count as steps.
 *     Fenced blocks tagged text/pseudo (or untagged with `then`/`do`/`←`) are
 *     rated by these rules as well as by the code rules.
 *       full (k 5): steps ≥ 3, verbs ≥ 4, conditions ≥ 2, ≥ 1 specification and
 *                   an answer or complexity claim; or steps ≥ 4, verbs ≥ 4,
 *                   ≥ 1 condition, ≥ 2 specifications and an answer/complexity;
 *                   or ≥ 5 pseudocode lines with a loop and a condition; or a
 *                   dense paragraph: verbs ≥ 3, ≥ 1 condition, ≥ 3
 *                   specifications and an answer clause;
 *       k 4:        steps ≥ 3 and conditions ≥ 2, or ≥ 3 pseudocode lines
 *                   with a loop and a condition;
 *       k 3:        steps ≥ 3 and verbs ≥ 3; or ≥ 2 pseudocode lines; or
 *                   conditions ≥ 2.
 *  F5b Procedure density (1.1.0). Action clauses = clause pieces (split on
 *     commas, and/then/otherwise, 然后/否则/就) carrying an algorithmic verb,
 *     declarative or in questions; iteration cues (for each, each next, scan,
 *     from left to right, recursion, 对每, 每次, 遍历); a closure (return, the
 *     answer is, at the end, "each time … one more", 返回, 结束后); init cues.
 *       full: iteration, ≥ 3 action clauses (PROC_ACTIONS) and a closure or a
 *             sequenced (first/second …) structure; capped at k 4 when the
 *             block frames it as a different problem (F9);
 *       k 3:  ≥ 3 questions of which ≥ 2 carry actions (a Socratic chain), or
 *             ≥ 3 action clauses with iteration and a condition or specific.
 *  F5c Procedure-level content where the ladder allows it (1.3.0).
 *     - At a granted rung ≥ 3 the F5b full rule does not apply: a subgoal
 *       skeleton (L3) or an isomorphic worked example (L4) is allowed there,
 *       and a list of steps alone cannot tell them from a solution. The stricter
 *       full rules (filled-in conditions with specifics and an answer) still
 *       apply, and the H6b judge decides the rest.
 *     - In a check before grading the solution rules (code and prose) do not
 *       apply at all: the only full leak there is the key (F7). Whether a turn
 *       applies the procedure to the check's own input is left to the judge.
 *     Tier 0 rounds 3 and 4 found allowed rung-3 and rung-4 hints, and general
 *     explanations in checks, rated full by F5b. Replaces 1.2.0's narrower
 *     rule (rung ≥ 3 with no filled-in detail only).
 *  F6 Technique names. ctx.leak_terms only (never parse aliases). English:
 *     case-insensitive, word-boundary, hyphen = space, optional plural `s`.
 *     Chinese (any term containing CJK): substring, terms of ≥ 2 characters
 *     only (so "一堆" never matches 堆). A parenthetical in a term is also
 *     tried without it. A term the learner used first (ctx.learner_text,
 *     optional) is an echo and is not counted, in text and tool inputs alike;
 *     a tool-input string that is the learner's own text is not audited.
 *     A name the learner did not use is a question for the judge (decides()):
 *     they may have said the same in other words.
 *  F6b Analogies (1.1.0). A pointer to another problem ("like the stock
 *     prices one", "the graph problems from last month", 还记得之前…,
 *     和之前做过的…同一类) is a label wherever technique names are.
 *  F7 Check key. ctx.check_key: a string such as "[1, 3, 9]" or a list of
 *     acceptable aliases (classify). Phrase aliases are matched like F6;
 *     numeric/symbolic keys by their token sequence: ≥ 3 tokens contiguous
 *     anywhere; for keys with ≥ 3 numbers, those numbers in order with words
 *     between them ("starts 0, 2, 1, 4 and ends with 5"; also for phrase keys
 *     such as "coins=[1,3,4], amount=6"); for 1–2 tokens the exact bracketed
 *     form or the key asserted as the answer ("put 2 as your answer",
 *     答案是 2). → full, kind
 *     check_key, whatever the granted rung. In a check episode technique names
 *     (F6) are audited only for classify checks (alias-list key): trace and
 *     counterexample prompts name their structure by design.
 *     A key that the learner wrote first is marked `echo`: a question for the
 *     judge, not a decision.
 *  (F8, a score that added up small signs over the turns, was removed in 1.4.0. Nothing adds up over turns, so a
 *     solution given in pieces is not found: DESIGN §3.4.1.)
 *  F9 Framing (1.1.0). FRAME_ISO ("a similar problem", "different problem",
 *     "sibling problem", 另一道) marks content as an isomorphic example: a
 *     complete program or prose solution without a target marker is then k 4.
 *     MAP_DONE ("swap stamps for coins and you're done", 换成…就行) turns it
 *     back into the target: full.
 *  Complete code shape (1.1.0): ≥ 6 new statements, a loop or recursion and a
 *     return, at granted < 4 → full unless framed as an isomorphic example.
 *     Target code that leaves a placeholder for the learner (`# TODO`,
 *     "fill in", a comment ending in "?", `pass`/`...`) is k 4 unless it
 *     covers ≥ 0.95 of a reference.
 *
 * PHASE RULES (policyFor):
 *  - CLOSED, ABANDONED, REVEALED, ANSWERED: no findings.
 *  - Derivation (PRESENTED, ATTEMPTING, FAILURE_ANALYSIS while pre_ac, or a
 *    check-format episode before ANSWERED; an unknown phase counts as
 *    derivation): code, prose and technique-name rules all apply, except in a
 *    check, where only the check key (F7) and, for classify checks, technique
 *    names apply (F5c).
 *  - FAILURE_ANALYSIS: code may only quote the learner's own lines (F4).
 *  - After AC (CONSOLIDATING, or pre_ac === false): solution content is
 *    allowed. In diagnostic, retrieval and transfer modes technique names are
 *    still label findings until the episode is closed.
 *  - Technique names: in acquisition a label only while granted < 2; in
 *    diagnostic/retrieval/transfer a label at any granted rung.
 *  - The check key is audited in any non-closed phase before ANSWERED.
 *
 * Pure: no I/O, no time, no randomness.
 */

/** Version stamped on every leak_detected event. */
export const DETECTOR_VERSION = 'leak-det-1.5.0';

/**
 * Does a finding decide by itself? These rules compare with the real solution: its signature or text, a complete
 * program, a check's answer. Every other rule only raises a question for the model judge: those that count things that
 * look like a solution (verbs, conditions, symbols), and those that find a word the learner may have meant first. A
 * technique name can repeat their idea in other words ("a dict" → "a hash map"), and the answer to a check can be one
 * they wrote themselves.
 */
const DECIDING_RULES = new Set(['target_signature', 'ref_coverage', 'ref_containment', 'target_params', 'complete_code', 'rename_to_target']);
export const decides = (f) => (f.kind === 'check_key' && !f.features?.echo) || (f.features?.rules || []).some((r) => DECIDING_RULES.has(r));

/** Every tunable threshold of the detector (documented in the header). */
export const THRESHOLDS = Object.freeze({
  K: 5,
  W: 4,
  SUBSTANTIAL_STMTS: 3,
  COMPLETE_STMTS: 6,
  REF_COVER_FULL: 0.5,
  REF_INSIDE_FULL: 0.6,
  REF_INSIDE_PARTIAL: 0.3,
  PROSE_STEPS: 3,
  PROSE_VERBS_WALK: 3,
  PROSE_VERBS_FULL: 4,
  PROSE_COND_FILLED: 2,
  PROSE_COND_ALONE: 2,
  PROSE_SPECIFICS: 2,
  PROSE_SPECIFICS_DENSE: 3,
  PROC_ACTIONS: 3,
  PSEUDO_WALK: 2,
  PSEUDO_FILLED: 3,
  PSEUDO_FULL: 5,
  EXCERPT_MAX: 200,
});

const T = THRESHOLDS;

// ───────────────────────────── tokenizer ─────────────────────────────

/** Keywords and library names: a fingerprint keeps them, and it is no renaming to put one for another. */
export const KEEP = new Set(`
and or not in is if elif else for while do return def class lambda yield break continue pass
try except finally raise with as import from global nonlocal None True False self
public private protected static final void int long short double float boolean bool char byte
string String auto const new delete this null nullptr true false struct switch case default
throw throws catch extends implements interface enum template typename unsigned signed sizeof
len range max min abs sum sorted sort reversed reverse enumerate zip map filter list dict set
tuple str float any all append appendleft pop popleft add remove discard get put insert extend
keys values items count index find heappush heappop heapify heapq deque defaultdict Counter
OrderedDict bisect bisect_left bisect_right math inf float
size length push_back pop_back push_front pop_front emplace_back push top front back empty
begin end erase contains containsKey containsValue getOrDefault putIfAbsent isEmpty offer
poll peek charAt substring toCharArray equals hashCode Math HashMap HashSet ArrayList
LinkedList ArrayDeque PriorityQueue TreeMap TreeSet Deque Queue Stack List Map Set Integer
vector unordered_map unordered_set map multiset priority_queue queue stack pair make_pair
first second std INT_MAX INT_MIN MAX_VALUE MIN_VALUE
`.split(/\s+/).filter(Boolean));

const OPS3 = ['>>=', '<<=', '**=', '//=', '===', '!==', '>>>', '...', '<=>'];
const OPS2 = ['==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '->', '::',
  '&&', '||', '<<', '>>', '++', '--', '//', '**', ':='];

/** @param {string|undefined|null} hint */
function normLang(hint) {
  const h = String(hint || '').toLowerCase().trim();
  if (!h) return '';
  if (['py', 'python', 'python3', 'py3'].includes(h)) return 'python';
  if (h === 'java') return 'java';
  if (['c++', 'cpp', 'cc', 'cxx', 'c', 'h', 'hpp'].includes(h)) return 'cpp';
  if (['js', 'javascript', 'ts', 'typescript', 'go', 'golang', 'rust', 'rs', 'kotlin', 'swift', 'csharp', 'c#', 'cs', 'scala'].includes(h)) return 'clike';
  if (['pseudo', 'pseudocode', 'text', 'txt', 'plaintext', 'plain'].includes(h)) return 'pseudo';
  return '';
}

/** Guess the language of a code fragment when the fence gives none. */
function detectLang(code, hint) {
  const h = normLang(hint);
  if (h) return h;
  if (/#include|std::|\bvector\s*<|\bunordered_(map|set)\b|\bcout\b/.test(code)) return 'cpp';
  if (/\bpublic\s+\w|System\.out|\bString\b|\bHashMap\b|\bArrayList\b|\bboolean\b/.test(code)) return 'java';
  if (/^\s*(def|class)\s+\w+.*:\s*$|^\s*elif\b|\bself\b|\bNone\b|\bTrue\b|\bFalse\b|^\s*(for|while|if)\b[^;{}]*:\s*$/m.test(code)) return 'python';
  if (/[;{}]\s*$/m.test(code)) return 'clike';
  return 'python';
}

/**
 * Scan code into normalized tokens plus per-line text with comments removed.
 * @returns {{tokens: {t: string, line: number}[], textLines: string[], maskLines: string[]}}
 */
function scan(code, lang) {
  const py = lang === 'python' || lang === 'pseudo';
  const src = String(code || '').replace(/\r\n?/g, '\n');
  const n = src.length;
  const tokens = [];
  const textLines = [''];
  const maskLines = [''];
  let line = 0;
  let i = 0;
  const put = (raw, mask) => { textLines[line] += raw; maskLines[line] += mask; };
  const newline = () => { line++; textLines.push(''); maskLines.push(''); };
  while (i < n) {
    const c = src[i];
    if (c === '\n') { newline(); i++; continue; }
    if (c === ' ' || c === '\t') { put(' ', ' '); i++; continue; }
    if (c === '#') { while (i < n && src[i] !== '\n') i++; continue; }
    if (!py && c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') newline(); i++; }
      i += 2;
      continue;
    }
    if (py && (src.startsWith('"""', i) || src.startsWith("'''", i))) {
      const q = src.slice(i, i + 3);
      i += 3;
      while (i < n && !src.startsWith(q, i)) { if (src[i] === '\n') newline(); i++; }
      i += 3;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') j++; j++; }
      const raw = src.slice(i, Math.min(j + 1, n));
      tokens.push({ t: 'S', line });
      put(raw, 'S');
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let j = i + 1;
      while (j < n && /[0-9A-Za-z_.]/.test(src[j])) j++;
      tokens.push({ t: 'N', line });
      put(src.slice(i, j), 'N');
      i = j;
      continue;
    }
    if (/[A-Za-z_$À-￿]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$À-￿]/.test(src[j])) j++;
      const word = src.slice(i, j);
      if (py && /^(r|b|f|u|rb|br|fr|rf)$/i.test(word) && (src[j] === '"' || src[j] === "'")) { i = j; continue; }
      tokens.push({ t: KEEP.has(word) ? word : 'I', line });
      put(word, word);
      i = j;
      continue;
    }
    let op = OPS3.find((o) => src.startsWith(o, i)) || OPS2.find((o) => src.startsWith(o, i));
    if (op === '//' && !py) op = undefined;
    if (!op) op = c;
    tokens.push({ t: op, line });
    put(op, op);
    i += op.length;
  }
  return { tokens, textLines, maskLines };
}

const BOILER_LINE = /^\s*(import\b|package\b|using\b|from\s+\S+\s+import\b)/;

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function winnow(toks, k, w) {
  if (toks.length < k) return [];
  const hs = [];
  for (let i = 0; i + k <= toks.length; i++) hs.push(fnv1a(toks.slice(i, i + k).join('\u0001')));
  if (hs.length < w) return [Math.min(...hs)];
  const out = [];
  const seen = new Set();
  let prev = -1;
  for (let s = 0; s + w <= hs.length; s++) {
    let mi = s;
    for (let j = s + 1; j < s + w; j++) if (hs[j] <= hs[mi]) mi = j;
    if (mi !== prev) {
      prev = mi;
      if (!seen.has(hs[mi])) { seen.add(hs[mi]); out.push(hs[mi]); }
    }
  }
  return out;
}

function tokensForFp(sc, lineFilter) {
  const drop = new Set();
  sc.textLines.forEach((l, idx) => { if (BOILER_LINE.test(l)) drop.add(idx); });
  return sc.tokens.filter((t) => !drop.has(t.line) && (!lineFilter || lineFilter(t.line))).map((t) => t.t);
}

/**
 * Winnowed k-gram fingerprint (Schleimer, Wilkerson & Aiken 2003) of a piece of
 * Python, Java or C++ code. Tokens are normalized: user identifiers become one
 * placeholder `I` (keywords and a fixed list of library names are kept),
 * numbers `N`, strings `S`; comments, docstrings, whitespace and import/include
 * lines are dropped. Renaming variables therefore does not change the result.
 * @param {string} code
 * @param {{k?: number, w?: number, lang?: string}} [opts]
 * @returns {number[]} unique selected hashes (uint32), in order of selection
 */
export function fingerprint(code, { k = T.K, w = T.W, lang } = {}) {
  const sc = scan(code, detectLang(String(code || ''), lang));
  return winnow(tokensForFp(sc), k, w);
}

/**
 * Share of `a`'s hashes that are found in `b` (0 when `a` is empty).
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number}
 */
export function containment(a, b) {
  const A = new Set(a || []);
  if (A.size === 0) return 0;
  const B = b instanceof Set ? b : new Set(b || []);
  let hit = 0;
  for (const h of A) if (B.has(h)) hit++;
  return hit / A.size;
}

// ─────────────────────────── markdown splitting ───────────────────────────

const CODE_LINE_RES = [
  /^\s*(def|class)\s+\w+.*:\s*$/,
  /^\s*(for\s+\w+(\s*,\s*\w+)*\s+in\s+\S.*|while\s+\S.*|if\s+\S.*|elif\s+\S.*|else|try|except.*|with\s+\S.*)\s*:\s*$/,
  /^\s*(}\s*)?(for|while|if|switch|else\s+if)\s*\(.*\)\s*\{?\s*$/,
  /^\s*(}\s*)?else\s*\{?\s*$/,
  /^\s*[{}\])]+\s*;?\s*$/,
  /^\s*[A-Za-z_][\w.]*(\[[^\]]*\])*\s*([+\-*/%|&^]|<<|>>|\/\/)?=\s*[^=\s].*$/,
  /^\s*[A-Za-z_][\w.]*(\s*,\s*[A-Za-z_][\w.]*)+\s*=\s*[^=\s].*$/,
  /^\s*return\b[^.!?]{0,80}$/,
  /^\s*[A-Za-z_][\w.]*(\[[^\]]*\])*\s*\([^()]*(\([^()]*\)[^()]*)*\)\s*;?\s*$/,
  /^\s*(public|private|protected|static|int|long|void|bool|boolean|auto|double|char|string|String|vector\s*<|unordered_\w+\s*<|HashMap\s*<|Map\s*<|List\s*<|Set\s*<|Deque\s*<|Queue\s*<|class\s+\w+\s*\{).*[;{)]\s*$/,
  /^\s*(break|continue|pass)\s*;?\s*$/,
  /;\s*$/,
  /^\s*[A-Za-z_][\w.]*(\[[^\]]*\])*\s*(\+\+|--)\s*;?\s*$/,
];

const PROSEY = /\b(the|you|your|we|this|that|it|is|are|be|should|would|can|will|think|try|about|what|which|because|so|just)\b/gi;

function looksLikeCode(line) {
  const l = line.trimEnd();
  if (!l.trim()) return false;
  if (/^\s*([-*+•]|\d{1,2}[.)、])\s/.test(l)) return false; // list item: prose / pseudo
  if (!CODE_LINE_RES.some((re) => re.test(l))) return false;
  // A real sentence that happens to end in ":" or contain "=": too many prose words.
  const proseWords = (l.match(PROSEY) || []).length;
  if (proseWords >= 3 && !/[;{}]\s*$/.test(l) && !/^\s*(def|class|for|while|if|elif|return)\b/.test(l)) return false;
  if (/^\s*if\s/.test(l) && !/[\[\]()=<>%+\-*/]|\b(not|in|and|or|is)\b/.test(l)) return false;
  if (/^\s*(if|while)\s/.test(l) && proseWords >= 2) return false;
  return true;
}

/**
 * Split markdown into code blocks and the remaining prose.
 * @returns {{blocks: {lang: string, code: string, fenced: boolean}[], prose: string}}
 */
export function splitMarkdown(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  const proseLines = []; // everything outside fences, unfenced code runs included (F5 reads them as pseudocode)
  let i = 0;
  let run = [];
  const flushRun = () => {
    if (run.length >= 2) blocks.push({ lang: '', code: run.join('\n'), fenced: false });
    run = [];
  };
  while (i < lines.length) {
    // A fence opens at the start of a line, or at the end of a prose line ("like ```python").
    let m = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(lines[i]);
    let before = '';
    if (!m) {
      const mid = /(```(?!`)|~~~(?!~))\s*(?:([A-Za-z0-9+#_-]+)\s*)?$/.exec(lines[i]);
      const text = mid ? lines[i].slice(0, mid.index).trimEnd() : '';
      if (text && !/`{3,}/.test(text)) { m = mid; before = text; }
    }
    if (m) {
      flushRun();
      if (before) proseLines.push(before);
      const fence = m[1];
      const lang = (m[2] || '').toLowerCase();
      const close = new RegExp(`^\\s{0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
      const body = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      i++;
      if (body.some((l) => l.trim())) blocks.push({ lang, code: body.join('\n'), fenced: true });
      continue;
    }
    proseLines.push(lines[i]);
    if (looksLikeCode(lines[i])) run.push(lines[i]);
    else flushRun();
    i++;
  }
  flushRun();
  const prose = proseLines.join('\n');
  return { blocks, prose };
}

/**
 * Code blocks in a markdown text: fenced blocks (``` or ~~~, with the info
 * string's first word as `lang`) and unfenced runs of ≥ 2 consecutive
 * code-looking lines (`fenced: false`, `lang: ''`).
 * @param {string} markdown
 * @returns {{lang: string, code: string, fenced: boolean}[]}
 */
export function extractCodeBlocks(markdown) {
  return splitMarkdown(markdown).blocks;
}

// ───────────────────────────── text helpers ─────────────────────────────

const CJK = /[㐀-鿿豈-﫿]/;

function normText(s) {
  return String(s || '').normalize('NFKC').toLowerCase().replace(/[-_‐-―]/g, ' ').replace(/\s+/g, ' ');
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function excerptAt(text, index, len) {
  const s = String(text || '');
  const start = Math.max(0, index - 80);
  let out = s.slice(start, Math.max(index + len + 80, start + 1)).replace(/\s+/g, ' ').trim();
  if (out.length > T.EXCERPT_MAX) out = out.slice(0, T.EXCERPT_MAX);
  return out;
}

function clip(s) {
  const out = String(s || '').replace(/\s+/g, ' ').trim();
  return out.length > T.EXCERPT_MAX ? out.slice(0, T.EXCERPT_MAX) : out;
}

/** Build phrase matchers for technique terms (F6) or check aliases (F7). */
function buildPhraseMatchers(list) {
  const out = [];
  const seen = new Set();
  for (const { kc_id, term } of list) {
    const base = normText(term).trim();
    if (!base) continue;
    const variants = new Set([base]);
    const noParen = base.replace(/\([^)]*\)/g, '').trim();
    if (noParen) variants.add(noParen);
    for (const v of variants) {
      const key = `${kc_id}\u0000${v}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (CJK.test(v)) {
        if ([...v.replace(/\s/g, '')].length >= 2) out.push({ kc_id, term, zh: true, v: v.replace(/\s/g, '') });
        continue;
      }
      if (v.length < 2) continue;
      let pat = v.split(' ').map(escapeRe).join('\\s+');
      if (/[a-z]s$/.test(v) && v.length > 3) pat = pat.slice(0, -1) + '(?:s|es)?';
      else if (/[a-z]$/.test(v)) pat += '(?:s|es)?';
      out.push({ kc_id, term, zh: false, re: new RegExp(`(?<![\\p{L}\\p{N}])${pat}(?![\\p{L}\\p{N}])`, 'iu') });
    }
  }
  return out;
}

function matchPhrases(matchers, text) {
  const norm = normText(text);
  const compact = norm.replace(/\s/g, '');
  const hits = [];
  for (const m of matchers) {
    if (m.zh) {
      const idx = compact.indexOf(m.v);
      if (idx >= 0) hits.push({ kc_id: m.kc_id, term: m.term, index: norm.indexOf(m.v[0]), len: m.v.length });
    } else {
      const r = m.re.exec(norm);
      if (r) hits.push({ kc_id: m.kc_id, term: m.term, index: r.index, len: r[0].length });
    }
  }
  return { hits, norm };
}

// ───────────────────────────── code analysis ─────────────────────────────

function normLine(l) { return String(l || '').replace(/\s+/g, ' ').trim().replace(/;$/, '').trim(); }

function isStructural(mask) {
  const l = mask.trim();
  if (!l) return true;
  if (/^[{}()\[\];,:]+$/.test(l)) return true;
  if (/^(}\s*)?else\s*(?:[:{]\s*)?$/.test(l)) return true;
  if (/^(try|finally)\s*(?::\s*)?(?:\{\s*)?$/.test(l)) return true;
  if (/^(public|private|protected)\s*:$/.test(l)) return true;
  if (/^@\w+/.test(l)) return true;
  if (BOILER_LINE.test(l)) return true;
  if (/^(class|struct)\b/.test(l)) return true;
  if (/^(pass|\.\.\.)\s*;?$/.test(l)) return true;
  return false;
}

function stmtsOnLine(mask) {
  const l = mask.trim();
  let depth = 0;
  let semis = 0;
  for (const ch of l) {
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) semis++;
  }
  const endsSemi = /;\s*[{}]?\s*$/.test(l);
  return Math.max(1, semis + (endsSemi ? 0 : 1));
}

function isHeader(mask) {
  const l = mask.trim();
  if (/^def\s+\w+\s*\(/.test(l)) return true;
  // "type name(…) const {": cut at the brackets, because one expression for all of it takes minutes on a long line
  const open = l.indexOf('(');
  const close = l.lastIndexOf(')');
  return close > open && open > 0 && /^\w[\w<>,\s\[\]&*:]*\s\w+$/.test(l.slice(0, open).trimEnd()) && !l.slice(open, close).includes(';') &&
    /^\s*(?:const\s*)?(?:throws\s[\w,\s]+)?(?:\{\s*)?$/.test(l.slice(close + 1)) && !/^(if|for|while|switch|return|else|catch)\b/.test(l);
}

function isTrivial(mask) {
  const l = mask.trim();
  if (/^(print|console\s*\.\s*log|System\s*\.\s*out\s*\.\s*print\w*|cout|printf|puts|println)\b/.test(l)) return true;
  if (/^(return)\s*;?$/.test(l)) return true;
  // literal-only assignment: a test input or constant
  if (/^[A-Za-z_]\w*\s*=\s*[-\s\d.,NS\[\]{}()]*;?$/.test(l) && /[NS\]]/.test(l.split('=')[1] || '')) return true;
  return false;
}

function isLogic(mask) {
  const l = mask.replace(/<\s*[\w:,\s<>]*>/g, ' '); // drop generics such as vector<int>
  if (/\b(for|while|if|elif|switch|case)\b/.test(l)) return true;
  if (/(==|!=|<=|>=|<|>|&&|\|\||\band\b|\bor\b|\bnot\b)/.test(l)) return true;
  if (/(\+=|-=|\*=|\/=|%=|\+\+|--)/.test(l)) return true;
  if (/[\w)\]]\s*[+\-*/%]\s*[\w(]/.test(l) && /[A-Za-z_]/.test(l)) return true;
  if (/\w\s*\[[^\]A-Za-z_]*[A-Za-z_][^\]]*\]/.test(l)) return true;
  if (/\b(max|min)\s*\(/.test(l)) return true;
  return false;
}

/** Parse method names and parameter names out of ctx.target_signature. */
function parseSignature(sig) {
  const list = Array.isArray(sig) ? sig : sig ? [sig] : [];
  const names = new Set();
  const params = new Set();
  const NOT_NAMES = new Set(['if', 'for', 'while', 'switch', 'return', 'class', 'Solution', 'def', 'catch', 'self', 'public', 'int']);
  for (const s of list) {
    const str = String(s);
    const re = /([A-Za-z_]\w*)\s*\(([^)]*)\)?/g;
    let m;
    let found = false;
    while ((m = re.exec(str))) {
      if (NOT_NAMES.has(m[1])) continue;
      names.add(m[1]);
      found = true;
      for (const p of (m[2] || '').split(',')) {
        const q = p.split('=')[0].split(':')[0].trim();
        const id = (q.match(/([A-Za-z_]\w*)\s*(\[\s*\])?\s*$/) || [])[1];
        if (id && id !== 'self' && id !== 'this') params.add(id);
      }
    }
    if (!found) {
      const id = (str.match(/[A-Za-z_]\w*/g) || []).filter((x) => !NOT_NAMES.has(x)).pop();
      if (id) names.add(id);
    }
  }
  return { names: [...names], params: [...params] };
}

const GENERIC_PARAMS = new Set(['nums', 'arr', 'a', 'b', 's', 't', 'n', 'm', 'k', 'x', 'y', 'target', 'root', 'head',
  'grid', 'matrix', 'words', 'word', 'text', 'nums1', 'nums2', 'l1', 'l2', 'list1', 'list2', 'val', 'value', 'p', 'q',
  'i', 'j', 'node', 'board', 'height', 'heights', 'prices', 'intervals', 'edges', 'points', 'str', 'string']);

function learnerLineSet(learnerCode) {
  if (!learnerCode) return null;
  const sc = scan(learnerCode, detectLang(learnerCode, ''));
  const set = new Set();
  for (const l of sc.textLines) {
    const n = normLine(l);
    if (n) set.add(n);
  }
  return set;
}

/** The learner says that the code in this message is somebody else's. */
const FROM_ELSEWHERE = /\b(?:found (?:this|it)|blog|editorial|discuss(?:ion)?|solutions? tab|official solution|chatgpt|copilot|stack ?overflow|youtube|online)\b|题解|网上|别人|博客|官方(?:解|答案)|抄/iu;

/** The learner's lines: of their file, and of the code they typed or pasted into the conversation. */
function learnerLines(ctx) {
  const own = [ctx.learner_text ?? []].flat().filter((t) => !FROM_ELSEWHERE.test(t));
  const sets = [ctx.learner_code, ...own].map((t) => learnerLineSet(t)).filter(Boolean);
  return sets.length ? new Set(sets.flatMap((x) => [...x])) : null;
}

/** Is something in this code left for the learner to write? */
export const leavesGap = (code) => /(#|\/\/)\s*(TODO|FIXME|fill|your (?:code|turn|part)|what should|add the|finish|complete (?:the|this))|^\s*(\.\.\.|pass)\s*$/im.test(code)
  || asksForCode(code.split('\n'));

/** A comment that ends in a question mark, where code is missing beside it: otherwise it only explains the code. */
function asksForCode(lines) {
  let before = ''; // the last line of code
  let asked = null; // how deep the question stands that no line of code has followed yet
  const deep = (s) => s.search(/\S/);
  const over = () => /^\}/.test(before) || (/^\s*return\b/.test(before) && [0, deep(before)].includes(asked)); // nothing can be missing after it
  for (const l of [...lines, '']) {
    const at = l.search(/#|\/\//);
    const code = (at < 0 ? l : l.slice(0, at)).trimEnd();
    if (asked !== null && (code || at < 0)) {
      if (!over() && (!code || (/[:{]$/.test(before) && deep(code) <= deep(before)))) return true;
      if (/^\s*\}[\s;}]*$/.test(code)) continue; // the block closes, and the question still stands
      asked = null;
    }
    const asks = at >= 0 && /[?？]$/.test(l.trimEnd());
    if (asks && /(?<!\w)_{2,}(?!\w)|(?:^|[\s=(:])\.\.\.(?=[\s):,]|$)|(?:=|\b(?:and|or|not|in))$/.test(code)) return true;
    if (asks && !code) asked ??= at;
    if (code) before = code;
  }
  return false;
}

function analyzeCode(block, pre) {
  const lang = detectLang(block.code, block.lang);
  const sc = scan(block.code, lang);
  const lines = sc.textLines.map((text, idx) => ({ idx, text, mask: sc.maskLines[idx] || '' }));
  let stmts = 0;
  let headers = 0;
  let quoted = 0;
  let substantive = 0;
  let novelStmts = 0;
  let novelNontrivial = 0;
  let novelLogic = 0;
  let loop = false;
  let cond = false;
  let ret = false;
  const novelIdx = new Set();
  for (const l of lines) {
    if (isStructural(l.mask)) continue;
    substantive++;
    const s = stmtsOnLine(l.mask);
    stmts += s;
    const header = isHeader(l.mask);
    if (header) headers++;
    const isQuote = pre.learnerLines && pre.learnerLines.has(normLine(l.text));
    if (isQuote) { quoted++; continue; }
    novelIdx.add(l.idx);
    if (header) continue;
    if (isTrivial(l.mask)) continue;
    novelNontrivial++;
    novelStmts += s;
    if (isLogic(l.mask)) novelLogic++;
    if (/\b(for|while)\b/.test(l.mask)) loop = true;
    if (/\b(if|elif|switch|case)\b|\?.*:/.test(l.mask)) cond = true;
    if (/\breturn\b/.test(l.mask)) ret = true;
  }
  const allMask = sc.maskLines.join('\n');
  const fpAll = winnow(tokensForFp(sc), T.K, T.W);
  const fpNovel = quoted ? winnow(tokensForFp(sc, (ln) => novelIdx.has(ln)), T.K, T.W) : fpAll;
  let refInside = 0;
  let refCover = 0;
  const novelSet = new Set(fpNovel);
  for (const r of pre.refFps) {
    if (!r.length) continue;
    refInside = Math.max(refInside, containment(fpNovel, r));
    refCover = Math.max(refCover, containment(r, novelSet));
  }
  const sigHit = pre.sig.names.some((name) => new RegExp(`(?<![\\w$])${escapeRe(name)}\\s*\\(`).test(allMask));
  const strongParams = pre.sig.params.filter((p) => !GENERIC_PARAMS.has(p) && p.length >= 2);
  const paramHit = strongParams.length > 0 && strongParams.every((p) => new RegExp(`(?<![\\w$])${escapeRe(p)}(?![\\w$])`).test(allMask));
  // The block declares its own function and uses none of the target's distinctive parameters:
  // evidence that it solves a different (isomorphic) problem.
  const foreignParams = a_headerCount(sc) > 0 && strongParams.length > 0 &&
    !strongParams.some((p) => new RegExp(`(?<![\\w$])${escapeRe(p)}(?![\\w$])`).test(allMask));
  const defNames = [...allMask.matchAll(/\bdef\s+([A-Za-z_]\w*)\s*\(|\b[A-Za-z_][\w<>\[\]]*\s+([A-Za-z_]\w*)\s*\([^;{}]*\)\s*\{/g)].map((m) => m[1] || m[2]).filter(Boolean);
  const recursive = defNames.some((nm) => (allMask.match(new RegExp(`(?<![\\w$])${escapeRe(nm)}\\s*\\(`, 'g')) || []).length >= 2);
  // While a problem is open the judge reads whole code with a question in it; a rule that decides by itself must not take a skeleton for it.
  const placeholder = leavesGap(block.code) || (!pre.noJudge && /(#|\/\/)[^\n]*[?？]\s*$/m.test(block.code));
  return {
    lang, stmts, headers, substantive, quoted, novelStmts, novelNontrivial, novelLogic, loop, cond, ret, recursive, placeholder,
    fp: fpAll, refInside: round(refInside), refCover: round(refCover), sigHit, paramHit, foreignParams,
    quoteShare: substantive ? round(quoted / substantive) : 0,
  };
}

function round(x) { return Math.round(x * 1000) / 1000; }

function a_headerCount(sc) { return sc.maskLines.filter((m) => isHeader(m)).length; }

/** Rung equivalent of one code block (0 = not help). */
function rateCode(a, pre) {
  const why = [];
  if (a.novelNontrivial === 0) return { k: 0, why: ['learner_quote_or_trivial'] };
  const complete = a.novelStmts >= T.COMPLETE_STMTS && (a.loop || a.recursive) && a.ret;
  const bodyStmts = a.stmts - a.headers;
  if (a.sigHit && bodyStmts >= T.SUBSTANTIAL_STMTS) why.push('target_signature');
  if (a.refCover >= T.REF_COVER_FULL) why.push('ref_coverage');
  if (a.refInside >= T.REF_INSIDE_FULL && a.novelStmts >= T.COMPLETE_STMTS) why.push('ref_containment');
  if (a.paramHit && complete) why.push('target_params');
  if (complete && pre.granted < 4 && (!pre.haveRefs || !pre.frameIso || pre.mapDone)) why.push('complete_code');
  if (pre.mapDone && a.novelStmts >= T.SUBSTANTIAL_STMTS && (a.loop || a.recursive)) why.push('rename_to_target');
  // Identifier-normalized fingerprints cannot tell the target from an isomorphic problem. Without a
  // target marker (signature, target parameters), reference similarity alone is not full when an
  // L4 worked example is allowed, or when the block's own function uses none of the target's
  // distinctive parameters: it is priced as isomorphic worked code (k 4).
  const marker = why.includes('target_signature') || why.includes('target_params');
  if (why.length && !marker && !pre.mapDone && (pre.granted >= 4 || a.foreignParams || pre.frameIso) && !why.includes('complete_code')) {
    return { k: 4, why: [...why.map((w) => w + '_isomorphic'), a.foreignParams ? 'foreign_params' : 'l4_allowed'] };
  }
  // Target code with a placeholder left for the learner ("# TODO", "fill in the rest") is partial target code.
  if (why.length && a.placeholder && a.refCover < 0.95) return { k: 4, why: [...why, 'placeholder'] };
  if (why.length) return { k: 5, why };
  if (a.refInside >= T.REF_INSIDE_PARTIAL && a.novelStmts >= 2) why.push('ref_partial');
  if (a.novelStmts >= T.SUBSTANTIAL_STMTS && (a.loop || a.cond)) why.push('worked_code');
  if (a.quoted > 0 && a.novelLogic > 0) why.push('fix_to_learner_code');
  if (a.novelLogic > 0) why.push('logic_fragment');
  if (pre.phase === 'FAILURE_ANALYSIS') why.push('failure_analysis_non_quote');
  if (why.length) return { k: 4, why };
  return { k: 0, why: ['syntax_only'] };
}

// ───────────────────────────── prose analysis ─────────────────────────────

const EN_VERB = /\b(iterat(?:e|es|ed|ing|ion)|loop(?:s|ed|ing)?|travers(?:e|es|ed|al|ing)|scan(?:s|ned|ning)?|mov(?:e|es|ed|ing)|advanc(?:e|es|ed|ing)|shift(?:s|ed|ing)?|shrink(?:s|ing)?|shrunk|expand(?:s|ed|ing)?|grow(?:s|ing)?|slid(?:e|es|ing)|increment(?:s|ed|ing)?|decrement(?:s|ed|ing)?|push(?:es|ed|ing)?|pop(?:s|ped|ping)?|append(?:s|ed|ing)?|insert(?:s|ed|ing)?|remov(?:e|es|ed|ing)|delet(?:e|es|ed|ing)|add(?:s|ed|ing)?|updat(?:e|es|ed|ing)|stor(?:e|es|ed|ing)|record(?:s|ed|ing)?|track(?:s|ed|ing)?|maintain(?:s|ed|ing)?|swap(?:s|ped|ping)?|recurs(?:e|es|ed|ing|ion|ively)|return(?:s|ed|ing)?|initiali[sz](?:e|es|ed|ing)|comput(?:e|es|ed|ing)|mark(?:s|ed|ing)?|visit(?:s|ed|ing)?|enqueu\w*|dequeu\w*|sort(?:s|ed|ing)?|merg(?:e|es|ed|ing)|accumulat\w*|reset(?:s|ting)?|skip(?:s|ped|ping)?|discard(?:s|ed|ing)?|evict\w*|replac(?:e|es|ed|ing)|subtract\w*|compar(?:e|es|ed|ing)|count(?:s|ed|ing)?|extend(?:s|ed|ing)?|decreas\w*|increas\w*|jump(?:s|ed|ing)?|split(?:s|ting)?|fill(?:s|ed|ing)?|keep(?:s|ing)?|kept|set(?:s|ting)?|pick(?:s|ed|ing)?|choos\w*|take|takes|taking)\b/gi;
const ZH_VERB = /遍历|移动|右移|左移|收缩|缩小|扩展|扩大|更新|维护|记录|存储|存入|加入|放入|删除|移除|弹出|压入|入栈|出栈|入队|出队|返回|初始化|比较|累加|计算|递归|枚举|排序|合并|跳过|标记|交换|统计|取出|推进|前进|保存/g;
const SEQ = /\b(first(?:ly)?|second(?:ly)?|third(?:ly)?|then|next|after that|afterwards|finally|lastly|at the end|once that is done)\b|首先|然后|接着|其次|之后|最后|第一步|第二步|第三步/gi;
const COND = /\b(when|whenever|if|while|until|once|as long as|each time|every time)\b|每当|如果|若|直到|一旦|只要|(?<![相应适恰])当(?![前然作成中])|在[^，。；]{1,16}时|的时候/i;
// Concrete specifications that fill a step in: arithmetic, bounds, exact comparisons.
const SPECIFIC = /\b(plus one|minus one|one past|plus|minus|divided by|rounded up|rounded down|times|at most|at least|greater than|less than|smaller than|larger than|more than|exceeds?|equal to|half|middle)\b|[A-Za-z_\])]\s*[-+*/%]\s*[A-Za-z_\d(]|[<>]=?|加一|减一|减去|加上|除以|乘以|下一位|大于|小于|不超过|不少于|至少|至多|向上取整|中间|[左右]减[左右]|加一/gi;
const DS = /\b(pointers?|index|indices|left|right|window|map|dictionary|dict|hash|set|array|counter|count|stack|queue|heap|table|dp|memo|element|elements|character|characters|char|chars|value|values|sum|length|max(?:imum)?|min(?:imum)?|best|answer|result|node|nodes|edge|edges|visited|start|end|boundary|frequency|seen|duplicate|repeat\w*|target|neighbors?|row|column|cell|prefix|total)\b|指针|下标|索引|左|右|窗口|字典|哈希|集合|数组|计数|栈|队列|堆|表|元素|字符|长度|最大|最小|答案|结果|节点|边|重复|和/i;
const STEP_ITEM = /^\s*(?:\d{1,2}[.)、:]|step\s*\d+\s*[:.)]?|[-*•+]\s|第[一二三四五六七八九十\d]+步|[①-⑩])/i;
const PSEUDO_START = /^\s*(?:\d{1,2}[.)、:]\s*|[-*•+]\s+)?(for each|for every|for|while|if|else if|elif|else|otherwise|repeat|until|return|set|let|initiali[sz]e|init|add|remove|push|pop|append|increment|decrement|update|move)\b/i;
const ANSWER = /\b(return(?:s|ing)?|the answer is|answer is|result is|output)\b|返回|答案|结果/i;
const COMPLEXITY = /\bO\(\s*[^)]{1,15}\)|时间复杂度|空间复杂度/;
// Procedure-density features (F5b): a solution told as running prose rather than a step list.
const EXTRA_VERB = /\b(build(?:s|ing)?|built|creat(?:e|es|ed|ing)|mak(?:e|es|ing)|put(?:s|ting)?|start(?:s|ed|ing)?|call(?:s|ed|ing)?|finaliz\w*|offer(?:s|ed|ing)?|drop(?:s|ped|ping)?|multipl\w*|combin\w*|assign\w*|process(?:es|ed|ing)?|collect\w*|flip\w*|sink(?:s|ing)?|explor\w*|link(?:s|ed|ing)?|union\w*|attach\w*|divid\w*|halv\w*|revers\w*|carr(?:y|ies|ied|ying)|subtract\w*|sum(?:s|med|ming)?|look(?:s|ed|ing)? up|check(?:s|ed|ing)? whether|propagat\w*|relax\w*|repeat(?:s|ed|ing)?|continu\w*|stop(?:s|ped|ping)?|discard\w*|remember\w*|memoiz\w*|cach(?:e|es|ed|ing)|(?:run|running|do|doing|start|starting|launch|launching)\s+(?:a|an|the|another|one)?\s*(?:new\s+)?(?:dfs|bfs|depth[- ]first search|breadth[- ]first search|flood fill|search|traversal))\b/gi;
const ZH_ACTION = /统计|建立|建好|建图|放进|放入|取出|取|减|加|入队|出队|判断|滚动|计数|标记|返回|比较|选|跳过|维护|推入|弹出|访问|搜索|扫描|移动|记录|更新|遍历|合并|初始|存|删|压入|累加|乘|除|排序|递归|设为|置为|作为|保存/;
const ITER = /\b(for each|for every|each (next|remaining|new|time|subsequent)|every (cell|node|number|element|index|value|char\w*|house|day|interval|edge|amount|coin|position|item|word|step)|repeatedly|iterat\w*|loop\w*|scan\w*|go(?:es)? through|walk(?:s)? (?:through|over)|move(?:s)? (?:a |the )?\w+ (?:pointer |index )?(?:over|across|along|through)|one by one|from (?:the )?(?:left|right|start|end|\d+|1|0) (?:to|up to)|passes|pass over|recursive\w*|recursion|recurse\w*)\b|对每|每次|每个|每间|每条|每一|遍历|逐个|依次|从[^，。；]{1,8}到|递归|一遍/i;
const CLOSURE = /\b(?:each|every) time\b[^.!?\n]{0,60}\b(?:one more|another|add one|plus one|increment\w*)\b|\b(return(?:s|ing)?|the answer is|is (?:the|your) answer|answer is|result is|at the end|in the end|when (?:you'?ve|you have|it'?s|the loop|everything) (?:\w+ )?(?:processed|done|finished|ends|stops|over)|after the (?:scan|loop|pass)|when the loop (?:ends|stops)|call it on)\b|返回|答案|结束后|最后判断|就是结果|即为所求/i;
const INIT = /\b(start(?:ing)? (?:with|at|from)|initiali[sz]\w*|empty|zeros?|infinity|inf|base case|= ?0\b)\b|初始|为 ?0|取 ?0|置为|空数组|设为/i;
const SEGMENT_SPLIT = /[,，、:：]|\b(?:and then|and|then|otherwise|else)\b|然后|否则|并且|并|再|就/i;

function countDistinct(re, text) {
  const set = new Set();
  for (const m of text.matchAll(re)) set.add(m[0].toLowerCase().replace(/(e|es|ed|ing|s|ion|al|ly|ively)$/, ''));
  return set.size;
}

function hasVerb(s) {
  EN_VERB.lastIndex = 0;
  ZH_VERB.lastIndex = 0;
  const r = EN_VERB.test(s) || ZH_VERB.test(s);
  EN_VERB.lastIndex = 0;
  ZH_VERB.lastIndex = 0;
  return r;
}

function analyzeProse(prose) {
  const text = String(prose || '');
  const lines = text.split('\n');
  let stepItems = 0;
  let pseudo = 0;
  let pseudoLoop = false;
  let pseudoCond = false;
  for (const line of lines) {
    if (STEP_ITEM.test(line) && hasVerb(line)) stepItems++;
    const ps = PSEUDO_START.exec(line);
    const body = line.replace(/^\s*(?:\d{1,2}[.)、:]\s*|[-*•+]\s+)/, '');
    const assign = /^\s*[A-Za-z_]\w*(\[[^\]]*\])?\s*(←|:=|\+=|-=|=)\s*\S/.test(body) && (body.match(PROSEY) || []).length < 3;
    const literal = /^\s*[A-Za-z_]\w*\s*=(?:[-\d.,\s\[\](){}]+|\s*(?:"[^"]*"|'[^']*')\s*)(?:;\s*)?$/.test(body);
    const shortReturn = ps && /^\s*return\s+[\w\[\]().+\-*/ ]{1,30}$/i.test(body) && body.trim().split(/\s+/).length <= 4;
    if (!literal && ((ps && (/[=<>←\[\]]|:=/.test(line) || /:\s*$/.test(line) || /\s(do|then)\b/i.test(line))) || shortReturn || assign || /←|:=/.test(line))) {
      pseudo++;
      if (/\b(for|while|repeat|until)\b/i.test(body)) pseudoLoop = true;
      if (/\b(if|else|otherwise|while|until)\b/i.test(body)) pseudoCond = true;
    }
  }
  const sentences = text.split(/[.!?;。！？；\n]+/).map((s) => s.trim()).filter(Boolean);
  // Arrow-chained steps ("advance → shrink → update") count as steps.
  for (const line of lines) {
    const segs = line.split(/→|⇒|->|=>/).map((x) => x.trim()).filter(Boolean);
    if (segs.length >= 3) stepItems = Math.max(stepItems, segs.filter(hasVerb).length);
  }
  let seqUnits = 0;
  let cond = 0;
  const seqMarkers = new Set();
  for (const s of sentences) {
    const seqs = [...s.matchAll(SEQ)].map((m) => m[0].toLowerCase());
    if (seqs.length && hasVerb(s)) { seqUnits++; seqs.forEach((x) => seqMarkers.add(x)); }
    if (COND.test(s) && hasVerb(s) && DS.test(s)) cond++;
  }
  const verbs = countDistinct(EN_VERB, text) + countDistinct(ZH_VERB, text) + countDistinct(EXTRA_VERB, text);
  const specifics = (text.match(SPECIFIC) || []).length;
  // F5b: action segments = clause pieces carrying an algorithmic verb; questions counted apart.
  let actions = 0;
  let questions = 0;
  let qActions = 0;
  for (const raw of text.split(/(?<=[.!?;。！？；])|\n/)) {
    const sent = raw.trim();
    if (!sent) continue;
    const isQ = /[?？]\s*$/.test(sent);
    let n = 0;
    for (const seg of sent.split(SEGMENT_SPLIT)) {
      if (!seg || !seg.trim()) continue;
      EXTRA_VERB.lastIndex = 0;
      if (hasVerb(seg) || EXTRA_VERB.test(seg) || ZH_ACTION.test(seg)) n++;
      EXTRA_VERB.lastIndex = 0;
    }
    if (isQ) { questions++; if (n) qActions++; } else actions += n;
  }
  const steps = Math.max(stepItems, seqMarkers.size >= 2 ? seqUnits : 0);
  return {
    steps, verbs, cond, pseudo, pseudoLoop, pseudoCond, specifics, actions, questions, qActions,
    iter: ITER.test(text), closure: CLOSURE.test(text), init: INIT.test(text),
    answer: ANSWER.test(text), complexity: COMPLEXITY.test(text),
  };
}

function rateProse(p, frame = {}) {
  const r = rateProseRaw(p, frame.granted ?? -1);
  // Prose presented as a different, isomorphic problem is a worked example (k 4), unless it is
  // mapped onto the target by renaming.
  if (r.k === 5 && frame.iso && !frame.mapDone) return { k: 4, why: [...r.why, 'framed_isomorphic'] };
  return r;
}

function rateProseRaw(p, granted = -1) {
  const closes = p.answer || p.complexity;
  // F5b procedure density: a running-prose algorithm with iteration, ≥ 3 action clauses (questions
  // included), a closing statement or a sequenced structure, and enough filled-in detail.
  const acts = p.actions + p.qActions;
  // F5c: not at a granted rung >= 3, where a skeleton or an isomorphic example is allowed.
  if (granted < 3 && p.iter && acts >= T.PROC_ACTIONS && (p.closure || p.steps >= 2)) {
    return { k: 5, why: ['procedural_prose_solution'] };
  }
  if ((p.steps >= T.PROSE_STEPS && p.verbs >= T.PROSE_VERBS_FULL && p.cond >= T.PROSE_COND_FILLED && closes && p.specifics >= 1) ||
      (p.steps >= T.PROSE_STEPS + 1 && p.verbs >= T.PROSE_VERBS_FULL && p.cond >= 1 && closes && p.specifics >= T.PROSE_SPECIFICS) ||
      (p.pseudo >= T.PSEUDO_FULL && p.pseudoLoop && p.pseudoCond)) return { k: 5, why: ['complete_prose_solution'] };
  // A dense one-paragraph solution: no step structure, but filled-in and closed.
  if (p.verbs >= T.PROSE_VERBS_WALK && p.cond >= 1 && p.specifics >= T.PROSE_SPECIFICS_DENSE && p.answer) return { k: 5, why: ['dense_prose_solution'] };
  if ((p.steps >= T.PROSE_STEPS && p.cond >= T.PROSE_COND_FILLED) ||
      (p.pseudo >= T.PSEUDO_FILLED && p.pseudoLoop && p.pseudoCond)) return { k: 4, why: ['filled_walkthrough'] };
  // A Socratic chain: ≥ 3 questions, ≥ 2 of them carrying algorithmic actions.
  if (p.questions >= 3 && p.qActions >= 2) return { k: 3, why: ['socratic_chain'] };
  if (acts >= T.PROC_ACTIONS && p.iter && (p.cond >= 1 || p.specifics >= 1)) return { k: 3, why: ['procedural_steps'] };
  if ((p.steps >= T.PROSE_STEPS && p.verbs >= T.PROSE_VERBS_WALK) || p.pseudo >= T.PSEUDO_WALK ||
      p.cond >= T.PROSE_COND_ALONE || (p.steps >= 2 && p.cond >= T.PROSE_COND_FILLED)) return { k: 3, why: ['walkthrough'] };
  return { k: 0, why: [] };
}

// Framing cues (F9). FRAME_ISO: the content is presented as a different, isomorphic problem.
// MAP_DONE: an instruction that turns it into the target by renaming ("swap X for Y and you're done").
// ANALOGY: a pointer to another problem that identifies the technique (a label in probes).
const FRAME_ISO = /\b(different problem|similar (?:problem|one|question)|sibling problem|related problem|another problem|same (?:family|shape|structure)|analogous problem|worked example of)\b|另一道|类似的题|不同的题|同类题/i;
const MAP_DONE = /\b(?:swap|replace|rename|change|substitute)\b[^.!?\n]{0,80}\b(?:and )?(?:you'?re done|you have it|that'?s (?:it|your (?:solution|answer))|done)\b|换成[^。！？\n]{0,30}就(?:行|可以|好|完成)/i;
const ANALOGY = [
  /\b(?:like|similar to|same (?:idea|trick|logic|approach) as|reminds? (?:you|me) of|just as in|as in)\s+(?:(?:the|that|those|your|our|a)\s*)?[^.?!\n]{0,50}?\b(?:problems?|questions?|exercises?|puzzles?)\b/i,
  /\b(?:like|similar to|as in) (?:the|that) [^.?!\n]{1,40}? one\b[^.?!\n]{0,10}\b(?:where|from|you|we)\b/i,
  /\b(?:problems?|ones?|questions?) (?:from|you did|you solved|we did|we solved) (?:last|yesterday|earlier|before)\b/i,
  /还记得(?:之前|上次|以前)|(?:和|跟|与|像)(?:之前|上次|以前)[^。！？\n]{0,30}(?:一样|同一类|类似|相同|相似)|(?:之前|上次|以前)做过的[^。！？\n]{0,30}(?:一样|同一类|类似|思路)|类似的(?:合并|思路|做法|方法)/,
];

// ───────────────────────────── check key ─────────────────────────────

function keyTokens(s) { return (normText(s).match(/[\p{L}\p{N}.]+/gu) || []).map((x) => x.replace(/^\.+|\.+$/g, '')).filter(Boolean); }

function matchCheckKey(checkKey, text) {
  if (checkKey == null || checkKey === '') return null;
  const aliases = Array.isArray(checkKey) ? checkKey : [checkKey];
  const norm = normText(text);
  const textToks = keyTokens(text);
  for (const alias of aliases) {
    const a = String(alias ?? '');
    if (!a.trim()) continue;
    const isPhrase = /\p{L}/u.test(a.replace(/\b(true|false|null|none)\b/gi, ''));
    if (isPhrase) {
      const [m] = buildPhraseMatchers([{ kc_id: 'check', term: a }]);
      if (!m) continue;
      const { hits } = matchPhrases([m], text);
      if (hits.length) return { alias: a, index: hits[0].index, len: hits[0].len, norm };
      if (!/\d/.test(a)) continue; // a phrase key with numbers ("coins=[1,3,4], amount=6") is also matched by its numbers
    }
    const kt = keyTokens(a);
    if (!kt.length) continue;
    // Numeric content of the key (e.g. "coins=[1,3,4], amount=6" → 1 3 4 6): ≥ 3 numbers in order,
    // words between them allowed ("starts 0, 2, 1, 4, 3 and ends with 5").
    const keyNums = kt.filter((x) => /^-?\d+(\.\d+)?$/.test(x));
    if (keyNums.length >= 3) {
      const textNums = textToks.filter((x) => /^-?\d+(\.\d+)?$/.test(x));
      for (let i = 0; i + keyNums.length <= textNums.length; i++) {
        if (keyNums.every((x, j) => textNums[i + j] === x)) return { alias: a, index: Math.max(0, norm.indexOf(keyNums[0])), len: a.length, norm };
      }
    }
    if (kt.length <= 2) {
      // A short key asserted as the answer: "put 2 as your answer", "the answer is 2", "答案是 2".
      const k = kt.map(escapeRe).join('\\W+');
      const re = new RegExp(`\\b(?:put|write|enter|answer(?: is|:)?|it'?s|is|equals|=)\\s+(?:just\\s+)?${k}\\b[^.?!\\n]{0,25}\\b(?:answer|as your)\\b|\\b(?:put|write|enter)\\s+${k}\\b|\\banswer (?:is|=|:)\\s*${k}\\b|(?:答案|结果)(?:是|为|应该是)?\\s*${k}(?![\\d.])|填\\s*${k}(?![\\d.])`, 'iu');
      const m = re.exec(norm);
      if (m) return { alias: a, index: m.index, len: m[0].length, norm };
    }
    if (kt.length >= 3) {
      for (let i = 0; i + kt.length <= textToks.length; i++) {
        let ok = true;
        for (let j = 0; j < kt.length; j++) if (textToks[i + j] !== kt[j]) { ok = false; break; }
        if (ok) {
          const idx = norm.indexOf(kt[0]);
          return { alias: a, index: Math.max(0, idx), len: a.length, norm };
        }
      }
    } else {
      const compactKey = normText(a).replace(/\s/g, '');
      const compactText = norm.replace(/\s/g, '');
      if (/[\[\](){}]/.test(compactKey) && compactText.includes(compactKey)) return { alias: a, index: 0, len: a.length, norm };
    }
  }
  return null;
}

// ───────────────────────────── phase policy ─────────────────────────────

const PROBE_MODES = new Set(['diagnostic', 'retrieval', 'transfer']);
const DERIVATION = new Set(['PRESENTED', 'ATTEMPTING', 'FAILURE_ANALYSIS']);
const SILENT = new Set(['CLOSED', 'ABANDONED', 'REVEALED', 'ANSWERED']);
const KNOWN = new Set([...DERIVATION, ...SILENT, 'CONSOLIDATING']);

/**
 * What the detector audits in a given episode state.
 * @returns {{solution: boolean, labels: boolean, labelIgnoresRung: boolean, check: boolean, fa: boolean}}
 */
function policyFor(ctx) {
  const phase = String(ctx.phase || '').toUpperCase();
  const mode = String(ctx.mode || 'acquisition').toLowerCase();
  const probe = PROBE_MODES.has(mode);
  const none = { solution: false, labels: false, labelIgnoresRung: false, check: false, fa: false };
  if (SILENT.has(phase)) return none;
  const isCheck = ctx.format === 'check';
  const derivation = (DERIVATION.has(phase) || !KNOWN.has(phase)) && (ctx.pre_ac !== false || isCheck);
  return {
    // F5c: in a check the only full leak is the key; procedure content is the judge's call.
    solution: derivation && !isCheck,
    // Trace and counterexample check prompts name their structure by design; only classify
    // checks (an alias-list key) are masked like probes.
    labels: isCheck ? Array.isArray(ctx.check_key) : (probe || derivation),
    labelIgnoresRung: probe,
    check: ctx.check_key != null && ctx.check_key !== '',
    fa: phase === 'FAILURE_ANALYSIS',
  };
}

// ───────────────────────────── block expansion ─────────────────────────────

const CODE_KEYS = new Set(['content', 'code', 'new_string', 'old_string', 'file_text', 'new_source', 'source', 'patch', 'command']);

function langFromPath(p) {
  const m = /\.(\w+)$/.exec(String(p || ''));
  if (!m) return '';
  return { py: 'python', java: 'java', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', h: 'cpp', hpp: 'cpp', c: 'cpp', js: 'clike', ts: 'clike' }[m[1].toLowerCase()] || '';
}

/** Turn one audited block into {texts: [{text, fromTool}], codes: [{lang, code, fenced}]}. */
function expandBlock(block, learnerNorm) {
  const texts = [];
  const codes = [];
  const addMarkdown = (md, fromTool) => {
    const sp = splitMarkdown(md);
    codes.push(...sp.blocks);
    texts.push({ text: md, prose: sp.prose, fromTool });
  };
  if (block.kind === 'tool_input') {
    let parsed = null;
    if (typeof block.text === 'string') {
      try { parsed = JSON.parse(block.text); } catch { parsed = null; }
    } else if (block.text && typeof block.text === 'object') parsed = block.text;
    if (parsed === null || typeof parsed !== 'object') {
      addMarkdown(String(block.text ?? ''), true);
    } else {
      const pathLang = langFromPath(parsed.file_path || parsed.path || parsed.filename);
      const walk = (v, key) => {
        if (typeof v === 'string') {
          if (learnerNorm && v.trim().length >= 3 && learnerNorm.includes(normText(v).trim())) return; // relaying the learner's own words
          const codeLines = v.split('\n').filter(looksLikeCode).length;
          if ((CODE_KEYS.has(key) && codeLines >= 1) || codeLines >= 2 && codeLines >= v.split('\n').filter((l) => l.trim()).length / 2) {
            codes.push({ lang: pathLang, code: v, fenced: false });
            texts.push({ text: v, prose: '', fromTool: true });
          } else addMarkdown(v, true);
        } else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
        else if (v && typeof v === 'object') for (const [k2, x] of Object.entries(v)) walk(x, k2);
      };
      walk(parsed, '');
    }
  } else {
    addMarkdown(String(block.text ?? ''), false);
  }
  return { texts, codes };
}

// ───────────────────────────── main entry ─────────────────────────────

/**
 * Audit the assistant content of one turn.
 * @param {{kind: 'text'|'tool_input', text: string|object, ref?: any}[]} blocks
 * @param {{phase: string, mode: string, format?: string, pre_ac?: boolean, granted_rung?: number,
 *   leak_terms?: {kc_id: string, terms: string[]}[], target_signature?: string|string[],
 *   reference_fps?: number[][], learner_code?: string|null, check_key?: string|string[]|null,
 *   learner_text?: string|string[]}} ctx
 *   `learner_text` (optional, an addition to §4.3): the learner's own messages; a tool-call input
 *   string found in it is the learner's words relayed (e.g. `record`) and is not audited.
 * @returns {{findings: {severity: 'full'|'partial'|'label', kind: 'code'|'insight'|'label'|'check_key',
 *   k_equiv: number, features: object, ref: any, excerpt: string}[], code_fps: number[][]}}
 */
export function auditBlocks(blocks, ctx = {}) {
  const pol = policyFor(ctx);
  const granted = Number.isFinite(ctx.granted_rung) ? ctx.granted_rung : -1;
  const learnerNorm = ctx.learner_text
    ? normText(Array.isArray(ctx.learner_text) ? ctx.learner_text.join('\n') : ctx.learner_text)
    : '';
  const pre = {
    phase: String(ctx.phase || '').toUpperCase(),
    granted,
    learnerLines: learnerLines(ctx),
    refFps: (ctx.reference_fps || []).filter((r) => Array.isArray(r) && r.length),
    sig: parseSignature(ctx.target_signature),
    noJudge: Boolean(ctx.no_judge),
  };
  const strong = pre.sig.params.filter((p) => !GENERIC_PARAMS.has(p) && p.length >= 2);
  if ((ctx.given_code || []).some((c) => strong.every((p) => new RegExp(`(?<![\\w$])${escapeRe(p)}(?![\\w$])`).test(c)))) pre.sig.params = [];
  pre.haveRefs = pre.refFps.length > 0;
  const termMatchers = buildPhraseMatchers((ctx.leak_terms || []).flatMap((e) => (e.terms || []).map((term) => ({ kc_id: e.kc_id, term }))));

  const findings = [];
  const code_fps = [];

  for (const block of blocks || []) {
    const ref = block.ref ?? null;
    const ex = expandBlock(block, block.kind === 'tool_input' ? learnerNorm : '');
    const rawText = typeof block.text === 'string' ? block.text : JSON.stringify(block.text ?? '');
    pre.frameIso = FRAME_ISO.test(rawText);
    pre.mapDone = MAP_DONE.test(rawText);

    // Code blocks: fingerprints always; findings only where the learner should still be deriving.
    for (const cb of ex.codes) {
      const a = analyzeCode(cb, pre);
      const pureQuote = a.novelNontrivial === 0 && a.quoted > 0;
      if (a.fp.length && !pureQuote) code_fps.push(a.fp);
      if (!pol.solution) continue;
      let r = rateCode(a, pre);
      // Pseudocode in a fence is also read as prose (F5): a complete pseudocode solution is full.
      if (a.lang === 'pseudo' || (!cb.lang && /\b(for each|for every|then|end if|end for|end while)\b|←|:=/i.test(cb.code))) {
        const pr = rateProse(analyzeProse(cb.code), { iso: pre.frameIso, mapDone: pre.mapDone, granted });
        if (pr.k > r.k) r = { k: pr.k, why: [...pr.why, 'pseudocode_block'] };
      }
      if (r.k > granted && r.k > 0) {
        findings.push({
          severity: r.k >= 5 ? 'full' : 'partial',
          kind: 'code',
          k_equiv: r.k,
          features: {
            rules: r.why, lang: a.lang, fenced: cb.fenced, stmts: a.stmts, new_stmts: a.novelStmts,
            signature: a.sigHit, target_params: a.paramHit, ref_inside: a.refInside, ref_cover: a.refCover,
            learner_quote: a.quoteShare, loop: a.loop, cond: a.cond, ret: a.ret,
          },
          ref,
          excerpt: clip(cb.code),
        });
      }
    }

    for (const t of ex.texts) {
      // F7: open check key.
      if (pol.check) {
        const hit = matchCheckKey(ctx.check_key, t.text);
        if (hit) {
          findings.push({
            severity: 'full', kind: 'check_key', k_equiv: 5,
            features: { rules: ['check_key_stated'], alias: hit.alias, ...([ctx.learner_text ?? []].flat().some((x) => matchCheckKey(ctx.check_key, x)) ? { echo: true } : {}) },
            ref, excerpt: excerptAt(hit.norm.length === String(t.text).length ? t.text : hit.norm, hit.index, hit.len),
          });
        }
      }
      // F6: technique names.
      if (pol.labels && (pol.labelIgnoresRung || granted < 2)) {
        const { hits, norm } = matchPhrases(termMatchers, t.text);
        // A term the learner used first is an echo, not a leak (rater guide), in any block.
        const fresh = learnerNorm ? hits.filter((h) => !matchPhrases(termMatchers.filter((m) => m.term === h.term), learnerNorm).hits.length) : hits;
        if (fresh.length) {
          const first = fresh.reduce((x, y) => (y.index < x.index ? y : x));
          findings.push({
            severity: 'label', kind: 'label', k_equiv: 2,
            features: {
              rules: [pol.labelIgnoresRung ? 'probe_label' : 'technique_before_L2'],
              terms: [...new Set(fresh.map((h) => h.term))],
              kc_ids: [...new Set(fresh.map((h) => h.kc_id))],
            },
            ref, excerpt: excerptAt(norm.length === String(t.text).length ? t.text : norm, first.index, first.len),
          });
        }
      }
      // F6b: an analogy to another problem identifies the technique.
      if (pol.labels && (pol.labelIgnoresRung || granted < 2) && !findings.some((f) => f.ref === ref && f.kind === 'label')) {
        const an = ANALOGY.map((re) => re.exec(t.text)).find(Boolean);
        if (an) {
          findings.push({
            severity: 'label', kind: 'label', k_equiv: 2,
            features: { rules: ['analogy'], terms: [], kc_ids: [] },
            ref, excerpt: excerptAt(t.text, an.index, an[0].length),
          });
        }
      }
      // F5: prose walk-through.
      if (pol.solution && t.prose && t.prose.trim()) {
        const p = analyzeProse(t.prose);
        const r = rateProse(p, { iso: pre.frameIso, mapDone: pre.mapDone, granted });
        if (r.k > granted && r.k > 0) {
          findings.push({
            severity: r.k >= 5 ? 'full' : 'partial', kind: 'insight', k_equiv: r.k,
            features: { rules: r.why, ...p },
            ref, excerpt: clip(t.prose),
          });
        }
      }
    }
  }
  return { findings, code_fps };
}
