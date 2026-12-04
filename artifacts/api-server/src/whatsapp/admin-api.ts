import crypto from 'node:crypto';
import http from 'node:http';
import QRCode from 'qrcode';
import type { Pool } from 'pg';
import { encryptWorkerSecret } from './neon-auth-state.js';
import {
  adminPinConfigured,
  claimInitialAdminPin,
  clearAdminSession,
  hasAdminSession,
  isAdminMutationRequest,
  issueAdminSession,
  needsInitialPinSetup,
  verifyAdminPin,
} from './admin-auth.js';
import { securityHeaders } from './admin-page.js';
import type { WhatsAppSessionManager } from './session-manager.js';

const MAX_BODY_BYTES = 32 * 1024;
const providerTypes = new Set(['openrouter', 'openai', 'groq', 'deepseek', 'gemini', 'together', 'custom']);
const providerFields =
  'id::text AS id, name, provider_type, base_url, default_model, priority, enabled, (encrypted_api_key <> \'\') AS has_api_key';

type JsonObject = Record<string, unknown>;
type AdminConnection = {
  user_id: string;
  session_id: string;
  status: string;
  connection_method: string | null;
  phone_number: string | null;
  pairing_code: string | null;
  pairing_code_expires_at: Date | null;
  qr_code: string | null;
  qr_expires_at: Date | null;
  encrypted_creds: string | null;
  last_error: string | null;
  last_connected_at: Date | null;
  last_activity_at: Date | null;
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    ...securityHeaders,
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: http.IncomingMessage): Promise<JsonObject | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let exceededLimit = false;

    req.on('data', (chunk: Buffer | string) => {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += data.length;
      if (size > MAX_BODY_BYTES) {
        exceededLimit = true;
        chunks.length = 0;
        req.resume();
        reject(new RangeError('Request body is too large.'));
        return;
      }
      if (!exceededLimit) chunks.push(data);
    });
    req.on('end', () => {
      if (exceededLimit) return;
      try {
        const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : null);
      } catch {
        resolve(null);
      }
    });
    req.on('error', reject);
  });
}

async function getBody(req: http.IncomingMessage, res: http.ServerResponse): Promise<JsonObject | null> {
  if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
    sendJson(res, 415, { error: 'Send this request as JSON.' });
    return null;
  }
  try {
    const body = await readJsonBody(req);
    if (!body) sendJson(res, 400, { error: 'The request body must be a JSON object.' });
    return body;
  } catch {
    sendJson(res, 413, { error: 'The request body is too large.' });
    return null;
  }
}

function phoneDetails(raw: unknown): { digits: string; candidates: string[] } | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 15) return null;

  const international = digits.startsWith('0') ? `254${digits.slice(1)}` : digits;
  const candidates = new Set([digits, international]);
  if (international.startsWith('254') && international.length === 12) {
    candidates.add(`0${international.slice(3)}`);
  }
  return { digits: international, candidates: [...candidates] };
}

async function findAdminUserId(pool: Pool, phoneCandidates: string[]): Promise<string | null | 'ambiguous'> {
  const result = await pool.query<{ id: string }>(
    `SELECT id::text AS id
     FROM users
     WHERE role = 'admin'
       AND status = 'active'
       AND regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = ANY($1::text[])
     ORDER BY created_at ASC
     LIMIT 2`,
    [phoneCandidates]
  );
  if (result.rows.length !== 1) return result.rows.length > 1 ? 'ambiguous' : null;
  return result.rows[0].id;
}

async function getConnection(pool: Pool, userId: string): Promise<AdminConnection | null> {
  const result = await pool.query<AdminConnection>(
    `SELECT user_id::text AS user_id, session_id, status, connection_method, phone_number,
            pairing_code, pairing_code_expires_at, qr_code, qr_expires_at, encrypted_creds,
            last_error, last_connected_at, last_activity_at
     FROM bot_connections
     WHERE user_id = $1
     LIMIT 1`,
    [userId]
  );
  return result.rows[0] ?? null;
}

