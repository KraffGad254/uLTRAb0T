import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { downloadMediaMessage, jidNormalizedUser } from '@whiskeysockets/baileys';
import pino from 'pino';
import { resolveLogLevel } from '../lib/logger.js';
import { sanitizeShortText } from './behavior-store.js';
import {
  findContactForUserByQuery,
  formatIdentityDisplay,
  normalizePhoneJid,
  resolveIdentity,
  updateContactPreferences,
  type StatusWatchMode,
} from './identity-resolver.js';
import { recordWorkerActivity } from './worker-activity.js';
import { publishWorkerEvent } from './ws-hub.js';

const logger = pino({ level: resolveLogLevel() });

export type StatusMonitorMode = 'all' | 'selected' | 'exclude';
export type StatusMediaType = 'text' | 'image' | 'video' | 'audio';

export interface StatusPreferences {
  userId: string;
  enabled: boolean;
  monitorMode: StatusMonitorMode;
  autoDownloadToOwner: boolean;
  notifyOnStatus: boolean;
  filterImages: boolean;
  filterVideos: boolean;
  filterTexts: boolean;
  watchedJids: string[];
  excludedJids: string[];
  updatedAt: string;
}

export interface StatusItemRecord {
  id: string;
  userId: string;
  sessionId: string;
  statusWaId: string;
  senderRawJid: string;
  senderResolvedJid: string | null;
  senderLidJid: string | null;
  senderPhoneNumber: string | null;
  senderName: string | null;
  senderDisplay: string;
  mediaType: StatusMediaType;
  textContent: string | null;
  caption: string | null;
  mimetype: string | null;
  fileLength: number | null;
  downloadedToOwner: boolean;
  notifiedOwner: boolean;
  postedAt: string;
  expiresAt: string;
  isExpired: boolean;
}

const VALID_MODES = new Set<StatusMonitorMode>(['all', 'selected', 'exclude']);

export function isStatusViewOnceProtected(rawMessage: WAMessage): boolean {
  if ((rawMessage.key as { isViewOnce?: boolean } | undefined)?.isViewOnce) return true;
  const m = rawMessage.message;
  if (!m) return false;
  if (m.viewOnceMessage || m.viewOnceMessageV2 || m.viewOnceMessageV2Extension) return true;
  if (m.imageMessage?.viewOnce || m.videoMessage?.viewOnce || m.audioMessage?.viewOnce) return true;
  if (m.ephemeralMessage?.message) {
    const inner = m.ephemeralMessage.message;
    if (inner.viewOnceMessage || inner.viewOnceMessageV2 || inner.viewOnceMessageV2Extension) return true;
    if (inner.imageMessage?.viewOnce || inner.videoMessage?.viewOnce || inner.audioMessage?.viewOnce) return true;
  }
  return false;
}

function sanitizeJidArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = typeof item === 'string' ? item.trim() : '';
    if (!clean || clean.length > 100) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
    if (out.length >= 300) break;
  }
  return out;
}

function mapPrefsRow(userId: string, row?: Record<string, unknown>): StatusPreferences {
  const modeRaw = String(row?.monitor_mode || 'all');
  return {
    userId,
    enabled: row?.enabled !== undefined ? Boolean(row.enabled) : true,
    monitorMode: VALID_MODES.has(modeRaw as StatusMonitorMode) ? (modeRaw as StatusMonitorMode) : 'all',
    autoDownloadToOwner: Boolean(row?.auto_download_to_owner ?? false),
    notifyOnStatus: Boolean(row?.notify_on_status ?? false),
    filterImages: row?.filter_images !== undefined ? Boolean(row.filter_images) : true,
    filterVideos: row?.filter_videos !== undefined ? Boolean(row.filter_videos) : true,
    filterTexts: row?.filter_texts !== undefined ? Boolean(row.filter_texts) : true,
    watchedJids: sanitizeJidArray(row?.watched_jids),
    excludedJids: sanitizeJidArray(row?.excluded_jids),
    updatedAt: row?.updated_at ? new Date(String(row.updated_at)).toISOString() : new Date().toISOString(),
  };
}

