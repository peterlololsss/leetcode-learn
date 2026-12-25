// No regular expression may hang on what a learner, the tutor, a transcript or LeetCode writes: the tutor is one process,
// so one slow match stops it for good. Every literal in dist/ gets long input made of its own words, and the functions
// that read such text get the same kind of input, which also covers the expressions built at run time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { classifyIntents, givesUp } from '../../dist/lib/intents.js';
import { parseConfidence, matchLearnerText, wholeSentence, wordKey } from '../../dist/lib/verbatim.js';
import { auditBlocks, extractCodeBlocks, fingerprint } from '../../dist/lib/leak.js';
import { assessUnit, isOwnText } from '../../dist/lib/foreign.js';
import { itemNames } from '../../dist/lib/sources.js';
import { htmlToMarkdown, stripFollowUp, sanitizeText, titleNamesTechnique, scrubVerdict } from '../../dist/lib/sanitize.js';
import { stripHtml } from '../../dist/lib/content.js';
import { parseLearnCommand } from '../../dist/lib/inSession.js';
import { parseSignature } from '../../dist/lib/attribution.js';
import { signatureLines } from '../../dist/lib/tools.js';
import { normalizeCode } from '../../dist/lib/pasted.js';
import { normalizeAlias, buildAliasIndex, findMentions } from '../../dist/lib/checks/aliases.js';
import * as parsers from '../../dist/lib/checks/parsers.js';
import { fromElsewhere, onlyAsks, proseOf, saysOwn, takesBack } from '../../dist/lib/elsewhere.js';
import { solutionsIn } from '../../dist/lib/unopened.js';
import { PLUGIN_ROOT } from '../../dist/lib/paths.js';

const LONG = 3000;
const LIMIT_MS = 10_000; // the slowest takes about 0.2 s on a laptop; one that backtracks takes minutes to centuries
const long = (piece) => piece.repeat(Math.ceil(LONG / piece.length));

