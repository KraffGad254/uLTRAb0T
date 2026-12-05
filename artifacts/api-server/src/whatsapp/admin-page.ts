export const securityHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export const pwaManifest = JSON.stringify({
  id: '/',
  name: 'Ultimate Bot WhatsApp Worker',
  short_name: 'UltimateBot',
  description: 'Operations console and multi-device WhatsApp worker workspace backed by Neon PostgreSQL.',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  display_override: ['standalone', 'minimal-ui'],
  orientation: 'portrait-primary',
  background_color: '#080b0f',
  theme_color: '#080b0f',
  icons: [
    {
      src: '/pwa-192x192.png',
      sizes: '192x192',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: '/pwa-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: '/pwa-maskable-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable',
    },
    {
      src: '/icon.svg',
      sizes: 'any',
      type: 'image/svg+xml',
      purpose: 'any',
    },
  ],
});

export const appIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="#080b0f"/>
  <rect x="20" y="20" width="472" height="472" rx="96" fill="none" stroke="#1e293b" stroke-width="8"/>
  <path d="M256 100c-91.7 0-166 65.6-166 146.5 0 32.1 12.2 61.7 33 85.7L102 422l97.2-28.4A184 184 0 0 0 256 393c91.7 0 166-65.6 166-146.5S347.7 100 256 100Z" fill="#10b981"/>
  <circle cx="198" cy="246" r="15" fill="#080b0f"/>
  <circle cx="256" cy="246" r="15" fill="#080b0f"/>
  <circle cx="314" cy="246" r="15" fill="#080b0f"/>
</svg>`;

export const serviceWorkerScript = `const CACHE_NAME = "ultimate-bot-shell-v4";
const STATIC_ASSETS = [
  "/manifest.webmanifest",
  "/pwa-192x192.png",
  "/pwa-512x512.png",
  "/pwa-maskable-512x512.png",
  "/apple-touch-icon.png",
  "/icon.svg"
];

function offlineHtmlFallback() {
  return new Response(
    "<!doctype html><html><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1,viewport-fit=cover'><title>UltimateBot Offline</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#080b0f;color:#f1f5f9;font-family:system-ui,sans-serif;padding:24px;text-align:center}main{max-width:440px;padding:28px 24px;border:1px solid rgba(255,255,255,.1);border-radius:16px;background:#0e1319}h1{margin:0 0 10px;font-size:22px;color:#34d399}p{margin:0 0 18px;color:#94a3b8;font-size:15px;line-height:1.55}button{min-height:46px;padding:0 20px;border:1px solid #10b981;border-radius:10px;background:#10b981;color:#04150e;font-size:15px;font-weight:700;cursor:pointer}</style></head><body><main><h1>Offline Shell Ready</h1><p>No connection was detected and no cached console snapshot is saved on this device yet. Reconnect once and reload to store the offline workspace.</p><button onclick='location.reload()'>Retry Connection</button></main></body></html>",
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "CLEAR_AUTH_CACHE") {
    event.waitUntil(
      caches.open(CACHE_NAME).then((cache) => cache.delete("/")).catch(() => {})
    );
  }
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/admin/api/") || url.pathname.startsWith("/internal/") || url.pathname === "/health") {
    event.respondWith(
      fetch(event.request, { cache: "no-store" }).catch(() =>
        new Response(
          JSON.stringify({
            ok: false,
            offline: true,
            error: "Offline mode — changes remain saved locally and will sync when online."
          }),
          {
            status: 503,
            headers: { "Content-Type": "application/json; charset=utf-8" }
          }
        )
      )
    );
    return;
  }

  if (STATIC_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        const networkFetch = fetch(event.request)
          .then((response) => {
            if (response && response.ok) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
            }
            return response;
          })
          .catch(() => cached);
        return cached || networkFetch;
      })
    );
    return;
  }

  if (url.pathname === "/" || url.pathname === "/login") {
    event.respondWith(
      fetch(event.request, { cache: "no-store" })
        .then((response) => {
          if (response && response.ok && response.type === "basic") {
            let finalPath = url.pathname;
            try {
              finalPath = new URL(response.url).pathname;
            } catch {}
            if (finalPath === "/" || finalPath === "/login") {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(finalPath, copy)).catch(() => {});
            }
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          if (url.pathname === "/") {
            const matchedAdmin = await cache.match("/");
            if (matchedAdmin) return matchedAdmin;
          }
          const matchedLogin = await cache.match("/login");
          if (matchedLogin) return matchedLogin;
          return offlineHtmlFallback();
        })
    );
    return;
  }

  event.respondWith(
    fetch(event.request, { cache: "no-store" }).catch(async () => {
      const cached = await caches.match(event.request);
      return cached || offlineHtmlFallback();
    })
  );
});`;

const sharedHeadMeta = `  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#080b0f">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="UltimateBot">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="description" content="Operations console and multi-device WhatsApp worker workspace backed by Neon PostgreSQL.">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="icon" href="/pwa-192x192.png" sizes="192x192" type="image/png">`;

const sharedStyles = `  <style>
    :root {
      color-scheme: dark;
      --bg: #080b0f;
      --surface: #0e1319;
      --surface-elevated: #131a22;
      --surface-inset: #0a0e13;
      --border: rgba(255, 255, 255, 0.08);
      --border-strong: rgba(255, 255, 255, 0.16);
      --border-focus: #10b981;
      --text: #f1f5f9;
      --text-secondary: #cbd5e1;
      --text-muted: #94a3b8;
      --text-dim: #64748b;
      --accent: #10b981;
      --accent-hover: #34d399;
      --accent-soft: rgba(16, 185, 129, 0.12);
      --accent-ink: #04150e;
      --warn: #f59e0b;
      --warn-soft: rgba(245, 158, 11, 0.12);
      --danger: #ef4444;
      --danger-border: rgba(239, 68, 68, 0.42);
      --danger-bg: rgba(239, 68, 68, 0.10);
      --danger-text: #fecaca;
      --font-sans: "Plus Jakarta Sans", "Outfit", "DM Sans", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --font-mono: "JetBrains Mono", "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
      font-family: var(--font-sans);
      background: var(--bg);
      color: var(--text);
    }

    *, *::before, *::after { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body { margin: 0; padding: 0; }
    html { scroll-behavior: smooth; }
    body {
      min-height: 100vh;
      background:
        radial-gradient(920px 360px at 50% -10%, rgba(16, 185, 129, 0.08), transparent 65%),
        var(--bg);
      color: var(--text);
      font-size: 15px;
      line-height: 1.55;
      letter-spacing: 0.005em;
      -webkit-font-smoothing: antialiased;
    }

    .tabular { font-variant-numeric: tabular-nums; }
    .mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
    .hidden { display: none !important; }

    button, input, select, textarea { font: inherit; color: inherit; }
    button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-height: 42px;
      padding: 0 16px;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      background: var(--surface-elevated);
      color: var(--text);
      font-size: 14px;
      font-weight: 600;
      white-space: nowrap;
      flex-shrink: 0;
      cursor: pointer;
      transition: background 160ms var(--ease-out), border-color 160ms var(--ease-out), color 160ms var(--ease-out), transform 120ms var(--ease-out);
    }
    button:hover:not(:disabled) {
      border-color: rgba(255, 255, 255, 0.28);
      background: #18212c;
    }
    button:active:not(:disabled) { transform: scale(0.985); }
    button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible, summary:focus-visible {
      outline: 2px solid var(--border-focus);
      outline-offset: 2px;
    }
    button:disabled { opacity: 0.45; cursor: not-allowed; transform: none; }

    .btn-primary {
      border-color: var(--accent);
      background: var(--accent);
      color: var(--accent-ink);
      font-weight: 700;
    }
    .btn-primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }
    .btn-ghost {
      background: transparent;
      border-color: var(--border);
      color: var(--text-secondary);
    }
    .btn-ghost:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.04);
      border-color: var(--border-strong);
      color: var(--text);
    }
    .btn-danger {
      border-color: var(--danger-border);
      background: var(--danger-bg);
      color: var(--danger-text);
    }
    .btn-danger:hover:not(:disabled) {
      border-color: var(--danger);
      background: rgba(239, 68, 68, 0.18);
    }
    .btn-sm {
      min-height: 36px;
      padding: 0 12px;
      font-size: 13px;
      border-radius: 8px;
    }
    .btn-lg { min-height: 48px; padding: 0 20px; font-size: 15px; }

    input, select, textarea {
      width: 100%;
      min-height: 44px;
      padding: 10px 13px;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      background: var(--surface-inset);
      color: var(--text);
      font-size: 14.5px;
      line-height: 1.45;
      transition: border-color 160ms var(--ease-out), background 160ms var(--ease-out);
    }
    input:hover, select:hover, textarea:hover { border-color: rgba(255, 255, 255, 0.24); }
    textarea {
      min-height: 104px;
      resize: vertical;
      font-family: var(--font-mono);
      font-size: 13.5px;
    }
    input.pin-input {
      min-height: 50px;
      font-family: var(--font-mono);
      font-size: 17px;
      letter-spacing: 0.12em;
    }
    input::placeholder, textarea::placeholder { color: var(--text-dim); }
    label {
      display: block;
      margin: 0 0 6px;
      color: var(--text-secondary);
      font-size: 13.5px;
      font-weight: 600;
    }
    .field-doc {
      margin: 6px 0 0;
      color: var(--text-muted);
      font-size: 12.5px;
      line-height: 1.45;
    }
    .input-row { display: flex; gap: 8px; align-items: stretch; }
    .input-row input { flex: 1; min-width: 0; }
    .input-row button { flex: none; min-width: 76px; min-height: 44px; }

    input[type="checkbox"] {
      width: 18px;
      height: 18px;
      min-height: 18px;
      margin: 0;
      accent-color: var(--accent);
      flex: none;
      cursor: pointer;
    }
    .checkline {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 44px;
      margin: 0;
      padding: 10px 13px;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      background: var(--surface-inset);
      color: var(--text);
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
    }

    code {
      font-family: var(--font-mono);
      font-size: 0.9em;
      color: #6ee7b7;
    }

    .btn-spinner {
      width: 14px;
      height: 14px;
      flex: none;
      border: 2px solid currentColor;
      border-right-color: transparent;
      border-radius: 50%;
      display: inline-block;
      animation: ub-spin 0.65s linear infinite;
    }
    @keyframes ub-spin { to { transform: rotate(360deg); } }

    .notice {
      display: none;
      margin-top: 14px;
      padding: 12px 14px;
      border: 1px solid rgba(16, 185, 129, 0.35);
      border-radius: 10px;
      background: rgba(16, 185, 129, 0.08);
      color: #d1fae5;
      font-size: 13.5px;
      line-height: 1.5;
    }
    .notice.error {
      border-color: var(--danger-border);
      background: var(--danger-bg);
      color: var(--danger-text);
    }
    .notice.visible { display: block; }

    .offline-banner {
      margin-bottom: 16px;
      padding: 12px 14px;
      border: 1px solid rgba(245, 158, 11, 0.35);
      border-radius: 10px;
      background: rgba(245, 158, 11, 0.09);
      color: #fef3c7;
      font-size: 13.5px;
      line-height: 1.5;
    }

    .live-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex: none;
      background: var(--text-dim);
    }
    .live-dot.online {
      background: var(--accent);
      box-shadow: 0 0 0 4px rgba(16, 185, 129, 0.16);
    }
    .live-dot.offline {
      background: var(--danger);
      box-shadow: 0 0 0 4px rgba(239, 68, 68, 0.16);
    }

    /* Segmented Tabs (Interactive filters only) */
    .segmented {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      padding: 4px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface-inset);
    }
    .segmented button {
      min-height: 32px;
      padding: 0 12px;
      border: 0;
      border-radius: 7px;
      background: transparent;
      color: var(--text-muted);
      font-size: 13px;
      font-weight: 600;
    }
    .segmented button:hover:not(:disabled) {
      color: var(--text);
      background: rgba(255, 255, 255, 0.04);
    }
    .segmented button.active {
      background: var(--surface-elevated);
      color: var(--text);
      border: 1px solid var(--border-strong);
    }

    /* Modals */
    .modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 80;
      display: grid;
      place-items: center;
      padding: 16px;
      background: rgba(4, 6, 9, 0.78);
      backdrop-filter: blur(8px);
    }
    .modal-card {
      width: min(100%, 540px);
      max-height: 88vh;
      overflow-y: auto;
      padding: 22px;
      border: 1px solid var(--border-strong);
      border-radius: 16px;
      background: var(--surface);
    }
    .modal-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 10px;
    }
    .modal-head h2 { margin: 0; font-size: 18px; }
    .install-steps {
      display: grid;
      gap: 0;
      margin-top: 14px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
      overflow: hidden;
    }
    .install-step {
      padding: 14px 16px;
    }
    .install-step + .install-step {
      border-top: 1px solid var(--border);
    }
    .install-step h3 { margin: 0; font-size: 14.5px; color: #34d399; }
    .install-step p { margin: 5px 0 0; color: var(--text-muted); font-size: 13.5px; line-height: 1.5; }

    /* Login Shell */
    .auth-shell {
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: max(20px, env(safe-area-inset-top)) 16px calc(32px + env(safe-area-inset-bottom));
    }
    .auth-frame {
      width: min(100%, 480px);
    }
    .auth-topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 16px;
      margin-bottom: 18px;
      border-bottom: 1px solid var(--border);
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      color: var(--text);
      font-size: 16px;
      font-weight: 700;
      letter-spacing: -0.02em;
      white-space: nowrap;
      flex-shrink: 0;
      text-decoration: none;
    }
    .brand svg { width: 24px; height: 24px; flex: none; }

    /* Workspace Shell */
    .app-shell {
      display: flex;
      min-height: 100vh;
      width: 100%;
    }
    .sidebar {
      display: none;
      width: 248px;
      flex: none;
      flex-direction: column;
      justify-content: space-between;
      border-right: 1px solid var(--border);
      background: var(--surface-inset);
      padding: 18px 14px;
      position: sticky;
      top: 0;
      height: 100vh;
    }
    .sidebar-brand {
      padding: 4px 10px 18px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 14px;
    }
    .sidebar-nav {
      display: grid;
      gap: 4px;
    }
    .nav-btn {
      justify-content: flex-start;
      width: 100%;
      min-height: 40px;
      padding: 0 12px;
      border: 1px solid transparent;
      border-radius: 9px;
      background: transparent;
      color: var(--text-muted);
      font-size: 14px;
      font-weight: 600;
      gap: 10px;
    }
    .nav-btn svg { width: 17px; height: 17px; flex: none; opacity: 0.8; }
    .nav-btn:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.04);
      border-color: transparent;
      color: var(--text);
    }
    .nav-btn.active {
      background: var(--surface-elevated);
      border-color: var(--border-strong);
      color: var(--text);
    }
    .nav-btn.active svg { color: var(--accent); opacity: 1; }
    .sidebar-foot {
      padding-top: 14px;
      border-top: 1px solid var(--border);
      display: grid;
      gap: 8px;
      font-size: 12.5px;
      color: var(--text-muted);
    }
    .sidebar-status-line {
      display: flex;
      align-items: center;
      gap: 9px;
      color: var(--text);
      font-weight: 600;
    }
    .sidebar-meta-line {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      color: var(--text-muted);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }

    .workspace-main {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
    }
    .topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      min-height: 58px;
      padding: max(8px, env(safe-area-inset-top)) 20px 8px;
      border-bottom: 1px solid var(--border);
      background: rgba(8, 11, 15, 0.86);
      backdrop-filter: blur(12px);
    }
    .topbar-left {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .mobile-brand { display: inline-flex; }
    .breadcrumb {
      display: none;
      align-items: center;
      gap: 8px;
      font-size: 14px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .breadcrumb strong { color: var(--text); font-weight: 650; }
    .topbar-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .kbd-hint {
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--text-muted);
      padding-left: 4px;
    }

    .viewport {
      width: min(100%, 1240px);
      margin: 0 auto;
      padding: 20px 16px calc(86px + env(safe-area-inset-bottom));
    }

    .section-view {
      display: none;
      animation: view-enter 160ms var(--ease-out);
    }
    .section-view.active { display: block; }
    @keyframes view-enter {
      from { opacity: 0; transform: translateY(4px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .view-header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 18px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 20px;
    }
    .view-header h1 {
      margin: 0;
      font-size: clamp(22px, 3vw, 28px);
      line-height: 1.2;
      letter-spacing: -0.025em;
      text-wrap: balance;
    }
    .view-sub {
      margin: 6px 0 0;
      color: var(--text-muted);
      font-size: 14px;
      max-width: 68ch;
    }
    .view-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }

    /* Flat 1-elevation Panel & Stat Strip */
    .panel {
      padding: 20px;
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface);
    }
    .panel + .panel { margin-top: 18px; }
    .panel-head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 16px;
    }
    .panel-head h2 {
      margin: 0;
      font-size: 17px;
      line-height: 1.3;
      letter-spacing: -0.015em;
    }
    .panel-copy {
      margin: 4px 0 0;
      color: var(--text-muted);
      font-size: 13.5px;
      line-height: 1.5;
    }
    .meta-inline {
      color: var(--text-muted);
      font-size: 13px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface);
      overflow: hidden;
      margin-bottom: 18px;
    }
    .kpi-cell {
      padding: 16px 18px;
      min-width: 0;
    }
    .kpi-cell + .kpi-cell {
      border-left: 1px solid var(--border);
    }
    .kpi-label {
      display: block;
      color: var(--text-muted);
      font-size: 12.5px;
      font-weight: 600;
    }
    .kpi-val {
      display: block;
      margin-top: 6px;
      color: var(--text);
      font-size: 22px;
      font-weight: 700;
      letter-spacing: -0.02em;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .kpi-sub {
      display: block;
      margin-top: 4px;
      color: var(--text-dim);
      font-size: 12.5px;
      font-variant-numeric: tabular-nums;
    }

    .split-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 18px;
      align-items: stretch;
      margin-bottom: 18px;
    }
    .split-grid > .panel { margin-top: 0; display: flex; flex-direction: column; justify-content: space-between; }

    .url-box {
      padding: 12px 14px;
      overflow-wrap: anywhere;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      background: var(--surface-inset);
      color: #34d399;
      font: 13.5px/1.5 var(--font-mono);
    }
    .btn-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 12px;
    }
    .divider {
      height: 1px;
      background: var(--border);
      margin: 16px 0;
    }
    .kv-list {
      display: grid;
      gap: 10px;
    }
    .kv-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      font-size: 13.5px;
      padding: 6px 0;
      border-bottom: 1px solid var(--border);
    }
    .kv-row:last-child { border-bottom: 0; }
    .kv-key { color: var(--text-muted); }
    .kv-val { color: var(--text); font-weight: 600; font-variant-numeric: tabular-nums; text-align: right; }

    /* Capabilities Grid */
    .cap-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 18px;
    }
    .cap-group h3 {
      margin: 0 0 10px;
      font-size: 13.5px;
      font-weight: 700;
      color: var(--text);
      padding-bottom: 8px;
      border-bottom: 1px solid var(--border);
    }
    .cap-items { display: grid; gap: 6px; }
    .cap-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 13px;
      padding: 3px 0;
    }
    .cap-name { color: var(--text-secondary); }
    .cap-state { font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .cap-state.on { color: #34d399; }
    .cap-state.off { color: var(--text-dim); }

    /* High-density Data Table */
    .table-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 14px;
    }
    .table-search {
      width: min(100%, 280px);
      min-height: 38px;
      padding: 6px 12px;
      font-size: 13.5px;
    }
    .table-wrap {
      width: 100%;
      overflow-x: auto;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
    }
    table {
      width: 100%;
      border-collapse: collapse;
      min-width: 720px;
      font-size: 13.5px;
    }
    th {
      text-align: left;
      padding: 10px 14px;
      font-size: 12px;
      font-weight: 650;
      color: var(--text-muted);
      border-bottom: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.02);
      white-space: nowrap;
    }
    td {
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
      color: var(--text-secondary);
      vertical-align: middle;
      font-variant-numeric: tabular-nums;
    }
    tr:last-child td { border-bottom: 0; }
    tbody tr:hover { background: rgba(255, 255, 255, 0.025); }
    .th-right, .td-right { text-align: right; }
    .row-actions {
      display: inline-flex;
      align-items: center;
      justify-content: flex-end;
      gap: 6px;
    }
    .state-ok { color: #34d399; font-weight: 650; }
    .state-warn { color: #fbbf24; font-weight: 650; }
    .state-err { color: #fca5a5; font-weight: 650; }
    .state-muted { color: var(--text-dim); font-weight: 600; }

    /* Forms & Pairing */
    .form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
    }
    .field { min-width: 0; }
    .field.full { grid-column: 1 / -1; }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 16px;
    }
    .confirm-inline {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin-top: 14px;
      padding: 12px 14px;
      border: 1px solid var(--danger-border);
      border-radius: 10px;
      background: var(--danger-bg);
    }
    .confirm-inline p {
      margin: 0;
      flex: 1 1 260px;
      color: var(--danger-text);
      font-size: 13.5px;
    }
    .code-wrap {
      display: none;
      margin-top: 16px;
      padding: 18px 16px;
      border: 1px solid rgba(16, 185, 129, 0.35);
      border-radius: 12px;
      background: var(--surface-inset);
      text-align: center;
    }
    .code-wrap.visible { display: block; }
    .code-digits {
      color: #34d399;
      font: 700 28px/1.2 var(--font-mono);
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.22em;
    }
    .qr-box {
      display: none;
      margin: 16px auto 0;
      width: min(100%, 260px);
      padding: 12px;
      border-radius: 12px;
      background: #ffffff;
    }
    .qr-box.visible { display: block; }
    .qr-box img { display: block; width: 100%; height: auto; }

    /* AI Provider Roster */
    .provider-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin-bottom: 14px;
    }
    .provider-toolbar select { flex: 1 1 240px; }
    .provider-cards {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 18px;
    }
    .provider-card {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 14px 16px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
      transition: border-color 160ms var(--ease-out);
    }
    .provider-card:hover { border-color: var(--border-strong); }
    .provider-card.active {
      border-color: var(--accent);
      background: rgba(16, 185, 129, 0.05);
    }
    .provider-card-select {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
      width: 100%;
      min-height: 40px;
      padding: 0;
      border: 0;
      border-radius: 0;
      background: transparent;
      text-align: left;
      white-space: normal;
    }
    .provider-card-select:hover:not(:disabled) { background: transparent; border: 0; }
    .provider-card-top {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
      width: 100%;
    }
    .provider-card-title {
      color: var(--text);
      font-size: 15px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .provider-card-meta {
      color: var(--text-muted);
      font-size: 12.5px;
      line-height: 1.45;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .provider-card-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
    }
    .provider-card-result {
      font-size: 12.5px;
      line-height: 1.45;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .provider-card-result.ok { color: #6ee7b7; }
    .provider-card-result.err { color: var(--danger-text); }
    .provider-mode-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 11px 14px;
      margin-bottom: 14px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface-inset);
      font-size: 13.5px;
      font-weight: 600;
    }

    .bulk-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      margin: 12px 0 14px;
    }
    .bulk-chip {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 44px;
      margin: 0;
      padding: 8px 12px;
      border: 1px solid var(--border);
      border-radius: 9px;
      background: var(--surface-inset);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    .bulk-chip span { overflow-wrap: anywhere; line-height: 1.3; }

    .test-output {
      display: none;
      margin-top: 14px;
      padding: 14px;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      background: var(--surface-inset);
      font-size: 13.5px;
      line-height: 1.55;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .test-output.visible { display: block; }
    .test-output.ok { border-color: rgba(16, 185, 129, 0.4); color: #e2e8f0; }
    .test-output.err { border-color: var(--danger-border); color: var(--danger-text); }
    .test-meta {
      margin-bottom: 6px;
      color: #34d399;
      font-size: 12.5px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .test-output.err .test-meta { color: #fca5a5; }
    .sample-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }

    .doc-details {
      margin-top: 16px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
      padding: 13px 15px;
    }
    .doc-details summary {
      cursor: pointer;
      color: var(--text);
      font-size: 14px;
      font-weight: 650;
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .doc-details summary::-webkit-details-marker { display: none; }
    .doc-details[open] summary { margin-bottom: 12px; color: #34d399; }
    .doc-list { margin: 0; padding-left: 18px; color: var(--text-muted); font-size: 13.5px; line-height: 1.6; }
    .doc-list li + li { margin-top: 6px; }
    .doc-list strong { color: var(--text); }

    /* Logs */
    .logs-summary {
      padding: 12px 14px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface-inset);
      font-size: 13.5px;
      line-height: 1.5;
      color: var(--text-secondary);
      margin-bottom: 10px;
    }
    .logs-summary strong { color: #34d399; }
    .logs-summary.waiting strong { color: #fbbf24; }
    .logs-list {
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
      max-height: 520px;
      overflow-y: auto;
    }
    .log-row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      padding: 11px 14px;
      border-bottom: 1px solid var(--border);
      font-size: 13.5px;
    }
    .log-row:last-child { border-bottom: 0; }
    .log-row.err { background: rgba(239, 68, 68, 0.06); }
    .log-main { min-width: 0; flex: 1; }
    .log-head {
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 8px;
      color: var(--text);
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .log-cat {
      font: 700 11.5px/1.2 var(--font-mono);
      color: #34d399;
    }
    .log-row.err .log-cat { color: #fca5a5; }
    .log-detail {
      margin-top: 3px;
      color: var(--text-muted);
      font-size: 12.5px;
      overflow-wrap: anywhere;
    }
    .log-time {
      flex: none;
      color: var(--text-dim);
      font: 12px/1.4 var(--font-mono);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    /* Guide grid */
    .guide-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 14px;
      margin-bottom: 18px;
    }
    .guide-card {
      padding: 16px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
    }
    .guide-step { color: #34d399; font-size: 12.5px; font-weight: 700; }
    .guide-card h3 { margin: 6px 0 0; font-size: 15.5px; }
    .guide-card p { margin: 6px 0 0; color: var(--text-muted); font-size: 13.5px; line-height: 1.5; }
    .cmd-list {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .cmd-item {
      padding: 12px 14px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface-inset);
      font-size: 13.5px;
      color: var(--text-muted);
    }
    .cmd-item code { display: inline-block; margin-bottom: 4px; font-weight: 700; color: #34d399; }

    /* Command Palette */
    .cmdk-card {
      width: min(100%, 540px);
      padding: 0;
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      background: var(--surface);
      overflow: hidden;
    }
    .cmdk-input-wrap {
      padding: 12px 14px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .cmdk-input-wrap input {
      border: 0;
      background: transparent;
      min-height: 36px;
      padding: 4px 0;
      outline: none;
    }
    .cmdk-list {
      max-height: 340px;
      overflow-y: auto;
      padding: 6px;
    }
    .cmdk-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      min-height: 42px;
      padding: 0 12px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--text-secondary);
      font-size: 13.5px;
      font-weight: 500;
      text-align: left;
    }
    .cmdk-item:hover, .cmdk-item.active {
      background: var(--surface-elevated);
      color: var(--text);
    }
    .cmdk-group { color: var(--text-dim); font-size: 12px; }

    /* Toast Stack */
    .toast-stack {
      position: fixed;
      right: 16px;
      bottom: 80px;
      z-index: 75;
      display: grid;
      gap: 8px;
      width: min(360px, calc(100vw - 32px));
      pointer-events: none;
    }
    .toast-item {
      pointer-events: auto;
      padding: 11px 14px;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      background: var(--surface-elevated);
      color: var(--text);
      font-size: 13.5px;
      line-height: 1.45;
      animation: view-enter 160ms var(--ease-out);
    }
    .toast-item.ok { border-color: rgba(16, 185, 129, 0.45); }
    .toast-item.err { border-color: var(--danger-border); color: var(--danger-text); }

    /* Mobile Bottom Nav (Strictly < 15% mobile height) */
    .bottom-nav {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 45;
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      height: calc(58px + env(safe-area-inset-bottom));
      padding: 4px 6px env(safe-area-inset-bottom);
      background: rgba(8, 11, 15, 0.94);
      backdrop-filter: blur(12px);
      border-top: 1px solid var(--border);
    }
    .bottom-tab {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 3px;
      min-height: 46px;
      padding: 2px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--text-muted);
      font-size: 11px;
      font-weight: 600;
    }
    .bottom-tab svg { width: 19px; height: 19px; flex: none; }
    .bottom-tab.active {
      color: #34d399;
      background: rgba(16, 185, 129, 0.08);
    }

    .skeleton-row {
      height: 42px;
      border-bottom: 1px solid var(--border);
      background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.03), transparent);
    }

    .footer-note {
      margin-top: 24px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
      color: var(--text-dim);
      font-size: 12.5px;
      line-height: 1.5;
    }

    @media (min-width: 960px) {
      .sidebar { display: flex; }
      .mobile-brand { display: none; }
      .breadcrumb { display: inline-flex; }
      .bottom-nav { display: none; }
      .viewport { padding: 26px 32px 48px; }
      .toast-stack { bottom: 24px; right: 24px; }
    }

    @media (max-width: 959px) {
      .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .kpi-cell:nth-child(odd) { border-left: 0; }
      .kpi-cell:nth-child(n+3) { border-top: 1px solid var(--border); }
      .split-grid { grid-template-columns: 1fr; }
      .cap-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .guide-grid { grid-template-columns: 1fr; }
      .provider-cards, .bulk-grid, .cmd-list, .form-grid { grid-template-columns: 1fr; }
      .field.full { grid-column: auto; }
      .kbd-hint { display: none; }
    }

    @media (max-width: 540px) {
      .kpi-grid { grid-template-columns: 1fr; }
      .kpi-cell + .kpi-cell { border-left: 0; border-top: 1px solid var(--border); }
      .cap-grid { grid-template-columns: 1fr; }
      .topbar { padding: max(6px, env(safe-area-inset-top)) 14px 6px; }
      .panel { padding: 16px; }
    }

    @media (prefers-reduced-motion: reduce) {
      .section-view, .toast-item { animation: none; }
      .btn-spinner { animation-duration: 1.5s; }
    }
  </style>`;

