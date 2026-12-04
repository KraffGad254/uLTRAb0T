import dns from 'node:dns/promises';
import net from 'node:net';
import type { Pool } from 'pg';
import { decryptWorkerSecret } from './neon-auth-state.js';

let workerRoundRobin = 0;

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;
    const [a, b] = p;
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80');
}

export async function assertSafeAiProviderUrl(rawUrl: string): Promise<URL> {
  const u = new URL(rawUrl.trim());
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) {
    throw new Error('Provider URLs must use HTTPS and cannot contain credentials or query strings.');
  }
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local or internal hostnames are not allowed.');
  }
  if (net.isIP(host) && isPrivateIp(host)) {
    throw new Error('Private or loopback IP addresses are not allowed.');
  }
  const records: Array<{ address: string; family: number }> = await dns
    .lookup(host, { all: true })
    .catch(() => []);
  if (records.length === 0) {
    throw new Error('Could not resolve provider hostname.');
  }
  if (records.some((r) => isPrivateIp(r.address))) {
    throw new Error('Provider hostname resolved to a private or loopback address.');
  }
  return u;
}

export async function testSingleAiProvider(params: {
  name: string;
  providerType: string;
  baseUrl: string;
  defaultModel: string;
  apiKey: string;
  prompt?: string;
}): Promise<{
  ok: boolean;
  status: number;
  latencyMs: number;
  model: string;
  reply?: string;
  error?: string;
}> {
  const startedAt = Date.now();
  await assertSafeAiProviderUrl(params.baseUrl);
  const normalizedBase = params.baseUrl.trim().replace(/\/+$/, '');
  const chatCompletionsUrl = normalizedBase.endsWith('/chat/completions')
    ? normalizedBase
    : `${normalizedBase}/chat/completions`;
  const testPrompt =
    params.prompt?.trim() || 'Confirm you are online and state your model name in one brief sentence.';

  try {
    const res = await fetch(chatCompletionsUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
        'HTTP-Referer': 'https://ultimatebot.app',
        'X-Title': 'Ultimate Bot',
      },
      body: JSON.stringify({
        model: params.defaultModel,
        messages: [{ role: 'user', content: testPrompt }],
        max_tokens: 180,
      }),
      signal: AbortSignal.timeout(20_000),
    });

    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let parsedMsg = errText;
      try {
        const j = JSON.parse(errText) as { error?: { message?: string } | string; message?: string };
        if (typeof j.error === 'string') parsedMsg = j.error;
        else if (j.error && typeof j.error.message === 'string') parsedMsg = j.error.message;
        else if (typeof j.message === 'string') parsedMsg = j.message;
      } catch {
        // keep raw snippet
      }
      return {
        ok: false,
        status: res.status,
        latencyMs,
        model: params.defaultModel,
        error: `HTTP ${res.status}: ${(parsedMsg || 'Request rejected by provider').slice(0, 240)}`,
      };
    }

    const json = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const reply = json.choices?.[0]?.message?.content?.trim();
    if (!reply) {
      return {
        ok: false,
        status: res.status,
        latencyMs,
        model: json.model || params.defaultModel,
        error: 'Provider returned an empty response choice.',
      };
    }

    return {
      ok: true,
      status: res.status,
      latencyMs,
      model: json.model || params.defaultModel,
      reply,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - startedAt,
      model: params.defaultModel,
      error: err instanceof Error ? err.message : 'Network error calling AI provider.',
    };
  }
}

