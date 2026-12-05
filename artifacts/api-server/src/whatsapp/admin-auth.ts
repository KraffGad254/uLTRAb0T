import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { cleanEnv, getOptionalWorkerMasterSecret } from './neon-auth-state.js';

const COOKIE_NAME = 'ultimate_bot_admin';
const SESSION_SECONDS = 8 * 60 * 60;
const PIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_PIN_FAILURES = 8;
const activeSessions = new Map<string, number>();
const pinAttempts = new Map<string, { failures: number; windowStartedAt: number; blockedUntil: number }>();

function firstHeader(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw?.split(',')[0]?.trim() ?? '';
}

function clientKey(req: IncomingMessage): string {
  const rawForwardedFor = Array.isArray(req.headers['x-forwarded-for'])
    ? req.headers['x-forwarded-for'][0]
    : req.headers['x-forwarded-for'];
  const forwardedClient = rawForwardedFor?.split(',').at(-1)?.trim();
  return forwardedClient || req.socket.remoteAddress || 'unknown';
}

const sessionFallbackSecret = crypto.randomBytes(32).toString('hex');
let claimedPinRecord: { salt: string; hash: Buffer } | null = null;

function sessionSigningSecret(): string {
  return cleanEnv('APP_SECRET') || getOptionalWorkerMasterSecret() || sessionFallbackSecret;
}

function signSession(issuedAt: string, nonce: string): string {
  return crypto
    .createHmac('sha256', sessionSigningSecret())
    .update(`ultimate-bot-admin-v1:${issuedAt}.${nonce}`)
    .digest('hex');
}

function cookieValue(req: IncomingMessage): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === COOKIE_NAME) return value.join('=') || null;
  }
  return null;
}

function sessionNonce(req: IncomingMessage): string | null {
  const value = cookieValue(req);
  if (!value) return null;
  const [issuedAt, nonce, signature, ...extra] = value.split('.');
  if (
    extra.length ||
    !/^\d{13}$/.test(issuedAt ?? '') ||
    !/^[A-Za-z0-9_-]{20,32}$/.test(nonce ?? '') ||
    !/^[a-f0-9]{64}$/.test(signature ?? '')
  ) {
    return null;
  }

  const expiresAt = Number(issuedAt) + SESSION_SECONDS * 1000;
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    activeSessions.delete(nonce);
    return null;
  }

  const knownExpiry = activeSessions.get(nonce);
  if (knownExpiry !== expiresAt) return null;

  const expected = Buffer.from(signSession(issuedAt, nonce), 'hex');
  const actual = Buffer.from(signature, 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;
  return nonce;
}

export function adminPinConfigured(): boolean {
  return cleanEnv('WORKER_ADMIN_PIN').length >= 8 || claimedPinRecord !== null;
}

export function needsInitialPinSetup(): boolean {
  return cleanEnv('WORKER_ADMIN_PIN').length < 8 && claimedPinRecord === null;
}

export function claimInitialAdminPin(pin: unknown): 'ok' | 'already_configured' | 'invalid_format' {
  if (!needsInitialPinSetup()) return 'already_configured';
  if (typeof pin !== 'string') return 'invalid_format';
  const trimmed = pin.trim();
  if (trimmed.length < 8 || trimmed.length > 256) return 'invalid_format';
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(trimmed, salt, 64);
  claimedPinRecord = { salt, hash };
  return 'ok';
}

