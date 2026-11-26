# Changelog

All notable changes to Vitrine are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Waybar module.** `vitrine waybar` prints the unread counts of the running apps as one line
  of Waybar custom-module JSON (`text`, `tooltip`, `class`, `alt`, `percentage`), asking each
  app's control socket for its status in parallel, 300 ms at most per app. The tooltip has the
  total and a line per app ("Outlook — 3 unread"); the classes are `unread` or `idle`, plus
  `dnd` when an app is in do-not-disturb. `--watch [--interval S]` keeps running and prints a
  line only when the output changes, for Waybar's streaming mode. `--apps`, `--format` and
  `--format-idle` pick the apps and the text, with `{total}`, `{apps}` (`✉3 💬2`) and `{<id>}`
  placeholders. A ready-to-paste module and CSS are in
  [docs/integrations/waybar](docs/integrations/waybar/README.md).
- **`[waybar]` config table**: `format`, `format-idle` and per-app glyphs in `icons`. Every
  built-in app has a default glyph.
- **`vitrine focus --unread [--apps A,B]`** focuses the running app with the most unread and
  does nothing when nothing is unread, for the module's `on-click`.
- **Profiles.** `[profiles.<name>]` tables with `apps`, `delay-ms` (default 400) and `focus`.
  `vitrine up <name>` starts the apps that aren't running yet (no niri window and no answer on
  the control socket), in order and `delay-ms` apart, then waits for their windows and focuses
  `focus`. `vitrine down <name>` quits them over the control socket. Without a name both use
  the profile called `default`, or list the profiles (`vitrine up --list`).
- **niri autostart.** With profiles configured, `vitrine niri --write` ends the rules file with
  a commented-out `spawn-at-startup … "up" "<profile>"` line per profile, using the same
  absolute launcher as the binds, to copy into `config.kdl`.

### Changed

- A detached launch (`vitrine run`, launchers, binds, `vitrine up`) sends what Electron and
  Chromium print to `~/.local/state/vitrine/logs/<id>.stdio.log`, rotated at 5 MB. The app's
  own `<id>.log` is written and rotated (at 1 MB) only by the app, so two writers no longer
  rotate the same file at different sizes.
- `css` in an app table takes local files only. URLs are ignored with a warning: the app reads
  the entries from disk anyway, and remote CSS would be a security and privacy risk.

### Fixed

- The `vitrine list --help` jq example now filters on `.running != "no"`; `running` is the
  string `"no"`, `"hidden"` or `"window"`, so `select(.running)` matched every app.
- The `rules-file` comment in the starter config (and `docs/config.example.toml`) shows the
  include line `vitrine niri --write` prints: `include optional=true "vitrine.kdl"`.
- `vitrine version --help` no longer promises a Chrome version, which only Electron knows.
- Theme Lab: in narrow reading panes the sender address moves to its own line and is cut with
  an ellipsis, instead of breaking mid-word.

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
