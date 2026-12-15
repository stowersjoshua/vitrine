/**
 * Fluent 2 adapter: Fluent UI React v9 tokens, plus the Outlook-on-the-web legacy slots and the
 * Teams v2 extras (see docs/research/design-tokens.md §1–§5).
 *
 * Fluent writes every token as a literal on each `.fui-FluentProvider…` element (and on portal
 * mount nodes), so the overrides target `:root, [class*="fui-FluentProvider"]`. Provider roots
 * paint `--colorNeutralBackground1`; they are made transparent so nested providers don't stack.
 *
 * Glass mapping (I = inferred, check with `vitrine inspect`):
 *   Background1/2/8, Card, Background3 (canvas / Outlook message list)  → glass-2 (content)
 *   Background4/5 (rails, header, deepest)                              → glass-1
 *   Teams --backgroundCanvas, Copilot Canvas/Layout/Subtle              → transparent (html paints glass-0)
 *   Background1/2/3/8/Card inside portals (menus, dialogs, popovers)    → glass-3
 * Colours follow the Fluent ladder → Material containers mapping of the research doc, which
 * runs differently in dark and light schemes.
 */
import type { ThemeContext } from '../types';
import { colorsFor, type Role, type RoleRef, type ThemeColors } from './glass';
import { joinCss, rule, type Decl } from './css';
import { clampRadius, monoFont, uiFont } from './base';
import {
  alias,
  clearBase,
  glassBase,
  interactive,
  resolveTable,
  solidBase,
  v,
  type Base,
  type Resolver,
  type TokenTable,
} from './tokens';

const sch = (dark: Role, light: Role): RoleRef => [dark, light];

// ---------------------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------------------

/** Every element Fluent (or Copilot) declares tokens on. */
export const FLUENT_TOKEN_HOSTS = [':root', '[class*="fui-FluentProvider"]', '[class*="fai-CopilotProvider"]'] as const;

/** Portal mount nodes (and providers inside them): menus, popovers, dialogs, tooltips. */
export const FLUENT_PORTAL_HOSTS = [
  '[data-portal-node][class*="fui-FluentProvider"]',
  '[data-portal-node] [class*="fui-FluentProvider"]',
] as const;

/** Provider roots that paint Background1 and would stack. `html` keeps glass-0. */
export const FLUENT_PROVIDER_ROOTS = [
  '[class*="fui-FluentProvider"]:not(html):not(body):not([data-portal-node])',
  '[class*="fai-CopilotProvider"]:not(html):not(body)',
] as const;

/** Big wrappers that paint an opaque page colour of their own (stable ids / data-tid). */
export const FLUENT_CLEAR_CONTAINERS = [
  'body',
  // Outlook
  '#appContainer',
  // Teams v2
  '#root',
  '[data-tid="experience-layout"]',
  '[data-tid="title-bar"]',
  '[data-tid="app-layout-area--header"]',
  '#loading-screen',
  '#pre-core-title-bar',
  // Copilot / *.cloud.microsoft
  '.fui-NavDrawer',
  '.fui-InlineDrawer',
] as const;

/** Floating surfaces painted explicitly (v9 classes, Fluent v8 classes in Outlook, Teams' Northstar dialogs). */
export const FLUENT_FLOATING = [
  '.fui-MenuPopover',
  '.fui-DialogSurface',
  '.fui-Listbox',
  '.ms-Callout-main',
  '.ms-ContextualMenu',
  '.ms-Dialog-main',
  '.ms-Panel-main',
  '.ui-dialog',
] as const;

/** Outlook regions where `--white` is the page colour (rows, cards). */
export const OUTLOOK_REGIONS = [
  '[data-app-section="MessageList"]',
  '[data-app-section="NavigationPane"]',
  '[data-app-section="Ribbon"]',
  '[data-app-section="MailReadCompose"]',
  '[data-app-section="ConversationContainer"]',
  '[data-app-section="CalendarModule"]',
  '[data-app-section="CalendarModuleSurface"]',
  '[data-app-section="CalendarSurfaceNavigationToolbar"]',
  '[data-app-section^="Surface_"]',
  '[data-app-section^="calendar-view"]',
] as const;

/**
 * Message text in Outlook: a received mail, and the compose editor. Mail is written for white
 * paper (black text, set inline), so on dark glass it is shown inverted with its hues kept.
 * Display only: the mail's own HTML, and so what recipients get, is untouched.
 */
export const OUTLOOK_MAIL_BODY = [
  '[id^="UniqueMessageBody"]',
  '[id^="editorParent"] [role="textbox"][contenteditable="true"]',
] as const;
/** Pictures inside it are inverted back. */
const OUTLOOK_MAIL_MEDIA = OUTLOOK_MAIL_BODY.flatMap((b) => ['img', 'video', 'canvas', 'svg image'].map((m) => `${b} ${m}`));
/** Text variables Outlook's own elements use inside a mail: paper colours, since they get inverted too. */
const OUTLOOK_MAIL_INK = ['--neutralPrimary', '--neutralDark', '--neutralSecondary', '--colorNeutralForeground1', '--colorNeutralForeground2', '--colorNeutralForeground3'] as const;

