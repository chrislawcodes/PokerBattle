/**
 * Central GameController state machine for PokerBattle.
 *
 * Manages:
 * - Deterministic shared-seed deck shuffles and shop rolls
 * - Blind play loop (draw 8, select up to 5, play/discard, Chips × Mult scoring)
 * - Speed Bonus (+$3 to whoever enters Antes 2..8 first)
 * - Card Send (1 of 10 auto-sorted popup after every Blind) + Catch-up Guardrail
 * - Shop with 2 Jokers, 1 Upgrade (Planet / Card Enhancer), and 3-tier Curse Packs
 *   with per-Ante +$2 anti-spam surge pricing
 * - All 6 Curses + Max 2 active per Blind FIFO queue
 * - RivalTransport integration (swappable for live multiplayer in Phase 2)
 */

import { createStreamRng, normalizeSeed, generateSeed } from '../engine/rng.js';
import {
  createStandardDeck,
  createCard,
  stripCardForSend,
  sortHand,
  sortCardsForSend,
  ENHANCEMENTS,
  formatCardShort,
} from '../engine/cards.js';
import {
  JOKER_CATALOG,
  MAX_JOKERS,
  getJokerSellValue,
} from '../engine/jokers.js';
import {
  CURSE_PACK_TIERS,
  getCursePackPrice,
  rollCursePackOptions,
  createCurseInstance,
  activateCursesForBlind,
  formatCurseLabel,
} from '../engine/curses.js';
import {
  getBlindInfo,
  applyTargetCurses,
  getNextBlindPosition,
  isCatchupPaused,
  SPEED_BONUS_CASH,
  MAX_ANTE,
} from '../engine/blinds.js';
import {
  HAND_TYPES,
  PLANET_SHOP_HANDS,
  createInitialHandLevels,
  evaluatePokerHand,
  getHandStats,
  scorePlayedHand,
} from '../engine/poker.js';

export const STARTING_HANDS = 4;
export const STARTING_DISCARDS = 3;
export const HAND_SIZE = 8;
export const MAX_SELECT = 5;
export const STARTING_CASH = 4;
export const SHOP_REROLL_COST = 5;

export class GameController {
  constructor(transport, peerTransport = null) {
    this.botTransport = transport;
    this.peerTransport = peerTransport;
    this.transport = transport;
    this._listeners = new Set();
    this._unsubs = [];
    this.state = this._createTitleState(generateSeed(), 'normal', 'bot');
    this._bindTransport();
  }

  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _notify(meta = {}) {
    for (const fn of this._listeners) {
      fn(this.state, meta);
    }
  }

  _createTitleState(seed, botSpeed, mode = 'bot', p2p = null) {
    return {
      screen: 'TITLE', // 'TITLE' | 'PLAYING' | 'CARD_SEND' | 'SHOP' | 'GAME_OVER'
      mode, // 'bot' | 'p2p'
      seed,
      botSpeed,
      p2p: p2p || {
        status: 'idle', // 'idle' | 'opening' | 'waiting' | 'connecting' | 'connected' | 'error' | 'disconnected'
        detail: '',
        role: null,
        roomCode: seed,
        pingMs: null,
        iceType: 'unknown',
      },
      ante: 1,
      blindIndex: 0,
      overallIndex: 0,
      blindName: 'Small Blind',
      blindShortName: 'Small',
      baseTarget: 300,
      targetScore: 300,
      currentScore: 0,
      handsLeft: STARTING_HANDS,
      discardsLeft: STARTING_DISCARDS,
      handsPlayedThisBlind: 0,
      playedHandTypesThisBlind: [],
      cash: STARTING_CASH,
      deck: [],
      drawPile: [],
      hand: [],
      discardPile: [],
      faceDownIds: new Set(),
      selectedIds: new Set(),
      sortMode: 'rank',
      jokers: [],
      jammedJokerIndex: -1,
      handLevels: createInitialHandLevels(),
      activeCurses: [],
      queuedCurses: [],
      pausedIncomingCards: [],
      catchupActive: false,
      highestAnteClaimed: 1, // Ante 1 is start; Speed Bonus triggers for Ante 2..8
      cursePacksBoughtThisAnte: 0,
      shopRerollCount: 0,
      shop: null,
      cardSend: null,
      cursePicker: null,
      cardUpgradePicker: null,
      lastScoreBreakdown: null,
      lastBlindPayout: null,
      isScoringAnim: false,
      alerts: [],
      playerRecentLog: [],
      lastPlayerAction: null,
      rival: {
        ante: 1,
        blindIndex: 0,
        overallIndex: 0,
        blindName: 'Small',
        score: 0,
        target: 300,
        progress: 0,
        phase: 'blind',
        handsLeft: 4,
        discardsLeft: 3,
        cash: 4,
        deckSize: 52,
        jokers: [],
        activeCurses: [],
        queuedCurses: [],
        lastPlay: null,
        recentLog: [],
      },
      stats: {
        handsPlayed: 0,
        blindsCleared: 0,
        cardsSent: 0,
        cardsReceived: 0,
        cursesSent: 0,
        cursesSurvived: 0,
        speedBonusesWon: 0,
        bestHandScore: 0,
        startedAt: 0,
        endedAt: 0,
      },
      gameOver: null,
    };
  }

