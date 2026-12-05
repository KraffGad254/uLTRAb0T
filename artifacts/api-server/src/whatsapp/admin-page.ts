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
  description: 'Mobile-first admin console and offline-resilient workspace for the Ultimate Bot WhatsApp worker.',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  display_override: ['standalone', 'minimal-ui'],
  orientation: 'portrait-primary',
  background_color: '#070b09',
  theme_color: '#070b09',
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
  <rect width="512" height="512" rx="112" fill="#070b09"/>
  <path d="M256 92c-93.9 0-170 67.2-170 150 0 32.9 12.5 63.2 33.8 87.8L99 423l99.5-29.1A188 188 0 0 0 256 392c93.9 0 170-67.2 170-150S349.9 92 256 92Z" fill="#00e676"/>
  <circle cx="195" cy="242" r="16" fill="#070b09"/>
  <circle cx="256" cy="242" r="16" fill="#070b09"/>
  <circle cx="317" cy="242" r="16" fill="#070b09"/>
</svg>`;

export const serviceWorkerScript = `const CACHE_NAME = "ultimate-bot-shell-v3";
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
    "<!doctype html><html><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1,viewport-fit=cover'><title>UltimateBot Offline</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#070b09;color:#eef6f0;font-family:system-ui,sans-serif;padding:24px;text-align:center}main{max-width:440px;padding:28px 24px;border:1px solid #1d3525;border-radius:20px;background:#0d1811}h1{margin:0 0 10px;font-size:24px;color:#00e676}p{margin:0 0 18px;color:#9eb0a3;font-size:16px;line-height:1.55}button{min-height:50px;padding:0 20px;border:1px solid #00d66f;border-radius:14px;background:#00d66f;color:#041109;font-size:16px;font-weight:700;cursor:pointer}</style></head><body><main><h1>Offline Shell Ready</h1><p>No connection was detected and no cached console snapshot is saved on this device yet. Reconnect once and reload to store the offline workspace.</p><button onclick='location.reload()'>Retry Connection</button></main></body></html>",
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
  <meta name="theme-color" content="#070b09">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="UltimateBot">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="description" content="Mobile-first admin console and setup guide for the Ultimate Bot WhatsApp worker.">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="icon" href="/pwa-192x192.png" sizes="192x192" type="image/png">`;

const sharedStyles = `  <style>
    :root {
      color-scheme: dark;
      --bg: #070b09;
      --surface: #0d1610;
      --surface-raised: #111d15;
      --surface-inset: #08100b;
      --border: #1d3525;
      --border-strong: #2b4c36;
      --text: #eef6f0;
      --text-muted: #9eb0a3;
      --text-dim: #798c7f;
      --accent: #00e676;
      --accent-hover: #35f596;
      --accent-ink: #041209;
      --danger-border: #7a3430;
      --danger-bg: #291312;
      --danger-text: #ffd6d3;
      --font-sans: "Plus Jakarta Sans", "Manrope", "DM Sans", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --font-mono: ui-monospace, "JetBrains Mono", SFMono-Regular, Menlo, Consolas, monospace;
      font-family: var(--font-sans);
      background: var(--bg);
      color: var(--text);
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      min-height: 100vh;
      padding: max(14px, env(safe-area-inset-top)) 16px calc(32px + env(safe-area-inset-bottom));
      background: radial-gradient(ellipse at 50% -20%, rgba(0, 230, 118, .12), transparent 52%), var(--bg);
      font-size: 16px;
      line-height: 1.5;
    }
    body.has-bottom-nav {
      padding-bottom: calc(92px + env(safe-area-inset-bottom));
    }
    main { width: min(100%, 960px); margin: 0 auto; }
    main.narrow { width: min(100%, 520px); }

    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      min-height: 52px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--border);
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      color: var(--text);
      font-size: 17px;
      font-weight: 800;
      letter-spacing: -.02em;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .brand svg { width: 26px; height: 26px; flex: none; }
    .desktop-nav {
      display: none;
      align-items: center;
      gap: 20px;
    }
    .desktop-nav button {
      min-height: 44px;
      padding: 0 4px;
      border: 0;
      border-bottom: 2px solid transparent;
      border-radius: 0;
      background: transparent;
      color: var(--text-muted);
      font-size: 14px;
      font-weight: 650;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .desktop-nav button:hover,
    .desktop-nav button.active {
      color: var(--text);
      border-bottom-color: var(--accent);
      background: transparent;
    }
    .topbar-cta {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .topbar-cta button {
      min-height: 44px;
      padding: 0 14px;
      font-size: 14px;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .sync-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      margin-top: 14px;
      padding: 12px 16px;
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface-inset);
      font-size: 14px;
    }
    .status-row { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .light {
      width: 11px;
      height: 11px;
      flex: none;
      border-radius: 50%;
      background: #839087;
      box-shadow: 0 0 0 5px rgba(131, 144, 135, .12);
    }
    .light.online {
      background: var(--accent);
      box-shadow: 0 0 0 5px rgba(0, 230, 118, .14), 0 0 14px rgba(0, 230, 118, .4);
    }
    .light.offline {
      background: #ff6b63;
      box-shadow: 0 0 0 5px rgba(255, 107, 99, .14);
    }
    .status-title {
      font-size: 14px;
      font-weight: 750;
      letter-spacing: .04em;
      text-transform: uppercase;
    }
    .status-detail {
      margin-top: 2px;
      color: var(--text-muted);
      font-size: 13px;
      line-height: 1.4;
    }
    .autosave-text {
      color: var(--text-muted);
      font-size: 13px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .autosave-text.synced { color: #84f5b8; }
    .autosave-text.queued { color: #ffd980; }

    .offline-banner {
      margin-top: 14px;
      padding: 14px 16px;
      border: 1px solid #755b26;
      border-radius: 14px;
      background: rgba(245, 185, 66, .1);
      color: #ffe6ab;
      font-size: 14px;
      line-height: 1.5;
    }

    .page-head { margin-top: 18px; }
    h1 {
      margin: 0 0 6px;
      font-size: clamp(26px, 6.2vw, 36px);
      line-height: 1.15;
      letter-spacing: -.03em;
      text-wrap: balance;
    }
    h2 {
      margin: 0;
      font-size: 21px;
      line-height: 1.25;
      letter-spacing: -.02em;
    }
    h3 { margin: 0; font-size: 16px; color: var(--text); }
    .intro {
      margin: 0;
      color: var(--text-muted);
      font-size: 15px;
      line-height: 1.55;
      max-width: 66ch;
    }

    .panel {
      margin-top: 18px;
      padding: 20px;
      border: 1px solid var(--border);
      border-radius: 20px;
      background: var(--surface);
    }
    .panel-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .panel-copy {
      margin: 6px 0 0;
      color: var(--text-muted);
      font-size: 14.5px;
      line-height: 1.55;
    }
    .meta-inline {
      color: var(--text-muted);
      font-size: 13px;
      font-weight: 650;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .metrics {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
      margin-top: 18px;
    }
    .metric {
      min-width: 0;
      padding: 16px;
      border: 1px solid var(--border);
      border-radius: 16px;
      background: var(--surface-inset);
    }
    .metric-label {
      display: block;
      color: var(--text-dim);
      font-size: 11.5px;
      font-weight: 700;
      letter-spacing: .08em;
      text-transform: uppercase;
    }
    .metric-value {
      display: block;
      margin-top: 8px;
      overflow-wrap: anywhere;
      color: var(--text);
      font-size: 20px;
      font-weight: 750;
      font-variant-numeric: tabular-nums;
    }
    .metric-sub {
      display: block;
      margin-top: 6px;
      color: var(--text-muted);
      font-size: 13px;
      line-height: 1.45;
    }

    button, input, select { font: inherit; }
    button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-height: 50px;
      padding: 0 18px;
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      background: var(--surface-raised);
      color: var(--text);
      font-size: 15px;
      font-weight: 650;
      cursor: pointer;
      transition: border-color .16s ease, background .16s ease, transform .12s ease;
    }
    button:hover { border-color: var(--accent); background: #162b1d; }
    button:active { transform: scale(.985); }
    button:focus-visible, input:focus-visible, select:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    button:disabled { opacity: .48; cursor: not-allowed; transform: none; }
    .primary {
      min-height: 54px;
      border-color: var(--accent);
      background: var(--accent);
      color: var(--accent-ink);
      font-size: 16px;
      font-weight: 750;
    }
    .primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
    .danger {
      border-color: var(--danger-border);
      background: var(--danger-bg);
      color: var(--danger-text);
    }
    .danger:hover { border-color: #f2685f; background: #3a1917; }
    .small {
      min-height: 44px;
      padding: 0 14px;
      font-size: 14px;
      border-radius: 12px;
    }

    .url-block { margin-top: 18px; }
    .eyebrow {
      color: var(--text-muted);
      font-size: 12px;
      font-weight: 700;
      letter-spacing: .08em;
      text-transform: uppercase;
    }
    .url-box {
      margin-top: 8px;
      padding: 14px;
      overflow-wrap: anywhere;
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      background: #060b08;
      color: #39f18d;
      font: 14px/1.5 var(--font-mono);
    }
    .copy-row { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
    .copy-row button { flex: 1 1 180px; }

    .hint, .muted { color: var(--text-muted); font-size: 14px; line-height: 1.55; }
    .hint { margin: 12px 0 0; }
    .field-doc { margin: 7px 0 0; color: var(--text-muted); font-size: 13px; line-height: 1.5; }
    .callout {
      margin-top: 14px;
      padding: 14px 16px;
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface-inset);
      color: #d6e7db;
      font-size: 14px;
      line-height: 1.55;
    }
    .callout strong { color: #39f18d; }
    code {
      font-family: var(--font-mono);
      font-size: .92em;
      color: #84f5b8;
    }

    .guide-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
      margin-top: 16px;
    }
    .guide-card {
      padding: 16px;
      border: 1px solid var(--border);
      border-radius: 16px;
      background: var(--surface-inset);
    }
    .guide-step {
      color: var(--accent);
      font-size: 11.5px;
      font-weight: 750;
      letter-spacing: .08em;
      text-transform: uppercase;
    }
    .guide-card h3 { margin-top: 8px; font-size: 16px; }
    .guide-card p { margin: 7px 0 0; color: var(--text-muted); font-size: 14px; line-height: 1.55; }

    .cmd-list {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      margin-top: 14px;
    }
    .cmd-item {
      padding: 13px 14px;
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface-inset);
      font-size: 14px;
      line-height: 1.5;
      color: var(--text-muted);
    }
    .cmd-item code { display: inline-block; margin-bottom: 4px; font-weight: 700; color: #39f18d; }

    .doc-details {
      margin-top: 16px;
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface-inset);
      padding: 14px 16px;
    }
    .doc-details summary {
      cursor: pointer;
      color: var(--text);
      font-size: 15px;
      font-weight: 650;
      min-height: 28px;
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .doc-details summary::-webkit-details-marker { display: none; }
    .doc-details[open] summary { margin-bottom: 12px; color: var(--accent); }
    .doc-list { margin: 0; padding-left: 20px; color: var(--text-muted); font-size: 14px; line-height: 1.65; }
    .doc-list li + li { margin-top: 8px; }
    .doc-list strong { color: var(--text); }

    .form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      margin-top: 18px;
    }
    .field { min-width: 0; }
    .field.full { grid-column: 1 / -1; }
    label {
      display: block;
      margin: 0 0 8px;
      color: #cfe0d4;
      font-size: 14px;
      font-weight: 650;
    }
    input, select, textarea {
      width: 100%;
      min-height: 52px;
      padding: 12px 14px;
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      background: #060b08;
      color: var(--text);
      font-size: 16px;
      line-height: 1.45;
      font-family: inherit;
    }
    textarea {
      min-height: 112px;
      resize: vertical;
      font-family: var(--font-mono);
      font-size: 14px;
    }
    input.pin-input {
      min-height: 56px;
      font-family: var(--font-mono);
      font-size: 18px;
      letter-spacing: .1em;
    }
    input::placeholder, textarea::placeholder { color: #677a6c; }
    .input-row { display: flex; gap: 10px; align-items: stretch; }
    .input-row input { flex: 1; min-width: 0; }
    .input-row button { flex: none; min-width: 82px; min-height: 52px; }
    input[type="checkbox"] {
      width: 22px;
      height: 22px;
      min-height: 22px;
      margin: 0;
      accent-color: var(--accent);
      flex: none;
    }
    .checkline {
      display: flex;
      align-items: center;
      gap: 12px;
      min-height: 54px;
      margin: 0;
      padding: 12px 14px;
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      background: #060b08;
      color: var(--text);
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
    }

    .actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 18px; }
    .actions button { flex: 1 1 200px; }

    .confirm-inline {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 12px;
      padding: 14px;
      border: 1px solid var(--danger-border);
      border-radius: 14px;
      background: rgba(242, 104, 95, .08);
    }
    .confirm-inline p {
      margin: 0 0 4px;
      width: 100%;
      color: var(--danger-text);
      font-size: 14px;
      line-height: 1.45;
    }
    .confirm-inline button { flex: 1 1 140px; }

    .notice {
      display: none;
      margin-top: 14px;
      padding: 14px 16px;
      border: 1px solid #2f5c3d;
      border-radius: 14px;
      background: rgba(0, 230, 118, .08);
      color: #c8f7d8;
      font-size: 14.5px;
      line-height: 1.5;
    }
    .notice.error {
      border-color: var(--danger-border);
      background: rgba(242, 104, 95, .1);
      color: var(--danger-text);
    }
    .notice.visible { display: block; }

    .code-box {
      display: none;
      margin-top: 18px;
      padding: 22px 14px;
      border: 1px solid #2b5d3c;
      border-radius: 16px;
      background: #050a07;
      color: #39f18d;
      text-align: center;
      font: 750 30px/1.2 var(--font-mono);
      font-variant-numeric: tabular-nums;
      letter-spacing: .2em;
    }
    .code-box.visible { display: block; }
    .qr-box {
      display: none;
      margin: 18px auto 0;
      width: min(100%, 320px);
      padding: 14px;
      border-radius: 16px;
      background: #ffffff;
    }
    .qr-box.visible { display: block; }
    .qr-box img { display: block; width: 100%; height: auto; }

    .provider-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin-top: 16px;
    }
    .provider-toolbar select { flex: 1 1 240px; }
    .provider-toolbar button { flex: 0 1 auto; }

    .provider-cards {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
      margin-top: 16px;
    }
    .provider-card {
      display: flex;
      flex-direction: column;
      gap: 10px;
      width: 100%;
      min-height: 88px;
      padding: 15px 16px;
      border: 1px solid var(--border);
      border-radius: 16px;
      background: var(--surface-inset);
    }
    .provider-card.active {
      border-color: var(--accent);
      background: rgba(0, 230, 118, .08);
    }
    .provider-card-select {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
      width: 100%;
      min-height: 44px;
      padding: 0;
      border: 0;
      border-radius: 0;
      background: transparent;
      text-align: left;
      font-weight: 500;
    }
    .provider-card-select:hover { background: transparent; border: 0; }
    .provider-card-top {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
      width: 100%;
    }
    .provider-card-title {
      color: var(--text);
      font-size: 16px;
      font-weight: 700;
      overflow-wrap: anywhere;
      font-variant-numeric: tabular-nums;
    }
    .provider-state-text {
      flex: none;
      font-size: 13px;
      font-weight: 700;
      color: #39f18d;
    }
    .provider-state-text.paused { color: #ffb3ad; }
    .provider-state-text.warn { color: #ffd980; }
    .provider-card-meta {
      color: var(--text-muted);
      font-size: 13.5px;
      line-height: 1.45;
      overflow-wrap: anywhere;
      font-variant-numeric: tabular-nums;
    }
    .provider-card-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding-top: 8px;
      border-top: 1px solid rgba(29, 53, 37, .7);
    }
    .provider-card-actions button {
      min-height: 44px;
      padding: 0 13px;
      font-size: 13.5px;
      flex: 1 1 auto;
    }
    .provider-card-result {
      font-size: 13px;
      line-height: 1.45;
      color: var(--text-muted);
      overflow-wrap: anywhere;
      font-variant-numeric: tabular-nums;
    }
    .provider-card-result.ok { color: #84f5b8; }
    .provider-card-result.err { color: var(--danger-text); }
    .provider-mode {
      margin-top: 16px;
      padding: 13px 15px;
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface-inset);
      color: var(--text);
      font-size: 14.5px;
      font-weight: 650;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .provider-key-note {
      margin: 9px 0 0;
      color: var(--text-muted);
      font-size: 13.5px;
      line-height: 1.5;
    }
    .bulk-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      margin-top: 12px;
    }
    .bulk-chip {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 50px;
      margin: 0;
      padding: 10px 12px;
      border: 1px solid var(--border);
      border-radius: 13px;
      background: #060b08;
      color: var(--text);
      font-size: 13.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .bulk-chip span { overflow-wrap: anywhere; line-height: 1.3; }
    .test-output {
      display: none;
      margin-top: 14px;
      padding: 15px 16px;
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      background: #060b08;
      font-size: 14.5px;
      line-height: 1.55;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .test-output.visible { display: block; }
    .test-output.ok { border-color: #2f5c3d; color: #dff8e6; }
    .test-output.err { border-color: var(--danger-border); color: var(--danger-text); }
    .test-meta {
      margin-bottom: 8px;
      color: #84f5b8;
      font-size: 13px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .test-output.err .test-meta { color: #ffb3ad; }
    .sample-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 12px;
    }
    .sample-row button {
      min-height: 44px;
      padding: 0 13px;
      font-size: 13.5px;
      flex: 0 1 auto;
    }

    .btn-spinner {
      width: 16px;
      height: 16px;
      flex: none;
      border: 2px solid currentColor;
      border-right-color: transparent;
      border-radius: 50%;
      display: inline-block;
      animation: ub-spin .65s linear infinite;
    }
    @keyframes ub-spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) {
      .btn-spinner { animation-duration: 1.5s; }
    }

    .logs-summary {
      margin-top: 14px;
      padding: 13px 15px;
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface-inset);
      font-size: 14px;
      line-height: 1.5;
      color: var(--text);
    }
    .logs-summary strong { color: #39f18d; }
    .logs-summary.waiting strong { color: #ffd980; }
    .logs-list {
      display: grid;
      gap: 8px;
      margin-top: 14px;
      max-height: 360px;
      overflow-y: auto;
    }
    .log-row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      padding: 11px 13px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: #060b08;
      font-size: 13.5px;
      line-height: 1.45;
    }
    .log-row.err { border-color: var(--danger-border); background: rgba(242, 104, 95, .07); }
    .log-main { min-width: 0; flex: 1; }
    .log-head {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      font-weight: 650;
      color: var(--text);
      overflow-wrap: anywhere;
    }
    .log-tag {
      font: 750 11px/1.2 var(--font-mono);
      letter-spacing: .06em;
      text-transform: uppercase;
      color: #39f18d;
    }
    .log-row.err .log-tag { color: #ffb3ad; }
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

    .bottom-nav {
      display: none;
    }

    .footer {
      margin: 20px 2px 0;
      color: var(--text-dim);
      font-size: 13px;
      line-height: 1.6;
    }

    .modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 60;
      display: grid;
      place-items: center;
      padding: 16px;
      background: rgba(3, 6, 5, .84);
      backdrop-filter: blur(6px);
    }
    .modal-card {
      width: min(100%, 540px);
      max-height: 88vh;
      overflow-y: auto;
      padding: 22px;
      border: 1px solid var(--border-strong);
      border-radius: 22px;
      background: var(--surface);
      box-shadow: 0 28px 90px rgba(0, 0, 0, .55);
    }
    .modal-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .install-steps { display: grid; gap: 12px; margin-top: 16px; }
    .install-step {
      padding: 14px 16px;
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface-inset);
    }
    .install-step h3 { font-size: 15px; color: #39f18d; }
    .install-step p { margin: 6px 0 0; color: var(--text-muted); font-size: 14px; line-height: 1.55; }
    .hidden { display: none !important; }

    @media (min-width: 720px) {
      .desktop-nav { display: flex; }
      body { padding: 24px 24px 48px; }
      body.has-bottom-nav { padding-bottom: 48px; }
      .panel { padding: 24px; }
      .desktop-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 18px;
        align-items: start;
      }
      .desktop-grid .panel { margin-top: 18px; height: calc(100% - 18px); }
    }

    @media (max-width: 719px) {
      .guide-grid { grid-template-columns: 1fr; }
      .cmd-list { grid-template-columns: 1fr; }
      .form-grid { grid-template-columns: 1fr; gap: 15px; }
      .field.full { grid-column: auto; }
      .provider-cards, .bulk-grid { grid-template-columns: 1fr; }
      .provider-toolbar { flex-direction: column; align-items: stretch; }
      .provider-toolbar button { width: 100%; }
      .metrics { grid-template-columns: 1fr; }
      .copy-row { flex-direction: column; }
      .copy-row button, .actions button { width: 100%; flex-basis: auto; }
      .panel { padding: 18px 16px; border-radius: 18px; }
      [data-tab-section] { display: none; }
      [data-tab-section].mobile-active { display: block; }
      .bottom-nav {
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        z-index: 45;
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        align-items: stretch;
        height: calc(64px + env(safe-area-inset-bottom));
        padding: 4px 6px env(safe-area-inset-bottom);
        background: rgba(8, 13, 10, .94);
        backdrop-filter: blur(14px);
        border-top: 1px solid var(--border);
      }
      .bottom-tab {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 4px;
        min-height: 52px;
        padding: 4px 2px;
        border: 0;
        border-radius: 12px;
        background: transparent;
        color: var(--text-muted);
        font-size: 11px;
        font-weight: 650;
        white-space: nowrap;
      }
      .bottom-tab:hover { background: transparent; color: var(--text); }
      .bottom-tab svg { width: 22px; height: 22px; flex: none; }
      .bottom-tab.active {
        color: var(--accent);
        background: rgba(0, 230, 118, .08);
      }
    }
  </style>`;

const brandLogoSvg = `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
  <rect width="64" height="64" rx="16" fill="#0e1e14"/>
  <path d="M32 12c-11.6 0-21 8.3-21 18.5 0 4.1 1.5 7.8 4.2 10.9L12.6 53l12.3-3.6c2.2.7 4.6 1 7.1 1 11.6 0 21-8.3 21-18.5S43.6 12 32 12Z" fill="#00e676"/>
  <circle cx="24.5" cy="30.5" r="2.2" fill="#070b09"/>
  <circle cx="32" cy="30.5" r="2.2" fill="#070b09"/>
  <circle cx="39.5" cy="30.5" r="2.2" fill="#070b09"/>
</svg>`;

const installModalMarkup = `  <div id="install-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="install-modal-title">
    <div class="modal-card">
      <div class="modal-head">
        <h2 id="install-modal-title">Install App &amp; WebView Guide</h2>
        <button id="close-install-modal" class="small" type="button">Close</button>
      </div>
      <p class="panel-copy">Install this console as a standalone mobile app with offline workspace caching, or wrap the HTTPS URL inside a native mobile WebView.</p>
      <div class="install-steps">
        <div class="install-step">
          <h3>Android (Chrome / Edge / Samsung Internet)</h3>
          <p>Tap <strong>Install App</strong> inside the Overview tab or open the browser menu (<strong>⋮</strong>) and pick <strong>Install app</strong> / <strong>Add to Home screen</strong>.</p>
        </div>
        <div class="install-step">
          <h3>iPhone &amp; iPad (Safari)</h3>
          <p>Open this HTTPS URL in Safari, tap the <strong>Share</strong> icon, and choose <strong>Add to Home Screen</strong> → <strong>Add</strong>.</p>
        </div>
        <div class="install-step">
          <h3>Offline &amp; Autosave Behavior</h3>
          <p>Your worker roster, WhatsApp status snapshot, and form drafts stay cached locally and auto-save every 2 seconds. Non-secret edits queue offline and sync back to Neon automatically once signal returns.</p>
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
        installHint.textContent = "App install is ready. Tap Install App to add UltimateBot to your home screen.";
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
            : "Install cancelled. Tap Install & WebView Guide anytime for manual steps.";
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
          const cache = await caches.open("ultimate-bot-shell-v3");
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
        btn.replaceChildren(spinner, document.createTextNode(loadingLabel || "Please wait…"));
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
      const headers = { "Accept": "application/json" };
      const request = { method, credentials: "same-origin", cache: "no-store", headers };
      if (method !== "GET") {
        headers["Content-Type"] = "application/json";
        headers["X-Admin-Request"] = "1";
        request.body = JSON.stringify(settings.body || {});
      }
      let response;
      try {
        response = await fetch(path, request);
      } catch {
        const offlineErr = new Error("Offline mode — unable to reach the worker right now.");
        offlineErr.offline = true;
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
  <title>Sign In · Ultimate Bot WhatsApp Worker</title>
${sharedStyles}
</head>
<body>
  <main class="narrow">
    <header class="topbar">
      <div class="brand">${brandLogoSvg}<span>Ultimate Bot</span></div>
      <div class="topbar-cta">
        <button id="open-guide" class="small" type="button">Install Guide</button>
      </div>
    </header>

    <div class="sync-strip" aria-label="Worker connectivity">
      <div class="status-row">
        <span id="light" class="light" aria-hidden="true"></span>
        <div>
          <div id="status" class="status-title" role="status" aria-live="polite">CHECKING WORKER</div>
          <div id="detail" class="status-detail">Verifying worker and shared Neon database</div>
        </div>
      </div>
      <button id="refresh" class="small" type="button">Check</button>
    </div>

    <div id="offline-banner" class="offline-banner hidden" role="status" aria-live="polite">
      You are offline. Signing in requires a live connection to verify your Admin PIN on the server. Once online, tap Check or submit your PIN.
    </div>

    <div class="page-head">
      <h1>Admin Sign In</h1>
      <p class="intro">Enter the Worker Admin PIN to unlock device pairing, WhatsApp status, and your AI worker pool.</p>
    </div>

    <section class="panel" aria-label="Admin authentication">
      <h2>Worker Administrator Login</h2>
      <p class="panel-copy">Whoever unlocks this login page with the Worker Admin PIN manages WhatsApp devices and AI providers across the shared Neon database.</p>
      <div class="callout">
        <strong>Dedicated Auth Route:</strong> Your PIN is verified strictly server-side with rate limiting and is never saved in browser storage. Signing in opens the console at <code>/</code>.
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
            <p class="field-doc">Matches <code>WORKER_ADMIN_PIN</code> in your server environment secrets.</p>
          </div>
        </div>
        <div class="actions"><button id="login-button" class="primary" type="submit">Sign In &amp; Open Console</button></div>
      </form>
      <form id="setup-form" class="hidden">
        <div class="form-grid">
          <div class="field full">
            <label for="setup-pin">Create First-Run Admin PIN</label>
            <div class="input-row">
              <input id="setup-pin" class="pin-input" name="setupPin" type="password" inputmode="text" minlength="8" maxlength="256" autocomplete="new-password" placeholder="Choose Admin PIN (8+ chars)" required>
              <button id="toggle-setup-pin" type="button" aria-pressed="false">Show</button>
            </div>
            <p class="field-doc">No <code>WORKER_ADMIN_PIN</code> env secret is configured yet. Create an initial PIN here, or set <code>WORKER_ADMIN_PIN</code> in Environment Secrets.</p>
          </div>
        </div>
        <div class="actions"><button id="setup-button" class="primary" type="submit">Set PIN &amp; Open Console</button></div>
      </form>
      <div id="login-notice" class="notice" role="status" aria-live="polite"></div>
    </section>

    <section class="panel" aria-label="Install app">
      <div class="panel-head">
        <div>
          <h2>Install on Phone or WebView</h2>
          <p class="panel-copy">Install UltimateBot as a standalone mobile app with offline shell support.</p>
        </div>
      </div>
      <p id="install-hint" class="hint hidden" role="status" aria-live="polite"></p>
      <div class="actions">
        <button id="install-app" type="button">Install App</button>
      </div>
    </section>

    <p class="footer">Separated authentication route (<code>/login</code>). Verified sessions set an <code>HttpOnly</code> cookie compatible with browsers, PWAs, and Android/iOS WebViews.</p>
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
        $("light").className = "light offline";
        $("status").textContent = "OFFLINE";
        $("detail").textContent = "No network connection — reconnect to verify PIN";
        return;
      }
      try {
        const response = await fetch("/health", { cache: "no-store", headers: { "X-Admin-Console": "1" } });
        const data = await response.json();
        if (!response.ok || data.ok !== true) throw new Error("offline");
        $("light").className = "light online";
        $("status").textContent = "WORKER ONLINE";
        $("detail").textContent = "Neon DB connected · " + (Number.isFinite(data.activeSessions) ? data.activeSessions : 0) + " active WhatsApp socket(s)";
      } catch {
        $("light").className = "light offline";
        $("status").textContent = "WORKER OFFLINE";
        $("detail").textContent = "Worker health check or shared Neon DB check unavailable";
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
      setButtonLoading("login-button", true, "Signing in… Please wait");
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
      setButtonLoading("setup-button", true, "Saving PIN… Please wait");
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
          notice("login-notice", "WORKER_ADMIN_PIN is not set in Environment Secrets yet. Create a first-run admin PIN below.", false);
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
  <title>Ultimate Bot WhatsApp Admin</title>
${sharedStyles}
</head>
<body class="has-bottom-nav">
  <main>
    <header class="topbar">
      <div class="brand">${brandLogoSvg}<span>Ultimate Bot</span></div>
      <nav class="desktop-nav" aria-label="Dashboard sections">
        <button type="button" data-nav-tab="overview" class="active">Overview</button>
        <button type="button" data-nav-tab="whatsapp">WhatsApp</button>
        <button type="button" data-nav-tab="workers">AI Workers</button>
        <button type="button" data-nav-tab="guide">Guide</button>
      </nav>
      <div class="topbar-cta">
        <button id="logout" class="small" type="button">Sign Out</button>
      </div>
    </header>

    <div class="sync-strip" aria-label="Live worker and autosave status">
      <div class="status-row">
        <span id="light" class="light" aria-hidden="true"></span>
        <div>
          <div id="status" class="status-title" role="status" aria-live="polite">CHECKING</div>
          <div id="detail" class="status-detail">Loading local snapshot and checking Neon DB…</div>
        </div>
      </div>
      <span id="autosave-status" class="autosave-text" aria-live="polite">Autosave active (2s)</span>
    </div>

    <div id="offline-banner" class="offline-banner hidden" role="status" aria-live="polite">
      Offline mode — showing your saved snapshot. Edits keep auto-saving every 2 seconds and will sync to Neon automatically when your connection returns.
    </div>

    <div class="page-head">
      <h1>WhatsApp Worker</h1>
      <p class="intro">Mobile-first control center for WhatsApp Multi-Device linking and your AI worker pool, backed by one shared Neon PostgreSQL database.</p>
    </div>

    <section id="sec-overview" data-tab-section="overview">
      <div class="panel" aria-label="Worker health and endpoints">
        <div class="panel-head">
          <div>
            <h2>Worker &amp; Neon Status</h2>
            <p class="panel-copy">Live health check against your shared Neon PostgreSQL database.</p>
          </div>
          <button id="refresh" class="small" type="button">Refresh</button>
        </div>

        <div class="metrics">
          <div class="metric">
            <span class="metric-label">Shared Neon DB</span>
            <strong id="health" class="metric-value">Checking</strong>
            <span class="metric-sub">PostgreSQL <code>SELECT 1</code> on <code>NEON_DATABASE_URL</code></span>
          </div>
          <div class="metric">
            <span class="metric-label">WhatsApp Sockets</span>
            <strong id="sessions" class="metric-value">—</strong>
            <span class="metric-sub">Active Baileys sessions running in memory</span>
          </div>
        </div>

        <div class="url-block">
          <div id="url-label" class="eyebrow">Worker URL</div>
          <div id="url" class="url-box">Loading address…</div>
          <p id="url-hint" class="hint">Set this HTTPS URL as <code>WHATSAPP_WORKER_URL</code> in your main Vercel app alongside matching <code>NEON_DATABASE_URL</code> and <code>APP_SECRET</code>.</p>
          <p id="install-hint" class="hint hidden" role="status" aria-live="polite"></p>
          <div class="copy-row">
            <button id="copy" class="primary" type="button">Copy Worker URL</button>
            <button id="install-app" type="button">Install App</button>
            <button id="open-guide" type="button">WebView Guide</button>
          </div>
        </div>
      </div>

      <div class="panel" aria-label="Vercel fetch and worker activity logs">
        <div class="panel-head">
          <div>
            <h2>Vercel Fetch &amp; 10m Keep-Alive Logs</h2>
            <p class="panel-copy">Every connected user bot on an active plan is pinged automatically every 10 minutes (with 6h Signal pre-key sync and auto-reconnect) so bots stay online 24/7 for 30+ days even when Android WhatsApp is offline, or on demand from Vercel via <code>POST /internal/whatsapp/ping</code> or <code>GET /health?keepalive=1</code>.</p>
          </div>
          <div class="topbar-cta">
            <button id="ping-all-bots-btn" class="small primary" type="button">Ping All Bots</button>
            <button id="refresh-logs-btn" class="small" type="button">Refresh Logs</button>
            <button id="clear-logs-btn" class="small" type="button">Clear</button>
          </div>
        </div>
        <div id="keepalive-status-banner" class="logs-summary" style="margin-bottom:8px">
          <strong>30-Day Always-On Keep-Alive Active:</strong> Waiting for first 10m sweep (all connected active-plan bots stay online even when Android is offline).
        </div>
        <div id="vercel-fetch-banner" class="logs-summary waiting">
          <strong>Waiting for Vercel fetch:</strong> Link your Worker URL above in Vercel (<code>WHATSAPP_WORKER_URL</code> or Engine Settings) to see live requests arrive here.
        </div>
        <div id="logs-list" class="logs-list" aria-live="polite"></div>
      </div>
    </section>

    <section id="sec-whatsapp" data-tab-section="whatsapp">
      <div class="panel" aria-label="WhatsApp device">
        <div class="panel-head">
          <div>
            <h2>WhatsApp Device</h2>
            <p class="panel-copy">Link, reconnect, or wipe the WhatsApp session bound to an active admin user in Neon.</p>
          </div>
          <span id="wa-state" class="meta-inline">Not checked</span>
        </div>

        <form id="connect-form">
          <div class="form-grid">
            <div class="field">
              <label for="wa-phone">Admin WhatsApp Number</label>
              <input id="wa-phone" name="phoneNumber" type="tel" inputmode="tel" autocomplete="tel" value="0746100508" required>
              <p class="field-doc">Must match an active <code>role='admin'</code> user in Neon <code>users</code>. Kenyan numbers starting with <code>0</code> normalize to <code>254...</code> automatically.</p>
            </div>
            <div class="field">
              <label for="wa-method">Link Method</label>
              <select id="wa-method" name="method">
                <option value="pairing_code">Pairing code (best on phone)</option>
                <option value="qr">QR code (scan from second screen)</option>
              </select>
              <p class="field-doc"><strong>Pairing code</strong> creates an 8-character code for WhatsApp → Linked devices. <strong>QR</strong> renders an image to scan.</p>
            </div>
          </div>

          <div class="actions">
            <button id="connect-button" class="primary" type="submit">Start New Pairing</button>
            <button id="reconnect-button" type="button" class="hidden">Reconnect Saved Session</button>
            <button id="disconnect-button" type="button" class="danger hidden">Disconnect &amp; Clear Session</button>
          </div>
        </form>

        <div id="disconnect-confirm" class="confirm-inline hidden" role="alert">
          <p>Disconnect WhatsApp and wipe saved session keys from Neon? You will need to pair again.</p>
          <button id="confirm-disconnect-btn" class="danger" type="button">Confirm Disconnect</button>
          <button id="cancel-disconnect-btn" type="button">Cancel</button>
        </div>

        <div id="pairing-code" class="code-box" aria-live="polite"></div>
        <div id="qr-box" class="qr-box"><img id="qr-image" referrerpolicy="no-referrer" alt="WhatsApp device linking QR code"></div>
        <p id="pairing-hint" class="hint">Open WhatsApp on your phone → Linked devices → Link a device, then enter the code or scan the QR.</p>

        <details class="doc-details">
          <summary><span>Button &amp; Session Lifecycle Guide</span><span>Expand ▾</span></summary>
          <ul class="doc-list">
            <li><strong>Start New Pairing:</strong> Generates fresh Baileys keys and requests a pairing code or QR. Disabled when a saved session exists so active sessions aren't overwritten.</li>
            <li><strong>Reconnect Saved Session:</strong> Resumes existing encrypted credentials stored in Neon <code>bot_connections</code> &amp; <code>whatsapp_auth_keys</code> without re-scanning.</li>
            <li><strong>Disconnect &amp; Clear Session:</strong> Logs out from WhatsApp Linked Devices and deletes saved keys in Neon so you can link a new device.</li>
          </ul>
        </details>
        <div id="wa-notice" class="notice" role="status" aria-live="polite"></div>
      </div>
    </section>

    <section id="sec-workers" data-tab-section="workers">
      <div class="panel" aria-label="AI provider settings">
        <div class="panel-head">
          <div>
            <h2>AI Workers &amp; Provider Pool</h2>
            <p class="panel-copy">Add multiple AI workers (even multiple keys for the same provider like <code>OpenRouter 1</code> and <code>OpenRouter 2</code>). Create names/models first and paste API keys anytime—keys stay visible in your admin console.</p>
          </div>
          <span id="provider-count" class="meta-inline">0 workers</span>
        </div>

        <div id="provider-cards" class="provider-cards" aria-label="Configured AI workers"></div>

        <div class="provider-toolbar">
          <select id="provider-select" aria-label="Saved AI workers"></select>
          <button id="new-provider" type="button">+ Add AI Worker</button>
          <button id="clone-provider" class="hidden" type="button">+ Add Another Key</button>
        </div>

        <div id="provider-mode" class="provider-mode">
          <span id="provider-mode-text">Creating New AI Worker</span>
          <span id="provider-sync-badge" class="meta-inline">Draft ready</span>
        </div>
        <p id="provider-key-note" class="provider-key-note"></p>

        <form id="provider-form">
          <div class="form-grid">
            <div class="field">
              <label for="provider-name">AI Worker Name</label>
              <input id="provider-name" name="name" maxlength="60" placeholder="e.g. OpenRouter 1 or OpenRouter 2" required>
              <p class="field-doc">Unique label (2–60 chars). Name additional keys distinctly (e.g. <code>OpenRouter 2</code>).</p>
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
              <p class="field-doc">Auto-fills standard HTTPS Base URL and model when creating a new worker.</p>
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
              <p class="field-doc">Pick an OpenRouter preset above or type any exact model ID without spaces.</p>
            </div>
            <div class="field">
              <label for="provider-key">API Key (optional at start — stays visible)</label>
              <div class="input-row">
                <input id="provider-key" name="apiKey" type="text" maxlength="400" autocomplete="off" spellcheck="false" placeholder="Paste key now or leave blank for later">
                <button id="toggle-provider-key" type="button" aria-pressed="true">Hide</button>
              </div>
              <p id="provider-key-help" class="provider-key-note">Visible while editing and stays shown after saving. Leave blank to add just the name/model now and paste the key later.</p>
            </div>
            <div class="field">
              <label for="provider-priority">Failover Priority (1 = highest)</label>
              <input id="provider-priority" name="priority" type="number" inputmode="numeric" min="1" max="100" step="1" value="1" required>
              <p class="field-doc">Whole number 1–100. Enabled workers run in ascending order (1 first, 2 fallback).</p>
            </div>
            <div class="field">
              <label for="provider-enabled">Availability</label>
              <label class="checkline"><input id="provider-enabled" type="checkbox" checked> Enable this AI worker for replies</label>
              <p class="field-doc">Uncheck to pause without deleting saved credentials.</p>
            </div>
          </div>
          <div class="actions">
            <button id="save-provider" class="primary" type="submit">Add AI Worker</button>
            <button id="test-provider-btn" type="button">Test This AI</button>
            <button id="clear-provider-key-btn" type="button" class="hidden">Clear Key</button>
            <button id="delete-provider-btn" type="button" class="danger hidden">Delete AI Worker</button>
          </div>
        </form>

        <div id="delete-provider-confirm" class="confirm-inline hidden" role="alert">
          <p id="delete-provider-confirm-text">Delete this AI worker from the shared Neon database? Any linked usage history will be unlinked cleanly.</p>
          <button id="confirm-delete-provider-btn" class="danger" type="button">Confirm Delete</button>
          <button id="cancel-delete-provider-btn" type="button">Cancel</button>
        </div>

        <div id="provider-notice" class="notice" role="status" aria-live="polite"></div>
        <div id="provider-test-output" class="test-output" aria-live="polite">
          <div id="provider-test-meta" class="test-meta"></div>
          <div id="provider-test-reply"></div>
        </div>

        <details id="bulk-details" class="doc-details">
          <summary><span>Add 10 OpenRouter Models at Once (Batch Builder)</span><span>Expand ▾</span></summary>
          <p class="panel-copy">Check up to 10 OpenRouter models (or paste your own model IDs below). Leave the shared API key blank to create names/models first and paste keys later, or paste 1 OpenRouter key once to configure all of them together.</p>
          <div class="sample-row">
            <button id="bulk-select-all" type="button">Select All 10</button>
            <button id="bulk-clear-all" type="button">Clear Selection</button>
          </div>
          <div id="bulk-presets" class="bulk-grid" aria-label="10 OpenRouter starter models"></div>
          <div class="form-grid">
            <div class="field full">
              <label for="bulk-custom-models">Extra Model IDs (optional, one per line)</label>
              <textarea id="bulk-custom-models" placeholder="Optional custom lines:&#10;anthropic/claude-3.7-sonnet&#10;Fast Llama | meta-llama/llama-3.3-70b-instruct"></textarea>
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
            <button id="bulk-add-button" class="primary" type="button">Add Selected Models to Pool</button>
          </div>
          <div id="bulk-notice" class="notice" role="status" aria-live="polite"></div>
        </details>
      </div>

      <div class="panel" aria-label="Live bot tester">
        <div class="panel-head">
          <div>
            <h2>Test Bot End-to-End</h2>
            <p class="panel-copy">Send a dry-run test message directly through your active persona, commands (<code>!help</code>, <code>!search</code>, <code>!persona</code>), and AI worker failover pool—no second WhatsApp phone needed.</p>
          </div>
        </div>
        <div class="sample-row">
          <button type="button" class="bot-sample" data-sample="Hello! Who are you and which AI model is replying?">Hello!</button>
          <button type="button" class="bot-sample" data-sample="!help">!help</button>
          <button type="button" class="bot-sample" data-sample="!persona">!persona</button>
          <button type="button" class="bot-sample" data-sample="!search latest tech news">!search news</button>
        </div>
        <form id="bot-test-form">
          <div class="form-grid">
            <div class="field full">
              <label for="bot-test-message">Test Message</label>
              <input id="bot-test-message" maxlength="2000" placeholder="Type a WhatsApp test message or !command…" value="Hello! Confirm which AI worker is replying." required>
            </div>
          </div>
          <div class="actions">
            <button id="bot-test-run" class="primary" type="submit">Test Bot Now</button>
          </div>
        </form>
        <div id="bot-test-notice" class="notice" role="status" aria-live="polite"></div>
        <div id="bot-test-output" class="test-output" aria-live="polite">
          <div id="bot-test-meta" class="test-meta"></div>
          <div id="bot-test-reply"></div>
        </div>
      </div>
    </section>

    <section id="sec-guide" data-tab-section="guide">
      <div class="panel" aria-label="How the dashboard works">
        <div class="panel-head">
          <div>
            <h2>Setup Guide &amp; WhatsApp Commands</h2>
            <p class="panel-copy">All settings write to your single shared Neon PostgreSQL database used by the main app.</p>
          </div>
        </div>
        <div class="guide-grid">
          <div class="guide-card">
            <div class="guide-step">Step 1 · Neon DB</div>
            <h3>Single Shared Database</h3>
            <p>Admin users (<code>users</code>), WhatsApp sessions (<code>bot_connections</code> &amp; <code>whatsapp_auth_keys</code>), and encrypted AI keys (<code>ai_providers</code>) live in one Neon DB.</p>
          </div>
          <div class="guide-card">
            <div class="guide-step">Step 2 · Link Phone</div>
            <h3>Pair Admin Number</h3>
            <p>Enter your registered admin phone in the WhatsApp tab, pick Pairing Code or QR, and confirm under WhatsApp → Linked Devices.</p>
          </div>
          <div class="guide-card">
            <div class="guide-step">Step 3 · Autosave &amp; Sync</div>
            <h3>Zero-Loss Offline Mode</h3>
            <p>Non-secret drafts auto-save every 2 seconds locally. Existing worker updates made offline queue cleanly and sync back automatically once connected.</p>
          </div>
        </div>
        <details class="doc-details" open>
          <summary><span>WhatsApp Bot Commands</span><span>Toggle ▾</span></summary>
          <div class="cmd-list">
            <div class="cmd-item"><code>!help</code><br>Lists active worker commands and usage right inside WhatsApp.</div>
            <div class="cmd-item"><code>!search &lt;query&gt;</code><br>Runs a live web search and summarizes results back into chat.</div>
            <div class="cmd-item"><code>!dl &lt;url&gt;</code><br>Extracts direct downloadable media or document links from URLs.</div>
            <div class="cmd-item"><code>!persona</code><br>Displays the active personality, tone, and language from the main app.</div>
          </div>
          <p class="field-doc">Normal messages route through your enabled AI workers in priority order using each user's <code>bot_personalities</code> and <code>bot_knowledge_docs</code>.</p>
        </details>
      </div>
    </section>

    <p class="footer">Admin session active. Plaintext API keys and WhatsApp auth keys stay encrypted in Neon and are never written to browser storage.</p>
  </main>

  <nav class="bottom-nav" aria-label="Mobile sections">
    <button type="button" class="bottom-tab active" data-nav-tab="overview">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/></svg>
      <span>Overview</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="whatsapp">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.5 8.5 0 0 1-12.5 7.5L3 21l2-5.2A8.5 8.5 0 1 1 21 11.5Z"/></svg>
      <span>WhatsApp</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="workers">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v4"/><path d="M12 18v4"/><path d="M4.93 4.93l2.83 2.83"/><path d="M16.24 16.24l2.83 2.83"/><path d="M2 12h4"/><path d="M18 12h4"/><circle cx="12" cy="12" r="4"/></svg>
      <span>Workers</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="guide">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.7 2.2c-.8.4-1.2 1-1.2 1.8"/><circle cx="12" cy="16.5" r=".6" fill="currentColor"/></svg>
      <span>Guide</span>
    </button>
  </nav>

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

    let providers = [];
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
    const providerTestResults = new Map();
    const inMemoryPendingKeys = new Map();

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
        const text = pendingCount + " queued for sync";
        el.textContent = text;
        el.className = "autosave-text queued";
        if (badge) badge.textContent = text;
        return;
      }
      if (customLabel) {
        el.textContent = customLabel;
        el.className = "autosave-text" + (mode ? " " + mode : "");
        if (badge) badge.textContent = customLabel;
        return;
      }
      const fallbackText = providerDraftDirty ? "Draft edited · autosaving" : "Autosave ready (2s)";
      el.textContent = fallbackText;
      el.className = "autosave-text";
      if (badge) badge.textContent = providerDraftDirty ? "Unsaved changes" : "In sync";
    }

    function setActiveTab(tabName, scrollToSection) {
      const valid = new Set(["overview", "whatsapp", "workers", "guide"]);
      activeTab = valid.has(tabName) ? tabName : "overview";
      document.querySelectorAll("[data-tab-section]").forEach((sec) => {
        sec.classList.toggle("mobile-active", sec.getAttribute("data-tab-section") === activeTab);
      });
      document.querySelectorAll("[data-nav-tab]").forEach((btn) => {
        btn.classList.toggle("active", btn.getAttribute("data-nav-tab") === activeTab);
      });
      if (scrollToSection) {
        if (window.innerWidth < 720) {
          window.scrollTo({ top: 0, behavior: "smooth" });
        } else {
          const target = $("sec-" + activeTab);
          if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }
      persistDraftToLocal(false);
    }

    document.querySelectorAll("[data-nav-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setActiveTab(btn.getAttribute("data-nav-tab"), true);
      });
    });

    $("url").textContent = workerUrl;
    $("url-label").textContent = isPreview ? "Preview / Active Worker URL" : "Public HTTPS Worker URL";
    if (isPreview) {
      $("url-hint").textContent = "Preview or local URL detected. Copy your published HTTPS URL into Vercel WHATSAPP_WORKER_URL for production traffic.";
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
        // Never persist plaintext API keys in localStorage; keys load back in memory when online.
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
      return "No key yet (tap to paste)";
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
      if (buttonEl) {
        setButtonLoading(buttonEl, true, "Testing…");
      }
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
        if (targetId) {
          providerTestResults.set(targetId, data);
        }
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
        empty.className = "callout";
        empty.textContent = "No saved AI workers yet. Fill in the form below or expand 'Add 10 OpenRouter Models at Once' to get started.";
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
        if (!provider.enabled) {
          stateText.className = "provider-state-text paused";
          stateText.textContent = "Paused";
        } else if (!provider.hasApiKey) {
          stateText.className = "provider-state-text warn";
          stateText.textContent = "Needs key";
        } else if (provider.lastStatus === "healthy") {
          stateText.className = "provider-state-text";
          stateText.textContent = "Tested OK";
        } else if (provider.lastStatus === "error") {
          stateText.className = "provider-state-text paused";
          stateText.textContent = "Test error";
        } else {
          stateText.className = "provider-state-text";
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
        testBtn.textContent = "Test AI";
        testBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          resultEl.classList.remove("hidden");
          runSingleProviderTest(provider, resultEl, testBtn);
        });

        const editBtn = document.createElement("button");
        editBtn.type = "button";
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
        delBtn.className = "danger";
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

        actionsRow.append(testBtn, editBtn, delBtn);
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
        ? (provider.hasApiKey ? "Saved key is shown directly above while signed in and stays visible after saving." : "No key saved yet. Paste an API key whenever ready — 2s autosave will sync it.")
        : "Optional when creating: start with names/models first, then paste keys later.";
      $("provider-key-note").textContent = provider
        ? (provider.hasApiKey ? "Status: Key configured and active on this admin session. Edits auto-save every 2s." : "Status: Waiting for API key (skipped safely in WhatsApp replies until key is added).")
        : "Creating a new AI worker entry. Name/model drafts auto-save locally every 2s.";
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
        // Keep the saved key visible on the dashboard instead of disappearing!
        if (clearDirty !== false) {
          $("provider-key").value = provider.apiKey || "";
        }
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

      if (keyStr) {
        inMemoryPendingKeys.set(queueId, keyStr);
      }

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

      if (existingIndex >= 0) {
        queue[existingIndex] = item;
      } else {
        queue.push(item);
      }
      setPendingQueue(queue);

      // Update local snapshot list optimistically (in-memory retains apiKey; saveSnapshot strips it before localStorage)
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
          if (item.id && !String(item.id).startsWith("pending_")) {
            payload.id = item.id;
          }
          await api("/admin/api/providers/save", { method: "POST", body: payload });
          inMemoryPendingKeys.delete(item.queueId);
          syncedAny = true;
        } catch (err) {
          if (err && err.offline) {
            remaining.push(item);
          } else {
            // Validation/conflict failure from queued edit: surface calmly without silent drop
            notice("provider-notice", "Queued edit for " + item.name + " needs review: " + (err.message || "Validation error"), true);
          }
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
        notice("provider-notice", "Restored offline worker '" + needsKeyRecovery.name + "'. For security, API keys aren't stored locally across reloads — paste your key and tap Add AI Worker.", false);
      }

      if (syncedAny) {
        updateAutosaveIndicator("Synced · " + formatClock(), "synced");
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
        if (getPendingQueue().length > 0) {
          await flushOfflineQueue();
        } else {
          await tryQuietBackgroundSync();
        }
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
      const snapshot = readJsonStorage(SNAPSHOT_KEY, null);
      const draft = readJsonStorage(DRAFT_KEY, null);

      if (snapshot && snapshot.health) {
        $("sessions").textContent = String(Number.isFinite(snapshot.health.activeSessions) ? snapshot.health.activeSessions : 0);
        if (navigator.onLine === false) {
          $("light").className = "light offline";
          $("status").textContent = "OFFLINE SNAPSHOT";
          $("detail").textContent = "Last checked at " + formatClock(snapshot.health.checkedAt);
          $("health").textContent = "Cached (offline)";
        }
      }

      if (snapshot && Array.isArray(snapshot.providers)) {
        providers = snapshot.providers;
        renderProviderSelect(providers[0] ? providers[0].id : null);
        renderProviderCards(providers[0] ? providers[0].id : null);
      }

      if (snapshot && snapshot.connection) {
        applyWhatsAppSnapshot(snapshot.connection, true);
      }

      if (draft) {
        if (draft.activeTab) setActiveTab(draft.activeTab, false);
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
            if (providerDraftDirty) {
              updateAutosaveIndicator("Restored draft · " + formatClock(pd.updatedAt), "");
            }
          } else if (pd.editingProviderId) {
            const matched = providers.find((p) => p.id === pd.editingProviderId);
            if (matched) {
              $("provider-select").value = matched.id;
              setProviderForm(matched, null, true);
            }
          }
        }
      } else if (providers.length) {
        setProviderForm(providers[0], null, true);
      } else {
        setProviderForm(null, null, true);
      }

      // Check if an offline new-worker queue entry lacks its in-memory key after reload
      if (navigator.onLine === false) {
        const pendingNew = getPendingQueue().find((item) => !item.id && !inMemoryPendingKeys.has(item.queueId));
        if (pendingNew) {
          updateAutosaveIndicator("Saved offline · key needed", "queued");
        }
      }
    }

    async function refreshHealth() {
      if (navigator.onLine === false) {
        $("light").className = "light offline";
        $("status").textContent = "OFFLINE";
        $("detail").textContent = "Offline mode — using saved local data and 2s autosave";
        $("health").textContent = "Offline (cached)";
        return;
      }
      try {
        const response = await fetch("/health", { cache: "no-store", headers: { "X-Admin-Console": "1" } });
        const data = await response.json();
        if (!response.ok || data.ok !== true) throw new Error("offline");
        $("light").className = "light online";
        $("status").textContent = "ONLINE";
        $("detail").textContent = "Worker active 24/7 and connected to shared Neon PostgreSQL";
        $("health").textContent = "Healthy (Neon connected)";
        const activeCount = Number.isFinite(data.activeSessions) ? data.activeSessions : 0;
        const connectedCount = Number.isFinite(data.connectedSessions) ? data.connectedSessions : activeCount;
        $("sessions").textContent = connectedCount + " open / " + activeCount + " sockets";
        saveSnapshot({ health: { ok: true, activeSessions: activeCount, connectedSessions: connectedCount, checkedAt: Date.now() } });
      } catch {
        $("light").className = "light offline";
        $("status").textContent = "OFFLINE";
        $("detail").textContent = "Unable to reach worker — local snapshot preserved";
        $("health").textContent = "Unavailable";
      }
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
          const agoSec = Math.max(0, Math.round((Date.now() - Date.parse(sweep.checkedAt)) / 1000));
          const agoLabel = agoSec < 60 ? (agoSec + "s ago") : (Math.floor(agoSec / 60) + "m ago");
          strong.textContent = "10m Keep-Alive Active: ";
          keepAliveBanner.append(
            strong,
            document.createTextNode(
              "Last sweep " + agoLabel + " (" + sweep.source + ") — " +
              sweep.alive + " alive, " + sweep.recovered + " recovered / " +
              sweep.totalDesired + " active bot(s) in " + sweep.durationMs + "ms."
            )
          );
        } else {
          strong.textContent = "10m Auto Keep-Alive Active: ";
          keepAliveBanner.append(
            strong,
            document.createTextNode("Each connected user bot is pinged every 10 minutes automatically (and on Vercel ping requests).")
          );
        }
      }

      if (data && data.lastVercelFetchAt) {
        const agoSec = Math.max(0, Math.round((Date.now() - Date.parse(data.lastVercelFetchAt)) / 1000));
        const agoLabel = agoSec < 60 ? (agoSec + "s ago") : (Math.floor(agoSec / 60) + "m ago");
        banner.className = "logs-summary";
        banner.replaceChildren();
        const strong = document.createElement("strong");
        strong.textContent = "Vercel Fetch Active (" + Number(data.vercelFetchCount || 0) + " total): ";
        banner.append(
          strong,
          document.createTextNode("Last request " + agoLabel + " — " + (data.lastVercelEndpoint || "GET /health"))
        );
      } else {
        banner.className = "logs-summary waiting";
        banner.replaceChildren();
        const strong = document.createElement("strong");
        strong.textContent = "Waiting for Vercel fetch: ";
        banner.append(
          strong,
          document.createTextNode("No requests from Vercel yet in this boot. Make sure WHATSAPP_WORKER_URL in Vercel points to your Worker URL above.")
        );
      }

      list.replaceChildren();
      const entries = Array.isArray(data && data.entries) ? data.entries : [];
      if (!entries.length) {
        const empty = document.createElement("div");
        empty.className = "callout";
        empty.textContent = "No worker or Vercel fetch events recorded yet.";
        list.append(empty);
        return;
      }

      for (const entry of entries.slice(0, 40)) {
        const row = document.createElement("div");
        row.className = "log-row" + (entry.ok === false ? " err" : "");

        const main = document.createElement("div");
        main.className = "log-main";

        const head = document.createElement("div");
        head.className = "log-head";

        const tag = document.createElement("span");
        tag.className = "log-tag";
        tag.textContent = "[" + String(entry.category || "system").toUpperCase() + "]";

        const sum = document.createElement("span");
        sum.textContent = String(entry.summary || "");

        head.append(tag, sum);
        main.append(head);

        if (entry.detail || typeof entry.durationMs === "number") {
          const detail = document.createElement("div");
          detail.className = "log-detail";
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
          // Never wipe user's in-progress typing during background refresh, but restore saved key if field is empty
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
      $("wa-state").textContent = (data.exists ? String(data.status || "disconnected").replaceAll("_", " ") : "No session") + (fromCache ? " (saved)" : "");
      $("reconnect-button").classList.toggle("hidden", !data.hasSavedSession);
      $("disconnect-button").classList.toggle("hidden", !data.exists);
      $("connect-button").disabled = Boolean(data.hasSavedSession);
      $("connect-button").textContent = data.hasSavedSession ? "Disconnect Before New Pairing" : "Start New Pairing";
      $("pairing-code").classList.toggle("visible", Boolean(!fromCache && data.pairingCode));
      $("pairing-code").textContent = !fromCache && data.pairingCode ? data.pairingCode : "";
      $("qr-box").classList.toggle("visible", Boolean(!fromCache && data.qrDataUrl));
      if (!fromCache && data.qrDataUrl) $("qr-image").src = data.qrDataUrl;
      if (fromCache || (!data.pairingCode && !data.qrDataUrl)) $("qr-image").removeAttribute("src");

      if (data.status === "connected") {
        $("pairing-hint").textContent = fromCache
          ? "Last known status: Linked and always-on. Reconnect to refresh real-time status."
          : "WhatsApp is linked and always-on. Incoming messages and !commands are handled automatically—even if your phone goes offline.";
      } else if (data.status === "reconnecting" || data.status === "initializing") {
        $("pairing-hint").textContent = "WhatsApp session is auto-reconnecting in the background. Your linked device stays saved even when your phone is offline.";
      } else if (data.status === "waiting_pairing_code" || data.status === "waiting_qr") {
        $("pairing-hint").textContent = "Open WhatsApp on your phone → Linked devices → Link a device, then enter the pairing code or scan the QR before it expires.";
      } else if (data.needsAttention) {
        $("pairing-hint").textContent = "Previous connection needs attention. Tap Reconnect Saved Session or Disconnect to start a fresh pairing.";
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
        // Save safe non-secret snapshot for offline viewing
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

    $("refresh").addEventListener("click", async () => {
      setButtonLoading("refresh", true, "Refreshing…");
      try {
        await Promise.allSettled([refreshHealth(), refreshWhatsApp(), flushOfflineQueue(), refreshLogs()]);
      } finally {
        setButtonLoading("refresh", false, null, "Refresh");
      }
    });

    $("ping-all-bots-btn").addEventListener("click", async () => {
      if (navigator.onLine === false) return;
      setButtonLoading("ping-all-bots-btn", true, "Pinging bots…");
      try {
        await api("/admin/api/whatsapp/ping-all", { method: "POST", body: {} });
        await Promise.allSettled([refreshHealth(), refreshLogs()]);
      } finally {
        setButtonLoading("ping-all-bots-btn", false, null, "Ping All Bots");
      }
    });

    $("refresh-logs-btn").addEventListener("click", async () => {
      setButtonLoading("refresh-logs-btn", true, "Refreshing…");
      try {
        await refreshLogs();
      } finally {
        setButtonLoading("refresh-logs-btn", false, null, "Refresh Logs");
      }
    });

    $("clear-logs-btn").addEventListener("click", async () => {
      if (navigator.onLine === false) return;
      setButtonLoading("clear-logs-btn", true, "Clearing…");
      try {
        await api("/admin/api/logs/clear", { method: "POST", body: {} });
        await refreshLogs();
      } finally {
        setButtonLoading("clear-logs-btn", false, null, "Clear");
      }
    });

    $("copy").addEventListener("click", async function () {
      try {
        await navigator.clipboard.writeText(workerUrl);
        this.textContent = "Copied URL";
        setTimeout(() => { this.textContent = "Copy Worker URL"; }, 1600);
      } catch {
        this.textContent = "Copy Unavailable";
        setTimeout(() => { this.textContent = "Copy Worker URL"; }, 1600);
      }
    });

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
      setButtonLoading("connect-button", true, "Pairing… Please wait");
      $("pairing-code").classList.remove("visible");
      $("qr-box").classList.remove("visible");
      try {
        const data = await api("/admin/api/whatsapp/connect", {
          method: "POST",
          body: { phoneNumber: $("wa-phone").value.trim(), method: $("wa-method").value },
        });
        if (data.pairingCode) {
          $("pairing-code").textContent = data.pairingCode;
          $("pairing-code").classList.add("visible");
        }
        if (data.qrDataUrl) {
          $("qr-image").src = data.qrDataUrl;
          $("qr-box").classList.add("visible");
        }
        notice("wa-notice", "Pairing started. Keep this page open until WhatsApp confirms the link.", false);
        await refreshWhatsApp();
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
        notice("wa-notice", "You are offline. Reconnect to resume the saved WhatsApp session.", true);
        return;
      }
      setButtonLoading(this, true, "Reconnecting… Please wait");
      try {
        await api("/admin/api/whatsapp/reconnect", {
          method: "POST",
          body: { phoneNumber: $("wa-phone").value.trim() },
        });
        notice("wa-notice", "Reconnect requested. The worker will resume using saved credentials in Neon.", false);
        await refreshWhatsApp();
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
        notice("wa-notice", "You are offline. Reconnect to clear the saved session from Neon.", true);
        resetDisconnectConfirm();
        return;
      }
      setButtonLoading(this, true, "Disconnecting… Wait");
      try {
        await api("/admin/api/whatsapp/disconnect", {
          method: "POST",
          body: { phoneNumber: $("wa-phone").value.trim() },
        });
        currentConnection = null;
        resetDisconnectConfirm();
        notice("wa-notice", "WhatsApp disconnected and saved session credentials cleared from Neon.", false);
        await refreshWhatsApp();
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
        items.push({
          name: cb.getAttribute("data-bulk-name") || "",
          defaultModel: cb.value
        });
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
        notice("bulk-notice", "Added " + data.createdCount + " AI worker(s) to Neon!" + (sharedKey.trim() ? "" : " Tap any card above whenever you want to paste its API key."), false);
        await loadProviders(data.providers && data.providers[0] ? data.providers[0].id : editingProviderId);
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
        notice("provider-notice", "API key cleared for '" + data.provider.name + "'. Paste a new key whenever ready.", false);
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
        "Delete AI worker '" + (current ? current.name : "selected worker") + "' from Neon? Any linked usage history will be unlinked cleanly.";
      $("delete-provider-confirm").classList.remove("hidden");
      if (deleteProviderResetTimer) clearTimeout(deleteProviderResetTimer);
      deleteProviderResetTimer = setTimeout(resetDeleteProviderConfirm, 8000);
    });
    $("cancel-delete-provider-btn").addEventListener("click", resetDeleteProviderConfirm);
    $("confirm-delete-provider-btn").addEventListener("click", async function () {
      if (!editingProviderId) return;
      const current = providers.find((p) => p.id === editingProviderId);
      setButtonLoading(this, true, "Deleting… Wait");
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
      setButtonLoading("bot-test-run", true, "Testing Bot… Please wait");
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
    $("wa-method").addEventListener("change", () => {
      persistDraftToLocal(true);
    });

    $("provider-select").addEventListener("change", function () {
      const provider = providers.find((item) => item.id === this.value);
      setProviderForm(provider || null, null, true);
    });
    $("new-provider").addEventListener("click", function () {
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
        notice("provider-notice", "Offline — saved locally and queued. Will sync to Neon automatically when connection returns.", false);
        return;
      }

      setButtonLoading("save-provider", true, "Saving… Please wait");
      isSavingProvider = true;
      try {
        const body = { ...values, apiKey };
        if (!values.id || String(values.id).startsWith("pending_")) delete body.id;
        const data = await api("/admin/api/providers/save", { method: "POST", body });
        // Keep the saved/pasted API key visible in #provider-key so it doesn't vanish from dashboard!
        $("provider-key").value = data.provider.apiKey || apiKey;
        inMemoryPendingKeys.delete("__active_key__");
        providerDraftDirty = false;
        lastSyncedSignature = providerSignature(data.provider);
        notice("provider-notice", data.provider.hasApiKey
          ? "AI worker and key saved to the shared Neon database."
          : "AI worker saved without a key yet — paste its API key whenever ready.", false);
        await loadProviders(data.provider.id);
        persistDraftToLocal(false);
        updateAutosaveIndicator("Synced · " + formatClock(), "synced");
      } catch (error) {
        if (error && error.offline) {
          enqueueProviderOperation(values, apiKey);
          providerDraftDirty = false;
          persistDraftToLocal(false);
          notice("provider-notice", "Connection lost — saved locally and queued for automatic sync.", false);
        } else {
          notice("provider-notice", error.message || "Provider settings could not be saved.", true);
        }
      } finally {
        isSavingProvider = false;
        setButtonLoading("save-provider", false, null, editingProviderId ? "Save Changes" : "Add AI Worker");
      }
    });

    window.addEventListener("online", async () => {
      updateOfflineBanner();
      await flushOfflineQueue();
      await Promise.allSettled([refreshHealth(), loadProviders(editingProviderId), refreshWhatsApp(), refreshLogs()]);
    });
    window.addEventListener("offline", () => {
      updateOfflineBanner();
      persistDraftToLocal(true);
      refreshHealth();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") persistDraftToLocal(true);
    });
    window.addEventListener("pagehide", () => persistDraftToLocal(true));
    window.addEventListener("beforeunload", () => persistDraftToLocal(true));

    hydrateFromLocalStorage();
    setActiveTab(activeTab, false);
    Promise.allSettled([
      refreshHealth(),
      flushOfflineQueue().then(() => loadProviders(editingProviderId)),
      refreshWhatsApp(),
      refreshLogs(),
    ]);
    setInterval(autosaveTick, 2000);
    setInterval(refreshHealth, 10000);
    setInterval(refreshWhatsApp, 5000);
    setInterval(refreshLogs, 5000);
  </script>
</body>
</html>`;
