import makeWASocket, {
  Browsers,
  DEFAULT_CONNECTION_CONFIG,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  proto,
  WASocket,
  WAVersion,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import type { Pool } from 'pg';
import { resolveLogLevel } from '../lib/logger.js';
import { useNeonAuthState } from './neon-auth-state.js';
import { generateClientAiReply } from './ai-router.js';
import { recordWorkerActivity } from './worker-activity.js';

const logger = pino({ level: resolveLogLevel() });
const VERSION_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const WATCHDOG_INTERVAL_MS = 30_000;
const PRESENCE_PING_INTERVAL_MS = 10 * 60 * 1000;
const BOT_KEEPALIVE_INTERVAL_MS = 10 * 60 * 1000;
const PREKEY_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
const RESTORE_CONCURRENCY = 15;
const PING_CONCURRENCY = 25;
const WATCHDOG_PING_BATCH = 35;
const TRANSIENT_BACKOFFS_MS = [3_000, 6_000, 12_000, 24_000, 30_000];

export type KeepAliveSource = 'worker_timer' | 'vercel' | 'job' | 'admin';

export type KeepAliveSweepResult = {
  checkedAt: string;
  source: KeepAliveSource;
  totalDesired: number;
  pinged: number;
  alive: number;
  recovered: number;
  failed: number;
  durationMs: number;
};

function normalizeBareJid(jid: string | undefined | null): string {
  if (!jid) return '';
  return jid.split(':')[0].split('@')[0];
}

export function normalizeWhatsAppPhone(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('0') && digits.length >= 9 && digits.length <= 10) {
    return `254${digits.slice(1)}`;
  }
  return digits;
}

type ExtractedMessage =
  | { kind: 'text'; text: string }
  | { kind: 'unsupported_media'; mediaLabel: string }
  | { kind: 'ignore' };

