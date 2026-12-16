import {
  PRESET_FORMATS,
  PHASE_SUGGESTIONS,
  cloneFormat,
  resizeSpeakers,
  formatSeconds,
  formatElapsedMs,
} from './formats.js';
import { DebateTimerEngine } from './timer-engine.js';
import { SOUND_OPTIONS, soundEngine } from './audio.js';
import {
  COLOR_PALETTES,
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  loadCustomFormats,
  saveCustomFormats,
  loadActiveFormat,
  saveActiveFormat,
  loadHistory,
  saveHistory,
  addHistoryRecord,
  getReadableTextColor,
  getOrCreateInstallId,
  loadLicense,
  saveLicense,
  clearLicense,
  loadDailyAllowance,
  saveDailyAllowance,
  loadPendingPayment,
  savePendingPayment,
  loadAuthSession,
  saveAuthSession,
  clearAuthSession,
} from './storage.js';
import {
  FREE_DAILY_LIMIT_MS,
  FREE_MAX_TIMER_SECONDS,
  DailyAllowanceTracker,
} from './daily-allowance.js';
import { renderQrSvg } from './qr.js';
import { computeSpeakerStatistics } from './stats.js';

// Runtime config (hydrated from /api/config)
let appConfig = {
  appName: 'RoundReady',
  priceInr: 100,
  freeMaxSeconds: FREE_MAX_TIMER_SECONDS,
  upiDeliveryMode: 'email',
  upiId: '',
  upiPayeeName: 'RoundReady',
  supportEmail: 'urwebdev.support@gmail.com',
};

// State
const installId = getOrCreateInstallId();
let authSession = loadAuthSession();
let currentUser = authSession.user;
let authToken = authSession.token;
let postAuthAction = null; // 'activate' | null
let settings = loadSettings();
let customFormats = loadCustomFormats();
let activeFormat = loadActiveFormat();
let draftFormat = cloneFormat(activeFormat);
let historyList = loadHistory();
let activeView = 'timer';
let tickIntervalId = null;
let midnightCheckId = null;
let wakeLockSentinel = null;
let toastTimerId = null;
let adminPasscode = '';

const allowanceTracker = new DailyAllowanceTracker(loadDailyAllowance(), FREE_DAILY_LIMIT_MS);
saveDailyAllowance(allowanceTracker.toJSON());

function isProUnlocked() {
  return Boolean(currentUser?.unlocked);
}

function getAuthHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  return headers;
}

// Ensure free tier doesn't retain locked settings/format on boot
function enforcePlanOnState() {
  if (isProUnlocked()) return;
  if (settings.warningSoundType !== 'chime') settings.warningSoundType = 'chime';
  if (settings.endSoundType !== 'chime') settings.endSoundType = 'chime';
  if (activeFormat.speakers.some((s) => s.durationSeconds > FREE_MAX_TIMER_SECONDS)) {
    activeFormat = cloneFormat(PRESET_FORMATS[0]);
    draftFormat = cloneFormat(activeFormat);
    saveActiveFormat(activeFormat);
  }
}

enforcePlanOnState();

const engine = new DebateTimerEngine(activeFormat, {
  warningSeconds: settings.warningSeconds,
  autoAdvance: settings.autoAdvance,
  autoAdvanceDelayMs: settings.autoAdvanceDelayMs,
  autoStartNext: settings.autoStartNext,
});

// DOM References
const el = {
  headerFormatLabel: document.getElementById('header-format-label'),
  planBadgeBtn: document.getElementById('plan-badge-btn'),
  btnAccountTopbar: document.getElementById('btn-account-topbar'),
  btnOpenActivateTopbar: document.getElementById('btn-open-activate-topbar'),
  navTabs: document.querySelectorAll('.nav-tab, .mobile-nav-btn'),
  views: {
    timer: document.getElementById('view-timer'),
    setup: document.getElementById('view-setup'),
    customize: document.getElementById('view-customize'),
    history: document.getElementById('view-history'),
    admin: document.getElementById('view-admin'),
    auth: document.getElementById('view-auth'),
  },
  historyCountBadge: document.getElementById('history-count-badge'),
  quickSoundBtn: document.getElementById('quick-sound-btn'),
  quickSoundIcon: document.getElementById('quick-sound-icon'),
  themeToggleBtn: document.getElementById('theme-toggle-btn'),
  themeToggleIcon: document.getElementById('theme-toggle-icon'),
  srAnnouncer: document.getElementById('sr-announcer'),
  srAlert: document.getElementById('sr-alert'),
  toastBanner: document.getElementById('toast-banner'),

  // Allowance & Ads
  dailyAllowanceBar: document.getElementById('daily-allowance-bar'),
  dailyRemainingLabel: document.getElementById('daily-remaining-label'),
  btnUpgradeBanner: document.getElementById('btn-upgrade-banner'),
  freeAdSlot: document.getElementById('free-ad-slot'),
  btnAdUpgrade: document.getElementById('btn-ad-upgrade'),

  // Timer view
  speakerNumberLabel: document.getElementById('speaker-number-label'),
  debatePhaseLabel: document.getElementById('debate-phase-label'),
  totalElapsedLabel: document.getElementById('total-elapsed-label'),
  timerStage: document.getElementById('timer-stage'),
  timerStatusBadge: document.getElementById('timer-status-badge'),
  warningHintPill: document.getElementById('warning-hint-pill'),
  currentSpeakerName: document.getElementById('current-speaker-name'),
  countdownDisplay: document.getElementById('countdown-display'),
  expiredSubtext: document.getElementById('expired-subtext'),
  speechProgressPct: document.getElementById('speech-progress-pct'),
  speakerProgressTrack: document.getElementById('speaker-progress-track'),
  speakerProgressFill: document.getElementById('speaker-progress-fill'),
  overallProgressLabel: document.getElementById('overall-progress-label'),
  overallProgressTrack: document.getElementById('overall-progress-track'),
  overallProgressFill: document.getElementById('overall-progress-fill'),
  upNextLabel: document.getElementById('up-next-label'),
  btnStart: document.getElementById('btn-start'),
  btnPause: document.getElementById('btn-pause'),
  btnResume: document.getElementById('btn-resume'),
  btnReset: document.getElementById('btn-reset'),
  btnSkip: document.getElementById('btn-skip'),
  btnResetRound: document.getElementById('btn-reset-round'),
  btnEditSetupShortcut: document.getElementById('btn-edit-setup-shortcut'),
  liveSpeakerList: document.getElementById('live-speaker-list'),

  // Setup view
  formatGrid: document.getElementById('format-grid'),
  speakerCountInput: document.getElementById('speaker-count-input'),
  btnDecSpeakers: document.getElementById('btn-dec-speakers'),
  btnIncSpeakers: document.getElementById('btn-inc-speakers'),
  speakerEditorList: document.getElementById('speaker-editor-list'),
  customFormatName: document.getElementById('custom-format-name'),
  btnSaveCustomFormat: document.getElementById('btn-save-custom-format'),
  btnApplySetup: document.getElementById('btn-apply-setup'),

  // Customize view
  warningSecondsInput: document.getElementById('warning-seconds-input'),
  toggleAutoAdvance: document.getElementById('toggle-auto-advance'),
  toggleAutoStartNext: document.getElementById('toggle-auto-start-next'),
  autoAdvanceDelaySelect: document.getElementById('auto-advance-delay-select'),
  toggleWarningSound: document.getElementById('toggle-warning-sound'),
  warningSoundSelect: document.getElementById('warning-sound-select'),
  btnTestWarningSound: document.getElementById('btn-test-warning-sound'),
  toggleEndSound: document.getElementById('toggle-end-sound'),
  endSoundSelect: document.getElementById('end-sound-select'),
  btnTestEndSound: document.getElementById('btn-test-end-sound'),
  volumeSlider: document.getElementById('volume-slider'),
  volumeValueLabel: document.getElementById('volume-value-label'),
  colorPaletteSelect: document.getElementById('color-palette-select'),
  colorPlentyInput: document.getElementById('color-plenty-input'),
  colorWarningInput: document.getElementById('color-warning-input'),
  colorExpiredInput: document.getElementById('color-expired-input'),
  btnResetColors: document.getElementById('btn-reset-colors'),
  licenseStatusSummary: document.getElementById('license-status-summary'),
  btnCustomizeUpgrade: document.getElementById('btn-customize-upgrade'),
  btnCustomizeEnterCode: document.getElementById('btn-customize-enter-code'),
  btnOpenAdminView: document.getElementById('btn-open-admin-view'),
  supportEmailLinkSettings: document.getElementById('support-email-link-settings'),

  // History & Stats view
  historyProLock: document.getElementById('history-pro-lock'),
  historyUnlockedContent: document.getElementById('history-unlocked-content'),
  btnHistoryUpgrade: document.getElementById('btn-history-upgrade'),
  btnHistoryEnterCode: document.getElementById('btn-history-enter-code'),
  statsDebatesPill: document.getElementById('stats-debates-pill'),
  statsSummaryGrid: document.getElementById('stats-summary-grid'),
  statsTableWrap: document.getElementById('stats-table-wrap'),
  historyList: document.getElementById('history-list'),
  historyEmpty: document.getElementById('history-empty'),
  btnClearHistory: document.getElementById('btn-clear-history'),
  btnEmptyGoTimer: document.getElementById('btn-empty-go-timer'),

  // Upgrade & Activation Modal
  upgradeModal: document.getElementById('upgrade-modal'),
  upgradeReasonText: document.getElementById('upgrade-reason-text'),
  btnCloseUpgradeModal: document.getElementById('btn-close-upgrade-modal'),
  tabBtnPay: document.getElementById('tab-btn-pay'),
  tabBtnActivate: document.getElementById('tab-btn-activate'),
  modalPanelPay: document.getElementById('modal-panel-pay'),
  modalPanelActivate: document.getElementById('modal-panel-activate'),
  upiEmailDeliveryBox: document.getElementById('upi-email-delivery-box'),
  upiSenderEmailLabel: document.getElementById('upi-sender-email-label'),
  upiRequestForm: document.getElementById('upi-request-form'),
  upiRequestEmailInput: document.getElementById('upi-request-email-input'),
  upiRequestFeedback: document.getElementById('upi-request-feedback'),
  upiDirectBox: document.getElementById('upi-direct-box'),
  upiQrContainer: document.getElementById('upi-qr-container'),
  officialUpiId: document.getElementById('official-upi-id'),
  btnCopyUpi: document.getElementById('btn-copy-upi'),
  upiDeepLink: document.getElementById('upi-deep-link'),
  paymentSubmitForm: document.getElementById('payment-submit-form'),
  payEmailInput: document.getElementById('pay-email-input'),
  payTxInput: document.getElementById('pay-tx-input'),
  paymentFormFeedback: document.getElementById('payment-form-feedback'),
  activateCodeForm: document.getElementById('activate-code-form'),
  activationCodeInput: document.getElementById('activation-code-input'),
  activateFormFeedback: document.getElementById('activate-form-feedback'),
  activateAuthRequired: document.getElementById('activate-auth-required'),
  activateAccountNote: document.getElementById('activate-account-note'),
  btnActivateGotoLogin: document.getElementById('btn-activate-goto-login'),
  btnActivateGotoSignup: document.getElementById('btn-activate-goto-signup'),
  btnRedeemCode: document.getElementById('btn-redeem-code'),
  supportEmailLinkModal: document.getElementById('support-email-link-modal'),
  supportEmailLinkActivate: document.getElementById('support-email-link-activate'),

  // Auth / Account view
  authFormsContainer: document.getElementById('auth-forms-container'),
  accountProfileCard: document.getElementById('account-profile-card'),
  authTabLogin: document.getElementById('auth-tab-login'),
  authTabSignup: document.getElementById('auth-tab-signup'),
  userLoginForm: document.getElementById('user-login-form'),
  loginEmailInput: document.getElementById('login-email-input'),
  loginPasswordInput: document.getElementById('login-password-input'),
  loginFormFeedback: document.getElementById('login-form-feedback'),
  btnGotoSignup: document.getElementById('btn-goto-signup'),
  userSignupForm: document.getElementById('user-signup-form'),
  signupNameInput: document.getElementById('signup-name-input'),
  signupEmailInput: document.getElementById('signup-email-input'),
  signupPasswordInput: document.getElementById('signup-password-input'),
  signupConfirmInput: document.getElementById('signup-confirm-input'),
  signupFormFeedback: document.getElementById('signup-form-feedback'),
  btnGotoLogin: document.getElementById('btn-goto-login'),
  btnAuthBack: document.getElementById('btn-auth-back'),
  accountPlanPill: document.getElementById('account-plan-pill'),
  accountIdentityLine: document.getElementById('account-identity-line'),
  accountCodeLine: document.getElementById('account-code-line'),
  btnAccountUpgrade: document.getElementById('btn-account-upgrade'),
  btnAccountLogout: document.getElementById('btn-account-logout'),

  // Admin view
  adminLoginCard: document.getElementById('admin-login-card'),
  adminLoginForm: document.getElementById('admin-login-form'),
  adminPasscodeInput: document.getElementById('admin-passcode-input'),
  adminLoginError: document.getElementById('admin-login-error'),
  adminWorkspace: document.getElementById('admin-workspace'),
  adminStatsGrid: document.getElementById('admin-stats-grid'),
  adminIssueForm: document.getElementById('admin-issue-form'),
  adminIssueEmail: document.getElementById('admin-issue-email'),
  adminPaymentsList: document.getElementById('admin-payments-list'),
  adminUpiRequestsList: document.getElementById('admin-upi-requests-list'),
  adminCodesList: document.getElementById('admin-codes-list'),
  adminEmailsList: document.getElementById('admin-emails-list'),
  btnAdminRefresh: document.getElementById('btn-admin-refresh'),
  btnAdminLogout: document.getElementById('btn-admin-logout'),
  btnAdminBack: document.getElementById('btn-admin-back'),
};

