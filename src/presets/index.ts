/**
 * Built-in app presets. Each is merged over the base app defaults (src/core/config.ts) and
 * then under the user's `[apps.<id>]` table, so only fields that differ from the defaults
 * are listed here.
 *
 * About `domains`: only *top-level* navigations matter. Subresources (CDNs, APIs, images)
 * load regardless, so a host belongs here only if the app itself navigates its window there,
 * or opens a pop-out window there. Hosts that serve user content from links
 * (SharePoint, OneDrive, Google Docs, Outlook safe links) are deliberately left out so that
 * links open in the browser. Sign-in hosts live in `authDomains` (and in the global
 * COMMON_AUTH_DOMAINS list in src/core/links.ts).
 */
import type { AppPreset } from '../core/types';
import { LAB_APP_ID } from '../core/links';

const MICROSOFT_AUTH = ['login.microsoftonline.com', 'login.microsoft.com', 'login.live.com', 'account.live.com'];
const GOOGLE_AUTH = ['accounts.google.com'];

const CALL_PERMISSIONS = [
  'notifications',
  'media',
  'display-capture',
  'clipboard-read',
  'clipboard-sanitized-write',
  'fullscreen',
  'speaker-selection',
];

const presets: AppPreset[] = [
  {
    id: 'google-messages',
    name: 'Google Messages',
    url: 'https://messages.google.com/web/conversations',
    description: 'Text from your desktop with Google Messages (RCS and SMS)',
    domains: ['messages.google.com'],
    authDomains: GOOGLE_AUTH,
    adapters: ['material'],
    // media: recording voice messages; fullscreen: video attachments.
    permissions: ['notifications', 'clipboard-sanitized-write', 'media', 'fullscreen'],
    tray: true,
    keepAlive: true,
    categories: ['Network', 'InstantMessaging', 'Chat'],
    themeColor: '#1a73e8',
    // Waking from sleep, it reloads itself before the network is back, and its service worker
    // then serves a "Not connected" page that never retries (title "Messages for web - Not
    // Connected"). Vitrine reloads it once the site answers.
    offlineTitle: ' - Not Connected$',
    niri: { columnWidth: 0.33 },
  },
  {
    id: 'outlook',
    name: 'Outlook',
    url: 'https://outlook.office.com/mail/',
    description: 'Microsoft Outlook mail',
    // Not "*.outlook.com": that would capture *.safelinks.protection.outlook.com, so every
    // link in every email would open inside Outlook. attachments.office.net serves
    // attachment downloads.
    domains: [
      'outlook.office.com',
      'outlook.office365.com',
      'outlook.cloud.microsoft',
      'outlook.live.com',
      'attachments.office.net',
    ],
    authDomains: MICROSOFT_AUTH,
    adapters: ['fluent'],
    permissions: ['notifications', 'clipboard-sanitized-write'],
    tray: true,
    keepAlive: true,
    // Outlook's title has no count; its Inbox folder item reads "Inbox - 1,234 items (12 unread)".
    badgeSelector: '[role="treeitem"][data-folder-name="inbox"]',
    badgeAttribute: 'title',
    categories: ['Network', 'Email'],
    themeColor: '#0f6cbd',
    niri: { columnWidth: 0.66 },
  },
  {
    id: 'outlook-calendar',
    name: 'Outlook Calendar',
    url: 'https://outlook.office.com/calendar/',
    description: 'Microsoft Outlook calendar',
    domains: [
      'outlook.office.com',
      'outlook.office365.com',
      'outlook.cloud.microsoft',
      'outlook.live.com',
      'attachments.office.net',
    ],
    authDomains: MICROSOFT_AUTH,
    adapters: ['fluent'],
    permissions: ['notifications', 'clipboard-sanitized-write'],
    categories: ['Office', 'Calendar'],
    themeColor: '#0f6cbd',
    niri: { columnWidth: 0.66 },
  },
  {
    id: 'teams',
    name: 'Microsoft Teams',
    url: 'https://teams.microsoft.com/v2/',
    description: 'Chat, meetings and calls with Microsoft Teams',
    domains: ['teams.microsoft.com', '*.teams.microsoft.com', 'teams.cloud.microsoft', 'teams.live.com'],
    authDomains: MICROSOFT_AUTH,
    adapters: ['fluent'],
    permissions: CALL_PERMISSIONS,
    tray: true,
    keepAlive: true,
    categories: ['Network', 'InstantMessaging', 'Chat', 'VideoConference'],
    themeColor: '#5b5fc7',
    niri: { columnWidth: 0.66 },
  },
  {
    id: 'gmail',
    name: 'Gmail',
    url: 'https://mail.google.com/mail/u/0/#inbox',
    description: 'Google mail',
    // Attachment downloads redirect through mail-attachment.googleusercontent.com.
    domains: ['mail.google.com', 'mail-attachment.googleusercontent.com'],
    authDomains: GOOGLE_AUTH,
    adapters: ['material'],
    permissions: ['notifications', 'clipboard-sanitized-write'],
    tray: true,
    keepAlive: true,
    categories: ['Network', 'Email'],
    themeColor: '#ea4335',
    niri: { columnWidth: 0.66 },
  },
  {
    id: 'google-calendar',
    name: 'Google Calendar',
    url: 'https://calendar.google.com/calendar/r',
    description: 'Google Calendar',
    domains: ['calendar.google.com'],
    authDomains: GOOGLE_AUTH,
    adapters: ['material'],
    permissions: ['notifications', 'clipboard-sanitized-write'],
    categories: ['Office', 'Calendar'],
    themeColor: '#1a73e8',
    niri: { columnWidth: 0.66 },
  },
  {
    id: 'google-chat',
    name: 'Google Chat',
    url: 'https://chat.google.com/',
    description: 'Google Chat spaces and direct messages',
    domains: ['chat.google.com'],
    authDomains: GOOGLE_AUTH,
    adapters: ['material'],
    permissions: ['notifications', 'clipboard-sanitized-write', 'media'],
    tray: true,
    keepAlive: true,
    categories: ['Network', 'InstantMessaging', 'Chat'],
    themeColor: '#34a853',
    niri: { columnWidth: 0.5 },
  },
  {
    id: 'google-meet',
    name: 'Google Meet',
    url: 'https://meet.google.com/',
    description: 'Video meetings with Google Meet',
    domains: ['meet.google.com'],
    authDomains: GOOGLE_AUTH,
    adapters: ['material'],
    permissions: CALL_PERMISSIONS,
    categories: ['Network', 'VideoConference'],
    themeColor: '#00832d',
    niri: { columnWidth: 0.66 },
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    url: 'https://web.whatsapp.com/',
    description: 'WhatsApp messages from your desktop',
    domains: ['web.whatsapp.com'],
    authDomains: [],
    adapters: ['generic'],
    permissions: ['notifications', 'clipboard-sanitized-write', 'media', 'fullscreen'],
    tray: true,
    keepAlive: true,
    // Title is "(3) WhatsApp" when there are unread chats.
    badgePattern: String.raw`^\((\d+)\)`,
    categories: ['Network', 'InstantMessaging', 'Chat'],
    themeColor: '#25d366',
    niri: { columnWidth: 0.33 },
  },
  {
    id: 'discord',
    name: 'Discord',
    url: 'https://discord.com/app',
    description: 'Discord chat, voice and video',
    // Not *.discordapp.com: attachment links on cdn.discordapp.com should open in the browser.
    domains: ['discord.com'],
    authDomains: [],
    adapters: ['generic'],
    permissions: CALL_PERMISSIONS,
    tray: true,
    keepAlive: true,
    categories: ['Network', 'InstantMessaging', 'Chat'],
    themeColor: '#5865f2',
    niri: { columnWidth: 0.66 },
  },
  {
    id: 'slack',
    name: 'Slack',
    url: 'https://app.slack.com/client',
    description: 'Slack workspaces, channels and huddles',
    // Workspace subdomains handle sign-in and SSO; slack.com itself serves /signin.
    // slack-redir.net (outgoing link redirector) stays external.
    domains: ['app.slack.com', '.slack.com'],
    authDomains: [],
    adapters: ['generic'],
    permissions: CALL_PERMISSIONS,
    tray: true,
    keepAlive: true,
    categories: ['Network', 'InstantMessaging', 'Chat'],
    themeColor: '#4a154b',
    niri: { columnWidth: 0.66 },
  },
  {
    id: 'microsoft-todo',
    name: 'Microsoft To Do',
    url: 'https://to-do.office.com/tasks/',
    description: 'Tasks and lists with Microsoft To Do',
    domains: ['to-do.office.com', 'to-do.live.com'],
    authDomains: MICROSOFT_AUTH,
    adapters: ['fluent'],
    permissions: ['notifications', 'clipboard-sanitized-write'],
    categories: ['Office', 'ProjectManagement'],
    themeColor: '#2564cf',
    niri: { columnWidth: 0.5 },
  },
  {
    id: 'notion',
    name: 'Notion',
    url: 'https://www.notion.so/',
    description: 'Notes, docs and wikis in Notion',
    // Public pages on *.notion.site stay external.
    domains: ['.notion.so', '.notion.com'],
    authDomains: [],
    adapters: ['generic'],
    permissions: ['notifications', 'clipboard-sanitized-write', 'fullscreen'],
    categories: ['Office'],
    themeColor: '#191919',
    niri: { columnWidth: 0.66 },
  },
  {
    id: 'linear',
    name: 'Linear',
    url: 'https://linear.app/',
    description: 'Issue tracking and project planning with Linear',
    // Workspaces live under linear.app/<org>; uploads.linear.app serves attachments.
    domains: ['linear.app', 'uploads.linear.app'],
    authDomains: [],
    adapters: ['generic'],
    permissions: ['notifications', 'clipboard-sanitized-write'],
    categories: ['Development', 'ProjectManagement'],
    themeColor: '#5e6ad2',
    niri: { columnWidth: 0.66 },
  },
  {
    id: LAB_APP_ID,
    name: 'Vitrine Theme Lab',
    url: 'vitrine://lab/index.html',
    description: 'Preview how Vitrine re-themes Fluent and Material interfaces',
    domains: ['lab'],
    authDomains: [],
    adapters: ['fluent', 'material'],
    permissions: [],
    tray: false,
    keepAlive: false,
    icon: 'lab',
    spellcheck: [],
    categories: ['Utility'],
    niri: { columnWidth: 0.5 },
  },
];

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/** Built-in presets, in display order. Frozen: copy before modifying. */
export const PRESETS: AppPreset[] = deepFreeze(presets);

/** Preset ids, in display order. */
export const PRESET_IDS: readonly string[] = Object.freeze(PRESETS.map((p) => p.id));

/** A built-in preset by id, or undefined. */
export function getPreset(id: string): AppPreset | undefined {
  return PRESETS.find((p) => p.id === id);
}
