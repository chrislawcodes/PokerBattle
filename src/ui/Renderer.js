/**
 * Mobile-first DOM Renderer for PokerBattle.
 *
 * Strictly zero-scroll at 390×844 portrait, strictly tap-driven (no hover states).
 * Cleanly separates UI modals (Joker inspector, Curse details, Deck viewer, Hands guide)
 * from core GameController state.
 */

import {
  RANK_LABEL,
  SUIT_META,
  SUITS,
  ENHANCEMENTS,
  formatCardShort,
} from '../engine/cards.js';
import {
  CURSE_PACK_TIERS,
  formatCurseLabel,
  formatCurseDetail,
} from '../engine/curses.js';
import { MAX_JOKERS, getJokerSellValue } from '../engine/jokers.js';
import { HAND_TYPES, getHandStats } from '../engine/poker.js';
import { getBlindInfo, getNextBlindPosition, MAX_ANTE } from '../engine/blinds.js';
import { BOT_SPEED_PROFILES } from '../net/BotRivalTransport.js';
import { MAX_SELECT, SHOP_REROLL_COST } from '../game/GameController.js';
import { sound } from '../audio/SoundEngine.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export class Renderer {
  constructor(controller, gameRoot, modalRoot) {
    this.ctrl = controller;
    this.gameRoot = gameRoot;
    this.modalRoot = modalRoot;

    // Local UI-only overlay state (never mutates core game rules)
    this.uiModal = null; // null | { type: 'joker', index } | { type: 'curses' } | { type: 'deck' } | { type: 'hands' } | { type: 'menu' } | { type: 'net' }
    this._activeToastId = null;
    this._toastTimer = null;
    this._prevScreen = null;
    this._prevBlindKey = null;
    this._prevHandIds = new Set();
    this._freshCardStagger = new Map();
    this._justBoughtJokerId = null;
    this._isActionTransition = false;
    this._suppressNextClick = false;
    this._animState = null;
    this._animTimers = [];

    this._bindDelegatedEvents();
    this._bindJokerDrag();
  }

  _clearAnimTimers() {
    for (const id of this._animTimers) clearTimeout(id);
    this._animTimers = [];
  }

  _captureRects(selector, keyAttr) {
    const map = new Map();
    this.gameRoot.querySelectorAll(selector).forEach((el) => {
      const key = el.getAttribute(keyAttr);
      if (key) map.set(key, el.getBoundingClientRect());
    });
    return map;
  }

  _playFlip(selector, keyAttr, firstRects, duration = 220) {
    if (!firstRects || firstRects.size === 0) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    this.gameRoot.querySelectorAll(selector).forEach((el) => {
      const key = el.getAttribute(keyAttr);
      const first = key ? firstRects.get(key) : null;
      if (!first || typeof el.animate !== 'function') return;
      const last = el.getBoundingClientRect();
      const dx = first.left - last.left;
      const dy = first.top - last.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      const targetTransform = el.style.transform || '';
      el.animate(
        [
          { transform: `translate3d(${dx}px, ${dy}px, 0) ${targetTransform}`.trim() },
          { transform: targetTransform || 'translate3d(0, 0, 0)' },
        ],
        {
          duration,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        }
      );
    });
  }

  _startScoringAnimation(breakdown, sourceRects = null) {
    this._clearAnimTimers();
    if (!breakdown) {
      this.ctrl.finishScoringAnimation();
      return;
    }

    const events = breakdown.events || [];
    this._animState = {
      breakdown,
      liveChips: breakdown.baseChips,
      liveMult: breakdown.baseMult,
      displayScore: breakdown.preScore,
      activeCardId: null,
      activeJokerIndex: -1,
      activePopLabel: '',
      activePopKind: 'chips',
      slammed: false,
      sweeping: false,
      fromFlip: Boolean(sourceRects && sourceRects.size > 0),
      isBig:
        breakdown.totalScore >= Math.max(250, this.ctrl.state.targetScore * 0.35) ||
        breakdown.totalScore >= 1000,
    };

    // Initial stage render (launches played cards directly from their hand positions!)
    this.render(this.ctrl.state);
    if (sourceRects && sourceRects.size > 0) {
      this._playFlip('.stage-card', 'data-card-id', sourceRects, 230);
    }

    // Keep total animation snappy (~0.55s–0.85s max) so 2P race speed stays crisp
    const stepMs = Math.max(65, Math.min(125, Math.floor(580 / Math.max(1, events.length))));

    events.forEach((ev, idx) => {
      const t = setTimeout(() => {
        if (!this._animState) return;
        if (ev.deltaChips) this._animState.liveChips = Math.round(this._animState.liveChips + ev.deltaChips);
        if (ev.deltaMult) this._animState.liveMult = Math.round((this._animState.liveMult + ev.deltaMult) * 10) / 10;
        if (ev.xMult && ev.xMult !== 1) {
          this._animState.liveMult = Math.round(this._animState.liveMult * ev.xMult * 10) / 10;
        }

        this._animState.activeCardId = ev.cardId || null;
        this._animState.activeJokerIndex = typeof ev.jokerIndex === 'number' ? ev.jokerIndex : -1;
        this._animState.activePopLabel = ev.label || '';

        if (ev.type === 'card_cursed') {
          this._animState.activePopKind = 'curse';
          sound.cursedZero();
        } else if (ev.xMult && ev.xMult !== 1) {
          this._animState.activePopKind = 'xmult';
          sound.multTick(idx, true);
        } else if (ev.deltaMult) {
          this._animState.activePopKind = 'mult';
          sound.multTick(idx, false);
        } else {
          this._animState.activePopKind = 'chips';
          sound.chipTick(idx);
        }

        this._patchScoringAnimDom();
      }, 110 + idx * stepMs);
      this._animTimers.push(t);
    });

    // Slam total score into counter
    const slamAt = 130 + events.length * stepMs;
    this._animTimers.push(
      setTimeout(() => {
        if (!this._animState) return;
        this._animState.liveChips = breakdown.finalChips;
        this._animState.liveMult = breakdown.finalMult;
        this._animState.displayScore = breakdown.postScore;
        this._animState.activeCardId = null;
        this._animState.activeJokerIndex = -1;
        this._animState.slammed = true;
        sound.handImpact(this._animState.isBig);
        this._patchScoringAnimDom();

        if (this._animState.isBig) {
          const shell = document.getElementById('app-shell');
          if (shell) {
            shell.classList.remove('is-big-shake');
            void shell.offsetWidth;
            shell.classList.add('is-big-shake');
          }
        }
      }, slamAt)
    );

    // Sweep played cards smoothly off to discard pile right before dealing replacements
    this._animTimers.push(
      setTimeout(() => {
        if (!this._animState) return;
        this._animState.sweeping = true;
        const row = this.gameRoot.querySelector('.stage-cards-row');
        if (row) row.classList.add('is-sweeping-out');
      }, slamAt + 145)
    );

    // Finish animation and execute pending Blind outcome (redraw / Card Send / Sudden Death)
    this._animTimers.push(
      setTimeout(() => {
        this._finishScoringAnimation();
      }, slamAt + 310)
    );
  }

  _finishScoringAnimation() {
    if (!this._animState && !this.ctrl.state.isScoringAnim) return;
    this._clearAnimTimers();
    this._animState = null;
    this.ctrl.finishScoringAnimation();
  }

  _patchScoringAnimDom() {
    const anim = this._animState;
    if (!anim) return;

    // Update formula chips/mult/result live
    const chipEl = this.gameRoot.querySelector('.formula-bar .chip-box');
    const multEl = this.gameRoot.querySelector('.formula-bar .mult-box');
    const resEl = this.gameRoot.querySelector('.formula-bar .math-result');
    if (chipEl) {
      chipEl.textContent = String(anim.liveChips);
      chipEl.classList.remove('is-tick-pop');
      void chipEl.offsetWidth;
      chipEl.classList.add('is-tick-pop');
    }
    if (multEl) {
      multEl.textContent = String(anim.liveMult);
      multEl.classList.remove('is-tick-pop');
      void multEl.offsetWidth;
      multEl.classList.add('is-tick-pop');
    }
    if (resEl && anim.slammed) {
      resEl.textContent = `=${anim.breakdown.totalScore.toLocaleString()}`;
      resEl.classList.add('is-tick-pop');
    }

    // Update score counter & bar when slammed
    if (anim.slammed) {
      const scoreEl = this.gameRoot.querySelector('.score-big');
      const fillEl = this.gameRoot.querySelector('.score-fill');
      const pct = Math.min(
        100,
        Math.round((anim.displayScore / Math.max(1, this.ctrl.state.targetScore)) * 100)
      );
      if (scoreEl) {
        scoreEl.textContent = anim.displayScore.toLocaleString();
        scoreEl.classList.add('is-score-slam');
      }
      if (fillEl) fillEl.style.width = `${pct}%`;
    }

    // Highlight active played card on scoring stage
    this.gameRoot.querySelectorAll('.stage-card').forEach((el) => {
      const isHit = anim.activeCardId && el.dataset.cardId === anim.activeCardId;
      el.classList.toggle('is-scoring-pop', Boolean(isHit));
      const pop = el.querySelector('.score-float-pop');
      if (pop) {
        pop.textContent = isHit ? anim.activePopLabel : '';
        pop.className = `score-float-pop ${isHit ? `is-visible kind-${anim.activePopKind}` : ''}`;
      }
    });

    // Highlight active Joker slot
    this.gameRoot.querySelectorAll('.joker-slot.is-filled').forEach((el) => {
      const idx = Number(el.dataset.index);
      const isHit = anim.activeJokerIndex === idx;
      el.classList.toggle('is-scoring-pop', isHit);
      const pop = el.querySelector('.joker-float-pop');
      if (pop) {
        pop.textContent = isHit ? anim.activePopLabel : '';
        pop.className = `joker-float-pop ${isHit ? `is-visible kind-${anim.activePopKind}` : ''}`;
      }
    });
  }

  _patchSelectionDom(state) {
    if (state.screen === 'PLAYING' && !this._animState) {
      const fan = this.gameRoot.querySelector('.hand-fan');
      if (!fan) return false;

      // Toggle selection in-place on existing card DOM nodes so CSS spring raise/lower runs!
      fan.querySelectorAll('.playing-card').forEach((el) => {
        const cid = el.dataset.cardId;
        const selected = state.selectedIds.has(cid);
        el.classList.remove('is-dealing');
        el.classList.toggle('is-selected', selected);
        el.setAttribute('aria-pressed', String(selected));
      });

      // Patch live poker hand preview in .formula-bar
      const existingFormula = this.gameRoot.querySelector('.formula-bar');
      if (existingFormula) {
        const preview = this.ctrl.getSelectedPreview();
        const tpl = document.createElement('template');
        tpl.innerHTML = this._renderFormulaBar(state, preview).trim();
        if (tpl.content.firstElementChild) {
          existingFormula.replaceWith(tpl.content.firstElementChild);
        }
      }

      // Patch hand count / Clear button row
      const selCount = state.selectedIds.size;
      const metaRow = this.gameRoot.querySelector('.hand-meta-row');
      if (metaRow) {
        metaRow.innerHTML = `
          <span>Tap cards to select (<span class="hand-select-count">${selCount}/${MAX_SELECT}</span>)</span>
          ${
            selCount > 0
              ? `<button id="btn-clear-sel" class="clear-sel-btn" data-action="clear-selection">Clear</button>`
              : `<span>${state.hand.length} in hand</span>`
          }
        `;
      }

      // Patch Play Hand and Discard buttons
      const playBtn = this.gameRoot.querySelector('#btn-play-hand');
      if (playBtn) {
        playBtn.disabled = selCount === 0 || state.handsLeft <= 0;
        const sub = playBtn.querySelector('.btn-sub-label');
        if (sub) sub.textContent = selCount > 0 ? `${selCount} card${selCount > 1 ? 's' : ''}` : 'Select 1–5';
      }

      const discardBtn = this.gameRoot.querySelector('#btn-discard');
      if (discardBtn) {
        discardBtn.disabled = selCount === 0 || state.discardsLeft <= 0;
      }

      return true;
    }

    if (state.screen === 'CARD_SEND' && state.cardSend) {
      const grid = this.gameRoot.querySelector('.card-send-grid');
      if (!grid) return false;
      const selId = state.cardSend.selectedCardId;
      grid.querySelectorAll('.send-card-cell').forEach((el) => {
        const isSel = el.dataset.cardId === selId;
        el.classList.toggle('is-selected', isSel);
        el.setAttribute('aria-selected', String(isSel));
      });
      const confirmBtn = this.gameRoot.querySelector('#btn-confirm-send');
      if (confirmBtn) {
        const chosen = state.cardSend.cards.find((c) => c.id === selId) || null;
        confirmBtn.disabled = !chosen;
        confirmBtn.textContent = chosen ? `Send ${formatCardShort(chosen)} → Rival` : 'Tap 1 Card';
      }
      return true;
    }

    return false;
  }

  render(state, meta = {}) {
    // Auto-clear transient toast after 3.2s + play incoming event SFX
    const newestAlert = state.alerts[0] || null;
    if (newestAlert && newestAlert.id !== this._activeToastId) {
      this._activeToastId = newestAlert.id;
      if (newestAlert.kind === 'curse') sound.curseIncoming();
      else if (newestAlert.kind === 'bonus') sound.speedBonus();
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => {
        const el = this.gameRoot.querySelector('.alert-toast');
        if (el) el.remove();
      }, 3200);
    }

    // Screen transition SFX & reset hand deal tracking on screen/blind changes
    const blindKey = `${state.seed}_${state.ante}_${state.blindIndex}`;
    if (state.screen !== this._prevScreen || (state.screen === 'PLAYING' && blindKey !== this._prevBlindKey)) {
      if (state.screen !== 'PLAYING' || blindKey !== this._prevBlindKey) {
        this._prevHandIds = new Set();
      }
      if (state.screen === 'CARD_SEND') {
        sound.blindCleared();
      } else if (state.screen === 'GAME_OVER') {
        this._clearAnimTimers();
        this._animState = null;
        if (state.gameOver?.won) sound.blindCleared();
        else sound.suddenDeath();
      } else if (state.screen === 'TITLE') {
        this._clearAnimTimers();
        this._animState = null;
      }
      this._prevScreen = state.screen;
      this._prevBlindKey = blindKey;
    }

    // Fast-path: periodic rival bar progress ticks update ONLY the top rival bar
    // (and the Rival Scout sheet if currently open) so cards & drag gestures stay undisturbed.
    if (meta.rivalOnly && state.screen !== 'TITLE' && state.screen !== 'GAME_OVER') {
      const existingBar = this.gameRoot.querySelector('.rival-bar');
      if (existingBar) {
        const tpl = document.createElement('template');
        tpl.innerHTML = this._renderRivalBar(state).trim();
        const nextBar = tpl.content.firstElementChild;
        if (nextBar) {
          existingBar.replaceWith(nextBar);
          if (this.uiModal && this.uiModal.type === 'rival') {
            this._renderModal(state);
          }
          return;
        }
      }
    }

    // Fast-path: card select/deselect patches existing card nodes in place so CSS spring
    // raise/lower transitions actually animate smoothly instead of rebuilding innerHTML.
    if (meta.selectionOnly && this._patchSelectionDom(state)) {
      return;
    }

    // Identify newly dealt cards for staggered deal-in animation
    this._freshCardStagger = new Map();
    if (state.screen === 'PLAYING' && !this._animState) {
      let freshIdx = 0;
      for (const card of state.hand) {
        if (!this._prevHandIds.has(card.id)) {
          this._freshCardStagger.set(card.id, freshIdx++);
        }
      }
      this._prevHandIds = new Set(state.hand.map((c) => c.id));
    }

    if (state.screen === 'TITLE') {
      this.uiModal = null;
      this.gameRoot.innerHTML = this._renderTitle(state);
    } else if (state.screen === 'PLAYING') {
      this.gameRoot.innerHTML =
        this._renderRivalBar(state) +
        this._renderToast(state) +
        this._renderPlayScreen(state);
    } else if (state.screen === 'CARD_SEND') {
      this.uiModal = null;
      this.gameRoot.innerHTML =
        this._renderRivalBar(state) +
        this._renderToast(state) +
        this._renderCardSendScreen(state);
    } else if (state.screen === 'SHOP') {
      this.gameRoot.innerHTML =
        this._renderRivalBar(state) +
        this._renderToast(state) +
        this._renderShopScreen(state);
    } else if (state.screen === 'GAME_OVER') {
      this.uiModal = null;
      this.gameRoot.innerHTML = this._renderGameOver(state);
    }

    this._justBoughtJokerId = null;
    this._renderModal(state);
  }

  _renderToast(state) {
    const alert = state.alerts[0];
    if (!alert || Date.now() - alert.ts > 3200) return '';
    return `
      <div class="alert-toast">
        <div class="alert-pill kind-${escapeHtml(alert.kind)}">${escapeHtml(alert.text)}</div>
      </div>
    `;
  }

  /* ========================================================================
     TITLE SCREEN (Solo vs Bot & 2P Live Race via PeerJS)
     ======================================================================== */
  _renderTitle(state) {
    const speeds = Object.values(BOT_SPEED_PROFILES);
    const isP2P = state.mode === 'p2p';
    const p2p = state.p2p || { status: 'idle', detail: '', roomCode: state.seed };
    const inLobby =
      isP2P && ['opening', 'waiting', 'connecting', 'error', 'disconnected'].includes(p2p.status);

    return `
      <section class="title-screen" aria-label="Start Screen">
        <div class="title-hero">
          <div class="title-suits" aria-hidden="true">
            <span class="s-spade">♠</span>
            <span class="s-heart">♥</span>
            <span class="s-club">♣</span>
            <span class="s-diamond">♦</span>
          </div>
          <h1>POKER<span class="title-accent">BATTLE</span></h1>
          <p class="title-subtitle">
            2-player Balatro race to Ante ${MAX_ANTE}. Fail any Blind and it's sudden death.
          </p>
        </div>

        <div class="title-card">
          <div class="mode-tabs" role="tablist" aria-label="Game Mode">
            <button
              id="mode-bot"
              class="mode-tab ${!isP2P ? 'is-active' : ''}"
              data-action="set-mode"
              data-mode="bot"
              role="tab"
              aria-selected="${!isP2P}"
            >🤖 Solo vs Bot</button>
            <button
              id="mode-p2p"
              class="mode-tab ${isP2P ? 'is-active' : ''}"
              data-action="set-mode"
              data-mode="p2p"
              role="tab"
              aria-selected="${isP2P}"
            >⚡ 2P Live Race</button>
          </div>

          ${
            !isP2P
              ? `
            <div>
              <div class="field-label">
                <span>Shared 6-Char Seed</span>
                <span>Identical Deck &amp; Shop</span>
              </div>
              <div class="seed-row">
                <input
                  id="seed-input"
                  class="seed-input"
                  type="text"
                  maxlength="6"
                  value="${escapeHtml(state.seed)}"
                  autocomplete="off"
                  spellcheck="false"
                  aria-label="Game Seed"
                />
                <button
                  id="btn-random-seed"
                  class="btn btn-ghost seed-btn"
                  data-action="random-seed"
                  aria-label="Randomize Seed"
                >🎲</button>
              </div>
            </div>

            <div>
              <div class="field-label">
                <span>Rival Bot Speed</span>
                <span>Simulated Opponent</span>
              </div>
              <div class="speed-grid" role="radiogroup" aria-label="Bot Speed">
                ${speeds
                  .map(
                    (p) => `
                    <button
                      id="speed-${p.id}"
                      class="speed-option ${state.botSpeed === p.id ? 'is-active' : ''}"
                      data-action="set-speed"
                      data-speed="${p.id}"
                      aria-pressed="${state.botSpeed === p.id}"
                    >
                      <span class="speed-name">${escapeHtml(p.label)}</span>
                      <span class="speed-sub">${p.id === 'chill' ? 'Relaxed' : p.id === 'normal' ? 'Balanced' : 'Pressure'}</span>
                    </button>
                  `
                  )
                  .join('')}
              </div>
            </div>

            <div class="rules-mini">
              <div class="rule-chip">
                <strong>Card Send (1 of 10)</strong>
                Thin 1 card after a Blind &amp; stuff it in Rival's deck.
              </div>
              <div class="rule-chip">
                <strong>Curse Packs</strong>
                Send Blindfold, Tax, Jammed Slot &amp; more.
              </div>
              <div class="rule-chip">
                <strong>+$3 Speed Bonus</strong>
                First player to enter each Ante pockets $3.
              </div>
              <div class="rule-chip">
                <strong>Catch-Up Shield</strong>
                1 Ante behind pauses incoming Rival cards.
              </div>
            </div>
          `
              : inLobby
                ? `
            <div class="p2p-lobby-box ${p2p.status === 'error' ? 'is-error' : ''}">
              <div class="field-label" style="margin:0; width:100%; justify-content:center;">
                <span>${p2p.role === 'host' ? 'Share Room Code With Rival' : 'Joining Room'}</span>
              </div>
              <div class="p2p-room-code">${escapeHtml(p2p.roomCode || state.seed)}</div>
              <div class="p2p-status-pill ${p2p.status === 'error' ? 'is-error' : ''}">
                ${p2p.status === 'error' ? '⚠️ Connection Blocked' : p2p.status === 'waiting' ? '📡 Waiting for Rival...' : '🔄 Connecting P2P...'}
              </div>
              <p class="p2p-detail-text">${escapeHtml(p2p.detail)}</p>
              ${
                p2p.role === 'host' && p2p.status !== 'error'
                  ? `<button id="btn-copy-invite" class="btn btn-emerald btn-phase" style="width:100%;" data-action="copy-invite">
                      ${this._copiedInvite ? '✓ Invite Link Copied!' : '📋 Share / Copy Invite Link'}
                    </button>`
                  : ''
              }
            </div>
            <div class="p2p-btn-row">
              <button id="btn-cancel-lobby" class="btn btn-ghost btn-shop-foot" data-action="cancel-p2p">
                Back
              </button>
              ${
                p2p.status === 'error'
                  ? `<button id="btn-retry-p2p" class="btn btn-gold btn-shop-foot" data-action="${p2p.role === 'host' ? 'host-p2p' : 'join-p2p'}">
                      Retry
                    </button>`
                  : `<button id="btn-copy-code" class="btn btn-ghost btn-shop-foot" data-action="copy-invite">
                      Copy Link
                    </button>`
              }
            </div>
          `
                : `
            ${
              p2p.isInviteLink
                ? `<div class="p2p-invite-note">Invite link detected! Tap <strong>Join Room</strong> below to start.</div>`
                : ''
            }
            <div>
              <div class="field-label">
                <span>6-Char Room Code (Shared Seed)</span>
                <span>No Login Needed</span>
              </div>
              <div class="seed-row">
                <input
                  id="seed-input"
                  class="seed-input"
                  type="text"
                  maxlength="6"
                  value="${escapeHtml(state.seed)}"
                  autocomplete="off"
                  spellcheck="false"
                  aria-label="Room Code"
                />
                <button
                  id="btn-random-seed"
                  class="btn btn-ghost seed-btn"
                  data-action="random-seed"
                  aria-label="Randomize Room Code"
                >🎲</button>
              </div>
            </div>

            <div class="p2p-btn-row">
              <button id="btn-host-room" class="btn ${p2p.isInviteLink ? 'btn-ghost' : 'btn-gold'} btn-phase" data-action="host-p2p">
                Host Room
              </button>
              <button id="btn-join-room" class="btn ${p2p.isInviteLink ? 'btn-emerald' : 'btn-play'} btn-phase" data-action="join-p2p">
                Join Room
              </button>
            </div>

            <div class="rules-mini">
              <div class="rule-chip">
                <strong>Direct PeerJS P2P</strong>
                Host shares a link; Guest taps to race live on the same seed.
              </div>
              <div class="rule-chip">
                <strong>Cellular Diagnostics</strong>
                Tap the live ping badge in-game to inspect Wi-Fi/Cell NAT path.
              </div>
            </div>
          `
          }
        </div>

        <div class="title-cta-wrap">
          ${
            !isP2P
              ? `
            <button id="btn-start-race" class="btn btn-gold btn-start" data-action="start-match">
              Deal &amp; Start Race
            </button>
            <div class="title-footer-note">
              Seed URL (?seed=${escapeHtml(state.seed)}) · Zero-scroll mobile layout
            </div>
          `
              : `
            <div class="title-footer-note">
              Invite URL: ?room=${escapeHtml(state.seed)} · Direct WebRTC P2P (zero server)
            </div>
          `
          }
        </div>
      </section>
    `;
  }

  /* ========================================================================
     1. TOP BAR — RIVAL PROGRESS TRACKER
     ======================================================================== */
  _renderRivalBar(state) {
    const r = state.rival;
    const pct = Math.round((r.progress || 0) * 100);
    const totalIncomingCurses = state.activeCurses.length + state.queuedCurses.length;
    const scoreTxt =
      r.phase === 'shop'
        ? 'IN SHOP'
        : `${r.score.toLocaleString()}/${r.target.toLocaleString()}`;
    const isP2P = state.mode === 'p2p';
    const p2pOk = state.p2p?.status === 'connected';
    const pingTxt =
      p2pOk && state.p2p?.pingMs != null
        ? `${state.p2p.pingMs}ms`
        : p2pOk
          ? 'P2P'
          : 'OFF';

    const rivalJokers = Array.isArray(r.jokers) ? r.jokers : [];
    const jokerMiniHtml =
      rivalJokers.length > 0
        ? `<span class="rival-joker-icons" title="Rival Jokers">${rivalJokers.map((j) => j.icon).join('')}</span>`
        : `<span class="rival-pos-sub">🃏${r.deckSize}</span>`;

    const lastPlay = r.lastPlay;
    const lastPlayFresh = lastPlay && Date.now() - (lastPlay.ts || 0) < 6500;
    const activityPill =
      r.phase === 'shop'
        ? `<span class="rival-activity-pill is-shop">SHOP</span>`
        : lastPlayFresh && lastPlay.kind === 'hand'
          ? `<span class="rival-activity-pill is-hand">${escapeHtml(lastPlay.label)}</span>`
          : lastPlayFresh && lastPlay.kind === 'discard'
            ? `<span class="rival-activity-pill is-discard">${escapeHtml(lastPlay.label)}</span>`
            : `<span class="rival-activity-pill">${r.handsLeft ?? 4}H</span>`;

    return `
      <header class="rival-bar" aria-label="Rival Progress Tracker">
        <div class="rival-top-row">
          <button
            id="btn-scout-rival"
            class="rival-identity rival-scout-btn"
            data-action="open-rival"
            aria-label="Inspect Rival Jokers and Recent Hands"
          >
            <span class="rival-tag">${isP2P ? 'LIVE' : 'RIVAL'}</span>
            <span class="rival-pos">A${r.ante}/${MAX_ANTE} · ${escapeHtml(r.blindName)}</span>
            ${jokerMiniHtml}
            <span class="rival-scout-caret">▾</span>
          </button>
          <div class="rival-badges">
            ${
              isP2P
                ? `<button id="btn-p2p-diag" class="mini-pill ${p2pOk ? 'is-p2p-ok' : 'is-p2p-bad'}" data-action="open-net" aria-label="Connection Diagnostics">${p2pOk ? '🟢' : '🔴'} ${pingTxt}</button>`
                : ''
            }
            ${
              state.catchupActive
                ? `<button id="btn-catchup-info" class="mini-pill is-shield" data-action="open-curses">🛡️ ${state.pausedIncomingCards.length > 0 ? state.pausedIncomingCards.length : 'SHIELD'}</button>`
                : ''
            }
            <button
              id="btn-curse-alerts"
              class="mini-pill ${totalIncomingCurses > 0 ? 'is-curse' : ''}"
              data-action="open-curses"
              aria-label="Inspect Active and Queued Curses"
            >
              ☠️ ${state.activeCurses.length}${state.queuedCurses.length > 0 ? `+${state.queuedCurses.length}` : ''}
            </button>
            <button
              id="btn-mute-toggle"
              class="mini-pill"
              data-action="toggle-mute"
              aria-label="${sound.isMuted() ? 'Unmute Sound' : 'Mute Sound'}"
            >${sound.isMuted() ? '🔇' : '🔊'}</button>
          </div>
        </div>
        <button class="rival-progress-row rival-progress-btn" data-action="open-rival" aria-label="Scout Rival Progress">
          <div class="rival-track" aria-hidden="true">
            <div class="rival-fill ${r.phase === 'shop' ? 'is-shop' : ''}" style="width:${pct}%"></div>
          </div>
          ${activityPill}
          <span class="rival-score-txt">${scoreTxt}</span>
        </button>
      </header>
    `;
  }

  /* ========================================================================
     2-4. MAIN PLAY SCREEN (Portrait vertical stack / Landscape 2-column grid)
     ======================================================================== */
  _renderPlayScreen(state) {
    const anim = this._animState;
    const shownScore = anim ? anim.displayScore : state.currentScore;
    const scorePct = Math.min(100, Math.round((shownScore / Math.max(1, state.targetScore)) * 100));
    const isBoss = state.blindIndex === 2;
    const hasTax = state.targetScore > state.baseTarget;
    const preview = anim ? null : this.ctrl.getSelectedPreview();
    const cursedSuits = new Set(this.ctrl.getActiveCursedSuitsForCurrentHand());
    const selCount = state.selectedIds.size;

    return `
      <div class="play-layout">
        <section class="play-main" aria-label="Tabletop">
          <div class="play-left-col">
            <!-- Scoreboard & Active Curses -->
            <div class="scoreboard-panel">
              <div class="blind-header">
                <div class="blind-badge ${isBoss ? 'is-boss' : ''}">
                  <span class="ante-tag">ANTE ${state.ante}/${MAX_ANTE}</span>
                  <span>${escapeHtml(state.blindName)}</span>
                </div>
                <div class="target-chip">
                  ${hasTax ? `<span class="tax-tag">+TAX</span>` : ''}
                  <span>GOAL</span>
                  <span class="target-num">${state.targetScore.toLocaleString()}</span>
                </div>
              </div>

              <div class="score-row">
                <div class="score-big">${shownScore.toLocaleString()}</div>
                <div class="score-bar-wrap">
                  <div class="score-track">
                    <div class="score-fill" style="width:${scorePct}%"></div>
                  </div>
                  <div class="score-pct-row">
                    <span>${scorePct}% CLEARED</span>
                    <span>SEED ${escapeHtml(state.seed)}</span>
                  </div>
                </div>
              </div>

              ${this._renderActiveCurseStrip(state)}
              ${this._renderFormulaBar(state, preview)}
            </div>

            <!-- Stats Strip -->
            <div class="stats-strip">
              <div class="stat-tile">
                <span class="stat-k">Hands</span>
                <span class="stat-v c-hands">${state.handsLeft}</span>
              </div>
              <div class="stat-tile">
                <span class="stat-k">Discards</span>
                <span class="stat-v c-discards">${state.discardsLeft}</span>
              </div>
              <div class="stat-tile">
                <span class="stat-k">Cash</span>
                <span class="stat-v c-cash">$${state.cash}</span>
              </div>
              <button id="btn-view-deck" class="stat-tile is-btn" data-action="open-deck" aria-label="View Deck">
                <span class="stat-k">Deck</span>
                <span class="stat-v c-deck">${state.drawPile.length}/${state.deck.length}</span>
              </button>
            </div>
          </div>

          <div class="play-right-col">
            <!-- 5 Joker Slots -->
            <div class="joker-tray" aria-label="Active Jokers">
              ${this._renderJokerSlots(state)}
            </div>

            <!-- Hand of Cards (+ Scoring Stage Overlay) -->
            <div class="hand-zone" aria-label="Your Hand">
              <div class="hand-meta-row">
                <span>Tap cards to select (<span class="hand-select-count">${selCount}/${MAX_SELECT}</span>)</span>
                ${
                  selCount > 0
                    ? `<button id="btn-clear-sel" class="clear-sel-btn" data-action="clear-selection">Clear</button>`
                    : `<span>${state.hand.length} in hand</span>`
                }
              </div>
              <div class="hand-fan ${anim ? 'is-dimmed' : ''}">
                ${state.hand
                  .map((card, idx) => this._renderHandCard(card, idx, state, cursedSuits))
                  .join('')}
              </div>
              ${anim ? this._renderScoringStage(anim) : ''}
            </div>

            <!-- Bottom Action Bar -->
            <footer class="bottom-bar" aria-label="Controls">
              <div class="action-primary-row">
                <button
                  id="btn-play-hand"
                  class="btn btn-play btn-big-action"
                  data-action="play-hand"
                  ${selCount === 0 || state.handsLeft <= 0 || Boolean(anim) ? 'disabled' : ''}
                >
                  <span>Play Hand</span>
                  <span class="btn-sub-label">${selCount > 0 ? `${selCount} card${selCount > 1 ? 's' : ''}` : 'Select 1–5'}</span>
                </button>
                <button
                  id="btn-discard"
                  class="btn btn-discard btn-big-action"
                  data-action="discard-hand"
                  ${selCount === 0 || state.discardsLeft <= 0 || Boolean(anim) ? 'disabled' : ''}
                >
                  <span>Discard</span>
                  <span class="btn-sub-label">${state.discardsLeft} left</span>
                </button>
              </div>
              <div class="action-util-row">
                <button id="btn-sort-toggle" class="btn btn-ghost btn-util" data-action="toggle-sort">
                  Sort: ${state.sortMode === 'rank' ? 'Rank' : 'Suit'}
                </button>
                <button id="btn-hands-guide" class="btn btn-ghost btn-util" data-action="open-hands">
                  Hands Lv
                </button>
                <button id="btn-menu" class="btn btn-ghost btn-util" data-action="open-menu">
                  Menu
                </button>
              </div>
            </footer>
          </div>
        </section>
      </div>
    `;
  }

  _renderScoringStage(anim) {
    const bd = anim.breakdown;
    return `
      <div class="scoring-stage" data-action="skip-anim" aria-label="Scoring Hand">
        <div class="stage-cards-row ${anim.sweeping ? 'is-sweeping-out' : ''}">
          ${bd.playedCards
            .map((card, i) => {
              const suitMeta = SUIT_META[card.suit];
              const enh = card.enhancement ? ENHANCEMENTS[card.enhancement] : null;
              const isScoring = bd.scoringIds && bd.scoringIds.has(card.id);
              return `
                <div
                  class="playing-card stage-card suit-${card.suit} ${enh ? `enh-${enh.id}` : ''} ${isScoring ? '' : 'is-nonscoring'} ${anim.fromFlip ? 'is-flip-launch' : ''}"
                  style="--stage-delay:${i * 36}ms;"
                  data-card-id="${escapeHtml(card.id)}"
                >
                  <span class="score-float-pop"></span>
                  <div class="card-corner">
                    <span class="card-rank">${RANK_LABEL[card.rank]}</span>
                    <span class="card-suit-sm">${suitMeta.symbol}</span>
                  </div>
                  <span class="card-center-suit" aria-hidden="true">${suitMeta.symbol}</span>
                </div>
              `;
            })
            .join('')}
        </div>
        <div class="stage-skip-hint">Tap anywhere to fast-forward</div>
      </div>
    `;
  }

  _renderActiveCurseStrip(state) {
    if (state.activeCurses.length === 0 && state.queuedCurses.length === 0) {
      return '';
    }
    return `
      <div class="active-curses-row">
        ${state.activeCurses
          .map((c) => {
            const firstHandOnly = c.id === 'jammed_slot' || c.id === 'cursed_suit';
            const spent = firstHandOnly && state.handsPlayedThisBlind > 0;
            return `
              <button class="curse-chip ${spent ? 'is-spent' : ''}" data-action="open-curses">
                <span>${c.icon}</span>
                <span>${escapeHtml(formatCurseLabel(c))}</span>
              </button>
            `;
          })
          .join('')}
        ${
          state.queuedCurses.length > 0
            ? `<button class="curse-queue-chip" data-action="open-curses">NEXT: +${state.queuedCurses.length} ☠️</button>`
            : ''
        }
      </div>
    `;
  }

  _renderFormulaBar(state, preview) {
    const anim = this._animState;
    if (anim) {
      const bd = anim.breakdown;
      return `
        <div class="formula-bar is-scoring-live">
          <div class="formula-hand">
            <span class="formula-name">${escapeHtml(bd.shortName)}</span>
            <span class="formula-lvl">Lv.${bd.level}</span>
            ${bd.cashLost > 0 ? `<span class="tax-tag">-$${bd.cashLost}</span>` : ''}
          </div>
          <div class="formula-math">
            <span class="chip-box">${anim.liveChips}</span>
            <span class="math-x">×</span>
            <span class="mult-box">${anim.liveMult}</span>
            <span class="math-result">${anim.slammed ? `=${bd.totalScore.toLocaleString()}` : ''}</span>
          </div>
        </div>
      `;
    }

    if (preview) {
      return `
        <div class="formula-bar">
          <div class="formula-hand">
            <span class="formula-name">${escapeHtml(preview.handName)}</span>
            <span class="formula-lvl">Lv.${preview.level}</span>
          </div>
          <div class="formula-math">
            <span class="chip-box">${preview.chips}</span>
            <span class="math-x">×</span>
            <span class="mult-box">${preview.mult}</span>
          </div>
        </div>
      `;
    }

    const last = state.lastScoreBreakdown;
    if (last) {
      return `
        <div class="formula-bar">
          <div class="formula-hand">
            <span class="formula-name">Last: ${escapeHtml(last.shortName)}</span>
            ${last.cashLost > 0 ? `<span class="tax-tag">-$${last.cashLost}</span>` : ''}
          </div>
          <div class="formula-math">
            <span class="chip-box">${last.finalChips}</span>
            <span class="math-x">×</span>
            <span class="mult-box">${last.finalMult}</span>
            <span class="math-result">=${last.totalScore.toLocaleString()}</span>
          </div>
        </div>
      `;
    }

    return `
      <div class="formula-bar">
        <div class="formula-idle">
          <span>Tap cards below to build a poker hand</span>
          <span>4H / 3D</span>
        </div>
      </div>
    `;
  }

  _renderJokerSlots(state) {
    const slots = [];
    for (let i = 0; i < MAX_JOKERS; i++) {
      const joker = state.jokers[i];
      if (!joker) {
        slots.push(`<div class="joker-slot is-empty" data-slot-index="${i}">Joker ${i + 1}</div>`);
        continue;
      }
      const isJammed =
        state.screen === 'PLAYING' &&
        state.handsPlayedThisBlind === 0 &&
        state.jammedJokerIndex === i;
      const isNew = this._justBoughtJokerId && this._justBoughtJokerId === joker.id;
      slots.push(`
        <button
          id="joker-slot-${i}"
          class="joker-slot is-filled rarity-${joker.rarity} ${isJammed ? 'is-jammed' : ''} ${isNew ? 'is-joker-enter' : ''}"
          style="--joker-idle-delay:${(i * 0.42).toFixed(2)}s;"
          data-action="inspect-joker"
          data-index="${i}"
          data-joker-id="${escapeHtml(joker.id)}"
          aria-label="${escapeHtml(joker.name)}"
        >
          <span class="joker-float-pop"></span>
          <span class="joker-icon">${joker.icon}</span>
          <span class="joker-name">${escapeHtml(joker.name)}</span>
          <span class="joker-badge">${escapeHtml(joker.badge)}</span>
          ${
            isJammed
              ? `<div class="joker-jam-overlay"><span>🔒</span><span>JAMMED</span></div>`
              : ''
          }
        </button>
      `);
    }
    return slots.join('');
  }

  _renderHandCard(card, idx, state, cursedSuits) {
    const isSelected = state.selectedIds.has(card.id);
    const isFaceDown = state.faceDownIds.has(card.id);
    const total = state.hand.length;
    const mid = (total - 1) / 2;
    const offset = idx - mid;
    const rot = (offset * 1.35).toFixed(1);
    const archY = Math.round(Math.abs(offset) * Math.abs(offset) * 0.75);
    const fanTransform = `translateY(${archY}px) rotate(${rot}deg)`;
    const dealOrder = this._freshCardStagger.has(card.id)
      ? this._freshCardStagger.get(card.id)
      : -1;
    const dealClass = dealOrder >= 0 ? 'is-dealing' : '';
    const cardStyle =
      dealOrder >= 0
        ? `--fan-transform:${fanTransform}; --deal-delay:${dealOrder * 32}ms; z-index:${idx + 1};`
        : `--fan-transform:${fanTransform}; z-index:${idx + 1};`;

    if (isFaceDown) {
      return `
        <button
          class="playing-card is-facedown ${isSelected ? 'is-selected' : ''} ${dealClass}"
          style="${cardStyle}"
          data-action="toggle-card"
          data-card-id="${escapeHtml(card.id)}"
          aria-label="Face-down card"
          aria-pressed="${isSelected}"
        >
          <span class="facedown-mark">?</span>
        </button>
      `;
    }

    const suitMeta = SUIT_META[card.suit];
    const enh = card.enhancement ? ENHANCEMENTS[card.enhancement] : null;
    const isCursed = cursedSuits.has(card.suit);

    return `
      <button
        class="playing-card suit-${card.suit} ${enh ? `enh-${enh.id}` : ''} ${isSelected ? 'is-selected' : ''} ${isCursed ? 'is-cursed-suit' : ''} ${dealClass}"
        style="${cardStyle}"
        data-action="toggle-card"
        data-card-id="${escapeHtml(card.id)}"
        aria-label="${RANK_LABEL[card.rank]} of ${suitMeta.label}${enh ? `, ${enh.name}` : ''}"
        aria-pressed="${isSelected}"
      >
        <div class="card-corner">
          <span class="card-rank">${RANK_LABEL[card.rank]}</span>
          <span class="card-suit-sm">${suitMeta.symbol}</span>
        </div>
        ${enh ? `<span class="card-enh-badge">${enh.badge}</span>` : ''}
        ${card.fromRival ? `<span class="card-rival-dot">RIVAL</span>` : ''}
        <span class="card-center-suit" aria-hidden="true">${suitMeta.symbol}</span>
      </button>
    `;
  }

  /* ========================================================================
     CARD SEND SCREEN (1 OF 10 — 2 ROWS OF 5)
     ======================================================================== */
  _renderCardSendScreen(state) {
    const cs = state.cardSend;
    const payout = state.lastBlindPayout;
    const selectedCard = cs.cards.find((c) => c.id === cs.selectedCardId) || null;

    return `
      <section class="phase-screen" aria-label="Card Send">
        <div class="phase-header">
          <div class="phase-title-row">
            <h2 class="phase-title">Blind Cleared! Card Send</h2>
            ${payout ? `<span class="payout-badge">+$${payout.totalPayout}</span>` : ''}
          </div>
          <p class="phase-sub">
            Pick <strong>1 of 10</strong> cards to remove from your deck and add straight into Rival's deck (as a normal card), or Skip.
          </p>
        </div>

        <div class="sort-legend">
          <span>← Plain Cards (Fast Thin)</span>
          <span>Upgraded →</span>
        </div>

        <div class="card-send-grid" role="listbox" aria-label="10 Cards to Send">
          ${cs.cards
            .map((card) => {
              const suitMeta = SUIT_META[card.suit];
              const enh = card.enhancement ? ENHANCEMENTS[card.enhancement] : null;
              const isSelected = cs.selectedCardId === card.id;
              return `
                <button
                  class="playing-card send-card-cell suit-${card.suit} ${enh ? `enh-${enh.id}` : ''} ${isSelected ? 'is-selected' : ''}"
                  data-action="select-send-card"
                  data-card-id="${escapeHtml(card.id)}"
                  aria-selected="${isSelected}"
                >
                  <div class="card-corner">
                    <span class="card-rank">${RANK_LABEL[card.rank]}</span>
                    <span class="card-suit-sm">${suitMeta.symbol}</span>
                  </div>
                  ${enh ? `<span class="card-enh-badge">${enh.badge}</span>` : ''}
                  ${card.fromRival ? `<span class="card-rival-dot">RIVAL</span>` : ''}
                  <span class="card-center-suit" aria-hidden="true">${suitMeta.symbol}</span>
                </button>
              `;
            })
            .join('')}
        </div>

        <div class="phase-footer-actions">
          <button id="btn-skip-send" class="btn btn-ghost btn-phase" data-action="skip-send">
            Skip
          </button>
          <button
            id="btn-confirm-send"
            class="btn btn-gold btn-phase"
            data-action="confirm-send"
            ${selectedCard ? '' : 'disabled'}
          >
            ${selectedCard ? `Send ${formatCardShort(selectedCard)} → Rival` : 'Tap 1 Card'}
          </button>
        </div>
      </section>
    `;
  }

  /* ========================================================================
     SHOP SCREEN (Jokers + Upgrade + 3-Tier Curse Packs)
     ======================================================================== */
  _renderShopScreen(state) {
    const shop = state.shop;
    const nextPos = getNextBlindPosition(state.ante, state.blindIndex);
    const nextBlind = getBlindInfo(nextPos.ante, nextPos.blindIndex);
    const surge = state.cursePacksBoughtThisAnte * 2;
    const jokersFull = state.jokers.length >= MAX_JOKERS;

    return `
      <section class="shop-screen" aria-label="Shop">
        <div class="shop-top-strip">
          <div class="shop-heading">
            <span class="shop-title">THE SHOP</span>
            <span class="shop-next-info">
              Next: Ante ${nextBlind.ante} ${nextBlind.shortName} (${nextBlind.baseTarget.toLocaleString()})${nextPos.enteredNewAnte ? ' · Surge Resets!' : ''}
            </span>
          </div>
          <div class="shop-cash-box">
            <span class="shop-cash-val">$${state.cash}</span>
          </div>
        </div>

        <div class="shop-body">
          <div class="shop-left-col">
            <!-- Owned Jokers (tap to inspect / reorder / sell) -->
            <div class="joker-tray" aria-label="Your Jokers">
              ${this._renderJokerSlots(state)}
            </div>

            <!-- Slot 1 & 2: Jokers -->
            <div class="shop-section">
              <div class="shop-section-head">
                <span>Jokers (${state.jokers.length}/${MAX_JOKERS})</span>
                <span>Tap Joker above to reorder/sell</span>
              </div>
              <div class="shop-jokers-grid">
                ${shop.jokers
                  .map((slot, idx) => {
                    const canAfford = state.cash >= slot.cost;
                    const disabled = slot.sold || !canAfford || jokersFull;
                    return `
                      <button
                        id="shop-joker-${idx}"
                        class="shop-item-card ${slot.sold ? 'is-sold' : ''}"
                        data-action="buy-joker"
                        data-index="${idx}"
                        ${disabled ? 'disabled' : ''}
                      >
                        <div class="shop-item-top">
                          <span class="shop-item-name">${slot.joker.icon} ${escapeHtml(slot.joker.name)}</span>
                          <span class="shop-price ${!canAfford ? 'cant-afford' : ''}">$${slot.cost}</span>
                        </div>
                        <div class="shop-item-desc">${escapeHtml(slot.joker.description)}</div>
                        <div class="shop-buy-bar">
                          ${slot.sold ? 'Sold' : jokersFull ? 'Slots Full' : canAfford ? 'Buy Joker' : 'Need Cash'}
                        </div>
                      </button>
                    `;
                  })
                  .join('')}
              </div>
            </div>
          </div>

          <div class="shop-right-col">
            <!-- Upgrade Slot (Planet or Card Forge) -->
            <div class="shop-section">
              <div class="shop-section-head">
                <span>Upgrade Slot</span>
                <span>${shop.upgradeItem.kind === 'planet' ? 'Planet Level-Up' : 'Deck Card Forge'}</span>
              </div>
              <button
                id="shop-upgrade-btn"
                class="shop-upgrade-row ${shop.upgradeItem.sold ? 'is-sold' : ''}"
                data-action="buy-upgrade"
                ${shop.upgradeItem.sold || state.cash < shop.upgradeItem.cost ? 'disabled' : ''}
              >
                <div>
                  <div class="shop-item-name">
                    ${shop.upgradeItem.kind === 'planet' ? '🪐' : '✨'} ${escapeHtml(shop.upgradeItem.title)}
                  </div>
                  <div class="shop-item-desc">${escapeHtml(shop.upgradeItem.description)}</div>
                </div>
                <span class="shop-price ${state.cash < shop.upgradeItem.cost ? 'cant-afford' : ''}">
                  ${shop.upgradeItem.sold ? 'SOLD' : `$${shop.upgradeItem.cost}`}
                </span>
              </button>
            </div>

            <!-- Dedicated 3rd Slot: Tiered Curse Packs -->
            <div class="shop-section">
              <div class="shop-section-head">
                <span>☠️ Curse Packs (Send to Rival)</span>
                ${
                  surge > 0
                    ? `<span class="surge-pill">Anti-Spam +$${surge}</span>`
                    : `<span>+$2 per pack / Ante</span>`
                }
              </div>
              <div class="curse-packs-grid">
                ${CURSE_PACK_TIERS.map((tier) => {
                  const price = this.ctrl.getCursePackTierPrice(tier.id);
                  const canAfford = state.cash >= price;
                  return `
                    <button
                      id="curse-pack-${tier.id}"
                      class="curse-pack-btn"
                      data-action="buy-curse-pack"
                      data-tier="${tier.id}"
                      ${canAfford ? '' : 'disabled'}
                    >
                      <span class="curse-pack-tier">${escapeHtml(tier.shortName)}</span>
                      <span class="curse-pack-tagline">${escapeHtml(tier.tagline)}</span>
                      <span class="curse-pack-price">$${price}</span>
                    </button>
                  `;
                }).join('')}
              </div>
            </div>

            <!-- Footer: Reroll + Next Blind -->
            <div class="shop-footer-row">
              <button
                id="btn-shop-reroll"
                class="btn btn-ghost btn-shop-foot"
                data-action="reroll-shop"
                ${state.cash < SHOP_REROLL_COST ? 'disabled' : ''}
              >
                Reroll $${SHOP_REROLL_COST}
              </button>
              <button
                id="btn-next-blind"
                class="btn btn-emerald btn-shop-foot"
                data-action="next-blind"
              >
                Next Blind →
              </button>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  /* ========================================================================
     GAME OVER SCREEN
     ======================================================================== */
  _renderGameOver(state) {
    const go = state.gameOver || { won: false, reason: '' };
    const elapsedSec = Math.max(
      1,
      Math.round(((state.stats.endedAt || Date.now()) - (state.stats.startedAt || Date.now())) / 1000)
    );
    const mins = Math.floor(elapsedSec / 60);
    const secs = String(elapsedSec % 60).padStart(2, '0');

    return `
      <section class="gameover-screen" aria-label="Match Result">
        <div class="go-left-col">
          <div class="gameover-banner ${go.won ? '' : 'is-loss'}">
            <div class="gameover-kicker">${go.won ? 'RACE VICTORY' : 'SUDDEN DEATH'}</div>
            <h1 class="gameover-title">${go.won ? 'YOU WIN!' : 'DEFEATED'}</h1>
            <p class="gameover-reason">${escapeHtml(go.reason)}</p>
          </div>

          <div class="title-cta-wrap">
            <button id="btn-rematch" class="btn btn-gold btn-start" data-action="rematch">
              ${
                state.mode === 'p2p'
                  ? 'Live Rematch (New Seed)'
                  : `Rematch (Same Seed: ${escapeHtml(state.seed)})`
              }
            </button>
            <button id="btn-new-seed" class="btn btn-ghost btn-phase" data-action="back-title">
              ${state.mode === 'p2p' ? 'Leave Room & Back to Start' : 'New Seed / Change Mode'}
            </button>
          </div>
        </div>

        <div class="go-right-col">
          <div class="gameover-stats">
            <div class="go-stat">
              <div class="go-stat-label">Reached</div>
              <div class="go-stat-val">Ante ${state.ante} · ${escapeHtml(state.blindShortName)}</div>
            </div>
            <div class="go-stat">
              <div class="go-stat-label">Race Time</div>
              <div class="go-stat-val">${mins}:${secs}</div>
            </div>
            <div class="go-stat">
              <div class="go-stat-label">Best Hand</div>
              <div class="go-stat-val">${state.stats.bestHandScore.toLocaleString()}</div>
            </div>
            <div class="go-stat">
              <div class="go-stat-label">Speed Bonuses</div>
              <div class="go-stat-val">${state.stats.speedBonusesWon} (+$${state.stats.speedBonusesWon * 3})</div>
            </div>
            <div class="go-stat">
              <div class="go-stat-label">Cards Sent / Recv</div>
              <div class="go-stat-val">${state.stats.cardsSent} / ${state.stats.cardsReceived}</div>
            </div>
            <div class="go-stat">
              <div class="go-stat-label">Curses Sent</div>
              <div class="go-stat-val">${state.stats.cursesSent}</div>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  /* ========================================================================
     MODALS (Curse Pack Picker, Card Forge Picker, Joker Info, Curses, Deck, Hands)
     ======================================================================== */
  _renderModal(state) {
    // 1. State-owned modal: Curse Pack Picker
    if (state.cursePicker) {
      const p = state.cursePicker;
      const needsSuitPicker = p.selectedCurseIds.includes('cursed_suit');
      const ready = p.selectedCurseIds.length === p.tier.pickCount;

      this.modalRoot.innerHTML = `
        <div class="sheet-backdrop">
          <div class="sheet-card" role="dialog" aria-label="Curse Pack Picker">
            <div class="sheet-head">
              <h3 class="sheet-title">☠️ ${escapeHtml(p.tier.name)} (${p.selectedCurseIds.length}/${p.tier.pickCount})</h3>
            </div>
            <div class="sheet-body-scroll">
              ${p.options
                .map((opt) => {
                  const sel = p.selectedCurseIds.includes(opt.id);
                  return `
                    <button
                      class="curse-option-btn ${sel ? 'is-selected' : ''}"
                      data-action="toggle-curse-opt"
                      data-curse-id="${opt.id}"
                    >
                      <div class="curse-option-main">
                        <span class="curse-option-icon">${opt.icon}</span>
                        <div>
                          <div class="curse-option-name">${escapeHtml(opt.name)}</div>
                          <div class="curse-option-desc">${escapeHtml(opt.description)}</div>
                        </div>
                      </div>
                      <span class="mini-pill">${sel ? '✓' : '+'}</span>
                    </button>
                  `;
                })
                .join('')}

              ${
                needsSuitPicker
                  ? `
                  <div>
                    <div class="field-label"><span>Choose Suit to Curse (Scores 0 on 1st Hand)</span></div>
                    <div class="suit-picker-row">
                      ${SUITS.map(
                        (s) => `
                        <button
                          class="suit-pick-btn s-${s} ${p.cursedSuitChoice === s ? 'is-active' : ''}"
                          data-action="pick-curse-suit"
                          data-suit="${s}"
                          aria-label="Curse ${SUIT_META[s].label}"
                        >${SUIT_META[s].symbol}</button>
                      `
                      ).join('')}
                    </div>
                  </div>
                `
                  : ''
              }
            </div>
            <button
              id="btn-send-curses"
              class="btn btn-discard btn-phase"
              data-action="confirm-curse-send"
              ${ready ? '' : 'disabled'}
            >
              Send ${p.tier.pickCount} Curse${p.tier.pickCount > 1 ? 's' : ''} to Rival
            </button>
          </div>
        </div>
      `;
      return;
    }

    // 2. State-owned modal: Card Upgrade Forge Picker
    if (state.cardUpgradePicker) {
      const p = state.cardUpgradePicker;
      const enh = ENHANCEMENTS[p.enhancement];
      this.modalRoot.innerHTML = `
        <div class="sheet-backdrop">
          <div class="sheet-card" role="dialog" aria-label="Upgrade Card">
            <div class="sheet-head">
              <h3 class="sheet-title">✨ Apply ${escapeHtml(enh.name)} (${enh.badge})</h3>
              <button class="sheet-close" data-action="cancel-upgrade" aria-label="Cancel">✕</button>
            </div>
            <p class="phase-sub">${escapeHtml(enh.description)}. Tap a card to forge it ($${p.cost}):</p>
            <div class="upgrade-grid">
              ${p.cards
                .map((c) => {
                  const m = SUIT_META[c.suit];
                  return `
                    <button
                      class="playing-card upgrade-card-btn suit-${c.suit}"
                      data-action="apply-upgrade"
                      data-card-id="${escapeHtml(c.id)}"
                    >
                      <div class="card-corner">
                        <span class="card-rank">${RANK_LABEL[c.rank]}</span>
                        <span class="card-suit-sm">${m.symbol}</span>
                      </div>
                      <span class="card-center-suit">${m.symbol}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          </div>
        </div>
      `;
      return;
    }

    // 3. UI-only modals
    if (!this.uiModal) {
      this.modalRoot.innerHTML = '';
      return;
    }

    if (this.uiModal.type === 'joker') {
      const idx = this.uiModal.index;
      const joker = state.jokers[idx];
      if (!joker) {
        this.uiModal = null;
        this.modalRoot.innerHTML = '';
        return;
      }
      const sellVal = getJokerSellValue(joker);
      const isJammed =
        state.screen === 'PLAYING' &&
        state.handsPlayedThisBlind === 0 &&
        state.jammedJokerIndex === idx;
      const canLeft = idx > 0;
      const canRight = idx < state.jokers.length - 1;

      this.modalRoot.innerHTML = `
        <div class="sheet-backdrop" data-action="close-modal">
          <div class="sheet-card" data-stop-prop="1" role="dialog" aria-label="${escapeHtml(joker.name)}">
            <div class="sheet-head">
              <h3 class="sheet-title">${joker.icon} ${escapeHtml(joker.name)} (Slot ${idx + 1})</h3>
              <button class="sheet-close" data-action="close-modal" aria-label="Close">✕</button>
            </div>
            <div class="rule-chip">
              <strong>${escapeHtml(joker.rarity.toUpperCase())} · ${escapeHtml(joker.badge)}</strong>
              ${escapeHtml(joker.description)}
              ${isJammed ? '<br><br>🔒 Currently disabled on Hand 1 by Jammed Slot curse.' : ''}
            </div>
            ${
              state.jokers.length > 1
                ? `
              <div class="p2p-btn-row">
                <button id="btn-joker-left" class="btn btn-ghost btn-util" style="height:44px;" data-action="move-joker" data-index="${idx}" data-delta="-1" ${canLeft ? '' : 'disabled'}>
                  ◀ Move Left
                </button>
                <button id="btn-joker-right" class="btn btn-ghost btn-util" style="height:44px;" data-action="move-joker" data-index="${idx}" data-delta="1" ${canRight ? '' : 'disabled'}>
                  Move Right ▶
                </button>
              </div>
            `
                : ''
            }
            <div class="phase-footer-actions">
              <button class="btn btn-discard btn-shop-foot" data-action="sell-joker" data-index="${idx}">
                Sell +$${sellVal}
              </button>
              <button class="btn btn-ghost btn-shop-foot" data-action="close-modal">
                Done
              </button>
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (this.uiModal.type === 'curses') {
      this.modalRoot.innerHTML = `
        <div class="sheet-backdrop" data-action="close-modal">
          <div class="sheet-card" data-stop-prop="1" role="dialog" aria-label="Curses and Alerts">
            <div class="sheet-head">
              <h3 class="sheet-title">☠️ Curses &amp; Guardrail</h3>
              <button class="sheet-close" data-action="close-modal" aria-label="Close">✕</button>
            </div>
            <div class="sheet-body-scroll">
              <div class="field-label"><span>Active This Blind (${state.activeCurses.length}/2 Max)</span></div>
              ${
                state.activeCurses.length === 0
                  ? `<div class="rule-chip">No active curses on this Blind.</div>`
                  : state.activeCurses
                      .map(
                        (c) => `
                      <div class="rule-chip">
                        <strong>${c.icon} ${escapeHtml(formatCurseLabel(c))}</strong>
                        ${escapeHtml(formatCurseDetail(c))}
                      </div>
                    `
                      )
                      .join('')
              }
              <div class="field-label"><span>Queued for Next Blind (${state.queuedCurses.length})</span></div>
              ${
                state.queuedCurses.length === 0
                  ? `<div class="rule-chip">Curse queue is empty.</div>`
                  : state.queuedCurses
                      .map(
                        (c) => `
                      <div class="rule-chip">
                        <strong>${c.icon} ${escapeHtml(formatCurseLabel(c))}</strong>
                        Activates on a future Blind (max 2 active per Blind).
                      </div>
                    `
                      )
                      .join('')
              }
              <div class="field-label"><span>Catch-Up Shield</span></div>
              <div class="rule-chip">
                <strong>${state.catchupActive ? '🛡️ Active (1+ Ante Behind)' : 'Inactive (On Pace)'}</strong>
                If you fall a full Ante behind your Rival, incoming sent cards pause until you catch up. Held cards: ${state.pausedIncomingCards.length}.
              </div>
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (this.uiModal.type === 'deck') {
      const counts = { spades: 0, hearts: 0, clubs: 0, diamonds: 0 };
      let upgraded = 0;
      let fromRival = 0;
      for (const c of state.deck) {
        counts[c.suit] += 1;
        if (c.enhancement) upgraded += 1;
        if (c.fromRival) fromRival += 1;
      }
      this.modalRoot.innerHTML = `
        <div class="sheet-backdrop" data-action="close-modal">
          <div class="sheet-card" data-stop-prop="1" role="dialog" aria-label="Deck Summary">
            <div class="sheet-head">
              <h3 class="sheet-title">🃏 Your Deck (${state.deck.length} Cards)</h3>
              <button class="sheet-close" data-action="close-modal" aria-label="Close">✕</button>
            </div>
            <div class="deck-summary-grid">
              ${SUITS.map(
                (s) => `
                <div class="deck-suit-box">
                  <div style="font-size:20px; color:var(--suit-${SUIT_META[s].color === 'spade' ? 'spade' : SUIT_META[s].color}); background:#faf5e9; border-radius:6px; margin-bottom:4px;">${SUIT_META[s].symbol}</div>
                  <div>${counts[s]}</div>
                </div>
              `
              ).join('')}
            </div>
            <div class="rules-mini">
              <div class="rule-chip"><strong>Draw Pile</strong>${state.drawPile.length} left this Blind</div>
              <div class="rule-chip"><strong>Upgraded Cards</strong>${upgraded} enhanced</div>
              <div class="rule-chip"><strong>From Rival</strong>${fromRival} stuffed in</div>
              <div class="rule-chip"><strong>Seed</strong>${escapeHtml(state.seed)}</div>
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (this.uiModal.type === 'hands') {
      const order = [
        'five_of_a_kind',
        'straight_flush',
        'four_of_a_kind',
        'full_house',
        'flush',
        'straight',
        'three_of_a_kind',
        'two_pair',
        'pair',
        'high_card',
      ];
      this.modalRoot.innerHTML = `
        <div class="sheet-backdrop" data-action="close-modal">
          <div class="sheet-card" data-stop-prop="1" role="dialog" aria-label="Poker Hand Levels">
            <div class="sheet-head">
              <h3 class="sheet-title">Poker Hands (Chips × Mult)</h3>
              <button class="sheet-close" data-action="close-modal" aria-label="Close">✕</button>
            </div>
            <div class="sheet-body-scroll">
              ${order
                .map((id) => {
                  const st = getHandStats(id, state.handLevels);
                  return `
                    <div class="hands-table-row">
                      <span><strong>${escapeHtml(st.name)}</strong> <span class="formula-lvl">Lv.${st.level}</span></span>
                      <span class="formula-math">
                        <span class="chip-box">${st.chips}</span>
                        <span class="math-x">×</span>
                        <span class="mult-box">${st.mult}</span>
                      </span>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (this.uiModal.type === 'rival') {
      const r = state.rival || {};
      const rJokers = Array.isArray(r.jokers) ? r.jokers : [];
      const rActiveCurses = Array.isArray(r.activeCurses) ? r.activeCurses : [];
      const rQueuedCurses = Array.isArray(r.queuedCurses) ? r.queuedCurses : [];
      const rLog = Array.isArray(r.recentLog) ? r.recentLog : [];

      this.modalRoot.innerHTML = `
        <div class="sheet-backdrop" data-action="close-modal">
          <div class="sheet-card" data-stop-prop="1" role="dialog" aria-label="Rival Scout">
            <div class="sheet-head">
              <h3 class="sheet-title">🔭 Rival Scout · Ante ${r.ante || 1}/${MAX_ANTE} ${escapeHtml(r.blindName || 'Small')}</h3>
              <button class="sheet-close" data-action="close-modal" aria-label="Close">✕</button>
            </div>
            <div class="sheet-body-scroll">
              <div class="stats-strip">
                <div class="stat-tile">
                  <span class="stat-k">Score</span>
                  <span class="stat-v c-cash" style="font-size:12px;">${(r.score || 0).toLocaleString()}/${(r.target || 300).toLocaleString()}</span>
                </div>
                <div class="stat-tile">
                  <span class="stat-k">Hands</span>
                  <span class="stat-v c-hands">${r.phase === 'shop' ? 'SHOP' : (r.handsLeft ?? 4)}</span>
                </div>
                <div class="stat-tile">
                  <span class="stat-k">Deck</span>
                  <span class="stat-v c-deck">${r.deckSize || 52}</span>
                </div>
                <div class="stat-tile">
                  <span class="stat-k">Cursed</span>
                  <span class="stat-v c-discards">${rActiveCurses.length}${rQueuedCurses.length ? `+${rQueuedCurses.length}` : ''}</span>
                </div>
              </div>

              <div class="field-label"><span>Rival's Active Jokers (${rJokers.length}/${MAX_JOKERS})</span><span>Scout for Curse Counters</span></div>
              ${
                rJokers.length === 0
                  ? `<div class="rule-chip">Rival doesn't own any Jokers yet.</div>`
                  : rJokers
                      .map(
                        (j) => `
                      <div class="hands-table-row">
                        <span><strong>${j.icon} ${escapeHtml(j.name)}</strong><br><span style="font-size:10px; color:var(--ivory-muted);">${escapeHtml(j.description || '')}</span></span>
                        <span class="joker-badge">${escapeHtml(j.badge)}</span>
                      </div>
                    `
                      )
                      .join('')
              }

              <div class="field-label"><span>Curses on Rival (${rActiveCurses.length} active · ${rQueuedCurses.length} queued)</span></div>
              ${
                rActiveCurses.length === 0 && rQueuedCurses.length === 0
                  ? `<div class="rule-chip">No curses on Rival yet. Buy a Curse Pack in the Shop!</div>`
                  : `<div class="active-curses-row" style="flex-wrap:wrap;">
                      ${rActiveCurses.map((c) => `<span class="curse-chip">${c.icon} ${escapeHtml(formatCurseLabel(c))}</span>`).join('')}
                      ${rQueuedCurses.map((c) => `<span class="curse-queue-chip" style="margin-left:0;">Next: ${c.icon} ${escapeHtml(formatCurseLabel(c))}</span>`).join('')}
                    </div>`
              }

              <div class="field-label"><span>Recent Plays &amp; Actions</span></div>
              ${
                rLog.length === 0
                  ? `<div class="rule-chip">Waiting for Rival's first hand...</div>`
                  : rLog
                      .map((entry) => `<div class="rival-log-row">${escapeHtml(entry)}</div>`)
                      .join('')
              }
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (this.uiModal.type === 'net') {
      const p2p = state.p2p || {};
      const iceDesc =
        p2p.iceType === 'host'
          ? 'Local LAN / Same Wi-Fi (Direct)'
          : p2p.iceType === 'srflx' || p2p.iceType === 'prflx'
            ? 'Direct Cellular / Internet P2P (STUN punched through!)'
            : p2p.iceType === 'relay'
              ? 'Relayed (TURN)'
              : 'Negotiating / Browser Hidden';

      this.modalRoot.innerHTML = `
        <div class="sheet-backdrop" data-action="close-modal">
          <div class="sheet-card" data-stop-prop="1" role="dialog" aria-label="P2P Connection Diagnostics">
            <div class="sheet-head">
              <h3 class="sheet-title">📡 P2P Cellular Diagnostics</h3>
              <button class="sheet-close" data-action="close-modal" aria-label="Close">✕</button>
            </div>
            <div class="rules-mini">
              <div class="rule-chip"><strong>Status</strong>${p2p.status === 'connected' ? '🟢 Connected' : '🔴 ' + escapeHtml(p2p.status || 'Offline')}</div>
              <div class="rule-chip"><strong>Latency (RTT)</strong>${p2p.pingMs != null ? `${p2p.pingMs} ms` : 'Measuring...'}</div>
              <div class="rule-chip"><strong>Room Code</strong>${escapeHtml(p2p.roomCode || state.seed)}</div>
              <div class="rule-chip"><strong>Role</strong>${escapeHtml((p2p.role || 'peer').toUpperCase())}</div>
            </div>
            <div class="rule-chip">
              <strong>WebRTC ICE Path</strong>
              ${escapeHtml(iceDesc)}
            </div>
            <button class="btn btn-ghost btn-shop-foot" data-action="close-modal">
              Done
            </button>
          </div>
        </div>
      `;
      return;
    }

    if (this.uiModal.type === 'menu') {
      this.modalRoot.innerHTML = `
        <div class="sheet-backdrop" data-action="close-modal">
          <div class="sheet-card" data-stop-prop="1" role="dialog" aria-label="Match Menu">
            <div class="sheet-head">
              <h3 class="sheet-title">Race Menu · Seed ${escapeHtml(state.seed)}</h3>
              <button class="sheet-close" data-action="close-modal" aria-label="Close">✕</button>
            </div>
            ${
              state.mode === 'p2p'
                ? `<button class="btn btn-play btn-shop-foot" data-action="open-net">
                    📡 P2P Cellular Diagnostics
                  </button>`
                : `<button class="btn btn-gold btn-shop-foot" data-action="rematch">
                    Restart Same Seed
                  </button>`
            }
            <button class="btn btn-discard btn-shop-foot" data-action="back-title">
              Quit to Start Screen
            </button>
            <button class="btn btn-ghost btn-shop-foot" data-action="close-modal">
              Resume Race
            </button>
          </div>
        </div>
      `;
    }
  }

  _buildInviteUrl(code) {
    const clean = String(code || this.ctrl.state.seed || '').toUpperCase();
    const base = `${window.location.origin}${window.location.pathname}`;
    return `${base}?room=${encodeURIComponent(clean)}`;
  }

  async _shareOrCopyInvite() {
    const code = this.ctrl.state.p2p?.roomCode || this.ctrl.state.seed;
    const url = this._buildInviteUrl(code);
    try {
      if (navigator.share) {
        await navigator.share({
          title: 'PokerBattle 2P Race',
          text: `Race me in PokerBattle! Room ${code}`,
          url,
        });
        return;
      }
    } catch {
      // User cancelled share sheet or unsupported; fall back to clipboard
    }

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      }
      this._copiedInvite = true;
      this.render(this.ctrl.state);
      setTimeout(() => {
        this._copiedInvite = false;
        if (this.ctrl.state.screen === 'TITLE') {
          this.render(this.ctrl.state);
        }
      }, 2200);
    } catch {
      // Ignore clipboard permission errors
    }
  }

  /* ========================================================================
     EVENT DELEGATION (Tap-driven)
     ======================================================================== */
  _bindDelegatedEvents() {
    const handleClick = (e) => {
      // Suppress click immediately after releasing a Joker drag gesture
      if (this._suppressNextClick) {
        this._suppressNextClick = false;
        return;
      }

      if (this._isActionTransition) {
        return;
      }

      // Tap anywhere during scoring animation to fast-forward instantly
      if (this._animState) {
        const muteTap = e.target.closest('[data-action="toggle-mute"]');
        if (!muteTap) {
          this._finishScoringAnimation();
          return;
        }
      }

      const target = e.target.closest('[data-action]');
      if (!target) return;

      // Prevent backdrop close when tapping inside modal card
      if (target.dataset.action === 'close-modal' && e.target.closest('[data-stop-prop="1"]') && target === e.currentTarget) {
        return;
      }

      const action = target.dataset.action;

      switch (action) {
        case 'toggle-mute':
          sound.toggleMute();
          this.render(this.ctrl.state, { rivalOnly: true });
          break;
        case 'skip-anim':
          this._finishScoringAnimation();
          break;
        case 'set-mode':
          sound.cardSelect();
          this._copiedInvite = false;
          this.ctrl.setMode(target.dataset.mode);
          break;
        case 'random-seed':
          sound.cardSelect();
          this.ctrl.randomizeSeed();
          break;
        case 'set-speed':
          sound.cardSelect();
          this.ctrl.setBotSpeed(target.dataset.speed);
          break;
        case 'start-match': {
          sound.cardSelect();
          const inp = this.gameRoot.querySelector('#seed-input');
          const seedVal = inp ? inp.value : this.ctrl.state.seed;
          this.ctrl.startMatch(seedVal, this.ctrl.state.botSpeed);
          break;
        }
        case 'host-p2p': {
          sound.cardSelect();
          const inp = this.gameRoot.querySelector('#seed-input');
          const codeVal = inp ? inp.value : this.ctrl.state.seed;
          this._copiedInvite = false;
          this.ctrl.hostP2PRoom(codeVal);
          break;
        }
        case 'join-p2p': {
          sound.cardSelect();
          const inp = this.gameRoot.querySelector('#seed-input');
          const codeVal = inp ? inp.value : this.ctrl.state.seed;
          this.ctrl.joinP2PRoom(codeVal);
          break;
        }
        case 'cancel-p2p':
          this._copiedInvite = false;
          this.ctrl.cancelP2PLobby();
          break;
        case 'copy-invite':
          sound.cardSelect();
          this._shareOrCopyInvite();
          break;
        case 'toggle-card': {
          const cid = target.dataset.cardId;
          const wasSelected = this.ctrl.state.selectedIds.has(cid);
          this.ctrl.toggleCardSelect(cid);
          const nowSelected = this.ctrl.state.selectedIds.has(cid);
          if (nowSelected && !wasSelected) sound.cardSelect();
          else if (!nowSelected && wasSelected) sound.cardDeselect();
          break;
        }
        case 'clear-selection':
          sound.cardDeselect();
          this.ctrl.clearSelectedCards();
          break;
        case 'play-hand': {
          const sourceRects = this._captureRects('.hand-fan .playing-card.is-selected', 'data-card-id');
          const bd = this.ctrl.playSelectedHand({ deferTransition: true });
          if (bd) {
            this._startScoringAnimation(bd, sourceRects);
          }
          break;
        }
        case 'discard-hand': {
          const st = this.ctrl.state;
          if (st.screen !== 'PLAYING' || st.discardsLeft <= 0 || st.selectedIds.size === 0) {
            break;
          }
          sound.discard();
          const selectedEls = Array.from(
            this.gameRoot.querySelectorAll('.hand-fan .playing-card.is-selected')
          );
          if (selectedEls.length === 0) {
            this.ctrl.discardSelected();
            break;
          }
          this._isActionTransition = true;
          selectedEls.forEach((el, i) => {
            el.style.setProperty('--discard-delay', `${i * 24}ms`);
            el.classList.add('is-discarding');
          });
          setTimeout(() => {
            this._isActionTransition = false;
            this.ctrl.discardSelected();
          }, 185);
          break;
        }
        case 'toggle-sort': {
          sound.cardSelect();
          const firstRects = this._captureRects('.hand-fan .playing-card', 'data-card-id');
          this.ctrl.toggleSortMode();
          this._playFlip('.hand-fan .playing-card', 'data-card-id', firstRects, 210);
          break;
        }
        case 'select-send-card':
          sound.cardSelect();
          this.ctrl.selectCardToSend(target.dataset.cardId);
          break;
        case 'confirm-send': {
          const selId = this.ctrl.state.cardSend?.selectedCardId;
          if (!selId) break;
          sound.cardSent();
          const cardEl = this.gameRoot.querySelector(
            `.send-card-cell[data-card-id="${CSS.escape(selId)}"]`
          );
          if (!cardEl) {
            this.ctrl.confirmCardSend();
            break;
          }
          this._isActionTransition = true;
          cardEl.classList.add('is-sending-to-rival');
          setTimeout(() => {
            this._isActionTransition = false;
            this.ctrl.confirmCardSend();
          }, 210);
          break;
        }
        case 'skip-send':
          sound.cardDeselect();
          this.ctrl.skipCardSend();
          break;
        case 'buy-joker': {
          const slotIndex = Number(target.dataset.index);
          const candidate = this.ctrl.state.shop?.jokers?.[slotIndex]?.joker;
          if (candidate) this._justBoughtJokerId = candidate.id;
          if (this.ctrl.buyShopJoker(slotIndex)) {
            sound.shopBuy();
          } else {
            this._justBoughtJokerId = null;
          }
          break;
        }
        case 'move-joker': {
          const idx = Number(target.dataset.index);
          const delta = Number(target.dataset.delta);
          const firstRects = this._captureRects('.joker-slot.is-filled', 'data-joker-id');
          if (this.ctrl.moveJoker(idx, delta)) {
            sound.cardSelect();
            this._playFlip('.joker-slot.is-filled', 'data-joker-id', firstRects, 200);
            this.uiModal = { type: 'joker', index: idx + delta };
            this._renderModal(this.ctrl.state);
          }
          break;
        }
        case 'sell-joker':
          this.uiModal = null;
          if (this.ctrl.sellJoker(Number(target.dataset.index))) {
            sound.shopBuy();
          }
          break;
        case 'buy-upgrade':
          if (this.ctrl.buyShopUpgrade()) {
            sound.shopBuy();
          }
          break;
        case 'apply-upgrade':
          if (this.ctrl.applyCardUpgrade(target.dataset.cardId)) {
            sound.shopBuy();
          }
          break;
        case 'cancel-upgrade':
          this.ctrl.cancelCardUpgrade();
          break;
        case 'buy-curse-pack':
          if (this.ctrl.buyCursePack(target.dataset.tier)) {
            sound.shopBuy();
          }
          break;
        case 'toggle-curse-opt':
          sound.cardSelect();
          this.ctrl.toggleCurseOption(target.dataset.curseId);
          break;
        case 'pick-curse-suit':
          sound.cardSelect();
          this.ctrl.setCursedSuitChoice(target.dataset.suit);
          break;
        case 'confirm-curse-send':
          if (this.ctrl.confirmCursePackSend()) {
            sound.cardSent();
          }
          break;
        case 'reroll-shop':
          if (this.ctrl.rerollShop()) {
            sound.discard();
          }
          break;
        case 'next-blind':
          sound.cardSelect();
          this.ctrl.leaveShopToNextBlind();
          break;
        case 'inspect-joker':
          sound.cardSelect();
          this.uiModal = { type: 'joker', index: Number(target.dataset.index) };
          this._renderModal(this.ctrl.state);
          break;
        case 'open-rival':
          sound.cardSelect();
          this.uiModal = { type: 'rival' };
          this._renderModal(this.ctrl.state);
          break;
        case 'open-curses':
          this.uiModal = { type: 'curses' };
          this._renderModal(this.ctrl.state);
          break;
        case 'open-net':
          this.uiModal = { type: 'net' };
          this._renderModal(this.ctrl.state);
          break;
        case 'open-deck':
          this.uiModal = { type: 'deck' };
          this._renderModal(this.ctrl.state);
          break;
        case 'open-hands':
          this.uiModal = { type: 'hands' };
          this._renderModal(this.ctrl.state);
          break;
        case 'open-menu':
          this.uiModal = { type: 'menu' };
          this._renderModal(this.ctrl.state);
          break;
        case 'close-modal':
          if (e.target === target || target.classList.contains('sheet-close') || target.classList.contains('btn')) {
            this.uiModal = null;
            this._renderModal(this.ctrl.state);
          }
          break;
        case 'rematch':
          sound.cardSelect();
          this.uiModal = null;
          this.ctrl.requestRematch();
          break;
        case 'back-title':
          this._clearAnimTimers();
          this._animState = null;
          this._isActionTransition = false;
          this.uiModal = null;
          this.ctrl.returnToTitle();
          break;
        default:
          break;
      }
    };

    this.gameRoot.addEventListener('click', handleClick);
    this.modalRoot.addEventListener('click', handleClick);

    // Sync seed input live without re-rendering over focus
    this.gameRoot.addEventListener('input', (e) => {
      if (e.target && e.target.id === 'seed-input') {
        const cleaned = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
        e.target.value = cleaned;
        this.ctrl.state.seed = cleaned;
        if (this.ctrl.state.p2p) this.ctrl.state.p2p.roomCode = cleaned;
      }
    });
  }

  /* ========================================================================
     DIRECT TOUCH / MOUSE DRAG-TO-REORDER JOKERS (60fps + FLIP settle)
     ======================================================================== */
  _bindJokerDrag() {
    let drag = null;

    const onPointerDown = (e) => {
      if (this._animState || this._isActionTransition) return;
      if (this.ctrl.state.jokers.length < 2) return;
      const slotEl = e.target.closest('.joker-slot.is-filled');
      if (!slotEl) return;

      const tray = slotEl.closest('.joker-tray');
      if (!tray) return;

      const filledEls = Array.from(tray.querySelectorAll('.joker-slot.is-filled'));
      const fromIndex = Number(slotEl.dataset.index);
      const rects = filledEls.map((el) => el.getBoundingClientRect());
      const stepX = rects.length >= 2 ? rects[1].left - rects[0].left : rects[0].width + 6;

      drag = {
        pointerId: e.pointerId,
        slotEl,
        filledEls,
        rects,
        stepX,
        fromIndex,
        hoverIndex: fromIndex,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
      };
    };

    const onPointerMove = (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;

      if (!drag.active) {
        if (Math.hypot(dx, dy) < 8) return;
        drag.active = true;
        this._suppressNextClick = true;
        drag.slotEl.classList.add('is-dragging');
        try {
          drag.slotEl.setPointerCapture(e.pointerId);
        } catch {}
        sound.cardSelect();
      }

      e.preventDefault();
      const tilt = Math.max(-9, Math.min(9, dx * 0.08));
      drag.slotEl.style.transform = `translate3d(${dx}px, ${dy * 0.28 - 8}px, 0) rotate(${tilt.toFixed(1)}deg) scale(1.09)`;

      // Compute live target slot by comparing dragged card center against original slot midpoints
      const draggedCenterX = drag.rects[drag.fromIndex].left + drag.rects[drag.fromIndex].width / 2 + dx;
      let nextHover = drag.fromIndex;
      let bestDist = Infinity;
      for (let i = 0; i < drag.rects.length; i++) {
        const midX = drag.rects[i].left + drag.rects[i].width / 2;
        const dist = Math.abs(draggedCenterX - midX);
        if (dist < bestDist) {
          bestDist = dist;
          nextHover = i;
        }
      }

      if (nextHover !== drag.hoverIndex) {
        drag.hoverIndex = nextHover;
        sound.cardSelect();
      }

      // Smoothly shift neighboring Jokers out of the way in real time
      for (let i = 0; i < drag.filledEls.length; i++) {
        if (i === drag.fromIndex) continue;
        let shift = 0;
        if (drag.fromIndex < drag.hoverIndex && i > drag.fromIndex && i <= drag.hoverIndex) {
          shift = -drag.stepX;
        } else if (drag.fromIndex > drag.hoverIndex && i >= drag.hoverIndex && i < drag.fromIndex) {
          shift = drag.stepX;
        }
        drag.filledEls[i].classList.add('is-drag-neighbor');
        drag.filledEls[i].style.transform = shift ? `translate3d(${shift}px, 0, 0)` : '';
      }
    };

    const endDrag = (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const d = drag;
      drag = null;

      if (!d.active) return;

      try {
        d.slotEl.releasePointerCapture(e.pointerId);
      } catch {}

      if (d.hoverIndex !== d.fromIndex) {
        const firstRects = this._captureRects('.joker-slot.is-filled', 'data-joker-id');
        this.ctrl.reorderJoker(d.fromIndex, d.hoverIndex);
        this._playFlip('.joker-slot.is-filled', 'data-joker-id', firstRects, 170);
      } else {
        d.slotEl.classList.remove('is-dragging');
        d.slotEl.style.transform = '';
        for (const el of d.filledEls) {
          el.classList.remove('is-drag-neighbor');
          el.style.transform = '';
        }
      }

      // Clear click suppression right after the browser's trailing click tick
      setTimeout(() => {
        this._suppressNextClick = false;
      }, 60);
    };

    this.gameRoot.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  }
}
