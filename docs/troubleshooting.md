# Troubleshooting

Start with:

```sh
vitrine doctor
```

It checks the whole stack and suggests a fix for every problem. Each check is explained
[at the end of this page](#vitrine-doctor-explained). For a bug report, attach
`vitrine doctor --json`.

## Nothing appears after `vitrine run`, a launcher or a keybind

`vitrine run` watches a new Electron for 1.5 s. If it dies in that time, `run` prints the last
lines of `~/.local/state/vitrine/logs/<id>.stdio.log` and exits with Electron's code, and
`vitrine focus` (a keybind, with no terminal) sends a desktop notification through
`notify-send` saying so. The usual causes, all checked by `vitrine doctor`:

- **A missing shared library** (`error while loading shared libraries: libgtk-3.so.0`):
  the **Electron libraries** check lists every library `ldd` can't find.
- **The Chromium sandbox** (`FATAL:setuid_sandbox_host.cc … The SUID sandbox helper binary was
  found, but is not configured correctly`): the **Chromium sandbox** check says whether user
  namespaces are off and how to make `chrome-sandbox` setuid instead.
- **The Electron binary was never downloaded**: `npx install-electron --no` in the checkout.
  A keybind or launcher won't download it (there's no terminal to show 100 MB of progress
  in); `vitrine run` in a terminal will.
- **A GPU or EGL abort**: try `VITRINE_DISABLE_GPU=1`.

To test by hand, `VITRINE_LAUNCH_WAIT_MS` changes the 1.5 s, and `vitrine run <id>
--foreground` keeps Electron attached to your terminal.

## App-id is wrong, or rules don't apply

Every app runs with the Wayland app-id `vitrine-<id>`, and the niri rules match on it. Check
it: run `niri msg pick-window` and click the window.

- **`vitrine-<id>`, but the rules still don't apply.** The rules file isn't included, is out of
  date, or a later rule in your config overrides it. Run `vitrine niri --write --check` and
  make sure the `include` line sits *after* your own window rules. `vitrine doctor` reports a
  missing include and a stale rules file.
- **Something else, or an opaque window with no blur.** The app probably came up under XWayland;
  see the next section.

The app-id itself doesn't depend on the launcher. A few things do need the installed
`~/.local/share/applications/vitrine-<id>.desktop`, though, because they look the app up by
that file name:

- xdg-desktop-portal identifies the app by it. Without it, screen sharing still works but the
  app is anonymous to the portal, and portals that require an app id refuse it.
- Docks that show badges (KDE, Dash-to-Dock) match windows to launchers by it.
- Launchers, menus and icons.

So run `vitrine install <id>` for every app you use, and again after moving the checkout or
switching Node versions (the `Exec=` line holds absolute paths). `doctor` flags launchers that
are missing or whose program no longer exists.

## Running under XWayland by mistake

Under XWayland a Vitrine window has no transparency, no blur, and none of the Wayland
behaviour the rules expect. It happens when Electron decides the session isn't Wayland.

`vitrine run` passes `--ozone-platform=wayland` whenever `WAYLAND_DISPLAY` is set, so this
usually means the process that started the app didn't have `WAYLAND_DISPLAY`, for example a
launcher started from a service with a bare environment. The app log then says:

```text
XDG_SESSION_TYPE is not "wayland" and --ozone-platform is not set: Electron may be running under XWayland (no app-id, no blur rules)
```

Fixes:

- Start niri as a session (`niri-session`, or a display manager), so `WAYLAND_DISPLAY` and
  `XDG_SESSION_TYPE=wayland` reach systemd, D-Bus and everything niri spawns.
- Force the platform with `VITRINE_OZONE`:

  | Value | Effect |
  | --- | --- |
  | unset | `--ozone-platform=wayland` when `WAYLAND_DISPLAY` is set; otherwise Electron's default |
  | `wayland` | always pass `--ozone-platform=wayland` |
  | `x11` | always pass `--ozone-platform=x11` (XWayland), e.g. to compare behaviour |
  | `auto` | pass nothing and let Electron decide (it follows `XDG_SESSION_TYPE`) |

## Environment variables

Every variable Vitrine reads:

