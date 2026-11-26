/**
 * Keyboard shortcuts (via before-input-event: there is no visible menu) and the page
 * context menu.
 *
 * Vitrine never takes a key the web apps use: Ctrl+R is Reply in Outlook, Ctrl+Q mark as read,
 * Ctrl+Shift+O/K/C camera, raise hand and call in Teams. Vitrine's own actions sit on F-keys
 * and Ctrl+Alt (the table is matchShortcut() in util.ts):
 *
 *   F5, Ctrl+Alt+R             reload            Shift+F5, Ctrl+F5      reload ignoring cache
 *   F12, Ctrl+Alt+I            DevTools (detached)
 *   Ctrl+= Ctrl+- Ctrl+0       zoom in / out / reset to the app's zoom
 *   Alt+Left / Alt+Right       back / forward
 *   Ctrl+Alt+G                 toggle glass      Ctrl+Alt+Up / Down     opacity ±0.05
 *   Ctrl+Alt+K                 surface census (inspect) → JSON file + notification
 *   Ctrl+Alt+C                 copy the URL      Ctrl+Alt+O             open it in the browser
 *   Ctrl+Alt+D                 do not disturb    Ctrl+Alt+S             screenshot (PNG with alpha)
 *
 * No quit or close shortcuts: niri's close-window closes (keep-alive apps hide), and the tray
 * menu quits. Escape closes Vitrine's own About window.
 */
import { clipboard, Menu, type BrowserWindow, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { isSafeExternal } from '../core/links';
import type { AppContext } from './context';
import { openExternal, type WindowRole } from './navigation';
import { clampOpacity, matchShortcut, nextZoom, redactUrl, type ShortcutAction } from './util';

export interface ShortcutHooks {
  /** Run the surface census and tell the user where the report went. */
  inspect(): void;
  /** Capture the main window and tell the user where the PNG went. */
  screenshot(): void;
}

export function toggleDevTools(wc: WebContents): void {
  if (wc.isDevToolsOpened()) wc.closeDevTools();
  else wc.openDevTools({ mode: 'detach' });
}

function runAction(ctx: AppContext, win: BrowserWindow, role: WindowRole, action: ShortcutAction, hooks: ShortcutHooks): void {
  const wc = win.webContents;
  switch (action) {
    case 'reload':
      wc.reload();
      break;
    case 'reload-hard':
      wc.reloadIgnoringCache();
      break;
    case 'devtools':
      toggleDevTools(wc);
      break;
    case 'zoom-in':
      wc.setZoomFactor(nextZoom(wc.getZoomFactor(), 1));
      break;
    case 'zoom-out':
      wc.setZoomFactor(nextZoom(wc.getZoomFactor(), -1));
      break;
    case 'zoom-reset':
      wc.setZoomFactor(role === 'main' ? ctx.spec.zoom : 1);
      break;
    case 'back':
      if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      break;
    case 'forward':
      if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
      break;
    case 'copy-url':
      clipboard.writeText(wc.getURL());
      ctx.log.info('copied the current URL');
      break;
    case 'open-browser': {
      const url = wc.getURL();
      if (isSafeExternal(url)) openExternal(ctx, url, 'shortcut');
      else ctx.log.info(`not opening ${redactUrl(url)} in the browser`);
      break;
    }
    case 'toggle-glass':
      ctx.theming?.toggleGlass();
      break;
    case 'opacity-up':
    case 'opacity-down': {
      const t = ctx.theming;
      if (!t) break;
      const next = clampOpacity(t.opacity + (action === 'opacity-up' ? 0.05 : -0.05));
      if (next !== null) t.setOpacity(next);
      break;
    }
    case 'inspect':
      hooks.inspect();
      break;
    case 'toggle-dnd':
      ctx.setDnd(!ctx.dnd);
      break;
    case 'screenshot':
      hooks.screenshot();
      break;
    case 'escape':
      win.close();
      break;
  }
}

export function attachShortcuts(ctx: AppContext, win: BrowserWindow, role: WindowRole, hooks: ShortcutHooks): void {
  const wc = win.webContents;
  wc.on('before-input-event', (event, input) => {
    let action: ShortcutAction | null;
    try {
      action = matchShortcut(input, role);
    } catch {
      return;
    }
    if (!action) return;
    event.preventDefault();
    try {
      runAction(ctx, win, role, action, hooks);
    } catch (err) {
      ctx.log.warn(`shortcut ${action} failed`, err);
    }
  });
}

/** Drop leading, trailing and doubled separators. */
function tidy(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  const out: MenuItemConstructorOptions[] = [];
  for (const item of items) {
    if (item.type === 'separator' && (out.length === 0 || out[out.length - 1]!.type === 'separator')) continue;
    out.push(item);
  }
  while (out.length > 0 && out[out.length - 1]!.type === 'separator') out.pop();
  return out;
}

export function attachContextMenu(ctx: AppContext, win: BrowserWindow): void {
  const wc = win.webContents;
  wc.on('context-menu', (_event, p) => {
    try {
      const items: MenuItemConstructorOptions[] = [];
      const sep: MenuItemConstructorOptions = { type: 'separator' };

      if (p.misspelledWord) {
        const suggestions = p.dictionarySuggestions.slice(0, 6);
        for (const s of suggestions) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
        if (suggestions.length === 0) items.push({ label: 'No suggestions', enabled: false });
        items.push({
          label: 'Add to dictionary',
          click: () => {
            wc.session.addWordToSpellCheckerDictionary(p.misspelledWord);
            wc.replaceMisspelling(p.misspelledWord); // clears the red underline
          },
        });
        items.push(sep);
      }

      if (p.linkURL) {
        const link = p.linkURL;
        items.push({ label: 'Open link in browser', enabled: isSafeExternal(link), click: () => openExternal(ctx, link, 'context menu') });
        items.push({ label: 'Copy link address', click: () => clipboard.writeText(link) });
        items.push(sep);
      }

      if (p.mediaType === 'image' && p.srcURL) {
        const src = p.srcURL;
        items.push({ label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) });
        items.push({ label: 'Save image', enabled: /^(https?|data|blob):/i.test(src), click: () => wc.downloadURL(src) });
        items.push(sep);
      }

      const f = p.editFlags;
      if (p.isEditable) {
        items.push(
          { label: 'Cut', enabled: f.canCut, click: () => wc.cut() },
          { label: 'Copy', enabled: f.canCopy, click: () => wc.copy() },
          { label: 'Paste', enabled: f.canPaste, click: () => wc.paste() },
          { label: 'Select all', enabled: f.canSelectAll, click: () => wc.selectAll() },
        );
      } else {
        if (p.selectionText.trim() !== '') items.push({ label: 'Copy', enabled: f.canCopy, click: () => wc.copy() });
        items.push({ label: 'Select all', click: () => wc.selectAll() });
      }
      items.push(sep);
      items.push({
        label: 'Inspect element',
        click: () => {
          if (!wc.isDevToolsOpened()) wc.openDevTools({ mode: 'detach' });
          wc.inspectElement(p.x, p.y);
        },
      });

      Menu.buildFromTemplate(tidy(items)).popup({ window: win });
    } catch (err) {
      ctx.log.warn('context menu failed', err);
    }
  });
}
