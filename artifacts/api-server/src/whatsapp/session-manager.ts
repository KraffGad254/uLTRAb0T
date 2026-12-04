import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  proto,
  WASocket,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import type { Pool } from 'pg';
import { resolveLogLevel } from '../lib/logger.js';
import { useNeonAuthState } from './neon-auth-state.js';
import { generateClientAiReply } from './ai-router.js';

const logger = pino({ level: resolveLogLevel() });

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

export class WhatsAppSessionManager {
  private sockets = new Map<string, WASocket>();
  private timers = new Map<string, NodeJS.Timeout>();
  private manualDisconnects = new Set<string>();
  private reconnectAttempts = new Map<string, number>();
  private chatQueues = new Map<string, Promise<void>>();

  constructor(private readonly pool: Pool) {}

  activeSocketCount(): number {
    return this.sockets.size;
  }

  async verifyOwnership(userId: string, sessionId: string): Promise<boolean> {
    const res = await this.pool.query<{ user_id: string }>(
      `SELECT user_id::text AS user_id FROM bot_connections WHERE session_id = $1 LIMIT 1`,
      [sessionId]
    );
    return (res.rows[0]?.user_id ?? '').toLowerCase() === userId.trim().toLowerCase();
  }

  async startSession(params: {
    userId: string;
    sessionId: string;
    method: 'pairing_code' | 'qr';
    phoneNumber?: string;
    freshAuth?: boolean;
    waitForCodeMs?: number;
  }): Promise<{ pairingCode?: string; qr?: string }> {
    const owns = await this.verifyOwnership(params.userId, params.sessionId);
    if (!owns) {
      throw new Error('Forbidden: WhatsApp session ownership check failed');
    }

    this.manualDisconnects.delete(params.sessionId);
    this.stopLocal(params.sessionId);

    if (params.freshAuth) {
      await this.pool.query(`DELETE FROM whatsapp_auth_keys WHERE session_id = $1`, [params.sessionId]);
      await this.pool.query(
        `UPDATE bot_connections SET encrypted_creds = NULL, updated_at = NOW() WHERE session_id = $1`,
        [params.sessionId]
      );
      this.reconnectAttempts.delete(params.sessionId);
    }

    const normalizedPhone = normalizeWhatsAppPhone(params.phoneNumber);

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
    const { version } = await fetchLatestBaileysVersion({ signal: AbortSignal.timeout(4000) } as RequestInit);
    const baileysLogger = logger.child({ sessionId: params.sessionId }, { level: 'fatal' });

    const sock = makeWASocket({
      version,
      logger: baileysLogger,
      browser: Browsers.ubuntu('Chrome'),
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });

    this.sockets.set(params.sessionId, sock);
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
      void saveCreds().catch((err) => {
        logger.error({ err, sessionId: params.sessionId }, 'Failed to persist creds');
      });
    });

    sock.ev.on('connection.update', async (update) => {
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
          await this.pool.query(
            `UPDATE bot_connections SET status = 'error', last_error = $1, updated_at = NOW() WHERE session_id = $2`,
            [err instanceof Error ? err.message : 'Failed to request pairing code', params.sessionId]
          );
          finishWait({});
        }
      } else if (params.method === 'qr' && qr) {
        await this.pool.query(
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
        );
        finishWait({ qr });
      }

      if (connection === 'open') {
        await flushSaves();
        this.reconnectAttempts.delete(params.sessionId);
        const linkedPhone = normalizeBareJid(sock.user?.id) || params.phoneNumber || null;
        const accountMeta = JSON.stringify({
          accountName: sock.user?.name || null,
          accountJid: sock.user?.id || null,
        });

        await this.pool.query(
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
        );

        await this.pool.query(
          `UPDATE subscriptions
           SET status = 'trialing',
               trial_started_at = NOW(),
               trial_ends_at = NOW() + interval '48 hours',
               updated_at = NOW()
           WHERE user_id = $1 AND status = 'pending_trial' AND trial_started_at IS NULL`,
          [params.userId]
        );
        finishWait({});
      }

      if (connection === 'close') {
        const boom = lastDisconnect?.error as Boom | undefined;
        const statusCode = boom?.output?.statusCode;
        const errMsg = boom?.message || '';

        if (statusCode === DisconnectReason.loggedOut) {
          await clearAll();
          await this.pool.query(
            `UPDATE bot_connections
             SET status = 'disconnected',
                 last_error = 'WhatsApp device was logged out. Click Connect WhatsApp to link again.',
                 updated_at = NOW()
             WHERE session_id = $1`,
            [params.sessionId]
          );
          this.sockets.delete(params.sessionId);
          finishWait({});
          return;
        }

        if (statusCode === DisconnectReason.badSession || statusCode === DisconnectReason.multideviceMismatch) {
          await clearAll();
          await this.pool.query(
            `UPDATE bot_connections
             SET status = 'error',
                 last_error = 'WhatsApp session became invalid. Click Connect WhatsApp to pair a fresh device.',
                 updated_at = NOW()
             WHERE session_id = $1`,
            [params.sessionId]
          );
          this.sockets.delete(params.sessionId);
          finishWait({});
          return;
        }

        if (statusCode === DisconnectReason.connectionReplaced) {
          this.stopLocal(params.sessionId);
          await this.pool.query(
            `UPDATE bot_connections
             SET status = 'error',
                 last_error = 'Session replaced by another WhatsApp connection. Click Reconnect or Refresh QR code.',
                 updated_at = NOW()
             WHERE session_id = $1`,
            [params.sessionId]
          );
          finishWait({});
          return;
        }

        if (!state.creds.registered && (statusCode === DisconnectReason.timedOut || /qr refs/i.test(errMsg))) {
          this.stopLocal(params.sessionId);
          await this.pool.query(
            `UPDATE bot_connections
             SET status = 'error',
                 qr_code = NULL,
                 qr_expires_at = NULL,
                 pairing_code = NULL,
                 pairing_code_expires_at = NULL,
                 last_error = 'QR code expired before scanning. Click Refresh QR code to generate a new one.',
                 updated_at = NOW()
             WHERE session_id = $1`,
            [params.sessionId]
          );
          finishWait({});
          return;
        }

        await flushSaves();

        const attempt = this.reconnectAttempts.get(params.sessionId) ?? 0;
        if (statusCode !== DisconnectReason.restartRequired) {
          this.reconnectAttempts.set(params.sessionId, attempt + 1);
        }

        if (!state.creds.registered && statusCode !== DisconnectReason.restartRequired && attempt >= 3) {
          this.stopLocal(params.sessionId);
          await this.pool.query(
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
          );
          finishWait({});
          return;
        }

        this.stopLocal(params.sessionId);
        await this.pool.query(
          `UPDATE bot_connections SET status = 'reconnecting', updated_at = NOW() WHERE session_id = $1`,
          [params.sessionId]
        );

        const delayMs =
          statusCode === DisconnectReason.restartRequired
            ? 500
            : Math.min(30_000, 3000 * 2 ** Math.min(attempt, 4));

        const timer = setTimeout(() => {
          if (this.manualDisconnects.has(params.sessionId)) return;
          void this.startSession({
            ...params,
            freshAuth: false,
            waitForCodeMs: 0,
          }).catch(async (err) => {
            logger.error({ err, sessionId: params.sessionId }, 'WhatsApp session reconnect failed');
            await this.pool.query(
              `UPDATE bot_connections SET status = 'error', last_error = $1, updated_at = NOW() WHERE session_id = $2`,
              [err instanceof Error ? err.message : 'Reconnection failed', params.sessionId]
            );
          });
        }, delayMs);
        this.timers.set(params.sessionId, timer);
      }
    });

    sock.ev.on('messages.upsert', (event) => {
      if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
      if (event.type !== 'notify') return;

      const ownBareJid = normalizeBareJid(sock.user?.id);
      for (const m of event.messages) {
        const messageId = m.key.id;
        const remoteJid = m.key.remoteJid;
        if (!messageId || m.key.fromMe || !remoteJid) continue;
        if (
          remoteJid === 'status@broadcast' ||
          remoteJid.endsWith('@broadcast') ||
          remoteJid.endsWith('@newsletter')
        ) {
          continue;
        }
        if (ownBareJid && normalizeBareJid(remoteJid) === ownBareJid) continue;

        const extracted = extractIncomingMessage(m.message);
        if (extracted.kind === 'ignore') continue;

        this.enqueueChatWork(params.sessionId, remoteJid, async () => {
          if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
          await this.handleIncomingMessage({
            sock,
            userId: params.userId,
            sessionId: params.sessionId,
            remoteJid,
            messageId,
            extracted,
          });
        });
      }
    });

    return codePromise;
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
    const isGroup = params.remoteJid.endsWith('@g.us');

    if (params.extracted.kind === 'unsupported_media') {
      if (isGroup) return;

      const cfgRes = await this.pool.query<{ auto_reply_enabled: boolean; emergency_stop: boolean }>(
        `SELECT auto_reply_enabled, emergency_stop FROM bot_personalities WHERE user_id = $1 LIMIT 1`,
        [params.userId]
      );
      const cfg = cfgRes.rows[0];
      if (!cfg || !cfg.auto_reply_enabled || cfg.emergency_stop) return;

      const dedup = await this.pool.query(
        `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
         VALUES ($1, $2, $3, $4, 'inbound', $5)
         ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING
         RETURNING id`,
        [params.userId, params.sessionId, params.remoteJid, params.messageId, `[Unsupported ${params.extracted.mediaLabel}]`]
      );
      if (dedup.rowCount === 0) return;

      await this.pool.query(
        `UPDATE bot_connections SET last_activity_at = NOW(), updated_at = NOW() WHERE session_id = $1`,
        [params.sessionId]
      );

      const note = `Thanks for sending that ${params.extracted.mediaLabel}. I currently understand text messages best—please type what you need and I will assist right away.`;
      const sent = await params.sock.sendMessage(params.remoteJid, { text: note });
      const outId = sent?.key?.id || `out_${Date.now()}`;
      await this.pool.query(
        `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
         VALUES ($1, $2, $3, $4, 'outbound', $5)
         ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
        [params.userId, params.sessionId, params.remoteJid, outId, note]
      );
      return;
    }

    await this.pool.query(
      `UPDATE bot_connections SET last_activity_at = NOW(), updated_at = NOW() WHERE session_id = $1`,
      [params.sessionId]
    );

    const reply = await generateClientAiReply(this.pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      remoteJid: params.remoteJid,
      messageId: params.messageId,
      text: params.extracted.text,
    });

    const trimmed = reply?.trim();
    if (!trimmed) return;

    const sent = await params.sock.sendMessage(params.remoteJid, { text: trimmed });
    const outId = sent?.key?.id || `out_${Date.now()}`;
    await this.pool.query(
      `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
       VALUES ($1, $2, $3, $4, 'outbound', $5)
       ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
      [params.userId, params.sessionId, params.remoteJid, outId, trimmed]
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
    this.reconnectAttempts.delete(sessionId);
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
    const res = await this.pool.query<{
      user_id: string;
      session_id: string;
      phone_number: string | null;
      connection_method: 'pairing_code' | 'qr' | null;
    }>(
      `SELECT user_id, session_id, phone_number, connection_method
       FROM bot_connections
       WHERE status IN ('connected', 'reconnecting') AND encrypted_creds IS NOT NULL`
    );

    for (const row of res.rows) {
      try {
        await this.startSession({
          userId: row.user_id,
          sessionId: row.session_id,
          method: row.connection_method === 'qr' ? 'qr' : 'pairing_code',
          phoneNumber: row.phone_number ?? undefined,
          freshAuth: false,
          waitForCodeMs: 0,
        });
      } catch (err) {
        logger.error({ err, sessionId: row.session_id }, 'Failed to restore WhatsApp session on boot');
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  async shutdownAll() {
    for (const sessionId of [...this.sockets.keys()]) {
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