/* ---------- Theme, Colors & Plan UI ---------- */

function applyThemeAndColors() {
  document.documentElement.setAttribute('data-theme', settings.theme === 'dark' ? 'dark' : 'light');
  el.themeToggleIcon.textContent = settings.theme === 'dark' ? '☀️' : '🌙';

  const anySoundOn = settings.warningSoundEnabled || settings.endSoundEnabled;
  el.quickSoundIcon.textContent = anySoundOn ? '🔊' : '🔇';
  el.quickSoundBtn.setAttribute('aria-pressed', String(anySoundOn));

  const root = document.documentElement;
  const { plenty, warning, expired } = settings.colors;
  root.style.setProperty('--zone-plenty', plenty);
  root.style.setProperty('--zone-plenty-fg', getReadableTextColor(plenty));
  root.style.setProperty('--zone-warning', warning);
  root.style.setProperty('--zone-warning-fg', getReadableTextColor(warning));
  root.style.setProperty('--zone-expired', expired);
  root.style.setProperty('--zone-expired-fg', getReadableTextColor(expired));
}

function renderPlanUI() {
  const pro = isProUnlocked();

  el.planBadgeBtn.textContent = pro ? 'Pro Unlocked' : 'Free';
  el.planBadgeBtn.classList.toggle('is-pro', pro);
  el.btnOpenActivateTopbar.hidden = pro;
  el.btnAccountTopbar.textContent = currentUser ? currentUser.name || currentUser.email : 'Sign In';

  el.dailyAllowanceBar.hidden = pro;
  el.freeAdSlot.hidden = pro;

  document.querySelectorAll('[data-pro-tag]').forEach((tag) => {
    tag.hidden = pro;
  });

  if (pro) {
    el.licenseStatusSummary.textContent = `RoundReady Pro active for ${currentUser.email} (${currentUser.activatedCode}). Permanently unlocked for this account.`;
    el.btnCustomizeUpgrade.hidden = true;
    el.btnCustomizeEnterCode.hidden = true;
  } else if (currentUser) {
    el.licenseStatusSummary.textContent = `Signed in as ${currentUser.email} (Free plan: 6 minutes per local day). Upgrade once for ₹100 or enter an activation code.`;
    el.btnCustomizeUpgrade.hidden = false;
    el.btnCustomizeEnterCode.hidden = false;
  } else {
    el.licenseStatusSummary.textContent =
      'Free plan: 6 minutes of debate timing per local day. Sign in and upgrade once for ₹100 to unlock all features permanently.';
    el.btnCustomizeUpgrade.hidden = false;
    el.btnCustomizeEnterCode.hidden = false;
  }

  renderAllowanceBar();
  populateCustomizeControls();
  renderHistoryView();
  renderAuthView();
  refreshActivateTabAuthState();
}

function switchAuthTab(mode = 'login') {
  const isLogin = mode === 'login';
  el.authTabLogin.classList.toggle('is-active', isLogin);
  el.authTabLogin.setAttribute('aria-selected', String(isLogin));
  el.authTabSignup.classList.toggle('is-active', !isLogin);
  el.authTabSignup.setAttribute('aria-selected', String(!isLogin));
  el.userLoginForm.hidden = !isLogin;
  el.userSignupForm.hidden = isLogin;
}

function renderAuthView() {
  const signedIn = Boolean(currentUser);
  el.authFormsContainer.hidden = signedIn;
  el.accountProfileCard.hidden = !signedIn;

  if (signedIn) {
    const pro = isProUnlocked();
    el.accountPlanPill.textContent = pro ? 'Pro Unlocked' : 'Free';
    el.accountPlanPill.setAttribute('data-status', pro ? 'verified' : 'pending');
    el.accountIdentityLine.textContent = `${currentUser.name || 'Account'} (${currentUser.email})`;
    el.accountCodeLine.textContent = pro
      ? `Linked activation code: ${currentUser.activatedCode} (bound to this account only)`
      : 'Free plan: 6 minutes daily limit. Upgrade for ₹100 or enter an activation code to unlock Pro permanently for this account.';
    el.btnAccountUpgrade.hidden = pro;
  }
}

function refreshActivateTabAuthState() {
  const signedIn = Boolean(currentUser);
  el.activateAuthRequired.hidden = signedIn;
  el.activateCodeForm.hidden = !signedIn;
  el.activateAccountNote.hidden = !signedIn;
  if (signedIn) {
    el.activateAccountNote.textContent = `Signed in as ${currentUser.email}. Redeeming an activation code links it permanently to this account only.`;
  }
}

function renderAllowanceBar() {
  if (isProUnlocked()) {
    el.dailyAllowanceBar.hidden = true;
    return;
  }
  el.dailyAllowanceBar.hidden = false;
  const remainingMs = allowanceTracker.getRemainingMs(new Date());
  const remainingFormatted = formatSeconds(remainingMs / 1000);
  const limitFormatted = formatSeconds(FREE_DAILY_LIMIT_MS / 1000);
  el.dailyRemainingLabel.textContent = `${remainingFormatted} / ${limitFormatted} left`;

  if (remainingMs <= 0) {
    el.dailyAllowanceBar.setAttribute('data-state', 'exhausted');
  } else if (remainingMs <= 60_000) {
    el.dailyAllowanceBar.setAttribute('data-state', 'low');
  } else {
    el.dailyAllowanceBar.setAttribute('data-state', 'ok');
  }
}

/* ---------- Upgrade & Activation Modal ---------- */

function buildUpiUri() {
  const params = new URLSearchParams({
    pa: appConfig.upiId,
    pn: appConfig.upiPayeeName,
    am: String(appConfig.priceInr),
    cu: 'INR',
    tn: 'RoundReady Pro Upgrade',
  });
  return `upi://pay?${params.toString()}`;
}

function refreshPaymentWidget() {
  const showDirectUpi = Boolean(appConfig.upiId && appConfig.upiDeliveryMode === 'direct');
  el.upiEmailDeliveryBox.hidden = showDirectUpi;
  el.upiDirectBox.hidden = !showDirectUpi;
  el.upiSenderEmailLabel.textContent = appConfig.supportEmail;

  if (showDirectUpi) {
    const upiUri = buildUpiUri();
    el.officialUpiId.textContent = appConfig.upiId;
    el.upiDeepLink.href = upiUri;
    el.upiQrContainer.innerHTML = renderQrSvg(upiUri, 176);
  } else {
    el.upiQrContainer.innerHTML = '';
  }

  if (currentUser && !el.upiRequestEmailInput.value) {
    el.upiRequestEmailInput.value = currentUser.email;
  }

  const mailHref = `mailto:${appConfig.supportEmail}?subject=${encodeURIComponent('RoundReady Payment Support')}`;
  [el.supportEmailLinkSettings, el.supportEmailLinkModal, el.supportEmailLinkActivate].forEach((link) => {
    if (link) {
      link.href = mailHref;
      link.textContent = appConfig.supportEmail;
    }
  });

  const lastPending = loadPendingPayment();
  if (lastPending && !el.paymentFormFeedback.textContent) {
    el.paymentFormFeedback.hidden = false;
    el.paymentFormFeedback.className = 'form-feedback is-success';
    el.paymentFormFeedback.textContent = `Submitted UTR ${lastPending.transactionId} for ${lastPending.email}. Verification may take some time — your code will be emailed once confirmed.`;
  }
}

