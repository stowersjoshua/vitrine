# Design tokens per site: research for the Vitrine theme engine

Researched 2026-11-26. This file covers which CSS custom properties each wrapped site already uses, where they are
declared, which selectors we must override, and which elements paint the large opaque surfaces that we want to turn into glass.
Raw lists and excerpts are in [`tokens/`](tokens/). Read this file first. Open the raw files when writing an adapter.

**Status labels used throughout**

| Label | Meaning |
|---|---|
| **V** (verified) | Seen in the published package or the live production bundle, fetched and parsed for this research. |
| **S** (seen) | Seen in a third-party style or theme pack that was written against the live site. The source is named. Some of these state a dated live-DOM audit. |
| **I** (inferred) | Our reading or an extrapolation. Check it with `vitrine inspect` before relying on it. |

---

## 0. Summary

| Site | Token system | Where the variables are declared | Override selector (with `!important`) | Status |
|---|---|---|---|---|
| Fluent v9 (any app) | `--colorNeutralBackground1`… (366 colour tokens + ~100 size/type/shadow tokens) | `<style id="fui-FluentProviderXX">` → `.fui-FluentProviderXX { --…: literal }` on **every** provider root and on portal mount nodes | `:root, [class*="fui-FluentProvider"]` | V |
| Outlook web | Fluent v9 **plus** unprefixed OWA/v8 slots (`--neutralSecondarySurface`, `--headerBackground`, `--themePrimary`, `--white`…) | v9: provider elements (one on `<html>` itself, one on the app rail); OWA slots: `:root` | `:root, [class*="fui-FluentProvider"]`. **Never** remap `--white`/`--black` at `:root` | S (live audit 2026-08), V for v9 names |
| Teams v2 | Fluent v9 (Teams brand) plus Teams extras (`--colorDefaultBackground1-7`, `--colorTeamsBrand1*`, `--backgroundCanvas`…), CKEditor `--ck-color-*` | provider elements under `html.theme-defaultV2` / `html.theme-darkV2` | `html.theme-darkV2 [class*="fui-FluentProvider"]` etc., or scheme-agnostic `[class*="fui-FluentProvider"]` | S |
| Google Messages | Angular Material 3 `--mat-sys-*` (+ `--mat-*` component tokens) on `<body>`; per-component vars (`--conv-container-host-bg-color`…) on the **host elements** | `body.gm3-bc25-active` / `.dark-theme` / `.high-contrast-theme`; or legacy `body.material-next-msg`; component hosts `[_nghost-*]` | `body` **and** the host tags (`mw-main-nav`, `mw-conversation-container`, …) | V |
| Gmail, Calendar | GM3 `--gm3-sys-color-*` (+ Calendar `--cal-sys-color-*`) | `:root` (light) + hashed dark class, on Google's sign-in page; Gmail/Calendar not fetched (login) | `:root, body` (I) | V (names), S (use in Gmail/Cal) |
| WhatsApp, Discord, Slack | `--WDS-*`/legacy; `--background-base-*`; `--sk_*`/`--dt_color-*` | see §8 | see §8 | S |

Main gotchas, each explained below:

1. **Specificity and order.** Fluent writes its tokens at run time into a `<style>` appended to `<head>`, so it always comes after our sheet. That rule has the same specificity (0,1,0) as a single-class selector, so overrides need `!important`. Electron's `webContents.insertCSS(css, { cssOrigin: 'user' })` (V, Electron docs) inserts a *user-origin* sheet. Per CSS Cascade, user `!important` beats author `!important` and inline styles too (I, needs a test). That would also defeat Slack's inline vars and Outlook's inline `!important` mail transform.
2. **Tokens live on many elements, not on `:root`.** Fluent re-declares every token with a *literal* on each provider root. Google Messages components declare theirs on their own host element. An override only on `:root`/`body` has no effect there.
3. **Provider roots paint.** Each `.fui-FluentProvider` root does `background-color: var(--colorNeutralBackground1)`. Nested providers would stack translucent layers, so make provider roots transparent.
4. **Frames.** `webContents.insertCSS` only reaches the main frame. Teams uses iframes; teams-for-linux injects into every subframe. Outlook's mail view had no iframes (live audit, 2026-08). Use a preload with `nodeIntegrationInSubFrames: true` and `webFrame.insertCSS` in every frame (I), or `frame.executeJavaScript` that adds a `<style>` with `textContent`.
5. **Trusted Types (Teams).** `innerHTML` throws. Use `textContent` or `insertCSS`.
6. **No shadow DOM** was seen on Outlook or Google Messages. Messages uses Angular emulated encapsulation (`_nghost`/`_ngcontent` attributes).
7. **Light/dark must follow the palette.** Each site has its own scheme switch: Outlook `html.dark`, Teams `html.theme-darkV2`, Messages `body.dark-theme`. If the site is in light mode under a dark palette, hard-coded literals and the mail transform will fight us. Drive the site's mode by setting `nativeTheme.themeSource`, so that `prefers-color-scheme` matches. Outlook, WhatsApp and Discord follow the system setting when it is enabled; Teams follows it with "Follow OS theme" on; for Messages, see §6.

---

## 1. Fluent UI React v9 (`@fluentui/tokens`)

**Sources (V):** npm `@fluentui/tokens@1.0.0-alpha.25` (2026-11-24), `@fluentui/react-provider@9.22.24`,
`@fluentui/react-utilities@9.27.1`, `@fluentui/react-portal@9.8.18`. MIT, © Microsoft. The files were parsed as text and never executed.
Raw files: [`fluent-v9-colors.tsv`](tokens/fluent-v9-colors.tsv) (all 366 colour tokens with webLight / webDark /
teamsLight / teamsDark values), [`fluent-v9-other.txt`](tokens/fluent-v9-other.txt) (radius, font, stroke, shadow, spacing,
motion), [`fluent-v9-provider-dom.txt`](tokens/fluent-v9-provider-dom.txt) (DOM mechanics with source excerpts).

