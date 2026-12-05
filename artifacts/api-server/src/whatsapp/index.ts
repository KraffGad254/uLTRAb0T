import crypto from 'node:crypto';
import http from 'node:http';
import pg from 'pg';
import { logger } from '../lib/logger.js';
import { getWorkerDatabaseUrl, getWorkerSigningSecret } from './neon-auth-state.js';
import { normalizeWhatsAppPhone, WhatsAppSessionManager } from './session-manager.js';
import { hasAdminSession } from './admin-auth.js';
import { handleAdminApiRequest } from './admin-api.js';
import { adminPage, appIconSvg, loginPage, pwaManifest, securityHeaders, serviceWorkerScript } from './admin-page.js';
import { getPwaIcons } from './pwa-icons.js';

const { Pool } = pg;
const dbUrl = getWorkerDatabaseUrl();
let neonConnected = false;

const unconfiguredPool = {
  query: async () => {
    throw new Error('NEON_DATABASE_URL is required and must point to the shared Neon database.');
  },
  connect: async () => {
    throw new Error('NEON_DATABASE_URL is required and must point to the shared Neon database.');
  },
  end: async () => {},
} as unknown as pg.Pool;

let pool: pg.Pool = unconfiguredPool;
if (dbUrl) {
  try {
    const dbHost = new URL(dbUrl).hostname;
    const isLocalDatabase = dbHost === 'localhost' || dbHost === '127.0.0.1';
    const realPool = new Pool({
      connectionString: dbUrl,
      max: 15,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      ...(isLocalDatabase ? {} : { ssl: { rejectUnauthorized: true } }),
    });
    realPool.on('error', (err) => {
      logger.error({ err }, 'Unexpected Neon PostgreSQL pool error');
    });
    pool = realPool;
  } catch (err) {
    logger.error({ err }, 'Invalid NEON_DATABASE_URL — starting HTTP console in offline state');
  }
} else {
  logger.warn('NEON_DATABASE_URL is not set — waiting for shared Neon database configuration');
}

const manager = new WhatsAppSessionManager(pool);
const MAX_INTERNAL_BODY_BYTES = 64 * 1024;
const seenSignatures = new Map<string, number>();

