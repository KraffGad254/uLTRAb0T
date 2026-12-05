# Ultimate Bot — Railway WhatsApp & AI Worker Integration Specification

Complete handoff specification for integrating and fixing an **existing persistent Node.js worker (on Railway)** so it runs **simultaneously and seamlessly** with the **Ultimate Bot web app (on Vercel)** over a shared Neon PostgreSQL database and simple Worker URL linking.

---

## 0. Critical Rules for Modifying the Existing Railway Worker

> **READ THIS FIRST BEFORE EDITING ANY WORKER CODE:**
>
> 1. **DO NOT rewrite or replace the existing Railway worker from scratch.** Preserve its existing server, working modules, and admin features—only modify/add the integration adapters, routes, multi-user session isolation, DB sync, and error fixes specified in this document.
> 2. **Invisible to End Users:** Customers on Ultimate Bot (`https://ultimatebot.vercel.app`) must **never** know a separate worker exists. Never send internal error messages, stack traces, API key errors, or references to "worker" / "Railway" to WhatsApp contacts or customer UI states.
> 3. **Simple Linking via Worker URL + Shared DB:** Linking the two apps only requires sharing the same `DATABASE_URL` and linking the Railway URL (either auto-registered from `RAILWAY_PUBLIC_DOMAIN` or pasted once in **Ultimate Bot Admin → Engine Settings** / `WHATSAPP_WORKER_URL`).
> 4. **Admin AI Configuration Syncs Both Ways:** Any AI providers, models, or API keys configured by the admin on the worker (or via Ultimate Bot Admin) must read/write the shared `ai_providers` and `ai_models` PostgreSQL tables using the shared `masterSecret` so both apps stay 100% in sync without decryption or routing errors.
> 5. **Serve ALL Users Simultaneously (Not Just Admin):** Every registered user (`admin` and every `customer`) gets their own isolated `session_id` in `bot_connections`. Never use a single global Baileys socket or disk-based auth folder.

---

## 1. Architecture: How Ultimate Bot (Vercel) & Railway Worker Run Simultaneously

```
┌──────────────────────────────────┐        HTTPS (Worker URL + HMAC)        ┌────────────────────────────────────┐
│   Ultimate Bot Web App (Vercel)  │ ────────────────────────────────────────► │  Existing Node.js Worker (Railway) │
│   - Auth, Customer & Admin UI    │ ◄──────────────────────────────────────── │  - HTTP Server (0.0.0.0:$PORT)     │
│   - Bot Studio & Knowledge Docs  │     JSON status / QR / pairing code       │  - Multi-User Baileys Socket Pool  │
│   - /api/bot/test & /compare     │                                           │  - Live WhatsApp AI Auto-Replies   │
│   - M-Pesa Checkout Initiation   │                                           │  - Admin AI Provider Config/Sync   │
└────────────────┬─────────────────┘                                           └─────────────────┬──────────────────┘
                 │                                                                               │
                 └─────────────────────────►  Shared Neon PostgreSQL  ◄──────────────────────────┘
                                              (DATABASE_URL)
                                 - app_auto_secrets, worker_config, worker_heartbeat
                                 - bot_connections, whatsapp_auth_keys
                                 - bot_personalities, bot_knowledge_chunks/docs
                                 - ai_providers, ai_models, ai_usage
                                 - bot_messages, bot_failed_messages
                                 - users, subscriptions, payments, worker_jobs
```

### How Simple Worker URL Linking Works (`external` + `worker_queue` Hybrid)
Ultimate Bot (`server/lib/workerClient.ts` → `getWhatsAppEngineMode()`) automatically resolves how to reach your Railway worker:

1. **`external` mode (Primary — Direct Worker URL):**
   - Web app reads the URL from `WHATSAPP_WORKER_URL` env var **or** `system_settings['worker_config'].url` (saved in Admin Dashboard → Engine Settings or auto-registered by Railway).
   - Web app pings `GET <worker_url>/health` (`3.5s` timeout). When it returns HTTP `200`, all connect/reconnect/disconnect/pause/send requests go directly to `POST <worker_url>/internal/whatsapp/*` signed with HMAC.
2. **`worker_queue` mode (Automatic Backup):**
   - If the Worker URL temporarily times out, returns `404`/`5xx`, or isn't reachable yet—**and** `system_settings['worker_heartbeat'].lastSeenAt` is **`< 90 seconds` old**—Ultimate Bot automatically dispatches operations via PostgreSQL `worker_jobs` instead of failing.
3. **Preventing Socket Collisions (`440 connectionReplaced`):**
   - Whenever `worker_heartbeat` is `< 90s` old, Ultimate Bot's built-in local socket engine stands down completely (`isExternalWorkerAlive()`), ensuring **only** the Railway worker holds live WhatsApp WebSockets.

---

## 2. Quick Diagnosis: Common Errors in Existing Workers & Exact Fixes

If your running Railway worker has errors, check each item below and patch only the affected part:

