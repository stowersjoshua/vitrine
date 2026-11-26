# Troubleshooting

Start with:

```sh
vitrine doctor
```

It checks the whole stack and suggests a fix for every problem. Each check is explained
[at the end of this page](#vitrine-doctor-explained). For a bug report, attach
`vitrine doctor --json`.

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

Other launch-time variables:

| Variable | Effect |
| --- | --- |
| `VITRINE_ELECTRON_FLAGS="--flag …"` | Extra Chromium switches for every launch (an `--ozone-platform` here wins over `VITRINE_OZONE`) |
| `VITRINE_ELECTRON=/path/to/electron` | Use this Electron binary instead of the one in `node_modules` |
| `VITRINE_DISABLE_GPU=1` | Turn off hardware acceleration (for black or blank windows on some GPU drivers) |
| `VITRINE_LAUNCHER="vitrine"` | What `vitrine install` and `vitrine niri` write into launchers and binds, instead of absolute paths |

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
Past 1 MB the app rotates it to `<id>.log.1`. When the app was started in the background
(`vitrine run`, a launcher, a niri bind, `vitrine up`), whatever Electron and Chromium print
themselves (GPU, Wayland and crash messages) goes to `<id>.stdio.log` next to it, rotated to
`<id>.stdio.log.1` past 5 MB. The app's own log has the Electron and Chrome versions, Wayland
and niri detection, the palette source, permission denials, link decisions and errors. URLs
are logged there without query strings and page titles only by length; the stdio log is not
filtered. Read a log before you post it.

For more detail:

```sh
VITRINE_DEBUG=1 vitrine run outlook --foreground
```

`VITRINE_DEBUG=1` adds debug lines and mirrors the log to the terminal. `--foreground` keeps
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
  `doctor` checks the session bus); libnotify is installed (the log says
  `notifications are not supported here` otherwise); the app has the `notifications`
  permission; the site itself has notifications enabled in its settings; do-not-disturb is off
  (`vitrine ctl <id> status` shows `"dnd"`; Ctrl+Alt+D toggles it).
- **Clicking a notification doesn't open the app.** Vitrine focuses the window through niri
  IPC when the click reaches it. With dunst, clicks invoke actions only if a mouse button is
  bound to `do_action` (for example `mouse_left_click = do_action, close_current`).
- **The click focuses the app but not the right chat or message.** The page didn't handle
  the click. For notifications a page shows through its service worker, the worker's
  `notificationclick` handler can't be reached; Vitrine can only focus the window.

## The tray icon is missing

Tray icons need a StatusNotifierItem host, such as Waybar's `tray` module. `doctor` warns when
apps use the tray and no host is running. A keep-alive app that you closed is still running
without its icon: `vitrine focus <id>` or `vitrine run <id>` brings it back, and
`vitrine ctl <id> quit` quits it.

## A keybind does nothing

- Run the bind's command in a terminal, exactly as it appears in the generated
  `~/.config/niri/vitrine.kdl`. If the program path no longer exists, the checkout or Node
  moved: run `vitrine niri --write` (and `vitrine install --all`) again.
- Check that the key isn't also bound elsewhere; `vitrine niri --write` warns about clashes
  with your config.
- `VITRINE_DEBUG=1 vitrine focus <id>` explains IPC failures. A stale `NIRI_SOCKET` (a
  terminal opened before niri restarted) is a common cause when testing by hand.

## Signing in

- **A sign-in popup opens in the browser, or the login bounces out.** Add your identity
  provider's host to `auth-domains` ([apps.md](apps.md#sign-in)).
- **"Your browser is not supported."** Keep `user-agent = "chrome"` (the default).
- **Microsoft says the device must be managed or compliant, or to use Edge.** Your tenant's
  Conditional Access requires a managed device. Vitrine can't satisfy that; use the
  browser your organisation supports for that app.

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
| **Electron** | The Electron binary is found (`node_modules`, `VITRINE_ELECTRON`, or the packaged binary) and `dist/` is built. | `npm ci`; `npm run build`; if the binary wasn't downloaded, `npx install-electron --no` in the checkout. |
| **xdg-desktop-portal** | The portal is running or D-Bus-activatable. | Install `xdg-desktop-portal`. |
| **Screencast portal backend** | xdg-desktop-portal-gnome is running or installed. Warns when only the gtk backend exists. | Install `xdg-desktop-portal-gnome`. |
| **PipeWire** | A PipeWire process or socket. | `systemctl --user enable --now pipewire` |
| **Notifications** | `org.freedesktop.Notifications` on the session bus, or activatable. | Run mako, swaync or dunst. |
| **Tray (StatusNotifierWatcher)** | A tray host, when any app uses the tray. | Add a tray to your bar (Waybar's `tray` module). |
| **Palette** | Which source the palette came from, and any warnings while loading it. | Run matugen, wallust or pywal, or set `[theme] source` / `file`. |
| **Config** | The config file, the number of apps, and every problem in it. | `vitrine config --edit`; bad values fall back to defaults meanwhile. |
| **Launchers (.desktop)** | Which apps have launchers, launchers whose program is gone, and leftovers for apps you removed. | `vitrine install <id>` or `--all`; `vitrine uninstall <id>` for leftovers. |

Each line is marked ✓ (ok), ! (warning) or ✗ (problem), with an arrow and a fix under
anything that isn't ok. `doctor` exits with status 1 when there is at least one problem
(warnings alone exit 0). `--json` prints `{ "ok": …, "checks": [ { "id", "title", "level",
"detail", "fix" } ] }`.
