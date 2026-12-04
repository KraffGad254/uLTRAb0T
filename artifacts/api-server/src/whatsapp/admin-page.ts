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
  description: 'Admin console and setup guide for the Ultimate Bot WhatsApp worker.',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  display_override: ['standalone', 'minimal-ui'],
  orientation: 'portrait-primary',
  background_color: '#080d0a',
  theme_color: '#080d0a',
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
  <rect width="512" height="512" rx="112" fill="#080d0a"/>
  <path d="M256 92c-93.9 0-170 67.2-170 150 0 32.9 12.5 63.2 33.8 87.8L99 423l99.5-29.1A188 188 0 0 0 256 392c93.9 0 170-67.2 170-150S349.9 92 256 92Z" fill="#00e676"/>
  <circle cx="195" cy="242" r="16" fill="#080d0a"/>
  <circle cx="256" cy="242" r="16" fill="#080d0a"/>
  <circle cx="317" cy="242" r="16" fill="#080d0a"/>
</svg>`;

export const serviceWorkerScript = `const CACHE_NAME = "ultimate-bot-shell-v2";
const STATIC_ASSETS = [
  "/manifest.webmanifest",
  "/pwa-192x192.png",
  "/pwa-512x512.png",
  "/pwa-maskable-512x512.png",
  "/apple-touch-icon.png",
  "/icon.svg"
];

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

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/admin/api/") || url.pathname.startsWith("/internal/") || url.pathname === "/health") {
    event.respondWith(
      fetch(event.request, { cache: "no-store" }).catch(() =>
        new Response(JSON.stringify({ ok: false, error: "You are offline. Reconnect to reach the worker." }), {
          status: 503,
          headers: { "Content-Type": "application/json; charset=utf-8" }
        })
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

  event.respondWith(
    fetch(event.request, { cache: "no-store" }).catch(() =>
      new Response(
        "<!doctype html><html><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>UltimateBot Offline</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#080d0a;color:#e9f4ec;font-family:system-ui,sans-serif;padding:20px;text-align:center}main{max-width:420px;padding:24px;border:1px solid #1e3828;border-radius:18px;background:#0e1b13}h1{margin:0 0 8px;font-size:20px;color:#00e676}p{margin:0;color:#9eafa2;font-size:14px;line-height:1.5}</style></head><body><main><h1>Worker Offline</h1><p>No internet connection is available. Reconnect to access the Ultimate Bot console.</p></main></body></html>",
        { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
      )
    )
  );
});`;

const sharedHeadMeta = `  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#080d0a">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="UltimateBot">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="description" content="Admin console and setup guide for the Ultimate Bot WhatsApp worker.">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="icon" href="/pwa-192x192.png" sizes="192x192" type="image/png">`;

const sharedStyles = `  <style>
    :root { color-scheme: dark; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #080d0a; color: #e9f4ec; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; padding: max(20px, env(safe-area-inset-top)) 15px max(44px, env(safe-area-inset-bottom)); background: radial-gradient(ellipse at 50% -28%, rgba(0, 255, 136, .15), transparent 54%), #080d0a; }
    main { width: min(100%, 780px); margin: 0 auto; }
    main.narrow { width: min(100%, 500px); }
    .topbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .topbar-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .brand { display: flex; align-items: center; gap: 10px; color: #a8b9ac; font-size: 12px; letter-spacing: .12em; text-transform: uppercase; font-weight: 700; }
    .brand-mark { width: 12px; height: 12px; border-radius: 4px; background: #00e676; box-shadow: 0 0 18px rgba(0, 230, 118, .55); }
    .offline-banner { margin-top: 12px; padding: 10px 13px; border: 1px solid #66302d; border-radius: 12px; background: rgba(242, 104, 95, .1); color: #ffd8d5; font-size: 12px; line-height: 1.5; }
    h1 { margin: 22px 0 7px; font-size: clamp(28px, 7vw, 38px); letter-spacing: -.04em; }
    h2 { margin: 0; font-size: 18px; letter-spacing: -.02em; }
    h3 { margin: 0; font-size: 14px; color: #dff8e6; }
    .intro { margin: 0; color: #9eafa2; font-size: 14px; line-height: 1.6; }
    .panel { margin-top: 18px; padding: 20px; border: 1px solid #1e3828; border-radius: 18px; background: linear-gradient(145deg, rgba(16, 30, 20, .96), rgba(10, 18, 13, .98)); box-shadow: 0 24px 72px rgba(0, 0, 0, .22); }
    .panel-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; }
    .panel-copy { margin: 6px 0 0; color: #8fa092; font-size: 12px; line-height: 1.55; }
    .status-row { display: flex; align-items: center; gap: 12px; }
    .status-strip { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 16px; padding: 12px 14px; border: 1px solid #1c3324; border-radius: 13px; background: rgba(5, 12, 7, .55); }
    .light { width: 11px; height: 11px; flex: none; border-radius: 50%; background: #839087; box-shadow: 0 0 0 5px rgba(131, 144, 135, .1); }
    .light.online { background: #00e676; box-shadow: 0 0 0 5px rgba(0, 230, 118, .12), 0 0 18px rgba(0, 230, 118, .42); }
    .light.offline { background: #ff5f56; box-shadow: 0 0 0 5px rgba(255, 95, 86, .12); }
    .status-title { font-size: 14px; font-weight: 750; letter-spacing: .04em; }
    .status-detail { margin-top: 3px; color: #97a79a; font-size: 12px; }
    .metrics { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-top: 17px; }
    .metric { min-width: 0; padding: 13px; border: 1px solid #1c3324; border-radius: 13px; background: rgba(5, 12, 7, .55); }
    .metric-label { display: block; color: #8fa092; font-size: 10px; letter-spacing: .09em; text-transform: uppercase; }
    .metric-value { display: block; margin-top: 8px; overflow-wrap: anywhere; color: #e9f4ec; font-size: 15px; font-weight: 650; }
    .metric-sub { display: block; margin-top: 4px; color: #7e9083; font-size: 11px; line-height: 1.45; }
    button, input, select { font: inherit; }
    button { min-height: 42px; padding: 0 14px; border: 1px solid #2b4935; border-radius: 11px; background: #122218; color: #dff8e6; font-size: 13px; font-weight: 650; cursor: pointer; transition: border-color .15s ease, background .15s ease, transform .15s ease; }
    button:hover { border-color: #00d66f; background: #163122; }
    button:active { transform: scale(.985); }
    button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid #00e676; outline-offset: 2px; }
    button:disabled { opacity: .5; cursor: not-allowed; transform: none; }
    .primary { border-color: #00d66f; background: #00d66f; color: #041109; }
    .primary:hover { background: #35f596; }
    .danger { border-color: #66302d; background: #281412; color: #ffd8d5; }
    .danger:hover { border-color: #f2685f; background: #351815; }
    .small { min-height: 36px; padding: 0 12px; font-size: 12px; }
    .url-block { margin-top: 18px; }
    .eyebrow { color: #a8b9ac; font-size: 10px; font-weight: 750; letter-spacing: .09em; text-transform: uppercase; }
    .url-box { margin-top: 8px; padding: 11px 12px; overflow-wrap: anywhere; border: 1px solid #26432f; border-radius: 11px; background: #070c09; color: #00ed7b; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
    .copy-row { display: flex; gap: 9px; margin-top: 9px; }
    .copy-row button { flex: 1; }
    .hint, .muted { color: #8fa092; font-size: 12px; line-height: 1.55; }
    .hint { margin: 9px 0 0; }
    .field-doc { margin: 6px 0 0; color: #849789; font-size: 11px; line-height: 1.5; }
    .callout { margin-top: 14px; padding: 12px 14px; border: 1px solid #26432f; border-radius: 12px; background: rgba(7, 15, 10, .7); color: #cde2d3; font-size: 12px; line-height: 1.55; }
    .callout strong { color: #00ed7b; }
    .guide-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin-top: 14px; }
    .guide-card { padding: 13px; border: 1px solid #1c3324; border-radius: 13px; background: rgba(5, 12, 7, .55); }
    .guide-step { color: #00e676; font-size: 10px; font-weight: 750; letter-spacing: .09em; text-transform: uppercase; }
    .guide-card h3 { margin-top: 6px; font-size: 13px; }
    .guide-card p { margin: 6px 0 0; color: #8fa092; font-size: 11.5px; line-height: 1.5; }
    .cmd-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; margin-top: 12px; }
    .cmd-item { padding: 10px 12px; border: 1px solid #1c3324; border-radius: 11px; background: rgba(5, 12, 7, .5); font-size: 12px; line-height: 1.45; color: #9eb0a2; }
    .cmd-item code { display: inline-block; margin-bottom: 3px; color: #00ed7b; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 650; }
    .doc-details { margin-top: 14px; border: 1px solid #1c3324; border-radius: 12px; background: rgba(5, 12, 7, .45); padding: 11px 13px; }
    .doc-details summary { cursor: pointer; color: #b5c5b8; font-size: 12px; font-weight: 650; list-style: none; display: flex; align-items: center; justify-content: space-between; }
    .doc-details summary::-webkit-details-marker { display: none; }
    .doc-details[open] summary { margin-bottom: 10px; color: #00ed7b; }
    .doc-list { margin: 0; padding-left: 18px; color: #8fa092; font-size: 11.5px; line-height: 1.6; }
    .doc-list li + li { margin-top: 5px; }
    .doc-list strong { color: #dff8e6; }
    .footer { margin: 16px 2px 0; color: #738478; font-size: 11px; line-height: 1.6; }
    .form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 13px; margin-top: 16px; }
    .field { min-width: 0; }
    .field.full { grid-column: 1 / -1; }
    label { display: block; margin: 0 0 6px; color: #b5c5b8; font-size: 11px; font-weight: 650; }
    input, select { width: 100%; min-height: 43px; padding: 10px 11px; border: 1px solid #294333; border-radius: 10px; background: #080f0a; color: #e9f4ec; font-size: 13px; }
    input::placeholder { color: #667669; }
    .input-row { display: flex; gap: 8px; align-items: stretch; }
    .input-row input { flex: 1; }
    .input-row button { flex: none; min-width: 68px; }
    input[type="checkbox"] { width: 18px; min-height: 18px; accent-color: #00e676; }
    .checkline { display: flex; align-items: center; gap: 9px; min-height: 43px; color: #b5c5b8; font-size: 12px; }
    .actions { display: flex; flex-wrap: wrap; gap: 9px; margin-top: 14px; }
    .actions button { flex: 1 1 145px; }
    .notice { display: none; margin-top: 12px; padding: 10px 12px; border: 1px solid #31563b; border-radius: 10px; background: rgba(0, 230, 118, .07); color: #bdf5d0; font-size: 12px; line-height: 1.5; }
    .notice.error { border-color: #66302d; background: rgba(242, 104, 95, .08); color: #ffd8d5; }
    .notice.visible { display: block; }
    .code-box { display: none; margin-top: 15px; padding: 18px 12px; border: 1px solid #275035; border-radius: 14px; background: #060d08; color: #39f18d; text-align: center; font: 700 27px ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .2em; }
    .code-box.visible { display: block; }
    .qr-box { display: none; margin: 14px auto 0; width: min(100%, 300px); padding: 12px; border-radius: 14px; background: #fff; }
    .qr-box.visible { display: block; }
    .qr-box img { display: block; width: 100%; height: auto; }
    .provider-list { display: flex; align-items: center; gap: 9px; margin-top: 15px; }
    .provider-list select { flex: 1; }
    .provider-key-note { margin: 7px 0 0; color: #8fa092; font-size: 11px; line-height: 1.5; }
    .modal-backdrop { position: fixed; inset: 0; z-index: 50; display: grid; place-items: center; padding: 16px; background: rgba(4, 8, 6, .82); }
    .modal-card { width: min(100%, 520px); max-height: 88vh; overflow-y: auto; padding: 20px; border: 1px solid #274a34; border-radius: 18px; background: #0c1710; box-shadow: 0 28px 90px rgba(0, 0, 0, .55); }
    .modal-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .install-steps { display: grid; gap: 10px; margin-top: 14px; }
    .install-step { padding: 12px; border: 1px solid #1d3626; border-radius: 12px; background: rgba(6, 12, 8, .75); }
    .install-step h3 { font-size: 13px; color: #00ed7b; }
    .install-step p { margin: 5px 0 0; color: #9eb0a2; font-size: 12px; line-height: 1.5; }
    .hidden { display: none !important; }
    #logout { min-height: 36px; padding: 0 12px; }
    @media (max-width: 640px) {
      .guide-grid { grid-template-columns: 1fr; }
      .cmd-list { grid-template-columns: 1fr; }
    }
    @media (max-width: 520px) {
      body { padding: max(16px, env(safe-area-inset-top)) 12px max(34px, env(safe-area-inset-bottom)); }
      .panel { padding: 16px; border-radius: 15px; }
      .form-grid { grid-template-columns: 1fr; gap: 11px; }
      .field.full { grid-column: auto; }
      .provider-list { align-items: stretch; flex-direction: column; }
      .provider-list button { width: 100%; }
      .panel-head { gap: 8px; }
      .metrics { gap: 8px; }
      .metric { padding: 11px; }
      .copy-row { flex-direction: column; }
      .copy-row button { width: 100%; }
    }
  </style>`;

const installModalMarkup = `  <div id="install-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="install-modal-title">
    <div class="modal-card">
      <div class="modal-head">
        <h2 id="install-modal-title">Install App &amp; WebView Guide</h2>
        <button id="close-install-modal" class="small" type="button">Close</button>
      </div>
      <p class="panel-copy">This console is a full Progressive Web App (PWA) and WebView-ready app. Install it to your home screen or wrap this URL inside a mobile WebView container.</p>
      <div class="install-steps">
        <div class="install-step">
          <h3>Android (Chrome / Edge / Samsung Internet)</h3>
          <p>Tap <strong>Install App</strong> in the top bar when available, or open the browser menu (<strong>⋮</strong>) and choose <strong>Install app</strong> / <strong>Add to Home screen</strong>. Runs full-screen in standalone mode.</p>
        </div>
        <div class="install-step">
          <h3>iPhone &amp; iPad (Safari)</h3>
          <p>Open this HTTPS URL in Safari, tap the <strong>Share</strong> icon (square with upward arrow), and select <strong>Add to Home Screen</strong> → <strong>Add</strong>.</p>
        </div>
        <div class="install-step">
          <h3>Desktop (Chrome / Edge)</h3>
          <p>Click <strong>Install App</strong> above or the install icon inside the browser address bar to launch UltimateBot as an independent desktop window.</p>
        </div>
        <div class="install-step">
          <h3>Android / iOS WebView App Integration</h3>
          <p>Point your native WebView (Android <code>WebView</code> / Capacitor / TWA or iOS <code>WKWebView</code>) to the published HTTPS origin with JavaScript, DOM Storage, and cookies enabled. Session cookies automatically use <code>SameSite=None; Secure; Partitioned</code> over HTTPS so sign-in persists cleanly across WebViews and iframes.</p>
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

    function updateOfflineState() {
      offlineBanner.classList.toggle("hidden", navigator.onLine !== false);
    }
    updateOfflineState();
    window.addEventListener("online", updateOfflineState);
    window.addEventListener("offline", updateOfflineState);

    if (!isStandalone) {
      installButton.classList.remove("hidden");
    }

    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      installPrompt = event;
      installButton.classList.remove("hidden");
      installButton.textContent = "Install App";
      installHint.classList.remove("hidden");
      installHint.textContent = "App install is ready. Tap Install App to add UltimateBot to your device.";
    });

    function openInstallModal() {
      installModal.classList.remove("hidden");
    }
    function hideInstallModal() {
      installModal.classList.add("hidden");
    }

    openGuideButton.addEventListener("click", openInstallModal);
    closeInstallModal.addEventListener("click", hideInstallModal);
    installModal.addEventListener("click", (event) => {
      if (event.target === installModal) hideInstallModal();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !installModal.classList.contains("hidden")) hideInstallModal();
    });

    installButton.addEventListener("click", async () => {
      if (!installPrompt) {
        openInstallModal();
        return;
      }
      const prompt = installPrompt;
      installPrompt = null;
      await prompt.prompt();
      const choice = await prompt.userChoice;
      installHint.classList.remove("hidden");
      installHint.textContent = choice.outcome === "accepted"
        ? "UltimateBot was installed to your home screen."
        : "Install cancelled. Tap Install & WebView Guide anytime for manual steps.";
    });

    window.addEventListener("appinstalled", () => {
      installButton.classList.add("hidden");
      installHint.classList.add("hidden");
      hideInstallModal();
    });

    if ("serviceWorker" in navigator && (window.isSecureContext || window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")) {
      navigator.serviceWorker.register("/service-worker.js", { scope: "/" }).catch(() => {});
    }

    function notice(id, message, isError) {
      const element = $(id);
      element.textContent = message;
      element.className = "notice visible" + (isError ? " error" : "");
    }

    function clearNotice(id) {
      const element = $(id);
      element.textContent = "";
      element.className = "notice";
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
      const response = await fetch(path, request);
      const data = await response.json().catch(() => ({}));
      if (response.status === 401 && window.location.pathname !== "/login") {
        window.location.replace("/login");
        throw new Error(data.error || "Admin session expired.");
      }
      if (!response.ok) throw new Error(data.error || "The request could not be completed.");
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
    <div class="topbar">
      <div class="brand"><span class="brand-mark" aria-hidden="true"></span> Ultimate Bot</div>
      <div class="topbar-tools">
        <button id="install-app" class="small hidden" type="button">Install App</button>
        <button id="open-guide" class="small" type="button">Install &amp; WebView Guide</button>
      </div>
    </div>
    <div id="offline-banner" class="offline-banner hidden" role="status" aria-live="polite">
      You are currently offline. Reconnect to reach the worker and sign in.
    </div>
    <p id="install-hint" class="hint hidden" role="status" aria-live="polite"></p>
    <h1>Admin Sign In</h1>
    <p class="intro">Authenticate to access the Ultimate Bot WhatsApp Worker dashboard, device pairing, and encrypted AI provider settings.</p>

    <div class="status-strip" aria-label="Worker connectivity">
      <div class="status-row">
        <span id="light" class="light" aria-hidden="true"></span>
        <div>
          <div id="status" class="status-title" role="status" aria-live="polite">CHECKING WORKER</div>
          <div id="detail" class="status-detail">Verifying worker and shared Neon database</div>
        </div>
      </div>
      <button id="refresh" class="small" type="button">Check</button>
    </div>

    <section class="panel" aria-label="Admin authentication">
      <h2>Worker Administrator Login</h2>
      <p class="panel-copy">By default, whoever has access to this page and unlocks it with the Worker Admin PIN operates as the system administrator.</p>
      <div class="callout">
        <strong>Dedicated Auth Session:</strong> Your PIN is checked strictly on the server with rate limiting and never stored in the browser. After signing in, you are redirected to the separate worker console at <code>/</code>.
      </div>
      <form id="login-form">
        <div class="form-grid">
          <div class="field full">
            <label for="admin-pin">Worker Admin PIN</label>
            <input name="username" type="text" value="worker-admin" autocomplete="username" hidden aria-hidden="true" tabindex="-1">
            <div class="input-row">
              <input id="admin-pin" name="pin" type="password" minlength="8" maxlength="256" autocomplete="current-password" placeholder="Enter your admin PIN (8+ characters)" required autofocus>
              <button id="toggle-pin" type="button" class="small" aria-pressed="false">Show</button>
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
              <input id="setup-pin" name="setupPin" type="password" minlength="8" maxlength="256" autocomplete="new-password" placeholder="Choose an admin PIN (8+ characters)" required>
              <button id="toggle-setup-pin" type="button" class="small" aria-pressed="false">Show</button>
            </div>
            <p class="field-doc">No <code>WORKER_ADMIN_PIN</code> env secret is configured yet. Create an admin PIN to open the console, or set <code>WORKER_ADMIN_PIN</code> in environment secrets for persistence across restarts.</p>
          </div>
        </div>
        <div class="actions"><button id="setup-button" class="primary" type="submit">Set PIN &amp; Open Console</button></div>
      </form>
      <div id="login-notice" class="notice" role="status" aria-live="polite"></div>
    </section>

    <p class="footer">Separated login route (<code>/login</code>). Once verified, your secure <code>HttpOnly</code> session cookie unlocks the worker dashboard (<code>/</code>) across browsers, installed PWAs, and Android/iOS WebViews.</p>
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
        $("detail").textContent = "Worker health check or shared Neon DB check failed";
      }
    }

    $("refresh").addEventListener("click", refreshHealth);

    $("login-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("login-notice");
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
          notice("login-notice", "WORKER_ADMIN_PIN is not set in Environment Secrets yet. Create a first-run admin PIN below to continue.", false);
        }
      } catch {}
    }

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
<body>
  <main>
    <div class="topbar">
      <div class="brand"><span class="brand-mark" aria-hidden="true"></span> Ultimate Bot</div>
      <div class="topbar-tools">
        <button id="install-app" class="small hidden" type="button">Install App</button>
        <button id="open-guide" class="small" type="button">Install &amp; WebView Guide</button>
        <button id="logout" class="small" type="button">Sign Out</button>
      </div>
    </div>
    <div id="offline-banner" class="offline-banner hidden" role="status" aria-live="polite">
      You are currently offline. Live WhatsApp pairing and provider updates require an active connection to the worker.
    </div>
    <p id="install-hint" class="hint hidden" role="status" aria-live="polite"></p>
    <h1>WhatsApp Worker</h1>
    <p class="intro">Admin console, installation center, and step-by-step configuration guide for your WhatsApp worker powered by one shared Neon PostgreSQL database.</p>

    <section class="panel" aria-label="Worker status">
      <div class="panel-head">
        <div class="status-row">
          <span id="light" class="light" aria-hidden="true"></span>
          <div>
            <div id="status" class="status-title" role="status" aria-live="polite">CHECKING</div>
            <div id="detail" class="status-detail">Checking worker process and shared Neon database</div>
          </div>
        </div>
        <button id="refresh" class="small" type="button">Refresh</button>
      </div>
      <div class="metrics">
        <div class="metric">
          <span class="metric-label">Worker &amp; Neon DB</span>
          <strong id="health" class="metric-value">Checking</strong>
          <span class="metric-sub">Runs live PostgreSQL SELECT 1 against NEON_DATABASE_URL.</span>
        </div>
        <div class="metric">
          <span class="metric-label">Active WhatsApp sockets</span>
          <strong id="sessions" class="metric-value">—</strong>
          <span class="metric-sub">Number of Baileys WhatsApp sessions currently connected in memory.</span>
        </div>
      </div>
      <div class="url-block">
        <div id="url-label" class="eyebrow">Worker URL</div>
        <div id="url" class="url-box">Loading address…</div>
        <div class="copy-row"><button id="copy" class="primary" type="button">Copy worker URL</button></div>
        <p id="url-hint" class="hint">Set this published HTTPS URL as WHATSAPP_WORKER_URL in your main Vercel app (alongside matching NEON_DATABASE_URL and APP_SECRET) so both services stay synchronized.</p>
      </div>
    </section>

    <section class="panel" aria-label="How the dashboard works">
      <div class="panel-head">
        <div>
          <h2>Dashboard Instructions &amp; Main App Sync</h2>
          <p class="panel-copy">Everything on this page writes directly to your single shared Neon PostgreSQL database used by the main app.</p>
        </div>
      </div>
      <div class="guide-grid">
        <div class="guide-card">
          <div class="guide-step">Step 1 · Database</div>
          <h3>Single Shared Neon DB</h3>
          <p>All admin accounts (<code>users</code>), WhatsApp sessions (<code>bot_connections</code> &amp; <code>whatsapp_auth_keys</code>), and encrypted AI keys (<code>ai_providers</code>) live in one Neon database.</p>
        </div>
        <div class="guide-card">
          <div class="guide-step">Step 2 · Link WhatsApp</div>
          <h3>Pair Admin Number</h3>
          <p>Enter your registered admin phone number below, choose Pairing Code or QR Code, and confirm in WhatsApp → Linked Devices. Saved credentials auto-restore on server restarts.</p>
        </div>
        <div class="guide-card">
          <div class="guide-step">Step 3 · Main App Bridge</div>
          <h3>HMAC &amp; AI Failover</h3>
          <p>The main app triggers <code>/internal/whatsapp/connect</code>, <code>reconnect</code>, and <code>disconnect</code> signed with <code>APP_SECRET</code>. Incoming WhatsApp messages route through your enabled AI providers below.</p>
        </div>
      </div>
      <details class="doc-details">
        <summary><span>WhatsApp Bot Commands &amp; Behavior Reference</span><span>Tap to expand ▾</span></summary>
        <div class="cmd-list">
          <div class="cmd-item"><code>!help</code><br>Displays available bot commands and active worker instructions in WhatsApp chat.</div>
          <div class="cmd-item"><code>!search &lt;query&gt;</code><br>Performs a live web search and summarizes findings directly into the WhatsApp thread.</div>
          <div class="cmd-item"><code>!dl &lt;url&gt;</code><br>Inspects links and extracts direct downloadable media/document URLs back to WhatsApp.</div>
          <div class="cmd-item"><code>!persona</code><br>Shows the active bot personality, tone, and language configured in the main app.</div>
        </div>
        <p class="field-doc">Regular messages (without a <code>!</code> command) are answered by the highest-priority enabled AI provider below using each user's <code>bot_personalities</code> and <code>bot_knowledge_docs</code>.</p>
      </details>
    </section>

    <section class="panel" aria-label="WhatsApp device">
      <div class="panel-head">
        <div>
          <h2>WhatsApp Device</h2>
          <p class="panel-copy">Link, reconnect, or wipe the WhatsApp session bound to an active admin user in Neon.</p>
        </div>
        <span id="wa-state" class="eyebrow">Not checked</span>
      </div>
      <form id="connect-form">
        <div class="form-grid">
          <div class="field">
            <label for="wa-phone">Admin WhatsApp Number</label>
            <input id="wa-phone" name="phoneNumber" type="tel" inputmode="tel" autocomplete="tel" value="0746100508" required>
            <p class="field-doc">Must match an active admin user (<code>role='admin'</code>) in the Neon <code>users</code> table. Local Kenyan numbers starting with <code>0</code> (e.g. <code>0746100508</code>) are automatically normalized to <code>254...</code>; for other countries enter full digits with country code.</p>
          </div>
          <div class="field">
            <label for="wa-method">Link Method</label>
            <select id="wa-method" name="method">
              <option value="pairing_code">Pairing code (recommended for mobile / WebView)</option>
              <option value="qr">QR code (scan from another screen)</option>
            </select>
            <p class="field-doc"><strong>Pairing code:</strong> generates an 8-character code you type into WhatsApp on the same phone. <strong>QR code:</strong> renders a scannable image when linking from a laptop or second device.</p>
          </div>
        </div>
        <div class="actions">
          <button id="connect-button" class="primary" type="submit">Start new pairing</button>
          <button id="reconnect-button" type="button" class="hidden">Reconnect saved session</button>
          <button id="disconnect-button" type="button" class="danger hidden">Disconnect and clear session</button>
        </div>
      </form>
      <div id="pairing-code" class="code-box" aria-live="polite"></div>
      <div id="qr-box" class="qr-box"><img id="qr-image" alt="WhatsApp device linking QR code"></div>
      <p id="pairing-hint" class="hint">Open WhatsApp on your phone, choose Linked devices, then enter the code or scan the QR.</p>
      <details class="doc-details">
        <summary><span>Button &amp; Session Lifecycle Guide</span><span>Tap to expand ▾</span></summary>
        <ul class="doc-list">
          <li><strong>Start new pairing:</strong> Creates fresh Baileys encryption keys and requests a pairing code or QR code. Disabled when a saved session already exists to prevent accidental overwrite.</li>
          <li><strong>Reconnect saved session:</strong> Resumes the existing encrypted credentials stored in Neon <code>bot_connections</code> &amp; <code>whatsapp_auth_keys</code> without requiring a new QR/code scan.</li>
          <li><strong>Disconnect and clear session:</strong> Logs out the device from WhatsApp Linked Devices and wipes all saved session keys from Neon so you can link a different phone or start fresh.</li>
        </ul>
      </details>
      <div id="wa-notice" class="notice" role="status" aria-live="polite"></div>
    </section>

    <section class="panel" aria-label="AI provider settings">
      <div class="panel-head">
        <div>
          <h2>AI Provider Settings</h2>
          <p class="panel-copy">Manage LLM endpoints and failover priority. API keys are encrypted with AES-256-GCM using <code>APP_SECRET</code> before saving to Neon <code>ai_providers</code>.</p>
        </div>
      </div>
      <div class="provider-list">
        <select id="provider-select" aria-label="Saved AI providers"></select>
        <button id="new-provider" class="small" type="button">Add New Provider</button>
      </div>
      <p id="provider-key-note" class="provider-key-note"></p>
      <form id="provider-form">
        <div class="form-grid">
          <div class="field">
            <label for="provider-name">Provider Name</label>
            <input id="provider-name" name="name" maxlength="60" placeholder="e.g. OpenRouter Primary" required>
            <p class="field-doc">Unique friendly label (2–60 chars) to identify this route.</p>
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
            <p class="field-doc">Selects request/header formatting. Choosing a preset on a new entry fills its standard Base URL and model.</p>
          </div>
          <div class="field full">
            <label for="provider-url">API Base URL</label>
            <input id="provider-url" name="baseUrl" type="url" inputmode="url" maxlength="300" placeholder="https://openrouter.ai/api/v1" required>
            <p class="field-doc">Must use <code>https://</code> with no query string or embedded username/password (e.g. <code>https://api.openai.com/v1</code>, <code>https://api.groq.com/openai/v1</code>, <code>https://generativelanguage.googleapis.com/v1beta/openai</code>).</p>
          </div>
          <div class="field">
            <label for="provider-model">Default Model ID</label>
            <input id="provider-model" name="defaultModel" maxlength="120" placeholder="openai/gpt-4o-mini" required>
            <p class="field-doc">Exact model identifier with no spaces (e.g. <code>openai/gpt-4o-mini</code>, <code>gemini-2.5-flash</code>, <code>llama-3.3-70b-versatile</code>, <code>deepseek-chat</code>).</p>
          </div>
          <div class="field">
            <label for="provider-key">API Key</label>
            <input id="provider-key" name="apiKey" type="password" maxlength="400" autocomplete="new-password">
            <p id="provider-key-help" class="provider-key-note">The key is encrypted server-side and never shown after saving.</p>
          </div>
          <div class="field">
            <label for="provider-priority">Failover Priority (1 = highest)</label>
            <input id="provider-priority" name="priority" type="number" min="1" max="100" step="1" value="1" required>
            <p class="field-doc">Whole number from 1 to 100. Enabled providers run in ascending order (1 first, 2 fallback, etc.).</p>
          </div>
          <div class="field">
            <span class="eyebrow">Availability</span>
            <label class="checkline"><input id="provider-enabled" type="checkbox" checked> Enable this provider for bot replies</label>
            <p class="field-doc">Uncheck to temporarily pause a provider without deleting its saved credentials.</p>
          </div>
        </div>
        <div class="actions"><button id="save-provider" class="primary" type="submit">Save Provider Settings</button></div>
      </form>
      <div id="provider-notice" class="notice" role="status" aria-live="polite"></div>
    </section>

    <p class="footer">Admin session active. All WhatsApp session keys and AI provider API keys remain encrypted in the shared Neon database and are never returned to the browser.</p>
  </main>

${installModalMarkup}

  <script>
${sharedPwaScript}
    const workerUrl = window.location.origin;
    const isPreview = window.location.protocol !== "https:" ||
      window.location.hostname.endsWith(".replit.dev") ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";
    let providers = [];
    let editingProviderId = null;
    let currentConnection = null;

    const PROVIDER_PRESETS = {
      openrouter: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
      openai: { name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
      groq: { name: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
      deepseek: { name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
      gemini: { name: "Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
      together: { name: "Together", baseUrl: "https://api.together.xyz/v1", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo" },
      custom: { name: "Custom Provider", baseUrl: "https://", model: "" }
    };

    $("url").textContent = workerUrl;
    $("url-label").textContent = isPreview ? "Preview / Active Worker URL" : "Public HTTPS Worker URL";
    if (isPreview) {
      $("url-hint").textContent = "Preview or local URL detected. Copy your published HTTPS URL into Vercel WHATSAPP_WORKER_URL for production traffic.";
    }

    async function refreshHealth() {
      try {
        const response = await fetch("/health", { cache: "no-store" });
        const data = await response.json();
        if (!response.ok || data.ok !== true) throw new Error("offline");
        $("light").className = "light online";
        $("status").textContent = "ONLINE";
        $("detail").textContent = "Worker is active and connected to the shared Neon database";
        $("health").textContent = "Healthy (Neon DB connected)";
        $("sessions").textContent = String(Number.isFinite(data.activeSessions) ? data.activeSessions : 0);
      } catch {
        $("light").className = "light offline";
        $("status").textContent = "OFFLINE";
        $("detail").textContent = "Worker health check or shared Neon DB check failed";
        $("health").textContent = "Unavailable";
        $("sessions").textContent = "—";
      }
    }

    async function loadProviders(keepId) {
      try {
        const data = await api("/admin/api/providers");
        providers = data.providers || [];
        const select = $("provider-select");
        select.replaceChildren();
        if (!providers.length) {
          const option = document.createElement("option");
          option.value = "";
          option.textContent = "No AI providers saved yet — fill the form below";
          select.append(option);
          setProviderForm(null);
          return;
        }
        for (const provider of providers) {
          const option = document.createElement("option");
          option.value = provider.id;
          option.textContent = "#" + provider.priority + " · " + provider.name + " (" + provider.providerType + ")" + (provider.enabled ? "" : " · paused");
          select.append(option);
        }
        const selected = providers.find((provider) => provider.id === keepId) || providers[0];
        select.value = selected.id;
        setProviderForm(selected);
      } catch (error) {
        notice("provider-notice", error.message || "Could not load provider settings.", true);
      }
    }

    function setProviderForm(provider) {
      editingProviderId = provider ? provider.id : null;
      const preset = PROVIDER_PRESETS.openrouter;
      $("provider-name").value = provider ? provider.name : preset.name;
      $("provider-type").value = provider ? provider.providerType : "openrouter";
      $("provider-url").value = provider ? provider.baseUrl : preset.baseUrl;
      $("provider-model").value = provider ? provider.defaultModel : preset.model;
      $("provider-priority").value = provider ? String(provider.priority) : String((providers.length || 0) + 1);
      $("provider-enabled").checked = provider ? Boolean(provider.enabled) : true;
      $("provider-key").value = "";
      $("provider-key").required = !provider;
      $("provider-key").placeholder = provider ? "Leave blank to keep the saved encrypted key" : "Paste your provider API key";
      $("provider-key-help").textContent = provider
        ? (provider.hasApiKey ? "Encrypted key saved in Neon. Leave blank to keep it, or paste a new key to rotate." : "No key is saved yet. Paste an API key before saving.")
        : "Encrypted server-side with APP_SECRET before writing to Neon.";
      $("provider-key-note").textContent = provider
        ? (provider.hasApiKey ? "Status: Key configured and encrypted. Plaintext keys are never returned." : "Status: Missing API key.")
        : "Creating a new AI provider entry in the shared Neon database.";
      $("save-provider").textContent = provider ? "Save Provider Settings" : "Add Provider";
      clearNotice("provider-notice");
    }

    async function refreshWhatsApp() {
      const phoneNumber = $("wa-phone").value.trim();
      if (!phoneNumber) return;
      try {
        const data = await api("/admin/api/whatsapp/status", { method: "POST", body: { phoneNumber } });
        currentConnection = data;
        $("wa-state").textContent = data.exists ? String(data.status || "disconnected").replaceAll("_", " ") : "No session";
        $("reconnect-button").classList.toggle("hidden", !data.hasSavedSession);
        $("disconnect-button").classList.toggle("hidden", !data.exists);
        $("connect-button").disabled = Boolean(data.hasSavedSession);
        $("connect-button").textContent = data.hasSavedSession ? "Disconnect before new pairing" : "Start new pairing";
        $("pairing-code").classList.toggle("visible", Boolean(data.pairingCode));
        $("pairing-code").textContent = data.pairingCode || "";
        $("qr-box").classList.toggle("visible", Boolean(data.qrDataUrl));
        if (data.qrDataUrl) $("qr-image").src = data.qrDataUrl;
        if (!data.pairingCode && !data.qrDataUrl) $("qr-image").removeAttribute("src");
        if (data.status === "connected") {
          $("pairing-hint").textContent = "WhatsApp is linked and live. Incoming messages and !commands are handled by this worker.";
        } else if (data.status === "waiting_pairing_code" || data.status === "waiting_qr") {
          $("pairing-hint").textContent = "Open WhatsApp on your phone → Linked devices → Link a device, then enter the pairing code or scan the QR before it expires.";
        } else if (data.needsAttention) {
          $("pairing-hint").textContent = "The previous connection attempt needs attention. Tap Reconnect saved session or Disconnect to start a fresh pairing.";
        } else {
          $("pairing-hint").textContent = "Open WhatsApp on your phone, choose Linked devices, then enter the code or scan the QR.";
        }
        if (data.pairingCodeExpiresAt || data.qrExpiresAt) {
          const expiry = new Date(data.pairingCodeExpiresAt || data.qrExpiresAt);
          if (Number.isFinite(expiry.getTime())) $("pairing-hint").textContent += " Expires at " + expiry.toLocaleTimeString() + ".";
        }
        clearNotice("wa-notice");
      } catch (error) {
        notice("wa-notice", error.message || "Could not load WhatsApp status.", true);
      }
    }

    $("refresh").addEventListener("click", function () {
      refreshHealth();
      refreshWhatsApp();
    });
    $("copy").addEventListener("click", async function () {
      try {
        await navigator.clipboard.writeText(workerUrl);
        this.textContent = "Copied URL";
        setTimeout(() => { this.textContent = "Copy worker URL"; }, 1600);
      } catch {
        this.textContent = "Copy unavailable";
        setTimeout(() => { this.textContent = "Copy worker URL"; }, 1600);
      }
    });

    $("logout").addEventListener("click", async function () {
      this.disabled = true;
      try { await api("/admin/api/logout", { method: "POST" }); } catch {}
      window.location.replace("/login");
    });

    $("connect-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("wa-notice");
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
      this.disabled = true;
      try {
        await api("/admin/api/whatsapp/reconnect", {
          method: "POST",
          body: { phoneNumber: $("wa-phone").value.trim() },
        });
        notice("wa-notice", "Reconnect requested. The worker will resume using the saved credentials in Neon.", false);
        await refreshWhatsApp();
      } catch (error) {
        notice("wa-notice", error.message || "Reconnect could not start.", true);
      } finally {
        this.disabled = false;
      }
    });

    $("disconnect-button").addEventListener("click", async function () {
      if (!window.confirm("Disconnect WhatsApp and clear this saved session? You will need to pair the device again.")) return;
      this.disabled = true;
      try {
        await api("/admin/api/whatsapp/disconnect", {
          method: "POST",
          body: { phoneNumber: $("wa-phone").value.trim() },
        });
        currentConnection = null;
        notice("wa-notice", "WhatsApp disconnected and saved session credentials cleared from Neon.", false);
        await refreshWhatsApp();
      } catch (error) {
        notice("wa-notice", error.message || "Disconnect could not be completed.", true);
      } finally {
        this.disabled = false;
      }
    });

    $("wa-phone").addEventListener("change", refreshWhatsApp);
    $("provider-select").addEventListener("change", function () {
      const provider = providers.find((item) => item.id === this.value);
      setProviderForm(provider || null);
    });
    $("new-provider").addEventListener("click", function () {
      $("provider-select").value = "";
      setProviderForm(null);
      $("provider-name").focus();
    });
    $("provider-type").addEventListener("change", function () {
      const preset = PROVIDER_PRESETS[this.value];
      if (!editingProviderId && preset) {
        $("provider-name").value = preset.name;
        $("provider-url").value = preset.baseUrl;
        $("provider-model").value = preset.model;
      }
    });
    $("provider-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("provider-notice");
      $("save-provider").disabled = true;
      const body = {
        name: $("provider-name").value.trim(),
        providerType: $("provider-type").value,
        baseUrl: $("provider-url").value.trim(),
        defaultModel: $("provider-model").value.trim(),
        apiKey: $("provider-key").value,
        priority: Number($("provider-priority").value),
        enabled: $("provider-enabled").checked,
      };
      if (editingProviderId) body.id = editingProviderId;
      try {
        const data = await api("/admin/api/providers/save", { method: "POST", body });
        $("provider-key").value = "";
        notice("provider-notice", "Provider settings encrypted and saved to the shared Neon database.", false);
        await loadProviders(data.provider.id);
      } catch (error) {
        notice("provider-notice", error.message || "Provider settings could not be saved.", true);
      } finally {
        $("save-provider").disabled = false;
      }
    });

    refreshHealth();
    loadProviders();
    refreshWhatsApp();
    setInterval(refreshHealth, 10000);
    setInterval(refreshWhatsApp, 5000);
  </script>
</body>
</html>`;
