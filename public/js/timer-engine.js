import { cloneFormat } from './formats.js';

/**
 * Pure, deterministic state machine for the debate timer.
 * Uses explicit timestamps (ms) so countdowns never drift.
 */
export class DebateTimerEngine {
  /**
   * @param {object} format Debate format with speakers array
   * @param {object} options
   * @param {number} [options.warningSeconds=30]
   * @param {boolean} [options.autoAdvance=true]
   * @param {number} [options.autoAdvanceDelayMs=1500]
   * @param {boolean} [options.autoStartNext=true]
   */
  constructor(format, options = {}) {
    this.options = {
      warningSeconds: 30,
      autoAdvance: true,
      autoAdvanceDelayMs: 1500,
      autoStartNext: true,
      ...options,
    };
    this.loadFormat(format);
  }

  /**
   * Load or replace the debate format and reset the round.
   * @param {object} format
   */
  loadFormat(format) {
    this.format = cloneFormat(format);
    if (this.format.speakers.length === 0) {
      throw new Error('Debate format must include at least one speaker.');
    }
    this.resetDebate();
  }

  /**
   * Update runtime options without resetting an active debate.
   * @param {object} nextOptions
   */
  updateOptions(nextOptions = {}) {
    this.options = {
      ...this.options,
      ...nextOptions,
    };
  }

  /**
   * Reset the entire debate back to Speaker 1 in idle state.
   */
  resetDebate() {
    this.status = 'idle'; // 'idle' | 'running' | 'paused' | 'expired_hold' | 'completed'
    this.currentSpeakerIndex = 0;
    this.lastTickMs = null;
    this.expiredHoldRemainingMs = 0;
    this.warningFiredForCurrent = false;
    this.expiredFiredForCurrent = false;
    this.startedAtIso = null;
    this.completedAtIso = null;
    this.historyRecorded = false;

    this.speakerLogs = this.format.speakers.map((spk, idx) => ({
      speakerNumber: idx + 1,
      id: spk.id,
      name: spk.name,
      phase: spk.phase,
      allottedMs: spk.durationSeconds * 1000,
      elapsedMs: 0,
      outcome: idx === 0 ? 'active' : 'pending',
    }));

    this.remainingMs = this.speakerLogs[0].allottedMs;
  }

  /**
   * Start the timer from idle (or restart if completed).
   * @param {number} nowMs
   */
  start(nowMs = Date.now()) {
    if (this.status === 'completed') {
      this.resetDebate();
    }
    if (this.status === 'idle') {
      this.startedAtIso = new Date().toISOString();
      this.status = 'running';
      this.lastTickMs = nowMs;
      return true;
    }
    if (this.status === 'paused') {
      return this.resume(nowMs);
    }
    return false;
  }

  /**
   * Pause an active countdown or expired hold.
   * @param {number} nowMs
   */
  pause(nowMs = Date.now()) {
    if (this.status === 'running') {
      this.tick(nowMs);
      if (this.status === 'running') {
        this.status = 'paused';
        this.lastTickMs = null;
        return true;
      }
    }
    if (this.status === 'expired_hold') {
      this.tick(nowMs);
      if (this.status === 'expired_hold') {
        this.status = 'paused';
        this.lastTickMs = null;
        return true;
      }
    }
    return false;
  }

  /**
   * Resume from paused state.
   * @param {number} nowMs
   */
  resume(nowMs = Date.now()) {
    if (this.status !== 'paused') return false;
    this.lastTickMs = nowMs;
    if (this.remainingMs <= 0 && this.expiredHoldRemainingMs > 0) {
      this.status = 'expired_hold';
    } else if (this.remainingMs <= 0) {
      this.status = 'expired_hold';
      this.expiredHoldRemainingMs = 0;
    } else {
      this.status = 'running';
    }
    return true;
  }

  /**
   * Reset only the current speaker's timer to its full allotted duration.
   */
  resetCurrentSpeaker() {
    if (this.status === 'completed') {
      this.resetDebate();
      return true;
    }
    const currentLog = this.speakerLogs[this.currentSpeakerIndex];
    currentLog.elapsedMs = 0;
    currentLog.outcome = 'active';
    this.remainingMs = currentLog.allottedMs;
    this.expiredHoldRemainingMs = 0;
    this.warningFiredForCurrent = false;
    this.expiredFiredForCurrent = false;
    this.lastTickMs = null;
    this.status = this.currentSpeakerIndex === 0 && this.getTotalElapsedMs() === 0 ? 'idle' : 'paused';
    return true;
  }

