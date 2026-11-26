/**
 * Branded offline / load-failure page. When the main frame fails to load (anything but
 * net::ERR_ABORTED and unknown-scheme links), show vitrine://app/offline.html with the failed
 * URL, error code and description; the page retries on its own. If Vitrine's own page can't
 * load either, fall back to a self-contained data: page that retries with a meta refresh.
 */
import type { WebContents } from 'electron';
import type { AppContext } from './context';
import { errorPageUrl, redactUrl, shouldShowErrorPage } from './util';

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** A last-resort page that needs nothing but the HTML itself. */
export function fallbackErrorHtml(appName: string, failedUrl: string, description: string): string {
  const name = escapeHtml(appName);
  const retry = /^https?:/i.test(failedUrl) ? `<meta http-equiv="refresh" content="15;url=${escapeHtml(failedUrl)}">` : '';
  return `<!doctype html><html><head><meta charset="utf-8">${retry}<title>${name} — offline</title>
<style>html{color-scheme:light dark;background:transparent;font:15px/1.5 system-ui,sans-serif}
body{margin:0;min-height:100vh;display:grid;place-items:center}
main{max-width:30em;margin:1em;padding:1.5em 2em;border-radius:14px;background:color-mix(in srgb,Canvas 70%,transparent);text-align:center}
h1{font-size:1.3em;margin:0 0 .4em}p{margin:.3em 0;opacity:.8}</style></head>
<body><main><h1>Can't reach ${name}</h1><p>${escapeHtml(description || 'The page failed to load.')}</p>
<p>${retry ? 'Retrying in 15 seconds.' : ''} Press Ctrl+R to reload.</p></main></body></html>`;
}

export function attachErrorPage(ctx: AppContext, wc: WebContents): void {
  let lastFailedUrl = '';
  wc.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame) return;
    if (code === -3) return; // ERR_ABORTED: cancelled, superseded, or became a download
    ctx.log.warn(`load failed (${code} ${description}) for ${redactUrl(url)}`);
    if (url.startsWith('data:')) return; // the last-resort page itself: nothing further to try
    if (url.toLowerCase().startsWith('vitrine:')) {
      // Our own page failed: don't loop through it again.
      const html = fallbackErrorHtml(ctx.spec.name, lastFailedUrl || ctx.spec.url, description);
      wc.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => undefined);
      return;
    }
    if (!shouldShowErrorPage(code, url)) return;
    lastFailedUrl = url;
    wc.loadURL(errorPageUrl(url, code, description, ctx.spec.name)).catch((err: unknown) => {
      // did-fail-load fires again for the error page itself and takes the fallback path.
      ctx.log.debug(`error page did not load (${String(err)})`);
    });
  });
}
