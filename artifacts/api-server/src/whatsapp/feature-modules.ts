import type { Pool } from 'pg';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { downloadMediaMessage, jidNormalizedUser } from '@whiskeysockets/baileys';
import pino from 'pino';
import { resolveLogLevel } from '../lib/logger.js';
import { resolveEnvApiKeyForProvider } from './ai-router.js';
import { decryptWorkerSecret } from './neon-auth-state.js';
import { formatIdentityDisplay, isLidIdentifier, normalizePhoneJid, resolveIdentity } from './identity-resolver.js';
import {
  addGroupWarning,
  createScheduledMessage,
  getGroupWarnings,
  getUserBotSettings,
  listScheduledMessages,
  resetGroupWarnings,
  updateUserBotSettings,
} from './user-settings.js';
import { parseReminderCommand, sanitizeShortText } from './behavior-store.js';
import { getGlobalFeatureFlags } from './feature-flags.js';

const logger = pino({ level: resolveLogLevel() });
const groupFloodWindow = new Map<string, number[]>();

// Safe recursive-descent math expression evaluator (no eval/Function)
export function evaluateMathExpression(expr: string): { ok: true; value: string } | { ok: false; error: string } {
  const input = expr.replace(/\s+/g, '').slice(0, 180);
  if (!input) return { ok: false, error: 'Enter a mathematical expression (e.g. .calc (15*8)+sqrt(144)).' };

  type Tok = { type: 'num'; val: number } | { type: 'op'; val: string } | { type: 'id'; val: string };
  const tokens: Tok[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let j = i;
      let dots = 0;
      while (j < input.length && ((input[j] >= '0' && input[j] <= '9') || input[j] === '.')) {
        if (input[j] === '.') dots += 1;
        j += 1;
      }
      if (dots > 1) return { ok: false, error: 'Invalid number formatting.' };
      const num = Number(input.slice(i, j));
      if (!Number.isFinite(num)) return { ok: false, error: 'Invalid number.' };
      tokens.push({ type: 'num', val: num });
      i = j;
      continue;
    }
    if (/[+\-*/%^()]/.test(ch)) {
      tokens.push({ type: 'op', val: ch });
      i += 1;
      continue;
    }
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
      let j = i;
      while (j < input.length && /[a-zA-Z]/.test(input[j])) j += 1;
      tokens.push({ type: 'id', val: input.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }
    return { ok: false, error: `Unsupported character "${ch}" in expression.` };
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseExpr = (): number => {
    let left = parseTerm();
    while (peek()?.type === 'op' && (peek()!.val === '+' || peek()!.val === '-')) {
      const op = (consume() as { type: 'op'; val: string }).val;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parsePower();
    while (peek()?.type === 'op' && (peek()!.val === '*' || peek()!.val === '/' || peek()!.val === '%')) {
      const op = (consume() as { type: 'op'; val: string }).val;
      const right = parsePower();
      if ((op === '/' || op === '%') && right === 0) throw new Error('Division by zero');
      left = op === '*' ? left * right : op === '/' ? left / right : left % right;
    }
    return left;
  };

  const parsePower = (): number => {
    const base = parseUnary();
    if (peek()?.type === 'op' && peek()!.val === '^') {
      consume();
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  };

  const parseUnary = (): number => {
    if (peek()?.type === 'op' && peek()!.val === '-') {
      consume();
      return -parseUnary();
    }
    if (peek()?.type === 'op' && peek()!.val === '+') {
      consume();
      return parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const t = peek();
    if (!t) throw new Error('Unexpected end of expression');
    if (t.type === 'num') {
      consume();
      return t.val;
    }
    if (t.type === 'id') {
      consume();
      if (t.val === 'pi') return Math.PI;
      if (t.val === 'e') return Math.E;
      if (peek()?.type === 'op' && peek()!.val === '(') {
        consume();
        const arg = parseExpr();
        if (peek()?.type !== 'op' || peek()!.val !== ')') throw new Error('Missing closing parenthesis');
        consume();
        if (t.val === 'sqrt') return Math.sqrt(arg);
        if (t.val === 'abs') return Math.abs(arg);
        if (t.val === 'round') return Math.round(arg);
        if (t.val === 'floor') return Math.floor(arg);
        if (t.val === 'ceil') return Math.ceil(arg);
        if (t.val === 'sin') return Math.sin(arg);
        if (t.val === 'cos') return Math.cos(arg);
        if (t.val === 'tan') return Math.tan(arg);
        if (t.val === 'log') return Math.log10(arg);
        if (t.val === 'ln') return Math.log(arg);
      }
      throw new Error(`Unknown identifier "${t.val}"`);
    }
    if (t.type === 'op' && t.val === '(') {
      consume();
      const val = parseExpr();
      if (peek()?.type !== 'op' || peek()!.val !== ')') throw new Error('Missing closing parenthesis');
      consume();
      return val;
    }
    throw new Error('Invalid syntax');
  };

  try {
    const result = parseExpr();
    if (pos !== tokens.length || !Number.isFinite(result)) {
      return { ok: false, error: 'Could not evaluate that expression.' };
    }
    const formatted = Number.isInteger(result) ? String(result) : Number(result.toFixed(6)).toString();
    return { ok: true, value: formatted };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid expression' };
  }
}

export async function fetchWeatherReport(city: string): Promise<string> {
  const cleanCity = sanitizeShortText(city, 80);
  if (!cleanCity) return 'Provide a city name (e.g. *.weather Nairobi*).';

  try {
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cleanCity)}&count=1&language=en&format=json`,
      { signal: AbortSignal.timeout(8_000) }
    );
    if (!geoRes.ok) return 'Weather lookup service is temporarily unavailable.';
    const geo = (await geoRes.json()) as {
      results?: Array<{ name: string; country?: string; latitude: number; longitude: number; timezone?: string }>;
    };
    const place = geo.results?.[0];
    if (!place) return `Could not find a city matching "${cleanCity}".`;

    const wxRes = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`,
      { signal: AbortSignal.timeout(8_000) }
    );
    if (!wxRes.ok) return 'Weather forecast service is temporarily unavailable.';
    const wx = (await wxRes.json()) as {
      current?: {
        temperature_2m?: number;
        apparent_temperature?: number;
        relative_humidity_2m?: number;
        wind_speed_10m?: number;
        weather_code?: number;
      };
      daily?: {
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
      };
    };

    const cur = wx.current;
    if (!cur) return 'Forecast data is currently unavailable for that location.';
    const code = Number(cur.weather_code ?? 0);
    const cond =
      code === 0
        ? 'Clear sky'
        : code <= 3
          ? 'Partly cloudy'
          : code <= 48
            ? 'Foggy'
            : code <= 67
              ? 'Rain'
              : code <= 77
                ? 'Snow'
                : code <= 82
                  ? 'Rain showers'
                  : 'Thunderstorm';

    const hi = wx.daily?.temperature_2m_max?.[0];
    const lo = wx.daily?.temperature_2m_min?.[0];
    const hiLo = hi !== undefined && lo !== undefined ? `\n• High / Low: ${hi}°C / ${lo}°C` : '';
    return [
      `🌤️ *Weather — ${place.name}${place.country ? `, ${place.country}` : ''}*`,
      `• Condition: ${cond}`,
      `• Temperature: ${cur.temperature_2m ?? '?'}°C (feels like ${cur.apparent_temperature ?? '?'}°C)${hiLo}`,
      `• Humidity: ${cur.relative_humidity_2m ?? '?'}% · Wind: ${cur.wind_speed_10m ?? '?'} km/h`,
    ].join('\n');
  } catch {
    return 'Unable to reach weather service right now. Try again shortly.';
  }
}

export async function translateText(pool: Pool, targetLang: string, text: string): Promise<string> {
  const cleanLang = sanitizeShortText(targetLang, 30);
  const cleanText = sanitizeShortText(text, 900);
  if (!cleanLang || !cleanText) {
    return 'Usage: *.tr <language> <text>* (example: *.tr es Good morning friend*)';
  }

  // Try configured active LLM first for natural high-accuracy translation
  const provRes = await pool
    .query<{ base_url: string; default_model: string; provider_type: string; encrypted_api_key: string }>(
      `SELECT base_url, default_model, provider_type, encrypted_api_key
       FROM ai_providers WHERE enabled = true ORDER BY priority ASC LIMIT 2`
    )
    .catch(() => ({ rows: [] as Array<{ base_url: string; default_model: string; provider_type: string; encrypted_api_key: string }> }));

  for (const p of provRes.rows) {
    let key = '';
    try {
      key = p.encrypted_api_key ? decryptWorkerSecret(p.encrypted_api_key) : '';
    } catch {
      key = '';
    }
    if (!key) key = resolveEnvApiKeyForProvider(p.provider_type);
    if (!key) continue;

    try {
      const base = p.base_url.trim().replace(/\/+$/, '');
      const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: p.default_model,
          max_tokens: 350,
          messages: [
            {
              role: 'system',
              content: `Translate the user's text accurately into ${cleanLang}. Reply with ONLY the translated text.`,
            },
            { role: 'user', content: cleanText },
          ],
        }),
        signal: AbortSignal.timeout(12_000),
      });
      if (res.ok) {
        const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const out = json.choices?.[0]?.message?.content?.trim();
        if (out) return `🌐 *${cleanLang}:*\n${out}`;
      }
    } catch {
      // try next
    }
  }

  // Public MyMemory fallback when ISO 2-letter target code is provided
  if (/^[a-z]{2}(?:-[a-z]{2})?$/i.test(cleanLang)) {
    try {
      const mm = await fetch(
        `https://api.mymemory.translated.net/get?q=${encodeURIComponent(cleanText)}&langpair=en|${encodeURIComponent(cleanLang.toLowerCase())}`,
        { signal: AbortSignal.timeout(8_000) }
      );
      if (mm.ok) {
        const json = (await mm.json()) as { responseData?: { translatedText?: string } };
        const translated = json.responseData?.translatedText?.trim();
        if (translated) return `🌐 *${cleanLang}:*\n${translated}`;
      }
    } catch {
      // ignore
    }
  }

  return 'Translation requires an active AI worker key or a 2-letter language code (e.g. *.tr es hello*).';
}

