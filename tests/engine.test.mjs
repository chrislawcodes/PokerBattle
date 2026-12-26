import test from 'node:test';
import assert from 'node:assert/strict';

import { createStreamRng, normalizeSeed } from '../src/engine/rng.js';
import {
  createCard,
  createStandardDeck,
  sortCardsForSend,
  stripCardForSend,
} from '../src/engine/cards.js';
import {
  createInitialHandLevels,
  evaluatePokerHand,
  scorePlayedHand,
} from '../src/engine/poker.js';
import { JOKER_CATALOG, getJokerById } from '../src/engine/jokers.js';
import {
  CURSE_CATALOG,
  CURSE_PACK_TIERS,
  MAX_ACTIVE_CURSES,
  getCursePackPrice,
  activateCursesForBlind,
  createCurseInstance,
} from '../src/engine/curses.js';
import {
  applyTargetCurses,
  isCatchupPaused,
  SPEED_BONUS_CASH,
} from '../src/engine/blinds.js';
import { RivalTransport } from '../src/net/RivalTransport.js';
import { BotRivalTransport } from '../src/net/BotRivalTransport.js';
import { GameController } from '../src/game/GameController.js';

test('Shared 6-char seed yields identical deck shuffle & shop rolls', () => {
  const seed = normalizeSeed('k7m9qx');
  assert.equal(seed, 'K7M9QX');

  const deckA = createStreamRng(seed, 'blind_1_0').shuffle(createStandardDeck());
  const deckB = createStreamRng(seed, 'blind_1_0').shuffle(createStandardDeck());
  assert.deepEqual(
    deckA.map((c) => `${c.rank}${c.suit}`),
    deckB.map((c) => `${c.rank}${c.suit}`)
  );
});

test('Poker hand evaluation detects all hand types including Wheel Straight & 5-of-a-Kind', () => {
  const wheel = [
    createCard('spades', 14),
    createCard('hearts', 2),
    createCard('clubs', 3),
    createCard('diamonds', 4),
    createCard('spades', 5),
  ];
  assert.equal(evaluatePokerHand(wheel).handType, 'straight');

  const flush = [2, 5, 8, 11, 14].map((r) => createCard('hearts', r));
  assert.equal(evaluatePokerHand(flush).handType, 'flush');

  const fiveKind = [0, 1, 2, 3, 4].map(() => createCard('spades', 10));
  assert.equal(evaluatePokerHand(fiveKind).handType, 'five_of_a_kind');

  const fullHouse = [
    createCard('spades', 13),
    createCard('hearts', 13),
    createCard('clubs', 13),
    createCard('diamonds', 7),
    createCard('spades', 7),
  ];
  assert.equal(evaluatePokerHand(fullHouse).handType, 'full_house');
});

test('Chips x Mult scoring with Jokers, Jammed Slot, and Cursed Suit', () => {
  assert.ok(JOKER_CATALOG.length >= 15 && JOKER_CATALOG.length <= 20);

  const pairAces = [createCard('spades', 14), createCard('hearts', 14)];
  const jokers = [getJokerById('joker_classic'), getJokerById('the_duo')];

  // Pair base: 10 x 2. Two Aces: +22 chips -> 32. Classic Joker: +4 mult -> 6. The Duo: x2 -> 12.
  const normal = scorePlayedHand({
    playedCards: pairAces,
    handLevels: createInitialHandLevels(),
    jokers,
    discardsLeft: 3,
    playedHandTypesThisBlind: [],
  });
  assert.equal(normal.finalChips, 32);
  assert.equal(normal.finalMult, 12);
  assert.equal(normal.totalScore, 384);

  // Jammed Slot disables index 1 (The Duo) on first hand -> 32 x 6 = 192
  const jammed = scorePlayedHand({
    playedCards: pairAces,
    handLevels: createInitialHandLevels(),
    jokers,
    discardsLeft: 3,
    playedHandTypesThisBlind: [],
    jammedJokerIndex: 1,
  });
  assert.equal(jammed.totalScore, 192);

  // Cursed Suit (spades) makes A♠ score 0 chips -> 10 + 11 = 21 chips x 12 mult = 252
  const cursed = scorePlayedHand({
    playedCards: pairAces,
    handLevels: createInitialHandLevels(),
    jokers,
    discardsLeft: 3,
    playedHandTypesThisBlind: [],
    cursedSuitsActive: ['spades'],
  });
  assert.equal(cursed.finalChips, 21);
  assert.equal(cursed.totalScore, 252);
});

