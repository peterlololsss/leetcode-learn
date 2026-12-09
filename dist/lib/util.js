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
