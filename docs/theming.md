# Theming

Vitrine re-colours each site from your desktop palette and makes its big surfaces
translucent, so niri's blur shows through. It works in four steps:

1. A **palette source** (matugen, wallust, pywal, the portal, a file or a built-in) is read
   and normalised into a **palette** of Material 3 colour roles, dark or light.
2. The **base layer** turns the palette into `--vitrine-*` variables and four levels of
   tinted **glass**, and paints the window background, scrollbars, selection, focus rings and
   fonts.
3. **Adapters** map the palette onto the design tokens the site already uses: Fluent 2 for
   Microsoft apps, Material 3 for Google apps, and a careful generic fallback for the rest.
4. Your own **CSS files** and **inline CSS** come last.

The result is one stylesheet, inserted by the preload into every frame of the page as a
*user-origin* sheet. Every declaration in it is `!important`.

```sh
vitrine theme                       # the palette in use, with contrast ratios
vitrine theme --source pywal        # what a given source would give
vitrine theme --json                # the palette as JSON
vitrine theme --css outlook         # the exact CSS injected into Outlook
```

## Palette sources

Set the source in `config.toml`:

```toml
[theme]
source = "auto"      # auto, matugen, wallust, pywal, portal, file or builtin
scheme = "auto"      # auto, dark or light
```

`auto` (the default) tries **matugen → wallust → pywal → portal → builtin** and takes the
first that yields colours. Missing files are skipped quietly. When you name a source
explicitly and it has nothing, Vitrine warns and uses the built-in palette.

### matugen