const brandLogoSvg = `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
  <rect width="64" height="64" rx="14" fill="#101820" stroke="rgba(255,255,255,0.12)" stroke-width="2"/>
  <path d="M32 13c-11.2 0-20.2 8-20.2 17.8 0 3.9 1.4 7.5 4 10.5L13.3 52l11.8-3.4c2.1.6 4.4 1 6.9 1 11.2 0 20.2-8 20.2-17.8S43.2 13 32 13Z" fill="#10b981"/>
  <circle cx="24.8" cy="30.8" r="2.1" fill="#080b0f"/>
  <circle cx="32" cy="30.8" r="2.1" fill="#080b0f"/>
  <circle cx="39.2" cy="30.8" r="2.1" fill="#080b0f"/>
</svg>`;

const installModalMarkup = `  <div id="install-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="install-modal-title">
    <div class="modal-card">
      <div class="modal-head">
        <h2 id="install-modal-title">Install App &amp; WebView Guide</h2>
        <button id="close-install-modal" class="btn-sm" type="button">Close</button>
      </div>
      <p class="panel-copy">Install this console as a standalone mobile app with offline workspace caching, or wrap the HTTPS URL inside a native mobile WebView.</p>
      <div class="install-steps">
        <div class="install-step">
          <h3>Android (Chrome / Edge / Samsung Internet)</h3>
          <p>Tap <strong>Install App</strong> inside Overview or open the browser menu and select <strong>Install app</strong> / <strong>Add to Home screen</strong>.</p>
        </div>
        <div class="install-step">
          <h3>iPhone &amp; iPad (Safari)</h3>
          <p>Open this HTTPS URL in Safari, tap the <strong>Share</strong> icon, and choose <strong>Add to Home Screen</strong>.</p>
        </div>
        <div class="install-step">
          <h3>Offline &amp; Autosave Behavior</h3>
          <p>Your worker roster, fleet snapshot, and form drafts stay cached locally and auto-save every 2 seconds. Non-secret edits queue offline and sync back to Neon automatically once signal returns.</p>
        </div>
        <div class="install-step">
          <h3>Android / iOS WebView Integration</h3>
          <p>Point your native <code>WebView</code> / <code>WKWebView</code> container to this HTTPS origin with JavaScript, DOM Storage, and cookies enabled. Session cookies automatically use <code>SameSite=None; Secure; Partitioned</code> over HTTPS.</p>
        </div>
      </div>
    </div>
  </div>`;

const sharedPwaScript = `    const $ = (id) => document.getElementById(id);
    const installButton = $("install-app");
    const openGuideButton = $("open-guide");
    const installModal = $("install-modal");
    const closeInstallModal = $("close-install-modal");
    const installHint = $("install-hint");
    const offlineBanner = $("offline-banner");
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    let installPrompt = null;

    function updateOfflineBanner() {
      if (!offlineBanner) return;
      offlineBanner.classList.toggle("hidden", navigator.onLine !== false);
    }
    updateOfflineBanner();
    window.addEventListener("online", updateOfflineBanner);
    window.addEventListener("offline", updateOfflineBanner);

    if (installButton && !isStandalone) {
      installButton.classList.remove("hidden");
    }

    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      installPrompt = event;
      if (installButton) {
        installButton.classList.remove("hidden");
        installButton.textContent = "Install App";
      }
      if (installHint) {
        installHint.classList.remove("hidden");
        installHint.textContent = "Install ready — tap Install App to add UltimateBot to your home screen.";
      }
    });

    function openInstallModal() {
      if (installModal) installModal.classList.remove("hidden");
    }
    function hideInstallModal() {
      if (installModal) installModal.classList.add("hidden");
    }

    if (openGuideButton) openGuideButton.addEventListener("click", openInstallModal);
    if (closeInstallModal) closeInstallModal.addEventListener("click", hideInstallModal);
    if (installModal) {
      installModal.addEventListener("click", (event) => {
        if (event.target === installModal) hideInstallModal();
      });
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && installModal && !installModal.classList.contains("hidden")) hideInstallModal();
    });

    if (installButton) {
      installButton.addEventListener("click", async () => {
        if (!installPrompt) {
          openInstallModal();
          return;
        }
        const prompt = installPrompt;
        installPrompt = null;
        await prompt.prompt();
        const choice = await prompt.userChoice;
        if (installHint) {
          installHint.classList.remove("hidden");
          installHint.textContent = choice.outcome === "accepted"
            ? "UltimateBot was installed to your device."
            : "Install cancelled. Open WebView Guide anytime for manual steps.";
        }
      });
    }

    window.addEventListener("appinstalled", () => {
      if (installButton) installButton.classList.add("hidden");
      if (installHint) installHint.classList.add("hidden");
      hideInstallModal();
    });

    if ("serviceWorker" in navigator && (window.isSecureContext || window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")) {
      navigator.serviceWorker.register("/service-worker.js", { scope: "/" }).catch(() => {});
    }

    function notice(id, message, isError) {
      const element = $(id);
      if (!element) return;
      element.textContent = message;
      element.className = "notice visible" + (isError ? " error" : "");
    }

    function clearNotice(id) {
      const element = $(id);
      if (!element) return;
      element.textContent = "";
      element.className = "notice";
    }

    async function clearAuthShellCache() {
      try {
        if ("caches" in window) {
          const cache = await caches.open("ultimate-bot-shell-v4");
          await cache.delete("/");
        }
        if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
          navigator.serviceWorker.controller.postMessage({ type: "CLEAR_AUTH_CACHE" });
        }
      } catch {}
    }

    function setButtonLoading(buttonOrId, loading, loadingLabel, restoreLabel) {
      const btn = typeof buttonOrId === "string" ? $(buttonOrId) : buttonOrId;
      if (!btn) return;
      if (loading) {
        if (!btn.dataset.origLabel) {
          btn.dataset.origLabel = (btn.textContent || "").trim();
        }
        btn.disabled = true;
        btn.setAttribute("aria-busy", "true");
        const spinner = document.createElement("span");
        spinner.className = "btn-spinner";
        spinner.setAttribute("aria-hidden", "true");
        btn.replaceChildren(spinner, document.createTextNode(loadingLabel || "Working…"));
      } else {
        btn.disabled = false;
        btn.removeAttribute("aria-busy");
        btn.textContent = restoreLabel || btn.dataset.origLabel || btn.textContent || "";
        delete btn.dataset.origLabel;
      }
    }

    async function api(path, options) {
      const settings = options || {};
      const method = settings.method || "GET";
      const timeoutMs = Number(settings.timeoutMs) || 15000;
      const headers = { "Accept": "application/json" };
      const request = { method, credentials: "same-origin", cache: "no-store", headers };
      if (method !== "GET") {
        headers["Content-Type"] = "application/json";
        headers["X-Admin-Request"] = "1";
        request.body = JSON.stringify(settings.body || {});
      }

      const runOnce = async () => {
        const controller = typeof AbortController === "function" ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        if (controller) request.signal = controller.signal;
        try {
          return await fetch(path, request);
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      let response;
      try {
        response = await runOnce();
        if (method === "GET" && (response.status === 502 || response.status === 504)) {
          await new Promise((r) => setTimeout(r, 350));
          response = await runOnce();
        }
      } catch (err) {
        const timedOut = err && err.name === "AbortError";
        const offlineErr = new Error(timedOut
          ? "Request timed out — check network stability and retry."
          : "Offline mode — unable to reach the worker right now.");
        if (!timedOut) offlineErr.offline = true;
        throw offlineErr;
      }

      const data = await response.json().catch(() => ({}));
      if (response.status === 503 && data && data.offline) {
        const offlineErr = new Error(data.error || "Offline mode — unable to reach the worker right now.");
        offlineErr.offline = true;
        throw offlineErr;
      }
      if (response.status === 401 && window.location.pathname !== "/login") {
        await clearAuthShellCache();
        window.location.replace("/login");
        throw new Error(data.error || "Admin session expired.");
      }
      if (!response.ok) {
        const err = new Error(data.error || "The request could not be completed.");
        err.status = response.status;
        throw err;
      }
      return data;
    }`;