1. **Error: Only admin connects, or users overwrite each other's WhatsApp (`connectionReplaced 440` / wrong replies):**
   - **Cause:** Single global `sock` variable or `useMultiFileAuthState('./auth')` on Railway's ephemeral filesystem.
   - **Patch:** Use `sockets = new Map<string, WASocket>()` keyed by `sessionId`, and persist all auth credentials/keys in PostgreSQL (`bot_connections.encrypted_creds` + `whatsapp_auth_keys`) via `useNeonAuthState(pool, sessionId)`.
2. **Error: `Invalid worker signature` (`401`) or `Invalid encrypted secret payload` when reading AI keys / WhatsApp creds:**
   - **Cause:** Worker uses its own random/hardcoded secret instead of reading `system_settings['app_auto_secrets']` from PostgreSQL.
   - **Patch:** Load (or atomically initialize) `app_auto_secrets` (`masterSecret` + `workerSigningSecret`) from PostgreSQL on boot **before** starting HTTP or restoring sessions.
3. **Error: Web app says `"Start the persistent /worker process..."` or `"Persistent WhatsApp worker is unavailable"`:**
   - **Cause:** Worker isn't exposing `GET /health` returning `200`, or isn't updating `system_settings['worker_heartbeat']` every `15s` (web app treats heartbeats `>= 90s` old as dead).
   - **Patch:** Expose `GET /health` (public, no HMAC) and write `worker_heartbeat` on boot + every `15s`.
4. **Error: Linking works, but Dashboard Send (`POST /api/messages/send`), Admin Suspend, or Reconnect fails (`404` / timeout):**
   - **Cause:** Existing worker only implemented QR/pairing connect and missed `/internal/whatsapp/send`, `/internal/whatsapp/reconnect`, `/internal/whatsapp/pause`, or `worker_jobs`.
   - **Patch:** Add all 5 `POST /internal/whatsapp/*` routes and the `worker_jobs` 1s poller.
5. **Error: Bot works in Playground (`/api/bot/test`) or Admin AI settings, but WhatsApp replies fail or use wrong provider:**
   - **Cause:** Worker and web app are reading different AI configs, or worker fails to decrypt `ai_providers.encrypted_api_key`, or worker blocks `free`/`pending_trial` customers.
   - **Patch:** Sync AI providers into `ai_providers` + `ai_models` using shared `masterSecret`, and allow replies for `admin` OR `free` / `pending_trial` / active `trialing` / active `subscriptions`.
6. **Error: Railway container crashes on Baileys stream/network errors or sleeps:**
   - **Cause:** Unhandled promise rejections in Baileys or idle HTTP sleep.
   - **Patch:** Register non-fatal `unhandledRejection` / `uncaughtException` handlers, run a `30s` zombie-socket watchdog, and self-ping `GET ${publicUrl}/health` every `4m`.

---

## 3. Environment Contract (Railway Worker)

### Required
- `DATABASE_URL` (fallback: `POSTGRES_URL` or `NEON_DATABASE_URL`, trimmed of surrounding quotes/whitespace): **Must be the exact same Neon PostgreSQL URL used by Vercel.**
- **PostgreSQL Pool Configuration:**
  ```ts
  const useSsl = !dbUrl.includes('localhost') && !dbUrl.includes('127.0.0.1');
  const pool = new Pool({
    connectionString: dbUrl,
    max: 15, // Concurrent multi-user sockets + heartbeat + job poller + AI queries
    ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  ```

### Optional Overrides (Auto-Detected / Auto-Shared via DB)
| Variable | Purpose | Default / Auto Behavior |
|---|---|---|
| `PORT` / `WORKER_PORT` | Railway HTTP server port (bind `0.0.0.0`) | Railway injects `PORT`; fallback `4001` |
| `WORKER_PUBLIC_URL` | Explicit public HTTPS origin of worker | Auto-detected from `RAILWAY_PUBLIC_DOMAIN`, `RAILWAY_STATIC_URL`, `RENDER_EXTERNAL_URL`, `FLY_APP_NAME`, or `KOYEB_PUBLIC_DOMAIN` |
| `APP_URL` | Web app origin for OpenRouter `HTTP-Referer` & AI disclosure link | Falls back to `system_settings['public_app_url'].url` -> `https://ultimatebot.vercel.app` |
| `WHATSAPP_WORKER_SECRET` | Optional override for HMAC signing secret | Uses `system_settings['app_auto_secrets'].workerSigningSecret` |
| `APP_SECRET` / `SESSION_SECRET` | Optional override for AES-256-GCM master secret | Uses `system_settings['app_auto_secrets'].masterSecret` |
| `OPENROUTER_API_KEY` / `OPENAI_API_KEY` / `GROQ_API_KEY` / `DEEPSEEK_API_KEY` / `GEMINI_API_KEY` | Optional env AI keys (synced into `ai_providers` if DB empty / used as fallback) | Read/decrypted from `ai_providers` |
| `LIPWA_EMAIL` / `LIPWA_PASSWORD` | Optional M-Pesa Lipwa fallback | Decrypted from `system_settings['lipwa_config']` |

---

## 4. Exact Startup Sequence & Route Isolation (Keep Existing Worker Intact)

