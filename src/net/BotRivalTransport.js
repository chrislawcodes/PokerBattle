/**
 * Simulated Rival Bot implementing RivalTransport.
 *
 * Advances steadily through Ante 1..8 Blinds on a smooth background timer,
 * sends low-value cards from its own simulated deck, buys & sends Curses,
 * respects active Curses sent by the human player (slowing down on Tax Collector /
 * Heavy Deck / Blindfold / Jammed Slot / Cursed Suit and risking bust under heavy pressure),
 * and obeys the Catch-up Guardrail.
 */

import { RivalTransport } from './RivalTransport.js';
import { createStreamRng } from '../engine/rng.js';
import { createStandardDeck, stripCardForSend, SUITS } from '../engine/cards.js';
import {
  getBlindInfo,
  applyTargetCurses,
  getNextBlindPosition,
  isCatchupPaused,
} from '../engine/blinds.js';
import {
  CURSE_CATALOG,
  createCurseInstance,
  activateCursesForBlind,
} from '../engine/curses.js';

export const BOT_SPEED_PROFILES = {
  chill: {
    id: 'chill',
    label: 'Chill',
    desc: 'Relaxed pace (~26s/blind)',
    minBlindSec: 22,
    maxBlindSec: 30,
    shopSec: 6,
    cardSendChance: 0.4,
    curseSendChance: 0.22,
  },
  normal: {
    id: 'normal',
    label: 'Normal',
    desc: 'Balanced race (~13s/blind)',
    minBlindSec: 11,
    maxBlindSec: 15,
    shopSec: 3.5,
    cardSendChance: 0.6,
    curseSendChance: 0.38,
  },
  fast: {
    id: 'fast',
    label: 'Fast',
    desc: 'High pressure (~8s/blind)',
    minBlindSec: 6.5,
    maxBlindSec: 9.5,
    shopSec: 2.2,
    cardSendChance: 0.78,
    curseSendChance: 0.55,
  },
};

export class BotRivalTransport extends RivalTransport {
  constructor() {
    super();
    this._timer = null;
    this._running = false;
    this._deck = [];
    this._ante = 1;
    this._blindIndex = 0;
    this._phase = 'blind';
    this._activeCurses = [];
    this._queuedCurses = [];
    this._pausedIncomingCards = [];
    this._playerOverallIndex = 0;
    this._elapsedMs = 0;
    this._stepDurationMs = 18000;
    this._score = 0;
    this._target = 300;
  }

  start({ seed, speed = 'normal' }) {
    this.stop();
    this._profile = BOT_SPEED_PROFILES[speed] || BOT_SPEED_PROFILES.normal;
    this._rng = createStreamRng(seed, 'rival_bot');
    this._deck = createStandardDeck();
    this._ante = 1;
    this._blindIndex = 0;
    this._phase = 'blind'; // 'blind' | 'shop' | 'done'
    this._activeCurses = [];
    this._queuedCurses = [];
    this._pausedIncomingCards = [];
    this._playerOverallIndex = 0;
    this._elapsedMs = 0;
    this._stepDurationMs = 18000;
    this._score = 0;
    this._target = 300;
    this._running = true;

    this._beginBlind();
    this._emitState();

    const TICK_MS = 400;
    this._timer = setInterval(() => this._tick(TICK_MS), TICK_MS);
  }

