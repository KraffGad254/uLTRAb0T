# Ultimate Bot v3.0.0 — Complete Worker + Vercel Platform Upgrade Guide

> **Scope & Truthfulness Note**
> This repository (`@workspace/api-server`) is the standalone **WhatsApp Worker & Admin Console** service.
> The separate **Vercel Next.js web application** lives outside this workspace.
> Every **Worker HTTP endpoint, WebSocket stream, Neon SQL migration, Baileys LID/Status/Menu module, and Admin Console update** documented here is implemented and verified in this repository.
> All **Vercel Next.js API routes, schema updates, HMAC helpers, WebSocket client hooks, and UI updates** below provide copy-pasteable, schema-accurate instructions to bring the separate Vercel repo into full `v3.0.0` alignment.

---

## 1. Executive Summary

The `v3.0.0` upgrade transforms the Ultimate Bot WhatsApp Worker into a reliable, multi-user automation engine and introduces an end-to-end authenticated bridge for the Vercel frontend:

- **Contact Identity & Baileys 7 `@lid` Resolution (`identity-resolver.ts`)**: Listens to `contacts.upsert`, `contacts.update`, `lid-mapping.update`, `messaging-history.set`, and `group-participants.update` plus `sock.signalRepository.lidMapping` to maintain real LID-to-phone mappings (`whatsapp_lid_mappings`, `whatsapp_contacts`), retroactively fixing stored records without **ever fabricating phone numbers** for unresolved `@lid` contacts.
- **Priority Status Viewer (`status-service.ts`)**: Captures eligible `status@broadcast` updates, respects per-contact watch/exclude preferences, filters `image`/`video`/`text`, expires items cleanly at 24h, downloads eligible status media to the owner's WhatsApp self-chat, and strictly **rejects view-once protected items**.
- **Interactive `.menu` & Modular Features (`menu-router.ts`, `feature-modules.ts`, `user-settings.ts`)**: Implements a 9-category interactive `.menu` with stateful `1–9` / `0` drilldown, per-user module toggles (`bot_user_settings`), group moderation (`welcome`, `goodbye`, `antilink`, `antispam`, `warn`, `kick`, `promote`, `demote`, `tagall`, `link`), native polls, scheduled messages (`bot_scheduled_messages`), safe recursive-descent `.calc`, Open-Meteo `.weather`, AI `.tr` translation, stickers, and owner-only `.status` / `.set` enforcement.
- **Live WebSockets + 31 Authenticated Worker Endpoints (`ws-hub.ts`, `index.ts`)**: Adds `/internal/ws` (HMAC-signed per-user stream) and `/admin/ws` alongside 11 new HMAC-authenticated `/internal/whatsapp/*` POST routes, per-IP rate limiting (`360 req/min`), atomic `FOR UPDATE SKIP LOCKED` retry/schedule sweeps, and a dedicated `/internal/whatsapp/channel/ensure` self-healing keep-on route.
- **Always-On Baileys Channel & Zero-Conflict Rolling Deploys (`worker-lease.ts`, `session-manager.ts`)**: Coordinates multi-replica handoffs via an atomic Neon leader lease (`worker_leader_lease`), checks live sockets every **2 minutes** (watchdog) and **3 minutes** (fleet keep-alive + self-ping), updates `bot_connections.last_activity_at` continuously, and never mislabels a rolling-deploy handoff as a fatal `440 connection_replaced` error.
- **Neon PostgreSQL Persistence (`platform-schema.ts`)**: Auto-creates idempotent tables on boot (`ensurePlatformTables`) using the **single shared Neon database** — ready for Vercel's Drizzle/Prisma/SQL layer to read and update.

---

## 2. Verified Worker HTTP & WebSocket Endpoints

### Public, Health & Admin UI Routes
| Method & Path | Auth | Purpose |
| :--- | :--- | :--- |
| `GET` / `HEAD /health` | Public | Verifies Neon (`SELECT 1`), returns `{ ok, service, version: "3.0.0", instanceId, leaderLeaseActive, alwaysOnline, database, activeSessions, connectedSessions, uptimeSec, keepAliveTriggered, keepAlive, capabilities, featureFlags }`. Supports `?keepalive=1` (debounced 60s). |
| `GET` / `HEAD /healthz` & `/readyz` | Public | Fast readiness probe returning `{ ok: true, service, alwaysOnline, database, uptimeSec }`. |
| `GET /login` | Public | Standalone Admin Console PIN sign-in & first-run PIN setup UI. |
| `GET /` | Admin Cookie | Full v3.0.0 Worker Operations Console (redirects `302` to `/login` if unauthenticated). |
| `GET /admin/ws` | Admin Cookie (WS Upgrade) | Real-time RFC 6455 WebSocket stream for the Admin Console. |
| `GET /internal/ws` | HMAC Query/Headers (WS Upgrade) | Real-time RFC 6455 WebSocket stream isolated to `userId` (and optional `sessionId`). |
| `GET /manifest.webmanifest`, `/service-worker.js`, `/pwa-*.png`, `/apple-touch-icon.png`, `/icon.svg` | Public | PWA manifest, offline shell caching worker, and generated PNG/SVG icons. |

### Complete List of 31 Authenticated Bridge Routes (`POST /internal/whatsapp/*`)

Every route below requires `Content-Type: application/json`, `X-Worker-Timestamp`, `X-Worker-Signature`, valid active `userId`, and (when `sessionId` is supplied/required) `verifyOwnership(userId, sessionId)`:

#### A. Session Lifecycle, Always-On & Telemetry
1. `POST /internal/whatsapp/connect` — `{ userId, sessionId, method: "pairing_code" | "qr", phoneNumber?, freshAuth?: true }`
2. `POST /internal/whatsapp/reconnect` — `{ userId, sessionId, method?, phoneNumber? }` (restores saved encrypted Neon auth state; rejects with `400` if unpaired)
3. `POST /internal/whatsapp/disconnect` — `{ sessionId, userId? }` (logs out Baileys socket & wipes Neon credentials)
4. `POST /internal/whatsapp/pause` — `{ sessionId, userId?, reason? }` (closes live socket without deleting saved Neon credentials)
5. `POST /internal/whatsapp/ping` — `{ userId, sessionId }` (single session keep-alive) or `{}` (fleet sweep)
6. `POST /internal/whatsapp/diagnostics` — `{ userId, sessionId }` -> returns `workerVersion`, `instanceId`, `leaderLeaseActive`, live socket status, job/retry/scheduled counts, `unresolvedLidCount`, `activeLast24h` statuses, `keepAlive`, `wsStats`.
7. `POST /internal/whatsapp/channel/ensure` — `{ userId, sessionId?, waitMs?: 4500 }` (idempotent **Always-On Channel Guard**: verifies live Baileys socket or non-destructively recovers saved Neon credentials and waits up to `waitMs` for `open`; returns `{ ok, userId, sessionId, paired, status, alive, recovered, alwaysOnline: true, lastActivityAt, lastError, workerVersion, uptimeSec, wsStats }`).