/**
 * Outlook's KeyTips (the access-key letters shown after pressing Alt): a Fluent v8 Callout
 * holding `container-N > span.root-N`, with no stable class of its own. They paint the letter in
 * --neutralLight on --neutralDark, and --neutralLight is a translucent state layer here, so the
 * letters vanished. They are drawn as small inverse chips, like tooltips.
 * Ribbon dropdown menus ("New event ▾") are Callouts holding a lone `container-N` too (the
 * `role="menu"` list), so the box is matched only when its sole child is the letter.
 */
const KEYTIP_LETTER = 'span[class^="root-"]:only-child';
export const OUTLOOK_KEYTIP_BOX = `.ms-Callout-main > [class^="container-"]:only-child:has(> ${KEYTIP_LETTER})`;
export const OUTLOOK_KEYTIP = `.ms-Callout-main > [class^="container-"]:only-child > ${KEYTIP_LETTER}`;

/**
 * Icons in the ribbon's dropdown menus ("New event ▾": Mail, Event): Fluent v8 menu items
 * holding a v9 font icon in a fixed #616161, made for a white menu and lost on dark glass.
 * They take the secondary text colour; an icon coloured inline (category tags) keeps its own.
 */
const OUTLOOK_RIBBON_MENU_ICON = '.ms-ContextualMenu-Callout [role^="menuitem"][data-unique-id^="Ribbon-"] i[data-icon-name]:not([style*="color"])';
export const OUTLOOK_RIBBON_MENU_ICONS = [OUTLOOK_RIBBON_MENU_ICON, `${OUTLOOK_RIBBON_MENU_ICON} .fui-Icon-font:not([style*="color"])`] as const;

/**
 * The notice bars above a meeting message ("… updated the meeting time", "You accepted"): Fluent
 * MessageBars whose light grey background and borders Outlook sets inline, under the theme's
 * light text. Matched on that inline colour so coloured (warning, error) bars keep theirs.
 */
export const OUTLOOK_GREY_INFO_BAR = '.fui-MessageBar[style*="background-color: rgb(245, 245, 245)"]';

/**
 * The Microsoft 365 suite header (Outlook's top bar: app launcher, search, My Day, settings,
 * account). It injects its own theme stylesheet with the header colour baked into class rules
 * (`.o365cs-base .o365sx-button { background-color: rgb(15, 108, 189) }`), so the --header*
 * tokens never reach it; these selectors repaint it the way those tokens would.
 */
export const SUITE_HEADER = '.o365sx-navbar';
export const SUITE_HEADER_CLEAR = [
  '.o365cs-base .o365sx-button',
  '.o365cs-base .o365sx-appName',
  '.o365cs-base .o365sx-appName:visited',
] as const;
export const SUITE_HEADER_HOVER = [
  '.o365cs-base .o365sx-button:hover',
  '.o365cs-base .o365sx-button:active',
  '.o365cs-base .o365sx-button:focus-visible',
] as const;
/** The search box inside it (`#searchBoxId-Mail`, `-Calendar`…), which paints `--white` there. */
export const SUITE_HEADER_SEARCH = '.o365sx-navbar [id^="searchBoxId"]';

// ---------------------------------------------------------------------------------------
// The background ladder
// ---------------------------------------------------------------------------------------

/** Fluent background → (glass level, palette colour). */
export const LADDER = {
  bg1: glassBase(2, sch('surfaceContainerHigh', 'surfaceContainerLowest')),
  bg2: glassBase(2, sch('surfaceContainer', 'surfaceContainerLow')),
  bg3: glassBase(2, sch('surfaceContainerLow', 'surfaceContainer')),
  bg4: glassBase(1, sch('surfaceContainerLowest', 'surfaceContainerHigh')),
  bg5: glassBase(1, sch('surfaceDeep', 'surfaceContainerHighest')),
  bg6: solidBase(sch('surfaceContainerHighest', 'surfaceVariant')),
  bg8: glassBase(2, sch('surfaceContainerHigh', 'surfaceContainerLowest')),
  card: glassBase(2, sch('surfaceContainerHigh', 'surfaceContainerLow')),
  /** Teams' chat-list column. */
  default7: glassBase(1, sch('surfaceContainer', 'surfaceContainerLow')),
} as const satisfies Record<string, Base>;

/** The same colours one level up, for portals. */
const floating = (b: Base): Base => (b.kind === 'glass' ? glassBase(3, b.ref) : b);

function backgrounds(map: (b: Base) => Base): TokenTable {
  return [
    ...interactive('--colorNeutralBackground1', map(LADDER.bg1)),
    ...interactive('--colorNeutralBackground2', map(LADDER.bg2)),
    ...interactive('--colorNeutralBackground3', map(LADDER.bg3)),
    ...interactive('--colorNeutralBackground4', map(LADDER.bg4)),
    ...interactive('--colorNeutralBackground5', map(LADDER.bg5)),
    ['--colorNeutralBackground8', v.base(map(LADDER.bg8))],
    ...interactive('--colorNeutralCardBackground', map(LADDER.card), { states: ['Hover', 'Pressed', 'Selected', 'Disabled'] }),
  ];
}

