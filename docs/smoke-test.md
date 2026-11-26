# Smoke test: booting the real app

Unit tests cover the pure modules. This smoke test covers the part they can't: Electron
actually starting, the sandboxed preload loading, the CSS reaching every frame, the control
socket, captures with real transparency, and a clean exit. It runs the real Electron binary
under Xvfb in a throwaway container, drives it through `vitrine ctl`, and checks every result.

It was first run on 2026-11-26 (Electron 45.5.0, Chromium 156) on a RHEL 9 host that can't
run Electron itself (no GTK3, cairo, pango or cups).

## Running it

```sh
npm run build
scripts/smoke-docker.sh                      # lab-dusk lab-dawn probe offline tray launcher (no network)
scripts/smoke-docker.sh hero                 # Theme Lab captures for docs/media
scripts/smoke-docker.sh gmessages gmessages-dawn   # live Google Messages (turns the network on)
```

Results go to `$OUT/vitrine-smoke-<time>/` (default `OUT=${TMPDIR:-/tmp}/vitrine-smoke`):
`summary.txt` holds one PASS/FAIL/NOTE line per check, and each scenario folder holds the
Electron log, the Vitrine log, captures with their alpha statistics, and inspect reports. The
script exits non-zero if any check fails.

### What the script does on the host

The host is shared with other work, so the script is deliberately polite:

1. It waits until `MemAvailable` is at least 5000 MB **and** the 1-minute load is below 5,
   re-checking every 2 minutes for up to 20 minutes (`MIN_AVAIL_MB`, `MAX_LOAD`, `WAIT_MAX_S`).
2. It runs one container, with the client under `nice -n 19`:

   ```sh
   docker run --rm --name vitrine-smoke-<time> \
     --cpus=2 --memory=2g --memory-swap=2g --shm-size=512m \
     --network none \                 # "bridge" only for the gmessages scenarios
     --entrypoint bash \
     -v "$PWD:/vitrine:ro" -v "$OUT/vitrine-smoke-<time>:/out" \
     selenium/standalone-chrome:110.0 /vitrine/scripts/smoke-docker.sh --inside <scenarios>
   ```

3. A watchdog kills that container (by its name, never any other container) after 10 minutes
   (`RUN_MAX_S`). The output folder is `chmod 777` because the image runs as `seluser` (uid 1200).

`selenium/standalone-chrome:110.0` (Ubuntu 20.04) is used because it already has Xvfb and
everything Chromium links against. No other image is pulled, and nothing is installed into it.

### What happens inside the container

```sh
Xvfb :99 -screen 0 1600x1000x24 -nolisten tcp &
export DISPLAY=:99 VITRINE_HOME=/tmp/vh-<scenario> PATH=/tmp/stubs:$PATH BROWSER=true
ELECTRON_ENABLE_LOGGING=1 VITRINE_DEBUG=1 \
  /vitrine/node_modules/electron/dist/electron --no-sandbox --inspect=127.0.0.1:9229 \
  /vitrine/dist/main/main.js run lab &
ELECTRON_RUN_AS_NODE=1 /vitrine/node_modules/electron/dist/electron /vitrine/bin/vitrine.js ctl lab status
```

- `--no-sandbox` is required: the container has no user namespaces and `chrome-sandbox`
  isn't setuid. **`--disable-gpu` is not needed**: the GPU process falls back to SwiftShader
  on Xvfb. Pass extra switches with `ELECTRON_FLAGS=...` if a future image needs them.
- `ELECTRON_ENABLE_LOGGING=1` puts renderer console output, preload errors included, into
  `electron.log`.
- `--inspect` lets [`scripts/smoke-eval.mjs`](../scripts/smoke-eval.mjs) evaluate JavaScript in
  the main process (`win.setSize(...)`, or `page(js)` in the page) without adding test hooks
  to Vitrine.