#### B. Messaging, Actions & Rich Media (All resolve `@lid` targets safely via `resolveOutboundTarget`)
8. `POST /internal/whatsapp/send` — `{ userId, sessionId, to, text?, waMessageId?, quotedMessageId?, mentions?, forwardFromJid?, forwardMessageId? }`
9. `POST /internal/whatsapp/send-media` — `{ userId, sessionId, remoteJid, mediaType: "image"|"video"|"audio"|"document"|"sticker", urlOrBase64, mimeType?, fileName?, caption?, ptt? }` (24 MB body limit)
10. `POST /internal/whatsapp/send-location` — `{ userId, sessionId, remoteJid, latitude, longitude, name?, address? }`
11. `POST /internal/whatsapp/send-contact` — `{ userId, sessionId, remoteJid, displayName, phone }`
12. `POST /internal/whatsapp/react` — `{ userId, sessionId, remoteJid, targetMessageId, emoji, fromMe? }`
13. `POST /internal/whatsapp/edit` — `{ userId, sessionId, remoteJid, targetMessageId, newText }`
14. `POST /internal/whatsapp/delete` — `{ userId, sessionId, remoteJid, targetMessageId, fromMe?: true }`
15. `POST /internal/whatsapp/pin` — `{ userId, sessionId, remoteJid, targetMessageId, pin?: true, durationSec?, fromMe? }`
16. `POST /internal/whatsapp/ephemeral` — `{ userId, sessionId, remoteJid, expirationSec }`
17. `POST /internal/whatsapp/read` — `{ userId, sessionId, remoteJid, messageIds: string[] }`
18. `POST /internal/whatsapp/presence` — `{ userId, sessionId, remoteJid, state: "composing"|"recording"|"paused"|"available" }`
19. `POST /internal/whatsapp/poll` — `{ userId, sessionId, remoteJid, name, values: string[], selectableCount? }`
20. `POST /internal/whatsapp/status` — `{ userId, sessionId, text?, imageBase64OrUrl?, caption?, backgroundColor? }` (publishes WhatsApp status, 24 MB body limit)
21. `POST /internal/whatsapp/group/metadata` — `{ userId, sessionId, groupJid }`
22. `POST /internal/whatsapp/action` — `{ userId, sessionId, remoteJid, action, payload }` (unified dispatcher, 24 MB body limit)

#### C. New v3.0.0 Platform Routes (Contacts, Status Viewer, Settings, Schedules & Retries)
23. `POST /internal/whatsapp/contacts/list` — `{ userId, search?, statusWatchMode?: "default"|"watch"|"exclude", resolutionStatus?: "resolved"|"unresolved_lid"|"group", includeGroups?, limit?, offset? }`
    - Response: `{ ok: true, contacts: WhatsAppContactRecord[], stats: { total, resolved, unresolvedLid, groups } }`
24. `POST /internal/whatsapp/contacts/sync` — `{ userId, sessionId }`
    - Response: `{ ok: true, syncedContacts, syncedGroups, lidMappingsRecorded, retroactivelyResolved }`
25. `POST /internal/whatsapp/contacts/update` — `{ userId, sessionId?, idOrJid, statusWatchMode?: "default"|"watch"|"exclude", customNotes?, displayName? }`
    - Response: `{ ok: true, contact: WhatsAppContactRecord }` (also syncs `whatsapp_status_preferences` watched/excluded lists and emits `contact.updated`)
26. `POST /internal/whatsapp/statuses/list` — `{ userId, mediaType?: "text"|"image"|"video"|"audio", contactQuery?, includeExpired?, limit?, offset? }`
    - Response: `{ ok: true, statuses: StatusItemRecord[], total }`
27. `POST /internal/whatsapp/statuses/download` — `{ userId, sessionId, statusId }`
    - Downloads eligible non-view-once status media into the owner's WhatsApp self-chat. Response: `{ ok: true }`
28. `POST /internal/whatsapp/statuses/preferences` — `{ userId, action?: "get"|"update", enabled?, monitorMode?: "all"|"selected"|"exclude", autoDownloadToOwner?, notifyOnStatus?, filterImages?, filterVideos?, filterTexts?, watchedJids?, excludedJids? }`
    - Response: `{ ok: true, preferences: StatusPreferences }`
29. `POST /internal/whatsapp/settings` — `{ userId, action?: "get"|"update", scope?: "global", commandPrefix?, aiEnabled?, autoReplyEnabled?, aiModel?, language?, responseStyle?, flirtLevel?, personaGender?, personaAge?, personaVibe?, memoryEnabled?, groupManagementEnabled?, welcomeEnabled?, welcomeMessage?, goodbyeEnabled?, goodbyeMessage?, antiLinkEnabled?, antiSpamEnabled?, maxWarnings?, statusViewerEnabled?, mediaToolsEnabled?, schedulingEnabled?, utilitiesEnabled? }`
    - Response: `{ ok: true, settings: UserBotSettings, featureFlags: GlobalFeatureFlags }` (or `{ ok: true, featureFlags }` when `scope: "global"`).
30. `POST /internal/whatsapp/schedules` —
    - List: `{ userId, action?: "list", status?, limit? }` -> `{ ok: true, schedules: ScheduledMessageRecord[] }`
    - Create: `{ userId, sessionId, action: "create", to, content, sendAt: ISO8601, recurrence?: "none"|"daily"|"weekly" }` -> `{ ok: true, schedule: ScheduledMessageRecord }`
    - Cancel: `{ userId, action: "cancel", id }` -> `{ ok: true, cancelled: boolean }`
31. `POST /internal/whatsapp/retries` —
    - List: `{ userId, action?: "list" }` -> `{ ok: true, retries: FailedMessageRow[] }`
    - Retry immediately: `{ userId, action: "retry", id }` -> `{ ok: true, updated: boolean }`
    - Cancel permanently: `{ userId, action: "cancel", id }` -> `{ ok: true, cancelled: boolean }`

---

## 3. Security, Authentication & HMAC Signature Spec

1. **HTTP Signing (`X-Worker-Timestamp` + `X-Worker-Signature`)**:
   - `timestamp`: 13-digit Unix epoch milliseconds (`String(Date.now())`), rejected if `|now - timestamp| > 60_000`.
   - `canonicalPayload`: `` `${timestamp}.${rawBody}` `` (exact serialized JSON string sent as the HTTP body).
   - `signature`: `crypto.createHmac('sha256', WORKER_SIGNING_SECRET).update(canonicalPayload).digest('hex')`.
   - Secret resolution on Worker: checks `WORKER_SIGNING_SECRET`, then falls back to `APP_SECRET` (or `system_settings.key = 'app_auto_secrets'`). **Set identical `APP_SECRET` (or `WORKER_SIGNING_SECRET`) on both Vercel and Worker.**
   - Replay cache deduplicates `(timestamp, signature)` for 60 seconds using `crypto.timingSafeEqual`.
2. **WebSocket Signing (`/internal/ws`)**:
   - **Never send `APP_SECRET` / `WORKER_SIGNING_SECRET` to the browser!**
   - Vercel Next.js server mints a short-lived signed URL for the authenticated Next.js user:
     ```ts
     const ts = String(Date.now());
     const canonical = sessionId ? `${ts}.WS:${userId}:${sessionId}` : `${ts}.WS:${userId}`;
     const sig = crypto.createHmac('sha256', WORKER_SIGNING_SECRET).update(canonical).digest('hex');
     const wsUrl = `${workerWsOrigin}/internal/ws?userId=${encodeURIComponent(userId)}${sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ''}&ts=${ts}&sig=${sig}`;
     ```
   - Valid for 60 seconds, single-use replay-protected.