export const loginPage = `<!doctype html>
<html lang="en">
<head>
${sharedHeadMeta}
  <title>Sign In · Ultimate Bot Worker</title>
${sharedStyles}
</head>
<body>
  <main class="auth-shell">
    <div class="auth-frame">
      <header class="auth-topbar">
        <div class="brand">${brandLogoSvg}<span>Ultimate Bot</span></div>
        <button id="open-guide" class="btn-sm btn-ghost" type="button">Install Guide</button>
      </header>

      <div class="panel" style="margin-bottom:16px;padding:13px 16px" aria-label="Worker connectivity">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
          <div style="display:flex;align-items:center;gap:10px;min-width:0">
            <span id="light" class="live-dot" aria-hidden="true"></span>
            <div style="min-width:0">
              <div id="status" style="font-size:13.5px;font-weight:700" role="status" aria-live="polite">Checking worker…</div>
              <div id="detail" class="tabular" style="font-size:12.5px;color:var(--text-muted)">Verifying shared Neon database</div>
            </div>
          </div>
          <button id="refresh" class="btn-sm" type="button">Check</button>
        </div>
      </div>

      <div id="offline-banner" class="offline-banner hidden" role="status" aria-live="polite">
        You are offline. Signing in requires a live connection to verify your Admin PIN on the server.
      </div>

      <section class="panel" aria-label="Admin authentication">
        <div class="panel-head">
          <div>
            <h1 style="margin:0;font-size:22px;letter-spacing:-0.02em">Worker Admin Sign In</h1>
            <p class="panel-copy">Verify your server-side PIN to manage multi-device WhatsApp sessions and the AI worker pool.</p>
          </div>
        </div>

        <form id="login-form">
          <div class="form-grid">
            <div class="field full">
              <label for="admin-pin">Worker Admin PIN</label>
              <input name="username" type="text" value="worker-admin" autocomplete="username" hidden aria-hidden="true" tabindex="-1">
              <div class="input-row">
                <input id="admin-pin" class="pin-input" name="pin" type="password" inputmode="text" minlength="8" maxlength="256" autocomplete="current-password" placeholder="Enter Admin PIN (8+ chars)" required autofocus>
                <button id="toggle-pin" type="button" aria-pressed="false">Show</button>
              </div>
              <p class="field-doc">Verified server-side against <code>WORKER_ADMIN_PIN</code> with rate limiting.</p>
            </div>
          </div>
          <div class="actions">
            <button id="login-button" class="btn-primary btn-lg" style="width:100%" type="submit">Sign In &amp; Open Console</button>
          </div>
        </form>

        <form id="setup-form" class="hidden">
          <div class="form-grid">
            <div class="field full">
              <label for="setup-pin">Create First-Run Admin PIN</label>
              <div class="input-row">
                <input id="setup-pin" class="pin-input" name="setupPin" type="password" inputmode="text" minlength="8" maxlength="256" autocomplete="new-password" placeholder="Choose Admin PIN (8+ chars)" required>
                <button id="toggle-setup-pin" type="button" aria-pressed="false">Show</button>
              </div>
              <p class="field-doc">No <code>WORKER_ADMIN_PIN</code> secret is set yet. Create an initial PIN here or configure it in environment secrets.</p>
            </div>
          </div>
          <div class="actions">
            <button id="setup-button" class="btn-primary btn-lg" style="width:100%" type="submit">Set PIN &amp; Open Console</button>
          </div>
        </form>

        <div id="login-notice" class="notice" role="status" aria-live="polite"></div>
      </section>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:14px">
        <span style="font-size:12.5px;color:var(--text-dim)">HttpOnly session · PWA &amp; WebView ready</span>
        <button id="install-app" class="btn-sm btn-ghost" type="button">Install App</button>
      </div>
      <p id="install-hint" class="field-doc hidden" role="status" aria-live="polite"></p>
    </div>
  </main>

${installModalMarkup}

  <script>
${sharedPwaScript}

    function bindPinToggle(buttonId, inputId) {
      const btn = $(buttonId);
      const input = $(inputId);
      btn.addEventListener("click", () => {
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.textContent = show ? "Hide" : "Show";
        btn.setAttribute("aria-pressed", show ? "true" : "false");
      });
    }
    bindPinToggle("toggle-pin", "admin-pin");
    bindPinToggle("toggle-setup-pin", "setup-pin");

    async function refreshHealth() {
      if (navigator.onLine === false) {
        $("light").className = "live-dot offline";
        $("status").textContent = "Offline";
        $("detail").textContent = "Reconnect to verify PIN";
        return;
      }
      try {
        const response = await fetch("/health", { cache: "no-store", headers: { "X-Admin-Console": "1" } });
        const data = await response.json();
        if (!response.ok || data.ok !== true) throw new Error("offline");
        $("light").className = "live-dot online";
        $("status").textContent = "Worker Online · v" + (data.version || "2.0.0");
        $("detail").textContent = "Neon DB connected · " + (Number.isFinite(data.activeSessions) ? data.activeSessions : 0) + " active sockets";
      } catch {
        $("light").className = "live-dot offline";
        $("status").textContent = "Worker Offline";
        $("detail").textContent = "Health or Neon DB check unavailable";
      }
    }

    $("refresh").addEventListener("click", async () => {
      setButtonLoading("refresh", true, "Checking…");
      try {
        await Promise.allSettled([refreshHealth(), checkSession()]);
      } finally {
        setButtonLoading("refresh", false, null, "Check");
      }
    });

    $("login-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("login-notice");
      if (navigator.onLine === false) {
        notice("login-notice", "You are offline. Reconnect to verify your Admin PIN.", true);
        return;
      }
      setButtonLoading("login-button", true, "Signing in…");
      const pin = $("admin-pin").value;
      $("admin-pin").value = "";
      try {
        await api("/admin/api/login", { method: "POST", body: { pin } });
        window.location.replace("/");
      } catch (error) {
        notice("login-notice", error.message || "Admin access could not be verified.", true);
        setButtonLoading("login-button", false, null, "Sign In & Open Console");
      }
    });

    $("setup-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("login-notice");
      if (navigator.onLine === false) {
        notice("login-notice", "You are offline. Reconnect to save the initial Admin PIN.", true);
        return;
      }
      setButtonLoading("setup-button", true, "Saving PIN…");
      const pin = $("setup-pin").value;
      $("setup-pin").value = "";
      try {
        await api("/admin/api/setup-pin", { method: "POST", body: { pin } });
        window.location.replace("/");
      } catch (error) {
        notice("login-notice", error.message || "Could not save initial admin PIN.", true);
        setButtonLoading("setup-button", false, null, "Set PIN & Open Console");
      }
    });

    async function checkSession() {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/session");
        if (data.authenticated) {
          window.location.replace("/");
          return;
        }
        const needsSetup = Boolean(data.needsSetup);
        $("login-form").classList.toggle("hidden", needsSetup);
        $("setup-form").classList.toggle("hidden", !needsSetup);
        if (needsSetup) {
          notice("login-notice", "WORKER_ADMIN_PIN is not configured yet. Create a first-run admin PIN above.", false);
        }
      } catch {}
    }

    window.addEventListener("online", () => {
      refreshHealth();
      checkSession();
    });

    refreshHealth();
    checkSession();
  </script>
</body>
</html>`;

