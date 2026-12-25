// Code that the learner pasted and said is not theirs. Handed in as it is, it was not solved alone (evidence.js). They
// have to say it in a clause that says nothing else: what they do not say is never held against them.
import { splitMarkdown } from './leak.js';
import { tokens } from './verbatim.js';

/** From this share on, the submitted file is the pasted code. Of separate solutions to the same problem 1.4% reach it. */
export const SAME_CODE = 0.8;

const SITE = "(?:(?:an?|the|my|some|this|one of the|leetcode'?s?|official|other|old|python|coding|youtube) ){0,3}(?:blog(?: ?posts?|s)?|editorial|discuss(?:ion)?(?: section| tab| forum)?s?|comments?(?: section)?|solutions? (?:tab|section|page)|official solution|chat ?gpt|claude|gemini|copilot|neetcode|geeksforgeeks|gfg|stack ?overflow|leetcode|youtube(?: video)?|video|github(?: repo)?|reddit|internet|web ?site|web|tutorial|article|friend(?: of mine)?|classmate|colleague)";
const WHO = '(?:chat ?gpt|gpt|claude|copilot|gemini|neetcode|geeksforgeeks|gfg|(?:a|my) (?:friend|buddy|classmate|colleague|coworker)|someone|somebody)';
const IT = '(?:(?:this|that|the|some|an?|another|here is some) )?(?:it|this|that|one|(?:piece of )?(?:python |java |c\\+\\+ )?code|solution|answer|version)';
const FROM = `(?:online|(?:on|in|from|off) ${SITE})`;
const ENGLISH = new RegExp(`^(?:(?:ok|hey|hi|so|and|but|look|btw|well|just) ){0,2}(?:${[
  `(?:(?:i|i've|i have) (?:just )?)?(?:found|saw|got|copied|copy[- ]?pasted|took|taken|grabbed|borrowed)(?: ${IT})? (?:straight )?${FROM}(?: post)?`,
  `(?:(?:here's|here is) )?${IT} (?:that )?i (?:found|saw|got|copied) ${FROM}`,
  `(?:(?:${IT}|here)(?:'s| is| comes| came| was) )?(?:code |copied |taken )?(?:straight )?from ${SITE}`,
  `(?:here's|here is) (?:some |the )?(?:code|solution|answer) from ${SITE}`,
  `(?:(?:this|that|it|here)(?:'s| is) )?(?:the )?(?:${WHO}'s|editorial|official|top[- ]voted) (?:code|solution|answer|version)(?: on leetcode)?`,
  `(?:(?:this|that) is )?(?:what )?${WHO} (?:gave|sent|showed|wrote|posted)(?: ${IT})?(?: to| for)?(?: me)?(?: ${IT})?`,
  "(?:(?:this|that|it)(?:'s| is) )?not (?:mine|my code|my solution)",
  "(?:this|that|it) isn't (?:mine|my code|my solution)",
  "i (?:didn't|did not) write (?:this|it|that)",
].join('|')})$`, 'iu');

const PLACE = '(?:(?:力扣|leetcode)?(?:网上|网页|别人|人家|大佬|同学|同事|朋友|官方题解|官方|力扣|leetcode|评论区|讨论区|题解区|题解|高赞|知乎|csdn|github|b站|chat ?gpt|gpt|claude|博客|代码随想录|视频))';
const CODE = '(?:代码|解法|答案|写法|做法|版本|题解)';
const CHINESE = new RegExp(`^(?:这|那|一|某|个|段|份|篇|是|就是|在|来自|从|我|刚|直接|照着|让)*(?:${[
  `${PLACE}(?:的|里|上|那里|那儿|大佬)*(?:这|那|一|个|段|份|种)*${CODE}`,
  `${PLACE}(?:里|上|那里|那儿)*(?:看到|看见|找到|搜到|找|发|给|写|抄|复制|拷贝|搬|拿)(?:来|到|了|过来|给)*(?:我|一个|一份)*写?的?(?:这|那|一|个|段|份|种)*${CODE}?`,
  `${PLACE}(?:里|上)的`,
  `(?:抄|复制)来?的?(?:${PLACE}的?(?:代码)?)?`,
  '不是我写的',
].join('|')})$`, 'iu');

/** They call it theirs, somewhere in the message. "Nicer than mine" and 「比我写的好」 only compare. */
const OWN = /(?<!\bthan )\b(?:my (?:own|version|old|earlier|previous|last|first|blog|github|repo|editor|attempt)|i (?:wrote|made|came up|(?:typed|coded) (?:\w+ ){0,3}(?:myself|on my own|from scratch)))\b|(?<!\b(?:not|than) )\bmine\b|(?<!\b(?:not|than) |n't )\bmy (?:code|solution)\b|(?<![给发比]|不是)我(?:自己)?(?:写|改|的(?:代码|解法|写法|版本|博客))|我(?:以前|之前|上次|昨天)[^。！？\n]{0,6}写|(?<![给发比]|不是)我(?:重新|从头|一个人|独立)+(?:写|做(?:出来)?的(?!时候))|(?<!比我?)自己(?:(?:重新|从头|一个人|独立)*(?:写|想|做(?:出来)?的(?!时候))|的)/iu;
/** Chinese is written with and without spaces beside other letters. */
const HAN_SPACE = /(?<=\p{Script=Han}) +| +(?=\p{Script=Han})/gu;

/** The code in this message, when a clause of it says only that the code is from somewhere else; otherwise nothing. */
export function fromElsewhere(message) {
  const { blocks, prose } = splitMarkdown(String(message ?? '').replaceAll('’', "'"));
  if (!blocks.length || OWN.test(prose)) return [];
  const says = prose.replace(/[^\S\n]+/g, ' ').split(/(?<=[.!?。！？\n,，;；:：])/).some((part) => {
    // No clause that says only this is so long, and the patterns would take seconds on it.
    if (part.length > 300 || /[?？]\s*$|吗/.test(part)) return false;
    const clause = part.replace(/[\s，。；：！,.;:!]+$/u, '').trim().replace(/\s+/g, ' ').replace(HAN_SPACE, '');
    return ENGLISH.test(clause) || CHINESE.test(clause);
  });
  return says ? blocks.map((b) => b.code) : [];
}

const ANY_OWN = new RegExp(OWN.source, 'giu');
/** What makes the words after it a denial: "none of this is my own", 「不是我自己写的」; but not "not copied I wrote it myself", "that's not true I wrote this". */
const DENIED = /\b(?:none|nothing|zero|not (?:a|one) \w+) (?:of|in) |(?:\b(?:not|never|isnt|wasnt|didnt|dont)|n't)(?: (?!copied|copy|pasted|stolen|cheating|true|right|correct)\w+)? $|(?:不[全都]?是|并非|没有?(?:一行|一个字)?是?)我?$/iu;
const QUESTION = /[?？]\s*$|[吗呢][\s\p{P}]*$|为什么|为啥|哪|怎么|什么|^[\s\p{P}]*(?:(?:ok|okay|so|and|but|hey|well|then|now) )*(?:what|why|where|how|which|is|isn't|are|do|does|doesn't|did|didn't|can|could|would|will)\b/iu;
const claims = (message, counts) => proseOf(message).replace(/\s+/g, ' ').split(/(?<=[.!?。！？,，;；:：])/)
  .some((clause) => [...clause.matchAll(ANY_OWN)].some((m) => !DENIED.test(clause.slice(0, m.index)) && counts(clause, m[0])));
/** Do they call the code in this message their own? */
export const saysOwn = (message) => claims(message, () => true);
/** Do they say now that the code is theirs? "What is wrong with my code?" only names it. */
export const takesBack = (message) => claims(message, (clause, words) => !(QUESTION.test(clause) && /^(?:my|mine|我(?:自己)?的|自己的)/iu.test(words)));

const REQUEST = new Set('please submit run it this that now can could you just go ahead ok okay and again the code solution file for me to on leetcode test try hand in yes yeah yep lets im done finished thanks thx'.split(' '));
/** Do these words only ask to submit or run it? Then they say nothing about who wrote it. */
export const onlyAsks = (quote) => !/^(?:yes|yeah|yep|是的)$/.test(tokens(quote).join('')) // may answer a question
  && tokens(String(quote).replace(/是的|(?<!你)写[好完]了?/g, ' ')).every((t) => REQUEST.has(t) || /^[请帮我你您把这那个份代码文件里的提交运行跑一下吧了再试测现在可以吗嘛呢啊好先就直接]$/u.test(t));

/** What they wrote around their code. */
export function proseOf(message) {
  const { blocks, prose } = splitMarkdown(String(message ?? '').replaceAll('’', "'"));
  const code = new Set(blocks.filter((b) => !b.fenced).flatMap((b) => b.code.split('\n')));
  return prose.split('\n').filter((l) => !code.has(l)).join('\n');
}
