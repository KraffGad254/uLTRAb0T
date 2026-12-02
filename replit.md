# Ultimate Bot WhatsApp Worker

Persistent Baileys worker for the existing Vercel application, with a one-page mobile admin console at `/`.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the worker and admin console.
- `pnpm --filter @workspace/api-server run typecheck` — check the worker and server types.
- `pnpm --filter @workspace/api-server run build` — create the production server bundle.
- Required Replit Secrets: `NEON_DATABASE_URL` (same Neon database as Vercel), `APP_SECRET` (same value as Vercel), and `WORKER_ADMIN_PIN` (worker-console access).
- Replit supplies `PORT`. Do not place the provider API key or Vercel `WHATSAPP_WORKER_URL` in this worker's frontend.
- Publish as a Reserved VM so Baileys sockets remain connected continuously.

## Integration & data

- The worker validates Vercel-to-worker requests with HMAC using the shared `APP_SECRET`.
- The admin console is protected by `WORKER_ADMIN_PIN`; its session cookie is HTTP-only and signed with `APP_SECRET`.
- WhatsApp session credentials and AI provider API keys are encrypted with `APP_SECRET` in the existing `bot_connections`, `whatsapp_auth_keys`, and `ai_providers` tables.
- Admin provider edits update the existing `ai_providers` entries. Do not create a second database, run schema migrations, or add duplicate application tables.
- Public visitors see worker health and the HTTPS URL only; WhatsApp controls and provider settings require the admin PIN.
- Payment and billing jobs are outside this worker's scope.

## Connect the Vercel app

After publishing, copy the public HTTPS worker URL from the admin page and set it as the existing Vercel variable `WHATSAPP_WORKER_URL`.
