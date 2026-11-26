# Security model

Vitrine shows remote pages that hold your mail, chats and calendars. The pages are treated as
untrusted, exactly as a browser treats them: they get no more power inside Vitrine than in a
browser tab, and Vitrine's own additions are kept small and checked on both sides. This page
describes what is in place. To report a problem, see [SECURITY.md](../SECURITY.md).

## Processes and profiles

- **One process per app.** Each app is its own Electron process with its own single-instance
  lock. A crash or compromise of one renderer stays inside that app.
- **One profile per app.** Cookies, storage and cache live in a persistent session for that
  app only, under `~/.local/share/vitrine/apps/<id>/` (created with mode 700). Outlook can't
  read Teams' cookies, and a second account of the same service is fully separate.
  `vitrine uninstall <id> --purge` deletes a profile.

## The renderer

Every page window is created with:

| Setting | Value | Why |
| --- | --- | --- |
| `sandbox` | `true` | Chromium's renderer sandbox, as in Chrome |
| `contextIsolation` | `true` | The preload runs in its own JavaScript world; the page can't reach its objects |
| `nodeIntegration` | `false` | No Node.js in pages |
| `nodeIntegrationInSubFrames` | `true` | Only so the *sandboxed* preload also runs in iframes, to insert the theme CSS there. It gives frames no Node access. |
| `webviewTag` | `false` | No `<webview>`; attaching one is also refused for every web contents |
| `safeDialogs` | `true` | A page can't loop `alert()` dialogs |
| `navigateOnDragDrop` | `false` | Dropping a file or link doesn't navigate the window |

Popups the policy allows (sign-in windows, pop-outs) are sandboxed and context-isolated too,
and get no Vitrine preload at all. Vitrine never turns off the Chromium sandbox.

## The preload and the bridge

A sandboxed preload can use only a few Electron modules, and Vitrine's imports nothing else.
It does three things:

1. **Theme CSS.** It asks the main process for the stylesheet and inserts it as user-origin
   CSS. Main answers only frames that belong to Vitrine's own windows. CSS can restyle a page
   but can't run code.
2. **Notifications** (top-level frame only). It exposes `window.__vitrine` with three
   methods, `notify`, `closeNotification` and `focus`, and installs a small script in the
   page's world that routes `new Notification()` and `registration.showNotification()`
   through them. On the main-process side:
   - messages are accepted only from the top-level frame of the app's main window;
   - payloads are validated and size-limited (title 256 characters, body 2,000, icon data
     2 MB) before anything is shown;
   - notifications are shown only if the app has the `notifications` permission and
     do-not-disturb is off;
   - a page's `focus` request is honoured only within 10 seconds of a notification click or
     tray activation, so a page can't pull itself to the front whenever it likes.
3. **Vitrine's own pages.** Only on `vitrine:` pages (the offline page) does the bridge also get
   `openExternal(url)`. Main checks again that the sender is the top-level frame of a Vitrine
   window showing a `vitrine:` page, then applies the external-link rules below. Remote pages
   never get the method, and a forged message from one is dropped and logged.

There is no general IPC channel, no file access and no shell access from any page.

## The `vitrine://` protocol

Vitrine's bundled pages (the Theme Lab, the offline and About pages, brand images) are served
from a custom `vitrine://` scheme, handled separately in each app's session:

- Only `GET` and `HEAD`, and only three hosts, each mapped to one directory:
  `vitrine://lab/` → `assets/lab/`, `vitrine://app/` → `assets/pages/`,
  `vitrine://brand/` → `assets/brand/`.
- **Traversal protection.** The path is URL-decoded once; paths with NUL bytes, backslashes,
  `.` or `..` segments, or hidden (dot) files are refused, and the resolved file must still be
  inside the host's directory. A refusal is a 403 and is logged.
- **No access for remote pages.** A request initiated by any origin other than `vitrine:`
  itself (a remote page fetching, framing or linking a `vitrine://` URL) gets a 403. Only
  Vitrine's own pages and loads started by the main process are served.
