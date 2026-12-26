/**
 * Ante 1–8 Blind progression, target scores, and base cash rewards.
 */

export const MAX_ANTE = 8;
export const BLINDS_PER_ANTE = 3;
export const TOTAL_BLINDS = MAX_ANTE * BLINDS_PER_ANTE; // 24 blinds total
export const SPEED_BONUS_CASH = 3;

// Calibrated base target curve per Ante (Small = 1x, Big = 1.5x, Boss = 2x)
// Tuned for the 20-Joker starter pool + live Curse pressure in a fast 2P race
export const ANTE_BASE_TARGETS = {
  1: 300,
  2: 600,
  3: 1150,
  4: 2000,
  5: 3300,
  6: 5000,
  7: 7800,
  8: 11500,
};

export const BLIND_SLOTS = [
  { index: 0, key: 'small', name: 'Small Blind', multiplier: 1.0, reward: 3 },
  { index: 1, key: 'big', name: 'Big Blind', multiplier: 1.5, reward: 4 },
  { index: 2, key: 'boss', name: 'Boss Blind', multiplier: 2.0, reward: 5 },
];

/**
 * Returns metadata for a given Ante (1..8) and Blind index (0..2).
 * @param {number} ante
 * @param {number} blindIndex
 */
export function getBlindInfo(ante, blindIndex) {
  const clampedAnte = Math.max(1, Math.min(MAX_ANTE, ante));
  const slot = BLIND_SLOTS[blindIndex] || BLIND_SLOTS[0];
  const base = ANTE_BASE_TARGETS[clampedAnte];
  const baseTarget = Math.round(base * slot.multiplier);

  return {
    ante: clampedAnte,
    blindIndex: slot.index,
    overallIndex: (clampedAnte - 1) * BLINDS_PER_ANTE + slot.index,
    key: slot.key,
    name: slot.index === 2 && clampedAnte === MAX_ANTE ? 'Final Boss' : slot.name,
    shortName: slot.key === 'small' ? 'Small' : slot.key === 'big' ? 'Big' : 'Boss',
    baseTarget,
    reward: slot.reward,
  };
}

/**
 * Applies Tax Collector curse (+25% per active Tax Collector) to a Blind target.
 * @param {number} baseTarget
 * @param {Array<object>} activeCurses
 * @returns {number}
 */
export function applyTargetCurses(baseTarget, activeCurses) {
  const taxCount = activeCurses.filter((c) => c.id === 'tax_collector').length;
  if (taxCount === 0) return baseTarget;
  return Math.round(baseTarget * (1 + 0.25 * taxCount));
}

/**
 * Advances (ante, blindIndex) by one Blind.
 * Returns { ante, blindIndex, enteredNewAnte, finishedRun }.
 */
export function getNextBlindPosition(ante, blindIndex) {
  if (blindIndex < BLINDS_PER_ANTE - 1) {
    return {
      ante,
      blindIndex: blindIndex + 1,
      enteredNewAnte: false,
      finishedRun: false,
    };
  }
  if (ante >= MAX_ANTE) {
    return {
      ante: MAX_ANTE,
      blindIndex: BLINDS_PER_ANTE - 1,
      enteredNewAnte: false,
      finishedRun: true,
    };
  }
  return {
    ante: ante + 1,
    blindIndex: 0,
    enteredNewAnte: true,
    finishedRun: false,
  };
}

/**
 * Catch-up Guardrail: returns true if receiver has fallen a full Ante behind sender.
 * A full Ante is 3 Blinds (e.g., Sender at Ante 2 Small while Receiver at Ante 1 Small,
 * or Sender at Ante 3 Big while Receiver at Ante 2 Big).
 * @param {number} senderOverallIndex
 * @param {number} receiverOverallIndex
 * @returns {boolean}
 */
export function isCatchupPaused(senderOverallIndex, receiverOverallIndex) {
  return senderOverallIndex - receiverOverallIndex >= BLINDS_PER_ANTE;
}
