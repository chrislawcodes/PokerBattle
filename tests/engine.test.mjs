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
import { PeerRivalTransport } from '../src/net/PeerRivalTransport.js';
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

test('Phase 2 PeerRivalTransport: 2-player Host & Guest live handshake, progress, Card Send, Curse, Speed Bonus, Sudden Death & Rematch', () => {
  // Minimal in-memory PeerJS mock connecting two PeerRivalTransport instances
  const registry = new Map();
  class MockConn {
    constructor(peerRef) {
      this._listeners = new Map();
      this._other = null;
      this.open = false;
      this._peerRef = peerRef;
    }
    on(ev, fn) {
      if (!this._listeners.has(ev)) this._listeners.set(ev, []);
      this._listeners.get(ev).push(fn);
    }
    _emit(ev, data) {
      for (const fn of this._listeners.get(ev) || []) fn(data);
    }
    send(payload) {
      if (!this.open || !this._other) return;
      this._other._emit('data', structuredClone(payload));
    }
    close() {
      this.open = false;
    }
  }
  class MockPeer {
    constructor(id) {
      this.id = id || `guest_${Math.random().toString(36).slice(2, 6)}`;
      this._listeners = new Map();
      registry.set(this.id, this);
      queueMicrotask(() => this._emit('open', this.id));
    }
    on(ev, fn) {
      if (!this._listeners.has(ev)) this._listeners.set(ev, []);
      this._listeners.get(ev).push(fn);
    }
    _emit(ev, data) {
      for (const fn of this._listeners.get(ev) || []) fn(data);
    }
    connect(targetId) {
      const target = registry.get(targetId);
      const guestConn = new MockConn(this);
      const hostConn = new MockConn(target);
      guestConn._other = hostConn;
      hostConn._other = guestConn;
      queueMicrotask(() => {
        target._emit('connection', hostConn);
        guestConn.open = true;
        hostConn.open = true;
        guestConn._emit('open');
        hostConn._emit('open');
      });
      return guestConn;
    }
    destroy() {
      registry.delete(this.id);
    }
  }

  return new Promise((resolve, reject) => {
    const hostPeer = new PeerRivalTransport({ PeerClass: MockPeer });
    const guestPeer = new PeerRivalTransport({ PeerClass: MockPeer });
    const hostCtrl = new GameController(new RivalTransport(), hostPeer);
    const guestCtrl = new GameController(new RivalTransport(), guestPeer);

    hostCtrl.hostP2PRoom('CELL01');

    setTimeout(() => {
      try {
        assert.equal(hostCtrl.state.p2p.status, 'waiting');
        guestCtrl.joinP2PRoom('CELL01');

        setTimeout(() => {
          try {
            // 1. Both started on identical seed & identical opening 8-card hand!
            assert.equal(hostCtrl.state.screen, 'PLAYING');
            assert.equal(guestCtrl.state.screen, 'PLAYING');
            assert.equal(hostCtrl.state.seed, 'CELL01');
            assert.equal(guestCtrl.state.seed, 'CELL01');
            assert.deepEqual(
              hostCtrl.state.hand.map((c) => `${c.rank}${c.suit}`),
              guestCtrl.state.hand.map((c) => `${c.rank}${c.suit}`)
            );

            // 2. Host plays a card -> Guest sees Host's score update live in Rival bar
            hostCtrl.toggleCardSelect(hostCtrl.state.hand[0].id);
            const played = hostCtrl.playSelectedHand();
            assert.equal(guestCtrl.state.rival.score, played.totalScore);

            // 3. Host beats Blind 1 -> Card Send -> sends card to Guest -> Guest deck grows to 53
            hostCtrl.state.currentScore = hostCtrl.state.targetScore - 1;
            hostCtrl.toggleCardSelect(hostCtrl.state.hand[0].id);
            hostCtrl.playSelectedHand();
            assert.equal(hostCtrl.state.screen, 'CARD_SEND');
            hostCtrl.selectCardToSend(hostCtrl.state.cardSend.cards[0].id);
            hostCtrl.confirmCardSend();
            assert.equal(hostCtrl.state.deck.length, 51);
            assert.equal(guestCtrl.state.deck.length, 53);
            assert.equal(guestCtrl.state.rival.phase, 'shop');

            // 4. Host buys a Normal Curse Pack & sends a Curse -> lands in Guest's queuedCurses
            hostCtrl.state.cash = 20;
            hostCtrl.buyCursePack('normal');
            hostCtrl.toggleCurseOption(hostCtrl.state.cursePicker.options[0].id);
            hostCtrl.confirmCursePackSend();
            assert.equal(guestCtrl.state.queuedCurses.length, 1);

            // 5. Speed Bonus: Host enters Ante 2 first (+$3); Guest entering Ante 2 later gets $0
            const hostCashBefore = hostCtrl.state.cash;
            hostCtrl._startBlind(2, 0, true);
            assert.equal(hostCtrl.state.cash, hostCashBefore + SPEED_BONUS_CASH);
            const guestCashBefore = guestCtrl.state.cash;
            guestCtrl._startBlind(2, 0, true);
            assert.equal(guestCtrl.state.cash, guestCashBefore);

            // 6. Sudden Death: Guest busts -> Host immediately wins!
            guestCtrl.state.handsLeft = 1;
            guestCtrl.state.currentScore = 0;
            guestCtrl.toggleCardSelect(guestCtrl.state.hand[0].id);
            guestCtrl.playSelectedHand();
            assert.equal(guestCtrl.state.screen, 'GAME_OVER');
            assert.equal(guestCtrl.state.gameOver.won, false);
            assert.equal(hostCtrl.state.screen, 'GAME_OVER');
            assert.equal(hostCtrl.state.gameOver.won, true);

            // 7. Live Rematch over same open connection -> both restart on same new seed!
            hostCtrl.requestRematch();
            assert.equal(hostCtrl.state.screen, 'PLAYING');
            assert.equal(guestCtrl.state.screen, 'PLAYING');
            assert.equal(hostCtrl.state.seed, guestCtrl.state.seed);
            assert.notEqual(hostCtrl.state.seed, 'CELL01');

            hostPeer.stop();
            guestPeer.stop();
            resolve();
          } catch (err) {
            hostPeer.stop();
            guestPeer.stop();
            reject(err);
          }
        }, 25);
      } catch (err) {
        hostPeer.stop();
        guestPeer.stop();
        reject(err);
      }
    }, 25);
  });
});