  _bindTransport() {
    this._unsubs.forEach((u) => u());
    this._unsubs = [];

    this._unsubs.push(
      this.transport.on('rival:state', (rivalState) => {
        const hadPaused = this.state.pausedIncomingCards.length;
        this.state.rival = rivalState;
        this._syncCatchupGuardrail();
        const released = hadPaused > 0 && this.state.pausedIncomingCards.length === 0;
        this._notify({ rivalOnly: !released });
      })
    );

    this._unsubs.push(
      this.transport.on('rival:ante', ({ ante }) => {
        if (this.state.screen === 'TITLE' || this.state.screen === 'GAME_OVER') return;
        if (ante > this.state.highestAnteClaimed) {
          this.state.highestAnteClaimed = ante;
          this._pushAlert('rival', `Rival reached Ante ${ante} first (+$3 Speed Bonus)`);
          this._notify();
        }
      })
    );

    this._unsubs.push(
      this.transport.on('rival:card', ({ card, senderOverallIndex }) => {
        if (this.state.screen === 'TITLE' || this.state.screen === 'GAME_OVER') return;
        const paused = isCatchupPaused(senderOverallIndex, this.state.overallIndex);
        if (paused) {
          this.state.pausedIncomingCards.push(card);
          this.state.catchupActive = true;
          this._pushAlert(
            'shield',
            `Catch-up Shield blocked ${formatCardShort(card)} (${this.state.pausedIncomingCards.length} held)`
          );
        } else {
          this._injectReceivedCard(card);
        }
        this._notify();
      })
    );

    this._unsubs.push(
      this.transport.on('rival:curse', ({ curse }) => {
        if (this.state.screen === 'TITLE' || this.state.screen === 'GAME_OVER') return;
        this.state.queuedCurses.push(curse);
        this._pushAlert('curse', `Incoming Curse: ${formatCurseLabel(curse)}!`);
        this._notify();
      })
    );

    this._unsubs.push(
      this.transport.on('rival:finished', ({ won, reason }) => {
        if (this.state.screen === 'GAME_OVER' || this.state.screen === 'TITLE') return;
        this._endGame(!won, reason, true);
      })
    );

    this._unsubs.push(
      this.transport.on('net:status', (netInfo) => {
        const prevStatus = this.state.p2p?.status;
        this.state.p2p = { ...this.state.p2p, ...netInfo };
        // On live tabletop, ping/ICE ticks only need to patch the top bar
        const minorTick =
          this.state.screen !== 'TITLE' &&
          this.state.screen !== 'GAME_OVER' &&
          prevStatus === netInfo.status;
        this._notify({ rivalOnly: minorTick });
      })
    );

    this._unsubs.push(
      this.transport.on('net:match_start', ({ seed }) => {
        this._beginLiveP2PMatch(seed);
      })
    );

    this._unsubs.push(
      this.transport.on('net:rematch', ({ seed }) => {
        this._beginLiveP2PMatch(seed);
      })
    );

    this._unsubs.push(
      this.transport.on('net:peer_left', ({ reason }) => {
        if (this.state.screen !== 'TITLE' && this.state.screen !== 'GAME_OVER') {
          this._pushAlert('rival', reason || 'Rival disconnected.');
          this._notify();
        }
      })
    );
  }

  _useTransport(nextTransport) {
    if (this.transport === nextTransport) return;
    this.transport.stop();
    this.transport = nextTransport;
    this._bindTransport();
  }

