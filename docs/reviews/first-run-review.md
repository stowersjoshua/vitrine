# First-run review: Vitrine on a fresh niri 26.x desktop

Reviewer: independent correctness pass, 2026-11-26.
Scope: commit `142ac75` (HEAD). While this review ran, someone else was changing the working tree
(Waybar integration: `src/core/waybar.ts`, `src/cli/running.ts`, edits to `focus.ts`, `list.ts`,
`control-client.ts`, `config.ts`, `types.ts`, the config docs). **Those uncommitted changes were
not reviewed.** Line numbers refer to HEAD.

How it was checked:
- Read the code paths for the whole journey: build, CLI, launcher, Electron main, preload,
  theming, niri KDL and IPC, tray, notifications, control socket, config and doctor.
- Built HEAD with `tsc` (TypeScript 7.0.2) into a separate outDir. The output is identical to a
  clean `git archive` build of HEAD. Ran the 715 vitest tests on that snapshot; all pass.
- Ran the CLI against a sandboxed `VITRINE_HOME` (with `HOME` and `XDG_*` inside it): `config`,
  `config --init`, config edits, `list`, `theme` (built-in palette and a rendered matugen
  template), `niri --print`, `--write` and `--check`, `install --offline lab`, `doctor`, and
  `add --dry-run https://excalidraw.com`.
- Ran `run` and `focus` with `VITRINE_ELECTRON=/bin/false`. Electron itself was not run.

Severity scale: **blocker** = the first run can't work; **major** = a visible malfunction you
will very likely hit, or a severe outcome from a plausible mistake; **minor** = degraded or
confusing behaviour; **nit** = polish.

No blockers found. On niri 26.04 the start-up order, argv and IPC wire format look right, and so
does the KDL according to `docs/research/niri-electron.md`. The real risk is that nobody has
seen the Wayland path work yet, and several failures there would be silent (findings 4, 6, 11).

---

## Major

### 1. Tray, window and notification icons ignore most of the icons `install` writes

- **Where.** `src/main/icons.ts:17` (`SIZES = [256, 128, 64, 48, 32]`) and `findAppIcon` at
  `icons.ts:28`, compared with `src/cli/commands/install.ts:29` (`HICOLOR_SIZES` includes
  16, 22, 24, 36, 72, 96, 192 and 512) and `install.ts:146-151`.
- **What `install` writes.** Icons that aren't a standard square size go to
  `dataDir()/icons/vitrine-<id>.png`. SVGs go to `scalable/apps/`.
- **Why 192 is the common case.** `scoreIcon` (`manifest.ts:380`) ranks 192 px above 512 px, so
  a typical PWA manifest (192 plus 512) installs `192x192/apps/vitrine-<id>.png`.
  - `add --dry-run https://excalidraw.com` picked `android-chrome-192x192.png`.
- **Failure.** `vitrine install google-messages`, or any manifest with 192 or 512 icons, puts
  the icon in `hicolor/192x192/apps/`. `findAppIcon` never looks there, so the tray, the
  window and notifications all fall back to Vitrine's own glyph.
  - Confirmed: placed `192x192/apps/vitrine-excalidraw.png` and
    `512x512/apps/vitrine-google-messages.png`; `findAppIcon` returned `undefined` for both
    and `trayIconPath` returned `assets/brand/png/tray-44.png`.
  - Together with finding 3, the first run would show three identical Vitrine icons in
    Waybar for Outlook, Teams and Messages.
- **Fix.**
  - Search every size in `HICOLOR_SIZES`: 256 first, then larger, then smaller.
  - Also check `dataDir()/icons/vitrine-<id>.png`.
  - For SVG-only apps, have `install` also write a PNG, since `nativeImage` can't load SVG.
  - Add a test that `findAppIcon` finds every path `placeIcon` can produce.

### 2. `niri --write` puts the rules file in place before validating it, and bind keys are barely validated

- **Where.** `src/cli/commands/niri.ts:104` writes the file. The `--check` validation runs
  afterwards (`niri.ts:131`) and never rolls back. `src/core/niri.ts:140` (`BIND_KEY_RE`)
  accepts any `word+word+…`.