function openUpgradeModal({ tab = 'pay', reason = '' } = {}) {
  el.upgradeReasonText.textContent =
    reason || `One-time ₹${appConfig.priceInr} upgrade — pay once, unlock forever.`;
  refreshPaymentWidget();
  refreshActivateTabAuthState();
  if (currentUser && !el.payEmailInput.value) {
    el.payEmailInput.value = currentUser.email;
  }
  switchModalTab(tab);
  el.upgradeModal.hidden = false;
  if (tab === 'activate' && currentUser) {
    el.activationCodeInput.focus();
  } else {
    el.btnCloseUpgradeModal.focus();
  }
}

function closeUpgradeModal() {
  el.upgradeModal.hidden = true;
}

function switchModalTab(tab) {
  const isPay = tab === 'pay';
  el.tabBtnPay.classList.toggle('is-active', isPay);
  el.tabBtnPay.setAttribute('aria-selected', String(isPay));
  el.tabBtnActivate.classList.toggle('is-active', !isPay);
  el.tabBtnActivate.setAttribute('aria-selected', String(!isPay));
  el.modalPanelPay.hidden = !isPay;
  el.modalPanelActivate.hidden = isPay;
}

/* ---------- Notifications & Audio ---------- */

function showToast(message) {
  if (toastTimerId) clearTimeout(toastTimerId);
  el.toastBanner.textContent = message;
  el.toastBanner.hidden = false;
  toastTimerId = setTimeout(() => {
    el.toastBanner.hidden = true;
  }, 2600);
}

function announce(text, assertive = false) {
  const target = assertive ? el.srAlert : el.srAnnouncer;
  target.textContent = '';
  requestAnimationFrame(() => {
    target.textContent = text;
  });
}

function triggerWarningCue(speaker) {
  if (settings.warningSoundEnabled) {
    const soundType = isProUnlocked() ? settings.warningSoundType : 'chime';
    soundEngine.play(soundType, 'warning', settings.volume);
  }
  const effectiveWarn = Math.round(engine.getEffectiveWarningMs(speaker.allottedMs) / 1000);
  announce(`Warning: ${effectiveWarn} seconds remaining for ${speaker.name}.`, true);
}

function triggerEndCue(speaker) {
  if (settings.endSoundEnabled) {
    const soundType = isProUnlocked() ? settings.endSoundType : 'chime';
    soundEngine.play(soundType, 'end', settings.volume);
  }
  announce(`Time expired for ${speaker.name}.`, true);
}

/* ---------- Screen Wake Lock ---------- */

async function syncWakeLock() {
  const shouldKeepAwake = engine.status === 'running' || engine.status === 'expired_hold';
  if (shouldKeepAwake && !wakeLockSentinel && 'wakeLock' in navigator) {
    try {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => {
        wakeLockSentinel = null;
      });
    } catch {
      // Ignore
    }
  } else if (!shouldKeepAwake && wakeLockSentinel) {
    try {
      await wakeLockSentinel.release();
    } catch {
      // Ignore
    }
    wakeLockSentinel = null;
  }
}

/* ---------- Timer Loop & Daily Allowance Enforcement ---------- */

function startTickLoop() {
  if (tickIntervalId !== null) return;
  tickIntervalId = setInterval(() => {
    runTick();
  }, 100);
}

function stopTickLoop() {
  if (tickIntervalId !== null) {
    clearInterval(tickIntervalId);
    tickIntervalId = null;
  }
}

function runTick() {
  const wasRunning = engine.status === 'running';
  const prevElapsedMs = engine.getTotalElapsedMs();
  const events = engine.tick(performance.now());
  const nextElapsedMs = engine.getTotalElapsedMs();
  const activeSpokenDeltaMs = wasRunning ? Math.max(0, nextElapsedMs - prevElapsedMs) : 0;

  if (!isProUnlocked()) {
    const allowance = allowanceTracker.consume(activeSpokenDeltaMs, wasRunning, new Date());
    saveDailyAllowance(allowanceTracker.toJSON());
    renderAllowanceBar();

    if (allowance.resetOccurred) {
      showToast('Daily 6-minute free allowance reset');
    }

    if (allowance.exhausted && (engine.status === 'running' || engine.status === 'expired_hold')) {
      engine.pause(performance.now());
      stopTickLoop();
      syncWakeLock();
      renderTimerView();
      announce('Daily 6-minute free allowance used. Upgrade to continue.', true);
      openUpgradeModal({
        tab: 'pay',
        reason: "You've used today's 6-minute free allowance. Upgrade once for ₹100 for unlimited daily usage.",
      });
      return;
    }
  }

  const snap = engine.getSnapshot();

  if (events.warningTriggered) {
    triggerWarningCue(snap.currentSpeaker);
  }
  if (events.expiredTriggered) {
    triggerEndCue(snap.currentSpeaker);
  }
  if (events.autoAdvanced) {
    announce(
      `Speaker ${snap.speakerNumber} of ${snap.totalSpeakers}: ${snap.currentSpeaker.name}, ${snap.currentSpeaker.phase}.`,
    );
  }
  if (events.debateCompleted && events.completedRecord) {
    if (isProUnlocked()) {
      recordCompletedDebate(events.completedRecord);
      showToast('Debate complete — saved to History');
    } else {
      showToast('Debate complete — upgrade to save History & Stats');
    }
    announce('Debate complete.', true);
  }

  if (engine.status !== 'running' && engine.status !== 'expired_hold') {
    stopTickLoop();
    syncWakeLock();
  }

  renderTimerView();
}

function recordCompletedDebate(record) {
  historyList = addHistoryRecord(record);
  renderHistoryView();
}

/* ---------- Rendering: Timer View ---------- */

function getStatusBadgeText(snap) {
  switch (snap.status) {
    case 'idle':
      return 'Ready';
    case 'running':
      return snap.colorZone === 'warning' ? 'Warning' : 'Speaking';
    case 'paused':
      return 'Paused';
    case 'expired_hold':
      return 'Time Expired';
    case 'completed':
      return 'Debate Complete';
    default:
      return 'Ready';
  }
}

function renderTimerView() {
  const snap = engine.getSnapshot();

  el.headerFormatLabel.textContent = snap.formatName;
  el.speakerNumberLabel.textContent = `Speaker ${snap.speakerNumber} of ${snap.totalSpeakers}`;
  el.debatePhaseLabel.textContent = snap.currentSpeaker.phase;
  el.totalElapsedLabel.textContent = formatElapsedMs(snap.totalElapsedMs);

  el.timerStage.setAttribute('data-zone', snap.colorZone);
  el.timerStage.classList.toggle('is-pulsing', snap.status === 'expired_hold');
  el.timerStatusBadge.textContent = getStatusBadgeText(snap);

  const effectiveWarningSec = Math.round(engine.getEffectiveWarningMs(snap.currentSpeaker.allottedMs) / 1000);
  el.warningHintPill.textContent =
    effectiveWarningSec > 0 ? `Warning at ${formatSeconds(effectiveWarningSec)}` : 'No warning cue';

  el.currentSpeakerName.textContent = snap.currentSpeaker.name;
  el.countdownDisplay.textContent = formatSeconds(snap.remainingMs / 1000);

  if (snap.status === 'expired_hold') {
    const secsLeft = Math.max(0.1, snap.expiredHoldRemainingMs / 1000).toFixed(1);
    el.expiredSubtext.hidden = false;
    el.expiredSubtext.textContent = `Time expired — moving to next speaker in ${secsLeft}s…`;
  } else if (snap.status === 'completed') {
    el.expiredSubtext.hidden = false;
    el.expiredSubtext.textContent = isProUnlocked()
      ? 'All speakers finished. View breakdown & stats in History.'
      : 'All speakers finished. Upgrade to save History & Speaker Statistics.';
  } else {
    el.expiredSubtext.hidden = true;
  }

  const spkPct = Math.round(snap.speakerProgress * 100);
  el.speechProgressPct.textContent = `${spkPct}%`;
  el.speakerProgressFill.style.width = `${spkPct}%`;
  el.speakerProgressTrack.setAttribute('aria-valuenow', String(spkPct));

  const ovlPct = Math.round(snap.overallProgress * 100);
  el.overallProgressLabel.textContent = `${formatElapsedMs(snap.totalElapsedMs)} / ${formatElapsedMs(snap.totalAllottedMs)}`;
  el.overallProgressFill.style.width = `${ovlPct}%`;
  el.overallProgressTrack.setAttribute('aria-valuenow', String(ovlPct));

  if (snap.nextSpeaker) {
    el.upNextLabel.textContent = `Up Next: ${snap.nextSpeaker.name} — ${snap.nextSpeaker.phase} (${formatSeconds(snap.nextSpeaker.allottedMs / 1000)})`;
  } else if (snap.status === 'completed') {
    el.upNextLabel.textContent = `Round finished in ${formatElapsedMs(snap.totalElapsedMs)}`;
  } else {
    el.upNextLabel.textContent = 'Final speaker of this debate';
  }

  const canStart = snap.status === 'idle' || snap.status === 'completed';
  const canPause = snap.status === 'running' || snap.status === 'expired_hold';
  const canResume = snap.status === 'paused';

  el.btnStart.disabled = !canStart;
  el.btnStart.textContent = snap.status === 'completed' ? 'Restart' : 'Start';
  el.btnStart.classList.toggle('is-highlighted', canStart);

  el.btnPause.disabled = !canPause;
  el.btnPause.classList.toggle('is-highlighted', canPause);

  el.btnResume.disabled = !canResume;
  el.btnResume.classList.toggle('is-highlighted', canResume);

  el.btnSkip.disabled = snap.status === 'completed';
  el.btnReset.disabled = snap.status === 'idle' && snap.remainingMs === snap.currentSpeaker.allottedMs;

  renderLiveSpeakerList(snap);
}

