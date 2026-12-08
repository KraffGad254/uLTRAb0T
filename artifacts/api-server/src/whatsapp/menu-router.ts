import type { Pool } from 'pg';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import {
  clearContactMemoryByJid,
  getBehaviorConfig,
  getContactProfile,
} from './behavior-store.js';
import {
  evaluateMathExpression,
  fetchWeatherReport,
  handleGroupCommand,
  handleScheduleCommand,
  translateText,
  createStickerReply,
} from './feature-modules.js';
import {
  formatIdentityDisplay,
  listUserContacts,
  syncGroupDirectory,
} from './identity-resolver.js';
import { handleStatusCommand } from './status-service.js';
import {
  getUserBotSettings,
  listScheduledMessages,
  updateUserBotSettings,
} from './user-settings.js';
import { getGlobalFeatureFlags } from './feature-flags.js';

interface MenuSessionState {
  category: number; // 0 = main menu, 1..9 = category view
  expiresAt: number;
}

const activeMenus = new Map<string, MenuSessionState>();
const MENU_TTL_MS = 3 * 60 * 1000;

function menuKey(sessionId: string, chatJid: string, senderJid: string): string {
  return `${sessionId}::${chatJid}::${senderJid}`;
}

export function renderMainMenu(prefix: string): string {
  return [
    '*ULTIMATE BOT*',
    '',
    '1. AI Assistant',
    '2. Status Viewer',
    '3. Media Tools',
    '4. Group Management',
    '5. Automation',
    '6. Scheduling',
    '7. Utilities',
    '8. Bot Settings',
    '9. Help',
    '',
    `Reply with *1-9* to explore a category, or run *${prefix}help* for direct commands.`,
  ].join('\n');
}

export function renderCategoryMenu(category: number, prefix: string): string {
  const p = prefix;
  switch (category) {
    case 1:
      return [
        '*1. AI Assistant*',
        `• *${p}persona* — Active personality & voice`,
        `• *${p}vibe* — Mood analysis & flirting setting`,
        `• *${p}memory* — View what the bot remembers here`,
        `• *${p}forget* — Clear this chat's memory profile`,
        `• *${p}recap* — Summarize recent messages`,
        `• *${p}search <query>* — Live web search`,
        `• *${p}ai on|off* — Toggle AI replies (owner)`,
        '',
        'Reply *0* for Main Menu.',
      ].join('\n');
    case 2:
      return [
        '*2. Status Viewer*',
        `• *${p}status* — Overview & recent count`,
        `• *${p}status list [image|video|text]* — View active statuses`,
        `• *${p}status dl <number>* — Save status media to your chat`,
        `• *${p}status watch <name|phone>* — Monitor contact`,
        `• *${p}status unwatch <name|phone>* — Exclude contact`,
        `• *${p}status all* — Monitor all eligible contacts`,
        `• *${p}status downloads on|off* — Auto-download to owner chat`,
        `• *${p}status settings* — Full status preferences`,
        '',
        'Reply *0* for Main Menu.',
      ].join('\n');
    case 3:
      return [
        '*3. Media Tools*',
        `• *${p}img <prompt>* — Generate an AI image`,
        `• *${p}edit <instruction>* — Edit attached/replied image`,
        `• *${p}sticker* — Convert attached/replied image to sticker`,
        `• *${p}dl <url>* — Inspect & extract download links`,
        `• Send a voice note with *"voice reply"* for audio reply`,
        '',
        'Reply *0* for Main Menu.',
      ].join('\n');
    case 4:
      return [
        '*4. Group Management*',
        `• *${p}group* — Group info & active protections`,
        `• *${p}tagall [message]* — Mention all participants`,
        `• *${p}link* / *${p}revoke* — Group invite link controls`,
        `• *${p}kick @user* — Remove participant`,
        `• *${p}promote @user* / *${p}demote @user* — Admin roles`,
        `• *${p}warn @user* / *${p}resetwarn @user* — Warnings`,
        '',
        'Reply *0* for Main Menu.',
      ].join('\n');
    case 5:
      return [
        '*5. Automation*',
        `• *${p}welcome on|off [message]* — Join greetings`,
        `• *${p}goodbye on|off [message]* — Leave greetings`,
        `• *${p}antilink on|off* — Block unauthorized links`,
        `• *${p}antispam on|off* — Flood detection & warnings`,
        `• *${p}antidelete on|off* — Recover deleted messages & media`,
        `• *${p}contacts [search]* — View resolved contacts & LIDs`,
        '',
        'Reply *0* for Main Menu.',
      ].join('\n');
    case 6:
      return [
        '*6. Scheduling*',
        `• *${p}remind 20m <note>* — Quick chat reminder`,
        `• *${p}remind at 18:30 <note>* — Clock-time reminder`,
        `• *${p}schedule 2h +2547... | <msg>* — Scheduled message`,
        `• *${p}schedules* — List pending scheduled messages`,
        '',
        'Reply *0* for Main Menu.',
      ].join('\n');
    case 7:
      return [
        '*7. Utilities*',
        `• *${p}calc <expression>* — Fast calculator`,
        `• *${p}weather <city>* — Live weather forecast`,
        `• *${p}tr <lang> <text>* — Translate text`,
        '',
        'Reply *0* for Main Menu.',
      ].join('\n');
    case 8:
      return [
        '*8. Bot Settings (Owner Only)*',
        `• *${p}settings* — View current configuration`,
        `• *${p}set prefix .* — Set preferred prefix (. ! / #)`,
        `• *${p}set autoreply on|off* — Pause or resume auto-replies`,
        `• *${p}set style concise|natural|detailed*`,
        `• *${p}set flirt off|subtle|playful|romantic*`,
        `• *${p}set lang <language>*`,
        '',
        'Reply *0* for Main Menu.',
      ].join('\n');
    case 9:
      return [
        '*9. Help & Support*',
        `• Use *${p}menu* anytime to open the category navigator.`,
        `• Settings changes apply only to your own WhatsApp bot.`,
        `• Manage advanced settings, contacts, and statuses in your Ultimate Bot dashboard.`,
        '',
        'Reply *0* for Main Menu.',
      ].join('\n');
    default:
      return renderMainMenu(prefix);
  }
}

