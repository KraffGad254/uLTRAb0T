import crypto from 'node:crypto';
import http from 'node:http';
import pg from 'pg';
import { logger } from '../lib/logger.js';
import {
  cleanEnv,
  getWorkerDatabaseUrl,
  getWorkerSigningSecret,
  loadOrGenerateWorkerSecrets,
} from './neon-auth-state.js';
import { syncEnvAiProviders } from './ai-router.js';
import { normalizeWhatsAppPhone, WhatsAppSessionManager } from './session-manager.js';
import { startJobPoller } from './worker-jobs.js';
import { recordWorkerActivity } from './worker-activity.js';
import { hasAdminSession } from './admin-auth.js';
import { handleAdminApiRequest } from './admin-api.js';
import { adminPage, appIconSvg, loginPage, pwaManifest, securityHeaders, serviceWorkerScript } from './admin-page.js';
import { getPwaIcons } from './pwa-icons.js';
import { WORKER_CAPABILITIES, WORKER_VERSION } from './worker-meta.js';

const { Pool } = pg;
const dbUrl = getWorkerDatabaseUrl();
let neonConnected = false;

const unconfiguredPool = {
  query: async () => {
    throw new Error('DATABASE_URL / NEON_DATABASE_URL is required and must point to the shared Neon database.');
  },
  connect: async () => {
    throw new Error('DATABASE_URL / NEON_DATABASE_URL is required and must point to the shared Neon database.');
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
      max: Number(cleanEnv('PG_POOL_MAX')) || 35,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      ...(isLocalDatabase ? {} : { ssl: { rejectUnauthorized: false } }),
    });
    realPool.on('error', (err) => {
      logger.error({ err }, 'Unexpected Neon PostgreSQL pool error');
    });
    pool = realPool;
  } catch (err) {
    logger.error({ err }, 'Invalid database URL — starting HTTP console in offline state');
  }
} else {
  logger.warn('DATABASE_URL / NEON_DATABASE_URL is not set — waiting for shared Neon database configuration');
}

const manager = new WhatsAppSessionManager(pool);
const MAX_INTERNAL_BODY_BYTES = 64 * 1024;
const MAX_MEDIA_INTERNAL_BODY_BYTES = 24 * 1024 * 1024;
const seenSignatures = new Map<string, number>();

let heartbeatTimer: NodeJS.Timeout | null = null;
let selfPingTimer: NodeJS.Timeout | null = null;
let jobPoller: { stop: () => void } | null = null;
let lastExternalKeepAliveTriggerAt = 0;

