# Vitrine architecture

Vitrine wraps web apps (PWAs) in frameless, transparent Electron windows that let the
Wayland compositor (niri first) own the frame: corners, borders, blur, placement. The page
itself is re-themed from the desktop palette (matugen / wallust / pywal / portal accent) by
mapping the palette onto the design-system tokens each site already uses (Fluent 2 for
Outlook and Teams, Material 3 for Google apps).

## Process model

- One Electron **process per app**. Each has its own `userData` dir, its own single-instance
  lock, and its own Wayland app-id `vitrine-<id>`, so niri window rules target apps
  individually and a crash in Teams never takes Outlook down.
- The `vitrine` CLI runs under plain Node for everything except actually showing a window.
  `vitrine run <id>` spawns Electron with `dist/main/main.js run <id>`. In a packaged build
  (electron-builder), the Electron binary is the CLI: `main.ts` detects a non-`run` command,
  runs the same CLI code without creating windows, then quits.

## Layout and ownership

```
src/
  core/                 PURE. Node built-ins only, never import 'electron'. Unit-tested.
    types.ts            Shared contracts (do not change shape without updating all users).
    paths.ts            XDG paths: config, data, state, cache, runtime; ~ expansion.
    config.ts           Load ~/.config/vitrine/config.toml (kebab-case keys) → VitrineConfig.
                        Merges built-in presets with user overrides; validates; defaults.
    links.ts            Host matching + decideLink(url, app, kind) → LinkDecision; sign-in hosts.
    text.ts             Cleaning untrusted text for terminals, logs, KDL and notifications.
    title.ts            Unread count from page titles.
    badge.ts            Unread badge drawn into the tray bitmap.
    useragent.ts        Clean Electron/app tokens out of the UA string.
    desktop.ts          freedesktop .desktop file generation.
    color.ts            Colour maths: parse, format, mix, alpha, luminance, contrast, tonal ramps.
    palette/            Palette loaders → Palette. index.ts exports loadPalette(settings);
                        cache.ts keeps the last palette for a themed first paint.
    theme/              CSS generation. index.ts exports buildCss(ctx) and adapters.
      base.ts           Glass layers, scrollbars, selection, fonts, focus rings (all apps).
      fluent.ts         Fluent 2 (v9 tokens) + Fluent v8 / OWA theme slots.
      material.ts       Material 3 / GM3 tokens (Google Messages, Gmail, Calendar…).
      generic.ts        Best-effort for unknown sites.
    manifest.ts         Discover + parse a site's web app manifest → AppPreset draft.
    ico.ts              favicon.ico → PNG, for sites with no other public icon.
    niri.ts             KDL generation for window rules / binds / autostart comments.
    bindkey.ts          niri bind key validation (modifiers, keysyms, suggestions).
    niri-ipc.ts         Minimal niri IPC client (version, windows, focus) over $NIRI_SOCKET.
    control.ts          Control-socket protocol and socket path.
    waybar.ts           Waybar module JSON from app statuses; --watch change filter.
    doctor.ts           Environment checks (pure functions + thin exec wrappers).
  presets/index.ts      Built-in AppPresets (google-messages, outlook, teams, …).
  main/                 Electron main process.
    main.ts             Entry. argv → command. App identity (setName, userData, app-id).
    window.ts           BrowserWindow creation: frame:false, transparent, partition.
    theming.ts          Inject CSS; watch palette/config; re-inject live.
    session.ts          Permissions, UA, spellcheck, downloads (with their limits).
    navigation.ts       setWindowOpenHandler / will-navigate using core/links; the one
                        openExternal gate (safe schemes, user gesture, rate limit).
    navpolicy.ts        Window-aware policy: sign-in leniency, app origins, decidePermission.
    notifications.ts    Web notifications through the main process (limits, icons, clicks).
    protocol.ts         The vitrine:// scheme for the bundled pages.
    focus.ts            Raise the window through niri IPC.
    icons.ts            Find the installed PNG icon for window, tray and notifications.
    log.ts              The app's own log (<id>.log), redacted and rotated.
    screenshare.ts      getDisplayMedia → desktopCapturer (PipeWire portal on Wayland).
    tray.ts             Tray icon + unread badge.
    shortcuts.ts        Keyboard shortcuts via before-input-event (F-keys and Ctrl+Alt only, never
                        the web apps' own keys); context menu.
    inspect.ts          "Surface census": dump colour tokens and opaque surfaces of the live page.
    capture.ts          Window screenshots (PNG with alpha) for `ctl screenshot` and Ctrl+Alt+S.
    control.ts          Control socket server (protocol in core/control.ts).
    errorpage.ts        Branded offline / load-failure page.
    util.ts             Pure helpers (no electron import), unit-tested.
  preload/preload.ts    Sandboxed, contextIsolation on. Theme CSS in every frame; the
                        notification bridge on app origins only.
  cli/index.ts          `vitrine` commands (see below). Runs under Node or Electron main.
  cli/launcher.ts       Starting Electron detached, watching for an early exit; the
                        absolute launcher command for .desktop files and niri binds.
  cli/control-client.ts Talking to a running app's control socket.
bin/vitrine.js          Node launcher.
assets/brand/           Logo, icon, wordmark (SVG + rendered PNGs).
assets/lab/             Theme lab: offline demo page that uses Fluent and Material tokens.
assets/pages/           Offline and About pages (served as vitrine://app/).
```

## CLI surface

```
vitrine run <id> [--url U] [--devtools]   launch (or focus) an app window
vitrine focus <id>                        focus via control socket or niri IPC, else launch
vitrine focus --unread [--apps A,B]       focus the running app with the most unread
vitrine up [<profile>] / down [<profile>] start / quit the apps of [profiles.<name>]
vitrine list                              configured apps, running state
vitrine add <url> [--id ID] [--name N]    create an app from a site's web manifest
vitrine install [<id>...|--all]           write .desktop files + icons
vitrine uninstall <id>... [--purge]       remove them (and the app profile)
vitrine niri [--print|--write] [--check]  generate niri window rules + binds (KDL)
vitrine waybar [--watch] [--apps A,B]     unread counts as Waybar custom-module JSON
vitrine theme [--json|--css <id>]         show resolved palette / generated CSS
vitrine doctor                            check Wayland, niri version, portals, palette, etc.
vitrine inspect <id>                      surface census of a running app (needs app open)
vitrine ctl <id> <cmd> [json]             control a running app (status, screenshot, dnd, …)
vitrine config [--path|--init|--edit]
```

## Conventions

- TypeScript strict, CommonJS output (`module: nodenext`, package `type: commonjs`).
  Relative imports without extensions are fine.
- Core modules export small pure functions; side effects (fs, exec) are isolated in thin
  wrappers that accept injected dependencies where that makes testing easy.
- Tests live in `test/**/*.test.ts` (vitest). No network in tests.
- `scripts/smoke-docker.sh` boots the real app under Xvfb in a container and drives it over
  the control socket (docs/smoke-test.md).
- No new runtime dependencies without a strong reason (current: `smol-toml`).
- Never bundle third-party logos. App icons are fetched from the site at install time.