- `/tmp/stubs` holds stand-in `xdg-open` and `xdg-email` scripts (Electron's
  `shell.openExternal` runs them from `PATH`; `mailto:` goes to `xdg-email`). They append
  `<tool> <url>` to `/tmp/xdg-open.log`, so the offline page's "Open in browser" never starts a
  browser and the test can see exactly what reached the OS. `BROWSER=true` alone is not enough:
  with `DISPLAY` set, the image's `xdg-open` asks the `x-scheme-handler/http` default (the
  image's Google Chrome) before it looks at `$BROWSER`.
- [`scripts/png-stats.mjs`](../scripts/png-stats.mjs) decodes the captures (no dependencies)
  and reports alpha min/max/mean and the translucent share.
- The CLI runs through Electron-as-Node, so the container needs no Node of its own.

### Scenarios

| Scenario | Checks |
| --- | --- |
| `lab-dusk`, `lab-dawn` | Boots; control socket answers; `status` (palette, `visible`, `dnd`); `--vitrine-*` resolve with the right scheme; `html` is translucent glass-0; `__vitrine.openExternal` exists on this `vitrine:` page; notification shim installed; `#mail`/`#messages`/`#palette`/`#glass` select tabs; each capture has alpha < 255; `inspect`; `toggle-glass` makes the capture fully opaque; `set-opacity 0.5` lowers mean alpha; `dnd`; `reload-theme`; `screenshot` to the default folder; a directory is refused as a path; `quit` exits 0 and removes the socket; no ERROR lines and no preload errors in the logs. Dawn is selected through `config.toml` (`[theme] source = "builtin"`, `fallback = "vitrine-dawn"`). |
| `probe` | A local HTTP page with a same-origin and a cross-origin (OOPIF) iframe: shim present **before the page's first inline script**; `Notification.permission` granted from config; the remote page's bridge has no `openExternal`; `data-vitrine-subframe` set in both iframes, not on the top document; iframe roots stay transparent; theme CSS reaches the cross-origin frame; no bridge in sub-frames; `inspect` covers all 3 frames; `new Notification()` reaches main; the generic adapter leaves the page translucent. |
| `offline` | Connection refused → branded offline page; it has `__vitrine.openExternal`; "Open in browser" is shown, and clicking it reaches main and passes `isSafeExternal`; a `mailto:` from the bridge is refused without a click, allowed right after a real click (`sendInputEvent`), and refused again once that click is used up; the `xdg-open`/`xdg-email` stubs received exactly the two allowed URLs. |
| `tray` | Native bitmaps are BGRA (bytes `[0,0,255,255]` encode as red); tray created; unread count from `(3) Tray`; badge drawn without errors. With a StatusNotifier host (a stand-in `busctl` on `PATH` that answers `NameHasOwner` with `b true`): keep-alive close hides; screenshot of the hidden window is refused at once; `focus` shows it again; clean quit. Without one: the log says closing will quit, and closing the keep-alive window exits 0 and removes the socket. |
| `launcher` | `vitrine run lab` through the CLI launcher (`src/cli/launcher.ts`) in its plain-Node mode: without `--no-sandbox` Chromium aborts at start-up and the launcher reports it (exit code 133, Chromium's FATAL line quoted) instead of "Started"; with `VITRINE_ELECTRON_FLAGS=--no-sandbox` it prints "Started" as soon as the control socket answers; a second `run` says "already running; focused it"; the detached app exits on `quit`. |
| `hero` | Theme Lab at niri column sizes (470/840/520 × 852), dusk and dawn, opacity 0.78 and 0.62, switched live by rewriting `config.toml`. |
| `gmessages`, `gmessages-dawn` | `google-messages` preset with `--url https://messages.google.com/web/authentication`: `--vitrine-*` resolve; no `openExternal`; the page sees the palette's `prefers-color-scheme`; text census (every visible text colour and the site rule behind it), declaration census (site rules that still hard-code Google's palette), `inspect`; glass and opaque captures. No sign-in. |

Every launch also checks that the runtime directory (`$VITRINE_HOME/run`, created by Vitrine) is mode 700 and the socket 600, and records which path of the show-after-first-CSS gate showed the window (`show-path.json`, a NOTE line, and a check that it was the gate and not the 1.5 s or 3 s fallback).

