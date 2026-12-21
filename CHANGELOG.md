# Changelog

All notable changes to Vitrine are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Offline recovery.** `offline-title` is a regex for the page title a site shows once it has
  given up connecting. While the title matches and the site answers, Vitrine reloads the page
  (after 10 s, then 1, 2 and every 5 minutes). Google Messages has it built in: waking from
  sleep, it reloads itself before the network is back, its service worker serves a "Not
  connected" page, and that page never retried. See [troubleshooting](docs/troubleshooting.md).
- **Firefox identity.** An app whose `user-agent` is a Firefox one looks like Firefox to page
  scripts too, not only in its requests. This got past Google's "This browser or app may not be
  secure" for Google Messages; see [troubleshooting](docs/troubleshooting.md).
- **Unread counts from the page.** `badge-selector` (and optionally `badge-attribute`) names an
  element that shows the unread count, for sites whose title has none. It wins over the title
  while it is on the page. The Outlook preset reads its Inbox folder this way.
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
- `vitrine niri --write` writes to a temporary file, checks it with `niri validate` (when niri
  is on PATH) and only then replaces the rules file; a rejected file leaves the old one in
  place. Two apps with the same bind refuse the write. `--force` writes anyway.
- `vitrine focus` and `vitrine run` reach a running app over its control socket first, so a
  window hidden in the tray comes back without starting a second Electron ("already running;
  focused it").
- Keep-alive apps hide to the tray on close only while a tray host (StatusNotifierWatcher) is
  running, checked at start-up and every 30 s; without one, closing quits.
- The starter config's `[theme]`, `[niri]` and `[waybar]` headers are live, so uncommenting a
  single key works. A key in the wrong table says which table it belongs in.

### Security

- **Permissions are origin- and window-scoped.** A listed permission goes only to `https`
  pages on the app's domains (or loopback `http`) in its main window. Pop-out windows and
  cross-origin iframes get only full screen and clipboard writes; sign-in pages, other sites
  and the About window get nothing. Screen-share requests are checked the same way.
- **Bounded sign-in leniency.** Off-list hosts reached during a sign-in stay in the window for
  at most 6 pages, and only while there was a click or key press in the window in the last
  10 minutes. `data:` documents are blocked; `blob:` and `about:blank`
  popups need an app-origin opener. Self-service IdPs (Okta, OneLogin, Auth0, B2C, External
  ID) match only `<tenant>.<suffix>`. Popup titles start with the page's host.
- **The bridge exists only on app origins** (and `vitrine:` pages), and main re-checks the
  sender's origin on every message.
- **External launches need a click.** One gate for every path: the safe-scheme list, then a
  click or key press in the window within 10 s for anything but `http(s)` (one launch per
  gesture), then 6 opens per 10 s and 2 a minute without a gesture. `openExternal` in
  `permissions` no longer widens the list.
- **Bind validation.** `bind` keys must use niri's modifiers and a known keysym (with
  suggestions for typos such as `Shft` or `Enter`); a bad one is left out of the KDL, since
  one unparsable key makes niri reject the whole config.
- **Untrusted text is cleaned.** App names in KDL comments and bind titles, manifest text
  (also length-capped), and everything the CLI prints from a site or socket lose control
  characters, escape sequences and bidi overrides.
- **Notification limits.** 10 per 10 s per app (the rest coalesced into "(+N more)"); icons
  capped at 512 KB and 1024 px, checked before decoding, fetched only from public `https` or
  app hosts; title and body cleaned and clipped.
- **Download limits.** File names cleaned of invisible and bidi characters and reserved
  exclusively (nothing is overwritten); at most 4 at once and 20 a minute; a download no click
  led to is announced.
- The control socket's runtime directory must be a private, user-owned directory (it is
  refused, not repaired), and the socket is created under umask 077.
- The app log records URLs as scheme and host only, and escapes page text, so a page can't
  forge log lines.

### Fixed

- **Outlook KeyTips.** The letters Outlook shows after pressing Alt were invisible: it draws
  them in `--neutralLight`, which the theme makes a faint overlay. They are now dark letters on
  light chips (inverse surface colours).
- **Outlook meeting notices.** The bars above a meeting message ("… updated the meeting time",
  "You accepted") kept Outlook's inline light grey under the theme's light text. They now use
  the theme's surface and stroke colours.
- **Outlook ribbon menus.** The dropdown menus in Outlook's ribbon ("New event ▾": Mail,
  Event) showed their text light on a light grey box. The rule that draws KeyTips (the Alt
  letters) as inverse chips matched these menus too, as both are a Callout around a lone
  `container-N`; it now needs the KeyTip's letter inside. The menus' icons, a fixed dark grey
  made for white menus, take the secondary text colour unless they are coloured inline.
- **Teams links.** Opening a link from Teams left its "Verifying link" window open after the
  link reached the browser. A popup that sends itself on to an external link within its first
  20 seconds, before it was clicked or typed in, now closes; popups the user works in, and
  sign-in windows and pop-outs, stay.