[matugen](https://github.com/InioX/matugen) builds a Material 3 palette from your wallpaper,
which maps onto Vitrine's roles one to one.

1. Copy the template:
   ```sh
   mkdir -p ~/.config/matugen/templates
   cp docs/integrations/matugen/vitrine.json ~/.config/matugen/templates/vitrine.json
   ```
2. Register it in `~/.config/matugen/config.toml`:
   ```toml
   [templates.vitrine]
   input_path = '~/.config/matugen/templates/vitrine.json'
   output_path = '~/.cache/vitrine/palette-matugen.json'
   ```
3. Run matugen as usual: `matugen image ~/Pictures/wallpaper.jpg` (matugen 4 asks which source
   colour to use; `--source-color-index 0` picks the first).

The template writes both schemes, so `scheme = "auto"` follows matugen's `--mode`, while
`"dark"` or `"light"` picks a set without regenerating. No `post_hook` is needed: Vitrine
watches the output file. If you set `XDG_CACHE_HOME` or `VITRINE_HOME`, the path is
`$XDG_CACHE_HOME/vitrine/palette-matugen.json` (or `$VITRINE_HOME/cache/…`). Details:
[integrations/matugen](integrations/matugen/README.md).

### wallust

[wallust](https://codeberg.org/explosion-mental/wallust) 3 extracts a 16-colour palette.

1. Copy the template:
   ```sh
   mkdir -p ~/.config/wallust/templates
   cp docs/integrations/wallust/vitrine.json ~/.config/wallust/templates/vitrine.json
   ```
2. Register it in `~/.config/wallust/wallust.toml`:
   ```toml
   [templates]
   vitrine = { template = 'templates/vitrine.json', target = '~/.cache/vitrine/palette-wallust.json' }
   ```
3. Run `wallust run ~/Pictures/wallpaper.jpg`.

Vitrine maps the terminal colours onto Material roles: background and foreground become the
surfaces, and the most vivid readable accent becomes the primary colour. A light wallust
palette gives a light theme. Details: [integrations/wallust](integrations/wallust/README.md).

### pywal

[pywal](https://github.com/dylanaraps/pywal) and forks such as pywal16 already write
`~/.cache/wal/colors.json` (or `$PYWAL_CACHE_DIR/colors.json`). Nothing to set up: run
`wal -i ~/Pictures/wallpaper.jpg` (`-l` for light). Accents are nudged until they reach 4.5:1
against the surface. Details: [integrations/pywal](integrations/pywal/README.md).

### portal

`source = "portal"` reads `accent-color` and `color-scheme` from the xdg-desktop-portal
Settings interface (`org.freedesktop.appearance`), through `busctl` or `gdbus`, and derives a
whole palette from the accent. What the portal reports depends on its backend. With
xdg-desktop-portal-gnome, the values come from GNOME's settings:

```sh
gsettings set org.gnome.desktop.interface color-scheme prefer-dark
gsettings set org.gnome.desktop.interface accent-color teal     # GNOME 47+ accent names
```

To see what the portal returns:

```sh
busctl --user call org.freedesktop.portal.Desktop /org/freedesktop/portal/desktop \
  org.freedesktop.portal.Settings ReadOne ss org.freedesktop.appearance accent-color
```

The portal isn't watched for changes. After changing the accent, run
`vitrine ctl <id> reload-theme` (or restart the app).

A missing or broken portal backend can make D-Bus calls hang, so an app gives the portal 0.8 s
in all. If it doesn't answer in time, the app keeps the palette it started with (the cached
one from its last run, see [below](#the-first-paint), or the built-in one), says so in its
log, and asks the portal once more 5 seconds later. (`vitrine doctor` waits up to 5 s, so
a slow portal shows up there as a palette warning.)

### file

`source = "file"` reads `theme.file` (`~` is expanded; a relative path is relative to the
config directory). It accepts:

- **A Vitrine palette JSON.** Role names in any spelling (`onSurface`, `on_surface`,
  `on-surface`), an optional `scheme`, and optional `dark` / `light` objects. Missing roles
  are derived, so a few colours are enough:
  ```json
  { "scheme": "dark", "primary": "#e0a060", "surface": "#1b1712" }
  ```
- **matugen's own JSON** (`matugen image … --json hex`), in the matugen 2, 3 or 4 layout.
- **pywal's `colors.json`**, or the output of the wallust template.
- **CSS** that defines `--vitrine-*`, `--md-sys-color-*`, `--mat-sys-*` or
  `--gm3-sys-color-*` custom properties:
  ```css
  :root {
    --md-sys-color-primary: #e0a060;
    --md-sys-color-surface: #1b1712;
  }
  ```

```toml
[theme]
source = "file"
file = "~/.config/vitrine/palette.json"
```

### builtin

Two palettes ship with Vitrine, drawn from its brand colours: `vitrine-dusk` (dark, the
default) and `vitrine-dawn` (light). `fallback` in `[theme]` names the one used whenever no
source yields colours. When `scheme` asks for the other scheme, or (with `source = "auto"`)
the portal reports the other light/dark preference, its counterpart is used instead.

### Scheme

`scheme = "auto"` follows the palette (matugen's mode, wallust's palette name, the background
of a pywal palette) or the portal's preference. `"dark"` or `"light"` forces one. When a
source has only the other scheme, Vitrine derives a matching palette from its primary colour
and says so in `vitrine theme`.

### Live updates

Open windows re-theme by themselves, within a fraction of a second, when:

- the palette file changes (matugen, wallust, pywal, or `theme.file`), unless
  `[theme] watch = false`;
- `config.toml` changes;
- one of the app's `css` files changes.

Files are watched through their directories, so atomic replacements (as matugen and editors
do) are caught, and a file that doesn't exist yet is picked up when it appears.
`vitrine ctl <id> reload-theme` forces a reload.

### The first paint

A window is shown only once its page has painted *and* the theme CSS is in place (or 1.5 s
after the first paint at the latest), so a page doesn't flash white before the glass appears.
To have CSS ready at once, each app starts from the palette the same `[theme]` settings
produced last time, cached in `~/.cache/vitrine/last-palette.json`, or else the built-in
palette, and recolours if the real source turns out different.

## The glass layer model

The window itself is fully transparent and niri blurs what is behind it. The page paints four
layers of tinted glass over it:

| Layer | Used for | Dark palette | Light palette |
| --- | --- | --- | --- |
| glass-0 | the window background (`html`) | `surface` | `surface` |
| glass-1 | navigation rails, sidebars, headers | `surfaceContainerLow` | `surfaceContainer` |
| glass-2 | content panes: message list, reading pane, chat thread | `surfaceContainer` | `surfaceContainerLowest` |
| glass-3 | floating surfaces: menus, dialogs, popovers | `surfaceContainerHigh` | `surfaceContainerLow` |

With **o** the window opacity (`[theme] opacity`, 0.15 to 1, default 0.78), each layer is
painted with this alpha (from `src/core/theme/glass.ts`):

```text
glass-0   alpha = o
glass-1   alpha = 0.20    painted over glass-0, so it shows at 1 − (1 − o) × 0.80
glass-2   alpha = 0.55    painted over glass-0, so it shows at 1 − (1 − o) × 0.45
glass-3   alpha = max(0.92, 1 − (1 − o) × 0.1)
```

Layers 1 and 2 sit inside `html`, on top of glass-0, so their alpha is a constant: each closes
a fixed share of the gap between the window opacity and fully opaque. Panes stay readable at
low opacity, and everything converges on opaque as **o** approaches 1. Floating surfaces never
drop below 0.92. At o ≥ 0.999 nothing is translucent and every layer is its solid palette
colour: an opaque recolour.

| o | glass-0 | glass-1 | glass-2 | glass-3 |
| --- | --- | --- | --- | --- |
| 1 | 1 | 1 | 1 | 1 |
| 0.9 | 0.9 | 0.92 | 0.955 | 0.99 |
| **0.78** (default) | 0.78 | 0.824 | 0.901 | 0.978 |
| 0.6 | 0.6 | 0.68 | 0.82 | 0.96 |
| 0.4 | 0.4 | 0.52 | 0.73 | 0.94 |
| 0.15 (minimum) | 0.15 | 0.32 | 0.618 | 0.92 |

(Effective opacity of each layer once composited over glass-0.)

To keep layers from multiplying into mud, the adapters make the big wrappers that nest inside
each other transparent, so each region is tinted once, at its own level. Inside iframes the
root stays clear (the preload marks it `data-vitrine-subframe`), because the parent frame has
already painted glass-0.

### Opacity and glass at runtime

| How | Effect |
| --- | --- |
| `[theme] opacity = 0.7` | Default for every app |
| `[apps.<id>] opacity = 0.9` | One app |
| Ctrl+Alt+Up / Ctrl+Alt+Down | ±0.05 for this session |
| `vitrine ctl <id> set-opacity '{"opacity":0.7}'` | Set it for this session |
| Ctrl+Alt+G, `vitrine ctl <id> toggle-glass`, the tray's Glass item | Glass off: an opaque recolour (opacity 1); on again restores it |
| `opacity = 1` | Permanently opaque, still recoloured |
| `[apps.<id>] theming = false` | No theme CSS at all: the site's own look |

With `theming = false` the window is still transparent underneath, so Vitrine adds one
non-`!important` rule that gives the top document a normal `Canvas` background when the site
sets none.

## Adapters

| Adapter | For | What it overrides |
| --- | --- | --- |
| `fluent` | Outlook, Outlook Calendar, Teams, To Do | Fluent UI v9 tokens (`--colorNeutralBackground1`, `--colorBrandBackground`…) on `:root` and every `fui-FluentProvider` element, Outlook's legacy theme slots, and Teams v2 extras |
| `material` | Google Messages, Gmail, Calendar, Chat, Meet | Material 3 system tokens (`--mat-sys-*`, `--md-sys-color-*`, `--gm3-sys-color-*`, `--cal-sys-color-*`), Angular Material component tokens, and Google Messages' component hosts |
| `generic` | everything else (the default) | Only a transparent `<body>`, and only when the page declares it is drawing in the palette's scheme, so a light-only site never puts dark text on dark glass |
| `none` | | Nothing beyond the base layer |

Pick adapters per app; several apply in order:

```toml
[apps.grafana]
url = "https://grafana.example.com/"
adapter = "generic"                 # or ["fluent", "material"]
```

The mappings, and which surfaces go to which glass level, are documented at the top of
`src/core/theme/fluent.ts`, `material.ts` and `generic.ts`. The research behind them, with
what is verified and what is inferred, is in
[research/design-tokens.md](research/design-tokens.md).

## The `--vitrine-*` variables

The base layer declares these on `:root` in every themed page, for your own CSS to use:

| Variable | Value |
| --- | --- |
| `--vitrine-<role>` | every palette role in kebab case: `--vitrine-primary`, `--vitrine-on-surface`, `--vitrine-surface-container-high`… |
| `--vitrine-glass-0` … `--vitrine-glass-3` | the four layer colours (rgba, or solid hex when opaque) |
| `--vitrine-opacity` | the window opacity |
| `--vitrine-radius` | `[theme] radius` in px (0–48, default 10) |
| `--vitrine-font`, `--vitrine-mono-font` | font stacks (`[theme] font` and `mono-font`, or system defaults) |
| `--vitrine-scheme` | `dark` or `light` |
| `--vitrine-state-hover`, `--vitrine-state-pressed` | `onSurface` state layers |
| `--vitrine-inverse-primary`, `--vitrine-error-container`, `--vitrine-on-error-container`, `--vitrine-tertiary-container`, `--vitrine-on-tertiary-container` | derived roles |

## Writing your own CSS

```toml
[apps.outlook]
css = ["~/.config/vitrine/outlook.css"]
inline-css = "[data-app-section='MessageList'] { background: var(--vitrine-glass-2) !important; }"
```

- **Use `!important` on every declaration.** Your CSS goes into the same user-origin sheet as
  Vitrine's. In the cascade a user-origin rule loses to the site's own (author) rules unless
  it is `!important`; a user-origin `!important` rule beats everything the site does, even
  its own `!important` and inline styles.
- **Order.** Base, then adapters, then your `css` files in order, then `inline-css`. Among
  equally specific `!important` rules the later one wins, so yours override Vitrine's.
- **Every frame.** The sheet is inserted into every frame, iframes included. Scope selectors
  if a rule should only hit one part of the app.
- **Paths.** `css` entries are local files. `~` is expanded, and relative paths are relative
  to `config.toml`. They are re-read and re-injected live when you save them.
- **Use the variables.** `var(--vitrine-glass-2)`, `var(--vitrine-primary)` and friends keep
  your CSS following the wallpaper.
- **Find selectors** with DevTools (F12 or Ctrl+Alt+I; right-click → Inspect element). The
  window turns opaque while DevTools are open; that is Electron's behaviour.

```css
/* ~/.config/vitrine/outlook.css */

/* A slightly more solid reading pane. */
[data-app-section="ConversationContainer"] {
  background: var(--vitrine-glass-2) !important;
}

/* Rounder buttons. */
.fui-Button {
  border-radius: calc(var(--vitrine-radius) * 1.5) !important;
}
```

The selectors above are examples; check the real ones in DevTools or with `vitrine inspect`.

## Refining mappings with the surface census

Signed-in Outlook, Teams and Messages render UI you can't see on their public pages, and
their real DOM drifts from the published design-system docs. The **surface census** shows
what a live page is actually painted with:

```sh
vitrine inspect outlook          # summary in the terminal, full JSON on disk
```

or press **Ctrl+Alt+K** in the app (a notification tells you where the file went). The report
lists:

- the **largest opaque surfaces**: elements covering at least 2 % of the viewport with an
  opaque background, each with a short selector and the custom property its colour most
  likely comes from;
- the **colour tokens**: colour-valued custom properties on `:root`, `body`, Fluent providers
  and theme containers, grouped by prefix.

Every frame is scanned. Reports are written to `~/.local/state/vitrine/inspect/<id>-<time>.json`.
They contain selectors and colours, plus each frame's URL without its query string, which can
still hold a mailbox, message or chat id. Check them before sharing (see
[CONTRIBUTING.md](../CONTRIBUTING.md#building-mappings-with-the-theme-lab-and-inspect)).

## The Theme Lab

```sh
vitrine run lab
```

The Theme Lab is a local page (`vitrine://lab/`) with no network access needed and no sign-in.
Its tabs:

- **Mail**: a Fluent 2 mail client, built on the same token names and
  `fui-FluentProvider` structure as Outlook;
- **Messages**: a Material 3 messaging app that declares `--mat-sys-*` tokens on
  `body.gm3-bc25-active`, as Google Messages does;
- **Palette**: every role of the current palette;
- **Glass**: the four glass layers and how the opacity formula plays out.

The Lab runs the real `fluent` and `material` adapters, re-themes live with the palette, and
responds to the same shortcuts (Ctrl+Alt+Up/Down, Ctrl+Alt+G). Use it to tune a mapping and
to see the effect of a palette or opacity change quickly. It is an approximation: confirm
mappings against the real app with `vitrine inspect`.

## Contributing a new adapter

An adapter is a pure function from a theme context to CSS. To add one, say for a design system
called `acme`:

1. **Research first.** Run `vitrine inspect` on the signed-in site and note where its tokens
   are declared and which elements paint the big opaque surfaces. Add your findings to
   `docs/research/design-tokens.md`, marked verified, seen or inferred.
2. **Write `src/core/theme/acme.ts`** exporting `acmeCss(ctx: ThemeContext): string`. Build on
   `colorsFor(ctx)` from `glass.ts` (palette roles, `glass(level)`, `alpha()`, `mix()`), and
   `rule()` / `joinCss()` from `css.ts`, which add `!important` for you. Map surfaces to
   glass levels 1 to 3, and make nested wrappers transparent so they don't stack. Keep it
   pure: no `fs`, no `electron`.
3. **Register it.** Add `'acme'` to `AdapterId` in `src/core/types.ts`, to `ADAPTERS` in
   `src/core/theme/index.ts`, to the adapter lists in `src/core/config.ts` and
   `src/cli/commands/add.ts`, and to the `adapter` enum in `docs/config.schema.json`.
   Optionally teach `guessAdapter()` in `src/core/manifest.ts` to recognise it, so
   `vitrine add` picks it.
4. **Test it.** Add unit tests and a CSS snapshot like `test/theme-snapshot.test.ts`
   (`npx vitest run -u test/theme-snapshot.test.ts` updates snapshots; review the diff).
5. **Show it.** If the design system is common, a mock-up in the Theme Lab
   (`assets/lab/`) helps others tune it without an account.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for the dev setup and the pull request checklist.
