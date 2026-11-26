# matugen → Vitrine

[matugen](https://github.com/InioX/matugen) generates a Material 3 palette from your
wallpaper. The template here writes it where Vitrine looks, and Vitrine re-themes open
windows when the file changes.

## Setup

1. Copy the template:

   ```sh
   mkdir -p ~/.config/matugen/templates
   cp docs/integrations/matugen/vitrine.json ~/.config/matugen/templates/vitrine.json
   ```

2. Add it to `~/.config/matugen/config.toml`:

   ```toml
   [templates.vitrine]
   input_path = '~/.config/matugen/templates/vitrine.json'
   output_path = '~/.cache/vitrine/palette-matugen.json'
   ```

   No `post_hook` is needed: Vitrine watches the output file. If you set `XDG_CACHE_HOME`
   (or `VITRINE_HOME`), use `$XDG_CACHE_HOME/vitrine/palette-matugen.json`
   (`$VITRINE_HOME/cache/palette-matugen.json`) instead. While the file is missing,
   `vitrine theme --source matugen` prints the path it looks for.

3. Run matugen as usual, for example:

   ```sh
   matugen image ~/Pictures/wallpaper.jpg
   ```

   matugen 4 asks which source colour to use; add `--source-color-index 0` to pick the first
   one without prompting (matugen 3 and earlier always did).

4. Check what Vitrine picked up: `vitrine theme`.

In `~/.config/vitrine/config.toml`, `source = "auto"` (the default) tries matugen first, or
set `source = "matugen"` to use only matugen.

## How it works

The template uses matugen's colour keywords, `{{colors.<role>.<dark|light|default>.hex}}`,
which work in matugen 2, 3 and 4. It writes **both** the dark and the light scheme plus the
surface of matugen's current mode (`default`), so:

- `scheme = "auto"` follows matugen's `--mode`;
- `scheme = "dark"` / `"light"` picks the matching set without regenerating anything.

## Using matugen's own JSON instead

`theme.file` also accepts matugen's raw output, for example:

```sh
matugen image ~/Pictures/wallpaper.jpg --json hex > ~/.cache/vitrine/matugen-raw.json
```

```toml
[theme]
source = "file"
file = "~/.cache/vitrine/matugen-raw.json"
```

Vitrine understands the matugen 2 layout (`colors.dark.primary`), the matugen 3/4 layout
(`colors.primary.dark`) and matugen 4's `{ "color": … }` entries. The template is still the
better option, because it is rewritten on every run without any shell plumbing.