  _pushAlert(kind, text) {
    const alert = {
      id: `al_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind, // 'curse' | 'card' | 'shield' | 'bonus' | 'rival' | 'info'
      text,
      ts: Date.now(),
    };
    this.state.alerts = [alert, ...this.state.alerts].slice(0, 4);
  }

  _injectReceivedCard(card) {
    const newCard = createCard(card.suit, card.rank, null, null, true);
    this.state.deck.push(newCard);
    // Also shuffle into current drawPile if currently in a Blind
    if (this.state.screen === 'PLAYING' && this.state.drawPile.length > 0) {
      const insertAt = Math.floor(Math.random() * (this.state.drawPile.length + 1));
      this.state.drawPile.splice(insertAt, 0, newCard);
    }
    this.state.stats.cardsReceived += 1;
    this._pushAlert('card', `Rival sent ${formatCardShort(newCard)} into your deck!`);
  }

  _syncCatchupGuardrail() {
    const behind = isCatchupPaused(this.state.rival.overallIndex, this.state.overallIndex);
    this.state.catchupActive = behind;
    if (!behind && this.state.pausedIncomingCards.length > 0) {
      const count = this.state.pausedIncomingCards.length;
      while (this.state.pausedIncomingCards.length > 0) {
        const c = this.state.pausedIncomingCards.shift();
        this._injectReceivedCard(c);
      }
      this._pushAlert('card', `Caught up! ${count} held card${count > 1 ? 's' : ''} added.`);
    }
  }

  setMode(mode) {
    const nextMode = mode === 'p2p' ? 'p2p' : 'bot';
    if (this.state.mode === nextMode) return;
    if (this.peerTransport) this.peerTransport.stop();
    this.state.mode = nextMode;
    this.state.p2p = {
      status: 'idle',
      detail: '',
      role: null,
      roomCode: this.state.seed,
      pingMs: null,
      iceType: 'unknown',
    };
    this._notify();
  }

  setBotSpeed(speed) {
    this.state.botSpeed = speed;
    this._notify();
  }

  setSeed(rawSeed) {
    const cleaned = String(rawSeed || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    this.state.seed = cleaned;
    if (this.state.p2p) this.state.p2p.roomCode = cleaned;
    this._notify();
  }

  randomizeSeed() {
    this.state.seed = generateSeed();
    if (this.state.p2p) this.state.p2p.roomCode = this.state.seed;
    this._notify();
  }

  hostP2PRoom(rawCode) {
    if (!this.peerTransport) return;
    const code = normalizeSeed(rawCode ?? this.state.seed);
    this.state.mode = 'p2p';
    this.state.seed = code;
    this._useTransport(this.peerTransport);
    this.peerTransport.hostRoom(code);
    this._notify();
  }

  joinP2PRoom(rawCode) {
    if (!this.peerTransport) return;
    const code = normalizeSeed(rawCode ?? this.state.seed);
    this.state.mode = 'p2p';
    this.state.seed = code;
    this._useTransport(this.peerTransport);
    this.peerTransport.joinRoom(code);
    this._notify();
  }

  cancelP2PLobby() {
    if (this.peerTransport) {
      this.peerTransport.stop();
    }
    this.state.p2p = {
      status: 'idle',
      detail: '',
      role: null,
      roomCode: this.state.seed,
      pingMs: null,
      iceType: 'unknown',
    };
    this._notify();
  }

  returnToTitle() {
    this.transport.stop();
    if (this.peerTransport) this.peerTransport.stop();
    this._useTransport(this.botTransport);
    this.state = this._createTitleState(
      this.state.seed || generateSeed(),
      this.state.botSpeed,
      this.state.mode
    );
    this._notify();
  }

  _beginLiveP2PMatch(seed) {
    const normalized = normalizeSeed(seed);
    const liveP2P = { ...this.state.p2p };
    this.state = this._createTitleState(normalized, this.state.botSpeed, 'p2p', liveP2P);
    this.state.deck = createStandardDeck();
    this.state.stats.startedAt = Date.now();
    this._startBlind(1, 0, false);
    this._notify();
  }

  requestRematch() {
    if (this.state.mode === 'p2p' && this.peerTransport && this.peerTransport.isConnected()) {
      const nextSeed = generateSeed();
      this.peerTransport.sendRematch(nextSeed);
      this._beginLiveP2PMatch(nextSeed);
      return;
    }
    this.startMatch(this.state.seed, this.state.botSpeed);
  }

  startMatch(customSeed, customSpeed) {
    const seed = normalizeSeed(customSeed ?? this.state.seed);
    const botSpeed = customSpeed ?? this.state.botSpeed;
    this._useTransport(this.botTransport);
    this.transport.stop();

    this.state = this._createTitleState(seed, botSpeed, 'bot');
    this.state.deck = createStandardDeck();
    this.state.stats.startedAt = Date.now();

    this._startBlind(1, 0, false);
    this.transport.start({ seed, speed: botSpeed });
    this._notify();
  }

  _startBlind(ante, blindIndex, enteredNewAnte) {
    const info = getBlindInfo(ante, blindIndex);
    this.state.screen = 'PLAYING';
    this.state.ante = info.ante;
    this.state.blindIndex = info.blindIndex;
    this.state.overallIndex = info.overallIndex;
    this.state.blindName = info.name;
    this.state.blindShortName = info.shortName;
    this.state.baseTarget = info.baseTarget;
    this.state.currentScore = 0;
    this.state.handsLeft = STARTING_HANDS;
    this.state.handsPlayedThisBlind = 0;
    this.state.playedHandTypesThisBlind = [];
    this.state.selectedIds = new Set();
    this.state.faceDownIds = new Set();
    this.state.lastScoreBreakdown = null;
    this.state.isScoringAnim = false;
    this.state.cardSend = null;
    this.state.shop = null;
    this.state.cursePicker = null;
    this.state.cardUpgradePicker = null;

    // Entering a new Ante resets Curse Pack anti-spam surge & checks Speed Bonus
    if (enteredNewAnte) {
      this.state.cursePacksBoughtThisAnte = 0;
      this.transport.notifyPlayerEnteredAnte(ante);
      if (ante > this.state.highestAnteClaimed) {
        this.state.highestAnteClaimed = ante;
        this.state.cash += SPEED_BONUS_CASH;
        this.state.stats.speedBonusesWon += 1;
        this._pushAlert('bonus', `First to Ante ${ante}! +$${SPEED_BONUS_CASH} Speed Bonus!`);
      }
    }

    // Activate up to 2 queued curses for this Blind
    const { active, remainingQueue } = activateCursesForBlind(this.state.queuedCurses);
    this.state.activeCurses = active;
    this.state.queuedCurses = remainingQueue;

    // Tax Collector (+25% target per instance)
    this.state.targetScore = applyTargetCurses(info.baseTarget, active);

    // Heavy Deck (-1 discard per instance)
    const heavyCount = active.filter((c) => c.id === 'heavy_deck').length;
    this.state.discardsLeft = Math.max(0, STARTING_DISCARDS - heavyCount);

    // Jammed Slot (1 random Joker disabled for first hand)
    const blindRng = createStreamRng(this.state.seed, `blind_${ante}_${blindIndex}`);
    const hasJammed = active.some((c) => c.id === 'jammed_slot');
    if (hasJammed && this.state.jokers.length > 0) {
      this.state.jammedJokerIndex = blindRng.int(0, this.state.jokers.length - 1);
    } else {
      this.state.jammedJokerIndex = -1;
    }

    // Deterministic deck shuffle for this Blind
    this.state.drawPile = blindRng.shuffle(this.state.deck);
    this.state.discardPile = [];
    this.state.hand = [];
    this._blindDrawRng = createStreamRng(this.state.seed, `blind_draw_${ante}_${blindIndex}`);

    this._drawUpToHandSize();
    this._syncCatchupGuardrail();
    this._sendProgressToRival();
  }

  _drawUpToHandSize() {
    const needed = HAND_SIZE - this.state.hand.length;
    if (needed <= 0) return;

    const drawn = [];
    for (let i = 0; i < needed; i++) {
      if (this.state.drawPile.length === 0) break;
      const card = this.state.drawPile.shift();
      this.state.hand.push(card);
      drawn.push(card);
    }

    this.state.hand = sortHand(this.state.hand, this.state.sortMode);

    // Blindfold curse: 2 cards per hand dealt face-down (count scales per active Blindfold)
    const blindfoldCount = this.state.activeCurses.filter((c) => c.id === 'blindfold').length;
    if (blindfoldCount > 0) {
      const targetHidden = Math.min(this.state.hand.length, blindfoldCount * 2);
      // Keep already face-down cards still in hand
      const currentHandIds = new Set(this.state.hand.map((c) => c.id));
      for (const id of Array.from(this.state.faceDownIds)) {
        if (!currentHandIds.has(id)) this.state.faceDownIds.delete(id);
      }
      const newlyDrawnVisible = drawn.filter((c) => !this.state.faceDownIds.has(c.id));
      const pool =
        newlyDrawnVisible.length > 0
          ? newlyDrawnVisible
          : this.state.hand.filter((c) => !this.state.faceDownIds.has(c.id));

      const toHideCount = Math.max(0, targetHidden - this.state.faceDownIds.size);
      if (toHideCount > 0 && pool.length > 0) {
        const picked = this._blindDrawRng.sample(pool, toHideCount);
        for (const c of picked) {
          this.state.faceDownIds.add(c.id);
        }
      }
    }
  }

  _recordPlayerAction(logText, lastPlay = null) {
    if (logText) {
      this.state.playerRecentLog = [logText, ...this.state.playerRecentLog].slice(0, 6);
    }
    if (lastPlay) {
      this.state.lastPlayerAction = lastPlay;
    }
  }

  _sendProgressToRival() {
    this.transport.sendPlayerProgress({
      ante: this.state.ante,
      blindIndex: this.state.blindIndex,
      overallIndex: this.state.overallIndex,
      blindName: this.state.blindShortName,
      score: this.state.currentScore,
      target: this.state.targetScore,
      phase:
        this.state.screen === 'SHOP' || this.state.screen === 'CARD_SEND'
          ? 'shop'
          : 'blind',
      handsLeft: this.state.handsLeft,
      discardsLeft: this.state.discardsLeft,
      cash: this.state.cash,
      deckSize: this.state.deck.length,
      jokers: this.state.jokers.map((j) => ({
        id: j.id,
        name: j.name,
        icon: j.icon,
        badge: j.badge,
        rarity: j.rarity,
        description: j.description,
      })),
      activeCurses: this.state.activeCurses,
      queuedCurses: this.state.queuedCurses,
      lastPlay: this.state.lastPlayerAction,
      recentLog: this.state.playerRecentLog.slice(),
    });
  }

  toggleSortMode() {
    if (this.state.screen !== 'PLAYING') return;
    this.state.sortMode = this.state.sortMode === 'rank' ? 'suit' : 'rank';
    this.state.hand = sortHand(this.state.hand, this.state.sortMode);
    this._notify();
  }

  toggleCardSelect(cardId) {
    if (this.state.screen !== 'PLAYING' || this.state.isScoringAnim) return;
    if (this.state.selectedIds.has(cardId)) {
      this.state.selectedIds.delete(cardId);
    } else if (this.state.selectedIds.size < MAX_SELECT) {
      this.state.selectedIds.add(cardId);
    }
    this._notify({ selectionOnly: true });
  }

  clearSelectedCards() {
    if (this.state.screen !== 'PLAYING' || this.state.selectedIds.size === 0) return;
    this.state.selectedIds.clear();
    this._notify({ selectionOnly: true });
  }

  /** Returns live poker hand preview for currently selected cards. */
  getSelectedPreview() {
    if (this.state.selectedIds.size === 0) return null;
    const selected = this.state.hand.filter((c) => this.state.selectedIds.has(c.id));
    // If any selected card is face-down, hide exact hand name until played?
    // Actually Balatro shows "???" if a face-down card makes the hand ambiguous.
    const hasFaceDown = selected.some((c) => this.state.faceDownIds.has(c.id));
    if (hasFaceDown) {
      return {
        hidden: true,
        handName: 'Hidden Hand',
        level: '?',
        chips: '?',
        mult: '?',
      };
    }
    const evalRes = evaluatePokerHand(selected);
    if (!evalRes) return null;
    const stats = getHandStats(evalRes.handType, this.state.handLevels);
    return {
      hidden: false,
      handType: evalRes.handType,
      handName: stats.name,
      shortName: stats.shortName,
      level: stats.level,
      chips: stats.chips,
      mult: stats.mult,
    };
  }

  getActiveCursedSuitsForCurrentHand() {
    if (this.state.handsPlayedThisBlind > 0) return [];
    return this.state.activeCurses
      .filter((c) => c.id === 'cursed_suit' && c.suit)
      .map((c) => c.suit);
  }

  discardSelected() {
    if (
      this.state.screen !== 'PLAYING' ||
      this.state.isScoringAnim ||
      this.state.discardsLeft <= 0 ||
      this.state.selectedIds.size === 0
    ) {
      return false;
    }

    const toDiscard = [];
    const remaining = [];
    for (const card of this.state.hand) {
      if (this.state.selectedIds.has(card.id)) {
        toDiscard.push(card);
        this.state.faceDownIds.delete(card.id);
      } else {
        remaining.push(card);
      }
    }

    this.state.hand = remaining;
    this.state.discardPile.push(...toDiscard);
    this.state.selectedIds.clear();
    this.state.discardsLeft -= 1;

    this._drawUpToHandSize();
    this._recordPlayerAction(`Discarded ${toDiscard.length} cards`, {
      kind: 'discard',
      label: `Discarded ${toDiscard.length}`,
      ts: Date.now(),
    });
    this._sendProgressToRival();
    this._notify();
    return true;
  }

  playSelectedHand({ deferTransition = false } = {}) {
    if (
      this.state.screen !== 'PLAYING' ||
      this.state.isScoringAnim ||
      this.state.handsLeft <= 0 ||
      this.state.selectedIds.size === 0
    ) {
      return null;
    }

    const playedCards = this.state.hand.filter((c) => this.state.selectedIds.has(c.id));
    // Reveal any face-down cards as they are played
    for (const c of playedCards) {
      this.state.faceDownIds.delete(c.id);
    }

    const isFirstHand = this.state.handsPlayedThisBlind === 0;
    const jammedIndex = isFirstHand ? this.state.jammedJokerIndex : -1;
    const cursedSuitsActive = isFirstHand ? this.getActiveCursedSuitsForCurrentHand() : [];

    const breakdown = scorePlayedHand({
      playedCards,
      handLevels: this.state.handLevels,
      jokers: this.state.jokers,
      discardsLeft: this.state.discardsLeft,
      playedHandTypesThisBlind: this.state.playedHandTypesThisBlind,
      jammedJokerIndex: jammedIndex,
      cursedSuitsActive,
    });

    // Pickpocket curse: -$1 per hand played this Blind
    const pickpocketCount = this.state.activeCurses.filter((c) => c.id === 'pickpocket').length;
    const cashLost = Math.min(this.state.cash, pickpocketCount);
    if (cashLost > 0) {
      this.state.cash -= cashLost;
    }

    const preScore = this.state.currentScore;
    const postScore = preScore + breakdown.totalScore;

    // Consume played cards from hand
    this.state.hand = this.state.hand.filter((c) => !this.state.selectedIds.has(c.id));
    this.state.discardPile.push(...playedCards);
    this.state.selectedIds.clear();

    // Update Blind counters
    this.state.handsLeft -= 1;
    this.state.handsPlayedThisBlind += 1;
    this.state.playedHandTypesThisBlind.push(breakdown.handType);
    this.state.currentScore = postScore;
    this.state.stats.handsPlayed += 1;
    if (breakdown.totalScore > this.state.stats.bestHandScore) {
      this.state.stats.bestHandScore = breakdown.totalScore;
    }

    // First-hand curses (Jammed Slot & Cursed Suit) lift after hand 1
    if (isFirstHand) {
      this.state.jammedJokerIndex = -1;
    }

    this.state.lastScoreBreakdown = {
      ...breakdown,
      playedCards,
      preScore,
      postScore,
      cashLost,
      timestamp: Date.now(),
    };

    this._recordPlayerAction(
      `${breakdown.shortName}: ${breakdown.finalChips} × ${breakdown.finalMult} = +${breakdown.totalScore.toLocaleString()}`,
      {
        kind: 'hand',
        handName: breakdown.shortName,
        finalChips: breakdown.finalChips,
        finalMult: breakdown.finalMult,
        totalScore: breakdown.totalScore,
        label: `${breakdown.shortName} +${breakdown.totalScore.toLocaleString()}`,
        ts: Date.now(),
      }
    );

    this._sendProgressToRival();

    const outcome =
      postScore >= this.state.targetScore
        ? 'VICTORY'
        : this.state.handsLeft <= 0
          ? 'DEFEAT'
          : 'CONTINUE';

    if (deferTransition) {
      this.state.isScoringAnim = true;
      this._pendingOutcome = outcome;
      this._notify();
      return this.state.lastScoreBreakdown;
    }

    this._applyHandOutcome(outcome);
    this._notify();
    return this.state.lastScoreBreakdown;
  }

  finishScoringAnimation() {
    if (!this.state.isScoringAnim) return;
    const outcome = this._pendingOutcome || 'CONTINUE';
    this._pendingOutcome = null;
    this.state.isScoringAnim = false;
    if (this.state.screen === 'PLAYING') {
      this._applyHandOutcome(outcome);
    }
    this._notify();
  }

  _applyHandOutcome(outcome) {
    if (outcome === 'VICTORY') {
      this._handleBlindVictory();
    } else if (outcome === 'DEFEAT') {
      this._endGame(
        false,
        `Fell short on Ante ${this.state.ante} ${this.state.blindShortName} (${this.state.currentScore.toLocaleString()} / ${this.state.targetScore.toLocaleString()}). Sudden Death!`
      );
    } else {
      this._drawUpToHandSize();
    }
  }

  _handleBlindVictory() {
    this.state.stats.blindsCleared += 1;
    this.state.stats.cursesSurvived += this.state.activeCurses.length;

    const info = getBlindInfo(this.state.ante, this.state.blindIndex);
    const baseReward = info.reward;
    const handsBonus = this.state.handsLeft;
    const interest = Math.min(5, Math.floor(this.state.cash / 5));
    let jokerBonus = 0;
    for (const j of this.state.jokers) {
      if (typeof j.onBlindClear === 'function') {
        const res = j.onBlindClear();
        if (res?.cash) jokerBonus += res.cash;
      }
    }
    const totalPayout = baseReward + handsBonus + interest + jokerBonus;
    this.state.cash += totalPayout;
    this.state.lastBlindPayout = {
      baseReward,
      handsBonus,
      interest,
      jokerBonus,
      totalPayout,
    };

    const next = getNextBlindPosition(this.state.ante, this.state.blindIndex);
    if (next.finishedRun) {
      this._endGame(true, `You conquered Ante ${MAX_ANTE} Final Boss first!`);
      return;
    }

    // Immediately open Card Send (1 of 10) before entering the Shop
    const sendRng = createStreamRng(
      this.state.seed,
      `card_send_${this.state.ante}_${this.state.blindIndex}`
    );
    const sample10 = sendRng.sample(this.state.deck, Math.min(10, this.state.deck.length));
    const sorted10 = sortCardsForSend(sample10);

    this.state.cardSend = {
      cards: sorted10,
      selectedCardId: null,
    };
    this.state.screen = 'CARD_SEND';
  }

  selectCardToSend(cardId) {
    if (this.state.screen !== 'CARD_SEND' || !this.state.cardSend) return;
    this.state.cardSend.selectedCardId =
      this.state.cardSend.selectedCardId === cardId ? null : cardId;
    this._notify({ selectionOnly: true });
  }

  confirmCardSend() {
    if (this.state.screen !== 'CARD_SEND' || !this.state.cardSend) return;
    const targetId = this.state.cardSend.selectedCardId;
    if (!targetId) return;

    const card = this.state.deck.find((c) => c.id === targetId);
    if (card) {
      // Remove permanently from player's deck
      this.state.deck = this.state.deck.filter((c) => c.id !== targetId);
      const stripped = stripCardForSend(card);
      this.transport.sendCardToRival(stripped, this.state.overallIndex);
      this.state.stats.cardsSent += 1;
      this._pushAlert('info', `Sent ${formatCardShort(card)} to Rival's deck!`);
    }

    this._enterShop();
  }