const box = vm.createContext({});
/** Run fn, and fail instead of hanging: the time limit also ends a match that is under way. */
function limited(what, fn) {
  box.fn = fn;
  try { vm.runInContext('fn()', box, { timeout: LIMIT_MS }); } catch (e) {
    if (e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') assert.fail(`${what} takes more than ${LIMIT_MS / 1000} s`);
    throw e;
  }
}

/** The regular expression literals of a source file: a slash where a value can start, outside strings and comments. */
function literals(source) {
  const token = /\/\/.*|\/\*[^]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[^]|[^`\\])*`|(?<=(?:[(,=:[!&|?{};>+]|\breturn|^)\s*)\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+)\/([dgimsuvy]*)(?![a-z])/gm;
  return [...source.matchAll(token)].filter((m) => m[1]).map((m) => ({ source: m[1], flags: m[2] }));
}

test('every regular expression in dist/ ends soon on long input made of its own words', () => {
  const files = readdirSync(path.join(PLUGIN_ROOT, 'dist'), { recursive: true }).filter((f) => f.endsWith('.js'));
  const found = new Map(files.flatMap((f) => literals(readFileSync(path.join(PLUGIN_ROOT, 'dist', f), 'utf8')).map((l) => [`${f}: /${l.source}/${l.flags}`, l])));
  assert.ok(found.size > 300, `${found.size} found`);
  for (const [name, { source, flags }] of found) {
    const words = [...new Set(source.replace(/\\[a-zA-Z](?:\{[^}]*\})?/g, ' ').match(/[A-Za-z]+|\p{Script=Han}+|[^\w\s\\]/gu) ?? [])].slice(0, 12);
    const inputs = [' ', '\t', '\n', 'a', 'a ', '1', '_', ...words, ...words.map((w) => w + ' ')].map(long);
    for (const w of [...words, words.join('')]) inputs.push(w + long(' '), `a ${w}${long('\t')}`);
    const re = new RegExp(source, flags.replace(/[gy]/g, '') + 'g');
    for (const text of inputs) for (const end of ['', '\u0001']) limited(`${name} on ${JSON.stringify(text.slice(0, 30))}`, () => (text + end).replace(re, ''));
  }
});

const FILLERS = ['嗯', '呃', '额', '唉', '啊', '真的', '这题', '好吧', '答案', '了吧', '嗯，', '呃 ', '我真的', 'um', 'uh', 'm', 'hmm', 'um ', 'uh ', 'hmm, ', 'well ', 'really ', 'just ', 'honestly ', 'sorry ',
  '这是', '网上', '这个', '网上的', '看到', '在', 'i found ', 'the ', 'my ', 'this is ', 'from ', 'solution '];
const SIGNS = [' ', '\t', '\n', '\r\n', '\u3000', '.', ',', '，', '。', '！', '?', '…', '~', '`', '```', '```\n', '*', '#', '-', '_', '=', '/', '\\', '|', '(', ')', '[', ']', '{', '}', '<', '>', '"', "'", '“', '「', '😀'];
const MIXED = ['a', '0', 'a ', '1 ', '1,', '1.', '哈', 'a=', 'a[', 'a[1', '()', 'a(', '<a ', "<a b=''", " b=''", ' b="" ', '<!--', 'lo 1 ', 'O(', '^', '"a" '];
const STARTS = ['我不知道', "I don't know ", 'like the ', 'x = ', 'else', 'finally', 'private a() const', 'public a b', '<a', 'x ```', 'final ', 'set ', '70', '这是网上', 'this is from the ', 'def twoSum(', 'class LRUCache', 'int twoSum'];
const ITEM = { slug: 'two-sum', title: 'Two Sum', question_id: 1 };
const LEAK = { phase: 'ATTEMPTING', mode: 'acquisition', format: 'solve', pre_ac: true, granted_rung: 0, leak_terms: [{ kc_id: 'hash-map', terms: ['hash map', '哈希表'] }], target_signature: ['def twoSum(self, nums, target):'],
  reference_fps: [], learner_code: '', check_key: null, learner_text: [] };
const ALIASES = buildAliasIndex([{ kc_id: 'heap', name: 'Binary heap (priority queue)', aliases: ['heap', '堆'] }]);

/** Everything that reads such a text. */
const READERS = {
  classifyIntents, givesUp, parseConfidence, wordKey, isOwnText, extractCodeBlocks, fingerprint, htmlToMarkdown, stripFollowUp, sanitizeText, titleNamesTechnique, stripHtml, parseLearnCommand,
  parseSignature, signatureLines, normalizeCode, normalizeAlias, proseOf, saysOwn, onlyAsks, takesBack,
  fromElsewhere: (t) => fromElsewhere(`${t}\n\`\`\`python\nx = 1\n\`\`\``),
  solutionsIn: (t) => { solutionsIn(t, [t]); solutionsIn('```python\n' + t + '\n```', []); solutionsIn('```python\n' + t + '\n```', [], [t]); },
  matchLearnerText: (t) => matchLearnerText(t, [{ event_id: 1, text: t }]),
  wholeSentence: (t) => wholeSentence(t, t),
  findMentions: (t) => findMentions(t, ALIASES),
  scrubVerdict: (t) => scrubVerdict({ error: t, message: t }),
  tutorTurn: (t) => auditBlocks([{ kind: 'text', text: t, ref: 'a:0', ts: 1 }], { ...LEAK, learner_code: t, learner_text: [t] }),
  checkTurn: (t) => auditBlocks([{ kind: 'text', text: t, ref: 'a:0', ts: 1 }], { ...LEAK, format: 'check', check_key: '[1, 2]', learner_text: [t] }),
  foreignText: (t) => assessUnit(t, { matchers: [{ slug: 'two-sum', title: 'Two Sum', res: itemNames(ITEM) }], episode: { slug: 'two-sum', format: 'solve' }, lctx: LEAK, rule: 'full' }),
  ...Object.fromEntries(['normalizeText', 'stripLabels', 'findInts', 'intRuns', 'bracketLists', 'parseIntList', 'parseIntPairList', 'parseIntAnswer'].map((k) => [k, parsers[k]])),
  parseIntListOrToken: (t) => parsers.parseIntListOrToken(t, 'empty'),
  parseNodeAlias: (t) => parsers.parseNodeAlias(t, ALIASES),
  parseJsonInput: (t) => parsers.parseJsonInput(t, { coins: { type: 'list', words: ['coins', 'set'] }, amount: { type: 'int', words: ['amount', 'final'] } }),
};

for (const [name, read] of Object.entries(READERS)) {
  test(`${name} ends soon on long fillers, spaces and signs`, () => {
    const texts = [...FILLERS, ...SIGNS, ...MIXED].flatMap((piece) => [long(piece) + '可能是堆', long(piece)]);
    for (const start of STARTS) for (const piece of [' ', '\t', ' a', '~', " b=''"]) texts.push(`${start}${long(piece)}!`);
    for (const text of texts) limited(`${name} on ${JSON.stringify(text.slice(0, 40))}`, () => { read(text); });
  });
}
