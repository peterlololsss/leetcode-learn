// Seeded PRNG for check generation. mulberry32 over a 32-bit state derived
// from (namespace, seed) with sha256, so the same pair always yields the same
// stream and different templates sharing a seed do not share a stream.
import { createHash } from 'node:crypto';

/**
 * Derive a 32-bit unsigned state from any parts.
 * @param {...(string|number)} parts
 * @returns {number}
 */
export function seedState(...parts) {
  const h = createHash('sha256').update(parts.map(String).join('\u0001')).digest();
  return h.readUInt32BE(0) >>> 0;
}

/**
 * Create a deterministic random source.
 * @param {string|number} seed
 * @param {string} [namespace] mixed into the state (the template id, usually)
 * @returns {{next: () => number, int: (lo: number, hi: number) => number,
 *   choice: <T>(arr: T[]) => T, shuffle: <T>(arr: T[]) => T[], chance: (p: number) => boolean,
 *   sample: <T>(arr: T[], k: number) => T[]}}
 */
export function createRng(seed, namespace = '') {
  let a = seedState(namespace, seed);
  /** mulberry32: float in [0, 1). */
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  /** Integer in [lo, hi], both inclusive. */
  const int = (lo, hi) => {
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || hi < lo) throw new RangeError(`bad range [${lo}, ${hi}]`);
    return lo + Math.floor(next() * (hi - lo + 1));
  };
  const choice = (arr) => {
    if (!arr.length) throw new RangeError('choice from empty array');
    return arr[int(0, arr.length - 1)];
  };
  /** Fisher-Yates on a copy. */
  const shuffle = (arr) => {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(0, i);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  const chance = (p) => next() < p;
  const sample = (arr, k) => shuffle(arr).slice(0, k);
  return { next, int, choice, shuffle, chance, sample };
}
