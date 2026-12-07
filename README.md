<div align="center">

![Ultimate Bot WhatsApp Worker Banner](./docs/assets/ultimate-bot-banner.gif)

# Ultimate Bot — WhatsApp Worker & Admin Console

**Persistent Baileys WhatsApp Multi-Device Worker, Encrypted Single-Database Sync, Multi-Provider AI Router & Installable PWA/WebView Admin App**

[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-ESM_Server-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![WhatsApp Baileys](https://img.shields.io/badge/Baileys-7.0_Multi--Device-25D366?style=for-the-badge&logo=whatsapp&logoColor=white)](https://github.com/WhiskeySockets/Baileys)
[![Neon PostgreSQL](https://img.shields.io/badge/Neon-Single_PostgreSQL-00E599?style=for-the-badge&logo=postgresql&logoColor=080D0A)](https://neon.tech/)
[![PWA & WebView](https://img.shields.io/badge/PWA_%26_WebView-Installable-00E676?style=for-the-badge&logo=googlechrome&logoColor=080D0A)](#-installable-pwa--webview-support)

</div>

---

## Live Architecture Flow

<div align="center">

![Ultimate Bot Worker Pipeline](./docs/assets/worker-flow.gif)

</div>

**Ultimate Bot WhatsApp Worker** (`@workspace/api-server`) is a standalone, always-on Node.js service designed to keep WhatsApp Multi-Device sessions (`@whiskeysockets/baileys`) connected 24/7, share **one single Neon PostgreSQL database** with the main web application (Vercel), and provide a mobile-first, installable **PWA & WebView Admin Console**.

---

## Key Capabilities

### 1. WhatsApp Multi-Device Runtime (`session-manager.ts`, `identity-resolver.ts`, `status-service.ts`)
- **Pairing Code & QR Linking**: Pair an Android or iOS WhatsApp account via **8-character Pairing Code** (automatically normalizing local Kenyan `07XXXXXXXX` numbers to `2547XXXXXXXX`) or **QR Code** rendered directly in the console.
- **Persistent Session Restoration**: Encrypted Baileys credentials (`bot_connections.encrypted_creds`) and Signal keys (`whatsapp_auth_keys`) are serialized and stored in Neon PostgreSQL so active sessions automatically reconnect on server restart and cleanly survive WhatsApp's post-pairing `515` stream restart handshake.
- **Baileys 7 LID-to-PN Identity Resolution**: Handles `contacts.upsert`, `contacts.update`, `lid-mapping.update`, `messaging-history.set`, and `signalRepository.lidMapping` to resolve `@lid` senders cleanly without ever fabricating phone numbers for unresolved LIDs.
- **Priority Status Viewer**: Monitors eligible `status@broadcast` updates per contact preference (`all` / `selected` / `exclude`), filters image/video/text updates, delivers downloads to the owner self-chat, expires updates at 24h, and strictly respects view-once protections.
- **Per-Chat Queuing & Deduplication**: Incoming messages (`messages.upsert`) are processed sequentially per chat JID and deduplicated in `bot_messages` (`ON CONFLICT DO NOTHING`).

### 2. Interactive `.menu`, Modular Features & AI Router (`menu-router.ts`, `feature-modules.ts`, `ai-router.ts`)
Once connected to your WhatsApp device, the worker routes commands and conversations per user (`bot_user_settings`):

| Trigger / Command | Behavior |
| :--- | :--- |
| **`.menu`** (or `!help`) | Opens the 9-category interactive menu; reply `1`–`9` for categories or `0` to go back. |
| **`.status ...`** | Owner-only Status Viewer commands (`list`, `dl`, `watch`, `unwatch`, `all`, `downloads on|off`, `settings`). |
| **`.schedule`** / **`!remind`** | Schedules one-off, daily, or weekly messages and WhatsApp reminders. |
| **`.group` / `.tagall` / `.warn` / `.antilink`** | Modular group management, welcome/goodbye greetings, anti-link, and anti-spam flood protection. |
| **`.weather` / `.calc` / `.tr` / `.poll` / `.sticker`** | Safe math evaluator, Open-Meteo weather, AI translation, native polls, and sticker conversion. |
| **`!search <query>`** / **`!dl <url>`** | Live DuckDuckGo search grounding and SSRF-safe public media link extraction. |
| **Natural Chat Messages** | Combines `bot_personalities`, `bot_user_settings`, `bot_contact_profiles` (likes, mood, masked-hurt detection), uploaded docs, and conversation history across priority-ordered **OpenRouter / OpenAI / Groq / DeepSeek / Gemini / Together** failover providers without silent fake fallback copy. |

### 3. Single Shared Neon Database (`neon-auth-state.ts`, `platform-schema.ts`)
This worker uses **one shared Neon PostgreSQL database** (`NEON_DATABASE_URL`) alongside the main application (see [`VERCEL_UPDATE.md`](./VERCEL_UPDATE.md) for the complete SQL migration and Vercel integration guide):

| Shared Neon Table | Purpose in Worker |
| :--- | :--- |
| `users` & `subscriptions` | Verifies active admin/user accounts and active/trialing subscription status. |
| `bot_connections` & `whatsapp_auth_keys` | Tracks isolated per-user sessions, connection state, and AES-256-GCM encrypted Baileys Signal keys. |
| `whatsapp_lid_mappings` & `whatsapp_contacts` | Stores persistent LID-to-phone mappings, normalized contacts, and per-contact status watch modes. |
| `whatsapp_status_preferences` & `whatsapp_status_items` | Stores Status Viewer monitoring rules and deduplicated 24h non-view-once status history. |
| `bot_user_settings` & `bot_scheduled_messages` & `bot_group_warnings` | Stores per-user command prefix, module toggles, scheduled messages, and group moderation warnings. |
| `bot_personalities`, `bot_contact_profiles`, `bot_knowledge_docs`, `bot_messages` | Powers AI personalities, emotion/masked-pain memory, RAG docs, and deduplicated message history. |
| `ai_providers`, `ai_models`, `ai_usage`, `worker_jobs`, `bot_failed_messages` | Stores encrypted AI provider keys, usage logs, background jobs, and retry queues. |

### 4. Separated Auth (`/login`) & Admin Console (`/`)
- **`GET /login`**: Standalone Admin Sign-In page protected by server-side rate-limited PIN verification (`WORKER_ADMIN_PIN`), Show/Hide PIN toggle, and a one-time first-run PIN setup form if `WORKER_ADMIN_PIN` is not yet set in environment secrets.
- **`GET /`**: Redirects unauthenticated visitors (`302`) to `/login`. Once unlocked, renders the full dashboard with:
  - Live Worker & Neon DB health monitor (`SELECT 1` + active Baileys socket count)
  - Public HTTPS Worker URL copy card for setting `WHATSAPP_WORKER_URL` in Vercel
  - Step-by-step architecture & command reference guide
  - WhatsApp device pairing, reconnection, and session wipe controls
  - AI Provider manager with auto-populated Base URL / Model presets and field-by-field documentation

### 5. Installable PWA & WebView Support
- **Web App Manifest** (`/manifest.webmanifest`) with `display: "standalone"` and separate PNG icons:
  - `/pwa-192x192.png` (`192x192`, `purpose: "any"`)
  - `/pwa-512x512.png` (`512x512`, `purpose: "any"`)
  - `/pwa-maskable-512x512.png` (`512x512`, `purpose: "maskable"`)
  - `/apple-touch-icon.png` (`180x180`, opaque iOS home-screen icon)
  - `/icon.svg` (vector icon)
- **Service Worker** (`/service-worker.js`) caches static shell assets and provides offline status handling while keeping `/`, `/login`, `/health`, and `/admin/api/*` network-fresh so auth redirects always stay accurate.
- **WebView-Ready Cookies**: Over HTTPS, admin sessions issue `HttpOnly; SameSite=None; Secure; Partitioned` cookies so authentication persists seamlessly inside Android `WebView`, iOS `WKWebView`, PWAs, and embedded frames.

---

## Main App & Worker HTTP API

### Public & Admin UI Routes

| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET` / `HEAD /health` | Public | Runs `SELECT 1` against Neon and returns `{ ok, service, database, activeSessions }`. |
| `GET /login` | Public | Standalone Admin Sign-In page (redirects to `/` if already signed in). |
| `GET /` | Session Cookie | Admin Console Dashboard (redirects `302` to `/login` when unauthenticated). |
| `GET /manifest.webmanifest` | Public | PWA installation manifest. |
| `GET /service-worker.js` | Public | PWA service worker script. |
| `GET /admin/api/session` | Public | Returns `{ authenticated, pinConfigured, needsSetup }`. |
| `POST /admin/api/login` | Public (CSRF-checked) | Verifies `WORKER_ADMIN_PIN` (rate-limited) and sets the `HttpOnly` admin session cookie. |
| `POST /admin/api/setup-pin` | Public (First-run) | Sets a temporary `scrypt`-hashed PIN only when `WORKER_ADMIN_PIN` is unset. |
| `POST /admin/api/logout` | Session Cookie | Clears the active admin session cookie. |
| `GET /admin/api/providers` | Session Cookie | Lists configured AI providers (plaintext API keys are never returned). |
| `POST /admin/api/providers/save` | Session Cookie | Creates or updates an AI provider with AES-256-GCM encrypted `apiKey`. |
| `GET` / `POST /admin/api/features*` | Session Cookie | Inspects and toggles global Admin Function Switches (`aiRepliesEnabled`, `autoReplyEnabled`, `interactiveMenuEnabled`, `statusViewerEnabled`, `mediaToolsEnabled`, `groupManagementEnabled`, `schedulingEnabled`, `utilitiesEnabled`, `memoryAndEmotionEnabled`, `flirtFeatureEnabled`, `pairingCodeEnabled`, `qrPairingEnabled`, `maintenanceMode`) persisted in Neon `system_settings`. |
| `POST /admin/api/whatsapp/*` | Session Cookie | Checks `status` (verifying `creds.registered`), starts `connect` (12s pairing code/QR wait), triggers `reconnect`, or executes `disconnect`. |

### Main App Bridge Routes (31 HMAC-SHA256 Signed POST Routes + `/internal/ws`)

Requests from the main Vercel application must include `X-Worker-Timestamp` (13-digit Unix ms within 60 seconds) and `X-Worker-Signature` (`HMAC-SHA256(APP_SECRET, "${timestamp}.${rawBody}")`), plus `/internal/ws?userId=...&ts=...&sig=...` for real-time WebSocket streaming and atomic Neon leader-lease coordination (`worker-lease.ts`) for always-on rolling deploys. See [`VERCEL_UPDATE.md`](./VERCEL_UPDATE.md) for the complete API contract, SQL migration, always-on cron/ensure handlers, and Vercel integration steps:

- Session lifecycle & Always-On: `/connect`, `/reconnect`, `/disconnect`, `/pause`, `/ping`, `/diagnostics`, `/channel/ensure`
- Messaging & media: `/send`, `/send-media`, `/send-location`, `/send-contact`, `/react`, `/edit`, `/delete`, `/pin`, `/ephemeral`, `/read`, `/presence`, `/poll`, `/status`, `/group/metadata`, `/action`
- v3.0.0 Platform & Automation: `/contacts/list`, `/contacts/sync`, `/contacts/update`, `/statuses/list`, `/statuses/download`, `/statuses/preferences`, `/settings`, `/schedules`, `/retries`

---

## Environment Variables

Configure these server-side environment secrets (see `.env.example`):

| Variable | Required | Description |
| :--- | :--- | :--- |
| `NEON_DATABASE_URL` | Yes | Connection string for the **single shared Neon PostgreSQL database**. |
| `APP_SECRET` | Yes | Master secret shared with the main Vercel app (used for AES-256-GCM encryption & HMAC-SHA256 verification). |
| `WORKER_ADMIN_PIN` | Recommended | 8+ character admin PIN used to unlock `/login`. |
| `PORT` | Optional | HTTP server bind port (defaults to `3000` on `0.0.0.0`). |
| `LOG_LEVEL` | Optional | Pino log level (`trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent`). |

---

## Local Development & Commands

```bash
# 1. Install workspace dependencies
npm install

# 2. Typecheck all workspaces
npm run typecheck

# 3. Build and start in development mode (port 3000)
npm run dev

# 4. Production build & run
npm run build
npm run start
```

---

## Project Structure

```text
.
├── .env.example                               # Required environment variable keys
├── package.json                               # npm workspaces root scripts
├── docs/assets/                               # Animated README banners & flow GIFs
├── artifacts/
│   ├── api-server/
│   │   ├── build.mjs                          # esbuild production bundler
│   │   └── src/
│   │       ├── index.ts                       # Worker entry point
│   │       ├── lib/logger.ts                  # Pino logger with safe level normalization
│   │       └── whatsapp/
│   │           ├── index.ts                   # HTTP + WebSocket server, PWA routes & 30 HMAC bridge endpoints
│   │           ├── platform-schema.ts         # Idempotent Neon schema migrations (v3.0.0 tables)
│   │           ├── identity-resolver.ts       # Baileys 7 LID-to-PN resolver & contact directory
│   │           ├── status-service.ts          # Privacy-safe Status Viewer & owner chat downloader
│   │           ├── user-settings.ts           # Per-user bot settings, schedules & group warnings
│   │           ├── feature-modules.ts         # Moderation, math/weather/translate, stickers & schedules
│   │           ├── menu-router.ts             # Interactive .menu navigator & command router
│   │           ├── ws-hub.ts                  # Pure-Node RFC 6455 WebSocket hub (/internal/ws, /admin/ws)
│   │           ├── admin-page.ts              # Separated /login and / dashboard HTML + Service Worker
│   │           ├── admin-auth.ts              # Timing-safe PIN auth, rate limiting & WebView cookies
│   │           ├── admin-api.ts               # Admin REST handlers for WhatsApp fleet, contacts, statuses & settings
│   │           ├── pwa-icons.ts               # Pure-Node PNG renderer (192, 512, maskable, Apple 180)
│   │           ├── neon-auth-state.ts         # Serialized Neon Baileys auth state + AES-256-GCM
│   │           ├── session-manager.ts         # Baileys socket lifecycle, watchdog & multi-session restore
│   │           └── ai-router.ts               # Commands, emotion radar & AI provider failover pool
│   └── mockup-sandbox/                        # Workspace UI sandbox package
├── lib/
│   ├── db/                                    # Shared Drizzle/pg database package
│   ├── api-spec/                              # Shared OpenAPI specification
│   ├── api-zod/                               # Generated Zod validation schemas
│   └── api-client-react/                      # Generated React Query hooks
└── scripts/                                   # Workspace utility scripts
```

---

## Security Safeguards

- **Server-Side Auth & Rate Limiting**: Admin PIN checks are verified strictly on the server with timing-safe comparison and per-client lockout after repeated failures; no credentials are stored in client HTML/JS.
- **End-to-End Secret Encryption**: WhatsApp auth keys, session credentials, and AI provider API keys are encrypted at rest with AES-256-GCM using `APP_SECRET` and are never returned to the browser.
- **SQL & SSRF Protection**: Every Neon database query is parameterized, and `!dl` / URL inspection blocks localhost, private IP ranges, and link-local addresses.
- **Strict Content Security Policy & Cookie Flags**: Admin pages enforce a strict CSP (`default-src 'none'`), CSRF `Origin` + `X-Admin-Request` checks on mutations, and `HttpOnly; SameSite=None; Secure; Partitioned` cookies over HTTPS.