The last full runs (2026-11-26, after the hardening; see
[Re-run after hardening](#re-run-after-hardening-2026-11-26)): 135 checks (default set) and 189
(all scenarios), with 0 failures. Before the hardening: 102 and 136.

## README media

| File | Source |
| --- | --- |
| `docs/media/lab-mail.png`, `lab-messages.png`, `lab-palette.png` | Raw 1200×800 captures from `lab-dusk` (vitrine-dusk, opacity 0.78), alpha intact |
| `docs/media/google-messages-auth.png` | Raw 1100×820 capture from `gmessages`. The pairing URL redirects to the public welcome page, which has no QR code and no personal data. |
| `docs/media/captures/*.png` | Inputs for the hero: `hero` captures, vitrine-dusk at `opacity = 0.62` |
| `docs/media/hero.png` | `node scripts/make-hero.mjs` (1600×900) |

[`scripts/make-hero.mjs`](../scripts/make-hero.mjs) builds one SVG and renders it with
`@resvg/resvg-js`. The SVG holds a brand-palette wallpaper, and for each column the same
wallpaper put through `feGaussianBlur` and clipped to the window's 14 px rounded rect (what
niri's `blur { xray true }` shows through a transparent window). It adds a soft shadow and a
focus ring on the middle column, then draws the capture on top, unmodified. The compositor's
contribution (blur, corners, shadow, ring, layout) is simulated. Every pixel inside a window
is Vitrine's own render. The hero uses `opacity = 0.62` (a normal `[theme]` setting) because
at the default 0.78 little of the blur shows.

## Findings

### Risky assumptions, checked against the real thing

| Assumption | Result |
| --- | --- |
| The compiled preload references `exports` under the sandbox | **Fine.** Electron 45's sandboxed preload wrapper provides `exports` and `module`; the preload loads in every frame. A `preload-error` listener now logs any future failure as an ERROR. |
| Notification shim timing | **Fine.** `webFrame.executeJavaScript` from the preload installs the shim before the page's first inline `<script>` runs (`probe` checks this from inside the page). |
| Tray bitmaps are BGRA | **Confirmed** on Linux: `createFromBitmap([0,0,255,255])` encodes as red. The badge drew without errors. |
| `ready-to-show` on transparent windows | **Fires** (about 0.4 s after start, on X11). The 3 s fallback never triggered. |
| Preload and CSS injection per frame | **Works** in same-origin and cross-origin (out-of-process) iframes; sub-frames get `data-vitrine-subframe`, and their roots stay transparent. |

### What broke and how it was fixed

1. **Screenshots of a hidden window hung.** `webContents.capturePage()` never settles for a
   hidden (keep-alive) window, so `ctl screenshot` hung until the client gave up. `captureWindow`
   now refuses hidden or minimised windows at once ("focus it first") and has a 5 s timeout
   as a backstop (`src/main/capture.ts`).
2. **Dark text on dark glass.** Vitrine never told Chromium the palette's scheme, so a dark
   palette over a page that follows the system (Google Messages' public pages) painted the
   page's light-mode text (`#1f1f1f`, `#202124`) on dark glass. Theming now sets
   `nativeTheme.themeSource` to the palette scheme (`'system'` with theming off), so
   `prefers-color-scheme` matches the glass (`src/main/theming.ts`).
3. **Material adapter misses** (found with the census, `src/core/theme/material.ts`):
   - Angular Material's legacy dark theme re-declares component tokens on each component
     host (`.dark-theme .gmat-mdc-button.mat-primary { --mat-button-filled-container-color:
     #8ab4f8 }`), which beats the value Vitrine set on `<body>`, so buttons stayed Google blue.
     The token table is now also declared on the component hosts. `.mat-accent` (Google's
     neutral grey) and `.mat-warn` keep the site's colours.
   - Added mappings for state layers and accents (form-field focus and caret, slide-toggle,
     slider, radio, checkbox, tabs, chips), Messages' app-level tokens (`--mat-menu-color`,
     `--mdc-switch-*`, snackbar, `--icon-button-color`, `--mention-pill-incoming-bg`), and
     the public pages (`mw-welcome-page-container`, `mw-landing-page-footer`,
     `mw-landing-page-header`, `mw-main-landing`, `mw-sign-in-banner`, and
     `--logo-text-color` on `mws-icon`).
   - Result: tokens on the live page that still hold a Google literal went from **50 to 1**
     (`--mat-slide-toggle-disabled-selected-icon-color`). The material snapshot was updated
     deliberately, and new unit tests cover the host selectors and the welcome-page tokens.
4. **Theme Lab, Glass tab:** the 3D layer stack rose about 190 px above its box and covered the
   intro text. The scene now sits lower in a taller box (`assets/lab/lab.css`).
5. **Smoke tooling:** the watchdog's `sleep` held the caller's output pipe open, so every run
   took the full 10 minutes. Its output now goes to a file, and the sleep is cancelled.

### Changes made before the first boot

- `dnd` and `screenshot` control commands, and the `dnd` and `visible` status fields
  (`src/main/control.ts`, `src/main/capture.ts`). Screenshots keep alpha, are saved at the
  display's scale factor, go to `stateDir()/screenshots/<id>-<ISO>.png` (mode 600) or to an
  absolute `path`; the CLI resolves a relative path against its own working directory.
- The preload marks `<html>` in sub-frames with `data-vitrine-subframe`, including when the
  parser creates `<html>` late or `document.open()` replaces it.
- `__vitrine.openExternal(url)`: exposed only when `location.protocol === 'vitrine:'`.
  Main checks again that the sender is the top-level frame of one of our windows showing a
  `vitrine:` page, then applies `isSafeExternal` and the rate limit.
- Keyboard shortcuts moved off the web apps' keys: F5 / Ctrl+Alt+R reload, Shift+F5 /
  Ctrl+F5 hard reload, F12 / Ctrl+Alt+I devtools, Ctrl+= / - / 0 zoom, Alt+Left/Right history,
  Ctrl+Alt+G glass, Ctrl+Alt+Up/Down opacity, Ctrl+Alt+K inspect, Ctrl+Alt+C copy URL,
  Ctrl+Alt+O open in browser, Ctrl+Alt+D do not disturb, Ctrl+Alt+S screenshot. There is no
  quit or close shortcut. Escape still closes the About window. The Theme Lab's Glass tab lists
  the new set.
- The Theme Lab honours `#mail`, `#messages`, `#palette` and `#glass`.
- Script errors in Vitrine's own pages are logged as warnings. Remote pages' consoles stay
  out of the log.

### Google Messages census (welcome page, not signed in)

- `/web/authentication` redirects to `/web/welcome` (Google-account sign-in landing), with
  `body.material-next-msg.dark-theme`, so the legacy (GM2) theme, not `gm3-bc25-active`.
- 489 colour tokens, **0 opaque surfaces**: everything large is glass. The largest painted
  surface is `div.content-container` at glass-2 (`rgba(13, 15, 39, 0.55)` on dusk).
- Largest token groups: `--cal-sys-color-*` 49, `--gm3-sys-color-*` 49, `--mat-form-field-*`
  48, `--mat-slide-toggle-*` 39, `--mat-list-*` 19, `--mat-sys-on-*` 17, `--mat-sys-surface*`
  10. The stylesheet ships the whole signed-in app's component tokens (`mws-message-part-content`,
  `mws-conversation-list-item`, …), which match the adapter's existing tables.
- After the fixes, all text uses palette roles (`--welcome-page-font-color` and
  `--logo-text-color` → on-surface, subtitle and footer → on-surface-variant), and both
  Sign in buttons use the palette primary.

### Observations specific to Xvfb (not fixed)

- Chromium logs D-Bus errors (no session or system bus in the container) and "libnotify not
  found". Vitrine logs one expected warning: notifications aren't supported here.
- On dusk, Google Messages shows a faint rectangle behind the footer links. Nothing on the
  page paints there (checked with `elementsFromPoint`: the footer is transparent over the
  content container). It looks like a SwiftShader raster artifact.
- Without a window manager, `win.setSize` works directly. On niri the compositor sizes
  windows.

### Remaining risks for real niri / Wayland use

- **Wayland transparency is untested.** Everything here ran on X11 (Xvfb, SwiftShader). The
  captures prove the renderer produces alpha, not that the Ozone-Wayland surface is ARGB and
  that niri blurs behind it. Check this first on a real session (`vitrine run lab`, then
  `Ctrl+Alt+G`).
- `ready-to-show` on Wayland, the app-id `vitrine-<id>` (niri window rules), focus through niri
  IPC and xdg-activation, and the StatusNotifierItem tray in Waybar are all untested.
- Notification display and click → focus are untested (the container has no libnotify and no
  daemon). The page → shim → main path and DND suppression are tested.
- The screen-share portal path is untested.
- HiDPI: captures were at scale 1 only; saving at the display's scale factor is untested at
  1.25, 1.5 and 2.
- Signed-in UIs (Outlook, Teams, the Google Messages conversation view with `gm3-bc25-active`)
  were not exercised. Their adapters are only unit-tested against researched tokens; run
  `vitrine inspect <id>` once signed in.
- Ctrl+Alt shortcuts can collide with niri binds in a user's config (niri takes them
  first). On Wayland, AltGr reports as AltGraph, not Ctrl+Alt, so international layouts
  should be unaffected.