### 1.1 How tokens reach the DOM (V)

- `FluentProvider` creates `<style id="fui-FluentProvider{id}">` in `<head>` and calls `sheet.insertRule(".fui-FluentProvider{id} { --token: value; … }")`.
  The `<style>` element's `textContent` is **empty**: the rule lives only in CSSOM, so grepping the HTML or the DOM text finds nothing.
- `{id}` comes from React's `useId()` with colons stripped (`:r0:` → `r0`), so the class is `fui-FluentProviderr0`. Before React 18 it was a counter (`fui-FluentProvider102` was seen on Word web). An app-level `IdPrefixProvider` can prepend a prefix. **Always match on a substring.**
- The provider root is `<div class="fui-FluentProvider fui-FluentProviderr0 …" dir="ltr">` and paints
  `color: var(--colorNeutralForeground1); background-color: var(--colorNeutralBackground1)`.
- Portal mount nodes (menus, popovers, dialogs, tooltips) are `<div class="fui-FluentProviderr0 …" data-portal-node="true">` appended to `<body>`.
  They carry the theme class but **not** the plain `fui-FluentProvider` class. `[class^="fui-FluentProvider"]` and `[class*="fui-FluentProvider"]` both match them.
- Values are literals. Composite tokens are pre-resolved: `--shadow4: 0 0 2px rgba(0,0,0,0.12), 0 2px 4px rgba(0,0,0,0.14)`.
  Overriding `--colorNeutralShadowAmbient` therefore does nothing to the shadows. Override `--shadow2…64` and `--shadow2Brand…64Brand` directly.

**Recommended override:**

```css
:root, [class*="fui-FluentProvider"] { --colorNeutralBackground1: … !important; /* … */ }
[class*="fui-FluentProvider"]:not([data-portal-node]) { background-color: transparent !important; } /* stop stacking */
```

### 1.2 Token → role, grouped. Values are webLight / webDark (V). Suggested M3 source is (I).

Fluent's background ladder runs the **same way in both schemes**: 1 is the most raised (cards, inputs, popovers,
reading pane) and 2→5 recede (canvas, side rails). In light mode, 1 is white and the higher numbers get darker. In dark mode, 1 is
the lightest grey and the higher numbers get darker too. Material 3 containers run the other way in light mode, so the mapping must depend on the scheme.

| Token | webLight | webDark | Role | Palette (light) | Palette (dark) |
|---|---|---|---|---|---|
| `--colorNeutralBackground1` | #ffffff | #292929 | raised surface: cards, inputs, menus, dialogs, Outlook reading pane, provider root | surfaceContainerLowest | surfaceContainerHigh |
| `--colorNeutralBackground2` | #fafafa | #1f1f1f | slightly recessed panes | surfaceContainerLow | surfaceContainer |
| `--colorNeutralBackground3` | #f5f5f5 | #141414 | app canvas; Outlook message list | surfaceContainer | surfaceContainerLow |
| `--colorNeutralBackground4` | #f0f0f0 | #0a0a0a | rails / header (Outlook folder rail) | surfaceContainerHigh | surfaceContainerLowest |
| `--colorNeutralBackground5` | #ebebeb | #000000 | deepest layer | surfaceContainerHighest | mix(surfaceContainerLowest, black) |
| `--colorNeutralBackground6` | #e6e6e6 | #333333 | accent-neutral fill (note: *lighter* than 1 in dark) | surfaceVariant | surfaceContainerHighest |
| `--colorNeutralBackground7` | #00000000 | #00000000 | transparent layer (hover #ebebeb / #1a1a1a) | transparent | transparent |
| `--colorNeutralBackground8` | #fcfcfc | #292929 | newest layer token | surfaceContainerLowest | surfaceContainerHigh |
| `--colorNeutralBackgroundAlpha` / `Alpha2` | rgba(255,255,255,.5/.8) | rgba(26,26,26,.5)/rgba(31,31,31,.7) | Fluent's own translucent surfaces | surface @α | surface @α |
| `--colorNeutralCardBackground` (+Hover/Pressed/Selected/Disabled) | #fafafa | #333333 | Card component; Teams message cards | surfaceContainerLow | surfaceContainerHigh |
| `--colorNeutralBackgroundInverted` (+Hover…) | #292929 | #ffffff | inverted surface (tooltips, toasts) | inverseSurface | inverseSurface |
| `--colorNeutralBackgroundStatic` | #333333 | #3d3d3d | static dark surface | inverseSurface | inverseSurface |
| `--colorNeutralBackgroundDisabled` / `Disabled2` | #f0f0f0 / #ffffff | #141414 / #292929 | disabled fills | onSurface @12% | onSurface @12% |
| `--colorNeutralStencil1/2` (+`Alpha`) | #e6e6e6 / #fafafa | #575757 / #333333 | skeleton loaders | surfaceContainerHighest | surfaceContainerHighest |
| `--colorBackgroundOverlay` | rgba(0,0,0,.4) | rgba(0,0,0,.5) | dialog backdrop | scrim @40–50% | scrim @50% |
| `--colorScrollbarOverlay` | rgba(0,0,0,.5) | rgba(255,255,255,.6) | overlay scrollbar | onSurfaceVariant @50% | same |

**Interaction variants.** Background1–5, Background7 and CardBackground each have `Hover`, `Pressed` and `Selected` (Card also has `Disabled`).
Fluent uses solid steps, for example Background1Hover #f5f5f5 / #3d3d3d. The steps do not always go darker: light Background4Selected is #ffffff. For glass, prefer translucent state layers: hover = `onSurface` at 8%, pressed at 12%, selected = `secondaryContainer`, or `primary` at 12% (I).

**Subtle and transparent backgrounds** (buttons, list items, tabs):