// ---------------------------------------------------------------------------------------
// Fluent v9 token tables
// ---------------------------------------------------------------------------------------

const brandBase = solidBase('primary');
const fg2: Resolver = v.mix('onSurface', 'onSurfaceVariant', 0.45);
const brandPressed: Resolver = v.mix('primary', 'onSurface', 0.2);

/** Neutral backgrounds outside portals, plus the non-ladder background tokens. */
export const FLUENT_BACKGROUNDS: TokenTable = [
  ...backgrounds((b) => b),
  ['--colorNeutralBackground6', v.base(LADDER.bg6)],
  ...interactive('--colorNeutralBackground7', clearBase, { states: ['Hover', 'Pressed'] }),
  ['--colorNeutralBackground7Selected', v.clear()],
  ['--colorNeutralBackgroundAlpha', v.alpha('surface', 0.5)],
  ['--colorNeutralBackgroundAlpha2', v.alpha('surface', 0.75)],
  ...interactive('--colorNeutralBackgroundInverted', solidBase('inverseSurface'), { layer: 'inverseOnSurface' }),
  ['--colorNeutralBackgroundStatic', v.role('inverseSurface')],
  ['--colorNeutralBackgroundDisabled', v.alpha('onSurface', 0.06)],
  ['--colorNeutralBackgroundDisabled2', v.alpha('onSurface', 0.04)],
  ['--colorNeutralBackgroundInvertedDisabled', v.alpha('inverseOnSurface', 0.1)],
  ['--colorNeutralStencil1', v.role('surfaceContainerHighest')],
  ['--colorNeutralStencil2', v.role('surfaceContainerHigh')],
  ['--colorNeutralStencil1Alpha', v.alpha('onSurface', 0.1)],
  ['--colorNeutralStencil2Alpha', v.alpha('onSurface', 0.05)],
  ['--colorBackgroundOverlay', v.alphaBy('scrim', 0.5, 0.4)],
  ['--colorScrollbarOverlay', v.alpha('onSurfaceVariant', 0.5)],
  // Subtle: transparent at rest, state layers on interaction (the main hover/press fills).
  ...interactive('--colorSubtleBackground', clearBase),
  // Controls on brand fills; Outlook's app rail re-declares these (its "selected" tile was cyan).
  ['--colorSubtleBackgroundLightAlphaHover', v.state(clearBase, 0.08)],
  ['--colorSubtleBackgroundLightAlphaPressed', v.state(clearBase, 0.12)],
  ['--colorSubtleBackgroundLightAlphaSelected', v.state(clearBase, 0.1)],
  ...alias(
    [
      '--colorTransparentBackground',
      '--colorTransparentBackgroundHover',
      '--colorTransparentBackgroundPressed',
      '--colorTransparentBackgroundSelected',
    ],
    v.clear(),
  ),
  // Brand fills.
  ...interactive('--colorBrandBackground', brandBase, { layer: 'onPrimary' }),
  ...interactive('--colorCompoundBrandBackground', brandBase, { layer: 'onPrimary', states: ['Hover', 'Pressed'] }),
  ['--colorBrandBackgroundStatic', v.role('primary')],
  ['--colorBrandBackground3Static', v.mix('primary', 'black', 0.25)],
  ['--colorBrandBackground4Static', v.mix('primary', 'black', 0.45)],
  ...interactive('--colorBrandBackground2', solidBase('primaryContainer'), {
    layer: 'onPrimaryContainer',
    states: ['Hover', 'Pressed'],
  }),
  ...interactive('--colorBrandBackgroundInverted', solidBase('onPrimary'), { layer: 'primary' }),
];

/** The same ladder tokens one level up, declared on portal mount nodes. */
export const FLUENT_PORTAL_BACKGROUNDS: TokenTable = backgrounds(floating);