  skipCardSend() {
    if (this.state.screen !== 'CARD_SEND') return;
    this._enterShop();
  }

  _enterShop() {
    this.state.screen = 'SHOP';
    this.state.cardSend = null;
    this.state.shopRerollCount = 0;
    this.state.cursePicker = null;
    this.state.cardUpgradePicker = null;
    this.state.shop = this._rollShopInventory(0);
    this._sendProgressToRival();
    this._notify();
  }

  _rollShopInventory(rerollIndex) {
    const rng = createStreamRng(
      this.state.seed,
      `shop_${this.state.ante}_${this.state.blindIndex}_r${rerollIndex}`
    );

    const ownedIds = new Set(this.state.jokers.map((j) => j.id));
    const availableJokers = JOKER_CATALOG.filter((j) => !ownedIds.has(j.id));
    const jokerPool = availableJokers.length >= 2 ? availableJokers : JOKER_CATALOG;
    const jokers = rng.sample(jokerPool, 2).map((j) => ({
      joker: j,
      cost: j.cost,
      sold: false,
    }));

    // Upgrade slot: alternates/rolls between Planet card (hand level up) and Card Enhancer
    const upgradeRoll = rng.next();
    let upgradeItem;
    if (upgradeRoll < 0.55) {
      const handType = rng.pick(PLANET_SHOP_HANDS);
      const handDef = HAND_TYPES[handType];
      upgradeItem = {
        kind: 'planet',
        handType,
        name: handDef.planetName,
        title: `Level Up ${handDef.shortName}`,
        description: `+${handDef.levelChips} Chips & +${handDef.levelMult} Mult to ${handDef.name}.`,
        cost: 3,
        sold: false,
      };
    } else {
      const enhKeys = Object.keys(ENHANCEMENTS);
      const enhKey = rng.pick(enhKeys);
      const enh = ENHANCEMENTS[enhKey];
      upgradeItem = {
        kind: 'enhance',
        enhancement: enh.id,
        name: `${enh.name} Forge`,
        title: `Upgrade 1 Card (${enh.badge})`,
        description: `Pick 1 card from your deck to gain ${enh.name} (${enh.description}).`,
        cost: 4,
        sold: false,
      };
    }

    return {
      jokers,
      upgradeItem,
      cursePacksBoughtHere: 0,
    };
  }