| Token | webLight | webDark | Note |
|---|---|---|---|
| `--colorSubtleBackground` | transparent | transparent | rest |
| `--colorSubtleBackgroundHover` / `Pressed` / `Selected` | #f5f5f5 / #e0e0e0 / #ebebeb | #383838 / #2e2e2e / #333333 | the main hover/press fills of the app (I: onSurface @8/12/10%) |
| `--colorSubtleBackgroundLightAlpha{Hover,Pressed,Selected}` | rgba(255,255,255,.7/.5)/transparent | rgba(36,36,36,.8/.5)/transparent | controls on brand fills. Outlook's app rail re-declares these (S) |
| `--colorSubtleBackgroundInverted{,Hover,Pressed,Selected}` | transparent, rgba(0,0,0,.1/.3/.2) | same | on inverted surfaces |
| `--colorTransparentBackground{,Hover,Pressed,Selected}` | transparent | transparent | keep transparent |

**Foregrounds:**

| Token | webLight | webDark | Palette |
|---|---|---|---|
| `--colorNeutralForeground1` (+Hover/Pressed/Selected) | #242424 | #ffffff | onSurface |
| `--colorNeutralForeground2` (+Hover/Pressed/Selected, +BrandHover/Pressed/Selected) | #424242 | #d6d6d6 | onSurface @85% or onSurfaceVariant; Brand* → primary |
| `--colorNeutralForeground3` (+…, +Brand*) | #616161 | #adadad | onSurfaceVariant |
| `--colorNeutralForeground4` | #707070 | #999999 | outline |
| `--colorNeutralForeground5` (+Hover/Pressed/Selected) | #616161 | #adadad | onSurfaceVariant |
| `--colorNeutralForegroundDisabled` | #bdbdbd | #5c5c5c | onSurface @38% |
| `--colorNeutralForeground1Static` | #242424 | #242424 | keep (text on static light fills) |
| `--colorNeutralForegroundInverted` (+…, `Inverted2`), `…InvertedLink*`, `…StaticInverted` | #ffffff | #242424 | inverseOnSurface |
| `--colorNeutralForegroundOnBrand` | #ffffff | #ffffff | onPrimary |
| `--colorBrandForegroundLink` (+Hover/Pressed/Selected), `--colorNeutralForeground2Link*` | #115ea3 | #479ef5 | primary |

**Brand:**

| Token | webLight | webDark | Palette |
|---|---|---|---|
| `--colorBrandBackground` (+Hover/Pressed/Selected) | #0f6cbd | #115ea3 | primary (hover/pressed = primary mixed with onPrimary 8/12%) |
| `--colorCompoundBrandBackground` (+Hover/Pressed), `--colorCompoundBrandForeground1*`, `--colorCompoundBrandStroke*` | #0f6cbd | #479ef5 | primary (checkboxes, toggles, sliders) |
| `--colorBrandBackgroundStatic`, `Background3Static`, `Background4Static` | #0f6cbd / #0f548c / #0c3b5e | same | primary / darker primary |
| `--colorBrandBackground2` (+Hover/Pressed) | #ebf3fc | #082338 | primaryContainer (selected washes) |
| `--colorBrandBackgroundInverted` (+…) | #ffffff | #ffffff | surface-on-brand |
| `--colorBrandForeground1` | #0f6cbd | #479ef5 | primary |
| `--colorBrandForeground2` (+Hover/Pressed) | #115ea3 | #62abf5 | onPrimaryContainer |
| `--colorBrandForegroundInverted*`, `--colorBrandForegroundOnLight*` | — | — | inversePrimary / primary |
| `--colorBrandStroke1`, `--colorBrandStroke2` (+Hover/Pressed/Contrast) | #0f6cbd, #b4d6fa | #479ef5, #0e4775 | primary, primaryContainer |
| `--colorNeutralStrokeAccessibleSelected` | #0f6cbd | #479ef5 | primary |
| `--colorBrandShadowAmbient/Key` | rgba(0,0,0,.30/.25) | same | shadow |

**Strokes:**

| Token | webLight | webDark | Palette |
|---|---|---|---|
| `--colorNeutralStroke1` (+Hover/Pressed/Selected) | #d1d1d1 | #666666 | outlineVariant (Outlook also uses it for the scrollbar thumb) |
| `--colorNeutralStroke2` | #e0e0e0 | #525252 | outlineVariant @60% |
| `--colorNeutralStroke3` | #f0f0f0 | #3d3d3d | outlineVariant @35% (dividers) |
| `--colorNeutralStroke4` (+…) | #ebebeb | #3d3d3d | divider |
| `--colorNeutralStrokeSubtle` | #e0e0e0 | #0a0a0a | divider |
| `--colorNeutralStrokeAccessible` (+Hover/Pressed) | #616161 | #adadad | outline (input underline) |
| `--colorNeutralStrokeOnBrand` / `OnBrand2*` | #ffffff | #292929 / #ffffff | surface / onPrimary |
| `--colorNeutralStrokeDisabled`, `Disabled2`, `InvertedDisabled` | #e0e0e0 | #424242 | onSurface @12% |
| `--colorNeutralStrokeAlpha`, `Alpha2` | rgba(0,0,0,.05), rgba(255,255,255,.2) | rgba(255,255,255,.1), same | keep alpha |
| `--colorTransparentStroke*` | transparent | transparent | keep |
| `--colorStrokeFocus1` / `Focus2` | #ffffff / #000000 | #000000 / #ffffff | surface / onSurface (or primary) |

**Status** (32 `--colorStatus{Success,Warning,Danger}{Background1-3,Foreground1-3,ForegroundInverted,BorderActive,Border1-2}`,
plus `DangerBackground3Hover/Pressed`). Danger: Background1 #fdf3f4/#3b0509, Background3 #c50f1f, Foreground1 #b10e1c/#dc626d.
Map Danger to error / errorContainer / onErrorContainer. Success and Warning have no Palette role: keep Fluent's values, or derive them from a fixed hue (I).
The **150 `--colorPalette*` tokens** (Red, Green, DarkOrange, Yellow, Berry, LightGreen, Marigold status sets, plus 28 persona
colours with Background2/Foreground2/BorderActive) are avatar and label colours. Leave them alone, except the Red set → error.

