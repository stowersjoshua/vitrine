# Changelog

All notable changes to Vitrine are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Nothing yet.

## [0.1.0] - 2026-11-26

The first release: web apps in frameless, transparent windows on niri, re-themed from the
desktop palette.

### Added

- **App shell.** One Electron 45 process per app, with Wayland app-id `vitrine-<id>`, its own
  browser profile and a single-instance lock. Windows are frameless and transparent, without
  Electron's client-side shadow or rounding, so niri owns the frame. `vitrine run` passes
  `--ozone-platform=wayland` whenever `WAYLAND_DISPLAY` is set (`VITRINE_OZONE` overrides it).
- **Presets** for Google Messages, Outlook, Outlook Calendar, Microsoft Teams, Gmail, Google
  Calendar, Google Chat, Google Meet, WhatsApp, Discord, Slack, Microsoft To Do, Notion and
  Linear, plus the Theme Lab.
- **Configuration** in `~/.config/vitrine/config.toml` with kebab-case keys: preset overrides,
  copies of a preset (`preset = "outlook"`) for a second account, `enabled = false` to hide
  one, and custom apps. Unknown keys and bad values produce warnings with suggestions instead of
  errors. A JSON schema gives editor completion through the `#:schema` line, and
  `vitrine config --init` writes a commented starter.
- **Theme engine.** Palettes from matugen, wallust, pywal, the xdg-desktop-portal accent
  colour, a file (palette JSON, matugen or pywal JSON, or CSS custom properties) or two
  built-in palettes, with `auto` trying them in turn. A four-layer glass model keeps panes
  legible at any opacity. Adapters for Fluent 2 (Outlook, Teams, To Do), Material 3 (Google
  Messages, Gmail, Calendar) and a cautious generic fallback. The CSS is inserted as a
  user-origin stylesheet in every frame, iframes included, along with your own `css` files and
  `inline-css`, and re-injected live when the palette, the config or a CSS file changes.
- **niri integration.** `vitrine niri` generates per-app window rules (corner radius,
  clipping, `draw-border-with-background false`, blur with optional non-xray mode, column
  width, workspace, floating) and focus keybinds, gated on the running niri version.
  `--write` writes them atomically and prints the `include` line, `--check` runs
  `niri validate`, and clashes with your own binds are reported. `vitrine focus <id>` focuses
  through niri IPC or launches the app.
- **Tray** icons with the unread count drawn into them, read from the page title with
  built-in or custom patterns. Mail and chat presets hide to the tray when closed.
- **Notifications** routed through the main process: clicking one focuses the window through
  niri IPC and runs the page's own click handler. Notifications a page shows through its
  service-worker registration are displayed too. Per-app do-not-disturb (Ctrl+Alt+D, the
  tray menu, `vitrine ctl <id> dnd`).
- **Screen sharing** through xdg-desktop-portal and PipeWire, for apps with the
  `display-capture` permission.
- **Link policy.** Navigation stays inside the app's domains and sign-in hosts (a built-in
  list of identity providers plus `auth-domains`, with federated sign-in followed through);
  everything else opens in the browser through a fixed list of safe schemes, rate-limited.
  Sign-in and pop-out windows open as sandboxed in-app popups.
- **Permissions** as per-app allow-lists; everything else is denied and logged. Downloads go
  straight to the downloads folder.
- **Keyboard shortcuts** on F-keys and Ctrl+Alt, chosen so they never take a key Outlook or
  Teams uses: reload, hard reload, DevTools, zoom, back and forward, glass toggle, opacity,
  surface census, copy URL, open in browser, do-not-disturb and screenshot. A context menu
  with spelling suggestions and link, image and edit actions.
- **Surface census.** `vitrine inspect <id>` and Ctrl+Alt+K list the colour tokens and large
  opaque surfaces of the live page in every frame, as a terminal summary and a JSON report.
- **Screenshots** of the page with its transparency (Ctrl+Alt+S, `vitrine ctl <id> screenshot`).
- **Control socket** for `vitrine ctl <id>`: `status`, `focus`, `reload`, `reload-theme`,
  `toggle-glass`, `set-opacity`, `devtools`, `inspect`, `navigate`, `dnd`, `screenshot` and
  `quit`.
- **CLI**: `run`, `focus`, `list`, `add`, `install`, `uninstall`, `niri`, `theme`, `doctor`,
  `inspect`, `ctl`, `config` and `version`. `vitrine add` drafts an app from a site's web app
  manifest and guesses its adapter from the page's CSS. `vitrine install` writes
  `.desktop` launchers with absolute paths and fetches icons from the sites.
  `vitrine doctor` checks Wayland, niri, the rules and include, Electron, portals, PipeWire,
  notifications, the tray, the palette, the config and the launchers.
- **Theme Lab** (`vitrine run lab`): offline Fluent and Material mock-ups with Palette and
  Glass views, themed live. A branded offline page that retries by itself, and an About window.
- **Brand**: logo, wordmark, lockups, banners, tray and Theme Lab icons.
- **Documentation**, CI (typecheck, tests, build, CLI smoke test), release builds (AppImage,
  deb, rpm, pacman, tar.gz) on tags, and an untested AUR `vitrine-git` PKGBUILD.

[Unreleased]: https://github.com/stowersjoshua/vitrine/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/stowersjoshua/vitrine/releases/tag/v0.1.0