- Responses carry `X-Content-Type-Options: nosniff`.
- Navigating to `vitrine:` is allowed only in the Theme Lab app. In every other app, only
  Vitrine's own offline and About pages may link to each other.

## The link policy

Every navigation, redirect and `window.open()` in the main frame is decided by one function
(`decideLink` in `src/core/links.ts`, unit-tested). In short:

- **Stays in the app:** the app's `domains`, and sign-in hosts (`auth-domains`, plus a fixed
  list of identity providers that serve nothing but sign-in pages). During a sign-in flow,
  https redirects stay in the window until they return to the app's domains.
- **Goes to your browser:** every other `http(s)` URL.
- **Goes to your default handler:** a fixed allow-list of schemes (`mailto:`, `tel:`,
  `msteams:`, `zoommtg:` and similar).
- **Blocked:** `javascript:`, `file:`, `filesystem:`, `chrome:`, `devtools:`, `view-source:`,
  `ws:`/`wss:` and other browser-internal schemes, and anything that doesn't parse.

Before anything is handed to `xdg-open`, it must pass a second check (`isSafeExternal`): an
`http(s)` URL with a host, or one of the allow-listed schemes. External opens are
rate-limited to 6 per 10 seconds, so a redirect loop can't flood your browser.
URLs from outside the app (`vitrine run --url`, `vitrine ctl … navigate`) are loaded only if
the policy would keep them in the window. Full rules: [apps.md](apps.md#link-routing).

## Permissions

- Each app has an explicit allow-list (`permissions`), applied to both permission requests and
  permission checks. Everything else is denied without a prompt and logged once.
- Defaults are `notifications` and `clipboard-sanitized-write`. Camera, microphone and screen
  sharing are granted only to the presets that make calls, or when you add them.
- **Screen sharing** additionally requires `display-capture`. The picker is always the
  desktop portal's own dialog, so you choose what is shared; Vitrine never picks a source
  itself. Only one request at a time is passed to the portal, and only video is shared.
- **Downloads** are saved to your downloads folder under a sanitised, unique file name (path
  separators and leading dots are replaced, control characters removed). They are never
  opened or run automatically.

## The control socket

`vitrine ctl` and `vitrine inspect` talk to a running app over a Unix socket at
`$XDG_RUNTIME_DIR/vitrine/control-<id>.sock`. The directory is created with mode 700 and the
socket with mode 600, so only your user can connect. Requests are single JSON lines checked
against a fixed command list. `navigate` obeys the link policy, and `screenshot` writes only
to an absolute path you give it, or to `~/.local/state/vitrine/screenshots/`. Anything that can
connect to the socket is already running as you.

## Data on disk

- **Logs** (`~/.local/state/vitrine/logs/`): the app's own `<id>.log` records URLs without
  query strings or fragments, and page titles only by length. `<id>.stdio.log` holds what
  Electron and Chromium print themselves, which Vitrine doesn't filter; read it before sharing.
- **Surface census reports** (`~/.local/state/vitrine/inspect/`) and **screenshots**
  (`~/.local/state/vitrine/screenshots/`) are written with mode 600. Reports contain selectors,
  colours and frame URLs without query strings; screenshots contain whatever the page showed.
  Review both before sharing.

## What Vitrine never does

- **No telemetry**, analytics, crash reporting or update checks. Vitrine's own network traffic
  is the site's manifest and icons, fetched only when you run `vitrine add` or
  `vitrine install`.
- **No script injection** into pages beyond the notification shim. The surface census runs a
  read-only script, and only when you ask for it (Ctrl+Alt+K or `vitrine inspect`).
- **No access to your passwords.** Sign-ins live in each app's Chromium profile, as in a
  browser. Vitrine never reads or exports them.
- **No sandbox opt-outs.** Vitrine never disables the Chromium sandbox or context isolation,
  and never enables Node in pages.
- **No silent permissions.** Nothing outside an app's `permissions` list is granted.
- **No edits to your niri config.** `vitrine niri --write` writes only its own file and prints
  the include line for you to add.
- **No bundled third-party logos.** App icons are fetched from the sites themselves.
