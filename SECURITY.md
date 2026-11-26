# Security policy

Vitrine runs remote pages that hold your mail and chats, so security reports are taken
seriously. [docs/security-model.md](docs/security-model.md) describes the protections that
are meant to be in place.

## Reporting a vulnerability

**Please don't open a public issue.** Report privately through GitHub:

1. Go to <https://github.com/stowersjoshua/vitrine/security/advisories/new>
   (Security → Advisories → *Report a vulnerability*).
2. Describe the problem, how to reproduce it, the impact you see, and the Vitrine version
   (`vitrine version`), Electron version and niri version.

Vitrine is maintained by one person in their spare time. You can expect an acknowledgement
within a week, and a fix or a plan for one as soon as the problem is understood. You will be
credited in the advisory and the changelog unless you'd rather not be. Please give a
reasonable amount of time for a fix before disclosing publicly.

## In scope

Problems in Vitrine's own code and configuration, for example:

- a page escaping the renderer sandbox or context isolation through Vitrine's preload or
  bridge (`window.__vitrine`), or reaching IPC it shouldn't;
- reading files through the `vitrine://` protocol outside `assets/`, or a remote page
  reaching `vitrine://` at all;
- bypassing the link policy: getting a `file:`, `javascript:` or other blocked URL followed,
  or an unsafe scheme handed to `xdg-open`;
- a page obtaining a permission the app's `permissions` list doesn't grant;
- the control socket accepting connections from other users, or a command doing more than
  documented;
- secrets or personal data written to logs, inspect reports or screenshots in ways the docs
  don't describe;
- generated files (`.desktop` launchers, niri KDL) that can be made to run unintended
  commands.

## Out of scope

- Vulnerabilities in Electron or Chromium themselves: report them upstream
  ([Electron](https://github.com/electron/electron/security/policy),
  [Chromium](https://www.chromium.org/Home/chromium-security/reporting-security-bugs/)).
  Do tell us if Vitrine needs to move to a patched Electron.
- Problems in the wrapped services (Outlook, Teams, Google…), or in niri.
- Anything that needs an attacker who can already run code as your user, or write to your
  config, since that access already controls your apps.

## Supported versions

Fixes go into the latest release and `main`. There are no backports to older releases.
