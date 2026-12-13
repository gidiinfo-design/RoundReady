import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import {
  FREE_DAILY_LIMIT_MS,
  DailyAllowanceTracker,
  getLocalDateKey,
} from '../public/js/daily-allowance.js';
import { generateQrMatrix, renderQrSvg } from '../public/js/qr.js';
import { computeSpeakerStatistics } from '../public/js/stats.js';
import { createAppServer } from '../server.mjs';

async function invokeRoute(handler, { method = 'GET', url = '/', headers = {}, body = null } = {}) {
  const chunks = body !== null ? [Buffer.from(JSON.stringify(body), 'utf8')] : [];
  const req = Readable.from(chunks);
  req.method = method;
  req.url = url;
  const normalizedHeaders = {};
  for (const [k, v] of Object.entries(headers)) {
    normalizedHeaders[k.toLowerCase()] = v;
  }
  req.headers = { host: 'localhost', ...normalizedHeaders };

  let statusCode = 200;
  let resHeaders = {};
  let rawBody = '';

  await new Promise((resolve, reject) => {
    const res = {
      writeHead(code, hdrs = {}) {
        statusCode = code;
        resHeaders = hdrs;
      },
      end(chunk = '') {
        rawBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        resolve();
      },
    };
    handler(req, res).catch(reject);
  });

  const isJson = String(resHeaders['Content-Type'] || '').includes('application/json');
  return {
    status: statusCode,
    headers: resHeaders,
    body: isJson && rawBody ? JSON.parse(rawBody) : rawBody,
  };
}

test('DailyAllowanceTracker tracks 6-minute limit, pauses when timer paused, and resets at local midnight', () => {
  const day1 = new Date(2026, 11, 13, 23, 55, 0); // Dec 13, 2026 23:55 local
  const tracker = new DailyAllowanceTracker({}, FREE_DAILY_LIMIT_MS, day1);
  assert.equal(tracker.getRemainingMs(day1), 360_000);

  // Timer paused -> no allowance consumed
  let res = tracker.consume(30_000, false, day1);
  assert.equal(res.remainingMs, 360_000);
  assert.equal(res.exhausted, false);

  // Timer running -> consumes 200s, leaves 160s
  res = tracker.consume(200_000, true, day1);
  assert.equal(res.remainingMs, 160_000);
  assert.equal(res.exhausted, false);

  // Timer running -> consumes remaining 160s -> exhausted
  res = tracker.consume(180_000, true, day1);
  assert.equal(res.remainingMs, 0);
  assert.equal(res.exhausted, true);

  // Local midnight rollover -> resets to full 6 minutes
  const day2 = new Date(2026, 11, 14, 0, 0, 1); // Dec 14, 2026 00:00:01 local
  assert.notEqual(getLocalDateKey(day1), getLocalDateKey(day2));
  res = tracker.consume(0, false, day2);
  assert.equal(res.resetOccurred, true);
  assert.equal(res.remainingMs, 360_000);
  assert.equal(res.exhausted, false);
});

test('QR generator builds valid matrix and SVG for official UPI URI', () => {
  const uri = 'upi://pay?pa=roundready@upi&pn=RoundReady&am=100&cu=INR&tn=RoundReady%20Pro%20Upgrade';
  const matrix = generateQrMatrix(uri);
  assert.ok(matrix.length === 33 || matrix.length === 37);
  // Top-left finder pattern corner check
  assert.equal(matrix[0][0], 1);
  assert.equal(matrix[1][1], 0);
  assert.equal(matrix[3][3], 1);

  const svg = renderQrSvg(uri, 176);
  assert.match(svg, /^<svg /);
  assert.match(svg, /Official UPI QR Code/);
});

test('computeSpeakerStatistics aggregates speaker counts, averages, and utilization', () => {
  const stats = computeSpeakerStatistics([
    {
      speakers: [
        { name: 'Affirmative', allottedMs: 240_000, elapsedMs: 180_000, outcome: 'skipped' },
        { name: 'Negative', allottedMs: 240_000, elapsedMs: 240_000, outcome: 'expired' },
      ],
    },
    {
      speakers: [
        { name: 'Affirmative', allottedMs: 180_000, elapsedMs: 180_000, outcome: 'expired' },
      ],
    },
  ]);

  assert.equal(stats.totalDebates, 2);
  assert.equal(stats.totalSpeeches, 3);
  assert.equal(stats.totalSpokenMs, 600_000);
  assert.equal(stats.expiredCount, 2);
  assert.equal(stats.skippedCount, 1);
  assert.equal(stats.speakers[0].name, 'Affirmative');
  assert.equal(stats.speakers[0].speeches, 2);
  assert.equal(stats.speakers[0].avgElapsedMs, 180_000);
});