function renderLiveSpeakerList(snap) {
  el.liveSpeakerList.innerHTML = '';
  snap.speakerLogs.forEach((spk, idx) => {
    const li = document.createElement('li');
    const isCurrent = idx === snap.currentSpeakerIndex && snap.status !== 'completed';
    const isDone = idx < snap.currentSpeakerIndex || snap.status === 'completed';

    li.className = `live-speaker-item${isCurrent ? ' is-current' : ''}${isDone ? ' is-done' : ''}`;

    const left = document.createElement('div');
    left.className = 'speaker-item-left';

    const badge = document.createElement('span');
    badge.className = 'speaker-index-badge';
    badge.textContent = String(spk.speakerNumber);

    const info = document.createElement('div');
    const nameEl = document.createElement('div');
    nameEl.className = 'speaker-item-name';
    nameEl.textContent = spk.name;

    const phaseEl = document.createElement('div');
    phaseEl.className = 'speaker-item-phase';
    phaseEl.textContent = spk.phase;

    info.append(nameEl, phaseEl);
    left.append(badge, info);

    const right = document.createElement('div');
    right.className = 'speaker-item-right';

    const timeEl = document.createElement('div');
    timeEl.className = 'speaker-item-time tabular';
    timeEl.textContent = isDone
      ? `${formatElapsedMs(spk.elapsedMs)} / ${formatSeconds(spk.allottedMs / 1000)}`
      : formatSeconds(spk.allottedMs / 1000);

    const statusEl = document.createElement('div');
    statusEl.className = 'speaker-item-status';
    if (isCurrent) {
      statusEl.textContent = snap.status === 'running' ? 'Live' : snap.status === 'paused' ? 'Paused' : 'Current';
    } else if (spk.outcome === 'expired') {
      statusEl.textContent = 'Expired';
    } else if (spk.outcome === 'skipped') {
      statusEl.textContent = 'Skipped';
    } else if (idx === snap.currentSpeakerIndex + 1 && snap.status !== 'completed') {
      statusEl.textContent = 'Up Next';
    } else {
      statusEl.textContent = isDone ? 'Done' : 'Pending';
    }

    right.append(timeEl, statusEl);
    li.append(left, right);
    el.liveSpeakerList.appendChild(li);
  });
}

/* ---------- Rendering: Setup View ---------- */

function getAllFormats() {
  return isProUnlocked() ? [...PRESET_FORMATS, ...customFormats] : [...PRESET_FORMATS];
}

function formatExceedsFreeLimit(fmt) {
  return (fmt.speakers || []).some((s) => s.durationSeconds > FREE_MAX_TIMER_SECONDS);
}

function renderSetupView() {
  const formats = getAllFormats();
  const pro = isProUnlocked();
  el.formatGrid.innerHTML = '';

  formats.forEach((fmt) => {
    const requiresPro = !pro && (fmt.isCustom || formatExceedsFreeLimit(fmt));
    const card = document.createElement('div');
    card.className = `format-card${draftFormat.id === fmt.id ? ' is-selected' : ''}`;
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', String(draftFormat.id === fmt.id));
    card.setAttribute('tabindex', '0');

    const top = document.createElement('div');
    top.className = 'format-card-top';

    const name = document.createElement('span');
    name.className = 'format-name';
    name.textContent = fmt.name;

    const tag = document.createElement('span');
    tag.className = 'format-tag';
    tag.textContent = requiresPro
      ? `Pro (>6m)`
      : fmt.isCustom
        ? 'Custom'
        : `${fmt.speakers.length} Speakers`;

    top.append(name, tag);

    const desc = document.createElement('p');
    desc.className = 'format-desc';
    desc.textContent = fmt.description || `${fmt.speakers.length} speakers configured`;

    card.append(top, desc);

    if (fmt.isCustom) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'format-delete-btn';
      delBtn.textContent = 'Delete Custom Format';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        customFormats = customFormats.filter((c) => c.id !== fmt.id);
        saveCustomFormats(customFormats);
        if (draftFormat.id === fmt.id) {
          draftFormat = cloneFormat(PRESET_FORMATS[0]);
        }
        renderSetupView();
        showToast('Custom format deleted');
      });
      card.appendChild(delBtn);
    }

    const selectFmt = () => {
      if (requiresPro) {
        openUpgradeModal({
          tab: 'pay',
          reason: `"${fmt.name}" includes speeches over 6 minutes. Upgrade to RoundReady Pro for unlimited timer length.`,
        });
        return;
      }
      draftFormat = cloneFormat(fmt);
      renderSetupView();
    };

    card.addEventListener('click', selectFmt);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectFmt();
      }
    });

    el.formatGrid.appendChild(card);
  });

  el.speakerCountInput.value = String(draftFormat.speakers.length);
  renderSpeakerEditorList();
}

function renderSpeakerEditorList() {
  el.speakerEditorList.innerHTML = '';

  draftFormat.speakers.forEach((spk, idx) => {
    const row = document.createElement('div');
    row.className = 'speaker-editor-row';

    const head = document.createElement('div');
    head.className = 'speaker-editor-row-head';
    head.textContent = `Speaker ${idx + 1}`;

    const fields = document.createElement('div');
    fields.className = 'speaker-editor-fields';

    const nameGroup = document.createElement('div');
    nameGroup.className = 'mini-field';
    const nameLbl = document.createElement('label');
    nameLbl.setAttribute('for', `spk-name-${idx}`);
    nameLbl.textContent = 'Participant Name / Side';
    const nameInput = document.createElement('input');
    nameInput.id = `spk-name-${idx}`;
    nameInput.type = 'text';
    nameInput.className = 'text-input';
    nameInput.value = spk.name;
    nameInput.maxLength = 40;
    nameInput.addEventListener('input', () => {
      draftFormat.speakers[idx].name = nameInput.value || `Speaker ${idx + 1}`;
      markDraftAsCustomIfModified();
    });
    nameGroup.append(nameLbl, nameInput);

    const phaseGroup = document.createElement('div');
    phaseGroup.className = 'mini-field';
    const phaseLbl = document.createElement('label');
    phaseLbl.setAttribute('for', `spk-phase-${idx}`);
    phaseLbl.textContent = 'Debate Phase';
    const phaseInput = document.createElement('input');
    phaseInput.id = `spk-phase-${idx}`;
    phaseInput.type = 'text';
    phaseInput.className = 'text-input';
    phaseInput.setAttribute('list', 'phase-suggestions-list');
    phaseInput.value = spk.phase;
    phaseInput.maxLength = 40;
    phaseInput.addEventListener('input', () => {
      draftFormat.speakers[idx].phase = phaseInput.value || 'Speech';
      markDraftAsCustomIfModified();
    });
    phaseGroup.append(phaseLbl, phaseInput);

    const durGroup = document.createElement('div');
    durGroup.className = 'duration-inputs';

    const mins = Math.floor(spk.durationSeconds / 60);
    const secs = spk.durationSeconds % 60;

    const minField = document.createElement('div');
    minField.className = 'mini-field';
    const minLbl = document.createElement('label');
    minLbl.setAttribute('for', `spk-min-${idx}`);
    minLbl.textContent = 'Minutes';
    const minInput = document.createElement('input');
    minInput.id = `spk-min-${idx}`;
    minInput.type = 'number';
    minInput.min = '0';
    minInput.max = '60';
    minInput.className = 'text-input tabular';
    minInput.value = String(mins);

    const secField = document.createElement('div');
    secField.className = 'mini-field';
    const secLbl = document.createElement('label');
    secLbl.setAttribute('for', `spk-sec-${idx}`);
    secLbl.textContent = 'Seconds';
    const secInput = document.createElement('input');
    secInput.id = `spk-sec-${idx}`;
    secInput.type = 'number';
    secInput.min = '0';
    secInput.max = '59';
    secInput.className = 'text-input tabular';
    secInput.value = String(secs);

    const syncDuration = ({ strictFreeCheck = false } = {}) => {
      const m = Math.max(0, Math.min(60, Number(minInput.value) || 0));
      const s = Math.max(0, Math.min(59, Number(secInput.value) || 0));
      let total = Math.max(5, Math.min(3600, m * 60 + s));

      if (!isProUnlocked() && total > FREE_MAX_TIMER_SECONDS) {
        if (strictFreeCheck) {
          total = FREE_MAX_TIMER_SECONDS;
          minInput.value = '6';
          secInput.value = '0';
          draftFormat.speakers[idx].durationSeconds = total;
          openUpgradeModal({
            tab: 'pay',
            reason: 'Free timers are capped at 6 minutes. Upgrade to RoundReady Pro for unlimited timer length.',
          });
          return;
        }
      }
      draftFormat.speakers[idx].durationSeconds = total;
      markDraftAsCustomIfModified();
    };

    minInput.addEventListener('input', () => syncDuration({ strictFreeCheck: false }));
    secInput.addEventListener('input', () => syncDuration({ strictFreeCheck: false }));
    minInput.addEventListener('change', () => {
      syncDuration({ strictFreeCheck: true });
      minInput.value = String(Math.floor(draftFormat.speakers[idx].durationSeconds / 60));
      secInput.value = String(draftFormat.speakers[idx].durationSeconds % 60);
    });
    secInput.addEventListener('change', () => {
      syncDuration({ strictFreeCheck: true });
      minInput.value = String(Math.floor(draftFormat.speakers[idx].durationSeconds / 60));
      secInput.value = String(draftFormat.speakers[idx].durationSeconds % 60);
    });

    minField.append(minLbl, minInput);
    secField.append(secLbl, secInput);
    durGroup.append(minField, secField);

    fields.append(nameGroup, phaseGroup, durGroup);
    row.append(head, fields);
    el.speakerEditorList.appendChild(row);
  });

  if (!document.getElementById('phase-suggestions-list')) {
    const dl = document.createElement('datalist');
    dl.id = 'phase-suggestions-list';
    PHASE_SUGGESTIONS.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p;
      dl.appendChild(opt);
    });
    document.body.appendChild(dl);
  }
}

function markDraftAsCustomIfModified() {
  if (!draftFormat.isCustom && !draftFormat.name.endsWith('(Modified)')) {
    const presetMatch = PRESET_FORMATS.find((p) => p.id === draftFormat.id);
    if (presetMatch) {
      draftFormat.name = `${presetMatch.name} (Custom)`;
      draftFormat.id = 'custom-active';
      draftFormat.category = 'custom';
    }
  }
}

function applyDraftFormatToEngine() {
  if (!isProUnlocked() && formatExceedsFreeLimit(draftFormat)) {
    openUpgradeModal({
      tab: 'pay',
      reason: 'Free timers are limited to 6 minutes per speaker. Upgrade to RoundReady Pro for unlimited timer length.',
    });
    return;
  }

  activeFormat = cloneFormat(draftFormat);
  saveActiveFormat(activeFormat);
  stopTickLoop();
  engine.loadFormat(activeFormat);
  syncWakeLock();
  renderTimerView();
  switchView('timer');
  showToast(`Loaded "${activeFormat.name}"`);
}

