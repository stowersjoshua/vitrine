<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/banner-dark.svg">
    <img alt="Vitrine: web apps, behind glass" src="assets/brand/banner-light.svg">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/stowersjoshua/vitrine/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/stowersjoshua/vitrine/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-8C9BFF"></a>
  <a href="https://www.electronjs.org/"><img alt="Electron 45" src="https://img.shields.io/badge/Electron-45-47848F?logo=electron&amp;logoColor=white"></a>
  <a href="https://github.com/niri-wm/niri"><img alt="Made for niri" src="https://img.shields.io/badge/made%20for-niri-3FE0C9"></a>
</p>

Vitrine wraps the web apps you keep open all day (Outlook, Teams, Google Messages, Gmail and
more) in frameless, transparent windows made for the [niri](https://github.com/niri-wm/niri)
scrolling Wayland compositor. niri draws the frame: rounded corners, the focus ring and, since
niri 26.04, blur behind the glass. Vitrine re-themes each site from your desktop palette
(matugen, wallust, pywal or the portal accent colour) by mapping it onto the design tokens the
site already uses: Fluent 2 for Microsoft, Material 3 for Google. Every app runs as its own
process with its own Wayland app-id, so niri rules, keybinds, sign-ins and crashes stay per
app.

<p align="center">
  <img alt="Vitrine windows on niri, re-themed from the wallpaper, with blur behind the glass" src="docs/media/hero.png">
</p>

> **Status: 0.1, early.** Built for niri 26.04 and Electron 45, but not yet tried on a live
> niri session, and the Outlook and Teams mappings for signed-in views are still being
> refined (see [Limitations](#limitations)).

## Features

- **Frameless and transparent.** No title bar, no client-side shadow or rounding. The page
  paints translucent glass layers and niri owns the frame.
- **Compositor-native blur.** `vitrine niri --write` generates niri window rules (corner
  radius, clipping, `draw-border-with-background false`, `background-effect { blur true }`),
  gated on the niri version you run. Your `config.kdl` is never edited.
- **Live wallpaper theming.** Colours come from matugen, wallust, pywal, the
  xdg-desktop-portal accent colour, a file, or a built-in palette. Open windows re-theme when
  the palette file changes.
- **Presets.** 14 built-in apps, from Outlook and Teams to Google Messages and Linear, plus the
  Theme Lab. Override any key, hide presets, or run a second copy for another account.
- **One app-id per app.** Each app is its own Electron process with Wayland app-id
  `vitrine-<id>`, its own browser profile and its own single-instance lock.
- **niri focus keybinds.** `vitrine focus <id>` raises the running app (over its control
  socket, or through niri IPC), or launches it. Set `bind = "Mod+Shift+O"` and it lands in the
  generated `binds {}`; a key niri wouldn't accept is reported and left out.
- **Tray and unread badges.** A StatusNotifierItem icon (Waybar's tray) with the unread count
  drawn into it, read from the page title. Mail and chat apps hide to the tray on close while
  a tray host is running, and quit when there is none.
- **A Waybar module.** `vitrine waybar --watch` streams the unread counts of every running app
  to a Waybar custom module (`✉3 💬2`, a per-app tooltip, `unread`, `idle` and `dnd` classes),
  and `vitrine focus --unread` as its `on-click` opens the app with the most unread. Ready to
  paste: [docs/integrations/waybar](docs/integrations/waybar/README.md).
- **Profiles and autostart.** `[profiles.work] apps = ["outlook", "teams"]`: `vitrine up work`
  starts the ones that aren't running yet, `delay-ms` apart, and focuses the one you name;
  `vitrine down work` quits them. `vitrine niri --write` provides the matching
  `spawn-at-startup` line for niri, with absolute paths.
- **Notifications that focus the right window.** Web notifications go through Vitrine:
  clicking one raises the window through niri IPC and runs the page's own click handler, so
  Teams opens the right chat. Per-app do-not-disturb.
- **Screen sharing through the portal.** `getDisplayMedia()` opens the xdg-desktop-portal
  picker (xdg-desktop-portal-gnome on niri) over PipeWire.
- **Surface census.** `vitrine inspect <id>` (or Ctrl+Alt+K) lists the colour tokens and
  large opaque surfaces of the live, signed-in page, for refining theme mappings.
- **Theme Lab.** `vitrine run lab` opens offline Fluent and Material mock-ups themed with your
  palette, so mappings can be tuned without signing in to anything.
- **`vitrine add` from any PWA manifest.** Name, start URL, scope, icon and theme colour come
  from the site's web app manifest. The theme adapter is guessed from the page's CSS.
- **`vitrine doctor`.** Checks Wayland, niri, the generated rules and include, Node, Electron
  (its shared libraries and the Chromium sandbox), portals, PipeWire, the notification daemon
  and libnotify, the tray host, the palette, the config and the launchers, with a fix for
  each problem.
- **Scriptable.** `vitrine ctl <id> <command>` talks to a running app over a private Unix
  socket: reload, re-theme, toggle glass, set opacity, take a screenshot and more.

## How it works

```mermaid
flowchart LR
  src["Palette source<br/>matugen · wallust · pywal<br/>portal accent · file · built-in"]
  pal["Palette<br/>Material 3 roles"]
  ad["Adapters<br/>base glass, then Fluent 2,<br/>Material 3 or generic"]
  css["User-origin CSS<br/>!important, in every frame"]
  win["Transparent, frameless<br/>Electron window<br/>app-id vitrine-outlook"]
  niri["niri window rule<br/>corners · clip · blur"]
  src --> pal --> ad --> css --> win --> niri
```

1. A **palette source** is read and normalised into a **palette** of Material 3 colour roles
   (`primary`, `surface`, `surfaceContainerHigh`…), light or dark.
2. **Adapters** turn the palette into CSS. The base layer paints four levels of tinted glass;
   the Fluent 2 and Material 3 adapters then override the custom properties those design
   systems already declare (`--colorNeutralBackground1`, `--mat-sys-surface`…).
3. The preload inserts that CSS as a **user-origin stylesheet in every frame**, iframes
   included, so its `!important` declarations beat the site's own.
4. The **window is transparent and frameless**. Whatever the page leaves translucent shows
   what is behind it.
5. **niri** rounds and clips the window and blurs the wallpaper behind it, through the rule
   that `vitrine niri --write` generated for app-id `vitrine-<id>`.

More detail: [docs/theming.md](docs/theming.md), [docs/niri.md](docs/niri.md) and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Requirements

- Linux with a **Wayland** session. **niri 26.04** or newer for blur; niri 25.11 works without
  blur. On other compositors the windows are still transparent, but there are no generated
  rules and focus falls back to Electron's own.
- **Node.js 22.12 or newer** (24 recommended) and npm, to build from source. `npm ci` downloads
  Electron 45 (through Vitrine's `postinstall`; with `ELECTRON_SKIP_BINARY_DOWNLOAD=1`, run
  `npx install-electron --no` afterwards).
- For screen sharing: **PipeWire** and **xdg-desktop-portal-gnome**. For notifications: a
  notification daemon (mako, swaync, dunst). For tray icons: a tray host, such as Waybar's
  `tray` module.

Tagged releases attach AppImage, deb, rpm, pacman and tar.gz builds. An AUR `vitrine-git`
PKGBUILD lives in [packaging/aur](packaging/aur) (untested). See
[packaging/README.md](packaging/README.md).

## Quick start

1. **Install and build.**

   ```sh
   git clone https://github.com/stowersjoshua/vitrine.git
   cd vitrine
   npm ci           # dependencies; Vitrine's postinstall then downloads Electron 45 (~100 MB)
   npm run build
   npm link         # puts `vitrine` on your PATH; or run ./bin/vitrine.js directly
   ```

2. **Check the environment.** Fix anything marked ✗; warnings about the niri rules, the
   include and the launchers are expected now and go away in the next steps.

   ```sh
   vitrine doctor
   ```

3. **Write the niri rules and include them.** This checks the rules with `niri validate`
   before it replaces `~/.config/niri/vitrine.kdl`:

   ```sh
   vitrine niri --write --check
   ```

   Then add the line it prints near the **end** of `~/.config/niri/config.kdl`, after your
   own window rules. niri reloads included files by itself.

   ```kdl
   include optional=true "vitrine.kdl"
   ```

   Do this before the first run: without the rules the transparent window gets a solid
   border slab behind it, square corners and no blur.

4. **Install launchers and icons** (the portal also needs them to identify an app for screen
   sharing):

   ```sh
   vitrine install outlook teams google-messages
   ```

5. **Open the Theme Lab**, which needs no sign-in, then a real app:

   ```sh
   vitrine run lab
   vitrine run outlook       # then sign in as usual
   ```

Next steps: set up a palette source ([docs/theming.md](docs/theming.md)), give apps keybinds
([docs/niri.md](docs/niri.md#keybinds)), and read
[docs/getting-started.md](docs/getting-started.md) for the details.

## Presets

| Id | App | Adapter | Tray, hides on close | Also granted |
| --- | --- | --- | --- | --- |
| `outlook` | Outlook mail | Fluent 2 | yes | |
| `outlook-calendar` | Outlook Calendar | Fluent 2 | | |
| `teams` | Microsoft Teams | Fluent 2 | yes | calls |
| `microsoft-todo` | Microsoft To Do | Fluent 2 | | |
| `google-messages` | Google Messages | Material 3 | yes | camera, microphone, full screen (voice and video messages) |
| `gmail` | Gmail | Material 3 | yes | |
| `google-calendar` | Google Calendar | Material 3 | | |
| `google-chat` | Google Chat | Material 3 | yes | camera, microphone |
| `google-meet` | Google Meet | Material 3 | | calls |
| `whatsapp` | WhatsApp | generic | yes | camera, microphone, full screen |
| `discord` | Discord | generic | yes | calls |
| `slack` | Slack | generic | yes | calls |
| `notion` | Notion | generic | | full screen |
| `linear` | Linear | generic | | |
| `lab` | Vitrine Theme Lab | Fluent 2 + Material 3 | | nothing (local page, no sign-in) |

**Calls** means camera, microphone, screen sharing, speaker selection, clipboard reads and full
screen. Every app except the Theme Lab also gets notifications and clipboard writes. Anything
else is denied until you add it to `permissions`, and permissions go only to the app's own
pages in its main window. `vitrine list` shows what is configured, installed and running;
[docs/apps.md](docs/apps.md) covers overrides, custom apps and link routing.

## Keyboard shortcuts

Vitrine's own keys stay off the shortcuts Outlook and Teams use (Ctrl+R is Reply in Outlook,
Ctrl+Shift+O is the camera in Teams), so they sit on F-keys and Ctrl+Alt.

| Keys | Action |
| --- | --- |
| F5, Ctrl+Alt+R | Reload |
| Shift+F5, Ctrl+F5 | Reload, ignoring the cache |
| F12, Ctrl+Alt+I | Developer tools (detached) |
| Ctrl+= / Ctrl+- / Ctrl+0 | Zoom in / out / back to the app's zoom |
| Alt+Left / Alt+Right | Back / forward |
| Ctrl+Alt+G | Toggle glass (opaque recolour while off) |
| Ctrl+Alt+Up / Ctrl+Alt+Down | Opacity +5 % / −5 % |
| Ctrl+Alt+K | Surface census (inspect): JSON report and a notification |
| Ctrl+Alt+C | Copy the current URL |
| Ctrl+Alt+O | Open the current page in your browser |
| Ctrl+Alt+D | Do not disturb (suppress this app's notifications) |
| Ctrl+Alt+S | Screenshot of the page, transparency included |

There is no quit shortcut: use niri's `close-window`. While a tray host is running, mail and
chat apps hide to the tray when closed; quit them from the tray menu or with
`vitrine ctl <id> quit`.

## CLI

| Command | What it does |
| --- | --- |
| `vitrine run <id> [--url URL] [--devtools] [-f]` | Launch an app, or bring a running one forward |
| `vitrine focus <id>` | Focus a running app (control socket, then niri IPC), or launch it (for keybinds) |
| `vitrine focus --unread [--apps A,B]` | Focus the running app with the most unread; nothing if none (Waybar `on-click`) |
| `vitrine up [<profile>] [--list]` | Start the apps of a profile that aren't running yet (default: the `default` profile) |
| `vitrine down [<profile>]` | Quit the running apps of a profile |
| `vitrine list [--json]` | Configured apps, whether installed and running |
| `vitrine add <url> [--id ID] [--name N] [--adapter A] [-y] [-n]` | Create an app from a site's web app manifest |
| `vitrine install <id>... \| --all [--offline] [--force]` | Write `.desktop` launchers and fetch icons |
| `vitrine uninstall <id>... [--purge] [-y]` | Remove launchers and icons (`--purge`: also the profile) |
| `vitrine niri [--print] [--write] [--check] [--force] [--niri-version X.Y]` | Generate niri window rules and binds |
| `vitrine waybar [--watch [--interval S]] [--apps A,B] [--format F] [--format-idle F]` | Unread counts as JSON for a Waybar custom module |
| `vitrine theme [--json] [--css ID] [--source S]` | Show the palette, or the CSS for an app |
| `vitrine doctor [--json]` | Check the environment |
| `vitrine inspect <id> [--json]` | Surface census of a running app |
| `vitrine ctl <id> <command> [json-args]` | Control a running app |
| `vitrine config [--path] [--init [--force]] [--edit]` | Show, create or edit the config file |
| `vitrine version` | Print versions |

`vitrine ctl` commands: `status`, `focus`, `reload`, `reload-theme`, `toggle-glass`,
`set-opacity`, `devtools`, `inspect`, `navigate`, `dnd`, `screenshot`, `quit`.

```sh
vitrine ctl outlook set-opacity '{"opacity":0.7}'
vitrine ctl teams dnd '{"on":true}'
vitrine ctl outlook screenshot '{"path":"~/outlook.png"}'
```

Run `vitrine <command> --help` for every option.

## Configuration

Everything is optional: with no config file you get every preset with sensible defaults. The
file is `~/.config/vitrine/config.toml` (or `$VITRINE_CONFIG`), with kebab-case keys.

```toml
#:schema https://raw.githubusercontent.com/stowersjoshua/vitrine/master/docs/config.schema.json

[theme]
source = "matugen"
opacity = 0.8

[apps.outlook.niri]
bind = "Mod+Shift+O"
workspace = "mail"

[apps.discord]
enabled = false

[apps.outlook-personal]
preset = "outlook"
name = "Outlook (personal)"
url = "https://outlook.live.com/mail/"

[profiles.work]
apps = ["outlook", "teams", "google-messages"]
focus = "outlook"

[waybar]
icons = { outlook = "✉", teams = "💬" }
```

- `vitrine config --init` writes the commented starter, identical to
  [docs/config.example.toml](docs/config.example.toml), which documents every key.
- Keep the `#:schema` line first: editors with Taplo or Even Better TOML then complete and
  document every key from [docs/config.schema.json](docs/config.schema.json).
- A typo never stops an app: unknown keys are reported with a suggestion (or the table they
  belong in), and bad values fall back to their defaults. `vitrine run` and `vitrine install`
  print a one-line warning; `vitrine config` and `vitrine doctor` list the problems.
- After changing apps or `[niri]` settings, run `vitrine niri --write` (and
  `vitrine install <id>` for new apps).

## Theming sources

| `theme.source` | Reads | Setup |
| --- | --- | --- |
| `matugen` | `~/.cache/vitrine/palette-matugen.json` | [matugen template](docs/integrations/matugen/README.md) |
| `wallust` | `~/.cache/vitrine/palette-wallust.json` | [wallust template](docs/integrations/wallust/README.md) |
| `pywal` | `~/.cache/wal/colors.json` (or `$PYWAL_CACHE_DIR`) | [none needed](docs/integrations/pywal/README.md) |
| `portal` | the xdg-desktop-portal accent colour and light/dark preference | your desktop settings |
| `file` | `theme.file`: a palette JSON, matugen or pywal JSON, or CSS custom properties | [docs/theming.md](docs/theming.md#file) |
| `builtin` | `vitrine-dusk` (dark) or `vitrine-dawn` (light) | none |

The default, `auto`, tries matugen, wallust, pywal, the portal and then the built-in palette.
`vitrine theme` shows what was picked, with contrast ratios.

## Limitations

- **Not yet seen on a real niri session.** CI and the smoke test boot Electron under Xvfb
  (X11). Wayland transparency, niri's blur and window rules, the Waybar tray, notification
  clicks and portal screen sharing follow niri's and Electron's documented behaviour but
  haven't been seen working yet. If something is off, start with `vitrine doctor` and
  [docs/troubleshooting.md](docs/troubleshooting.md).
- **Calls run in the main window.** Pop-out windows, even on the app's own domains, get only
  full screen and clipboard writes, so a call or screen share started from a pop-out is
  denied. Iframes from other sites inside an app (third-party Teams apps, for example) get no
  camera or microphone, even when the app delegates them.
- **App links need a recent click.** `msteams:`, `zoommtg:` and other non-web links open
  only within 10 seconds of a click or key press in that window, one per click. A page that
  launches one after a long wait is refused (and logged). From an iframe they work only when
  the frame is on the app's domains.
- **Long federated sign-ins.** A sign-in that bounces through hosts Vitrine doesn't know
  stays in the window for at most 6 such pages or 10 minutes. If yours is cut off, list your
  identity provider's hosts in the app's `auth-domains`.
- **Microsoft Conditional Access and Intune.** Tenants that require a compliant or managed
  device may only allow Microsoft Edge on Linux. Vitrine presents itself as Chrome and cannot
  satisfy device compliance, so such tenants will refuse the sign-in.
- **No Widevine DRM.** Electron ships without Widevine, so DRM-protected media (Spotify,
  Netflix and the like) won't play.
- **Service-worker notification clicks.** When a page shows a notification through its
  service-worker registration, Vitrine displays it, but a click can't be delivered to the
  worker's `notificationclick` handler: it only focuses the window. Notifications a worker
  raises on its own (push with no page involved) are dropped by Electron.
- **Outlook and Teams mappings are research-based.** Their signed-in views were mapped from
  published Fluent tokens and third-party theme audits, not yet from a full live census. Expect
  some opaque or off-colour panels; `vitrine inspect` output helps fix them (see
  [CONTRIBUTING.md](CONTRIBUTING.md#building-mappings-with-the-theme-lab-and-inspect)).
- **Blur comes from niri, not the app.** Electron has no `ext-background-effect-v1` client, so
  it can't ask for blur. The generated niri rules turn it on, and they need niri 26.04.
- **User CSS needs `!important`.** Theme CSS is inserted as a user-origin stylesheet. A
  user-origin rule beats the site only when it is `!important`, and that applies to your own
  `css` files and `inline-css` too.
- **Smaller things.** The window turns opaque while DevTools are open (Electron). niri 26.04
  draws a black backdrop behind fullscreen windows. Screen sharing is video only. niri's
  `popups {}` rules don't reach menus drawn inside the page. Without a tray host, closing a
  mail or chat app quits it instead of hiding it.

## FAQ highlights

- **Does it work without niri?** Mostly. Windows are transparent and themed, but rounding and
  blur come from niri rules, and focusing from the tray or a notification is most reliable
  through niri IPC.
- **Can I run two accounts of the same app?** Yes: a table with `preset = "outlook"` and its
  own id gets its own profile, app-id, launcher and window rule.
- **Does Vitrine send data anywhere?** No telemetry. Apart from the sites you open, it only
  fetches a site's manifest and icons when you run `vitrine add` or `vitrine install`.
- **How do I make an app opaque?** Set `opacity = 1` for an opaque recolour, or
  `theming = false` to keep the site's own look.

More in [docs/faq.md](docs/faq.md).

## Documentation

- [Getting started](docs/getting-started.md): install, `doctor`, the niri include, first run, launchers, a palette, profiles, Waybar
- [niri](docs/niri.md): the generated rules, blur and xray, version gating, keybinds, autostart, screencasting
- [Waybar](docs/integrations/waybar/README.md): a custom module with unread counts, and its CSS
- [Theming](docs/theming.md): palette sources, the glass model, adapters, your own CSS, the Theme Lab
- [Apps](docs/apps.md): presets, `vitrine add`, custom apps, link routing, permissions
- [Troubleshooting](docs/troubleshooting.md): app-ids, XWayland, blur, logs, screen sharing, `doctor`
- [Security model](docs/security-model.md): sandboxing, the bridge, the link policy, permissions, downloads, the control socket
- [FAQ](docs/faq.md)
- [Architecture](docs/ARCHITECTURE.md) and [brand guide](docs/brand.md)

## Contributing

Bug reports, site mappings and presets are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers
the dev setup, tests, and how to build a mapping with the Theme Lab and `vitrine inspect`.
Report security issues privately, as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 JustJosh. Vitrine is not affiliated with Microsoft, Google, niri or any
of the services it wraps. Their names are used only to say what a preset opens, and no
third-party logos are bundled.