**Shadows:** `--colorNeutralShadowAmbient/Key` (+Lighter/Darker) are rgba(0,0,0,.12/.14) in light and .24/.28 in dark.
`--shadow2|4|8|16|28|64` and the `…Brand` variants are composite strings (see 1.1). Rebuild them from `palette.shadow`.

**Non-colour** ([`fluent-v9-other.txt`](tokens/fluent-v9-other.txt)):
`--borderRadiusNone|Small 2px|Medium 4px|Large 6px|XLarge 8px|2XLarge 12px|3XLarge 16px|4XLarge 24px|5XLarge 32px|6XLarge 40px|Circular`
(map `ThemeSettings.radius` onto Medium/Large/XLarge). The font family tokens `--fontFamilyBase`, `--fontFamilyMonospace` and `--fontFamilyNumeric` take the UI and mono font overrides (Teams overrides Base). There are also
`--fontSizeBase100…600`, `--fontSizeHero700…1000`, `--lineHeight*`, `--fontWeightRegular|Medium|Semibold|Bold`,
`--strokeWidthThin|Thick|Thicker|Thickest`, `--spacingHorizontal*`/`--spacingVertical*`, `--duration*`, `--curve*`, and the optional `--zIndex*`.

---

## 2. Fluent UI v8 theme slots

**Source (V):** `@fluentui/theme@2.7.4` (MIT). Raw: [`fluent-v8-theme-slots.txt`](tokens/fluent-v8-theme-slots.txt).

Fluent v8 does **not** emit CSS variables itself. Its palette is baked into merge-styles classes. They appear as custom properties only where an app re-exports them:

- **Outlook web:** unprefixed slot names at `:root`: `--themePrimary`, `--themeDark…`, `--neutralPrimary…`, `--white`, `--black`,
  plus OWA-only slots (§3). (S)
