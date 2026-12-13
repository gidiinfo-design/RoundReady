/**
 * Local-midnight daily free allowance tracker (6 minutes = 360,000 ms per local day).
 * Only decrements while the debate timer is actively running.
 */

export const FREE_DAILY_LIMIT_MS = 6 * 60 * 1000; // 360,000 ms (6 minutes)
export const FREE_MAX_TIMER_SECONDS = 360; // 6 minutes max per speaker on free tier

/**
 * Return local calendar date key as YYYY-MM-DD in the user's local timezone.
 * @param {Date} [date]
 */
export function getLocalDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Compute milliseconds until the next local midnight.
 * @param {Date} [now]
 */
export function getMsUntilLocalMidnight(now = new Date()) {
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
  return Math.max(0, nextMidnight.getTime() - now.getTime());
}

export class DailyAllowanceTracker {
  /**
   * @param {{ dateKey?: string, usedMs?: number }} [initialState]
   * @param {number} [limitMs]
   */
  constructor(initialState = {}, limitMs = FREE_DAILY_LIMIT_MS, now = new Date()) {
    this.limitMs = limitMs;
    const today = getLocalDateKey(now);
    const savedDate = typeof initialState?.dateKey === 'string' ? initialState.dateKey : today;
    const savedUsed = Number(initialState?.usedMs);
    if (savedDate === today && Number.isFinite(savedUsed) && savedUsed >= 0) {
      this.state = {
        dateKey: today,
        usedMs: Math.min(limitMs, savedUsed),
      };
    } else {
      this.state = {
        dateKey: today,
        usedMs: 0,
      };
    }
  }

  /**
   * Reset usedMs to 0 if the user's local calendar date has rolled past midnight.
   * @param {Date} [now]
   * @returns {boolean} True if a midnight reset occurred
   */
  syncDate(now = new Date()) {
    const today = getLocalDateKey(now);
    if (today !== this.state.dateKey) {
      this.state = {
        dateKey: today,
        usedMs: 0,
      };
      return true;
    }
    return false;
  }

  /**
   * Consume elapsed milliseconds only when the debate timer is actively running.
   * @param {number} deltaMs
   * @param {boolean} isTimerRunning
   * @param {Date} [now]
   */
  consume(deltaMs, isTimerRunning, now = new Date()) {
    const resetOccurred = this.syncDate(now);
    if (isTimerRunning && deltaMs > 0) {
      this.state.usedMs = Math.min(this.limitMs, this.state.usedMs + deltaMs);
    }
    const remainingMs = this.getRemainingMs(now);
    return {
      resetOccurred,
      usedMs: this.state.usedMs,
      remainingMs,
      exhausted: remainingMs <= 0,
    };
  }

  getRemainingMs(now = new Date()) {
    this.syncDate(now);
    return Math.max(0, this.limitMs - this.state.usedMs);
  }

  isExhausted(now = new Date()) {
    return this.getRemainingMs(now) <= 0;
  }

  toJSON() {
    return { ...this.state };
  }
}
