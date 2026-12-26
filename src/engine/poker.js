/**
 * Poker hand evaluation, Planet hand levels, and Chips × Mult scoring engine.
 */

import { ENHANCEMENTS, getBaseChips } from './cards.js';

export const HAND_TYPES = {
  five_of_a_kind: {
    id: 'five_of_a_kind',
    name: 'Five of a Kind',
    shortName: '5 of a Kind',
    baseChips: 120,
    baseMult: 12,
    levelChips: 35,
    levelMult: 3,
    planetName: 'Planet X',
  },
  straight_flush: {
    id: 'straight_flush',
    name: 'Straight Flush',
    shortName: 'Str. Flush',
    baseChips: 100,
    baseMult: 8,
    levelChips: 40,
    levelMult: 4,
    planetName: 'Neptune',
  },
  four_of_a_kind: {
    id: 'four_of_a_kind',
    name: 'Four of a Kind',
    shortName: '4 of a Kind',
    baseChips: 60,
    baseMult: 7,
    levelChips: 30,
    levelMult: 3,
    planetName: 'Mars',
  },
  full_house: {
    id: 'full_house',
    name: 'Full House',
    shortName: 'Full House',
    baseChips: 40,
    baseMult: 4,
    levelChips: 25,
    levelMult: 2,
    planetName: 'Earth',
  },
  flush: {
    id: 'flush',
    name: 'Flush',
    shortName: 'Flush',
    baseChips: 35,
    baseMult: 4,
    levelChips: 15,
    levelMult: 2,
    planetName: 'Jupiter',
  },
  straight: {
    id: 'straight',
    name: 'Straight',
    shortName: 'Straight',
    baseChips: 30,
    baseMult: 4,
    levelChips: 30,
    levelMult: 3,
    planetName: 'Saturn',
  },
  three_of_a_kind: {
    id: 'three_of_a_kind',
    name: 'Three of a Kind',
    shortName: '3 of a Kind',
    baseChips: 30,
    baseMult: 3,
    levelChips: 20,
    levelMult: 2,
    planetName: 'Venus',
  },
  two_pair: {
    id: 'two_pair',
    name: 'Two Pair',
    shortName: 'Two Pair',
    baseChips: 20,
    baseMult: 2,
    levelChips: 20,
    levelMult: 1,
    planetName: 'Uranus',
  },
  pair: {
    id: 'pair',
    name: 'Pair',
    shortName: 'Pair',
    baseChips: 10,
    baseMult: 2,
    levelChips: 15,
    levelMult: 1,
    planetName: 'Mercury',
  },
  high_card: {
    id: 'high_card',
    name: 'High Card',
    shortName: 'High Card',
    baseChips: 5,
    baseMult: 1,
    levelChips: 10,
    levelMult: 1,
    planetName: 'Pluto',
  },
};

export const PLANET_SHOP_HANDS = [
  'pair',
  'two_pair',
  'three_of_a_kind',
  'straight',
  'flush',
  'full_house',
  'four_of_a_kind',
  'high_card',
];

export function createInitialHandLevels() {
  const levels = {};
  for (const key of Object.keys(HAND_TYPES)) {
    levels[key] = 1;
  }
  return levels;
}

export function getHandStats(handType, levels) {
  const def = HAND_TYPES[handType] || HAND_TYPES.high_card;
  const level = Math.max(1, levels?.[handType] || 1);
  return {
    id: def.id,
    name: def.name,
    shortName: def.shortName,
    level,
    chips: def.baseChips + (level - 1) * def.levelChips,
    mult: def.baseMult + (level - 1) * def.levelMult,
  };
}

/**
 * Evaluates 1 to 5 played cards and identifies the best poker hand,
 * the exact subset of cards that score, and which sub-hands are contained
 * (for Jokers like Jolly Pair, The Duo, etc.).
 * @param {Array<object>} cards
 */