async function safeFetchPublicUrl(rawUrl: string): Promise<{
  url: string;
  contentType: string;
  title: string;
  excerpt: string;
  downloadLinks: Array<{ label: string; url: string }>;
} | null> {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
    if (net.isIP(host) && isPrivateIp(host)) return null;
    const records: Array<{ address: string; family: number }> = await dns
      .lookup(host, { all: true })
      .catch(() => []);
    if (records.length === 0 || records.some((r) => isPrivateIp(r.address))) return null;

    const res = await fetch(u.toString(), {
      redirect: 'manual',
      headers: { 'User-Agent': 'UltimateBot/1.0 (+https://ultimatebot.app)' },
      signal: AbortSignal.timeout(7000),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc) {
        return safeFetchPublicUrl(new URL(loc, u).toString());
      }
    }
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
    if (
      ct.startsWith('video/') ||
      ct.startsWith('audio/') ||
      ct.startsWith('image/') ||
      ct === 'application/pdf' ||
      ct === 'application/zip'
    ) {
      return {
        url: u.toString(),
        contentType: ct,
        title: u.pathname.split('/').pop() || 'Direct File',
        excerpt: `Direct downloadable ${ct} resource.`,
        downloadLinks: [{ label: `Download (${ct})`, url: u.toString() }],
      };
    }

    const html = (await res.text()).slice(0, 150_000);
    const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim() || u.hostname;
    const downloadLinks: Array<{ label: string; url: string }> = [];
    const hrefRegex = /href=["']([^"']+\.(?:mp4|mp3|wav|m4a|pdf|zip|png|jpg|jpeg|webp)(?:\?[^"']*)?)["']/gi;
    let m: RegExpExecArray | null;
    while ((m = hrefRegex.exec(html)) !== null && downloadLinks.length < 6) {
      try {
        const abs = new URL(m[1], u).toString();
        if (!downloadLinks.some((d) => d.url === abs)) {
          downloadLinks.push({ label: abs.split('?')[0].split('.').pop()?.toUpperCase() || 'File', url: abs });
        }
      } catch {
        // ignore invalid href
      }
    }

    const excerpt = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 900);

    return { url: u.toString(), contentType: ct, title, excerpt: excerpt || 'Page loaded cleanly.', downloadLinks };
  } catch {
    return null;
  }
}

async function quickSearch(query: string): Promise<string> {
  try {
    const res = await fetch(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return '';
    const data = (await res.json()) as { AbstractText?: string; RelatedTopics?: Array<{ Text?: string }> };
    const lines = [data.AbstractText, ...(data.RelatedTopics ?? []).slice(0, 3).map((t) => t.Text)].filter(Boolean);
    return lines.join('\n• ');
  } catch {
    return '';
  }
}

function selectRelevantKnowledge(
  docs: Array<{ title: string; doc_type: string; content_text: string }>,
  query: string,
  maxChars = 6500
): string {
  if (docs.length === 0) return '';
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 3);

  const scored = docs.map((d) => {
    const hay = `${d.title} ${d.content_text}`.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (hay.includes(term)) score += 1;
    }
    return { doc: d, score };
  });

  scored.sort((a, b) => b.score - a.score);

  let out = '';
  let budget = maxChars;
  for (const { doc } of scored) {
    if (budget <= 0) break;
    const chunk = doc.content_text.slice(0, Math.min(2200, budget));
    out += `\n### [${doc.doc_type.toUpperCase()}] ${doc.title}\n${chunk}`;
    budget -= chunk.length;
  }
  return out.trim();
}

