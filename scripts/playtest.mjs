/**
 * Headless Auto-Playtester for PokerBattle (no browser / no human clicking needed).
 *
 * Simulates N full Ante 1 -> Ante 8 races using the real GameController + poker/Joker/Curse
 * engine against a fast-forwarded Rival Bot, outputting win rate, pacing, bust points,
 * economy, Card Send stats, and Curse Pack impact.
 *
 * Usage:
 *   node scripts/playtest.mjs [runs=50] [speed=normal]
 */

import { GameController } from '../src/game/GameController.js';
import { BotRivalTransport } from '../src/net/BotRivalTransport.js';
import { evaluatePokerHand, scorePlayedHand } from '../src/engine/poker.js';
import { generateSeed } from '../src/engine/rng.js';
import { MAX_JOKERS } from '../src/engine/jokers.js';

/** Generate all 1..5 card subsets of an array (up to 8 cards -> max 218 subsets). */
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

/** Pick the highest-scoring playable subset of 1..5 cards from current hand. */
function chooseBestHand(ctrl) {
  const state = ctrl.state;
  const subsets = getPlayableSubsets(state.hand);
  const isFirstHand = state.handsPlayedThisBlind === 0;
  const jammedIndex = isFirstHand ? state.jammedJokerIndex : -1;
  const cursedSuitsActive = isFirstHand ? ctrl.getActiveCursedSuitsForCurrentHand() : [];

  let bestSubset = [state.hand[0]];
  let bestScore = -1;

  for (const subset of subsets) {
    const res = scorePlayedHand({
      playedCards: subset,
      handLevels: state.handLevels,
      jokers: state.jokers,
      discardsLeft: state.discardsLeft,
      playedHandTypesThisBlind: state.playedHandTypesThisBlind,
      jammedJokerIndex: jammedIndex,
      cursedSuitsActive,
    });
    if (res && res.totalScore > bestScore) {
      bestScore = res.totalScore;
      bestSubset = subset;
    }
  }
  return { subset: bestSubset, score: bestScore };
}

/** Choose up to 5 weak cards to discard when current best hand is weak. */
function chooseDiscard(ctrl) {
  const hand = ctrl.state.hand;
  // Keep pairs/most common suit; discard lowest ungrouped cards
  const suitCounts = {};
  for (const c of hand) suitCounts[c.suit] = (suitCounts[c.suit] || 0) + 1;
  const bestSuit = Object.entries(suitCounts).sort((a, b) => b[1] - a[1])[0]?.[0];

  const candidates = hand
    .filter((c) => c.suit !== bestSuit || suitCounts[bestSuit] < 4)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, Math.min(4, hand.length));
  return candidates.length > 0 ? candidates : [hand[hand.length - 1]];
}

