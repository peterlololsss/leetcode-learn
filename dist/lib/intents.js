// intents.js: two learner intents read from fixed phrases (research/04 §4.3 H2):
// "reviews later" (a token for session_plan) and "I have seen this problem".
// Requests for a hint, the solution or a stop are not classified here: the tutor
// reads them and quotes the learner's whole sentence (tools.js request()).
// Pure functions, no dependencies, no side effects at import time.

/** Intent names, in output order. */
export const INTENTS = Object.freeze(['defer', 'seen_before']);

// ---------------------------------------------------------------------------
// Normalization and clause splitting
// ---------------------------------------------------------------------------

function normalize(prompt) {
  return String(prompt ?? '')
    .normalize('NFKC')
    .replace(/[‘’ʼ]/g, "'")
    .toLowerCase()
    // code and quoted text are discussion, not requests
    .replace(/```[\s\S]*?```/g, ' . ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/"[^"\n]*"|“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|«[^»\n]*»/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** Split into clauses at sentence punctuation, commas and "but". */
function clauses(s) {
  return s
    .split(/[.!?;。！？；\n,，、]+|\s+but\s+|但是|不过/)
    .map((c) => c.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Negation and discussion guards
// ---------------------------------------------------------------------------

// English words in the 4 words before a match that cancel it: negation, or a
// question/report about a past or hypothetical request.
const EN_GUARD = new Set([
  'no', 'not', 'never', 'dont', "don't", 'do not', 'without', 'wont', "won't", 'wouldnt', "wouldn't",
  'shouldnt', "shouldn't", 'didnt', "didn't", 'doesnt', "doesn't", 'cant', "can't", 'cannot',
  'havent', "haven't", 'hasnt', "hasn't", 'isnt', "isn't", 'arent', "aren't", 'wasnt', "wasn't",
  'nor', 'neither', 'stop', 'quit', 'avoid', 'refuse', 'hate', 'if', 'when', 'did', 'why', 'whether',
  'before', 'unless', 'until', 'nobody', 'nothing',
]);
// Two-word guards ("did you give me a hint"), and an auxiliary right before
// the match ("have | i seen this before?" is a question).
const EN_GUARD_PAIRS = /\b(?:do not|did not|have not|has not|will not|would not|should not|no more|have i|did i|do i|had i|have you|did you|you said|you gave|it says|the hint|that hint|your hint)\s*$|(?:^|\s)(?:have|has|had|do|does)$/;
// Chinese negators in the 4 characters before a match.
const ZH_GUARD = /(?:不|别|没|無|无|勿|甭|莫|不要|不用|不需要|不想|没有|别再|为什么|为啥|是否|吗)/;

function guarded(clause, start, lang) {
  const before = clause.slice(0, start);
  if (lang === 'zh') {
    return ZH_GUARD.test(before.slice(-4));
  }
  const words = before.replace(/[^\p{L}\p{N}' ]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
  const window = words.slice(-4);
  if (window.some((w) => EN_GUARD.has(w))) return true;
  return EN_GUARD_PAIRS.test(window.join(' '));
}

// ---------------------------------------------------------------------------
// Lexicon
// ---------------------------------------------------------------------------

// Each entry: [regex, lang, options]. `whole` patterns must cover the whole
// clause; `noGuard` patterns already contain their negation ("不做了",
// "no reviews today") and skip the negation guard.
const LEXICON = {
  defer: [
    [/\bskip (?:the |my |today's |all the |these |those )?reviews?\b/, 'en', {}],
    [/\b(?:defer|postpone|delay) (?:the |my )?reviews?\b/, 'en', {}],
    [/\b(?:do|save|leave|push) (?:the |my )?reviews? (?:later|for later|tomorrow|after)\b/, 'en', {}],
    [/\breviews? later\b/, 'en', {}],
    [/\bnew (?:problem|question|one) first\b/, 'en', {}],
    [/^no reviews?(?: (?:today|now|first|please))?$/, 'en', { noGuard: true, whole: true }],
    [/\bno reviews? (?:today|now|first|please)\b/, 'en', { noGuard: true }],
    [/跳过(?:今天的)?复习/, 'zh', {}],
    [/先不复习|不想复习|今天不复习/, 'zh', { noGuard: true }],
    [/复习(?:以后|晚点|稍后|待会|等会|明天)再/, 'zh', {}],
    [/先(?:做|来|刷)(?:一)?(?:道|个)?新题/, 'zh', {}],
  ],
  seen_before: [
    [/\bi(?:'ve| have)? (?:already )?seen (?:this|it|that)(?: problem| one| question| before)?(?: (?:before|already))?\b/, 'en', {}],
    [/\bseen (?:this|it)(?: problem| one| question)? before\b/, 'en', {}],
    [/\bi(?:'ve| have)? (?:already )?(?:solved|done|did) (?:this|it|that)(?: problem| one| question)? (?:already|before)\b/, 'en', {}],
    [/\bi already (?:solved|did|know) (?:this|it)\b/, 'en', {}],
    [/\bi know this (?:one|problem)\b/, 'en', {}],
    [/\bthis (?:problem |one |question )?(?:is|looks|seems) familiar\b/, 'en', {}],
    [/(?:做过|见过|刷过)(?:这|此)(?:道|个)?题/, 'zh', {}],
    [/(?:这|此)(?:道|个)?题(?:我)?(?:以前|之前)?(?:做过|见过|刷过)/, 'zh', {}],
    [/(?:以前|之前)(?:做过|见过|刷过)/, 'zh', {}],
  ],
};

function matchIntent(clauseList, patterns) {
  for (const clause of clauseList) {
    for (const [re, lang, opt] of patterns) {
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
      let m;
      while ((m = g.exec(clause))) {
        if (opt.whole && (m.index !== 0 || m[0].length !== clause.length)) {
          if (m[0].length === 0) g.lastIndex++;
          continue;
        }
        if (opt.noGuard || !guarded(clause, m.index, lang)) return true;
        if (m[0].length === 0) g.lastIndex++;
      }
    }
  }
  return false;
}

/**
 * Classify a learner prompt into intent tokens.
 *
 * Matching is per clause (split at sentence punctuation, commas and "but"),
 * on NFKC-lowercased text with code spans and quoted text ("…", “…”, 「…」)
 * removed. A phrase is cancelled when one of the four preceding words is a
 * negator or a discussion marker (don't, no, not, never, without, did, why,
 * if, "have I", "did you"…), or, for Chinese, when one of the four preceding
 * characters is 不/别/没/无/… .
 * @param {string} prompt
 * @returns {{defer: boolean, seen_before: boolean}}
 */
export function classifyIntents(prompt) {
  const out = { defer: false, seen_before: false };
  const s = normalize(prompt);
  if (!s) return out;
  const cl = clauses(s);
  for (const k of INTENTS) out[k] = matchIntent(cl, LEXICON[k]);
  return out;
}
