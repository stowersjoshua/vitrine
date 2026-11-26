# Packaging

Two ways to package Vitrine live in this repository:

| | How it is built | Electron | The `vitrine` command |
| --- | --- | --- | --- |
| **Release packages** (AppImage, deb, rpm, pacman, tar.gz) | [`electron-builder.yml`](../electron-builder.yml), by [`release.yml`](../.github/workflows/release.yml) on every `v*` tag | bundled | the packaged Electron binary, which doubles as the CLI |
| **AUR `vitrine-git`** ([`aur/PKGBUILD`](aur/PKGBUILD)), **untested** | from git with npm, on your machine | Arch's `electron45` once it exists, bundled until then | `/usr/bin/vitrine` → `bin/vitrine.js`, run by the system Node |

Whichever you use, `vitrine install` and `vitrine niri --write` write the command that runs
*this* installation into launchers and niri binds. After switching from one kind of install to
another, run both again.

## Release packages

Built for x86_64 on `ubuntu-latest`, with a pinned electron-builder that isn't a
devDependency:

```sh
npm ci
npm run build
npx --yes electron-builder@26.18.0 --config electron-builder.yml --linux --x64 --publish never
```

Output goes to `release/` (not `dist/`, which holds the compiled app):

| Target | File | Notes |
| --- | --- | --- |
| AppImage | `vitrine-<version>-x86_64.AppImage` | The AppImage is the `vitrine` command. Launchers point at `$APPIMAGE`, so re-run `vitrine install --all` and `vitrine niri --write` if you move it. |
| deb | `vitrine_<version>_amd64.deb` | Installs to `/opt/Vitrine`, links `/usr/bin/vitrine`, sets up Chromium's sandbox helper. |
| rpm | `vitrine-<version>.x86_64.rpm` | As deb. Building it needs `rpmbuild` (`rpm` package on Ubuntu). |
| pacman | `vitrine-<version>-x64.pacman` | As deb, for `pacman -U`. Building it needs `bsdtar` (`libarchive-tools`). Its dependency list is set in `electron-builder.yml`, because electron-builder's default names packages Arch no longer has. |
| tar.gz | `vitrine-<version>-linux-x64.tar.gz` | The unpacked app; run `vitrine` from wherever you put it. |

To build just one target locally, name it: `… --linux AppImage`.

What the configuration does:

- `appId` `io.github.stowersjoshua.vitrine`, `productName` Vitrine, `executableName`
  `vitrine`, and `files: [dist/**, assets/**, package.json]`. Production dependencies are
  added automatically; there is nothing native to rebuild.
- **No `asarUnpack`.** Everything Vitrine reads from its own package (the `vitrine://` pages,
  icons) is read in-process through `fs` or decoded into a `nativeImage`, which works inside
  `app.asar`. Nothing passes an asset path to another program.
- **One desktop entry, for the Theme Lab.** It runs `vitrine run lab`, with
  `StartupWMClass=vitrine-lab`. The bare binary only prints the CLI help, and each web app gets
  its own `vitrine-<id>.desktop` from `vitrine install <id>`, named after its app-id so the
  portal can identify it.
- **The sandbox stays on.** electron-builder's AppImage default adds `--no-sandbox` to the
  desktop entry; Vitrine's configuration overrides that. On systems that restrict
  unprivileged user namespaces (Ubuntu 24.04+), prefer the deb over the AppImage.

### The packaged binary as the CLI

`src/main/main.ts` runs every command except `run <id>` (or a bare `<id>`) as the CLI and
exits, so `/opt/Vitrine/vitrine doctor`, `./vitrine-0.1.0-x86_64.AppImage niri --write` and so on behave
exactly like the Node CLI. The difference is start-up time: each CLI call starts Electron.
That is noticeable only for `vitrine focus`, which niri runs on every keypress.

### Making a release

1. Update `version` in `package.json` and move the `[Unreleased]` entries in `CHANGELOG.md`
   under the new version.
2. Commit, then tag and push: `git tag v0.2.0 && git push origin v0.2.0`.
3. The workflow checks that the tag matches `package.json`, runs the tests, builds every
   target, writes `SHA256SUMS`, and publishes a GitHub release with generated notes. Tags
   with a hyphen (`v0.2.0-rc.1`) are marked as pre-releases.

## AUR: `vitrine-git`

**Untested.** [`aur/PKGBUILD`](aur/PKGBUILD) builds from the latest commit:

```sh
cd packaging/aur
makepkg -si
```

It installs:

```text
/usr/lib/vitrine/{bin,dist,assets,package.json}
/usr/lib/vitrine/node_modules/smol-toml
/usr/lib/vitrine/node_modules/electron        bundled binary, or a link to /usr/lib/electron45
/usr/bin/vitrine -> /usr/lib/vitrine/bin/vitrine.js
/usr/share/applications/vitrine-lab.desktop
/usr/share/icons/hicolor/*/apps/vitrine*.{png,svg}
```

The CLI runs under the system Node, as in a source checkout, so `vitrine focus` stays fast.
It finds Electron as the `electron` npm package beside itself (`path.txt` plus `dist/`), which
is either the binary `npm ci` downloaded or, with `_system_electron=1`, a symlink to Arch's
`electron45`.

**Which Electron.** Vitrine targets Electron 45. As of 2026-11-26 Arch's `[extra]` has
`electron44` but no `electron45`, so the PKGBUILD bundles Electron by default. When
`electron45` appears, set `_system_electron=1`. Don't point it at an older Electron: Electron
45 changed how screen-capture permissions are reported, and Vitrine depends on that.

**Network during `build()`.** `npm ci` fetches the npm dependencies and, when bundling,
Electron itself. That is normal for npm-based `-git` packages, but it means the build isn't
reproducible offline.

**Publishing to the AUR.** Generate `.SRCINFO` with `makepkg --printsrcinfo > .SRCINFO` after
every change to the PKGBUILD (including flipping `_system_electron`), and run `namcap` on the
PKGBUILD and the built package.
