// Small shared helpers. No I/O, no clock: callers pass time in.
import { createHash, randomUUID } from 'node:crypto';

export const VERSION = '0.1.0';
export const DAY_MS = 86_400_000;

/** @returns {string} a random UUIDv4 */
export const uuid = () => randomUUID();

/** @param {string|Buffer} data @returns {string} hex sha256 */
export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** Canonical JSON: object keys sorted recursively, so equal values hash equally. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

/** Deterministic unsigned 32-bit integer from any parts (seeds and tie-breaks). */
export function hashInt(...parts) {
  return parseInt(sha256(parts.map(String).join('\u0001')).slice(0, 8), 16) >>> 0;
}

/** Short opaque id, e.g. pid('pi') -> 'pi_3f9a1c2b7d'. Random, so it reveals nothing. */
export function pid(prefix) {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
}

/** Parse a JSON column; returns `fallback` on null or bad JSON. */
export function pj(text, fallback = null) {
  if (text === null || text === undefined) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Calendar day index of `ms` at a fixed UTC offset (minutes). Used for "on >= 2 different days". */
export function dayOf(ms, tzOffsetMin = 0) {
  return Math.floor((ms + tzOffsetMin * 60_000) / DAY_MS);
}

export const days = (ms) => ms / DAY_MS;

/** The time `n` days after `ms`, in whole milliseconds: intervals are fractions of a day, and the schema's INTEGER columns refuse a fraction. */
export const daysAfter = (ms, n) => Math.round(ms + n * DAY_MS);

/**
 * LeetCode's date of a submission in whole seconds, or null when it cannot be read: ISO text (without a zone it is UTC,
 * whatever this computer's zone is), or a number of seconds or milliseconds.
 */
export function submittedAtS(value, nowMs) {
  const text = String(value ?? '').trim();
  let ms = NaN;
  if (/^\d+(\.\d+)?$/.test(text)) ms = Number(text) > 1e11 ? Number(text) : Number(text) * 1000;
  else if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    const iso = text.replace(' ', 'T');
    ms = Date.parse(/T.*(Z|[+-]\d{2}:?\d{2})$/i.test(iso) || !iso.includes('T') ? iso : iso + 'Z');
  }
  // LeetCode opened in 2010. A clock may be off by up to a day; what lies further ahead is no date of a submission.
  if (!(ms >= Date.UTC(2010, 0, 1) && ms <= nowMs + DAY_MS)) return null;
  return Math.floor(Math.min(ms, nowMs) / 1000);
}

/** How long ago, for the learner: {en: 'about 2 years ago', zh: '大约 2 年前'}; null when the time is not known. */
export function agoText(ms, nowMs) {
  if (ms === null || ms === undefined) return null;
  const d = Math.floor((nowMs - ms) / DAY_MS);
  if (d < 1) return { en: 'within the last day', zh: '一天之内' };
  const [n, en, zh] = d < 14 ? [d, 'day', '天'] : d < 60 ? [Math.round(d / 7), 'week', '周'] : d < 730 ? [Math.round(d / 30.4), 'month', '个月'] : [Math.round(d / 365), 'year', '年'];
  return { en: `about ${n} ${en}${n === 1 ? '' : 's'} ago`, zh: `大约 ${n} ${zh}前` };
}

/** Stable sort by key function, ties broken by a deterministic hash of `tieKey`. */
export function sortBy(arr, keyFn, tieFn = () => 0) {
  return arr
    .map((x, i) => ({ x, i, k: keyFn(x), t: tieFn(x) }))
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.t - b.t || a.i - b.i))
    .map((o) => o.x);
}

/** Group array items by key. */
export function groupBy(arr, keyFn) {
  const m = new Map();
  for (const x of arr) {
    const k = keyFn(x);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  }
  return m;
}

/** A tool-shaped error that guards throw; the server turns it into {ok:false,...}. */
export class GuardError extends Error {
  constructor(code, reason, extra = {}) {
    super(reason);
    this.code = code;
    this.reason = reason;
    this.extra = extra;
  }
}