  stop() {
    this._running = false;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  sendPlayerProgress(progress) {
    this._playerOverallIndex = progress.overallIndex;
    if (!this._running || !this._pausedIncomingCards) return;
    // If bot had paused incoming cards while behind, release them once caught up
    if (this._pausedIncomingCards.length > 0) {
      const botOverall = getBlindInfo(this._ante, this._blindIndex).overallIndex;
      if (!isCatchupPaused(this._playerOverallIndex, botOverall)) {
        for (const c of this._pausedIncomingCards) {
          this._deck.push({
            id: `bot_rc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            suit: c.suit,
            rank: c.rank,
            enhancement: null,
            fromRival: true,
          });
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
    this._deck.push({
      id: `bot_rc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      suit: card.suit,
      rank: card.rank,
      enhancement: null,
      fromRival: true,
    });
    this._emitState();
  }

  sendCurseToRival(curseInstance) {
    if (!this._running) return;
    this._queuedCurses.push(curseInstance);
    this._emitState();
  }

  notifyPlayerFinished() {
    this.stop();
  }

  _beginBlind() {
    const info = getBlindInfo(this._ante, this._blindIndex);
    const { active, remainingQueue } = activateCursesForBlind(this._queuedCurses);
    this._activeCurses = active;
    this._queuedCurses = remainingQueue;

    this._target = applyTargetCurses(info.baseTarget, this._activeCurses);
    this._score = 0;
    this._phase = 'blind';
    this._elapsedMs = 0;

    // Base blind clear time scaled slightly by curses + extra cards bloated into bot deck
    const baseSec =
      this._profile.minBlindSec +
      this._rng.next() * (this._profile.maxBlindSec - this._profile.minBlindSec);
    const curseDelayFactor = 1 + this._activeCurses.length * 0.18;
    const deckBloatFactor = 1 + Math.max(0, this._deck.length - 52) * 0.02;
    this._stepDurationMs = Math.round(baseSec * curseDelayFactor * deckBloatFactor * 1000);
  }

  _tick(dtMs) {
    if (!this._running || this._phase === 'done') return;

    this._elapsedMs += dtMs;

    if (this._phase === 'blind') {
      const ratio = Math.min(1, this._elapsedMs / this._stepDurationMs);
      // Stepwise score curve mimicking discrete hands being played
      const handProgress = Math.min(1, Math.floor(ratio * 4.2) / 4 + (ratio % 0.25) * 0.35);
      this._score = Math.min(this._target, Math.round(this._target * handProgress));

      if (ratio >= 1) {
        // Small realistic sudden-death risk if player slammed bot with 2 curses on Ante 4+
        const bustChance =
          this._ante >= 4 && this._activeCurses.length >= 2
            ? 0.09
            : this._ante >= 6 && this._activeCurses.length >= 1
              ? 0.04
              : 0;
        if (bustChance > 0 && this._rng.next() < bustChance) {
          this._phase = 'done';
          this._running = false;
          this.stop();
          this._emitState();
          this.emit('rival:finished', {
            won: false,
            reason: 'Rival busted on a cursed Blind!',
          });
          return;
        }

        this._score = this._target;
        this._onBlindCleared();
      }
      this._emitState();
    } else if (this._phase === 'shop') {
      if (this._elapsedMs >= this._stepDurationMs) {
        const next = getNextBlindPosition(this._ante, this._blindIndex);
        this._ante = next.ante;
        this._blindIndex = next.blindIndex;
        if (next.enteredNewAnte) {
          this.emit('rival:ante', { ante: this._ante });
        }
        this._beginBlind();
        this._emitState();
      }
    }
  }

  _onBlindCleared() {
    const currentInfo = getBlindInfo(this._ante, this._blindIndex);
    const next = getNextBlindPosition(this._ante, this._blindIndex);

    if (next.finishedRun) {
      this._phase = 'done';
      this._running = false;
      this.stop();
      this._emitState();
      this.emit('rival:finished', {
        won: true,
        reason: 'Rival beat Ante 8 Final Boss first!',
      });
      return;
    }

    // Card Send (1 of 10): bot occasionally removes a low-rank card from its deck and sends it
    if (this._deck.length > 20 && this._rng.next() < this._profile.cardSendChance) {
      const sample10 = this._rng.sample(this._deck, Math.min(10, this._deck.length));
      // Bot prefers sending its lowest-rank plain card
      sample10.sort((a, b) => a.rank - b.rank);
      const chosen = sample10[0];
      if (chosen) {
        this._deck = this._deck.filter((c) => c.id !== chosen.id);
        this.emit('rival:card', {
          card: stripCardForSend(chosen),
          senderOverallIndex: currentInfo.overallIndex,
        });
      }
    }

    // Enter simulated shop phase before next blind
    this._phase = 'shop';
    this._elapsedMs = 0;
    this._stepDurationMs = Math.round(
      this._profile.shopSec * (0.8 + this._rng.next() * 0.4) * 1000
    );

    // Curse Pack purchase during shop (slightly higher chance after Ante 1)
    const curseChance =
      this._ante === 1
        ? this._profile.curseSendChance * 0.65
        : this._profile.curseSendChance;
    if (this._rng.next() < curseChance) {
      const pickedCurse = this._rng.pick(CURSE_CATALOG);
      const suit = pickedCurse.needsSuit ? this._rng.pick(SUITS) : null;
      const instance = createCurseInstance(pickedCurse.id, suit);
      this.emit('rival:curse', { curse: instance });
    }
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
      deckSize: this._deck.length,
      activeCurses: this._activeCurses.slice(),
      queuedCurses: this._queuedCurses.slice(),
    });
  }
}
