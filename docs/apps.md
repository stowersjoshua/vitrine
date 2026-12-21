# Apps

Every Vitrine app is an `[apps.<id>]` entry: a built-in preset, a preset you changed, or one
you added. The id (lower-case letters, digits and dashes, up to 41 characters) names
everything else: the Wayland app-id `vitrine-<id>`, the launcher `vitrine-<id>.desktop`, the
profile directory and the niri rule.

```sh
vitrine list            # every configured app, installed and running state
vitrine list --json     # e.g. | jq '.[] | select(.running != "no") | .id'
```

## Presets

| Id | App | Start URL | Adapter | Tray, hides on close | Column width |
| --- | --- | --- | --- | --- | --- |
| `google-messages` | Google Messages | `https://messages.google.com/web/conversations` | material | yes | 0.33 |
| `outlook` | Outlook | `https://outlook.office.com/mail/` | fluent | yes | 0.66 |
| `outlook-calendar` | Outlook Calendar | `https://outlook.office.com/calendar/` | fluent | | 0.66 |
| `teams` | Microsoft Teams | `https://teams.microsoft.com/v2/` | fluent | yes | 0.66 |
| `gmail` | Gmail | `https://mail.google.com/mail/u/0/#inbox` | material | yes | 0.66 |
| `google-calendar` | Google Calendar | `https://calendar.google.com/calendar/r` | material | | 0.66 |
| `google-chat` | Google Chat | `https://chat.google.com/` | material | yes | 0.5 |
| `google-meet` | Google Meet | `https://meet.google.com/` | material | | 0.66 |
| `whatsapp` | WhatsApp | `https://web.whatsapp.com/` | generic | yes | 0.33 |
| `discord` | Discord | `https://discord.com/app` | generic | yes | 0.66 |
| `slack` | Slack | `https://app.slack.com/client` | generic | yes | 0.66 |
| `microsoft-todo` | Microsoft To Do | `https://to-do.office.com/tasks/` | fluent | | 0.5 |
| `notion` | Notion | `https://www.notion.so/` | generic | | 0.66 |
| `linear` | Linear | `https://linear.app/` | generic | | 0.66 |
| `lab` | Vitrine Theme Lab | `vitrine://lab/index.html` | fluent, material | | 0.5 |

Permissions beyond the default notifications and clipboard writes:

- **Calls** (camera, microphone, screen sharing, speaker selection, clipboard reads,
  fullscreen): `teams`, `google-meet`, `discord`, `slack`.
- **Camera and microphone, fullscreen**: `google-messages` (voice messages, videos),
  `whatsapp`.
- **Camera and microphone**: `google-chat`.
- **Fullscreen**: `notion`.
- The Theme Lab gets no permissions at all.

The exact values (domains, sign-in hosts, categories, theme colours) are in
[`src/presets/index.ts`](../src/presets/index.ts).

### Changing a preset

A table named after a preset changes only the keys you set:

```toml
[apps.outlook]
url = "https://outlook.office365.com/mail/"
opacity = 0.85
keep-alive = false

[apps.outlook.niri]
column-width = 0.5
workspace = "mail"
bind = "Mod+Shift+O"
```

### Hiding a preset

```toml
[apps.discord]
enabled = false
```

### A second account

`preset = "<id>"` starts a new app from a preset. It gets its own id, profile, launcher,
app-id and niri rule, so the two accounts stay signed in separately:

```toml
[apps.outlook-personal]
preset = "outlook"
name = "Outlook (personal)"
url = "https://outlook.live.com/mail/"
```

Then `vitrine install outlook-personal` and `vitrine niri --write`.

## `vitrine add`: an app from a web app manifest

```sh
vitrine add https://app.fastmail.com
```

`add` fetches the page, finds its web app manifest and drafts an `[apps.<id>]` table:

- **name** and **id** from the manifest (`name`, or `short_name` when the name is long), else
  the page title, else the host;
- **url** from the manifest's `start_url`;
- **domains** from the start URL's host, the manifest `scope` and the page's final host
  (sign-in hosts are left out: they are allowed anyway);
- **icon** from the manifest icons or the page's icon links;
- **theme-color** and **description**;
- the **adapter**, guessed from the page and its stylesheets: Fluent 2 tokens
  (`fui-FluentProvider`, `--colorNeutral…`) mean `fluent`; Material tokens (`--md-sys-…`,
  `--gm3-sys-…`, `--mat-sys-…`) mean `material`; otherwise `generic`.

