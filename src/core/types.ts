/**
 * Shared contracts for Vitrine.
 *
 * Everything under src/core is pure TypeScript (Node built-ins only, never
 * `electron`), so it can be unit-tested with vitest and reused by the CLI,
 * which runs under plain Node as well as inside the Electron main process.
 */

export type Scheme = 'dark' | 'light';

/**
 * A normalised colour palette using Material 3 role names.
 * Every colour is an opaque CSS hex string `#rrggbb` (lower-case).
 * Transparency is applied later by the theme engine, never stored here.
 */
export interface Palette {
  scheme: Scheme;
  /** Where the palette came from, for `vitrine doctor`, e.g. "matugen:/home/u/.cache/matugen/colors.json". */
  source: string;

  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  secondary: string;
  onSecondary: string;
  secondaryContainer: string;
  onSecondaryContainer: string;
  tertiary: string;
  onTertiary: string;
  error: string;
  onError: string;

  background: string;
  onBackground: string;
  surface: string;
  onSurface: string;
  surfaceVariant: string;
  onSurfaceVariant: string;
  surfaceContainerLowest: string;
  surfaceContainerLow: string;
  surfaceContainer: string;
  surfaceContainerHigh: string;
  surfaceContainerHighest: string;

  outline: string;
  outlineVariant: string;
  inverseSurface: string;
  inverseOnSurface: string;
  shadow: string;
}

export type PaletteSourceKind =
  | 'auto' // try matugen → wallust → pywal → portal accent → builtin
  | 'matugen'
  | 'wallust'
  | 'pywal'
  | 'file' // ThemeSettings.file: a Vitrine palette JSON, or a CSS file of --vitrine-* / Material custom properties
  | 'portal' // xdg-desktop-portal accent colour + colour scheme, palette derived from the accent
  | 'builtin'; // ThemeSettings.fallback names one of the built-in palettes

export interface ThemeSettings {
  source: PaletteSourceKind;
  /** Path used by the 'file' source; `~` is expanded. */
  file?: string;
  /** Force a scheme, or follow the palette / portal. */
  scheme: Scheme | 'auto';
  /**
   * Opacity of the outermost glass layer, 0–1. 1 means fully opaque (transparency off).
   * Inner layers (sidebars, content panes, dialogs) are progressively more opaque so text stays legible.
   */
  opacity: number;
  /** Corner radius in px for cards, buttons and inputs inside pages. */
  radius: number;
  /** Optional UI font family override, e.g. "Inter". */
  font?: string;
  /** Optional monospace font family override. */
  monoFont?: string;
  /** Name of the built-in palette used when no source yields colours. */
  fallback: string;
  /** Re-theme live when the palette file changes. */
  watch: boolean;
}

/** Which design-system mapping turns the palette into site-specific CSS. */
export type AdapterId = 'fluent' | 'material' | 'generic' | 'none';

export interface NiriAppRules {
  /** Default column width as a proportion of the output width, 0–1. */
  columnWidth?: number;
  /** Named workspace to open on. */
  workspace?: string;
  /** Open as floating instead of tiled. */
  floating?: boolean;
  /** Per-app blur override (defaults to NiriSettings.blur). */
  blur?: boolean;
  /** Suggested keybind for `vitrine focus <id>`, e.g. "Mod+Shift+M". Emitted as a bind in the generated KDL. */
  bind?: string;
}

