/**
 * Web Audio API sound synthesizer for warning cues and end-of-time alerts.
 * Requires no external audio assets and works offline.
 */

export const SOUND_OPTIONS = [
  { id: 'chime', label: 'Soft Chime' },
  { id: 'bell', label: 'Debate Bell' },
  { id: 'beep', label: 'Digital Beep' },
  { id: 'gavel', label: 'Double Tap (Gavel)' },
];

class SoundEngine {
  constructor() {
    this.ctx = null;
  }

  _ensureContext() {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /**
   * Unlock audio context during a user interaction (e.g., pressing Start).
   */
  unlock() {
    this._ensureContext();
  }

  /**
   * Play a synthesized cue.
   * @param {'chime'|'bell'|'beep'|'gavel'} type
   * @param {'warning'|'end'} role
   * @param {number} volume 0..1
   */
  play(type = 'chime', role = 'warning', volume = 0.75) {
    const ctx = this._ensureContext();
    if (!ctx) return;

    const safeVolume = Math.max(0.02, Math.min(1, Number(volume) || 0.75));
    const now = ctx.currentTime;

    if (type === 'chime') {
      if (role === 'warning') {
        this._tone(ctx, 587.33, now, 0.22, 'sine', safeVolume * 0.45);
        this._tone(ctx, 880, now + 0.14, 0.28, 'sine', safeVolume * 0.35);
      } else {
        this._tone(ctx, 880, now, 0.2, 'triangle', safeVolume * 0.5);
        this._tone(ctx, 659.25, now + 0.16, 0.25, 'triangle', safeVolume * 0.45);
        this._tone(ctx, 523.25, now + 0.34, 0.45, 'sine', safeVolume * 0.5);
      }
      return;
    }

    if (type === 'bell') {
      const base = role === 'warning' ? 784 : 659.25;
      this._tone(ctx, base, now, role === 'warning' ? 0.5 : 0.75, 'sine', safeVolume * 0.55);
      this._tone(ctx, base * 2, now, 0.35, 'sine', safeVolume * 0.2);
      if (role === 'end') {
        this._tone(ctx, base, now + 0.35, 0.75, 'sine', safeVolume * 0.55);
      }
      return;
    }

    if (type === 'beep') {
      if (role === 'warning') {
        this._tone(ctx, 880, now, 0.14, 'square', safeVolume * 0.18);
      } else {
        this._tone(ctx, 1046.5, now, 0.14, 'square', safeVolume * 0.22);
        this._tone(ctx, 1046.5, now + 0.2, 0.14, 'square', safeVolume * 0.22);
        this._tone(ctx, 1046.5, now + 0.4, 0.28, 'square', safeVolume * 0.25);
      }
      return;
    }

    if (type === 'gavel') {
      this._knock(ctx, now, safeVolume * 0.65);
      if (role === 'end') {
        this._knock(ctx, now + 0.22, safeVolume * 0.7);
        this._knock(ctx, now + 0.44, safeVolume * 0.75);
      }
    }
  }

  _tone(ctx, freq, startTime, duration, oscType, gainPeak) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = oscType;
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, gainPeak), startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  _knock(ctx, startTime, gainPeak) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, startTime);
    osc.frequency.exponentialRampToValueAtTime(75, startTime + 0.09);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, gainPeak), startTime + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.12);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startTime);
    osc.stop(startTime + 0.14);
  }
}

export const soundEngine = new SoundEngine();