- **OneDrive / SharePoint:** prefixed `--ms-palette-<slot>`, `--ms-semanticColors-<slot>`, `--ms-fonts-*`, `--ms-effects-*`
  (seen in OneDrive userstyles and catppuccin's `fui.less` "MS (WIP)" block). (S) Not seen in Outlook or Teams.
- `--bodyBackground` was **not** seen anywhere. (The v8 semantic slot `bodyBackground` exists only as `--ms-semanticColors-bodyBackground` on ODSP.)

v8 palette slots: `themeDarker themeDark themeDarkAlt themePrimary themeSecondary themeTertiary themeLight themeLighter
themeLighterAlt black blackTranslucent40 neutralDark neutralPrimary neutralPrimaryAlt neutralSecondary neutralSecondaryAlt
neutralTertiary neutralTertiaryAlt neutralQuaternary neutralQuaternaryAlt neutralLight neutralLighter neutralLighterAlt accent
white whiteTranslucent40` plus the named colours `yellow… green…`. The raw file lists which semantic slots derive from each.

---

## 3. Outlook on the web (outlook.office.com, outlook.cloud.microsoft, outlook.live.com)

Raw: [`outlook-web.txt`](tokens/outlook-web.txt), [`omarchy-outlook-pack.js.txt`](tokens/omarchy-outlook-pack.js.txt),
[`userstyles-world-outlook-nord.css.txt`](tokens/userstyles-world-outlook-nord.css.txt),
[`zen-internet-transparency.css.txt`](tokens/zen-internet-transparency.css.txt).

**What it themes with:** two token generations side by side (S, omarchy-webapp-theme states a live audit on 2026-08-04: 984 custom
properties, 50 stylesheets, **no iframes, effectively no shadow DOM**):

1. Fluent v9 tokens with stock web values on FluentProvider elements. A userstyle targets `html.dark.fui-FluentProviderr0 body`, so the
   provider class sits on `<html>`. The **app rail has its own provider** that re-declares tokens. (S)
2. Legacy unprefixed OWA slots on `:root` (overridden at `:root` with `!important` by the Zen, outlook-nord and omarchy styles). (S)

| Token | Role (light value) | Palette suggestion (I) | Status |
|---|---|---|---|
| `--colorNeutralBackground1` | reading pane, cards, dialogs (#ffffff) | see §1.2 ladder | S+V |
| `--colorNeutralBackground3` | message list; date-group headers (#f5f5f5) | §1.2 | S |
| `--colorNeutralBackground4` | folder rail + header row (#f0f0f0) | §1.2 | S |
| `--neutralPrimarySurface` | list header ("Focused / Other", sort row), "Other emails" row | surfaceContainerLowest / High (dark) | S |
| `--neutralSecondarySurface` | message list (#F5F5F5) | = Background3 | S |
| `--neutralTertiarySurface` | folder rail / header | = Background4 | S |
| `--headerBackground`, `--headerBackgroundSearch`, `--headerButtonsBackground(+Search, Hover, SearchHover)` | suite header bar and buttons (#F0F0F0) | = Background4 | S |
| `--headerTextIcons`, `--headerBrandText`, `--headerSearchIcon` | header ink (#000000; white on the brand header) | onSurface | S |
| `--headerSearchBoxBackground`, `--headerSearchBoxIcon`, `--headerSearchPlaceholderText` | search field | surfaceContainerHighest, onSurfaceVariant | S |
| `--headerSearchButtonBackground(+Hover)`, `--headerSearchButtonIcon`, `--headerSearchFilters(+Hover)`, `--headerBadgeBackground`, `--headerBadgeText` | search button, unread badge | primary / onPrimary | S |
| `--themePrimary` (376 uses), `--themeSecondary`, `--themeTertiary`, `--themeDarkAlt`, `--themeDark`, `--themeDarker` | subject lines, links, accent fills, calendar now-marker | primary + darker/lighter steps | S |
| `--themeLight`, `--themeLighter`, `--themeLighterAlt` | selection washes (Lighter = selected row, LighterAlt = hover) | primaryContainer, secondaryContainer, primary @8% | S |
| `--neutralLighterAlt` | calendar past slots (#fafafa) | surfaceContainerLow | S |
| `--neutralLight`, `--neutralLighter` | dividers / hover | outlineVariant / surfaceContainerHigh | S |
| `--neutralPrimary`, `--neutralPrimaryAlt`, `--neutralDark`, `--neutralSecondary(Alt)`, `--neutralTertiary(Alt)`, `--neutralQuaternary(Alt)` | text ladder and borders | onSurface → outline | S |
| `--white` / `--black` | **swapped by mode** (light white=#FFFFFF, dark #000000). Message-list rows (`[role="option"]`) paint from `--white`. Also used for icons and text on brand | **do not touch at `:root`**. Redefine `--white` only inside `[data-app-section=…]` | S |
| `--richUserContentBackground`, `--composeNeutralBackground`, `--composeNeutralLighterBackground` | message body / compose surfaces | surfaceContainerLowest | S |
| `--readingPaneCardBorder`, `--readingPaneCardFocusBorder`, `--flaggedMessage`, `--themeSecondarySurfaceSelected`, `--suiteuxNeutralLight`, `--suiteuxNeutralSecondary`, `--blackTranslucent10-50`, `--whiteTranslucent40-90`, `--fallback-*` | misc | — | S |

**Mode:** `html.dark` (S). Outlook follows `prefers-color-scheme` when its theme is set to follow the system (S, omarchy).

**Dark-mode mail transform (S, live 2026-08-05).** Received mail is recoloured inline with `!important`, and the original colours are kept in
`data-ogsb` / `data-ogsc` inside `[id^="UniqueMessageBody"]`. Compose and quoted text use inline vars `--darkColor_rgb_R__G__B_`.
A stylesheet cannot beat inline `!important`, except from the user origin (I). omarchy repaints these with JS and a MutationObserver.

**Opaque surfaces** (stable selectors; class names are hashed):
`html, body`, `#appContainer` (app root); `#O365_NavHeader`, `.o365sx-*`, `#owaBranding_container` (suite header); `#OwaTitleBar`;
`#TopBar`, `#RibbonRoot`, `#innerRibbonContainer` (ribbon); `#LeftRail` / `[aria-label="left-rail-appbar"]` (app bar);
`#folderPaneDroppableContainer` (folder pane); `[data-app-section="MessageList"]`, `#MailList`, `[role="listbox"]`,
`[role="option"]` rows; `#ReadingPaneContainerId`, `#ReadingPane`, `[data-app-section="ConversationContainer"]` (reading pane);
`.customScrollBar`; the other stable `data-app-section` values are `NavigationPane, Ribbon, MailReadCompose, CalendarModule, CalendarModuleSurface,
CalendarSurfaceNavigationToolbar, Surface_*, calendar-view*`. Popovers are `.fui-MenuPopover`, `.fui-PopoverSurface`, `.fui-DialogSurface` (S).

---

## 4. Microsoft Teams v2 (teams.microsoft.com/v2, teams.cloud.microsoft, teams.live.com)

Raw: [`teams-v2.txt`](tokens/teams-v2.txt), [`catppuccin-microsoft-teams.less.txt`](tokens/catppuccin-microsoft-teams.less.txt),
[`catppuccin-fui-lib.less.txt`](tokens/catppuccin-fui-lib.less.txt).

**What it themes with:** Fluent v9 with the Teams themes (brand ramp `brandTeams`, #5b5fc7; the values are in the `teamsLight`/`teamsDark`
columns of `fluent-v9-colors.tsv`). Tokens sit on `.fui-FluentProvider*` elements, not on `:root` (S, several independent styles). The theme class is on `<html>`:
`theme-defaultV2` / `theme-darkV2` (S; contrast is probably `theme-contrastV2`, I). Teams also has its own extras:

| Token | Role | Palette (I) | Status |
|---|---|---|---|
| `--colorNeutralBackground1/2/3`, `--colorNeutralCardBackground` | content pane, message cards (stock teamsLight #ffffff / #fafafa / #f5f5f5; themes-for-teams repaints them) | §1.2 ladder | S |
| `--colorNeutralBackground4/5` | quiet surfaces such as the app-bar flyout (themes-for-teams' reading) | §1.2 | S |
| `--colorDefaultBackground1` … `7` | Teams-only layer set (default values not captured). themes-for-teams paints the chat-list column with 7; catppuccin maps 7 to its base | 1–3 as BG1–3; 7 → surfaceContainer | S |
| `--backgroundCanvas` | app canvas behind the panes | surface (glass base) | S |
| `--colorTeamsBrand1Hover/Pressed/Selected` | brand states | primary steps | S |
| `--colorAvatar`, `--colorAvatarBackground` | avatar ink / fill | primary / primaryContainer | S |
| `--chatThemeMyBubbleBackground` | own-message bubble | primaryContainer | S |
| `--colorTeamsNeutralStrokeSubtleAlpha` | subtle divider | outlineVariant @α | S |
| `--colorTeams(Button)Composite{Hover,Focus,Active}Shadow1-4` | Copilot / composite button glows | primary @α | S |
| `--colorPaletteRedForeground1HCBlack`, `--colorPaletteRedBackground3Hover/Pressed` | extra status steps | error | S |
| `--ck-color-*` (CKEditor 5: `base-background`, `base-foreground`, `base-border`, `focus-border`, `text`, …) | compose box | surface / onSurface / primary | S |

**Opaque surfaces** (`data-tid` attributes are stable; the classes are Griffel hashes): `#root`; `[data-tid="experience-layout"]` (app frame);
`[data-tid="title-bar"]`; `[data-tid="app-layout-area--header"]`; `[data-tid="app-layout-area--nav"]`, `[data-tid="app-bar-wrapper"] > div`
(left app bar); `[data-tid="app-layout-area--sub-nav"] [data-tid="slot-measurer"]`, `[data-tid="app-layout-area--mid-nav"]`,
`[data-testid="simple-collab-rail"]` (chat/channel list); `[data-tid="app-layout-area--unified-areas"]`, `[data-tid="app-layout-area--main"]`
(content card); `[data-tid="message-pane-layout"]`, `#message-pane-layout-a11y`, `main[data-testid="home-page-scrollbox"]`,
`[data-tid="channel-dashboard-main-pane-content"]` (conversation pane); `[data-tid="message-pane-footer"]` (compose); calls:
`[data-tid="calling-screen-background"]`, `[data-cid="call-screen-wrapper"]`; loading: `#loading-screen`. Message bodies:
`.fui-ChatMessage__body`, `.fui-ChatMyMessage__body`. Old Northstar dialogs: `.ui-dialog`. (All S.)

**Frames, CSP and Trusted Types:** teams-for-linux states that "Teams V2 uses iframes for the main view where content.insertCSS() doesn't
work". It injects a `<style>` into every frame on `did-frame-finish-load` and ignores the sandboxed `about:blank` frames (Office paste) (S).
Trusted Types are enforced, so `innerHTML` throws `TrustedHTML` errors (S, teams-for-linux #2267). Which views are frames today was not verified (I).
The theme can be set through Teams' own setting. "Follow OS theme" makes Teams track `prefers-color-scheme` (S, tomkoreny/home).

---

## 5. Microsoft 365 Copilot and other `*.cloud.microsoft` apps (by-catch)

Zen Internet's `+cloud.microsoft.css` (2026-10-28, MIT) overrides tokens on `:root, [class*="fui-FluentProvider"], [class*="fai-CopilotProvider"]`
and also sets `--colorNeutralBackgroundCanvas`, `--colorNeutralBackgroundLayout` and `--colorNeutralBackgroundSubtle`. **These three are not in
`@fluentui/tokens`** (V: absent from the package). They are probably a newer or app-level layer, so add them defensively (I). Copilot's own
provider is `fai-CopilotProvider`. Containers it makes transparent: `.fui-NavDrawer`, `.fui-InlineDrawer`, `.fui-Drawer`, `.fui-NavDrawerBody/Header/Footer`.

---

## 6. Google Messages for web (messages.google.com/web)

**Source (V):** the public sign-in page, fetched anonymously, plus its stylesheet and lazy JS modules from gstatic. The names were parsed from
the production bundles of 2026-11-26. Raw: [`google-messages-mat-sys.tsv`](tokens/google-messages-mat-sys.tsv) (218 `--mat-sys-*` with
light / dark / high-contrast values), [`google-messages-components.tsv`](tokens/google-messages-components.tsv) (~550 component vars with host tags), and
[`catppuccin-google-messages.less.txt`](tokens/catppuccin-google-messages.less.txt) (S, PR #2187, closed unmerged 2026-11-25).

**Two looks behind a server flag (V, from the JS):** when the flag is on, JS adds `gm3-bc25-active` to `<body>`. Otherwise it adds `material-next-msg`.
Theme classes on `<body>` are `dark-theme` and `high-contrast-theme`. Dark CSS for the legacy look is a lazy module, `mw_dark_theme`. The user choice is persisted in
`localStorage` keys `dark_mode_enabled` and `system_default_theme_enabled`. Components are Angular with emulated encapsulation: light DOM, `[_nghost-*]` /
`[_ngcontent-*]` attributes, no shadow roots seen. Component CSS uses a `%NS%` namespace placeholder that resolves to an empty string in production.

**Where to override:**
- `--mat-sys-*` and the app-level vars are declared on `body.gm3-bc25-active` (`.dark-theme`, `.high-contrast-theme`). There is also `html{--mat-sys-on-surface:initial}`.
  Override on `body` with `!important`, for example `body, body.dark-theme { … }`. The legacy look declares Angular Material v2 `--mat-*` tokens under `:where(body:not(.gm3-bc25-active))`.
- **Component vars are declared on the component host**, for example `[_nghost-xyz]{--conv-container-host-bg-color:#fff; background-color:var(--conv-container-host-bg-color)}`.
  A declaration on `body` never reaches them. Target the tag: `mw-conversation-container { --conv-container-host-bg-color: … !important }`.
  Under `gm3-bc25-active` most hosts paint `var(--mat-sys-surface)` or `var(--mat-sys-surface-container)` directly.

| Token (gm3-bc25) | Light | Dark | Role | Palette |
|---|---|---|---|---|
| `--body-bg-color` | `var(--mat-sys-surface-container)` | (inherits) | **page background** | (glass base) |
| `--mat-sys-surface` | #ffffff | #131314 | conversation pane, cards, compose input | surface |
| `--mat-sys-surface-container-lowest / low / (none) / high / highest` | #ffffff / #f8fafd / #f0f4f9 / #e9eef6 / #dde3ea | #0e0e0e / #181a1e / #1e1f20 / #282a2f / #33353a | layers | same roles |
| `--mat-sys-surface-dim / bright / variant` | #d3dbe5 / #ffffff / #e4e1ec | #131313 / #37393b / #46464f | | same |
| `--mat-sys-background` / `on-background` | #ffffff / #1b1b1f | #131316 / #e5e1e6 | | background / onBackground |
| `--mat-sys-on-surface` / `on-surface-variant` | #1f1f1f / #444746 | #e3e3e3 / #c4c7c5 | text | onSurface / onSurfaceVariant |
| `--mat-sys-primary` / `on-primary` | #0b57d0 / #ffffff | #a8c7fa / #062e6f | accent | primary / onPrimary |
| `--mat-sys-primary-container` / `on-…` | #e0e0ff / #0000ef | #0000ef / #e0e0ff | | primaryContainer / onPrimaryContainer |
| `--mat-sys-secondary(-container)` / `on-…` | #00639b, #c2e7ff | #7fcfff, #004a77 | selected conversation, chips | secondary* |
| `--mat-sys-tertiary(-container)` | #343dff, #e0e0ff | #bec2ff, #0000ef | | tertiary |
| `--mat-sys-error(-container)` / `on-…` | #ba1a1a, #ffdad6 | #ffb4ab, #93000a | | error |
| `--mat-sys-outline` / `outline-variant` | #747775 / #c4c7c5 | #8e918f / #444746 | borders | outline / outlineVariant |
| `--mat-sys-inverse-surface` / `inverse-on-surface` / `inverse-primary` | #303034 / #f3eff4 / #bec2ff | #e5e1e6 / #303034 / #343dff | snackbars | inverse* |
| `--mat-sys-scrim` / `shadow` / `surface-tint` | #000 / #000 / #6991d6 | … / #d1e1ff | | shadow |
| `--mat-sys-level0…5`, `--mat-sys-corner-*`, `--mat-sys-*-state-layer-opacity` (hover .08, focus .12, pressed .12, dragged .16), typescale tokens | | | elevation / shape / state | radius setting |
| extras: `--mat-sys-{info,success,warning,link,blue,red,yellow,green,orange,pink,purple,cyan,grey}(-container)` + `on-*` | | | Google's extended palette | leave |
| `--scroll-bar-bg-color`, `--focus-ring-color`, `--container-outline-color`, `--button-hover-bg-color`, `--illustration-*`, `--motion-*` | | | app-level | |

Some GM3 Wiz widgets read `--gm3-sys-color-primary/on-surface/secondary-container` with fallbacks (V), so set those too.

**Component vars that paint big surfaces** (host tag → var; V names, light defaults where seen):
`mw-conversation-container` → `--conv-container-host-bg-color` (#fff legacy; `var(--mat-sys-surface-container)` gm3);
`mw-main-nav` → `--main-nav-host-bg-color`, `--main-nav-host-border-color`; `mw-nav-drawer` → `--nav-drawer-bg-color`;
`mws-header` → `--header-bg-color`; `mw-branded-header` → `--branded-header-bg-color`; `mw-main-landing` → `--main-landing-host-bg-color`;
`mw-new-conversation-container` → `--new-conversation-bg-color`; `mw-main-nav-toolbar`, `mws-toolbar` → `--toolbar-bg-color` (white 96%);
`mws-message-compose` → `--input-bg-color`, `--input-bg-fade-color`; `mws-message-part-content` → `--incoming-bg-color`,
`--xms-outgoing-bg-color`, `--rcs-incoming-bg-color`, `--rcs-outgoing-bg-color`; `mws-conversation-list-item` →
`--list-grey-hover-bg-color`, `--list-grey-selected-bg-color`; `mws-picker-wrapper` → `--box-bg-color`; dialogs → `--dialog-bg-color`.

**Opaque surfaces** (S, Zen Internet, 2026-02): `html, body`, `.header`, `mw-main-nav`, `mw-main-landing`, `mw-conversation-container`,
`.input-background`, `mw-new-conversation-container`, `nav.container`, `mw-branded-header`, `.input-box`, `.right-content`.
These are custom-element tag names, so they are stable across deploys.

---

## 7. Gmail and Google Calendar (brief)

GM3 system colours `--gm3-sys-color-*`, 36 roles. The names are identical to M3 (`primary`, `on-primary`, `surface-container-high`, `outline-variant`, …).
They were verified on Google's public sign-in page, declared on `:root` (light) and a hashed class (dark), as `rgb(R G B / 1)`.
Raw: [`gm3-sys-color-google-signin.tsv`](tokens/gm3-sys-color-google-signin.tsv). Gmail and Calendar use the same names (S: Zen Internet reads
`--gm3-sys-color-background`, `-on-background`, `-surface-variant` on Gmail, and zeroes `-surface-container-low/-high` on Calendar). Catppuccin's
Calendar PR also sets a parallel `--cal-sys-color-*` family and `-rgb` triplet twins. **Where Gmail and Calendar declare them, and their dark-mode class,
were not verified**, because that needs a signed-in session. Plan on `:root, body` with `!important` and check with `vitrine inspect` (I).
Gmail's big surfaces have only hashed class names (`.aAU`, `.bkK > .nH`, `.wl`, `.yO`, `.aKh`, `.Nt`). Prefer tokens.
Raw: [`bonus-whatsapp-discord-slack-gmail.txt`](tokens/bonus-whatsapp-discord-slack-gmail.txt), [`catppuccin-google-calendar-m3.less.txt`](tokens/catppuccin-google-calendar-m3.less.txt).

## 8. WhatsApp Web, Discord, Slack (brief, S)

- **WhatsApp:** a legacy set (`--app-background`, `--panel-background`, `--incoming-background`, `--outgoing-background`, …) and WDS
  (`--WDS-surface-default`, `--WDS-background-wash-plain`, `--WDS-systems-chat-background-wallpaper`, `--WDS-systems-bubble-surface-incoming/outgoing`,
  `--WDS-accent`, …). Each WDS colour has an **`-RGB` twin** holding `r, g, b`, and both must be set. They are declared on `.app-wrapper-web` (on `<html>`) and `.color-refresh`.
- **Discord:** an elevation ladder: `--background-base-lowest` (rails), `--background-base-lower` (chat), `--background-base-low`,
  `--background-surface-high/-higher/-highest`, `--background-mod-*`, `--chat-background`, `--brand-500`. `--background-primary/secondary/tertiary`
  are gone from current builds (S, omarchy, 2026-08). Declared on `:root, .theme-dark, .theme-light`.
- **Slack:** `--sk_*` (bare `r, g, b` triplets), `--sk_*_solid` (pre-composited against #1a1d21), `--dt_color-*` (real colours), and
  `--dt_color-theme-*` (61 tokens re-declared per `.sk-client-theme--*` subtree). Slack writes some vars and backgrounds **inline**.

---

## 9. Making surfaces translucent: strategy (I, synthesised from the above)

1. **Token-level first.** Set the canvas-level tokens to the outermost glass alpha:
   Fluent `--colorNeutralBackground3/4/5`, Teams `--backgroundCanvas`/`--colorDefaultBackground7`, OWA `--neutralSecondarySurface`/`--neutralTertiarySurface`/`--headerBackground*`,
   Messages `--body-bg-color`/`--mat-sys-surface-container*`, GM3 `--gm3-sys-color-surface-container*`/`-background`. Set raised tokens
   (Fluent `--colorNeutralBackground1`, `--colorNeutralCardBackground`, `--mat-sys-surface`) to a higher alpha so text stays legible. This matches
   `ThemeSettings.opacity`, where inner layers are more opaque.
2. **Then neutralise the painters that stack.** `html, body`, the app root, and every `[class*="fui-FluentProvider"]` root
   (they paint Background1) get `background: transparent`. Otherwise translucent layers multiply.
3. **Keep popovers and dialogs more opaque** (`.fui-MenuPopover`, `.fui-PopoverSurface`, `.fui-DialogSurface`, `[data-portal-node] …`, `mws-dialog`,
   `.cdk-overlay-pane`). The compositor blur only covers what is behind the *window*. An in-page `backdrop-filter: blur()` on popovers blurs the app
   content underneath, which Zen Internet uses for menus.
4. **Do not touch `--white`/`--black` on Outlook, or `constants-white/black` on Slack, globally.**
5. **Hover, pressed and selected** should be translucent state layers (onSurface @ 8/12%), so they read on glass. Solid Fluent steps (#f5f5f5) would punch opaque holes.

## 10. Open questions for `vitrine inspect`

- Teams: which views are iframes in 2026, and whether the high-contrast class is `theme-contrastV2`.
- Gmail and Calendar: the declaration selector for `--gm3-sys-color-*` and the dark-mode class.
- Messages: whether accounts get `gm3-bc25-active` or `material-next-msg`. Handle both.
- Outlook: whether `--colorNeutralBackgroundCanvas/Layout/Subtle` exist there too.
- React 19.1+ `useId` format (`«r0»`, `_r_0_`): class names change, but `[class*="fui-FluentProvider"]` still matches.
- Confirm that a `cssOrigin: 'user'` sheet with `!important` beats Fluent's runtime rule and inline `!important` in Electron's Chromium.

## 11. Sources and licenses

| Source | What | License | Status |
|---|---|---|---|
| npm `@fluentui/tokens@1.0.0-alpha.25`, `@fluentui/react-provider@9.22.24`, `@fluentui/react-utilities@9.27.1`, `@fluentui/react-portal@9.8.18`, `@fluentui/theme@2.7.4` (github.com/microsoft/fluentui) | v9 token names and values, provider DOM, v8 slots | MIT, © Microsoft | V |
| messages.google.com/web/authentication + gstatic `messagesweb` CSS/JS (build `mw.O7e4SB3rYms`, `slokkqcQFf4`) | `--mat-sys-*`, app and component vars | proprietary; names and values as facts only | V |
| accounts.google.com sign-in page | `--gm3-sys-color-*` | proprietary; facts only | V |
| [catppuccin/userstyles](https://github.com/catppuccin/userstyles) PR [#1979](https://github.com/catppuccin/userstyles/pull/1979) microsoft-teams (open), [#1938](https://github.com/catppuccin/userstyles/pull/1938) lib/fui.less (open), [#2187](https://github.com/catppuccin/userstyles/pull/2187) google-messages (closed), [#1667](https://github.com/catppuccin/userstyles/pull/1667) google-calendar (open), branch `feat/m3-lib`; main `styles/gmail`, `whatsapp-web`, `microsoft-word` | Teams, Messages, Calendar, M3 and Fluent mappings | MIT, © 2021 Catppuccin | S |
| Catppuccin repo check (2026-11-26) | **No** `outlook`, `teams`, `google-messages`, `google-calendar`, `discord` or `slack` style on main. `gmail`, `whatsapp-web`, `google-drive`, `microsoft-word` exist | — | V |
| [sameerasw/my-internet](https://github.com/sameerasw/my-internet) (Zen Internet) | transparency CSS for Outlook, Teams, Messages, Gmail, Calendar, WhatsApp, Discord, Slack, cloud.microsoft | MIT, © 2025 Transparent Zen | S |
| [scottjones/omarchy-webapp-theme](https://github.com/scottjones/omarchy-webapp-theme) | Outlook, WhatsApp, Discord and Slack token packs from live-DOM audits (2026-08) | MIT, © 2026 Scott Jones | S |
| [ItsChrisHickman/themes-for-teams](https://github.com/ItsChrisHickman/themes-for-teams) | Teams v2 token and layout mapping | MIT, © 2025 Chris Hickman | S |
| userstyles.world [#22239](https://userstyles.world/style/22239) outlook-nord | OWA slots | MIT | S |
| userstyles.world #22168 Outlook: Dark Nord, #23506, #25421 (TL9 Teams background), #26163 (I hate MS teams v2) | OWA and Teams names, selectors | no license: **names and selectors cited as facts, no code copied** | S |
| [IsmaelMartinez/teams-for-linux](https://github.com/IsmaelMartinez/teams-for-linux) `app/customCSS`, issue #2267 | iframe injection, Trusted Types | GPL-3.0: facts only, no code copied | S |
| tomkoreny/home `docs/theming.md`, Maxim-Mazurok/teams-selected-messages-export `docs/findings.md` | Teams `<html>` theme classes, Trusted Types | no license: facts only | S |
| Electron docs (`webContents.insertCSS` `cssOrigin`; `WebFrameMain` has no `insertCSS`) | injection API | — | V |

The raw files in `tokens/` that copy code are excerpts of MIT-licensed sources and keep their copyright and licence notices. Everything else
is a list of names and values.