function resolvePublicWorkerUrl(): string | null {
  const explicit = cleanEnv('WORKER_PUBLIC_URL');
  const railwayDomain = cleanEnv('RAILWAY_PUBLIC_DOMAIN');
  const railwayStatic = cleanEnv('RAILWAY_STATIC_URL');
  const renderUrl = cleanEnv('RENDER_EXTERNAL_URL');
  const flyApp = cleanEnv('FLY_APP_NAME');
  const koyebDomain = cleanEnv('KOYEB_PUBLIC_DOMAIN');

  const candidate =
    explicit ||
    (railwayDomain ? `https://${railwayDomain.replace(/^https?:\/\//i, '')}` : '') ||
    (railwayStatic ? (railwayStatic.startsWith('http') ? railwayStatic : `https://${railwayStatic}`) : '') ||
    renderUrl ||
    (flyApp ? `https://${flyApp}.fly.dev` : '') ||
    (koyebDomain ? `https://${koyebDomain.replace(/^https?:\/\//i, '')}` : '');

  if (!candidate) return null;
  try {
    const parsed = new URL(candidate.startsWith('http') ? candidate : `https://${candidate}`);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function parseSettingObj(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

async function writeHeartbeat(publicUrl: string | null): Promise<void> {
  const keepAlive = manager.getKeepAliveStatus();
  await pool
    .query(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('worker_heartbeat', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [
        JSON.stringify({
          lastSeenAt: new Date().toISOString(),
          activeSessions: manager.activeSocketCount(),
          connectedSessions: manager.openSocketCount(),
          keepAliveIntervalMs: keepAlive.intervalMs,
          lastKeepAliveAt: keepAlive.lastSweep?.checkedAt ?? null,
          lastKeepAliveAlive: keepAlive.lastSweep?.alive ?? null,
          publicUrl: publicUrl || null,
        }),
      ]
    )
    .catch((err) => {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'Failed to update worker_heartbeat');
    });
}

async function syncWorkerRegistrationAndHeartbeat(): Promise<void> {
  const publicUrl = resolvePublicWorkerUrl();
  let registeredUrl = publicUrl;

  if (publicUrl) {
    const cfgRes = await pool
      .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'worker_config' LIMIT 1`)
      .catch(() => ({ rows: [] as Array<{ value: unknown }> }));
    const existing = parseSettingObj(cfgRes.rows[0]?.value);
    const existingUrl = typeof existing?.url === 'string' ? existing.url.trim() : '';

    if (!existingUrl || existing?.autoRegistered === true) {
      await pool
        .query(
          `INSERT INTO system_settings (key, value, updated_at)
           VALUES ('worker_config', $1::jsonb, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [JSON.stringify({ url: publicUrl, autoRegistered: true })]
        )
        .catch(() => {});
    } else {
      registeredUrl = existingUrl;
    }
  }

  await writeHeartbeat(publicUrl);

  if (!heartbeatTimer) {
    heartbeatTimer = setInterval(() => {
      void writeHeartbeat(publicUrl);
    }, 15_000);
    heartbeatTimer.unref();
  }

  if (registeredUrl && !selfPingTimer) {
    const pingUrl = `${registeredUrl.replace(/\/+$/, '')}/health`;
    selfPingTimer = setInterval(() => {
      void fetch(pingUrl, {
        headers: { 'X-Worker-Self-Ping': '1' },
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {});
    }, 240_000);
    selfPingTimer.unref();
  }
}

function sendJson(res: http.ServerResponse, status: number, value: unknown) {
  res.writeHead(status, {
    ...securityHeaders,
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(JSON.stringify(value));
}

async function readRawBody(req: http.IncomingMessage, maxBytes = MAX_INTERNAL_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let exceededLimit = false;

    req.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > maxBytes) {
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
  try {
  let parsedReqUrl: URL;
  try {
    parsedReqUrl = new URL(req.url || '/', 'http://localhost');
  } catch {
    sendJson(res, 400, { error: 'Invalid request URL' });
    return;
  }
  const pathname = parsedReqUrl.pathname;

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/manifest.webmanifest') {
    res.writeHead(200, {
      ...securityHeaders,
      'Cache-Control': 'public, max-age=3600',
      'Content-Type': 'application/manifest+json; charset=utf-8',
    });
    res.end(req.method === 'HEAD' ? undefined : pwaManifest);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/icon.svg' || pathname === '/favicon.ico')) {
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

  if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/healthz' || pathname === '/readyz')) {
    if (req.method === 'HEAD') {
      res.writeHead(200, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      res.end();
      return;
    }
    sendJson(res, 200, {
      ok: true,
      service: 'ultimate-bot-worker',
      alwaysOnline: true,
      database: neonConnected ? 'connected' : 'connecting',
      uptimeSec: Math.floor(process.uptime()),
    });
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/health') {
    const startedAt = Date.now();
    const uptimeSec = Math.floor(process.uptime());
    const isInternalPoll =
      req.headers['x-admin-console'] === '1' || req.headers['x-worker-self-ping'] === '1';
    const wantsKeepAlive =
      parsedReqUrl.searchParams.get('keepalive') === '1' ||
      parsedReqUrl.searchParams.get('pingBots') === '1';
    let keepAliveTriggered = false;
    if (wantsKeepAlive && Date.now() - lastExternalKeepAliveTriggerAt >= 60_000) {
      lastExternalKeepAliveTriggerAt = Date.now();
      keepAliveTriggered = true;
      void manager.pingAllConnectedBots('vercel');
    }
    try {
      await pool.query('SELECT 1');
      if (!isInternalPoll) {
        recordWorkerActivity({
          category: 'vercel',
          summary: `${req.method} /health${wantsKeepAlive ? '?keepalive=1' : ''} (200)`,
          detail: `${manager.openSocketCount()} connected / ${manager.activeSocketCount()} socket(s)`,
          status: 200,
          ok: true,
          durationMs: Date.now() - startedAt,
        });
      }
      if (req.method === 'HEAD') {
        res.writeHead(200, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end();
        return;
      }
      sendJson(res, 200, {
        ok: true,
        service: 'ultimate-bot-worker',
        version: WORKER_VERSION,
        alwaysOnline: true,
        database: 'connected',
        activeSessions: manager.activeSocketCount(),
        connectedSessions: manager.openSocketCount(),
        uptimeSec,
        keepAliveTriggered,
        keepAlive: manager.getKeepAliveStatus(),
        capabilities: WORKER_CAPABILITIES,
      });
    } catch {
      if (!isInternalPoll) {
        recordWorkerActivity({
          category: 'vercel',
          summary: `${req.method} /health (503)`,
          detail: 'Database unavailable',
          status: 503,
          ok: false,
          durationMs: Date.now() - startedAt,
        });
      }
      if (req.method === 'HEAD') {
        res.writeHead(503, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end();
        return;
      }
      sendJson(res, 503, {
        ok: false,
        service: 'ultimate-bot-worker',
        version: WORKER_VERSION,
        alwaysOnline: true,
        database: 'offline',
        activeSessions: manager.activeSocketCount(),
        connectedSessions: manager.openSocketCount(),
        uptimeSec,
        keepAlive: manager.getKeepAliveStatus(),
        capabilities: WORKER_CAPABILITIES,
      });
    }
    return;
  }

  if (await handleAdminApiRequest(req, res, pool, manager)) return;

  const isConnect = pathname === '/internal/whatsapp/connect';
  const isReconnect = pathname === '/internal/whatsapp/reconnect';
  const isSend = pathname === '/internal/whatsapp/send';
  const isDisconnect = pathname === '/internal/whatsapp/disconnect';
  const isPause = pathname === '/internal/whatsapp/pause';
  const isPing = pathname === '/internal/whatsapp/ping';
  const isAction = pathname === '/internal/whatsapp/action';
  const isReact = pathname === '/internal/whatsapp/react';
  const isEdit = pathname === '/internal/whatsapp/edit';
  const isDelete = pathname === '/internal/whatsapp/delete';
  const isPin = pathname === '/internal/whatsapp/pin';
  const isEphemeral = pathname === '/internal/whatsapp/ephemeral';
  const isRead = pathname === '/internal/whatsapp/read';
  const isPresence = pathname === '/internal/whatsapp/presence';
  const isPoll = pathname === '/internal/whatsapp/poll';
  const isSendMedia = pathname === '/internal/whatsapp/send-media';
  const isSendLocation = pathname === '/internal/whatsapp/send-location';
  const isSendContact = pathname === '/internal/whatsapp/send-contact';
  const isStatus = pathname === '/internal/whatsapp/status';
  const isGroupMeta = pathname === '/internal/whatsapp/group/metadata';

  const isKnownInternal =
    isConnect ||
    isReconnect ||
    isSend ||
    isDisconnect ||
    isPause ||
    isPing ||
    isAction ||
    isReact ||
    isEdit ||
    isDelete ||
    isPin ||
    isEphemeral ||
    isRead ||
    isPresence ||
    isPoll ||
    isSendMedia ||
    isSendLocation ||
    isSendContact ||
    isStatus ||
    isGroupMeta;

  if (req.method !== 'POST' || !isKnownInternal) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }

  if (!(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    sendJson(res, 415, { error: 'Content-Type must be application/json' });
    return;
  }

  const bodyLimit =
    isSendMedia || isStatus || isAction ? MAX_MEDIA_INTERNAL_BODY_BYTES : MAX_INTERNAL_BODY_BYTES;
  let rawBody: string;
  try {
    rawBody = await readRawBody(req, bodyLimit);
  } catch {
    sendJson(res, 413, { error: 'Request body is too large' });
    return;
  }

  const reqStartedAt = Date.now();

  if (
    !verifyHmac(
      rawBody,
      req.headers['x-worker-timestamp'] as string | undefined,
      req.headers['x-worker-signature'] as string | undefined
    )
  ) {
    recordWorkerActivity({
      category: 'vercel',
      summary: `POST ${pathname} (401)`,
      detail: 'Invalid or expired HMAC signature',
      status: 401,
      ok: false,
      durationMs: Date.now() - reqStartedAt,
    });
    sendJson(res, 401, { error: 'Invalid worker signature' });
    return;
  }

  try {
    const body = JSON.parse(rawBody) as Record<string, unknown> & {
      userId?: string;
      sessionId?: string;
      method?: 'pairing_code' | 'qr';
      phoneNumber?: string;
      freshAuth?: boolean;
      to?: string;
      text?: string;
      waMessageId?: string;
      quotedMessageId?: string;
      mentions?: string[];
      forwardFromJid?: string;
      forwardMessageId?: string;
      reason?: string;
    };

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { error: 'Request body must be a JSON object' });
      return;
    }

    const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';

    if (isPing) {
      if (sessionId) {
        if (!userId) {
          sendJson(res, 400, { error: 'userId is required when sessionId is provided' });
          return;
        }
        const owns = await manager.verifyOwnership(userId, sessionId);
        if (!owns) {
          sendJson(res, 403, { error: 'Session ownership mismatch' });
          return;
        }
        const active = await manager.isUserActive(userId);
        if (!active) {
          sendJson(res, 403, { error: 'User account is suspended or inactive' });
          return;
        }
        const outcome = await manager.pingSession(sessionId, 'vercel');
        sendJson(res, 200, outcome);
        return;
      }

      const sweep = await manager.pingAllConnectedBots('vercel');
      sendJson(res, 200, { ok: true, ...sweep });
      return;
    }

    if (isDisconnect || isPause) {
      if (!sessionId) {
        sendJson(res, 400, { error: 'sessionId is required' });
        return;
      }
      if (userId) {
        const owns = await manager.verifyOwnership(userId, sessionId);
        if (!owns) {
          sendJson(res, 403, { error: 'Session ownership mismatch' });
          return;
        }
      }
      if (isPause) {
        const reason = typeof body.reason === 'string' ? body.reason.trim() : undefined;
        await manager.pauseSession(sessionId, userId || undefined, reason);
      } else {
        await manager.disconnectSession(sessionId, userId || undefined);
      }
      sendJson(res, 200, { ok: true });
      recordWorkerActivity({
        category: 'vercel',
        summary: `POST ${pathname} (200)`,
        detail: `Session ${sessionId.slice(0, 14)}`,
        status: 200,
        ok: true,
        durationMs: Date.now() - reqStartedAt,
      });
      return;
    }

    if (!userId || !sessionId) {
      sendJson(res, 400, { error: 'userId and sessionId are required' });
      return;
    }

    const owns = await manager.verifyOwnership(userId, sessionId);
    if (!owns) {
      recordWorkerActivity({
        category: 'vercel',
        summary: `POST ${pathname} (403)`,
        detail: 'Session ownership mismatch',
        status: 403,
        ok: false,
        durationMs: Date.now() - reqStartedAt,
      });
      sendJson(res, 403, { error: 'Session ownership mismatch' });
      return;
    }

    const active = await manager.isUserActive(userId);
    if (!active) {
      recordWorkerActivity({
        category: 'vercel',
        summary: `POST ${pathname} (403)`,
        detail: 'User suspended/inactive',
        status: 403,
        ok: false,
        durationMs: Date.now() - reqStartedAt,
      });
      sendJson(res, 403, { error: 'User account is suspended or inactive' });
      return;
    }

    if (isSend) {
      const to = typeof body.to === 'string' ? body.to.trim() : '';
      const text = typeof body.text === 'string' ? body.text : '';
      const waMessageId =
        typeof body.waMessageId === 'string' && body.waMessageId.trim() ? body.waMessageId.trim() : undefined;
      const quotedMessageId =
        typeof body.quotedMessageId === 'string' && body.quotedMessageId.trim()
          ? body.quotedMessageId.trim()
          : undefined;
      const forwardFromJid =
        typeof body.forwardFromJid === 'string' && body.forwardFromJid.trim()
          ? body.forwardFromJid.trim()
          : undefined;
      const forwardMessageId =
        typeof body.forwardMessageId === 'string' && body.forwardMessageId.trim()
          ? body.forwardMessageId.trim()
          : undefined;
      const mentions = Array.isArray(body.mentions) ? body.mentions.map(String) : undefined;
      if (!to || (!text && !forwardMessageId)) {
        sendJson(res, 400, { error: 'to and text (or forwardMessageId) are required' });
        return;
      }
      const sentResult = await manager.sendTextMessage({
        userId,
        sessionId,
        to,
        text,
        waMessageId,
        quotedMessageId,
        mentions,
        forwardFromJid,
        forwardMessageId,
      });
      sendJson(res, 200, { ok: true, ...sentResult });
      recordWorkerActivity({
        category: 'vercel',
        summary: `POST /internal/whatsapp/send (200)`,
        detail: `Session ${sessionId.slice(0, 14)}`,
        status: 200,
        ok: true,
        durationMs: Date.now() - reqStartedAt,
      });
      return;
    }

    if (isAction) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const action = typeof body.action === 'string' ? body.action.trim() : '';
      const payload =
        body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : {};
      if (!remoteJid || !action) {
        sendJson(res, 400, { error: 'remoteJid and action are required' });
        return;
      }
      const out = await manager.dispatchAction({ userId, sessionId, remoteJid, action, payload });
      sendJson(res, 200, typeof out === 'object' && out ? { ok: true, ...(out as Record<string, unknown>) } : { ok: true });
      recordWorkerActivity({
        category: 'vercel',
        summary: `POST /internal/whatsapp/action (${action})`,
        detail: `Session ${sessionId.slice(0, 14)}`,
        status: 200,
        ok: true,
        durationMs: Date.now() - reqStartedAt,
      });
      return;
    }

    if (isReact) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const targetMessageId = typeof body.targetMessageId === 'string' ? body.targetMessageId.trim() : '';
      const emoji = typeof body.emoji === 'string' ? body.emoji : '';
      if (!remoteJid || !targetMessageId) {
        sendJson(res, 400, { error: 'remoteJid and targetMessageId are required' });
        return;
      }
      const out = await manager.sendReaction({
        userId,
        sessionId,
        remoteJid,
        targetMessageId,
        emoji,
        fromMe: Boolean(body.fromMe),
      });
      sendJson(res, 200, out);
      return;
    }

    if (isEdit) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const targetMessageId = typeof body.targetMessageId === 'string' ? body.targetMessageId.trim() : '';
      const newText = typeof body.newText === 'string' ? body.newText : '';
      if (!remoteJid || !targetMessageId || !newText) {
        sendJson(res, 400, { error: 'remoteJid, targetMessageId, and newText are required' });
        return;
      }
      const out = await manager.editMessage({ userId, sessionId, remoteJid, targetMessageId, newText });
      sendJson(res, 200, out);
      return;
    }

    if (isDelete) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const targetMessageId = typeof body.targetMessageId === 'string' ? body.targetMessageId.trim() : '';
      if (!remoteJid || !targetMessageId) {
        sendJson(res, 400, { error: 'remoteJid and targetMessageId are required' });
        return;
      }
      const out = await manager.deleteMessage({
        userId,
        sessionId,
        remoteJid,
        targetMessageId,
        fromMe: body.fromMe === undefined ? true : Boolean(body.fromMe),
      });
      sendJson(res, 200, out);
      return;
    }

    if (isPin) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const targetMessageId = typeof body.targetMessageId === 'string' ? body.targetMessageId.trim() : '';
      if (!remoteJid || !targetMessageId) {
        sendJson(res, 400, { error: 'remoteJid and targetMessageId are required' });
        return;
      }
      const out = await manager.pinMessage({
        userId,
        sessionId,
        remoteJid,
        targetMessageId,
        pin: body.pin === undefined ? true : Boolean(body.pin),
        durationSec: typeof body.durationSec === 'number' ? body.durationSec : undefined,
        fromMe: Boolean(body.fromMe),
      });
      sendJson(res, 200, out);
      return;
    }

    if (isEphemeral) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const expirationSec = Number(body.expirationSec ?? 0);
      if (!remoteJid || !Number.isFinite(expirationSec)) {
        sendJson(res, 400, { error: 'remoteJid and expirationSec are required' });
        return;
      }
      const out = await manager.setEphemeral({ userId, sessionId, remoteJid, expirationSec });
      sendJson(res, 200, out);
      return;
    }

    if (isRead) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const messageIds = Array.isArray(body.messageIds) ? body.messageIds.map(String) : [];
      if (!remoteJid || messageIds.length === 0) {
        sendJson(res, 400, { error: 'remoteJid and messageIds are required' });
        return;
      }
      const out = await manager.markMessagesRead({ userId, sessionId, remoteJid, messageIds });
      sendJson(res, 200, out);
      return;
    }

    if (isPresence) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const state = typeof body.state === 'string' ? body.state.trim() : '';
      if (!remoteJid || !['composing', 'recording', 'paused', 'available'].includes(state)) {
        sendJson(res, 400, { error: 'remoteJid and valid presence state are required' });
        return;
      }
      const out = await manager.sendPresence({
        userId,
        sessionId,
        remoteJid,
        state: state as 'composing' | 'recording' | 'paused' | 'available',
      });
      sendJson(res, 200, out);
      return;
    }

    if (isPoll) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const values = Array.isArray(body.values) ? body.values.map(String) : [];
      if (!remoteJid || !name || values.length < 2) {
        sendJson(res, 400, { error: 'remoteJid, name, and at least 2 poll values are required' });
        return;
      }
      const out = await manager.sendPoll({
        userId,
        sessionId,
        remoteJid,
        name,
        values,
        selectableCount: typeof body.selectableCount === 'number' ? body.selectableCount : undefined,
      });
      sendJson(res, 200, out);
      return;
    }

    if (isSendMedia) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const mediaType = typeof body.mediaType === 'string' ? body.mediaType.trim() : '';
      const urlOrBase64 = typeof body.urlOrBase64 === 'string' ? body.urlOrBase64.trim() : '';
      if (
        !remoteJid ||
        !urlOrBase64 ||
        !['image', 'video', 'audio', 'document', 'sticker'].includes(mediaType)
      ) {
        sendJson(res, 400, { error: 'remoteJid, valid mediaType, and urlOrBase64 are required' });
        return;
      }
      const out = await manager.sendMedia({
        userId,
        sessionId,
        remoteJid,
        mediaType: mediaType as 'image' | 'video' | 'audio' | 'document' | 'sticker',
        urlOrBase64,
        mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
        fileName: typeof body.fileName === 'string' ? body.fileName : undefined,
        caption: typeof body.caption === 'string' ? body.caption : undefined,
        ptt: Boolean(body.ptt),
      });
      sendJson(res, 200, out);
      return;
    }

    if (isSendLocation) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const latitude = Number(body.latitude);
      const longitude = Number(body.longitude);
      if (!remoteJid || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        sendJson(res, 400, { error: 'remoteJid, latitude, and longitude are required' });
        return;
      }
      const out = await manager.sendLocation({
        userId,
        sessionId,
        remoteJid,
        latitude,
        longitude,
        name: typeof body.name === 'string' ? body.name : undefined,
        address: typeof body.address === 'string' ? body.address : undefined,
      });
      sendJson(res, 200, out);
      return;
    }

    if (isSendContact) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
      const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
      if (!remoteJid || !displayName || !phone) {
        sendJson(res, 400, { error: 'remoteJid, displayName, and phone are required' });
        return;
      }
      const out = await manager.sendContact({ userId, sessionId, remoteJid, displayName, phone });
      sendJson(res, 200, out);
      return;
    }

    if (isStatus) {
      const out = await manager.publishStatus({
        userId,
        sessionId,
        text: typeof body.text === 'string' ? body.text : undefined,
        imageBase64OrUrl: typeof body.imageBase64OrUrl === 'string' ? body.imageBase64OrUrl : undefined,
        caption: typeof body.caption === 'string' ? body.caption : undefined,
        backgroundColor: typeof body.backgroundColor === 'string' ? body.backgroundColor : undefined,
      });
      sendJson(res, 200, out);
      return;
    }

    if (isGroupMeta) {
      const groupJid = typeof body.groupJid === 'string' ? body.groupJid.trim() : '';
      if (!groupJid) {
        sendJson(res, 400, { error: 'groupJid is required' });
        return;
      }
      const out = await manager.getGroupMetadata({ userId, sessionId, groupJid });
      sendJson(res, 200, out);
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

    if (isConnect && method === 'pairing_code' && (!resolvedPhone || !/^\d{6,15}$/.test(resolvedPhone))) {
      sendJson(res, 400, { error: 'A valid phone number is required for pairing code setup' });
      return;
    }

    const result = await manager.startSession({
      userId,
      sessionId,
      method,
      phoneNumber: resolvedPhone ?? undefined,
      freshAuth: isConnect ? Boolean(body.freshAuth ?? true) : false,
      waitForCodeMs: isConnect ? 8_000 : 0,
    });
    sendJson(res, 200, { ok: true, ...result });
    recordWorkerActivity({
      category: 'vercel',
      summary: `POST ${pathname} (200)`,
      detail: `Session ${sessionId.slice(0, 14)} · ${method}`,
      status: 200,
      ok: true,
      durationMs: Date.now() - reqStartedAt,
    });
  } catch (err) {
    const shortMsg = err instanceof Error ? err.message.slice(0, 180) : 'Worker request failed';
    recordWorkerActivity({
      category: 'vercel',
      summary: `POST ${pathname} (500)`,
      detail: shortMsg.slice(0, 120),
      status: 500,
      ok: false,
      durationMs: Date.now() - reqStartedAt,
    });
    if (!res.headersSent) {
      sendJson(res, 500, { error: shortMsg });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
  } catch (err) {
    logger.error({ err }, 'Unhandled HTTP request error');
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Internal server error' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

server.on('clientError', (err, socket) => {
  if ((err as NodeJS.ErrnoException).code === 'ECONNRESET' || !socket.writable) return;
  socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

function resolveListenPort(): number {
  const raw = cleanEnv('PORT') || cleanEnv('WORKER_PORT');
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
    return parsed;
  }
  return 3000;
}

const port = resolveListenPort();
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

      await loadOrGenerateWorkerSecrets(pool);
      await syncEnvAiProviders(pool);
      await syncWorkerRegistrationAndHeartbeat();
      manager.startWatchdog();
      if (!jobPoller) {
        jobPoller = startJobPoller(pool, manager);
      }
      recordWorkerActivity({
        category: 'system',
        summary: 'Worker connected to Neon DB & ready',
        ok: true,
      });
      void manager.restoreActiveSessions();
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

  let triedIpv4Fallback = false;
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (!triedIpv4Fallback && (err.code === 'EAFNOSUPPORT' || err.code === 'EADDRNOTAVAIL')) {
      triedIpv4Fallback = true;
      logger.warn({ port, code: err.code }, 'Dual-stack IPv6 listen unavailable, falling back to 0.0.0.0');
      server.listen(port, '0.0.0.0');
      return;
    }
    logger.error({ err, port }, 'HTTP server failed to bind port');
    process.exit(1);
  });

  // Omit host so Node binds dual-stack '::' (accepting both IPv4 and IPv6 on Railway Metal Edge / Private Networking).
  server.listen(port, () => {
    const addr = server.address();
    logger.info(
      {
        port,
        address: typeof addr === 'object' && addr ? addr.address : undefined,
        family: typeof addr === 'object' && addr ? addr.family : undefined,
      },
      'Ultimate Bot WhatsApp worker is listening'
    );
    void verifyNeonAndRestore();
  });
}

let shuttingDown = false;

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const forceExitTimer = setTimeout(() => process.exit(0), 5_000);
  forceExitTimer.unref();

  if (neonRestoreTimer) {
    clearTimeout(neonRestoreTimer);
    neonRestoreTimer = null;
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (selfPingTimer) {
    clearInterval(selfPingTimer);
    selfPingTimer = null;
  }
  if (jobPoller) {
    jobPoller.stop();
    jobPoller = null;
  }
  const serverClosed = new Promise<void>((resolve) => server.close(() => resolve()));
  if (typeof server.closeIdleConnections === 'function') {
    server.closeIdleConnections();
  }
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
