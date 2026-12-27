/**
 * Phase 2 PeerJS WebRTC RivalTransport implementation.
 *
 * Connects two players directly browser-to-browser via PeerJS Cloud signaling
 * using a 6-character Room Code (no login page, no custom backend server).
 *
 * Also tracks live WebRTC diagnostics (RTT ping, ICE candidate path type,
 * cellular NAT timeout detection) so players can test cellular connectivity.
 */

import { RivalTransport } from './RivalTransport.js';
import { getBlindInfo } from '../engine/blinds.js';

const PEER_PREFIX = 'pb2p-v1-';
const CONNECT_TIMEOUT_MS = 12000;
const PING_INTERVAL_MS = 2500;

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

/**
 * Formats the deterministic PeerJS ID for a 6-char room code.
 * @param {string} roomCode
 */
export function getHostPeerId(roomCode) {
  return `${PEER_PREFIX}${String(roomCode || '').toUpperCase()}`;
}

export class PeerRivalTransport extends RivalTransport {
  /**
   * @param {object} [options]
   * @param {Function} [options.PeerClass] - Optional Peer constructor override for unit tests
   */
  constructor(options = {}) {
    super();
    this._PeerClass = options.PeerClass || null;
    this._peer = null;
    this._conn = null;
    this._role = null; // 'host' | 'guest'
    this._roomCode = null;
    this._seed = null;
    this._status = 'idle'; // 'idle' | 'opening' | 'waiting' | 'connecting' | 'connected' | 'error' | 'disconnected'
    this._statusDetail = '';
    this._pingMs = null;
    this._iceType = 'unknown'; // 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown'
    this._pingTimer = null;
    this._connectTimer = null;
    this._lastPongAt = 0;
  }

  _resolvePeerClass() {
    if (this._PeerClass) return this._PeerClass;
    if (typeof window !== 'undefined' && window.Peer) return window.Peer;
    return null;
  }

  _emitNetStatus(status, detail = '') {
    this._status = status;
    this._statusDetail = detail;
    this.emit('net:status', {
      status: this._status,
      detail: this._statusDetail,
      role: this._role,
      roomCode: this._roomCode,
      pingMs: this._pingMs,
      iceType: this._iceType,
    });
  }

  /**
   * Host creates a room under the deterministic PeerJS ID derived from roomCode.
   * The roomCode is also used as the shared 6-character game seed.
   */
  hostRoom(roomCode) {
    this.stop();
    const PeerCtor = this._resolvePeerClass();
    if (!PeerCtor) {
      this._emitNetStatus('error', 'PeerJS library failed to load. Check internet connection.');
      return;
    }

    this._role = 'host';
    this._roomCode = roomCode.toUpperCase();
    this._seed = this._roomCode;
    this._emitNetStatus('opening', 'Opening room on signaling server...');

    const peerId = getHostPeerId(this._roomCode);
    this._peer = new PeerCtor(peerId, {
      debug: 0,
      config: { iceServers: ICE_SERVERS },
    });

    this._peer.on('open', () => {
      this._emitNetStatus('waiting', `Room ${this._roomCode} ready — waiting for Rival...`);
    });

    this._peer.on('connection', (conn) => {
      // Only accept first rival connection while waiting
      if (this._conn && this._conn.open) {
        conn.close();
        return;
      }
      this._attachConnection(conn);
    });

    this._peer.on('error', (err) => {
      const msg =
        err?.type === 'unavailable-id'
          ? `Room ${this._roomCode} is already in use. Tap 🎲 for a fresh code.`
          : err?.type === 'network' || err?.type === 'server-error'
            ? 'Could not reach signaling server. Check your connection.'
            : `Connection error (${err?.type || 'unknown'}).`;
      this._emitNetStatus('error', msg);
    });

    this._peer.on('disconnected', () => {
      if (this._status === 'waiting') {
        this._emitNetStatus('disconnected', 'Signaling server disconnected.');
      }
    });
  }

