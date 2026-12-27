/**
 * Simulated Rival Bot implementing RivalTransport.
 *
 * Plays REAL poker hands from its own deck using the exact same Chips × Mult scoring
 * engine, 20-Joker catalog, Planet hand levels, Card Send, Curse Packs, and all 6 Curses
 * as the human player—so Rival's score jumps in authentic hand-by-hand bursts instead of
 * ticking up artificially, and your Curses / Card Sends genuinely affect its hands!
 */

import { RivalTransport } from './RivalTransport.js';
import { createStreamRng } from '../engine/rng.js';
import {
  createStandardDeck,
  stripCardForSend,
  sortCardsForSend,
  SUITS,
  formatCardShort,
} from '../engine/cards.js';
import {
  getBlindInfo,
  applyTargetCurses,
  getNextBlindPosition,
  isCatchupPaused,
  SPEED_BONUS_CASH,
} from '../engine/blinds.js';
import {
  CURSE_CATALOG,
  createCurseInstance,
  activateCursesForBlind,
} from '../engine/curses.js';
import { JOKER_CATALOG, MAX_JOKERS, getJokerSellValue } from '../engine/jokers.js';
import {
  HAND_TYPES,
  PLANET_SHOP_HANDS,
  createInitialHandLevels,
  scorePlayedHand,
} from '../engine/poker.js';

export const BOT_SPEED_PROFILES = {
  chill: {
    id: 'chill',
    label: 'Chill',
    desc: 'Relaxed pace (~6.5s/hand)',
    minActionSec: 5.5,
    maxActionSec: 7.8,
    shopSec: 6.0,
    cardSendChance: 0.45,
    curseSendChance: 0.24,
    skillMistakeChance: 0.16,
  },
  normal: {
    id: 'normal',
    label: 'Normal',
    desc: 'Balanced race (~4.2s/hand)',
    minActionSec: 3.4,
    maxActionSec: 5.0,
    shopSec: 4.0,
    cardSendChance: 0.65,
    curseSendChance: 0.38,
    skillMistakeChance: 0.06,
  },
  fast: {
    id: 'fast',
    label: 'Fast',
    desc: 'High pressure (~2.5s/hand)',
    minActionSec: 1.9,
    maxActionSec: 3.1,
    shopSec: 2.4,
    cardSendChance: 0.8,
    curseSendChance: 0.52,
    skillMistakeChance: 0.0,
  },
};

function getPlayableSubsets(hand) {
  const results = [];
  const n = hand.length;
  function dfs(start, chosen) {
    if (chosen.length >= 1) results.push(chosen.slice());
    if (chosen.length === 5) return;
    for (let i = start; i < n; i++) {
      chosen.push(hand[i]);
      dfs(i + 1, chosen);
      chosen.pop();
    }
  }
  dfs(0, []);
  return results;
}

export class BotRivalTransport extends RivalTransport {
  constructor() {
    super();
    this._timer = null;
    this._running = false;
    this._deck = [];
    this._drawPile = [];
    this._hand = [];
    this._faceDownIds = new Set();
    this._jokers = [];
    this._handLevels = createInitialHandLevels();
    this._cash = 4;
    this._ante = 1;
    this._blindIndex = 0;
    this._phase = 'blind';
    this._handsLeft = 4;
    this._discardsLeft = 3;
    this._handsPlayedThisBlind = 0;
    this._playedHandTypesThisBlind = [];
    this._jammedJokerIndex = -1;
    this._activeCurses = [];
    this._queuedCurses = [];
    this._pausedIncomingCards = [];
    this._playerOverallIndex = 0;
    this._highestAnteClaimed = 1;
    this._elapsedMs = 0;
    this._nextActionMs = 3500;
    this._score = 0;
    this._target = 300;
    this._lastPlay = null;
    this._recentLog = [];
  }

  start({ seed, speed = 'normal' }) {
    this.stop();
    this._seed = seed;
    this._profile = BOT_SPEED_PROFILES[speed] || BOT_SPEED_PROFILES.normal;
    this._rng = createStreamRng(seed, 'rival_bot');
    this._deck = createStandardDeck();
    this._jokers = [];
    this._handLevels = createInitialHandLevels();
    this._cash = 4;
    this._ante = 1;
    this._blindIndex = 0;
    this._phase = 'blind';
    this._activeCurses = [];
    this._queuedCurses = [];
    this._pausedIncomingCards = [];
    this._playerOverallIndex = 0;
    this._highestAnteClaimed = 1;
    this._lastPlay = null;
    this._recentLog = [];
    this._running = true;

    this._beginBlind();
    this._emitState();

    const TICK_MS = 250;
    this._timer = setInterval(() => this._tick(TICK_MS), TICK_MS);
  }