function sendJson(res: http.ServerResponse, status: number, value: unknown) {
  res.writeHead(status, {
    ...securityHeaders,
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(JSON.stringify(value));
}

async function readRawBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let exceededLimit = false;

    req.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > MAX_INTERNAL_BODY_BYTES) {
        exceededLimit = true;
        chunks.length = 0;
        req.resume();
        reject(new RangeError('Request body is too large.'));
        return;
      }
      if (!exceededLimit) chunks.push(buffer);
    });
    req.on('end', () => {
      if (!exceededLimit) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function verifyHmac(rawBody: string, timestamp: string | undefined, signature: string | undefined): boolean {
  if (!timestamp || !signature || !/^\d{13}$/.test(timestamp) || !/^[a-f0-9]{64}$/i.test(signature)) {
    return false;
  }

  const now = Date.now();
  const ageMs = Math.abs(now - Number(timestamp));
  if (!Number.isFinite(ageMs) || ageMs > 60_000) return false;

  for (const [key, expiresAt] of seenSignatures) {
    if (expiresAt <= now) seenSignatures.delete(key);
  }

  const replayKey = `${timestamp}:${signature}`;
  if (seenSignatures.has(replayKey)) return false;
  let secret: string;
  try {
    secret = getWorkerSigningSecret();
  } catch {
    return false;
  }
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signature, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  seenSignatures.set(replayKey, now + 60_000);
  return true;
}

const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/manifest.webmanifest') {
    res.writeHead(200, {
      ...securityHeaders,
      'Cache-Control': 'public, max-age=3600',
      'Content-Type': 'application/manifest+json; charset=utf-8',
    });
    res.end(req.method === 'HEAD' ? undefined : pwaManifest);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/icon.svg') {
    res.writeHead(200, {
      ...securityHeaders,
      'Cache-Control': 'public, max-age=86400',
      'Content-Type': 'image/svg+xml; charset=utf-8',
    });
    res.end(req.method === 'HEAD' ? undefined : appIconSvg);
    return;
  }

  if (
    (req.method === 'GET' || req.method === 'HEAD') &&
    (pathname === '/pwa-192x192.png' ||
      pathname === '/pwa-512x512.png' ||
      pathname === '/pwa-maskable-512x512.png' ||
      pathname === '/apple-touch-icon.png')
  ) {
    const icons = getPwaIcons();
    const iconBuffer =
      pathname === '/pwa-192x192.png'
        ? icons.icon192
        : pathname === '/pwa-512x512.png'
          ? icons.icon512
          : pathname === '/pwa-maskable-512x512.png'
            ? icons.maskable512
            : icons.apple180;
    res.writeHead(200, {
      ...securityHeaders,
      'Cache-Control': 'public, max-age=86400',
      'Content-Type': 'image/png',
      'Content-Length': String(iconBuffer.length),
    });
    res.end(req.method === 'HEAD' ? undefined : iconBuffer);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/service-worker.js') {
    res.writeHead(200, {
      ...securityHeaders,
      'Cache-Control': 'no-cache',
      'Content-Type': 'application/javascript; charset=utf-8',
      'Service-Worker-Allowed': '/',
    });
    res.end(req.method === 'HEAD' ? undefined : serviceWorkerScript);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/login') {
    if (req.method === 'GET' && hasAdminSession(req)) {
      res.writeHead(302, {
        ...securityHeaders,
        Location: '/',
      });
      res.end();
      return;
    }
    res.writeHead(200, {
      ...securityHeaders,
      'Content-Type': 'text/html; charset=utf-8',
    });
    res.end(req.method === 'HEAD' ? undefined : loginPage);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/') {
    if (req.method === 'GET' && !hasAdminSession(req)) {
      res.writeHead(302, {
        ...securityHeaders,
        Location: '/login',
      });
      res.end();
      return;
    }
    res.writeHead(200, {
      ...securityHeaders,
      'Content-Type': 'text/html; charset=utf-8',
    });
    res.end(req.method === 'HEAD' ? undefined : adminPage);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/health') {
    try {
      await pool.query('SELECT 1');
      if (req.method === 'HEAD') {
        res.writeHead(200, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end();
        return;
      }
      sendJson(res, 200, {
        ok: true,
        service: 'ultimate-bot-worker',
        database: 'connected',
        activeSessions: manager.activeSocketCount(),
      });
    } catch {
      if (req.method === 'HEAD') {
        res.writeHead(503, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end();
        return;
      }
      sendJson(res, 503, {
        ok: false,
        service: 'ultimate-bot-worker',
        database: 'offline',
        activeSessions: manager.activeSocketCount(),
      });
    }
    return;
  }

  if (await handleAdminApiRequest(req, res, pool, manager)) return;

  const isConnect = pathname === '/internal/whatsapp/connect';
  const isReconnect = pathname === '/internal/whatsapp/reconnect';
  const isDisconnect = pathname === '/internal/whatsapp/disconnect';
  if (req.method !== 'POST' || (!isConnect && !isReconnect && !isDisconnect)) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }

  if (!(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    sendJson(res, 415, { error: 'Content-Type must be application/json' });
    return;
  }

  let rawBody: string;
  try {
    rawBody = await readRawBody(req);
  } catch {
    sendJson(res, 413, { error: 'Request body is too large' });
    return;
  }

  if (
    !verifyHmac(
      rawBody,
      req.headers['x-worker-timestamp'] as string | undefined,
      req.headers['x-worker-signature'] as string | undefined
    )
  ) {
    sendJson(res, 401, { error: 'Invalid worker signature' });
    return;
  }

  try {
    const body = JSON.parse(rawBody) as {
      userId?: string;
      sessionId?: string;
      method?: 'pairing_code' | 'qr';
      phoneNumber?: string;
      freshAuth?: boolean;
    };

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { error: 'Request body must be a JSON object' });
      return;
    }

    const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    if (!userId || !sessionId) {
      sendJson(res, 400, { error: 'userId and sessionId are required' });
      return;
    }

    const owns = await manager.verifyOwnership(userId, sessionId);
    if (!owns) {
      sendJson(res, 403, { error: 'Session ownership mismatch' });
      return;
    }

    if (isDisconnect) {
      await manager.disconnectSession(sessionId, userId);
      sendJson(res, 200, { ok: true });
      return;
    }

    let method = body.method;
    let resolvedPhone = normalizeWhatsAppPhone(typeof body.phoneNumber === 'string' ? body.phoneNumber : null);

    if (isReconnect && (!method || !resolvedPhone)) {
      const savedRes = await pool.query<{ connection_method: string | null; phone_number: string | null }>(
        `SELECT connection_method, phone_number FROM bot_connections WHERE session_id = $1 LIMIT 1`,
        [sessionId]
      );
      const saved = savedRes.rows[0];
      if (!method) {
        method = saved?.connection_method === 'pairing_code' ? 'pairing_code' : 'qr';
      }
      if (!resolvedPhone) {
        resolvedPhone = normalizeWhatsAppPhone(saved?.phone_number);
      }
    }

    if (!method) method = 'qr';
    if (method !== 'qr' && method !== 'pairing_code') {
      sendJson(res, 400, { error: 'Invalid WhatsApp connection method' });
      return;
    }

    const isInitialConnect = isConnect;
    if (isInitialConnect && method === 'pairing_code' && (!resolvedPhone || !/^\d{6,15}$/.test(resolvedPhone))) {
      sendJson(res, 400, { error: 'A valid phone number is required for pairing code setup' });
      return;
    }

    const result = await manager.startSession({
      userId,
      sessionId,
      method,
      phoneNumber: resolvedPhone ?? undefined,
      freshAuth: isInitialConnect ? Boolean(body.freshAuth ?? true) : false,
      waitForCodeMs: isInitialConnect ? 8_000 : 0,
    });
    sendJson(res, 200, { ok: true, ...result });
  } catch (err) {
    logger.error({ err }, 'Authenticated WhatsApp worker request failed');
    sendJson(res, 500, { error: 'Worker request failed' });
  }
});