export function evaluatePokerHand(cards) {
  if (!cards || cards.length === 0) {
    return null;
  }

  const byRank = new Map();
  for (const card of cards) {
    if (!byRank.has(card.rank)) byRank.set(card.rank, []);
    byRank.get(card.rank).push(card);
  }

  // Sort rank groups by group size desc, then rank desc
  const groups = Array.from(byRank.entries()).sort((a, b) => {
    if (b[1].length !== a[1].length) return b[1].length - a[1].length;
    return b[0] - a[0];
  });

  const isFlush =
    cards.length === 5 && cards.every((c) => c.suit === cards[0].suit);

  let isStraight = false;
  if (cards.length === 5 && groups.length === 5) {
    const sortedRanks = cards.map((c) => c.rank).sort((a, b) => a - b);
    const standardStraight = sortedRanks[4] - sortedRanks[0] === 4;
    const wheelStraight =
      sortedRanks[0] === 2 &&
      sortedRanks[1] === 3 &&
      sortedRanks[2] === 4 &&
      sortedRanks[3] === 5 &&
      sortedRanks[4] === 14;
    isStraight = standardStraight || wheelStraight;
  }

  const counts = groups.map((g) => g[1].length);
  const maxCount = counts[0] || 0;
  const secondCount = counts[1] || 0;

  let handType = 'high_card';
  let scoringCards = [];

  if (maxCount === 5) {
    handType = 'five_of_a_kind';
    scoringCards = groups[0][1];
  } else if (isFlush && isStraight) {
    handType = 'straight_flush';
    scoringCards = cards.slice();
  } else if (maxCount === 4) {
    handType = 'four_of_a_kind';
    scoringCards = groups[0][1];
  } else if (maxCount === 3 && secondCount === 2) {
    handType = 'full_house';
    scoringCards = [...groups[0][1], ...groups[1][1]];
  } else if (isFlush) {
    handType = 'flush';
    scoringCards = cards.slice();
  } else if (isStraight) {
    handType = 'straight';
    scoringCards = cards.slice();
  } else if (maxCount === 3) {
    handType = 'three_of_a_kind';
    scoringCards = groups[0][1];
  } else if (maxCount === 2 && secondCount === 2) {
    handType = 'two_pair';
    scoringCards = [...groups[0][1], ...groups[1][1]];
  } else if (maxCount === 2) {
    handType = 'pair';
    scoringCards = groups[0][1];
  } else {
    handType = 'high_card';
    // Highest rank card scores
    const highest = cards.reduce((best, c) => (c.rank > best.rank ? c : best), cards[0]);
    scoringCards = [highest];
  }

  // Keep scoring cards ordered left-to-right matching the played array
  const scoringIds = new Set(scoringCards.map((c) => c.id));
  const orderedScoring = cards.filter((c) => scoringIds.has(c.id));

  const contains = {
    pair: maxCount >= 2,
    two_pair: maxCount >= 2 && secondCount >= 2,
    three_of_a_kind: maxCount >= 3,
    four_of_a_kind: maxCount >= 4,
    straight: isStraight,
    flush: isFlush,
  };

  return {
    handType,
    scoringCards: orderedScoring,
    scoringIds,
    contains,
  };
}

/**
 * Computes full Chips × Mult score for a played hand, applying:
 * - Hand level base Chips & Mult
 * - Scoring cards (base chips + card enhancements)
 * - Cursed Suit (if on first hand of Blind, matching suit cards score 0 and skip card effects)
 * - Active Jokers (excluding any Joker currently jammed by Jammed Slot curse on first hand)
 *
 * Returns a detailed step-by-step breakdown for crisp UI animations.
 */