export async function generateClientAiReply(
  pool: Pool,
  params: { userId: string; sessionId: string; remoteJid: string; messageId: string; text: string }
): Promise<string | null> {
  const isGroup = params.remoteJid.endsWith('@g.us');

  const userRes = await pool.query<{ role: string; status: string }>(
    `SELECT role, status FROM users WHERE id = $1 LIMIT 1`,
    [params.userId]
  );
  const userRow = userRes.rows[0];
  if (!userRow || userRow.status !== 'active') return null;

  const cfgRes = await pool.query<{
    bot_name: string;
    persona_preset: string | null;
    system_prompt: string;
    tone: string;
    language: string | null;
    response_length: string | null;
    signature: string | null;
    command_prefix: string | null;
    enable_web_search: boolean | null;
    enable_url_download: boolean | null;
    enable_group_replies: boolean | null;
    auto_reply_enabled: boolean;
    emergency_stop: boolean;
    max_history_messages: number;
    model_id: string | null;
  }>(`SELECT * FROM bot_personalities WHERE user_id = $1 LIMIT 1`, [params.userId]);
  const cfg = cfgRes.rows[0];
  if (!cfg || !cfg.auto_reply_enabled || cfg.emergency_stop) return null;
  if (isGroup && !cfg.enable_group_replies) return null;

  const subRes = await pool.query<{
    status: string;
    trial_ends_at: Date | null;
    current_period_end: Date | null;
  }>(`SELECT status, trial_ends_at, current_period_end FROM subscriptions WHERE user_id = $1 LIMIT 1`, [
    params.userId,
  ]);
  const sub = subRes.rows[0];
  const now = Date.now();
  const allowed =
    userRow.role === 'admin' ||
    (sub?.status === 'trialing' && sub.trial_ends_at && sub.trial_ends_at.getTime() > now) ||
    (sub?.status === 'active' && sub.current_period_end && sub.current_period_end.getTime() > now);
  if (!allowed) return null;

  const dedup = await pool.query(
    `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
     VALUES ($1, $2, $3, $4, 'inbound', $5)
     ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING
     RETURNING id`,
    [params.userId, params.sessionId, params.remoteJid, params.messageId, params.text]
  );
  if (dedup.rowCount === 0) return null;

  const prefix = cfg.command_prefix || '!';
  const raw = params.text.trim();
  const lower = raw.toLowerCase();

  if (lower === `${prefix}help` || lower === '/help' || lower === '!commands') {
    return [
      `*${cfg.bot_name}* — Available Commands:`,
      cfg.enable_web_search !== false ? `• *${prefix}search <topic>* — Search the web live` : null,
      cfg.enable_url_download !== false ? `• *${prefix}dl <url>* — Inspect & extract downloads from a link` : null,
      `• *${prefix}persona* — View active assistant personality`,
      `• Or simply chat naturally for instant AI replies.`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  if (lower === `${prefix}persona`) {
    return `*${cfg.bot_name}*\nPreset: ${cfg.persona_preset || 'smart_assistant'}\nTone: ${cfg.tone}\nLanguage: ${cfg.language || 'Auto-detect'}`;
  }

  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let extraContext = '';
  const dlMatch = raw.match(new RegExp(`^(?:${escapedPrefix}(?:dl|download|fetch|link)|\\/dl)\\s+(https?:\\/\\/\\S+)`, 'i'));
  const inlineUrlMatch = !dlMatch ? raw.match(/(https?:\/\/[^\s]+)/i) : null;
  const targetUrl = dlMatch?.[1] || (cfg.enable_url_download !== false && inlineUrlMatch ? inlineUrlMatch[1] : null);

  if (targetUrl && cfg.enable_url_download !== false) {
    const info = await safeFetchPublicUrl(targetUrl);
    if (info) {
      if (dlMatch) {
        const fastReply = [
          `*${info.title}*`,
          info.excerpt.slice(0, 320),
          info.downloadLinks.length > 0
            ? `\n*Download Links:*\n${info.downloadLinks.map((d) => `• ${d.label}: ${d.url}`).join('\n')}`
            : '\nNo direct downloadable file links found on this page.',
        ].join('\n');
        return cfg.signature ? `${fastReply}\n\n${cfg.signature}` : fastReply;
      }
      extraContext += `\n[LINK CONTENT]\nTitle: ${info.title}\nSummary: ${info.excerpt}`;
    } else if (dlMatch) {
      return 'Unable to inspect that link right now. Please verify it is a public http:// or https:// URL.';
    }
  }

  const searchMatch = raw.match(new RegExp(`^(?:${escapedPrefix}search|${escapedPrefix}find|\\/search)\\s+(.+)`, 'i'));
  if (
    cfg.enable_web_search !== false &&
    (searchMatch || /\b(latest|today|current|news|weather|price of|exchange rate|202[5-9])\b/i.test(raw))
  ) {
    const found = await quickSearch(searchMatch?.[1] || raw);
    if (found) extraContext += `\n[LIVE SEARCH]\n${found}`;
  }

  const docsRes = await pool
    .query<{ title: string; doc_type: string; content_text: string }>(
      `SELECT title, doc_type, content_text
       FROM bot_knowledge_docs
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 12`,
      [params.userId]
    )
    .catch(() => ({ rows: [] as Array<{ title: string; doc_type: string; content_text: string }> }));

  const knowledgeContext = selectRelevantKnowledge(docsRes.rows, raw, 6500);

  const providersRes = await pool.query<{
    id: string;
    name: string;
    provider_type: string;
    base_url: string;
    encrypted_api_key: string;
    default_model: string;
    priority: number;
  }>(
    `SELECT id, name, provider_type, base_url, encrypted_api_key, default_model, priority
     FROM ai_providers
     WHERE enabled = true
     ORDER BY priority ASC`
  );

  // Fetch prior turns excluding current messageId, then append current user turn once
  const histRes = await pool.query<{ direction: string; content: string }>(
    `SELECT direction, content
     FROM bot_messages
     WHERE user_id = $1 AND remote_jid = $2 AND wa_message_id <> $3
     ORDER BY created_at DESC
     LIMIT $4`,
    [params.userId, params.remoteJid, params.messageId, cfg.max_history_messages || 12]
  );
  const history = histRes.rows.reverse().map((r) => ({
    role: r.direction === 'inbound' ? ('user' as const) : ('assistant' as const),
    content: r.content,
  }));

  const lengthGuide =
    cfg.response_length === 'concise'
      ? 'Keep replies very short (1-3 crisp sentences).'
      : cfg.response_length === 'detailed'
        ? 'Provide thorough, well-structured answers with clear bullet points.'
        : 'Keep replies balanced, readable, and WhatsApp-friendly.';

  const systemContent = [
    `Bot Name: ${cfg.bot_name}`,
    `Persona Style: ${cfg.persona_preset || 'smart_assistant'} (${cfg.tone} tone)`,
    `Language Preference: ${cfg.language || 'Auto-detect'}`,
    lengthGuide,
    `Instructions:\n${cfg.system_prompt}`,
    knowledgeContext
      ? `\nUploaded Training Knowledge (PDFs, Code & Docs — prioritize these exact facts when relevant):\n${knowledgeContext}`
      : '',
    extraContext ? `\nLive Tool Context (use this grounded data accurately):\n${extraContext}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const messages = [{ role: 'system' as const, content: systemContent }, ...history, { role: 'user' as const, content: raw }];

  if (providersRes.rows.length > 0) {
    let preferredProviderId: string | null = null;
    if (cfg.model_id && cfg.model_id !== 'auto') {
      const modRes = await pool
        .query<{ provider_id: string | null }>(
          `SELECT provider_id::text AS provider_id FROM ai_models WHERE id::text = $1 LIMIT 1`,
          [cfg.model_id]
        )
        .catch(() => ({ rows: [] as Array<{ provider_id: string | null }> }));
      preferredProviderId = modRes.rows[0]?.provider_id ?? null;
    }

    const ordered = providersRes.rows;
    const startIdx = workerRoundRobin % ordered.length;
    workerRoundRobin = (workerRoundRobin + 1) % 100_000;
    let candidates = [...ordered.slice(startIdx), ...ordered.slice(0, startIdx)];
    if (!preferredProviderId && cfg.model_id && cfg.model_id !== 'auto') {
      const exactModelMatch =
        candidates.find((p) => p.default_model === cfg.model_id && Boolean(p.encrypted_api_key)) ||
        candidates.find((p) => p.default_model === cfg.model_id);
      if (exactModelMatch) {
        preferredProviderId = exactModelMatch.id;
      } else if (cfg.model_id.includes('/')) {
        const orMatch =
          candidates.find((p) => p.provider_type === 'openrouter' && Boolean(p.encrypted_api_key)) ||
          candidates.find((p) => p.provider_type === 'openrouter');
        if (orMatch) preferredProviderId = orMatch.id;
      }
    }
    if (preferredProviderId) {
      const pref = candidates.find((p) => p.id === preferredProviderId);
      if (pref) candidates = [pref, ...candidates.filter((p) => p.id !== pref.id)];
    }

    for (const p of candidates) {
      try {
        if (!p.encrypted_api_key) continue;
        const apiKey = decryptWorkerSecret(p.encrypted_api_key);
        if (!apiKey) continue;

        const model =
          (preferredProviderId === p.id || (p.provider_type === 'openrouter' && Boolean(cfg.model_id?.includes('/')))) &&
          cfg.model_id &&
          cfg.model_id !== 'auto'
            ? cfg.model_id
            : p.default_model;

        const normalizedBase = p.base_url.replace(/\/+$/, '');
        const chatCompletionsUrl = normalizedBase.endsWith('/chat/completions')
          ? normalizedBase
          : `${normalizedBase}/chat/completions`;

        const res = await fetch(chatCompletionsUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'HTTP-Referer': 'https://ultimatebot.app',
            'X-Title': 'Ultimate Bot',
          },
          body: JSON.stringify({ model, messages }),
          signal: AbortSignal.timeout(25_000),
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          console.warn(`[Worker AI] Provider ${p.name} returned HTTP ${res.status}: ${errText.slice(0, 180)}`);
          continue;
        }

        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        let reply = json.choices?.[0]?.message?.content?.trim();
        if (!reply) continue;

        if (cfg.signature && !reply.endsWith(cfg.signature)) {
          reply = `${reply}\n\n${cfg.signature}`;
        }

        if (json.usage) {
          await pool.query(
            `INSERT INTO ai_usage (user_id, provider_id, model_id, prompt_tokens, completion_tokens, total_tokens)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              params.userId,
              p.id,
              model,
              json.usage.prompt_tokens ?? 0,
              json.usage.completion_tokens ?? 0,
              json.usage.total_tokens ?? 0,
            ]
          );
        }
        return reply;
      } catch (err) {
        console.warn(`[Worker AI] Provider ${p.name} error:`, err instanceof Error ? err.message : err);
        continue;
      }
    }
  }

  return null;
}