export async function createStickerReply(params: {
  sock: WASocket;
  sessionId: string;
  remoteJid: string;
  rawMessage: WAMessage;
  quotedMessage?: WAMessage;
}): Promise<{ ok: boolean; error?: string }> {
  const m = params.rawMessage.message;
  const hasDirectImage = Boolean(m?.imageMessage || m?.stickerMessage);
  const quotedImg = m?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage;
  const targetMsg = hasDirectImage
    ? params.rawMessage
    : quotedImg
      ? ({
          key: {
            remoteJid: params.remoteJid,
            id: m?.extendedTextMessage?.contextInfo?.stanzaId || `q_${Date.now()}`,
            fromMe: false,
          },
          message: { imageMessage: quotedImg },
        } as WAMessage)
      : params.quotedMessage;

  if (!targetMsg) {
    return { ok: false, error: 'Send or reply to an image with *.sticker* to convert it into a WhatsApp sticker.' };
  }
  try {
    const buf = await downloadMediaMessage(
      targetMsg,
      'buffer',
      {},
      {
        logger: logger.child({ sessionId: params.sessionId }, { level: 'fatal' }),
        reuploadRequest: params.sock.updateMediaMessage,
      }
    );
    if (!buf || buf.length === 0 || buf.length > 4 * 1024 * 1024) {
      return { ok: false, error: 'Image must be non-empty and under 4MB to create a sticker.' };
    }
    await params.sock.sendMessage(params.remoteJid, { sticker: buf }, { quoted: params.rawMessage });
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not process image into sticker. Send a standard JPEG/PNG/WebP image.' };
  }
}

