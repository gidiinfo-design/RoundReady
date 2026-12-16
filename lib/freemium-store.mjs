import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export const APP_CONFIG = {
  appName: 'RoundReady',
  priceInr: 100,
  freeMaxSeconds: 360,
  upiDeliveryMode: process.env.UPI_ID ? 'direct' : 'email',
  upiId: process.env.UPI_ID || '',
  upiPayeeName: process.env.UPI_PAYEE_NAME || 'RoundReady',
  supportEmail: process.env.SUPPORT_EMAIL || 'urwebdev.support@gmail.com',
};

export function generateActivationCode() {
  const bytes = crypto.randomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i += 1) {
    chars += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `RR-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

export function isValidTransactionId(txId) {
  return /^[A-Za-z0-9_-]{8,40}$/.test(String(txId || '').trim());
}

export function normalizeCode(code) {
  return String(code || '').trim().toUpperCase();
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash: derived };
}

function verifyPassword(password, salt, expectedHashHex) {
  if (!salt || !expectedHashHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export class FreemiumStore {
  /**
   * @param {string} filePath Path to JSON persistence file
   */
  constructor(filePath) {
    this.filePath = filePath;
    this.kvUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
    this.kvToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
    this.kvKey = 'roundready:store:v1';
    this.data = {
      users: [],
      sessions: [],
      upiRequests: [],
      payments: [],
      codes: [],
      emails: [],
    };
    this._writeChain = Promise.resolve();
  }

  _hydrateData(parsed) {
    if (!parsed || typeof parsed !== 'object') return;
    this.data = {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      upiRequests: Array.isArray(parsed.upiRequests) ? parsed.upiRequests : [],
      payments: Array.isArray(parsed.payments) ? parsed.payments : [],
      codes: Array.isArray(parsed.codes) ? parsed.codes : [],
      emails: Array.isArray(parsed.emails) ? parsed.emails : [],
    };
  }

  async refreshFromKv() {
    if (!this.kvUrl || !this.kvToken) return false;
    try {
      const res = await fetch(`${this.kvUrl}/get/${encodeURIComponent(this.kvKey)}`, {
        headers: { Authorization: `Bearer ${this.kvToken}` },
      });
      if (res.ok) {
        const payload = await res.json();
        if (typeof payload.result === 'string' && payload.result) {
          this._hydrateData(JSON.parse(payload.result));
          return true;
        }
      }
    } catch {
      // Fall through to local/tmp store
    }
    return false;
  }

  async init() {
    if (await this.refreshFromKv()) {
      return;
    }

    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      this._hydrateData(JSON.parse(raw));
    } catch (err) {
      if (err.code !== 'ENOENT') {
        throw err;
      }
      await this._persist();
    }
  }

  async _persist() {
    this._writeChain = this._writeChain.then(async () => {
      const serialized = JSON.stringify(this.data, null, 2);

      if (this.kvUrl && this.kvToken) {
        try {
          await fetch(this.kvUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${this.kvToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(['SET', this.kvKey, serialized]),
          });
        } catch {
          // Keep file fallback active
        }
      }

      const writeTarget = async (targetPath) => {
        await fs.mkdir(path.dirname(targetPath), { recursive: true });
        const tmpPath = `${targetPath}.tmp`;
        await fs.writeFile(tmpPath, serialized, 'utf8');
        await fs.rename(tmpPath, targetPath);
      };

      try {
        await writeTarget(this.filePath);
      } catch (err) {
        if (err.code === 'EROFS' || err.code === 'EACCES' || err.code === 'EPERM') {
          this.filePath = path.join(os.tmpdir(), 'roundready-store.json');
          await writeTarget(this.filePath);
        } else {
          throw err;
        }
      }
    });
    return this._writeChain;
  }

  /* ---------- User Accounts & Email/Password Auth ---------- */

  getEntitlementForUser(user) {
    if (!user || !user.activatedCodeId) {
      return { unlocked: false, plan: 'free', revoked: false, code: null };
    }
    const record = this.data.codes.find((c) => c.id === user.activatedCodeId);
    if (!record) {
      return { unlocked: false, plan: 'free', revoked: false, code: null };
    }
    if (record.status === 'revoked') {
      return { unlocked: false, plan: 'free', revoked: true, code: record.code };
    }
    if (record.status === 'redeemed' && record.redeemedUserId === user.id) {
      return {
        unlocked: true,
        plan: 'pro',
        revoked: false,
        code: record.code,
        redeemedAt: record.redeemedAt,
      };
    }
    return { unlocked: false, plan: 'free', revoked: false, code: null };
  }

  sanitizeUser(user) {
    if (!user) return null;
    const entitlement = this.getEntitlementForUser(user);
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      createdAt: user.createdAt,
      plan: entitlement.plan,
      unlocked: entitlement.unlocked,
      revoked: entitlement.revoked,
      activatedCode: entitlement.unlocked ? entitlement.code : null,
      redeemedAt: entitlement.redeemedAt || null,
    };
  }

  async signup({ email, password, name = '' }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPassword = String(password || '');
    const cleanName = String(name || '').trim().slice(0, 60);

    if (!isValidEmail(cleanEmail)) {
      const err = new Error('Please enter a valid email address.');
      err.statusCode = 400;
      throw err;
    }
    if (cleanPassword.length < 6) {
      const err = new Error('Password must be at least 6 characters.');
      err.statusCode = 400;
      throw err;
    }

    const existing = this.data.users.find((u) => u.email === cleanEmail);
    if (existing) {
      const err = new Error('An account with this email already exists. Please sign in instead.');
      err.statusCode = 409;
      throw err;
    }

    const { salt, hash } = hashPassword(cleanPassword);
    const user = {
      id: `usr_${crypto.randomUUID().slice(0, 8)}`,
      email: cleanEmail,
      name: cleanName || cleanEmail.split('@')[0],
      passwordSalt: salt,
      passwordHash: hash,
      activatedCodeId: null,
      createdAt: new Date().toISOString(),
    };

    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    this.data.users.unshift(user);
    this.data.sessions.push({
      token,
      userId: user.id,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + SESSION_TTL_MS).toISOString(),
    });

    await this._persist();
    return { user: this.sanitizeUser(user), token };
  }

  async login({ email, password }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPassword = String(password || '');

    if (!isValidEmail(cleanEmail) || !cleanPassword) {
      const err = new Error('Please enter both your email and password.');
      err.statusCode = 400;
      throw err;
    }

    const user = this.data.users.find((u) => u.email === cleanEmail);
    if (!user || !verifyPassword(cleanPassword, user.passwordSalt, user.passwordHash)) {
      const err = new Error('Invalid email or password.');
      err.statusCode = 401;
      throw err;
    }

    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    this.data.sessions.push({
      token,
      userId: user.id,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + SESSION_TTL_MS).toISOString(),
    });

    await this._persist();
    return { user: this.sanitizeUser(user), token };
  }

  getUserByToken(token) {
    if (!token) return null;
    const now = Date.now();
    const session = this.data.sessions.find((s) => s.token === token);
    if (!session) return null;
    if (Date.parse(session.expiresAt) <= now) {
      return null;
    }
    const user = this.data.users.find((u) => u.id === session.userId);
    return user ? this.sanitizeUser(user) : null;
  }

  async logout(token) {
    if (!token) return;
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.token !== token);
    if (this.data.sessions.length !== before) {
      await this._persist();
    }
  }

  /* ---------- UPI Requests, Payments & One-Time Activation Codes ---------- */

  async submitUpiRequest({ email }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      const err = new Error('Please enter a valid email address.');
      err.statusCode = 400;
      throw err;
    }

    const record = {
      id: `upireq_${crypto.randomUUID().slice(0, 8)}`,
      email: cleanEmail,
      amountInr: APP_CONFIG.priceInr,
      status: 'pending', // 'pending' | 'sent'
      createdAt: new Date().toISOString(),
      sentAt: null,
    };

    this.data.upiRequests.unshift(record);
    await this._persist();
    return record;
  }

  async markUpiRequestSent(requestId) {
    const reqRecord = this.data.upiRequests.find((r) => r.id === requestId);
    if (!reqRecord) {
      const err = new Error('UPI request not found.');
      err.statusCode = 404;
      throw err;
    }
    reqRecord.status = 'sent';
    reqRecord.sentAt = new Date().toISOString();
    await this._persist();
    return reqRecord;
  }

  async submitPayment({ email, transactionId }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanTx = String(transactionId || '').trim();

    if (!isValidEmail(cleanEmail)) {
      const err = new Error('Please enter a valid email address.');
      err.statusCode = 400;
      throw err;
    }
    if (!isValidTransactionId(cleanTx)) {
      const err = new Error('Please enter a valid UPI Transaction ID / UTR (8–40 letters or numbers).');
      err.statusCode = 400;
      throw err;
    }

    const duplicate = this.data.payments.find(
      (p) => p.transactionId.toLowerCase() === cleanTx.toLowerCase() && p.status !== 'rejected',
    );
    if (duplicate) {
      const err = new Error(
        `This UPI transaction ID has already been submitted (${duplicate.status}). Contact ${APP_CONFIG.supportEmail} if you need help.`,
      );
      err.statusCode = 409;
      throw err;
    }

    const record = {
      id: `pay_${crypto.randomUUID().slice(0, 8)}`,
      email: cleanEmail,
      transactionId: cleanTx,
      amountInr: APP_CONFIG.priceInr,
      status: 'pending',
      createdAt: new Date().toISOString(),
      verifiedAt: null,
      codeId: null,
      notes: '',
    };

    this.data.payments.unshift(record);
    await this._persist();
    return record;
  }

  _createCodeAndEmail({ email, paymentId = null }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      const err = new Error('A valid recipient email address is required.');
      err.statusCode = 400;
      throw err;
    }

    let code = generateActivationCode();
    while (this.data.codes.some((c) => c.code === code)) {
      code = generateActivationCode();
    }

    const now = new Date().toISOString();
    const codeRecord = {
      id: `code_${crypto.randomUUID().slice(0, 8)}`,
      code,
      email: cleanEmail,
      paymentId,
      status: 'active', // 'active' | 'redeemed' | 'revoked'
      createdAt: now,
      redeemedAt: null,
      redeemedUserId: null,
      redeemedEmail: null,
      revokedAt: null,
      revokeReason: '',
      emailSentAt: now,
    };

    const emailRecord = {
      id: `mail_${crypto.randomUUID().slice(0, 8)}`,
      to: cleanEmail,
      subject: 'Your RoundReady Pro Activation Code',
      code,
      body: [
        'Hello,',
        '',
        'Thank you for upgrading to RoundReady Pro (₹100 one-time payment verified).',
        '',
        `Your one-time activation code (valid for one account only): ${code}`,
        '',
        'How to activate:',
        '1. Sign in or create your RoundReady account with your email and password.',
        '2. Click "Enter Activation Code" and enter the code above.',
        '',
        'This permanently unlocks your account for unlimited daily timing, unlimited timer length, custom formats, custom warning bells, saved debate history, speaker statistics, and an ad-free experience.',
        '',
        `Need help? Reply or email ${APP_CONFIG.supportEmail}.`,
      ].join('\n'),
      createdAt: now,
      deliveryMode: 'outbox',
    };

    this.data.codes.unshift(codeRecord);
    this.data.emails.unshift(emailRecord);
    return { codeRecord, emailRecord };
  }

  async verifyPaymentAndIssueCode(paymentId) {
    const payment = this.data.payments.find((p) => p.id === paymentId);
    if (!payment) {
      const err = new Error('Payment submission not found.');
      err.statusCode = 404;
      throw err;
    }
    if (payment.status === 'verified' && payment.codeId) {
      const existingCode = this.data.codes.find((c) => c.id === payment.codeId);
      const err = new Error(`Payment already verified (code ${existingCode?.code || ''}).`);
      err.statusCode = 409;
      throw err;
    }

    const { codeRecord, emailRecord } = this._createCodeAndEmail({
      email: payment.email,
      paymentId: payment.id,
    });

    payment.status = 'verified';
    payment.verifiedAt = new Date().toISOString();
    payment.codeId = codeRecord.id;

    await this._persist();
    return { payment, codeRecord, emailRecord };
  }

  async rejectPayment(paymentId, reason = '') {
    const payment = this.data.payments.find((p) => p.id === paymentId);
    if (!payment) {
      const err = new Error('Payment submission not found.');
      err.statusCode = 404;
      throw err;
    }
    payment.status = 'rejected';
    payment.notes = String(reason || 'Transaction could not be matched.').trim();
    await this._persist();
    return payment;
  }

  async issueCodeForEmail(email) {
    const result = this._createCodeAndEmail({ email });
    await this._persist();
    return result;
  }

  async revokeCode(codeId, reason = 'Revoked by administrator') {
    const record = this.data.codes.find((c) => c.id === codeId);
    if (!record) {
      const err = new Error('Activation code not found.');
      err.statusCode = 404;
      throw err;
    }
    if (record.status === 'revoked') {
      return record;
    }
    record.status = 'revoked';
    record.revokedAt = new Date().toISOString();
    record.revokeReason = String(reason || 'Revoked by administrator').trim();
    await this._persist();
    return record;
  }

  /**
   * Redeem a one-time activation code for a single authenticated user account.
   * @param {{ code: string, userId: string }} params
   */
  async redeemActivationCodeForUser({ code, userId }) {
    const cleanCode = normalizeCode(code);
    if (!cleanCode) {
      const err = new Error('Please enter an activation code.');
      err.statusCode = 400;
      throw err;
    }

    const user = this.data.users.find((u) => u.id === userId);
    if (!user) {
      const err = new Error('Please sign in with your email and password before activating a code.');
      err.statusCode = 401;
      throw err;
    }

    const record = this.data.codes.find((c) => c.code === cleanCode);
    if (!record) {
      const err = new Error('Invalid activation code. Please check for typos and try again.');
      err.statusCode = 404;
      throw err;
    }

    if (record.status === 'revoked') {
      const err = new Error(
        `This activation code has been revoked. Please contact ${APP_CONFIG.supportEmail} for assistance.`,
      );
      err.statusCode = 403;
      throw err;
    }

    if (record.status === 'redeemed') {
      if (record.redeemedUserId === user.id) {
        return {
          unlocked: true,
          code: record.code,
          email: user.email,
          redeemedAt: record.redeemedAt,
          user: this.sanitizeUser(user),
        };
      }
      const err = new Error(
        'This activation code is already linked to another account. Each code works for one account only.',
      );
      err.statusCode = 409;
      throw err;
    }

    const currentEntitlement = this.getEntitlementForUser(user);
    if (currentEntitlement.unlocked) {
      const err = new Error(
        `Your account (${user.email}) is already Pro unlocked with code ${currentEntitlement.code}.`,
      );
      err.statusCode = 409;
      throw err;
    }

    record.status = 'redeemed';
    record.redeemedAt = new Date().toISOString();
    record.redeemedUserId = user.id;
    record.redeemedEmail = user.email;
    user.activatedCodeId = record.id;

    await this._persist();

    return {
      unlocked: true,
      code: record.code,
      email: user.email,
      redeemedAt: record.redeemedAt,
      user: this.sanitizeUser(user),
    };
  }

  getAdminOverview() {
    const payments = this.data.payments.map((p) => {
      const linkedCode = p.codeId ? this.data.codes.find((c) => c.id === p.codeId) : null;
      return {
        ...p,
        issuedCode: linkedCode ? linkedCode.code : null,
        codeStatus: linkedCode ? linkedCode.status : null,
      };
    });

    return {
      upiRequests: this.data.upiRequests,
      payments,
      codes: this.data.codes,
      emails: this.data.emails,
      users: this.data.users.map((u) => this.sanitizeUser(u)),
      stats: {
        pendingUpiRequests: this.data.upiRequests.filter((r) => r.status === 'pending').length,
        pendingPayments: this.data.payments.filter((p) => p.status === 'pending').length,
        verifiedPayments: this.data.payments.filter((p) => p.status === 'verified').length,
        activeCodes: this.data.codes.filter((c) => c.status === 'active').length,
        redeemedCodes: this.data.codes.filter((c) => c.status === 'redeemed').length,
        revokedCodes: this.data.codes.filter((c) => c.status === 'revoked').length,
      },
    };
  }
}
