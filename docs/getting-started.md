# Getting started

This guide takes you from nothing to themed, blurred app windows on niri: install Vitrine,
check the environment, include the niri rules, add launchers, open a first window and connect
a palette.

## 1. Install

### From source

You need Node.js 22.12 or newer (24 recommended), npm and git. Electron 45's installer
refuses older versions.

```sh
git clone https://github.com/stowersjoshua/vitrine.git
cd vitrine
npm ci            # dependencies, then the Electron 45 binary (about 100 MB, via postinstall)
npm run build     # TypeScript → dist/
npm link          # optional: puts `vitrine` on your PATH
vitrine version
```

Electron 45's npm package no longer downloads its binary when it is installed; Vitrine's
`postinstall` script does it instead. If you install with `ELECTRON_SKIP_BINARY_DOWNLOAD=1`
(or `--ignore-scripts`), download it yourself before the first run:

```sh
npx install-electron --no     # in the checkout
```

`vitrine doctor` reports a missing binary. From a niri keybind or a launcher, where there is no
terminal to show a 100 MB download in, `vitrine` refuses to download it and says what to run.

Without `npm link`, run `./bin/vitrine.js` from the checkout instead of `vitrine`. If
`npm link` fails with a permissions error, your npm prefix is system-owned: set
`npm config set prefix ~/.local` (and have `~/.local/bin` on your PATH), or keep using
`./bin/vitrine.js`.

The CLI runs under plain Node. Only `vitrine run` starts Electron, so `vitrine focus` (which
your niri keybinds call) stays fast.

### Release packages

Tagged releases on GitHub attach Linux builds for x86_64:

| File | Install |
| --- | --- |
| `vitrine-<version>-x86_64.AppImage` | `chmod +x` it and run it. The AppImage itself is the `vitrine` command: `./vitrine-0.1.0-x86_64.AppImage doctor`. |
| `vitrine_<version>_amd64.deb` | `sudo apt install ./vitrine_0.1.0_amd64.deb` |
| `vitrine-<version>.x86_64.rpm` | `sudo dnf install ./vitrine-0.1.0.x86_64.rpm` |
| `vitrine-<version>-x64.pacman` | `sudo pacman -U vitrine-0.1.0-x64.pacman` |
| `vitrine-<version>-linux-x64.tar.gz` | Unpack anywhere and run `./vitrine` inside. |

The deb, rpm and pacman packages install to `/opt/Vitrine` and add a `/usr/bin/vitrine`
link, plus a "Vitrine Theme Lab" entry in your app menu. In these builds the packaged
Electron binary *is* the CLI: every command in this guide works the same way. For Arch there is
also an AUR-style `vitrine-git` PKGBUILD in [`packaging/aur`](../packaging/aur) (untested).
[packaging/README.md](../packaging/README.md) explains the differences.

## 2. Check the environment

```sh
vitrine doctor
```

`doctor` checks the Wayland session, niri and its version, the generated rules and the
include line, Node, Electron (the binary, the shared libraries it links and the Chromium
sandbox), xdg-desktop-portal and its screencast backend, PipeWire, the notification daemon and
libnotify, the tray host, the palette, your config and the installed launchers. Every warning
or failure comes with a fix. On a fresh install, expect warnings for the rules file, the
include and the launchers: the next steps fix them. Fix any **✗** before the first run.
[troubleshooting.md](troubleshooting.md#vitrine-doctor-explained) explains each check.

## 3. Include the niri rules

Do this before the first run: without the rules, niri paints its focus ring as a solid slab
behind the transparent window, with no blur and square corners, and the glass looks broken.

```sh
vitrine niri --write --check
```

This writes `~/.config/niri/vitrine.kdl` and prints the line to add to your niri config. The
file is checked with `niri validate` *before* it replaces the old one (niri reloads included
files at once, and a file it can't parse would cost you your whole niri config at the next
login); if niri rejects it, the old file stays and the command fails. Once your config
includes the file, `--check` also validates your full config with it. Put the line near the
**end** of `~/.config/niri/config.kdl`, after your own window rules, so Vitrine's rules win for
Vitrine windows:

```kdl
include optional=true "vitrine.kdl"
```

Vitrine never edits `config.kdl` itself. niri watches included files, so later
`vitrine niri --write` runs apply immediately. Run it again whenever you add an app or change
`[niri]` or per-app `niri` settings. [niri.md](niri.md) explains every generated line, the
version requirements and keybinds.

To focus apps from the keyboard, give them binds in `~/.config/vitrine/config.toml` and
regenerate:

```toml
[apps.outlook.niri]
bind = "Mod+Shift+O"

[apps.google-messages.niri]
bind = "Mod+Shift+M"
```

A bind niri wouldn't accept (an unknown modifier or key name, such as `Mod+Shft+O` or
`Mod+Shift+Enter` instead of `Mod+Shift+Return`) is reported with a suggestion and left out of
the file. A key given to two apps makes `--write` refuse until you fix it (`--force` writes
the rules without the second bind).