async function isParticipantGroupAdmin(sock: WASocket, groupJid: string, participantJids: string[]): Promise<boolean> {
  try {
    const meta = await sock.groupMetadata(groupJid);
    const wanted = new Set(participantJids.map((j) => j.split(':')[0].split('@')[0]));
    return meta.participants.some((p) => {
      if (p.admin !== 'admin' && p.admin !== 'superadmin') return false;
      const pBare = p.id.split(':')[0].split('@')[0];
      const lidBare = typeof p.lid === 'string' ? p.lid.split(':')[0].split('@')[0] : '';
      const pnBare = typeof p.phoneNumber === 'string' ? p.phoneNumber.split(':')[0].split('@')[0] : '';
      return wanted.has(pBare) || (lidBare && wanted.has(lidBare)) || (pnBare && wanted.has(pnBare));
    });
  } catch {
    return false;
  }
}

export async function handleGroupCommand(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    remoteJid: string;
    senderJid: string;
    isOwner: boolean;
    rawMessage: WAMessage;
    command: string;
    argsText: string;
    prefix: string;
  }
): Promise<string> {
  if (!params.remoteJid.endsWith('@g.us')) {
    return 'Group management commands can only be used inside a WhatsApp group.';
  }

  const [globalFlags, settings] = await Promise.all([
    getGlobalFeatureFlags(pool),
    getUserBotSettings(pool, params.userId),
  ]);
  if (globalFlags.maintenanceMode && !params.isOwner) {
    return '';
  }
  if (!globalFlags.groupManagementEnabled) {
    return 'Group management is currently disabled by administrator.';
  }
  if (!settings.groupManagementEnabled) {
    return `Group management is currently disabled in Bot Settings (*${params.prefix}menu* → 8).`;
  }

  const meta = await params.sock.groupMetadata(params.remoteJid);
  const senderKeys = [params.senderJid];
  const isSenderAuthorized = params.isOwner || (await isParticipantGroupAdmin(params.sock, params.remoteJid, senderKeys));

  if (params.command === 'group' || params.command === 'groupinfo') {
    const admins = meta.participants.filter((p) => p.admin === 'admin' || p.admin === 'superadmin').length;
    return [
      `*Group Info — ${meta.subject}*`,
      `• Members: ${meta.participants.length} (${admins} admin${admins === 1 ? '' : 's'})`,
      `• Welcome: ${settings.welcomeEnabled ? 'ON' : 'OFF'} · Goodbye: ${settings.goodbyeEnabled ? 'ON' : 'OFF'}`,
      `• Anti-Link: ${settings.antiLinkEnabled ? 'ON' : 'OFF'} · Anti-Spam: ${settings.antiSpamEnabled ? 'ON' : 'OFF'}`,
      `• Max Warnings: ${settings.maxWarnings}`,
      meta.desc ? `\n_${meta.desc.slice(0, 260)}_` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  if (!isSenderAuthorized) {
    return 'Only the bot owner or a group admin can run moderation commands.';
  }

  const ownKeys = [params.sock.user?.id || '', params.sock.user?.lid || ''].filter(Boolean);
  const botIsAdmin = await isParticipantGroupAdmin(params.sock, params.remoteJid, ownKeys);

  if (params.command === 'link') {
    if (!botIsAdmin) return 'Make the bot a group admin first to fetch the invite link.';
    const code = await params.sock.groupInviteCode(params.remoteJid);
    return `🔗 *Group Invite Link:*\nhttps://chat.whatsapp.com/${code}`;
  }

  if (params.command === 'revoke') {
    if (!botIsAdmin) return 'Make the bot a group admin first to revoke the invite link.';
    const code = await params.sock.groupRevokeInvite(params.remoteJid);
    return `♻️ *Group Invite Link Revoked.*\nNew link: https://chat.whatsapp.com/${code}`;
  }

  if (params.command === 'tagall') {
    const mentions = meta.participants.map((p) => p.id);
    const note = params.argsText.trim() || 'Attention everyone';
    const tags = mentions.map((j) => `@${j.split(':')[0].split('@')[0]}`).join(' ');
    await params.sock.sendMessage(params.remoteJid, {
      text: `📢 *${note}*\n\n${tags}`,
      mentions,
    });
    return '';
  }

  if (params.command === 'welcome' || params.command === 'goodbye' || params.command === 'antilink' || params.command === 'antispam') {
    if (!params.isOwner) return 'Only the bot owner can change group automation settings.';
    const [toggle, ...msgParts] = params.argsText.trim().split(/\s+/);
    const val = (toggle || '').toLowerCase();
    if (val !== 'on' && val !== 'off') {
      return `Usage: *${params.prefix}${params.command} on* or *${params.prefix}${params.command} off*`;
    }
    const boolVal = val === 'on';
    const customMsg = msgParts.join(' ').trim();
    const patch: Record<string, unknown> =
      params.command === 'welcome'
        ? { welcomeEnabled: boolVal, ...(customMsg ? { welcomeMessage: customMsg } : {}) }
        : params.command === 'goodbye'
          ? { goodbyeEnabled: boolVal, ...(customMsg ? { goodbyeMessage: customMsg } : {}) }
          : params.command === 'antilink'
            ? { antiLinkEnabled: boolVal }
            : { antiSpamEnabled: boolVal };
    await updateUserBotSettings(pool, params.userId, patch);
    return `✅ *${params.command}* set to *${boolVal ? 'ON' : 'OFF'}*.`;
  }

  const ctxMentions = params.rawMessage.message?.extendedTextMessage?.contextInfo?.mentionedJid ?? [];
  const quotedParticipant = params.rawMessage.message?.extendedTextMessage?.contextInfo?.participant;
  const typedTarget = params.argsText.trim() ? normalizePhoneJid(params.argsText.trim()) : null;
  const targetJid = ctxMentions[0] || quotedParticipant || typedTarget;
  if (!targetJid) {
    return `Tag/reply to a member or specify a phone number: *${params.prefix}${params.command} @user*`;
  }

  if (params.command === 'warn') {
    const count = await addGroupWarning(pool, {
      userId: params.userId,
      groupJid: params.remoteJid,
      participantJid: targetJid,
      reason: params.argsText || 'Warned by admin',
    });
    if (count >= settings.maxWarnings && botIsAdmin) {
      await params.sock.groupParticipantsUpdate(params.remoteJid, [targetJid], 'remove').catch(() => {});
      await resetGroupWarnings(pool, { userId: params.userId, groupJid: params.remoteJid, participantJid: targetJid });
      return `⚠️ @${targetJid.split('@')[0]} reached ${count}/${settings.maxWarnings} warnings and was removed.`;
    }
    return `⚠️ Warning issued to @${targetJid.split('@')[0]} (${count}/${settings.maxWarnings}).`;
  }

  if (params.command === 'resetwarn') {
    await resetGroupWarnings(pool, { userId: params.userId, groupJid: params.remoteJid, participantJid: targetJid });
    return `✅ Warnings reset for @${targetJid.split('@')[0]}.`;
  }

  if (!botIsAdmin) {
    return 'Make the bot a group admin first to perform kick/promote/demote.';
  }

  if (params.command === 'kick' || params.command === 'remove') {
    await params.sock.groupParticipantsUpdate(params.remoteJid, [targetJid], 'remove');
    return `👢 Removed participant from group.`;
  }
  if (params.command === 'promote') {
    await params.sock.groupParticipantsUpdate(params.remoteJid, [targetJid], 'promote');
    return `⭐ Promoted participant to admin.`;
  }
  if (params.command === 'demote') {
    await params.sock.groupParticipantsUpdate(params.remoteJid, [targetJid], 'demote');
    return `📉 Demoted participant.`;
  }

  return `Unknown group command "${params.command}".`;
}

export async function checkGroupAntiLinkAndSpam(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    remoteJid: string;
    senderJid: string;
    text: string;
    rawMessage: WAMessage;
  }
): Promise<boolean> {
  if (!params.remoteJid.endsWith('@g.us')) return false;
  const [globalFlags, settings] = await Promise.all([
    getGlobalFeatureFlags(pool),
    getUserBotSettings(pool, params.userId),
  ]);
  if (globalFlags.maintenanceMode || !globalFlags.groupManagementEnabled) return false;
  if (!settings.groupManagementEnabled || (!settings.antiLinkEnabled && !settings.antiSpamEnabled)) return false;

  const isAdmin = await isParticipantGroupAdmin(params.sock, params.remoteJid, [params.senderJid]);
  if (isAdmin) return false;

  const hasLink = /(?:chat\.whatsapp\.com\/[A-Za-z0-9]+|https?:\/\/\S+)/i.test(params.text);
  let reason: string | null = null;

  if (settings.antiLinkEnabled && hasLink) {
    reason = 'Unauthorized link posted (Anti-Link)';
  } else if (settings.antiSpamEnabled) {
    const key = `${params.sessionId}::${params.remoteJid}::${params.senderJid}`;
    const now = Date.now();
    const recent = (groupFloodWindow.get(key) || []).filter((ts) => now - ts < 8_000);
    recent.push(now);
    groupFloodWindow.set(key, recent);
    if (recent.length >= 6) {
      reason = 'Message flooding detected (Anti-Spam)';
    }
  }

  if (!reason) return false;

  const ownKeys = [params.sock.user?.id || '', params.sock.user?.lid || ''].filter(Boolean);
  const botIsAdmin = await isParticipantGroupAdmin(params.sock, params.remoteJid, ownKeys);
  if (botIsAdmin && params.rawMessage.key?.id) {
    await params.sock.sendMessage(params.remoteJid, { delete: params.rawMessage.key }).catch(() => {});
  }

  const count = await addGroupWarning(pool, {
    userId: params.userId,
    groupJid: params.remoteJid,
    participantJid: params.senderJid,
    reason,
  });

  if (count >= settings.maxWarnings && botIsAdmin) {
    await params.sock.groupParticipantsUpdate(params.remoteJid, [params.senderJid], 'remove').catch(() => {});
    await resetGroupWarnings(pool, {
      userId: params.userId,
      groupJid: params.remoteJid,
      participantJid: params.senderJid,
    });
    await params.sock
      .sendMessage(params.remoteJid, {
        text: `🚫 Removed participant after ${count}/${settings.maxWarnings} warnings (${reason}).`,
      })
      .catch(() => {});
  } else {
    const prevCount = await getGroupWarnings(pool, {
      userId: params.userId,
      groupJid: params.remoteJid,
      participantJid: params.senderJid,
    });
    await params.sock
      .sendMessage(params.remoteJid, {
        text: `⚠️ Warning ${prevCount}/${settings.maxWarnings}: ${reason}.`,
      })
      .catch(() => {});
  }
  return true;
}

export async function handleGroupWelcomeGoodbyeEvent(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    groupJid: string;
    action: string;
    participants: string[];
  }
): Promise<void> {
  if (params.action !== 'add' && params.action !== 'remove') return;
  const [globalFlags, settings] = await Promise.all([
    getGlobalFeatureFlags(pool),
    getUserBotSettings(pool, params.userId),
  ]);
  if (globalFlags.maintenanceMode || !globalFlags.groupManagementEnabled || !settings.groupManagementEnabled) return;
  if (params.action === 'add' && !settings.welcomeEnabled) return;
  if (params.action === 'remove' && !settings.goodbyeEnabled) return;

  let groupSubject = 'this group';
  try {
    const meta = await params.sock.groupMetadata(params.groupJid);
    if (meta.subject) groupSubject = meta.subject;
  } catch {
    // ignore
  }

  const names: string[] = [];
  const mentions: string[] = [];
  for (const p of params.participants.slice(0, 6)) {
    const id = await resolveIdentity(pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      rawJid: p,
      sock: params.sock,
      persist: true,
    });
    names.push(
      formatIdentityDisplay({
        displayName: id.displayName,
        phoneNumber: id.phoneNumber,
        canonicalJid: id.canonicalJid,
        lidJid: id.lidJid,
      })
    );
    if (!isLidIdentifier(id.canonicalJid)) mentions.push(id.canonicalJid);
    else mentions.push(p);
  }

  const template =
    params.action === 'add'
      ? settings.welcomeMessage || 'Welcome {name} to {group}!'
      : settings.goodbyeMessage || 'Goodbye {name}!';
  const msg = template.replace(/\{name\}/gi, names.join(', ')).replace(/\{group\}/gi, groupSubject);
  await params.sock.sendMessage(params.groupJid, { text: msg, mentions }).catch(() => {});
}

