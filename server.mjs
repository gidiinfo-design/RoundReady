import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_CONFIG, FreemiumStore } from './lib/freemium-store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const DEFAULT_STORE_PATH =
  process.env.STORE_PATH ||
  (IS_SERVERLESS
    ? path.join(os.tmpdir(), 'roundready-store.json')
    : path.join(__dirname, 'data', 'store.json'));
const SESSION_COOKIE = 'rr_session';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function extractSessionToken(req) {
  const authHeader = String(req.headers['authorization'] || '');
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE] || '';
}

function buildSessionCookie(token, maxAgeSeconds = 30 * 24 * 60 * 60) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

async function readJsonBody(req) {
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      const trimmed = req.body.trim();
      if (!trimmed) return {};
      try {
        return JSON.parse(trimmed);
      } catch {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        throw err;
      }
    }
    if (Buffer.isBuffer(req.body)) {
      const trimmed = req.body.toString('utf8').trim();
      if (!trimmed) return {};
      try {
        return JSON.parse(trimmed);
      } catch {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        throw err;
      }
    }
    if (typeof req.body === 'object' && req.body !== null) {
      return req.body;
    }
  }

  const chunks = [];
  let totalLength = 0;
  for await (const chunk of req) {
    totalLength += chunk.length;
    if (totalLength > 64 * 1024) {
      const err = new Error('Request payload too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Invalid JSON payload');
    err.statusCode = 400;
    throw err;
  }
}

