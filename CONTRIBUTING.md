# Contributing to Vitrine

Thanks for helping. The most useful contributions right now:

- **Site mappings.** Signed-in Outlook and Teams views still have surfaces the theme doesn't
  cover. A `vitrine inspect` report from a real account is worth a lot (see
  [below](#building-mappings-with-the-theme-lab-and-inspect)).
- **Bug reports** with `vitrine doctor --json` attached.
- **Presets** for web apps people keep open all day.
- **Docs** fixes, especially where a command or path doesn't match what Vitrine does.

For security problems, follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## Development setup

You need Node.js 22.12 or newer (CI uses 24; Electron 45's installer refuses older
versions), npm, and a Wayland session to run apps (niri 26.04 for the full experience).

```sh
git clone https://github.com/stowersjoshua/vitrine.git
cd vitrine
npm ci              # dependencies, then the Electron 45 binary (postinstall)
npm run build       # tsc → dist/, then checks the bundled pages' assets
./bin/vitrine.js doctor
```

To keep a development build away from your real setup, point `VITRINE_HOME` at a scratch
directory (`.vitrine-dev/` is git-ignored):

```sh
export VITRINE_HOME="$PWD/.vitrine-dev"
./bin/vitrine.js run lab --foreground --devtools
```

Under `VITRINE_HOME` *everything* lives in that directory: config, app profiles (so you sign
in again), logs, launchers, icons, and the niri config Vitrine reads and writes. Your real
niri rules still match the app-ids, so windows keep their rules and blur.

`VITRINE_DEBUG=1` adds debug lines to the app log and mirrors it to the terminal.
`--foreground` keeps the app attached to your terminal.

| Script | What it does |
| --- | --- |
| `npm run build` | Compile to `dist/` and check that the bundled pages' assets exist |
| `npm run typecheck` | Type-check without emitting |
| `npm test` | Run the tests once (vitest) |
| `npm run test:watch` | Tests in watch mode |
| `npm run check` | Typecheck and tests, as CI does |
| `npm run brand` | Re-render the brand PNGs from the SVGs |
| `npm run smoke` | Boot the real app under Xvfb in a container ([docs/smoke-test.md](docs/smoke-test.md)) |
| `npm run hero` | Rebuild `docs/media/hero.png` from the smoke-test captures |
| `npm run dist` | Build the release packages with electron-builder |

With `ELECTRON_SKIP_BINARY_DOWNLOAD=1` (as in CI), `npm ci` skips the Electron download;
the tests don't need it, and `npx install-electron --no` fetches it later.

After changing TypeScript, rebuild before running `./bin/vitrine.js` or an app: both run
from `dist/`.

## Tests

- Tests live in `test/**/*.test.ts` and run under vitest. They must not touch the network or
  the real home directory; CLI tests use a temporary `VITRINE_HOME` and an injected `fetch`.
- `electron` is mocked where main-process or preload code is tested, so CI runs without the
  Electron binary (`ELECTRON_SKIP_BINARY_DOWNLOAD=1`).
- Theme output is pinned by readable CSS snapshots in `test/__snapshots__/`. When you change
  a mapping on purpose, review the diff and update them with
  `npx vitest run -u test/theme-snapshot.test.ts`.
- `docs/config.example.toml` and the starter config in `src/core/config.ts` must stay
  identical, and `docs/config.schema.json` must list every preset and key; tests enforce both.

## Architecture

Start with [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The short version:

- `src/core/` is pure TypeScript using Node built-ins only. It never imports `electron`, and
  side effects (fs, exec, network) sit in thin wrappers that take injected dependencies. Most
  logic lives here and is unit-tested.
- `src/main/` is the Electron main process: windows, sessions, theming, navigation,
  notifications, tray, control socket. `src/preload/preload.ts` is the sandboxed preload; it
  can't import from `src/core` at run time.
- `src/cli/` is the `vitrine` command. It runs under plain Node (and inside Electron in
  packaged builds), and loads command modules lazily so `vitrine focus` stays fast.
- TypeScript is strict, output is CommonJS. No new runtime dependencies without a strong
  reason (today there is one: `smol-toml`).
- Never bundle third-party logos. App icons are fetched from the sites at install time.

## Adding a preset

1. Add an entry to `src/presets/index.ts`. List only what differs from the defaults:
   - `domains`: hosts the app navigates its own window to, or opens pop-outs on. Leave out
     hosts that serve user content from links (file shares, document viewers, link
     scanners), so those links open in the browser.
   - `authDomains`: sign-in hosts not already in `COMMON_AUTH_DOMAINS`
     (`src/core/links.ts`).
   - `adapters`, `permissions` (as few as the app needs), `tray` and `keepAlive` for mail and
     chat, `categories`, `themeColor`, and `niri.columnWidth`.
2. Add the id to the expected list in `test/presets.test.ts`, to the preset list in
   `docs/config.example.toml` **and** the identical starter text in `src/core/config.ts`, and to
   `docs/config.schema.json` (the `apps` properties and the `preset` enum).
3. Document it in the presets tables of `README.md` and `docs/apps.md`, and in `CHANGELOG.md`.
4. Try it: `vitrine run <id>`, sign in, follow a few links (they should open in your
   browser), and run `vitrine inspect <id>` to see how well the adapter covers it.

## Adding an adapter

See [docs/theming.md](docs/theming.md#contributing-a-new-adapter). In short: a pure
`src/core/theme/<name>.ts` that maps palette roles and glass levels onto the site's tokens,
registered in `ADAPTERS`, `AdapterId`, the config and `vitrine add` adapter lists and the
schema, with tests and a snapshot.

## Building mappings with the Theme Lab and `inspect`

Mappings say which of the site's tokens and surfaces get which palette role and glass level.
A good workflow:

1. **Look at the real thing.** Sign in, open the view that looks wrong, and press Ctrl+Alt+K
   (or run `vitrine inspect <id>`). The terminal summary lists the largest opaque surfaces,
   each with a selector and the custom property its colour most likely comes from, and the
   colour tokens grouped by prefix. The full JSON report, with per-frame details, is in
   `~/.local/state/vitrine/inspect/`.
2. **Decide the level.** Big containers that nest inside each other should be transparent, so
   each region is tinted once: rails and sidebars on glass-1, content panes on glass-2, menus
   and dialogs on glass-3. Prefer overriding a token (`--colorNeutralBackground3`) to
   styling an element; tokens survive the site's markup changes better than class names.
3. **Prototype live.** Put the rules in a `css` file for that app in your config. It is
   re-injected as soon as you save. Use `!important` and the `--vitrine-*` variables.
4. **Move it into the adapter** (`src/core/theme/fluent.ts`, `material.ts`…) with a comment
   saying where the token is declared and whether it is verified, seen in a third-party theme,
   or inferred, matching `docs/research/design-tokens.md`.
5. **Check it in the Theme Lab** (`vitrine run lab`) in both schemes (`scheme = "dark"` /
   `"light"`) and across opacities (Ctrl+Alt+Up/Down, Ctrl+Alt+G for opaque), so a fix for
   one view doesn't break the shared tokens elsewhere.
6. **Update the snapshots** and add a test for anything non-obvious.

Inspect reports and screenshots come from your own account. Before attaching them to an
issue or PR, replace names, email addresses, message text and the ids in URL paths and
selectors with placeholders.

## Brand assets

The SVGs in `assets/brand/` are the source of truth; `npm run brand` re-renders the PNGs. See
[docs/brand.md](docs/brand.md) for the rules (and never add third-party marks).

## Commits and pull requests

- **Commit messages:** a summary line in the imperative mood and sentence case, at most 72
  characters and without a trailing full stop ("Add a Linear preset", "Map Teams chat list
  to glass-2"). No type prefixes. Use the body to say *why*, wrapped at 72 columns. One
  logical change per commit.
- **Pull requests:** keep them focused; describe what you tested (apps, niri version,
  scheme, opacity). Before opening one:
  - `npm run check` and `npm run build` pass;
  - user-facing changes are in the docs and in `CHANGELOG.md` under `[Unreleased]`;
  - new CLI flags are in the `--help` text (`src/cli/help.ts`);
  - nothing personal in screenshots, logs or inspect output.

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