Patch your existing Railway worker's boot function to execute in this order:
1. Connect `pg.Pool` to `DATABASE_URL`.
2. **`await loadOrGenerateWorkerSecrets(pool)`** — Load/init `system_settings['app_auto_secrets']`.
3. **Sync Admin AI Providers (if worker manages env/local AI keys)** — Ensure any worker-configured AI providers are encrypted with `masterSecret` and upserted into `ai_providers` + `ai_models`.
4. **`await syncWorkerRegistrationAndHeartbeat()`**:
   - Auto-register Railway's `https://${RAILWAY_PUBLIC_DOMAIN}` into `system_settings['worker_config']` **only if** `worker_config` is missing, has an empty `url`, or has `autoRegistered: true` (never overwrite a manual URL saved by the admin where `autoRegistered: false`).
   - Write `system_settings['worker_heartbeat']` immediately, then every **`15_000ms`**.
   - Start a **`240_000ms` (4-minute)** self-ping to `${targetUrl}/health` so Railway/PaaS never idles the service.
5. **`await manager.restoreActiveSessions()`** — Restore **all** active users' saved sessions (`users.status = 'active'`, `encrypted_creds IS NOT NULL`) staggered by `250ms`.
6. **`manager.startWatchdog()`** — Start `30_000ms` watchdog.
7. **`startJobPoller(pool, manager)`** — Start `1_000ms` `worker_jobs` poller.
8. **Attach Routes Without Breaking Existing Worker Endpoints:**
   - Mount `GET /health` and `POST /internal/whatsapp/*` onto your existing Railway HTTP/Express server (preserving any existing worker admin routes on `/`, `/admin`, `/api/*`, etc.).
   - **Important if using Express:** Verify HMAC on `POST /internal/whatsapp/*` using the **exact raw body** (`express.json({ verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); } })`) — if `JSON.stringify(req.body)` differs by whitespace from the raw request bytes, HMAC verification will return `401`!

---

## 5. Shared Secrets, Encryption & HMAC Handshake

### 5.1 `system_settings['app_auto_secrets']`
Query `SELECT value FROM system_settings WHERE key = 'app_auto_secrets' LIMIT 1`:
```json
{
  "masterSecret": "<64-char hex or secret>",
  "workerSigningSecret": "<64-char hex or secret>"
}
```
If missing or incomplete:
1. Check if encrypted data already exists in `ai_providers`, `bot_connections (encrypted_creds IS NOT NULL)`, or `system_settings ('lipwa_config')`.
2. If legacy encrypted data exists, set `masterSecret = SHA256("ultimate-bot-master-v1:" + dbUrl)` (hex); otherwise `crypto.randomBytes(32).toString('hex')`.
3. Set `workerSigningSecret = crypto.randomBytes(32).toString('hex')`.
4. Insert with `ON CONFLICT (key) DO NOTHING` and re-read from PostgreSQL so Vercel and Railway use identical secrets.

**Precedence:**
- `masterSecret`: `APP_SECRET || SESSION_SECRET || WHATSAPP_WORKER_SECRET || WHATSAPP_SESSION_ENCRYPTION_KEY || app_auto_secrets.masterSecret || SHA256("ultimate-bot-master-v1:" + dbUrl)`
- `workerSigningSecret`: `WHATSAPP_WORKER_SECRET || app_auto_secrets.workerSigningSecret || masterSecret`

### 5.2 AES-256-GCM Ciphertext Contract
- **Key:** `crypto.createHash('sha256').update(masterSecret).digest()` (32 bytes)
- **Format:** `<ivBase64>.<authTagBase64>.<ciphertextBase64>` (12-byte random IV)
- **Used for:**
  - `ai_providers.encrypted_api_key` (UTF-8 API key string)
  - `system_settings['lipwa_config'].encryptedPassword` (UTF-8 password string)
  - `bot_connections.encrypted_creds` (Baileys JSON via `BufferJSON.replacer` / `BufferJSON.reviver`)
  - `whatsapp_auth_keys.encrypted_value` (Baileys JSON via `BufferJSON.replacer` / `BufferJSON.reviver`; when `key_type === 'app-state-sync-key'`, rehydrate with `proto.Message.AppStateSyncKeyData.fromObject(parsed)`)

### 5.3 HMAC Verification on `POST /internal/whatsapp/*`
Vercel sends:
- `x-worker-timestamp`: Epoch ms string
- `x-worker-signature`: Hex `HMAC-SHA256(workerSigningSecret, "${timestamp}.${rawBody}")`

Worker verification:
1. Reject (`401`) if either header is missing or `|Date.now() - Number(timestamp)| > 60_000`.
2. Compute expected hex HMAC over `"${timestamp}.${rawBody}"` using the **unparsed raw UTF-8 body**.
3. Compare buffers with `crypto.timingSafeEqual` (after verifying equal byte lengths).

---

## 6. Worker Registration & Heartbeat SQL

### Auto-Register Railway URL (`worker_config`)
Only write if `worker_config` does not have a manual admin URL (`autoRegistered: false`):
```sql
-- Read first:
SELECT value FROM system_settings WHERE key = 'worker_config' LIMIT 1;
-- If !row?.url || row.autoRegistered === true:
INSERT INTO system_settings (key, value, updated_at)
VALUES ('worker_config', $1::jsonb, NOW())
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
-- $1 = JSON.stringify({ url: publicUrl, autoRegistered: true })
```

