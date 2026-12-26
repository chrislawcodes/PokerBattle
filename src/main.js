/**
 * Entry point for PokerBattle Phase 1 Prototype.
 * Supports optional ?seed=XXXXXX URL param for shared-seed testing.
 */

import { BotRivalTransport } from './net/BotRivalTransport.js';
import { GameController } from './game/GameController.js';
import { Renderer } from './ui/Renderer.js';
import { normalizeSeed } from './engine/rng.js';

const gameRoot = document.getElementById('game-root');
const modalRoot = document.getElementById('modal-root');

// Phase 2 swap point: replace BotRivalTransport with WebRtcRivalTransport / WebSocketRivalTransport
const transport = new BotRivalTransport();
const controller = new GameController(transport);

// Read optional ?seed=XXXXXX from URL
const params = new URLSearchParams(window.location.search);
const urlSeed = params.get('seed');
if (urlSeed) {
  controller.setSeed(normalizeSeed(urlSeed));
}

const renderer = new Renderer(controller, gameRoot, modalRoot);
controller.subscribe((state, meta) => renderer.render(state, meta));
renderer.render(controller.state);

// Expose controller on window for quick debugging/playtesting in DevTools
window.__POKER_BATTLE__ = controller;