3. **Authorization & Rate Limiting**:
   - Every session-scoped endpoint runs `manager.verifyOwnership(userId, sessionId)` (`bot_connections.user_id = $1 AND session_id = $2`) and `manager.isUserActive(userId)` (`users.status = 'active'`).
   - Internal routes enforce `360 requests/min` per IP (`429 Retry-After: 60`).
   - Standard routes enforce `64 KB` max body; media/status/action routes enforce `24 MB`.

---

## 4. WebSocket Event Protocol (`/internal/ws` & `/admin/ws`)

- Client keep-alive: worker sends RFC 6455 Ping frames every `25s` and responds to text `"ping"` or `'{"type":"ping"}'` with `{"type":"pong","ts":"..."}`.
- Envelope format pushed to clients:
  ```json
  {
    "id": "uuid",
    "type": "connection.update | message.inbound | message.outbound | message.status | contact.updated | status.received | queue.updated | settings.updated | activity.logged | hello",
    "userId": "user-uuid",
    "sessionId": "session-id",
    "ts": "2026-12-06T12:00:00.000Z",
    "payload": {}
  }
  ```
- `/internal/ws` clients **only** receive events matching their authenticated `userId` (and `sessionId` if scoped). `adminOnly` events go exclusively to `/admin/ws`.

---

## 5. Complete Neon PostgreSQL Schema & Idempotent Migration SQL

Run the SQL migration below (or include these tables/columns in your Vercel Drizzle `schema.ts` / Prisma `schema.prisma` / Neon migration pipeline). The Worker automatically runs `ensurePlatformTables(pool)` at startup (`CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`) so Vercel and the Worker share the exact same Neon schema safely.

### Idempotent SQL Migration (`migrations/20261206_ultimate_bot_v3.sql`)

```sql
-- 1. Persistent Baileys LID <-> Phone Number JID mapping
CREATE TABLE IF NOT EXISTS whatsapp_lid_mappings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  lid_jid TEXT NOT NULL,
  phone_jid TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'baileys',
  confidence INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, lid_jid)
);

CREATE INDEX IF NOT EXISTS idx_wa_lid_map_phone
  ON whatsapp_lid_mappings (user_id, phone_jid);

-- 2. Normalized per-user WhatsApp Contacts Directory & Watch Modes
CREATE TABLE IF NOT EXISTS whatsapp_contacts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT,
  primary_jid TEXT NOT NULL,
  lid_jid TEXT,
  phone_jid TEXT,
  phone_number TEXT,
  display_name TEXT,
  verified_name TEXT,
  notify_name TEXT,
  is_group BOOLEAN NOT NULL DEFAULT false,
  resolution_status TEXT NOT NULL DEFAULT 'unresolved_lid', -- 'resolved' | 'unresolved_lid' | 'group'
  status_watch_mode TEXT NOT NULL DEFAULT 'default',       -- 'default' | 'watch' | 'exclude'
  custom_notes TEXT,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, primary_jid)
);

CREATE INDEX IF NOT EXISTS idx_wa_contacts_user_updated
  ON whatsapp_contacts (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_contacts_user_lid
  ON whatsapp_contacts (user_id, lid_jid) WHERE lid_jid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wa_contacts_user_phone
  ON whatsapp_contacts (user_id, phone_jid) WHERE phone_jid IS NOT NULL;

-- 3. Per-user Status Viewer Preferences
CREATE TABLE IF NOT EXISTS whatsapp_status_preferences (
  user_id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT true,
  monitor_mode TEXT NOT NULL DEFAULT 'all',                -- 'all' | 'selected' | 'exclude'
  auto_download_to_owner BOOLEAN NOT NULL DEFAULT false,
  notify_on_status BOOLEAN NOT NULL DEFAULT false,
  filter_images BOOLEAN NOT NULL DEFAULT true,
  filter_videos BOOLEAN NOT NULL DEFAULT true,
  filter_texts BOOLEAN NOT NULL DEFAULT true,
  watched_jids JSONB NOT NULL DEFAULT '[]'::jsonb,
  excluded_jids JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Eligible 24h Status Updates History (never stores view-once items)
CREATE TABLE IF NOT EXISTS whatsapp_status_items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  status_wa_id TEXT NOT NULL,
  sender_raw_jid TEXT NOT NULL,
  sender_resolved_jid TEXT,
  sender_lid_jid TEXT,
  sender_phone_number TEXT,
  sender_name TEXT,
  media_type TEXT NOT NULL,                                -- 'text' | 'image' | 'video' | 'audio'
  text_content TEXT,
  caption TEXT,
  mimetype TEXT,
  file_length INTEGER,
  media_preview_b64 TEXT,
  raw_message_json JSONB,
  downloaded_to_owner BOOLEAN NOT NULL DEFAULT false,
  notified_owner BOOLEAN NOT NULL DEFAULT false,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (session_id, status_wa_id)
);

CREATE INDEX IF NOT EXISTS idx_wa_status_items_user_posted
  ON whatsapp_status_items (user_id, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_status_items_expires
  ON whatsapp_status_items (expires_at ASC);

-- 5. Per-user Modular Automation Settings
CREATE TABLE IF NOT EXISTS bot_user_settings (
  user_id TEXT PRIMARY KEY,
  command_prefix TEXT NOT NULL DEFAULT '.',
  ai_enabled BOOLEAN NOT NULL DEFAULT true,
  auto_reply_enabled BOOLEAN NOT NULL DEFAULT true,
  ai_model TEXT,
  language TEXT NOT NULL DEFAULT 'auto',
  response_style TEXT NOT NULL DEFAULT 'natural',          -- 'concise' | 'natural' | 'detailed'
  flirt_level TEXT NOT NULL DEFAULT 'off',                 -- 'off' | 'subtle' | 'playful' | 'romantic'
  persona_gender TEXT NOT NULL DEFAULT 'neutral',          -- 'neutral' | 'female' | 'male' | 'custom'
  persona_age INTEGER,
  persona_vibe TEXT NOT NULL DEFAULT 'warm_human',
  memory_enabled BOOLEAN NOT NULL DEFAULT true,
  group_management_enabled BOOLEAN NOT NULL DEFAULT true,
  welcome_enabled BOOLEAN NOT NULL DEFAULT false,
  welcome_message TEXT,
  goodbye_enabled BOOLEAN NOT NULL DEFAULT false,
  goodbye_message TEXT,
  anti_link_enabled BOOLEAN NOT NULL DEFAULT false,
  anti_spam_enabled BOOLEAN NOT NULL DEFAULT false,
  max_warnings INTEGER NOT NULL DEFAULT 3,
  status_viewer_enabled BOOLEAN NOT NULL DEFAULT true,
  media_tools_enabled BOOLEAN NOT NULL DEFAULT true,
  scheduling_enabled BOOLEAN NOT NULL DEFAULT true,
  utilities_enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Scheduled WhatsApp Messages
CREATE TABLE IF NOT EXISTS bot_scheduled_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  remote_jid TEXT NOT NULL,
  content TEXT NOT NULL,
  send_at TIMESTAMPTZ NOT NULL,
  recurrence TEXT NOT NULL DEFAULT 'none',                 -- 'none' | 'daily' | 'weekly'
  status TEXT NOT NULL DEFAULT 'pending',                  -- 'pending' | 'processing' | 'sent' | 'failed' | 'cancelled'
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_bot_scheduled_messages_due
  ON bot_scheduled_messages (status, send_at ASC);

-- 7. Group Moderation Warning Counters
CREATE TABLE IF NOT EXISTS bot_group_warnings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  group_jid TEXT NOT NULL,
  participant_jid TEXT NOT NULL,
  warning_count INTEGER NOT NULL DEFAULT 0,
  last_reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, group_jid, participant_jid)
);

-- 8. Ensure retry table tracks update timestamp for stale lock recovery
ALTER TABLE bot_failed_messages
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
```