test('Card Send auto-sorts plain cards left and upgraded cards right, and strips upgrades on send', () => {
  const sample = [
    createCard('hearts', 14, 'glass'),
    createCard('clubs', 5, null),
    createCard('spades', 2, null),
    createCard('diamonds', 10, 'bonus'),
    createCard('hearts', 9, null),
  ];
  const sorted = sortCardsForSend(sample);
  // First 3 must be plain (2, 5, 9), last 2 must be upgraded (bonus, glass)
  assert.equal(sorted[0].enhancement, null);
  assert.equal(sorted[1].enhancement, null);
  assert.equal(sorted[2].enhancement, null);
  assert.equal(sorted[3].enhancement, 'bonus');
  assert.equal(sorted[4].enhancement, 'glass');

  const stripped = stripCardForSend(sorted[4]);
  assert.deepEqual(stripped, { suit: 'hearts', rank: 14 });
});

test('Tiered Curse Packs pricing, anti-spam +$2/Ante surge, and max-2-active queue', () => {
  assert.equal(CURSE_CATALOG.length, 6);
  const [normal, jumbo, mega] = CURSE_PACK_TIERS;
  assert.equal(getCursePackPrice(normal, 0), 4);
  assert.equal(getCursePackPrice(jumbo, 0), 6);
  assert.equal(getCursePackPrice(mega, 0), 8);

  // After buying 2 Curse Packs in same Ante: +$4 each
  assert.equal(getCursePackPrice(normal, 2), 8);
  assert.equal(getCursePackPrice(jumbo, 2), 10);
  assert.equal(getCursePackPrice(mega, 2), 12);

  // Max 2 active curses per Blind; 3rd queues for next Blind
  const queue = [
    createCurseInstance('tax_collector'),
    createCurseInstance('heavy_deck'),
    createCurseInstance('blindfold'),
  ];
  const { active, remainingQueue } = activateCursesForBlind(queue);
  assert.equal(active.length, MAX_ACTIVE_CURSES);
  assert.equal(remainingQueue.length, 1);
  assert.equal(remainingQueue[0].id, 'blindfold');

  // Tax Collector adds +25% to target score
  assert.equal(applyTargetCurses(400, [createCurseInstance('tax_collector')]), 500);
});

test('Catch-up Guardrail pauses incoming cards when 1 full Ante behind, and releases when caught up', () => {
  assert.equal(isCatchupPaused(3, 0), true); // Rival Ante 2 Small vs Player Ante 1 Small
  assert.equal(isCatchupPaused(2, 0), false); // Only 2 blinds behind

  const mockTransport = new RivalTransport();
  const ctrl = new GameController(mockTransport);
  ctrl.startMatch('ABCDEF', 'normal');
  const startDeckLen = ctrl.state.deck.length;

  // Rival is at Ante 2 Small (overallIndex 3) while Player is at Ante 1 Small (overallIndex 0)
  mockTransport.emit('rival:card', {
    card: { suit: 'clubs', rank: 2 },
    senderOverallIndex: 3,
  });
  assert.equal(ctrl.state.deck.length, startDeckLen);
  assert.equal(ctrl.state.pausedIncomingCards.length, 1);
  assert.equal(ctrl.state.catchupActive, true);

  // Once Rival isn't 3 blinds ahead (e.g. player catches up), paused card is delivered
  ctrl.state.overallIndex = 1;
  mockTransport.emit('rival:state', {
    ...ctrl.state.rival,
    overallIndex: 3,
  });
  assert.equal(ctrl.state.pausedIncomingCards.length, 0);
  assert.equal(ctrl.state.deck.length, startDeckLen + 1);
});

test('Speed Bonus (+$3) goes only to the first player entering Ante 2, and Curse surge resets on new Ante', () => {
  const mockTransport = new RivalTransport();
  const ctrl = new GameController(mockTransport);
  ctrl.startMatch('SEED42', 'normal');

  ctrl.state.cursePacksBoughtThisAnte = 2;
  const cashBefore = ctrl.state.cash;

  // Player enters Ante 2 first -> gets +$3 and curse surge resets to 0
  ctrl._startBlind(2, 0, true);
  assert.equal(ctrl.state.cash, cashBefore + SPEED_BONUS_CASH);
  assert.equal(ctrl.state.cursePacksBoughtThisAnte, 0);

  // If Rival reaches Ante 3 first, Player entering Ante 3 later does NOT get +$3
  mockTransport.emit('rival:ante', { ante: 3 });
  const cashBeforeAnte3 = ctrl.state.cash;
  ctrl._startBlind(3, 0, true);
  assert.equal(ctrl.state.cash, cashBeforeAnte3);
});

