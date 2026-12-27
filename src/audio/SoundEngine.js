/**
 * Zero-asset procedural Web Audio SFX engine for PokerBattle.
 *
 * Synthesizes tactile casino/arcade sounds (card flicks, chip clinks,
 * rising-pitch Balatro Mult pings, xMult chord bursts, Curse horn,
 * Speed Bonus fanfare) with zero external audio files.
 * Gracefully no-ops in headless Node.js or muted state.
 */

const STORAGE_KEY = 'pokerbattle_muted_v1';

class SoundEngine {
  constructor() {
    this._ctx = null;
    this._muted = false;
    try {
      if (typeof localStorage !== 'undefined') {
        this._muted = localStorage.getItem(STORAGE_KEY) === '1';
      }
    } catch {
      this._muted = false;
    }
  }

  isMuted() {
    return this._muted;
  }

  toggleMute() {
    this._muted = !this._muted;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, this._muted ? '1' : '0');
      }
    } catch {
      // Ignore storage errors in private browsing
    }
    if (!this._muted) {
      this.cardSelect();
    }
    return this._muted;
  }

  _ensureCtx() {
    if (this._muted) return null;
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this._ctx) {
      this._ctx = new AudioCtx();
    }
    if (this._ctx.state === 'suspended') {
      this._ctx.resume().catch(() => {});
    }
    return this._ctx;
  }

  _tone({ freq = 440, endFreq = null, type = 'triangle', duration = 0.09, gain = 0.12, delay = 0 }) {
    const ctx = this._ensureCtx();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    }

    amp.gain.setValueAtTime(0.0001, now);
    amp.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), now + 0.01);
    amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(amp);
    amp.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  _noiseBurst({ duration = 0.045, filterFreq = 2200, gain = 0.08, delay = 0 }) {
    const ctx = this._ensureCtx();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sampleCount * 0.45));
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(filterFreq, now);
    filter.Q.setValueAtTime(1.4, now);

    const amp = ctx.createGain();
    amp.gain.setValueAtTime(gain, now);
    amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(amp);
    amp.connect(ctx.destination);
    src.start(now);
  }

  cardSelect() {
    this._noiseBurst({ duration: 0.032, filterFreq: 2600, gain: 0.09 });
    this._tone({ freq: 520, endFreq: 740, type: 'triangle', duration: 0.055, gain: 0.07 });
  }

  cardDeselect() {
    this._noiseBurst({ duration: 0.028, filterFreq: 1800, gain: 0.07 });
    this._tone({ freq: 420, endFreq: 300, type: 'triangle', duration: 0.05, gain: 0.06 });
  }

  discard() {
    this._noiseBurst({ duration: 0.09, filterFreq: 1200, gain: 0.1 });
    this._tone({ freq: 240, endFreq: 140, type: 'sine', duration: 0.09, gain: 0.07 });
  }

  /** Rising-pitch poker chip clink during card scoring */
  chipTick(step = 0) {
    const pitch = Math.min(1350, 540 * Math.pow(1.065, step));
    this._tone({ freq: pitch, endFreq: pitch * 1.04, type: 'sine', duration: 0.075, gain: 0.11 });
    this._tone({ freq: pitch * 2, type: 'triangle', duration: 0.045, gain: 0.045 });
  }

  /** Escalating Mult / xMult trigger sound */
  multTick(step = 0, isXMult = false) {
    const base = Math.min(1100, 420 * Math.pow(1.08, step));
    if (isXMult) {
      // Punchy harmonic chord burst for xMult finishers
      this._tone({ freq: base, type: 'sawtooth', duration: 0.16, gain: 0.08 });
      this._tone({ freq: base * 1.25, type: 'triangle', duration: 0.18, gain: 0.1, delay: 0.02 });
      this._tone({ freq: base * 1.5, type: 'sine', duration: 0.2, gain: 0.11, delay: 0.04 });
    } else {
      this._tone({ freq: base, endFreq: base * 1.12, type: 'triangle', duration: 0.095, gain: 0.11 });
    }
  }

  /** Dull thud when a Cursed Suit card scores 0 */
  cursedZero() {
    this._tone({ freq: 150, endFreq: 95, type: 'sawtooth', duration: 0.12, gain: 0.09 });
  }

  /** Score slam impact after Chips × Mult resolves */
  handImpact(isBig = false) {
    this._tone({ freq: isBig ? 140 : 120, endFreq: 52, type: 'sine', duration: isBig ? 0.22 : 0.14, gain: isBig ? 0.18 : 0.12 });
    if (isBig) {
      this._tone({ freq: 660, type: 'triangle', duration: 0.14, gain: 0.09, delay: 0.03 });
      this._tone({ freq: 880, type: 'triangle', duration: 0.18, gain: 0.1, delay: 0.08 });
    }
  }

  blindCleared() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      this._tone({ freq: f, type: 'triangle', duration: 0.18, gain: 0.11, delay: i * 0.065 });
    });
  }

  shopBuy() {
    this._tone({ freq: 880, type: 'sine', duration: 0.08, gain: 0.1 });
    this._tone({ freq: 1318.5, type: 'sine', duration: 0.14, gain: 0.1, delay: 0.06 });
  }

  cardSent() {
    this._noiseBurst({ duration: 0.08, filterFreq: 1900, gain: 0.08 });
    this._tone({ freq: 380, endFreq: 760, type: 'triangle', duration: 0.12, gain: 0.09 });
  }

  curseIncoming() {
    this._tone({ freq: 220, endFreq: 155, type: 'sawtooth', duration: 0.18, gain: 0.085 });
    this._tone({ freq: 155, endFreq: 110, type: 'sawtooth', duration: 0.22, gain: 0.085, delay: 0.12 });
  }

  speedBonus() {
    [587.33, 880, 1174.66].forEach((f, i) => {
      this._tone({ freq: f, type: 'triangle', duration: 0.15, gain: 0.1, delay: i * 0.055 });
    });
  }

  suddenDeath() {
    [311.13, 277.18, 233.08, 174.61].forEach((f, i) => {
      this._tone({ freq: f, type: 'sawtooth', duration: 0.22, gain: 0.085, delay: i * 0.11 });
    });
  }
}

export const sound = new SoundEngine();