export const FLUENT_FOREGROUNDS: TokenTable = [
  ...alias(
    ['--colorNeutralForeground1', '--colorNeutralForeground1Hover', '--colorNeutralForeground1Pressed', '--colorNeutralForeground1Selected'],
    v.role('onSurface'),
  ),
  ['--colorNeutralForeground2', fg2],
  ...alias(['--colorNeutralForeground2Hover', '--colorNeutralForeground2Pressed', '--colorNeutralForeground2Selected'], v.role('onSurface')),
  ...alias(['--colorNeutralForeground2BrandHover', '--colorNeutralForeground2BrandSelected'], v.role('primary')),
  ['--colorNeutralForeground2BrandPressed', brandPressed],
  ['--colorNeutralForeground3', v.role('onSurfaceVariant')],
  ...alias(['--colorNeutralForeground3Hover', '--colorNeutralForeground3Pressed', '--colorNeutralForeground3Selected'], fg2),
  ...alias(['--colorNeutralForeground3BrandHover', '--colorNeutralForeground3BrandSelected'], v.role('primary')),
  ['--colorNeutralForeground3BrandPressed', brandPressed],
  ['--colorNeutralForeground4', v.readable(v.mix('onSurfaceVariant', 'outline', 0.5), 'surface', 4.5)],
  ['--colorNeutralForeground5', v.role('onSurfaceVariant')],
  ...alias(['--colorNeutralForeground5Hover', '--colorNeutralForeground5Pressed', '--colorNeutralForeground5Selected'], fg2),
  ['--colorNeutralForegroundDisabled', v.alpha('onSurface', 0.38)],
  ...alias(['--colorBrandForegroundLink', '--colorBrandForegroundLinkSelected'], v.role('link')),
  ['--colorBrandForegroundLinkHover', v.mix('link', 'onSurface', 0.15)],
  ['--colorBrandForegroundLinkPressed', v.mix('link', 'onSurface', 0.3)],
  ['--colorNeutralForeground2Link', fg2],
  ...alias(
    ['--colorNeutralForeground2LinkHover', '--colorNeutralForeground2LinkPressed', '--colorNeutralForeground2LinkSelected'],
    v.role('onSurface'),
  ),
  ['--colorCompoundBrandForeground1', v.role('primary')],
  ['--colorCompoundBrandForeground1Hover', v.mix('primary', 'onSurface', 0.12)],
  ['--colorCompoundBrandForeground1Pressed', v.mix('primary', 'onSurface', 0.24)],
  ['--colorNeutralForegroundOnBrand', v.role('onPrimary')],
  ...alias(
    [
      '--colorNeutralForegroundInverted',
      '--colorNeutralForegroundInvertedHover',
      '--colorNeutralForegroundInvertedPressed',
      '--colorNeutralForegroundInvertedSelected',
      '--colorNeutralForegroundInverted2',
      '--colorNeutralForegroundStaticInverted',
      '--colorNeutralForegroundInvertedLink',
      '--colorNeutralForegroundInvertedLinkHover',
      '--colorNeutralForegroundInvertedLinkPressed',
      '--colorNeutralForegroundInvertedLinkSelected',
    ],
    v.role('inverseOnSurface'),
  ),
  ['--colorNeutralForegroundInvertedDisabled', v.alpha('inverseOnSurface', 0.4)],
  ['--colorBrandForeground1', v.role('primary')],
  ['--colorBrandForeground2', v.mix('primary', 'onPrimaryContainer', 0.5)],
  ['--colorBrandForeground2Hover', v.mix('primary', 'onPrimaryContainer', 0.7)],
  ['--colorBrandForeground2Pressed', v.role('onPrimaryContainer')],
  ...alias(['--colorBrandForegroundInverted', '--colorBrandForegroundInvertedHover'], v.role('inversePrimary')),
  ['--colorBrandForegroundInvertedPressed', v.mix('inversePrimary', 'inverseOnSurface', 0.2)],
  ...alias(['--colorBrandForegroundOnLight', '--colorBrandForegroundOnLightSelected'], v.role(sch('inversePrimary', 'primary'))),
  ['--colorBrandForegroundOnLightHover', v.mix(sch('inversePrimary', 'primary'), 'black', 0.12)],
  ['--colorBrandForegroundOnLightPressed', v.mix(sch('inversePrimary', 'primary'), 'black', 0.25)],
];

export const FLUENT_STROKES: TokenTable = [
  ['--colorNeutralStrokeAccessible', v.role('outline')],
  ['--colorNeutralStrokeAccessibleHover', v.mix('outline', 'onSurface', 0.2)],
  ['--colorNeutralStrokeAccessiblePressed', v.mix('outline', 'onSurface', 0.35)],
  ['--colorNeutralStrokeAccessibleSelected', v.role('primary')],
  ['--colorNeutralStroke1', v.role('outlineVariant')],
  ['--colorNeutralStroke1Hover', v.mix('outlineVariant', 'outline', 0.35)],
  ['--colorNeutralStroke1Pressed', v.mix('outlineVariant', 'outline', 0.55)],
  ['--colorNeutralStroke1Selected', v.mix('outlineVariant', 'outline', 0.45)],
  ['--colorNeutralStroke2', v.alpha('outlineVariant', 0.75)],
  ['--colorNeutralStroke3', v.alpha('outlineVariant', 0.5)],
  ...alias(['--colorNeutralStroke4', '--colorNeutralStroke4Selected'], v.alpha('outlineVariant', 0.6)),
  ['--colorNeutralStroke4Hover', v.alpha('outlineVariant', 0.8)],
  ['--colorNeutralStroke4Pressed', v.alpha('outlineVariant', 0.95)],
  ['--colorNeutralStrokeSubtle', v.alpha('outlineVariant', 0.5)],
  ['--colorNeutralStrokeOnBrand', v.role('surface')],
  ...alias(
    ['--colorNeutralStrokeOnBrand2', '--colorNeutralStrokeOnBrand2Hover', '--colorNeutralStrokeOnBrand2Pressed', '--colorNeutralStrokeOnBrand2Selected'],
    v.role('onPrimary'),
  ),
  ['--colorBrandStroke1', v.role('primary')],
  ...alias(['--colorBrandStroke2', '--colorBrandStroke2Contrast'], v.role('primaryContainer')),
  ['--colorBrandStroke2Hover', v.mix('primaryContainer', 'primary', 0.35)],
  ['--colorBrandStroke2Pressed', v.role('primary')],
  ['--colorCompoundBrandStroke', v.role('primary')],
  ['--colorCompoundBrandStrokeHover', v.mix('primary', 'onSurface', 0.12)],
  ['--colorCompoundBrandStrokePressed', v.mix('primary', 'onSurface', 0.24)],
  ['--colorNeutralStrokeDisabled', v.alpha('onSurface', 0.12)],
  ['--colorNeutralStrokeDisabled2', v.alpha('onSurface', 0.08)],
  ['--colorNeutralStrokeInvertedDisabled', v.alpha('inverseOnSurface', 0.4)],
  ['--colorNeutralStrokeAlpha', v.alpha('onSurface', 0.08)],
  ['--colorStrokeFocus1', v.role('surface')],
  ['--colorStrokeFocus2', v.role('primary')],
];