/* ---------- Rendering: Customize View ---------- */

function populateCustomizeControls() {
  const pro = isProUnlocked();

  el.warningSecondsInput.value = String(settings.warningSeconds);
  el.toggleAutoAdvance.checked = Boolean(settings.autoAdvance);
  el.toggleAutoStartNext.checked = Boolean(settings.autoStartNext);
  el.autoAdvanceDelaySelect.value = String(settings.autoAdvanceDelayMs);

  el.toggleWarningSound.checked = Boolean(settings.warningSoundEnabled);
  el.toggleEndSound.checked = Boolean(settings.endSoundEnabled);

  el.warningSoundSelect.innerHTML = '';
  el.endSoundSelect.innerHTML = '';
  SOUND_OPTIONS.forEach((opt) => {
    const suffix = !pro && opt.id !== 'chime' ? ' (Pro)' : '';
    el.warningSoundSelect.add(new Option(`${opt.label}${suffix}`, opt.id));
    el.endSoundSelect.add(new Option(`${opt.label}${suffix}`, opt.id));
  });
  el.warningSoundSelect.value = pro ? settings.warningSoundType : 'chime';
  el.endSoundSelect.value = pro ? settings.endSoundType : 'chime';

  const volPct = Math.round((Number(settings.volume) || 0.75) * 100);
  el.volumeSlider.value = String(volPct);
  el.volumeValueLabel.textContent = `${volPct}%`;

  el.colorPaletteSelect.innerHTML = '';
  Object.entries(COLOR_PALETTES).forEach(([key, pal]) => {
    el.colorPaletteSelect.add(new Option(pal.label, key));
  });
  el.colorPaletteSelect.add(new Option('Custom Colors', 'custom'));
  el.colorPaletteSelect.value = settings.colorPalette || 'classic';

  el.colorPlentyInput.value = settings.colors.plenty;
  el.colorWarningInput.value = settings.colors.warning;
  el.colorExpiredInput.value = settings.colors.expired;
}

function commitSettings() {
  saveSettings(settings);
  applyThemeAndColors();
  engine.updateOptions({
    warningSeconds: settings.warningSeconds,
    autoAdvance: settings.autoAdvance,
    autoAdvanceDelayMs: settings.autoAdvanceDelayMs,
    autoStartNext: settings.autoStartNext,
  });
  renderTimerView();
}

/* ---------- Rendering: History & Speaker Statistics View ---------- */

function renderSpeakerStatistics(stats) {
  el.statsDebatesPill.textContent = `${stats.totalDebates} Debate${stats.totalDebates === 1 ? '' : 's'}`;
  el.statsSummaryGrid.innerHTML = `
    <div class="stat-tile">
      <div class="stat-tile-label">Total Speeches</div>
      <div class="stat-tile-value tabular">${stats.totalSpeeches}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Total Spoken</div>
      <div class="stat-tile-value tabular">${formatElapsedMs(stats.totalSpokenMs)}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Avg Speech</div>
      <div class="stat-tile-value tabular">${formatElapsedMs(stats.avgSpeechMs)}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Time Utilization</div>
      <div class="stat-tile-value tabular">${stats.overallUtilizationPct}%</div>
    </div>
  `;

  if (stats.speakers.length === 0) {
    el.statsTableWrap.innerHTML = '<p class="field-help">Complete a debate to see per-speaker statistics.</p>';
    return;
  }

  const table = document.createElement('table');
  table.className = 'history-speakers-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th>Speaker</th>
        <th>Speeches</th>
        <th>Avg Time</th>
        <th>Total Spoken</th>
        <th>Used %</th>
      </tr>
    </thead>
    <tbody></tbody>
  `;
  const tbody = table.querySelector('tbody');
  stats.speakers.forEach((s) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td></td>
      <td class="tabular"></td>
      <td class="tabular"></td>
      <td class="tabular"></td>
      <td class="tabular"></td>
    `;
    const cells = tr.querySelectorAll('td');
    cells[0].textContent = s.name;
    cells[1].textContent = String(s.speeches);
    cells[2].textContent = formatElapsedMs(s.avgElapsedMs);
    cells[3].textContent = formatElapsedMs(s.totalElapsedMs);
    cells[4].textContent = `${s.utilizationPct}%`;
    tbody.appendChild(tr);
  });

  el.statsTableWrap.innerHTML = '';
  el.statsTableWrap.appendChild(table);
}