### Drizzle ORM Schema Addition for Vercel (`db/schema.ts` / `lib/db/schema.ts`)

If your Vercel Next.js project uses Drizzle (`pgTable`), add these exact table definitions so Vercel TypeScript queries match Neon column-for-column:

```ts
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

export const whatsappLidMappings = pgTable(
  'whatsapp_lid_mappings',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    lidJid: text('lid_jid').notNull(),
    phoneJid: text('phone_jid').notNull(),
    phoneNumber: text('phone_number').notNull(),
    source: text('source').notNull().default('baileys'),
    confidence: integer('confidence').notNull().default(100),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userLidUniq: uniqueIndex('whatsapp_lid_mappings_user_id_lid_jid_key').on(t.userId, t.lidJid),
    userPhoneIdx: index('idx_wa_lid_map_phone').on(t.userId, t.phoneJid),
  })
);

export const whatsappContacts = pgTable(
  'whatsapp_contacts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    sessionId: text('session_id'),
    primaryJid: text('primary_jid').notNull(),
    lidJid: text('lid_jid'),
    phoneJid: text('phone_jid'),
    phoneNumber: text('phone_number'),
    displayName: text('display_name'),
    verifiedName: text('verified_name'),
    notifyName: text('notify_name'),
    isGroup: boolean('is_group').notNull().default(false),
    resolutionStatus: text('resolution_status').notNull().default('unresolved_lid'),
    statusWatchMode: text('status_watch_mode').notNull().default('default'),
    customNotes: text('custom_notes'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userPrimaryUniq: uniqueIndex('whatsapp_contacts_user_id_primary_jid_key').on(t.userId, t.primaryJid),
  })
);

export const whatsappStatusPreferences = pgTable('whatsapp_status_preferences', {
  userId: text('user_id').primaryKey(),
  enabled: boolean('enabled').notNull().default(true),
  monitorMode: text('monitor_mode').notNull().default('all'),
  autoDownloadToOwner: boolean('auto_download_to_owner').notNull().default(false),
  notifyOnStatus: boolean('notify_on_status').notNull().default(false),
  filterImages: boolean('filter_images').notNull().default(true),
  filterVideos: boolean('filter_videos').notNull().default(true),
  filterTexts: boolean('filter_texts').notNull().default(true),
  watchedJids: jsonb('watched_jids').$type<string[]>().notNull().default([]),
  excludedJids: jsonb('excluded_jids').$type<string[]>().notNull().default([]),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const whatsappStatusItems = pgTable('whatsapp_status_items', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  sessionId: text('session_id').notNull(),
  statusWaId: text('status_wa_id').notNull(),
  senderRawJid: text('sender_raw_jid').notNull(),
  senderResolvedJid: text('sender_resolved_jid'),
  senderLidJid: text('sender_lid_jid'),
  senderPhoneNumber: text('sender_phone_number'),
  senderName: text('sender_name'),
  mediaType: text('media_type').notNull(),
  textContent: text('text_content'),
  caption: text('caption'),
  mimetype: text('mimetype'),
  fileLength: integer('file_length'),
  mediaPreviewB64: text('media_preview_b64'),
  rawMessageJson: jsonb('raw_message_json'),
  downloadedToOwner: boolean('downloaded_to_owner').notNull().default(false),
  notifiedOwner: boolean('notified_owner').notNull().default(false),
  postedAt: timestamp('posted_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const botUserSettings = pgTable('bot_user_settings', {
  userId: text('user_id').primaryKey(),
  commandPrefix: text('command_prefix').notNull().default('.'),
  aiEnabled: boolean('ai_enabled').notNull().default(true),
  autoReplyEnabled: boolean('auto_reply_enabled').notNull().default(true),
  aiModel: text('ai_model'),
  language: text('language').notNull().default('auto'),
  responseStyle: text('response_style').notNull().default('natural'),
  flirtLevel: text('flirt_level').notNull().default('off'),
  personaGender: text('persona_gender').notNull().default('neutral'),
  personaAge: integer('persona_age'),
  personaVibe: text('persona_vibe').notNull().default('warm_human'),
  memoryEnabled: boolean('memory_enabled').notNull().default(true),
  groupManagementEnabled: boolean('group_management_enabled').notNull().default(true),
  welcomeEnabled: boolean('welcome_enabled').notNull().default(false),
  welcomeMessage: text('welcome_message'),
  goodbyeEnabled: boolean('goodbye_enabled').notNull().default(false),
  goodbyeMessage: text('goodbye_message'),
  antiLinkEnabled: boolean('anti_link_enabled').notNull().default(false),
  antiSpamEnabled: boolean('anti_spam_enabled').notNull().default(false),
  maxWarnings: integer('max_warnings').notNull().default(3),
  statusViewerEnabled: boolean('status_viewer_enabled').notNull().default(true),
  mediaToolsEnabled: boolean('media_tools_enabled').notNull().default(true),
  schedulingEnabled: boolean('scheduling_enabled').notNull().default(true),
  utilitiesEnabled: boolean('utilities_enabled').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const botScheduledMessages = pgTable('bot_scheduled_messages', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  sessionId: text('session_id').notNull(),
  remoteJid: text('remote_jid').notNull(),
  content: text('content').notNull(),
  sendAt: timestamp('send_at', { withTimezone: true }).notNull(),
  recurrence: text('recurrence').notNull().default('none'),
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
});

export const botGroupWarnings = pgTable('bot_group_warnings', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  groupJid: text('group_jid').notNull(),
  participantJid: text('participant_jid').notNull(),
  warningCount: integer('warning_count').notNull().default(0),
  lastReason: text('last_reason'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
```

### Existing Compatible Shared Tables (Unchanged Core)
- `users`, `subscriptions`, `bot_connections`, `whatsapp_auth_keys`, `bot_personalities`, `bot_messages`, `bot_contact_profiles`, `bot_reminders`, `bot_knowledge_docs`, `ai_providers`, `ai_models`, `ai_usage`, `worker_jobs`, `bot_failed_messages`, `system_settings`.

---

## 6. Contact & LID Resolution Flow (`91328587268312@lid` Bug Fix)