const port = 3000;
let neonRestoreAttempts = 0;
let neonRestoreTimer: NodeJS.Timeout | null = null;
let neonRestoreInFlight: Promise<void> | null = null;

async function verifyNeonAndRestore(): Promise<void> {
  if (!dbUrl || pool === unconfiguredPool || neonConnected) return;
  if (neonRestoreInFlight) return neonRestoreInFlight;

  neonRestoreInFlight = (async () => {
    try {
      await pool.query('SELECT 1');
      await pool.query('SELECT id FROM users LIMIT 0');
      await pool.query('SELECT session_id FROM bot_connections LIMIT 0');
      await pool.query('SELECT key_id FROM whatsapp_auth_keys LIMIT 0');
      await pool.query('SELECT id FROM ai_providers LIMIT 0');
      neonConnected = true;
      neonRestoreAttempts = 0;
      if (neonRestoreTimer) {
        clearTimeout(neonRestoreTimer);
        neonRestoreTimer = null;
      }
      logger.info('Connected to shared Neon database');
      await manager.restoreActiveSessions();
    } catch (err) {
      neonRestoreAttempts += 1;
      const retryDelayMs = Math.min(60_000, 5000 * 2 ** Math.min(neonRestoreAttempts - 1, 3));
      logger.error(
        { err, retryDelayMs },
        'Shared Neon database is currently unreachable; retrying restore automatically'
      );
      if (!neonRestoreTimer) {
        neonRestoreTimer = setTimeout(() => {
          neonRestoreTimer = null;
          void verifyNeonAndRestore();
        }, retryDelayMs);
        neonRestoreTimer.unref();
      }
    } finally {
      neonRestoreInFlight = null;
    }
  })();

  return neonRestoreInFlight;
}

async function boot() {
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.listen(port, '0.0.0.0', () => {
    logger.info({ port }, 'Ultimate Bot WhatsApp worker is listening');
    void verifyNeonAndRestore();
  });
}

async function shutdown() {
  if (neonRestoreTimer) {
    clearTimeout(neonRestoreTimer);
    neonRestoreTimer = null;
  }
  const serverClosed = new Promise<void>((resolve) => server.close(() => resolve()));
  await manager.shutdownAll();
  await serverClosed;
  await pool.end().catch(() => {});
  process.exit(0);
}

process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason instanceof Error ? reason : String(reason) }, 'Unhandled rejection prevented worker crash');
});

process.on('uncaughtException', (err) => {
  logger.error({ err }, 'Uncaught exception caught on always-on worker');
});

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());

boot().catch((err) => {
  logger.error({ err }, 'Ultimate Bot WhatsApp worker failed to start');
  process.exit(1);
});