function renderHistoryView() {
  const pro = isProUnlocked();
  const count = pro ? historyList.length : 0;

  el.historyCountBadge.hidden = count === 0;
  el.historyCountBadge.textContent = String(count);

  el.historyProLock.hidden = pro;
  el.historyUnlockedContent.hidden = !pro;
  el.btnClearHistory.hidden = !pro || historyList.length === 0;

  if (!pro) return;

  renderSpeakerStatistics(computeSpeakerStatistics(historyList));

  el.historyEmpty.hidden = historyList.length > 0;
  el.historyList.innerHTML = '';

  historyList.forEach((item) => {
    const card = document.createElement('article');
    card.className = 'history-card';

    const top = document.createElement('div');
    top.className = 'history-card-top';

    const titleWrap = document.createElement('div');
    const title = document.createElement('h3');
    title.className = 'history-title';
    title.textContent = item.formatName;

    const meta = document.createElement('p');
    meta.className = 'history-meta';
    const dt = new Date(item.completedAt);
    const dateStr = Number.isNaN(dt.getTime())
      ? 'Completed'
      : dt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    meta.textContent = `${dateStr} · ${item.speakerCount} speakers`;

    titleWrap.append(title, meta);

    const summaryPill = document.createElement('span');
    summaryPill.className = 'history-summary-pill tabular';
    summaryPill.textContent = `Elapsed ${formatElapsedMs(item.totalElapsedMs)}`;

    top.append(titleWrap, summaryPill);

    const table = document.createElement('table');
    table.className = 'history-speakers-table';
    table.innerHTML = `
      <thead>
        <tr>
          <th>#</th>
          <th>Speaker</th>
          <th>Phase</th>
          <th>Used / Allotted</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody></tbody>
    `;
    const tbody = table.querySelector('tbody');

    (item.speakers || []).forEach((spk) => {
      const tr = document.createElement('tr');
      const tdNum = document.createElement('td');
      tdNum.className = 'tabular';
      tdNum.textContent = String(spk.speakerNumber);

      const tdName = document.createElement('td');
      tdName.textContent = spk.name;

      const tdPhase = document.createElement('td');
      tdPhase.textContent = spk.phase;

      const tdTime = document.createElement('td');
      tdTime.className = 'tabular';
      tdTime.textContent = `${formatElapsedMs(spk.elapsedMs)} / ${formatSeconds(spk.allottedMs / 1000)}`;

      const tdStatus = document.createElement('td');
      tdStatus.textContent =
        spk.outcome === 'expired' ? 'Time Up' : spk.outcome === 'skipped' ? 'Skipped' : 'Finished';

      tr.append(tdNum, tdName, tdPhase, tdTime, tdStatus);
      tbody.appendChild(tr);
    });

    const actions = document.createElement('div');
    actions.className = 'history-card-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'text-btn';
    copyBtn.textContent = 'Copy Summary';
    copyBtn.addEventListener('click', async () => {
      const lines = [
        `${item.formatName} (${dateStr}) — Total Elapsed: ${formatElapsedMs(item.totalElapsedMs)}`,
        ...(item.speakers || []).map(
          (s) =>
            `${s.speakerNumber}. ${s.name} [${s.phase}]: ${formatElapsedMs(s.elapsedMs)} / ${formatSeconds(s.allottedMs / 1000)} (${s.outcome})`,
        ),
      ];
      try {
        await navigator.clipboard.writeText(lines.join('\n'));
        showToast('Debate summary copied');
      } catch {
        showToast('Clipboard unavailable');
      }
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'text-btn';
    delBtn.style.color = 'var(--danger)';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => {
      historyList = historyList.filter((h) => h.id !== item.id);
      saveHistory(historyList);
      renderHistoryView();
      showToast('Debate removed from history');
    });

    actions.append(copyBtn, delBtn);
    card.append(top, table, actions);
    el.historyList.appendChild(card);
  });
}

/* ---------- Admin Dashboard ---------- */

async function adminFetch(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'x-admin-passcode': adminPasscode,
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function loadAdminOverview() {
  if (!adminPasscode) return;
  try {
    const data = await adminFetch('/api/admin/overview');
    el.adminLoginCard.hidden = true;
    el.adminWorkspace.hidden = false;
    el.btnAdminRefresh.hidden = false;
    el.btnAdminLogout.hidden = false;
    renderAdminOverview(data);
  } catch (err) {
    showToast(err.message);
  }
}

function renderAdminOverview(data) {
  const { stats, upiRequests = [], payments, codes, emails } = data;
  el.adminStatsGrid.innerHTML = `
    <div class="stat-tile">
      <div class="stat-tile-label">UPI Requests / Pending</div>
      <div class="stat-tile-value tabular">${stats.pendingUpiRequests || 0} / ${stats.pendingPayments}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Verified</div>
      <div class="stat-tile-value tabular">${stats.verifiedPayments}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Active / Redeemed</div>
      <div class="stat-tile-value tabular">${stats.activeCodes} / ${stats.redeemedCodes}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-tile-label">Revoked</div>
      <div class="stat-tile-value tabular">${stats.revokedCodes}</div>
    </div>
  `;

  // UPI detail requests list
  el.adminUpiRequestsList.innerHTML = '';
  if (upiRequests.length === 0) {
    el.adminUpiRequestsList.innerHTML = '<p class="field-help">No UPI detail requests yet.</p>';
  } else {
    upiRequests.forEach((reqItem) => {
      const item = document.createElement('div');
      item.className = 'admin-item';

      const top = document.createElement('div');
      top.className = 'admin-item-top';

      const info = document.createElement('div');
      const title = document.createElement('p');
      title.className = 'admin-item-title';
      title.textContent = reqItem.email;
      const meta = document.createElement('p');
      meta.className = 'admin-item-meta';
      meta.textContent = `₹${reqItem.amountInr} · Requested ${new Date(reqItem.createdAt).toLocaleString()}${reqItem.sentAt ? ` · Sent ${new Date(reqItem.sentAt).toLocaleString()}` : ''}`;
      info.append(title, meta);

      const pill = document.createElement('span');
      pill.className = 'admin-status-pill';
      pill.setAttribute('data-status', reqItem.status === 'sent' ? 'verified' : 'pending');
      pill.textContent = reqItem.status;

      top.append(info, pill);
      item.appendChild(top);

      const actions = document.createElement('div');
      actions.className = 'admin-item-actions';

      const mailBtn = document.createElement('a');
      mailBtn.className = 'btn-secondary btn-sm link-btn';
      const subj = 'RoundReady Pro ₹100 UPI Payment Details';
      const body = `Hello,\n\nHere are the official UPI payment details for RoundReady Pro (₹100 one-time):\n\nUPI ID: [ENTER YOUR UPI ID]\nAmount: ₹100 INR\n\nAfter paying, enter your email address and UPI Transaction ID / UTR in RoundReady.\nWe will never ask for your UPI PIN, bank password, or OTP.\n\nRegards,\nRoundReady Support (${appConfig.supportEmail})`;
      mailBtn.href = `mailto:${encodeURIComponent(reqItem.email)}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(body)}`;
      mailBtn.textContent = 'Email UPI Details';
      actions.appendChild(mailBtn);

      if (reqItem.status !== 'sent') {
        const sentBtn = document.createElement('button');
        sentBtn.type = 'button';
        sentBtn.className = 'btn-primary btn-sm';
        sentBtn.textContent = 'Mark UPI Sent';
        sentBtn.addEventListener('click', async () => {
          try {
            await adminFetch(`/api/admin/upi-requests/${reqItem.id}/sent`, { method: 'POST' });
            showToast(`Marked UPI sent to ${reqItem.email}`);
            loadAdminOverview();
          } catch (err) {
            showToast(err.message);
          }
        });
        actions.appendChild(sentBtn);
      }

      item.appendChild(actions);
      el.adminUpiRequestsList.appendChild(item);
    });
  }

  // Payments list
  el.adminPaymentsList.innerHTML = '';
  if (payments.length === 0) {
    el.adminPaymentsList.innerHTML = '<p class="field-help">No payment submissions yet.</p>';
  } else {
    payments.forEach((p) => {
      const item = document.createElement('div');
      item.className = 'admin-item';

      const top = document.createElement('div');
      top.className = 'admin-item-top';

      const info = document.createElement('div');
      const title = document.createElement('p');
      title.className = 'admin-item-title';
      title.textContent = `${p.email} · UTR: ${p.transactionId}`;

      const meta = document.createElement('p');
      meta.className = 'admin-item-meta';
      meta.textContent = `₹${p.amountInr} · Submitted ${new Date(p.createdAt).toLocaleString()}${p.issuedCode ? ` · Code: ${p.issuedCode}` : ''}`;

      info.append(title, meta);

      const pill = document.createElement('span');
      pill.className = 'admin-status-pill';
      pill.setAttribute('data-status', p.status);
      pill.textContent = p.status;

      top.append(info, pill);
      item.appendChild(top);

      if (p.status === 'pending') {
        const actions = document.createElement('div');
        actions.className = 'admin-item-actions';

        const verifyBtn = document.createElement('button');
        verifyBtn.type = 'button';
        verifyBtn.className = 'btn-primary btn-sm';
        verifyBtn.textContent = 'Verify & Email Code';
        verifyBtn.addEventListener('click', async () => {
          try {
            const res = await adminFetch(`/api/admin/payments/${p.id}/verify`, { method: 'POST' });
            showToast(`Issued ${res.codeRecord.code} for ${p.email}`);
            loadAdminOverview();
          } catch (err) {
            showToast(err.message);
          }
        });

        const rejectBtn = document.createElement('button');
        rejectBtn.type = 'button';
        rejectBtn.className = 'btn-outline-danger';
        rejectBtn.textContent = 'Reject';
        rejectBtn.addEventListener('click', async () => {
          try {
            await adminFetch(`/api/admin/payments/${p.id}/reject`, {
              method: 'POST',
              body: JSON.stringify({ reason: 'Transaction ID not found' }),
            });
            showToast('Payment marked rejected');
            loadAdminOverview();
          } catch (err) {
            showToast(err.message);
          }
        });

        actions.append(verifyBtn, rejectBtn);
        item.appendChild(actions);
      }

      el.adminPaymentsList.appendChild(item);
    });
  }

  // Codes registry
  el.adminCodesList.innerHTML = '';
  if (codes.length === 0) {
    el.adminCodesList.innerHTML = '<p class="field-help">No activation codes generated yet.</p>';
  } else {
    codes.forEach((c) => {
      const item = document.createElement('div');
      item.className = 'admin-item';

      const top = document.createElement('div');
      top.className = 'admin-item-top';

      const info = document.createElement('div');
      const title = document.createElement('p');
      title.className = 'admin-item-title tabular';
      title.textContent = `${c.code} → ${c.email}`;

      const meta = document.createElement('p');
      meta.className = 'admin-item-meta';
      meta.textContent = `Created ${new Date(c.createdAt).toLocaleString()}${c.redeemedAt ? ` · Redeemed by ${c.redeemedEmail || 'account'} on ${new Date(c.redeemedAt).toLocaleString()}` : ''}${c.revokedAt ? ` · Revoked (${c.revokeReason})` : ''}`;

      info.append(title, meta);

      const pill = document.createElement('span');
      pill.className = 'admin-status-pill';
      pill.setAttribute('data-status', c.status);
      pill.textContent = c.status;

      top.append(info, pill);
      item.appendChild(top);

      const actions = document.createElement('div');
      actions.className = 'admin-item-actions';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn-secondary btn-sm';
      copyBtn.textContent = 'Copy Code';
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(c.code);
          showToast('Code copied');
        } catch {
          showToast(c.code);
        }
      });
      actions.appendChild(copyBtn);

      if (c.status !== 'revoked') {
        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.className = 'btn-outline-danger';
        revokeBtn.textContent = 'Revoke Code';
        revokeBtn.addEventListener('click', async () => {
          try {
            await adminFetch(`/api/admin/codes/${c.id}/revoke`, {
              method: 'POST',
              body: JSON.stringify({ reason: 'Revoked by admin' }),
            });
            showToast(`Revoked ${c.code}`);
            loadAdminOverview();
          } catch (err) {
            showToast(err.message);
          }
        });
        actions.appendChild(revokeBtn);
      }

      item.appendChild(actions);
      el.adminCodesList.appendChild(item);
    });
  }

  // Email log
  el.adminEmailsList.innerHTML = '';
  if (emails.length === 0) {
    el.adminEmailsList.innerHTML = '<p class="field-help">No activation emails logged yet.</p>';
  } else {
    emails.forEach((m) => {
      const item = document.createElement('div');
      item.className = 'admin-item';

      const top = document.createElement('div');
      top.className = 'admin-item-top';

      const info = document.createElement('div');
      const title = document.createElement('p');
      title.className = 'admin-item-title';
      title.textContent = `To: ${m.to} · Code: ${m.code}`;
      const meta = document.createElement('p');
      meta.className = 'admin-item-meta';
      meta.textContent = `${m.subject} · ${new Date(m.createdAt).toLocaleString()}`;
      info.append(title, meta);

      const pill = document.createElement('span');
      pill.className = 'admin-status-pill';
      pill.setAttribute('data-status', 'active');
      pill.textContent = m.deliveryMode;

      top.append(info, pill);

      const pre = document.createElement('pre');
      pre.className = 'email-preview-pre';
      pre.textContent = m.body;

      const actions = document.createElement('div');
      actions.className = 'admin-item-actions';

      const mailLink = document.createElement('a');
      mailLink.className = 'btn-secondary btn-sm link-btn';
      mailLink.href = `mailto:${encodeURIComponent(m.to)}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`;
      mailLink.textContent = 'Open in Email Client';

      const copyBodyBtn = document.createElement('button');
      copyBodyBtn.type = 'button';
      copyBodyBtn.className = 'btn-secondary btn-sm';
      copyBodyBtn.textContent = 'Copy Email Text';
      copyBodyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(m.body);
          showToast('Email text copied');
        } catch {
          showToast('Clipboard unavailable');
        }
      });

      actions.append(mailLink, copyBodyBtn);
      item.append(top, pre, actions);
      el.adminEmailsList.appendChild(item);
    });
  }
}

/* ---------- Navigation ---------- */

function switchView(nextView) {
  if (!el.views[nextView]) return;
  activeView = nextView;

  Object.entries(el.views).forEach(([key, section]) => {
    const isMatch = key === nextView;
    section.hidden = !isMatch;
    section.classList.toggle('is-active', isMatch);
  });

  el.navTabs.forEach((btn) => {
    const isMatch = btn.dataset.view === nextView;
    btn.classList.toggle('is-active', isMatch);
    if (btn.hasAttribute('aria-selected')) {
      btn.setAttribute('aria-selected', String(isMatch));
    }
    if (btn.classList.contains('mobile-nav-btn')) {
      btn.setAttribute('aria-current', isMatch ? 'page' : 'false');
    }
  });

  if (nextView === 'setup') {
    renderSetupView();
  } else if (nextView === 'history') {
    renderHistoryView();
  } else if (nextView === 'auth') {
    renderAuthView();
  } else if (nextView === 'admin' && adminPasscode) {
    loadAdminOverview();
  }
}

/* ---------- User Actions & Event Wiring ---------- */

function ensureAllowanceBeforeStart() {
  if (isProUnlocked()) return true;
  const resetOccurred = allowanceTracker.syncDate(new Date());
  if (resetOccurred) {
    saveDailyAllowance(allowanceTracker.toJSON());
    renderAllowanceBar();
  }
  if (allowanceTracker.isExhausted(new Date())) {
    openUpgradeModal({
      tab: 'pay',
      reason: "Your 6-minute daily free allowance is used up. Upgrade once for ₹100 or enter an activation code.",
    });
    return false;
  }
  return true;
}

function handleStart() {
  if (!ensureAllowanceBeforeStart()) return;
  soundEngine.unlock();
  if (engine.start(performance.now())) {
    startTickLoop();
    syncWakeLock();
    const snap = engine.getSnapshot();
    announce(`Timer started for ${snap.currentSpeaker.name}, ${snap.currentSpeaker.phase}.`);
    renderTimerView();
  }
}

function handlePause() {
  if (engine.pause(performance.now())) {
    stopTickLoop();
    syncWakeLock();
    announce('Timer paused.');
    renderTimerView();
  }
}