/** A Fluent red family (status Danger, or the Red persona palette) mapped onto the error roles. */
function errorFamily(prefix: string): TokenTable {
  return [
    [`${prefix}Background1`, v.role('errorContainer')],
    [`${prefix}Background2`, v.mix('errorContainer', 'error', 0.35)],
    // Background3 carries colorNeutralForegroundOnBrand text, so it shares primary's tone (error).
    ...interactive(`${prefix}Background3`, solidBase('error'), { layer: 'onError', states: ['Hover', 'Pressed'] }),
    ...alias([`${prefix}Foreground1`, `${prefix}Foreground3`, `${prefix}BorderActive`, `${prefix}Border2`], v.readable('error', 'surface', 4.5)),
    [`${prefix}Foreground2`, v.role('onErrorContainer')],
    [`${prefix}ForegroundInverted`, v.role('inverseError')],
    [`${prefix}Border1`, v.mix('errorContainer', 'error', 0.4)],
  ];
}

/**
 * Danger and the Red persona set map to the palette's error roles. Success, Warning and the
 * other 140 `--colorPalette*` avatar / label colours keep Fluent's own values.
 */
export const FLUENT_STATUS: TokenTable = [...errorFamily('--colorStatusDanger'), ...errorFamily('--colorPaletteRed')];

/** Shadow alphas (ambient, key) from Fluent's light and dark themes. */
const SHADOW_ALPHA = {
  normal: { dark: [0.24, 0.28], light: [0.12, 0.14] },
  lighter: { dark: [0.12, 0.14], light: [0.06, 0.07] },
  darker: { dark: [0.4, 0.48], light: [0.2, 0.24] },
  brand: { dark: [0.3, 0.25], light: [0.3, 0.25] },
} as const;

/** Composite shadow geometry: [ambient blur, key offset-y, key blur]. */
const SHADOW_GEOMETRY: Record<string, readonly [string, string]> = {
  '2': ['0 0 2px', '0 1px 2px'],
  '4': ['0 0 2px', '0 2px 4px'],
  '8': ['0 0 2px', '0 4px 8px'],
  '16': ['0 0 2px', '0 8px 16px'],
  '28': ['0 0 8px', '0 14px 28px'],
  '64': ['0 0 8px', '0 32px 64px'],
};

export function fluentShadows(c: ThemeColors): Decl[] {
  const pick = (k: keyof typeof SHADOW_ALPHA): readonly [number, number] => SHADOW_ALPHA[k][c.dark ? 'dark' : 'light'];
  const [amb, key] = pick('normal');
  const [ambL, keyL] = pick('lighter');
  const [ambD, keyD] = pick('darker');
  const [ambB, keyB] = pick('brand');
  const a = (x: number): string => c.alpha('shadow', x);
  const decls: Decl[] = [
    ['--colorNeutralShadowAmbient', a(amb)],
    ['--colorNeutralShadowKey', a(key)],
    ['--colorNeutralShadowAmbientLighter', a(ambL)],
    ['--colorNeutralShadowKeyLighter', a(keyL)],
    ['--colorNeutralShadowAmbientDarker', a(ambD)],
    ['--colorNeutralShadowKeyDarker', a(keyD)],
    ['--colorBrandShadowAmbient', a(ambB)],
    ['--colorBrandShadowKey', a(keyB)],
  ];
  // FluentProvider writes these pre-resolved, so they must be rebuilt rather than inherited.
  for (const [n, [g1, g2]] of Object.entries(SHADOW_GEOMETRY)) {
    decls.push([`--shadow${n}`, `${g1} ${a(amb)}, ${g2} ${a(key)}`]);
    decls.push([`--shadow${n}Brand`, `${g1} ${a(ambB)}, ${g2} ${a(keyB)}`]);
  }
  return decls;
}