async function getOrCreateConnection(
  pool: Pool,
  userId: string,
  phoneNumber: string
): Promise<AdminConnection> {
  const existing = await getConnection(pool, userId);
  if (existing) return existing;

  const sessionId = `wa_${crypto.randomBytes(6).toString('hex')}_${Date.now().toString(36)}`;
  const inserted = await pool.query<{ session_id: string }>(
    `INSERT INTO bot_connections (user_id, session_id, phone_number, connection_method, status)
     VALUES ($1, $2, $3, 'pairing_code', 'disconnected')
     ON CONFLICT (user_id) DO NOTHING
     RETURNING session_id`,
    [userId, sessionId, phoneNumber]
  );
  const connection = await getConnection(pool, userId);
  if (!connection || (!inserted.rows[0] && !connection.session_id)) {
    throw new Error('Unable to load the WhatsApp connection.');
  }
  return connection;
}

function safeProvider(row: {
  id: string;
  name: string;
  provider_type: string;
  base_url: string;
  default_model: string;
  priority: number;
  enabled: boolean;
  has_api_key: boolean;
}) {
  return {
    id: row.id,
    name: row.name,
    providerType: row.provider_type,
    baseUrl: row.base_url,
    defaultModel: row.default_model,
    priority: row.priority,
    enabled: row.enabled,
    hasApiKey: row.has_api_key,
  };
}

async function listProviders(pool: Pool, res: http.ServerResponse): Promise<void> {
  const result = await pool.query<{
    id: string;
    name: string;
    provider_type: string;
    base_url: string;
    default_model: string;
    priority: number;
    enabled: boolean;
    has_api_key: boolean;
  }>(`SELECT ${providerFields} FROM ai_providers ORDER BY priority ASC, name ASC`);
  sendJson(res, 200, { providers: result.rows.map(safeProvider) });
}

async function saveProvider(pool: Pool, body: JsonObject, res: http.ServerResponse): Promise<void> {
  const idValue = body.id;
  const id = typeof idValue === 'string' && idValue.trim() ? idValue.trim() : null;
  if (id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    sendJson(res, 400, { error: 'Select a valid existing provider.' });
    return;
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const providerType = typeof body.providerType === 'string' ? body.providerType.trim() : '';
  const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
  const defaultModel = typeof body.defaultModel === 'string' ? body.defaultModel.trim() : '';
  const priority = Number(body.priority);
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;
  const apiKeyRaw = body.apiKey;

  if (name.length < 2 || name.length > 60) {
    sendJson(res, 400, { error: 'Provider name must be between 2 and 60 characters.' });
    return;
  }
  if (!providerTypes.has(providerType)) {
    sendJson(res, 400, { error: 'Choose a supported provider type.' });
    return;
  }
  if (defaultModel.length < 2 || defaultModel.length > 120 || /\s/.test(defaultModel)) {
    sendJson(res, 400, { error: 'Enter a model ID without spaces.' });
    return;
  }
  if (!Number.isInteger(priority) || priority < 1 || priority > 100) {
    sendJson(res, 400, { error: 'Priority must be a whole number from 1 to 100.' });
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    sendJson(res, 400, { error: 'Enter a valid provider URL.' });
    return;
  }
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
    sendJson(res, 400, { error: 'Provider URLs must use HTTPS and cannot contain credentials or query strings.' });
    return;
  }

  if (apiKeyRaw !== undefined && typeof apiKeyRaw !== 'string') {
    sendJson(res, 400, { error: 'Provider key must be text.' });
    return;
  }
  const apiKey = typeof apiKeyRaw === 'string' ? apiKeyRaw.replace(/^Bearer\s+/i, '').trim() : '';
  if (apiKey && (apiKey.length < 8 || apiKey.length > 400)) {
    sendJson(res, 400, { error: 'Provider key must be between 8 and 400 characters.' });
    return;
  }
  if (!id && !apiKey) {
    sendJson(res, 400, { error: 'Enter an API key for a new provider.' });
    return;
  }

  if (id) {
    const existing = await pool.query<{ id: string }>('SELECT id::text AS id FROM ai_providers WHERE id = $1 LIMIT 1', [id]);
    if (!existing.rows.length) {
      sendJson(res, 404, { error: 'That provider no longer exists. Refresh the page and try again.' });
      return;
    }
  }

  const duplicate = await pool.query<{ id: string }>(
    `SELECT id::text AS id
     FROM ai_providers
     WHERE LOWER(name) = LOWER($1)
       AND id IS DISTINCT FROM $2::uuid
     LIMIT 1`,
    [name, id]
  );
  if (duplicate.rows.length) {
    sendJson(res, 409, {
      error: 'An AI worker with that name is already saved. Use a distinct name (for example "OpenRouter 2") or select the existing entry to edit it.',
    });
    return;
  }

  const encryptedApiKey = apiKey ? encryptWorkerSecret(apiKey) : null;
  let result;
  try {
    result = id
      ? await pool.query<{
          id: string;
          name: string;
          provider_type: string;
          base_url: string;
          default_model: string;
          priority: number;
          enabled: boolean;
          has_api_key: boolean;
        }>(
          `UPDATE ai_providers
           SET name = $1,
               provider_type = $2,
               base_url = $3,
               encrypted_api_key = COALESCE($4, encrypted_api_key),
               default_model = $5,
               priority = $6,
               enabled = $7,
               last_status = 'configured',
               updated_at = NOW()
           WHERE id = $8
           RETURNING ${providerFields}`,
          [name, providerType, baseUrl, encryptedApiKey, defaultModel, priority, enabled, id]
        )
      : await pool.query<{
          id: string;
          name: string;
          provider_type: string;
          base_url: string;
          default_model: string;
          priority: number;
          enabled: boolean;
          has_api_key: boolean;
        }>(
          `INSERT INTO ai_providers (name, provider_type, base_url, encrypted_api_key, default_model, priority, enabled, last_status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'configured')
           RETURNING ${providerFields}`,
          [name, providerType, baseUrl, encryptedApiKey, defaultModel, priority, enabled]
        );
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      sendJson(res, 409, {
        error: 'This AI worker could not be added because the shared database enforces uniqueness on one of its fields. Try a distinct name or update the existing entry.',
      });
      return;
    }
    throw err;
  }

  const provider = result.rows[0];
  if (!provider) {
    sendJson(res, 500, { error: 'Provider settings could not be saved.' });
    return;
  }
  sendJson(res, 200, { ok: true, provider: safeProvider(provider) });
}