## Re-run after hardening (2026-11-26)

Re-run on top of `c94a831` (the security and first-run review fixes: origin-scoped
permissions, bounded sign-in leniency, the bridge only on app origins, gated external
launches, themed first paint, the launcher's early-exit detection, the private runtime
directory, notification and download limits). Same image and Electron (45.5.0). One scenario
per container, each started only once the host had at least 5000 MB available and a load
below 5. The host was busy for about an hour in total (the longest single wait was 28
minutes), and nothing ran outside that gate.

### Results

| Scenario | Checks | Failures | First CSS acked → window shown |
| --- | --- | --- | --- |
| `lab-dusk` | 33 | 0 | 330 → 418 ms |
| `lab-dawn` | 33 | 0 | 239 → 305 ms |
| `probe` | 20 | 0 | 178 → 195 ms |
| `offline` | 15 | 0 | 264 → 283 ms |
| `tray` | 23 | 0 | 291 → 312 ms |
| `launcher` | 11 | 0 | 261 → 310 ms |
| `gmessages` | 13 | 0 | 553 → 608 ms |
| `gmessages-dawn` | 13 | 0 | 630 → 654 ms |
| `hero` | 28 | 0 | 284 → 343 ms |

189 checks, 0 failures (135 in the default set), on the final tree. Times are measured from the
app's `starting` log line. `npx tsc --noEmit` is clean, and `npx vitest run` passes 918 tests
with exit code 0.