  /**
   * Skip the current speaker and move to the next speaker (or complete the debate).
   * @param {number} nowMs
   * @returns {{ advanced: boolean, completed: boolean, completedRecord: object | null }}
   */
  skipSpeaker(nowMs = Date.now()) {
    if (this.status === 'completed') {
      return { advanced: false, completed: true, completedRecord: null };
    }

    const wasRunning = this.status === 'running' || this.status === 'expired_hold';
    if (this.status === 'running') {
      this.tick(nowMs);
    }

    const currentLog = this.speakerLogs[this.currentSpeakerIndex];
    currentLog.outcome = this.remainingMs <= 0 ? 'expired' : 'skipped';

    const hasNext = this.currentSpeakerIndex < this.speakerLogs.length - 1;
    if (hasNext) {
      this._moveToSpeaker(this.currentSpeakerIndex + 1, nowMs, wasRunning);
      return { advanced: true, completed: false, completedRecord: null };
    }

    const record = this._completeDebate();
    return { advanced: false, completed: true, completedRecord: record };
  }

  /**
   * Advance clock to nowMs and return transition events.
   * @param {number} nowMs
   */
  tick(nowMs = Date.now()) {
    const events = {
      warningTriggered: false,
      expiredTriggered: false,
      autoAdvanced: false,
      debateCompleted: false,
      completedRecord: null,
    };

    if (this.status !== 'running' && this.status !== 'expired_hold') {
      return events;
    }

    if (this.lastTickMs === null) {
      this.lastTickMs = nowMs;
      return events;
    }

    const deltaMs = Math.max(0, nowMs - this.lastTickMs);
    this.lastTickMs = nowMs;

    if (deltaMs === 0) return events;

    if (this.status === 'running') {
      const currentLog = this.speakerLogs[this.currentSpeakerIndex];
      const consumedMs = Math.min(deltaMs, this.remainingMs);
      this.remainingMs = Math.max(0, this.remainingMs - consumedMs);
      currentLog.elapsedMs = Math.min(currentLog.allottedMs, currentLog.elapsedMs + consumedMs);

      const effectiveWarningMs = this.getEffectiveWarningMs(currentLog.allottedMs);
      if (
        !this.warningFiredForCurrent &&
        this.remainingMs > 0 &&
        effectiveWarningMs > 0 &&
        this.remainingMs <= effectiveWarningMs
      ) {
        this.warningFiredForCurrent = true;
        events.warningTriggered = true;
      }

      if (this.remainingMs <= 0) {
        this.remainingMs = 0;
        currentLog.outcome = 'expired';
        if (!this.expiredFiredForCurrent) {
          this.expiredFiredForCurrent = true;
          events.expiredTriggered = true;
        }

        const hasNext = this.currentSpeakerIndex < this.speakerLogs.length - 1;
        if (!hasNext) {
          events.debateCompleted = true;
          events.completedRecord = this._completeDebate();
          return events;
        }

        if (this.options.autoAdvance) {
          const leftoverMs = deltaMs - consumedMs;
          const delayMs = Math.max(0, Number(this.options.autoAdvanceDelayMs) || 0);
          if (delayMs === 0 || leftoverMs >= delayMs) {
            this._moveToSpeaker(this.currentSpeakerIndex + 1, nowMs, this.options.autoStartNext);
            events.autoAdvanced = true;
          } else {
            this.status = 'expired_hold';
            this.expiredHoldRemainingMs = delayMs - leftoverMs;
          }
        } else {
          this.status = 'paused';
          this.lastTickMs = null;
        }
      }
      return events;
    }

    if (this.status === 'expired_hold') {
      this.expiredHoldRemainingMs = Math.max(0, this.expiredHoldRemainingMs - deltaMs);
      if (this.expiredHoldRemainingMs <= 0) {
        const hasNext = this.currentSpeakerIndex < this.speakerLogs.length - 1;
        if (hasNext) {
          this._moveToSpeaker(this.currentSpeakerIndex + 1, nowMs, this.options.autoStartNext);
          events.autoAdvanced = true;
        } else {
          events.debateCompleted = true;
          events.completedRecord = this._completeDebate();
        }
      }
    }

    return events;
  }

  _moveToSpeaker(nextIndex, nowMs, shouldRun) {
    this.currentSpeakerIndex = nextIndex;
    const nextLog = this.speakerLogs[nextIndex];
    nextLog.outcome = 'active';
    this.remainingMs = nextLog.allottedMs;
    this.expiredHoldRemainingMs = 0;
    this.warningFiredForCurrent = false;
    this.expiredFiredForCurrent = false;
    if (!this.startedAtIso && shouldRun) {
      this.startedAtIso = new Date().toISOString();
    }
    if (shouldRun) {
      this.status = 'running';
      this.lastTickMs = nowMs;
    } else {
      this.status = 'paused';
      this.lastTickMs = null;
    }
  }

  _completeDebate() {
    this.status = 'completed';
    this.lastTickMs = null;
    this.expiredHoldRemainingMs = 0;
    if (!this.startedAtIso) {
      this.startedAtIso = new Date().toISOString();
    }
    this.completedAtIso = new Date().toISOString();
    if (!this.historyRecorded) {
      this.historyRecorded = true;
      return this.buildHistoryRecord();
    }
    return null;
  }

