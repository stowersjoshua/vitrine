# wallust → Vitrine

[wallust](https://codeberg.org/explosion-mental/wallust) extracts a 16-colour terminal
palette from your wallpaper. The template here writes it where Vitrine looks; Vitrine then
maps it onto Material roles (background and foreground become the surfaces, the most vivid
readable accent becomes the primary colour) and re-themes open windows when the file changes.

## Setup (wallust 3)

1. Copy the template next to your wallust config:

   ```sh
   mkdir -p ~/.config/wallust/templates
   cp docs/integrations/wallust/vitrine.json ~/.config/wallust/templates/vitrine.json
   ```

2. Add it to `~/.config/wallust/wallust.toml` (template paths are relative to that
   directory):

   ```toml
   [templates]
   vitrine = { template = 'templates/vitrine.json', target = '~/.cache/vitrine/palette-wallust.json' }
   ```

   If you set `XDG_CACHE_HOME` (or `VITRINE_HOME`), use
   `$XDG_CACHE_HOME/vitrine/palette-wallust.json` (`$VITRINE_HOME/cache/palette-wallust.json`)
   instead. While the file is missing, `vitrine theme --source wallust` prints the path it
   looks for.

3. Run wallust as usual: `wallust run ~/Pictures/wallpaper.jpg`.

4. Check the result with `vitrine theme`.

`source = "auto"` (the default) tries matugen, then wallust; set `source = "wallust"` in
`~/.config/vitrine/config.toml` to use only wallust.

## Notes

- The template uses wallust 3's Jinja-style syntax (`{{color1}}`, `{{background}}`,
  `{{palette}}`); colours render as `#RRGGBB`. For a wallust 2 config, upgrade and run
  `wallust migrate`.
- `palette` records which wallust palette produced the colours (`dark16`, `light`,
  `harddark`…), so a light palette gives a light theme. With `theme.scheme` forced to the other
  scheme, Vitrine derives a matching palette from the chosen accent and says so in
  `vitrine theme`.
- The output is the same shape as pywal's `colors.json`, so you can also point `theme.file`
  at it.