  rerollShop() {
    if (this.state.screen !== 'SHOP' || this.state.cash < SHOP_REROLL_COST) return false;
    this.state.cash -= SHOP_REROLL_COST;
    this.state.shopRerollCount += 1;
    const prevCount = this.state.shop?.cursePacksBoughtHere || 0;
    this.state.shop = this._rollShopInventory(this.state.shopRerollCount);
    this.state.shop.cursePacksBoughtHere = prevCount;
    this._notify();
    return true;
  }

  buyShopJoker(slotIndex) {
    if (this.state.screen !== 'SHOP' || !this.state.shop) return false;
    const slot = this.state.shop.jokers[slotIndex];
    if (!slot || slot.sold) return false;
    if (this.state.jokers.length >= MAX_JOKERS) return false;
    if (this.state.cash < slot.cost) return false;

    this.state.cash -= slot.cost;
    this.state.jokers.push(slot.joker);
    slot.sold = true;
    this._recordPlayerAction(`Bought ${slot.joker.icon} ${slot.joker.name}`);
    this._sendProgressToRival();
    this._notify();
    return true;
  }

  sellJoker(jokerIndex) {
    if (jokerIndex < 0 || jokerIndex >= this.state.jokers.length) return false;
    // Allow selling in Shop or during Playing
    if (this.state.screen !== 'SHOP' && this.state.screen !== 'PLAYING') return false;
    const joker = this.state.jokers[jokerIndex];
    const value = getJokerSellValue(joker);
    this.state.jokers.splice(jokerIndex, 1);
    if (this.state.jammedJokerIndex === jokerIndex) {
      this.state.jammedJokerIndex = -1;
    } else if (this.state.jammedJokerIndex > jokerIndex) {
      this.state.jammedJokerIndex -= 1;
    }
    this.state.cash += value;
    this._recordPlayerAction(`Sold ${joker.icon} ${joker.name}`);
    this._sendProgressToRival();
    this._notify();
    return true;
  }