export async function createAppServer({
  storePath = DEFAULT_STORE_PATH,
  adminPasscode = process.env.ADMIN_PASSCODE || 'roundready-admin',
} = {}) {
  const store = new FreemiumStore(storePath);
  await store.init();

  const isAdminAuthorized = (req) => {
    const provided = String(req.headers['x-admin-passcode'] || '').trim();
    return provided.length > 0 && provided === adminPasscode;
  };

  const handler = async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      let pathname = decodeURIComponent(reqUrl.pathname);
      const rewrittenPath = reqUrl.searchParams.get('__path');
      if (rewrittenPath) {
        pathname = `/api/${rewrittenPath.replace(/^\/+/, '')}`;
      }
      const method = (req.method || 'GET').toUpperCase();

      // API Routes
      if (pathname.startsWith('/api/')) {
        await store.refreshFromKv();
        if (method === 'GET' && pathname === '/api/config') {
          return sendJson(res, 200, APP_CONFIG);
        }

        // Auth routes
        if (method === 'POST' && pathname === '/api/auth/signup') {
          const body = await readJsonBody(req);
          const { user, token } = await store.signup({
            email: body.email,
            password: body.password,
            name: body.name,
          });
          return sendJson(
            res,
            201,
            { user, token },
            { 'Set-Cookie': buildSessionCookie(token) },
          );
        }

        if (method === 'POST' && pathname === '/api/auth/login') {
          const body = await readJsonBody(req);
          const { user, token } = await store.login({
            email: body.email,
            password: body.password,
          });
          return sendJson(
            res,
            200,
            { user, token },
            { 'Set-Cookie': buildSessionCookie(token) },
          );
        }

        if (method === 'POST' && pathname === '/api/auth/logout') {
          const token = extractSessionToken(req);
          await store.logout(token);
          return sendJson(
            res,
            200,
            { ok: true },
            { 'Set-Cookie': buildSessionCookie('', 0) },
          );
        }

        if (method === 'GET' && pathname === '/api/auth/me') {
          const token = extractSessionToken(req);
          const user = store.getUserByToken(token);
          if (!user) {
            return sendJson(res, 200, { authenticated: false, user: null });
          }
          return sendJson(res, 200, { authenticated: true, user });
        }

        if (method === 'POST' && pathname === '/api/upi-requests') {
          const body = await readJsonBody(req);
          const upiRequest = await store.submitUpiRequest({ email: body.email });
          return sendJson(res, 201, {
            upiRequest,
            message: `Request recorded. Official ₹100 UPI payment details will be emailed to ${upiRequest.email} from ${APP_CONFIG.supportEmail}.`,
          });
        }

        if (method === 'POST' && pathname === '/api/payments') {
          const body = await readJsonBody(req);
          const payment = await store.submitPayment({
            email: body.email,
            transactionId: body.transactionId,
          });
          return sendJson(res, 201, {
            payment,
            message:
              'Payment details submitted. Verification may take some time; your activation code will be emailed once confirmed.',
          });
        }

        if (method === 'POST' && pathname === '/api/activate') {
          const token = extractSessionToken(req);
          const user = store.getUserByToken(token);
          if (!user) {
            return sendJson(res, 401, {
              error: 'Please sign in with your email and password before activating a code.',
            });
          }
          const body = await readJsonBody(req);
          const result = await store.redeemActivationCodeForUser({
            code: body.code,
            userId: user.id,
          });
          return sendJson(res, 200, result);
        }

        if (method === 'GET' && pathname === '/api/entitlement') {
          const token = extractSessionToken(req);
          const user = store.getUserByToken(token);
          if (!user) {
            return sendJson(res, 200, {
              authenticated: false,
              unlocked: false,
              plan: 'free',
              revoked: false,
            });
          }
          return sendJson(res, 200, {
            authenticated: true,
            unlocked: user.unlocked,
            plan: user.plan,
            revoked: user.revoked,
            code: user.activatedCode,
            email: user.email,
            redeemedAt: user.redeemedAt,
            user,
          });
        }

        if (method === 'POST' && pathname === '/api/admin/login') {
          const body = await readJsonBody(req);
          if (String(body.passcode || '').trim() !== adminPasscode) {
            return sendJson(res, 401, { error: 'Invalid admin passcode.' });
          }
          return sendJson(res, 200, { ok: true });
        }

        if (pathname.startsWith('/api/admin/')) {
          if (!isAdminAuthorized(req)) {
            return sendJson(res, 401, { error: 'Admin authorization required.' });
          }

          if (method === 'GET' && pathname === '/api/admin/overview') {
            return sendJson(res, 200, store.getAdminOverview());
          }

          const upiSentMatch = pathname.match(/^\/api\/admin\/upi-requests\/([^/]+)\/sent$/);
          if (method === 'POST' && upiSentMatch) {
            const upiRequest = await store.markUpiRequestSent(upiSentMatch[1]);
            return sendJson(res, 200, { upiRequest });
          }

          const verifyMatch = pathname.match(/^\/api\/admin\/payments\/([^/]+)\/verify$/);
          if (method === 'POST' && verifyMatch) {
            const result = await store.verifyPaymentAndIssueCode(verifyMatch[1]);
            return sendJson(res, 200, result);
          }

          const rejectMatch = pathname.match(/^\/api\/admin\/payments\/([^/]+)\/reject$/);
          if (method === 'POST' && rejectMatch) {
            const body = await readJsonBody(req);
            const payment = await store.rejectPayment(rejectMatch[1], body.reason);
            return sendJson(res, 200, { payment });
          }

          if (method === 'POST' && pathname === '/api/admin/codes') {
            const body = await readJsonBody(req);
            const result = await store.issueCodeForEmail(body.email);
            return sendJson(res, 201, result);
          }

          const revokeMatch = pathname.match(/^\/api\/admin\/codes\/([^/]+)\/revoke$/);
          if (method === 'POST' && revokeMatch) {
            const body = await readJsonBody(req);
            const codeRecord = await store.revokeCode(revokeMatch[1], body.reason);
            return sendJson(res, 200, { codeRecord });
          }
        }

        return sendJson(res, 404, { error: 'API endpoint not found.' });
      }

      // Static file serving
      let staticPath = pathname === '/' ? '/index.html' : pathname;
      const resolvedPath = path.normalize(path.join(PUBLIC_DIR, staticPath));
      if (!resolvedPath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      let targetPath = resolvedPath;
      try {
        const stat = await fs.stat(targetPath);
        if (stat.isDirectory()) {
          targetPath = path.join(targetPath, 'index.html');
        }
      } catch {
        targetPath = path.join(PUBLIC_DIR, 'index.html');
      }

      const ext = path.extname(targetPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const content = await fs.readFile(targetPath);

      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache',
      });
      res.end(content);
    } catch (err) {
      const status = err.statusCode || 500;
      if ((req.url || '').startsWith('/api/')) {
        return sendJson(res, status, { error: err.message });
      }
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Server Error: ${err.message}`);
    }
  };

  const server = http.createServer(handler);
  return { server, store, handler };
}

let serverlessAppPromise = null;

export default async function vercelHandler(req, res) {
  if (!serverlessAppPromise) {
    serverlessAppPromise = createAppServer();
  }
  const { handler } = await serverlessAppPromise;
  return handler(req, res);
}

const isDirectRun =
  !IS_SERVERLESS &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const PORT = Number(process.env.PORT) || 4173;
  const HOST = process.env.HOST || '127.0.0.1';
  const { server } = await createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`RoundReady running at http://${HOST}:${PORT}`);
  });
}
