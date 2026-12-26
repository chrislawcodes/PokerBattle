/**
 * Phase-2-ready Rival Transport interface.
 *
 * In Phase 1, BotRivalTransport implements this contract on a local timer.
 * In Phase 2, swap in a WebRTC (DataChannel) or WebSocket transport implementing
 * these exact methods and callbacks—zero changes needed in GameController or UI.
 */

export class RivalTransport {
  constructor() {
    this._listeners = new Map();
  }

  /**
   * Subscribe to rival events:
   * - 'rival:state'    -> { ante, blindIndex, overallIndex, blindName, score, target, progress, deckSize, activeCurses, queuedCurses, status }
   * - 'rival:card'     -> { suit, rank, senderOverallIndex }
   * - 'rival:curse'    -> { curseInstance }
   * - 'rival:ante'     -> { ante }
   * - 'rival:finished' -> { won: boolean, reason: string }
   */
  on(event, handler) {
    if (!this._listeners.has(event)) {
      this._listeners.set(event, new Set());
    }
    this._listeners.get(event).add(handler);
    return () => this._listeners.get(event)?.delete(handler);
  }

  emit(event, payload) {
    const handlers = this._listeners.get(event);
    if (!handlers) return;
    for (const fn of handlers) {
      fn(payload);
    }
  }

  /** Start the opponent session / connection. */
  start(_config) {}

  /** Cleanly stop timers or close sockets. */
  stop() {}

  /** Send local player's progress snapshot to opponent. */
  sendPlayerProgress(_progress) {}

  /** Send a stripped playing card ({ suit, rank }) into opponent's deck. */
  sendCardToRival(_card, _senderOverallIndex) {}

  /** Send a curse instance to opponent's curse queue. */
  sendCurseToRival(_curseInstance) {}

  /** Notify opponent that local player entered a new Ante (for Speed Bonus tracking). */
  notifyPlayerEnteredAnte(_ante) {}

  /** Notify opponent that local player finished (won or busted). */
  notifyPlayerFinished(_result) {}
}