  moveJoker(jokerIndex, delta) {
    return this.reorderJoker(jokerIndex, jokerIndex + delta);
  }

  reorderJoker(fromIndex, toIndex) {
    if (this.state.screen !== 'SHOP' && this.state.screen !== 'PLAYING') return false;
    const len = this.state.jokers.length;
    if (fromIndex < 0 || fromIndex >= len || toIndex < 0 || toIndex >= len || fromIndex === toIndex) {
      return false;
    }

    const jammedJoker =
      this.state.jammedJokerIndex >= 0 ? this.state.jokers[this.state.jammedJokerIndex] : null;

    const [moved] = this.state.jokers.splice(fromIndex, 1);
    this.state.jokers.splice(toIndex, 0, moved);

    if (jammedJoker) {
      this.state.jammedJokerIndex = this.state.jokers.indexOf(jammedJoker);
    }

    this._notify();
    return true;
  }

  buyShopUpgrade() {
    if (this.state.screen !== 'SHOP' || !this.state.shop) return false;
    const item = this.state.shop.upgradeItem;
    if (!item || item.sold || this.state.cash < item.cost) return false;

    if (item.kind === 'planet') {
      this.state.cash -= item.cost;
      this.state.handLevels[item.handType] = (this.state.handLevels[item.handType] || 1) + 1;
      item.sold = true;
      this._pushAlert('info', `${HAND_TYPES[item.handType].shortName} is now Lv.${this.state.handLevels[item.handType]}!`);
      this._notify();
      return true;
    }

    if (item.kind === 'enhance') {
      // Open a fast 6-card picker from player's deck (plain cards first)
      const rng = createStreamRng(
        this.state.seed,
        `enhance_${this.state.ante}_${this.state.blindIndex}_r${this.state.shopRerollCount}`
      );
      const plainCards = this.state.deck.filter((c) => !c.enhancement);
      const pool = plainCards.length >= 6 ? plainCards : this.state.deck;
      const sample = sortHand(rng.sample(pool, Math.min(8, pool.length)), 'rank');
      this.state.cardUpgradePicker = {
        enhancement: item.enhancement,
        cost: item.cost,
        cards: sample,
      };
      this._notify();
      return true;
    }
    return false;
  }