export function verifyAdminPin(pin: unknown, req: IncomingMessage): 'ok' | 'invalid' | 'locked' | 'unconfigured' {
  const expectedPin = cleanEnv('WORKER_ADMIN_PIN');
  if (expectedPin.length < 8 && !claimedPinRecord) return 'unconfigured';

  const key = clientKey(req);
  const now = Date.now();
  const attempt = pinAttempts.get(key);
  if (attempt?.blockedUntil && attempt.blockedUntil > now) return 'locked';

  if (!attempt || now - attempt.windowStartedAt >= PIN_WINDOW_MS || attempt.blockedUntil <= now) {
    pinAttempts.set(key, { failures: 0, windowStartedAt: now, blockedUntil: 0 });
  }

  const candidate = typeof pin === 'string' ? pin.slice(0, 512) : '';
  let matched = false;
  if (expectedPin.length >= 8) {
    const candidateHash = crypto.createHash('sha256').update(candidate).digest();
    const expectedHash = crypto.createHash('sha256').update(expectedPin).digest();
    matched = crypto.timingSafeEqual(candidateHash, expectedHash);
  } else if (claimedPinRecord) {
    const candidateDerived = crypto.scryptSync(candidate.trim(), claimedPinRecord.salt, 64);
    matched =
      candidateDerived.length === claimedPinRecord.hash.length &&
      crypto.timingSafeEqual(candidateDerived, claimedPinRecord.hash);
  }

  if (matched) {
    pinAttempts.delete(key);
    return 'ok';
  }

  const current = pinAttempts.get(key) ?? { failures: 0, windowStartedAt: now, blockedUntil: 0 };
  current.failures += 1;
  if (current.failures >= MAX_PIN_FAILURES) {
    current.blockedUntil = now + PIN_WINDOW_MS;
  }
  pinAttempts.set(key, current);

  if (pinAttempts.size > 5000) {
    for (const [attemptKey, value] of pinAttempts) {
      if (now - value.windowStartedAt >= PIN_WINDOW_MS && value.blockedUntil <= now) {
        pinAttempts.delete(attemptKey);
      }
    }
  }
  return current.blockedUntil > now ? 'locked' : 'invalid';
}

function isHttpsRequest(req: IncomingMessage): boolean {
  const forwardedProto = firstHeader(req.headers['x-forwarded-proto']).toLowerCase();
  if (forwardedProto) return forwardedProto === 'https';
  const origin = firstHeader(req.headers.origin).toLowerCase();
  if (origin.startsWith('https://')) return true;
  const host = firstHeader(req.headers.host).toLowerCase();
  if (host.startsWith('localhost') || host.startsWith('127.0.0.1')) return false;
  return process.env.NODE_ENV === 'production';
}

function sessionCookieFlags(req: IncomingMessage): string {
  return isHttpsRequest(req) ? 'HttpOnly; SameSite=None; Secure; Partitioned' : 'HttpOnly; SameSite=Lax';
}

export function issueAdminSession(req: IncomingMessage, res: ServerResponse): void {
  const issuedAt = String(Date.now());
  const nonce = crypto.randomBytes(18).toString('base64url');
  const signature = signSession(issuedAt, nonce);
  const expiresAt = Number(issuedAt) + SESSION_SECONDS * 1000;
  activeSessions.set(nonce, expiresAt);

  for (const [key, value] of activeSessions) {
    if (value <= Date.now()) activeSessions.delete(key);
  }
  if (activeSessions.size > 500) {
    const oldest = activeSessions.keys().next().value;
    if (oldest) activeSessions.delete(oldest);
  }

  const cookie = `${COOKIE_NAME}=${issuedAt}.${nonce}.${signature}; Path=/; Max-Age=${SESSION_SECONDS}; ${sessionCookieFlags(req)}`;
  res.setHeader('Set-Cookie', cookie);
}

export function hasAdminSession(req: IncomingMessage): boolean {
  return sessionNonce(req) !== null;
}

export function clearAdminSession(req: IncomingMessage, res: ServerResponse): void {
  const nonce = sessionNonce(req);
  if (nonce) activeSessions.delete(nonce);
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; Max-Age=0; ${sessionCookieFlags(req)}`);
}

export function isAdminMutationRequest(req: IncomingMessage): boolean {
  const contentType = (req.headers['content-type'] ?? '').toLowerCase();
  const origin = req.headers.origin;
  const forwardedHost = firstHeader(req.headers['x-forwarded-host']);
  const requestHost = forwardedHost || firstHeader(req.headers.host);
  if (!origin || !requestHost || req.headers['x-admin-request'] !== '1') return false;

  try {
    const parsedOrigin = new URL(origin);
    const secureOriginRequired = isHttpsRequest(req);
    return (
      parsedOrigin.host.toLowerCase() === requestHost.toLowerCase() &&
      (!secureOriginRequired || parsedOrigin.protocol === 'https:') &&
      contentType.startsWith('application/json')
    );
  } catch {
    return false;
  }
}
