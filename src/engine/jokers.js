/**
 * Starter set of 20 distinct, mobile-readable Jokers covering
 * +Mult, +Chips, ×Mult, suit synergies, rank synergies, and economy.
 */

import { isFaceRank } from './cards.js';

export const MAX_JOKERS = 5;

export const JOKER_CATALOG = [
  {
    id: 'joker_classic',
    name: 'Classic Joker',
    badge: '+4M',
    icon: '🃏',
    rarity: 'common',
    cost: 2,
    description: '+4 Mult on every played hand.',
    onHandScore(ctx) {
      return { mult: 4 };
    },
  },
  {
    id: 'greedy_spade',
    name: 'Spade Shark',
    badge: '♠+3M',
    icon: '♠',
    rarity: 'common',
    cost: 4,
    description: 'Played Spades give +3 Mult when scored.',
    onCardScore(card) {
      return card.suit === 'spades' ? { mult: 3 } : null;
    },
  },
  {
    id: 'heartbreaker',
    name: 'Heartbreaker',
    badge: '♥+3M',
    icon: '♥',
    rarity: 'common',
    cost: 4,
    description: 'Played Hearts give +3 Mult when scored.',
    onCardScore(card) {
      return card.suit === 'hearts' ? { mult: 3 } : null;
    },
  },
  {
    id: 'diamond_rush',
    name: 'Diamond Rush',
    badge: '♦+3M',
    icon: '♦',
    rarity: 'common',
    cost: 4,
    description: 'Played Diamonds give +3 Mult when scored.',
    onCardScore(card) {
      return card.suit === 'diamonds' ? { mult: 3 } : null;
    },
  },
  {
    id: 'club_bouncer',
    name: 'Club Bouncer',
    badge: '♣+3M',
    icon: '♣',
    rarity: 'common',
    cost: 4,
    description: 'Played Clubs give +3 Mult when scored.',
    onCardScore(card) {
      return card.suit === 'clubs' ? { mult: 3 } : null;
    },
  },
  {
    id: 'jolly_pair',
    name: 'Jolly Pair',
    badge: '2x +8M',
    icon: '🎭',
    rarity: 'common',
    cost: 3,
    description: '+8 Mult if played hand contains a Pair.',
    onHandScore(ctx) {
      return ctx.contains.pair ? { mult: 8 } : null;
    },
  },
  {
    id: 'zany_trio',
    name: 'Zany Trio',
    badge: '3x +12M',
    icon: '🎪',
    rarity: 'common',
    cost: 4,
    description: '+12 Mult if played hand contains Three of a Kind.',
    onHandScore(ctx) {
      return ctx.contains.three_of_a_kind ? { mult: 12 } : null;
    },
  },
  {
    id: 'sly_straight',
    name: 'Runner',
    badge: 'STR +60C',
    icon: '⚡',
    rarity: 'common',
    cost: 4,
    description: '+60 Chips if played hand contains a Straight.',
    onHandScore(ctx) {
      return ctx.contains.straight ? { chips: 60 } : null;
    },
  },
  {
    id: 'droll_flush',
    name: 'Droll Flush',
    badge: 'FL +10M',
    icon: '🌊',
    rarity: 'common',
    cost: 4,
    description: '+10 Mult if played hand contains a Flush.',
    onHandScore(ctx) {
      return ctx.contains.flush ? { mult: 10 } : null;
    },
  },
  {
    id: 'half_joker',
    name: 'Half Joker',
    badge: '≤3 +20M',
    icon: '✂️',
    rarity: 'common',
    cost: 5,
    description: '+20 Mult if played hand has 3 or fewer cards.',
    onHandScore(ctx) {
      return ctx.playedCards.length <= 3 ? { mult: 20 } : null;
    },
  },
  {
    id: 'banner',
    name: 'Banner',
    badge: 'DSC +30C',
    icon: '🚩',
    rarity: 'common',
    cost: 5,
    description: '+30 Chips for each Discard remaining.',
    onHandScore(ctx) {
      return ctx.discardsLeft > 0 ? { chips: ctx.discardsLeft * 30 } : null;
    },
  },
  {
    id: 'mystic_summit',
    name: 'Mystic Peak',
    badge: '0D +15M',
    icon: '⛰️',
    rarity: 'common',
    cost: 5,
    description: '+15 Mult when you have 0 Discards remaining.',
    onHandScore(ctx) {
      return ctx.discardsLeft === 0 ? { mult: 15 } : null;
    },
  },
  {
    id: 'scary_face',
    name: 'Scary Face',
    badge: 'JQK +30C',
    icon: '👑',
    rarity: 'common',
    cost: 4,
    description: 'Played Face cards (J, Q, K) give +30 Chips when scored.',
    onCardScore(card) {
      return isFaceRank(card.rank) ? { chips: 30 } : null;
    },
  },
  {
    id: 'even_steven',
    name: 'Even Steven',
    badge: 'EVEN +4M',
    icon: '⚖️',
    rarity: 'common',
    cost: 4,
    description: 'Played even cards (2, 4, 6, 8, 10) give +4 Mult when scored.',
    onCardScore(card) {
      return card.rank <= 10 && card.rank % 2 === 0 ? { mult: 4 } : null;
    },
  },
  {
    id: 'odd_todd',
    name: 'Odd Todd',
    badge: 'ODD +31C',
    icon: '🎯',
    rarity: 'common',
    cost: 4,
    description: 'Played odd cards (A, 9, 7, 5, 3) give +31 Chips when scored.',
    onCardScore(card) {
      return card.rank === 14 || (card.rank <= 9 && card.rank % 2 === 1)
        ? { chips: 31 }
        : null;
    },
  },
  {
    id: 'fibonacci',
    name: 'Fibonacci',
    badge: 'FIB +8M',
    icon: '🌀',
    rarity: 'uncommon',
    cost: 7,
    description: 'Each played A, 2, 3, 5, or 8 gives +8 Mult when scored.',
    onCardScore(card) {
      const fibRanks = new Set([14, 2, 3, 5, 8]);
      return fibRanks.has(card.rank) ? { mult: 8 } : null;
    },
  },
  {
    id: 'golden_goose',
    name: 'Golden Goose',
    badge: '+$3/BL',
    icon: '🪙',
    rarity: 'uncommon',
    cost: 5,
    description: 'Earn +$3 bonus cash whenever you beat a Blind.',
    onBlindClear() {
      return { cash: 3 };
    },
  },
  {
    id: 'the_duo',
    name: 'The Duo',
    badge: '2x ×2M',
    icon: '💎',
    rarity: 'rare',
    cost: 7,
    description: '×2 Mult if played hand contains a Pair.',
    onHandScore(ctx) {
      return ctx.contains.pair ? { xMult: 2 } : null;
    },
  },
  {
    id: 'card_sharp',
    name: 'Card Sharp',
    badge: 'RPT ×2.5',
    icon: '🗡️',
    rarity: 'rare',
    cost: 6,
    description: '×2.5 Mult if this poker hand was already played this Blind.',
    onHandScore(ctx) {
      return ctx.playedHandTypesThisBlind.includes(ctx.handType)
        ? { xMult: 2.5 }
        : null;
    },
  },
  {
    id: 'cavendish',
    name: 'Cavendish',
    badge: '×3 Mult',
    icon: '🍌',
    rarity: 'rare',
    cost: 8,
    description: '×3 Mult on every played hand.',
    onHandScore() {
      return { xMult: 3 };
    },
  },
];

export function getJokerById(id) {
  return JOKER_CATALOG.find((j) => j.id === id) || null;
}

export function getJokerSellValue(joker) {
  return Math.max(1, Math.floor(joker.cost / 2));
}