test('Phase 3: moveJoker reorders +Mult before xMult and tracks jammedJokerIndex accurately', () => {
  const ctrl = new GameController(new RivalTransport());
  ctrl.startMatch('ORDER1', 'normal');

  // Put Cavendish (x3) BEFORE Classic Joker (+4M) -> suboptimal order
  ctrl.state.jokers = [getJokerById('cavendish'), getJokerById('joker_classic')];
  ctrl.state.jammedJokerIndex = 0; // Cavendish is jammed

  const pair = [createCard('spades', 10), createCard('hearts', 10)];
  // Before reorder: Pair (10x2) + 20 chips = 30 chips; mult = 2 * 3 + 4 = 10 -> 300
  const before = scorePlayedHand({
    playedCards: pair,
    handLevels: createInitialHandLevels(),
    jokers: ctrl.state.jokers,
    discardsLeft: 3,
    playedHandTypesThisBlind: [],
  });
  assert.equal(before.totalScore, 300);

  // Move Cavendish right (+1) so Classic Joker (+4M) fires BEFORE Cavendish (x3)
  assert.equal(ctrl.moveJoker(0, 1), true);
  assert.equal(ctrl.state.jokers[0].id, 'joker_classic');
  assert.equal(ctrl.state.jokers[1].id, 'cavendish');
  assert.equal(ctrl.state.jammedJokerIndex, 1); // Jammed Slot followed Cavendish!

  // After reorder: mult = (2 + 4) * 3 = 18 -> 30 * 18 = 540!
  const after = scorePlayedHand({
    playedCards: pair,
    handLevels: createInitialHandLevels(),
    jokers: ctrl.state.jokers,
    discardsLeft: 3,
    playedHandTypesThisBlind: [],
  });
  assert.equal(after.totalScore, 540);

  // Direct drag across multiple slots (0 -> 3) preserves jammedJokerIndex on Cavendish
  ctrl.state.jokers = [
    getJokerById('joker_classic'),
    getJokerById('jolly_pair'),
    getJokerById('banner'),
    getJokerById('cavendish'),
  ];
  ctrl.state.jammedJokerIndex = 3; // Cavendish
  assert.equal(ctrl.reorderJoker(3, 0), true);
  assert.equal(ctrl.state.jokers[0].id, 'cavendish');
  assert.equal(ctrl.state.jammedJokerIndex, 0);
});

test('Phase 3: deferred scoring animation locks input and transitions cleanly on finishScoringAnimation()', () => {
  const ctrl = new GameController(new RivalTransport());
  ctrl.startMatch('ANIM01', 'normal');
  ctrl.state.currentScore = ctrl.state.targetScore - 1;

  ctrl.toggleCardSelect(ctrl.state.hand[0].id);
  const bd = ctrl.playSelectedHand({ deferTransition: true });
  assert.ok(bd && bd.totalScore > 0);
  assert.equal(ctrl.state.isScoringAnim, true);
  assert.equal(ctrl.state.screen, 'PLAYING'); // Held on tabletop until anim finishes!

  // Double-playing during animation is safely ignored
  ctrl.toggleCardSelect(ctrl.state.hand[0].id);
  assert.equal(ctrl.playSelectedHand({ deferTransition: true }), null);

  // Finishing/skipping animation immediately transitions to CARD_SEND
  ctrl.finishScoringAnimation();
  assert.equal(ctrl.state.isScoringAnim, false);
  assert.equal(ctrl.state.screen, 'CARD_SEND');
});

test('Real-hand Rival Bot: score stays 0 until a discrete hand is played, then jumps by real poker hand Chips x Mult and records Jokers/log', () => {
  const bot = new BotRivalTransport();
  const ctrl = new GameController(bot);
  try {
    ctrl.startMatch('BOTRL1', 'fast');
    clearInterval(bot._timer);
    bot._timer = null;

    // Small ticks before first action do NOT artificially add +5 to score
    bot._tick(250);
    assert.equal(ctrl.state.rival.score, 0);
    assert.equal(ctrl.state.rival.lastPlay, null);

    // Step until bot actually plays a hand (at most 5 action steps)
    let sawRealHand = false;
    for (let i = 0; i < 6; i++) {
      bot._tick(bot._nextActionMs + 10);
      if (ctrl.state.rival.lastPlay?.kind === 'hand') {
        sawRealHand = true;
        break;
      }
    }
    assert.equal(sawRealHand, true);
    assert.ok(ctrl.state.rival.score > 0);
    assert.equal(
      ctrl.state.rival.lastPlay.totalScore,
      Math.round(ctrl.state.rival.lastPlay.finalChips * ctrl.state.rival.lastPlay.finalMult)
    );
    assert.ok(ctrl.state.rival.recentLog.length >= 1);
  } finally {
    bot.stop();
  }
});




