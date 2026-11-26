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
and get no Vitrine preload at all. Because they have no address bar, a popup's title starts
with the host of the page it shows (`login.microsoftonline.com — Sign in`), so a sign-in
window that was redirected somewhere else says so. Vitrine never turns off the Chromium
sandbox.

## The preload and the bridge

A sandboxed preload can use only a few Electron modules, and Vitrine's imports nothing else.
It does three things:

1. **Theme CSS.** It asks the main process for the stylesheet and inserts it as user-origin
   CSS. Main answers only frames that belong to Vitrine's own windows. CSS can restyle a page
   but can't run code.
2. **Notifications** (top-level frame only, and only on the app's own pages). It exposes
   `window.__vitrine` with three methods, `notify`, `closeNotification` and `focus`, and
   installs a small script in the page's world that routes `new Notification()` and
   `registration.showNotification()` through them. The bridge exists only when the top-level
   document is on one of the app's `domains` (or is a `vitrine:` page): the preload asks main
   for the domain list and matches its own location. A sign-in page, a page a sign-in flow
   was redirected to, `about:blank` or any other origin gets neither the bridge nor the shim.
   On the main-process side:
   - messages are accepted only from the top-level frame of the app's main window, and only
     while that frame's origin is one of the app's (checked on every message, whatever the
     preload did);
   - payloads are validated, cleaned and size-limited before anything is shown: control
     characters, escape sequences and bidi overrides are removed, the title is one line of at
     most 200 characters, the body at most 1,000;
   - at most 10 notifications per 10 seconds per app; past that, the newest is held back and
     shown once there is room, as one notification ending in "(+N more)";
   - icons are checked before they are decoded: a `data:` icon may be at most 1 MB of base64
     (512 KB of image), a fetched one is read with a hard 512 KB cap however the server
     describes it, and the image header must declare at most 1024 × 1024 pixels in a known
     format (PNG, JPEG, GIF, WebP, BMP, ICO). Icons are fetched only from public `https`
     hosts or the app's own domains, never from `localhost`, private or link-local addresses;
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
(`decideLink` in `src/core/links.ts`, plus `src/main/navpolicy.ts`, both unit-tested). In
short:

- **Stays in the app:** the app's `domains`, and sign-in hosts (`auth-domains`, plus a fixed
  list of identity providers that serve nothing but sign-in pages). Platforms where anyone
  can open a tenant (Okta, OneLogin, Auth0, Entra B2C and External ID) match only in their
  tenant shape (`acme.okta.com`, `acme.us.auth0.com`), not as `*.okta.com`.
- **Sign-in leniency, bounded.** So that a federated sign-in (Microsoft → your company's ADFS
  → back) works without listing every host, https navigations stay in the window while it is
  in a sign-in flow. Because an identity provider will also redirect to whatever address an
  OAuth client registered, including an attacker's, the flow ends when the window lands on
  the app's domains, or after 6 pages on hosts that are neither the app's nor a known sign-in
  host; bouncing through the identity provider again doesn't reset that count. It also lapses
  10 minutes after it began unless you click or type in the window (input the page can't
  fake), so a sign-in page left open still works when you come back to it, but one nobody
  touches doesn't keep the leniency. Pages reached this way are not the app: no bridge, no
  notifications, no permissions.
- **`blob:`, `about:blank`:** only a `blob:` URL created by one of the app's origins stays in
  the app. An `about:blank` or `blob:` popup takes its opener's origin, so it is closed at
  once unless the frame that opened it is on one of the app's domains: a third-party iframe
  inside the app can't promote itself to a top-level window.
- **Goes to your browser:** every other `http(s)` URL.
- **Goes to your default handler:** a fixed allow-list of schemes (`mailto:`, `tel:`,
  `msteams:`, `zoommtg:` and similar).
- **Blocked:** `data:` (Chromium refuses top-level `data:` documents anyway), `javascript:`,
  `file:`, `filesystem:`, `chrome:`, `devtools:`, `view-source:`, `ws:`/`wss:` and other
  browser-internal schemes, and anything that doesn't parse.