  applyCardUpgrade(cardId) {
    const picker = this.state.cardUpgradePicker;
    if (!picker || this.state.screen !== 'SHOP') return false;
    const card = this.state.deck.find((c) => c.id === cardId);
    if (!card || this.state.cash < picker.cost) return false;

    this.state.cash -= picker.cost;
    card.enhancement = picker.enhancement;
    if (this.state.shop?.upgradeItem) {
      this.state.shop.upgradeItem.sold = true;
    }
    this.state.cardUpgradePicker = null;
    this._pushAlert(
      'info',
      `Upgraded ${formatCardShort(card)} to ${ENHANCEMENTS[picker.enhancement].name}!`
    );
    this._notify();
    return true;
  }

  cancelCardUpgrade() {
    this.state.cardUpgradePicker = null;
    this._notify();
  }

  getCursePackTierPrice(tierId) {
    const tier = CURSE_PACK_TIERS.find((t) => t.id === tierId);
    if (!tier) return 999;
    return getCursePackPrice(tier, this.state.cursePacksBoughtThisAnte);
  }

  buyCursePack(tierId) {
    if (this.state.screen !== 'SHOP') return false;
    const tier = CURSE_PACK_TIERS.find((t) => t.id === tierId);
    if (!tier) return false;
    const price = getCursePackPrice(tier, this.state.cursePacksBoughtThisAnte);
    if (this.state.cash < price) return false;

    this.state.cash -= price;
    const purchaseIndex = this.state.cursePacksBoughtThisAnte;
    this.state.cursePacksBoughtThisAnte += 1;

    const rng = createStreamRng(
      this.state.seed,
      `curse_pack_${this.state.ante}_${this.state.blindIndex}_${purchaseIndex}_${tierId}`
    );
    const options = rollCursePackOptions(tier, rng);

    this.state.cursePicker = {
      tier,
      options,
      selectedCurseIds: [],
      cursedSuitChoice: 'spades',
      picksRemaining: tier.pickCount,
    };
    this._notify();
    return true;
  }