- Baileys v7+ represents privacy-protected or multi-device accounts using `@lid` / `@hosted.lid` JIDs alongside `@s.whatsapp.net`.
- **Pipeline in `identity-resolver.ts`**:
  1. Checks `msg.key.participantAlt` / `msg.key.remoteJidAlt` (Baileys 7 alternate JID fields).
  2. Queries in-memory cache + `sock.signalRepository.lidMapping.getPNForLID(lidJid)` (or `getLIDForPN`).
  3. Persists verified pairs in `whatsapp_lid_mappings` and `whatsapp_contacts`.
  4. When a mapping arrives later (via `contacts.upsert`, `contacts.update`, `lid-mapping.update`, or `messaging-history.set`), `retroactivelyResolveIdentity(...)` merges any duplicate contact rows and updates previously unresolved rows across:
     - `whatsapp_status_items`
     - `bot_messages`
     - `bot_scheduled_messages`
     - `bot_failed_messages`
  5. **Strict Non-Fabrication**: If no real phone JID exists yet for an `@lid`, `phoneNumber` stays `null` and `resolutionStatus` stays `'unresolved_lid'`. Vercel dashboards must render `displayName` or `"Unresolved LID"` — never strip `@lid` and format digits as a fake phone number!

---

## 7. Status Viewer Architecture & Flow

- Captures `messages.upsert` where `remoteJid === 'status@broadcast'`.
- Ignores self-posted statuses (`key.fromMe === true`) and **hard-rejects** any payload where `isStatusViewOnceProtected(msg)` is true (`viewOnceMessage`, `viewOnceMessageV2`, `viewOnceMessageV2Extension`, or `.viewOnce === true` on image/video/audio).
- Applies user rules (`whatsapp_status_preferences` + `whatsapp_contacts.status_watch_mode`):
  - `enabled` master switch + `filterImages` / `filterVideos` / `filterTexts`
  - Modes: `all` (except excluded), `selected` (only watched), `exclude`
- Deduplicates via `UNIQUE (session_id, status_wa_id)`.
- Auto-downloads eligible media to the owner's self-chat (`jidNormalizedUser(sock.user.id)`) when `autoDownloadToOwner` is on, or on demand via `.status dl <number>` / `POST /internal/whatsapp/statuses/download`.
- Automatically purges expired items (`expires_at <= NOW()`) every watchdog sweep.
- Supported WhatsApp owner commands:
  - `.status`, `.status list [image|video|text]`, `.status dl <number>`, `.status watch <name|phone>`, `.status unwatch <name|phone>`, `.status all`, `.status downloads on|off`, `.status settings`.

---

## 8. Interactive `.menu` & Command System

- `.menu` renders the compact 9-category index (`ULTIMATE BOT`, categories `1`–`9`).
- Replying `1`–`9` (within 3 minutes per chat/sender) shows that category's commands; replying `0` returns to the main menu.
- Direct commands work under the user's configured `command_prefix` (`.` by default, plus `!` and `/` aliases):
  - **AI Assistant**: `persona`, `vibe`, `memory`, `forget`, `recap`, `search <query>`, `ai on|off`
  - **Status Viewer (Owner only)**: `status ...`
  - **Media Tools**: `img <prompt>`, `edit <instruction>`, `sticker`, `dl <url>`
  - **Group Management**: `group`, `tagall [msg]`, `link`, `revoke`, `kick @user`, `promote @user`, `demote @user`, `warn @user`, `resetwarn @user`
  - **Automation**: `welcome on|off [tpl]`, `goodbye on|off [tpl]`, `antilink on|off`, `antispam on|off`, `contacts [query]`
  - **Scheduling**: `schedule <10m|2h|ISO> | <target> | <message>`, `schedules`, `cancelschedule <id>`, `remind <time> <note>`
  - **Utilities**: `weather <city>`, `calc <expr>`, `tr <lang> <text>`, `poll <question> | <opt1> | <opt2>`
  - **Settings & Help**: `set prefix .|!|/`, `set lang <code>`, `set style concise|natural|detailed`, `set flirt off|subtle|playful|romantic`, `settings`, `ping`, `help`, `menu`

---

## 9. AI Personality & Memory Architecture

- Preserves the multi-provider priority failover pool (`ai_providers`, including **OpenRouter**, OpenAI, Groq, DeepSeek, Gemini, Together, Custom) + environment fallback keys.
- Merges `bot_user_settings` (`aiModel`, `language`, `responseStyle`, `flirtLevel`, `personaGender`, `personaAge`, `personaVibe`, `memoryEnabled`) with `bot_personalities` and `bot_contact_profiles` (likes, dislikes, facts, day mood prediction, masked-pain detection).
- **No Silent Generic Fallback**: If AI generation is enabled and all providers fail (or none are configured), `ai-router.ts` logs the failure, records diagnostics, emits a `queue.updated` event, and leaves `replied: false` rather than fabricating a fake conversational reply.

---

## 10. Modular Feature Toggles (`bot_user_settings`)

Each user independently toggles:
- `aiEnabled`, `autoReplyEnabled`, `memoryEnabled`
- `statusViewerEnabled`
- `groupManagementEnabled`, `welcomeEnabled`, `goodbyeEnabled`, `antiLinkEnabled`, `antiSpamEnabled`, `maxWarnings`
- `mediaToolsEnabled`, `schedulingEnabled`, `utilitiesEnabled`

Disabled modules refuse execution politely in WhatsApp and stay isolated per `userId`.

---

## 11. Exact Vercel Backend API Routes Required (Next.js App Router)

Add/update these files inside your Vercel Next.js repository so the frontend talks securely to the upgraded Worker and Neon DB.

### Step 11.1 Shared Signed Worker Client (`lib/whatsapp-worker.ts`)

```ts
import crypto from 'node:crypto';

function getWorkerBaseUrl(): string {
  const url = process.env.WHATSAPP_WORKER_URL?.trim();
  if (!url) throw new Error('WHATSAPP_WORKER_URL is not configured');
  return url.replace(/\/+$/, '');
}

function getWorkerSecret(): string {
  const secret = process.env.WORKER_SIGNING_SECRET?.trim() || process.env.APP_SECRET?.trim();
  if (!secret) throw new Error('WORKER_SIGNING_SECRET / APP_SECRET is not configured');
  return secret;
}

export async function callWorker<T = unknown>(
  path: string,
  payload: Record<string, unknown>,
  timeoutMs = 20_000
): Promise<T> {
  const baseUrl = getWorkerBaseUrl();
  const secret = getWorkerSecret();
  const rawBody = JSON.stringify(payload);
  const ts = String(Date.now());
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');

  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Worker-Timestamp': ts,
      'X-Worker-Signature': sig,
    },
    body: rawBody,
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Worker returned HTTP ${res.status}`);
  }
  return data as T;
}

export function createWorkerWsUrl(userId: string, sessionId?: string): string {
  const baseUrl = getWorkerBaseUrl();
  const secret = getWorkerSecret();
  const wsOrigin = baseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  const ts = String(Date.now());
  const canonical = sessionId ? `${ts}.WS:${userId}:${sessionId}` : `${ts}.WS:${userId}`;
  const sig = crypto.createHmac('sha256', secret).update(canonical).digest('hex');
  const params = new URLSearchParams({ userId, ts, sig });
  if (sessionId) params.set('sessionId', sessionId);
  return `${wsOrigin}/internal/ws?${params.toString()}`;
}