What the hardening changed, checked in real Electron:

- **Show after the first CSS.** No deadlock. Every launch (the Lab, an http page with
  iframes, the offline page, live Google Messages, and a `vitrine run` launch) was shown by the
  gate on the preload's `vitrine:css-applied` ack, 17 to 88 ms after it. The "CSS served +
  100 ms" path, the 1.5 s fallback and the 3 s fallback never fired.
- **Palette cache.** The tray scenario's second launch started from the cached palette
  (`theme: starting with the cached palette (builtin:vitrine-dusk)`).
- **Runtime directory.** Vitrine creates `$VITRINE_HOME/run` itself, mode 700, with the socket
  at mode 600. `ensurePrivateDir` accepts it and the CLI connects. The script never creates
  that directory, so it needed no fix.
- **Bridge.** `vitrine:` pages (the Lab, the offline page) get `openExternal`. App-origin pages
  (the probe on `http://127.0.0.1`, messages.google.com) get `closeNotification`, `focus` and
  `notify`, and no `openExternal`. Sub-frames get nothing. The loopback http app still gets
  the notification shim before its first script, with `Notification.permission` granted.
- **External launches.** "Open in browser" (http, no gesture) passes on the quiet budget. A
  `mailto:` from the bridge is refused without a gesture, allowed once right after a real
  click, and refused again after that. Exactly `xdg-open http://127.0.0.1:9999/` and
  `xdg-email mailto:…` reached the OS.