async function getWhatsAppStatus(
  pool: Pool,
  manager: WhatsAppSessionManager,
  body: JsonObject,
  res: http.ServerResponse
): Promise<void> {
  const phone = phoneDetails(body.phoneNumber);
  if (!phone) {
    sendJson(res, 400, { error: 'Enter the admin WhatsApp number registered in the main app.' });
    return;
  }

  const userId = await findAdminUserId(pool, phone.candidates);
  if (userId === 'ambiguous') {
    sendJson(res, 409, { error: 'More than one admin account matches that number. Resolve it in the main app first.' });
    return;
  }
  if (!userId) {
    sendJson(res, 404, { error: 'No active admin account in the main app matches that number.' });
    return;
  }

  const connection = await getConnection(pool, userId);
  if (!connection) {
    sendJson(res, 200, {
      exists: false,
      status: 'disconnected',
      activeSessions: manager.activeSocketCount(),
    });
    return;
  }

  const now = Date.now();
  const qrIsLive = Boolean(connection.qr_code && connection.qr_expires_at && connection.qr_expires_at.getTime() > now);
  const pairingCodeIsLive = Boolean(
    connection.pairing_code &&
      connection.pairing_code_expires_at &&
      connection.pairing_code_expires_at.getTime() > now
  );
  const qrDataUrl = qrIsLive && connection.qr_code
    ? await QRCode.toDataURL(connection.qr_code, { width: 280, margin: 2 })
    : null;

  sendJson(res, 200, {
    exists: true,
    status: connection.status,
    method: connection.connection_method,
    phoneNumber: connection.phone_number,
    pairingCode: pairingCodeIsLive ? connection.pairing_code : null,
    pairingCodeExpiresAt: pairingCodeIsLive ? connection.pairing_code_expires_at : null,
    qrDataUrl,
    qrExpiresAt: qrIsLive ? connection.qr_expires_at : null,
    hasSavedSession: Boolean(connection.encrypted_creds),
    needsAttention: Boolean(connection.last_error),
    lastConnectedAt: connection.last_connected_at,
    lastActivityAt: connection.last_activity_at,
    activeSessions: manager.activeSocketCount(),
  });
}