export const adminPage = `<!doctype html>
<html lang="en">
<head>
${sharedHeadMeta}
  <title>Ultimate Bot · Operations Console</title>
${sharedStyles}
</head>
<body>
  <div class="app-shell">
    <aside class="sidebar" aria-label="Workspace navigation">
      <div>
        <div class="sidebar-brand">
          <div class="brand">${brandLogoSvg}<span>Ultimate Bot</span></div>
        </div>
        <nav class="sidebar-nav" aria-label="Primary sections">
          <button type="button" class="nav-btn active" data-nav-tab="overview">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/></svg>
            <span>Overview</span>
          </button>
          <button type="button" class="nav-btn" data-nav-tab="whatsapp">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.5 8.5 0 0 1-12.5 7.5L3 21l2-5.2A8.5 8.5 0 1 1 21 11.5Z"/></svg>
            <span>WhatsApp Fleet</span>
          </button>
          <button type="button" class="nav-btn" data-nav-tab="workers">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v4"/><path d="M12 18v4"/><path d="M4.93 4.93l2.83 2.83"/><path d="M16.24 16.24l2.83 2.83"/><path d="M2 12h4"/><path d="M18 12h4"/><circle cx="12" cy="12" r="4"/></svg>
            <span>AI Workers</span>
          </button>
          <button type="button" class="nav-btn" data-nav-tab="logs">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h10"/></svg>
            <span>Activity &amp; Logs</span>
          </button>
          <button type="button" class="nav-btn" data-nav-tab="guide">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.7 2.2c-.8.4-1.2 1-1.2 1.8"/><circle cx="12" cy="16.5" r=".6" fill="currentColor"/></svg>
            <span>Setup Guide</span>
          </button>
        </nav>
      </div>

      <div class="sidebar-foot">
        <div class="sidebar-status-line">
          <span id="light" class="live-dot" aria-hidden="true"></span>
          <span id="status" role="status" aria-live="polite">Checking</span>
        </div>
        <div id="detail" style="font-size:12px;color:var(--text-muted);line-height:1.4">Loading Neon &amp; socket status…</div>
        <div class="sidebar-meta-line">
          <span id="rail-version">Worker</span>
          <span id="rail-uptime">—</span>
        </div>
        <div id="autosave-status" class="tabular" style="font-size:12px;color:var(--text-dim)">Autosave active (2s)</div>
      </div>
    </aside>

    <div class="workspace-main">
      <header class="topbar">
        <div class="topbar-left">
          <div class="brand mobile-brand">${brandLogoSvg}<span>Ultimate Bot</span></div>
          <div class="breadcrumb" aria-label="Current view">
            <span>Workspace</span>
            <span aria-hidden="true">/</span>
            <strong id="breadcrumb-view">Overview</strong>
          </div>
        </div>
        <div class="topbar-right">
          <button id="open-cmdk" class="btn-sm btn-ghost" type="button" title="Quick commands">
            <span>Command</span>
            <span class="kbd-hint">Ctrl+K</span>
          </button>
          <button id="logout" class="btn-sm" type="button">Sign Out</button>
        </div>
      </header>

      <main class="viewport">
        <div id="offline-banner" class="offline-banner hidden" role="status" aria-live="polite">
          Offline mode — showing your saved local snapshot. Drafts auto-save every 2s and queued changes sync automatically to Neon when online.
        </div>

        <!-- VIEW 1: OVERVIEW -->
        <section id="sec-overview" class="section-view active" data-tab-section="overview">
          <div class="view-header">
            <div>
              <h1>Worker Operations</h1>
              <p class="view-sub">Always-on Baileys multi-device runtime, Neon PostgreSQL state sync, and 10-minute bot keep-alive.</p>
            </div>
            <div class="view-actions">
              <button id="refresh" class="btn-sm" type="button">Refresh</button>
              <button id="ping-all-bots-btn" class="btn-sm btn-primary" type="button">Ping All Bots</button>
            </div>
          </div>

          <div class="kpi-grid" aria-label="Live runtime metrics">
            <div class="kpi-cell">
              <span class="kpi-label">WhatsApp Sockets</span>
              <strong id="kpi-sockets" class="kpi-val">—</strong>
              <span id="kpi-sockets-sub" class="kpi-sub">Loading live socket state</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">24h Message Volume</span>
              <strong id="kpi-messages" class="kpi-val">—</strong>
              <span id="kpi-messages-sub" class="kpi-sub">Inbound &amp; outbound traffic</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">AI Worker Pool</span>
              <strong id="kpi-providers" class="kpi-val">—</strong>
              <span id="kpi-providers-sub" class="kpi-sub">Active failover providers</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">Engine &amp; Memory</span>
              <strong id="kpi-runtime" class="kpi-val">—</strong>
              <span id="kpi-runtime-sub" class="kpi-sub">Checking Neon DB…</span>
            </div>
          </div>

          <div class="split-grid">
            <div class="panel" aria-label="Vercel worker connection">
              <div>
                <div class="panel-head">
                  <div>
                    <h2>Vercel App Integration</h2>
                    <p class="panel-copy">Bind this origin to <code>WHATSAPP_WORKER_URL</code> in Vercel alongside matching <code>NEON_DATABASE_URL</code> and <code>APP_SECRET</code>.</p>
                  </div>
                </div>
                <div id="url-label" style="font-size:12.5px;color:var(--text-muted);margin-bottom:6px">Worker Endpoint</div>
                <div id="url" class="url-box">Loading address…</div>
                <p id="url-hint" class="field-doc">Signed HMAC requests and <code>/health?keepalive=1</code> traffic appear live below.</p>
                <p id="install-hint" class="field-doc hidden" role="status" aria-live="polite"></p>
              </div>
              <div class="btn-row">
                <button id="copy" class="btn-sm btn-primary" type="button">Copy Worker URL</button>
                <button id="install-app" class="btn-sm" type="button">Install App</button>
                <button id="open-guide" class="btn-sm btn-ghost" type="button">WebView Guide</button>
              </div>
            </div>

            <div class="panel" aria-label="Keep-alive and queue health">
              <div>
                <div class="panel-head">
                  <div>
                    <h2>Keep-Alive &amp; Delivery Queue</h2>
                    <p class="panel-copy">Every active-plan bot is pinged every 10 minutes with 6h pre-key rotation to prevent silent drops.</p>
                  </div>
                </div>
                <div class="kv-list">
                  <div class="kv-row">
                    <span class="kv-key">Last 10m Keep-Alive Sweep</span>
                    <span id="ov-last-sweep" class="kv-val">Waiting for sweep</span>
                  </div>
                  <div class="kv-row">
                    <span class="kv-key">Last Vercel Request</span>
                    <span id="ov-vercel-fetch" class="kv-val">None yet this boot</span>
                  </div>
                  <div class="kv-row">
                    <span class="kv-key">Pending Worker Jobs</span>
                    <span id="ov-pending-jobs" class="kv-val">0</span>
                  </div>
                  <div class="kv-row">
                    <span class="kv-key">Outbound Retry Queue</span>
                    <span id="ov-pending-retries" class="kv-val">0</span>
                  </div>
                </div>
              </div>
              <div class="btn-row">
                <button id="ov-open-logs" class="btn-sm" type="button">Open Activity Logs</button>
                <button id="ov-open-fleet" class="btn-sm btn-ghost" type="button">Inspect Connected Fleet</button>
              </div>
            </div>
          </div>

          <div class="panel" aria-label="Engine v2.0.0 capabilities">
            <div class="panel-head">
              <div>
                <h2>Worker Engine Capabilities</h2>
                <p class="panel-copy">Live feature flags advertised at <code>GET /health</code> for dynamic Vercel sync.</p>
              </div>
              <span id="cap-version-meta" class="meta-inline">Checking /health…</span>
            </div>
            <div id="capabilities-grid" class="cap-grid"></div>
          </div>
        </section>

        <!-- VIEW 2: WHATSAPP FLEET -->
        <section id="sec-whatsapp" class="section-view" data-tab-section="whatsapp">
          <div class="view-header">
            <div>
              <h1>WhatsApp Fleet &amp; Pairing</h1>
              <p class="view-sub">Pair the primary admin line and monitor, ping, reconnect, or pause every connected client bot in Neon.</p>
            </div>
            <div class="view-actions">
              <button id="fleet-refresh-btn" class="btn-sm" type="button">Sync Fleet</button>
            </div>
          </div>

          <div class="panel" aria-label="Admin device pairing">
            <div class="panel-head">
              <div>
                <h2>Admin Device Linking</h2>
                <p class="panel-copy">Link, resume, or reset the WhatsApp session bound to an active <code>role='admin'</code> user in Neon.</p>
              </div>
              <span id="wa-state" class="meta-inline">Not checked</span>
            </div>

            <form id="connect-form">
              <div class="form-grid">
                <div class="field">
                  <label for="wa-phone">Admin WhatsApp Number</label>
                  <input id="wa-phone" name="phoneNumber" type="tel" inputmode="tel" autocomplete="tel" value="0746100508" required>
                  <p class="field-doc">Kenyan numbers starting with <code>0</code> normalize to <code>254...</code> automatically.</p>
                </div>
                <div class="field">
                  <label for="wa-method">Linking Method</label>
                  <select id="wa-method" name="method">
                    <option value="pairing_code">Pairing code (8-digit phone link)</option>
                    <option value="qr">QR code (scan from second screen)</option>
                  </select>
                  <p class="field-doc">Pairing code is fastest on mobile; QR works from desktop.</p>
                </div>
              </div>

              <div class="actions">
                <button id="connect-button" class="btn-primary" type="submit">Start New Pairing</button>
                <button id="reconnect-button" type="button" class="hidden">Reconnect Saved Session</button>
                <button id="disconnect-button" type="button" class="btn-danger hidden">Disconnect &amp; Clear Session</button>
              </div>
            </form>

            <div id="disconnect-confirm" class="confirm-inline hidden" role="alert">
              <p>Disconnect WhatsApp and wipe saved session keys from Neon? You will need to pair again.</p>
              <button id="confirm-disconnect-btn" class="btn-sm btn-danger" type="button">Confirm Disconnect</button>
              <button id="cancel-disconnect-btn" class="btn-sm" type="button">Cancel</button>
            </div>

            <div id="pairing-code-wrap" class="code-wrap">
              <div id="pairing-code" class="code-digits" aria-live="polite"></div>
              <div style="margin-top:12px">
                <button id="copy-pairing-code" class="btn-sm" type="button">Copy Pairing Code</button>
              </div>
            </div>
            <div id="qr-box" class="qr-box"><img id="qr-image" referrerpolicy="no-referrer" alt="WhatsApp device linking QR code"></div>
            <p id="pairing-hint" class="field-doc" style="margin-top:12px">Open WhatsApp on your phone → Linked devices → Link a device, then enter the code or scan the QR.</p>

            <details class="doc-details">
              <summary><span>Session Lifecycle Notes</span><span>Toggle ▾</span></summary>
              <ul class="doc-list">
                <li><strong>Start New Pairing:</strong> Generates fresh Baileys keys and requests a pairing code or QR. Disabled when a saved session exists so active links are protected.</li>
                <li><strong>Reconnect Saved Session:</strong> Resumes existing encrypted credentials stored in Neon <code>bot_connections</code> &amp; <code>whatsapp_auth_keys</code>.</li>
                <li><strong>Disconnect &amp; Clear Session:</strong> Logs out cleanly from Linked Devices and wipes Neon credentials.</li>
              </ul>
            </details>
            <div id="wa-notice" class="notice" role="status" aria-live="polite"></div>
          </div>

          <div class="panel" aria-label="Connected user bots roster">
            <div class="panel-head">
              <div>
                <h2>Connected Devices Roster</h2>
                <p class="panel-copy">Live view of all client and admin sessions synced across Neon and worker memory.</p>
              </div>
              <span id="fleet-count-meta" class="meta-inline">0 sessions</span>
            </div>

            <div class="table-toolbar">
              <div class="segmented" id="fleet-filter-bar" role="tablist" aria-label="Filter sessions by status">
                <button type="button" class="active" data-fleet-filter="all">All</button>
                <button type="button" data-fleet-filter="connected">Connected</button>
                <button type="button" data-fleet-filter="reconnecting">Reconnecting</button>
                <button type="button" data-fleet-filter="attention">Attention</button>
                <button type="button" data-fleet-filter="disconnected">Paused</button>
              </div>
              <input id="fleet-search" class="table-search" type="search" placeholder="Search phone, account, or session ID…">
            </div>

            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Account / Phone</th>
                    <th>Session ID</th>
                    <th>Status</th>
                    <th>Method</th>
                    <th>Last Activity</th>
                    <th class="th-right">Actions</th>
                  </tr>
                </thead>
                <tbody id="fleet-tbody">
                  <tr><td colspan="6"><div class="skeleton-row"></div><div class="skeleton-row"></div></td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <!-- VIEW 3: AI WORKERS -->
        <section id="sec-workers" class="section-view" data-tab-section="workers">
          <div class="view-header">
            <div>
              <h1>AI Workers &amp; Failover Pool</h1>
              <p class="view-sub">Priority-ordered AI providers encrypted in Neon. Add multiple keys per provider, toggle availability in one click, or batch-import 10+ models.</p>
            </div>
            <div class="view-actions">
              <button id="new-provider" class="btn-sm btn-primary" type="button">+ Add AI Worker</button>
            </div>
          </div>

          <div class="panel" aria-label="AI provider settings">
            <div class="panel-head">
              <div>
                <h2>Configured Failover Pool</h2>
                <p class="panel-copy">Enabled workers run in ascending priority order (1 first, 2 fallback). Saved API keys stay visible while signed in.</p>
              </div>
              <span id="provider-count" class="meta-inline">0 workers</span>
            </div>

            <div id="provider-cards" class="provider-cards" aria-label="Configured AI workers"></div>

            <div class="provider-toolbar">
              <select id="provider-select" aria-label="Saved AI workers"></select>
              <button id="clone-provider" class="hidden" type="button">+ Add Another Key</button>
            </div>

            <div id="provider-mode" class="provider-mode-bar">
              <span id="provider-mode-text">Creating New AI Worker</span>
              <span id="provider-sync-badge" class="meta-inline">Draft ready</span>
            </div>
            <p id="provider-key-note" class="field-doc" style="margin-bottom:14px"></p>

            <form id="provider-form">
              <div class="form-grid">
                <div class="field">
                  <label for="provider-name">AI Worker Name</label>
                  <input id="provider-name" name="name" maxlength="60" placeholder="e.g. OpenRouter 1 or OpenRouter 2" required>
                  <p class="field-doc">Unique label (2–60 chars).</p>
                </div>
                <div class="field">
                  <label for="provider-type">Provider Type</label>
                  <select id="provider-type" name="providerType">
                    <option value="openrouter">OpenRouter</option>
                    <option value="openai">OpenAI</option>
                    <option value="groq">Groq</option>
                    <option value="deepseek">DeepSeek</option>
                    <option value="gemini">Gemini</option>
                    <option value="together">Together</option>
                    <option value="custom">Custom OpenAI-compatible</option>
                  </select>
                  <p class="field-doc">Auto-fills HTTPS Base URL and default model on new workers.</p>
                </div>
                <div class="field full">
                  <label for="provider-url">API Base URL</label>
                  <input id="provider-url" name="baseUrl" type="url" inputmode="url" maxlength="300" placeholder="https://openrouter.ai/api/v1" required>
                  <p class="field-doc">Must use <code>https://</code> with no query string or embedded credentials.</p>
                </div>
                <div class="field">
                  <label for="provider-model">Default Model ID</label>
                  <input id="provider-model" name="defaultModel" maxlength="120" placeholder="openai/gpt-4o-mini" required>
                  <select id="openrouter-quick-pick" aria-label="Quick pick OpenRouter model" style="margin-top:8px">
                    <option value="">Quick pick OpenRouter model…</option>
                    <option value="openai/gpt-4o-mini">openai/gpt-4o-mini (Fast &amp; balanced)</option>
                    <option value="openai/gpt-4.1-mini">openai/gpt-4.1-mini (Smart coding/chat)</option>
                    <option value="anthropic/claude-3.5-haiku">anthropic/claude-3.5-haiku (Crisp replies)</option>
                    <option value="google/gemini-2.5-flash">google/gemini-2.5-flash (Low latency)</option>
                    <option value="google/gemini-2.5-pro-preview">google/gemini-2.5-pro-preview (Deep reasoning)</option>
                    <option value="deepseek/deepseek-chat-v3-0324">deepseek/deepseek-chat-v3-0324 (General chat)</option>
                    <option value="deepseek/deepseek-r1">deepseek/deepseek-r1 (Reasoning)</option>
                    <option value="meta-llama/llama-3.3-70b-instruct">meta-llama/llama-3.3-70b-instruct (Open weights)</option>
                    <option value="qwen/qwen-2.5-72b-instruct">qwen/qwen-2.5-72b-instruct (Multilingual)</option>
                    <option value="mistralai/mistral-small-3.1-24b-instruct">mistralai/mistral-small-3.1-24b-instruct (Compact)</option>
                    <option value="x-ai/grok-3-mini-beta">x-ai/grok-3-mini-beta (Fast reasoning)</option>
                  </select>
                </div>
                <div class="field">
                  <label for="provider-key">API Key (optional at start — stays visible)</label>
                  <div class="input-row">
                    <input id="provider-key" name="apiKey" type="text" maxlength="400" autocomplete="off" spellcheck="false" placeholder="Paste key now or leave blank for later">
                    <button id="toggle-provider-key" type="button" aria-pressed="true">Hide</button>
                  </div>
                  <p id="provider-key-help" class="field-doc">Visible while editing and remains visible after saving.</p>
                </div>
                <div class="field">
                  <label for="provider-priority">Failover Priority (1 = highest)</label>
                  <input id="provider-priority" name="priority" type="number" inputmode="numeric" min="1" max="100" step="1" value="1" required>
                </div>
                <div class="field">
                  <label for="provider-enabled">Availability</label>
                  <label class="checkline"><input id="provider-enabled" type="checkbox" checked> Enable this AI worker for replies</label>
                </div>
              </div>
              <div class="actions">
                <button id="save-provider" class="btn-primary" type="submit">Add AI Worker</button>
                <button id="test-provider-btn" type="button">Test This AI</button>
                <button id="clear-provider-key-btn" type="button" class="hidden">Clear Key</button>
                <button id="delete-provider-btn" type="button" class="btn-danger hidden">Delete AI Worker</button>
              </div>
            </form>

            <div id="delete-provider-confirm" class="confirm-inline hidden" role="alert">
              <p id="delete-provider-confirm-text">Delete this AI worker from Neon? Any linked usage history will be unlinked cleanly.</p>
              <button id="confirm-delete-provider-btn" class="btn-sm btn-danger" type="button">Confirm Delete</button>
              <button id="cancel-delete-provider-btn" class="btn-sm" type="button">Cancel</button>
            </div>

            <div id="provider-notice" class="notice" role="status" aria-live="polite"></div>
            <div id="provider-test-output" class="test-output" aria-live="polite">
              <div id="provider-test-meta" class="test-meta"></div>
              <div id="provider-test-reply"></div>
            </div>

            <details id="bulk-details" class="doc-details">
              <summary><span>Batch Builder · Add up to 25 Models at Once</span><span>Expand ▾</span></summary>
              <p class="panel-copy">Select OpenRouter starter models or paste custom lines below. Leave API key blank to create names/models first, or paste one shared key.</p>
              <div class="sample-row" style="margin-top:12px">
                <button id="bulk-select-all" class="btn-sm" type="button">Select All 10</button>
                <button id="bulk-clear-all" class="btn-sm btn-ghost" type="button">Clear Selection</button>
              </div>
              <div id="bulk-presets" class="bulk-grid" aria-label="10 OpenRouter starter models"></div>
              <div class="form-grid">
                <div class="field full">
                  <label for="bulk-custom-models">Extra Model IDs (optional, one per line)</label>
                  <textarea id="bulk-custom-models" placeholder="anthropic/claude-3.7-sonnet&#10;Fast Llama | meta-llama/llama-3.3-70b-instruct"></textarea>
                  <p class="field-doc">Format each line as <code>model_id</code> or <code>Custom Name | model_id</code>.</p>
                </div>
                <div class="field">
                  <label for="bulk-type">Batch Provider</label>
                  <select id="bulk-type">
                    <option value="openrouter">OpenRouter (https://openrouter.ai/api/v1)</option>
                    <option value="openai">OpenAI (https://api.openai.com/v1)</option>
                    <option value="groq">Groq (https://api.groq.com/openai/v1)</option>
                    <option value="deepseek">DeepSeek (https://api.deepseek.com/v1)</option>
                    <option value="gemini">Gemini (OpenAI-compatible)</option>
                    <option value="together">Together (https://api.together.xyz/v1)</option>
                  </select>
                </div>
                <div class="field">
                  <label for="bulk-api-key">Shared API Key (optional)</label>
                  <div class="input-row">
                    <input id="bulk-api-key" type="text" maxlength="400" autocomplete="off" spellcheck="false" placeholder="Optional — leave blank to add keys later">
                    <button id="toggle-bulk-key" type="button" aria-pressed="true">Hide</button>
                  </div>
                </div>
              </div>
              <div class="actions">
                <button id="bulk-add-button" class="btn-primary" type="button">Add Selected Models to Pool</button>
              </div>
              <div id="bulk-notice" class="notice" role="status" aria-live="polite"></div>
            </details>
          </div>

          <div class="panel" aria-label="Live bot tester">
            <div class="panel-head">
              <div>
                <h2>End-to-End Bot Dry-Run Simulator</h2>
                <p class="panel-copy">Simulate a WhatsApp message directly through your active persona, commands (<code>!help</code>, <code>!search</code>, <code>!persona</code>), and failover pool.</p>
              </div>
            </div>
            <div class="sample-row">
              <button type="button" class="btn-sm bot-sample" data-sample="Hello! Who are you and which AI model is replying?">Hello!</button>
              <button type="button" class="btn-sm bot-sample" data-sample="!help">!help</button>
              <button type="button" class="btn-sm bot-sample" data-sample="!persona">!persona</button>
              <button type="button" class="btn-sm bot-sample" data-sample="!search latest tech news">!search news</button>
            </div>
            <form id="bot-test-form">
              <div class="form-grid">
                <div class="field full">
                  <label for="bot-test-message">Test Message</label>
                  <input id="bot-test-message" maxlength="2000" placeholder="Type a WhatsApp test message or !command…" value="Hello! Confirm which AI worker is replying." required>
                </div>
              </div>
              <div class="actions">
                <button id="bot-test-run" class="btn-primary" type="submit">Test Bot Now</button>
              </div>
            </form>
            <div id="bot-test-notice" class="notice" role="status" aria-live="polite"></div>
            <div id="bot-test-output" class="test-output" aria-live="polite">
              <div id="bot-test-meta" class="test-meta"></div>
              <div id="bot-test-reply"></div>
            </div>
          </div>
        </section>

        <!-- VIEW 4: ACTIVITY & LOGS -->
        <section id="sec-logs" class="section-view" data-tab-section="logs">
          <div class="view-header">
            <div>
              <h1>Activity &amp; Fetch Telemetry</h1>
              <p class="view-sub">Real-time Vercel requests, 10-minute keep-alive sweeps, WhatsApp socket transitions, and background job execution.</p>
            </div>
            <div class="view-actions">
              <button id="logs-live-toggle" class="btn-sm" type="button" aria-pressed="true">Live Poll: On</button>
              <button id="refresh-logs-btn" class="btn-sm" type="button">Refresh</button>
              <button id="clear-logs-btn" class="btn-sm btn-ghost" type="button">Clear</button>
            </div>
          </div>

          <div class="panel" aria-label="Worker logs stream">
            <div id="keepalive-status-banner" class="logs-summary">
              <strong>10m Auto Keep-Alive Active:</strong> Waiting for first sweep status.
            </div>
            <div id="vercel-fetch-banner" class="logs-summary waiting">
              <strong>Waiting for Vercel fetch:</strong> Link your Worker URL in Vercel (<code>WHATSAPP_WORKER_URL</code>) to observe live traffic.
            </div>

            <div class="table-toolbar" style="margin-top:14px">
              <div class="segmented" id="logs-filter-bar" role="tablist" aria-label="Filter logs by category">
                <button type="button" class="active" data-log-filter="all">All</button>
                <button type="button" data-log-filter="vercel">Vercel</button>
                <button type="button" data-log-filter="whatsapp">WhatsApp</button>
                <button type="button" data-log-filter="job">Jobs</button>
                <button type="button" data-log-filter="system">System</button>
              </div>
              <input id="logs-search" class="table-search" type="search" placeholder="Filter log entries…">
            </div>

            <div id="logs-list" class="logs-list" aria-live="polite"></div>
          </div>
        </section>

        <!-- VIEW 5: SETUP GUIDE -->
        <section id="sec-guide" class="section-view" data-tab-section="guide">
          <div class="view-header">
            <div>
              <h1>Architecture &amp; Reference</h1>
              <p class="view-sub">Shared Neon PostgreSQL persistence, v2.0.0 Personality Studio sync, and built-in WhatsApp command routing.</p>
            </div>
          </div>

          <div class="panel" aria-label="Architecture guide">
            <div class="guide-grid">
              <div class="guide-card">
                <div class="guide-step">01 · Shared Neon DB</div>
                <h3>Single Source of Truth</h3>
                <p>Users (<code>users</code>), WhatsApp sessions (<code>bot_connections</code> &amp; <code>whatsapp_auth_keys</code>), Studio rules (<code>bot_personalities</code>), and encrypted keys (<code>ai_providers</code>) live in one database.</p>
              </div>
              <div class="guide-card">
                <div class="guide-step">02 · Always-On 30d+</div>
                <h3>Auto-Recovery Watchdog</h3>
                <p>Active-plan sessions ping every 10 minutes, sync Signal pre-keys every 6 hours, and auto-recover dropped sockets—even when the linked phone is offline.</p>
              </div>
              <div class="guide-card">
                <div class="guide-step">03 · Zero-Loss Offline</div>
                <h3>2s Autosave &amp; Queue</h3>
                <p>Drafts persist locally every 2 seconds. Provider updates made while offline queue safely and flush automatically to Neon once signal returns.</p>
              </div>
            </div>

            <h2 style="font-size:16px;margin:0 0 12px">Built-in WhatsApp Commands</h2>
            <div class="cmd-list">
              <div class="cmd-item"><code>!help</code><br>Lists active worker commands and usage directly inside chat.</div>
              <div class="cmd-item"><code>!search &lt;query&gt;</code><br>Runs a live web search and summarizes results back into WhatsApp.</div>
              <div class="cmd-item"><code>!dl &lt;url&gt;</code><br>Extracts direct downloadable media or document links from URLs.</div>
              <div class="cmd-item"><code>!persona</code><br>Displays the active personality, tone, and language from the main app.</div>
            </div>

            <div class="divider"></div>
            <h2 style="font-size:16px;margin:0 0 10px">v2.0.0 Studio &amp; Multimodal Pipeline</h2>
            <ul class="doc-list">
              <li><strong>Personality Studio JSONB Sync:</strong> Honors <code>ignoreNumbers</code>, <code>quietHoursEnabled</code> with timezone support, <code>contactOverrides</code>, <code>groupInstructions</code> (mention-only / instructions), and <code>conversationSummaries</code>.</li>
              <li><strong>Multimodal &amp; Documents:</strong> Processes quoted reply context, images/stickers via vision models, voice notes via Whisper/Gemini transcription (with optional TTS voice reply), and extracts text from PDFs &amp; code/text attachments.</li>
              <li><strong>Rich Events &amp; Actions:</strong> Handles message edits, reactions, polls, group participant changes, opt-in <code>status@broadcast</code> replies, and debounced 15-minute call auto-replies across 19 HMAC endpoints.</li>
            </ul>
          </div>
        </section>

        <p class="footer-note">Encrypted API keys and WhatsApp auth state remain server-side in Neon PostgreSQL and are never persisted to browser storage.</p>
      </main>
    </div>
  </div>

  <nav class="bottom-nav" aria-label="Mobile workspace navigation">
    <button type="button" class="bottom-tab active" data-nav-tab="overview">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/></svg>
      <span>Overview</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="whatsapp">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.5 8.5 0 0 1-12.5 7.5L3 21l2-5.2A8.5 8.5 0 1 1 21 11.5Z"/></svg>
      <span>Fleet</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="workers">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v4"/><path d="M12 18v4"/><path d="M4.93 4.93l2.83 2.83"/><path d="M16.24 16.24l2.83 2.83"/><path d="M2 12h4"/><path d="M18 12h4"/><circle cx="12" cy="12" r="4"/></svg>
      <span>AI Pool</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="logs">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h10"/></svg>
      <span>Logs</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="guide">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.7 2.2c-.8.4-1.2 1-1.2 1.8"/><circle cx="12" cy="16.5" r=".6" fill="currentColor"/></svg>
      <span>Guide</span>
    </button>
  </nav>

  <div id="cmdk-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-label="Command palette">
    <div class="cmdk-card">
      <div class="cmdk-input-wrap">
        <input id="cmdk-input" type="text" placeholder="Type a view or command (Ping, Fleet, Workers, Refresh)…" autocomplete="off">
        <button id="cmdk-close" class="btn-sm btn-ghost" type="button">Esc</button>
      </div>
      <div id="cmdk-list" class="cmdk-list" role="listbox"></div>
    </div>
  </div>

  <div id="toast-stack" class="toast-stack" aria-live="polite" aria-atomic="true"></div>

${installModalMarkup}

  <script>
${sharedPwaScript}
    const workerUrl = window.location.origin;
    const isPreview = window.location.protocol !== "https:" ||
      window.location.hostname.endsWith(".replit.dev") ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";

    const SNAPSHOT_KEY = "ub_worker_snapshot_v1";
    const DRAFT_KEY = "ub_worker_draft_v1";
    const QUEUE_KEY = "ub_worker_offline_queue_v1";

    const TAB_LABELS = {
      overview: "Overview",
      whatsapp: "WhatsApp Fleet",
      workers: "AI Workers",
      logs: "Activity & Logs",
      guide: "Setup Guide"
    };

    const PROVIDER_PRESETS = {
      openrouter: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
      openai: { name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
      groq: { name: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
      deepseek: { name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
      gemini: { name: "Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
      together: { name: "Together", baseUrl: "https://api.together.xyz/v1", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo" },
      custom: { name: "Custom Provider", baseUrl: "https://", model: "" }
    };

    const OPENROUTER_STARTER_MODELS = [
      { name: "OR GPT-4o Mini", model: "openai/gpt-4o-mini" },
      { name: "OR GPT-4.1 Mini", model: "openai/gpt-4.1-mini" },
      { name: "OR Claude 3.5 Haiku", model: "anthropic/claude-3.5-haiku" },
      { name: "OR Gemini 2.5 Flash", model: "google/gemini-2.5-flash" },
      { name: "OR Gemini 2.5 Pro", model: "google/gemini-2.5-pro-preview" },
      { name: "OR DeepSeek V3", model: "deepseek/deepseek-chat-v3-0324" },
      { name: "OR DeepSeek R1", model: "deepseek/deepseek-r1" },
      { name: "OR Llama 3.3 70B", model: "meta-llama/llama-3.3-70b-instruct" },
      { name: "OR Qwen 2.5 72B", model: "qwen/qwen-2.5-72b-instruct" },
      { name: "OR Mistral Small 3.1", model: "mistralai/mistral-small-3.1-24b-instruct" }
    ];

    const CAPABILITY_GROUPS = [
      {
        title: "Messaging & Threading",
        items: [
          ["quotedReplies", "Quoted Replies"],
          ["forwarding", "Forwarding"],
          ["reactions", "Reactions"],
          ["editMessage", "Edit Messages"],
          ["deleteMessage", "Delete / Revoke"],
          ["mentions", "@Mentions"],
          ["pinnedMessages", "Pinned Messages"]
        ]
      },
      {
        title: "Multimodal & Creative AI",
        items: [
          ["imageVision", "Image Vision"],
          ["imageGeneration", "AI Image Generation"],
          ["imageEditing", "AI Image Editing"],
          ["videoUnderstanding", "Video Context"],
          ["voiceTranscription", "Voice Transcription"],
          ["audioReply", "Audio TTS Replies"],
          ["mediaSend", "Media Delivery"],
          ["stickersGifs", "Stickers & GIFs"]
        ]
      },
      {
        title: "Groups, Calls & Status",
        items: [
          ["groupMetadata", "Group Metadata"],
          ["groupEvents", "Group Events"],
          ["statusDetection", "Status Detection"],
          ["statusPublish", "Status Publish"],
          ["callEvents", "Call Events & Reply"],
          ["polls", "Native Polls"]
        ]
      },
      {
        title: "Intelligence & Presence",
        items: [
          ["smartSilence", "Smart Silence Engine"],
          ["humanTakeoverDetection", "Human Takeover Pause"],
          ["readReceipts", "Read Receipts"],
          ["presenceIndicators", "Typing Presence"],
          ["disappearingMessages", "Disappearing Timer"],
          ["contactCards", "vCard Contacts"],
          ["locationMessages", "Location Pins"],
          ["interactiveMessages", "Interactive Lists"],
          ["channels", "Newsletter Channels"]
        ]
      }
    ];

    let providers = [];
    let fleetConnections = [];
    let fleetFilter = "all";
    let logEntries = [];
    let logFilter = "all";
    let logsLivePolling = true;
    let editingProviderId = null;
    let cloneSourceName = "";
    let currentConnection = null;
    let activeTab = "overview";
    let waPhoneDirty = false;
    let providerDraftDirty = false;
    let isSavingProvider = false;
    let lastSerializedDraft = "";
    let lastSyncedSignature = "";
    let autosaveDebounceTimer = null;
    let disconnectResetTimer = null;
    let deleteProviderResetTimer = null;
    let latestCapabilities = null;
    let latestVersion = "2.0.0";
    let fleetLoadedOnce = false;
    const providerTestResults = new Map();
    const inMemoryPendingKeys = new Map();

    function showToast(message, isError) {
      const stack = $("toast-stack");
      if (!stack) return;
      const item = document.createElement("div");
      item.className = "toast-item " + (isError ? "err" : "ok");
      item.textContent = message;
      stack.append(item);
      while (stack.children.length > 4) {
        stack.removeChild(stack.firstChild);
      }
      setTimeout(() => {
        if (item.parentNode) item.remove();
      }, 3800);
    }

    function readJsonStorage(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch {
        return fallback;
      }
    }

    function writeJsonStorage(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {}
    }

    function formatClock(dateValue) {
      try {
        return new Date(dateValue || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      } catch {
        return "now";
      }
    }

    function formatRelative(dateValue) {
      if (!dateValue) return "—";
      const ts = typeof dateValue === "number" ? dateValue : Date.parse(dateValue);
      if (!Number.isFinite(ts)) return "—";
      const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
      if (sec < 60) return sec + "s ago";
      const min = Math.floor(sec / 60);
      if (min < 60) return min + "m ago";
      const hr = Math.floor(min / 60);
      if (hr < 48) return hr + "h ago";
      return Math.floor(hr / 24) + "d ago";
    }

    function formatUptime(sec) {
      const s = Math.max(0, Math.floor(Number(sec) || 0));
      const d = Math.floor(s / 86400);
      const h = Math.floor((s % 86400) / 3600);
      const m = Math.floor((s % 3600) / 60);
      if (d > 0) return d + "d " + h + "h";
      if (h > 0) return h + "h " + m + "m";
      return m + "m " + (s % 60) + "s";
    }

    function getPendingQueue() {
      const list = readJsonStorage(QUEUE_KEY, []);
      return Array.isArray(list) ? list : [];
    }

    function setPendingQueue(list) {
      writeJsonStorage(QUEUE_KEY, list);
      updateAutosaveIndicator();
    }

    function updateAutosaveIndicator(customLabel, mode) {
      const el = $("autosave-status");
      const badge = $("provider-sync-badge");
      const pendingCount = getPendingQueue().length;
      if (pendingCount > 0) {
        const text = pendingCount + " queued for Neon sync";
        el.textContent = text;
        el.style.color = "#fbbf24";
        if (badge) badge.textContent = text;
        return;
      }
      if (customLabel) {
        el.textContent = customLabel;
        el.style.color = mode === "synced" ? "#34d399" : mode === "queued" ? "#fbbf24" : "var(--text-muted)";
        if (badge) badge.textContent = customLabel;
        return;
      }
      const fallbackText = providerDraftDirty ? "Draft edited · autosaving" : "Autosave active (2s)";
      el.textContent = fallbackText;
      el.style.color = "var(--text-dim)";
      if (badge) badge.textContent = providerDraftDirty ? "Unsaved changes" : "In sync";
    }

    function setActiveTab(tabName, updateHash) {
      const valid = new Set(["overview", "whatsapp", "workers", "logs", "guide"]);
      activeTab = valid.has(tabName) ? tabName : "overview";
      document.querySelectorAll("[data-tab-section]").forEach((sec) => {
        sec.classList.toggle("active", sec.getAttribute("data-tab-section") === activeTab);
      });
      document.querySelectorAll("[data-nav-tab]").forEach((btn) => {
        btn.classList.toggle("active", btn.getAttribute("data-nav-tab") === activeTab);
      });
      if ($("breadcrumb-view")) {
        $("breadcrumb-view").textContent = TAB_LABELS[activeTab] || "Overview";
      }
      if (updateHash && window.location.hash !== "#" + activeTab) {
        try {
          history.replaceState(null, "", "#" + activeTab);
        } catch {
          window.location.hash = activeTab;
        }
      }
      window.scrollTo({ top: 0, behavior: "auto" });
      persistDraftToLocal(false);
    }

    document.querySelectorAll("[data-nav-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setActiveTab(btn.getAttribute("data-nav-tab"), true);
      });
    });

    if ($("ov-open-logs")) $("ov-open-logs").addEventListener("click", () => setActiveTab("logs", true));
    if ($("ov-open-fleet")) $("ov-open-fleet").addEventListener("click", () => setActiveTab("whatsapp", true));

    $("url").textContent = workerUrl;
    $("url-label").textContent = isPreview ? "Preview / Active Worker Endpoint" : "Public HTTPS Worker Endpoint";
    if (isPreview) {
      $("url-hint").textContent = "Local/preview origin detected. Copy your deployed Railway HTTPS URL into Vercel WHATSAPP_WORKER_URL for production.";
    }

    function renderCapabilitiesMatrix(caps, version) {
      const grid = $("capabilities-grid");
      const meta = $("cap-version-meta");
      if (!grid) return;
      if (version) latestVersion = version;
      if (caps) latestCapabilities = caps;
      if (meta) {
        const capObj = latestCapabilities || {};
        const enabledCount = Object.values(capObj).filter(Boolean).length;
        const totalCount = Object.keys(capObj).length;
        meta.textContent = "v" + latestVersion + (totalCount ? (" · " + enabledCount + " / " + totalCount + " active") : "");
      }
      grid.replaceChildren();
      for (const group of CAPABILITY_GROUPS) {
        const col = document.createElement("div");
        col.className = "cap-group";
        const heading = document.createElement("h3");
        heading.textContent = group.title;
        const list = document.createElement("div");
        list.className = "cap-items";
        for (const [key, label] of group.items) {
          const row = document.createElement("div");
          row.className = "cap-row";
          const name = document.createElement("span");
          name.className = "cap-name";
          name.textContent = label;
          const val = document.createElement("span");
          const isOn = Boolean(latestCapabilities && latestCapabilities[key]);
          val.className = "cap-state " + (isOn ? "on" : "off");
          val.textContent = latestCapabilities ? (isOn ? "Enabled" : "Off") : "—";
          row.append(name, val);
          list.append(row);
        }
        col.append(heading, list);
        grid.append(col);
      }
    }
    renderCapabilitiesMatrix(null, "2.0.0");

    function renderFleetTable() {
      const tbody = $("fleet-tbody");
      const countEl = $("fleet-count-meta");
      if (!tbody) return;
      const query = ($("fleet-search") ? $("fleet-search").value : "").trim().toLowerCase();

      const filtered = fleetConnections.filter((item) => {
        const bucket = item.needsAttention
          ? "attention"
          : (item.status === "connected" || item.liveSocket)
            ? "connected"
            : (item.status === "reconnecting" || item.status === "initializing" || String(item.status || "").startsWith("waiting_"))
              ? "reconnecting"
              : "disconnected";
        if (fleetFilter !== "all" && bucket !== fleetFilter) return false;
        if (!query) return true;
        const haystack = [
          item.phoneNumber || "",
          item.accountName || "",
          item.sessionId || "",
          item.status || ""
        ].join(" ").toLowerCase();
        return haystack.includes(query);
      });

      if (countEl) {
        countEl.textContent = filtered.length + " of " + fleetConnections.length + " sessions";
      }

      tbody.replaceChildren();
      if (!fleetLoadedOnce && !fleetConnections.length) {
        for (let i = 0; i < 3; i += 1) {
          const tr = document.createElement("tr");
          const td = document.createElement("td");
          td.colSpan = 6;
          td.style.padding = "0";
          const sk = document.createElement("div");
          sk.className = "skeleton-row";
          td.append(sk);
          tr.append(td);
          tbody.append(tr);
        }
        return;
      }

      if (!filtered.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 6;
        td.style.textAlign = "center";
        td.style.padding = "26px 16px";
        td.style.color = "var(--text-muted)";
        td.textContent = fleetConnections.length
          ? "No WhatsApp sessions match the active filter."
          : "No WhatsApp sessions registered in Neon yet. Link your first device above or connect via the Vercel app.";
        tr.append(td);
        tbody.append(tr);
        return;
      }

      for (const item of filtered) {
        const tr = document.createElement("tr");

        const tdAccount = document.createElement("td");
        const acctMain = document.createElement("div");
        acctMain.style.fontWeight = "650";
        acctMain.style.color = "var(--text)";
        acctMain.textContent = item.phoneNumber || "Unlinked Number";
        const acctSub = document.createElement("div");
        acctSub.style.fontSize = "12px";
        acctSub.style.color = "var(--text-muted)";
        acctSub.textContent = (item.accountName ? item.accountName + " · " : "") + (item.userRole || "user");
        tdAccount.append(acctMain, acctSub);

        const tdSession = document.createElement("td");
        tdSession.className = "mono";
        tdSession.style.fontSize = "12.5px";
        tdSession.textContent = String(item.sessionId || "").slice(0, 18);
        tdSession.title = item.sessionId || "";

        const tdStatus = document.createElement("td");
        const st = document.createElement("div");
        if (item.needsAttention) {
          st.className = "state-err";
          st.textContent = "Attention · " + (item.status || "error");
        } else if (item.liveSocket) {
          st.className = "state-ok";
          st.textContent = "Connected · Live";
        } else if (item.status === "connected") {
          st.className = "state-warn";
          st.textContent = "Synced · Restoring";
        } else if (item.status === "reconnecting" || item.status === "initializing") {
          st.className = "state-warn";
          st.textContent = "Reconnecting";
        } else {
          st.className = "state-muted";
          st.textContent = String(item.status || "disconnected").replaceAll("_", " ");
        }
        tdStatus.append(st);
        if (item.lastError) {
          const errSub = document.createElement("div");
          errSub.style.fontSize = "11.5px";
          errSub.style.color = "var(--danger-text)";
          errSub.style.maxWidth = "230px";
          errSub.textContent = item.lastError.slice(0, 72);
          tdStatus.append(errSub);
        }

        const tdMethod = document.createElement("td");
        tdMethod.textContent = item.method === "qr" ? "QR Code" : "Pairing Code";

        const tdActivity = document.createElement("td");
        tdActivity.textContent = formatRelative(item.lastActivityAt || item.lastConnectedAt);

        const tdActions = document.createElement("td");
        tdActions.className = "td-right";
        const rowActions = document.createElement("div");
        rowActions.className = "row-actions";

        const pingBtn = document.createElement("button");
        pingBtn.type = "button";
        pingBtn.className = "btn-sm";
        pingBtn.textContent = "Ping";
        pingBtn.addEventListener("click", async () => {
          setButtonLoading(pingBtn, true, "Pinging…");
          try {
            const res = await api("/admin/api/whatsapp/session-ping", {
              method: "POST",
              body: { sessionId: item.sessionId }
            });
            const outcome = res.result || {};
            showToast(
              outcome.alive
                ? "Session " + (item.phoneNumber || item.sessionId.slice(0, 10)) + " alive (" + outcome.latencyMs + "ms)"
                : "Ping result: " + (outcome.reason || "recovering"),
              !outcome.alive && !outcome.recovered
            );
            await refreshOverview();
          } catch (err) {
            showToast(err.message || "Ping failed.", true);
          } finally {
            setButtonLoading(pingBtn, false, null, "Ping");
          }
        });

        const recBtn = document.createElement("button");
        recBtn.type = "button";
        recBtn.className = "btn-sm btn-ghost";
        recBtn.textContent = "Reconnect";
        recBtn.disabled = !item.hasSavedSession;
        recBtn.addEventListener("click", async () => {
          setButtonLoading(recBtn, true, "Starting…");
          try {
            await api("/admin/api/whatsapp/session-reconnect", {
              method: "POST",
              body: { sessionId: item.sessionId }
            });
            showToast("Reconnect queued for " + (item.phoneNumber || item.sessionId.slice(0, 12)), false);
            await refreshOverview();
          } catch (err) {
            showToast(err.message || "Reconnect failed.", true);
          } finally {
            setButtonLoading(recBtn, false, null, "Reconnect");
          }
        });

        const pauseBtn = document.createElement("button");
        pauseBtn.type = "button";
        pauseBtn.className = "btn-sm btn-ghost";
        pauseBtn.textContent = "Pause";
        pauseBtn.addEventListener("click", async () => {
          setButtonLoading(pauseBtn, true, "Pausing…");
          try {
            await api("/admin/api/whatsapp/session-pause", {
              method: "POST",
              body: { sessionId: item.sessionId }
            });
            showToast("Paused " + (item.phoneNumber || item.sessionId.slice(0, 12)), false);
            await refreshOverview();
          } catch (err) {
            showToast(err.message || "Pause failed.", true);
          } finally {
            setButtonLoading(pauseBtn, false, null, "Pause");
          }
        });

        rowActions.append(pingBtn, recBtn, pauseBtn);
        tdActions.append(rowActions);
        tr.append(tdAccount, tdSession, tdStatus, tdMethod, tdActivity, tdActions);
        tbody.append(tr);
      }
    }

    document.querySelectorAll("[data-fleet-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        fleetFilter = btn.getAttribute("data-fleet-filter") || "all";
        document.querySelectorAll("[data-fleet-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderFleetTable();
      });
    });
    if ($("fleet-search")) {
      $("fleet-search").addEventListener("input", renderFleetTable);
    }

    function nextUniqueProviderName(baseLabel) {
      const cleanBase = String(baseLabel || "AI Worker").replace(/\\s+\\d+$/, "").trim() || "AI Worker";
      const used = new Set(providers.map((item) => item.name.trim().toLowerCase()));
      if (!used.has(cleanBase.toLowerCase())) return cleanBase;
      let index = 2;
      while (used.has((cleanBase + " " + index).toLowerCase())) {
        index += 1;
      }
      return cleanBase + " " + index;
    }

    function nextPriority() {
      if (!providers.length) return 1;
      const maxPriority = providers.reduce((max, item) => Math.max(max, Number(item.priority) || 1), 0);
      return Math.min(100, maxPriority + 1);
    }

    function currentProviderFormValues() {
      return {
        id: editingProviderId,
        name: $("provider-name").value.trim(),
        providerType: $("provider-type").value,
        baseUrl: $("provider-url").value.trim(),
        defaultModel: $("provider-model").value.trim(),
        priority: Number($("provider-priority").value),
        enabled: $("provider-enabled").checked
      };
    }

    function providerSignature(v) {
      return JSON.stringify({
        id: v.id || null,
        name: v.name,
        providerType: v.providerType,
        baseUrl: v.baseUrl,
        defaultModel: v.defaultModel,
        priority: Number(v.priority),
        enabled: Boolean(v.enabled)
      });
    }

    function validateProviderFields(v, apiKeyValue) {
      if (!v.name || v.name.length < 2 || v.name.length > 60) return "AI worker name must be 2–60 characters.";
      if (!v.defaultModel || v.defaultModel.length < 2 || v.defaultModel.length > 120 || /\\s/.test(v.defaultModel)) {
        return "Enter a valid model ID without spaces.";
      }
      if (!Number.isInteger(v.priority) || v.priority < 1 || v.priority > 100) {
        return "Priority must be a whole number from 1 to 100.";
      }
      let parsed;
      try {
        parsed = new URL(v.baseUrl);
      } catch {
        return "Enter a valid HTTPS Base URL.";
      }
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
        return "API Base URL must use https:// with no query string or embedded credentials.";
      }
      const key = String(apiKeyValue || "").replace(/^Bearer\\s+/i, "").trim();
      if (key && (key.length < 8 || key.length > 400)) {
        return "API key must be 8–400 characters (or leave blank to add it later).";
      }
      return null;
    }

    function persistDraftToLocal(showSavedClock) {
      const values = currentProviderFormValues();
      const draft = {
        activeTab,
        waPhone: $("wa-phone").value.trim(),
        waMethod: $("wa-method").value,
        providerDraft: {
          editingProviderId,
          cloneSourceName,
          name: $("provider-name").value,
          providerType: $("provider-type").value,
          baseUrl: $("provider-url").value,
          defaultModel: $("provider-model").value,
          priority: $("provider-priority").value,
          enabled: $("provider-enabled").checked,
          dirty: providerDraftDirty,
          updatedAt: Date.now()
        }
      };
      const serialized = JSON.stringify({
        activeTab: draft.activeTab,
        waPhone: draft.waPhone,
        waMethod: draft.waMethod,
        p: [
          draft.providerDraft.editingProviderId,
          draft.providerDraft.name,
          draft.providerDraft.providerType,
          draft.providerDraft.baseUrl,
          draft.providerDraft.defaultModel,
          draft.providerDraft.priority,
          draft.providerDraft.enabled,
          draft.providerDraft.dirty
        ]
      });
      if (serialized !== lastSerializedDraft) {
        writeJsonStorage(DRAFT_KEY, draft);
        lastSerializedDraft = serialized;
        if (showSavedClock && getPendingQueue().length === 0) {
          updateAutosaveIndicator("Saved locally · " + formatClock(), "");
        }
      }
      if (values && $("provider-key").value) {
        inMemoryPendingKeys.set("__active_key__", $("provider-key").value);
      } else {
        inMemoryPendingKeys.delete("__active_key__");
      }
    }

    function saveSnapshot(partial) {
      const sanitized = { ...partial };
      if (Array.isArray(sanitized.providers)) {
        sanitized.providers = sanitized.providers.map((item) => {
          const copy = { ...item };
          delete copy.apiKey;
          return copy;
        });
      }
      const current = readJsonStorage(SNAPSHOT_KEY, {});
      writeJsonStorage(SNAPSHOT_KEY, { ...current, ...sanitized });
    }

    function formatKeyPreview(provider) {
      if (provider.apiKey && provider.apiKey.length > 10) {
        return "Key: " + provider.apiKey.slice(0, 8) + "…" + provider.apiKey.slice(-4);
      }
      if (provider.apiKey) return "Key: " + provider.apiKey;
      if (provider.hasApiKey) return "Key saved in Neon";
      return "No key yet";
    }

    function resetDeleteProviderConfirm() {
      $("delete-provider-confirm").classList.add("hidden");
      if (deleteProviderResetTimer) {
        clearTimeout(deleteProviderResetTimer);
        deleteProviderResetTimer = null;
      }
    }

    async function runSingleProviderTest(providerObj, cardResultEl, buttonEl) {
      if (navigator.onLine === false) {
        notice("provider-notice", "You are offline. Reconnect to run a live AI worker test.", true);
        return;
      }
      if (buttonEl) setButtonLoading(buttonEl, true, "Testing…");
      clearNotice("provider-notice");
      try {
        const useLiveForm = Boolean(providerObj && providerObj.id === editingProviderId);
        const body = providerObj
          ? {
              id: providerObj.id,
              ...(useLiveForm && providerDraftDirty ? currentProviderFormValues() : {}),
              apiKey: useLiveForm
                ? ($("provider-key").value || providerObj.apiKey || "")
                : (providerObj.apiKey || ""),
            }
          : { ...currentProviderFormValues(), apiKey: $("provider-key").value };
        const data = await api("/admin/api/providers/test", { method: "POST", body });
        const targetId = providerObj ? providerObj.id : editingProviderId;
        if (targetId) providerTestResults.set(targetId, data);
        if (cardResultEl) {
          cardResultEl.className = "provider-card-result " + (data.ok ? "ok" : "err");
          cardResultEl.textContent = data.ok
            ? "Tested OK (" + data.latencyMs + "ms): " + String(data.reply || "").slice(0, 90)
            : "Test failed (" + data.latencyMs + "ms): " + (data.error || "Unknown error");
        }
        $("provider-test-output").className = "test-output visible " + (data.ok ? "ok" : "err");
        $("provider-test-meta").textContent = (providerObj ? providerObj.name : ($("provider-name").value.trim() || "AI Worker")) +
          " · " + (data.model || "model") + " · " + data.latencyMs + "ms · " + (data.ok ? "PASS" : "FAILED");
        $("provider-test-reply").textContent = data.ok ? (data.reply || "OK") : (data.error || "Request failed.");
        if (targetId) {
          const item = providers.find((p) => p.id === targetId);
          if (item) item.lastStatus = data.ok ? "healthy" : "error";
        }
      } catch (err) {
        if (cardResultEl) {
          cardResultEl.className = "provider-card-result err";
          cardResultEl.textContent = err.message || "Test could not run.";
        }
        $("provider-test-output").className = "test-output visible err";
        $("provider-test-meta").textContent = "AI Worker Test Error";
        $("provider-test-reply").textContent = err.message || "Test could not run.";
      } finally {
        if (buttonEl) {
          setButtonLoading(buttonEl, false, null, buttonEl.id === "test-provider-btn" ? "Test This AI" : "Test AI");
        }
      }
    }

    async function toggleProviderEnabled(provider, btnEl) {
      if (navigator.onLine === false) {
        showToast("Reconnect to toggle AI worker state.", true);
        return;
      }
      if (String(provider.id || "").startsWith("pending_")) {
        showToast("Sync offline queue first before toggling.", true);
        return;
      }
      const nextEnabled = !provider.enabled;
      setButtonLoading(btnEl, true, nextEnabled ? "Enabling…" : "Pausing…");
      try {
        await api("/admin/api/providers/save", {
          method: "POST",
          body: {
            id: provider.id,
            name: provider.name,
            providerType: provider.providerType,
            baseUrl: provider.baseUrl,
            defaultModel: provider.defaultModel,
            priority: provider.priority,
            enabled: nextEnabled,
          }
        });
        showToast(provider.name + (nextEnabled ? " enabled" : " paused"), false);
        await loadProviders(editingProviderId || provider.id);
      } catch (err) {
        showToast(err.message || "Toggle failed.", true);
      }
    }

    async function deleteWorkerById(id, name) {
      if (navigator.onLine === false) {
        notice("provider-notice", "You are offline. Reconnect to delete an AI worker from Neon.", true);
        return;
      }
      if (!id || String(id).startsWith("pending_")) {
        const remaining = getPendingQueue().filter((q) => ("pending_" + q.queueId) !== id);
        setPendingQueue(remaining);
        providers = providers.filter((p) => p.id !== id);
        saveSnapshot({ providers });
        setProviderForm(providers[0] || null, null, true);
        return;
      }
      try {
        await api("/admin/api/providers/delete", { method: "POST", body: { id } });
        resetDeleteProviderConfirm();
        providerTestResults.delete(id);
        providers = providers.filter((p) => p.id !== id);
        saveSnapshot({ providers });
        if (editingProviderId === id) {
          editingProviderId = null;
          providerDraftDirty = false;
        }
        notice("provider-notice", "Deleted AI worker '" + name + "' from Neon.", false);
        await loadProviders(providers[0] ? providers[0].id : null);
      } catch (err) {
        notice("provider-notice", err.message || "Could not delete AI worker.", true);
      }
    }

    function renderProviderCards(activeId) {
      const container = $("provider-cards");
      container.replaceChildren();
      const pendingCount = getPendingQueue().length;
      $("provider-count").textContent = providers.length + (providers.length === 1 ? " worker" : " workers") + (pendingCount ? " · " + pendingCount + " queued" : "");
      if (!providers.length) {
        const empty = document.createElement("div");
        empty.className = "logs-summary";
        empty.textContent = "No AI workers saved yet. Fill in the form below or expand Batch Builder to import models.";
        container.append(empty);
        return;
      }
      for (const provider of providers) {
        const card = document.createElement("div");
        card.className = "provider-card" + (provider.id === activeId ? " active" : "");

        const selectBtn = document.createElement("button");
        selectBtn.type = "button";
        selectBtn.className = "provider-card-select";

        const top = document.createElement("div");
        top.className = "provider-card-top";

        const title = document.createElement("span");
        title.className = "provider-card-title";
        title.textContent = "#" + provider.priority + " · " + provider.name;

        const stateText = document.createElement("span");
        stateText.style.fontSize = "12.5px";
        stateText.style.fontWeight = "650";
        stateText.style.flex = "none";
        if (!provider.enabled) {
          stateText.className = "state-err";
          stateText.textContent = "Paused";
        } else if (!provider.hasApiKey) {
          stateText.className = "state-warn";
          stateText.textContent = "Needs key";
        } else if (provider.lastStatus === "healthy") {
          stateText.className = "state-ok";
          stateText.textContent = "Tested OK";
        } else if (provider.lastStatus === "error") {
          stateText.className = "state-err";
          stateText.textContent = "Test error";
        } else {
          stateText.className = "state-ok";
          stateText.textContent = "Active";
        }

        top.append(title, stateText);

        const meta = document.createElement("span");
        meta.className = "provider-card-meta";
        meta.textContent = provider.providerType + " · " + provider.defaultModel + " · " + formatKeyPreview(provider);

        selectBtn.append(top, meta);
        selectBtn.addEventListener("click", () => {
          $("provider-select").value = provider.id;
          setProviderForm(provider, null, true);
        });

        const resultEl = document.createElement("div");
        const cachedTest = providerTestResults.get(provider.id);
        if (cachedTest) {
          resultEl.className = "provider-card-result " + (cachedTest.ok ? "ok" : "err");
          resultEl.textContent = cachedTest.ok
            ? "Tested OK (" + cachedTest.latencyMs + "ms): " + String(cachedTest.reply || "").slice(0, 90)
            : "Test failed (" + cachedTest.latencyMs + "ms): " + (cachedTest.error || "Failed");
        } else {
          resultEl.className = "provider-card-result hidden";
        }

        const actionsRow = document.createElement("div");
        actionsRow.className = "provider-card-actions";

        const testBtn = document.createElement("button");
        testBtn.type = "button";
        testBtn.className = "btn-sm";
        testBtn.textContent = "Test AI";
        testBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          resultEl.classList.remove("hidden");
          runSingleProviderTest(provider, resultEl, testBtn);
        });

        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "btn-sm btn-ghost";
        toggleBtn.textContent = provider.enabled ? "Pause" : "Enable";
        toggleBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          toggleProviderEnabled(provider, toggleBtn);
        });

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "btn-sm btn-ghost";
        editBtn.textContent = provider.hasApiKey ? "Edit" : "Add Key";
        editBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          $("provider-select").value = provider.id;
          setProviderForm(provider, null, true);
          if (!provider.hasApiKey) $("provider-key").focus();
          else $("provider-name").focus();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-sm btn-danger";
        delBtn.textContent = "Delete";
        let delArmed = false;
        let delArmTimer = null;
        delBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          if (!delArmed) {
            delArmed = true;
            delBtn.textContent = "Confirm?";
            if (delArmTimer) clearTimeout(delArmTimer);
            delArmTimer = setTimeout(() => {
              delArmed = false;
              delBtn.textContent = "Delete";
            }, 4000);
            return;
          }
          if (delArmTimer) clearTimeout(delArmTimer);
          setButtonLoading(delBtn, true, "Deleting…");
          await deleteWorkerById(provider.id, provider.name);
        });

        actionsRow.append(testBtn, toggleBtn, editBtn, delBtn);
        card.append(selectBtn, resultEl, actionsRow);
        container.append(card);
      }
    }

    function renderProviderSelect(selectedId) {
      const select = $("provider-select");
      select.replaceChildren();
      if (!providers.length) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "No AI workers saved yet — create one below";
        select.append(option);
        return;
      }
      for (const provider of providers) {
        const option = document.createElement("option");
        option.value = provider.id;
        option.textContent = "#" + provider.priority + " · " + provider.name + " (" + provider.providerType + ")" + (provider.hasApiKey ? "" : " · needs key") + (provider.enabled ? "" : " · paused");
        select.append(option);
      }
      if (selectedId && providers.some((p) => p.id === selectedId)) {
        select.value = selectedId;
      }
    }

    function updateProviderModeUi(provider, customCloneLabel) {
      renderProviderCards(editingProviderId);
      $("clone-provider").classList.toggle("hidden", !provider);
      $("delete-provider-btn").classList.toggle("hidden", !provider);
      $("clear-provider-key-btn").classList.toggle("hidden", !(provider && provider.hasApiKey));
      resetDeleteProviderConfirm();
      $("provider-mode-text").textContent = provider
        ? "Editing Saved AI Worker: " + provider.name
        : (customCloneLabel ? "Adding Another Key Like " + customCloneLabel : "Creating New AI Worker");

      $("provider-key").required = false;
      $("provider-key").placeholder = provider
        ? (provider.hasApiKey ? "Saved key shown here (paste to replace)" : "Paste API key to activate this worker")
        : "Paste API key now or leave blank for later";
      $("provider-key-help").textContent = provider
        ? (provider.hasApiKey ? "Saved key is shown above while signed in." : "No key saved yet. Paste an API key whenever ready.")
        : "Optional when creating: add names/models first, then paste keys later.";
      $("provider-key-note").textContent = provider
        ? (provider.hasApiKey ? "Key configured and active. Edits auto-save every 2s." : "Waiting for API key (skipped safely in live replies until added).")
        : "Drafting new AI worker. Non-secret fields auto-save locally every 2s.";
      $("save-provider").textContent = provider ? "Save Changes" : "Add AI Worker";
    }

    function setProviderForm(provider, cloneSource, clearDirty) {
      editingProviderId = provider ? provider.id : null;
      cloneSourceName = cloneSource ? cloneSource.name : "";
      const presetKey = cloneSource ? cloneSource.providerType : (provider ? provider.providerType : "openrouter");
      const preset = PROVIDER_PRESETS[presetKey] || PROVIDER_PRESETS.openrouter;

      if (provider) {
        $("provider-name").value = provider.name;
        $("provider-type").value = provider.providerType;
        $("provider-url").value = provider.baseUrl;
        $("provider-model").value = provider.defaultModel;
        $("provider-priority").value = String(provider.priority);
        $("provider-enabled").checked = Boolean(provider.enabled);
        if (clearDirty !== false) $("provider-key").value = provider.apiKey || "";
        lastSyncedSignature = providerSignature(provider);
      } else if (cloneSource) {
        $("provider-name").value = nextUniqueProviderName(cloneSource.name);
        $("provider-type").value = cloneSource.providerType;
        $("provider-url").value = cloneSource.baseUrl;
        $("provider-model").value = cloneSource.defaultModel;
        $("provider-priority").value = String(nextPriority());
        $("provider-enabled").checked = true;
        if (clearDirty !== false) $("provider-key").value = "";
        lastSyncedSignature = "";
      } else {
        $("provider-name").value = nextUniqueProviderName(preset.name);
        $("provider-type").value = "openrouter";
        $("provider-url").value = preset.baseUrl;
        $("provider-model").value = preset.model;
        $("provider-priority").value = String(nextPriority());
        $("provider-enabled").checked = true;
        if (clearDirty !== false) $("provider-key").value = "";
        lastSyncedSignature = "";
      }

      if (clearDirty !== false) {
        providerDraftDirty = false;
        inMemoryPendingKeys.delete("__active_key__");
      }
      updateProviderModeUi(provider, cloneSourceName);
      clearNotice("provider-notice");
      persistDraftToLocal(false);
    }

    function enqueueProviderOperation(values, apiKeyValue) {
      const queue = getPendingQueue();
      const keyStr = String(apiKeyValue || "").trim();
      const existingIndex = values.id
        ? queue.findIndex((item) => item.id === values.id)
        : queue.findIndex((item) => !item.id && item.name.toLowerCase() === values.name.toLowerCase());
      const queueId = existingIndex >= 0 ? queue[existingIndex].queueId : ("q_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7));

      if (keyStr) inMemoryPendingKeys.set(queueId, keyStr);

      const existingSaved = values.id ? providers.find((p) => p.id === values.id) : null;
      const item = {
        queueId,
        id: values.id || null,
        name: values.name,
        providerType: values.providerType,
        baseUrl: values.baseUrl,
        defaultModel: values.defaultModel,
        priority: Number(values.priority),
        enabled: Boolean(values.enabled),
        needsKeyFromMemory: Boolean(keyStr),
        queuedAt: Date.now()
      };

      if (existingIndex >= 0) queue[existingIndex] = item;
      else queue.push(item);
      setPendingQueue(queue);

      const optimistic = {
        id: values.id || ("pending_" + queueId),
        name: item.name,
        providerType: item.providerType,
        baseUrl: item.baseUrl,
        defaultModel: item.defaultModel,
        priority: item.priority,
        enabled: item.enabled,
        apiKey: keyStr || (existingSaved ? existingSaved.apiKey || "" : ""),
        hasApiKey: Boolean(keyStr) || Boolean(existingSaved && existingSaved.hasApiKey)
      };
      const idx = providers.findIndex((p) => p.id === optimistic.id);
      if (idx >= 0) providers[idx] = optimistic;
      else providers.push(optimistic);
      providers.sort((a, b) => (a.priority - b.priority) || a.name.localeCompare(b.name));
      saveSnapshot({ providers });
      renderProviderSelect(optimistic.id);
      renderProviderCards(optimistic.id);
    }

    async function flushOfflineQueue() {
      if (navigator.onLine === false) return false;
      const queue = getPendingQueue();
      if (!queue.length) return true;

      const remaining = [];
      let syncedAny = false;
      let needsKeyRecovery = null;

      for (const item of queue) {
        const memoryKey = inMemoryPendingKeys.get(item.queueId) || "";
        if (!item.id && item.needsKeyFromMemory && !memoryKey) {
          needsKeyRecovery = item;
          continue;
        }
        try {
          const payload = {
            name: item.name,
            providerType: item.providerType,
            baseUrl: item.baseUrl,
            defaultModel: item.defaultModel,
            priority: item.priority,
            enabled: item.enabled,
            apiKey: memoryKey
          };
          if (item.id && !String(item.id).startsWith("pending_")) payload.id = item.id;
          await api("/admin/api/providers/save", { method: "POST", body: payload });
          inMemoryPendingKeys.delete(item.queueId);
          syncedAny = true;
        } catch (err) {
          if (err && err.offline) remaining.push(item);
          else notice("provider-notice", "Queued edit for " + item.name + ": " + (err.message || "Validation error"), true);
        }
      }

      setPendingQueue(remaining);

      if (needsKeyRecovery) {
        editingProviderId = null;
        $("provider-name").value = needsKeyRecovery.name;
        $("provider-type").value = needsKeyRecovery.providerType;
        $("provider-url").value = needsKeyRecovery.baseUrl;
        $("provider-model").value = needsKeyRecovery.defaultModel;
        $("provider-priority").value = String(needsKeyRecovery.priority);
        $("provider-enabled").checked = Boolean(needsKeyRecovery.enabled);
        providerDraftDirty = true;
        updateProviderModeUi(null, "");
        notice("provider-notice", "Restored offline worker '" + needsKeyRecovery.name + "'. Paste your API key and save to push to Neon.", false);
      }

      if (syncedAny) {
        updateAutosaveIndicator("Synced · " + formatClock(), "synced");
        showToast("Synced queued AI worker edits to Neon", false);
        await loadProviders(editingProviderId);
      }
      return remaining.length === 0;
    }

    async function tryQuietBackgroundSync() {
      if (navigator.onLine === false || isSavingProvider) return;
      if (!providerDraftDirty || !editingProviderId || String(editingProviderId).startsWith("pending_")) return;

      const values = currentProviderFormValues();
      const rawKey = $("provider-key").value;
      const currentSaved = providers.find((p) => p.id === editingProviderId);
      const savedKey = currentSaved ? (currentSaved.apiKey || "") : "";
      const keyChanged = rawKey.trim() !== savedKey.trim();
      const sig = providerSignature(values);
      if (sig === lastSyncedSignature && !keyChanged) {
        providerDraftDirty = false;
        persistDraftToLocal(false);
        return;
      }

      const validationError = validateProviderFields(values, rawKey);
      if (validationError) return;

      isSavingProvider = true;
      try {
        const body = { ...values, apiKey: rawKey };
        const data = await api("/admin/api/providers/save", { method: "POST", body });
        providerDraftDirty = false;
        lastSyncedSignature = providerSignature(data.provider);
        const idx = providers.findIndex((p) => p.id === data.provider.id);
        if (idx >= 0) providers[idx] = data.provider;
        else providers.push(data.provider);
        providers.sort((a, b) => (a.priority - b.priority) || a.name.localeCompare(b.name));
        saveSnapshot({ providers });
        renderProviderSelect(data.provider.id);
        updateProviderModeUi(data.provider, "");
        persistDraftToLocal(false);
        updateAutosaveIndicator("Synced · " + formatClock(), "synced");
      } catch (err) {
        if (err && err.offline) {
          enqueueProviderOperation(values, rawKey);
          providerDraftDirty = false;
          persistDraftToLocal(false);
          updateAutosaveIndicator("Saved offline · queued", "queued");
        }
      } finally {
        isSavingProvider = false;
      }
    }

    async function autosaveTick() {
      persistDraftToLocal(true);
      if (navigator.onLine !== false) {
        if (getPendingQueue().length > 0) await flushOfflineQueue();
        else await tryQuietBackgroundSync();
      }
    }

    function scheduleAutosave() {
      persistDraftToLocal(false);
      if (autosaveDebounceTimer) clearTimeout(autosaveDebounceTimer);
      autosaveDebounceTimer = setTimeout(() => {
        autosaveTick();
      }, 2000);
    }

    function hydrateFromLocalStorage() {
      const hashTab = String(window.location.hash || "").replace("#", "").trim();
      const snapshot = readJsonStorage(SNAPSHOT_KEY, null);
      const draft = readJsonStorage(DRAFT_KEY, null);

      if (snapshot && snapshot.health) {
        const activeCount = Number.isFinite(snapshot.health.activeSessions) ? snapshot.health.activeSessions : 0;
        const openCount = Number.isFinite(snapshot.health.connectedSessions) ? snapshot.health.connectedSessions : activeCount;
        $("kpi-sockets").textContent = openCount + " / " + activeCount;
        if (snapshot.health.capabilities) {
          renderCapabilitiesMatrix(snapshot.health.capabilities, snapshot.health.version || "2.0.0");
        }
        if (navigator.onLine === false) {
          $("light").className = "live-dot offline";
          $("status").textContent = "Offline Snapshot";
          $("detail").textContent = "Cached at " + formatClock(snapshot.health.checkedAt);
        }
      }

      if (snapshot && Array.isArray(snapshot.providers)) {
        providers = snapshot.providers;
        renderProviderSelect(providers[0] ? providers[0].id : null);
        renderProviderCards(providers[0] ? providers[0].id : null);
      }

      if (snapshot && Array.isArray(snapshot.fleetConnections)) {
        fleetConnections = snapshot.fleetConnections;
        fleetLoadedOnce = true;
        renderFleetTable();
      }

      if (snapshot && snapshot.connection) {
        applyWhatsAppSnapshot(snapshot.connection, true);
      }

      if (draft) {
        if (hashTab && TAB_LABELS[hashTab]) setActiveTab(hashTab, false);
        else if (draft.activeTab) setActiveTab(draft.activeTab, false);
        if (draft.waPhone) $("wa-phone").value = draft.waPhone;
        if (draft.waMethod) $("wa-method").value = draft.waMethod;
        if (draft.providerDraft) {
          const pd = draft.providerDraft;
          if (pd.dirty || !providers.length) {
            editingProviderId = pd.editingProviderId || null;
            cloneSourceName = pd.cloneSourceName || "";
            if (pd.name !== undefined) $("provider-name").value = pd.name;
            if (pd.providerType) $("provider-type").value = pd.providerType;
            if (pd.baseUrl !== undefined) $("provider-url").value = pd.baseUrl;
            if (pd.defaultModel !== undefined) $("provider-model").value = pd.defaultModel;
            if (pd.priority !== undefined) $("provider-priority").value = String(pd.priority);
            if (typeof pd.enabled === "boolean") $("provider-enabled").checked = pd.enabled;
            providerDraftDirty = Boolean(pd.dirty);
            const matched = editingProviderId ? providers.find((p) => p.id === editingProviderId) : null;
            if (editingProviderId) $("provider-select").value = editingProviderId;
            updateProviderModeUi(matched, cloneSourceName);
            if (providerDraftDirty) updateAutosaveIndicator("Restored draft · " + formatClock(pd.updatedAt), "");
          } else if (pd.editingProviderId) {
            const matched = providers.find((p) => p.id === pd.editingProviderId);
            if (matched) {
              $("provider-select").value = matched.id;
              setProviderForm(matched, null, true);
            }
          }
        }
      } else {
        if (hashTab && TAB_LABELS[hashTab]) setActiveTab(hashTab, false);
        setProviderForm(providers[0] || null, null, true);
      }
    }

    async function refreshHealth() {
      if (navigator.onLine === false) {
        $("light").className = "live-dot offline";
        $("status").textContent = "Offline";
        $("detail").textContent = "Offline mode — local snapshot & 2s autosave active";
        return;
      }
      try {
        const response = await fetch("/health", { cache: "no-store", headers: { "X-Admin-Console": "1" } });
        const data = await response.json();
        if (!response.ok || data.ok !== true) throw new Error("offline");
        $("light").className = "live-dot online";
        $("status").textContent = "Worker Online";
        $("detail").textContent = "Neon DB connected · 24/7 always-on";
        if ($("rail-version")) $("rail-version").textContent = "v" + (data.version || "2.0.0");
        if ($("rail-uptime")) $("rail-uptime").textContent = "Up " + formatUptime(data.uptimeSec);

        const activeCount = Number.isFinite(data.activeSessions) ? data.activeSessions : 0;
        const connectedCount = Number.isFinite(data.connectedSessions) ? data.connectedSessions : activeCount;
        $("kpi-sockets").textContent = connectedCount + " / " + activeCount;
        $("kpi-sockets-sub").textContent = connectedCount + " open sockets · " + activeCount + " managed";

        renderCapabilitiesMatrix(data.capabilities || null, data.version || "2.0.0");
        saveSnapshot({
          health: {
            ok: true,
            version: data.version || "2.0.0",
            capabilities: data.capabilities || null,
            activeSessions: activeCount,
            connectedSessions: connectedCount,
            checkedAt: Date.now()
          }
        });
      } catch {
        $("light").className = "live-dot offline";
        $("status").textContent = "Offline";
        $("detail").textContent = "Worker unreachable — local snapshot preserved";
      }
    }

    async function refreshOverview() {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/overview");
        if (data.worker) {
          const w = data.worker;
          $("kpi-sockets").textContent = w.openSockets + " / " + w.activeSockets;
          $("kpi-runtime").textContent = "v" + (w.version || "2.0.0") + " · " + w.memoryMb + " MB";
          $("kpi-runtime-sub").textContent = "Uptime " + formatUptime(w.uptimeSec) + " · Neon healthy";
          if ($("rail-uptime")) $("rail-uptime").textContent = "Up " + formatUptime(w.uptimeSec);
          if (w.capabilities) renderCapabilitiesMatrix(w.capabilities, w.version);
          if (w.keepAlive && w.keepAlive.lastSweep && $("ov-last-sweep")) {
            const sw = w.keepAlive.lastSweep;
            $("ov-last-sweep").textContent = formatRelative(sw.checkedAt) + " (" + sw.alive + " alive, " + sw.recovered + " rec)";
          }
        }
        if (data.fleet) {
          fleetConnections = Array.isArray(data.fleet.connections) ? data.fleet.connections : [];
          fleetLoadedOnce = true;
          $("kpi-sockets-sub").textContent = data.fleet.connected + " linked · " + data.fleet.attention + " attention · " + data.fleet.total + " total";
          renderFleetTable();
          saveSnapshot({ fleetConnections: fleetConnections.slice(0, 100) });
        }
        if (data.traffic) {
          const totalMsg = (data.traffic.inbound24h || 0) + (data.traffic.outbound24h || 0);
          $("kpi-messages").textContent = String(totalMsg);
          $("kpi-messages-sub").textContent = (data.traffic.inbound24h || 0) + " in · " + (data.traffic.outbound24h || 0) + " out (24h)";
          if ($("ov-pending-jobs")) $("ov-pending-jobs").textContent = String(data.traffic.pendingJobs || 0);
          if ($("ov-pending-retries")) $("ov-pending-retries").textContent = String(data.traffic.pendingRetries || 0);
        }
        if (data.providersSummary) {
          const ps = data.providersSummary;
          $("kpi-providers").textContent = ps.enabled + " / " + ps.total;
          $("kpi-providers-sub").textContent = ps.withKey + " keyed · " + ps.healthy + " tested healthy";
        }
      } catch {}
    }

    function renderActivityLogs(data) {
      const keepAliveBanner = $("keepalive-status-banner");
      const banner = $("vercel-fetch-banner");
      const list = $("logs-list");
      if (!banner || !list) return;

      if (keepAliveBanner) {
        const sweep = data && data.keepAlive && data.keepAlive.lastSweep;
        keepAliveBanner.replaceChildren();
        const strong = document.createElement("strong");
        if (sweep) {
          strong.textContent = "10m Keep-Alive Active: ";
          const summaryTxt =
            "Last sweep " + formatRelative(sweep.checkedAt) + " (" + sweep.source + ") — " +
            sweep.alive + " alive, " + sweep.recovered + " recovered / " +
            sweep.totalDesired + " active bots in " + sweep.durationMs + "ms.";
          keepAliveBanner.append(strong, document.createTextNode(summaryTxt));
          if ($("ov-last-sweep")) $("ov-last-sweep").textContent = formatRelative(sweep.checkedAt) + " (" + sweep.alive + " alive)";
        } else {
          strong.textContent = "10m Auto Keep-Alive Active: ";
          keepAliveBanner.append(
            strong,
            document.createTextNode("Every active-plan bot is pinged every 10 minutes automatically and on Vercel ping requests.")
          );
        }
      }

      if (data && data.lastVercelFetchAt) {
        banner.className = "logs-summary";
        banner.replaceChildren();
        const strong = document.createElement("strong");
        strong.textContent = "Vercel Fetch Active (" + Number(data.vercelFetchCount || 0) + " total): ";
        banner.append(
          strong,
          document.createTextNode("Last request " + formatRelative(data.lastVercelFetchAt) + " — " + (data.lastVercelEndpoint || "GET /health"))
        );
        if ($("ov-vercel-fetch")) {
          $("ov-vercel-fetch").textContent = formatRelative(data.lastVercelFetchAt) + " (" + Number(data.vercelFetchCount || 0) + " total)";
        }
      } else {
        banner.className = "logs-summary waiting";
        banner.replaceChildren();
        const strong = document.createElement("strong");
        strong.textContent = "Waiting for Vercel fetch: ";
        banner.append(
          strong,
          document.createTextNode("No requests from Vercel yet in this boot. Ensure WHATSAPP_WORKER_URL in Vercel points to this worker.")
        );
      }

      if (data && Array.isArray(data.entries)) {
        logEntries = data.entries;
      }

      const query = ($("logs-search") ? $("logs-search").value : "").trim().toLowerCase();
      const filtered = logEntries.filter((entry) => {
        if (logFilter !== "all" && String(entry.category || "system") !== logFilter) return false;
        if (!query) return true;
        return (String(entry.summary || "") + " " + String(entry.detail || "")).toLowerCase().includes(query);
      });

      list.replaceChildren();
      if (!filtered.length) {
        const empty = document.createElement("div");
        empty.style.padding = "22px 16px";
        empty.style.textAlign = "center";
        empty.style.color = "var(--text-muted)";
        empty.textContent = logEntries.length ? "No logs match your current filter." : "No worker or Vercel events recorded yet.";
        list.append(empty);
        return;
      }

      for (const entry of filtered.slice(0, 60)) {
        const row = document.createElement("div");
        row.className = "log-row" + (entry.ok === false ? " err" : "");

        const main = document.createElement("div");
        main.className = "log-main";

        const head = document.createElement("div");
        head.className = "log-head";

        const tag = document.createElement("span");
        tag.className = "log-cat";
        tag.textContent = String(entry.category || "system").toUpperCase();

        const sum = document.createElement("span");
        sum.textContent = String(entry.summary || "");

        head.append(tag, sum);
        main.append(head);

        if (entry.detail || typeof entry.durationMs === "number") {
          const detail = document.createElement("div");
          detail.className = "log-detail tabular";
          const parts = [];
          if (entry.detail) parts.push(entry.detail);
          if (typeof entry.durationMs === "number") parts.push(entry.durationMs + "ms");
          detail.textContent = parts.join(" · ");
          main.append(detail);
        }

        const time = document.createElement("div");
        time.className = "log-time";
        time.textContent = formatClock(entry.at);

        row.append(main, time);
        list.append(row);
      }
    }

    document.querySelectorAll("[data-log-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        logFilter = btn.getAttribute("data-log-filter") || "all";
        document.querySelectorAll("[data-log-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderActivityLogs(null);
      });
    });
    if ($("logs-search")) $("logs-search").addEventListener("input", () => renderActivityLogs(null));
    if ($("logs-live-toggle")) {
      $("logs-live-toggle").addEventListener("click", function () {
        logsLivePolling = !logsLivePolling;
        this.textContent = logsLivePolling ? "Live Poll: On" : "Live Poll: Paused";
        this.setAttribute("aria-pressed", logsLivePolling ? "true" : "false");
      });
    }

    async function refreshLogs() {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/logs");
        renderActivityLogs(data);
      } catch {}
    }

    async function loadProviders(keepId) {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/providers");
        const serverProviders = data.providers || [];
        providers = serverProviders;
        saveSnapshot({ providers: serverProviders });

        const targetId = keepId || editingProviderId;
        const selected = (targetId && providers.find((p) => p.id === targetId)) || providers[0] || null;
        renderProviderSelect(selected ? selected.id : null);

        if (providerDraftDirty) {
          if (selected && selected.id === editingProviderId && !$("provider-key").value && selected.apiKey) {
            $("provider-key").value = selected.apiKey;
          }
          renderProviderCards(editingProviderId);
          return;
        }
        setProviderForm(selected, null, true);
      } catch (error) {
        if (!error.offline) {
          notice("provider-notice", error.message || "Could not load provider settings.", true);
        }
      }
    }

    function applyWhatsAppSnapshot(data, fromCache) {
      currentConnection = data;
      $("wa-state").textContent = (data.exists ? String(data.status || "disconnected").replaceAll("_", " ") : "No session") + (fromCache ? " (cached)" : "");
      $("reconnect-button").classList.toggle("hidden", !data.hasSavedSession);
      $("disconnect-button").classList.toggle("hidden", !data.exists);
      $("connect-button").disabled = Boolean(data.hasSavedSession);
      $("connect-button").textContent = data.hasSavedSession ? "Disconnect Before New Pairing" : "Start New Pairing";
      $("pairing-code-wrap").classList.toggle("visible", Boolean(!fromCache && data.pairingCode));
      $("pairing-code").textContent = !fromCache && data.pairingCode ? data.pairingCode : "";
      $("qr-box").classList.toggle("visible", Boolean(!fromCache && data.qrDataUrl));
      if (!fromCache && data.qrDataUrl) $("qr-image").src = data.qrDataUrl;
      if (fromCache || (!data.pairingCode && !data.qrDataUrl)) $("qr-image").removeAttribute("src");

      if (data.status === "connected") {
        $("pairing-hint").textContent = fromCache
          ? "Last known status: Linked and always-on. Refresh to confirm live state."
          : "WhatsApp is linked and always-on. Incoming messages and !commands run 24/7 even when the phone is offline.";
      } else if (data.status === "reconnecting" || data.status === "initializing") {
        $("pairing-hint").textContent = "WhatsApp session is auto-reconnecting in the background using saved Neon keys.";
      } else if (data.status === "waiting_pairing_code" || data.status === "waiting_qr") {
        $("pairing-hint").textContent = "Open WhatsApp → Linked devices → Link a device, then enter the code or scan the QR before expiry.";
      } else if (data.needsAttention) {
        $("pairing-hint").textContent = "Connection needs attention. Tap Reconnect Saved Session or Disconnect to pair freshly.";
      } else {
        $("pairing-hint").textContent = "Open WhatsApp on your phone → Linked devices → Link a device, then enter the code or scan the QR.";
      }
      if (!fromCache && (data.pairingCodeExpiresAt || data.qrExpiresAt)) {
        const expiry = new Date(data.pairingCodeExpiresAt || data.qrExpiresAt);
        if (Number.isFinite(expiry.getTime())) $("pairing-hint").textContent += " Expires at " + expiry.toLocaleTimeString() + ".";
      }
    }

    async function refreshWhatsApp() {
      const phoneNumber = $("wa-phone").value.trim();
      if (!phoneNumber || navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/whatsapp/status", { method: "POST", body: { phoneNumber } });
        applyWhatsAppSnapshot(data, false);
        saveSnapshot({
          connection: {
            exists: Boolean(data.exists),
            status: data.status,
            method: data.method,
            phoneNumber: data.phoneNumber || phoneNumber,
            hasSavedSession: Boolean(data.hasSavedSession),
            needsAttention: Boolean(data.needsAttention),
            lastConnectedAt: data.lastConnectedAt || null,
            lastActivityAt: data.lastActivityAt || null,
            checkedAt: Date.now()
          }
        });
        clearNotice("wa-notice");
      } catch (error) {
        if (!error.offline) {
          notice("wa-notice", error.message || "Could not load WhatsApp status.", true);
        }
      }
    }

    function resetDisconnectConfirm() {
      $("disconnect-confirm").classList.add("hidden");
      if (disconnectResetTimer) {
        clearTimeout(disconnectResetTimer);
        disconnectResetTimer = null;
      }
    }

    async function runFullRefresh(btnEl) {
      if (btnEl) setButtonLoading(btnEl, true, "Refreshing…");
      try {
        await Promise.allSettled([refreshHealth(), refreshOverview(), refreshWhatsApp(), flushOfflineQueue(), refreshLogs()]);
      } finally {
        if (btnEl) setButtonLoading(btnEl, false, null, btnEl.id === "fleet-refresh-btn" ? "Sync Fleet" : "Refresh");
      }
    }

    $("refresh").addEventListener("click", () => runFullRefresh($("refresh")));
    if ($("fleet-refresh-btn")) $("fleet-refresh-btn").addEventListener("click", () => runFullRefresh($("fleet-refresh-btn")));

    $("ping-all-bots-btn").addEventListener("click", async () => {
      if (navigator.onLine === false) {
        showToast("You are offline. Reconnect to ping connected bots.", true);
        return;
      }
      setButtonLoading("ping-all-bots-btn", true, "Pinging bots…");
      try {
        const res = await api("/admin/api/whatsapp/ping-all", { method: "POST", body: {} });
        showToast("Keep-alive complete: " + (res.alive || 0) + " alive, " + (res.recovered || 0) + " recovered", false);
        await Promise.allSettled([refreshHealth(), refreshOverview(), refreshLogs()]);
      } catch (err) {
        showToast(err.message || "Bot ping failed.", true);
      } finally {
        setButtonLoading("ping-all-bots-btn", false, null, "Ping All Bots");
      }
    });

    $("refresh-logs-btn").addEventListener("click", async () => {
      setButtonLoading("refresh-logs-btn", true, "Refreshing…");
      try {
        await refreshLogs();
      } finally {
        setButtonLoading("refresh-logs-btn", false, null, "Refresh");
      }
    });

    $("clear-logs-btn").addEventListener("click", async () => {
      if (navigator.onLine === false) return;
      setButtonLoading("clear-logs-btn", true, "Clearing…");
      try {
        await api("/admin/api/logs/clear", { method: "POST", body: {} });
        await refreshLogs();
        showToast("Cleared recent activity log buffer", false);
      } finally {
        setButtonLoading("clear-logs-btn", false, null, "Clear");
      }
    });

    $("copy").addEventListener("click", async function () {
      try {
        await navigator.clipboard.writeText(workerUrl);
        this.textContent = "Copied URL";
        showToast("Copied Worker URL to clipboard", false);
        setTimeout(() => { this.textContent = "Copy Worker URL"; }, 1600);
      } catch {
        showToast("Clipboard unavailable on this browser", true);
      }
    });

    if ($("copy-pairing-code")) {
      $("copy-pairing-code").addEventListener("click", async function () {
        const code = $("pairing-code").textContent.trim();
        if (!code) return;
        try {
          await navigator.clipboard.writeText(code);
          this.textContent = "Copied Code";
          showToast("Pairing code copied", false);
          setTimeout(() => { this.textContent = "Copy Pairing Code"; }, 1600);
        } catch {}
      });
    }

    $("logout").addEventListener("click", async function () {
      setButtonLoading(this, true, "Signing out…");
      await clearAuthShellCache();
      try {
        localStorage.removeItem(SNAPSHOT_KEY);
        localStorage.removeItem(QUEUE_KEY);
        inMemoryPendingKeys.clear();
      } catch {}
      try { await api("/admin/api/logout", { method: "POST" }); } catch {}
      window.location.replace("/login");
    });

    $("connect-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("wa-notice");
      if (navigator.onLine === false) {
        notice("wa-notice", "You are offline. Reconnect to start a new WhatsApp pairing.", true);
        return;
      }
      if (currentConnection && currentConnection.hasSavedSession) {
        notice("wa-notice", "A saved session exists. Reconnect it, or disconnect it before linking a new device.", true);
        return;
      }
      setButtonLoading("connect-button", true, "Pairing…");
      $("pairing-code-wrap").classList.remove("visible");
      $("qr-box").classList.remove("visible");
      try {
        const data = await api("/admin/api/whatsapp/connect", {
          method: "POST",
          body: { phoneNumber: $("wa-phone").value.trim(), method: $("wa-method").value },
        });
        if (data.pairingCode) {
          $("pairing-code").textContent = data.pairingCode;
          $("pairing-code-wrap").classList.add("visible");
        }
        if (data.qrDataUrl) {
          $("qr-image").src = data.qrDataUrl;
          $("qr-box").classList.add("visible");
        }
        notice("wa-notice", "Pairing started. Complete confirmation inside WhatsApp → Linked devices.", false);
        await Promise.allSettled([refreshWhatsApp(), refreshOverview()]);
      } catch (error) {
        notice("wa-notice", error.message || "WhatsApp pairing could not start.", true);
      } finally {
        const hasSaved = Boolean(currentConnection && currentConnection.hasSavedSession);
        setButtonLoading("connect-button", false, null, hasSaved ? "Disconnect Before New Pairing" : "Start New Pairing");
        $("connect-button").disabled = hasSaved;
      }
    });

    $("reconnect-button").addEventListener("click", async function () {
      if (navigator.onLine === false) {
        notice("wa-notice", "You are offline. Reconnect to resume the saved session.", true);
        return;
      }
      setButtonLoading(this, true, "Reconnecting…");
      try {
        await api("/admin/api/whatsapp/reconnect", {
          method: "POST",
          body: { phoneNumber: $("wa-phone").value.trim() },
        });
        notice("wa-notice", "Reconnect requested. Resuming saved credentials in Neon.", false);
        await Promise.allSettled([refreshWhatsApp(), refreshOverview()]);
      } catch (error) {
        notice("wa-notice", error.message || "Reconnect could not start.", true);
      } finally {
        setButtonLoading(this, false, null, "Reconnect Saved Session");
      }
    });

    $("disconnect-button").addEventListener("click", () => {
      $("disconnect-confirm").classList.remove("hidden");
      if (disconnectResetTimer) clearTimeout(disconnectResetTimer);
      disconnectResetTimer = setTimeout(resetDisconnectConfirm, 8000);
    });
    $("cancel-disconnect-btn").addEventListener("click", resetDisconnectConfirm);
    $("confirm-disconnect-btn").addEventListener("click", async function () {
      if (navigator.onLine === false) {
        notice("wa-notice", "You are offline. Reconnect to clear saved credentials.", true);
        resetDisconnectConfirm();
        return;
      }
      setButtonLoading(this, true, "Disconnecting…");
      try {
        await api("/admin/api/whatsapp/disconnect", {
          method: "POST",
          body: { phoneNumber: $("wa-phone").value.trim() },
        });
        currentConnection = null;
        resetDisconnectConfirm();
        notice("wa-notice", "WhatsApp disconnected and credentials wiped from Neon.", false);
        await Promise.allSettled([refreshWhatsApp(), refreshOverview()]);
      } catch (error) {
        notice("wa-notice", error.message || "Disconnect could not be completed.", true);
      } finally {
        setButtonLoading(this, false, null, "Confirm Disconnect");
      }
    });

    function bindSecretVisibility(buttonId, inputId) {
      const btn = $(buttonId);
      const input = $(inputId);
      if (!btn || !input) return;
      btn.addEventListener("click", () => {
        const isText = input.type === "text";
        input.type = isText ? "password" : "text";
        btn.textContent = isText ? "Show" : "Hide";
        btn.setAttribute("aria-pressed", isText ? "false" : "true");
      });
    }
    bindSecretVisibility("toggle-provider-key", "provider-key");
    bindSecretVisibility("toggle-bulk-key", "bulk-api-key");

    function renderBulkPresets() {
      const container = $("bulk-presets");
      if (!container) return;
      container.replaceChildren();
      for (const preset of OPENROUTER_STARTER_MODELS) {
        const label = document.createElement("label");
        label.className = "bulk-chip";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.value = preset.model;
        cb.setAttribute("data-bulk-name", preset.name);
        const span = document.createElement("span");
        span.textContent = preset.name + " · " + preset.model;
        label.append(cb, span);
        container.append(label);
      }
    }
    renderBulkPresets();

    $("bulk-select-all").addEventListener("click", () => {
      document.querySelectorAll("#bulk-presets input[type='checkbox']").forEach((cb) => {
        cb.checked = true;
      });
    });
    $("bulk-clear-all").addEventListener("click", () => {
      document.querySelectorAll("#bulk-presets input[type='checkbox']").forEach((cb) => {
        cb.checked = false;
      });
    });

    $("bulk-add-button").addEventListener("click", async function () {
      clearNotice("bulk-notice");
      if (navigator.onLine === false) {
        notice("bulk-notice", "You are offline. Reconnect to batch-add models to Neon.", true);
        return;
      }
      const items = [];
      document.querySelectorAll("#bulk-presets input[type='checkbox']:checked").forEach((cb) => {
        items.push({ name: cb.getAttribute("data-bulk-name") || "", defaultModel: cb.value });
      });

      const customLines = $("bulk-custom-models").value.split(/\\r?\\n/);
      for (const rawLine of customLines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.includes("|")) {
          const parts = line.split("|");
          const customName = parts[0].trim();
          const modelId = parts.slice(1).join("|").trim();
          if (modelId) items.push({ name: customName, defaultModel: modelId });
        } else {
          items.push({ defaultModel: line });
        }
      }

      if (!items.length) {
        notice("bulk-notice", "Select at least 1 model checkbox or type model IDs above.", true);
        return;
      }
      if (items.length > 25) {
        notice("bulk-notice", "Add up to 25 models per batch (" + items.length + " selected).", true);
        return;
      }

      const batchType = $("bulk-type").value;
      const preset = PROVIDER_PRESETS[batchType] || PROVIDER_PRESETS.openrouter;
      const sharedKey = $("bulk-api-key").value;

      setButtonLoading(this, true, "Adding " + items.length + " models…");
      try {
        const data = await api("/admin/api/providers/bulk-save", {
          method: "POST",
          body: {
            providerType: batchType,
            baseUrl: preset.baseUrl,
            apiKey: sharedKey,
            enabled: true,
            startPriority: nextPriority(),
            items
          }
        });
        $("bulk-custom-models").value = "";
        notice("bulk-notice", "Added " + data.createdCount + " AI worker(s) to Neon.", false);
        showToast("Added " + data.createdCount + " models to AI pool", false);
        await Promise.allSettled([
          loadProviders(data.providers && data.providers[0] ? data.providers[0].id : editingProviderId),
          refreshOverview()
        ]);
      } catch (error) {
        notice("bulk-notice", error.message || "Batch add could not be completed.", true);
      } finally {
        setButtonLoading(this, false, null, "Add Selected Models to Pool");
      }
    });

    $("openrouter-quick-pick").addEventListener("change", function () {
      if (!this.value) return;
      $("provider-model").value = this.value;
      if ($("provider-type").value === "custom") {
        $("provider-type").value = "openrouter";
        $("provider-url").value = PROVIDER_PRESETS.openrouter.baseUrl;
      }
      if (!editingProviderId) {
        const shortModel = this.value.split("/").pop() || "OpenRouter";
        $("provider-name").value = nextUniqueProviderName(shortModel);
      }
      this.value = "";
      providerDraftDirty = true;
      scheduleAutosave();
    });

    $("test-provider-btn").addEventListener("click", () => {
      runSingleProviderTest(null, null, $("test-provider-btn"));
    });

    $("clear-provider-key-btn").addEventListener("click", async function () {
      if (!editingProviderId) return;
      clearNotice("provider-notice");
      if (navigator.onLine === false) {
        notice("provider-notice", "You are offline. Reconnect to clear a saved key.", true);
        return;
      }
      setButtonLoading(this, true, "Clearing…");
      try {
        const values = currentProviderFormValues();
        const data = await api("/admin/api/providers/save", {
          method: "POST",
          body: { ...values, apiKey: "", clearApiKey: true }
        });
        $("provider-key").value = "";
        notice("provider-notice", "API key cleared for '" + data.provider.name + "'.", false);
        await loadProviders(data.provider.id);
      } catch (error) {
        notice("provider-notice", error.message || "Could not clear API key.", true);
      } finally {
        setButtonLoading(this, false, null, "Clear Key");
      }
    });

    $("delete-provider-btn").addEventListener("click", () => {
      if (!editingProviderId) return;
      const current = providers.find((p) => p.id === editingProviderId);
      $("delete-provider-confirm-text").textContent =
        "Delete AI worker '" + (current ? current.name : "selected worker") + "' from Neon?";
      $("delete-provider-confirm").classList.remove("hidden");
      if (deleteProviderResetTimer) clearTimeout(deleteProviderResetTimer);
      deleteProviderResetTimer = setTimeout(resetDeleteProviderConfirm, 8000);
    });
    $("cancel-delete-provider-btn").addEventListener("click", resetDeleteProviderConfirm);
    $("confirm-delete-provider-btn").addEventListener("click", async function () {
      if (!editingProviderId) return;
      const current = providers.find((p) => p.id === editingProviderId);
      setButtonLoading(this, true, "Deleting…");
      try {
        await deleteWorkerById(editingProviderId, current ? current.name : "AI Worker");
      } finally {
        setButtonLoading(this, false, null, "Confirm Delete");
      }
    });

    document.querySelectorAll(".bot-sample").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("bot-test-message").value = btn.getAttribute("data-sample") || "";
        $("bot-test-message").focus();
      });
    });

    $("bot-test-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("bot-test-notice");
      if (navigator.onLine === false) {
        notice("bot-test-notice", "You are offline. Reconnect to run a live bot test.", true);
        return;
      }
      const message = $("bot-test-message").value.trim();
      if (!message) {
        notice("bot-test-notice", "Enter a test message first.", true);
        return;
      }
      setButtonLoading("bot-test-run", true, "Running dry run…");
      try {
        const data = await api("/admin/api/bot/test", {
          method: "POST",
          body: { message, phoneNumber: $("wa-phone").value.trim() }
        });
        $("bot-test-output").className = "test-output visible " + (data.ok ? "ok" : "err");
        const who = data.providerName ? (data.providerName + " (" + data.model + ")") : (data.mode === "command" ? "Built-in Command" : "Bot Pool");
        $("bot-test-meta").textContent = who + " · " + data.latencyMs + "ms · " + (data.ok ? "REPLIED" : "FAILED");
        let bodyText = data.ok ? (data.reply || "OK") : (data.error || "Bot test failed.");
        if (data.warning) bodyText += "\\n\\nNote: " + data.warning;
        if (Array.isArray(data.attempts) && data.attempts.length > 1) {
          bodyText += "\\n\\nFailover trace:\\n" + data.attempts.map((a) => "• " + a.name + " (" + a.model + "): " + (a.ok ? "OK " + a.latencyMs + "ms" : a.error)).join("\\n");
        }
        $("bot-test-reply").textContent = bodyText;
      } catch (error) {
        notice("bot-test-notice", error.message || "Bot test could not run.", true);
      } finally {
        setButtonLoading("bot-test-run", false, null, "Test Bot Now");
      }
    });

    $("wa-phone").addEventListener("input", () => {
      waPhoneDirty = true;
      scheduleAutosave();
    });
    $("wa-phone").addEventListener("change", () => {
      persistDraftToLocal(true);
      refreshWhatsApp();
    });
    $("wa-method").addEventListener("change", () => persistDraftToLocal(true));

    $("provider-select").addEventListener("change", function () {
      const provider = providers.find((item) => item.id === this.value);
      setProviderForm(provider || null, null, true);
    });
    $("new-provider").addEventListener("click", function () {
      setActiveTab("workers", true);
      $("provider-select").value = "";
      setProviderForm(null, null, true);
      $("provider-name").focus();
    });
    $("clone-provider").addEventListener("click", function () {
      const current = providers.find((item) => item.id === editingProviderId);
      $("provider-select").value = "";
      setProviderForm(null, current || null, false);
      $("provider-key").value = "";
      providerDraftDirty = true;
      persistDraftToLocal(true);
      $("provider-key").focus();
    });
    $("provider-type").addEventListener("change", function () {
      const preset = PROVIDER_PRESETS[this.value];
      if (!editingProviderId && preset) {
        $("provider-name").value = nextUniqueProviderName(preset.name);
        $("provider-url").value = preset.baseUrl;
        $("provider-model").value = preset.model;
      }
      providerDraftDirty = true;
      scheduleAutosave();
    });

    ["provider-name", "provider-url", "provider-model", "provider-priority", "provider-key"].forEach((id) => {
      $(id).addEventListener("input", () => {
        providerDraftDirty = true;
        updateAutosaveIndicator("Editing…", "");
        scheduleAutosave();
      });
    });
    $("provider-enabled").addEventListener("change", () => {
      providerDraftDirty = true;
      updateAutosaveIndicator("Saving…", "");
      scheduleAutosave();
    });

    $("provider-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("provider-notice");
      const values = currentProviderFormValues();
      const apiKey = $("provider-key").value;
      const validationError = validateProviderFields(values, apiKey);
      if (validationError) {
        notice("provider-notice", validationError, true);
        return;
      }

      if (navigator.onLine === false) {
        enqueueProviderOperation(values, apiKey);
        providerDraftDirty = false;
        persistDraftToLocal(false);
        notice("provider-notice", "Offline — saved locally and queued for automatic Neon sync.", false);
        return;
      }

      setButtonLoading("save-provider", true, "Saving…");
      isSavingProvider = true;
      try {
        const body = { ...values, apiKey };
        if (!values.id || String(values.id).startsWith("pending_")) delete body.id;
        const data = await api("/admin/api/providers/save", { method: "POST", body });
        $("provider-key").value = data.provider.apiKey || apiKey;
        inMemoryPendingKeys.delete("__active_key__");
        providerDraftDirty = false;
        lastSyncedSignature = providerSignature(data.provider);
        notice("provider-notice", data.provider.hasApiKey
          ? "AI worker and key saved to Neon PostgreSQL."
          : "AI worker saved — paste its API key whenever ready.", false);
        showToast("Saved AI worker '" + data.provider.name + "'", false);
        await Promise.allSettled([loadProviders(data.provider.id), refreshOverview()]);
        persistDraftToLocal(false);
        updateAutosaveIndicator("Synced · " + formatClock(), "synced");
      } catch (error) {
        if (error && error.offline) {
          enqueueProviderOperation(values, apiKey);
          providerDraftDirty = false;
          persistDraftToLocal(false);
          notice("provider-notice", "Connection lost — saved locally and queued.", false);
        } else {
          notice("provider-notice", error.message || "Provider settings could not be saved.", true);
        }
      } finally {
        isSavingProvider = false;
        setButtonLoading("save-provider", false, null, editingProviderId ? "Save Changes" : "Add AI Worker");
      }
    });

    /* Command Palette (Ctrl+K / Cmd+K) */
    const COMMANDS = [
      { id: "nav-overview", label: "Go to Overview", group: "View", run: () => setActiveTab("overview", true) },
      { id: "nav-fleet", label: "Go to WhatsApp Fleet", group: "View", run: () => setActiveTab("whatsapp", true) },
      { id: "nav-workers", label: "Go to AI Workers & Pool", group: "View", run: () => setActiveTab("workers", true) },
      { id: "nav-logs", label: "Go to Activity & Logs", group: "View", run: () => setActiveTab("logs", true) },
      { id: "nav-guide", label: "Go to Setup Guide", group: "View", run: () => setActiveTab("guide", true) },
      { id: "act-ping", label: "Ping All Connected Bots Now", group: "Action", run: () => $("ping-all-bots-btn").click() },
      { id: "act-refresh", label: "Refresh All Telemetry & Fleet", group: "Action", run: () => runFullRefresh($("refresh")) },
      { id: "act-new-ai", label: "Create New AI Worker", group: "Action", run: () => $("new-provider").click() },
      { id: "act-copy-url", label: "Copy Worker HTTPS URL", group: "Action", run: () => $("copy").click() },
      { id: "act-guide", label: "Open Install & WebView Guide", group: "Action", run: () => openInstallModal() }
    ];
    let cmdkActiveIndex = 0;
    let cmdkVisibleList = COMMANDS;

    function renderCmdkList() {
      const q = ($("cmdk-input") ? $("cmdk-input").value : "").trim().toLowerCase();
      cmdkVisibleList = COMMANDS.filter((c) => !q || c.label.toLowerCase().includes(q) || c.group.toLowerCase().includes(q));
      if (cmdkActiveIndex >= cmdkVisibleList.length) cmdkActiveIndex = 0;
      const list = $("cmdk-list");
      list.replaceChildren();
      if (!cmdkVisibleList.length) {
        const empty = document.createElement("div");
        empty.style.padding = "14px 12px";
        empty.style.color = "var(--text-muted)";
        empty.style.fontSize = "13.5px";
        empty.textContent = "No matching commands.";
        list.append(empty);
        return;
      }
      cmdkVisibleList.forEach((cmd, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cmdk-item" + (idx === cmdkActiveIndex ? " active" : "");
        const left = document.createElement("span");
        left.textContent = cmd.label;
        const right = document.createElement("span");
        right.className = "cmdk-group";
        right.textContent = cmd.group;
        btn.append(left, right);
        btn.addEventListener("click", () => {
          closeCmdk();
          cmd.run();
        });
        list.append(btn);
      });
    }

    function openCmdk() {
      $("cmdk-modal").classList.remove("hidden");
      $("cmdk-input").value = "";
      cmdkActiveIndex = 0;
      renderCmdkList();
      $("cmdk-input").focus();
    }
    function closeCmdk() {
      $("cmdk-modal").classList.add("hidden");
    }

    if ($("open-cmdk")) $("open-cmdk").addEventListener("click", openCmdk);
    if ($("cmdk-close")) $("cmdk-close").addEventListener("click", closeCmdk);
    if ($("cmdk-modal")) {
      $("cmdk-modal").addEventListener("click", (e) => {
        if (e.target === $("cmdk-modal")) closeCmdk();
      });
    }
    if ($("cmdk-input")) {
      $("cmdk-input").addEventListener("input", () => {
        cmdkActiveIndex = 0;
        renderCmdkList();
      });
      $("cmdk-input").addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (cmdkVisibleList.length) cmdkActiveIndex = (cmdkActiveIndex + 1) % cmdkVisibleList.length;
          renderCmdkList();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          if (cmdkVisibleList.length) cmdkActiveIndex = (cmdkActiveIndex - 1 + cmdkVisibleList.length) % cmdkVisibleList.length;
          renderCmdkList();
        } else if (e.key === "Enter" && cmdkVisibleList[cmdkActiveIndex]) {
          e.preventDefault();
          const chosen = cmdkVisibleList[cmdkActiveIndex];
          closeCmdk();
          chosen.run();
        }
      });
    }

    document.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if ($("cmdk-modal").classList.contains("hidden")) openCmdk();
        else closeCmdk();
      } else if (event.key === "Escape" && !$("cmdk-modal").classList.contains("hidden")) {
        closeCmdk();
      }
    });

    window.addEventListener("online", async () => {
      updateOfflineBanner();
      await flushOfflineQueue();
      await Promise.allSettled([refreshHealth(), refreshOverview(), loadProviders(editingProviderId), refreshWhatsApp(), refreshLogs()]);
    });
    window.addEventListener("offline", () => {
      updateOfflineBanner();
      persistDraftToLocal(true);
      refreshHealth();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        persistDraftToLocal(true);
      } else {
        void Promise.allSettled([refreshHealth(), refreshOverview(), refreshLogs()]);
      }
    });
    window.addEventListener("pagehide", () => persistDraftToLocal(true));
    window.addEventListener("beforeunload", () => persistDraftToLocal(true));

    hydrateFromLocalStorage();
    setActiveTab(activeTab, false);
    Promise.allSettled([
      refreshHealth(),
      refreshOverview(),
      flushOfflineQueue().then(() => loadProviders(editingProviderId)),
      refreshWhatsApp(),
      refreshLogs(),
    ]);
    setInterval(autosaveTick, 2000);
    setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refreshHealth();
    }, 10000);
    setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void Promise.allSettled([refreshOverview(), refreshWhatsApp()]);
    }, 6000);
    setInterval(() => {
      if (document.visibilityState !== "visible" || !logsLivePolling) return;
      void refreshLogs();
    }, 5000);
  </script>
</body>
</html>`;