- **Failure.**
  - A typo such as `bind = "Mod+Shft+O"` (or a non-keysym like `"Mod+Shift+Enter"`) is
    written into an included file. niri's key parser rejects unknown modifiers and keysyms.
  - niri live-reloads included files at once. On live reload it keeps the old config and
    shows a parse-error notification.
  - At the next login niri falls back to its **built-in default config** (research §1,
    `src/main.rs` L152-156). The user loses outputs, binds, everything.
  - `vitrine niri --write --check` (what `getting-started.md` tells you to run) reports the
    failure only after the bad file is live.
- **Related.** `BIND_KEY_RE` also accepts a bare `"M"`, which would bind the letter m globally,
  and `"1"`, which isn't a valid KDL v1 node name.
- **Fix.**
  - Generate into a temp file in the same directory.
  - When `niri` is on PATH, run `niri validate -c <tmp>` and rename only on success. Keep
    `--force` to skip validation.
  - Validate modifiers against the existing `MODIFIER_ALIASES` table.
  - Require at least one modifier and a keysym that starts with a letter (or `XF86…`).
    Otherwise skip that bind with a warning, as is already done for malformed ones.

---

## Minor

### 3. Outlook (and probably Teams) get the Vitrine fallback icon, with a misleading warning

- **Where.** `src/core/manifest.ts:755` returns `[]` when the page redirects to a sign-in host.
  `src/cli/commands/install.ts:101` then warns "no PNG or SVG icon found at
  https://outlook.office.com/mail/". The presets (`src/presets/index.ts`) carry no `icon`.
- **Failure.**
  - `vitrine install outlook teams google-messages`: an anonymous fetch of
    `outlook.office.com/mail/` redirects to `login.microsoftonline.com`, so no candidates and
    the Vitrine icon.
  - Teams `/v2/` is an SPA shell whose page icon is likely an `.ico`, which is unusable. If it
    exposes a manifest, finding 1 bites instead.
  - Messages should fetch fine, but finding 1 then hides it at runtime.
- **Fix.**
  - Give the Microsoft and Google presets an `icon` URL pointing at the vendor's public PWA
    icon on its CDN. It is still fetched at install time, never bundled.
  - When the page redirects to sign-in, say so in the warning ("redirected to sign-in; set
    `icon = …`").

### 4. `vitrine run` and `vitrine focus` report success as soon as the process is spawned

- **Where.** `src/cli/launcher.ts:190-193`: it resolves on `'spawn'`, prints "Started <id> (pid
  N)" and exits 0.
- **Failure.**
  - Any early Electron death looks like success: a missing `.so`, a refused Chromium sandbox,
    a GPU or EGL abort on Wayland, or a bad `VITRINE_ELECTRON_FLAGS`.
  - Reproduced with `VITRINE_ELECTRON=/bin/false vitrine run lab`: "Started lab (pid …)",
    exit 0.
  - From a niri bind or a launcher, nothing appears and nothing says why.
  - This is the most likely way the never-tested Wayland path will first fail.
- **Fix.**
  - In the detached path, wait up to about 1.5 s for `'exit'`. If the child exits non-zero,
    print the last 20 log lines and return its code.
  - For `focus` (keybinds), send a notification (`notify-send`, when present) instead.

### 5. `npm ci` does not download Electron, and the docs say it does; the lazy download is silent and can race

- **Where.**
  - Docs: `docs/getting-started.md:15`, `README.md:99` and `README.md:114`.
  - Electron 45.5.0's package has no `postinstall` script: `scripts` is undefined and
    `index.js` downloads on first `require`.
  - `src/cli/launcher.ts:97` (`resolveElectronForRun`) is where that first `require` happens.
- **Failure, in a terminal.** On a fresh clone, `vitrine doctor` shows "✗ Electron … binary has
  not been downloaded", contradicting the guide. The fix text (`npx install-electron --no`) is
  right.
- **Failure, without a terminal.** If doctor is skipped, the first `vitrine focus outlook` from
  a niri bind, or a launcher click, blocks for the whole 100 MB download with stdio going
  nowhere.
  - A second key press starts a second concurrent download and extract into the same
    `node_modules/electron/dist`.