- **Keep-alive needs a tray host.** With a StatusNotifier host, close hides and `focus`
  brings the window back, as before. Without one, close quits with exit code 0.
- **Launcher.** The sandbox abort is reported as "lab was killed by SIGTRAP during start-up",
  with Chromium's FATAL line, and exit code 133. A good start prints "Started" after about
  0.7 s, as soon as the socket answers, and a second `run` focuses the app over the socket.
- **Google Messages** still themes: 489 colour tokens, 0 opaque surfaces,
  `prefers-color-scheme` follows the palette, and the capture is pixel-identical to
  `docs/media/google-messages-auth.png`.
- **Logs.** No ERROR line in any Vitrine log. The WARN lines are the expected ones: no
  libnotify, the deliberately refused connection, the two deliberately refused `mailto:`s, and
  the deliberately refused screenshot of the hidden window.

### Regressions found and fixed

1. **The unit suite failed with `ReferenceError: window is not defined`**
   (`src/preload/preload.ts`). The `vitrine:css-applied` ack added by the hardening compared
   `window === window.top` without a guard. Under vitest there is no `window`, so this was an
   unhandled rejection, and `npx vitest run` exited 1 even though all 916 tests passed. In
   Electron the ack worked (it is what showed every window above). The preload now uses its
   existing `isMainFrame()` (`process.isMainFrame`, with a guarded fallback). Two new tests in
   `test/main-preload-shim.test.ts` check that applying CSS without a window doesn't throw and
   that exactly one ack is sent, from the main frame only. The second fails on the old code.
2. **The `tray` scenario no longer matched the keep-alive rule** (first-run review, item 7).
   Keep-alive windows now hide only while a StatusNotifier host is on the session bus. The
   container has no bus, so the old "closing hides" step would see the app quit, and the
   hidden-screenshot, focus and quit checks after it would fail. The scenario now runs twice:
   once with a stand-in `busctl` that reports a host (the old checks), and once without one
   (close quits with exit code 0). This was a script-only change; the new behaviour is
   intended.
3. **"Open in browser" started the image's Google Chrome** (smoke tooling, older than the
   hardening). `BROWSER=true` didn't prevent it (see the container section), so a second
   browser ran inside the 2 GB container, and its GPU and X errors landed in
   `offline/electron.log`. Stub `xdg-open` and `xdg-email` scripts now record each call, and
   `offline` checks the recorded URLs.

New in the script: the runtime-directory mode check and the show-path check on every launch,
the gesture-gate and OS-handler checks in `offline`, the two tray phases, and the `launcher`
scenario (now in the default set). Inside the container the CLI runs under Electron-as-Node.
There `runtimeMode()` reports `packaged` (`process.defaultApp` is unset), and `launchArgv`
would leave out `dist/main/main.js`. So `launcher` runs the CLI through a wrapper that hides
`process.versions.electron`, which gives the same path as plain Node in a source checkout.
This isn't a product issue: no supported launcher runs the CLI that way.

### Media

The media were not regenerated. `lab-*.png`, the hero's `messages` and `palette` inputs, and
`google-messages-auth.png` are pixel-identical to the fresh captures. The hero's
`captures/mail-840x852.png` differs in 5 % of its pixels, all in the reading pane. The
committed capture has a vertical scrollbar there (the sender's address wraps, the header grows
and the pane overflows); the fresh one has none (the address is cut off with an ellipsis).
This is the Lab mock's own layout settling into one of two stable states, depending on how the
window was resized before. `assets/lab` hasn't changed since `b856fad`, and the colours and
glass are identical. Both re-runs gave the state without the scrollbar.

### Observations (not fixed)

- Once in three `offline` runs, Chromium logged `Message 0 rejected by interface
  blink.mojom.WidgetHost` right after the error page was replaced by the offline page. It is
  an IPC message from the discarded widget, inside Chromium, and none of the checks were
  affected.
- `gmessages` logs ALSA errors: Chromium's audio service starts on that page and finds no
  sound card in the container.