function handleResume() {
  if (!ensureAllowanceBeforeStart()) return;
  soundEngine.unlock();
  if (engine.resume(performance.now())) {
    startTickLoop();
    syncWakeLock();
    announce('Timer resumed.');
    renderTimerView();
  }
}

function handleResetCurrent() {
  stopTickLoop();
  engine.resetCurrentSpeaker();
  syncWakeLock();
  announce('Current speaker timer reset.');
  renderTimerView();
}

function handleResetRound() {
  stopTickLoop();
  engine.resetDebate();
  syncWakeLock();
  announce('Full debate reset to Speaker 1.');
  renderTimerView();
  showToast('Debate reset');
}

function handleSkipSpeaker() {
  soundEngine.unlock();
  const result = engine.skipSpeaker(performance.now());
  if (result.completed) {
    stopTickLoop();
    syncWakeLock();
    if (result.completedRecord) {
      if (isProUnlocked()) {
        recordCompletedDebate(result.completedRecord);
        showToast('Debate complete — saved to History');
      } else {
        showToast('Debate complete — upgrade to save History & Stats');
      }
    }
    announce('Debate complete.', true);
  } else if (result.advanced) {
    const snap = engine.getSnapshot();
    if (engine.status === 'running') {
      startTickLoop();
    } else {
      stopTickLoop();
    }
    syncWakeLock();
    announce(`Skipped to Speaker ${snap.speakerNumber} of ${snap.totalSpeakers}: ${snap.currentSpeaker.name}.`);
  }
  renderTimerView();
}

function bindEvents() {
  el.navTabs.forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  el.btnEditSetupShortcut.addEventListener('click', () => switchView('setup'));
  el.btnEmptyGoTimer.addEventListener('click', () => switchView('timer'));

  // Upgrade & Activation triggers
  el.btnAccountTopbar.addEventListener('click', () => {
    switchAuthTab('login');
    switchView('auth');
  });
  el.planBadgeBtn.addEventListener('click', () =>
    openUpgradeModal({ tab: isProUnlocked() ? 'activate' : 'pay' }),
  );
  el.btnOpenActivateTopbar.addEventListener('click', () => openUpgradeModal({ tab: 'activate' }));
  el.btnUpgradeBanner.addEventListener('click', () => openUpgradeModal({ tab: 'pay' }));
  el.btnAdUpgrade.addEventListener('click', () => openUpgradeModal({ tab: 'pay' }));
  el.btnCustomizeUpgrade.addEventListener('click', () => openUpgradeModal({ tab: 'pay' }));
  el.btnCustomizeEnterCode.addEventListener('click', () => openUpgradeModal({ tab: 'activate' }));
  el.btnHistoryUpgrade.addEventListener('click', () => openUpgradeModal({ tab: 'pay' }));
  el.btnHistoryEnterCode.addEventListener('click', () => openUpgradeModal({ tab: 'activate' }));

  el.btnActivateGotoLogin.addEventListener('click', () => {
    postAuthAction = 'activate';
    closeUpgradeModal();
    switchAuthTab('login');
    switchView('auth');
  });
  el.btnActivateGotoSignup.addEventListener('click', () => {
    postAuthAction = 'activate';
    closeUpgradeModal();
    switchAuthTab('signup');
    switchView('auth');
  });

  el.btnCloseUpgradeModal.addEventListener('click', closeUpgradeModal);
  el.upgradeModal.addEventListener('click', (e) => {
    if (e.target === el.upgradeModal) closeUpgradeModal();
  });
  el.tabBtnPay.addEventListener('click', () => switchModalTab('pay'));
  el.tabBtnActivate.addEventListener('click', () => switchModalTab('activate'));

  el.btnCopyUpi.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(appConfig.upiId);
      showToast(`Copied UPI ID: ${appConfig.upiId}`);
    } catch {
      showToast(appConfig.upiId);
    }
  });

  el.upiRequestForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.upiRequestFeedback.hidden = true;
    const email = el.upiRequestEmailInput.value.trim();
    try {
      const res = await fetch('/api/upi-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not submit request');
      el.upiRequestFeedback.hidden = false;
      el.upiRequestFeedback.className = 'form-feedback is-success';
      el.upiRequestFeedback.textContent = data.message;
      if (!el.payEmailInput.value) el.payEmailInput.value = email;
      showToast('UPI email request sent');
    } catch (err) {
      el.upiRequestFeedback.hidden = false;
      el.upiRequestFeedback.className = 'form-feedback is-error';
      el.upiRequestFeedback.textContent = err.message;
    }
  });

  el.paymentSubmitForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.paymentFormFeedback.hidden = true;
    const email = el.payEmailInput.value.trim();
    const transactionId = el.payTxInput.value.trim();
    try {
      const res = await fetch('/api/payments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, transactionId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not submit payment');
      savePendingPayment(data.payment);
      el.paymentFormFeedback.hidden = false;
      el.paymentFormFeedback.className = 'form-feedback is-success';
      el.paymentFormFeedback.textContent = data.message;
      el.payTxInput.value = '';
      showToast('Payment submitted for verification');
    } catch (err) {
      el.paymentFormFeedback.hidden = false;
      el.paymentFormFeedback.className = 'form-feedback is-error';
      el.paymentFormFeedback.textContent = err.message;
    }
  });

  el.activateCodeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.activateFormFeedback.hidden = true;
    const code = el.activationCodeInput.value.trim().toUpperCase();
    try {
      const res = await fetch('/api/activate', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Activation failed');
      if (data.user) {
        currentUser = data.user;
        saveAuthSession({ token: authToken, user: currentUser });
      }
      el.activateFormFeedback.hidden = false;
      el.activateFormFeedback.className = 'form-feedback is-success';
      el.activateFormFeedback.textContent = `RoundReady Pro permanently unlocked for ${currentUser?.email || data.email}!`;
      renderPlanUI();
      renderSetupView();
      renderTimerView();
      showToast('RoundReady Pro unlocked!');
    } catch (err) {
      el.activateFormFeedback.hidden = false;
      el.activateFormFeedback.className = 'form-feedback is-error';
      el.activateFormFeedback.textContent = err.message;
    }
  });

  // Topbar quick toggles
  el.themeToggleBtn.addEventListener('click', () => {
    settings.theme = settings.theme === 'dark' ? 'light' : 'dark';
    commitSettings();
  });

  el.quickSoundBtn.addEventListener('click', () => {
    const anyOn = settings.warningSoundEnabled || settings.endSoundEnabled;
    settings.warningSoundEnabled = !anyOn;
    settings.endSoundEnabled = !anyOn;
    populateCustomizeControls();
    commitSettings();
    showToast(!anyOn ? 'Sound alerts enabled' : 'Sound alerts muted');
  });

  // Timer controls
  el.btnStart.addEventListener('click', handleStart);
  el.btnPause.addEventListener('click', handlePause);
  el.btnResume.addEventListener('click', handleResume);
  el.btnReset.addEventListener('click', handleResetCurrent);
  el.btnSkip.addEventListener('click', handleSkipSpeaker);
  el.btnResetRound.addEventListener('click', handleResetRound);

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el.upgradeModal.hidden) {
      closeUpgradeModal();
      return;
    }
    if (!el.upgradeModal.hidden || activeView !== 'timer') return;
    const tag = e.target?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) {
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      if (engine.status === 'idle' || engine.status === 'completed') handleStart();
      else if (engine.status === 'running' || engine.status === 'expired_hold') handlePause();
      else if (engine.status === 'paused') handleResume();
    } else if (e.key === 'n' || e.key === 'N' || e.key === 'ArrowRight') {
      e.preventDefault();
      handleSkipSpeaker();
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      handleResetCurrent();
    }
  });

  // Tab visibility catch-up & local midnight reset check
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      if (!isProUnlocked() && allowanceTracker.syncDate(new Date())) {
        saveDailyAllowance(allowanceTracker.toJSON());
        renderAllowanceBar();
      }
      if (engine.status === 'running' || engine.status === 'expired_hold') {
        runTick();
      }
    }
  });

  // Setup controls
  const updateSpeakerCount = (nextCount) => {
    draftFormat.speakers = resizeSpeakers(draftFormat.speakers, nextCount);
    markDraftAsCustomIfModified();
    renderSetupView();
  };

  el.btnDecSpeakers.addEventListener('click', () => updateSpeakerCount(draftFormat.speakers.length - 1));
  el.btnIncSpeakers.addEventListener('click', () => updateSpeakerCount(draftFormat.speakers.length + 1));
  el.speakerCountInput.addEventListener('change', () => updateSpeakerCount(el.speakerCountInput.value));

  document.querySelectorAll('[data-bulk-seconds]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const secs = Number(btn.dataset.bulkSeconds);
      if (!isProUnlocked() && secs > FREE_MAX_TIMER_SECONDS) {
        openUpgradeModal({
          tab: 'pay',
          reason: 'Timers over 6 minutes require RoundReady Pro (₹100 one-time).',
        });
        return;
      }
      draftFormat.speakers = draftFormat.speakers.map((s) => ({ ...s, durationSeconds: secs }));
      markDraftAsCustomIfModified();
      renderSetupView();
      showToast(`Set all speakers to ${formatSeconds(secs)}`);
    });
  });

  el.btnSaveCustomFormat.addEventListener('click', () => {
    if (!isProUnlocked()) {
      openUpgradeModal({
        tab: 'pay',
        reason: 'Saving custom debate formats requires RoundReady Pro (₹100 one-time).',
      });
      return;
    }
    const rawName = el.customFormatName.value.trim();
    const name = rawName || `Custom (${draftFormat.speakers.length} Speakers)`;
    const saved = {
      ...cloneFormat(draftFormat),
      id: `custom-${Date.now()}`,
      name,
      category: 'custom',
      description: `Custom ${draftFormat.speakers.length}-speaker format`,
      isCustom: true,
    };
    customFormats = [saved, ...customFormats];
    saveCustomFormats(customFormats);
    draftFormat = cloneFormat(saved);
    el.customFormatName.value = '';
    renderSetupView();
    showToast(`Saved "${name}"`);
  });

  el.btnApplySetup.addEventListener('click', applyDraftFormatToEngine);

  // Customize controls
  el.warningSecondsInput.addEventListener('change', () => {
    const val = Math.max(0, Math.min(600, Math.round(Number(el.warningSecondsInput.value) || 0)));
    settings.warningSeconds = val;
    el.warningSecondsInput.value = String(val);
    commitSettings();
  });

  document.querySelectorAll('[data-warning-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = Number(btn.dataset.warningPreset);
      settings.warningSeconds = val;
      el.warningSecondsInput.value = String(val);
      commitSettings();
      showToast(`Warning time set to ${val}s`);
    });
  });

  el.toggleAutoAdvance.addEventListener('change', () => {
    settings.autoAdvance = el.toggleAutoAdvance.checked;
    commitSettings();
  });

  el.toggleAutoStartNext.addEventListener('change', () => {
    settings.autoStartNext = el.toggleAutoStartNext.checked;
    commitSettings();
  });

  el.autoAdvanceDelaySelect.addEventListener('change', () => {
    settings.autoAdvanceDelayMs = Number(el.autoAdvanceDelaySelect.value) || 0;
    commitSettings();
  });

  el.toggleWarningSound.addEventListener('change', () => {
    settings.warningSoundEnabled = el.toggleWarningSound.checked;
    commitSettings();
  });

  el.toggleEndSound.addEventListener('change', () => {
    settings.endSoundEnabled = el.toggleEndSound.checked;
    commitSettings();
  });

  el.warningSoundSelect.addEventListener('change', () => {
    const chosen = el.warningSoundSelect.value;
    if (!isProUnlocked() && chosen !== 'chime') {
      el.warningSoundSelect.value = 'chime';
      openUpgradeModal({
        tab: 'pay',
        reason: 'Custom warning bells require RoundReady Pro (₹100 one-time).',
      });
      return;
    }
    settings.warningSoundType = chosen;
    commitSettings();
  });

  el.endSoundSelect.addEventListener('change', () => {
    const chosen = el.endSoundSelect.value;
    if (!isProUnlocked() && chosen !== 'chime') {
      el.endSoundSelect.value = 'chime';
      openUpgradeModal({
        tab: 'pay',
        reason: 'Custom warning bells and alert tones require RoundReady Pro (₹100 one-time).',
      });
      return;
    }
    settings.endSoundType = chosen;
    commitSettings();
  });

  el.btnTestWarningSound.addEventListener('click', () => {
    soundEngine.unlock();
    soundEngine.play(isProUnlocked() ? settings.warningSoundType : 'chime', 'warning', settings.volume);
  });

  el.btnTestEndSound.addEventListener('click', () => {
    soundEngine.unlock();
    soundEngine.play(isProUnlocked() ? settings.endSoundType : 'chime', 'end', settings.volume);
  });

  el.volumeSlider.addEventListener('input', () => {
    const pct = Number(el.volumeSlider.value);
    settings.volume = pct / 100;
    el.volumeValueLabel.textContent = `${pct}%`;
    commitSettings();
  });

  el.colorPaletteSelect.addEventListener('change', () => {
    const key = el.colorPaletteSelect.value;
    settings.colorPalette = key;
    if (COLOR_PALETTES[key]) {
      settings.colors = {
        plenty: COLOR_PALETTES[key].plenty,
        warning: COLOR_PALETTES[key].warning,
        expired: COLOR_PALETTES[key].expired,
      };
      el.colorPlentyInput.value = settings.colors.plenty;
      el.colorWarningInput.value = settings.colors.warning;
      el.colorExpiredInput.value = settings.colors.expired;
    }
    commitSettings();
  });

  const handleCustomColorChange = () => {
    settings.colorPalette = 'custom';
    el.colorPaletteSelect.value = 'custom';
    settings.colors = {
      plenty: el.colorPlentyInput.value,
      warning: el.colorWarningInput.value,
      expired: el.colorExpiredInput.value,
    };
    commitSettings();
  };

  el.colorPlentyInput.addEventListener('input', handleCustomColorChange);
  el.colorWarningInput.addEventListener('input', handleCustomColorChange);
  el.colorExpiredInput.addEventListener('input', handleCustomColorChange);

  el.btnResetColors.addEventListener('click', () => {
    settings.colorPalette = 'classic';
    settings.colors = { ...DEFAULT_SETTINGS.colors };
    populateCustomizeControls();
    commitSettings();
    showToast('Colors reset to defaults');
  });

  // History
  el.btnClearHistory.addEventListener('click', () => {
    historyList = [];
    saveHistory(historyList);
    renderHistoryView();
    showToast('History cleared');
  });

  // Admin Dashboard
  el.btnOpenAdminView.addEventListener('click', () => switchView('admin'));
  el.btnAdminBack.addEventListener('click', () => switchView('timer'));
  el.btnAdminRefresh.addEventListener('click', loadAdminOverview);
  el.btnAdminLogout.addEventListener('click', () => {
    adminPasscode = '';
    el.adminLoginCard.hidden = false;
    el.adminWorkspace.hidden = true;
    el.btnAdminRefresh.hidden = true;
    el.btnAdminLogout.hidden = true;
    el.adminPasscodeInput.value = '';
  });

  el.adminLoginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.adminLoginError.hidden = true;
    const passcode = el.adminPasscodeInput.value;
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Authentication failed');
      adminPasscode = passcode;
      await loadAdminOverview();
    } catch (err) {
      el.adminLoginError.hidden = false;
      el.adminLoginError.textContent = err.message;
    }
  });

  el.adminIssueForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = el.adminIssueEmail.value.trim();
    if (!email) return;
    try {
      const res = await adminFetch('/api/admin/codes', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      el.adminIssueEmail.value = '';
      showToast(`Generated ${res.codeRecord.code} for ${email}`);
      loadAdminOverview();
    } catch (err) {
      showToast(err.message);
    }
  });

  // Auth / Login / Signup handlers
  el.authTabLogin.addEventListener('click', () => switchAuthTab('login'));
  el.authTabSignup.addEventListener('click', () => switchAuthTab('signup'));
  el.btnGotoSignup.addEventListener('click', () => switchAuthTab('signup'));
  el.btnGotoLogin.addEventListener('click', () => switchAuthTab('login'));
  el.btnAuthBack.addEventListener('click', () => {
    postAuthAction = null;
    switchView('timer');
  });
  el.btnAccountUpgrade.addEventListener('click', () => openUpgradeModal({ tab: 'pay' }));

  const finishAuthSuccess = (user, token, message) => {
    currentUser = user;
    authToken = token;
    saveAuthSession({ token, user });
    enforcePlanOnState();
    engine.loadFormat(activeFormat);
    renderPlanUI();
    renderSetupView();
    renderTimerView();
    showToast(message);

    if (postAuthAction === 'activate') {
      postAuthAction = null;
      switchView('timer');
      openUpgradeModal({ tab: 'activate' });
    } else {
      switchView('timer');
    }
  };

  el.userLoginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.loginFormFeedback.hidden = true;
    const email = el.loginEmailInput.value.trim();
    const password = el.loginPasswordInput.value;
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sign in failed');
      el.loginPasswordInput.value = '';
      finishAuthSuccess(data.user, data.token, `Signed in as ${data.user.email}`);
    } catch (err) {
      el.loginFormFeedback.hidden = false;
      el.loginFormFeedback.className = 'form-feedback is-error';
      el.loginFormFeedback.textContent = err.message;
    }
  });

  el.userSignupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.signupFormFeedback.hidden = true;
    const name = el.signupNameInput.value.trim();
    const email = el.signupEmailInput.value.trim();
    const password = el.signupPasswordInput.value;
    const confirm = el.signupConfirmInput.value;

    if (password !== confirm) {
      el.signupFormFeedback.hidden = false;
      el.signupFormFeedback.className = 'form-feedback is-error';
      el.signupFormFeedback.textContent = 'Passwords do not match.';
      return;
    }

    try {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create account');
      el.signupPasswordInput.value = '';
      el.signupConfirmInput.value = '';
      finishAuthSuccess(data.user, data.token, `Welcome to RoundReady, ${data.user.email}!`);
    } catch (err) {
      el.signupFormFeedback.hidden = false;
      el.signupFormFeedback.className = 'form-feedback is-error';
      el.signupFormFeedback.textContent = err.message;
    }
  });

  el.btnAccountLogout.addEventListener('click', async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', headers: getAuthHeaders() });
    } catch {
      // Ignore network error
    }
    currentUser = null;
    authToken = '';
    clearAuthSession();
    enforcePlanOnState();
    engine.loadFormat(activeFormat);
    renderPlanUI();
    renderSetupView();
    renderTimerView();
    showToast('Signed out');
  });
}