- **Outlook in dark palettes.** The Microsoft 365 suite header (solid blue, with a white search
  box) is glass like the rest of the page, panes Outlook resets to its light theme (compose) are
  dark again, and message text, which is written for white paper, is shown inverted with its hues
  kept, both when reading and when writing. Only the display changes, never the mail itself.
- **Sign-in through the hardened link policy** (replayed in `test/sso-flows.test.ts`: Outlook,
  Teams, Google Messages, Gmail and Calendar, with ADFS, Okta, Duo, personal-account, MFA
  registration, popup and iframe variants). A federated sign-in page (ADFS, Okta on a company
  domain) is no longer sent to the browser when you get to it more than 10 minutes after it
  loaded: the leniency's time limit now restarts with each click or key press in the window
  (the 6-page limit is unchanged). Microsoft's "Forgot my password"
  (`passwordreset.microsoftonline.com`) stays in the app instead of opening in the browser as
  a popup, or being cut off after 6 pages. Google's `accounts.google.<country>` cookie hops
  are known sign-in hosts.
- **First run.** `npm ci` downloads the Electron binary, through Vitrine's own `postinstall`
  (Electron 45's package doesn't), and `engines.node` is `>=22.12`, as Electron 45 requires.
  From a keybind or launcher, a missing binary is reported instead of downloaded silently.
- `vitrine run` watches a new Electron for 1.5 s (`VITRINE_LAUNCH_WAIT_MS`): an early exit
  prints the last lines of `<id>.stdio.log` and the exit code, and `vitrine focus` reports it
  through `notify-send`. Under niri, `run` warns when the rules aren't included yet.
- The first paint is themed: each app starts from the palette cached in
  `~/.cache/vitrine/last-palette.json` (or the built-in one), and the window is shown once its
  CSS is in place. A hanging portal costs at most 0.8 s and is retried once.
- `vitrine doctor` checks Node, the Electron binary's shared libraries, the Chromium sandbox
  (user namespaces or a setuid `chrome-sandbox`) and libnotify.
- Icons: the tray, window and notifications find an installed PNG of any size; an SVG-only
  site gets a PNG next to it when it has one; a site without a usable icon falls back to its
  public `favicon.ico` (converted to PNG); a start page that redirects to sign-in is named in
  the warning.
- `vitrine run` and `vitrine install` print a one-line warning when the config has problems.
- `docs/getting-started.md` and the README quick start include the niri rules before the
  first run.
- The `vitrine list --help` jq example now filters on `.running != "no"`; `running` is the
  string `"no"`, `"hidden"` or `"window"`, so `select(.running)` matched every app.
- The `rules-file` comment in the starter config (and `docs/config.example.toml`) shows the
  include line `vitrine niri --write` prints: `include optional=true "vitrine.kdl"`.
- `vitrine version --help` no longer promises a Chrome version, which only Electron knows.
- Theme Lab: in narrow reading panes the sender address moves to its own line and is cut with
  an ellipsis, instead of breaking mid-word.
- `vitrine niri --help` and the `--write` refusal describe what actually blocks a write: two
  apps with the same bind key (`--force` writes without the duplicate). A key niri would
  reject is dropped when the config loads; its config warning is printed first by
  `niri --print` and `--write`, so the missing bind is visible.
- `vitrine doctor`'s tray hint no longer says keep-alive apps can still be raised without a
  tray host: until one is running, closing a keep-alive app quits it.
- Starter config, `docs/config.example.toml` and `docs/config.schema.json`: `keep-alive`
  needs `tray = true` and a running tray host (a StatusNotifierWatcher such as Waybar's tray
  module), otherwise closing quits; Okta, OneLogin, Auth0 and Entra B2C / External ID are
  allowed only as `<tenant>.<suffix>` hosts; `theme.file` lists every format it reads (Vitrine
  palette JSON, matugen JSON, pywal `colors.json`, CSS with `--vitrine-*`, `--md-sys-color-*`,
  `--mat-sys-*` or `--gm3-sys-color-*` properties).
- The CLI checks the runtime directory before it connects to an app's control socket: it must
  be a real directory owned by you and not group- or world-writable. Otherwise the command
  refuses (`vitrine ctl` says why) instead of talking to a socket someone else could have
  planted.
- App `name` and `description` from the config are cleaned to one line of plain text (at most
  64 and 300 characters, with a warning), so control characters and line breaks from a
  hand-edited or `vitrine add`-generated config never reach `.desktop` files, the niri rules'
  comments or window titles.
- `vitrine run --help` documents `VITRINE_OZONE=wayland|x11|auto`.
- `VITRINE_DEBUG` is read the same way by the CLI and the app: unset, empty, `0`, `false`, `no`
  and `off` are off, anything else is on (the CLI used to treat `0` as on).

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