- **Related.** `package.json:38` and the docs say Node ≥ 20, but `electron@45` and
  `@electron/get` declare `>= 22.12.0` and vitest 5 declares `^22.12 || ^24 || >=26`.
  - Node 20 (still some distros' default) gets EBADENGINE, and the downloader may fail.
- **Fix.**
  - Document `npm ci && npx install-electron --no`, or add a `postinstall` that runs it.
  - In `resolveElectronForRun`, refuse to download when stdout isn't a TTY. Print or notify
    "run `npx install-electron --no`" instead.
  - Raise `engines.node` and the docs to `>=22.12`.

### 6. Theme CSS can arrive after the first paint; a slow portal leaves the window unthemed for up to about 20 s

- **Where.**
  - `src/main/window.ts:105` shows the window on `ready-to-show`, independent of CSS.
  - `src/preload/preload.ts:96`: CSS is fetched with async `invoke`.
  - `src/main/theming.ts:154`: the handler waits up to 2.5 s for the first palette load, then
    serves `{ css: '' }`.
  - `src/core/palette/index.ts:107` and `index.ts:202`: each portal call has a 2.5 s timeout,
    and a timeout is treated as "try the next command".
- **Failure, normal case.** Each new document (every hop of the Microsoft sign-in redirect
  chain, local `vitrine://lab`) can paint its opaque white background before the user
  stylesheet lands. The result is a white flash, then the glass.
- **Failure, slow portal.** With `source = "auto"` and no matugen, wallust or pywal output, the
  portal is read for `accent-color` and `color-scheme`.
  - That is up to busctl ReadOne, busctl Read, gdbus ReadOne and gdbus Read per key: 8 ×
    2.5 s, about 20 s.
  - A hanging portal is a known niri-setup failure: a missing or broken backend makes
    D-Bus wait 25 s.
  - The first window is unthemed and opaque for that whole time.
- **Fix.**
  - Build CSS from the fallback built-in palette synchronously in the `Theming` constructor,
    so the first payload is never empty and a later palette only recolours.
  - Treat an `execFile` timeout (`killed`) as "portal unreachable" and stop trying.
  - Optionally answer the first request with `ipcRenderer.sendSync`, or delay `show()` until
    the main frame acknowledges its first CSS.

### 7. Keep-alive windows hide on close even when there is no tray

- **Where.**
  - `src/main/window.ts:121-126` hides on close whenever `spec.keepAlive`, without checking
    `ctx.hasTray`.
  - `src/main/tray.ts:38-49`: `create()` returns true once `new Tray()` succeeds, which on
    Linux it does even with no StatusNotifierWatcher.
  - So the `ctx.hasTray` test in `main.ts:325` (and the intent stated in `context.ts`) never
    takes effect.
- **Failure.** On a niri desktop without a bar tray (no Waybar `tray` module yet), closing
  Outlook, Teams or Messages with Mod+Q makes the window vanish while the process keeps
  running, with no visible way back. Relaunching does bring it back.
- **Fix.**
  - At startup, check that `org.kde.StatusNotifierWatcher` has an owner (one D-Bus
    `NameHasOwner` call) and set `hasTray` from that.
  - In the close handler, hide only when `ctx.hasTray`.

### 8. Config mistakes are invisible on the commands people actually run, and two hints mislead

- **Where.**
  - `src/cli/commands/run.ts:9` and `install.ts:213` discard `warnings`. `focus` goes
    through `run`. Inside Electron they only reach the log.
  - `src/core/config.ts:272` / `config.ts:810` produce the root-key hint.
  - The starter's `# [theme]` header is commented out (`config.ts:989`).
- **Failure.**
  - Uncomment only `# opacity = 0.78` → "opacity: unknown key" with no hint. `vitrine run
    outlook` says nothing and the opacity doesn't change.
  - Uncomment `[theme]`, `opacity` and `corner-radius` (forgetting `[niri]`) →
    "theme.corner-radius: unknown key (did you mean "radius"?)". That points at the wrong
    setting (page radius, not niri's).
  - Both reproduced with `vitrine config` in the sandbox.
- **Fix.**
  - `run` and `install` should print "N config warning(s); run `vitrine config`" to stderr,
    as `list` does.
  - For unknown root or table keys that exist in another section, say "belongs under
    [theme]" or "belongs under [niri]".

### 9. `focus` on a hidden keep-alive app cold-starts a second Electron; `run` on a running app claims a new process

- **Where.** `src/cli/commands/focus.ts:33` falls through to `startApp` whenever niri has no
  mapped window, which is always the case for an app hidden to the tray.
  `launcher.ts:193` prints "Started outlook (pid N)" for an Electron that only hands over
  through the single-instance lock and exits.
- **Failure.** Every keybind press for a hidden app runs a full Electron start (Ozone, GPU
  process, about 0.5-1 s and a memory spike) just to reach `second-instance`. It works, but
  it is slow, and the "Started" message is wrong.
  - The uncommitted WIP adds the control-socket path only for `--unread`.
- **Fix.** In `focus` (and `run` without `--url`/`--devtools`), try `sendControl(id, { cmd:
  'focus' })` with a short timeout before launching. Print "already running; focused" when it
  answers.

### 10. The guide's first run happens before the niri rules exist, so the first look is wrong

- **Where.** `docs/getting-started.md:60` (step 3, `vitrine run lab`) comes before
  `getting-started.md:112` (step 5, `vitrine niri --write` plus the include).
- **Failure.**
  - Without `draw-border-with-background false`, niri paints the focus ring behind the
    client-side-decorated, transparent window (research §6). The default config's ring is
    `#7fc8ff`.
  - The "glass" therefore shows up as a light-blue or opaque slab, with no blur and square
    corners.
  - The first impression is that transparency is broken.
- **Fix.**
  - Move "include the niri rules" before "first run".
  - Have `vitrine run` print a one-line hint when `NIRI_SOCKET` is set and the rules file
    isn't included (the doctor logic already exists).

### 11. Doctor misses the three silent failure modes most likely on a fresh desktop

- **Where.** `src/core/doctor.ts:337` (`runDoctor`).
- **libnotify.** Electron `dlopen`s `libnotify.so.4`. Without it,
  `Notification.isSupported()` is false and every web notification is dropped
  (`notifications.ts:136` only logs). mako doesn't pull libnotify in.
- **Shared libraries.** The Electron binary links `libgtk-3`, `libnss3`, `libcups`,
  `libasound` and others. A missing one kills it at exec, which runs into finding 4.
- **Chromium sandbox.** `chrome-sandbox` in `node_modules` isn't setuid, so Chromium needs
  unprivileged user namespaces. That holds on stock Arch and Fedora, but not on
  linux-hardened or under some sysctl setups.
  - The Xvfb smoke test ran with `--no-sandbox`, so this path has never run.
- **Fix.** Add three checks:
  - `ldd <electron> | grep 'not found'`;
  - a libnotify lookup (`ldconfig -p | grep libnotify.so`);
  - `/proc/sys/kernel/unprivileged_userns_clone` and `user.max_user_namespaces` non-zero, or a
    setuid `chrome-sandbox`.

---

## Nit

### 12. Log rotation detaches Chromium's stderr; `VITRINE_DEBUG=1` doubles every line

- **Where.** `src/main/log.ts:77-87` and `log.ts:104`; `src/cli/launcher.ts:150` and
  `launcher.ts:316-326`.
- **Failure.**
  - The CLI points Electron's stdout and stderr at `logs/<id>.log`, and the in-process logger
    appends to the same path.
  - At 1 MB the logger renames it to `.log.1`. Chromium's fd follows the renamed inode.
  - At the next rotation that inode is replaced (unlinked). From then on, Chromium's own
    errors (GPU, FATAL, crash) go nowhere for a long-running keep-alive app.
  - With `VITRINE_DEBUG=1` the logger also mirrors to stderr, which is the same file, so
    every line appears twice.
- **Fix.**
  - Have the logger write Chromium-independent lines to `<id>.vitrine.log`, or have it skip
    the mirror when stderr is the log file (compare `fstat(2)` with the file's inode).
  - Let the CLI own a single rotation threshold.

---

## Checked and fine

- **Build and layout.**
  - `tsc` (TS 7.0.2) builds cleanly; `module: nodenext` with `"type": "commonjs"` emits CJS,
    and the CLI's `import()` of CJS command modules works.
  - `dist/main/main.js`, `dist/preload/preload.js` (`PRELOAD_PATH`), `ASSETS_ROOT`
    (`dist/main/../../assets`), `mainScript()` and `bin/vitrine.js → dist/cli/index.js` all
    line up.
  - `copy-assets --strict` passes. `npm link` works because `packageRoot()` is realpath'd.
  - The sandboxed preload uses only `require('electron')`.
- **Launch argv.**
  - `<electron> --ozone-platform=wayland <root>/dist/main/main.js run <id>`: switches come
    before the script, and the flag is added iff `WAYLAND_DISPLAY` is set.
  - `appArgv` and `stripChromiumSwitches` recover `run <id>`. Spawn is detached, with cwd
    `$HOME`, the log fd is closed after `spawn`, and `ELECTRON_RUN_AS_NODE` is stripped.
- **Before `ready`.** `setDesktopName('vitrine-<id>.desktop')`, `setName`, the `userData` mkdir
  and `setPath`, `userAgentFallback`, `registerSchemesAsPrivileged`, then
  `requestSingleInstanceLock({ argv })`.
  - The lock is per `userData`. Second-instance argv arrives through `additionalData`.
  - Events that arrive before bootstrap finishes are queued.
  - A hidden window is `show()`n and then focused through niri.
- **niri IPC (research §4).** Unit variants (`"Windows"`, `"Version"`), `{"Action":{"FocusWindow":{"id":N}}}`
  and the `{"Ok":…}`/`{"Err":…}` wrapper, framed as one line plus half-close.
  - Window fields are normalised leniently. Matching by browser pid plus app-id is right.
  - Version parsing handles "niri 26.04 (commit abc)", "26.04 (abc)", "26.04-1" and "26.4.0".
- **KDL.**
  - KDL v1 raw strings and anchored, escaped `^vitrine-<id>$` app-id regexes; bare booleans;
    floats always carry a decimal point.
  - `background-effect { blur true }` and `include optional=true "vitrine.kdl"` are gated on
    26.04; `hotkey-overlay-title` is Pango-escaped.
  - Duplicate binds inside the file are dropped (modifier aliases normalised), and clashes
    with the user's binds are reported.
  - Include detection follows nested includes and `NIRI_CONFIG`.
- **.desktop.**
  - `Exec` and `TryExec` use the real Node binary (`process.execPath`) plus the realpath'd
    `bin/vitrine.js`. That works with mise, nvm, asdf and volta without PATH, but is pinned
    to that Node version; doctor flags it when the binary disappears.
  - Quoting and escaping follow the spec; `StartupWMClass` equals the app-id; the
    `X-Vitrine-App` marker guards overwrites.
  - `update-desktop-database` only matters for `MimeType=` (harmless here).
  - The user hicolor dir needs no `index.theme`, and touching it invalidates a stale GTK
    icon cache.
- **Control socket.**
  - A stale socket is unlinked only if nothing answers.
  - The socket is 0600 in a 0700 dir, and on quit it is removed only if the inode matches.
  - Chromium's own SingletonLock handles stale locks on the same host.
- **Theming.**
  - CSS reaches every frame, including cross-origin iframes (OOPIFs), via the per-frame
    preload and `WebFrameMain.send`. Versioning prevents stale overwrites.
  - `toggle-glass`, `set-opacity` and `reload-theme` rebuild and push. Opacity flows through
    `themeContext`.
  - Watches are directory-based, with a nearest-existing-ancestor fallback for missing dirs
    (one inotify instance per process, so no limit concern) and symlink targets.
  - A rendered matugen template is picked up (`vitrine theme`, doctor).
- **Config.**
  - Built-in defaults, then the preset, then the user table merge correctly.
  - `[apps.<id>.niri]`, `enabled = false` and `preset = "…"` work. Bad values warn and fall
    back.
  - `config --init` output parses clean, and `vitrine config` and `doctor` list the warnings.
- **Tray and notifications.**
  - The SNI tray click goes through niri IPC, and the menu is rebuilt on state changes.
  - Notifications go through libnotify with app name and icon. mako's default-action click
    focuses the window and replays `onclick` to the page.
- **Doctor.**
  - `busctl` activatable parsing is right; Waybar's watcher and mako (owned or activatable)
    are detected.
  - Run under niri, the checks are not noisy beyond the expected first-run warnings.
- **Sandbox CLI runs.** No crashes, and the output is tidy: `config`, `config --init`, `list`,
  `theme`, `niri --print/--write/--check`, `install --offline lab`, `doctor`,
  `add --dry-run https://excalidraw.com`.

---

## Resolution

Fixed on 2026-11-26, on top of `f89f412` (the Waybar work had been committed by then). Each
finding has a regression test where it can be unit-tested; Electron itself was not run.

| # | Fix | Tests |
| --- | --- | --- |
| 1 | `src/main/icons.ts` now scans every `iconsDir()/<N>x<N>[@s]/apps/vitrine-<id>.png` (any size) plus `dataDir()/icons/vitrine-<id>.png` (size from the PNG header) and picks the smallest PNG at least as large as needed (256 for windows and notifications, 64 for the tray), else the largest. Electron can't load SVG, so when the best icon is an SVG, `install` also installs a PNG from the site when it has one (`placeIcon(…, raster)`), and otherwise warns that the tray and window will show Vitrine's icon (the tray logs it once too). | `test/main-icons.test.ts` (finds every path `placeIcon` can write, 192 px case, SVG companion, SVG-only), `test/cli-install.test.ts` |
| 2 | `vitrine niri --write` writes into a temp file next to the rules file, runs `niri validate -c` on it when niri is on PATH, and only then renames it into place; a rejected file leaves the old one untouched (no temp left behind). Without niri it writes and warns. Any bind warning (from the new bind validator in `src/core/niri.ts`/`bindkey.ts`, or a duplicate) refuses the write unless `--force`; `--force` also writes despite a failed validation, loudly. `--check` reuses the pre-write validation and still validates the full user config when included. | `test/cli-niri.test.ts` |
| 3 | `install` no longer trusts a 200 response: icon URLs that land on a sign-in host or return HTML are rejected with a message saying so. When the page gives no PNG/SVG (or only an SVG), it tries the site's public favicons (`<link rel=icon>` .ico links, then `favicon.ico` next to the start URL and at the origin), unauthenticated, and converts ICO to PNG (new `src/core/ico.ts`: PNG entries as-is, 1/4/8/24/32 bpp BMP entries decoded). Configured `icon` URLs may be ICO too. Otherwise the Vitrine icon, with the real reason ("redirects to sign-in (login.microsoftonline.com) and no public favicon was found"). No third-party logos are bundled and the presets carry no icon URLs. Checked live from this machine: Outlook (apple-touch-icon), Teams (manifest PNG), Google Messages (192 px) and Notion (SVG + 512 px PNG companion) all get their own icon. | `test/ico.test.ts`, `test/cli-install.test.ts` |
| 4 | `launchApp` watches a detached Electron for up to 1.5 s (`VITRINE_LAUNCH_WAIT_MS`), returning early when the app's control socket appears. A non-zero exit or a signal prints the last 20 lines this launch wrote to `<id>.stdio.log` and returns the exit code (128+n for signals); exit 0 means it handed over to a running instance and says so. `focus` (keybinds, no terminal) sends a `notify-send` notification when a launch fails. | `test/cli-args.test.ts` |
| 5 | Confirmed: Electron 45.5.0's package has no `postinstall` (only `install-electron`), so `npm ci` did not download it. `package.json` now has a `postinstall` that runs `electron/install.js` unless `ELECTRON_SKIP_BINARY_DOWNLOAD` is set (and does nothing when electron isn't installed, e.g. `--omit=dev`). `resolveElectronForRun` refuses to download without a terminal and says to run `npx install-electron --no`. `engines.node` is `>=22.12`; `doctor` has a Node check (source checkouts) and a clearer Electron fix. README and getting-started updated. | `test/cli-args.test.ts`, `test/doctor.test.ts` |
| 6 | The first paint is themed: `Theming` builds CSS synchronously in its constructor from the palette these settings produced last time (`cacheDir()/last-palette.json`, `src/core/palette/cache.ts`) or else the built-in fallback, so a CSS request is never answered empty; it waits at most 250 ms for a palette still loading. The main window is shown when it has painted *and* its main frame has the CSS (`Theming.firstCss`: an optional `vitrine:css-applied` ack from the preload, or 100 ms after the CSS was served), or 1.5 s after `ready-to-show`. The portal source has an 800 ms budget for all its calls; a call killed by its timeout ends the portal reads (`timedOut`), the stand-in isn't cached, a cached palette isn't downgraded, and the portal is retried once after 5 s. | `test/palette.test.ts`, `test/main-window.test.ts` |
| 7 | `TrayController.watchHost` asks D-Bus `NameHasOwner(org.kde.StatusNotifierWatcher)` (busctl, gdbus or dbus-send) at start-up and every 30 s (a bar started after the app is picked up); `ctx.hasTray` is true only while the tray exists and a host is present. The close handler hides only when `keepAlive && hasTray` (`shouldHideOnClose`); otherwise closing quits. | `test/main-window.test.ts` |
| 8 | `run` and `install` print "N config warning(s) …; run `vitrine config`" on stderr; inside Electron a terminal (`--foreground`) also gets the warnings. The starter config's `[theme]`, `[niri]` and `[waybar]` headers are now live, so uncommenting just `opacity` works; the profile and app examples say to uncomment their header. A key in the wrong table now says where it belongs ("theme.corner-radius: unknown key here; "corner-radius" belongs under [niri]") instead of a misleading did-you-mean. `docs/config.example.toml` kept identical. | `test/config.test.ts`, `test/cli-install.test.ts`, `test/cli-args.test.ts` |
| 9 | `focus` asks the app's control socket to focus first (one local round trip; no socket file costs nothing), then niri IPC, then launches. `run` without `--url`/`--devtools`/`--foreground` does the same and prints "already running; focused it". A control-socket timeout counts as running (no second Electron). | `test/cli-args.test.ts` |
| 10 | `docs/getting-started.md`: "Include the niri rules" is now step 3, before "First run". `vitrine run` under niri prints a one-line hint when the rules file isn't written or included. README quick start reordered too. | `test/cli-args.test.ts` |
| 11 | `doctor` gained: **Electron libraries** (`ldd` on the binary, "not found" libraries, package hints), **Chromium sandbox** (`kernel.unprivileged_userns_clone`, `user.max_user_namespaces`, Ubuntu's `kernel.apparmor_restrict_unprivileged_userns`, or a setuid-root `chrome-sandbox`; chown/chmod and sysctl fixes) and **libnotify** (`ldconfig -p`, then the usual library directories). | `test/doctor.test.ts` |
| 12 | The app's logger is the only writer of `<id>.log` (Chromium output already went to the launcher's separate `<id>.stdio.log`, rotated per launch). The `VITRINE_DEBUG` mirror is skipped when stderr is the log file itself (compared by dev/inode), so no line is written twice; carriage returns are escaped. | `test/main-log.test.ts` |

Also, from the security review (I1): `window.ts` now decides whether a console error is from
one of Vitrine's pages by the frame URL, not the page-controlled `sourceId`, and every
page-controlled part of the line goes through `sanitizeLogText` (newlines, control and bidi
characters escaped, clipped). Tests in `test/main-window.test.ts` and `test/main-log.test.ts`.

Not done here: the preload does not send `vitrine:css-applied` yet (`src/preload/preload.ts`
belongs to the security pass); until it does, the window waits for "CSS served + 100 ms",
which covers the same race in practice.
