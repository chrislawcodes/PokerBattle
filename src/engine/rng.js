/**
 * Deterministic PRNG utilities for shared-seed gameplay.
 * Both players derive identical sub-streams from the same 6-character seed.
 */

const SEED_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Generates a random 6-character alphanumeric seed (excluding ambiguous O/0/I/1).
 * @returns {string}
 */
export function generateSeed() {
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += SEED_ALPHABET[Math.floor(Math.random() * SEED_ALPHABET.length)];
  }
  return out;
}

/**
 * Normalizes a user-provided seed to uppercase 6-char format.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeSeed(raw) {
  const cleaned = String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
  return cleaned.length > 0 ? cleaned.padEnd(6, 'X') : generateSeed();
}

/**
 * FNV-1a 32-bit string hash.
 * @param {string} str
 * @returns {number}
 */
export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * Mulberry32 deterministic pseudo-random generator.
 * @param {number} seedInt
 */
export function createRng(seedInt) {
  let state = seedInt >>> 0;

  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  return {
    /** Float in [0, 1) */
    next,
    /** Integer in [min, max] inclusive */
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    /** Pick one element from a non-empty array */
    pick(arr) {
      return arr[Math.floor(next() * arr.length)];
    },
    /** Return a shuffled shallow copy using Fisher-Yates */
    shuffle(arr) {
      const copy = arr.slice();
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        const tmp = copy[i];
        copy[i] = copy[j];
        copy[j] = tmp;
      }
      return copy;
    },
    /** Sample up to k unique items from array */
    sample(arr, k) {
      return this.shuffle(arr).slice(0, Math.min(k, arr.length));
    },
  };
}

/**
 * Creates a deterministic RNG for a named sub-stream of a shared game seed.
 * Using named streams ensures deck shuffles and shop rolls stay identical
 * between players even if they interact in different orders.
 * @param {string} seed
 * @param {string} namespace
 */
export function createStreamRng(seed, namespace) {
  return createRng(hashString(`${seed}::${namespace}`));
}
