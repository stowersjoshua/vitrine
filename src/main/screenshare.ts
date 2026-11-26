/**
 * Screen sharing (getDisplayMedia) on Wayland.
 *
 * Without a display-media handler Electron rejects getDisplayMedia with NotSupportedError
 * (research §12). On Wayland, `desktopCapturer.getSources()` *is* the system picker: it opens
 * the xdg-desktop-portal dialog (xdg-desktop-portal-gnome on niri) and returns the single
 * source the user picked. So: call it exactly once per request (every call is a new portal
 * session), hand that source to the callback, never re-query. Video only: loopback audio is
 * Windows-only, and PulseAudio loopback would echo the call back into itself.
 *
 * Cancel or failure → callback(null), which rejects the page's promise with AbortError.
 * (Passing `{}` when video was requested throws "Video was requested, but no video stream
 * was provided", so null is the correct "no".)
 *
 * Who may ask: the same rule as every other permission (navpolicy.ts decidePermission) with
 * `display-capture`: the request's security origin must be one of the app's own origins, in
 * a frame of the app's main window whose top-level page is the app's too. A page an identity
 * provider redirected to, a popup or a third-party iframe can't open the portal picker (where
 * the user would take it for the app's own request).
 */
import { desktopCapturer, webContents, type DisplayMediaRequestHandlerHandlerRequest, type Streams } from 'electron';
import type { AppContext } from './context';
import { isPopup } from './navigation';
import { decidePermission, type PermissionWindow } from './navpolicy';
import { errorMessage, redactUrl } from './util';

/** Is this display-media request from the app's own origin in the app's own main window? */
function requestAllowed(ctx: AppContext, request: DisplayMediaRequestHandlerHandlerRequest): { ok: boolean; why: string } {
  const frame = request.frame;
  if (!frame || frame.detached) return { ok: false, why: 'the requesting frame is gone' };
  const owner = webContents.fromFrame(frame);
  const main = ctx.liveWindow()?.webContents;
  const window: PermissionWindow = owner && main && owner.id === main.id ? 'main' : owner && isPopup(owner) ? 'popup' : 'other';
  let topOrigin: string | undefined;
  try {
    topOrigin = (frame.top ?? frame).origin;
  } catch {
    topOrigin = undefined;
  }
  const ok = decidePermission({
    permission: 'display-capture',
    app: ctx.spec,
    window,
    requestingOrigin: request.securityOrigin,
    topOrigin,
    isMainFrame: frame.parent === null,
  });
  return { ok, why: ok ? '' : `${redactUrl(request.securityOrigin)} (${window === 'other' ? 'not an app' : window} window) is not the app's own page` };
}

export function installScreenShare(ctx: AppContext): void {
  let pending = false;
  try {
    ctx.session.setDisplayMediaRequestHandler((request, callback) => {
      let answered = false;
      const answer = (streams: Streams | null) => {
        if (answered) return;
        answered = true;
        try {
          callback(streams);
        } catch (err) {
          ctx.log.warn('screenshare: callback rejected the stream', err);
          if (streams !== null) {
            try {
              callback(null);
            } catch {
              /* already settled */
            }
          }
        }
      };
      if (!ctx.spec.permissions.includes('display-capture')) {
        ctx.log.info('screenshare: denied (add "display-capture" to permissions to allow)');
        answer(null);
        return;
      }
      const allowed = requestAllowed(ctx, request);
      if (!allowed.ok) {
        ctx.log.warn(`screenshare: denied: ${allowed.why}`);
        answer(null);
        return;
      }
      if (!request.videoRequested) {
        ctx.log.info('screenshare: audio-only capture requested; not supported on Linux');
        answer(null);
        return;
      }
      if (pending) {
        // A second request while the portal dialog is up would open a second portal session.
        ctx.log.info('screenshare: a share request is already waiting for the portal');
        answer(null);
        return;
      }
      pending = true;
      ctx.log.info('screenshare: asking the portal for a source');
      desktopCapturer
        .getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } })
        .then((sources) => {
          const source = sources[0];
          if (!source) {
            ctx.log.info('screenshare: the portal returned no source');
            answer(null);
            return;
          }
          if (sources.length > 1) ctx.log.debug(`screenshare: ${sources.length} sources returned; using the first`);
          ctx.log.info('screenshare: sharing the selected source (video only)');
          answer({ video: source });
        })
        .catch((err: unknown) => {
          // "Failed to get sources." is what a cancelled portal dialog looks like.
          ctx.log.info(`screenshare: cancelled or failed (${errorMessage(err)})`);
          answer(null);
        })
        .finally(() => {
          pending = false;
        });
    });
  } catch (err) {
    ctx.log.error('screenshare: could not install the display-media handler', err);
  }
}