function runSingleSimulation(seed, speed = 'normal') {
  const bot = new BotRivalTransport();
  const ctrl = new GameController(bot);
  ctrl.startMatch(seed, speed);
  // Stop real-time setInterval and step bot deterministically per player action (~4s/action)
  clearInterval(bot._timer);
  bot._timer = null;

  let safetySteps = 0;
  let simElapsedSec = 0;

  while (ctrl.state.screen !== 'GAME_OVER' && safetySteps < 600) {
    safetySteps += 1;

    if (ctrl.state.screen === 'PLAYING') {
      const { subset, score } = chooseBestHand(ctrl);
      const remaining = ctrl.state.targetScore - ctrl.state.currentScore;

      // Discard if hand is very weak relative to remaining target and we have discards
      if (
        ctrl.state.discardsLeft > 0 &&
        score < remaining / Math.max(1, ctrl.state.handsLeft) * 0.75 &&
        ctrl.state.handsLeft > 1
      ) {
        const toDiscard = chooseDiscard(ctrl);
        ctrl.state.selectedIds = new Set(toDiscard.map((c) => c.id));
        ctrl.discardSelected();
        bot._tick(2200);
        simElapsedSec += 2.2;
      } else {
        ctrl.state.selectedIds = new Set(subset.map((c) => c.id));
        ctrl.playSelectedHand();
        bot._tick(3800);
        simElapsedSec += 3.8;
      }
    } else if (ctrl.state.screen === 'CARD_SEND') {
      // Send leftmost (weakest plain) card if deck > 36, else skip
      if (ctrl.state.deck.length > 36 && ctrl.state.cardSend?.cards.length > 0) {
        ctrl.selectCardToSend(ctrl.state.cardSend.cards[0].id);
        ctrl.confirmCardSend();
      } else {
        ctrl.skipCardSend();
      }
      bot._tick(2000);
      simElapsedSec += 2.0;
    } else if (ctrl.state.screen === 'SHOP') {
      // 1. Buy affordable Jokers (and swap out a Common Joker for Rare xMult finishers)
      for (let i = 0; i < ctrl.state.shop.jokers.length; i++) {
        const slot = ctrl.state.shop.jokers[i];
        if (slot.sold) continue;
        if (ctrl.state.jokers.length < MAX_JOKERS && ctrl.state.cash >= slot.cost) {
          ctrl.buyShopJoker(i);
        } else if (
          ctrl.state.jokers.length >= MAX_JOKERS &&
          slot.joker.rarity === 'rare' &&
          ctrl.state.cash + 2 >= slot.cost
        ) {
          const weakIdx = ctrl.state.jokers.findIndex((j) => j.rarity === 'common');
          if (weakIdx >= 0) {
            ctrl.sellJoker(weakIdx);
            ctrl.buyShopJoker(i);
          }
        }
      }
      // 2. Buy Planet / Card Upgrade if affordable
      const up = ctrl.state.shop.upgradeItem;
      if (up && !up.sold && ctrl.state.cash >= up.cost) {
        ctrl.buyShopUpgrade();
        if (ctrl.state.cardUpgradePicker) {
          // Upgrade highest rank card offered
          const pick = ctrl.state.cardUpgradePicker.cards[0];
          if (pick) ctrl.applyCardUpgrade(pick.id);
          else ctrl.cancelCardUpgrade();
        }
      }
      // 3. Buy a Normal Curse Pack if flush with cash ($10+) to pressure Rival
      if (ctrl.state.cash >= ctrl.getCursePackTierPrice('normal') + 4) {
        if (ctrl.buyCursePack('normal') && ctrl.state.cursePicker) {
          const opt = ctrl.state.cursePicker.options[0];
          ctrl.toggleCurseOption(opt.id);
          ctrl.confirmCursePackSend();
        }
      }

      ctrl.leaveShopToNextBlind();
      bot._tick(4500);
      simElapsedSec += 4.5;
    }
  }

  bot.stop();
  return {
    seed,
    won: Boolean(ctrl.state.gameOver?.won),
    reason: ctrl.state.gameOver?.reason || 'Timeout',
    ante: ctrl.state.ante,
    blindShortName: ctrl.state.blindShortName,
    rivalAnte: ctrl.state.rival.ante,
    simElapsedSec: Math.round(simElapsedSec),
    stats: ctrl.state.stats,
  };
}

const runs = Number(process.argv[2] || 50);
const speed = process.argv[3] || 'normal';

const results = [];
for (let i = 0; i < runs; i++) {
  results.push(runSingleSimulation(generateSeed(), speed));
}

const wins = results.filter((r) => r.won).length;
const rivalFinishedFirst = results.filter(
  (r) => !r.won && (r.reason.includes('Rival beat') || r.reason.includes('Rival conquered'))
).length;
const playerBusted = results.filter((r) => !r.won && r.reason.includes('Fell short')).length;
const rivalBusted = results.filter((r) => r.won && r.reason.includes('Rival busted')).length;
const avgAnte = (results.reduce((s, r) => s + r.ante, 0) / runs).toFixed(2);
const avgTime = Math.round(results.reduce((s, r) => s + r.simElapsedSec, 0) / runs);
const avgBestHand = Math.round(results.reduce((s, r) => s + r.stats.bestHandScore, 0) / runs);
const avgCardsSent = (results.reduce((s, r) => s + r.stats.cardsSent, 0) / runs).toFixed(1);
const avgCursesSent = (results.reduce((s, r) => s + r.stats.cursesSent, 0) / runs).toFixed(1);
const avgSpeedBonuses = (results.reduce((s, r) => s + r.stats.speedBonusesWon, 0) / runs).toFixed(1);

console.log(`=== PokerBattle Headless Auto-Playtest (${runs} races vs ${speed.toUpperCase()} Bot) ===`);
console.log(`Win Rate:           ${wins}/${runs} (${Math.round((wins / runs) * 100)}%)`);
console.log(`  Player Beat A8:   ${wins - rivalBusted}`);
console.log(`  Rival Busted:     ${rivalBusted}`);
console.log(`  Player Busted:    ${playerBusted}`);
console.log(`  Rival Beat A8:    ${rivalFinishedFirst}`);
console.log(`Avg Ante Reached:   ${avgAnte} / 8`);
console.log(`Avg Race Duration:  ${Math.floor(avgTime / 60)}m ${avgTime % 60}s`);
console.log(`Avg Best Hand:      ${avgBestHand.toLocaleString()}`);
console.log(`Avg Cards Sent:     ${avgCardsSent}`);
console.log(`Avg Curses Sent:    ${avgCursesSent}`);
console.log(`Avg Speed Bonuses:  ${avgSpeedBonuses} (+$${(avgSpeedBonuses * 3).toFixed(1)})`);