export async function handleScheduleCommand(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    remoteJid: string;
    argsText: string;
    prefix: string;
  }
): Promise<string> {
  const [globalFlags, settings] = await Promise.all([
    getGlobalFeatureFlags(pool),
    getUserBotSettings(pool, params.userId),
  ]);
  if (globalFlags.maintenanceMode) {
    return 'Bot is currently in maintenance mode.';
  }
  if (!globalFlags.schedulingEnabled) {
    return 'Scheduling is currently disabled by administrator.';
  }
  if (!settings.schedulingEnabled) {
    return 'Scheduling is currently disabled in Bot Settings.';
  }

  const trimmed = params.argsText.trim();
  if (!trimmed || trimmed.toLowerCase() === 'list') {
    const items = await listScheduledMessages(pool, { userId: params.userId, status: 'pending', limit: 10 });
    if (items.length === 0) {
      return `No pending scheduled messages.\nUsage: *${params.prefix}schedule 30m check the oven* or *${params.prefix}schedule 2h +254712345678 | Happy birthday!*`;
    }
    const lines = items.map((s, idx) => {
      const when = new Date(s.sendAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      return `${idx + 1}. [${when}] → ${s.remoteJid.split('@')[0]}: "${s.content.slice(0, 60)}" (id: ${s.id.slice(0, 8)})`;
    });
    return `*Pending Scheduled Messages*\n${lines.join('\n')}`;
  }

  // Try syntax: "<timeSpec> <targetJidOrPhone> | <message>" or fallback to parseReminderCommand for current chat
  const pipeIdx = trimmed.indexOf('|');
  if (pipeIdx > 0) {
    const left = trimmed.slice(0, pipeIdx).trim();
    const content = trimmed.slice(pipeIdx + 1).trim();
    const leftParts = left.split(/\s+/);
    const targetToken = leftParts.length >= 2 ? leftParts[leftParts.length - 1] : 'me';
    const timeSpec = leftParts.length >= 2 ? leftParts.slice(0, -1).join(' ') : leftParts[0];

    const parsed = parseReminderCommand(`${params.prefix}remind ${timeSpec} ${content}`, params.prefix);
    if (!parsed.matched || !parsed.ok) {
      return parsed.matched ? parsed.error : `Invalid schedule format.`;
    }

    let targetJid = params.remoteJid;
    if (targetToken.toLowerCase() !== 'me' && targetToken.toLowerCase() !== 'here') {
      targetJid = targetToken.includes('@')
        ? jidNormalizedUser(targetToken)
        : normalizePhoneJid(targetToken) || params.remoteJid;
    }

    const created = await createScheduledMessage(pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      remoteJid: targetJid,
      content: parsed.reminderText,
      sendAt: parsed.triggerAt,
    });
    return `📅 Scheduled message for *${parsed.humanWhen}* → ${targetJid.split('@')[0]} (id: ${created.id.slice(0, 8)}).`;
  }

  const parsed = parseReminderCommand(`${params.prefix}remind ${trimmed}`, params.prefix);
  if (!parsed.matched || !parsed.ok) {
    return parsed.matched ? parsed.error : `Usage: *${params.prefix}schedule 30m Hello!*`;
  }
  const created = await createScheduledMessage(pool, {
    userId: params.userId,
    sessionId: params.sessionId,
    remoteJid: params.remoteJid,
    content: parsed.reminderText,
    sendAt: parsed.triggerAt,
  });
  return `📅 Scheduled message for *${parsed.humanWhen}* in this chat (id: ${created.id.slice(0, 8)}).`;
}