/* ---------- Server Sync & Initialization ---------- */

async function syncWithServer() {
  try {
    const cfgRes = await fetch('/api/config');
    if (cfgRes.ok) {
      appConfig = await cfgRes.json();
    }
  } catch {
    // Fallback to defaults if offline
  }

  const tokenAtStart = authToken;
  try {
    const meRes = await fetch('/api/auth/me', { headers: getAuthHeaders() });
    if (meRes.ok && authToken === tokenAtStart) {
      const me = await meRes.json();
      if (me.authenticated && me.user) {
        const wasPro = isProUnlocked();
        currentUser = me.user;
        saveAuthSession({ token: authToken, user: currentUser });
        if (wasPro && me.user.revoked) {
          showToast(`Activation code was revoked. Contact ${appConfig.supportEmail}`);
        }
      } else {
        currentUser = null;
        authToken = '';
        clearAuthSession();
      }
      enforcePlanOnState();
      engine.loadFormat(activeFormat);
      renderPlanUI();
      renderSetupView();
      renderTimerView();
    }
  } catch {
    // Offline fallback keeps cached session
  }

  refreshPaymentWidget();
}

function startMidnightWatcher() {
  if (midnightCheckId !== null) clearInterval(midnightCheckId);
  midnightCheckId = setInterval(() => {
    if (!isProUnlocked() && allowanceTracker.syncDate(new Date())) {
      saveDailyAllowance(allowanceTracker.toJSON());
      renderAllowanceBar();
      showToast('Daily 6-minute free allowance reset at midnight');
    }
  }, 5000);
}

function init() {
  applyThemeAndColors();
  renderPlanUI();
  renderSetupView();
  renderTimerView();
  bindEvents();
  startMidnightWatcher();
  syncWithServer();

  const path = window.location.pathname;
  if (path === '/admin' || window.location.hash === '#admin') {
    switchView('admin');
  } else if (path === '/signup' || window.location.hash === '#signup') {
    switchAuthTab('signup');
    switchView('auth');
  } else if (path === '/login' || path === '/account' || window.location.hash === '#login') {
    switchAuthTab('login');
    switchView('auth');
  }
}

init();