It shows the draft and the TOML, asks before appending it to `config.toml` (creating the file
from the starter config if needed), checks that the config accepts it, and prints the next
steps.

| Option | Meaning |
| --- | --- |
| `--id ID` | The app id (default: from the name) |
| `--name NAME` | The display name |
| `--adapter fluent\|material\|generic\|none` | Skip the guess |
| `-y`, `--yes` | Don't ask before writing |
| `-n`, `--dry-run` | Print the TOML and write nothing |

If the site redirects to a sign-in page, `add` keeps the URL you gave as the start URL and
warns you. Then:

```sh
vitrine install fastmail      # launcher and icon
vitrine niri --write          # window rule
vitrine run fastmail
```

## A custom app by hand

Any table that isn't named after a preset is a new app. Only `url` is required:

```toml
[apps.grafana]
name = "Grafana"
url = "https://grafana.example.com/"
domains = ["grafana.example.com"]
auth-domains = ["sso.example.com"]
adapter = "generic"
tray = true
keep-alive = true
theme-color = "#f46800"

[apps.grafana.niri]
column-width = 0.66
bind = "Mod+Shift+G"
```

### Every key

| Key | Default | Meaning |
| --- | --- | --- |
| `name` | made from the id | Display name |
| `url` | required for new apps | Start URL (http or https) |
| `domains` | `[]` | Hosts that stay inside the app window; the start URL's host is always added |
| `auth-domains` | `[]` | Extra sign-in hosts (on top of the built-in list) |
| `adapter` | `"generic"` | `fluent`, `material`, `generic`, `none`, or a list applied in order |
| `css` | `[]` | Your CSS files, injected after the adapters (local files only; URLs are ignored with a warning) |
| `inline-css` | none | CSS injected last |
| `opacity` | `[theme] opacity` | Glass opacity for this app, 0.15 to 1 |
| `theming` | `true` | `false` keeps the site's own look |
| `user-agent` | `"chrome"` | `"chrome"`, `"electron"`, or a literal user-agent string (a Firefox one also changes what [page scripts see](troubleshooting.md#signing-in)) |
| `permissions` | `["notifications", "clipboard-sanitized-write"]` | Granted without asking to the app's own pages in its main window; everything else is denied ([Permissions](#permissions)) |
| `tray` | `false` | A tray icon with the unread count |
| `keep-alive` | `false` | With `tray = true`: closing the window hides it to the tray instead of quitting, while a tray host is running |
| `badge-pattern` | built-in title patterns | Regex for the unread count; the first capture group is the count |
| `badge-selector` | none (Outlook: its Inbox folder) | CSS selector of an element showing the count, for sites whose title has none; wins over the title while present |
| `badge-attribute` | the element's text | Attribute of that element to read instead (Outlook: `title`) |
| `offline-title` | none (Google Messages: `' - Not Connected$'`) | Regex (any case) for a page title meaning the site gave up connecting; while it matches and the site answers, Vitrine reloads the page (after 10 s, then 1, 2 and every 5 minutes) |
| `icon` | the site's manifest or page icon, else its `favicon.ico` | A file path or URL (PNG, SVG or ICO), fetched by `vitrine install` |
| `description` | none | Launcher comment |
| `categories` | `["Network"]` | freedesktop menu categories |
| `zoom` | `1.0` | Default zoom factor, 0.25 to 5 |
| `spellcheck` | `["en-US"]` | Spell-check languages; `[]` or `false` turns it off |
| `theme-color` | none | Brand colour for the tray badge and fallback accent |
| `preset` | none | Start from this preset |
| `enabled` | `true` | `false` hides the app |

`[apps.<id>.niri]` takes `column-width` (a fraction of the output width), `workspace`,
`floating`, `blur` and `bind`; see [niri.md](niri.md#the-generated-kdl-explained). A `bind`
niri wouldn't accept is reported and ignored ([niri.md](niri.md#keybinds)).

[config.example.toml](config.example.toml) documents the same keys inline, and
[config.schema.json](config.schema.json) drives editor completion.

## Link routing

Every navigation and every `window.open()` is checked against the app's domains:

| Link to | Navigating the window | `window.open()`, `target="_blank"` |
| --- | --- | --- |
| a host in `domains` | stays in the window | an in-app popup window |
| a sign-in host (`auth-domains`, or the built-in list) | stays in the window | an in-app popup window |
| any other `http(s)` URL | opens in your browser | opens in your browser |
| `mailto:`, `tel:`, `msteams:`, `zoommtg:`, `slack:`… | your default handler, after a click | your default handler, after a click |
| `blob:` created by the app's own pages, `about:blank` | stays | an in-app popup window, if the page that opened it is on one of the app's domains |
| `data:`, `blob:` of any other origin | blocked | blocked |
| `javascript:`, `file:`, `chrome:`, `devtools:`, `view-source:`, `ws:`… | blocked | blocked |
| `vitrine:` (Vitrine's own pages) | the Theme Lab only | the Theme Lab only |

### Host patterns

| Pattern | Matches |
| --- | --- |
| `example.com` | exactly `example.com` |
| `*.example.com` | any subdomain, but not `example.com` itself |
| `.example.com` | `example.com` and every subdomain |

Only **top-level** navigations matter. Images, scripts and API calls load from anywhere, so a
host belongs in `domains` only if the app itself navigates its window there or opens a pop-out
window there. The presets deliberately leave out hosts that serve your content from links:
Outlook doesn't claim `*.outlook.com` (that would catch every Safe Links URL in every email),
Discord leaves `cdn.discordapp.com` alone, and public `*.notion.site` pages open in the
browser.

### Sign-in

These identity providers are allowed in every app, both as redirects in the window and as
popups: Microsoft Entra ID and Microsoft accounts (including the US government and 21Vianet
clouds, Azure AD B2C and External ID, MFA registration and self-service password reset),
Google (including the `accounts.google.<country>` hosts a Google sign-in passes through to
set its cookies), Apple, Okta, Duo, OneLogin, Auth0, Ping Identity, JumpCloud, CyberArk
Identity and RSA SecurID. The list holds only hosts that serve
nothing but sign-in pages; a general-purpose site there would make ordinary links to it open
inside the app. Platforms where anyone can open a tenant (Okta, OneLogin, Auth0, B2C and
External ID) match only in their tenant shape, such as `acme.okta.com` or `acme.us.auth0.com`.

A company identity provider (ADFS, Keycloak, `sso.example.com`) goes in the app's
`auth-domains`. Federated sign-in also works without it: once the window is on a sign-in page,
https redirects stay in the window until they land back on one of the app's domains, for at
most 6 pages on hosts that are neither the app's nor a known sign-in host, and until 10 minutes
pass with no click or key press in the window. A sign-in page left open (the app started at
login, you got to it an hour later) still works once you type into it; a page nobody touches
can't keep the leniency alive. If your sign-in needs more pages, list the hosts in
`auth-domains`.

Sign-in pages, and anything they redirect to, are not the app: they get no permissions (no
camera, microphone, clipboard or screen sharing) and no notifications.

### Popups

In-app popups (OAuth windows, Teams pop-out chats, file pickers) are ordinary opaque windows
with a frame. They share the app's session, so you stay signed in, but they get no Vitrine
preload and no theme. Their title starts with the host of the page they show, since they have
no address bar. A popup that opens blank and then navigates somewhere external is closed
once the link has gone to your browser, so no empty window is left behind.

### Opening things externally

Only `http(s)` URLs with a host and a fixed list of schemes (`mailto:`, `tel:`, `sms:`,
`callto:`, `sip:`, `sips:`, `webcal:`, `webcals:`, `msteams:`, `ms-outlook:`, `ms-word:`,
`ms-excel:`, `ms-powerpoint:`, `ms-onenote:`, `onenote:`, `zoommtg:`, `zoomus:`, `slack:`,
`discord:`, `whatsapp:`, `tg:`, `skype:`, `spotify:`, `matrix:`) are ever handed to your
desktop's default handler. Anything other than an `http(s)` link starts another application,
so it needs a click or key press in that window within the last 10 seconds, and each click
opens at most one. At most 6 links per 10 seconds are opened, and at most 2 a minute that no
click led to, so a redirect loop can't flood your browser with tabs.

`vitrine run <id> --url <url>` and `vitrine ctl <id> navigate '{"url":"…"}'` only accept URLs
that would stay in the window. Anything else is ignored and logged.

## Permissions

Each app is granted exactly what its `permissions` list says, and every other request is
denied without a prompt. Denials are logged once per permission and origin, with a hint:

```text
permission denied: media for https://teams.microsoft.com (add it to permissions to allow)
```

| Permission | Allows |
| --- | --- |
| `notifications` | Web notifications (also what the page sees as `Notification.permission`) |
| `clipboard-sanitized-write` | Writing to the clipboard |
| `clipboard-read` | Reading the clipboard |
| `media` | Camera and microphone |
| `display-capture` | Screen sharing (Electron 45 asks for this separately from `media`) |
| `speaker-selection` | Choosing the audio output device |
| `fullscreen` | Fullscreen video and presentations |
| `geolocation`, `midi`, `midiSysex`, `hid`, `serial`, `usb`, `idle-detection`, `pointerLock`, `keyboardLock`, `window-management`, `storage-access`, `top-level-storage-access`, `fileSystem`, `mediaKeySystem`, `openExternal` | What their Electron names say |

Setting `permissions` replaces the list, so include the defaults you want to keep:

```toml
[apps.whatsapp]
permissions = ["notifications", "clipboard-sanitized-write", "media", "fullscreen", "display-capture"]
```

Unknown names are passed on with a warning. Screen sharing needs `display-capture` (and
`media` if the call also uses your microphone or camera).

Permissions go only to the app's own pages: `https` pages on its `domains` (or `http` on
`localhost`), in the app's main window. Pop-out windows on the app's domains get only
`fullscreen` and `clipboard-sanitized-write`, so calls and screen sharing run in the main
window. An iframe from another site inside the app gets only those two as well, and only when
the app's page allows it. Sign-in pages and every other site get nothing.

External-protocol links from inside frames (`msteams:`, `zoommtg:`) follow the rules above
(safe list, a recent click, the rate limit) when the frame is on one of the app's domains.
`openExternal` in `permissions` has no effect: it never widens the safe list.

## Tray, unread counts and notifications

- `tray = true` shows a StatusNotifierItem icon (Waybar's `tray` module on niri) with the
  unread count drawn into it. Its menu: Show, Reload, Glass, Do not disturb, Open in browser,
  About Vitrine and Quit. A click focuses the window through niri IPC.
- The unread count comes from the page title. The built-in patterns understand
  `(3) Inbox`, `[3] Inbox`, `Inbox (3) - Gmail`, `Inbox (1,234)`, `Chat | 3 new`,
  `3 unread messages`, and a leading `•` or `●` (unread, count unknown). For anything else set
  `badge-pattern`, a regex whose first capture group is the count, e.g. `'^\((\d+)\)'`.
- `keep-alive = true` (with `tray = true`) hides the window on close instead of quitting.
  Each app checks for a tray host (a StatusNotifierWatcher on the session bus) at start-up and
  every 30 seconds; while there is none, closing quits, so a window never disappears with no
  way back. A tray click, `vitrine focus <id>` or `vitrine run <id>` brings a hidden window
  back, over the app's control socket.
- `vitrine waybar` sums the unread counts of every running app into one Waybar custom module,
  with a per-app tooltip; `vitrine focus --unread` opens the app with the most unread. See
  [integrations/waybar](integrations/waybar/README.md).
- Notifications need the `notifications` permission. Ctrl+Alt+D, the tray menu or
  `vitrine ctl <id> dnd` toggles do-not-disturb for one app; notifications are dropped while
  it is on. An app shows at most 10 notifications per 10 seconds; past that the newest one is
  held back and shown once there is room, ending in "(+N more)".

## Profiles, downloads and the user agent

- **Profiles.** Each app has its own browser profile (cookies, storage, cache) in
  `~/.local/share/vitrine/apps/<id>/`. `vitrine uninstall <id> --purge` deletes it.
- **Downloads** go straight to your downloads folder (`XDG_DOWNLOAD_DIR`, usually
  `~/Downloads`) under a unique name, never overwriting a file. A notification appears when
  one finishes; clicking it shows the file. A download that no click led to is announced when
  it starts, and at most 4 run at once and 20 start per minute (more are cancelled, with a
  notification).
- **User agent.** `user-agent = "chrome"` (the default) presents a plain Chrome user agent,
  without Electron or Vitrine tokens, and matching client hints, because some sites refuse
  unknown browsers. `"electron"` keeps Electron's own; any other string is used verbatim.