export async function ensureUserChannelOnline(userId: string, sessionId?: string) {
  return callWorker<{
    ok: boolean;
    userId: string;
    sessionId: string | null;
    paired: boolean;
    status: string;
    alive: boolean;
    recovered: boolean;
    alwaysOnline: boolean;
    lastActivityAt: string | null;
    lastError: string | null;
    reason?: string;
  }>('/internal/whatsapp/channel/ensure', { userId, sessionId, waitMs: 4500 });
}

export async function keepFleetAlive() {
  return callWorker<{ ok: boolean; totalDesired: number; alive: number; recovered: number; failed: number }>(
    '/internal/whatsapp/ping',
    {},
    20_000
  );
}
```

### Step 11.2 Next.js App Router Endpoints to Add/Update (`app/api/whatsapp/...`)

Always verify the logged-in user session (`const session = await getAuthSession()`) and pass `session.userId` (never trust a client-supplied `userId`):

| Vercel Route File | HTTP Methods | Proxied Worker Endpoint(s) |
| :--- | :--- | :--- |
| `app/api/whatsapp/channel/ensure/route.ts` | `POST`, `GET` | Calls `ensureUserChannelOnline(user.id, sessionId)` -> `/internal/whatsapp/channel/ensure` |
| `app/api/cron/whatsapp-keepalive/route.ts` | `GET` | Verified `CRON_SECRET` calls `keepFleetAlive()` (`/internal/whatsapp/ping`) & `GET /health?keepalive=1` |
| `app/api/whatsapp/ws-token/route.ts` | `GET` | Calls `createWorkerWsUrl(userId, sessionId)` -> `{ wsUrl }` |
| `app/api/whatsapp/contacts/route.ts` | `GET`, `POST`, `PATCH` | `GET` -> `/internal/whatsapp/contacts/list`<br>`POST` (`action=sync`) -> `/internal/whatsapp/contacts/sync`<br>`PATCH` -> `/internal/whatsapp/contacts/update` |
| `app/api/whatsapp/statuses/route.ts` | `GET`, `POST`, `PATCH` | `GET` -> `/internal/whatsapp/statuses/list` & `.../preferences` (`action:"get"`)<br>`POST` -> `/internal/whatsapp/statuses/download`<br>`PATCH` -> `/internal/whatsapp/statuses/preferences` (`action:"update"`) |
| `app/api/whatsapp/settings/route.ts` | `GET`, `PUT` | `GET` -> `/internal/whatsapp/settings` (`action:"get"`)<br>`PUT` -> `/internal/whatsapp/settings` (`action:"update"`) |
| `app/api/whatsapp/schedules/route.ts` | `GET`, `POST`, `DELETE` | `GET` -> `/internal/whatsapp/schedules` (`action:"list"`)<br>`POST` -> `.../schedules` (`action:"create"`)<br>`DELETE` -> `.../schedules` (`action:"cancel"`) |
| `app/api/whatsapp/retries/route.ts` | `GET`, `POST`, `DELETE` | `GET` -> `/internal/whatsapp/retries` (`action:"list"`)<br>`POST` -> `.../retries` (`action:"retry"`)<br>`DELETE` -> `.../retries` (`action:"cancel"`) |
| `app/api/whatsapp/diagnostics/route.ts` | `GET` | `GET` -> `/internal/whatsapp/diagnostics` |

Example Route Handler (`app/api/whatsapp/contacts/route.ts`):
```ts
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth'; // your existing Vercel auth helper
import { callWorker } from '@/lib/whatsapp-worker';

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const sp = req.nextUrl.searchParams;
  const data = await callWorker('/internal/whatsapp/contacts/list', {
    userId: user.id,
    search: sp.get('search') || undefined,
    resolutionStatus: sp.get('resolutionStatus') || undefined,
    statusWatchMode: sp.get('statusWatchMode') || undefined,
    includeGroups: sp.get('includeGroups') === 'true',
  });
  return NextResponse.json(data);
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { sessionId } = await req.json();
  const data = await callWorker('/internal/whatsapp/contacts/sync', { userId: user.id, sessionId });
  return NextResponse.json(data);
}

export async function PATCH(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json();
  const data = await callWorker('/internal/whatsapp/contacts/update', {
    userId: user.id,
    idOrJid: body.idOrJid,
    statusWatchMode: body.statusWatchMode,
    customNotes: body.customNotes,
    displayName: body.displayName,
  });
  return NextResponse.json(data);
}
```

Example Route Handler (`app/api/whatsapp/statuses/route.ts`):
```ts
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { callWorker } from '@/lib/whatsapp-worker';

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const sp = req.nextUrl.searchParams;
  const [list, prefs] = await Promise.all([
    callWorker('/internal/whatsapp/statuses/list', {
      userId: user.id,
      mediaType: sp.get('mediaType') || undefined,
      contactQuery: sp.get('contactQuery') || undefined,
      includeExpired: sp.get('includeExpired') === 'true',
    }),
    callWorker('/internal/whatsapp/statuses/preferences', { userId: user.id, action: 'get' }),
  ]);
  return NextResponse.json({ ...list, preferences: (prefs as { preferences: unknown }).preferences });
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { sessionId, statusId } = await req.json();
  const data = await callWorker('/internal/whatsapp/statuses/download', {
    userId: user.id,
    sessionId,
    statusId,
  });
  return NextResponse.json(data);
}