export async function runBotDryRunTest(
  pool: Pool,
  params: { phoneCandidates?: string[]; message: string }
): Promise<{
  ok: boolean;
  mode: 'command' | 'ai' | 'none';
  reply?: string;
  providerName?: string;
  model?: string;
  latencyMs: number;
  warning?: string;
  error?: string;
  attempts: Array<{ name: string; model: string; ok: boolean; latencyMs: number; error?: string }>;
}> {
  const startedAt = Date.now();
  const raw = params.message.trim();
  const lower = raw.toLowerCase();
  const attempts: Array<{ name: string; model: string; ok: boolean; latencyMs: number; error?: string }> = [];

  let userId: string | null = null;
  if (params.phoneCandidates && params.phoneCandidates.length > 0) {
    const userRes = await pool.query<{ id: string }>(
      `SELECT id::text AS id
       FROM users
       WHERE status = 'active'
         AND regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = ANY($1::text[])
       ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, created_at ASC
       LIMIT 1`,
      [params.phoneCandidates]
    );
    userId = userRes.rows[0]?.id ?? null;
  }
  if (!userId) {
    const adminRes = await pool.query<{ id: string }>(
      `SELECT id::text AS id
       FROM users
       WHERE role = 'admin' AND status = 'active'
       ORDER BY created_at ASC
       LIMIT 1`
    );
    userId = adminRes.rows[0]?.id ?? null;
  }

  let cfg: {
    bot_name: string;
    persona_preset: string | null;
    system_prompt: string;
    tone: string;
    language: string | null;
    response_length: string | null;
    signature: string | null;
    command_prefix: string | null;
    enable_web_search: boolean | null;
    enable_url_download: boolean | null;
    auto_reply_enabled: boolean;
    emergency_stop: boolean;
    model_id: string | null;
  } = {
    bot_name: 'Ultimate Bot',
    persona_preset: 'smart_assistant',
    system_prompt: 'You are a helpful WhatsApp AI assistant. Keep answers clear, accurate, and concise.',
    tone: 'friendly',
    language: 'Auto-detect',
    response_length: 'balanced',
    signature: null,
    command_prefix: '!',
    enable_web_search: true,
    enable_url_download: true,
    auto_reply_enabled: true,
    emergency_stop: false,
    model_id: null,
  };

  let warning: string | undefined;
  if (userId) {
    const cfgRes = await pool.query<typeof cfg>(
      `SELECT bot_name, persona_preset, system_prompt, tone, language, response_length, signature,
              command_prefix, enable_web_search, enable_url_download, auto_reply_enabled, emergency_stop, model_id
       FROM bot_personalities WHERE user_id = $1 LIMIT 1`,
      [userId]
    );
    if (cfgRes.rows[0]) {
      cfg = cfgRes.rows[0];
      if (cfg.emergency_stop) {
        warning = 'Emergency stop is ON in bot_personalities (dry-run ran anyway).';
      } else if (!cfg.auto_reply_enabled) {
        warning = 'Auto-reply is currently paused in bot_personalities (dry-run ran anyway).';
      }
    }
  }

  const prefix = cfg.command_prefix || '!';
  if (lower === `${prefix}help` || lower === '/help' || lower === '!commands') {
    const reply = [
      `*${cfg.bot_name}* — Available Commands:`,
      cfg.enable_web_search !== false ? `• *${prefix}search <topic>* — Search the web live` : null,
      cfg.enable_url_download !== false ? `• *${prefix}dl <url>* — Inspect & extract downloads from a link` : null,
      `• *${prefix}persona* — View active assistant personality`,
      `• Or simply chat naturally for instant AI replies.`,
    ]
      .filter(Boolean)
      .join('\n');
    return { ok: true, mode: 'command', reply, latencyMs: Date.now() - startedAt, warning, attempts };
  }

  if (lower === `${prefix}persona`) {
    const reply = `*${cfg.bot_name}*\nPreset: ${cfg.persona_preset || 'smart_assistant'}\nTone: ${cfg.tone}\nLanguage: ${cfg.language || 'Auto-detect'}`;
    return { ok: true, mode: 'command', reply, latencyMs: Date.now() - startedAt, warning, attempts };
  }

  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let extraContext = '';
  const dlMatch = raw.match(new RegExp(`^(?:${escapedPrefix}(?:dl|download|fetch|link)|\\/dl)\\s+(https?:\\/\\/\\S+)`, 'i'));
  const inlineUrlMatch = !dlMatch ? raw.match(/(https?:\/\/[^\s]+)/i) : null;
  const targetUrl = dlMatch?.[1] || (cfg.enable_url_download !== false && inlineUrlMatch ? inlineUrlMatch[1] : null);

  if (targetUrl && cfg.enable_url_download !== false) {
    const info = await safeFetchPublicUrl(targetUrl);
    if (info) {
      if (dlMatch) {
        const fastReply = [
          `*${info.title}*`,
          info.excerpt.slice(0, 320),
          info.downloadLinks.length > 0
            ? `\n*Download Links:*\n${info.downloadLinks.map((d) => `• ${d.label}: ${d.url}`).join('\n')}`
            : '\nNo direct downloadable file links found on this page.',
        ].join('\n');
        return {
          ok: true,
          mode: 'command',
          reply: cfg.signature ? `${fastReply}\n\n${cfg.signature}` : fastReply,
          latencyMs: Date.now() - startedAt,
          warning,
          attempts,
        };
      }
      extraContext += `\n[LINK CONTENT]\nTitle: ${info.title}\nSummary: ${info.excerpt}`;
    } else if (dlMatch) {
      return {
        ok: false,
        mode: 'command',
        error: 'Unable to inspect that link right now. Please verify it is a public http:// or https:// URL.',
        latencyMs: Date.now() - startedAt,
        warning,
        attempts,
      };
    }
  }

  const searchMatch = raw.match(new RegExp(`^(?:${escapedPrefix}search|${escapedPrefix}find|\\/search)\\s+(.+)`, 'i'));
  if (
    cfg.enable_web_search !== false &&
    (searchMatch || /\b(latest|today|current|news|weather|price of|exchange rate|202[5-9])\b/i.test(raw))
  ) {
    const found = await quickSearch(searchMatch?.[1] || raw);
    if (found) extraContext += `\n[LIVE SEARCH]\n${found}`;
  }

  let knowledgeContext = '';
  if (userId) {
    const docsRes = await pool
      .query<{ title: string; doc_type: string; content_text: string }>(
        `SELECT title, doc_type, content_text FROM bot_knowledge_docs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 12`,
        [userId]
      )
      .catch(() => ({ rows: [] as Array<{ title: string; doc_type: string; content_text: string }> }));
    knowledgeContext = selectRelevantKnowledge(docsRes.rows, raw, 6500);
  }

  const providersRes = await pool.query<{
    id: string;
    name: string;
    provider_type: string;
    base_url: string;
    encrypted_api_key: string;
    default_model: string;
    priority: number;
  }>(
    `SELECT id, name, provider_type, base_url, encrypted_api_key, default_model, priority
     FROM ai_providers
     WHERE enabled = true
     ORDER BY priority ASC, name ASC`
  );

  if (providersRes.rows.length === 0) {
    return {
      ok: false,
      mode: 'none',
      error: 'No enabled AI workers found. Enable at least one AI worker with an API key first.',
      latencyMs: Date.now() - startedAt,
      warning,
      attempts,
    };
  }

  let preferredProviderId: string | null = null;
  if (cfg.model_id && cfg.model_id !== 'auto') {
    const modRes = await pool
      .query<{ provider_id: string | null }>(
        `SELECT provider_id::text AS provider_id FROM ai_models WHERE id::text = $1 LIMIT 1`,
        [cfg.model_id]
      )
      .catch(() => ({ rows: [] as Array<{ provider_id: string | null }> }));
    preferredProviderId = modRes.rows[0]?.provider_id ?? null;
  }

  let candidates = [...providersRes.rows];
  if (!preferredProviderId && cfg.model_id && cfg.model_id !== 'auto') {
    const exactMatch =
      candidates.find((p) => p.default_model === cfg.model_id && Boolean(p.encrypted_api_key)) ||
      candidates.find((p) => p.default_model === cfg.model_id);
    if (exactMatch) {
      preferredProviderId = exactMatch.id;
    } else if (cfg.model_id.includes('/')) {
      const orMatch =
        candidates.find((p) => p.provider_type === 'openrouter' && Boolean(p.encrypted_api_key)) ||
        candidates.find((p) => p.provider_type === 'openrouter');
      if (orMatch) preferredProviderId = orMatch.id;
    }
  }
  if (preferredProviderId) {
    const pref = candidates.find((p) => p.id === preferredProviderId);
    if (pref) candidates = [pref, ...candidates.filter((p) => p.id !== pref.id)];
  }

  const lengthGuide =
    cfg.response_length === 'concise'
      ? 'Keep replies very short (1-3 crisp sentences).'
      : cfg.response_length === 'detailed'
        ? 'Provide thorough, well-structured answers with clear bullet points.'
        : 'Keep replies balanced, readable, and WhatsApp-friendly.';

  const systemContent = [
    `Bot Name: ${cfg.bot_name}`,
    `Persona Style: ${cfg.persona_preset || 'smart_assistant'} (${cfg.tone} tone)`,
    `Language Preference: ${cfg.language || 'Auto-detect'}`,
    lengthGuide,
    `Instructions:\n${cfg.system_prompt}`,
    knowledgeContext ? `\nUploaded Training Knowledge:\n${knowledgeContext}` : '',
    extraContext ? `\nLive Tool Context:\n${extraContext}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const messages = [{ role: 'system' as const, content: systemContent }, { role: 'user' as const, content: raw }];

  for (const p of candidates) {
    const model =
      (preferredProviderId === p.id || (p.provider_type === 'openrouter' && Boolean(cfg.model_id?.includes('/')))) &&
      cfg.model_id &&
      cfg.model_id !== 'auto'
        ? cfg.model_id
        : p.default_model;
    const t0 = Date.now();
    if (!p.encrypted_api_key) {
      attempts.push({ name: p.name, model, ok: false, latencyMs: 0, error: 'Missing API key' });
      continue;
    }
    let apiKey = '';
    try {
      apiKey = decryptWorkerSecret(p.encrypted_api_key);
    } catch {
      attempts.push({ name: p.name, model, ok: false, latencyMs: 0, error: 'Cannot decrypt API key' });
      continue;
    }
    if (!apiKey) {
      attempts.push({ name: p.name, model, ok: false, latencyMs: 0, error: 'Empty API key' });
      continue;
    }

    try {
      await assertSafeAiProviderUrl(p.base_url);
      const normalizedBase = p.base_url.trim().replace(/\/+$/, '');
      const chatCompletionsUrl = normalizedBase.endsWith('/chat/completions')
        ? normalizedBase
        : `${normalizedBase}/chat/completions`;
      const res = await fetch(chatCompletionsUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'HTTP-Referer': 'https://ultimatebot.app',
          'X-Title': 'Ultimate Bot',
        },
        body: JSON.stringify({ model, messages, max_tokens: 400 }),
        signal: AbortSignal.timeout(25_000),
      });
      const stepMs = Date.now() - t0;
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        attempts.push({
          name: p.name,
          model,
          ok: false,
          latencyMs: stepMs,
          error: `HTTP ${res.status}: ${errText.slice(0, 140)}`,
        });
        continue;
      }
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      let reply = json.choices?.[0]?.message?.content?.trim();
      if (!reply) {
        attempts.push({ name: p.name, model, ok: false, latencyMs: stepMs, error: 'Empty response' });
        continue;
      }
      if (cfg.signature && !reply.endsWith(cfg.signature)) {
        reply = `${reply}\n\n${cfg.signature}`;
      }
      attempts.push({ name: p.name, model, ok: true, latencyMs: stepMs });
      return {
        ok: true,
        mode: 'ai',
        reply,
        providerName: p.name,
        model,
        latencyMs: Date.now() - startedAt,
        warning,
        attempts,
      };
    } catch (err) {
      attempts.push({
        name: p.name,
        model,
        ok: false,
        latencyMs: Date.now() - t0,
        error: err instanceof Error ? err.message : 'Request failed',
      });
    }
  }

  return {
    ok: false,
    mode: 'ai',
    error: 'All enabled AI workers failed or have no API key yet.',
    latencyMs: Date.now() - startedAt,
    warning,
    attempts,
  };
}