  stop() {
    this._running = false;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  notifyPlayerEnteredAnte(ante) {
    if (ante > this._highestAnteClaimed) {
      this._highestAnteClaimed = ante;
    }
  }

  sendPlayerProgress(progress) {
    this._playerOverallIndex = progress.overallIndex;
    if (!this._running || !this._pausedIncomingCards) return;
    if (this._pausedIncomingCards.length > 0) {
      const botOverall = getBlindInfo(this._ante, this._blindIndex).overallIndex;
      if (!isCatchupPaused(this._playerOverallIndex, botOverall)) {
        for (const c of this._pausedIncomingCards) {
          this._injectCard(c);
        }
        this._pausedIncomingCards = [];
        this._emitState();
      }
    }
  }

  sendCardToRival(card, senderOverallIndex) {
    if (!this._running) return;
    const botOverall = getBlindInfo(this._ante, this._blindIndex).overallIndex;
    if (isCatchupPaused(senderOverallIndex, botOverall)) {
      this._pausedIncomingCards.push(card);
      return;
    }
    this._injectCard(card);
    this._emitState();
  }

  _injectCard(card) {
    const newCard = {
      id: `bot_rc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      suit: card.suit,
      rank: card.rank,
      enhancement: null,
      fromRival: true,
    };
    this._deck.push(newCard);
    if (this._phase === 'blind' && this._drawPile.length > 0) {
      const idx = Math.floor(this._rng.next() * (this._drawPile.length + 1));
      this._drawPile.splice(idx, 0, newCard);
    }
  }

  sendCurseToRival(curseInstance) {
    if (!this._running) return;
    this._queuedCurses.push(curseInstance);
    this._emitState();
  }

  notifyPlayerFinished() {
    this.stop();
  }

  _pushLog(entry) {
    this._recentLog = [entry, ...this._recentLog].slice(0, 6);
  }

  _scheduleNextAction(isShop = false) {
    this._elapsedMs = 0;
    if (isShop) {
      this._nextActionMs = Math.round(
        this._profile.shopSec * (0.8 + this._rng.next() * 0.4) * 1000
      );
      return;
    }
    const sec =
      this._profile.minActionSec +
      this._rng.next() * (this._profile.maxActionSec - this._profile.minActionSec);
    this._nextActionMs = Math.round(sec * 1000);
  }

  _beginBlind() {
    const info = getBlindInfo(this._ante, this._blindIndex);
    const { active, remainingQueue } = activateCursesForBlind(this._queuedCurses);
    this._activeCurses = active;
    this._queuedCurses = remainingQueue;

    this._target = applyTargetCurses(info.baseTarget, this._activeCurses);
    this._score = 0;
    this._phase = 'blind';
    this._handsLeft = 4;
    const heavyCount = this._activeCurses.filter((c) => c.id === 'heavy_deck').length;
    this._discardsLeft = Math.max(0, 3 - heavyCount);
    this._handsPlayedThisBlind = 0;
    this._playedHandTypesThisBlind = [];
    this._faceDownIds = new Set();

    const blindRng = createStreamRng(this._seed, `blind_${this._ante}_${this._blindIndex}`);
    const hasJammed = this._activeCurses.some((c) => c.id === 'jammed_slot');
    this._jammedJokerIndex =
      hasJammed && this._jokers.length > 0 ? blindRng.int(0, this._jokers.length - 1) : -1;

    // Exact same seeded shuffle order as the player (plus any cards sent/removed)
    this._drawPile = blindRng.shuffle(this._deck);
    this._hand = [];
    this._drawUpToHandSize();
    this._scheduleNextAction(false);
  }

  _drawUpToHandSize() {
    const needed = 8 - this._hand.length;
    if (needed <= 0) return;
    const drawn = [];
    for (let i = 0; i < needed; i++) {
      if (this._drawPile.length === 0) break;
      const c = this._drawPile.shift();
      this._hand.push(c);
      drawn.push(c);
    }

    // Respect Blindfold curse (bot can't optimize around hidden cards)
    const blindfoldCount = this._activeCurses.filter((c) => c.id === 'blindfold').length;
    if (blindfoldCount > 0) {
      const targetHidden = Math.min(this._hand.length, blindfoldCount * 2);
      const handIds = new Set(this._hand.map((c) => c.id));
      for (const id of Array.from(this._faceDownIds)) {
        if (!handIds.has(id)) this._faceDownIds.delete(id);
      }
      const pool = drawn.filter((c) => !this._faceDownIds.has(c.id));
      const toHide = Math.max(0, targetHidden - this._faceDownIds.size);
      if (toHide > 0 && pool.length > 0) {
        for (const c of this._rng.sample(pool, toHide)) {
          this._faceDownIds.add(c.id);
        }
      }
    }
  }

  _tick(dtMs) {
    if (!this._running || this._phase === 'done') return;

    this._elapsedMs += dtMs;
    if (this._elapsedMs < this._nextActionMs) return;

    if (this._phase === 'blind') {
      this._takeBlindTurn();
    } else if (this._phase === 'shop') {
      this._finishShopAndAdvance();
    }
  }

  _chooseBestSubset() {
    // Under Blindfold, bot only plans with visible cards unless forced
    const visible = this._hand.filter((c) => !this._faceDownIds.has(c.id));
    const pool = visible.length >= 2 ? visible : this._hand;
    const subsets = getPlayableSubsets(pool);

    const isFirstHand = this._handsPlayedThisBlind === 0;
    const jammedIndex = isFirstHand ? this._jammedJokerIndex : -1;
    const cursedSuitsActive = isFirstHand
      ? this._activeCurses.filter((c) => c.id === 'cursed_suit' && c.suit).map((c) => c.suit)
      : [];

    let best = { subset: [pool[0]], score: -1, breakdown: null };
    let secondBest = null;

    for (const subset of subsets) {
      const bd = scorePlayedHand({
        playedCards: subset,
        handLevels: this._handLevels,
        jokers: this._jokers,
        discardsLeft: this._discardsLeft,
        playedHandTypesThisBlind: this._playedHandTypesThisBlind,
        jammedJokerIndex: jammedIndex,
        cursedSuitsActive,
      });
      if (bd && bd.totalScore > best.score) {
        secondBest = best.breakdown ? best : null;
        best = { subset, score: bd.totalScore, breakdown: bd };
      }
    }

    // Chill/Normal bots occasionally make slightly suboptimal plays like a real player
    if (
      secondBest &&
      this._profile.skillMistakeChance > 0 &&
      this._rng.next() < this._profile.skillMistakeChance
    ) {
      return secondBest;
    }
    return best;
  }

  _takeBlindTurn() {
    if (this._hand.length === 0) {
      this._bustBot();
      return;
    }

    const chosen = this._chooseBestSubset();
    const remaining = this._target - this._score;

    // Discard if hand is weak relative to remaining target and bot has discards
    if (
      this._discardsLeft > 0 &&
      this._handsLeft > 1 &&
      chosen.score < (remaining / Math.max(1, this._handsLeft)) * 0.72
    ) {
      const suitCounts = {};
      for (const c of this._hand) suitCounts[c.suit] = (suitCounts[c.suit] || 0) + 1;
      const topSuit = Object.entries(suitCounts).sort((a, b) => b[1] - a[1])[0]?.[0];
      const toDiscard = this._hand
        .filter((c) => c.suit !== topSuit || suitCounts[topSuit] < 4)
        .sort((a, b) => a.rank - b.rank)
        .slice(0, Math.min(4, this._hand.length));
      const dropIds = new Set(toDiscard.map((c) => c.id));
      for (const id of dropIds) this._faceDownIds.delete(id);
      this._hand = this._hand.filter((c) => !dropIds.has(c.id));
      this._discardsLeft -= 1;
      this._drawUpToHandSize();

      this._lastPlay = {
        kind: 'discard',
        label: `Discarded ${dropIds.size}`,
        ts: Date.now(),
      };
      this._pushLog(`Discarded ${dropIds.size} cards`);
      this._scheduleNextAction(false);
      // Discards are quicker than full hand plays
      this._nextActionMs = Math.round(this._nextActionMs * 0.65);
      this._emitState();
      return;
    }

    // Play the chosen hand using the REAL scoring breakdown!
    const playedIds = new Set(chosen.subset.map((c) => c.id));
    for (const id of playedIds) this._faceDownIds.delete(id);
    this._hand = this._hand.filter((c) => !playedIds.has(c.id));

    const bd = chosen.breakdown;
    const pickpocketCount = this._activeCurses.filter((c) => c.id === 'pickpocket').length;
    if (pickpocketCount > 0) {
      this._cash = Math.max(0, this._cash - pickpocketCount);
    }

    this._handsLeft -= 1;
    this._handsPlayedThisBlind += 1;
    this._playedHandTypesThisBlind.push(bd.handType);
    if (this._handsPlayedThisBlind === 1) {
      this._jammedJokerIndex = -1;
    }

    this._score += bd.totalScore;
    this._lastPlay = {
      kind: 'hand',
      handName: bd.shortName,
      finalChips: bd.finalChips,
      finalMult: bd.finalMult,
      totalScore: bd.totalScore,
      label: `${bd.shortName} +${bd.totalScore.toLocaleString()}`,
      ts: Date.now(),
    };
    this._pushLog(
      `${bd.shortName}: ${bd.finalChips} × ${bd.finalMult} = +${bd.totalScore.toLocaleString()}`
    );

    if (this._score >= this._target) {
      this._onBlindCleared();
    } else if (this._handsLeft <= 0) {
      this._bustBot();
      return;
    } else {
      this._drawUpToHandSize();
      this._scheduleNextAction(false);
    }
    this._emitState();
  }

  _bustBot() {
    this._phase = 'done';
    this._running = false;
    this.stop();
    const info = getBlindInfo(this._ante, this._blindIndex);
    this._pushLog(`Busted on Ante ${this._ante} ${info.shortName}!`);
    this._emitState();
    this.emit('rival:finished', {
      won: false,
      reason: `Rival busted on Ante ${this._ante} ${info.shortName} (${this._score.toLocaleString()}/${this._target.toLocaleString()})!`,
    });
  }

  _onBlindCleared() {
    const info = getBlindInfo(this._ante, this._blindIndex);
    const next = getNextBlindPosition(this._ante, this._blindIndex);

    // Earn real Blind payout (base + remaining hands + interest + Golden Goose)
    let jokerBonus = 0;
    for (const j of this._jokers) {
      if (typeof j.onBlindClear === 'function') {
        const res = j.onBlindClear();
        if (res?.cash) jokerBonus += res.cash;
      }
    }
    const interest = Math.min(5, Math.floor(this._cash / 5));
    this._cash += info.reward + this._handsLeft + interest + jokerBonus;

    if (next.finishedRun) {
      this._phase = 'done';
      this._running = false;
      this.stop();
      this._emitState();
      this.emit('rival:finished', {
        won: true,
        reason: 'Rival conquered Ante 8 Final Boss first!',
      });
      return;
    }

    // Card Send (1 of 10): pick weakest plain card from 10-card sample
    if (this._deck.length > 26 && this._rng.next() < this._profile.cardSendChance) {
      const sample10 = sortCardsForSend(
        this._rng.sample(this._deck, Math.min(10, this._deck.length))
      );
      const chosen = sample10[0];
      if (chosen) {
        this._deck = this._deck.filter((c) => c.id !== chosen.id);
        this._pushLog(`Sent ${formatCardShort(chosen)} to you`);
        this.emit('rival:card', {
          card: stripCardForSend(chosen),
          senderOverallIndex: info.overallIndex,
        });
      }
    }

    // Enter Shop & buy real Jokers / Planets / Curse Packs from the SAME seeded shop!
    this._phase = 'shop';
    this._shopActions();
    this._scheduleNextAction(true);
  }

  _shopActions() {
    const shopRng = createStreamRng(this._seed, `shop_${this._ante}_${this._blindIndex}_r0`);
    const ownedIds = new Set(this._jokers.map((j) => j.id));
    const pool = JOKER_CATALOG.filter((j) => !ownedIds.has(j.id));
    const offeredJokers = shopRng.sample(pool.length >= 2 ? pool : JOKER_CATALOG, 2);

    // 1. Buy affordable Jokers (swap weak Common for Rare xMult finisher, keeping xMult on right)
    for (const joker of offeredJokers) {
      if (this._jokers.length < MAX_JOKERS && this._cash >= joker.cost) {
        this._cash -= joker.cost;
        this._jokers.push(joker);
        this._sortJokersOptimally();
        this._pushLog(`Bought ${joker.icon} ${joker.name}`);
      } else if (
        this._jokers.length >= MAX_JOKERS &&
        joker.rarity === 'rare' &&
        this._cash + 2 >= joker.cost
      ) {
        const weakIdx = this._jokers.findIndex((j) => j.rarity === 'common');
        if (weakIdx >= 0) {
          this._cash += getJokerSellValue(this._jokers[weakIdx]);
          this._jokers.splice(weakIdx, 1);
          this._cash -= joker.cost;
          this._jokers.push(joker);
          this._sortJokersOptimally();
          this._pushLog(`Swapped in ${joker.icon} ${joker.name}`);
        }
      }
    }

    // 2. Roll same Upgrade slot (buy Planet level-up if affordable)
    const upgradeRoll = shopRng.next();
    if (upgradeRoll < 0.55) {
      const handType = shopRng.pick(PLANET_SHOP_HANDS);
      if (this._cash >= 3) {
        this._cash -= 3;
        this._handLevels[handType] = (this._handLevels[handType] || 1) + 1;
        this._pushLog(`Leveled ${HAND_TYPES[handType].shortName} Lv.${this._handLevels[handType]}`);
      }
    }

    // 3. Buy a Normal Curse Pack ($4) occasionally to pressure player
    const curseChance =
      this._ante === 1
        ? this._profile.curseSendChance * 0.65
        : this._profile.curseSendChance;
    if (this._cash >= 4 && this._rng.next() < curseChance) {
      this._cash -= 4;
      const pickedCurse = this._rng.pick(CURSE_CATALOG);
      const suit = pickedCurse.needsSuit ? this._rng.pick(SUITS) : null;
      const instance = createCurseInstance(pickedCurse.id, suit);
      this._pushLog(`Sent Curse: ${instance.name}`);
      this.emit('rival:curse', { curse: instance });
    }
  }

  _sortJokersOptimally() {
    // Keep +Chips/+Mult Jokers on the left and xMult Rare Jokers on the right
    this._jokers.sort((a, b) => {
      const aRare = a.rarity === 'rare' ? 1 : 0;
      const bRare = b.rarity === 'rare' ? 1 : 0;
      return aRare - bRare;
    });
  }

  _finishShopAndAdvance() {
    const next = getNextBlindPosition(this._ante, this._blindIndex);
    this._ante = next.ante;
    this._blindIndex = next.blindIndex;
    if (next.enteredNewAnte) {
      if (this._ante > this._highestAnteClaimed) {
        this._highestAnteClaimed = this._ante;
        this._cash += SPEED_BONUS_CASH;
        this._pushLog(`Claimed Ante ${this._ante} Speed Bonus (+$${SPEED_BONUS_CASH})`);
      }
      this.emit('rival:ante', { ante: this._ante });
    }
    this._beginBlind();
    this._emitState();
  }

  _emitState() {
    const info = getBlindInfo(this._ante, this._blindIndex);
    const progress =
      this._phase === 'shop'
        ? 1
        : this._target > 0
          ? Math.min(1, this._score / this._target)
          : 0;

    this.emit('rival:state', {
      ante: this._ante,
      blindIndex: this._blindIndex,
      overallIndex: info.overallIndex,
      blindName: info.shortName,
      score: this._score,
      target: this._target,
      progress,
      phase: this._phase,
      handsLeft: this._handsLeft,
      discardsLeft: this._discardsLeft,
      cash: this._cash,
      deckSize: this._deck.length,
      jokers: this._jokers.map((j) => ({
        id: j.id,
        name: j.name,
        icon: j.icon,
        badge: j.badge,
        rarity: j.rarity,
        description: j.description,
      })),
      activeCurses: this._activeCurses.slice(),
      queuedCurses: this._queuedCurses.slice(),
      lastPlay: this._lastPlay,
      recentLog: this._recentLog.slice(),
    });
  }
}