  /**
   * Guest joins an existing Host room by 6-character code.
   */
  joinRoom(roomCode) {
    this.stop();
    const PeerCtor = this._resolvePeerClass();
    if (!PeerCtor) {
      this._emitNetStatus('error', 'PeerJS library failed to load. Check internet connection.');
      return;
    }

    this._role = 'guest';
    this._roomCode = roomCode.toUpperCase();
    this._seed = this._roomCode;
    this._emitNetStatus('connecting', `Finding Room ${this._roomCode}...`);

    this._peer = new PeerCtor(undefined, {
      debug: 0,
      config: { iceServers: ICE_SERVERS },
    });

    this._connectTimer = setTimeout(() => {
      if (this._status !== 'connected') {
        this._emitNetStatus(
          'error',
          'Timed out connecting (likely blocked by strict cellular NAT/firewall). Try Wi-Fi, or we can switch to a hosted relay.'
        );
        this.stop(true);
      }
    }, CONNECT_TIMEOUT_MS);

    this._peer.on('open', () => {
      this._emitNetStatus('connecting', `Punching P2P tunnel to ${this._roomCode}...`);
      const targetId = getHostPeerId(this._roomCode);
      const conn = this._peer.connect(targetId, { reliable: true });
      this._attachConnection(conn);
    });

    this._peer.on('error', (err) => {
      clearTimeout(this._connectTimer);
      const msg =
        err?.type === 'peer-unavailable'
          ? `Room ${this._roomCode} not found. Ask Host to create the room first.`
          : err?.type === 'network' || err?.type === 'server-error'
            ? 'Could not reach signaling server. Check your internet connection.'
            : `P2P error (${err?.type || 'unknown'}). Strict cellular NAT may be blocking WebRTC.`;
      this._emitNetStatus('error', msg);
    });
  }

  _attachConnection(conn) {
    this._conn = conn;

    conn.on('open', () => {
      clearTimeout(this._connectTimer);
      this._lastPongAt = Date.now();
      this._emitNetStatus('connected', 'Direct P2P Connected!');
      this._startHeartbeat();
      this._probeIceCandidateType();

      if (this._role === 'host') {
        this._send({
          type: 'match:start',
          seed: this._seed,
          roomCode: this._roomCode,
        });
        this.emit('net:match_start', {
          seed: this._seed,
          roomCode: this._roomCode,
          role: 'host',
        });
      }
    });

    conn.on('data', (msg) => {
      this._handleIncoming(msg);
    });

    conn.on('close', () => {
      this._stopTimers();
      this._emitNetStatus('disconnected', 'Rival disconnected.');
      this.emit('net:peer_left', { reason: 'Rival disconnected from the race.' });
    });

    conn.on('error', () => {
      this._stopTimers();
      this._emitNetStatus('error', 'P2P channel dropped (cellular network switch or firewall).');
    });
  }

  _startHeartbeat() {
    this._stopTimers();
    this._pingTimer = setInterval(() => {
      if (!this._conn || !this._conn.open) return;
      this._send({ type: 'ping', t: Date.now() });
      this._probeIceCandidateType();
    }, PING_INTERVAL_MS);
  }

  async _probeIceCandidateType() {
    try {
      const pc = this._conn?.peerConnection;
      if (!pc || typeof pc.getStats !== 'function') return;
      const stats = await pc.getStats();
      let selectedPair = null;
      const localCandidates = new Map();

      stats.forEach((report) => {
        if (report.type === 'local-candidate') {
          localCandidates.set(report.id, report);
        }
        if (
          report.type === 'candidate-pair' &&
          (report.selected || report.state === 'succeeded')
        ) {
          if (!selectedPair || report.selected) {
            selectedPair = report;
          }
        }
      });

      if (selectedPair && selectedPair.localCandidateId) {
        const cand = localCandidates.get(selectedPair.localCandidateId);
        if (cand?.candidateType && cand.candidateType !== this._iceType) {
          this._iceType = cand.candidateType;
          this._emitNetStatus(this._status, this._statusDetail);
        }
      }
    } catch {
      // Ignore stats errors on older mobile WebViews
    }
  }

  _send(payload) {
    if (!this._conn || !this._conn.open) return false;
    try {
      this._conn.send(payload);
      return true;
    } catch {
      return false;
    }
  }