export async function getStatusPreferences(pool: Pool, userId: string): Promise<StatusPreferences> {
  const res = await pool
    .query<Record<string, unknown>>(`SELECT * FROM whatsapp_status_preferences WHERE user_id = $1 LIMIT 1`, [userId])
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
  if (!res.rows[0]) {
    await pool
      .query(`INSERT INTO whatsapp_status_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [userId])
      .catch(() => {});
    return mapPrefsRow(userId);
  }
  return mapPrefsRow(userId, res.rows[0]);
}

export async function saveStatusPreferences(
  pool: Pool,
  userId: string,
  patch: Record<string, unknown>
): Promise<{ ok: true; preferences: StatusPreferences } | { ok: false; error: string }> {
  const current = await getStatusPreferences(pool, userId);
  const next: StatusPreferences = { ...current };

  if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
  if (patch.monitorMode !== undefined) {
    const m = String(patch.monitorMode).trim();
    if (!VALID_MODES.has(m as StatusMonitorMode)) {
      return { ok: false, error: 'monitorMode must be all, selected, or exclude.' };
    }
    next.monitorMode = m as StatusMonitorMode;
  }
  if (patch.autoDownloadToOwner !== undefined) next.autoDownloadToOwner = Boolean(patch.autoDownloadToOwner);
  if (patch.notifyOnStatus !== undefined) next.notifyOnStatus = Boolean(patch.notifyOnStatus);
  if (patch.filterImages !== undefined) next.filterImages = Boolean(patch.filterImages);
  if (patch.filterVideos !== undefined) next.filterVideos = Boolean(patch.filterVideos);
  if (patch.filterTexts !== undefined) next.filterTexts = Boolean(patch.filterTexts);
  if (patch.watchedJids !== undefined) next.watchedJids = sanitizeJidArray(patch.watchedJids);
  if (patch.excludedJids !== undefined) next.excludedJids = sanitizeJidArray(patch.excludedJids);

  const res = await pool.query<Record<string, unknown>>(
    `INSERT INTO whatsapp_status_preferences (
       user_id, enabled, monitor_mode, auto_download_to_owner, notify_on_status,
       filter_images, filter_videos, filter_texts, watched_jids, excluded_jids, updated_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       enabled = EXCLUDED.enabled,
       monitor_mode = EXCLUDED.monitor_mode,
       auto_download_to_owner = EXCLUDED.auto_download_to_owner,
       notify_on_status = EXCLUDED.notify_on_status,
       filter_images = EXCLUDED.filter_images,
       filter_videos = EXCLUDED.filter_videos,
       filter_texts = EXCLUDED.filter_texts,
       watched_jids = EXCLUDED.watched_jids,
       excluded_jids = EXCLUDED.excluded_jids,
       updated_at = NOW()
     RETURNING *`,
    [
      userId,
      next.enabled,
      next.monitorMode,
      next.autoDownloadToOwner,
      next.notifyOnStatus,
      next.filterImages,
      next.filterVideos,
      next.filterTexts,
      JSON.stringify(next.watchedJids),
      JSON.stringify(next.excludedJids),
    ]
  );

  const saved = mapPrefsRow(userId, res.rows[0]);
  publishWorkerEvent({
    type: 'settings.updated',
    userId,
    payload: { statusPreferences: saved },
  });
  return { ok: true, preferences: saved };
}

export function isStatusEligible(
  prefs: StatusPreferences,
  contactWatchMode: StatusWatchMode,
  senderKeys: string[],
  mediaType: StatusMediaType
): boolean {
  if (!prefs.enabled) return false;

  if (mediaType === 'image' && !prefs.filterImages) return false;
  if (mediaType === 'video' && !prefs.filterVideos) return false;
  if ((mediaType === 'text' || mediaType === 'audio') && !prefs.filterTexts) return false;

  const isExplicitExcluded =
    contactWatchMode === 'exclude' || senderKeys.some((k) => prefs.excludedJids.includes(k));
  if (isExplicitExcluded) return false;

  const isExplicitWatched =
    contactWatchMode === 'watch' || senderKeys.some((k) => prefs.watchedJids.includes(k));

  if (prefs.monitorMode === 'selected') {
    return isExplicitWatched;
  }
  return true;
}

function mapStatusRow(r: Record<string, unknown>): StatusItemRecord {
  const mediaRaw = String(r.media_type || 'text');
  const mediaType: StatusMediaType =
    mediaRaw === 'image' || mediaRaw === 'video' || mediaRaw === 'audio' ? mediaRaw : 'text';
  const expiresAtDate = new Date(String(r.expires_at));
  const canonical = String(r.sender_resolved_jid || r.sender_lid_jid || r.sender_raw_jid || '');
  return {
    id: String(r.id),
    userId: String(r.user_id),
    sessionId: String(r.session_id),
    statusWaId: String(r.status_wa_id),
    senderRawJid: String(r.sender_raw_jid),
    senderResolvedJid: r.sender_resolved_jid ? String(r.sender_resolved_jid) : null,
    senderLidJid: r.sender_lid_jid ? String(r.sender_lid_jid) : null,
    senderPhoneNumber: r.sender_phone_number ? String(r.sender_phone_number) : null,
    senderName: r.sender_name ? String(r.sender_name) : null,
    senderDisplay: formatIdentityDisplay({
      displayName: r.sender_name ? String(r.sender_name) : null,
      phoneNumber: r.sender_phone_number ? String(r.sender_phone_number) : null,
      canonicalJid: canonical,
      lidJid: r.sender_lid_jid ? String(r.sender_lid_jid) : null,
      isGroup: false,
    }),
    mediaType,
    textContent: r.text_content ? String(r.text_content) : null,
    caption: r.caption ? String(r.caption) : null,
    mimetype: r.mimetype ? String(r.mimetype) : null,
    fileLength: r.file_length !== null && r.file_length !== undefined ? Number(r.file_length) : null,
    downloadedToOwner: Boolean(r.downloaded_to_owner),
    notifiedOwner: Boolean(r.notified_owner),
    postedAt: new Date(String(r.posted_at)).toISOString(),
    expiresAt: expiresAtDate.toISOString(),
    isExpired: expiresAtDate.getTime() <= Date.now(),
  };
}

function getOwnerSelfJid(sock: WASocket): string | null {
  const raw = sock.user?.id;
  if (!raw) return null;
  const pn = normalizePhoneJid(raw);
  if (pn) return pn;
  try {
    return jidNormalizedUser(raw);
  } catch {
    return null;
  }
}

export async function ingestStatusMessage(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    message: WAMessage;
    mediaType: StatusMediaType;
    textContent?: string | null;
    caption?: string | null;
    mimetype?: string | null;
    fileLength?: number | null;
  }
): Promise<{ stored: boolean; reason?: string; status?: StatusItemRecord }> {
  // Strictly respect WhatsApp privacy controls: never process or bypass view-once statuses.
  if (isStatusViewOnceProtected(params.message)) {
    return { stored: false, reason: 'view_once_protected' };
  }

  const waId = params.message.key?.id?.trim();
  const participantRaw =
    params.message.key?.participant || params.message.key?.participantAlt || '';
  if (!waId || !participantRaw || participantRaw === 'status@broadcast') {
    return { stored: false, reason: 'missing_sender_or_id' };
  }

  const identity = await resolveIdentity(pool, {
    userId: params.userId,
    sessionId: params.sessionId,
    rawJid: participantRaw,
    altJid: params.message.key?.participantAlt,
    pushName: params.message.pushName,
    sock: params.sock,
    persist: true,
  });

  const contactRes = await pool
    .query<{ status_watch_mode: string }>(
      `SELECT status_watch_mode
       FROM whatsapp_contacts
       WHERE user_id = $1 AND (primary_jid = $2 OR ($3::text IS NOT NULL AND lid_jid = $3))
       LIMIT 1`,
      [params.userId, identity.canonicalJid, identity.lidJid]
    )
    .catch(() => ({ rows: [] as Array<{ status_watch_mode: string }> }));
  const contactWatch = (contactRes.rows[0]?.status_watch_mode || 'default') as StatusWatchMode;

  const prefs = await getStatusPreferences(pool, params.userId);
  const senderKeys = [
    identity.rawJid,
    identity.canonicalJid,
    identity.phoneJid || '',
    identity.lidJid || '',
  ].filter(Boolean);

  if (!isStatusEligible(prefs, contactWatch, senderKeys, params.mediaType)) {
    return { stored: false, reason: 'filtered_out' };
  }

  const tsSec = Number(params.message.messageTimestamp || 0);
  const postedAt =
    Number.isFinite(tsSec) && tsSec > 1_000_000_000
      ? new Date(tsSec * 1000)
      : new Date();
  const expiresAt = new Date(postedAt.getTime() + 24 * 60 * 60 * 1000);

  let rawMessageJson: string | null = null;
  try {
    rawMessageJson = JSON.stringify({
      key: params.message.key,
      message: params.message.message,
      messageTimestamp: params.message.messageTimestamp,
      pushName: params.message.pushName,
    });
    if (rawMessageJson.length > 180_000) rawMessageJson = null;
  } catch {
    rawMessageJson = null;
  }

  const id = crypto.randomUUID();
  const insertRes = await pool.query<Record<string, unknown>>(
    `INSERT INTO whatsapp_status_items (
       id, user_id, session_id, status_wa_id, sender_raw_jid, sender_resolved_jid,
       sender_lid_jid, sender_phone_number, sender_name, media_type, text_content, caption,
       mimetype, file_length, raw_message_json, posted_at, expires_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17)
     ON CONFLICT (session_id, status_wa_id) DO NOTHING
     RETURNING *`,
    [
      id,
      params.userId,
      params.sessionId,
      waId,
      identity.rawJid,
      identity.phoneJid,
      identity.lidJid,
      identity.phoneNumber,
      identity.displayName,
      params.mediaType,
      params.textContent ? sanitizeShortText(params.textContent, 1000) : null,
      params.caption ? sanitizeShortText(params.caption, 800) : null,
      params.mimetype ? sanitizeShortText(params.mimetype, 100) : null,
      params.fileLength ?? null,
      rawMessageJson,
      postedAt,
      expiresAt,
    ]
  );

  if (!insertRes.rows[0]) {
    return { stored: false, reason: 'duplicate' };
  }

  const item = mapStatusRow(insertRes.rows[0]);
  recordWorkerActivity({
    category: 'whatsapp',
    summary: `Status (${item.mediaType}) from ${item.senderDisplay}`,
    detail: (item.caption || item.textContent || item.mimetype || '').slice(0, 100),
    ok: true,
  });
  publishWorkerEvent({
    type: 'status.received',
    userId: params.userId,
    sessionId: params.sessionId,
    payload: { status: item },
  });

  if (prefs.autoDownloadToOwner && !item.isExpired) {
    await deliverStatusToOwnerChat(pool, {
      sock: params.sock,
      userId: params.userId,
      sessionId: params.sessionId,
      statusItem: item,
      rawWaMessage: params.message,
    }).catch(() => {});
  } else if (prefs.notifyOnStatus && !item.isExpired) {
    const ownerJid = getOwnerSelfJid(params.sock);
    if (ownerJid) {
      const preview = item.caption || item.textContent || `(${item.mediaType} status)`;
      const msg = `👁️ *Status Update*\n*From:* ${item.senderDisplay}\n*Type:* ${item.mediaType.toUpperCase()}\n*Preview:* ${preview.slice(0, 260)}`;
      await params.sock.sendMessage(ownerJid, { text: msg }).catch(() => {});
      await pool
        .query(`UPDATE whatsapp_status_items SET notified_owner = true WHERE id = $1`, [item.id])
        .catch(() => {});
    }
  }

  return { stored: true, status: item };
}

export async function deliverStatusToOwnerChat(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    statusItem: StatusItemRecord;
    rawWaMessage?: WAMessage;
  }
): Promise<{ ok: boolean; error?: string }> {
  const ownerJid = getOwnerSelfJid(params.sock);
  if (!ownerJid) {
    return { ok: false, error: 'Owner WhatsApp account JID is not ready yet.' };
  }
  if (params.statusItem.isExpired) {
    return { ok: false, error: 'This status has expired (older than 24 hours).' };
  }

  let waMessage = params.rawWaMessage;
  if (!waMessage) {
    const rawRes = await pool
      .query<{ raw_message_json: unknown }>(
        `SELECT raw_message_json FROM whatsapp_status_items WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [params.statusItem.id, params.userId]
      )
      .catch(() => ({ rows: [] as Array<{ raw_message_json: unknown }> }));
    if (rawRes.rows[0]?.raw_message_json && typeof rawRes.rows[0].raw_message_json === 'object') {
      waMessage = rawRes.rows[0].raw_message_json as WAMessage;
    }
  }

  if (waMessage && isStatusViewOnceProtected(waMessage)) {
    return { ok: false, error: 'View-once status content cannot be downloaded.' };
  }

  const attribution = `📥 *Saved Status*\n*From:* ${params.statusItem.senderDisplay}\n*Posted:* ${new Date(params.statusItem.postedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;

  if (params.statusItem.mediaType === 'text') {
    const body = `${attribution}\n\n${params.statusItem.textContent || ''}`.trim();
    await params.sock.sendMessage(ownerJid, { text: body });
  } else {
    if (!waMessage?.message) {
      return { ok: false, error: 'Original media payload is no longer available for download.' };
    }
    const maxAllowed = 16 * 1024 * 1024;
    if (params.statusItem.fileLength && params.statusItem.fileLength > maxAllowed) {
      return { ok: false, error: 'Status media exceeds the 16MB safety limit.' };
    }
    let buf: Buffer;
    try {
      buf = await downloadMediaMessage(
        waMessage,
        'buffer',
        {},
        {
          logger: logger.child({ sessionId: params.sessionId }, { level: 'fatal' }),
          reuploadRequest: params.sock.updateMediaMessage,
        }
      );
    } catch {
      return { ok: false, error: 'Could not download status media from WhatsApp (media may have expired).' };
    }
    if (!buf || buf.length === 0 || buf.length > maxAllowed) {
      return { ok: false, error: 'Downloaded status media was empty or exceeded 16MB.' };
    }
    const caption = params.statusItem.caption ? `${attribution}\n\n${params.statusItem.caption}` : attribution;
    if (params.statusItem.mediaType === 'image') {
      await params.sock.sendMessage(ownerJid, {
        image: buf,
        mimetype: params.statusItem.mimetype || 'image/jpeg',
        caption,
      });
    } else if (params.statusItem.mediaType === 'video') {
      await params.sock.sendMessage(ownerJid, {
        video: buf,
        mimetype: params.statusItem.mimetype || 'video/mp4',
        caption,
      });
    } else {
      await params.sock.sendMessage(ownerJid, {
        audio: buf,
        mimetype: params.statusItem.mimetype || 'audio/ogg; codecs=opus',
      });
    }
  }

  await pool
    .query(`UPDATE whatsapp_status_items SET downloaded_to_owner = true WHERE id = $1`, [params.statusItem.id])
    .catch(() => {});
  return { ok: true };
}

export async function listStatuses(
  pool: Pool,
  params: {
    userId?: string;
    mediaType?: StatusMediaType;
    contactQuery?: string;
    includeExpired?: boolean;
    limit?: number;
    offset?: number;
  }
): Promise<{ statuses: StatusItemRecord[]; total: number }> {
  const where: string[] = [];
  const vals: unknown[] = [];

  if (params.userId) {
    vals.push(params.userId);
    where.push(`user_id = $${vals.length}`);
  }
  if (!params.includeExpired) {
    where.push(`expires_at > NOW()`);
  }
  if (params.mediaType) {
    vals.push(params.mediaType);
    where.push(`media_type = $${vals.length}`);
  }
  if (params.contactQuery?.trim()) {
    vals.push(`%${params.contactQuery.trim().toLowerCase()}%`);
    const i = vals.length;
    where.push(
      `(LOWER(COALESCE(sender_name, '')) LIKE $${i}
        OR LOWER(COALESCE(sender_phone_number, '')) LIKE $${i}
        OR LOWER(COALESCE(sender_resolved_jid, sender_raw_jid)) LIKE $${i})`
    );
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.max(1, Math.min(100, Math.floor(params.limit ?? 40)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));

  const [rowsRes, totalRes] = await Promise.all([
    pool.query<Record<string, unknown>>(
      `SELECT id, user_id, session_id, status_wa_id, sender_raw_jid, sender_resolved_jid,
              sender_lid_jid, sender_phone_number, sender_name, media_type, text_content, caption,
              mimetype, file_length, downloaded_to_owner, notified_owner, posted_at, expires_at
       FROM whatsapp_status_items
       ${whereSql}
       ORDER BY posted_at DESC
       LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}`,
      [...vals, limit, offset]
    ),
    pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM whatsapp_status_items ${whereSql}`, vals),
  ]);

  return {
    statuses: rowsRes.rows.map(mapStatusRow),
    total: Number(totalRes.rows[0]?.total) || 0,
  };
}