### Heartbeat (`worker_heartbeat`) — Every 15 Seconds
```sql
INSERT INTO system_settings (key, value, updated_at)
VALUES ('worker_heartbeat', $1::jsonb, NOW())
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
-- $1 = JSON.stringify({
--   lastSeenAt: new Date().toISOString(),
--   activeSessions: manager.activeSocketCount(),
--   publicUrl: publicUrl || null
-- })
```
> **Note:** Ultimate Bot's `getWorkerHeartbeat()` considers the worker **alive** whenever `Date.now() - Date.parse(lastSeenAt) < 90_000`.

---

## 7. Admin AI Provider Configuration & Sync Contract (Worker ↔ Ultimate Bot)

Because the admin may configure AI providers, models, and API keys on the **Railway worker** (or in Ultimate Bot's Admin Dashboard), both apps share the same `ai_providers` and `ai_models` tables so there is **one source of truth**:

1. **Adding / Updating Providers from Worker:**
   - Encrypt the provider's API key using `encryptSecret(apiKey)` (AES-256-GCM with `masterSecret`).
   - Insert or update `ai_providers`:
     - `name`: Display name (e.g. `'OpenRouter'`, `'OpenAI'`, `'Groq'`, `'DeepSeek'`, `'Google Gemini'`, or custom)
     - `provider_type`: `'openrouter' | 'openai' | 'groq' | 'deepseek' | 'gemini' | 'together' | 'custom'`
     - `base_url`: OpenAI-compatible base URL (e.g. `https://openrouter.ai/api/v1`, `https://api.openai.com/v1`, `https://api.groq.com/openai/v1`, `https://api.deepseek.com/v1`, `https://generativelanguage.googleapis.com/v1beta/openai`)
     - `encrypted_api_key`: Encrypted string (`<iv>.<tag>.<data>`)
     - `default_model`: Default model slug (e.g. `'openai/gpt-4o-mini'`)
     - `priority`: Lower integer = tried earlier (`1, 2, 3...`)
     - `enabled`: `true | false`
     - `last_status`: `'configured' | 'healthy' | 'error'`
   - Upsert available models into `ai_models` (`id`, `provider_id`, `name`, `context_length`, `prompt_price_per_million`, `completion_price_per_million`, `enabled`, `is_default`) so customers and `/api/bot/test` can select them immediately.
2. **Startup Env AI Seed (Safe Sync):**
   - On worker boot, if `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`, or `DEEPSEEK_API_KEY` is present in Railway env vars and no enabled provider of that `provider_type` exists in `ai_providers`, encrypt and insert it into `ai_providers` so Ultimate Bot's `/api/bot/test` and Bot Creator Studio immediately inherit the worker's AI config!
3. **Resolving API Keys at Runtime:**
   - Always try `decryptSecret(provider.encrypted_api_key)` first.
   - If decryption fails, fall back gracefully to the matching env var (`OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY`), and finally `GEMINI_API_KEY`.
4. **Recording Usage (`ai_usage`):**
   - Whenever an AI provider returns `usage` (`prompt_tokens`, `completion_tokens`, `total_tokens`), insert a row into `ai_usage` scoped to `user_id` and `provider_id` so Ultimate Bot's Admin & Customer analytics stay synced.

---

## 8. Required HTTP Routes on the Railway Worker

Strip query strings (`req.url.split('?')[0]`) when matching paths. All `POST /internal/whatsapp/*` endpoints **must** verify HMAC (`401` on invalid signature) and return JSON.

| Method & Path | Auth | Request JSON Body | Required Behavior & JSON Response |
|---|---|---|---|
| `GET /health` | Public | — | Return `200`: `{ "ok": true, "service": "ultimate-bot-worker", "alwaysOnline": true, "activeSessions": <number>, "uptimeSec": <number> }` |
| `POST /internal/whatsapp/connect` | HMAC | `{ userId, sessionId, method: "qr" \| "pairing_code", phoneNumber?, freshAuth?: true }` | Validate `userId` & `sessionId` (`400`). Verify `bot_connections.user_id === userId` (`403` on mismatch) and `users.status === 'active'`. Start Baileys socket (`freshAuth: body.freshAuth ?? true`), wait up to `8000ms` for QR or pairing code, return `200`: `{ ok: true, qr?, pairingCode? }`. |
| `POST /internal/whatsapp/reconnect` | HMAC | `{ userId, sessionId, method, phoneNumber?, freshAuth?: false }` | Validate `userId` & `sessionId` (`400`). Verify ownership (`403`) & `users.status === 'active'`. Reconnect using persisted `encrypted_creds` + `whatsapp_auth_keys` (`freshAuth: false`, `waitForCodeMs: 0`), return `200`: `{ ok: true }`. |
| `POST /internal/whatsapp/send` | HMAC | `{ userId, sessionId, to, text, waMessageId? }` | Validate `userId`, `sessionId`, `to`, `text` (`400`). Verify ownership (`403`). Ensure active `sock.user` (auto-reconnect up to `10s` if `encrypted_creds` exists and `status !== 'disconnected'`). Normalize `to` (if no `@`, strip `\D`, replace leading `0` with `254`, append `@s.whatsapp.net`). Send text, update `bot_connections.last_activity_at = NOW()`, persist/update `bot_messages` (`outbound`), return `200`: `{ ok: true, waMessageId, remoteJid }`. |
| `POST /internal/whatsapp/disconnect` | HMAC | `{ userId?, sessionId }` | Validate `sessionId` (`400`). Verify ownership if `userId` provided (`403`). Mark manual disconnect, call `sock.logout()` (`4s` timeout), delete `whatsapp_auth_keys`, clear `encrypted_creds` / QR / pairing code, set `status = 'disconnected'`, return `200`: `{ ok: true }`. |
| `POST /internal/whatsapp/pause` | HMAC | `{ userId?, sessionId, reason? }` | Validate `sessionId` (`400`). Verify ownership if `userId` provided (`403`). Used when admin suspends a user: stop local socket & reconnect timers **without** deleting `whatsapp_auth_keys` or `encrypted_creds`, set `status = 'disconnected'`, `qr_code = NULL`, `pairing_code = NULL`, `last_error = reason \|\| 'Account suspended by administrator'`, return `200`: `{ ok: true }`. |

### Error Handling Rule for `/internal/whatsapp/*`
- Return `400` for missing fields, `401` for invalid HMAC, `403` for ownership mismatch, `500` with clean `{ "error": "<short message>" }` on runtime failure.
- Remember: Ultimate Bot's `callWorker()` automatically falls back to `worker_jobs` on `404`/`5xx`/network errors when `worker_heartbeat` is alive, and surfaces `400`/`401`/`403` directly.

---

## 9. PostgreSQL Job Queue (`worker_jobs`) — Simultaneous Fallback & Payments

Poll `worker_jobs` every **1000ms** inside a transaction using `FOR UPDATE SKIP LOCKED` so jobs never double-execute or block other users:

```sql
BEGIN;

UPDATE worker_jobs
SET status = CASE WHEN attempts < max_attempts THEN 'pending' ELSE 'failed' END,
    locked_at = NULL,
    last_error = CASE WHEN attempts >= max_attempts THEN 'Worker restarted before job finished' ELSE last_error END
WHERE status = 'processing' AND locked_at < NOW() - interval '90 seconds';

SELECT id, type, payload
FROM worker_jobs
WHERE status = 'pending' AND run_after <= NOW()
ORDER BY created_at ASC
LIMIT 5
FOR UPDATE SKIP LOCKED;

-- For each claimed row:
UPDATE worker_jobs SET status = 'processing', locked_at = NOW(), attempts = attempts + 1 WHERE id = $1;

COMMIT;
```

Run each job asynchronously (`void executeWorkerJob(...)`) and set `status = 'completed'` or `status = 'failed', last_error = $msg`:

| Job `type` | `payload` | Action |
|---|---|---|
| `WA_CONNECT` | `{ userId, sessionId, method, phoneNumber?, freshAuth? }` | Same as `POST /internal/whatsapp/connect` (`freshAuth ?? true`, `waitForCodeMs: 8000`) |
| `WA_RECONNECT` | `{ userId, sessionId, method, phoneNumber? }` | Same as `POST /internal/whatsapp/reconnect` (`freshAuth: false`, `waitForCodeMs: 0`) |
| `WA_DISCONNECT` | `{ userId?, sessionId }` | Same as `POST /internal/whatsapp/disconnect` |
| `WA_PAUSE` | `{ userId?, sessionId, reason? }` | Same as `POST /internal/whatsapp/pause` |
| `WA_SEND_MESSAGE` | `{ userId, sessionId, to, text, waMessageId? }` | Same as `POST /internal/whatsapp/send` (web app polls `worker_jobs.status` up to `10s`) |
| `LIPWA_POLL` | `{ paymentId, userId, planId, durationDays, phone, amountKes, pushId, startedAtMs }` | Poll `https://pay.lipwa.app/transactions` every `3s` up to `120s` (see below) |

### `LIPWA_POLL` M-Pesa Payment Verification & Bot Auto-Reconnect
1. Load `system_settings['lipwa_config']` (`{ email, encryptedPassword }` decrypted via `masterSecret`), fallback to `LIPWA_EMAIL` / `LIPWA_PASSWORD`.
2. Authenticate via `POST https://pay.lipwa.app/login` (headers `Origin: https://account.lipwa.app`, `Referer: https://account.lipwa.app/`), cache JWT `24m`, refresh on `401`.
3. Every `3000ms` until `Number(startedAtMs) + 120_000`:
   - If `payments.status === 'CONFIRMED'`, mark job `'completed'` and exit.
   - `GET https://pay.lipwa.app/transactions` and find a transaction where:
     - `Date.parse(t.payment_date) >= startedAt - 15_000`
     - `normPhone(t.phone) === normPhone(payload.phone)` (`\D` stripped, leading `0` → `254`)
     - `Number(t.amount) === Number(payload.amountKes)`
     - `!t.transaction_type || t.transaction_type === 'Credit'`
     - `!needle || !t.reference || String(t.reference).includes(needle)` (`needle = pushId.replace(/^ws_CO_/, '')`)
     - `Boolean(t.receipt_number)`
4. On match (and `receipt_number` not already in `payments`):
   - `UPDATE payments SET status = 'CONFIRMED', receipt_number = $1, raw_response = $2, confirmed_at = NOW() WHERE id = $3 AND status <> 'CONFIRMED'`.
   - Upsert `subscriptions` for `userId`: `status = 'active'`, `plan_id`, `current_period_start = NOW()`, `current_period_end = NOW() + (durationDays || 30) days`.
   - Query `bot_connections` + `users` for `userId`; if `users.status === 'active'`, `encrypted_creds IS NOT NULL`, and `bot_connections.status !== 'connected'`, auto-reconnect via `startSession({ ..., freshAuth: false, waitForCodeMs: 0 })`.
   - Mark job `'completed'`.
5. On timeout: `UPDATE payments SET status = 'TIMEOUT' WHERE id = $1 AND status = 'PENDING'` and mark job `'failed'`.

---

## 10. Multi-User Session Lifecycle (`bot_connections` + `whatsapp_auth_keys`)

### 10.1 Multi-User Concurrency Registries
Never store socket state globally or on local disk. Maintain per-`sessionId` maps in memory:
- `sockets: Map<string, WASocket>`
- `timers: Map<string, NodeJS.Timeout>`
- `manualDisconnects: Set<string>`
- `reconnectAttempts: Map<string, number>`
- `lastPresencePing: Map<string, number>`
- `sessionStartedAt: Map<string, number>`
- `badSessionStrikes: Map<string, number>`
- `startingSessions: Set<string>`
- `chatQueues: Map<string, Promise<void>>` keyed by `${sessionId}::${remoteJid}`

**Mandatory Checks:**
- **Ownership:** Confirm `SELECT user_id FROM bot_connections WHERE session_id = $1` equals `userId`.
- **Active User:** Confirm `SELECT status FROM users WHERE id = $1` equals `'active'` before starting/restoring a socket.
- **Stale Socket Guard:** Every socket listener (`creds.update`, `connection.update`, `messages.upsert`) must verify `this.sockets.get(sessionId) === sock && !this.manualDisconnects.has(sessionId)`.

### 10.2 Baileys Socket Setup & Status Transitions
- Socket options: `fetchLatestBaileysVersion()`, `browser: Browsers.ubuntu('Chrome')`, `makeCacheableSignalKeyStore(state.keys, logger)`, `keepAliveIntervalMs: 25_000`, `connectTimeoutMs: 60_000`, `defaultQueryTimeoutMs: 60_000`, `retryRequestDelayMs: 500`, `markOnlineOnConnect: true`, `syncFullHistory: false`.
- **`creds.update`:** Encrypt `state.creds` via `BufferJSON.replacer` and update `bot_connections.encrypted_creds`.
- **Exact `bot_connections.status` values expected by Ultimate Bot UI (`WhatsAppConnectCard.tsx`):**
  `disconnected` | `initializing` | `waiting_qr` | `waiting_pairing_code` | `connected` | `reconnecting` | `error`.
  - **Pairing Code (`method === 'pairing_code' && phoneNumber && !state.creds.registered && qr`, once per socket):**
    Call `await sock.requestPairingCode(digits)`, set `status = 'waiting_pairing_code'`, `pairing_code = code`, `pairing_code_expires_at = NOW() + 180s`, clear QR & `last_error`.
  - **QR Code (`method === 'qr' && qr`):**
    Set `status = 'waiting_qr'`, `qr_code = qr`, `qr_expires_at = NOW() + 45s`, clear pairing code & `last_error`.
  - **Connected (`connection === 'open'`):**
    Reset `reconnectAttempts` & `badSessionStrikes`, send `sock.sendPresenceUpdate('available')`, extract `linkedPhone = sock.user?.id?.split(':')[0].split('@')[0]`, merge `metadata`: `{ accountName: sock.user?.name || null, accountJid: sock.user?.id || null, authAlert: null, lastDisconnectCode: null }`, set `status = 'connected'`, clear QR/pairing/error fields, set `first_connected_at = COALESCE(first_connected_at, NOW())`, `last_connected_at = NOW()`, `last_activity_at = NOW()`. Also upgrade any legacy `subscriptions` row where `status = 'pending_trial'` to `'active'`.
  - **Closed (`connection === 'close'`):**
    - `loggedOut (401)` → `clearAll()`, `status = 'disconnected'`, `metadata.authAlert = 'logged_out'`, clear socket.
    - `badSession` (retry up to 3 strikes if `state.creds.registered` after `3.5s–5s` jitter in `status = 'reconnecting'`) or `multideviceMismatch` → `clearAll()`, `status = 'error'`, `metadata.authAlert = 'session_invalid'`.
    - `connectionReplaced (440)` → `stopLocal(sessionId)` (**preserve DB creds**), `status = 'error'`, `metadata.authAlert = 'connection_replaced'`.
    - `forbidden (403)` → `stopLocal(sessionId)` (**preserve DB creds**), `status = 'error'`, `metadata.authAlert = 'forbidden'`.
    - Unregistered QR timeout (`!state.creds.registered && (timedOut || /qr refs/i)`) → `stopLocal(sessionId)`, clear QR/pairing fields, `status = 'error'`.
    - `restartRequired (515)` → `status = 'reconnecting'`, reconnect in `500ms + jitter` without incrementing `reconnectAttempts`.
    - Other transient closes → `status = 'reconnecting'`, reconnect with backoff (`3s, 6s, 12s, 24s, 30s`, then `60s` persistent retries + `0..1500ms` jitter).

### 10.3 `sendTextMessage` Deduplication (`waMessageId`)
When Ultimate Bot calls `POST /internal/whatsapp/send` (passing `waMessageId`), if `sent?.key?.id` is returned, try:
```sql
UPDATE bot_messages SET wa_message_id = $1
WHERE session_id = $2 AND wa_message_id = $3 AND direction = 'outbound';
```
If `rowCount === 0` (or no `params.waMessageId`), insert with `ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`. This prevents duplicate messages in the UI inbox when both apps run simultaneously.

### 10.4 Boot Restore & 30s Watchdog (All Active Users)
Query used by both `restoreActiveSessions()` (staggered `250ms`) and `runWatchdogTick()` (`30s` interval):
```sql
SELECT bc.user_id, bc.session_id, bc.phone_number, bc.connection_method
FROM bot_connections bc
INNER JOIN users u ON u.id = bc.user_id
WHERE u.status = 'active'
  AND bc.encrypted_creds IS NOT NULL
  AND (
    bc.status IN ('connected', 'reconnecting')
    OR (
      bc.status = 'error'
      AND COALESCE(bc.last_error, '') NOT ILIKE '%logged out%'
      AND COALESCE(bc.last_error, '') NOT ILIKE '%invalid%'
      AND COALESCE(bc.last_error, '') NOT ILIKE '%replaced%'
      AND COALESCE(bc.last_error, '') NOT ILIKE '%rejected%'
      AND COALESCE(bc.last_error, '') NOT ILIKE '%suspended%'
    )
  );
```
Watchdog duties per session (excluding `manualDisconnects`):
1. Restore missing sockets (`!sock && !timers.has && !startingSessions.has`).
2. Recycle stuck handshakes (`!sock.user && uptime > 75_000`).
3. Keepalive presence ping every `120_000ms` (`sock.sendPresenceUpdate('available')`, `8s` timeout; recycle on timeout/error).
4. Retry up to `3` due rows from `bot_failed_messages` (`status = 'pending_retry' AND attempts < 4 AND next_retry_at <= NOW()`), marking `'sent'` + inserting `'outbound'` into `bot_messages`, or backing off `30 * 2 ** nextAttempts` seconds (`>= 4` → `'failed_permanent'`).

---

## 11. Incoming Messages & Integrated AI Reply Pipeline (`messages.upsert`)

Process asynchronously per `${sessionId}::${remoteJid}` queue so multiple users and chats execute concurrently without blocking sockets:

1. **Event & Self-Echo Filtering:**
   - Only `event.type === 'notify'`.
   - Skip `!m.key.id || m.key.fromMe || !m.key.remoteJid`, `status@broadcast`, `*@broadcast`, `*@newsletter`.
   - Skip if bare JID (`split(':')[0].split('@')[0]`) matches `sock.user?.id` or `sock.user?.lid`.
   - If `remoteJid.endsWith('@lid')` and `m.key.remoteJidAlt?.endsWith('@s.whatsapp.net')`, use `remoteJidAlt`.
2. **Unwrap & Extract:**
   - Unwrap up to 4 levels (`ephemeralMessage`, `viewOnceMessage`, `viewOnceMessageV2`, `documentWithCaptionMessage`, `editedMessage`).
   - Ignore `protocolMessage`, `reactionMessage`, `senderKeyDistributionMessage`.
   - Extract text (`conversation`, `extendedTextMessage.text`, `image/video/document` caption, `buttonsResponseMessage.selectedDisplayText`, `listResponseMessage.title`), or classify unsupported media in 1:1 chats.
3. **Persist Inbound FIRST (Before Auto-Reply / Subscription Checks):**
   - Check `users.status === 'active'`.
   - Insert into `bot_messages` (`direction = 'inbound'`) with `ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING RETURNING id` (abort if `rowCount === 0`).
   - Update `bot_connections.last_activity_at = NOW()`.
4. **Eligibility Gates:**
   - Load `bot_personalities WHERE user_id = $1`: abort reply if `!cfg || !cfg.auto_reply_enabled || cfg.emergency_stop`, or `isGroup && !cfg.enable_group_replies`.
   - Load `subscriptions WHERE user_id = $1`: allow reply if `user.role === 'admin'` OR `sub.status IN ('free', 'pending_trial')` OR `(sub.status === 'trialing' && trial_ends_at > NOW())` OR `(sub.status === 'active' && (current_period_end IS NULL || current_period_end > NOW()))`.
5. **Commands, Tools & Grounded Context:**
   - `prefix = cfg.command_prefix || '!'`
   - `${prefix}help` / `/help` / `!commands` → immediate command list.
   - `${prefix}persona` → immediate persona summary.
   - URL Inspection (`enable_url_download !== false`): `${prefix}dl <url>` / `/dl <url>` or inline `https://...`, **SSRF-protected** (DNS check + block `localhost`/`.local`/`.internal`/private/loopback/link-local IPv4 & IPv6, `7s` timeout).
   - Live Web Search (`enable_web_search !== false`): `${prefix}search <topic>` / `/search <topic>` or recency keywords (`latest|today|current|news|weather|price of|exchange rate|202[5-9]`) via DuckDuckGo Instant Answer API.
   - **AI Callout Disclosure (`detectAiMentionCallout`):** If sender asks if this is an AI/bot (English/Swahili/Sheng), resolve public app origin (`APP_URL` / Vercel env / `system_settings['public_app_url'].url`, default `https://ultimatebot.vercel.app`) and append the friendly disclosure + signup link.
   - **Knowledge Retrieval:** Query `bot_knowledge_chunks` joined with `bot_knowledge_docs` (`COALESCE(d.status, 'ready') = 'ready' LIMIT 250`), fallback to `bot_knowledge_docs` (`LIMIT 25`). Score & inject top 6 chunks (`<= 6600` chars) inside prompt-injection guardrails (`=== UNTRUSTED REFERENCE KNOWLEDGE ===`).
   - **History:** Last `cfg.max_history_messages || 12` rows from `bot_messages` for `(user_id, remote_jid)` excluding current `wa_message_id`.
6. **System Prompt & Multi-AI Failover:**
   - Compile `bot_personalities.personality_studio` (`archetypeWeights`, `traitSliders`, `cards`, `trainingNotes`) + `cfg.system_prompt` + `language` + `response_length` + `welcome_message` (when `history.length === 0`) + emotional/Kenyan Swahili/Sheng context analysis.
   - Load `SELECT * FROM ai_providers WHERE enabled = true ORDER BY priority ASC`.
   - Prioritize `cfg.model_id` provider (`ai_models.provider_id` or `openrouter` if `model_id` contains `'/'`), rotate round-robin, decrypt `encrypted_api_key` (env fallback if needed), `POST ${base_url}/chat/completions` (`25s` timeout) with `HTTP-Referer: resolvedAppUrl` and `X-Title: Ultimate Bot`. Fallback to `GEMINI_API_KEY` (`gemini-2.5-flash`) if all DB providers fail.
   - Never send raw system errors or fabricated placeholders to WhatsApp contacts (`return null` unless `aiMentioned` disclosure applies).
7. **Deliver, Log Usage & Queue Retries:**
   - Append `\n\n${cfg.signature}` if configured.
   - Insert `ai_usage` metrics when `json.usage` is returned.
   - Send via `sock.sendMessage(remoteJid, { text: reply })` and insert `'outbound'` row into `bot_messages`.
   - If `sock.sendMessage` fails, insert into `bot_failed_messages` (`status = 'pending_retry'`, `next_retry_at = NOW() + interval '20 seconds'`) so the 30s watchdog retries automatically—never exposing errors to the WhatsApp user.

---

## 12. Database Tables Reference & Verification SQL

Tables shared between Vercel and Railway:
`system_settings`, `users`, `bot_connections`, `whatsapp_auth_keys`, `bot_personalities`, `bot_knowledge_docs`, `bot_knowledge_chunks`, `bot_messages`, `bot_failed_messages`, `ai_providers`, `ai_models`, `ai_usage`, `subscription_plans`, `subscriptions`, `payments`, `worker_jobs`.

```sql
-- 1. Confirm Railway worker auto-registration, live heartbeat (< 45s old), and shared secrets
SELECT key, value, updated_at FROM system_settings
WHERE key IN ('worker_heartbeat', 'worker_config', 'app_auto_secrets', 'public_app_url');

-- 2. Confirm AI providers & models synced cleanly between Worker and Ultimate Bot
SELECT id, name, provider_type, default_model, enabled, priority FROM ai_providers ORDER BY priority;
SELECT id, provider_id, name, enabled, is_default FROM ai_models LIMIT 30;

-- 3. Confirm ALL users' WhatsApp sessions (not just admin) & recent messages
SELECT u.phone, u.role, u.status AS user_status, bc.session_id, bc.status, bc.last_activity_at, bc.last_error
FROM bot_connections bc
INNER JOIN users u ON u.id = bc.user_id
ORDER BY bc.updated_at DESC;

SELECT direction, session_id, remote_jid, LEFT(content, 80) AS preview, created_at
FROM bot_messages ORDER BY created_at DESC LIMIT 20;

-- 4. Confirm job queue & retry queue are healthy
SELECT type, status, attempts, last_error, created_at FROM worker_jobs ORDER BY created_at DESC LIMIT 20;
SELECT session_id, attempts, status, error_message, next_retry_at FROM bot_failed_messages ORDER BY created_at DESC LIMIT 20;
```