async function connectWhatsApp(
  pool: Pool,
  manager: WhatsAppSessionManager,
  body: JsonObject,
  res: http.ServerResponse
): Promise<void> {
  const phone = phoneDetails(body.phoneNumber);
  if (!phone) {
    sendJson(res, 400, { error: 'Enter a valid WhatsApp number.' });
    return;
  }
  const method = body.method === 'qr' ? 'qr' : body.method === 'pairing_code' ? 'pairing_code' : null;
  if (!method) {
    sendJson(res, 400, { error: 'Choose QR or pairing-code linking.' });
    return;
  }

  const userId = await findAdminUserId(pool, phone.candidates);
  if (userId === 'ambiguous') {
    sendJson(res, 409, { error: 'More than one admin account matches that number. Resolve it in the main app first.' });
    return;
  }
  if (!userId) {
    sendJson(res, 404, { error: 'No active admin account in the main app matches that number.' });
    return;
  }

  const existing = await getConnection(pool, userId);
  if (existing?.encrypted_creds) {
    sendJson(res, 409, { error: 'A saved WhatsApp session exists. Use reconnect, or disconnect it before linking a new device.' });
    return;
  }
  const connection = await getOrCreateConnection(pool, userId, phone.digits);

  try {
    const result = await manager.startSession({
      userId,
      sessionId: connection.session_id,
      method,
      phoneNumber: phone.digits,
      freshAuth: true,
      waitForCodeMs: 8_000,
    });
    const qrDataUrl = result.qr ? await QRCode.toDataURL(result.qr, { width: 280, margin: 2 }) : null;
    sendJson(res, 200, {
      ok: true,
      status: method === 'qr' ? 'waiting_qr' : 'waiting_pairing_code',
      method,
      pairingCode: result.pairingCode ?? null,
      qrDataUrl,
    });
  } catch {
    sendJson(res, 502, { error: 'WhatsApp linking could not start. Check the worker health and try again.' });
  }
}

async function reconnectWhatsApp(
  pool: Pool,
  manager: WhatsAppSessionManager,
  body: JsonObject,
  res: http.ServerResponse
): Promise<void> {
  const phone = phoneDetails(body.phoneNumber);
  if (!phone) {
    sendJson(res, 400, { error: 'Enter the admin WhatsApp number registered in the main app.' });
    return;
  }
  const userId = await findAdminUserId(pool, phone.candidates);
  if (userId === 'ambiguous') {
    sendJson(res, 409, { error: 'More than one admin account matches that number. Resolve it in the main app first.' });
    return;
  }
  if (!userId) {
    sendJson(res, 404, { error: 'No active admin account in the main app matches that number.' });
    return;
  }
  const connection = await getConnection(pool, userId);
  if (!connection) {
    sendJson(res, 404, { error: 'No saved WhatsApp session exists yet. Start a new pairing first.' });
    return;
  }
  if (!connection.encrypted_creds) {
    sendJson(res, 409, { error: 'No saved session credentials exist. Start a new pairing instead.' });
    return;
  }

  try {
    await manager.startSession({
      userId,
      sessionId: connection.session_id,
      method: connection.connection_method === 'qr' ? 'qr' : 'pairing_code',
      phoneNumber: connection.phone_number ?? phone.digits,
      freshAuth: false,
      waitForCodeMs: 0,
    });
    sendJson(res, 200, { ok: true, status: 'reconnecting' });
  } catch {
    sendJson(res, 502, { error: 'WhatsApp reconnect could not start. Check the worker health and try again.' });
  }
}

async function disconnectWhatsApp(
  pool: Pool,
  manager: WhatsAppSessionManager,
  body: JsonObject,
  res: http.ServerResponse
): Promise<void> {
  const phone = phoneDetails(body.phoneNumber);
  if (!phone) {
    sendJson(res, 400, { error: 'Enter the admin WhatsApp number registered in the main app.' });
    return;
  }
  const userId = await findAdminUserId(pool, phone.candidates);
  if (userId === 'ambiguous') {
    sendJson(res, 409, { error: 'More than one admin account matches that number. Resolve it in the main app first.' });
    return;
  }
  if (!userId) {
    sendJson(res, 404, { error: 'No active admin account in the main app matches that number.' });
    return;
  }
  const connection = await getConnection(pool, userId);
  if (!connection) {
    sendJson(res, 404, { error: 'No WhatsApp session exists for that admin account.' });
    return;
  }

  try {
    await manager.disconnectSession(connection.session_id, userId);
    sendJson(res, 200, { ok: true, status: 'disconnected' });
  } catch {
    sendJson(res, 502, { error: 'WhatsApp could not be disconnected. Check the worker health and try again.' });
  }
}

