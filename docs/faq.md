# FAQ

## General

### What is Vitrine, exactly?

A small Electron shell that runs one web app per window: frameless, transparent, themed from
your wallpaper, and wired into niri (window rules, blur, focus over IPC). A *vitrine* is a
glass display case, which is the idea: your web apps, behind glass.

### Why not just use a browser's "install as app"?

Browser app windows are opaque, keep the browser's own frame and menus, can't restyle every
frame of a page with your palette, and route notification clicks through the browser. Vitrine
gives each app its own Wayland app-id (`vitrine-<id>`) for niri rules, its own profile and
process, transparent windows, theme CSS in every frame, and notification clicks that focus the
right window through niri IPC.

### How heavy is it?

Each app is its own Electron process, so each costs roughly what a Chromium window with that
site costs, a few hundred MB for Teams or Outlook. That is the price of per-app app-ids,
profiles and crash isolation. Apps you don't open cost nothing.

### Does it work on other compositors, or on X11?

Other Wayland compositors: mostly. The windows are transparent and themed, and the app-id is
`vitrine-<id>`, so you can write equivalent rules for your compositor by hand. Without niri
there is no generated config, no blur unless your compositor adds it, and focusing from the
tray or a notification falls back to Electron's own focus request, which compositors may
ignore. X11 isn't a target: `vitrine doctor` reports it as a problem, and windows have no blur.

### Is it a browser? Can I browse other sites in it?

