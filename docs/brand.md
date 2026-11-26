# Vitrine brand

> **Web apps, behind glass.**

A *vitrine* is a glass display case. Vitrine puts your web apps in one: frameless,
translucent shells that let the compositor blur what's behind them, with the page re-themed
from your wallpaper. The identity is built from the same few ideas: **panes of glass**,
**light gathering where they overlap**, and **columns side by side in a strip** (niri's
scrolling layout), all over a deep ink base lit by an aurora gradient.

![Vitrine lockup](../assets/brand/lockup.svg)

## The mark

Two leaning glass slabs meet on a shared foot to form a **V**. The left pane (lagoon) sits
behind; the right pane (orchid) is in front and translucent, so where they cross, light
gathers into a bright triangle. That overlap is the whole idea in miniature: something seen
*through* glass. The slabs sit on an ink **tile**, the display case, whose bottom edge
refracts the aurora into a thin spectrum band.

Construction, on the 512 grid of `logo.svg`:

| Element | Geometry |
| --- | --- |
| Tile | Superellipse (n = 5), centre 256,256, radius 232 (spans 24–488) |
| Depth band | The same tile shifted 7 down, filled lagoon → indigo → orchid |
| Slabs | Top y = 138, foot y = 384; horizontal slab width 96; each leans 108 |
| Overlap | Triangle from the shared foot up to where the inner edges cross (y ≈ 270) |
| Corners | 12-unit rounding on slab corners |

The app icons use only paths and gradients: no filters, masks, clip paths or `<use>`. They
render the same in browsers, librsvg, QtSvg and resvg.

### Sizes

- **48 px and up:** `logo.svg` (full detail: glows, rim light, edge slivers, depth band).
- **16–32 px:** `logo-small.svg`, redrawn on a 32 grid with a fuller tile, heavier slabs and no
  fine detail.
- **Monochrome:** `logo-symbolic.svg` (16 grid, `currentColor`, V knocked out of the tile).
- **Tray:** `tray.svg` / `tray-unread.svg` (22 grid, frost-white for dark panels; the unread
  variant cuts a gap into the tile corner for an orchid badge).

## Palette

The aurora runs **lagoon → periwinkle → orchid**, always in that order, left to right or
bottom-left to top-right.

![Vitrine palette](../assets/brand/palette.svg)

| Name | Hex | Role |
| --- | --- | --- |
| Ink 950 | `#07081A` | Deepest background; tile base; dark banner corners |
| Ink 900 | `#0D0F27` | Tile body; dark surfaces |
| Ink 700 | `#1D2152` | Lit top of the tile; raised dark surfaces |
| Ink text | `#14162E` | Wordmark and headings on light backgrounds |
| Lagoon | `#3FE0C9` | Aurora start; the back pane; first i-dot on dark |
| Periwinkle | `#8C9BFF` | Aurora middle; where the panes meet; default accent (offline art) |
| Orchid | `#D57CF5` | Aurora end; the front pane; unread badge; second i-dot on dark |
| Lagoon deep | `#0E9E8B` | Lagoon for text and small marks on light backgrounds |
| Periwinkle deep | `#5563E0` | Periwinkle on light backgrounds |
| Orchid deep | `#A23FD0` | Orchid on light backgrounds |
| Frost | `#F3F5FF` | Wordmark and text on dark; tray icons; glass highlights |
| Mist | `#EEF1FA` | Light backgrounds |
| Slate | `#575D82` | Secondary text on light |
| Haze | `#AEB4D8` | Secondary text on dark |

Light-theme illustrations use slightly deeper aurora tints (`#2CCDB6`, `#7E8DFA`,
`#C86CEB`) so the glass doesn't wash out on white.

**Contrast.** Use the bright aurora colours on ink and the *deep* variants on light
backgrounds. The deep variants reach about 3.3:1 on white, so they suit large text and
graphics but not body copy. Lagoon on white is only about 1.6:1, so never set text or a thin
line in it. Frost on Ink 900 and Ink text on Mist both exceed 15:1.

## Typography

- **Wordmark:** custom, drawn from paths in `wordmark.svg`. It's a geometric monoline (stem
  18 on a 100-unit x-height) with square terminals, a flat-footed `v` that echoes the mark,
  and square "pane" dots on both `i`s. Never retype it in a font.