export async function handleAdminApiRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pool: Pool,
  manager: WhatsAppSessionManager
): Promise<boolean> {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;
  if (!pathname.startsWith('/admin/api/')) return false;

  if (req.method === 'GET' && pathname === '/admin/api/session') {
    sendJson(res, 200, {
      authenticated: hasAdminSession(req),
      pinConfigured: adminPinConfigured(),
      needsSetup: needsInitialPinSetup(),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/admin/api/setup-pin') {
    if (!isAdminMutationRequest(req)) {
      sendJson(res, 403, { error: 'This request was blocked. Reload the page and try again.' });
      return true;
    }
    const body = await getBody(req, res);
    if (!body) return true;
    const claimed = claimInitialAdminPin(body.pin);
    if (claimed === 'already_configured') {
      sendJson(res, 409, { error: 'An admin PIN is already configured. Sign in using the PIN form.' });
      return true;
    }
    if (claimed === 'invalid_format') {
      sendJson(res, 400, { error: 'Enter an admin PIN between 8 and 256 characters.' });
      return true;
    }
    issueAdminSession(req, res);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method === 'POST' && pathname === '/admin/api/login') {
    if (!isAdminMutationRequest(req)) {
      sendJson(res, 403, { error: 'This request was blocked. Reload the page and try again.' });
      return true;
    }
    const body = await getBody(req, res);
    if (!body) return true;
    const result = verifyAdminPin(body.pin, req);
    if (result === 'unconfigured') {
      sendJson(res, 503, { error: 'Set WORKER_ADMIN_PIN in Environment Secrets or create an initial PIN first.' });
      return true;
    }
    if (result === 'locked') {
      sendJson(res, 429, { error: 'Too many incorrect attempts. Wait 15 minutes before trying again.' });
      return true;
    }
    if (result !== 'ok') {
      sendJson(res, 401, { error: 'The admin PIN is incorrect.' });
      return true;
    }
    issueAdminSession(req, res);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method === 'POST' && pathname === '/admin/api/logout') {
    if (!isAdminMutationRequest(req)) {
      sendJson(res, 403, { error: 'This request was blocked. Reload the page and try again.' });
      return true;
    }
    clearAdminSession(req, res);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (!hasAdminSession(req)) {
    sendJson(res, 401, { error: 'Admin access is required.' });
    return true;
  }

  try {
    if (req.method === 'GET' && pathname === '/admin/api/providers') {
      await listProviders(pool, res);
      return true;
    }

    const postRoutes = new Set([
      '/admin/api/providers/save',
      '/admin/api/whatsapp/status',
      '/admin/api/whatsapp/connect',
      '/admin/api/whatsapp/reconnect',
      '/admin/api/whatsapp/disconnect',
    ]);
    if (req.method === 'POST' && postRoutes.has(pathname)) {
      if (!isAdminMutationRequest(req)) {
        sendJson(res, 403, { error: 'This request was blocked. Reload the page and try again.' });
        return true;
      }
      const body = await getBody(req, res);
      if (!body) return true;

      if (pathname === '/admin/api/providers/save') {
        await saveProvider(pool, body, res);
      } else if (pathname === '/admin/api/whatsapp/status') {
        await getWhatsAppStatus(pool, manager, body, res);
      } else if (pathname === '/admin/api/whatsapp/connect') {
        await connectWhatsApp(pool, manager, body, res);
      } else if (pathname === '/admin/api/whatsapp/reconnect') {
        await reconnectWhatsApp(pool, manager, body, res);
      } else {
        await disconnectWhatsApp(pool, manager, body, res);
      }
      return true;
    }

    sendJson(res, 404, { error: 'Admin endpoint not found.' });
    return true;
  } catch (err) {
    // Database/provider errors can contain submitted values; keep them out of logs and responses.
    void err;
    sendJson(res, 500, { error: 'The admin request could not be completed.' });
    return true;
  }
}