export async function PATCH(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json();
  const data = await callWorker('/internal/whatsapp/statuses/preferences', {
    userId: user.id,
    action: 'update',
    ...body,
  });
  return NextResponse.json(data);
}
```

> Also ensure your existing Vercel `/api/whatsapp/connect`, `/reconnect`, `/disconnect`, `/status`, and `/send` handlers pass the authenticated `userId` + `sessionId` cleanly and do **not** report `"connected"` optimistically until either the Neon `bot_connections.status === 'connected'` OR a `connection.update` WebSocket event with `status: "open"` arrives!

### Step 11.3 Keeping the WhatsApp Channel Always-On Through Vercel & Baileys

Vercel serverless functions are stateless and ephemeral, so **100% of live Baileys WebSocket connections stay inside the Node.js Worker** while Vercel acts as both the **control plane** and a **keep-alive verifier**:

1. **Channel Ensure Route (`app/api/whatsapp/channel/ensure/route.ts`)**:
   ```ts
   import { NextRequest, NextResponse } from 'next/server';
   import { getCurrentUser } from '@/lib/auth';
   import { ensureUserChannelOnline } from '@/lib/whatsapp-worker';

   export async function POST(req: NextRequest) {
     const user = await getCurrentUser();
     if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
     const body = await req.json().catch(() => ({}));
     const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : undefined;
     const status = await ensureUserChannelOnline(user.id, sessionId);
     return NextResponse.json(status);
   }

   export async function GET(req: NextRequest) {
     const user = await getCurrentUser();
     if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
     const sessionId = req.nextUrl.searchParams.get('sessionId') || undefined;
     const status = await ensureUserChannelOnline(user.id, sessionId);
     return NextResponse.json(status);
   }
   ```
   - **Call on Dashboard Mount & Stale `last_activity_at` (>90s)**: Whenever a user opens Vercel or calls `/api/whatsapp/status` / `/api/whatsapp/send`, if `bot_connections.encrypted_creds` exists and `status !== 'connected'` or `last_activity_at` is older than 90 seconds (and not manually logged out/suspended), call `ensureUserChannelOnline(user.id, sessionId)` to wake or confirm the live Baileys socket immediately.

2. **Vercel Fleet Keep-Alive Cron (`app/api/cron/whatsapp-keepalive/route.ts` + `vercel.json`)**:
   ```ts
   import { NextRequest, NextResponse } from 'next/server';
   import { keepFleetAlive } from '@/lib/whatsapp-worker';

   export async function GET(req: NextRequest) {
     const auth = req.headers.get('authorization');
     if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
       return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
     }
     const baseUrl = process.env.WHATSAPP_WORKER_URL!.replace(/\/+$/, '');
     const [healthRes, fleetRes] = await Promise.all([
       fetch(`${baseUrl}/health?keepalive=1`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) }).then((r) =>
         r.json().catch(() => null)
       ),
       keepFleetAlive().catch((err) => ({ ok: false, error: err instanceof Error ? err.message : 'Ping failed' })),
     ]);
     return NextResponse.json({ ok: true, health: healthRes, fleet: fleetRes });
   }
   ```
   And in `vercel.json`:
   ```json
   {
     "crons": [
       { "path": "/api/cron/whatsapp-keepalive", "schedule": "*/5 * * * *" }
     ]
   }
   ```
   > **Vercel Plan Note**: `*/5 * * * *` runs on Vercel Pro/Enterprise. On **Vercel Hobby** (where crons are limited to once/day), set Vercel cron to `"0 0 * * *"` and pair it with any free HTTP monitor (e.g., UptimeRobot / Cron-job.org / Better Stack) pinging `GET https://<worker-domain>/health?keepalive=1` every 5 minutes, while the worker's own internal timers still run every 2–3 minutes continuously as long as the container stays awake.