No. Each window stays on its app's own domains and sign-in pages; every other link opens in
your normal browser. See [apps.md](apps.md#link-routing).

## niri

### Do I need niri 26.04?

For blur, yes: `background-effect` arrived in 26.04. On 25.11 everything else works. Older
releases have no `include`, so you would paste the generated rules into your config by hand.

### Can Vitrine break my niri config?

It never edits `config.kdl`. It writes its own file and prints the `include` line for you to
add. The rules are generated only with features your niri version understands, bind keys niri
wouldn't parse are left out, `vitrine niri --write` runs `niri validate` on the new file
before it replaces the old one, and the include is `optional=true`, so a missing file is
harmless. If you downgrade niri, regenerate.

### Why should the include go near the end of my config?

Window rules apply in order and later ones win. With the include after your own rules,
Vitrine's corner radius, clipping and blur apply to Vitrine windows even if a broader rule of
yours matched them first.

### Can I use my own keybinds instead of generated ones?

Yes. Leave `bind` unset and add binds yourself, calling `vitrine focus <id>`:

```kdl
binds {
    Mod+Shift+M { spawn "vitrine" "focus" "google-messages"; }
}
```

Use an absolute path to `vitrine` if niri's environment doesn't have it on its PATH.

### How do I start apps at login?

Put them in a profile and start it with niri's `spawn-at-startup`:

```toml
# ~/.config/vitrine/config.toml
[profiles.work]
apps = ["outlook", "teams", "google-messages"]
focus = "outlook"
```

`vitrine niri --write` then ends the rules file with a commented-out
`spawn-at-startup … "up" "work"` line, with absolute paths; copy it into your own
`config.kdl` and remove the `//`. `vitrine up work` skips apps that are already running, so
running it again is harmless. See [niri.md](niri.md#autostart).

For a single app, `spawn-at-startup` can also run it directly, using the same command your
launcher uses (the `Exec=` line in `~/.local/share/applications/vitrine-<id>.desktop`, with
absolute paths):

```kdl
spawn-at-startup "/usr/bin/node" "/home/you/src/vitrine/bin/vitrine.js" "run" "google-messages"
```

The app opens its window normally; close it to send a keep-alive app to the tray (once your
bar's tray is up).

## Theming

### Why does my own CSS need `!important`?

Vitrine inserts its stylesheet, including your `css` and `inline-css`, as *user-origin* CSS.
In the cascade, user-origin rules lose to the site's rules unless they are `!important`, and
user-origin `!important` rules beat everything the site does. See
[theming.md](theming.md#writing-your-own-css).

### Some Outlook or Teams panels are still opaque or off-colour. Why?

The mappings for their signed-in views come from published Fluent tokens and third-party
theme audits, not yet from a full live census. Press Ctrl+Alt+K in the app, check the report
for the panel, and open a "site mapping" issue with it (remove personal data first), or fix it
locally with your own CSS meanwhile.

### Can I turn the transparency off?

Ctrl+Alt+G toggles glass for the session (you get an opaque recolour). `opacity = 1`, in
`[theme]` or per app, makes it permanent. `theming = false` on an app keeps the site's own
look entirely.

### The colours don't follow my wallpaper.

Run `vitrine theme` to see which source was used. With `source = "auto"` the first source
that has a palette wins, in the order matugen, wallust, pywal, portal, built-in, so an old
`~/.cache/vitrine/palette-matugen.json` would win over pywal. Set `source` explicitly to pin
one. Palette files are watched; the portal accent isn't (`vitrine ctl <id> reload-theme`).

### Can each app have its own palette?

Not at the moment: the palette and scheme are global. Opacity, adapters and extra CSS are per
app.

## Accounts and privacy

### Can I use two accounts of the same service?

Yes. Add an app that starts from the preset:

```toml
[apps.outlook-personal]
preset = "outlook"
url = "https://outlook.live.com/mail/"
```

It gets its own profile, so both stay signed in.

### Does Vitrine collect or send any data?

No telemetry, analytics or update checks. Besides the sites you open, Vitrine itself only
fetches a site's manifest and icons when you run `vitrine add` or `vitrine install`.
Sign-ins live in each app's own browser profile under `~/.local/share/vitrine/apps/<id>/`.
More in [security-model.md](security-model.md).

### My work account says I must use Edge, or a managed device.

That is Microsoft Conditional Access or Intune requiring a compliant device. Vitrine can't
prove device compliance, so for that tenant use the browser your organisation supports.

### Spotify, Netflix or other video won't play.

Those need Widevine DRM, which Electron doesn't ship. Use a browser for them.

### Why do sites think I'm using Chrome?

By default (`user-agent = "chrome"`) Vitrine removes the Electron and Vitrine tokens from the
user agent and sends matching client hints, because several sites refuse browsers they don't
recognise. `user-agent = "electron"` restores Electron's own.

## Apps

### How do I add an app that isn't a preset?

`vitrine add <url>` drafts one from the site's web app manifest. Or write an
`[apps.<id>]` table with at least a `url`. See [apps.md](apps.md).

### A link opens in my browser, but I want it in the app (or the other way round).

Links stay in the app only for hosts in its `domains` (plus sign-in hosts). Add or remove the
host there. `*.example.com` matches subdomains only, `.example.com` the domain and its
subdomains.

### How do I quit an app that hides to the tray?

From its tray menu (Quit), or `vitrine ctl <id> quit`. Set `keep-alive = false` to make
closing quit it. Without a tray host (no `tray` module in your bar), closing always quits.

### A call won't start from a pop-out, or a Teams or Zoom link does nothing.

Both are deliberate limits. Camera, microphone and screen sharing go only to the app's main
window, so start calls there. Links to other applications (`msteams:`, `zoommtg:`) need a
click in the window within the last 10 seconds; click the link again.
[troubleshooting.md](troubleshooting.md#calls-meeting-links-and-pop-outs) has the details.

### Why is there no quit shortcut?

Closing windows is niri's job (`close-window`), and every Ctrl+key combination a quit shortcut
might use already means something in Outlook or Teams. Vitrine's own shortcuts stay on F-keys
and Ctrl+Alt for the same reason.

### Do notifications arrive while the window is hidden?

Yes. A hidden keep-alive app keeps running, so it keeps receiving messages and showing
notifications. An app that was quit shows nothing.

## Packaging

### Is there a Flatpak or Snap?

Not yet. Vitrine needs niri's IPC socket, writes per-app launchers and talks to the portal
with its own app ids, which a Flatpak sandbox complicates. Releases attach AppImage, deb, rpm,
pacman and tar.gz builds, and there is an untested AUR PKGBUILD.

### Is `vitrine focus` slower in the packaged builds?

A little. In a source checkout the CLI runs under plain Node and `focus` loads almost nothing,
so it returns about as fast as Node starts. In the packaged builds the CLI is the Electron
binary, which takes longer to start. It still works for keybinds.