// ---------------------------------------------------------------------------------------
// Teams v2 extras and CKEditor (Teams' compose box)
// ---------------------------------------------------------------------------------------

export const TEAMS_TOKENS: TokenTable = [
  ['--colorDefaultBackground1', v.base(LADDER.bg1)],
  ['--colorDefaultBackground2', v.base(LADDER.bg2)],
  ['--colorDefaultBackground3', v.base(LADDER.bg3)],
  ['--colorDefaultBackground4', v.base(LADDER.bg4)],
  ['--colorDefaultBackground5', v.base(LADDER.bg5)],
  ['--colorDefaultBackground6', v.base(LADDER.bg6)],
  ['--colorDefaultBackground7', v.base(LADDER.default7)],
  ['--backgroundCanvas', v.clear()],
  ['--colorNeutralBackgroundCanvas', v.clear()],
  ['--colorNeutralBackgroundLayout', v.clear()],
  ['--colorNeutralBackgroundSubtle', v.clear()],
  ['--colorTeamsBrand1Hover', v.state(brandBase, 0.08, 'onPrimary')],
  ['--colorTeamsBrand1Pressed', v.state(brandBase, 0.12, 'onPrimary')],
  ['--colorTeamsBrand1Selected', v.state(brandBase, 0.1, 'onPrimary')],
  ['--colorAvatar', v.role('onPrimaryContainer')],
  ['--colorAvatarBackground', v.role('primaryContainer')],
  ['--chatThemeMyBubbleBackground', v.glass(3, 'primaryContainer')],
  ['--colorTeamsNeutralStrokeSubtleAlpha', v.alpha('outlineVariant', 0.5)],
  // Copilot / composite button glows: primary, primary, tertiary, secondary.
  ...glows('--colorTeamsButtonCompositeHoverShadow', [0.05, 0.08, 0.08, 0.08]),
  ...glows('--colorTeamsButtonCompositeFocusShadow', [0.1, 0.15, 0.1, 0.1]),
  ...glows('--colorTeamsCompositeHoverShadow', [0.1, 0.06, 0.1, 0.05]),
  ...glows('--colorTeamsCompositeActiveShadow', [0.2, 0.12, 0.2, 0.2]),
];

function glows(prefix: string, alphas: readonly [number, number, number, number]): TokenTable {
  const roles = ['primary', 'primary', 'tertiary', 'secondary'] as const;
  return alphas.map((a, i) => [`${prefix}${i + 1}`, v.alpha(roles[i]!, a)] as const);
}

const floatingSurface: Resolver = v.glass(3, sch('surfaceContainerHigh', 'surfaceContainerLowest'));

/**
 * CKEditor 5 (Teams' compose box). The base-* names are seen in Teams styles; the
 * toolbar/panel/input/list names are CKEditor 5 lark-theme globals (I for Teams).
 */
export const CKEDITOR_TOKENS: TokenTable = [
  ['--ck-color-base-background', v.clear()],
  ['--ck-color-base-foreground', floatingSurface],
  ['--ck-color-base-border', v.role('outlineVariant')],
  ...alias(['--ck-color-base-text', '--ck-color-text', '--ck-color-input-text'], v.role('onSurface')),
  ...alias(['--ck-color-base-focus', '--ck-color-focus-border', '--ck-color-base-active', '--ck-color-link-default'], v.role('primary')),
  ['--ck-color-base-active-focus', v.mix('primary', 'onSurface', 0.15)],
  ['--ck-color-base-error', v.role('error')],
  ['--ck-color-focus-outer-shadow', v.alpha('primary', 0.3)],
  ['--ck-color-focus-disabled-shadow', v.alpha('primary', 0.3)],
  ['--ck-color-focus-error-shadow', v.alpha('error', 0.3)],
  ['--ck-color-shadow-drop', v.alpha('shadow', 0.15)],
  ['--ck-color-shadow-drop-active', v.alpha('shadow', 0.2)],
  ['--ck-color-shadow-inner', v.alpha('shadow', 0.1)],
  ['--ck-color-engine-placeholder-text', v.role('onSurfaceVariant')],
  ['--ck-color-link-selected-background', v.alpha('primary', 0.1)],
  ...alias(['--ck-color-toolbar-background', '--ck-color-dropdown-panel-background', '--ck-color-panel-background', '--ck-color-list-background'], floatingSurface),
  ...alias(['--ck-color-toolbar-border', '--ck-color-dropdown-panel-border', '--ck-color-panel-border', '--ck-color-input-border'], v.role('outlineVariant')),
  ['--ck-color-input-background', v.clear()],
  ...alias(['--ck-color-list-button-hover-background', '--ck-color-button-default-hover-background'], v.alpha('onSurface', 0.08)),
  ...alias(['--ck-color-list-button-on-background', '--ck-color-button-on-background'], v.role('primaryContainer')),
  ...alias(['--ck-color-list-button-on-text', '--ck-color-button-on-color'], v.role('onPrimaryContainer')),
  ['--ck-color-tooltip-background', v.role('inverseSurface')],
  ['--ck-color-tooltip-text', v.role('inverseOnSurface')],
  ['--ck-color-mention-background', v.alpha('primary', 0.16)],
  ['--ck-color-mention-text', v.role('primary')],
];

