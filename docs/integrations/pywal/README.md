# pywal → Vitrine

[pywal](https://github.com/dylanaraps/pywal) (and forks such as
[pywal16](https://github.com/eylles/pywal16)) already write
`~/.cache/wal/colors.json`, so no template is needed. Vitrine reads that file directly and
re-themes open windows when it changes.

## Setup

1. Generate a palette as usual: `wal -i ~/Pictures/wallpaper.jpg` (add `-l` for a light one).
2. Check what Vitrine picked up: `vitrine theme`.

`source = "auto"` (the default) uses pywal when no matugen or wallust palette is present;
set `source = "pywal"` in `~/.config/vitrine/config.toml` to use only pywal.

If you set `PYWAL_CACHE_DIR`, Vitrine reads `$PYWAL_CACHE_DIR/colors.json` instead.

## How the colours are mapped

pywal gives a background, a foreground and sixteen terminal colours. Vitrine:

- uses the background and foreground as the surface and its text, and mixes the surface
  containers (sidebars, cards, menus) between them;
- picks the primary colour from `color1`–`color6`: the most saturated one that still reads
  against the background. Secondary and tertiary are the next ones with clearly different
  hues;
- nudges accents until they reach 4.5:1 against the surface, so they work as text and icons;
- decides dark or light from the background (or follows `theme.scheme`; a forced scheme
  that disagrees with the file derives a matching palette from the chosen primary).

The same file format works for `source = "file"`, so you can also point `theme.file` at a
saved `colors.json`.