export async function getStatusItemById(
  pool: Pool,
  userId: string | undefined,
  id: string
): Promise<StatusItemRecord | null> {
  const res = userId
    ? await pool.query<Record<string, unknown>>(
        `SELECT * FROM whatsapp_status_items WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [id, userId]
      )
    : await pool.query<Record<string, unknown>>(`SELECT * FROM whatsapp_status_items WHERE id = $1 LIMIT 1`, [id]);
  return res.rows[0] ? mapStatusRow(res.rows[0]) : null;
}

export async function purgeExpiredStatuses(pool: Pool): Promise<number> {
  const res = await pool
    .query(`DELETE FROM whatsapp_status_items WHERE expires_at <= NOW() - INTERVAL '6 hours'`)
    .catch(() => ({ rowCount: 0 }));
  return res.rowCount ?? 0;
}

export async function handleStatusCommand(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    argsText: string;
    prefix: string;
  }
): Promise<string> {
  const p = params.prefix;
  const cleanArgs = params.argsText.trim();
  const [subRaw, ...restParts] = cleanArgs.split(/\s+/).filter(Boolean);
  const sub = (subRaw || '').toLowerCase();
  const rest = restParts.join(' ').trim();

  const prefs = await getStatusPreferences(pool, params.userId);

  if (!sub || sub === 'help') {
    const active = await listStatuses(pool, { userId: params.userId, limit: 5 });
    return [
      `*Status Viewer* (${prefs.enabled ? 'Active' : 'Disabled'} · Mode: ${prefs.monitorMode})`,
      `Active statuses (last 24h): ${active.total}`,
      `Auto-download to owner chat: ${prefs.autoDownloadToOwner ? 'ON' : 'OFF'}`,
      '',
      `Commands:`,
      `• *${p}status list [image|video|text]* — View recent active statuses`,
      `• *${p}status dl <number>* — Download item # from list to your chat`,
      `• *${p}status watch <name|phone>* — Monitor specific contact`,
      `• *${p}status unwatch <name|phone>* — Exclude contact from monitoring`,
      `• *${p}status all* — Monitor all contacts (except excluded)`,
      `• *${p}status downloads on|off* — Toggle auto-download to owner`,
      `• *${p}status notify on|off* — Toggle status alerts`,
      `• *${p}status filter <images|videos|texts> on|off*`,
      `• *${p}status settings* — Show full Status Viewer settings`,
    ].join('\n');
  }

  if (sub === 'settings') {
    const watchedRes = await pool
      .query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM whatsapp_contacts WHERE user_id = $1 AND status_watch_mode = 'watch'`,
        [params.userId]
      )
      .catch(() => ({ rows: [{ cnt: '0' }] }));
    const excludedRes = await pool
      .query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM whatsapp_contacts WHERE user_id = $1 AND status_watch_mode = 'exclude'`,
        [params.userId]
      )
      .catch(() => ({ rows: [{ cnt: '0' }] }));

    return [
      `*Status Viewer Settings*`,
      `• Enabled: ${prefs.enabled ? 'ON' : 'OFF'}`,
      `• Mode: ${prefs.monitorMode}`,
      `• Auto-download to owner chat: ${prefs.autoDownloadToOwner ? 'ON' : 'OFF'}`,
      `• Status alerts: ${prefs.notifyOnStatus ? 'ON' : 'OFF'}`,
      `• Filters: Images=${prefs.filterImages ? 'ON' : 'OFF'} · Videos=${prefs.filterVideos ? 'ON' : 'OFF'} · Text=${prefs.filterTexts ? 'ON' : 'OFF'}`,
      `• Watched contacts: ${watchedRes.rows[0]?.cnt || '0'}`,
      `• Excluded contacts: ${excludedRes.rows[0]?.cnt || '0'}`,
    ].join('\n');
  }

  if (sub === 'list') {
    const mediaFilter =
      rest === 'image' || rest === 'images'
        ? 'image'
        : rest === 'video' || rest === 'videos'
          ? 'video'
          : rest === 'text' || rest === 'texts'
            ? 'text'
            : undefined;
    const { statuses, total } = await listStatuses(pool, {
      userId: params.userId,
      mediaType: mediaFilter,
      limit: 10,
    });
    if (statuses.length === 0) {
      return `No active ${mediaFilter ? `${mediaFilter} ` : ''}statuses found from monitored contacts in the last 24h.`;
    }
    const lines = statuses.map((s, idx) => {
      const agoMin = Math.max(1, Math.floor((Date.now() - Date.parse(s.postedAt)) / 60_000));
      const when = agoMin < 60 ? `${agoMin}m ago` : `${Math.floor(agoMin / 60)}h ago`;
      const preview = s.caption || s.textContent || `(${s.mediaType})`;
      return `${idx + 1}. *${s.senderDisplay}* [${s.mediaType}] (${when})\n   ${preview.slice(0, 75)}${s.downloadedToOwner ? ' ✓saved' : ''}`;
    });
    return `*Recent Statuses (${total} active)*\n${lines.join('\n')}\n\nSend *${p}status dl 1* to save item #1 into your chat.`;
  }

  if (sub === 'dl' || sub === 'download') {
    const idx = Number(rest);
    const { statuses } = await listStatuses(pool, { userId: params.userId, limit: 20 });
    const target =
      Number.isInteger(idx) && idx >= 1 && idx <= statuses.length
        ? statuses[idx - 1]
        : statuses.find((s) => s.id === rest);
    if (!target) {
      return `Status item not found. Run *${p}status list* first and specify a valid number (e.g. *${p}status dl 1*).`;
    }
    const out = await deliverStatusToOwnerChat(pool, {
      sock: params.sock,
      userId: params.userId,
      sessionId: params.sessionId,
      statusItem: target,
    });
    return out.ok
      ? `✅ Sent status from *${target.senderDisplay}* to your WhatsApp chat.`
      : `❌ Could not download status: ${out.error || 'unknown error'}`;
  }

  if (sub === 'all') {
    await saveStatusPreferences(pool, params.userId, { enabled: true, monitorMode: 'all' });
    return `✅ Status Viewer set to monitor *all contacts* (excluded contacts remain skipped).`;
  }

  if (sub === 'downloads') {
    if (rest.toLowerCase() === 'on' || rest.toLowerCase() === 'off') {
      const enabled = rest.toLowerCase() === 'on';
      await saveStatusPreferences(pool, params.userId, { autoDownloadToOwner: enabled });
      return `✅ Status auto-download to owner chat turned *${enabled ? 'ON' : 'OFF'}*.`;
    }
    return `Usage: *${p}status downloads on* or *${p}status downloads off*`;
  }

  if (sub === 'notify') {
    if (rest.toLowerCase() === 'on' || rest.toLowerCase() === 'off') {
      const enabled = rest.toLowerCase() === 'on';
      await saveStatusPreferences(pool, params.userId, { notifyOnStatus: enabled });
      return `✅ Status notifications turned *${enabled ? 'ON' : 'OFF'}*.`;
    }
    return `Usage: *${p}status notify on* or *${p}status notify off*`;
  }

  if (sub === 'filter') {
    const [kindRaw, stateRaw] = rest.toLowerCase().split(/\s+/);
    if (!['images', 'videos', 'texts'].includes(kindRaw || '') || !['on', 'off'].includes(stateRaw || '')) {
      return `Usage: *${p}status filter <images|videos|texts> <on|off>*`;
    }
    const val = stateRaw === 'on';
    const patch =
      kindRaw === 'images'
        ? { filterImages: val }
        : kindRaw === 'videos'
          ? { filterVideos: val }
          : { filterTexts: val };
    await saveStatusPreferences(pool, params.userId, patch);
    return `✅ Status ${kindRaw} filter turned *${val ? 'ON' : 'OFF'}*.`;
  }

  if (sub === 'watch' || sub === 'unwatch') {
    if (!rest) {
      return `Usage: *${p}status ${sub} <contact name or phone number>*`;
    }
    const contact = await findContactForUserByQuery(pool, params.userId, rest);
    if (!contact) {
      return `No synced contact matched "${rest}". Send *${p}contacts* or wait for WhatsApp contact sync.`;
    }
    const mode: StatusWatchMode = sub === 'watch' ? 'watch' : 'exclude';
    await updateContactPreferences(pool, {
      userId: params.userId,
      idOrJid: contact.id,
      statusWatchMode: mode,
    });

    const watchedSet = new Set(prefs.watchedJids);
    const excludedSet = new Set(prefs.excludedJids);
    if (mode === 'watch') {
      watchedSet.add(contact.primaryJid);
      excludedSet.delete(contact.primaryJid);
    } else {
      excludedSet.add(contact.primaryJid);
      watchedSet.delete(contact.primaryJid);
    }
    await saveStatusPreferences(pool, params.userId, {
      watchedJids: Array.from(watchedSet),
      excludedJids: Array.from(excludedSet),
      ...(mode === 'watch' && restParts[0] ? {} : {}),
    });

    const label = formatIdentityDisplay({
      displayName: contact.displayName || contact.notifyName,
      phoneNumber: contact.phoneNumber,
      canonicalJid: contact.primaryJid,
      lidJid: contact.lidJid,
    });
    return mode === 'watch'
      ? `✅ Now monitoring statuses from *${label}*.\nTip: Send *${p}status mode selected* if you want ONLY watched contacts monitored.`
      : `✅ Excluded *${label}* from Status Viewer.`;
  }

  if (sub === 'mode' && (rest === 'all' || rest === 'selected' || rest === 'exclude')) {
    await saveStatusPreferences(pool, params.userId, { monitorMode: rest });
    return `✅ Status monitor mode updated to *${rest}*.`;
  }

  return `Unknown subcommand "${sub}". Send *${p}status* for Status Viewer commands.`;
}
