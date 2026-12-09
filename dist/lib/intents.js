// intents.js: classify a learner prompt into intent tokens for the
// UserPromptSubmit hook (research/04 §4.3 H2). Deterministic lexicon,
// conservative: a missed intent only means the learner asks again, a false
// one would unlock help the learner did not ask for.
// Pure functions, no dependencies, no side effects at import time.

/** Intent names, in output order. */
export const INTENTS = Object.freeze(['hint', 'reveal', 'abandon', 'defer', 'seen_before']);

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
const MOD = "(?:a |an |another |one more |some |any |small |little |tiny |quick |the next |next |a little |a small |a quick |more |one )*";
const POLITE = '(?: please| pls| plz| thanks| thank you)?';
const REQ = "(?:give|gimme|get|need|want|have|send|offer|show|drop|like|use|could use|request)";

const LEXICON = {
  hint: [
    [new RegExp(`^(?:${MOD})?(?:hint|clue|nudge)s?${POLITE}$`), 'en', { whole: true }],
    [new RegExp(`^(?:please|pls|plz) (?:${MOD})?(?:hint|clue|nudge)s?$`), 'en', { whole: true }],
    [/^\/hint\b/, 'en', {}],
    [new RegExp(`\\b${REQ} (?:me |us )?${MOD}(?:hint|clue|nudge)s?\\b`), 'en', {}],
    [new RegExp(`\\b(?:hint|clue)s? (?:please|pls|plz)\\b`), 'en', {}],
    [/\b(?:can|could|may) (?:i|you|we) (?:get |have |give me |offer )?(?:a |another |one more )?(?:hint|clue)\b/, 'en', {}],
    [/\b(?:any|some) (?:hints?|clues?)\s*$/, 'en', {}],
    [/\bhelp me with a hint\b/, 'en', {}],
    [/^(?:给我|来|要)?(?:个|一个|一点|点|些)?提示(?:一下|下)?(?:吧|呗|嘛|呀|啊|好吗|可以吗|行吗)?$/, 'zh', { whole: true }],
    [/(?:给|来|要|需要|想要|求)(?:我)?(?:个|一个|一点|点|些|一些|点儿)?(?:提示|线索)/, 'zh', {}],
    [/提示(?:我)?一下/, 'zh', {}],
    [/(?:能|可以|能不能|可不可以)(?:给我)?(?:一个|个|点|一点)?提示/, 'zh', {}],
  ],
  reveal: [
    [/^\/(?:reveal|giveup|give-up|solution)\b/, 'en', {}],
    [/\b(?:show|give|tell|send) (?:me |us )?(?:the |a |your |its )?(?:full |whole |complete |reference |official |model |optimal |final )?(?:solution|answer|code for this|reference solution)\b(?!\s+(?:i|we|you)\b)/, 'en', {}],
    [/\b(?:want|need|see|reveal|let me see|can i see) (?:to see )?(?:the |a |your )?(?:full |whole |complete |reference |official )?(?:solution|answer)\b(?!\s+(?:i|we|you)\b)/, 'en', {}],
    [/\bi(?: just)? give up\b(?!\s+on\s+(?!this|it\b))/, 'en', {}],
    [/\bi(?:'m| am) giving up\b(?!\s+on\s+(?!this|it\b))/, 'en', {}],
    [/\bi surrender\b/, 'en', {}],
    [/\bjust tell me(?: the (?:answer|solution|code)| how to (?:solve|do) (?:it|this))?(?:\s+(?:please|pls))?\s*$/, 'en', {}],
    [/看(?:一下|一眼|下|看)?(?:答案|题解|解答|参考答案)/, 'zh', {}],
    [/(?:给我|告诉我|直接给|直接说|公布)(?:一下)?(?:答案|题解|解法)/, 'zh', {}],
    [/直接告诉我(?:答案|怎么做|吧)?$/, 'zh', {}],
    [/我放弃|放弃了|我投降|^放弃$/, 'zh', {}],
  ],
  abandon: [
    [/^\/(?:park|stop|abandon)\b/, 'en', {}],
    [/\bpark (?:this|it|the problem|this problem|this one|this question)\b/, 'en', {}],
    [/\blet'?s park\b/, 'en', {}],
    [/\b(?:i want to|i'd like to|i would like to|i wanna|i need to|let's|lets|can we|could we) (?:stop|quit|pause)(?: (?:here|now|for now|for today|this|this problem|this one|the problem|working on this|working on it|this question))?\s*$/, 'en', {}],
    [/\b(?:skip|drop|leave) this (?:problem|one|question)\b/, 'en', {}],
    [/\b(?:move on|switch) to (?:another|the next|a different|a new) (?:problem|question|one)\b/, 'en', {}],
    [/\b(?:come back to|revisit) (?:this|it) later\b/, 'en', {}],
    [/\bi'?m done (?:with this(?: problem| one)?|for (?:today|now))\b/, 'en', {}],
    [/先放(?:一放|一下|着|下|放)/, 'zh', {}],
    [/跳过(?:这|此)(?:道|个)?题/, 'zh', {}],
    [/(?:先|今天)?不做了/, 'zh', { noGuard: true }],
    [/(?:想|要|先)停(?:一下|下来|下)?(?:吧)?$/, 'zh', {}],
    [/(?<![交替转变切互])换(?:一|个|一个)?道?题/, 'zh', {}],
    [/(?:以后|改天|下次|回头)再(?:做|来)/, 'zh', {}],
  ],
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
 * if, "have I", "did you", "the hint"…), or, for Chinese, when one of the four
 * preceding characters is 不/别/没/无/… . A bare noun ("hint", "提示") counts
 * only when it is the whole clause; "the hint", "the solution I wrote" and
 * "what did the hint mean" never match.
 * @param {string} prompt
 * @returns {{hint: boolean, reveal: boolean, abandon: boolean, defer: boolean, seen_before: boolean}}
 */
export function classifyIntents(prompt) {
  const out = { hint: false, reveal: false, abandon: false, defer: false, seen_before: false };
  const s = normalize(prompt);
  if (!s) return out;
  const cl = clauses(s);
  for (const k of INTENTS) out[k] = matchIntent(cl, LEXICON[k]);
  return out;
}