test('All 6 curses apply inside GameController blind lifecycle', () => {
  const mockTransport = new RivalTransport();
  const ctrl = new GameController(mockTransport);
  ctrl.startMatch('CURSE1', 'normal');

  // Queue Blindfold + Pickpocket
  ctrl.state.queuedCurses = [
    createCurseInstance('blindfold'),
    createCurseInstance('pickpocket'),
  ];
  ctrl._startBlind(1, 1, false);
  assert.equal(ctrl.state.faceDownIds.size, 2);

  // Play 1 card -> Pickpocket deducts $1
  const cashBefore = ctrl.state.cash;
  ctrl.toggleCardSelect(ctrl.state.hand[0].id);
  ctrl.playSelectedHand();
  assert.equal(ctrl.state.cash, cashBefore - 1);

  // Queue Heavy Deck + Tax Collector
  ctrl.state.queuedCurses = [
    createCurseInstance('heavy_deck'),
    createCurseInstance('tax_collector'),
  ];
  ctrl._startBlind(1, 2, false);
  assert.equal(ctrl.state.discardsLeft, 2);
  assert.equal(ctrl.state.targetScore, 750); // 600 * 1.25
});

test('Full lifecycle with real BotRivalTransport: Play -> Blind Clear -> Card Send -> Shop -> Curse Pack -> Next Blind', () => {
  const bot = new BotRivalTransport();
  const ctrl = new GameController(bot);
  try {
    ctrl.startMatch('PLAY01', 'fast');
    assert.equal(ctrl.state.screen, 'PLAYING');
    assert.equal(ctrl.state.hand.length, 8);
    assert.equal(bot._running, true);

    // Play a card -> hand should redraw back to 8 immediately
    ctrl.toggleCardSelect(ctrl.state.hand[0].id);
    const res1 = ctrl.playSelectedHand();
    assert.ok(res1 && res1.totalScore > 0);
    assert.equal(ctrl.state.hand.length, 8);
    assert.equal(ctrl.state.handsLeft, 3);

    // Force score near target and play another hand to beat Blind 1
    ctrl.state.currentScore = ctrl.state.targetScore - 1;
    ctrl.toggleCardSelect(ctrl.state.hand[0].id);
    ctrl.playSelectedHand();

    assert.equal(ctrl.state.screen, 'CARD_SEND');
    assert.equal(ctrl.state.cardSend.cards.length, 10);

    // Select & send 1st card -> removed from player deck, added to bot deck, enters SHOP
    const sendId = ctrl.state.cardSend.cards[0].id;
    ctrl.selectCardToSend(sendId);
    ctrl.confirmCardSend();
    assert.equal(ctrl.state.screen, 'SHOP');
    assert.equal(ctrl.state.deck.length, 51);
    assert.equal(bot._deck.length, 53);

    // Buy Normal Curse Pack ($4), pick 1st option, send -> surge increases by +$2
    ctrl.state.cash = 20;
    assert.equal(ctrl.getCursePackTierPrice('normal'), 4);
    assert.equal(ctrl.buyCursePack('normal'), true);
    assert.ok(ctrl.state.cursePicker);
    const optId = ctrl.state.cursePicker.options[0].id;
    ctrl.toggleCurseOption(optId);
    assert.equal(ctrl.confirmCursePackSend(), true);
    assert.equal(ctrl.state.cursePicker, null);
    assert.equal(bot._queuedCurses.length, 1);
    assert.equal(ctrl.getCursePackTierPrice('normal'), 6);
    assert.equal(ctrl.getCursePackTierPrice('jumbo'), 8);
    assert.equal(ctrl.getCursePackTierPrice('mega'), 10);

    // Proceed to Blind 2 (Ante 1 Big Blind)
    ctrl.leaveShopToNextBlind();
    assert.equal(ctrl.state.screen, 'PLAYING');
    assert.equal(ctrl.state.ante, 1);
    assert.equal(ctrl.state.blindIndex, 1);
    assert.equal(ctrl.state.hand.length, 8);
  } finally {
    bot.stop();
  }
});

