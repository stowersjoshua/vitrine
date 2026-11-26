# niri + Electron 45: facts for Vitrine

Research date: 2026-11-26. Every fact has a source and a confidence level:
**high** means read in primary source or docs at the pinned version; **medium** means
docs or issue discussion without a full code trace, or an inference from code; **low**
means second-hand or unverified.

Versions pinned for this document:

| Component | Version | Notes |
|---|---|---|
| niri | **26.04** (tag `v26.04`, released 2026-04-25) | The docs at niri-wm.github.io track `main`. Anything marked "Since: next release" there is **not in 26.04**. |
| Electron | **45.5.0** (released 2026-11-24) | Chromium **156.0.8078.109** ([releases.json](https://releases.electronjs.org/releases.json)). Electron 38 = Chromium 140 … 44 = 152. |
| xdg-desktop-portal | 1.22.1 (2026-06-17) | Used for the portal identity checks below. |

Source shorthand:

- `niri@v26.04:` = `https://github.com/niri-wm/niri/blob/v26.04/`
- `niri-docs:` = `https://niri-wm.github.io/niri/` (source: `niri@main:docs/wiki/*.md`)
- `el@v45.5.0:` = `https://github.com/electron/electron/blob/v45.5.0/`
- `cr:` = `https://source.chromium.org/chromium/chromium/src/+/main:`
- `xdp@1.22.1:` = `https://github.com/flatpak/xdg-desktop-portal/blob/1.22.1/`
- `T4L/` = `https://github.com/IsmaelMartinez/teams-for-linux/blob/907566b8dece2cb843635c335c275adcdfdd3532/` (main as of 2026-11-25)

---

## Part 1: niri

### 1. The `include` directive

- **Syntax (since 25.11).** Top level only. Nested includes are allowed. All included
  files are watched and live-reload the config. **high**:
  [niri-docs: Configuration: Include](https://niri-wm.github.io/niri/Configuration%3A-Include.html)
  ```kdl
  include "colors.kdl"
  ```
  An `include` inside another section (e.g. inside `layout {}`) is an error.
- **Path resolution.** **high** (same page)
  - Relative paths (`other.kdl`, `./other.kdl`) resolve **relative to the file that
    contains the `include`**.
  - Absolute paths work.
  - **Since 26.04:** `~/file.kdl` expands to the home directory.
- **Positional semantics.** **high** (same page)
  - "Includes are *positional*. They will override options set *prior* to them."
  - "Window rules from included files will be inserted at the position of the `include` line."
  - Most sections merge property by property.
  - Multipart sections (`window-rule`, `output`, `workspace`) are inserted as is.
  - `binds` "will override previously-defined conflicting keys", so later wins.
  - Non-merging sections include `struts`, `preset-column-widths`, and individual `animations` subsections.
  - Special case: an empty `layout { border {} }` in an *included* file does nothing, while
    in the main file it enables the border.
- **Optional includes (since 26.04).** It is a KDL *property* `optional=true`. **high**:
  [niri-docs: Include § Optional includes](https://niri-wm.github.io/niri/Configuration%3A-Include.html#optional-includes),
  [v26.04 release notes](https://github.com/niri-wm/niri/releases/tag/v26.04)
  ```kdl
  // Won't fail if this file doesn't exist.
  include optional=true "optional-config.kdl"

  // Regular include, will fail if the file doesn't exist.
  include "required-config.kdl"
  ```
  - A missing optional file logs a warning on every config reload. Loading still succeeds.
  - The missing path is **still watched**, so creating the file later triggers a reload.
  - `optional` only covers *missing* files. "If the file exists but contains invalid
    syntax or other errors, those errors will still cause a parsing failure."
- **A missing non-optional include is an error.** "By default, including a nonexistent
  file will cause an error." **high** (same page)
- **What a config error does depends on when it happens.** **high**
  - **At niri startup**, niri falls back to the *built-in default config*. The user's whole
    config is lost for that session. `niri@v26.04:src/main.rs` L152-156:
    `config_load_result.config.unwrap_or_else(|err| { warn!(...); Config::load_default() })`
  - **On live reload**, niri keeps the previously loaded config and shows a "failed to
    parse" notification. **medium** (documented behaviour of `config-notification`, not
    traced in code)
  - A broken or version-incompatible generated file can therefore wipe a user's setup at
    next login.
- **Version gating matters.** **medium** (inferred from knuffel strict decoding in `niri-config`)
  - niri's KDL decoder rejects unknown nodes and properties.
  - On niri 25.11, `include optional=true …` and `background-effect {}` are parse errors.
  - On niri ≤ 25.08, `include` itself is unknown.
- **Validation tool.** `niri validate [-c <path>]` parses a config and reports errors.
  **high**: `niri@v26.04:src/cli.rs` (`Validate { config: Option<PathBuf> }`);
  [niri-docs: Configuration: Introduction](https://niri-wm.github.io/niri/Configuration%3A-Introduction.html)

### 2. Window rules

The canonical reference is
[niri-docs: Configuration: Window Rules](https://niri-wm.github.io/niri/Configuration%3A-Window-Rules.html).
Everything here is **high** unless noted.

**Matching.**
- A rule applies if the window matches **any** `match` and **none** of the `exclude` directives.
- Several matchers inside one directive must **all** match.
- Rules are applied in file order, and later rules override earlier ones. "You cannot
  'unset' a property in a later rule, only set it to a different value."

```kdl
window-rule {
    match app-id=r#"^org\.telegram\.desktop$"#     // KDL raw string: no escaping needed
    match app-id="firefox" title="Gmail"           // both must match
    match is-active=true
    match is-focused=false
    match is-active-in-column=true
    match is-floating=true
    match is-window-cast-target=true               // since 25.02
    match is-urgent=true                           // since 25.05
    match at-startup=true
    exclude title="^Media viewer$"
}
```

- `title` and `app-id` are Rust `regex` crate regular expressions that match **anywhere**
  in the string. Anchor with `^…$`.
- Raw strings are KDL v1 style, `r#"…"#`. niri's config parser is KDL v1 (knuffel), so
  booleans are bare `true`/`false`, not `#true`.
- `niri msg pick-window` shows a window's title and app-id.

**Properties Vitrine needs, with exact syntax.**

Applied once, when the window opens:

```kdl
default-column-width { proportion 0.5; }   // or { fixed 1200; } or {} (let the client choose)
default-window-height { fixed 500; }       // since 25.01
open-on-workspace "chat"                   // named workspace; ignored if it doesn't exist
open-on-output "HDMI-A-1"
open-floating true                         // since 25.01; `false` forces tiling
open-focused false                         // since 25.01; `true` forces focus
open-maximized true
open-maximized-to-edges true               // since 25.11
open-fullscreen false
```

- `open-on-workspace` needs a top-level `workspace "chat"` declaration somewhere in the
  user's config. Otherwise the window "will open on the currently focused workspace as usual".
- A window that opens on an unfocused output or workspace is not auto-focused.

Applied continuously:

```kdl
opacity 0.95                                // multiplies the client's own alpha
draw-border-with-background false
geometry-corner-radius 12                   // or four values: 8 8 0 0 (TL TR BR BL, logical px)
clip-to-geometry true                       // actually rounds/clips the window
block-out-from "screencast"                 // or "screen-capture"
focus-ring { off; }                         // per-rule disable (or `on` to force-enable)
border { off; }
shadow { off; }                             // shadows: rules have both `on` and `off`
tiled-state true                            // since 25.05
min-width 400
max-width 2000
```

- `geometry-corner-radius` alone "will only affect the border and the focus ring". You need
  `clip-to-geometry true` to round the window itself.
- Per-rule `focus-ring {}` and `border {}` accept `off`, and also `on`, which overrides `off`.

**`background-effect` (since 26.04).** It has exactly four fields. **high**: docs, plus
`niri@v26.04:niri-config/src/appearance.rs` (`BackgroundEffectRule { xray: Option<bool>, blur: Option<bool>, noise, saturation }`)

```kdl
background-effect {
    blur true          // enable blur behind this window (false = force-disable)
    xray true          // see straight through to the wallpaper, ignoring windows below
    noise 0.05         // pixel noise, reduces banding
    saturation 3       // 0 = desaturated, 1 = normal, 2 = 200 %
}
```

- **Xray is on by default whenever any background effect is active.**
  [Window Effects](https://niri-wm.github.io/niri/Window-Effects.html): "Xray is
  automatically enabled by default if any other background effect (like blur) is active."
  So `blur true` alone blurs **the wallpaper**, not the windows beneath. This is cheap,
  because it is computed once and reused.
- `xray false` gives "real" blur of whatever is below. Window Effects marks this
  "experimental": the effect "disappear[s] during window open/close animations and while
  dragging a tiled window". It also costs more GPU.
- Rule-enabled blur follows `geometry-corner-radius`. Blur requested by the client via
  `ext-background-effect-v1` follows the client's own shape instead.
- **Chromium/Electron does not implement `ext-background-effect-v1`.** Chromium's
  `ui/ozone/platform/wayland/host/` has no background-effect client, and no Electron
  issue or PR adds one. Vitrine must enable blur through the window rule and must
  set the matching `geometry-corner-radius`. **medium**
- "The window needs to be semitransparent for you to see the background effect."

**`popups {}` (since 26.04).** It accepts `opacity`, `geometry-corner-radius`, and a nested
`background-effect {}`. **high** (docs; `PopupsRule` in `niri-config/src/window_rule.rs`)

```kdl
popups {
    opacity 0.5
    geometry-corner-radius 15
    background-effect { blur true; }
}
```

- It applies only to real `xdg_popup` surfaces.
- niri's docs say explicitly that it won't affect menus emulated inside the page: "web
  apps … e.g. the right click menu in Google Docs or in Electron apps like Discord". The
  v26.04 notes go further: "web apps or Electron don't use Wayland pop-ups at all".
- *Nuance:* Chromium's own native menus (Electron `Menu.popup()`, `<select>` dropdowns) are
  created as `xdg_popup` by Ozone/Wayland, so `popups {}` should affect Vitrine's native
  context menu. It won't touch Outlook's or Teams' HTML menus. **medium** (Chromium
  `WaylandPopup` for menu/popup window types; not tested)
- Popup effects default to non-xray.

**Not in 26.04.** These are marked "Since: next release": `on-xdg-activate`, `block-out-from
… kind="hide"`, multiple `open-on-output` lines, `fullscreen-backdrop-color`, `pinch-sensitivity`,
and `focus-on-type-in-overview` (layer rule). Don't generate them for 26.04.

### 3. Global `blur {}` and layer rules

- **Global `blur {}` (since 26.04).** **high**:
  [niri-docs: Miscellaneous § blur](https://niri-wm.github.io/niri/Configuration%3A-Miscellaneous.html#blur)
  ```kdl
  // These are the default values:
  blur {
      // off
      passes 3
      offset 3
      noise 0.02
      saturation 1.5
  }
  ```
  - `off` disables **all** blur, whether requested by clients or by rules.
  - `passes` is the number of dual-kawase down/up-sample passes; GPU cost grows with it.
  - `offset` is a per-pass multiplier and is free. Raise it first. If artifacts appear,
    add a pass.
  - Source also accepts an `on` flag (`BlurPart { off, on, … }`), which undoes an `off` set
    by an earlier include. **high** (`niri-config/src/appearance.rs`)
- **Layer rules.** **high**:
  [niri-docs: Layer Rules](https://niri-wm.github.io/niri/Configuration%3A-Layer-Rules.html)
  - They have the same `background-effect {}` and `popups {}` blocks as window rules
    (since 26.04), and they support `opacity`, `geometry-corner-radius`, `shadow`,
    `block-out-from`, and `place-within-backdrop`.
  - Matchers: `namespace="regex"`, `at-startup=true`, and `layer="background"|"bottom"|"top"|"overlay"` (since 26.04).
  ```kdl
  layer-rule {
      match namespace="^launcher$"
      background-effect { blur true; }
  }
  ```
  Vitrine has no layer-shell surfaces, so this matters only for docs and examples.

### 4. niri IPC from Node (no `niri msg`)

Sources: [niri-docs: IPC](https://niri-wm.github.io/niri/IPC.html),
[niri_ipc crate docs](https://niri-wm.github.io/niri/niri_ipc/) (docs.rs mirror:
`https://docs.rs/niri-ipc/26.4.0`), and source `niri@v26.04:niri-ipc/src/lib.rs` and
`niri-ipc/src/socket.rs`. All **high**.

**Socket path.**
- The path is in the env var **`NIRI_SOCKET`** (`pub const SOCKET_PATH_ENV: &str = "NIRI_SOCKET"`).
- niri binds `$XDG_RUNTIME_DIR/niri.<WAYLAND_DISPLAY>.<pid>.sock` (`src/ipc/server.rs`
  L79-84) and sets `NIRI_SOCKET` for its children (`src/main.rs` L196-201).
- When built with systemd, niri also runs `systemctl --user import-environment WAYLAND_DISPLAY
  DISPLAY XDG_CURRENT_DESKTOP XDG_SESSION_TYPE NIRI_SOCKET` (`src/main.rs`
  `import_environment`). systemd- or D-Bus-launched processes get it too.

**Wire protocol.**
- The socket is a Unix stream socket carrying newline-delimited JSON.
- "Write your request encoded in JSON on a single line, followed by a newline character,
  or by flushing and shutting down the write end of the connection. Read the reply as
  JSON, also on a single line."
- Several requests can be pipelined on one connection, and the replies come back in order.
  The crate docs warn that "Requests are *always* processed separately". State can change
  between two requests sent together.
- After an `EventStream` request niri **stops reading** requests on that connection. Use a
  second socket for commands.
- The JSON is serde's default *externally tagged* enum encoding:
  - Unit variants are bare strings: `"Windows"`, `"Version"`, `"EventStream"`, `"FocusedWindow"`.
  - Struct variants are `{"Variant":{…}}`.
  - A reply is `Result<Response, String>`, encoded as `{"Ok": <Response>}` or `{"Err": "message"}`.

| Request (send) | Reply (receive) |
|---|---|
| `"Version"` | `{"Ok":{"Version":"26.04 (abc1234)"}}`. Format is `MAJOR.MINOR(:02)[.PATCH] (commit)`, or a packager override via `NIRI_BUILD_VERSION_STRING` (`src/utils/mod.rs`). Parse with `/^(\d+)\.(\d+)/`. |
| `"Windows"` | `{"Ok":{"Windows":[ Window, … ]}}` |
| `"FocusedWindow"` | `{"Ok":{"FocusedWindow": Window \| null}}` |
| `{"Action":{"FocusWindow":{"id":12}}}` | `{"Ok":"Handled"}` |
| `{"Action":{"CloseWindow":{"id":12}}}` | `{"Ok":"Handled"}` (`id` is `Option<u64>`; `null` means the focused window) |
| `"EventStream"` | `{"Ok":"Handled"}`, then one JSON `Event` per line, indefinitely |

The docs' own `socat` example:
```
$ socat STDIO "$NIRI_SOCKET"
"FocusedWindow"
{"Ok":{"FocusedWindow":{"id":12,"title":"t socat STDIO /run/u ~","app_id":"Alacritty","workspace_id":6,"is_focused":true}}}
```
That example is abbreviated: the real object has every field below.

**`Window` object (26.04).** From `niri-ipc/src/lib.rs` `pub struct Window`. No fields use
`skip_serializing_if`, so `Option` fields serialize as `null`.

| Field | Type | Notes |
|---|---|---|
| `id` | u64 | Stable while the window is open. Don't assume ordering. |
| `title` | string \| null | |
| `app_id` | string \| null | Not double-buffered in Wayland and may change at any time. |
| `pid` | i32 \| null | "Process ID that created the Wayland connection." For Electron this is the **main (browser) process** pid, because Ozone/Wayland keeps the `wl_display` connection in the browser process (**medium**). |
| `workspace_id` | u64 \| null | |
| `is_focused` | bool | At most one window. |
| `is_floating` | bool | |
| `is_urgent` | bool | |
| `layout` | `WindowLayout` | `pos_in_scrolling_layout: [col,tile] \| null`, `tile_size: [w,h]`, `window_size: [w,h]`, `tile_pos_in_workspace_view: [x,y] \| null`, `window_offset_in_tile: [x,y]` |
| `focus_timestamp` | `{secs, nanos}` \| null | Monotonic clock, debounced. |

**Events relevant to Vitrine.** Each line on the stream is one externally tagged object:
```json
{"WindowsChanged":{"windows":[ … full list … ]}}
{"WindowOpenedOrChanged":{"window":{ …Window… }}}
{"WindowClosed":{"id":12}}
{"WindowFocusChanged":{"id":12}}
{"WindowUrgencyChanged":{"id":12,"urgent":true}}
{"ConfigLoaded":{"failed":false}}
{"CastsChanged":{"casts":[…]}} / {"CastStartedOrChanged":{"cast":{…}}} / {"CastStopped":{"stream_id":3}}
```
- The stream sends full state first. For windows that means `WindowsChanged`, and you
  always get `ConfigLoaded` "indicating the last config load attempt".
- "Handle unknown fields or variants gracefully": niri adds new variants in minor releases.
- Other events exist: `WorkspacesChanged`, `WorkspaceActivated`, `WorkspaceActiveWindowChanged`,
  `WorkspaceUrgencyChanged`, `WindowFocusTimestampChanged`, `WindowLayoutsChanged`,
  `KeyboardLayoutsChanged`, `KeyboardLayoutSwitched`, `OverviewOpenedOrClosed`, and
  `ScreenshotCaptured`.
- **Cast events** (26.04) tell Vitrine when a screencast starts or stops, e.g. to show a
  "sharing" indicator.

There is also a newer helper, `niri msg --print-request …`, which prints the JSON for any CLI
command. It is "Since: next release", so not in 26.04. **high**

### 5. Bind syntax for spawning a command

**high**: [niri-docs: Key Bindings](https://niri-wm.github.io/niri/Configuration%3A-Key-Bindings.html)

```kdl
binds {
    Mod+Shift+M hotkey-overlay-title="Vitrine: Outlook" { spawn "vitrine" "focus" "outlook"; }
}
```

- `spawn` takes the program, then **each argument as its own string**. There is no shell,
  no `$VAR` expansion, and `~` is expanded **only at the start of the program path**. Use
  `spawn-sh "…"` (since 25.08) if you need a shell.
- `hotkey-overlay-title="…"` (since 25.02) supports Pango markup. `hotkey-overlay-title=null`
  hides a bind from the overlay.
- `allow-when-locked=true` is a property for spawn binds.
- Modifiers are `Ctrl`/`Control`, `Shift`, `Alt`, `Super`/`Win`, `Mod` (Super on TTY, Alt
  when nested), `ISO_Level3_Shift`/`Mod5`, and `ISO_Level5_Shift`.
- Two binds for the same key in **one** `binds {}` section are a parse error.
  [Introduction § breaking change policy](https://niri-wm.github.io/niri/Configuration%3A-Introduction.html)
- Across includes, the later definition wins (see §1).
- **niri passes an xdg-activation token to spawned processes.** It sets `XDG_ACTIVATION_TOKEN`
  and `DESKTOP_STARTUP_ID` in the child's environment. **high**:
  `niri@v26.04:src/utils/spawning.rs` L152-155. See §7 for why this matters.

### 6. Transparent windows: what draws a solid colour behind them

1. **The focus ring or border drawn "with background".** This is the big one for Vitrine. **high**
   - "By default, focus ring and border are rendered as a solid background rectangle behind
     windows. That is, they will show up through semitransparent windows. This is because
     windows using client-side decorations can have an arbitrary shape."
     [FAQ](https://niri-wm.github.io/niri/FAQ.html#why-are-transparent-windows-tinted-why-is-the-borderfocus-ring-showing-up-through-semitransparent-windows)
   - niri decides with `draw_border_with_background.unwrap_or_else(|| !self.window.has_ssd())`
     (`niri@v26.04:src/layout/tile.rs` L464-466).
   - `has_ssd()` is true only when xdg-decoration negotiated **ServerSide** (`src/window/mapped.rs` L928-946).
2. **Electron frameless windows ask for client-side decorations.** That means `has_ssd()` is
   false, so niri paints the border or focus ring as a slab **behind** a transparent
   Vitrine window. **high**
   - Chromium's `WaylandToplevelWindow::OnDecorationModeChanged()` sends
     `DecorationMode::kServerSide` only when `use_native_frame_` is true, and `kClientSide`
     otherwise (`cr:ui/ozone/platform/wayland/host/wayland_toplevel_window.cc`).
   - Electron `frame:false` windows don't use the native frame.
   - Fix: set `draw-border-with-background false` in Vitrine's rule. `prefer-no-csd` does
     **not** help, because the client explicitly asks for CSD and niri honours it. "If an
     application will specifically ask for CSD, the request will be honored."
3. **The opaque region.** **high**
   - niri trusts `wl_surface.set_opaque_region` and fills "opaque" pixels with black. That
     is the known GTK 3 rounded-corner bug in
     [Application Issues § Waybar](https://niri-wm.github.io/niri/Application-Issues.html#waybar-and-other-gtk-3-components).
   - Chromium sets an opaque region only when `IsOpaqueWindow()`. Transparent windows send
     none (`wayland_toplevel_window.cc` `UpdateWindowMask()`), so `transparent: true` is safe here.
4. **Fullscreen backdrop.** niri draws a **black** `SolidColorBuffer` behind fullscreen tiles
   (`niri@v26.04:src/layout/tile.rs` L59-60 and L197). A transparent Vitrine window that goes
   fullscreen (e.g. a Teams meeting) sits on black. This becomes configurable only in the
   next release (`layout { fullscreen-backdrop-color … }`). **high**
5. **Shadows.** The niri shadow is drawn *around* the window by default. With
   `shadow { draw-behind-window true; }` it is also drawn behind and would darken a translucent
   window ([Layout § shadow](https://niri-wm.github.io/niri/Configuration%3A-Layout.html)).
   Shadows are off by default. **high**
6. **`prefer-no-csd`.** "Applications that negotiate server-side decorations through the
   xdg-decoration protocol will have focus ring and border drawn around them *without* a
   solid colored background." It also sets the Tiled state. It needs app restarts. It does
   not fix Electron frameless windows (see 2). **high**

### 7. xdg-activation and focus

How niri 26.04 handles activation. **high**: `niri@v26.04:src/handlers/mod.rs` `token_created` and `request_activation`.

- **Tokens with no serial** are "urgency-only". Activating with one only marks the window
  urgent (`is-urgent` and IPC `is_urgent`).
- **Tokens with a serial** are valid only if the serial is no older than the seat's current
  keyboard-enter or pointer-enter serial. Otherwise the token is rejected and the activation
  is ignored.
- **Tokens niri creates itself**, for `spawn` binds and `spawn-at-startup`, are not
  client-created, so no serial check applies. They focus the window if used within
  **10 s** (`XDG_ACTIVATION_TOKEN_TIMEOUT`).
- The debug flag `debug { honor-xdg-activation-with-invalid-serial; }` (since 25.05) makes
  niri accept the stale-serial tokens that "Discord and Telegram" create on tray or
  notification clicks. It is a user opt-in, not something Vitrine should require.
  [Debug options](https://niri-wm.github.io/niri/Configuration%3A-Debug-Options.html)
- `on-xdg-activate "focus"|"set-urgent"|"ignore"` is **next release only**, not 26.04.

What Electron 45 does when you call `win.focus()` / `win.show()` on Wayland. **high**:
`cr:ui/ozone/platform/wayland/host/wayland_toplevel_window.cc` `Activate()`, `xdg_activation.cc`

1. If a pending launch token exists (`base::nix::TakeXdgActivationToken()`, which comes from
   `XDG_ACTIVATION_TOKEN` or a forwarded token), Electron activates with it.
2. Otherwise it requests a fresh token with its latest serial (press, key, or pointer
   *enter*) and activates with that.

On niri this means:

- **From `second-instance`: works.**
  - Electron's single-instance path forwards the second process's `XDG_ACTIVATION_TOKEN`
    to the primary (`ScopedXdgActivationTokenInjector`), and the primary extracts it before
    emitting `second-instance` (`ExtractXdgActivationTokenFromCmdLine`).
    **high**: `el@v45.5.0:shell/browser/api/electron_api_app.cc` L450-456, L1136-1143
  - So the chain niri bind → `spawn` (niri token) → second Electron instance →
    `second-instance` → `win.focus()` focuses the window, as long as it happens within 10 s
    and the token reaches the Electron process's environment.
- **From a tray click or a notification click: usually ignored.**
  - The pointer and keyboard are on Waybar or the notification daemon, so Electron's
    newest serial is stale and niri rejects the token.
  - If the client has no serial at all, the window only goes urgent.
  - Electron PR [#50568](https://github.com/electron/electron/pull/50568) (merged 2026-04-03,
    in 42+, so in 45) forwards the libnotify ≥ 0.7.10 activation token from a notification
    click. A *following* `show()`/`focus()` can use the daemon's token, which niri should
    accept because the daemon has a valid serial. **medium** (end-to-end with mako on niri not verified)
  - The Electron Wayland tech talk says `win.focus()` produces a notification on GNOME or
    a flashing icon on KDE, "but both follow the xdg-activation-v1 spec".
    [electronjs.org/blog/tech-talk-wayland](https://electronjs.org/blog/tech-talk-wayland) **high**
- **niri IPC `{"Action":{"FocusWindow":{"id":N}}}` always works.** It is a compositor
  action, not subject to activation policy. **Use it as the primary focus path**, and keep
  `win.show(); win.focus()` as the non-niri fallback. **high**
- `win.flashFrame(true)` has no Wayland implementation in Chromium. There is no
  `FlashFrame` in `ui/ozone/platform/wayland/host/`, so on niri it is a no-op. **medium**

### 8. Screencasting on niri

- **Primary path: portal plus PipeWire through `xdg-desktop-portal-gnome`.** Both monitors
  and individual windows can be cast. It needs D-Bus, PipeWire, xdg-desktop-portal-gnome,
  and "running niri as a session" (`niri-session` or a display manager).
  - The portal routing ships in `niri-portals.conf`.
  - Don't set `GDK_BACKEND` globally: "this will break the screencast portal".
  - It is "supported by OBS, Firefox, Chromium, Electron, Telegram, and other apps".
  - **high**: [Screencasting](https://niri-wm.github.io/niri/Screencasting.html),
    [Important Software § Portals](https://niri-wm.github.io/niri/Important-Software.html)
- `ext-image-copy-capture` and `wlr-screencopy` are also supported, for wf-recorder-style tools.
- **Dynamic cast target** (since 25.05): pick "niri Dynamic Cast Target" in the portal
  dialog, then switch it with `set-dynamic-cast-window`, `set-dynamic-cast-monitor`, or
  `clear-dynamic-cast-target`. This helps in Teams: share once, then retarget with a key
  without going back through Teams' UI. **high**
- 26.04 adds cursor-as-metadata in screencasts, so window casts show the cursor only over
  that window. It also adds cast IPC (`"Casts"` request, `Cast*` events) and
  `niri msg action stop-cast --session-id <ID>`. **high** (v26.04 notes)
- `block-out-from "screencast"` and the `is-window-cast-target=true` matcher are both available. **high**
- The portal's identity checks for Electron are covered in §9 (needs a `.desktop` file).

---

## Part 2: Electron 45 on Linux/Wayland

### 9. How Electron 45 picks the Wayland `app_id`

**Mechanism.** All **high**, read in source at `v45.5.0`.

1. **At startup, before your main script runs**, Electron's native code reads the app's
   `package.json` and **unconditionally sets the env var `CHROME_DESKTOP`**. The value is
   `desktopName` if present; otherwise a slug of `productName`/`name` plus `.desktop`
   (e.g. `"My App"` → `my-app.desktop`).
   - Source: `el@v45.5.0:shell/browser/app_package.cc` L75-82 (`Apply()`) and `DefaultDesktopName()`.
   - Tests: `spec/desktop-name.spec.ts`.
   - **Consequence: a `CHROME_DESKTOP` exported by the parent process is overwritten.**
2. `app.setDesktopName(name)` (documented, **Linux only, "must be called before the `ready`
   event"**) just does `setenv("CHROME_DESKTOP", name)` (`shell/browser/api/electron_api_app.cc`
   L1024-1031). Node's `process.env.CHROME_DESKTOP = …` is equivalent but undocumented.
3. When a `BrowserWindow` is created, `platform_util::GetXdgAppId()` reads `CHROME_DESKTOP`
   and strips a trailing `.desktop` (`shell/common/platform_util_linux.cc` L489-503).
   `NativeWindowViews` then sets that string as **both** the Wayland `app_id` and X11
   `WM_CLASS` (`shell/browser/native_window_views.cc` L320-334). The value is read **at
   window creation**, so set it before the first window.
4. The same value becomes the **portal app ID** and the **systemd scope name**. Electron
   patches Chromium's `version_info::nix::GetAppName()` to return the `CHROME_DESKTOP` base
   name instead of `org.chromium.Chromium`
   (`el@v45.5.0:patches/chromium/fix_set_correct_app_id_on_linux.patch`, from 2026-03-01).
   Chromium then:
   - calls `org.freedesktop.host.portal.Registry.Register(app_id)` (`cr:components/dbus/xdg/portal.cc`);
   - creates the transient scope `app-<escaped id>-<pid>.scope`, escaping `-` as `\x2d`
     (`cr:components/dbus/xdg/systemd.cc`).
5. The docs: "This value is used as: the XDG application ID (`app_id`) on Wayland and
   `WM_CLASS` on X11 … the app ID that `xdg-desktop-portal` reports to portal backends".
   [app.md § setDesktopName](https://github.com/electron/electron/blob/v45.5.0/docs/api/app.md#appsetdesktopnamename-linux)
   teams-for-linux depends on this too. Their comment cites electron#51424 (41.6.1): app_id
   and WM_CLASS come from the XDG app ID (`T4L/app/startup/commandLine.js` L75-86).

**What does *not* set the app-id.** **high** for the first and last; **medium** for `--class`.
- `app.setName()` only changes the internal name and the default `userData`.
- Chrome's `--class` switch is not consulted by Electron's `NativeWindowViews`. It derives
  `wm_class` from the app-id or the name.
- `CHROME_DESKTOP` set by the *parent* process is overwritten at startup (point 1).

**The `.desktop` file must exist for portal identity.** **high**: `xdp@1.22.1:src/registry.c`, `src/xdp-app-info.c` L111-116, `src/global-shortcuts.c` L253-260
- `Registry.Register` marks the app `XDP_APP_INFO_FLAG_REQUIRE_GAPPINFO`. Registration fails
  ("App info not found for '<id>'") unless `<id>.desktop` resolves via
  `g_desktop_app_info_new()`, i.e. it is installed in `$XDG_DATA_DIRS/applications` or
  `~/.local/share/applications`.
- Chromium only logs a warning and carries on. xdg-desktop-portal then falls back to parsing
  the systemd scope name. That fallback also requires the `.desktop` file, and otherwise
  yields an empty app ID.
- **ScreenCast does not require a non-empty app ID.** `screen-cast.c` has no check.
  **GlobalShortcuts does**: "An app id is required".
- Electron's docs put it more broadly: "xdg-desktop-portal 1.21 and later refuses portal
  sessions for app IDs it cannot resolve". They also recommend a reverse-DNS ID, because
  GNOME 50 rejects global-shortcut binds otherwise.

**Strategy for distinct per-process app-ids `vitrine-<id>`.** One `package.json` serves all apps.
```ts
// src/main/main.ts, top level, before app 'ready' and before any BrowserWindow:
app.setDesktopName(`vitrine-${id}.desktop`);   // → Wayland app_id "vitrine-<id>", portal id, scope name
app.setName(spec.name);                        // display name only (notifications, default UA token)
```
- Optionally also put `"desktopName": "vitrine.desktop"` in `package.json`, so the
  non-`run` CLI paths get a sane id.
- `vitrine install` must write `~/.local/share/applications/vitrine-<id>.desktop` (with
  `StartupWMClass=vitrine-<id>`). Without it, portal registration and `setBadgeCount` don't
  work.

### 10. Native Wayland is the default since Electron 38

- **Breaking change in 38.0.** "Removed: `ELECTRON_OZONE_PLATFORM_HINT` environment variable.
  The default value of the `--ozone-platform` flag changed to `auto`. Electron now defaults to
  running as a native Wayland app when launched in a Wayland session (when
  `XDG_SESSION_TYPE=wayland`). Users can force XWayland by passing `--ozone-platform=x11`."
  **high**: `el@v45.5.0:docs/breaking-changes.md` § "Breaking API Changes (38.0)" (Chromium CL 6775426)
- The Electron blog says "Wayland is supported out of the box in Electron 38.2 and newer";
  Chromium switched in August 2025. **high**:
  [Tech Talk: How Electron went Wayland-native](https://electronjs.org/blog/tech-talk-wayland), 2026-03-17
- niri's own docs still hedge: "For Electron ≥ 39, you can use the command-line flag if the
  app does not default to Wayland: `--ozone-platform=wayland`". **high**:
  [Application Issues § Electron](https://niri-wm.github.io/niri/Application-Issues.html)
- **The caveat is that "auto" keys off `XDG_SESSION_TYPE`.**
  - niri started via `niri-session` or a display manager sets it, and niri imports it into
    systemd (§4).
  - niri started bare from a TTY may not set it. Electron would then come up under
    XWayland (xwayland-satellite), and the app-id, transparency and blur rules would silently
    not apply.
- **The flag must be on the real argv.**
  - teams-for-linux's ADR-034 found that `app.commandLine.appendSwitch`,
    `ELECTRON_OZONE_PLATFORM_HINT` and `GDK_BACKEND` act too late for the Ozone choice.
    **medium** (`T4L/docs-site/docs/development/adr/034-native-wayland-default.md`)
  - Vitrine's CLI should pass `--ozone-platform=wayland` explicitly when `WAYLAND_DISPLAY`
    is set, and use the same flag in the `.desktop` `Exec=` line.

### 11. `transparent: true` + `frame: false` on Wayland

- **Per-pixel alpha works.** With `transparent: true`, Chromium allocates an alpha-capable
  buffer and sends **no opaque region** (see §6.3). The page's own `html`/`body` background
  then shows through as real alpha wherever it is transparent or `rgba(…)`.
  - The site's CSS must not paint an opaque root background, which is what Vitrine's base
    CSS overrides.
  - `backgroundColor` accepts `#AARRGGBB` "if `transparent` is set to `true`", so
    `'#00000000'` is valid. The default is `#FFF`.
  - **high**: `el@v45.5.0:docs/api/structures/base-window-options.md`; Chromium `UpdateWindowMask()`
- **CSD shadows and resize margins on frameless windows (Electron ≥ 41).** **high**
  - Docs: "On Wayland (Linux), frameless windows have GTK drop shadows and extended resize
    boundaries by default. To create a fully frameless window with no decorations, set
    `hasShadow: false`."
    (`el@v45.5.0:docs/tutorial/custom-window-styles.md`; PR [#50193](https://github.com/electron/electron/pull/50193), 41.0.1)
  - The tech talk explains: Electron 41 "supports CSD on Wayland in all window
    configurations". The surface is "inflated" and "the outermost areas are filled in with
    drop shadows and resize hit targets".
  - **Use `hasShadow: false`**, or the window has an invisible margin, and niri's
    `geometry-corner-radius` and blur won't line up with the visible content.
    `clip-to-geometry true` also cuts client shadows, as a belt-and-braces measure.
- **Client-side rounded corners by default (Electron ≥ 43).** **high**
  - "Frameless windows default to rounded corners on Linux if the desktop environment
    supports client-side decorations. This can be configured using the existing
    `roundedCorners` option on `BrowserWindow`, which is now supported on Linux and defaults
    to `true`." (`el@v45.5.0:docs/breaking-changes.md` § 43.0)
  - The Electron radius would not match niri's `geometry-corner-radius` and blur shape. Set
    **`roundedCorners: false`** and let niri round via `clip-to-geometry`.
- **Regressions fixed in the 41 to 43 cycle, all in 45.** **high**
  - 1 px border on transparent frameless windows, and smearing while dragging: PR
    [#50541](https://github.com/electron/electron/pull/50541) (41.2.0, 42.0.0).
  - Stale CSD insets drawing a border when a framed window was created first: PR
    [#51538](https://github.com/electron/electron/pull/51538).
  - "Frameless window on Wayland has a white line on top": [#51457](https://github.com/electron/electron/issues/51457), closed 2026-06-29.
  - Frameless transparent windows not resizable in 43.0: [#52452](https://github.com/electron/electron/issues/52452), closed 2026-08-17.
- **Open issues relevant to Vitrine.** **high**
  - [#55099](https://github.com/electron/electron/issues/55099) (open, 41 to 43): "Transparent
    `WebContentsView` renders black instead of the window's backgroundColor on Wayland". So
    **load the app in the `BrowserWindow`'s own `webContents`, not in a `WebContentsView`.**
  - [#51569](https://github.com/electron/electron/pull/51569) (open): `setDecorationInsets` API
    and tiled state for Linux CSD.
  - [#54858](https://github.com/electron/electron/pull/54858) (open): window shape to Wayland input region.
- **Other documented limits.** **high**: custom-window-styles.md § Limitations; base-window.md
  - "The window will not be transparent when DevTools is opened."
  - `win.setOpacity()` "On Linux, does nothing". Use niri `opacity` or CSS.
  - Position APIs return 0,0 on Wayland.
  - "minimized" is not a Wayland state.
  - `setIgnoreMouseEvents` works on Wayland since #51144/#51769.
- **GPU.** teams-for-linux disables the GPU by default on native Wayland "to prevent blank
  windows" (`T4L/app/startup/commandLine.js` L174-222). Historic black-background reports with
  hardware acceleration exist, e.g. [#40515](https://github.com/electron/electron/issues/40515),
  but no current one matches niri. **medium**. Recommendation: keep the GPU on, and offer a
  `--disable-gpu` escape hatch in config and doctor.

### 12. Screen sharing on Linux/Wayland

**API shape (Electron 45).** **high**: `electron.d.ts` L14330; [session.md@v45.5.0](https://github.com/electron/electron/blob/v45.5.0/docs/api/session.md)
```ts
ses.setDisplayMediaRequestHandler(
  handler: ((request: { frame: WebFrameMain | null; securityOrigin: string; videoRequested: boolean;
                        audioRequested: boolean; userGesture: boolean },
             callback: (streams: { video?: { id: string; name: string } | WebFrameMain;
                                   audio?: 'loopback' | 'loopbackWithMute' | WebFrameMain;
                                   enableLocalEcho?: boolean } | null) => void) => void) | null,
  opts?: { useSystemPicker: boolean })
```
- `callback(null)` rejects the page's `getDisplayMedia()` with `AbortError`.
- Supplying no video when video was requested throws "Video was requested, but no video
  stream was provided".
- **Without a handler, `getDisplayMedia()` rejects with `NotSupportedError`.** Electron
  ships no Chrome picker, and the portal is never invoked. You must install a handler.
  **high** (`shell/browser/web_contents_permission_helper.cc`)

**45.0 breaking change: the `display-capture` permission.**
- Screen, window and tab capture (and `chromeMediaSource` getUserMedia) now reach
  `setPermissionRequestHandler` as **`display-capture`**. Before, they arrived as `media`
  with empty `mediaTypes`.
- A handler that grants only `media` silently breaks screen sharing.
- The display-media handler still runs *after* the permission is granted.
- **high**: `el@v45.5.0:docs/breaking-changes.md` § 45.0

**`desktopCapturer.getSources` under PipeWire.**
- **Calling it opens the xdg-desktop-portal picker** (on niri, xdg-desktop-portal-gnome's dialog).
- It **returns a single source**. Docs: "`desktopCapturer.getSources(options)` only returns
  a single source on Linux when using Pipewire. PipeWire supports a single capture for both
  screens and windows. If you request the window and screen type, the selected source will
  be returned as a window capture."
- Cancelling rejects with "Failed to get sources."
- **high**: [desktop-capturer.md@v45.5.0](https://github.com/electron/electron/blob/v45.5.0/docs/api/desktop-capturer.md);
  Electron PR [#54550](https://github.com/electron/electron/pull/54550): "On Wayland,
  `desktopCapturer.getSources()` shows the system's screen sharing picker on every call."
- **Call it exactly once per share** and pass that exact source to `callback`.
  - Every call is a new portal session with new IDs (teams-for-linux #2713).
  - WebRTC reuses the portal restore token stored for that source id, so the stream
    starts without a second prompt (Electron #40098). **medium**
- Use `types: ['screen', 'window']`. Window-only takes a code path where the portal may
  never auto-show. **low**, inferred from code
- Persistent restore tokens across launches (`persistMode`) are in Electron **46**
  (#54550), not 45. **high**
- 43 and 44 fixed premature portal timeouts and thumbnails on Wayland (#51674/#51783). **high**

**`WebRTCPipeWireCapturer`** has been on by default since Chromium M110 (2022-12) and the flag
itself was removed in M133 ([crrev 6072277](https://chromium-review.googlesource.com/c/chromium/src/+/6072277)).
- At Chromium 156, `desktop_capture.cc` calls `set_allow_pipewire(true)` unconditionally.
- **`--enable-features=WebRTCPipeWireCapturer` is a no-op in Electron 45.** **high**
  (teams-for-linux still appends it.)

**`useSystemPicker`** is "experimental, and currently available for MacOS 15+ only".
- Linux support is open PR [#52521](https://github.com/electron/electron/pull/52521)
  (request [#48223](https://github.com/electron/electron/issues/48223)). It does nothing on Linux in 45. **high**
- On Wayland it isn't needed: `getSources` already *is* the system picker.

**Audio.**
- Docs: loopback "is currently only supported on Windows". **high**
- A PulseAudio loopback (default-sink monitor) code path exists in Chromium 156 and may work
  through pipewire-pulse, but it would include the call's own audio, an echo risk. **medium**, untested
- Vesktop uses its own PipeWire module (venmic) for Linux audio. teams-for-linux strips
  audio entirely.
- **Recommendation: video only.**

**Wrapper recipes** (Vesktop pins 45.5.0; Element and Legcord do the same). **high**
- `getSources(['window','screen'])` once.
- `callback({ video: sources[0] })`, or `null` on cancel or rejection.
- No custom picker on Wayland.
- Vesktop also rejects requests whose top frame isn't the expected app origin.
- Sources: [Vesktop screenShare.ts](https://github.com/Vencord/Vesktop/blob/main/src/main/screenShare.ts),
  [Element electron-main.ts](https://github.com/element-hq/element-desktop/blob/develop/src/electron-main.ts)

```ts
// src/main/screenshare.ts
ses.setPermissionRequestHandler((wc, permission, cb, details) => {
  cb(['media', 'display-capture', 'notifications', /* …app.permissions */].includes(permission));
});
ses.setPermissionCheckHandler((_wc, permission) => ['media', 'display-capture', 'notifications'].includes(permission));
ses.setDisplayMediaRequestHandler(async (request, callback) => {
  if (!isAllowedOrigin(request.securityOrigin)) return callback(null);
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 },
    });                                             // opens the portal (xdg-desktop-portal-gnome on niri) ONCE
    callback(sources[0] ? { video: sources[0] } : null);  // never re-query; no audio on Linux
  } catch {
    callback(null);                                 // user cancelled → AbortError in the page
  }
});
```

### 13. Notifications and badge count

**HTML5 `new Notification()` from a remote page.** **high** unless noted:
[platform_notification_service.cc](https://github.com/electron/electron/blob/v45.5.0/shell/browser/notifications/platform_notification_service.cc),
[libnotify_notification.cc](https://github.com/electron/electron/blob/v45.5.0/shell/browser/notifications/linux/libnotify_notification.cc)
- **It works.** It goes through Electron's libnotify presenter to `org.freedesktop.Notifications`.
  - libnotify is `dlopen`ed (`libnotify.so.4/.5/.1/.so`). Without it you get "Unable to find
    libnotify; notifications disabled" and `Notification.isSupported()` is false.
  - The `desktop-entry` hint is set to the app ID (from `CHROME_DESKTOP`), and `sender-pid` is set.
  - `requireInteraction` maps to `timeoutType: 'never'`.
  - Web `actions` are **not** mapped.
- **Permissions.** With *no* permission handlers, everything is granted. If Vitrine installs
  `setPermissionRequestHandler` or `setPermissionCheckHandler`, it must grant
  `'notifications'` in **both**, or `Notification.permission` and display break.
- **Persistent (service-worker) notifications are not supported.**
  `DisplayPersistentNotification(...) override {}` is an empty stub; issue
  [#13041](https://github.com/electron/electron/issues/13041) is open.
  - `registration.showNotification()` silently does nothing.
  - Workaround: in the main world, wrap `ServiceWorkerRegistration.prototype.showNotification`
    to call `new Notification(title, opts)`.
  - Pushes that arrive with no page open never show.
  - It is unknown which path Teams, OWA and Google Messages use today, so the inspector
    should log it.
- **Click handling.**
  - Electron adds a `"default"` action only if the notification server advertises the
    `actions` capability, and only then do clicks arrive (page `onclick` or main-process `click`).
  - mako and swaync advertise actions and invoke the default action on left-click.
    dunst's default left-click is `close_current`, so clicks may not reach the app. **medium**
- **Electron never raises the window on a web-notification click.** It only dispatches the
  page's `onclick`.
  - A page calling `window.focus()` lands in `BrowserWindow::OnActivateContents`, which only
    hides an auto-hide menu bar.
  - **The preload must forward clicks to main**, and main must focus. **high / medium-high**
- **Wayland activation.** Since [#50568](https://github.com/electron/electron/pull/50568)
  (43, and 42.x), a notification click forwards libnotify's xdg-activation token (needs
  libnotify ≥ 0.7.10). A following `show()`/`focus()` can then activate (see §7). Whether
  mako or another daemon on niri supplies a token is unverified. **medium**
- **Main-process `Notification` on Linux.** **high** (`electron.d.ts` ~L23789)
  - Supported options: `title`, `body`, `silent`, `icon`, `urgency: 'normal'|'critical'|'low'`,
    `timeoutType: 'default'|'never'`, and `actions` (`type: 'button'`, since 45.0 and 44.x,
    [#54889](https://github.com/electron/electron/pull/54889)). "Buttons are shown only if the
    desktop's notification server advertises the `actions` capability."
  - Events: `click` (needs actions) and `action` work. `close` is not guaranteed.
  - Not on Linux: `subtitle`, `hasReply`, `sound`, `failed`/`reply` events.

**`app.setBadgeCount(count)`.** **high**: [app.md@v45.5.0](https://github.com/electron/electron/blob/v45.5.0/docs/api/app.md#appsetbadgecountcount-linux-macos),
`shell/browser/linux/launcher_entry.cc`, `shell/browser/browser_linux.cc`
- Docs: "On Linux, it shows on docks and taskbars that support the LauncherEntry D-Bus API"
  and "the badge is associated with the app's `.desktop` file, so `app.setDesktopName` (or
  the `desktopName` field in `package.json`) must match the name of the app's actual
  `.desktop` file."
- **Implementation.** It emits the D-Bus signal `com.canonical.Unity.LauncherEntry.Update` on
  `/com/canonical/unity/launcherentry`.
  - The app URI is `"application://" + CHROME_DESKTOP`, verbatim, so keep the `.desktop`
    suffix in `setDesktopName`.
  - The properties are `count` (x) and `count-visible` (b, i.e. `count != 0`).
  - Calling it without a count returns `false`. `win.setProgressBar` uses the same path.
- **No libunity.**
  - Electron 44 removed libunity and **`app.isUnityRunning()`** ([#51649](https://github.com/electron/electron/pull/51649)).
  - [#52739](https://github.com/electron/electron/pull/52739) restored the badge over pure
    D-Bus in 44 and 45.
  - teams-for-linux's comment that "setBadgeCount is a silent no-op" without libunity is stale for 45.
- **Who renders it.** KDE Plasma and Dash-to-Dock / Ubuntu Dock do. **Waybar does not**: there
  is no LauncherEntry support in the `wlr/taskbar` module or elsewhere. **medium-high**
  - On niri plus Waybar, the badge is invisible unless the user runs a custom D-Bus module,
    so **the tray icon is the unread indicator**.

### 14. Tray on Linux

- **StatusNotifierItem over D-Bus, with a GtkStatusIcon fallback.** **high**:
  [tray.md@v45.5.0](https://github.com/electron/electron/blob/v45.5.0/docs/api/tray.md),
  `shell/browser/ui/tray_icon_linux.cc`
  - Docs: "Tray icon uses StatusNotifierItem by default, when it is not available in user's
    desktop environment the `GtkStatusIcon` will be used instead." The old "app indicator"
    wording is gone.
  - Code: `TrayIconLinux` creates Chromium's `StatusIconLinuxDbus`, falls back to
    `StatusIconGtk` if there is no watcher or host, and to nothing after that.
  - Chromium exports its own menu at `/org/chromium/DbusMenu`, so the **app needs no libdbusmenu**.
  - The SNI Id is `<app.getName()>_status_icon_N` (fixed in 41, #48675). Each icon gets a
    private D-Bus connection.
- **Event and method caveats.** **high**
  - `click` fires on SNI `Activate`, which "for some environments … is left mouse click, but
    for some it might be double left mouse click". Middle-click (`SecondaryActivate`) also
    fires `click`.
  - `right-click`, `double-click` and `middle-click` events are not emitted on Linux.
  - No context menu is *required*. After mutating `MenuItem`s, call `setContextMenu` again.
  - `setToolTip` works.
  - `setTitle` (macOS), `displayBalloon` (Windows), `getBounds` and `popUpContextMenu` don't
    work on Linux.
  - Icons: the highest-resolution representation is sent as ARGB `IconPixmap` on non-GNOME
    desktops. Give it a crisp PNG of 64 px or more. **medium**
- **Waybar.** **high** unless noted
  - The `tray` module is built only with `dbusmenu-gtk3`, and it acts as its own
    StatusNotifierWatcher.
  - Left-click sends `Activate` (so `click` fires), middle-click sends `SecondaryActivate`,
    and right-click shows the dbusmenu.
  - Electron 43.3 to 43.4 icons went missing ("Invalid Status Notifier Item",
    Waybar [#5240](https://github.com/Alexays/Waybar/issues/5240)/[#5271](https://github.com/Alexays/Waybar/issues/5271)).
    This was fixed by Electron [#52951](https://github.com/electron/electron/pull/52951) (44)
    and Waybar [#5287](https://github.com/Alexays/Waybar/pull/5287) (0.16.0).
  - An empty-menu-on-first-click regression is open (Waybar #5293). **medium**
  - Waybar's `icons` and `ignore-list` options can match the `<name>_status_icon_1` Id.
    `app.setName(spec.name)` therefore sets what users match on.
- **Focus from a tray click.** On niri, `win.focus()` from the tray `click` handler is
  ignored (§7), so call niri IPC `FocusWindow`.

#### Context for §10 to §14: Linux and Wayland items in the Electron 38 to 45 release notes

From the sub-agent's scan of release notes and PRs. **high** for items that also appear
in `breaking-changes.md` at v45.5.0.

| Version | Change |
|---|---|
| 38 | Native Wayland by default (`--ozone-platform` = auto); `ELECTRON_OZONE_PLATFORM_HINT` removed; `XDG_CURRENT_DESKTOP` no longer forced to Unity. |
| 39/40 | Fixed Wayland selection via `XDG_SESSION_TYPE` (#48310). |
| 41 | Frameless windows on Wayland get CSD (GTK shadows and resize margins); `hasShadow:false` opts out (#49885/#49295). Tray Id fix (#48675). |
| 41.2 / 42 | Transparent frameless 1 px border and drag smearing fixed (#50541). |
| 42.x / 43 | Notification click forwards the xdg-activation token (#50568). |
| **43** | **Breaking: "Frameless windows default to rounded corners on Linux if the desktop environment supports client-side decorations." `roundedCorners` now works on Linux and defaults to `true`.** Better default XDG App ID / WM_CLASS (#51424). WCO follows the native title-bar layout. |
| 43/44 | `desktopCapturer` premature portal timeout and thumbnails fixed (#51674). |
| 44 | libunity and `isUnityRunning` removed; badge and progress restored over D-Bus (#52739). Tray icons on GDBusProxy hosts and XFCE fixed (#52951). Transparent frameless resizable again (#52740). |
| **45** | **Breaking: screen capture permission is `display-capture`.** Notification action buttons on Linux (#54889). Tray in Flatpak/Snap (#53654). Grey border without a compositor fixed (#54392). `setIgnoreMouseEvents` on Wayland. |
| 46 (not 45) | Portal restore tokens for `getSources` (#54550). |

The sub-agent reported "44: `win.setOpacity` now works on Linux". The v45.5.0 `base-window.md`
still says "On Linux, does nothing", so treat it as a no-op. **low** for the release-note claim.

### 15. `requestSingleInstanceLock` + custom `userData`

All **high**: `el@v45.5.0:docs/api/app.md`

- **The lock is per `userData` directory.** "The single instance lock is scoped to the
  application's user data directory (`app.getPath('userData')`). Processes that share the same
  user data directory … will share the single instance lock. To run multiple independent
  instances … set a different user data directory for each instance using
  `app.setPath('userData', newPath)` **before** calling `app.requestSingleInstanceLock()`."
- **`app.setPath`** "If the path specifies a directory that does not exist, an `Error` is
  thrown", so call `fs.mkdirSync(dir, { recursive: true })` first.
  - `sessionData` (cookies, cache, localStorage) "By default … points to `userData`" and must
    be overridden "before the `ready` event" if you want it elsewhere.
  - Vitrine can also leave it in `userData` and use a `persist:` partition.
- **Signature.** `app.requestSingleInstanceLock(additionalData?: Record<any, any>): boolean`
  (electron.d.ts L1741).
  - It returns `false` in the second instance, which should then quit.
  - On Linux, argv plus `additionalData` travel in one message capped at **32 MB**.
    Above that it still returns `false`, but the primary never gets the event.
- **`second-instance` event.** `(event, argv: string[], workingDirectory: string, additionalData: unknown)`.
  - "guaranteed to be emitted after the `ready` event".
  - `argv` order may change and Chromium may append switches (e.g. `--original-process-start-time`).
    "If you need to maintain the exact same arguments, it's advised to use `additionalData`
    instead."
  - If a different user launches the second instance, `argv` is empty.
- **Activation.** See §7: the second instance's `XDG_ACTIVATION_TOKEN` is forwarded, so
  `win.focus()` in this handler is the one Electron focus path that niri accepts.

### 16. User agent and client hints

- **`app.userAgentFallback`** is "the user agent that will be used when no user agent is set
  at the webContents or session level … Set … as early as possible". **high**:
  [app.md](https://www.electronjs.org/docs/latest/api/app#appuseragentfallback)
- **`session.setUserAgent(ua, acceptLanguages)`** sets the context default and the
  network-context UA. It "doesn't affect existing WebContents". New WebContents inherit it.
  **high** (`shell/browser/api/electron_api_session.cc` L1025-1031)
- **Service workers and shared workers ignore both session and WebContents overrides.**
  - They use `ContentBrowserClient::GetUserAgent()`, i.e. `userAgentFallback`, or Electron's
    default UA, which contains `Electron/45.5.0`.
  - Sources: `cr:content/browser/service_worker/service_worker_version.cc`, `shared_worker_host.cc`,
    and `el:shell/browser/electron_browser_client.cc`.
  - Teams and Outlook lean heavily on service workers, so **set `app.userAgentFallback`
    too**. **high** (code trace by sub-agent)
- **`Sec-CH-UA` / `navigator.userAgentData.brands` contain only GREASE + `"Chromium"`. There
  is no `"Electron"` brand.** **high**
  - Chromium adds a product brand only for non-Chromium branding. Electron PR #34481 (2022)
    says "the `brands` field does not contain `Electron`, only `Chromium`".
  - Observed on 45 in [electron#55246](https://github.com/electron/electron/issues/55246).
  - There is **no** Electron API to override the metadata in 45: PR #53519 is open and
    unmerged. When you call `webContents.setUserAgent`, Electron re-attaches its native
    metadata (`electron_api_web_contents.cc` L3768-3775).
  - Workarounds:
    1. CDP `Emulation.setUserAgentOverride` with `userAgentMetadata` via `webContents.debugger`.
       This covers headers and JS. Attach before the first navigation. Workers need auto-attach.
    2. Rewrite `sec-ch-ua*` in `onBeforeSendHeaders`. This covers headers only.
    3. Patch `navigator.userAgentData` in the main world. This covers JS only.

    **medium**
- **Teams and Outlook support.** **high**
  - Teams for web supports "Edge, Chrome, Firefox (latest three versions) on Windows, macOS and
    Linux" ([Microsoft Learn](https://learn.microsoft.com/en-us/microsoftteams/new-teams-web)),
    so `Edg/` is not needed on Linux.
  - Community wrappers send plain Chrome. teams-for-linux uses
    `Chrome/${process.versions.chrome}`, which is the full unreduced version
    (`T4L/app/config/options.js` L1488-1499). Ferdium's recipes strip only
    `Electron/…` and app tokens.
  - There is **no public evidence** that Teams or OWA inspect `Sec-CH-UA` or
    `userAgentData`. **low**
  - Edge-only Conditional Access is not passed by UA alone. It needs Intune/PRT
    (T4L #1564). **medium**
- **Recommended UA** (Chromium UA reduction freezes minor versions; Linux is always `X11; Linux x86_64`):
  ```
  Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36
  ```
  Build the major from `process.versions.chrome.split('.')[0]`. If you ever add `Edg/156.0.0.0`,
  also override the brands via CDP, otherwise `Sec-CH-UA` contradicts the UA.
  **high**: [chromium.org/updates/ua-reduction](https://www.chromium.org/updates/ua-reduction/)
- Google sign-in rejects Electron-looking UAs ("This browser or app may not be secure",
  T4L #2646). This is relevant if Google Messages ever routes through account sign-in
  instead of QR pairing. **medium**

### 17. teams-for-linux: how it handles the same problems

Pinned to commit `907566b` (v2.33.0, Electron 45.4.1). Sub-agent research with file-level
citations. **high** unless noted.

| Concern | What T4L does | Where |
|---|---|---|
| UA | Plain Chrome UA with the full version, applied per WebContents (`webContents.setUserAgent` and `loadURL({userAgent})`). **Not** `userAgentFallback` or `session.setUserAgent`, so their service workers still send the Electron UA (**medium**). Opt-in `emulateWindowsChromium` patches `navigator.platform` and `userAgentData.platform`. | `app/config/options.js` L213-219, L1488-1499; `app/mainAppWindow/index.js` L646, L960, L980, L1333; `app/browser/tools/emulatePlatform.js` |
| Screen share | `setDisplayMediaRequestHandler` on **each** session with their own picker (`streamSelector`). The callback is `callback({ video: { id: source.id, name } })`. Comment: never re-query `getSources()`, because on Wayland "every getSources() call opens a fresh portal session with new source IDs" (#2713). | `app/mainAppWindow/index.js` L95-147 |
| Wayland flags | Only when `XDG_SESSION_TYPE=wayland`: `enable-features=WebRTCPipeWireCapturer`, GPU disabled by default, `use-fake-ui-for-media-stream`. Always `disable-features=HardwareMediaKeyHandling,UsePortalAccentColor`. ADR-034 (2026-11-07) stopped forcing `--ozone-platform`; snap keeps x11. | `app/startup/commandLine.js` L34-38, L95-101, L174-222; `docs-site/docs/development/adr/034-native-wayland-default.md` |
| Share audio | Strips audio from getDisplayMedia constraints ("prevent echo"). | `app/screenSharing/injectedScreenSharing.js` L182-207 |
| `useSystemPicker` | Rejected: doesn't work on Linux (electron#48223). | `docs-site/docs/development/adr/008-usesystempicker-electron-38.md` |
| Notifications | Preload replaces `globalThis.Notification` (with `contextIsolation: false`). It has three modes: `web` (real Chromium notification; the default), `electron` (main-process `Notification` with `show()`/`focus()` on click, then relays `onclick` to Teams), and `custom` (toast BrowserWindow). Sound plays via `paplay`/`pw-play`. | `app/browser/preload.js` L382-450; `app/notifications/service.js` L100-162; `app/audio/player.js` |
| Custom CSS | `insertCSS` on `did-finish-load` for the main frame, and an injected `<style>` via `webFrameMain` on `did-frame-finish-load` for sub-frames ("Teams V2 uses iframes … where content.insertCSS() doesn't work"). | `app/customCSS/index.js` L37-65; `app/mainAppWindow/index.js` L1036, L1084-1098 |
| Auth | No separate auth window. Login is an in-page redirect in `persist:teams-4-linux`. `setWindowOpenHandler(onNewWindow)` loads meeting links in-app, denies `about:blank`, and sends the rest to the external browser (Ctrl+click can allow a modal child). Intune PRT goes via D-Bus `com.microsoft.identity.broker1` → `X-Ms-Refreshtokencredential` header. `auth-server-whitelist=*`. | `app/mainAppWindow/index.js` L1305-1359, L1444, L1527-1600; `app/intune/index.js` L220-273 |
| App id | `app.setDesktopName("teams-for-linux.desktop")` (or the Flatpak/Snap ID) right after `app.setPath("userData", …)`. | `app/index.js` L52-67 |
| Tray | Plain `Tray`, with the badge drawn on a canvas in the renderer. No Waybar or niri notes. | `app/menus/tray.js` L17-20 |
| Badge | Title regex `/^\((\d+)\)/` via a MutationObserver on `<head>`. Calls `app.setBadgeCount` **and** emits its own `com.canonical.Unity.LauncherEntry.Update`. Their comment says Electron's path needs libunity. **That is stale for 45**: Electron 45 emits the D-Bus signal itself (§13). | `app/browser/tools/mutationTitle.js` L52-110; `app/index.js` L911-935 |

Notable T4L findings:
- **The `use-fake-ui-for-media-stream` switch suppresses their own picker on Wayland**, so
  the user only sees the portal dialog (#2871). Removing it showed both pickers (#2217).
- PR #2872 (closed unmerged) proposed calling `getSources()` exactly once on Wayland and
  passing the portal's source straight to the callback.

### 18. Custom protocol for local assets (`vitrine://lab/index.html`)

**high**: `el@v45.5.0:docs/api/protocol.md`, `docs/api/structures/custom-scheme.md`

- **`protocol.registerSchemesAsPrivileged(customSchemes)`** "can only be used before the `ready`
  event of the `app` module gets emitted and can be called only once". Call it once with all
  schemes.
- **Privileges for a page-like scheme.** The `CustomScheme.privileges` booleans are:
  `standard`, `secure`, `bypassCSP`, `allowServiceWorkers`, `supportFetchAPI`, `corsEnabled`,
  `stream`, `codeCache` (needs `standard`), and `allowExtensions`. All default to false.
  - `standard: true` is needed for relative URL resolution (`<img src="test.png">`), for
    origin semantics, and because "web storage apis (localStorage, sessionStorage, webSQL,
    indexedDB, cookies) are disabled for non standard schemes".
  - `secure: true` makes the origin a secure context, like https.
  - `supportFetchAPI: true` lets page JS `fetch()` the scheme.
  - Add `corsEnabled` if other origins fetch from it, and `stream` for media.
- **`protocol.handle(scheme, handler)`** runs after `ready`. The handler is
  `(request: GlobalRequest) => Response | Promise<Response>`.
  - `request.initiatorOrigin` is set for web-initiated requests. Prefer it over `referrer`
    for access checks.
  - **The handler is per session.** A window with `webPreferences.partition` needs
    `session.fromPartition(p).protocol.handle(…)`: "your custom protocol will not work if you
    just use `electron.protocol.XXX`".

```ts
// before ready (top of main.ts):
protocol.registerSchemesAsPrivileged([
  { scheme: 'vitrine', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);
// after ready, on every session that loads vitrine:// pages:
ses.protocol.handle('vitrine', (req) => {
  const { host, pathname } = new URL(req.url);            // vitrine://lab/index.html → host "lab"
  const root = path.join(assetsDir, host);
  const file = path.normalize(path.join(root, decodeURIComponent(pathname)));
  if (!file.startsWith(root + path.sep)) return new Response('forbidden', { status: 403 });
  return net.fetch(pathToFileURL(file).toString());
});
```

---

## Contradictions with `docs/ARCHITECTURE.md` and the types

1. **`NiriSettings.xray` comment.** It reads "niri's xray mode (blur the wallpaper only,
   cheap). false = blur what's actually behind the window". That is correct, but **xray is
   on by default whenever blur is on**. Leaving `xray` unset in KDL means xray. The generator
   should emit `xray false` only when `xray === false`, and should warn that non-xray is
   "experimental" (it vanishes during open/close animations and tiled drags). Consider
   defaulting `xray: true`.
2. **Neither the "niri owns the frame" premise nor `NiriAppRules` covers
   `draw-border-with-background false`.** Without it, niri paints the focus ring or border
   **behind** Vitrine's transparent windows, because Electron frameless windows request CSD
   (§6). The generated base rule must always include it.
3. **`main.ts` "App identity (setName, userData, app-id)".** In Electron 45 the app-id comes
   only from `app.setDesktopName()` / `CHROME_DESKTOP`, not from `setName` (§9).
   - Portal identity for screen sharing, and `setBadgeCount`, additionally require an
     **installed `vitrine-<id>.desktop`**.
   - So `vitrine install` is a soft prerequisite for Teams screen sharing to have a proper
     identity. ScreenCast still works anonymously.
   - `doctor` should check for the file.
4. **`AppSpec.keepAlive` and the tray as "the way back".** Electron's `win.show()`/`focus()`
   from a tray click is ignored by niri (stale serial, §7). The tray click handler should
   focus via **niri IPC `FocusWindow`**, not `win.focus()`.
5. **`preload.ts` "Notification click → focus".** The renderer cannot raise the window on
   niri. Route the click to the main process, which focuses via IPC; the libnotify activation
   token is a bonus.
6. **`window.ts` "frame:false, transparent" is not enough on Electron 45.**
   - Add `hasShadow: false` (Electron 41 CSD shadows and resize margins) and
     `roundedCorners: false` (Electron 43 client-side rounding on Linux). Otherwise the
     visible content won't line up with niri's corner radius and blur.
   - Don't use `WebContentsView` for the app content (#55099: black on Wayland). Load into
     the `BrowserWindow`'s webContents.
7. **`useragent.ts` "Clean Electron/app tokens out of the UA string".** That is the right
   idea, but it must be applied as `app.userAgentFallback` as well as per session, or service
   workers keep `Electron/45.5.0` (§16).
8. **`NiriAppRules.blur` per-app override.** It works, but only through the window rule.
   Electron can't request blur itself (no `ext-background-effect` client). Blur needs a
   correct `geometry-corner-radius` that matches the page's visible corners.
9. **`AppSpec.permissions` already lists `"display-capture"`, and that is correct for 45.**
   - `session.ts` must grant it alongside `"media"`, or screen sharing breaks (45.0 breaking change).
   - `screenshare.ts` must install `setDisplayMediaRequestHandler`. Without one,
     `getDisplayMedia` gives `NotSupportedError`.
10. **`theming.ts` "Inject CSS" probably needs per-frame injection.**
    - `webContents.insertCSS()` targets the main frame only, and `WebFrameMain` has no
      `insertCSS` (checked in `electron.d.ts`).
    - teams-for-linux found "Teams V2 uses iframes for the main view where content.insertCSS()
      doesn't work". They inject a `<style>` into sub-frames on `did-frame-finish-load`.
    - For Vitrine, consider `webPreferences.nodeIntegrationInSubFrames: true`, so the
      sandboxed preload runs in every frame and calls `webFrame.insertCSS(css)` /
      `removeInsertedCSS(key)` for live re-theming. **medium**
11. **`tray.ts` "Tray icon + unread badge".** `app.setBadgeCount` reaches only LauncherEntry
    docks (KDE, Dash-to-Dock), **not Waybar**. On niri, draw the count into the tray icon itself.
12. **Notifications from service workers (`registration.showNotification`) are dropped by
    Electron** (#13041). The preload should shim them into `new Notification` in the main
    world, if any target site uses that path.

---

## Implications for Vitrine (actionable)

### A. App identity, lock, and flags (`src/main/main.ts`, `src/cli`)

```ts
// src/main/main.ts, executed at top level for `run <id>` BEFORE app 'ready'.
import { app, protocol } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const appId = `vitrine-${spec.id}`;
app.setDesktopName(`${appId}.desktop`);            // Wayland app_id, WM_CLASS, portal app id, systemd scope
app.setName(spec.name);                             // display name only
const userData = path.join(paths.state, 'apps', spec.id);  // or XDG data dir; one per app
fs.mkdirSync(userData, { recursive: true });        // setPath throws if missing
app.setPath('userData', userData);                  // single-instance lock is per userData

const chromeMajor = process.versions.chrome.split('.')[0];
app.userAgentFallback =
  `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`;

protocol.registerSchemesAsPrivileged([
  { scheme: 'vitrine', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

if (!app.requestSingleInstanceLock({ cmd: 'focus', url: argUrl ?? null })) {
  app.quit();                                        // primary gets 'second-instance' (+ our XDG_ACTIVATION_TOKEN)
} else {
  app.on('second-instance', (_e, _argv, _cwd, data) => {
    void focusSelf();                                // IPC first; win.focus() is valid here too (forwarded token)
    // handle (data as {url?: string}).url
  });
}
```

```ts
// CLI: spawning Electron for `vitrine run <id>`
const args = [mainJs, 'run', id];
if (process.env.WAYLAND_DISPLAY) args.unshift('--ozone-platform=wayland'); // must be real argv
spawn(electronPath, args, { env: process.env, detached: true, stdio: 'ignore' }).unref();
// env passthrough keeps niri's XDG_ACTIVATION_TOKEN so the new window may take focus.
```

`.desktop` file written by `vitrine install`:
```ini
[Desktop Entry]
Type=Application
Name=Outlook
Exec=vitrine run outlook
Icon=vitrine-outlook
StartupWMClass=vitrine-outlook
Categories=Network;Email;
```
The file name must be exactly `vitrine-outlook.desktop` and must live in
`~/.local/share/applications/`.

### B. Window options (`src/main/window.ts`)

```ts
const win = new BrowserWindow({
  frame: false,
  transparent: true,
  backgroundColor: '#00000000',   // #AARRGGBB, allowed because transparent:true
  hasShadow: false,               // no GTK CSD shadow / inflated resize margins on Wayland (Electron ≥ 41)
  roundedCorners: false,          // Electron ≥ 43 rounds frameless windows client-side on Linux; niri rounds instead
  show: false,                    // show on 'ready-to-show' to avoid a white/black flash
  webPreferences: {
    partition: `persist:vitrine-${spec.id}`,
    preload, contextIsolation: true, sandbox: true,
  },
});
// Load into win.webContents, NOT a WebContentsView (electron#55099: transparent view renders black on Wayland).
```
- Expect the window to turn opaque while DevTools are open (documented).
- Resizing: tiled windows are resized by niri. Floating windows can use Mod+right-drag.

### C. niri focus helper (`src/core/niri.ts`, pure Node)

```ts
import net from 'node:net';
import readline from 'node:readline';

export type NiriReply<T> = { Ok: T } | { Err: string };
export interface NiriWindow {
  id: number; title: string | null; app_id: string | null; pid: number | null;
  workspace_id: number | null; is_focused: boolean; is_floating: boolean; is_urgent: boolean;
  layout?: unknown; focus_timestamp?: { secs: number; nanos: number } | null;
}

export function niriRequest<T>(request: unknown, socketPath = process.env.NIRI_SOCKET, timeoutMs = 2000): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!socketPath) return reject(new Error('NIRI_SOCKET is not set (not running under niri?)'));
    const sock = net.createConnection(socketPath);
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('niri IPC timeout')); }, timeoutMs);
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.end(JSON.stringify(request) + '\n'));   // write, then half-close
    sock.on('data', (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      clearTimeout(timer); sock.destroy();
      const reply = JSON.parse(buf.slice(0, nl)) as NiriReply<T>;
      'Ok' in reply ? resolve(reply.Ok) : reject(new Error(reply.Err));
    });
    sock.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

export async function niriVersion(): Promise<[number, number] | null> {
  const r = await niriRequest<{ Version: string }>('Version');
  const m = /^(\d+)\.(\d+)/.exec(r.Version);
  return m ? [Number(m[1]), Number(m[2])] : null;          // "26.04 (abc1234)" → [26, 4]
}

export async function niriWindows(): Promise<NiriWindow[]> {
  return (await niriRequest<{ Windows: NiriWindow[] }>('Windows')).Windows;
}

export async function niriFocusWindow(id: number): Promise<void> {
  await niriRequest<'Handled'>({ Action: { FocusWindow: { id } } });
}

/** Event stream: first line is {"Ok":"Handled"}, then one Event per line. */
export function niriEvents(onEvent: (e: Record<string, any>) => void, socketPath = process.env.NIRI_SOCKET!) {
  const sock = net.createConnection(socketPath, () => sock.end('"EventStream"\n'));
  const rl = readline.createInterface({ input: sock });
  let first = true;
  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    if (first) { first = false; if ('Err' in msg) sock.destroy(); return; }
    onEvent(msg);  // e.g. {"WindowOpenedOrChanged":{"window":{…}}}, {"WindowClosed":{"id":12}}; ignore unknown keys
  });
  return () => sock.destroy();
}
```

Main-process `focusSelf()`:
```ts
async function focusSelf() {
  try {
    const all = await niriWindows();
    const mine = all.find(w => w.pid === process.pid && w.app_id === appId)
              ?? all.find(w => w.app_id === appId);
    if (mine) { if (!win.isVisible()) win.show(); await niriFocusWindow(mine.id); return; }
  } catch { /* not niri, or IPC failed */ }
  win.show(); win.focus();                                  // fallback (works on other compositors / with a valid token)
}
```
- Call `focusSelf()` from the tray click, from notification clicks (forwarded from the
  preload via IPC), and from `second-instance`.
- In `vitrine focus <id>` (plain Node), if a window with `app_id === "vitrine-<id>"` exists,
  focus it via IPC and exit **without** starting Electron. Otherwise spawn `run <id>`.
- A hidden window (`keepAlive`) is unmapped and absent from `Windows`. The CLI must then go
  through the single-instance path, i.e. spawn Electron, which hits `second-instance`, which
  calls `show()` plus a token-backed `focus()`.

### D. Generated KDL (`vitrine niri --write`)

Gate on the running niri version (`niriVersion()`), with `niri validate -c <file>` as a
second check:
- `include` needs ≥ 25.11.
- `optional=true`, `background-effect`, and `popups` need ≥ 26.04.
- Never emit "next release" properties.

A parse error at niri **startup** drops the user to niri's default config.

User adds this once, near the **end** of `~/.config/niri/config.kdl`, so Vitrine's rules
come after their generic ones:
```kdl
include optional=true "~/.config/vitrine/niri.kdl"
```

Generated `~/.config/vitrine/niri.kdl`:
```kdl
// Generated by `vitrine niri --write`. Edits will be overwritten.
// Requires niri >= 26.04.

// Every Vitrine window: compositor-owned frame over a transparent Electron window.
window-rule {
    match app-id=r#"^vitrine-"#

    geometry-corner-radius 12        // NiriSettings.cornerRadius; must match the visible page corners
    clip-to-geometry true
    // Electron frameless windows negotiate client-side decorations, so niri would
    // otherwise draw the focus ring/border as a solid rectangle BEHIND the window.
    draw-border-with-background false

    background-effect {
        blur true                    // NiriSettings.blur
        // xray is implied whenever blur is on. Emit `xray false` only if the user
        // asked for real (experimental, costlier) blur of the windows below:
        // xray false
    }
}

window-rule {
    match app-id=r#"^vitrine-outlook$"#
    default-column-width { proportion 0.5; }
    open-on-workspace "mail"         // only works if the user declared `workspace "mail"`
}

window-rule {
    match app-id=r#"^vitrine-teams$"#
    default-column-width { proportion 0.66667; }
}

// Per-app blur opt-out (NiriAppRules.blur = false):
window-rule {
    match app-id=r#"^vitrine-google-messages$"#
    background-effect { blur false; }
}

binds {
    Mod+Shift+M hotkey-overlay-title="Vitrine: Outlook" { spawn "vitrine" "focus" "outlook"; }
    Mod+Shift+T hotkey-overlay-title="Vitrine: Teams" { spawn "vitrine" "focus" "teams"; }
}
```
- Escape the id for regex: ids are `[a-z0-9-]`, so they are already regex-safe. Keep the
  `^…$` anchors.
- **Bind conflicts.** Because the include sits late, Vitrine's binds **override** the user's
  same-key binds. Either warn in `vitrine niri` (grep the user's config for the key), or
  emit binds into a second file (`niri-binds.kdl`) that the user includes **before** their
  own `binds {}`, so their binds win.
- Optional extras worth offering:
  - `block-out-from "screencast"` for messaging apps (Google Messages).
  - A screencast indicator rule:
    `window-rule { match app-id=r#"^vitrine-"# is-window-cast-target=true; border { on; active-color "#f38ba8"; } }`.

### E. Screen sharing, notifications, tray, badge

- **Screen share.**
  - Use the `screenshare.ts` snippet in §12: grant `display-capture`, call `getSources`
    exactly once with `['screen','window']`, return `{ video: sources[0] }`, and send no audio.
  - Don't add `--enable-features=WebRTCPipeWireCapturer` (a no-op since M133).
  - Don't build a custom picker on Wayland: the portal *is* the picker.
  - niri's "Dynamic Cast Target" plus `set-dynamic-cast-window` lets users retarget a Teams
    share without Teams' UI.
- **Notifications.** In the preload (main world, via `contextBridge.executeInMainWorld`):
  1. Wrap `window.Notification` so every instance gets a `click` listener that does
     `ipcRenderer.send('vitrine:notification-click')`. The listener can't call into Node
     directly, so expose a tiny bridge.
  2. Optionally shim `ServiceWorkerRegistration.prototype.showNotification`.

  Main then calls `focusSelf()`.
- **Tray.** `tray.on('click', focusSelf)`. Draw the unread count into the icon (a
  `nativeImage` of 64 px or more). Set a context menu with "Show", "Reload" and "Quit".
- **Badge.** Call `app.setBadgeCount(n)` anyway (cheap; it lights up KDE and Dash-to-Dock), but
  don't rely on it on niri and Waybar.

### F. `vitrine doctor` checks worth adding

| Check | How |
|---|---|
| Running under niri ≥ 26.04 | `NIRI_SOCKET` set plus the `"Version"` request |
| Native Wayland session | `WAYLAND_DISPLAY` set. Warn if `XDG_SESSION_TYPE !== 'wayland'`, because Electron "auto" would pick X11. |
| `.desktop` installed per app | `~/.local/share/applications/vitrine-<id>.desktop` exists (portal identity, badge) |
| Include present | grep `config.kdl` for the rules path; `niri validate` passes |
| Portal stack | `xdg-desktop-portal` and `xdg-desktop-portal-gnome` on the session bus; `pipewire` running |
| Blur not globally off | Can't be read via IPC in 26.04. Note it in the docs instead. |