3. **Status UI Anti-Flicker Rule**:
   - When `bot_connections.status === 'reconnecting'` (such as WhatsApp's normal 2–5 second `515` stream restart or rolling Railway deploy handoff), keep showing **"Reconnecting automatically…"** in the Vercel UI rather than **"Disconnected — Scan QR again"** so users never invalidate their saved Neon keys unnecessarily.

---

## 12. Vercel Frontend UI Changes Required

1. **Live WebSocket Hook + Always-On Guard**:
   - On dashboard mount, call `GET /api/whatsapp/ws-token?sessionId=...` -> connect `new WebSocket(wsUrl)`, and run `POST /api/whatsapp/channel/ensure` once if `lastActivityAt` is >90s old or `status === 'reconnecting'`.
   - Re-fetch `ws-token` on exponential backoff if socket closes (because tokens expire in 60s).
   - Listen for `connection.update`, `message.inbound`, `message.outbound`, `message.status`, `contact.updated`, `status.received`, `queue.updated`, and `settings.updated` to mutate React state/invalidate queries immediately.
   - Keep a 15–30s SWR/React Query background refetch as resilience when networks sleep.
2. **Contacts & Identity Resolution Panel**:
   - Show `displayName`, `phoneNumber` (formatted `+...`), and badge `"Unresolved LID"` when `resolutionStatus === 'unresolved_lid'` (never strip `@lid` and render it as a phone number).
   - Add **"Sync WhatsApp Contacts"** button calling `POST /api/whatsapp/contacts` and per-contact Watch Mode controls (`Default` / `Watch` / `Exclude`) calling `PATCH /api/whatsapp/contacts`.
3. **Status Viewer Tab**:
   - Mode toggle (`All`, `Selected Only`, `Exclude`), media type checkboxes (`Images`, `Videos`, `Text`), `autoDownloadToOwner`, `notifyOnStatus` (`PATCH /api/whatsapp/statuses`).
   - 24h Status feed showing resolved sender name/phone, timestamp, caption/text, and **"Download to My WhatsApp"** button (`POST /api/whatsapp/statuses`).
4. **Module Settings, Flirt & Schedules Tabs**:
   - Bind form inputs directly to `GET/PUT /api/whatsapp/settings` (`commandPrefix`, `aiModel`, `language`, `responseStyle`, `flirtLevel`, `personaGender`, `personaAge`, `welcomeEnabled`, `welcomeMessage`, `goodbyeEnabled`, `goodbyeMessage`, `antiLinkEnabled`, `antiSpamEnabled`, `maxWarnings`, `statusViewerEnabled`, `mediaToolsEnabled`, `schedulingEnabled`, `utilitiesEnabled`).
   - Add Scheduled Messages manager (`GET/POST/DELETE /api/whatsapp/schedules`) and Failed Delivery Retry queue (`GET/POST/DELETE /api/whatsapp/retries`).

---

## 13. WhatsApp Connection & Always-On Lifecycle Handling

- Sessions are isolated per `(userId, sessionId)` in Neon `bot_connections` + AES-256-GCM encrypted `whatsapp_auth_keys`.
- Per-session lock (`sessionStarts`) prevents concurrent duplicate sockets during `515` stream restarts or reconnect bursts.
- **Rolling Deploy Leader Lease (`worker_leader_lease`)**: During a zero-downtime deploy, the shutting-down container releases its Neon lease and stops sockets locally without altering Neon `bot_connections.status`; the new container claims the lease cleanly and executes `restoreActiveSessions()`, preventing `440 connectionReplaced` mutual kicks.
- **Continuous Heartbeats**: Watchdog (`30s` tick / `2m` presence check), Fleet Keep-Alive (`3m`), and HTTP Self-Ping (`3m` on `/health?keepalive=1`) keep sockets open and `bot_connections.last_activity_at` fresh even during idle periods.
- On `loggedOut`, `badSession` (>3 strikes), or `multideviceMismatch`, saved auth state is cleared safely and `connection.update` + `needs_relink` status is pushed to Neon + WebSocket clients without infinite reconnect loops.

---

## 14. Multi-User Isolation Rules

- All database queries scope every table by `user_id` (`whatsapp_lid_mappings`, `whatsapp_contacts`, `whatsapp_status_preferences`, `whatsapp_status_items`, `bot_user_settings`, `bot_scheduled_messages`, `bot_group_warnings`, `bot_connections`).
- `verifyOwnership(userId, sessionId)` guards every session-level HTTP request.
- `/internal/ws` isolates broadcasts strictly by `client.userId === event.userId`.
- WhatsApp `.menu`, `.status`, and `.set` configuration changes are restricted to owner messages (`msg.key.fromMe === true` or owner JID/phone match).

---

## 15. Scheduled Messages, Reminders & Retry Queues

- Watchdog sweep runs every **30 seconds**:
  - Claims due `bot_scheduled_messages` atomically with `FOR UPDATE SKIP LOCKED` and marks `sent`, schedules next recurrence (`daily` / `weekly`), or retries up to 3 times.
  - Claims due `bot_failed_messages` atomically with `FOR UPDATE SKIP LOCKED` and exponential backoff (`1m`, `5m`, `15m`, `45m`, then `failed`), updating `updated_at` on lock/retry/cancel.
  - Claims due `bot_reminders` (`!remind ...`).
  - Purges expired `whatsapp_status_items`.

---

## 16. Error Handling & Edge Cases

- Stale Neon `processing` locks (>5 min) are automatically recovered by the watchdog.
- If `session` sends to an `@lid` target, `resolveOutboundTarget()` attempts real-time lookup through `whatsapp_lid_mappings` -> Baileys `signalRepository.lidMapping` -> falls back safely to the normalized JID without losing the send.
- Non-existent or expired `statusId` returns clear HTTP `400` / chat errors; no silent failures.

---

## 17. Privacy & WhatsApp Policy Compliance

- **Strict View-Once Protection**: `isStatusViewOnceProtected()` explicitly checks `viewOnceMessage`, `viewOnceMessageV2`, `viewOnceMessageV2Extension`, and `.viewOnce` flags — protected status updates are **never stored, forwarded, or downloaded**.
- **Strict Non-Fabrication of LIDs**: Unresolved `@lid` contacts keep `phone_number = NULL` and `resolution_status = 'unresolved_lid'` until Baileys delivers a legitimate mapping.

---

## 18. Environment Variables Required

| Variable | Where | Required | Description |
| :--- | :--- | :--- | :--- |
| `NEON_DATABASE_URL` (or `DATABASE_URL`) | Worker & Vercel | Yes | Shared Neon PostgreSQL connection string (`sslmode=require`). |
| `APP_SECRET` (and/or `WORKER_SIGNING_SECRET`) | Worker & Vercel | Yes | Shared HMAC signing secret (and encryption root if `WORKER_ENCRYPTION_KEY` is unset). Must match identically on both apps. |
| `WORKER_ENCRYPTION_KEY` | Worker | Optional | Dedicated encryption key for `whatsapp_auth_keys` / `ai_providers` (falls back to `APP_SECRET`). |
| `WHATSAPP_WORKER_URL` | Vercel | Yes | Public HTTPS URL of the Railway/Docker Worker (e.g. `https://worker.up.railway.app`). |
| `WORKER_PUBLIC_URL` | Worker | Recommended | Public HTTPS URL for auto-registration in `system_settings` and keep-alive self-ping. |
| `WORKER_ADMIN_PIN` | Worker | Recommended | Admin PIN (8+ chars) for `/login` and `/admin/ws`. |
| `PORT` | Worker | Auto on Railway | Defaults to `3000`. Leave unset on Railway if platform injects `PORT`. |

---

## 19. Deployment Instructions

1. **Apply Neon Schema Migration**: Ensure all 7 new tables + `bot_failed_messages.updated_at` exist in Neon (run SQL from Section 5 or deploy the updated Worker first — `ensurePlatformTables()` applies idempotent `CREATE TABLE IF NOT EXISTS` automatically on boot).
2. **Deploy Worker (Railway / Docker)**:
   - Build command: `npm run build`
   - Start command: `npm run start`
   - Health check path: `/healthz` (fast DB-independent HTTP readiness) and `/health` (full Neon + worker check)
3. **Update & Deploy Vercel App**:
   - Merge the Drizzle schema additions (`Section 5`), `lib/whatsapp-worker.ts`, new `app/api/whatsapp/*` handlers (`Section 11`), and UI components (`Section 12`).
   - Confirm Vercel env vars `WHATSAPP_WORKER_URL`, `NEON_DATABASE_URL`/`DATABASE_URL`, and `APP_SECRET`/`WORKER_SIGNING_SECRET` match Railway.
   - Redeploy Vercel (`vercel --prod`).

---

## 20. End-to-End Integration Checklist

- [ ] Worker `/health` reports `"version": "3.0.0"`, `"database": "connected"`, `"leaderLeaseActive": true`, `featureFlags`, and `"alwaysOnlineChannel": true`, `"lidResolution": true`, `"statusViewer": true`, `"webSocketStream": true`.
- [ ] `APP_SECRET` / `WORKER_SIGNING_SECRET` matches identically on Vercel and Worker.
- [ ] Vercel `POST /api/whatsapp/channel/ensure` keeps/recovers active channels cleanly (skipping incomplete pairing sessions with `"reason": "pairing_in_progress"` until `creds.registered === true` after WhatsApp's `isNewLogin`/`515` handshake) and Vercel UI renders `reconnecting` without prompting for a fresh QR scan.
- [ ] Admin Global Function Switches (`system_settings.key = 'global_feature_flags'`, managed via Admin Console → **Users & Modules** and returned on `GET /health` + `POST /internal/whatsapp/diagnostics`) immediately gate AI replies, auto-reply, `.menu`, Status Viewer, Media Tools, Group Moderation, Scheduling, Utilities, Memory/Mood Radar, Flirt mode, Pairing Code / QR linking, and Maintenance Mode.
- [ ] Vercel `/api/cron/whatsapp-keepalive` (and/or external 5m `/health?keepalive=1` monitor) keeps fleet keep-alive & `last_activity_at` green 24/7.
- [ ] Vercel `GET /api/whatsapp/ws-token` returns signed `wss://.../internal/ws?...` URL and connects cleanly without exposing secrets to browser JS.
- [ ] Contacts tab resolves existing `@lid` mappings and displays `"Unresolved LID"` cleanly when unmapped.
- [ ] Status Viewer lists eligible 24h status updates, respects Watch/Exclude preferences, downloads to owner chat, and ignores view-once updates.
- [ ] Sending `.menu` in WhatsApp opens the 9-category navigator and accepts replies `1`–`9` and `0`.
- [ ] `.calc`, `.weather`, `.schedule`, `.status`, and group moderation enforce both global admin switches and per-user `bot_user_settings` toggles.

---

## 21. API Contract & Schema Summary Table

| Feature Area | Neon Table(s) | Worker Internal Endpoint (`POST`) | WebSocket Event |
| :--- | :--- | :--- | :--- |
| Session Lifecycle & Always-On | `bot_connections`, `whatsapp_auth_keys`, `system_settings` (`worker_leader_lease`) | `/connect`, `/reconnect`, `/disconnect`, `/pause`, `/ping`, `/diagnostics`, `/channel/ensure` | `connection.update` |
| Contacts & LIDs | `whatsapp_contacts`, `whatsapp_lid_mappings` | `/contacts/list`, `/contacts/sync`, `/contacts/update` | `contact.updated` |
| Status Viewer | `whatsapp_status_items`, `whatsapp_status_preferences` | `/statuses/list`, `/statuses/download`, `/statuses/preferences` | `status.received` |
| Modular Config & Global Switches | `bot_user_settings`, `bot_personalities`, `system_settings` (`global_feature_flags`) | `/settings` (`+ GET /health`) | `settings.updated` |
| Schedules & Retries | `bot_scheduled_messages`, `bot_failed_messages`, `worker_jobs` | `/schedules`, `/retries` | `queue.updated` |
| Messaging & Media | `bot_messages` | `/send`, `/send-media`, `/react`, `/edit`, `/delete`, `/pin`, `/poll`, `/status`, `/action`, `/group/metadata` | `message.inbound`, `message.outbound`, `message.status` |