- **Headlines and UI copy:** [Inter](https://rsms.me/inter/), semibold to bold (600–700),
  tracking about −1.5 %. Fallbacks: `'Segoe UI', system-ui, sans-serif`. The banners use this
  stack, and the PNG renders fall back to DejaVu Sans.
- **Body:** Inter Regular (400), normal tracking, generous line height (1.5).
- **Code and paths:** the platform monospace (JetBrains Mono or Iosevka if you're choosing).
- Write the product name as **Vitrine** in prose and **vitrine** only in the wordmark and the
  CLI. The tagline is always "Web apps, behind glass." with the comma and the full stop.

## Usage

**Do**

- Keep the mark on its ink tile. The tile is the display case and gives the glass something
  to glow against on any background.
- Use `lockup-dark.svg` on dark backgrounds and `lockup-light.svg` on light ones.
  `lockup.svg` and `wordmark.svg` switch automatically with `prefers-color-scheme` when a
  browser renders them.
- Leave clear space of at least **¼ of the tile height** around the lockup.
- Use `logo-small.svg` (or the 16–32 px PNGs) below 48 px.
- Let the aurora run lagoon → periwinkle → orchid.

**Don't**

- Recolour, swap or flatten the two panes, or reverse the aurora.
- Rotate, skew or stretch the mark, or float the bare V without its tile at small sizes.
- Add drop shadows, bevels, outer glows or strokes around the tile.
- Put the lockup on a busy photo without a frosted or ink panel behind it.
- Arrange shapes into a four-colour grid or anything that reads as a Microsoft, Google or
  niri mark. Vitrine sits *on* those platforms; it isn't one of them.
- Bundle third-party app logos in brand material. App icons come from the sites themselves.

## Assets

All sources are in [`assets/brand/`](../assets/brand); rendered PNGs are in
[`assets/brand/png/`](../assets/brand/png).

| File | What it is |
| --- | --- |
| `logo.svg` | App icon, 512 grid, full detail (48 px and up) |
| `logo-small.svg` | App icon redrawn for 16–32 px |
| `logo-symbolic.svg` | Monochrome `currentColor` glyph for symbolic and tray use |
| `tray.svg`, `tray-unread.svg` | 22 px tray icons, frost-white for dark panels; unread has an orchid badge |
| `wordmark.svg` | "vitrine" as outlined paths |
| `lockup.svg` | Mark and wordmark; adapts to `prefers-color-scheme` |
| `lockup-dark.svg`, `lockup-light.svg` | Lockup for dark and for light backgrounds |
| `banner-dark.svg`, `banner-light.svg` | README hero, 1280×420 |
| `social-preview.svg` | GitHub social preview, 1280×640 |
| `lab.svg` | Icon for the Vitrine Theme Lab: a swatch fan of tonal ramps, pivoting like the V |
| `offline.svg` | Offline / load-failure illustration: a sleepy cloud in a glass case |
| `palette.svg` | The palette card used in this guide |
| `png/icon-{16…512}.png` | App icon rasters (16, 24, 32 from `logo-small.svg`; 48, 64, 96, 128, 256, 512 from `logo.svg`) |
| `png/tray-{22,44}.png`, `png/tray-unread-{22,44}.png` | Tray rasters (1× and 2×) |
| `png/lab-{128,256}.png` | Theme Lab icon rasters |
| `png/social-preview.png` | Upload in *Settings → General → Social preview* |
| `png/banner-dark.png` | Raster banner for places that can't show SVG |

### README hero

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/banner-dark.svg">
  <img alt="Vitrine: web apps, behind glass" src="assets/brand/banner-light.svg">
</picture>
```

### Offline page illustration

`offline.svg` draws its line work in `currentColor` and marks the accent shapes with classes,
so you can tint it after inlining it into the page. It contains no `<style>` and no CSS
variables, so it also renders correctly in resvg and librsvg (accent defaults to periwinkle):

```css
.vitrine-offline { color: rgb(255 255 255 / 0.8); }               /* case, plinth, reflections */
.vitrine-offline .accent      { fill:   var(--accent, #8C9BFF); } /* cloud body */
.vitrine-offline .accent-line { stroke: var(--accent, #8C9BFF); } /* cloud outline, face, z's */
```

Inline the SVG markup rather than using `<img>`, because `currentColor` and page CSS don't
reach inside an image.

## Regenerating the PNGs

```sh
npm run brand                            # render every PNG
node scripts/render-brand.mjs icon tray  # only outputs whose names contain "icon" or "tray"
nice -n 19 npm run brand                 # on a busy machine
```

`scripts/render-brand.mjs` uses `@resvg/resvg-js` (a dev dependency): no browser, no
Electron. It loads system fonts only for the banner and social preview, and pins
`sans-serif` to DejaVu Sans so renders are repeatable. The SVGs are the source of truth;
edit them, re-run the script and commit both.
