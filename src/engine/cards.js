/**
 * Playing card definitions, enhancements, deck creation, and sorting helpers.
 */

export const SUITS = ['spades', 'hearts', 'clubs', 'diamonds'];

export const SUIT_META = {
  spades: { symbol: '♠', label: 'Spades', color: 'spade', order: 0 },
  hearts: { symbol: '♥', label: 'Hearts', color: 'heart', order: 1 },
  clubs: { symbol: '♣', label: 'Clubs', color: 'club', order: 2 },
  diamonds: { symbol: '♦', label: 'Diamonds', color: 'diamond', order: 3 },
};

// Numeric rank values (2..14 where 14 = Ace)
export const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

export const RANK_LABEL = {
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: '10',
  11: 'J',
  12: 'Q',
  13: 'K',
  14: 'A',
};

export const ENHANCEMENTS = {
  bonus: {
    id: 'bonus',
    name: 'Bonus',
    badge: '+30C',
    description: '+30 extra Chips when scored',
    bonusChips: 30,
    bonusMult: 0,
    xMult: 1,
    rankWeight: 1,
  },
  mult: {
    id: 'mult',
    name: 'Mult',
    badge: '+4M',
    description: '+4 Mult when scored',
    bonusChips: 0,
    bonusMult: 4,
    xMult: 1,
    rankWeight: 2,
  },
  foil: {
    id: 'foil',
    name: 'Foil',
    badge: '+50C',
    description: '+50 extra Chips when scored',
    bonusChips: 50,
    bonusMult: 0,
    xMult: 1,
    rankWeight: 3,
  },
  glass: {
    id: 'glass',
    name: 'Glass',
    badge: '×2M',
    description: '×2 Mult when scored',
    bonusChips: 0,
    bonusMult: 0,
    xMult: 2,
    rankWeight: 4,
  },
};

let nextCardUid = 1;

/**
 * Returns base chip value for a card rank.
 * @param {number} rank
 * @returns {number}
 */
export function getBaseChips(rank) {
  if (rank === 14) return 11;
  if (rank >= 11) return 10;
  return rank;
}

/**
 * Returns true if the card is a face card (J, Q, K).
 * @param {number} rank
 * @returns {boolean}
 */
export function isFaceRank(rank) {
  return rank >= 11 && rank <= 13;
}

/**
 * Creates a single playing card object.
 * @param {string} suit
 * @param {number} rank
 * @param {string|null} enhancement
 * @param {string|null} customId
 * @param {boolean} fromRival
 */
export function createCard(suit, rank, enhancement = null, customId = null, fromRival = false) {
  return {
    id: customId || `c_${nextCardUid++}`,
    suit,
    rank,
    enhancement,
    fromRival,
  };
}

/**
 * Creates a fresh standard 52-card deck with deterministic IDs.
 * @returns {Array<object>}
 */
export function createStandardDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push(createCard(suit, rank, null, `base_${suit}_${rank}`, false));
    }
  }
  return deck;
}

/**
 * Strips any upgrades from a card so it enters the opponent's deck as a normal playing card.
 * Keeps its exact suit and rank.
 * @param {object} card
 * @returns {object}
 */
export function stripCardForSend(card) {
  return {
    suit: card.suit,
    rank: card.rank,
  };
}

/**
 * Returns true if the card has any enhancement/upgrade.
 * @param {object} card
 * @returns {boolean}
 */
export function isUpgradedCard(card) {
  return Boolean(card.enhancement);
}

/**
 * Formats a short readable label for a card, e.g. "A♠" or "10♥".
 * @param {object} card
 * @returns {string}
 */
export function formatCardShort(card) {
  return `${RANK_LABEL[card.rank]}${SUIT_META[card.suit].symbol}`;
}

/**
 * Sorts a hand for player display: either 'rank' (high-to-low) or 'suit'.
 * @param {Array<object>} cards
 * @param {'rank'|'suit'} mode
 * @returns {Array<object>}
 */
export function sortHand(cards, mode = 'rank') {
  return cards.slice().sort((a, b) => {
    if (mode === 'suit') {
      const suitDiff = SUIT_META[a.suit].order - SUIT_META[b.suit].order;
      if (suitDiff !== 0) return suitDiff;
      return b.rank - a.rank;
    }
    if (b.rank !== a.rank) return b.rank - a.rank;
    return SUIT_META[a.suit].order - SUIT_META[b.suit].order;
  });
}

/**
 * Auto-sorts the 10-card Card Send popup:
 * Plain/un-upgraded cards on the LEFT (lowest rank first so weak cards are fastest to spot),
 * upgraded cards on the RIGHT (sorted by enhancement tier then rank).
 * @param {Array<object>} cards
 * @returns {Array<object>}
 */
export function sortCardsForSend(cards) {
  return cards.slice().sort((a, b) => {
    const aUp = isUpgradedCard(a) ? 1 : 0;
    const bUp = isUpgradedCard(b) ? 1 : 0;
    if (aUp !== bUp) return aUp - bUp;
    if (aUp === 1) {
      const wDiff =
        (ENHANCEMENTS[a.enhancement]?.rankWeight || 0) -
        (ENHANCEMENTS[b.enhancement]?.rankWeight || 0);
      if (wDiff !== 0) return wDiff;
    }
    if (a.rank !== b.rank) return a.rank - b.rank;
    return SUIT_META[a.suit].order - SUIT_META[b.suit].order;
  });
}
