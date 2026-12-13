import { PRESET_FORMATS, cloneFormat } from './formats.js';

const STORAGE_KEYS = {
  settings: 'roundReady.settings.v1',
  customFormats: 'roundReady.customFormats.v1',
  activeFormat: 'roundReady.activeFormat.v1',
  history: 'roundReady.history.v1',
  installId: 'roundReady.installId.v1',
  license: 'roundReady.license.v1',
  dailyAllowance: 'roundReady.dailyAllowance.v1',
  pendingPayment: 'roundReady.pendingPayment.v1',
  auth: 'roundReady.auth.v1',
};

export const COLOR_PALETTES = {
  classic: {
    label: 'Classic Traffic Light',
    plenty: '#15803d',
    warning: '#ca8a04',
    expired: '#dc2626',
  },
  vibrant: {
    label: 'Vibrant Stage',
    plenty: '#10b981',
    warning: '#f59e0b',
    expired: '#ef4444',
  },
  colorblind: {
    label: 'Colorblind-Safe (Blue / Amber / Crimson)',
    plenty: '#0284c7',
    warning: '#d97706',
    expired: '#be123c',
  },
};

export const DEFAULT_SETTINGS = {
  warningSeconds: 30,
  warningSoundEnabled: true,
  endSoundEnabled: true,
  warningSoundType: 'chime',
  endSoundType: 'gavel',
  volume: 0.75,
  autoAdvance: true,
  autoAdvanceDelayMs: 1500,
  autoStartNext: true,
  theme: 'light', // 'light' | 'dark'
  colorPalette: 'classic',
  colors: {
    plenty: COLOR_PALETTES.classic.plenty,
    warning: COLOR_PALETTES.classic.warning,
    expired: COLOR_PALETTES.classic.expired,
  },
};

function safeRead(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function safeWrite(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function loadSettings() {
  const saved = safeRead(STORAGE_KEYS.settings, {});
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    colors: {
      ...DEFAULT_SETTINGS.colors,
      ...(saved?.colors || {}),
    },
  };
}

export function saveSettings(settings) {
  safeWrite(STORAGE_KEYS.settings, settings);
}

export function loadCustomFormats() {
  const list = safeRead(STORAGE_KEYS.customFormats, []);
  if (!Array.isArray(list)) return [];
  return list.map((fmt) => ({ ...cloneFormat(fmt), isCustom: true }));
}

export function saveCustomFormats(formats) {
  safeWrite(
    STORAGE_KEYS.customFormats,
    formats.map((f) => ({ ...cloneFormat(f), isCustom: true })),
  );
}

export function loadActiveFormat() {
  const saved = safeRead(STORAGE_KEYS.activeFormat, null);
  if (saved && Array.isArray(saved.speakers) && saved.speakers.length > 0) {
    return cloneFormat(saved);
  }
  return cloneFormat(PRESET_FORMATS[0]);
}

export function saveActiveFormat(format) {
  safeWrite(STORAGE_KEYS.activeFormat, cloneFormat(format));
}

export function loadHistory() {
  const list = safeRead(STORAGE_KEYS.history, []);
  return Array.isArray(list) ? list : [];
}

export function saveHistory(history) {
  safeWrite(STORAGE_KEYS.history, history);
}

export function addHistoryRecord(record) {
  const current = loadHistory();
  const next = [record, ...current].slice(0, 100);
  saveHistory(next);
  return next;
}

/**
 * Compute readable foreground color (#ffffff or #0f172a) for a hex background color.
 * @param {string} hex
 */
export function getReadableTextColor(hex) {
  const cleaned = String(hex || '').replace('#', '');
  if (cleaned.length !== 6) return '#ffffff';
  const r = parseInt(cleaned.slice(0, 2), 16) / 255;
  const g = parseInt(cleaned.slice(2, 4), 16) / 255;
  const b = parseInt(cleaned.slice(4, 6), 16) / 255;
  const linear = [r, g, b].map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  return luminance > 0.22 ? '#0f172a' : '#ffffff';
}

export function getOrCreateInstallId() {
  const existing = safeRead(STORAGE_KEYS.installId, null);
  if (typeof existing === 'string' && existing.length >= 8) {
    return existing;
  }
  const generated =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `rr_${crypto.randomUUID()}`
      : `rr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  safeWrite(STORAGE_KEYS.installId, generated);
  return generated;
}

export function loadLicense() {
  const saved = safeRead(STORAGE_KEYS.license, null);
  if (!saved || typeof saved !== 'object') {
    return { unlocked: false, code: null, email: null, redeemedAt: null };
  }
  return {
    unlocked: Boolean(saved.unlocked && saved.code),
    code: saved.code || null,
    email: saved.email || null,
    redeemedAt: saved.redeemedAt || null,
  };
}

export function saveLicense(license) {
  safeWrite(STORAGE_KEYS.license, license);
}

export function clearLicense() {
  try {
    window.localStorage.removeItem(STORAGE_KEYS.license);
  } catch {
    // Ignore
  }
}

export function loadDailyAllowance() {
  return safeRead(STORAGE_KEYS.dailyAllowance, null);
}

export function saveDailyAllowance(state) {
  safeWrite(STORAGE_KEYS.dailyAllowance, state);
}

export function loadPendingPayment() {
  return safeRead(STORAGE_KEYS.pendingPayment, null);
}

export function savePendingPayment(payment) {
  safeWrite(STORAGE_KEYS.pendingPayment, payment);
}

export function loadAuthSession() {
  const saved = safeRead(STORAGE_KEYS.auth, null);
  if (!saved || typeof saved !== 'object') {
    return { token: '', user: null };
  }
  return {
    token: typeof saved.token === 'string' ? saved.token : '',
    user: saved.user && typeof saved.user === 'object' ? saved.user : null,
  };
}

export function saveAuthSession(session) {
  safeWrite(STORAGE_KEYS.auth, session);
}

export function clearAuthSession() {
  try {
    window.localStorage.removeItem(STORAGE_KEYS.auth);
  } catch {
    // Ignore
  }
}