export function scorePlayedHand({
  playedCards,
  handLevels,
  jokers,
  discardsLeft,
  playedHandTypesThisBlind,
  jammedJokerIndex = -1,
  cursedSuitsActive = [],
}) {
  const evaluation = evaluatePokerHand(playedCards);
  if (!evaluation) return null;

  const base = getHandStats(evaluation.handType, handLevels);
  let chips = base.chips;
  let mult = base.mult;
  const events = [];

  const cursedSuitSet = new Set(cursedSuitsActive);

  // 1. Score each scoring card left-to-right
  for (const card of evaluation.scoringCards) {
    if (cursedSuitSet.has(card.suit)) {
      events.push({
        type: 'card_cursed',
        cardId: card.id,
        label: 'CURSED 0',
      });
      continue;
    }

    const baseChips = getBaseChips(card.rank);
    chips += baseChips;
    events.push({
      type: 'card_chips',
      cardId: card.id,
      deltaChips: baseChips,
      label: `+${baseChips}`,
    });

    if (card.enhancement && ENHANCEMENTS[card.enhancement]) {
      const enh = ENHANCEMENTS[card.enhancement];
      if (enh.bonusChips) {
        chips += enh.bonusChips;
        events.push({
          type: 'card_enhance',
          cardId: card.id,
          deltaChips: enh.bonusChips,
          label: `+${enh.bonusChips}C`,
        });
      }
      if (enh.bonusMult) {
        mult += enh.bonusMult;
        events.push({
          type: 'card_enhance',
          cardId: card.id,
          deltaMult: enh.bonusMult,
          label: `+${enh.bonusMult}M`,
        });
      }
      if (enh.xMult && enh.xMult !== 1) {
        mult = Number((mult * enh.xMult).toFixed(2));
        events.push({
          type: 'card_enhance',
          cardId: card.id,
          xMult: enh.xMult,
          label: `×${enh.xMult}`,
        });
      }
    }

    // Per-card Joker triggers
    for (let i = 0; i < jokers.length; i++) {
      if (i === jammedJokerIndex) continue;
      const joker = jokers[i];
      if (typeof joker.onCardScore === 'function') {
        const res = joker.onCardScore(card);
        if (res) {
          if (res.chips) chips += res.chips;
          if (res.mult) mult += res.mult;
          if (res.xMult) mult = Number((mult * res.xMult).toFixed(2));
          events.push({
            type: 'joker_trigger',
            jokerIndex: i,
            jokerId: joker.id,
            cardId: card.id,
            deltaChips: res.chips || 0,
            deltaMult: res.mult || 0,
            xMult: res.xMult || 1,
            label: res.xMult
              ? `×${res.xMult}`
              : res.mult
                ? `+${res.mult}M`
                : `+${res.chips}C`,
          });
        }
      }
    }
  }

  // 2. End-of-hand Joker triggers left-to-right
  const ctx = {
    handType: evaluation.handType,
    contains: evaluation.contains,
    playedCards,
    scoringCards: evaluation.scoringCards,
    discardsLeft,
    playedHandTypesThisBlind,
  };

  for (let i = 0; i < jokers.length; i++) {
    if (i === jammedJokerIndex) continue;
    const joker = jokers[i];
    if (typeof joker.onHandScore === 'function') {
      const res = joker.onHandScore(ctx);
      if (res) {
        if (res.chips) chips += res.chips;
        if (res.mult) mult += res.mult;
        if (res.xMult) mult = Number((mult * res.xMult).toFixed(2));
        events.push({
          type: 'joker_trigger',
          jokerIndex: i,
          jokerId: joker.id,
          deltaChips: res.chips || 0,
          deltaMult: res.mult || 0,
          xMult: res.xMult || 1,
          label: res.xMult
            ? `×${res.xMult}`
            : res.mult
              ? `+${res.mult}M`
              : `+${res.chips}C`,
        });
      }
    }
  }

  const finalChips = Math.round(chips);
  const finalMult = Math.round(mult * 10) / 10;
  const totalScore = Math.round(finalChips * finalMult);

  return {
    handType: evaluation.handType,
    handName: base.name,
    shortName: base.shortName,
    level: base.level,
    baseChips: base.chips,
    baseMult: base.mult,
    scoringIds: evaluation.scoringIds,
    finalChips,
    finalMult,
    totalScore,
    events,
  };
}