export interface AppSpec {
  /** Slug: lower-case letters, digits and dashes. Used in the Wayland app-id `vitrine-<id>`. */
  id: string;
  name: string;
  /** Start URL. */
  url: string;
  /**
   * Host patterns that count as "inside the app". Navigation to these stays in the window.
   * Supports exact hosts ("outlook.office.com") and wildcards ("*.office.com").
   */
  domains: string[];
  /** Hosts allowed to open in-app popup windows (SSO, OAuth, file pickers). */
  authDomains: string[];
  /**
   * Design-system mappings applied after the base glass CSS, in order.
   * Config accepts `adapter = "fluent"` or `adapter = ["fluent", "material"]`.
   * `[]` / `["none"]` means base CSS only.
   */
  adapters: AdapterId[];
  /** Extra user CSS files injected after the adapter CSS. `~` is expanded. */
  css: string[];
  /** Inline CSS injected last. */
  inlineCss?: string;
  /** Per-app override of ThemeSettings.opacity. */
  opacity?: number;
  /** Disable all theming for this app (keeps the site's own look, window stays opaque). */
  theming: boolean;
  /**
   * 'chrome' (default) strips Electron/Vitrine tokens from the UA so sites see plain Chrome.
   * 'electron' keeps Electron's UA. Any other string is used verbatim.
   */
  userAgent: string;
  /** Electron permission names granted without prompting, e.g. "notifications", "media", "display-capture". */
  permissions: string[];
  /** Show a StatusNotifierItem tray icon (Waybar etc.). */
  tray: boolean;
  /** Closing the window hides it instead of quitting (needs tray to get it back, or `vitrine focus`). */
  keepAlive: boolean;
  /** Regex (string form) with one capture group for the unread count, applied to the page title. */
  badgePattern?: string;
  /**
   * CSS selector of an element in the app's page that shows the unread count, for sites whose
   * title carries none (Outlook). Its text, or `badgeAttribute`, is parsed like a title (with
   * `badgePattern` when set). When the element is present it takes precedence over the title.
   */
  badgeSelector?: string;
  /** Attribute of the `badgeSelector` element to read instead of its text (e.g. "title"). */
  badgeAttribute?: string;
  /**
   * Regex (case-insensitive) for a page title that means the site has given up connecting
   * (Google Messages: "… - Not Connected"). While it matches and the site answers, Vitrine
   * reloads the page, waiting longer after each try. See core/offline.ts.
   */
  offlineTitle?: string;
  /** Path or URL of an icon. When absent, `vitrine install` fetches the site's manifest icon. */
  icon?: string;
  description?: string;
  /** freedesktop menu categories. */
  categories: string[];
  /** Default zoom factor. */
  zoom: number;
  /** Spellchecker languages; empty disables spellcheck. */
  spellcheck: string[];
  /** Brand colour used for the tray badge and the fallback accent. */
  themeColor?: string;
  niri: NiriAppRules;
}

/** A built-in preset: everything optional except identity. */
export type AppPreset = Partial<AppSpec> & Pick<AppSpec, 'id' | 'name' | 'url'>;

export interface NiriSettings {
  /** Corner radius used for geometry-corner-radius in generated window rules. */
  cornerRadius: number;
  blur: boolean;
  /** niri's xray mode (blur the wallpaper only, cheap). false = blur what's actually behind the window. */
  xray: boolean;
  /** Where `vitrine niri` writes the generated rules; included from the user's niri config. */
  rulesFile: string;
}

/** `[waybar]`: what `vitrine waybar` prints for a Waybar custom module. */
export interface WaybarSettings {
  /** Module text while something is unread. Placeholders: {total}, {apps}, {<id>}. */
  format: string;
  /** Module text when nothing is unread ("" hides the module in Waybar). Same placeholders. */
  formatIdle: string;
  /** Glyph per app id for {apps} (Pango markup allowed). Apps without one use a built-in glyph. */
  icons: Record<string, string>;
}

/** `[profiles.<name>]`: a set of apps that `vitrine up <name>` starts and `vitrine down <name>` quits. */
export interface ProfileSpec {
  /** Profile name (the table name): lower-case letters, digits and dashes. */
  name: string;
  /** App ids, launched in this order. Every id is a configured app. */
  apps: string[];
  /** Pause between two launches, in milliseconds. */
  delayMs: number;
  /** App to focus once everything is up. */
  focus?: string;
}

export interface VitrineConfig {
  theme: ThemeSettings;
  niri: NiriSettings;
  /** Fully resolved apps (presets merged with user overrides), keyed by id. */
  apps: Record<string, AppSpec>;
  waybar: WaybarSettings;
  /** Profiles keyed by name, in config order. */
  profiles: Record<string, ProfileSpec>;
  /** Path the config was loaded from, or undefined when using defaults only. */
  path?: string;
}

/** Input to a theme adapter. */
export interface ThemeContext {
  palette: Palette;
  /** Effective opacity for this app (app override ?? theme default), 0–1. */
  opacity: number;
  radius: number;
  font?: string;
  monoFont?: string;
  app: AppSpec;
}

export interface ThemeAdapter {
  id: AdapterId;
  /** One-line description for `vitrine doctor` / docs. */
  description: string;
  css(ctx: ThemeContext): string;
}

/** What to do with a navigation or window.open request. */
export type LinkDecision =
  | 'internal' // navigate in the same window
  | 'popup' // allow an in-app child window (auth flows)
  | 'external' // hand to the default browser via xdg-open
  | 'block';
