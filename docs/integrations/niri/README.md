# Vitrine on niri

Vitrine windows are frameless and transparent. niri draws everything around them: rounded
corners, clipping, the focus ring, and the blur behind the glass. Vitrine writes the window
rules for that into a file of its own, and your niri config includes it. Vitrine never edits
your `config.kdl`.

Requirements: niri **26.04** or newer for blur (`background-effect`) and optional includes.
On niri 25.11 the rules work without blur; older releases have no `include`.

## Setup

```sh
vitrine niri --write --check     # validates the rules, then writes ~/.config/niri/vitrine.kdl
```

`--write` runs `niri validate` on the new rules before it replaces the file, so a file niri
can't parse never goes live. The first run prints the line to add. Put it near the **end** of
`~/.config/niri/config.kdl`, after your own window rules, so Vitrine's rules win for Vitrine
windows:

```kdl
include optional=true "vitrine.kdl"
```

`optional=true` means niri still starts if the file is missing. niri watches included files,
so later `vitrine niri --write` runs apply at once, with no reload needed.

Run `vitrine niri --write` again after you change `config.toml` (new app, new bind, corner
radius). `vitrine doctor` reports when the file is stale or not included.

## What gets generated

See [`vitrine.example.kdl`](vitrine.example.kdl). Each configured app gets one rule matching
its Wayland app-id `vitrine-<id>`:

| Property | Why |
| --- | --- |
| `geometry-corner-radius` + `clip-to-geometry true` | niri rounds and clips the window; Electron's own rounding and CSD shadow are turned off in the app. Set `[niri] corner-radius`. |
| `draw-border-with-background false` | Electron's frameless windows ask for client-side decorations, so niri would otherwise paint the focus ring or border as a solid slab *behind* the transparent window. |
| `background-effect { blur true }` | Blur behind the glass. Electron can't request blur itself, so it has to come from the rule. Turn it off per app with `[apps.<id>.niri] blur = false`, or globally with `[niri] blur = false`. Apps with `theming = false` are opaque and get none. |
| `xray false` (only if `[niri] xray = false`) | By default niri blurs only the wallpaper (xray), which is cheap. Non-xray blurs the windows below, but niri marks it experimental: it vanishes during open/close animations and tiled drags, and costs more GPU. |
| `default-column-width`, `open-on-workspace`, `open-floating` | From `[apps.<id>.niri] column-width`, `workspace`, `floating`. A named workspace must also be declared in your niri config (`workspace "mail"`). |

Global blur quality (`blur { passes 3; offset 3; }`) lives in your own niri config. Vitrine
doesn't touch it, and `blur { off; }` there disables Vitrine's blur too.

## Keybinds

Give an app a key in `config.toml`:

```toml
[apps.outlook.niri]
bind = "Mod+Shift+O"
```

The generated `binds {}` block runs `vitrine focus outlook`. That asks the running app over
its control socket to show its window (also when it is hidden in the tray), else focuses its
window through niri IPC, and otherwise launches the app. A key niri wouldn't accept
(`Mod+Shft+O`, `Mod+Shift+Enter`) is reported with a suggestion and left out, and `--write`
refuses while two apps share a key. The block merges with your own binds. For a key bound
in both places the later definition wins, so a Vitrine bind overrides one of yours above the
include. `vitrine niri --write` warns about such clashes.

To bind keys by hand instead, use the same command:

```kdl
binds {
    Mod+Shift+M hotkey-overlay-title="Messages" { spawn "vitrine" "focus" "google-messages"; }
}
```

## Autostart

With `[profiles.<name>]` tables in `config.toml`, the generated file ends with one
commented-out line per profile:

```kdl
// spawn-at-startup "/usr/bin/node" "/home/you/src/vitrine/bin/vitrine.js" "up" "work"
```

Copy the line into your own `config.kdl` and remove the `//` there; the generated file is
overwritten on every `vitrine niri --write`. At startup niri then runs `vitrine up work`,
which starts the profile's apps that aren't running yet. Profiles are described in
[getting-started.md](../../getting-started.md#8-profiles-and-autostart).

## The launcher path

niri runs `spawn` without a shell, using its own environment, which often lacks the PATH
additions from your shell profile (nvm, volta, `~/.npm-global/bin`). So Vitrine writes
absolute paths into binds, autostart lines and `.desktop` files:

| How Vitrine runs | Command written |
| --- | --- |
| From a checkout or npm install | `<node> <checkout>/bin/vitrine.js` (both absolute) |
| AppImage | `$APPIMAGE` |
| Packaged build (deb, rpm, pacman, tar.gz) | the Vitrine binary |
| `VITRINE_LAUNCHER="vitrine"` set | exactly that, e.g. `vitrine` from PATH |

After moving the checkout or switching Node versions, run `vitrine install --all` and
`vitrine niri --write` again. `vitrine doctor` flags launchers that no longer exist.

## Troubleshooting

- **A solid rectangle behind the window.** The rules aren't applied: check the include line,
  and run `niri msg pick-window` to confirm the app-id is `vitrine-<id>`. An app-id like
  `Electron` means it started under XWayland. `vitrine run` passes
  `--ozone-platform=wayland` when `WAYLAND_DISPLAY` is set. `VITRINE_OZONE` (`wayland`,
  `x11` or `auto`) overrides that.
- **No blur.** You need niri ≥ 26.04, and no `blur { off; }` in your config. The page also
  has to be translucent, so check the opacity setting under `vitrine theme`.
- **Black behind a fullscreen meeting.** niri 26.04 draws a black backdrop behind fullscreen
  windows. Its colour becomes configurable in the next niri release.
- **Config broken after an upgrade.** niri rejects unknown properties. If you downgrade niri,
  regenerate with `vitrine niri --write`. It detects the running version, or you can pass
  `--niri-version 25.11`.
