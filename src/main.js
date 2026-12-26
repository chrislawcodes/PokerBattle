/**
 * Entry point for PokerBattle Phase 1 Prototype.
 * Supports optional ?seed=XXXXXX URL param for shared-seed testing.
 */

import { BotRivalTransport } from './net/BotRivalTransport.js';
import { PeerRivalTransport } from './net/PeerRivalTransport.js';
import { GameController } from './game/GameController.js';
import { Renderer } from './ui/Renderer.js';
import { normalizeSeed } from './engine/rng.js';

const gameRoot = document.getElementById('game-root');
const modalRoot = document.getElementById('modal-root');

const botTransport = new BotRivalTransport();
const peerTransport = new PeerRivalTransport();
const controller = new GameController(botTransport, peerTransport);

// Support ?room=XXXXXX (jumps straight into 2P Live Race) or ?seed=XXXXXX
const params = new URLSearchParams(window.location.search);
const urlRoom = params.get('room');
const urlSeed = params.get('seed');
if (urlRoom) {
  controller.setMode('p2p');
  controller.setSeed(normalizeSeed(urlRoom));
  controller.state.p2p.isInviteLink = true;
} else if (urlSeed) {
  controller.setSeed(normalizeSeed(urlSeed));
}

const renderer = new Renderer(controller, gameRoot, modalRoot);
controller.subscribe((state, meta) => renderer.render(state, meta));
renderer.render(controller.state);

// Expose controller on window for quick debugging/playtesting in DevTools
window.__POKER_BATTLE__ = controller;