  /**
   * Compute effective warning threshold in ms for a given speech length.
   * Ensures speeches start in the green zone even if configured warning >= speech duration.
   * @param {number} allottedMs
   */
  getEffectiveWarningMs(allottedMs) {
    const requestedMs = Math.max(0, Number(this.options.warningSeconds) || 0) * 1000;
    if (requestedMs === 0 || allottedMs <= 1000) return 0;
    if (requestedMs >= allottedMs) {
      return Math.floor(allottedMs / 2);
    }
    return requestedMs;
  }

  /**
   * Return current visual zone: 'plenty' (green) | 'warning' (yellow) | 'expired' (red).
   */
  getColorZone() {
    if (this.status === 'expired_hold' || this.status === 'completed' || this.remainingMs <= 0) {
      return 'expired';
    }
    const currentLog = this.speakerLogs[this.currentSpeakerIndex];
    const effectiveWarningMs = this.getEffectiveWarningMs(currentLog.allottedMs);
    if (effectiveWarningMs > 0 && this.remainingMs <= effectiveWarningMs) {
      return 'warning';
    }
    return 'plenty';
  }

  /**
   * Return total elapsed speaking time across all speakers in milliseconds.
   */
  getTotalElapsedMs() {
    return this.speakerLogs.reduce((sum, item) => sum + item.elapsedMs, 0);
  }

  /**
   * Return total allotted time across all speakers in milliseconds.
   */
  getTotalAllottedMs() {
    return this.speakerLogs.reduce((sum, item) => sum + item.allottedMs, 0);
  }

  /**
   * Return current speaker progress ratio from 0 to 1 (elapsed / allotted).
   */
  getCurrentSpeakerProgress() {
    const current = this.speakerLogs[this.currentSpeakerIndex];
    if (!current || current.allottedMs <= 0) return 1;
    const elapsed = current.allottedMs - this.remainingMs;
    return Math.min(1, Math.max(0, elapsed / current.allottedMs));
  }

  /**
   * Return overall debate progress ratio from 0 to 1.
   */
  getOverallProgress() {
    const total = this.getTotalAllottedMs();
    if (total <= 0) return 1;
    const completedAllotted = this.speakerLogs
      .slice(0, this.currentSpeakerIndex)
      .reduce((sum, item) => sum + item.allottedMs, 0);
    const current = this.speakerLogs[this.currentSpeakerIndex];
    const currentConsumed =
      this.status === 'completed'
        ? current.allottedMs
        : Math.max(0, current.allottedMs - this.remainingMs);
    return Math.min(1, Math.max(0, (completedAllotted + currentConsumed) / total));
  }

  /**
   * Return structured UI snapshot.
   */
  getSnapshot() {
    const current = this.speakerLogs[this.currentSpeakerIndex];
    const next =
      this.currentSpeakerIndex < this.speakerLogs.length - 1
        ? this.speakerLogs[this.currentSpeakerIndex + 1]
        : null;

    return {
      formatId: this.format.id,
      formatName: this.format.name,
      status: this.status,
      colorZone: this.getColorZone(),
      currentSpeakerIndex: this.currentSpeakerIndex,
      speakerNumber: this.currentSpeakerIndex + 1,
      totalSpeakers: this.speakerLogs.length,
      currentSpeaker: { ...current },
      nextSpeaker: next ? { ...next } : null,
      remainingMs: this.remainingMs,
      expiredHoldRemainingMs: this.expiredHoldRemainingMs,
      totalElapsedMs: this.getTotalElapsedMs(),
      totalAllottedMs: this.getTotalAllottedMs(),
      speakerProgress: this.getCurrentSpeakerProgress(),
      overallProgress: this.getOverallProgress(),
      speakerLogs: this.speakerLogs.map((s) => ({ ...s })),
    };
  }

  /**
   * Create a persistent history record for a completed debate.
   */
  buildHistoryRecord() {
    return {
      id: `deb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      formatId: this.format.id,
      formatName: this.format.name,
      startedAt: this.startedAtIso || new Date().toISOString(),
      completedAt: this.completedAtIso || new Date().toISOString(),
      totalElapsedMs: this.getTotalElapsedMs(),
      totalAllottedMs: this.getTotalAllottedMs(),
      speakerCount: this.speakerLogs.length,
      speakers: this.speakerLogs.map((s) => ({
        speakerNumber: s.speakerNumber,
        name: s.name,
        phase: s.phase,
        allottedMs: s.allottedMs,
        elapsedMs: s.elapsedMs,
        outcome: s.outcome === 'active' ? 'completed' : s.outcome,
      })),
    };
  }
}
