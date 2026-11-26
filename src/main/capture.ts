/**
 * Window screenshots (`vitrine ctl <id> screenshot`, Ctrl+Alt+S): the page as rendered,
 * transparency included, so captures show exactly what niri composites over the wallpaper
 * (the compositor's blur and border are not part of it).
 *
 * `webContents.capturePage()` copies the renderer's last frame. On a transparent window the
 * frame keeps its alpha, and `toPNG()` writes it. On HiDPI outputs the image is captured at the
 * device scale factor; it is saved at that scale, not resampled to 1×.
 *
 * Default location: stateDir()/screenshots/<id>-<ISO>.png (mode 600: pages hold mail and chats).
 * A hidden or minimised window can't be captured (it renders nothing): focus it first.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BrowserWindow } from 'electron';
import { stateDir } from '../core/paths';
import { defaultScreenshotFile, withTimeout } from './util';

const CAPTURE_TIMEOUT_MS = 5000;

export interface ScreenshotResult {
  file: string;
  width: number;
  height: number;
}

export function screenshotsDir(): string {
  return path.join(stateDir(), 'screenshots');
}

/** Capture `win` to `file` (or the default location). Rejects when there is nothing to capture. */
export async function captureWindow(win: BrowserWindow | null, id: string, file: string | null): Promise<ScreenshotResult> {
  if (!win || win.isDestroyed()) throw new Error('the app window is not open');
  // A hidden (keep-alive) or minimised window produces no frames, and capturePage() would
  // never settle (seen in the smoke test), so refuse up front; the timeout is a backstop.
  if (!win.isVisible() || win.isMinimized()) throw new Error('the window is hidden; focus it first (vitrine focus <id>)');
  const image = await withTimeout(win.webContents.capturePage(), CAPTURE_TIMEOUT_MS, 'the page did not produce a frame in time');
  if (image.isEmpty()) throw new Error('the page has not painted yet');
  const scales = image.getScaleFactors();
  const scaleFactor = scales.length > 0 ? Math.max(...scales) : 1;
  const png = image.toPNG({ scaleFactor });
  const { width, height } = image.getSize(scaleFactor);
  const explicit = file !== null;
  const target = file ?? defaultScreenshotFile(screenshotsDir(), id);
  // An explicit path is the user's choice; the default folder holds private captures.
  fs.mkdirSync(path.dirname(target), { recursive: true, ...(explicit ? {} : { mode: 0o700 }) });
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    // 'wx' (O_EXCL): never write through a symlink someone planted at the temp name.
    fs.writeFileSync(tmp, png, explicit ? { flag: 'wx' } : { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, target);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* never written */
    }
    throw err;
  }
  return { file: target, width, height };
}