function extractIncomingMessage(rawMessage: proto.IMessage | null | undefined): ExtractedMessage {
  if (!rawMessage) return { kind: 'ignore' };

  let msg: proto.IMessage | null | undefined = rawMessage;
  for (let i = 0; i < 4 && msg; i++) {
    if (msg.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else if (msg.viewOnceMessage?.message) msg = msg.viewOnceMessage.message;
    else if (msg.viewOnceMessageV2?.message) msg = msg.viewOnceMessageV2.message;
    else if (msg.documentWithCaptionMessage?.message) msg = msg.documentWithCaptionMessage.message;
    else if (msg.editedMessage?.message) msg = msg.editedMessage.message;
    else break;
  }
  if (!msg) return { kind: 'ignore' };

  if (msg.protocolMessage || msg.reactionMessage || msg.senderKeyDistributionMessage) {
    return { kind: 'ignore' };
  }

  const text =
    msg.conversation ||
    msg.extendedTextMessage?.text ||
    msg.imageMessage?.caption ||
    msg.videoMessage?.caption ||
    msg.documentMessage?.caption ||
    msg.buttonsResponseMessage?.selectedDisplayText ||
    msg.listResponseMessage?.title ||
    '';

  if (text.trim()) {
    return { kind: 'text', text: text.trim() };
  }

  if (msg.audioMessage) return { kind: 'unsupported_media', mediaLabel: 'voice note or audio' };
  if (msg.stickerMessage) return { kind: 'unsupported_media', mediaLabel: 'sticker' };
  if (msg.imageMessage) return { kind: 'unsupported_media', mediaLabel: 'image without text' };
  if (msg.videoMessage) return { kind: 'unsupported_media', mediaLabel: 'video without text' };
  if (msg.documentMessage) return { kind: 'unsupported_media', mediaLabel: 'document without text' };
  if (msg.locationMessage || msg.liveLocationMessage) return { kind: 'unsupported_media', mediaLabel: 'location pin' };
  if (msg.contactMessage || msg.contactsArrayMessage) return { kind: 'unsupported_media', mediaLabel: 'contact card' };

  return { kind: 'ignore' };
}

type SessionStartParams = {
  userId: string;
  sessionId: string;
  method: 'pairing_code' | 'qr';
  phoneNumber?: string;
  freshAuth?: boolean;
  waitForCodeMs?: number;
};

const ACTIVE_SESSIONS_QUERY = `
  SELECT bc.user_id::text AS user_id, bc.session_id, bc.phone_number, bc.connection_method
  FROM bot_connections bc
  INNER JOIN users u ON u.id = bc.user_id
  LEFT JOIN LATERAL (
    SELECT status, trial_ends_at, current_period_end
    FROM subscriptions
    WHERE user_id = u.id
    ORDER BY updated_at DESC NULLS LAST
    LIMIT 1
  ) s ON TRUE
  WHERE u.status = 'active'
    AND bc.encrypted_creds IS NOT NULL
    AND (
      u.role = 'admin'
      OR s.status IN ('free', 'pending_trial')
      OR (s.status = 'trialing' AND (s.trial_ends_at IS NULL OR s.trial_ends_at > NOW()))
      OR (s.status = 'active' AND (s.current_period_end IS NULL OR s.current_period_end > NOW()))
    )
    AND (
      bc.status IN ('connected', 'reconnecting', 'initializing')
      OR (
        bc.status = 'error'
        AND COALESCE(bc.last_error, '') NOT ILIKE '%logged out%'
        AND COALESCE(bc.last_error, '') NOT ILIKE '%invalid%'
        AND COALESCE(bc.last_error, '') NOT ILIKE '%replaced%'
        AND COALESCE(bc.last_error, '') NOT ILIKE '%rejected%'
        AND COALESCE(bc.last_error, '') NOT ILIKE '%suspended%'
        AND COALESCE(bc.last_error, '') NOT ILIKE '%403%'
      )
    )
`;

export class WhatsAppSessionManager {
  private sockets = new Map<string, WASocket>();
  private timers = new Map<string, NodeJS.Timeout>();
  private manualDisconnects = new Set<string>();
  private reconnectAttempts = new Map<string, number>();
  private lastPresencePing = new Map<string, number>();
  private lastPreKeyCheck = new Map<string, number>();
  private sessionStartedAt = new Map<string, number>();
  private badSessionStrikes = new Map<string, number>();
  private startingSessions = new Set<string>();
  private desiredSessions = new Map<string, Omit<SessionStartParams, 'freshAuth' | 'waitForCodeMs'>>();
  private sessionStarts = new Map<string, Promise<{ pairingCode?: string; qr?: string }>>();
  private chatQueues = new Map<string, Promise<void>>();
  private cachedVersion: WAVersion | null = null;
  private cachedVersionAt = 0;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private keepAliveInFlight: Promise<KeepAliveSweepResult> | null = null;
  private lastKeepAliveStatus: KeepAliveSweepResult | null = null;
  private watchdogRunning = false;
  private shuttingDown = false;

  constructor(private readonly pool: Pool) {}

  activeSocketCount(): number {
    return this.sockets.size;
  }

  openSocketCount(): number {
    let count = 0;
    for (const sock of this.sockets.values()) {
      if (sock.user) count += 1;
    }
    return count;
  }

  getKeepAliveStatus(): {
    intervalMs: number;
    running: boolean;
    lastSweep: KeepAliveSweepResult | null;
  } {
    return {
      intervalMs: BOT_KEEPALIVE_INTERVAL_MS,
      running: Boolean(this.keepAliveInFlight),
      lastSweep: this.lastKeepAliveStatus,
    };
  }

  startWatchdog() {
    if (!this.watchdogTimer) {
      this.watchdogTimer = setInterval(() => {
        void this.runWatchdogTick();
      }, WATCHDOG_INTERVAL_MS);
      this.watchdogTimer.unref();
    }
    if (!this.keepAliveTimer) {
      this.keepAliveTimer = setInterval(() => {
        void this.pingAllConnectedBots('worker_timer');
      }, BOT_KEEPALIVE_INTERVAL_MS);
      this.keepAliveTimer.unref();
    }
  }

  async pingSession(
    sessionId: string,
    source: KeepAliveSource = 'vercel'
  ): Promise<{ ok: boolean; sessionId: string; alive: boolean; recovered: boolean; latencyMs: number; reason?: string }> {
    const startedAt = Date.now();
    if (this.manualDisconnects.has(sessionId)) {
      return {
        ok: false,
        sessionId,
        alive: false,
        recovered: false,
        latencyMs: Date.now() - startedAt,
        reason: 'manually_paused',
      };
    }

    const rowRes = await this.pool
      .query<{
        user_id: string;
        session_id: string;
        phone_number: string | null;
        connection_method: 'pairing_code' | 'qr' | null;
        encrypted_creds: string | null;
        user_status: string;
        user_role: string;
        sub_status: string | null;
        trial_ends_at: Date | null;
        current_period_end: Date | null;
      }>(
        `SELECT bc.user_id::text AS user_id,
                bc.session_id,
                bc.phone_number,
                bc.connection_method,
                bc.encrypted_creds,
                u.status AS user_status,
                u.role AS user_role,
                s.status AS sub_status,
                s.trial_ends_at,
                s.current_period_end
         FROM bot_connections bc
         INNER JOIN users u ON u.id = bc.user_id
         LEFT JOIN LATERAL (
           SELECT status, trial_ends_at, current_period_end
           FROM subscriptions
           WHERE user_id = u.id
           ORDER BY updated_at DESC NULLS LAST
           LIMIT 1
         ) s ON TRUE
         WHERE bc.session_id = $1
         LIMIT 1`,
        [sessionId]
      )
      .catch(() => ({
        rows: [] as Array<{
          user_id: string;
          session_id: string;
          phone_number: string | null;
          connection_method: 'pairing_code' | 'qr' | null;
          encrypted_creds: string | null;
          user_status: string;
          user_role: string;
          sub_status: string | null;
          trial_ends_at: Date | null;
          current_period_end: Date | null;
        }>,
      }));
    const row = rowRes.rows[0];
    const nowMs = Date.now();
    const hasActivePlan = Boolean(
      row &&
        (row.user_role === 'admin' ||
          row.sub_status === 'free' ||
          row.sub_status === 'pending_trial' ||
          (row.sub_status === 'trialing' && (!row.trial_ends_at || row.trial_ends_at.getTime() > nowMs)) ||
          (row.sub_status === 'active' && (!row.current_period_end || row.current_period_end.getTime() > nowMs)))
    );
    if (!row || row.user_status !== 'active' || !row.encrypted_creds || !hasActivePlan) {
      return {
        ok: false,
        sessionId,
        alive: false,
        recovered: false,
        latencyMs: Date.now() - startedAt,
        reason: !row || row.user_status !== 'active' || !row.encrypted_creds ? 'not_active_or_unlinked' : 'plan_inactive',
      };
    }

    const baseParams: Omit<SessionStartParams, 'freshAuth' | 'waitForCodeMs'> = {
      userId: row.user_id,
      sessionId: row.session_id,
      method: row.connection_method === 'qr' ? 'qr' : 'pairing_code',
      phoneNumber: row.phone_number ?? undefined,
    };
    this.desiredSessions.set(sessionId, baseParams);

    const sock = this.sockets.get(sessionId);
    const ws = sock
      ? (sock as unknown as { ws?: { isOpen?: boolean; isClosed?: boolean; isConnecting?: boolean } }).ws
      : undefined;

    if (sock?.user && !ws?.isClosed) {
      try {
        await Promise.race([
          sock.sendPresenceUpdate('available'),
          new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Presence ping timeout')), 8_000)),
        ]);
        const pingNow = Date.now();
        this.lastPresencePing.set(sessionId, pingNow);
        if (pingNow - (this.lastPreKeyCheck.get(sessionId) ?? 0) >= PREKEY_REFRESH_INTERVAL_MS) {
          this.lastPreKeyCheck.set(sessionId, pingNow);
          void Promise.race([
            sock.uploadPreKeysToServerIfRequired(),
            new Promise<void>((resolve) => setTimeout(resolve, 8_000)),
          ]).catch(() => {});
        }
        await this.pool
          .query(
            `UPDATE bot_connections
             SET status = 'connected',
                 last_activity_at = NOW(),
                 last_error = NULL,
                 updated_at = NOW()
             WHERE session_id = $1`,
            [sessionId]
          )
          .catch(() => {});
        recordWorkerActivity({
          category: source === 'vercel' ? 'vercel' : 'whatsapp',
          summary: `Bot keep-alive ping OK (${sessionId.slice(0, 14)})`,
          detail: `Source: ${source}`,
          ok: true,
          durationMs: Date.now() - startedAt,
        });
        return {
          ok: true,
          sessionId,
          alive: true,
          recovered: false,
          latencyMs: Date.now() - startedAt,
        };
      } catch (err) {
        logger.warn(
          { sessionId, source, err: err instanceof Error ? err.message : String(err) },
          'Single-bot keep-alive ping failed; recycling socket'
        );
        this.stopLocal(sessionId);
      }
    }

    if (!this.startingSessions.has(sessionId) && !this.sessionStarts.has(sessionId)) {
      this.scheduleReconnect(baseParams, 250);
    }
    recordWorkerActivity({
      category: source === 'vercel' ? 'vercel' : 'whatsapp',
      summary: `Bot keep-alive recovery queued (${sessionId.slice(0, 14)})`,
      detail: `Source: ${source}`,
      ok: true,
      durationMs: Date.now() - startedAt,
    });
    return {
      ok: true,
      sessionId,
      alive: false,
      recovered: true,
      latencyMs: Date.now() - startedAt,
    };
  }

  async pingAllConnectedBots(source: KeepAliveSource = 'worker_timer'): Promise<KeepAliveSweepResult> {
    if (this.keepAliveInFlight) {
      return this.keepAliveInFlight;
    }

    const run = (async (): Promise<KeepAliveSweepResult> => {
      const startedAt = Date.now();
      let dbQueryOk = false;
      const dbRes = await this.pool
        .query<{
          user_id: string;
          session_id: string;
          phone_number: string | null;
          connection_method: 'pairing_code' | 'qr' | null;
        }>(ACTIVE_SESSIONS_QUERY)
        .then((r) => {
          dbQueryOk = true;
          return r;
        })
        .catch(() => ({
          rows: [] as Array<{
            user_id: string;
            session_id: string;
            phone_number: string | null;
            connection_method: 'pairing_code' | 'qr' | null;
          }>,
        }));

      const activeSessionIds = new Set<string>();
      for (const row of dbRes.rows) {
        activeSessionIds.add(row.session_id);
        if (this.manualDisconnects.has(row.session_id)) continue;
        if (!this.desiredSessions.has(row.session_id)) {
          this.desiredSessions.set(row.session_id, {
            userId: row.user_id,
            sessionId: row.session_id,
            method: row.connection_method === 'qr' ? 'qr' : 'pairing_code',
            phoneNumber: row.phone_number ?? undefined,
          });
        }
      }

      if (dbQueryOk) {
        for (const [sessionId] of this.desiredSessions.entries()) {
          if (activeSessionIds.has(sessionId)) continue;
          if (this.startingSessions.has(sessionId) || this.sessionStarts.has(sessionId)) continue;
          this.desiredSessions.delete(sessionId);
          this.stopLocal(sessionId);
        }
      }

      const targets = Array.from(this.desiredSessions.entries()).filter(
        ([sessionId]) => !this.manualDisconnects.has(sessionId)
      );

      let pinged = 0;
      let alive = 0;
      let recovered = 0;
      let failed = 0;
      const aliveSessionIds: string[] = [];

      if (targets.length > 0 && !this.shuttingDown) {
        let cursor = 0;
        const workerCount = Math.min(PING_CONCURRENCY, targets.length);
        const workers = Array.from({ length: workerCount }, async () => {
          while (!this.shuttingDown) {
            const idx = cursor;
            cursor += 1;
            if (idx >= targets.length) break;

            const [sessionId, baseParams] = targets[idx];
            if (this.manualDisconnects.has(sessionId)) continue;
            if (this.startingSessions.has(sessionId) || this.sessionStarts.has(sessionId)) continue;

            const now = Date.now();
            const sock = this.sockets.get(sessionId);
            const ws = sock
              ? (sock as unknown as { ws?: { isOpen?: boolean; isClosed?: boolean; isConnecting?: boolean } }).ws
              : undefined;
            const startedSessionAt = this.sessionStartedAt.get(sessionId) ?? now;
            const stuckHandshake = Boolean(sock && !sock.user && now - startedSessionAt > 75_000);
            const staleNotOpen = Boolean(sock && ws && !ws.isOpen && !ws.isConnecting && now - startedSessionAt > 75_000);

            if (!sock || ws?.isClosed || stuckHandshake || staleNotOpen) {
              if (sock) this.stopLocal(sessionId);
              if (!this.timers.has(sessionId)) {
                this.scheduleReconnect(baseParams, 300 + (idx % 12) * 120);
              }
              recovered += 1;
              continue;
            }

            if (!sock.user) continue;

            pinged += 1;
            try {
              await Promise.race([
                sock.sendPresenceUpdate('available'),
                new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Keep-alive ping timeout')), 8_000)),
              ]);
              const pingNow = Date.now();
              this.lastPresencePing.set(sessionId, pingNow);
              if (pingNow - (this.lastPreKeyCheck.get(sessionId) ?? 0) >= PREKEY_REFRESH_INTERVAL_MS) {
                this.lastPreKeyCheck.set(sessionId, pingNow);
                void Promise.race([
                  sock.uploadPreKeysToServerIfRequired(),
                  new Promise<void>((resolve) => setTimeout(resolve, 8_000)),
                ]).catch(() => {});
              }
              alive += 1;
              aliveSessionIds.push(sessionId);
            } catch (err) {
              failed += 1;
              recovered += 1;
              logger.warn(
                { sessionId, source, err: err instanceof Error ? err.message : String(err) },
                '10m keep-alive ping failed; recycling WhatsApp socket'
              );
              this.stopLocal(sessionId);
              this.scheduleReconnect(baseParams, 1500 + Math.floor(Math.random() * 1000));
            }
          }
        });
        await Promise.allSettled(workers);
      }

      if (aliveSessionIds.length > 0) {
        await this.pool
          .query(
            `UPDATE bot_connections
             SET status = 'connected',
                 last_activity_at = NOW(),
                 last_error = NULL,
                 updated_at = NOW()
             WHERE session_id = ANY($1::text[])`,
            [aliveSessionIds]
          )
          .catch(() => {});
      }

      const result: KeepAliveSweepResult = {
        checkedAt: new Date().toISOString(),
        source,
        totalDesired: targets.length,
        pinged,
        alive,
        recovered,
        failed,
        durationMs: Date.now() - startedAt,
      };
      this.lastKeepAliveStatus = result;
      recordWorkerActivity({
        category: source === 'vercel' ? 'vercel' : 'whatsapp',
        summary: `10m Keep-alive (${source}): ${alive} alive, ${recovered} recovered`,
        detail: `${targets.length} active bot(s) checked (${this.openSocketCount()} open sockets)`,
        ok: failed === 0,
        durationMs: result.durationMs,
      });
      return result;
    })().finally(() => {
      this.keepAliveInFlight = null;
    });

    this.keepAliveInFlight = run;
    return run;
  }

  private async runWatchdogTick() {
    if (this.shuttingDown || this.watchdogRunning) return;
    this.watchdogRunning = true;
    const now = Date.now();
    try {
      let dbQueryOk = false;
      const dbRes = await this.pool
        .query<{
          user_id: string;
          session_id: string;
          phone_number: string | null;
          connection_method: 'pairing_code' | 'qr' | null;
        }>(ACTIVE_SESSIONS_QUERY)
        .then((r) => {
          dbQueryOk = true;
          return r;
        })
        .catch(() => ({ rows: [] as Array<{ user_id: string; session_id: string; phone_number: string | null; connection_method: 'pairing_code' | 'qr' | null }> }));

      const activeIds = new Set<string>();
      for (const row of dbRes.rows) {
        activeIds.add(row.session_id);
        if (this.manualDisconnects.has(row.session_id)) continue;
        if (!this.desiredSessions.has(row.session_id)) {
          this.desiredSessions.set(row.session_id, {
            userId: row.user_id,
            sessionId: row.session_id,
            method: row.connection_method === 'qr' ? 'qr' : 'pairing_code',
            phoneNumber: row.phone_number ?? undefined,
          });
        }
      }

      if (dbQueryOk) {
        for (const [sessionId] of this.desiredSessions.entries()) {
          if (activeIds.has(sessionId)) continue;
          if (this.startingSessions.has(sessionId) || this.sessionStarts.has(sessionId)) continue;
          const sock = this.sockets.get(sessionId);
          const startedAt = this.sessionStartedAt.get(sessionId) ?? 0;
          if (!sock?.user && now - startedAt <= 75_000) continue;
          logger.info({ sessionId }, 'Stopping socket whose connection or plan is no longer active');
          this.desiredSessions.delete(sessionId);
          this.stopLocal(sessionId);
        }
      }

      const pingTasks: Array<Promise<void>> = [];

      for (const [sessionId, baseParams] of this.desiredSessions.entries()) {
        if (this.manualDisconnects.has(sessionId)) continue;
        if (this.startingSessions.has(sessionId) || this.sessionStarts.has(sessionId)) continue;

        const sock = this.sockets.get(sessionId);
        const hasPendingTimer = this.timers.has(sessionId);

        if (!sock && !hasPendingTimer) {
          logger.warn({ sessionId }, 'Watchdog detected missing WhatsApp socket; scheduling recovery');
          this.scheduleReconnect(baseParams, 1000);
          continue;
        }

        if (sock) {
          const ws = (sock as unknown as { ws?: { isOpen?: boolean; isClosed?: boolean; isConnecting?: boolean } }).ws;
          const startedAt = this.sessionStartedAt.get(sessionId) ?? now;
          const stuckHandshake = !sock.user && now - startedAt > 75_000;
          const staleNotOpen = Boolean(ws && !ws.isOpen && !ws.isConnecting && now - startedAt > 75_000);

          if (ws?.isClosed || stuckHandshake || staleNotOpen) {
            logger.warn(
              { sessionId, isClosed: ws?.isClosed, stuckHandshake, staleNotOpen },
              'Watchdog recycling dead/stuck WhatsApp socket'
            );
            this.stopLocal(sessionId);
            this.scheduleReconnect(baseParams, 2000);
            continue;
          }

          if (
            sock.user &&
            pingTasks.length < WATCHDOG_PING_BATCH &&
            now - (this.lastPresencePing.get(sessionId) ?? 0) >= PRESENCE_PING_INTERVAL_MS
          ) {
            this.lastPresencePing.set(sessionId, now);
            pingTasks.push(
              Promise.race([
                sock.sendPresenceUpdate('available'),
                new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Presence ping timeout')), 8_000)),
              ]).catch((err) => {
                logger.warn(
                  { sessionId, err: err instanceof Error ? err.message : String(err) },
                  'Presence ping failed; recycling WhatsApp socket'
                );
                this.stopLocal(sessionId);
                this.scheduleReconnect(baseParams, 2000);
              })
            );
          }
        }
      }

      if (pingTasks.length > 0) {
        await Promise.allSettled(pingTasks);
      }

      await this.retryFailedOutboundMessages();
    } finally {
      this.watchdogRunning = false;
    }
  }

  private async retryFailedOutboundMessages() {
    const dueRes = await this.pool
      .query<{
        id: string;
        user_id: string;
        session_id: string;
        remote_jid: string;
        content: string;
        attempts: number;
      }>(
        `SELECT id::text AS id, user_id::text AS user_id, session_id, remote_jid, content, attempts
         FROM bot_failed_messages
         WHERE status = 'pending_retry' AND attempts < 4 AND next_retry_at <= NOW()
         ORDER BY next_retry_at ASC
         LIMIT 10`
      )
      .catch(() => ({
        rows: [] as Array<{
          id: string;
          user_id: string;
          session_id: string;
          remote_jid: string;
          content: string;
          attempts: number;
        }>,
      }));

    await Promise.allSettled(
      dueRes.rows.map(async (row) => {
        const sock = this.sockets.get(row.session_id);
        if (!sock?.user || this.manualDisconnects.has(row.session_id)) return;

        const nextAttempts = (Number(row.attempts) || 0) + 1;
        try {
          const sent = await sock.sendMessage(row.remote_jid, { text: row.content });
          const outId = sent?.key?.id || `retry_${Date.now()}_${row.id.slice(0, 8)}`;

          await this.pool
            .query(
              `UPDATE bot_failed_messages SET status = 'sent', attempts = $1, updated_at = NOW() WHERE id = $2`,
              [nextAttempts, row.id]
            )
            .catch(() =>
              this.pool.query(`UPDATE bot_failed_messages SET status = 'sent', attempts = $1 WHERE id = $2`, [
                nextAttempts,
                row.id,
              ])
            );

          await this.pool
            .query(
              `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
               VALUES ($1, $2, $3, $4, 'outbound', $5)
               ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
              [row.user_id, row.session_id, row.remote_jid, outId, row.content]
            )
            .catch(() => {});
        } catch (err) {
          const errMsg = (err instanceof Error ? err.message : String(err)).slice(0, 240);
          const permanent = nextAttempts >= 4;
          const backoffSec = 30 * 2 ** nextAttempts;
          await this.pool
            .query(
              `UPDATE bot_failed_messages
               SET status = $1,
                   attempts = $2,
                   error_message = $3,
                   next_retry_at = NOW() + make_interval(secs => $4)
               WHERE id = $5`,
              [permanent ? 'failed_permanent' : 'pending_retry', nextAttempts, errMsg, backoffSec, row.id]
            )
            .catch(() => {});
        }
      })
    );
  }

  private async queueFailedOutboundMessage(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    content: string;
    errorMessage: string;
  }) {
    await this.pool
      .query(
        `INSERT INTO bot_failed_messages (user_id, session_id, remote_jid, content, error_message, attempts, status, next_retry_at)
         VALUES ($1, $2, $3, $4, $5, 0, 'pending_retry', NOW() + interval '20 seconds')`,
        [params.userId, params.sessionId, params.remoteJid, params.content, params.errorMessage.slice(0, 240)]
      )
      .catch(() => {});
  }

  private async resolveWaVersion(): Promise<WAVersion> {
    const now = Date.now();
    if (this.cachedVersion && now - this.cachedVersionAt < VERSION_CACHE_TTL_MS) {
      return this.cachedVersion;
    }
    try {
      const { version } = await fetchLatestBaileysVersion({ signal: AbortSignal.timeout(5000) } as RequestInit);
      if (Array.isArray(version) && version.length === 3) {
        this.cachedVersion = version;
        this.cachedVersionAt = now;
        return version;
      }
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'fetchLatestBaileysVersion failed; using cached/default WhatsApp Web version'
      );
    }
    return this.cachedVersion ?? DEFAULT_CONNECTION_CONFIG.version;
  }

  private scheduleReconnect(baseParams: Omit<SessionStartParams, 'freshAuth' | 'waitForCodeMs'>, delayMs: number) {
    if (this.shuttingDown || this.manualDisconnects.has(baseParams.sessionId)) return;
    const existingTimer = this.timers.get(baseParams.sessionId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.timers.delete(baseParams.sessionId);
    }

    const timer = setTimeout(() => {
      this.timers.delete(baseParams.sessionId);
      if (this.shuttingDown || this.manualDisconnects.has(baseParams.sessionId)) return;

      void this.startSession({
        ...baseParams,
        freshAuth: false,
        waitForCodeMs: 0,
      }).catch(async (err) => {
        const errMessage = err instanceof Error ? err.message : 'Reconnection failed';
        logger.error({ err: errMessage, sessionId: baseParams.sessionId }, 'WhatsApp session reconnect failed; retrying');

        await this.pool
          .query(
            `UPDATE bot_connections SET status = 'reconnecting', last_error = $1, updated_at = NOW() WHERE session_id = $2`,
            [errMessage.slice(0, 240), baseParams.sessionId]
          )
          .catch(() => {});

        if (!this.manualDisconnects.has(baseParams.sessionId) && this.desiredSessions.has(baseParams.sessionId)) {
          const attempt = this.reconnectAttempts.get(baseParams.sessionId) ?? 0;
          this.reconnectAttempts.set(baseParams.sessionId, attempt + 1);
          const baseDelay = TRANSIENT_BACKOFFS_MS[attempt] ?? 60_000;
          const jitter = Math.floor(Math.random() * 1500);
          this.scheduleReconnect(baseParams, baseDelay + jitter);
        }
      });
    }, delayMs);

    this.timers.set(baseParams.sessionId, timer);
  }

  async verifyOwnership(userId: string, sessionId: string): Promise<boolean> {
    const res = await this.pool.query<{ user_id: string }>(
      `SELECT user_id::text AS user_id FROM bot_connections WHERE session_id = $1 LIMIT 1`,
      [sessionId]
    );
    return (res.rows[0]?.user_id ?? '').toLowerCase() === userId.trim().toLowerCase();
  }

  async isUserActive(userId: string): Promise<boolean> {
    const res = await this.pool.query<{ status: string }>(`SELECT status FROM users WHERE id = $1 LIMIT 1`, [userId]);
    return res.rows[0]?.status === 'active';
  }

  async startSession(params: SessionStartParams): Promise<{ pairingCode?: string; qr?: string }> {
    const inFlight = this.sessionStarts.get(params.sessionId);
    if (inFlight && !params.freshAuth) {
      return inFlight;
    }

    const run = this.startSessionInternal(params).finally(() => {
      if (this.sessionStarts.get(params.sessionId) === run) {
        this.sessionStarts.delete(params.sessionId);
      }
    });
    this.sessionStarts.set(params.sessionId, run);
    return run;
  }

  private async startSessionInternal(params: SessionStartParams): Promise<{ pairingCode?: string; qr?: string }> {
    const owns = await this.verifyOwnership(params.userId, params.sessionId);
    if (!owns) {
      throw new Error('Forbidden: WhatsApp session ownership check failed');
    }
    const active = await this.isUserActive(params.userId);
    if (!active) {
      throw new Error('Forbidden: User account is not active');
    }

    this.startingSessions.add(params.sessionId);
    try {
      this.manualDisconnects.delete(params.sessionId);
      this.stopLocal(params.sessionId);

      if (params.freshAuth) {
        await this.pool.query(`DELETE FROM whatsapp_auth_keys WHERE session_id = $1`, [params.sessionId]);
        await this.pool.query(
          `UPDATE bot_connections SET encrypted_creds = NULL, updated_at = NOW() WHERE session_id = $1`,
          [params.sessionId]
        );
        this.reconnectAttempts.delete(params.sessionId);
        this.badSessionStrikes.delete(params.sessionId);
      }

      const normalizedPhone = normalizeWhatsAppPhone(params.phoneNumber);
      const baseParams: Omit<SessionStartParams, 'freshAuth' | 'waitForCodeMs'> = {
        userId: params.userId,
        sessionId: params.sessionId,
        method: params.method,
        phoneNumber: normalizedPhone ?? params.phoneNumber,
      };

      await this.pool.query(
        `UPDATE bot_connections
         SET status = 'initializing',
             connection_method = $1,
             phone_number = COALESCE($2, phone_number),
             pairing_code = NULL,
             pairing_code_expires_at = NULL,
             qr_code = NULL,
             qr_expires_at = NULL,
             last_error = NULL,
             updated_at = NOW()
         WHERE session_id = $3`,
        [params.method, normalizedPhone, params.sessionId]
      );

      const { state, saveCreds, flushSaves, clearAll } = await useNeonAuthState(this.pool, params.sessionId);
      if (state.creds.registered) {
        this.desiredSessions.set(params.sessionId, baseParams);
      }

      const version = await this.resolveWaVersion();
      const baileysLogger = logger.child({ sessionId: params.sessionId }, { level: 'fatal' });

      const sock = makeWASocket({
        version,
        logger: baileysLogger,
        browser: Browsers.ubuntu('Chrome'),
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
        },
        keepAliveIntervalMs: 25_000,
        connectTimeoutMs: 60_000,
        defaultQueryTimeoutMs: 60_000,
        retryRequestDelayMs: 500,
        markOnlineOnConnect: true,
        syncFullHistory: false,
      });

      this.sockets.set(params.sessionId, sock);
      this.sessionStartedAt.set(params.sessionId, Date.now());
      let pairingRequested = false;
      let resolveWait: ((result: { pairingCode?: string; qr?: string }) => void) | null = null;
      let waitTimer: NodeJS.Timeout | null = null;

      const finishWait = (result: { pairingCode?: string; qr?: string }) => {
        if (waitTimer) {
          clearTimeout(waitTimer);
          waitTimer = null;
        }
        if (resolveWait) {
          const fn = resolveWait;
          resolveWait = null;
          fn(result);
        }
      };

      const codePromise = new Promise<{ pairingCode?: string; qr?: string }>((resolve) => {
        resolveWait = resolve;
        if (params.waitForCodeMs && params.waitForCodeMs > 0) {
          waitTimer = setTimeout(() => {
            waitTimer = null;
            resolveWait = null;
            resolve({});
          }, params.waitForCodeMs);
        } else {
          resolveWait = null;
          resolve({});
        }
      });

      sock.ev.on('creds.update', () => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        if (state.creds.registered) {
          this.desiredSessions.set(params.sessionId, baseParams);
        }
        void saveCreds().catch((err) => {
          logger.error({ err, sessionId: params.sessionId }, 'Failed to persist creds');
        });
      });

      sock.ev.on('connection.update', async (update) => {
        try {
          if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;

          const { connection, lastDisconnect, qr } = update;

          if (
            params.method === 'pairing_code' &&
            normalizedPhone &&
            !state.creds.registered &&
            qr &&
            !pairingRequested
          ) {
            pairingRequested = true;
            try {
              const digits = normalizedPhone;
              const code = await sock.requestPairingCode(digits);
              await this.pool.query(
                `UPDATE bot_connections
                 SET status = 'waiting_pairing_code',
                     connection_method = 'pairing_code',
                     pairing_code = $1,
                     pairing_code_expires_at = $2,
                     phone_number = $3,
                     qr_code = NULL,
                     qr_expires_at = NULL,
                     last_error = NULL,
                     updated_at = NOW()
                 WHERE session_id = $4`,
                [code, new Date(Date.now() + 180_000), digits, params.sessionId]
              );
              finishWait({ pairingCode: code });
            } catch (err) {
              await this.pool
                .query(
                  `UPDATE bot_connections SET status = 'error', last_error = $1, updated_at = NOW() WHERE session_id = $2`,
                  [err instanceof Error ? err.message : 'Failed to request pairing code', params.sessionId]
                )
                .catch(() => {});
              finishWait({});
            }
          } else if (params.method === 'qr' && qr) {
            await this.pool
              .query(
                `UPDATE bot_connections
                 SET status = 'waiting_qr',
                     connection_method = 'qr',
                     qr_code = $1,
                     qr_expires_at = $2,
                     pairing_code = NULL,
                     pairing_code_expires_at = NULL,
                     last_error = NULL,
                     updated_at = NOW()
                 WHERE session_id = $3`,
                [qr, new Date(Date.now() + 45_000), params.sessionId]
              )
              .catch(() => {});
            finishWait({ qr });
          }

          if (connection === 'open') {
            await flushSaves();
            this.reconnectAttempts.delete(params.sessionId);
            this.badSessionStrikes.delete(params.sessionId);
            this.desiredSessions.set(params.sessionId, baseParams);
            const openNow = Date.now();
            this.lastPresencePing.set(params.sessionId, openNow);
            this.lastPreKeyCheck.set(params.sessionId, openNow);
            void Promise.race([
              sock.sendPresenceUpdate('available'),
              new Promise((resolve) => setTimeout(resolve, 8_000)),
            ]).catch(() => {});
            void Promise.race([
              sock.uploadPreKeysToServerIfRequired(),
              new Promise((resolve) => setTimeout(resolve, 8_000)),
            ]).catch(() => {});

            const linkedPhone = normalizeBareJid(sock.user?.id) || params.phoneNumber || null;
            const accountMeta = JSON.stringify({
              accountName: sock.user?.name || null,
              accountJid: sock.user?.id || null,
              authAlert: null,
              lastDisconnectCode: null,
            });

            await this.pool
              .query(
                `UPDATE bot_connections
                 SET status = 'connected',
                     phone_number = COALESCE($1, phone_number),
                     pairing_code = NULL,
                     pairing_code_expires_at = NULL,
                     qr_code = NULL,
                     qr_expires_at = NULL,
                     last_error = NULL,
                     first_connected_at = COALESCE(first_connected_at, NOW()),
                     last_connected_at = NOW(),
                     last_activity_at = NOW(),
                     metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb,
                     updated_at = NOW()
                 WHERE session_id = $3`,
                [linkedPhone, accountMeta, params.sessionId]
              )
              .catch((err) => {
                logger.error({ err, sessionId: params.sessionId }, 'Failed to mark WhatsApp session connected in Neon');
              });

            await this.pool
              .query(
                `UPDATE subscriptions
                 SET status = 'active',
                     updated_at = NOW()
                 WHERE user_id = $1 AND status = 'pending_trial'`,
                [params.userId]
              )
              .catch(() => {});
            recordWorkerActivity({
              category: 'whatsapp',
              summary: `Session connected (${params.sessionId.slice(0, 14)})`,
              detail: `${this.openSocketCount()} connected / ${this.sockets.size} total socket(s)`,
              ok: true,
            });
            finishWait({});
          }

          if (connection === 'close') {
            const boom = lastDisconnect?.error as Boom | undefined;
            const statusCode = boom?.output?.statusCode ?? null;
            const errMsg = boom?.message || '';

            if (statusCode === DisconnectReason.loggedOut) {
              this.desiredSessions.delete(params.sessionId);
              await clearAll().catch(() => {});
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'disconnected',
                       last_error = 'WhatsApp device was logged out. Click Connect WhatsApp to link again.',
                       metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('authAlert', 'logged_out', 'lastDisconnectCode', 401),
                       updated_at = NOW()
                   WHERE session_id = $1`,
                  [params.sessionId]
                )
                .catch(() => {});
              this.sockets.delete(params.sessionId);
              this.sessionStartedAt.delete(params.sessionId);
              finishWait({});
              return;
            }

            if (statusCode === DisconnectReason.badSession && state.creds.registered) {
              const strikes = (this.badSessionStrikes.get(params.sessionId) ?? 0) + 1;
              this.badSessionStrikes.set(params.sessionId, strikes);
              if (strikes <= 3) {
                this.desiredSessions.set(params.sessionId, baseParams);
                this.stopLocal(params.sessionId);
                await this.pool
                  .query(
                    `UPDATE bot_connections
                     SET status = 'reconnecting',
                         metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('lastDisconnectCode', $1::int),
                         updated_at = NOW()
                     WHERE session_id = $2`,
                    [statusCode, params.sessionId]
                  )
                  .catch(() => {});
                this.scheduleReconnect(baseParams, 3500 + Math.floor(Math.random() * 1500));
                finishWait({});
                return;
              }
            }

            if (statusCode === DisconnectReason.badSession || statusCode === DisconnectReason.multideviceMismatch) {
              this.desiredSessions.delete(params.sessionId);
              await clearAll().catch(() => {});
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'error',
                       last_error = 'WhatsApp session became invalid. Click Connect WhatsApp to pair a fresh device.',
                       metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('authAlert', 'session_invalid', 'lastDisconnectCode', $1::int),
                       updated_at = NOW()
                   WHERE session_id = $2`,
                  [statusCode, params.sessionId]
                )
                .catch(() => {});
              this.sockets.delete(params.sessionId);
              this.sessionStartedAt.delete(params.sessionId);
              finishWait({});
              return;
            }

            if (statusCode === DisconnectReason.forbidden) {
              this.desiredSessions.delete(params.sessionId);
              this.stopLocal(params.sessionId);
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'error',
                       last_error = 'WhatsApp rejected or restricted this connection (403). Check your account and reconnect.',
                       metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('authAlert', 'forbidden', 'lastDisconnectCode', 403),
                       updated_at = NOW()
                   WHERE session_id = $1`,
                  [params.sessionId]
                )
                .catch(() => {});
              finishWait({});
              return;
            }

            if (statusCode === DisconnectReason.connectionReplaced) {
              this.desiredSessions.delete(params.sessionId);
              this.stopLocal(params.sessionId);
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'error',
                       last_error = 'Session replaced by another WhatsApp connection. Click Reconnect or Refresh QR code.',
                       metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('authAlert', 'connection_replaced', 'lastDisconnectCode', 440),
                       updated_at = NOW()
                   WHERE session_id = $1`,
                  [params.sessionId]
                )
                .catch(() => {});
              finishWait({});
              return;
            }

            if (!state.creds.registered && (statusCode === DisconnectReason.timedOut || /qr refs/i.test(errMsg))) {
              this.desiredSessions.delete(params.sessionId);
              this.stopLocal(params.sessionId);
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'error',
                       qr_code = NULL,
                       qr_expires_at = NULL,
                       pairing_code = NULL,
                       pairing_code_expires_at = NULL,
                       last_error = 'QR code expired before scanning. Click Refresh QR code to generate a new one.',
                       metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('lastDisconnectCode', $1::int),
                       updated_at = NOW()
                   WHERE session_id = $2`,
                  [statusCode, params.sessionId]
                )
                .catch(() => {});
              finishWait({});
              return;
            }

            await flushSaves().catch(() => {});

            const attempt = this.reconnectAttempts.get(params.sessionId) ?? 0;
            if (statusCode !== DisconnectReason.restartRequired) {
              this.reconnectAttempts.set(params.sessionId, attempt + 1);
            }
            if (attempt >= 2 || statusCode === 405) {
              this.cachedVersionAt = 0;
            }

            if (!state.creds.registered && statusCode !== DisconnectReason.restartRequired && attempt >= 3) {
              this.desiredSessions.delete(params.sessionId);
              this.stopLocal(params.sessionId);
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'error',
                       qr_code = NULL,
                       qr_expires_at = NULL,
                       pairing_code = NULL,
                       pairing_code_expires_at = NULL,
                       last_error = 'Could not reach WhatsApp servers to finish pairing. Start a new pairing and try again.',
                       updated_at = NOW()
                   WHERE session_id = $1`,
                  [params.sessionId]
                )
                .catch(() => {});
              finishWait({});
              return;
            }

            if (state.creds.registered) {
              this.desiredSessions.set(params.sessionId, baseParams);
            }

            this.stopLocal(params.sessionId);
            await this.pool
              .query(
                `UPDATE bot_connections
                 SET status = 'reconnecting',
                     metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('lastDisconnectCode', $1::int),
                     updated_at = NOW()
                 WHERE session_id = $2`,
                [statusCode, params.sessionId]
              )
              .catch(() => {});

            const delayMs =
              statusCode === DisconnectReason.restartRequired
                ? 500 + Math.floor(Math.random() * 500)
                : (TRANSIENT_BACKOFFS_MS[attempt] ?? 60_000) + Math.floor(Math.random() * 1500);

            this.scheduleReconnect(baseParams, delayMs);
          }
        } catch (err) {
          logger.error({ err, sessionId: params.sessionId }, 'Unhandled error in WhatsApp connection.update handler');
          if (state.creds.registered && !this.manualDisconnects.has(params.sessionId)) {
            this.desiredSessions.set(params.sessionId, baseParams);
            this.stopLocal(params.sessionId);
            this.scheduleReconnect(baseParams, 5000);
          }
        }
      });

      sock.ev.on('messages.upsert', (event) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        if (event.type !== 'notify') return;

        const ownBareJid = normalizeBareJid(sock.user?.id);
        const ownBareLid = normalizeBareJid(sock.user?.lid);

        for (const m of event.messages) {
          const messageId = m.key.id;
          let remoteJid = m.key.remoteJid;
          if (!messageId || m.key.fromMe || !remoteJid) continue;
          if (
            remoteJid === 'status@broadcast' ||
            remoteJid.endsWith('@broadcast') ||
            remoteJid.endsWith('@newsletter')
          ) {
            continue;
          }
          if (remoteJid.endsWith('@lid') && m.key.remoteJidAlt?.endsWith('@s.whatsapp.net')) {
            remoteJid = m.key.remoteJidAlt;
          }

          const senderBare = normalizeBareJid(remoteJid);
          if ((ownBareJid && senderBare === ownBareJid) || (ownBareLid && senderBare === ownBareLid)) {
            continue;
          }

          const extracted = extractIncomingMessage(m.message);
          if (extracted.kind === 'ignore') continue;

          const resolvedJid = remoteJid;
          this.enqueueChatWork(params.sessionId, resolvedJid, async () => {
            if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
            await this.handleIncomingMessage({
              sock,
              userId: params.userId,
              sessionId: params.sessionId,
              remoteJid: resolvedJid,
              messageId,
              extracted,
            });
          });
        }
      });

      return codePromise;
    } finally {
      this.startingSessions.delete(params.sessionId);
    }
  }

  private enqueueChatWork(sessionId: string, remoteJid: string, fn: () => Promise<void>) {
    const queueKey = `${sessionId}::${remoteJid}`;
    const prev = this.chatQueues.get(queueKey) ?? Promise.resolve();
    const next = prev
      .then(fn)
      .catch((err) => logger.error({ err, sessionId, remoteJid }, 'Async incoming message error'))
      .finally(() => {
        if (this.chatQueues.get(queueKey) === next) {
          this.chatQueues.delete(queueKey);
        }
      });
    this.chatQueues.set(queueKey, next);
  }

  private async handleIncomingMessage(params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    remoteJid: string;
    messageId: string;
    extracted: Exclude<ExtractedMessage, { kind: 'ignore' }>;
  }) {
    const active = await this.isUserActive(params.userId);
    if (!active) return;

    const inboundContent =
      params.extracted.kind === 'unsupported_media'
        ? `[Unsupported ${params.extracted.mediaLabel}]`
        : params.extracted.text;

    // Persist inbound FIRST before auto-reply or subscription checks
    const dedup = await this.pool.query(
      `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
       VALUES ($1, $2, $3, $4, 'inbound', $5)
       ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING
       RETURNING id`,
      [params.userId, params.sessionId, params.remoteJid, params.messageId, inboundContent]
    );
    if (dedup.rowCount === 0) return;

    await this.pool
      .query(`UPDATE bot_connections SET last_activity_at = NOW(), updated_at = NOW() WHERE session_id = $1`, [
        params.sessionId,
      ])
      .catch(() => {});

    const isGroup = params.remoteJid.endsWith('@g.us');

    if (params.extracted.kind === 'unsupported_media') {
      if (isGroup) return;

      const cfgRes = await this.pool.query<{ auto_reply_enabled: boolean; emergency_stop: boolean }>(
        `SELECT auto_reply_enabled, emergency_stop FROM bot_personalities WHERE user_id = $1 LIMIT 1`,
        [params.userId]
      );
      const cfg = cfgRes.rows[0];
      if (!cfg || !cfg.auto_reply_enabled || cfg.emergency_stop) return;

      const note = `Thanks for sending that ${params.extracted.mediaLabel}. I currently understand text messages best—please type what you need and I will assist right away.`;
      try {
        const sent = await params.sock.sendMessage(params.remoteJid, { text: note });
        const outId = sent?.key?.id || `out_${Date.now()}`;
        await this.pool.query(
          `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
           VALUES ($1, $2, $3, $4, 'outbound', $5)
           ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
          [params.userId, params.sessionId, params.remoteJid, outId, note]
        );
      } catch (err) {
        await this.queueFailedOutboundMessage({
          userId: params.userId,
          sessionId: params.sessionId,
          remoteJid: params.remoteJid,
          content: note,
          errorMessage: err instanceof Error ? err.message : 'Send failed',
        });
      }
      return;
    }

    const reply = await generateClientAiReply(this.pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      remoteJid: params.remoteJid,
      messageId: params.messageId,
      text: params.extracted.text,
      alreadyPersisted: true,
    });

    const trimmed = reply?.trim();
    if (!trimmed) return;

    try {
      const sent = await params.sock.sendMessage(params.remoteJid, { text: trimmed });
      const outId = sent?.key?.id || `out_${Date.now()}`;
      await this.pool.query(
        `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
         VALUES ($1, $2, $3, $4, 'outbound', $5)
         ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
        [params.userId, params.sessionId, params.remoteJid, outId, trimmed]
      );
    } catch (err) {
      await this.queueFailedOutboundMessage({
        userId: params.userId,
        sessionId: params.sessionId,
        remoteJid: params.remoteJid,
        content: trimmed,
        errorMessage: err instanceof Error ? err.message : 'Send failed',
      });
    }
  }

  async sendTextMessage(params: {
    userId: string;
    sessionId: string;
    to: string;
    text: string;
    waMessageId?: string;
  }): Promise<{ waMessageId: string; remoteJid: string }> {
    const owns = await this.verifyOwnership(params.userId, params.sessionId);
    if (!owns) {
      throw new Error('Forbidden: WhatsApp session ownership check failed');
    }
    const active = await this.isUserActive(params.userId);
    if (!active) {
      throw new Error('Forbidden: User account is not active');
    }

    let remoteJid = params.to.trim();
    if (!remoteJid.includes('@')) {
      const digits = remoteJid.replace(/\D/g, '');
      if (!digits) {
        throw new Error('Invalid recipient phone number');
      }
      const normalized = digits.startsWith('0') ? `254${digits.slice(1)}` : digits;
      remoteJid = `${normalized}@s.whatsapp.net`;
    }

    let sock = this.sockets.get(params.sessionId);
    if (!sock?.user) {
      const connRes = await this.pool.query<{
        encrypted_creds: string | null;
        status: string;
        connection_method: string | null;
        phone_number: string | null;
      }>(
        `SELECT encrypted_creds, status, connection_method, phone_number
         FROM bot_connections WHERE session_id = $1 LIMIT 1`,
        [params.sessionId]
      );
      const conn = connRes.rows[0];
      if (!conn?.encrypted_creds || conn.status === 'disconnected') {
        throw new Error('WhatsApp session is disconnected. Connect WhatsApp first.');
      }

      await this.startSession({
        userId: params.userId,
        sessionId: params.sessionId,
        method: conn.connection_method === 'qr' ? 'qr' : 'pairing_code',
        phoneNumber: conn.phone_number ?? undefined,
        freshAuth: false,
        waitForCodeMs: 0,
      });

      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        sock = this.sockets.get(params.sessionId);
        if (sock?.user) break;
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    if (!sock?.user) {
      throw new Error('WhatsApp session is still reconnecting. Please try again in a few seconds.');
    }

    const sent = await sock.sendMessage(remoteJid, { text: params.text });
    await this.pool
      .query(`UPDATE bot_connections SET last_activity_at = NOW(), updated_at = NOW() WHERE session_id = $1`, [
        params.sessionId,
      ])
      .catch(() => {});

    const resolvedWaId = sent?.key?.id || params.waMessageId || `out_${Date.now()}`;
    let updatedExisting = false;
    if (params.waMessageId && sent?.key?.id) {
      const upd = await this.pool.query(
        `UPDATE bot_messages
         SET wa_message_id = $1
         WHERE session_id = $2 AND wa_message_id = $3 AND direction = 'outbound'`,
        [sent.key.id, params.sessionId, params.waMessageId]
      );
      updatedExisting = (upd.rowCount ?? 0) > 0;
    }

    if (!updatedExisting) {
      await this.pool.query(
        `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
         VALUES ($1, $2, $3, $4, 'outbound', $5)
         ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
        [params.userId, params.sessionId, remoteJid, resolvedWaId, params.text]
      );
    }

    return { waMessageId: resolvedWaId, remoteJid };
  }

  async pauseSession(sessionId: string, userId?: string, reason?: string) {
    if (userId) {
      const owns = await this.verifyOwnership(userId, sessionId);
      if (!owns) {
        throw new Error('Forbidden: WhatsApp session ownership check failed');
      }
    }

    this.manualDisconnects.add(sessionId);
    this.desiredSessions.delete(sessionId);
    this.reconnectAttempts.delete(sessionId);
    this.badSessionStrikes.delete(sessionId);
    this.stopLocal(sessionId);

    await this.pool.query(
      `UPDATE bot_connections
       SET status = 'disconnected',
           qr_code = NULL,
           qr_expires_at = NULL,
           pairing_code = NULL,
           pairing_code_expires_at = NULL,
           last_error = $1,
           updated_at = NOW()
       WHERE session_id = $2`,
      [reason?.trim() || 'Account suspended by administrator', sessionId]
    );
  }

  async disconnectSession(sessionId: string, userId?: string) {
    if (userId) {
      const owns = await this.verifyOwnership(userId, sessionId);
      if (!owns) {
        throw new Error('Forbidden: WhatsApp session ownership check failed');
      }
    }

    this.manualDisconnects.add(sessionId);
    this.desiredSessions.delete(sessionId);
    this.reconnectAttempts.delete(sessionId);
    this.badSessionStrikes.delete(sessionId);
    const sock = this.sockets.get(sessionId);
    this.stopLocal(sessionId);

    if (sock) {
      try {
        await Promise.race([sock.logout(), new Promise((resolve) => setTimeout(resolve, 4000))]);
      } catch {
        // ignore logout error if socket already closed
      }
    }
    const { clearAll } = await useNeonAuthState(this.pool, sessionId);
    await clearAll();
  }

  async restoreActiveSessions() {
    await this.resolveWaVersion().catch(() => {});
    const res = await this.pool.query<{
      user_id: string;
      session_id: string;
      phone_number: string | null;
      connection_method: 'pairing_code' | 'qr' | null;
    }>(ACTIVE_SESSIONS_QUERY);

    const rows = res.rows;
    recordWorkerActivity({
      category: 'whatsapp',
      summary: `Restoring ${rows.length} persistent WhatsApp session(s)`,
      detail: `Concurrency pool size: ${RESTORE_CONCURRENCY}`,
      ok: true,
    });
    if (rows.length === 0) return;

    let cursor = 0;
    const workerCount = Math.min(RESTORE_CONCURRENCY, rows.length);
    const workers = Array.from({ length: workerCount }, async (_, workerIdx) => {
      if (workerIdx > 0) {
        await new Promise((r) => setTimeout(r, workerIdx * 25));
      }
      while (!this.shuttingDown) {
        const idx = cursor;
        cursor += 1;
        if (idx >= rows.length) break;
        const row = rows[idx];
        const baseParams: Omit<SessionStartParams, 'freshAuth' | 'waitForCodeMs'> = {
          userId: row.user_id,
          sessionId: row.session_id,
          method: row.connection_method === 'qr' ? 'qr' : 'pairing_code',
          phoneNumber: row.phone_number ?? undefined,
        };
        this.desiredSessions.set(row.session_id, baseParams);
        try {
          await this.startSession({
            ...baseParams,
            freshAuth: false,
            waitForCodeMs: 0,
          });
        } catch (err) {
          logger.error({ err, sessionId: row.session_id }, 'Failed to restore WhatsApp session on boot; scheduling retry');
          this.scheduleReconnect(baseParams, 5000);
        }
      }
    });

    await Promise.allSettled(workers);
  }

  async shutdownAll() {
    this.shuttingDown = true;
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    for (const sessionId of [...this.desiredSessions.keys(), ...this.sockets.keys()]) {
      this.manualDisconnects.add(sessionId);
      this.stopLocal(sessionId);
    }
  }

  private stopLocal(sessionId: string) {
    const timer = this.timers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(sessionId);
    }
    this.sessionStartedAt.delete(sessionId);
    this.lastPresencePing.delete(sessionId);
    this.lastPreKeyCheck.delete(sessionId);
    const existing = this.sockets.get(sessionId);
    if (existing) {
      this.sockets.delete(sessionId);
      try {
        existing.end(undefined);
      } catch {
        // ignore
      }
    }
  }
}
