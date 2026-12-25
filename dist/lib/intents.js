// intents.js: learner intents read from fixed phrases (DESIGN §3.4, H2):
// "reviews later" (a token for session_plan), "I have seen this problem", and
// "I don't know" as the whole answer to a short check (givesUp).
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

// ---------------------------------------------------------------------------
// "I don't know"
// ---------------------------------------------------------------------------

// Words that add nothing to a clause: "honestly, I really don't know, sorry".
const EN_FILL = "(?:(?:um+|uh+|hmm+|well|ok(?:ay)?|so|sorry|honestly|frankly|please|pls|just|really|actually|then|now|i think|i guess|i'?m afraid|to be honest|tbh)\\s+)*";
const EN_TAIL = "(?:\\s+(?:sorry|please|pls|then|now|honestly|really|at all|thanks|thank you|tbh))*";
const EN_GIVE_UP = [
  "(?:i )?(?:really |just |honestly )*(?:do not|don'?t) know(?: (?:it|this|this one|that|that one|the answer|how|how to (?:do|answer|solve) (?:it|this|that)))?",
  "(?:i )?(?:do not|don'?t) have (?:a clue|any idea|an idea)", "(?:i have |i'?ve got )?no (?:idea|clue)", "(?:i'?m )?clueless",
  'idk', 'dunno', 'i dunno', '(?:i )?(?:give|giving) up', "i'?m giving up", "(?:i )?(?:can'?t|cannot|can not) (?:answer|do|solve)(?: (?:it|this|this one|that))?", '(?:i )?pass',
  '(?:can you |could you )?(?:just )?(?:tell|show|give) me(?: the)? (?:answer|solution)', "what(?:'?s| is) the answer",
];
const ZH_FILL = '(?:嗯|呃|额|唉|哎|啊|那|就|好吧|抱歉|对不起|不好意思|说实话|老实说|我|真的?|实在|完全|确实|也|还是|直接|请|麻烦|你|这(?:道|个)?题?|答案)*';
const ZH_TAIL = '(?:了|啊|呀|哦|噢|呢|吧|啦|诶|欸|这(?:道|个)?题?|答案|怎么做|怎么答)*';
const ZH_GIVE_UP = '(?:不知道|不晓得|不清楚|不会(?:做|答)?|答不(?:出来|上来|了|出)|想不(?:出来|到|出)|做不(?:出来|了|出)|(?:没有?|毫无)(?:什么|任何|一点)?(?:思路|头绪|想法)|没概念|放弃|(?:告诉我|给我(?:看)?|看(?:一下|看)?|公布|揭晓)(?:正确)?答案)';
const FILL_ONLY = new RegExp(`^(?:${EN_FILL}(?:um+|uh+|hmm+|well|ok(?:ay)?|sorry|honestly|please|thanks|thank you|tbh)|(?:嗯+|呃+|额+|唉|哎|啊|好吧|抱歉|对不起|不好意思|说实话|老实说|谢谢))$`, 'u');
const GIVE_UP = new RegExp(`^(?:${EN_FILL}(?:${EN_GIVE_UP.join('|')})${EN_TAIL}|${ZH_FILL}${ZH_GIVE_UP}${ZH_TAIL})$`, 'u');

/**
 * Does the whole message say no more than "I don't know" or "tell me the answer"? Every clause must, so an answer with a
 * doubt beside it ("I don't know, maybe a heap") is still an answer. A doubt alone ("not sure", "not yet") is not one.
 * @param {string} text the learner's message
 */
export function givesUp(text) {
  const parts = String(text ?? '').normalize('NFKC').replace(/[‘’ʼ]/g, "'").toLowerCase()
    .split(/[.!?;。！？；…~\n,，、\p{Extended_Pictographic}]+|\s+(?:but|and|so)\s+|但是|不过|所以/u)
    .map((c) => c.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return parts.some((c) => GIVE_UP.test(c)) && parts.every((c) => GIVE_UP.test(c) || FILL_ONLY.test(c));
}