  _handleIncoming(msg) {
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'ping':
        this._send({ type: 'pong', t: msg.t });
        break;

      case 'pong':
        this._lastPongAt = Date.now();
        this._pingMs = Math.max(1, Date.now() - Number(msg.t || Date.now()));
        this._emitNetStatus(this._status, this._statusDetail);
        break;

      case 'match:start':
        this._seed = msg.seed;
        this.emit('net:match_start', {
          seed: msg.seed,
          roomCode: msg.roomCode || this._roomCode,
          role: this._role,
        });
        break;

      case 'match:rematch':
        this._seed = msg.seed;
        this.emit('net:rematch', { seed: msg.seed });
        break;

      case 'progress': {
        const p = msg.payload || {};
        const info = getBlindInfo(p.ante || 1, p.blindIndex || 0);
        const target = Math.max(1, Number(p.target || info.baseTarget));
        const score = Math.max(0, Number(p.score || 0));
        const phase = p.phase || 'blind';
        this.emit('rival:state', {
          ante: info.ante,
          blindIndex: info.blindIndex,
          overallIndex: info.overallIndex,
          blindName: p.blindName || info.shortName,
          score,
          target,
          progress: phase === 'shop' ? 1 : Math.min(1, score / target),
          phase,
          handsLeft: p.handsLeft ?? 4,
          discardsLeft: p.discardsLeft ?? 3,
          cash: p.cash ?? 0,
          deckSize: Number(p.deckSize || 52),
          jokers: Array.isArray(p.jokers) ? p.jokers : [],
          activeCurses: Array.isArray(p.activeCurses) ? p.activeCurses : [],
          queuedCurses: Array.isArray(p.queuedCurses) ? p.queuedCurses : [],
          lastPlay: p.lastPlay || null,
          recentLog: Array.isArray(p.recentLog) ? p.recentLog : [],
        });
        break;
      }

      case 'card':
        if (msg.card) {
          this.emit('rival:card', {
            card: msg.card,
            senderOverallIndex: Number(msg.senderOverallIndex || 0),
          });
        }
        break;

      case 'curse':
        if (msg.curse) {
          this.emit('rival:curse', { curse: msg.curse });
        }
        break;

      case 'ante':
        if (typeof msg.ante === 'number') {
          this.emit('rival:ante', { ante: msg.ante });
        }
        break;

      case 'finished': {
        const res = msg.result || {};
        // Translate opponent's win/loss into rival:finished contract
        const rivalWon = Boolean(res.won);
        const reason = rivalWon
          ? 'Rival conquered Ante 8 Final Boss first!'
          : 'Rival busted on a Blind — Sudden Death Victory!';
        this.emit('rival:finished', { won: rivalWon, reason });
        break;
      }

      default:
        break;
    }
  }

  /* ========================================================================
     RivalTransport Contract Methods
     ======================================================================== */
  start() {
    // PeerJS connection is already opened during lobby handshake
  }

  stop(keepStatus = false) {
    this._stopTimers();
    try {
      if (this._conn) this._conn.close();
    } catch {}
    try {
      if (this._peer) this._peer.destroy();
    } catch {}
    this._conn = null;
    this._peer = null;
    this._pingMs = null;
    this._iceType = 'unknown';
    if (!keepStatus) {
      this._status = 'idle';
      this._statusDetail = '';
    }
  }

  _stopTimers() {
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
  }

  sendPlayerProgress(progress) {
    this._send({ type: 'progress', payload: progress });
  }

  sendCardToRival(card, senderOverallIndex) {
    this._send({ type: 'card', card, senderOverallIndex });
  }

  sendCurseToRival(curseInstance) {
    this._send({ type: 'curse', curse: curseInstance });
  }

  notifyPlayerEnteredAnte(ante) {
    this._send({ type: 'ante', ante });
  }

  notifyPlayerFinished(result) {
    this._send({ type: 'finished', result });
  }

  sendRematch(newSeed) {
    this._seed = newSeed;
    return this._send({ type: 'match:rematch', seed: newSeed });
  }

  isConnected() {
    return Boolean(this._conn && this._conn.open);
  }
}