test('End-to-end UPI payment submission, admin verification, one-time code activation, and revocation API', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'roundready-test-'));
  const storePath = path.join(tmpDir, 'store.json');
  const { handler } = await createAppServer({ storePath, adminPasscode: 'secret-test-pass' });

  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // 1. Config check
  const cfgRes = await invokeRoute(handler, { url: '/api/config' });
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.body.priceInr, 100);
  assert.equal(cfgRes.body.freeMaxSeconds, 360);
  assert.equal(cfgRes.body.upiDeliveryMode, 'email');
  assert.equal(cfgRes.body.supportEmail, 'urwebdev.support@gmail.com');

  // 1b. Request UPI payment details by email
  const upiReqRes = await invokeRoute(handler, {
    method: 'POST',
    url: '/api/upi-requests',
    body: { email: 'Debater@Example.com' },
  });
  assert.equal(upiReqRes.status, 201);
  assert.equal(upiReqRes.body.upiRequest.email, 'debater@example.com');
  assert.equal(upiReqRes.body.upiRequest.status, 'pending');

  const markSentRes = await invokeRoute(handler, {
    method: 'POST',
    url: `/api/admin/upi-requests/${upiReqRes.body.upiRequest.id}/sent`,
    headers: { 'x-admin-passcode': 'secret-test-pass' },
  });
  assert.equal(markSentRes.status, 200);
  assert.equal(markSentRes.body.upiRequest.status, 'sent');

  // 2. Submit payment
  const payRes = await invokeRoute(handler, {
    method: 'POST',
    url: '/api/payments',
    body: { email: 'Debater@Example.com', transactionId: 'UTR432198765432' },
  });
  assert.equal(payRes.status, 201);
  const { payment } = payRes.body;
  assert.equal(payment.email, 'debater@example.com');
  assert.equal(payment.status, 'pending');

  // Duplicate transaction ID rejected
  const dupRes = await invokeRoute(handler, {
    method: 'POST',
    url: '/api/payments',
    body: { email: 'other@example.com', transactionId: 'UTR432198765432' },
  });
  assert.equal(dupRes.status, 409);

  // 3. Admin authentication & overview
  const unauthRes = await invokeRoute(handler, { url: '/api/admin/overview' });
  assert.equal(unauthRes.status, 401);

  const verifyRes = await invokeRoute(handler, {
    method: 'POST',
    url: `/api/admin/payments/${payment.id}/verify`,
    headers: { 'x-admin-passcode': 'secret-test-pass' },
  });
  assert.equal(verifyRes.status, 200);
  const verified = verifyRes.body;
  assert.equal(verified.payment.status, 'verified');
  assert.match(verified.codeRecord.code, /^RR-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(verified.codeRecord.email, 'debater@example.com');
  assert.equal(verified.emailRecord.to, 'debater@example.com');

  // 4. Activation requires login, and codes work for one account only
  const unauthAct = await invokeRoute(handler, {
    method: 'POST',
    url: '/api/activate',
    body: { code: verified.codeRecord.code },
  });
  assert.equal(unauthAct.status, 401);

  // User 1 creates account, logs out, and logs back in with email + password
  const signup1 = await invokeRoute(handler, {
    method: 'POST',
    url: '/api/auth/signup',
    body: { name: 'Debater One', email: 'debater@example.com', password: 'password123' },
  });
  assert.equal(signup1.status, 201);
  assert.equal(signup1.body.user.unlocked, false);

  const wrongLogin = await invokeRoute(handler, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'debater@example.com', password: 'wrongpassword' },
  });
  assert.equal(wrongLogin.status, 401);

  const login1 = await invokeRoute(handler, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'debater@example.com', password: 'password123' },
  });
  assert.equal(login1.status, 200);
  const token1 = login1.body.token;

  // User 1 activates the one-time code
  const act1 = await invokeRoute(handler, {
    method: 'POST',
    url: '/api/activate',
    headers: { Authorization: `Bearer ${token1}` },
    body: { code: verified.codeRecord.code },
  });
  assert.equal(act1.status, 200);
  assert.equal(act1.body.unlocked, true);
  assert.equal(act1.body.user.plan, 'pro');

  // User 2 creates a different account -> cannot reuse User 1's code
  const signup2 = await invokeRoute(handler, {
    method: 'POST',
    url: '/api/auth/signup',
    body: { email: 'other@example.com', password: 'password456' },
  });
  assert.equal(signup2.status, 201);
  const token2 = signup2.body.token;

  const act2 = await invokeRoute(handler, {
    method: 'POST',
    url: '/api/activate',
    headers: { Authorization: `Bearer ${token2}` },
    body: { code: verified.codeRecord.code },
  });
  assert.equal(act2.status, 409);

  // User 1 logging in with a fresh session retains Pro
  const login1Again = await invokeRoute(handler, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'debater@example.com', password: 'password123' },
  });
  assert.equal(login1Again.status, 200);
  assert.equal(login1Again.body.user.unlocked, true);
  assert.equal(login1Again.body.user.plan, 'pro');

  // Entitlement check succeeds for User 1
  const entOk = await invokeRoute(handler, {
    url: '/api/entitlement',
    headers: { Authorization: `Bearer ${login1Again.body.token}` },
  });
  assert.equal(entOk.body.unlocked, true);
  assert.equal(entOk.body.plan, 'pro');

  // 5. Admin revokes code -> User 1's entitlement immediately invalidated
  const revokeRes = await invokeRoute(handler, {
    method: 'POST',
    url: `/api/admin/codes/${verified.codeRecord.id}/revoke`,
    headers: { 'x-admin-passcode': 'secret-test-pass' },
    body: { reason: 'Chargeback' },
  });
  assert.equal(revokeRes.status, 200);

  const entRevoked = await invokeRoute(handler, {
    url: '/api/entitlement',
    headers: { Authorization: `Bearer ${login1Again.body.token}` },
  });
  assert.equal(entRevoked.body.unlocked, false);
  assert.equal(entRevoked.body.revoked, true);
});