// ---------------------------------------------------------------------------------------
// Outlook on the web: legacy OWA / Fluent v8 slots on :root. Never --white / --black there.
// ---------------------------------------------------------------------------------------

const outlookHover: Resolver = v.state(clearBase, 0.08);

export const OUTLOOK_TOKENS: TokenTable = [
  ['--neutralPrimarySurface', v.base(LADDER.bg1)],
  ['--neutralSecondarySurface', v.base(LADDER.bg3)],
  ['--neutralTertiarySurface', v.base(LADDER.bg4)],
  ...alias(['--headerBackground', '--headerBackgroundSearch'], v.base(LADDER.bg4)),
  // Buttons sit on the header: clear at rest, or each would add another layer.
  ...alias(['--headerButtonsBackground', '--headerButtonsBackgroundSearch'], v.clear()),
  ...alias(['--headerButtonsBackgroundHover', '--headerButtonsBackgroundSearchHover', '--headerSearchFiltersHover'], outlookHover),
  ...alias(['--headerTextIcons', '--headerBrandText', '--headerSearchIcon'], v.role('onSurface')),
  ['--headerSearchBoxBackground', v.glass(2, sch('surfaceContainerHighest', 'surfaceContainerLowest'))],
  ...alias(['--headerSearchBoxIcon', '--headerSearchPlaceholderText'], v.role('onSurfaceVariant')),
  ...alias(['--headerSearchButtonBackground', '--headerSearchFilters', '--headerBadgeBackground'], v.role('primary')),
  ['--headerSearchButtonBackgroundHover', v.state(brandBase, 0.08, 'onPrimary')],
  ...alias(['--headerSearchButtonIcon', '--headerBadgeText'], v.role('onPrimary')),
  // Office (v8) palette slots.
  ['--themePrimary', v.role('primary')],
  ['--themeSecondary', v.mix('primary', 'surface', 0.15)],
  ['--themeTertiary', v.mix('primary', 'surface', 0.4)],
  ['--themeDarkAlt', v.mix('primary', 'onSurface', 0.1)],
  ['--themeDark', v.mix('primary', 'onSurface', 0.2)],
  ['--themeDarker', v.mix('primary', 'onSurface', 0.35)],
  ['--themeLight', v.alpha('primary', 0.3)],
  ['--themeLighter', v.alpha('primary', 0.18)],
  ['--themeLighterAlt', v.alpha('primary', 0.08)],
  ['--themeSecondarySurfaceSelected', v.alpha('primary', 0.18)],
  ['--neutralLighterAlt', v.alpha('onSurface', 0.04)],
  ['--neutralLighter', v.alpha('onSurface', 0.06)],
  ['--neutralLight', v.alpha('onSurface', 0.12)],
  ['--neutralQuaternaryAlt', v.role('outlineVariant')],
  ['--neutralQuaternary', v.mix('outlineVariant', 'outline', 0.2)],
  ['--neutralTertiaryAlt', v.mix('outlineVariant', 'outline', 0.4)],
  ['--neutralTertiary', v.role('outline')],
  ['--neutralSecondaryAlt', v.mix('outline', 'onSurfaceVariant', 0.5)],
  ['--neutralSecondary', v.role('onSurfaceVariant')],
  ['--neutralPrimaryAlt', v.mix('onSurfaceVariant', 'onSurface', 0.6)],
  ...alias(['--neutralPrimary', '--neutralDark'], v.role('onSurface')),
  // Message body / compose sit on the reading pane, which is already glass.
  ...alias(['--richUserContentBackground', '--composeNeutralBackground', '--composeNeutralLighterBackground'], v.clear()),
  ['--readingPaneCardBorder', v.role('outlineVariant')],
  ['--readingPaneCardFocusBorder', v.role('primary')],
];

// ---------------------------------------------------------------------------------------
// Fonts and radius
// ---------------------------------------------------------------------------------------

/** Fluent radius tokens as multiples of ThemeSettings.radius (8 reproduces Fluent's defaults). */
export const FLUENT_RADIUS_SCALE: Readonly<Record<string, number>> = {
  '--borderRadiusSmall': 0.25,
  '--borderRadiusMedium': 0.5,
  '--borderRadiusLarge': 0.75,
  '--borderRadiusXLarge': 1,
  '--borderRadius2XLarge': 1.5,
  '--borderRadius3XLarge': 2,
};

function fontAndRadius(ctx: ThemeContext): Decl[] {
  const r = clampRadius(ctx.radius);
  const decls: Decl[] = Object.entries(FLUENT_RADIUS_SCALE).map(([n, k]) => [n, `${Math.round(r * k)}px`] as const);
  const ui = uiFont(ctx);
  const mono = monoFont(ctx);
  if (ui) decls.push(['--fontFamilyBase', ui], ['--fontFamilyNumeric', ui]);
  if (mono) decls.push(['--fontFamilyMonospace', mono]);
  return decls;
}