| Variable | Effect |
| --- | --- |
| `VITRINE_OZONE` | `wayland`, `x11` or `auto` ([above](#running-under-xwayland-by-mistake)) |
| `VITRINE_ELECTRON_FLAGS="--flag …"` | Extra Chromium switches for every launch (an `--ozone-platform` here wins over `VITRINE_OZONE`) |
| `VITRINE_ELECTRON=/path/to/electron` | Use this Electron binary instead of the one in `node_modules` |
| `VITRINE_DISABLE_GPU=1` | Turn off hardware acceleration (for black or blank windows on some GPU drivers) |
| `VITRINE_LAUNCHER="vitrine"` | What `vitrine install` and `vitrine niri` write into launchers, binds and autostart lines, instead of absolute paths |
| `VITRINE_LAUNCH_WAIT_MS=1500` | How long `vitrine run` watches a new Electron for an early exit (0 turns the watch off) |
| `VITRINE_DEBUG=1` | Debug lines in the app log, mirrored to stderr; stack traces and explanations in the CLI ([below](#logs)) |
| `VITRINE_CONFIG=/path/config.toml` | Use this config file |
| `VITRINE_HOME=/some/dir` | Keep *everything* (config, profiles, logs, launchers, icons, niri rules, sockets) under one directory, for testing |
| `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME`, `XDG_RUNTIME_DIR` | Honoured for every path (absolute values only) |
| `NIRI_SOCKET`, `NIRI_CONFIG` | niri's IPC socket, and the niri config Vitrine looks in for the include line |
| `PYWAL_CACHE_DIR` | Where pywal's `colors.json` is |
| `VISUAL`, `EDITOR` | The editor for `vitrine config --edit` (else nano, else vi) |
| `NO_COLOR`, `FORCE_COLOR` | Turn the CLI's colours off or on |
| `ELECTRON_SKIP_BINARY_DOWNLOAD=1` | Makes `npm ci` skip the Electron download (`npx install-electron --no` fetches it later) |

## A tinted or solid background behind the window

- **A solid rectangle in your focus-ring or border colour.** niri paints the focus ring and
  border as a slab behind windows that draw their own decorations, unless the rule says
  `draw-border-with-background false`. The Vitrine rule isn't applied: see
  [above](#app-id-is-wrong-or-rules-dont-apply).
- **The whole window darker than expected.** A `shadow { draw-behind-window true; }` in your
  niri layout darkens translucent windows. Some tint is by design, though: the window
  background is your palette's `surface` at the configured opacity. Lower
  `[theme] opacity` (or press Ctrl+Alt+Down) for more glass.
- **Opaque panels inside the page.** The site paints a surface the adapter doesn't map yet,
  which is most likely in signed-in Outlook and Teams views. Press Ctrl+Alt+K (or run
  `vitrine inspect <id>`) to find the element and its token, then work around it with your own
  CSS ([theming.md](theming.md#writing-your-own-css)) and consider sending the report in a
  site mapping issue.
- **The window turned opaque.** DevTools are open (Electron makes the window opaque while
  they are), glass is toggled off (Ctrl+Alt+G), the app has `opacity = 1`, or it has
  `theming = false`.
- **Black behind a fullscreen window.** niri 26.04 draws a black backdrop behind fullscreen
  windows. A later niri release makes its colour configurable.

## Blur isn't showing

Work down this list:

1. **niri 26.04 or newer?** `vitrine doctor` shows the version. On 25.11 the rules are
   generated without blur.
2. **Rules included and current?** `vitrine niri --write --check`, and check the include line.
3. **Blur on in niri?** A global `blur { off; }` in your niri config disables all blur.
4. **Blur on for the app?** `[niri] blur = false` or `[apps.<id>.niri] blur = false` turns it
   off; apps with `theming = false` get none. Check the generated rule with `vitrine niri`.
5. **Is the page translucent?** At opacity 1, with glass toggled off, or over an opaque panel,
   there is nothing to see through. `vitrine theme` shows the configured opacity and
   `vitrine ctl <id> status` the live one.
6. **Expecting other windows to blur?** By default niri uses xray blur, which blurs only the
   wallpaper. `[niri] xray = false` blurs whatever is really behind the window, but niri
   marks that experimental.

## Logs

Each app logs to `~/.local/state/vitrine/logs/<id>.log` (`$XDG_STATE_HOME/vitrine/logs/`).
Past 1 MB the app rotates it to `<id>.log.1`; it is the only writer of that file. When the
app was started in the background (`vitrine run`, a launcher, a niri bind, `vitrine up`),
whatever Electron and Chromium print themselves (GPU, Wayland and crash messages) goes to
`<id>.stdio.log` next to it, which each launch rotates to `<id>.stdio.log.1` past 5 MB, so a
long-running app never loses its Chromium output to a rotation. The app's own log has the
Electron and Chrome versions, Wayland and niri detection, the palette source, permission
denials, link decisions and errors. URLs are logged there as scheme and host only
(`https://outlook.office.com/…`) and page titles only by length; the stdio log is not
filtered. Read a log before you post it.

For more detail:

```sh
VITRINE_DEBUG=1 vitrine run outlook --foreground
```

`VITRINE_DEBUG=1` adds debug lines and mirrors the log to stderr (the terminal, or the stdio
log for a background launch; never into the app log itself, so no line appears twice). Page
text in log lines has its newlines and control characters escaped. `--foreground` keeps
the app attached to your terminal until it exits. If the app is already running, quit it
first (`vitrine ctl outlook quit`), or the new process just hands over to the running one.
In the CLI, `VITRINE_DEBUG` also prints stack traces for unexpected errors, and makes
`vitrine focus` explain why niri IPC failed.

Surface census reports go to `~/.local/state/vitrine/inspect/` and screenshots to
`~/.local/state/vitrine/screenshots/`.

## Screen sharing

- **The site says screen sharing isn't supported, or nothing happens.** The app needs the
  `display-capture` permission (Teams, Meet, Discord and Slack have it). The log says
  `screenshare: denied (add "display-capture" to permissions to allow)` when it is missing.
- **No picker appears.** The portal stack is missing. You need `xdg-desktop-portal`,
  `xdg-desktop-portal-gnome` (the screencast backend for niri; the gtk backend can't
  screencast) and PipeWire. `vitrine doctor` checks all three. Start niri with
  `niri-session`, and don't set `GDK_BACKEND` globally, which breaks the screencast portal.
- **The picker closes and nothing is shared.** Cancelling, or a portal error, both appear in
  the log as `screenshare: cancelled or failed`. Look in `journalctl --user` for
  xdg-desktop-portal errors.
- **The portal doesn't know which app is asking.** Install the launcher
  (`vitrine install <id>`).
- **No sound.** Sharing is video only: Electron has no system-audio capture on Linux.

See [niri.md](niri.md#screencasting) for the full setup.

## Notifications

- **None at all.** Check, in order: a notification daemon is running (mako, swaync, dunst;
  `doctor` checks the session bus); libnotify is installed (`libnotify.so.4`, which Electron
  loads at run time and no daemon pulls in: `doctor` checks it, and the log says
  `notifications are not supported here` otherwise); the app has the `notifications`
  permission; the site itself has notifications enabled in its settings; do-not-disturb is off
  (`vitrine ctl <id> status` shows `"dnd"`; Ctrl+Alt+D toggles it).
- **Clicking a notification doesn't open the app.** Vitrine focuses the window through niri
  IPC when the click reaches it. With dunst, clicks invoke actions only if a mouse button is
  bound to `do_action` (for example `mouse_left_click = do_action, close_current`).
- **The click focuses the app but not the right chat or message.** The page didn't handle
  the click. For notifications a page shows through its service worker, the worker's
  `notificationclick` handler can't be reached; Vitrine can only focus the window.

## The tray icon is missing, or closing quits the app

Tray icons need a StatusNotifierItem host, such as Waybar's `tray` module. `doctor` warns when
apps use the tray and no host is running. Each app asks the session bus for a host at start-up
and every 30 seconds: while there is none, closing a keep-alive app's window quits it (a
hidden window would have no way back); once a bar with a tray appears, closing hides to the
tray again. A hidden app is brought back by a tray click, `vitrine focus <id>` or
`vitrine run <id>` (over its control socket, without starting a second Electron), and
`vitrine ctl <id> quit` quits it.

## The tray, window or notification icon is Vitrine's, not the app's

They use the PNG that `vitrine install` put in `~/.local/share/icons/hicolor/<size>/apps/`
(or `~/.local/share/vitrine/icons/` for odd sizes). Re-run `vitrine install <id>` and read
its warnings:

- **"redirects to sign-in … and no public favicon was found"**: the site shows its icon only
  after you sign in. Set `icon = "<url or path>"` for the app (a PNG, SVG or ICO URL, or a
  local file), then install again.
- **"only an SVG icon was found"**: launchers use the SVG, but Electron can't load SVG, so the
  tray and window fall back to Vitrine's icon. Point `icon` at a PNG.

The app picks up a new icon when it restarts.

## A keybind does nothing

- If the app failed to start, a notification says so (with `notify-send` installed); see
  [above](#nothing-appears-after-vitrine-run-a-launcher-or-a-keybind).
- Run the bind's command in a terminal, exactly as it appears in the generated
  `~/.config/niri/vitrine.kdl`. If the program path no longer exists, the checkout or Node
  moved: run `vitrine niri --write` (and `vitrine install --all`) again.
- Check that the bind made it into the file. A key niri wouldn't accept (`Mod+Shft+O`,
  `Mod+Shift+Enter`) is left out, and `vitrine config` shows why with a suggestion.
- Check that the key isn't also bound elsewhere; `vitrine niri --write` warns about clashes
  with your config.
- `VITRINE_DEBUG=1 vitrine focus <id>` explains IPC failures. A stale `NIRI_SOCKET` (a
  terminal opened before niri restarted) is a common cause when testing by hand.

## Signing in

- **A sign-in popup opens in the browser, or the login bounces out.** Add your identity
  provider's host to `auth-domains` ([apps.md](apps.md#sign-in)). The same fixes a federated
  sign-in that is cut off part-way: without `auth-domains`, a chain through hosts Vitrine
  doesn't know stays in the window for at most 6 such pages or 10 minutes.
- **"Your browser is not supported."** Keep `user-agent = "chrome"` (the default).
- **Google: "Couldn't sign you in. This browser or app may not be secure."** Google turns away
  browsers embedded in apps. Presenting that one app as Firefox has worked, with the version
  kept near a current release:

  ```toml
  [apps.google-messages]
  user-agent = "Mozilla/5.0 (X11; Linux x86_64; rv:161.0) Gecko/20100101 Firefox/161.0"
  ```

  It can stop working whenever Google changes its checks. The check exists because an embedding
  app could read what you type, so only sign in through a build you trust. Google Messages can
  also pair with a QR code, with no Google sign-in.
- **Microsoft says the device must be managed or compliant, or to use Edge.** Your tenant's
  Conditional Access requires a managed device. Vitrine can't satisfy that; use the
  browser your organisation supports for that app.

## Calls, meeting links and pop-outs

- **A call or screen share from a pop-out window is denied.** Pop-outs get only full screen
  and clipboard writes; start the call from the app's main window. The log says
  `permission denied: media for …`.
- **A third-party app inside Teams can't use the camera or microphone.** Iframes from other
  sites get no camera or microphone, even when the app delegates them.
- **A Teams or Zoom link does nothing.** `msteams:`, `zoommtg:` and other non-web links open
  only within 10 seconds of a click or key press in that window, one per click. If the page
  takes longer than that before it hands over the link, it is refused (the log says why);
  click the link again. Schemes that aren't on the safe list
  ([apps.md](apps.md#opening-things-externally)) never open.

## The app says it's offline after sleep, but the network is fine

Some sites load while the laptop is waking, before Wi-Fi is back, and then stay on their
"no connection" page. Google Messages does this: its page says "To use Messages, connect to the
internet". A reload (F5) is enough; Ctrl+F5 also skips the cache, and nothing needs DevTools.

Vitrine does that reload by itself for apps with `offline-title`, a regex for the page title the
site shows in that state (built in for Google Messages: `' - Not Connected$'`). Once the site
answers, it reloads the page after 10 seconds, then waits 1, 2 and 5 minutes between further
tries; the log says `page says it is offline … reloading`. For another site, find its title in
that state (the window title, or `vitrine ctl <id> status`) and set `offline-title` for it.

## `vitrine ctl` says the app isn't running, but its window is open

The control socket lives in `$XDG_RUNTIME_DIR/vitrine/`. If that directory isn't yours, is a
symlink, or is readable by other users, the app refuses to use it, runs without a control
socket and logs why, with the fix (usually `chmod 700` on it). Without the socket,
`vitrine ctl`, `vitrine inspect` and the Waybar module can't reach the app, and
`vitrine focus` falls back to niri IPC. Fix the directory as the log says (or remove it) and restart the app.

## The AppImage won't start

On distributions that restrict unprivileged user namespaces (Ubuntu 24.04 and later, through
AppArmor), Chromium's sandbox can't start inside an AppImage. Use the deb package there, which
installs the sandbox helper with the right permissions. Starting Electron with `--no-sandbox`
would work, but it turns off the renderer sandbox for pages that hold your mail and chats.

## `vitrine doctor` explained

| Check | What it looks at | Typical fix |
| --- | --- | --- |
| **Wayland session** | `WAYLAND_DISPLAY` is set and `XDG_SESSION_TYPE=wayland`. Fails without `WAYLAND_DISPLAY` (SSH, X11); warns when the session type isn't `wayland`. | Run inside niri; start niri with `niri-session`. |
| **niri** | `NIRI_SOCKET` is set, niri answers over IPC, and its version. Warns when not under niri, on an unrecognised version, or below 26.04 (no blur). | Upgrade niri, then `vitrine niri --write`. A stale `NIRI_SOCKET` in an old terminal also trips this. |
| **niri rules file** | The rules file exists, was generated by Vitrine, and matches what your current config would generate. | `vitrine niri --write`. |
| **niri include** | Your niri config (following nested includes) has an `include` for the rules file. Prints the exact line to add. | Add the line near the end of `config.kdl`. |
| **Node.js** | Source checkouts only: Node is 22.12 or newer (Electron 45's installer needs it). | Install Node 22.12+ (24 recommended), then `npm ci` and `vitrine install --all`. |
| **Electron** | The Electron binary is found (`node_modules`, `VITRINE_ELECTRON`, or the packaged binary) and `dist/` is built. | `npm ci`; `npm run build`; if the binary wasn't downloaded, `npx install-electron --no` in the checkout. |
| **Electron libraries** | `ldd` on the Electron binary: every shared library it links is installed. A missing one kills Electron at start-up. | Install the packages that provide the listed libraries (usually gtk3, nss, alsa-lib, cups-libs, libxkbcommon, mesa). |
| **Chromium sandbox** | Unprivileged user namespaces are available (`kernel.unprivileged_userns_clone`, `user.max_user_namespaces`, Ubuntu's `kernel.apparmor_restrict_unprivileged_userns`), or `chrome-sandbox` next to Electron is setuid root. Otherwise Electron aborts at start-up. | `sudo chown root:root …/chrome-sandbox && sudo chmod 4755 …/chrome-sandbox` (again after `npm ci`), or allow user namespaces. |
| **xdg-desktop-portal** | The portal is running or D-Bus-activatable. | Install `xdg-desktop-portal`. |
| **Screencast portal backend** | xdg-desktop-portal-gnome is running or installed. Warns when only the gtk backend exists. | Install `xdg-desktop-portal-gnome`. |
| **PipeWire** | A PipeWire process or socket. | `systemctl --user enable --now pipewire` |
| **Notifications** | `org.freedesktop.Notifications` on the session bus, or activatable. | Run mako, swaync or dunst. |
| **libnotify** | `libnotify.so.4` is installed (`ldconfig -p`, then the usual library directories). Electron drops every web notification without it. | Install `libnotify` (Debian/Ubuntu: `libnotify4`). |
| **Tray (StatusNotifierWatcher)** | A tray host, when any app uses the tray. | Add a tray to your bar (Waybar's `tray` module). |
| **Palette** | Which source the palette came from, and any warnings while loading it. | Run matugen, wallust or pywal, or set `[theme] source` / `file`. |
| **Config** | The config file, the number of apps, and every problem in it. | `vitrine config --edit`; bad values fall back to defaults meanwhile. |
| **Launchers (.desktop)** | Which apps have launchers, launchers whose program is gone, and leftovers for apps you removed. | `vitrine install <id>` or `--all`; `vitrine uninstall <id>` for leftovers. |

Each line is marked ✓ (ok), ! (warning) or ✗ (problem), with an arrow and a fix under
anything that isn't ok. `doctor` exits with status 1 when there is at least one problem
(warnings alone exit 0). `--json` prints `{ "ok": …, "checks": [ { "id", "title", "level",
"detail", "fix" } ] }`.