export function extractCommandTokens(
  rawText: string,
  userPrefix: string
): { isCommand: boolean; command: string; argsText: string; usedPrefix: string } {
  const trimmed = rawText.trim();
  if (!trimmed) return { isCommand: false, command: '', argsText: '', usedPrefix: '' };

  const prefixes = Array.from(new Set([userPrefix, '.', '!', '/'].filter(Boolean)));
  const matchedPrefix = prefixes.find((p) => trimmed.startsWith(p));
  if (!matchedPrefix) {
    return { isCommand: false, command: '', argsText: '', usedPrefix: '' };
  }

  const body = trimmed.slice(matchedPrefix.length).trim();
  if (!body || /\s/.test(trimmed[matchedPrefix.length] || '')) {
    return { isCommand: false, command: '', argsText: '', usedPrefix: '' };
  }

  const spaceIdx = body.search(/\s/);
  const command = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)).toLowerCase();
  const argsText = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1).trim();
  if (!/^[a-z0-9_-]{1,32}$/.test(command)) {
    return { isCommand: false, command: '', argsText: '', usedPrefix: '' };
  }
  return { isCommand: true, command, argsText, usedPrefix: matchedPrefix };
}

export async function routePlatformCommand(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    chatJid: string;
    senderJid: string;
    isOwner: boolean;
    text: string;
    rawMessage: WAMessage;
  }
): Promise<{ handled: boolean; reply?: string }> {
  const [settings, globalFlags] = await Promise.all([
    getUserBotSettings(pool, params.userId),
    getGlobalFeatureFlags(pool),
  ]);
  if (globalFlags.maintenanceMode && !params.isOwner) {
    return { handled: false };
  }
  const p = settings.commandPrefix || '.';
  const trimmed = params.text.trim();
  const key = menuKey(params.sessionId, params.chatJid, params.senderJid);

  // Clean expired menu state
  const existingMenu = activeMenus.get(key);
  if (existingMenu && existingMenu.expiresAt <= Date.now()) {
    activeMenus.delete(key);
  }

  // Handle stateful numeric reply after .menu
  const activeMenu = activeMenus.get(key);
  if (activeMenu && /^(?:[0-9])$/.test(trimmed)) {
    if (!globalFlags.interactiveMenuEnabled) {
      activeMenus.delete(key);
      return { handled: false };
    }
    const choice = Number(trimmed);
    activeMenu.expiresAt = Date.now() + MENU_TTL_MS;
    if (choice === 0) {
      activeMenu.category = 0;
      return { handled: true, reply: renderMainMenu(p) };
    }
    if (choice >= 1 && choice <= 9) {
      activeMenu.category = choice;
      return { handled: true, reply: renderCategoryMenu(choice, p) };
    }
  }

  const { isCommand, command, argsText } = extractCommandTokens(trimmed, p);
  if (!isCommand) return { handled: false };

  if (command === 'menu') {
    if (!globalFlags.interactiveMenuEnabled) {
      return { handled: true, reply: 'Interactive menu is currently disabled by administrator.' };
    }
    if (/^[1-9]$/.test(argsText)) {
      const cat = Number(argsText);
      activeMenus.set(key, { category: cat, expiresAt: Date.now() + MENU_TTL_MS });
      return { handled: true, reply: renderCategoryMenu(cat, p) };
    }
    activeMenus.set(key, { category: 0, expiresAt: Date.now() + MENU_TTL_MS });
    return { handled: true, reply: renderMainMenu(p) };
  }

  if (command === 'status') {
    if (!globalFlags.statusViewerEnabled) {
      return { handled: true, reply: 'Status Viewer is currently disabled by administrator.' };
    }
    if (!settings.statusViewerEnabled) {
      return { handled: true, reply: `Status Viewer is disabled. Enable it with *${p}set status on* (owner).` };
    }
    if (!params.isOwner) {
      return { handled: true, reply: 'Status Viewer is private to the bot owner.' };
    }
    const reply = await handleStatusCommand(pool, {
      sock: params.sock,
      userId: params.userId,
      sessionId: params.sessionId,
      argsText,
      prefix: p,
    });
    return { handled: true, reply };
  }

  if (command === 'settings') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can inspect or change Bot Settings.' };
    }
    return {
      handled: true,
      reply: [
        '*Bot Settings*',
        `• Prefix: *${settings.commandPrefix}*`,
        `• AI Replies: ${settings.aiEnabled ? 'ON' : 'OFF'} · Auto-Reply: ${settings.autoReplyEnabled ? 'ON' : 'OFF'}`,
        `• Response Style: ${settings.responseStyle} · Language: ${settings.language}`,
        `• Persona: ${settings.personaVibe} (${settings.personaGender}${settings.personaAge ? `, ${settings.personaAge}` : ''}) · Flirt: ${settings.flirtLevel}`,
        `• Memory: ${settings.memoryEnabled ? 'ON' : 'OFF'}`,
        `• Status Viewer: ${settings.statusViewerEnabled ? 'ON' : 'OFF'} · Group Tools: ${settings.groupManagementEnabled ? 'ON' : 'OFF'}`,
        `• Welcome: ${settings.welcomeEnabled ? 'ON' : 'OFF'} · Goodbye: ${settings.goodbyeEnabled ? 'ON' : 'OFF'}`,
        `• Anti-Link: ${settings.antiLinkEnabled ? 'ON' : 'OFF'} · Anti-Spam: ${settings.antiSpamEnabled ? 'ON' : 'OFF'} · Anti-Delete: ${settings.antiDeleteEnabled ? 'ON' : 'OFF'}`,
      ].join('\n'),
    };
  }

  if (command === 'antidelete') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can change Anti-Delete settings.' };
    }
    const mode = argsText.toLowerCase();
    if (mode !== 'on' && mode !== 'off') {
      return {
        handled: true,
        reply: `Anti-Delete is currently *${settings.antiDeleteEnabled ? 'ON' : 'OFF'}*.\nUsage: *${p}antidelete on* or *${p}antidelete off*`,
      };
    }
    await updateUserBotSettings(pool, params.userId, { antiDeleteEnabled: mode === 'on' });
    return {
      handled: true,
      reply:
        mode === 'on'
          ? '🗑️✅ *Anti-Delete turned ON.* Deleted messages and eligible media will be recovered to your private chat.'
          : '🗑️ *Anti-Delete turned OFF.*',
    };
  }

  if (command === 'set' || command === 'ai') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can modify bot settings.' };
    }
    if (command === 'ai') {
      const mode = argsText.toLowerCase();
      if (mode !== 'on' && mode !== 'off') {
        return { handled: true, reply: `Usage: *${p}ai on* or *${p}ai off*` };
      }
      await updateUserBotSettings(pool, params.userId, { aiEnabled: mode === 'on', autoReplyEnabled: mode === 'on' });
      return { handled: true, reply: `✅ AI Assistant turned *${mode.toUpperCase()}*.` };
    }

    const [fieldRaw, ...valParts] = argsText.split(/\s+/);
    const field = (fieldRaw || '').toLowerCase();
    const val = valParts.join(' ').trim();
    if (!field || !val) {
      return { handled: true, reply: `Usage: *${p}set <prefix|autoreply|style|flirt|lang|memory|status|antidelete> <value>*` };
    }

    let patch: Record<string, unknown> | null = null;
    if (field === 'prefix') patch = { commandPrefix: val };
    else if (field === 'autoreply') patch = { autoReplyEnabled: val.toLowerCase() === 'on' };
    else if (field === 'style') patch = { responseStyle: val.toLowerCase() };
    else if (field === 'flirt') patch = { flirtLevel: val.toLowerCase() };
    else if (field === 'lang' || field === 'language') patch = { language: val };
    else if (field === 'memory') patch = { memoryEnabled: val.toLowerCase() === 'on' };
    else if (field === 'status') patch = { statusViewerEnabled: val.toLowerCase() === 'on' };
    else if (field === 'groups') patch = { groupManagementEnabled: val.toLowerCase() === 'on' };
    else if (field === 'antidelete') patch = { antiDeleteEnabled: val.toLowerCase() === 'on' };

    if (!patch) {
      return { handled: true, reply: `Unsupported setting "${field}". Run *${p}menu 8* for valid options.` };
    }
    const upd = await updateUserBotSettings(pool, params.userId, patch);
    if (!upd.ok) return { handled: true, reply: `❌ ${upd.error}` };
    return { handled: true, reply: `✅ Updated *${field}* to *${val}*.` };
  }

  if (command === 'contacts') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Contacts directory is restricted to the bot owner.' };
    }
    if (argsText.toLowerCase() === 'sync') {
      const synced = await syncGroupDirectory(pool, {
        userId: params.userId,
        sessionId: params.sessionId,
        sock: params.sock,
      });
      return {
        handled: true,
        reply: `✅ Synchronized ${synced.groups} group(s), ${synced.contactsSynced} contact record(s), and ${synced.mappedPairs} LID→phone mapping(s).`,
      };
    }
    const res = await listUserContacts(pool, {
      userId: params.userId,
      search: argsText || undefined,
      limit: 12,
    });
    if (res.contacts.length === 0) {
      return {
        handled: true,
        reply: `No matching synced contacts found. Try *${p}contacts sync* to pull group participants.`,
      };
    }
    const lines = res.contacts.map((c, idx) => {
      const disp = formatIdentityDisplay({
        displayName: c.displayName || c.notifyName || c.verifiedName,
        phoneNumber: c.phoneNumber,
        canonicalJid: c.primaryJid,
        lidJid: c.lidJid,
      });
      return `${idx + 1}. ${disp} [${c.resolutionStatus}]`;
    });
    return {
      handled: true,
      reply: `*Contacts (${res.total} total, ${res.unresolvedLidCount} unresolved LID)*\n${lines.join('\n')}`,
    };
  }

  if (command === 'calc') {
    if (!globalFlags.utilitiesEnabled) return { handled: true, reply: 'Utilities are currently disabled by administrator.' };
    if (!settings.utilitiesEnabled) return { handled: true, reply: 'Utilities are disabled in Bot Settings.' };
    const out = evaluateMathExpression(argsText);
    return { handled: true, reply: out.ok ? `🧮 Result: *${out.value}*` : `❌ ${out.error}` };
  }

  if (command === 'weather') {
    if (!globalFlags.utilitiesEnabled) return { handled: true, reply: 'Utilities are currently disabled by administrator.' };
    if (!settings.utilitiesEnabled) return { handled: true, reply: 'Utilities are disabled in Bot Settings.' };
    const report = await fetchWeatherReport(argsText);
    return { handled: true, reply: report };
  }

  if (command === 'tr' || command === 'translate') {
    if (!globalFlags.utilitiesEnabled) return { handled: true, reply: 'Utilities are currently disabled by administrator.' };
    if (!settings.utilitiesEnabled) return { handled: true, reply: 'Utilities are disabled in Bot Settings.' };
    const [lang, ...txt] = argsText.split(/\s+/);
    const out = await translateText(pool, lang || '', txt.join(' '));
    return { handled: true, reply: out };
  }

  if (command === 'sticker') {
    if (!globalFlags.mediaToolsEnabled) return { handled: true, reply: 'Media Tools are currently disabled by administrator.' };
    if (!settings.mediaToolsEnabled) return { handled: true, reply: 'Media Tools are disabled in Bot Settings.' };
    const res = await createStickerReply({
      sock: params.sock,
      sessionId: params.sessionId,
      remoteJid: params.chatJid,
      rawMessage: params.rawMessage,
    });
    return { handled: true, reply: res.ok ? undefined : res.error };
  }

  if (command === 'schedule' || command === 'schedules') {
    const reply = await handleScheduleCommand(pool, {
      sock: params.sock,
      userId: params.userId,
      sessionId: params.sessionId,
      remoteJid: params.chatJid,
      argsText: command === 'schedules' ? 'list' : argsText,
      prefix: p,
    });
    return { handled: true, reply };
  }

  if (
    ['group', 'groupinfo', 'tagall', 'kick', 'remove', 'promote', 'demote', 'link', 'revoke', 'warn', 'resetwarn', 'welcome', 'goodbye', 'antilink', 'antispam'].includes(
      command
    )
  ) {
    const reply = await handleGroupCommand(pool, {
      sock: params.sock,
      userId: params.userId,
      sessionId: params.sessionId,
      remoteJid: params.chatJid,
      senderJid: params.senderJid,
      isOwner: params.isOwner,
      rawMessage: params.rawMessage,
      command,
      argsText,
      prefix: p,
    });
    return { handled: true, reply: reply || undefined };
  }

  if (command === 'memory') {
    if (!globalFlags.memoryAndEmotionEnabled) {
      return { handled: true, reply: 'Contact memory & emotion profiling is currently disabled by administrator.' };
    }
    const prof = await getContactProfile(pool, params.userId, params.chatJid);
    if (!prof) return { handled: true, reply: 'No memory notes stored for this chat yet.' };
    return {
      handled: true,
      reply: [
        `*Chat Memory*`,
        `• Mood: ${prof.dayMood} (${prof.moodConfidence}%)`,
        prof.emotionalState ? `• Emotional read: ${prof.emotionalState}` : null,
        prof.likes.length ? `• Likes: ${prof.likes.join(', ')}` : null,
        prof.facts.length ? `• Notes: ${prof.facts.slice(0, 6).join(' · ')}` : null,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }

  if (command === 'forget') {
    if (!globalFlags.memoryAndEmotionEnabled) {
      return { handled: true, reply: 'Contact memory & emotion profiling is currently disabled by administrator.' };
    }
    await clearContactMemoryByJid(pool, params.userId, params.chatJid);
    return { handled: true, reply: '🧹 Cleared remembered personality notes for this chat.' };
  }

  if (command === 'vibe' || command === 'persona') {
    const bCfg = await getBehaviorConfig(pool);
    const pending = (await listScheduledMessages(pool, { userId: params.userId, status: 'pending', limit: 20 })).length;
    const flirtDisplay = globalFlags.flirtFeatureEnabled ? settings.flirtLevel : 'disabled by admin';
    return {
      handled: true,
      reply: `*Persona & Vibe*\n• Vibe: ${settings.personaVibe || bCfg.personaVibe}\n• Gender: ${settings.personaGender}${settings.personaAge ? ` · Age: ${settings.personaAge}` : ''}\n• Flirt: ${flirtDisplay}\n• Scheduled queue: ${pending}`,
    };
  }

  return { handled: false };
}
