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
    input, select {
      width: 100%;
      min-height: 52px;
      padding: 12px 14px;
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      background: #060b08;
      color: var(--text);
      font-size: 16px;
      line-height: 1.4;
    }
    input.pin-input {
      min-height: 56px;
      font-family: var(--font-mono);
      font-size: 18px;
      letter-spacing: .1em;
    }
    input::placeholder { color: #677a6c; }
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
      align-items: flex-start;
      justify-content: space-between;
      gap: 6px;
      width: 100%;
      min-height: 76px;
      padding: 15px 16px;
      border: 1px solid var(--border);
      border-radius: 16px;
      background: var(--surface-inset);
      text-align: left;
      font-weight: 500;
    }
    .provider-card:hover { border-color: var(--accent); background: #102016; }
    .provider-card.active {
      border-color: var(--accent);
      background: rgba(0, 230, 118, .1);
    }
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
    .provider-card-meta {
      color: var(--text-muted);
      font-size: 13.5px;
      line-height: 1.45;
      overflow-wrap: anywhere;
      font-variant-numeric: tabular-nums;
    }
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
      .provider-cards { grid-template-columns: 1fr; }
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
        const response = await fetch("/health", { cache: "no-store" });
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

    $("refresh").addEventListener("click", () => {
      refreshHealth();
      checkSession();
    });

    $("login-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("login-notice");
      if (navigator.onLine === false) {
        notice("login-notice", "You are offline. Reconnect to verify your Admin PIN.", true);
        return;
      }
      $("login-button").disabled = true;
      const pin = $("admin-pin").value;
      $("admin-pin").value = "";
      try {
        await api("/admin/api/login", { method: "POST", body: { pin } });
        window.location.replace("/");
      } catch (error) {
        notice("login-notice", error.message || "Admin access could not be verified.", true);
        $("login-button").disabled = false;
      }
    });

    $("setup-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("login-notice");
      if (navigator.onLine === false) {
        notice("login-notice", "You are offline. Reconnect to save the initial Admin PIN.", true);
        return;
      }
      $("setup-button").disabled = true;
      const pin = $("setup-pin").value;
      $("setup-pin").value = "";
      try {
        await api("/admin/api/setup-pin", { method: "POST", body: { pin } });
        window.location.replace("/");
      } catch (error) {
        notice("login-notice", error.message || "Could not save initial admin PIN.", true);
        $("setup-button").disabled = false;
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
            <p class="panel-copy">Add multiple AI workers (even multiple keys for the same provider like <code>OpenRouter 1</code> and <code>OpenRouter 2</code>). Drafts auto-save every 2 seconds and existing worker edits sync quietly.</p>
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
              <p class="field-doc">Exact model ID without spaces (e.g. <code>openai/gpt-4o-mini</code>, <code>gemini-2.5-flash</code>).</p>
            </div>
            <div class="field">
              <label for="provider-key">API Key</label>
              <input id="provider-key" name="apiKey" type="password" maxlength="400" autocomplete="new-password" placeholder="Paste API key">
              <p id="provider-key-help" class="provider-key-note">Encrypted server-side with APP_SECRET and never written to browser storage.</p>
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
          </div>
        </form>
        <div id="provider-notice" class="notice" role="status" aria-live="polite"></div>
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
        return "API key must be 8–400 characters.";
      }
      if (!v.id && !key) {
        return "Paste an API key for a new AI worker.";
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
      const current = readJsonStorage(SNAPSHOT_KEY, {});
      writeJsonStorage(SNAPSHOT_KEY, { ...current, ...partial });
    }

    function renderProviderCards(activeId) {
      const container = $("provider-cards");
      container.replaceChildren();
      const pendingCount = getPendingQueue().length;
      $("provider-count").textContent = providers.length + (providers.length === 1 ? " worker" : " workers") + (pendingCount ? " · " + pendingCount + " queued" : "");
      if (!providers.length) {
        const empty = document.createElement("div");
        empty.className = "callout";
        empty.textContent = "No saved AI workers yet. Fill in the form below and tap Add AI Worker to configure your first model.";
        container.append(empty);
        return;
      }
      for (const provider of providers) {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "provider-card" + (provider.id === activeId ? " active" : "");

        const top = document.createElement("div");
        top.className = "provider-card-top";

        const title = document.createElement("span");
        title.className = "provider-card-title";
        title.textContent = "#" + provider.priority + " · " + provider.name;

        const stateText = document.createElement("span");
        stateText.className = "provider-state-text" + (provider.enabled ? "" : " paused");
        stateText.textContent = provider.enabled ? "Active" : "Paused";

        top.append(title, stateText);

        const meta = document.createElement("span");
        meta.className = "provider-card-meta";
        meta.textContent = provider.providerType + " · " + provider.defaultModel + (provider.hasApiKey ? " · Key saved" : " · Missing key");

        card.append(top, meta);
        card.addEventListener("click", () => {
          $("provider-select").value = provider.id;
          setProviderForm(provider, null, true);
        });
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
        option.textContent = "#" + provider.priority + " · " + provider.name + " (" + provider.providerType + ")" + (provider.enabled ? "" : " · paused");
        select.append(option);
      }
      if (selectedId && providers.some((p) => p.id === selectedId)) {
        select.value = selectedId;
      }
    }

    function updateProviderModeUi(provider, customCloneLabel) {
      renderProviderCards(editingProviderId);
      $("clone-provider").classList.toggle("hidden", !provider);
      $("provider-mode-text").textContent = provider
        ? "Editing Saved AI Worker: " + provider.name
        : (customCloneLabel ? "Adding Another Key Like " + customCloneLabel : "Creating New AI Worker");

      $("provider-key").required = !provider;
      $("provider-key").placeholder = provider ? "Leave blank to keep encrypted key" : "Paste your provider API key";
      $("provider-key-help").textContent = provider
        ? (provider.hasApiKey ? "Encrypted key saved in Neon. Leave blank to keep it, or paste a new key to rotate." : "No key saved yet. Paste an API key before saving.")
        : "Encrypted server-side with APP_SECRET before writing to Neon.";
      $("provider-key-note").textContent = provider
        ? (provider.hasApiKey ? "Status: Key configured and encrypted. Changes auto-save every 2s while online." : "Status: Missing API key.")
        : "Creating a new AI worker entry. Form fields auto-save locally every 2s.";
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
        lastSyncedSignature = providerSignature(provider);
      } else if (cloneSource) {
        $("provider-name").value = nextUniqueProviderName(cloneSource.name);
        $("provider-type").value = cloneSource.providerType;
        $("provider-url").value = cloneSource.baseUrl;
        $("provider-model").value = cloneSource.defaultModel;
        $("provider-priority").value = String(nextPriority());
        $("provider-enabled").checked = true;
        lastSyncedSignature = "";
      } else {
        $("provider-name").value = nextUniqueProviderName(preset.name);
        $("provider-type").value = "openrouter";
        $("provider-url").value = preset.baseUrl;
        $("provider-model").value = preset.model;
        $("provider-priority").value = String(nextPriority());
        $("provider-enabled").checked = true;
        lastSyncedSignature = "";
      }

      if (clearDirty !== false) {
        providerDraftDirty = false;
        $("provider-key").value = "";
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

      const item = {
        queueId,
        id: values.id || null,
        name: values.name,
        providerType: values.providerType,
        baseUrl: values.baseUrl,
        defaultModel: values.defaultModel,
        priority: Number(values.priority),
        enabled: Boolean(values.enabled),
        needsKeyFromMemory: !values.id || Boolean(keyStr),
        queuedAt: Date.now()
      };

      if (existingIndex >= 0) {
        queue[existingIndex] = item;
      } else {
        queue.push(item);
      }
      setPendingQueue(queue);

      // Update local snapshot list optimistically so offline UI shows latest edits
      const optimistic = {
        id: values.id || ("pending_" + queueId),
        name: item.name,
        providerType: item.providerType,
        baseUrl: item.baseUrl,
        defaultModel: item.defaultModel,
        priority: item.priority,
        enabled: item.enabled,
        hasApiKey: Boolean(keyStr) || Boolean(values.id && providers.find((p) => p.id === values.id && p.hasApiKey))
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
        if (!item.id && !memoryKey) {
          // New worker created offline before page reload cannot store key in localStorage for security.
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
      const sig = providerSignature(values);
      if (sig === lastSyncedSignature && !rawKey.trim()) {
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
        if (rawKey.trim()) {
          $("provider-key").value = "";
          inMemoryPendingKeys.delete("__active_key__");
        }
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
        const response = await fetch("/health", { cache: "no-store" });
        const data = await response.json();
        if (!response.ok || data.ok !== true) throw new Error("offline");
        $("light").className = "light online";
        $("status").textContent = "ONLINE";
        $("detail").textContent = "Worker active and connected to shared Neon PostgreSQL";
        $("health").textContent = "Healthy (Neon connected)";
        const activeCount = Number.isFinite(data.activeSessions) ? data.activeSessions : 0;
        $("sessions").textContent = String(activeCount);
        saveSnapshot({ health: { ok: true, activeSessions: activeCount, checkedAt: Date.now() } });
      } catch {
        $("light").className = "light offline";
        $("status").textContent = "OFFLINE";
        $("detail").textContent = "Unable to reach worker — local snapshot preserved";
        $("health").textContent = "Unavailable";
      }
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
          // Never wipe user's in-progress typing during background refresh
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
          ? "Last known status: Linked and live. Reconnect to refresh real-time status."
          : "WhatsApp is linked and live. Incoming messages and !commands are handled by this worker.";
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

    $("refresh").addEventListener("click", () => {
      refreshHealth();
      refreshWhatsApp();
      flushOfflineQueue();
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
      this.disabled = true;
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
      $("connect-button").disabled = true;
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
        $("connect-button").disabled = Boolean(currentConnection && currentConnection.hasSavedSession);
      }
    });

    $("reconnect-button").addEventListener("click", async function () {
      if (navigator.onLine === false) {
        notice("wa-notice", "You are offline. Reconnect to resume the saved WhatsApp session.", true);
        return;
      }
      this.disabled = true;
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
        this.disabled = false;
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
      this.disabled = true;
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
        this.disabled = false;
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
        if (apiKey.trim()) $("provider-key").value = "";
        persistDraftToLocal(false);
        notice("provider-notice", "Offline — saved locally and queued. Will sync to Neon automatically when connection returns.", false);
        return;
      }

      $("save-provider").disabled = true;
      isSavingProvider = true;
      try {
        const body = { ...values, apiKey };
        if (!values.id || String(values.id).startsWith("pending_")) delete body.id;
        const data = await api("/admin/api/providers/save", { method: "POST", body });
        $("provider-key").value = "";
        inMemoryPendingKeys.delete("__active_key__");
        providerDraftDirty = false;
        lastSyncedSignature = providerSignature(data.provider);
        notice("provider-notice", "AI worker encrypted and saved to the shared Neon database.", false);
        await loadProviders(data.provider.id);
        persistDraftToLocal(false);
        updateAutosaveIndicator("Synced · " + formatClock(), "synced");
      } catch (error) {
        if (error && error.offline) {
          enqueueProviderOperation(values, apiKey);
          providerDraftDirty = false;
          if (apiKey.trim()) $("provider-key").value = "";
          persistDraftToLocal(false);
          notice("provider-notice", "Connection lost — saved locally and queued for automatic sync.", false);
        } else {
          notice("provider-notice", error.message || "Provider settings could not be saved.", true);
        }
      } finally {
        isSavingProvider = false;
        $("save-provider").disabled = false;
      }
    });

    window.addEventListener("online", async () => {
      updateOfflineBanner();
      await flushOfflineQueue();
      await refreshHealth();
      await loadProviders(editingProviderId);
      await refreshWhatsApp();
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
    refreshHealth();
    flushOfflineQueue().then(() => loadProviders(editingProviderId));
    refreshWhatsApp();
    setInterval(autosaveTick, 2000);
    setInterval(refreshHealth, 10000);
    setInterval(refreshWhatsApp, 5000);
  </script>
</body>
</html>`;
