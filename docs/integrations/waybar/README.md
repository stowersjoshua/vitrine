# Waybar → Vitrine

[Waybar](https://github.com/Alexays/Waybar) is the bar most niri setups run. `vitrine waybar`
prints the unread counts of your Vitrine apps in the JSON a Waybar
[custom module](https://github.com/Alexays/Waybar/wiki/Module:-Custom) reads, and
`vitrine focus --unread` makes a click on it open whichever app has the most unread.

This is separate from the tray: apps with `tray = true` also put an icon with their own count
in Waybar's `tray` module. The custom module sums every app into one place and needs no tray.

## The module

Add this to `~/.config/waybar/config.jsonc`, and `"custom/vitrine"` to one of the
`modules-left`, `modules-center` or `modules-right` lists:

```jsonc
"custom/vitrine": {
    // Streams one line whenever something changes (no "interval": Waybar keeps it running).
    "exec": "vitrine waybar --watch",
    "return-type": "json",
    // Open the app with the most unread; nothing happens when nothing is unread.
    "on-click": "vitrine focus --unread",
    // Optional: start or quit a profile (see docs/getting-started.md#8-profiles-and-autostart).
    "on-click-right": "vitrine up work",
    "on-click-middle": "vitrine down work"
}
```

Waybar runs these commands with its own environment. When niri starts Waybar
(`spawn-at-startup "waybar"`), that is niri's environment, which often lacks your shell's
PATH additions (nvm, volta, `~/.npm-global/bin`). If the module stays empty, use absolute
paths, as Vitrine itself does in launchers and niri binds: your Node binary
(`command -v node`) and `bin/vitrine.js` in your checkout; for an AppImage, the AppImage; for
a deb, rpm or pacman package, `/usr/bin/vitrine` is fine.

```jsonc
"exec": "/usr/bin/node /home/you/src/vitrine/bin/vitrine.js waybar --watch",
"on-click": "/usr/bin/node /home/you/src/vitrine/bin/vitrine.js focus --unread",
```

### Polling instead of streaming

`--watch` polls every 5 seconds (`--interval S` changes that, down to 0.5) and prints only
when the output changes. If you prefer Waybar to run a fresh process each time:

```jsonc
"custom/vitrine": {
    "exec": "vitrine waybar",
    "return-type": "json",
    "interval": 5,
    "on-click": "vitrine focus --unread"
}
```

`--watch` keeps running until Waybar closes its pipe. To have Waybar restart it should it ever
exit, add `"restart-interval": 10`.

## What it shows

Each poll asks every configured app's control socket for its status, in parallel, with a
300 ms timeout per app, so an app that is busy or hung never holds the bar up. Apps that are
not running are left out.

| Field | Value |
| --- | --- |
| `text` | `format` while something is unread, `format-idle` otherwise. By default the glyph and count of each app with unread, `✉3 💬2`, and nothing when all is read, which hides the module. |
| `tooltip` | The total, then one line per running app: `Outlook — 3 unread`, `Microsoft Teams — no unread (do not disturb)`. `No Vitrine apps running` when none is. |
| `class` | `unread` or `idle`, plus `dnd` when any running app is in do-not-disturb. |
| `alt` | `unread`, `idle`, `dnd-unread` or `dnd-idle`, for Waybar's `format-icons`. |
| `percentage` | The unread total, capped at 100. |

The unread count of each app comes from its page title (see
[apps.md](../../apps.md#tray-unread-counts-and-notifications)). `vitrine ctl <id> status`
shows what an app currently reports.

## Formats and glyphs

Set the defaults in `~/.config/vitrine/config.toml`:

```toml
[waybar]
format = "{apps}"
format-idle = ""
icons = { outlook = "✉", teams = "💬", google-messages = "📱" }
```

| Placeholder | Becomes |
| --- | --- |
| `{total}` | All unread, summed: `5` |
| `{apps}` | Glyph and count for each app with unread, in config order: `✉3 💬2` |
| `{<id>}` | One app's count, `0` when it has none or isn't running: `{outlook}` → `3` |

Every built-in app has a glyph (Outlook `✉`, Teams `💬`, Google Messages `📱`, Gmail `📧`…);
`icons` overrides them, and other apps use the first letter of their name. An unknown
placeholder is left as it is, and `vitrine doctor` warns about it.

`--format`, `--format-idle` and `--apps a,b` on the command line override the config for one
module, so two modules can split the apps:

```jsonc
"custom/vitrine-mail": {
    "exec": "vitrine waybar --watch --apps outlook,gmail --format '✉ {total}'",
    "return-type": "json",
    "on-click": "vitrine focus --unread --apps outlook,gmail"
},
"custom/vitrine-chat": {
    "exec": "vitrine waybar --watch --apps teams,google-messages --format '💬 {total}'",
    "return-type": "json",
    "on-click": "vitrine focus --unread --apps teams,google-messages"
}
```

Waybar renders the text as Pango markup, and Vitrine passes formats and glyphs through
unchanged, so they can carry markup, for example a Nerd Font glyph:

```toml
[waybar]
icons = { outlook = "<span font_family='Symbols Nerd Font'>󰇮</span>" }
```

App names in the tooltip are escaped. To show a fixed icon in front of the text, use Waybar's
own `format` and `format-icons`, keyed by `alt`:

```jsonc
"format": "{icon} {}",
"format-icons": { "unread": "✉", "idle": "", "dnd-unread": "🔕", "dnd-idle": "🔕" }
```

To keep the module visible when nothing is unread, give it an idle text, e.g.
`format-idle = "✉"`; it then also stays clickable.

## CSS

Add to `~/.config/waybar/style.css`. Classes come from the JSON, on the `#custom-vitrine`
widget:

```css
#custom-vitrine {
    padding: 0 10px;
    margin: 4px 2px;
    border-radius: 10px;
    transition: background-color 200ms ease, color 200ms ease;
}

/* Something is unread: a filled pill in the accent colour. */
#custom-vitrine.unread {
    color: #11111b;
    background-color: #89b4fa;
    font-weight: bold;
}

/* Idle (only visible with a format-idle). */
#custom-vitrine.idle {
    opacity: 0.6;
}

/* An app is in do-not-disturb: mute the pill. */
#custom-vitrine.dnd {
    background-color: transparent;
    color: #a6adc8;
    border: 1px dashed #6c7086;
}
```

The colours are placeholders. If matugen or wallust already themes Waybar, use the colours
they define there (`@define-color` names) so the pill follows the wallpaper like the Vitrine
windows do.

## Troubleshooting

- **The module is empty.** Nothing is unread and `format-idle` is empty, which hides it. Run
  `vitrine waybar` in a terminal: it prints the line Waybar gets.
- **It works in a terminal but not in Waybar.** Waybar can't find `vitrine`: use absolute
  paths, as above. Waybar's log (run `waybar` from a terminal) shows the error.
- **A count is missing.** The app's title has no count Vitrine understands; set
  `badge-pattern` for it ([apps.md](../../apps.md#tray-unread-counts-and-notifications)).
- **Clicking does nothing.** That is expected when nothing is unread. Otherwise run
  `VITRINE_DEBUG=1 vitrine focus --unread` to see what it decided.
