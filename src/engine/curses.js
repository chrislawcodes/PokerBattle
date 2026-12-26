/**
 * Curses, Tiered Curse Packs, anti-spam pricing, and active-slot queueing rules.
 */

import { SUIT_META } from './cards.js';

export const MAX_ACTIVE_CURSES = 2;

export const CURSE_PACK_TIERS = [
  {
    id: 'normal',
    name: 'Normal Curse',
    shortName: 'Normal',
    baseCost: 4,
    optionsCount: 3,
    pickCount: 1,
    tagline: 'Pick 1 of 3',
  },
  {
    id: 'jumbo',
    name: 'Jumbo Curse',
    shortName: 'Jumbo',
    baseCost: 6,
    optionsCount: 5,
    pickCount: 1,
    tagline: 'Pick 1 of 5',
  },
  {
    id: 'mega',
    name: 'Mega Curse',
    shortName: 'Mega',
    baseCost: 8,
    optionsCount: 5,
    pickCount: 2,
    tagline: 'Pick 2 of 5',
  },
];

export const CURSE_CATALOG = [
  {
    id: 'blindfold',
    name: 'Blindfold',
    icon: '🙈',
    shortDesc: '2 cards dealt face-down',
    description: '2 cards per hand are dealt face-down for this Blind.',
    needsSuit: false,
  },
  {
    id: 'pickpocket',
    name: 'Pickpocket',
    icon: '💸',
    shortDesc: '-$1 per hand played',
    description: 'Lose $1 every time you play a hand this Blind.',
    needsSuit: false,
  },
  {
    id: 'heavy_deck',
    name: 'Heavy Deck',
    icon: '⚓',
    shortDesc: '-1 Discard this Blind',
    description: 'Start this Blind with 1 fewer Discard.',
    needsSuit: false,
  },
  {
    id: 'jammed_slot',
    name: 'Jammed Slot',
    icon: '🔒',
    shortDesc: '1 Joker jammed (1st hand)',
    description: '1 random Joker is disabled for your first hand of this Blind.',
    needsSuit: false,
  },
  {
    id: 'tax_collector',
    name: 'Tax Collector',
    icon: '⚖️',
    shortDesc: '+25% target score',
    description: 'Blind target score is increased by +25%.',
    needsSuit: false,
  },
  {
    id: 'cursed_suit',
    name: 'Cursed Suit',
    icon: '☠️',
    shortDesc: 'Suit scores 0 (1st hand)',
    description: 'Chosen suit scores 0 on your first hand of this Blind.',
    needsSuit: true,
  },
];

export function getCurseDef(id) {
  return CURSE_CATALOG.find((c) => c.id === id) || null;
}

/**
 * Anti-spam rule: each Curse Pack bought in the same Ante raises price by +$2.
 * Resets to base price when entering a new Ante.
 * @param {object} tier
 * @param {number} boughtThisAnte
 * @returns {number}
 */
export function getCursePackPrice(tier, boughtThisAnte) {
  return tier.baseCost + Math.max(0, boughtThisAnte) * 2;
}

/**
 * Creates a concrete curse instance to enqueue on a player.
 * @param {string} curseId
 * @param {string|null} suit - required when curseId === 'cursed_suit'
 */
export function createCurseInstance(curseId, suit = null) {
  const def = getCurseDef(curseId);
  return {
    uid: `curse_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    id: curseId,
    name: def ? def.name : curseId,
    icon: def ? def.icon : '☠️',
    suit: curseId === 'cursed_suit' ? suit || 'spades' : null,
  };
}

/**
 * Human-readable label for a curse instance (includes suit for Cursed Suit).
 * @param {object} curse
 * @returns {string}
 */
export function formatCurseLabel(curse) {
  if (curse.id === 'cursed_suit' && curse.suit && SUIT_META[curse.suit]) {
    return `Cursed ${SUIT_META[curse.suit].symbol}`;
  }
  return curse.name;
}

/**
 * Human-readable full description for an active/queued curse instance.
 * @param {object} curse
 * @returns {string}
 */
export function formatCurseDetail(curse) {
  if (curse.id === 'cursed_suit' && curse.suit && SUIT_META[curse.suit]) {
    const m = SUIT_META[curse.suit];
    return `${m.label} (${m.symbol}) cards score 0 on your first hand of this Blind.`;
  }
  return getCurseDef(curse.id)?.description || '';
}

/**
 * Draws options for a Curse Pack using a deterministic RNG.
 * Avoids duplicate curse IDs inside the same pack.
 * @param {object} tier
 * @param {object} rng
 * @returns {Array<object>}
 */
export function rollCursePackOptions(tier, rng) {
  return rng.sample(CURSE_CATALOG, tier.optionsCount);
}

/**
 * Pulls up to MAX_ACTIVE_CURSES from the FIFO queue when starting a new Blind.
 * Overflow curses remain queued for subsequent Blinds.
 * @param {Array<object>} queue
 * @returns {{ active: Array<object>, remainingQueue: Array<object> }}
 */
export function activateCursesForBlind(queue) {
  const active = queue.slice(0, MAX_ACTIVE_CURSES);
  const remainingQueue = queue.slice(MAX_ACTIVE_CURSES);
  return { active, remainingQueue };
}