// ---------------------------------------------------------------------------------------
// Assemble
// ---------------------------------------------------------------------------------------

export function fluentCss(ctx: ThemeContext): string {
  const c = colorsFor(ctx);
  const rowHover = v.state(clearBase, 0.08)(c);
  return joinCss([
    rule(FLUENT_TOKEN_HOSTS, [
      ...resolveTable(c, FLUENT_BACKGROUNDS),
      ...resolveTable(c, FLUENT_FOREGROUNDS),
      ...resolveTable(c, FLUENT_STROKES),
      ...resolveTable(c, FLUENT_STATUS),
      ...fluentShadows(c),
      ...resolveTable(c, TEAMS_TOKENS),
      ...resolveTable(c, OUTLOOK_TOKENS),
      ...fontAndRadius(ctx),
    ]),
    // Outlook resets whole panes (compose) to its light theme with `--x: var(--fallback-x)`.
    // Give the fallbacks the same values, or those panes are white under light text.
    rule(':root', resolveTable(c, OUTLOOK_TOKENS).map(([name, value]) => [name.replace(/^--/, '--fallback-'), value] as const)),
    // CKEditor declares its variables on :root.
    rule(':root', resolveTable(c, CKEDITOR_TOKENS)),
    rule(FLUENT_PORTAL_HOSTS, resolveTable(c, FLUENT_PORTAL_BACKGROUNDS)),
    rule(FLUENT_PROVIDER_ROOTS, [['background-color', 'transparent']]),
    rule(FLUENT_CLEAR_CONTAINERS, [
      ['background-color', 'transparent'],
      ['background-image', 'none'],
    ]),
    rule(FLUENT_FLOATING, [['background-color', c.glass(3, sch('surfaceContainerHigh', 'surfaceContainerLowest'))]]),
    // Outlook: --white is the page colour inside its regions (rows, cards); keep it a surface.
    rule(OUTLOOK_REGIONS, [
      ['--white', c.hex(sch('surfaceContainerHigh', 'surfaceContainerLowest'))],
      ['--fallback-white', c.hex(sch('surfaceContainerHigh', 'surfaceContainerLowest'))],
    ]),
    ...(c.dark
      ? [
          rule(OUTLOOK_MAIL_BODY, [
            ...OUTLOOK_MAIL_INK.map((name) => [name, '#1b1b1b'] as const),
            ['color-scheme', 'light'], // the browser's default link colour, for paper
            ['color', '#1b1b1b'],
            ['caret-color', '#000000'],
            ['background-color', 'transparent'],
            ['filter', 'invert(1) hue-rotate(180deg)'],
          ]),
          rule(OUTLOOK_MAIL_MEDIA, [['filter', 'invert(1) hue-rotate(180deg)']]),
        ]
      : []),
    // Outlook's message list: rows and the list itself paint --white; let the pane's glass show.
    rule(
      [
        '[data-app-section="MessageList"] [role="listbox"]',
        '[data-app-section="MessageList"] [role="grid"]',
        '[data-app-section="MessageList"] [role="option"]',
      ],
      [['background-color', 'transparent']],
    ),
    rule('[data-app-section="MessageList"] [role="option"]:hover', [['background-color', rowHover]]),
    rule('[data-app-section="MessageList"] [role="option"][aria-selected="true"]', [['background-color', c.alpha('primary', 0.16)]]),
    rule('.customScrollBar', [['scrollbar-width', 'thin']]),
    rule(OUTLOOK_KEYTIP_BOX, [['background-color', v.role('inverseSurface')(c)]]),
    rule(OUTLOOK_KEYTIP, [
      ['background-color', v.role('inverseSurface')(c)],
      ['color', v.role('inverseOnSurface')(c)],
    ]),
    rule(OUTLOOK_RIBBON_MENU_ICONS, [['color', fg2(c)]]),
    rule(OUTLOOK_GREY_INFO_BAR, [
      // The values of --colorNeutralBackground3 and --colorNeutralStroke2.
      ['background-color', v.base(LADDER.bg3)(c)],
      ['border-color', v.alpha('outlineVariant', 0.75)(c)],
    ]),
    // Microsoft 365 suite header: same values as the --header* tokens above.
    rule(SUITE_HEADER, [
      ['background-color', v.base(LADDER.bg4)(c)],
      ['background-image', 'none'],
    ]),
    rule(SUITE_HEADER_CLEAR, [
      ['background-color', 'transparent'],
      ['color', v.role('onSurface')(c)],
    ]),
    rule(SUITE_HEADER_HOVER, [['background-color', outlookHover(c)]]),
    rule(SUITE_HEADER_SEARCH, [['background-color', v.glass(2, sch('surfaceContainerHighest', 'surfaceContainerLowest'))(c)]]),
  ]);
}