## 4. Desktop entries

Install launchers for the apps you use before their first run, so their tray, window and
notification icons are the app's own from the start:

```sh
vitrine install outlook teams google-messages
vitrine install --all          # or every configured app
```

For each app this writes `~/.local/share/applications/vitrine-<id>.desktop` and an icon in
`~/.local/share/icons/hicolor/`. Icons are fetched from the site at install time; Vitrine
never bundles third-party logos. When the start page redirects to a sign-in page (Outlook,
often) or offers no PNG or SVG, the site's public `favicon.ico` is converted to PNG instead;
failing that you get Vitrine's own icon and a warning that says why. Set `icon = "<url or
path>"` for the app to choose one. The tray, window and notification icons use the same
installed PNG (Electron can't load SVG, so an SVG-only site gets a PNG installed next to it
when it has one). Use `--offline` to skip the download (you get the configured icon, or
Vitrine's own).

The launcher matters for more than your app menu. The `.desktop` file name has to match the
window's Wayland app-id, `vitrine-<id>`. xdg-desktop-portal uses that file to identify the app
for screen sharing, and docks use it for badges. Install a launcher for every app you share
your screen from.

The `Exec=` line uses absolute paths (`<node> <checkout>/bin/vitrine.js run outlook`), because
launchers and niri run without your shell's PATH additions (nvm, volta, `~/.npm-global/bin`).
If you move the checkout or switch Node versions, run `vitrine install --all` and
`vitrine niri --write` again; `vitrine doctor` flags launchers whose program is gone. To write
a plain `vitrine` instead, set `VITRINE_LAUNCHER=vitrine` while installing.

## 5. First run

```sh
vitrine run lab
```

The **Theme Lab** is a local page with Fluent 2 and Material 3 mock-ups (a mail client and a
messaging app) plus Palette and Glass views. It needs no account, so it is the quickest way to
see the glass and your palette. Under niri, `vitrine run` warns when the rules from step 3
aren't included yet.

Then open a real app and sign in as usual:

```sh
vitrine run outlook
```

`vitrine run` starts the app in the background, watches it for a moment, and prints where it
logs (`~/.local/state/vitrine/logs/outlook.log`; what Electron itself prints goes to
`outlook.stdio.log` next to it). If Electron dies during start-up (a missing library, a
refused sandbox, a GPU error), it prints the last lines of that output and exits non-zero
instead. Running it again for an app that is already open brings that window forward. Each
app keeps its own browser profile, so you sign in once per app.

Closing a mail or chat window (Outlook, Teams, Google Messages, Gmail, Google Chat, WhatsApp,
Discord, Slack) hides it to the tray instead of quitting, as long as your bar shows tray icons
(Waybar's `tray` module). Without a tray host, closing quits, so a window never disappears
with no way back. Bring a hidden window back with a tray click, `vitrine focus <id>` or
`vitrine run <id>`; quit it from the tray menu or with `vitrine ctl <id> quit`.

`vitrine list` shows every configured app, whether it has a launcher and whether it is
running. The 15 presets are in [apps.md](apps.md#presets).

## 6. Connect a palette

By default (`source = "auto"`) Vitrine tries matugen, then wallust, then pywal, then the
portal accent colour, and falls back to its built-in `vitrine-dusk` palette. Pick whichever
tool already themes your desktop:

- **matugen**: copy the template and add it to matugen's config.
  ```sh
  mkdir -p ~/.config/matugen/templates
  cp docs/integrations/matugen/vitrine.json ~/.config/matugen/templates/
  ```
  ```toml
  # ~/.config/matugen/config.toml
  [templates.vitrine]
  input_path = '~/.config/matugen/templates/vitrine.json'
  output_path = '~/.cache/vitrine/palette-matugen.json'
  ```
- **wallust**: the same idea with
  [`docs/integrations/wallust`](integrations/wallust/README.md).
- **pywal**: nothing to do. Vitrine reads `~/.cache/wal/colors.json`.

Then check what Vitrine sees:

```sh
vitrine theme
```

Open windows re-theme by themselves when the palette file changes (after a wallpaper
switch). [theming.md](theming.md) covers every source, opacity and your own CSS.

## 7. Configure

```sh
vitrine config --init     # write the commented starter config
vitrine config --edit     # open it in $VISUAL / $EDITOR, then check it
vitrine config            # where it is, and whether it has problems
```

The starter is identical to [config.example.toml](config.example.toml), which documents
every key. Its first line, `#:schema …`, gives editors with Taplo or Even Better TOML
completion and inline docs. Its `[theme]`, `[niri]` and `[waybar]` headers are active, so
uncommenting a single key such as `# opacity = 0.78` just works; the `[profiles.…]` and
`[apps.…]` examples are blocks to uncomment together with their header. A mistake never stops
an app from starting: the bad value falls back to its default, `vitrine run` and
`vitrine install` print a one-line warning, and `vitrine config` or `vitrine doctor` tells you
which key it was (and, for a key in the wrong table, which table it belongs in).

## 8. Profiles and autostart

A profile is a set of apps you start together, such as everything you use for work. (It has
nothing to do with each app's browser profile, where its sign-ins live.) Define profiles in
`config.toml`:

```toml
[profiles.work]
apps = ["outlook", "teams", "google-messages"]
delay-ms = 400        # pause between two launches; 400 is the default
focus = "outlook"     # focus this app once every window is up

[profiles.default]
apps = ["google-messages"]
```

```sh
vitrine up work       # start the apps of "work" that aren't running yet
vitrine down work     # quit them
vitrine up            # the profile named "default"; without one, the list of profiles
vitrine up --list     # the list of profiles
```

`up` leaves running apps alone: an app counts as running when niri shows its window or its
control socket answers, so an app hidden in the tray isn't started twice. It launches the
others in order, `delay-ms` apart. With `focus` set, it then waits for the new windows (up to
20 seconds) before focusing that app, so a window that opens late can't take the focus from
it. `down` asks each app of the profile to quit over its control socket and skips the ones
that aren't running.

### Start a profile when niri starts

niri's `spawn-at-startup` runs a command once, when niri starts. Like keybinds it runs without
a shell and with niri's environment, so it needs absolute paths. Once you have profiles,
`vitrine niri --write` ends the rules file with a commented-out line for each, built the same
way as the binds:

```kdl
// spawn-at-startup "/usr/bin/node" "/home/you/src/vitrine/bin/vitrine.js" "up" "work"
```

Copy the line into `~/.config/niri/config.kdl` itself and remove the `//` there. Don't
uncomment it in `vitrine.kdl`: that file is overwritten every time you run
`vitrine niri --write`. With an AppImage or a package, the line starts with the AppImage or
the packaged binary instead; copy it as generated. niri runs these lines only when it starts,
not when its config reloads, so log out and back in (or run `vitrine up work`) to try it.

## 9. Unread counts in Waybar

`vitrine waybar --watch` feeds a Waybar custom module with the unread counts of every running
app (`✉3 💬2`, with a per-app tooltip), and `vitrine focus --unread` as its `on-click` opens
the app with the most unread. [integrations/waybar](integrations/waybar/README.md) has the
module config and CSS to paste.

## Where things live

| What | Path |
| --- | --- |
| Config | `~/.config/vitrine/config.toml` (or `$VITRINE_CONFIG`) |
| App profiles (sign-ins, cookies, cache) | `~/.local/share/vitrine/apps/<id>/` |
| Logs | `~/.local/state/vitrine/logs/<id>.log` (the app), `<id>.stdio.log` (Electron and Chromium output) |
| Surface census reports | `~/.local/state/vitrine/inspect/` |
| Screenshots | `~/.local/state/vitrine/screenshots/` |
| matugen and wallust palettes | `~/.cache/vitrine/palette-matugen.json`, `palette-wallust.json` |
| Last palette (themes the first paint) | `~/.cache/vitrine/last-palette.json` |
| Launchers | `~/.local/share/applications/vitrine-<id>.desktop` |
| Icons | `~/.local/share/icons/hicolor/<size>/apps/vitrine-<id>.png` (SVGs in `scalable/apps/`, odd sizes in `~/.local/share/vitrine/icons/`) |
| niri rules | `~/.config/niri/vitrine.kdl` (`[niri] rules-file`) |
| Control sockets | `$XDG_RUNTIME_DIR/vitrine/control-<id>.sock` |

The `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` and
`XDG_RUNTIME_DIR` variables are honoured. `VITRINE_HOME=/some/dir` puts *everything* under one
directory (`config/`, `data/`, `state/`, `cache/`, `run/`, `applications/`, `icons/`,
`niri/`), which is handy for trying things out without touching your real desktop.

## Removing an app or Vitrine

```sh
vitrine uninstall teams              # launcher and icons
vitrine uninstall teams --purge      # also its profile (asks first; add --yes to skip)
```

To hide a preset without deleting anything, set `enabled = false` in its `[apps.<id>]` table.
To remove Vitrine entirely: uninstall the apps, remove the `include` line from your niri
config, delete `~/.config/vitrine`, `~/.local/share/vitrine`, `~/.local/state/vitrine` and
`~/.cache/vitrine`, and `npm unlink -g vitrine` (or remove the package).