URLs from outside the app (`vitrine run --url`, `vitrine ctl … navigate`) are loaded only if
the policy would keep them in the window. Full rules: [apps.md](apps.md#link-routing).

### Opening links outside Vitrine

There is one path to `xdg-open`, used by main-frame links and redirects, popups,
`window.open()`, iframes (Chromium's external-protocol request, which Vitrine always answers
"no" and then handles itself) and Vitrine's own pages:

1. `isSafeExternal`: an `http(s)` URL with a host, or one of the allow-listed schemes. Listing
   `openExternal` in `permissions` does not widen this; nothing does.
2. Anything other than `http(s)` starts another application, so it needs a click, key press
   or tap in that window within the last 10 seconds (seen by the main process before the page
   gets it, so a page can't fake one), and each gesture allows one launch. From an iframe,
   the frame must also be on one of the app's domains.
3. At most 6 external opens per 10 seconds, and at most 2 a minute that no click led to, so a
   redirect loop can't flood your browser.

Menu items and shortcuts in Vitrine itself (Open in browser, Open link in browser) are your
own clicks and skip step 2.

## Permissions

- Each app has an explicit allow-list (`permissions`), applied to both permission requests and
  permission checks. Everything else is denied without a prompt and logged once.
- **A listed permission goes only to the app's own pages.** The session's handlers decide for
  every window and frame in the app's session, so each decision looks at who is asking:

  | Who asks | Gets |
  | --- | --- |
  | An `https` page on the app's `domains` (or `http://localhost` for a local app), in the main window, including same-app iframes | what `permissions` lists |
  | An iframe from another site inside such a page | only `fullscreen` and `clipboard-sanitized-write`, and only if the app's page delegated them (`allow=`) |
  | A pop-out window on the app's domains | only `fullscreen` and `clipboard-sanitized-write` |
  | A service worker of the app's origin | what `permissions` lists |
  | Sign-in pages, pages a sign-in flow was redirected to, popups on other sites, `about:blank` or `data:` documents whose origin can't be established, the About window | nothing |

  The requesting origin comes from the request itself (`securityOrigin` for camera and
  microphone, the frame's URL otherwise, and for `about:blank`/`about:srcdoc` frames the
  origin those frames actually have). An attacker page that a sign-in redirect left in a
  window gets no camera, microphone, clipboard, screen or full screen.
- Defaults are `notifications` and `clipboard-sanitized-write`. Camera, microphone and screen
  sharing are granted only to the presets that make calls, or when you add them.
- **Screen sharing** additionally requires `display-capture`, and the same origin rule: the
  request must come from the app's own origin in a frame of the main window. The picker is
  always the desktop portal's own dialog, so you choose what is shared; Vitrine never picks a
  source itself. Only one request at a time is passed to the portal, and only video is shared.
- **Downloads** are saved to your downloads folder without a dialog, never opened or run
  automatically, and:
  - the file name is sanitised: path separators and leading dots are replaced; control
    characters, bidi overrides and other invisible format characters are removed (so
    `invoice<U+202E>fdp.desktop` can't pose as a PDF);
  - the name is reserved with an exclusive create before the download starts, so nothing is
    ever overwritten, not even by a download in another Vitrine app at the same moment;
  - at most 4 downloads run at once and 20 start per minute; more are cancelled with a
    notification;
  - a download that no click or key press led to is announced with a notification when it
    starts, and every download says when it is done.

## The control socket

`vitrine ctl` and `vitrine inspect` talk to a running app over a Unix socket at
`$XDG_RUNTIME_DIR/vitrine/control-<id>.sock`. Requests are single JSON lines checked against
a fixed command list. `navigate` obeys the link policy, and `screenshot` writes only to an
absolute path you give it, or to `~/.local/state/vitrine/screenshots/`.

- **The directory must be private.** It is created with mode 700. An existing one is used
  only if it is a real directory (not a symlink), owned by you, with no group or other
  access; otherwise the app runs without a control socket and logs why. This matters for the
  fallback used when `XDG_RUNTIME_DIR` is unset (SSH sessions, cron, `sudo -u`):
  `/tmp/vitrine-<uid>` is a predictable name in a shared directory, and another local user
  could create it first to intercept or block the socket. Once verified, the sticky bit on
  `/tmp` keeps anyone else from replacing it.
- **The socket** is created under umask 077 and then set to mode 600, so it is never
  reachable by other users, not even for a moment.
- **Same user, same trust.** Any process running as you can connect and, for example, capture
  the window (your mail and chats) or pull a surface census. That is within the boundary
  Vitrine defends: such a process can already read the app's profile on disk.

## Data on disk

- **Logs** (`~/.local/state/vitrine/logs/`): the app's own `<id>.log` records URLs as scheme
  and host only (`https://outlook.office.com/…`): paths carry mailbox, message, conversation
  and meeting ids, so the log is not a browsing history. Page titles are recorded only by
  length, and page-derived text in a log line has its newlines and control characters
  neutralised, so a page can't forge entries. `<id>.stdio.log` holds what Electron and
  Chromium print themselves, which Vitrine doesn't filter; read it before sharing.
- **Surface census reports** (`~/.local/state/vitrine/inspect/`) and **screenshots**
  (`~/.local/state/vitrine/screenshots/`) are written with mode 600. Reports contain selectors,
  colours and frame URLs without query strings; screenshots contain whatever the page showed.
  Review both before sharing. A screenshot's temporary file is created exclusively, so a
  symlink planted next to the target can't redirect the write.

## Text from the web

Names, titles and descriptions from a site's manifest or page, notification text, census
reports and control-socket replies are all untrusted. They are cleaned where they enter and
again where they leave:

- **`vitrine add`** strips control characters (C0, C1, DEL), Unicode line and paragraph
  separators, terminal escape sequences and bidi overrides from everything it takes from the
  site, and caps lengths (name 64 characters, short name 32, description 300).
- **The terminal.** Everything the CLI prints that a site, config file or socket peer
  controls goes through one helper (`safeText`), which removes escape sequences (CSI, OSC,
  DCS…, in 7-bit and 8-bit form) and shows other control characters as `�`. A manifest
  can't conceal the `vitrine add` preview or its prompt, and a page can't write your
  clipboard through OSC 52.
- **The niri config.** KDL ends a `//` comment at CR, LF, form feed, NEL (U+0085) and
  U+2028/U+2029. Every app name written into the generated file, as a comment or in a bind's
  overlay title, has all of those and every other control character removed, and is clipped.
  Strings use KDL escapes. Bind keys are validated against niri's modifiers (`Mod`, `Super`,
  `Ctrl`, `Alt`, `Shift`, `ISO_Level3_Shift`, `ISO_Level5_Shift`) and a list of key names; a
  typo such as `Mod+Shft+O` is reported and left out, because one bad bind makes niri reject
  the whole config.
- **The surface census** runs in the page, which can return anything; its result is
  type-checked, clipped and cleaned before it is written or printed.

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
- **No silent permissions.** Nothing outside an app's `permissions` list is granted, and
  nothing at all to pages that aren't the app's own.
- **No edits to your niri config.** `vitrine niri --write` writes only its own file and prints
  the include line for you to add.
- **No bundled third-party logos.** App icons are fetched from the sites themselves.

## Known limits

- **Sign-in pages render in the window.** An identity provider can redirect to an attacker's
  page, which then shows inside Vitrine (in a popup whose title names its host, or for at most
  6 pages in the main window). It gets no bridge, notifications or permissions, but it can
  still try phishing. Pages from self-service tenants (`<tenant>.okta.com`, Auth0, B2C) are
  treated as sign-in hosts for the same reason federated sign-in needs them.
- **Theme CSS reaches every frame,** including third-party iframes, and the palette's
  `--vitrine-*` custom properties are readable there. They are derived from your wallpaper,
  so they are a weak cross-site fingerprint.
- **Icon fetches** refuse local and private addresses by name and literal IP, but a public
  host name that resolves to a private address is not caught. The fetch is a blind GET: the
  page never sees the response.

## What these rules cost

Some things a browser tab would allow don't work, on purpose:

- **Calls start in the main window.** A pop-out window on the app's own domain gets only full
  screen and clipboard writes, so a call or screen share started from it is denied. Teams,
  Meet, Discord and Slack run their calls in the main window.
- **Third-party iframes get no camera or microphone**, even when the app delegates them (a
  third-party Teams app, for example). Embedded video can still go full screen, and copy
  buttons still work.
- **App links need a fresh click.** A page that launches `msteams:` or `zoommtg:` more than 10
  seconds after the click that started it (after a slow request, say) is refused, and the log
  says so. Click the link again.
- **Long federated sign-ins** that pass through more than 6 unknown hosts, or take more than
  10 minutes, are cut off. List the hosts in `auth-domains` to lift the limit for them.
- **A runtime directory with group or other permissions** is refused rather than repaired:
  the app runs without a control socket (so `vitrine ctl`, `focus` over the socket and the
  Waybar module can't reach it) and logs the `chmod 700` to run.
- **Downloads are silent** (no dialog), within the limits above.

Passkey and WebAuthn prompts don't go through the permission handler, so they work on
sign-in pages.