test('Vercel serverless handler serves root HTML, API routes, and pre-parsed req.body', async () => {
  const prevVercel = process.env.VERCEL;
  process.env.VERCEL = '1';
  const prevStore = process.env.STORE_PATH;
  const tmpStore = path.join(os.tmpdir(), `roundready-vercel-test-${Date.now()}.json`);
  process.env.STORE_PATH = tmpStore;

  try {
    const { default: vercelHandler } = await import(`../api/index.mjs?t=${Date.now()}`);

    const rootRes = await invokeRoute(vercelHandler, { url: '/' });
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.body, /RoundReady/);

    const cfgRes = await invokeRoute(vercelHandler, { url: '/api/config' });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.body.supportEmail, 'urwebdev.support@gmail.com');

    // Simulate Vercel pre-parsed req.body (stream empty, req.body already an object)
    const req = Readable.from([]);
    req.method = 'POST';
    req.url = '/api/upi-requests';
    req.headers = { host: 'roundready-navy.vercel.app', 'content-type': 'application/json' };
    req.body = { email: 'vercel-user@example.com' };

    let status = 0;
    let raw = '';
    await vercelHandler(req, {
      writeHead(code) {
        status = code;
      },
      end(chunk = '') {
        raw += String(chunk);
      },
    });
    assert.equal(status, 201);
    const parsed = JSON.parse(raw);
    assert.equal(parsed.upiRequest.email, 'vercel-user@example.com');

    // Simulate Vercel rewrite forwarding /api/admin/login -> /api/index.mjs?__path=admin/login
    const adminLoginRes = await invokeRoute(vercelHandler, {
      method: 'POST',
      url: '/api/index.mjs?__path=admin/login',
      body: { passcode: ' roundready-admin ' },
    });
    assert.equal(adminLoginRes.status, 200);
    assert.equal(adminLoginRes.body.ok, true);

    const adminOverviewRes = await invokeRoute(vercelHandler, {
      url: '/api/index.mjs?__path=admin/overview',
      headers: { 'x-admin-passcode': 'roundready-admin' },
    });
    assert.equal(adminOverviewRes.status, 200);
    assert.ok(
      adminOverviewRes.body.upiRequests.some((r) => r.email === 'vercel-user@example.com'),
    );
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevStore === undefined) delete process.env.STORE_PATH;
    else process.env.STORE_PATH = prevStore;
    await fs.rm(tmpStore, { force: true }).catch(() => {});
  }
});