  toggleCurseOption(curseId) {
    const picker = this.state.cursePicker;
    if (!picker) return;

    const idx = picker.selectedCurseIds.indexOf(curseId);
    if (idx >= 0) {
      picker.selectedCurseIds.splice(idx, 1);
    } else {
      if (picker.selectedCurseIds.length >= picker.tier.pickCount) {
        if (picker.tier.pickCount === 1) {
          picker.selectedCurseIds = [curseId];
        } else {
          return;
        }
      } else {
        picker.selectedCurseIds.push(curseId);
      }
    }
    this._notify();
  }

  setCursedSuitChoice(suit) {
    if (!this.state.cursePicker) return;
    this.state.cursePicker.cursedSuitChoice = suit;
    this._notify();
  }

  confirmCursePackSend() {
    const picker = this.state.cursePicker;
    if (!picker || picker.selectedCurseIds.length !== picker.tier.pickCount) return false;

    const labels = [];
    for (const curseId of picker.selectedCurseIds) {
      const suit = curseId === 'cursed_suit' ? picker.cursedSuitChoice : null;
      const instance = createCurseInstance(curseId, suit);
      this.transport.sendCurseToRival(instance);
      this.state.stats.cursesSent += 1;
      labels.push(formatCurseLabel(instance));
    }

    this._pushAlert('info', `Sent Curse: ${labels.join(' + ')}!`);
    this.state.cursePicker = null;
    this._notify();
    return true;
  }

  leaveShopToNextBlind() {
    if (this.state.screen !== 'SHOP' || this.state.cursePicker) return;
    const next = getNextBlindPosition(this.state.ante, this.state.blindIndex);
    this._startBlind(next.ante, next.blindIndex, next.enteredNewAnte);
    this._notify();
  }

  _endGame(playerWon, reason, fromRival = false) {
    this.state.isScoringAnim = false;
    this._pendingOutcome = null;
    if (!fromRival) {
      this.transport.notifyPlayerFinished({ won: playerWon, reason });
    }
    if (this.state.mode !== 'p2p') {
      this.transport.stop();
    }
    this.state.screen = 'GAME_OVER';
    this.state.stats.endedAt = Date.now();
    this.state.gameOver = {
      won: playerWon,
      reason,
    };
    this._notify();
  }
}
