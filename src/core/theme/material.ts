/**
 * Material 3 / GM3 adapter: Google Messages (`--mat-sys-*` and Angular Material `--mat-*`
 * component tokens on `<body>`, plus per-component variables on the `mw-*` / `mws-*` host
 * elements), and the `--gm3-sys-color-*` / `--cal-sys-color-*` system colours of Gmail and
 * Calendar (see docs/research/design-tokens.md §6–§7).
 *
 * Messages declares its system tokens on `body.gm3-bc25-active` (or the legacy
 * `body.material-next-msg`) and each component declares its own variables on its host element,
 * so both are targeted directly; the user-origin `!important` wins over either.
 *
 * Glass mapping (I): surface, surface-container-lowest/high/highest, surface-bright → glass-2;
 * surface-container, -low, surface-dim → glass-1 (nav, page); background and the page colour
 * (`--body-bg-color`) → transparent; overlays (menus, dialogs, pickers) → glass-3.
 */
import type { ThemeContext } from '../types';
import { toRgbTriplet } from '../color';
import { colorsFor, type Role, type RoleRef, type ThemeColors } from './glass';
import { joinCss, rule, type Decl } from './css';
import { clampRadius, monoFont, uiFont } from './base';
import { resolveTable, v, type Resolver, type TokenTable } from './tokens';

const sch = (dark: Role, light: Role): RoleRef => [dark, light];

/** Floating surfaces (menus, dialogs, pickers). */
const floating: Resolver = v.glass(3);
const hover: Resolver = v.alpha('onSurface', 0.08);
const focus: Resolver = v.alpha('onSurface', 0.12);

// ---------------------------------------------------------------------------------------
// System colours: one table of M3 role suffixes, emitted under several prefixes
// ---------------------------------------------------------------------------------------

/** M3 role suffix → resolver. `paint` marks surface roles that become glass. */
export const M3_SYSTEM: TokenTable = [
  ['primary', v.role('primary')],
  ['on-primary', v.role('onPrimary')],
  ['primary-container', v.role('primaryContainer')],
  ['on-primary-container', v.role('onPrimaryContainer')],
  ['secondary', v.role('secondary')],
  ['on-secondary', v.role('onSecondary')],
  ['secondary-container', v.role('secondaryContainer')],
  ['on-secondary-container', v.role('onSecondaryContainer')],
  ['tertiary', v.role('tertiary')],
  ['on-tertiary', v.role('onTertiary')],
  ['tertiary-container', v.role('tertiaryContainer')],
  ['on-tertiary-container', v.role('onTertiaryContainer')],
  ['error', v.role('error')],
  ['on-error', v.role('onError')],
  ['error-container', v.role('errorContainer')],
  ['on-error-container', v.role('onErrorContainer')],
  ['background', v.clear()],
  ['on-background', v.role('onBackground')],
  ['surface', v.glass(2, 'surface')],
  ['on-surface', v.role('onSurface')],
  ['surface-variant', v.glass(2, 'surfaceVariant')],
  ['on-surface-variant', v.role('onSurfaceVariant')],
  ['surface-container-lowest', v.glass(2, 'surfaceContainerLowest')],
  ['surface-container-low', v.glass(1, 'surfaceContainerLow')],
  ['surface-container', v.glass(1, 'surfaceContainer')],
  ['surface-container-high', v.glass(2, 'surfaceContainerHigh')],
  ['surface-container-highest', v.glass(2, 'surfaceContainerHighest')],
  ['surface-dim', v.glass(1, 'surfaceDim')],
  ['surface-bright', v.glass(2, 'surfaceBright')],
  ['surface-tint', v.role('primary')],
  ['outline', v.role('outline')],
  ['outline-variant', v.role('outlineVariant')],
  ['inverse-surface', v.role('inverseSurface')],
  ['inverse-on-surface', v.role('inverseOnSurface')],
  ['inverse-primary', v.role('inversePrimary')],
  ['scrim', v.role('scrim')],
  ['shadow', v.role('shadow')],
  ['primary-fixed', v.role('primaryFixed')],
  ['primary-fixed-dim', v.role('primaryFixedDim')],
  ['on-primary-fixed', v.role('onPrimaryFixed')],
  ['on-primary-fixed-variant', v.role('onPrimaryFixedVariant')],
  ['secondary-fixed', v.role('secondaryFixed')],
  ['secondary-fixed-dim', v.role('secondaryFixedDim')],
  ['on-secondary-fixed', v.role('onSecondaryFixed')],
  ['on-secondary-fixed-variant', v.role('onSecondaryFixedVariant')],
  ['tertiary-fixed', v.role('tertiaryFixed')],
  ['tertiary-fixed-dim', v.role('tertiaryFixedDim')],
  ['on-tertiary-fixed', v.role('onTertiaryFixed')],
  ['on-tertiary-fixed-variant', v.role('onTertiaryFixedVariant')],
];

/** The surface roles, re-declared at glass-3 inside overlays. */
const SURFACE_SUFFIXES = new Set([
  'surface',
  'surface-variant',
  'surface-container-lowest',
  'surface-container-low',
  'surface-container',
  'surface-container-high',
  'surface-container-highest',
  'surface-dim',
  'surface-bright',
  'background',
]);

const SURFACE_ROLE: Record<string, Role> = {
  surface: 'surface',
  'surface-variant': 'surfaceVariant',
  'surface-container-lowest': 'surfaceContainerLowest',
  'surface-container-low': 'surfaceContainerLow',
  'surface-container': 'surfaceContainer',
  'surface-container-high': 'surfaceContainerHigh',
  'surface-container-highest': 'surfaceContainerHighest',
  'surface-dim': 'surfaceDim',
  'surface-bright': 'surfaceBright',
  background: 'surface',
};

/** Prefixes the system table is written under. `rgb` adds `-rgb` twins ("r, g, b") for the solid colour. */
export const M3_PREFIXES: readonly { prefix: string; rgb: boolean }[] = [
  { prefix: '--mat-sys-', rgb: false }, // Google Messages (Angular Material 3)
  { prefix: '--gm3-sys-color-', rgb: true }, // Gmail, Calendar, Google sign-in
  { prefix: '--cal-sys-color-', rgb: true }, // Calendar's parallel family (I)
];

function systemDecls(c: ThemeColors, opts: { floating: boolean }): Decl[] {
  const out: Decl[] = [];
  for (const { prefix, rgb } of M3_PREFIXES) {
    for (const [suffix, r] of M3_SYSTEM) {
      if (opts.floating && !SURFACE_SUFFIXES.has(suffix)) continue;
      const value = opts.floating ? c.glass(3, SURFACE_ROLE[suffix]) : r(c);
      out.push([`${prefix}${suffix}`, value]);
      if (rgb && !opts.floating) {
        const solid = SURFACE_ROLE[suffix] ? c.hex(SURFACE_ROLE[suffix]) : value;
        if (solid.startsWith('#')) out.push([`${prefix}${suffix}-rgb`, toRgbTriplet(solid)]);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Google Messages: app-level variables on <body>, Angular Material component tokens
// ---------------------------------------------------------------------------------------

export const MESSAGES_BODY: TokenTable = [
  ['--body-bg-color', v.clear()],
  ['--scroll-bar-bg-color', v.alpha('onSurfaceVariant', 0.45)],
  ['--focus-ring-color', v.role('primary')],
  ['--button-hover-bg-color', hover],
  ['--cdk-overlay-backdrop-bg-color', v.alpha('scrim', 0.5)],
  ['--dialog-bg-color', floating],
  // App-level names on <body> / body.dark-theme (smoke-test census of messages.google.com).
  ['--icon-button-color', v.role('onSurfaceVariant')],
  ['--icon-button-disabled-color', v.alpha('onSurface', 0.38)],
  ['--mat-menu-color', v.role('onSurface')],
  ['--mat-menu-bg-color-hover', hover],
  ['--mat-menu-disabled-color', v.alpha('onSurface', 0.38)],
  ['--mat-chip-color', v.role('onSurfaceVariant')],
  ['--mat-chip-bg-color', v.glass(3, 'surfaceContainerHighest')],
  ['--mat-snackbar-bg-color', v.role('inverseSurface')],
  ['--mat-snackbar-border-color', v.role('inverseSurface')],
  ['--mat-snackbar-action-color', v.role('inversePrimary')],
  ['--mdc-switch-on-track-color', v.role('primary')],
  ['--mdc-switch-on-handle-color', v.role('onPrimary')],
  ['--mdc-switch-on-handle-transition-color', v.role('primaryContainer')],
  ['--mdc-switch-off-track-color', v.role('surfaceContainerHighest')],
  ['--mdc-switch-off-handle-color', v.role('outline')],
  ['--mention-pill-incoming-bg', v.role('surfaceContainerHighest')],
];

/** Angular Material (v19+) component tokens: literal on the legacy look, var(--mat-sys-*) on GM3. */
export const ANGULAR_MATERIAL: TokenTable = [
  ['--mat-app-background-color', v.clear()],
  ['--mat-app-text-color', v.role('onSurface')],
  ['--mat-menu-container-color', floating],
  ['--mat-menu-item-label-text-color', v.role('onSurface')],
  ['--mat-menu-item-icon-color', v.role('onSurfaceVariant')],
  ['--mat-menu-item-hover-state-layer-color', hover],
  ['--mat-menu-item-focus-state-layer-color', focus],
  ['--mat-menu-divider-color', v.role('outlineVariant')],
  ['--mat-dialog-container-color', floating],
  ['--mat-dialog-subhead-color', v.role('onSurface')],
  ['--mat-dialog-supporting-text-color', v.role('onSurfaceVariant')],
  ['--mat-select-panel-background-color', floating],
  ['--mat-select-enabled-trigger-text-color', v.role('onSurface')],
  ['--mat-select-placeholder-text-color', v.role('onSurfaceVariant')],
  ['--mat-select-enabled-arrow-color', v.role('onSurfaceVariant')],
  ['--mat-select-focused-arrow-color', v.role('primary')],
  ['--mat-autocomplete-background-color', floating],
  ['--mat-option-label-text-color', v.role('onSurface')],
  ['--mat-option-selected-state-label-text-color', v.role('primary')],
  ['--mat-option-hover-state-layer-color', hover],
  ['--mat-option-focus-state-layer-color', focus],
  ['--mat-option-selected-state-layer-color', v.alpha('primary', 0.12)],
  ['--mat-tooltip-container-color', v.role('inverseSurface')],
  ['--mat-tooltip-supporting-text-color', v.role('inverseOnSurface')],
  ['--mat-snack-bar-container-color', v.role('inverseSurface')],
  ['--mat-snack-bar-supporting-text-color', v.role('inverseOnSurface')],
  ['--mat-snack-bar-button-color', v.role('inversePrimary')],
  ['--mat-card-elevated-container-color', v.glass(2, sch('surfaceContainerHigh', 'surfaceContainerLowest'))],
  ['--mat-card-outlined-container-color', v.glass(2, 'surface')],
  ['--mat-card-filled-container-color', v.glass(2, 'surfaceContainerHighest')],
  ['--mat-card-outlined-outline-color', v.role('outlineVariant')],
  ['--mat-card-subtitle-text-color', v.role('onSurfaceVariant')],
  ['--mat-button-filled-container-color', v.role('primary')],
  ['--mat-button-filled-label-text-color', v.role('onPrimary')],
  ['--mat-button-protected-container-color', v.glass(2, 'surfaceContainerLow')],
  ['--mat-button-protected-label-text-color', v.role('primary')],
  ['--mat-button-outlined-label-text-color', v.role('primary')],
  ['--mat-button-outlined-outline-color', v.role('outline')],
  ['--mat-button-text-label-text-color', v.role('primary')],
  ['--mat-button-tonal-container-color', v.role('secondaryContainer')],
  ['--mat-button-tonal-label-text-color', v.role('onSecondaryContainer')],
  ['--mat-ripple-color', v.alpha('onSurface', 0.1)],
  ['--mat-icon-button-state-layer-color', v.role('onSurface')],
  ['--mat-icon-button-ripple-color', focus],
  ['--mat-focus-indicator-border-color', v.role('primary')],
  ['--mat-checkbox-label-text-color', v.role('onSurface')],
  ['--mat-checkbox-selected-icon-color', v.role('primary')],
  ['--mat-checkbox-selected-focus-icon-color', v.role('primary')],
  ['--mat-checkbox-selected-hover-icon-color', v.role('primary')],
  ['--mat-checkbox-selected-pressed-icon-color', v.role('primary')],
  ['--mat-checkbox-selected-checkmark-color', v.role('onPrimary')],
  ['--mat-checkbox-unselected-icon-color', v.role('onSurfaceVariant')],
  ['--mat-slide-toggle-selected-track-color', v.role('primary')],
  ['--mat-slide-toggle-selected-handle-color', v.role('onPrimary')],
  ['--mat-slide-toggle-unselected-track-color', v.role('surfaceContainerHighest')],
  ['--mat-slide-toggle-unselected-handle-color', v.role('outline')],
  ['--mat-slide-toggle-label-text-color', v.role('onSurface')],
  ['--mat-progress-spinner-active-indicator-color', v.role('primary')],
  ['--mat-slider-active-track-color', v.role('primary')],
  ['--mat-slider-handle-color', v.role('primary')],
  ['--mat-slider-inactive-track-color', v.role('surfaceContainerHighest')],
  ['--mat-list-list-item-label-text-color', v.role('onSurface')],
  ['--mat-list-list-item-supporting-text-color', v.role('onSurfaceVariant')],
  ['--mat-list-list-item-leading-icon-color', v.role('onSurfaceVariant')],
  ['--mat-list-list-item-trailing-supporting-text-color', v.role('onSurfaceVariant')],
  // State layers and accents the legacy (GM2) dark theme hard-codes per component.
  ['--mat-button-filled-state-layer-color', v.role('onPrimary')],
  ['--mat-button-filled-ripple-color', v.alpha('onPrimary', 0.12)],
  ['--mat-button-protected-state-layer-color', v.role('primary')],
  ['--mat-button-protected-ripple-color', v.alpha('primary', 0.12)],
  ['--mat-button-outlined-state-layer-color', v.role('primary')],
  ['--mat-button-outlined-ripple-color', v.alpha('primary', 0.12)],
  ['--mat-button-text-state-layer-color', v.role('primary')],
  ['--mat-button-text-ripple-color', v.alpha('primary', 0.12)],
  ['--mat-button-tonal-state-layer-color', v.role('onSecondaryContainer')],
  ['--mat-checkbox-selected-focus-state-layer-color', v.role('primary')],
  ['--mat-checkbox-selected-hover-state-layer-color', v.role('primary')],
  ['--mat-checkbox-selected-pressed-state-layer-color', v.role('primary')],
  ['--mat-pseudo-checkbox-full-selected-icon-color', v.role('primary')],
  ['--mat-pseudo-checkbox-minimal-selected-checkmark-color', v.role('primary')],
  ['--mat-radio-selected-icon-color', v.role('primary')],
  ['--mat-radio-selected-focus-icon-color', v.role('primary')],
  ['--mat-radio-selected-hover-icon-color', v.role('primary')],
  ['--mat-radio-selected-pressed-icon-color', v.role('primary')],
  ['--mat-radio-checked-ripple-color', v.role('primary')],
  ['--mat-radio-unselected-icon-color', v.role('onSurfaceVariant')],
  ['--mat-radio-unselected-hover-icon-color', v.role('onSurface')],
  ['--mat-radio-unselected-focus-icon-color', v.role('onSurface')],
  ['--mat-radio-unselected-pressed-icon-color', v.role('onSurface')],
  ['--mat-form-field-filled-caret-color', v.role('primary')],
  ['--mat-form-field-outlined-caret-color', v.role('primary')],
  ['--mat-form-field-filled-focus-active-indicator-color', v.role('primary')],
  ['--mat-form-field-outlined-focus-outline-color', v.role('primary')],
  ['--mat-form-field-filled-focus-label-text-color', v.role('primary')],
  ['--mat-form-field-outlined-focus-label-text-color', v.role('primary')],
  ['--mat-form-field-focus-select-arrow-color', v.role('primary')],
  ['--mat-slide-toggle-selected-focus-track-color', v.role('primary')],
  ['--mat-slide-toggle-selected-hover-track-color', v.role('primary')],
  ['--mat-slide-toggle-selected-pressed-track-color', v.role('primary')],
  ['--mat-slide-toggle-selected-focus-handle-color', v.role('primaryContainer')],
  ['--mat-slide-toggle-selected-hover-handle-color', v.role('primaryContainer')],
  ['--mat-slide-toggle-selected-pressed-handle-color', v.role('primaryContainer')],
  ['--mat-slide-toggle-selected-focus-state-layer-color', v.role('primary')],
  ['--mat-slide-toggle-selected-hover-state-layer-color', v.role('primary')],
  ['--mat-slide-toggle-selected-pressed-state-layer-color', v.role('primary')],
  ['--mat-slide-toggle-selected-icon-color', v.role('onPrimaryContainer')],
  ['--mat-slider-focus-handle-color', v.role('primary')],
  ['--mat-slider-hover-handle-color', v.role('primary')],
  ['--mat-slider-ripple-color', v.role('primary')],
  ['--mat-slider-focus-state-layer-color', v.alpha('primary', 0.12)],
  ['--mat-slider-hover-state-layer-color', v.alpha('primary', 0.08)],
  ['--mat-slider-label-container-color', v.role('primary')],
  ['--mat-slider-with-tick-marks-active-container-color', v.role('onPrimary')],
  ['--mat-slider-with-tick-marks-inactive-container-color', v.role('onSurfaceVariant')],
  ['--mat-tab-active-indicator-color', v.role('primary')],
  ['--mat-tab-active-focus-indicator-color', v.role('primary')],
  ['--mat-tab-active-hover-indicator-color', v.role('primary')],
  ['--mat-tab-active-label-text-color', v.role('primary')],
  ['--mat-tab-active-focus-label-text-color', v.role('primary')],
  ['--mat-tab-active-hover-label-text-color', v.role('primary')],
  ['--mat-tab-active-ripple-color', v.role('primary')],
  ['--mat-tab-inactive-ripple-color', v.role('onSurface')],
  ['--mat-chip-label-text-color', v.role('onSurfaceVariant')],
  ['--mat-chip-outline-color', v.role('outline')],
  ['--mat-chip-focus-outline-color', v.role('onSurfaceVariant')],
  ['--mat-chip-elevated-container-color', v.glass(3, 'surfaceContainerLow')],
  ['--mat-chip-elevated-selected-container-color', v.role('secondaryContainer')],
  ['--mat-chip-flat-selected-container-color', v.role('secondaryContainer')],
  ['--mat-chip-selected-label-text-color', v.role('onSecondaryContainer')],
  ['--mat-chip-hover-state-layer-color', v.role('onSurfaceVariant')],
  ['--mat-chip-focus-state-layer-color', v.role('onSurfaceVariant')],
];

/**
 * Where Angular Material component tokens are declared besides <body>. The legacy (GM2) dark
 * theme re-declares them on each component host (`.dark-theme .gmat-mdc-button.mat-primary`,
 * `.mat-mdc-checkbox.mat-primary`, …), which beats a value inherited from <body>, so the table
 * is declared on the hosts too. `.mat-accent` (Google's neutral grey accent) and `.mat-warn`
 * (red) keep the site's colours.
 */
export const ANGULAR_MATERIAL_HOSTS: readonly string[] = [
  '.mat-mdc-button-base',
  '.gmat-mdc-button',
  '.mat-mdc-checkbox',
  '.mat-mdc-form-field',
  '.mat-mdc-slide-toggle',
  '.mat-mdc-radio-button',
  '.gmat-mdc-radio',
  '.mat-mdc-slider',
  '.gmat-mdc-slider',
  '.mat-mdc-tab-group',
  '.mat-mdc-tab-nav-bar',
  '.mat-mdc-list-base',
  '.mat-mdc-list-option',
  '.mdc-list-item__end',
  '.mat-mdc-chip',
  '.gmat-mdc-chip',
  '.mat-primary',
].map((sel) => `${sel}:not(.mat-accent):not(.mat-warn)`);

/**
 * Google Messages component variables, declared on their host elements (light DOM, Angular
 * emulated encapsulation). Names verified from the production bundles; roles are (I).
 */
export const MESSAGES_COMPONENTS: readonly (readonly [selector: string, table: TokenTable])[] = [
  ['mw-conversation-container', [
    ['--conv-container-host-bg-color', v.glass(2, 'surface')],
    ['--conversation-rbm-color', v.role('onSurfaceVariant')],
  ]],
  ['mw-main-nav', [
    ['--main-nav-host-bg-color', v.glass(1, 'surfaceContainer')],
    ['--main-nav-host-border-color', v.role('outlineVariant')],
    ['--main-nav-header-color', v.role('onSurface')],
    ['--main-nav-header-menu-color', v.role('onSurfaceVariant')],
  ]],
  ['mw-main-nav-toolbar', [['--toolbar-bg-color', v.glass(3, 'surfaceContainer')]]],
  ['mws-toolbar', [['--toolbar-bg-color', v.glass(3, 'surface')]]],
  ['mws-header', [
    ['--header-bg-color', v.glass(3, 'surface')],
    ['--header-color', v.role('onSurface')],
  ]],
  ['mw-branded-header', [
    ['--branded-header-bg-color', v.clear()],
    ['--branded-header-border-color', v.role('outlineVariant')],
  ]],
  ['mw-nav-drawer', [
    ['--nav-drawer-bg-color', floating],
    ['--nav-drawer-border-color', v.role('outlineVariant')],
    ['--nav-drawer-color', v.role('onSurface')],
  ]],
  ['mw-nav-drawer-item', [['--nav-drawer-item-hover-bg-color', hover]]],
  ['mw-main-landing', [
    ['--main-landing-host-bg-color', v.glass(2, 'surface')],
    ['--main-landing-title-color', v.role('onSurface')],
    ['--main-landing-sub-title-color', v.role('onSurfaceVariant')],
    ['--main-landing-image-fill-color', v.role('primary')],
  ]],
  ['mw-landing-page-header', [
    ['--landing-page-header-bg-color', v.clear()],
    ['--landing-page-header-border-color', v.role('outlineVariant')],
  ]],
  ['mw-landing-page-footer', [
    ['--landing-page-footer-font-color', v.role('onSurfaceVariant')],
    ['--landing-page-footer-font-color-hover', v.role('onSurface')],
  ]],
  ['mw-sign-in-banner', [
    ['--sign-in-banner-bg-color', v.glass(2, 'surfaceContainerHigh')],
    ['--sign-in-banner-instructions-font-color', v.role('onSurface')],
  ]],
  // The "Messages" half of the logo lockup.
  ['mws-icon, .google-logo-theme', [['--logo-text-color', v.role('onSurface')]]],
  ['mw-new-conversation-container', [
    ['--new-conversation-bg-color', v.glass(2, 'surface')],
    ['--contacts-load-more-bg-color', hover],
  ]],
  ['mw-new-conversation-sub-header', [
    ['--new-conv-sub-header-bg-color', v.clear()],
    ['--new-conv-sub-header-label-color', v.role('onSurfaceVariant')],
  ]],
  ['mw-contact-chips-input', [
    ['--contact-chips-input-bg-color', v.clear()],
    ['--new-conv-sub-header-input-color', v.role('onSurface')],
  ]],
  ['mw-contact-row', [
    ['--contact-row-hover-bg-color', hover],
    ['--contact-row-checked-bg-color', v.role('primaryContainer')],
  ]],
  ['mws-message-compose', [
    ['--input-bg-color', v.glass(2, sch('surfaceContainerHigh', 'surfaceContainerLowest'))],
    ['--input-color', v.role('onSurface')],
    ['--input-bg-fade-color', v.clear()],
    ['--input-bg-transparent-fade-color', v.clear()],
    ['--input-reply-header-container-color', hover],
  ]],
  ['mws-message-part-content', [
    ['--incoming-bg-color', v.glass(3, sch('surfaceContainerHighest', 'surfaceContainerHigh'))],
    ['--rcs-incoming-bg-color', v.glass(3, sch('surfaceContainerHighest', 'surfaceContainerHigh'))],
    ['--xms-outgoing-bg-color', v.role('primaryContainer')],
    ['--xms-outgoing-color', v.role('onPrimaryContainer')],
    ['--rcs-outgoing-bg-color', v.role('primary')],
    ['--rcs-outgoing-color', v.role('onPrimary')],
    ['--empty-bg-color', v.clear()],
  ]],
  ['mws-conversation-list-item', [
    ['--list-grey-hover-bg-color', hover],
    ['--list-grey-selected-bg-color', v.alpha('primary', 0.16)],
    ['--conv-name-color', v.role('onSurface')],
    ['--conv-snippet-color', v.role('onSurfaceVariant')],
    ['--conv-list-selected-indicator-bg-color', v.role('primary')],
    ['--conv-list-item-edit-mode-bg-color', v.alpha('primary', 0.2)],
    ['--conv-list-item-checked-avatar-bg-color', v.role('primary')],
  ]],
  ['mws-conversations-list', [
    ['--conversations-load-more-bg-color', v.clear()],
    ['--conversations-load-more-color', v.role('onSurface')],
  ]],
  ['mws-messages-list', [
    ['--messages-load-more-bg-color', hover],
    ['--messages-floating-pill-bg-color', floating],
    ['--typing-indicator-row-color', v.role('onSurfaceVariant')],
  ]],
  ['mws-picker-wrapper, mw-reactions-picker-wrapper', [
    ['--box-bg-color', floating],
    ['--picker-tab-focus-bg-color', hover],
  ]],
  ['mws-dialog', [
    ['--dialog-background-color', floating],
    ['--dialog-section-bg-color', v.glass(3, sch('surfaceContainerHighest', 'surfaceContainerLowest'))],
  ]],
  ['mws-inline-emoji-suggestions', [
    ['--suggestions-list-bg-color', floating],
    ['--suggestion-selected-bg-color', hover],
  ]],
  ['mws-mentions-list', [
    ['--mentions-list-bg-color', floating],
    ['--mention-selected-bg-color', hover],
  ]],
  ['mw-message-reactions-display', [['--reaction-bg-color', floating]]],
  ['mws-link-preview-decorator', [['--link-preview-background-color', v.glass(3, sch('surfaceContainerHigh', 'surfaceContainerLow'))]]],
  ['mws-side-panel-container', [['--side-panel-bg-color', v.glass(2, 'surfaceContainerLow')]]],
  ['mws-compose-readonly', [['--compose-readonly-bg-color', v.glass(2, 'surfaceContainerHigh')]]],
  ['mw-settings-container', [['--settings-bg-color', v.glass(2, 'surface')]]],
  ['mw-conversation-loading', [['--conversation-loading-bg-color', v.clear()]]],
  ['mw-pair-container', [['--pair-bg-color', v.glass(2, 'surface')]]],
  ['mw-authentication-container, mw-authentication-instructions', [['--authentication-bg-color', v.glass(2, 'surface')]]],
  ['mw-unable-to-connect-container', [['--unable-to-connect-bg-color', v.glass(2, 'surface')]]],
  ['mw-welcome-page-container', [
    ['--welcome-page-bg-color', v.glass(2, 'surface')],
    ['--welcome-page-font-color', v.role('onSurface')],
    ['--welcome-page-content-font-color', v.role('onSurface')],
    ['--welcome-page-subtitle-color', v.role('onSurfaceVariant')],
    ['--welcome-page-tip-color', v.role('onSurfaceVariant')],
    ['--welcome-smartphone-color', v.role('onSurfaceVariant')],
    ['--welcome-page-pair-link-color', v.role('primary')],
    ['--welcome-page-banner-background-color', v.alpha('primary', 0.16)],
    ['--welcome-page-banner-foreground-color', v.role('primary')],
  ]],
  ['mw-messages-setup', [['--messages-setup-background-color', v.glass(2, 'surface')]]],
  ['mw-update-bugle-container', [['--update-bugle-bg-color', v.glass(2, 'surface')]]],
];

/** Overlay containers whose surface tokens are re-declared at glass-3. */
export const M3_OVERLAY_HOSTS = ['.cdk-overlay-container', 'mws-dialog', 'mw-nav-drawer'] as const;

/** Floating panels painted explicitly (their colour token may already be resolved higher up). */
export const M3_FLOATING = [
  '.mat-mdc-menu-panel',
  '.mat-mdc-select-panel',
  '.mat-mdc-autocomplete-panel',
  '.mat-mdc-dialog-surface',
  '.mdc-menu-surface',
] as const;

// ---------------------------------------------------------------------------------------
// Typography and shape
// ---------------------------------------------------------------------------------------

const TYPE_SCALES = ['body', 'display', 'headline', 'label', 'title'] as const;
const TYPE_SIZES = ['large', 'medium', 'small'] as const;

/** Shorthand type tokens that embed the family literally in Messages: [weight, size/line-height]. */
const TYPE_SHORTHANDS: Readonly<Record<string, string>> = {
  'body-small': '400 0.75rem/1rem',
  'display-large': '400 3.562rem/4rem',
  'display-medium': '400 2.812rem/3.25rem',
  'display-small': '400 2.25rem/2.75rem',
  'headline-large': '400 2rem/2.5rem',
  'headline-medium': '400 1.75rem/2.25rem',
  'headline-small': '400 1.5rem/2rem',
  'label-medium': '500 0.75rem/1rem',
  'label-small': '500 0.688rem/1rem',
  'title-medium': '500 1rem/1.5rem',
  'title-small': '500 0.875rem/1.25rem',
};

/** Material corner tokens as multiples of ThemeSettings.radius (10 reproduces M3's defaults). */
export const M3_CORNER_SCALE: Readonly<Record<string, number>> = {
  'extra-small': 0.4,
  small: 0.8,
  medium: 1.2,
  large: 1.6,
  'large-increased': 2,
  'extra-large': 2.8,
};

function typeAndShape(ctx: ThemeContext): Decl[] {
  const decls: Decl[] = [];
  const ui = uiFont(ctx);
  if (ui) {
    for (const scale of TYPE_SCALES) {
      for (const size of TYPE_SIZES) decls.push([`--mat-sys-${scale}-${size}-font`, ui]);
    }
    for (const [k, metrics] of Object.entries(TYPE_SHORTHANDS)) decls.push([`--mat-sys-${k}`, `${metrics} ${ui}`]);
  }
  const mono = monoFont(ctx);
  if (mono) decls.push(['--mat-sys-code-font', mono]);
  const r = clampRadius(ctx.radius);
  const px = (k: number): string => `${Math.round(r * k)}px`;
  for (const [k, scale] of Object.entries(M3_CORNER_SCALE)) decls.push([`--mat-sys-corner-${k}`, px(scale)]);
  decls.push(
    ['--mat-sys-corner-extra-small-top', `${px(0.4)} ${px(0.4)} 0 0`],
    ['--mat-sys-corner-large-top', `${px(1.6)} ${px(1.6)} 0 0`],
    ['--mat-sys-corner-large-start', `${px(1.6)} 0 0 ${px(1.6)}`],
    ['--mat-sys-corner-large-end', `0 ${px(1.6)} ${px(1.6)} 0`],
    ['--mat-sys-corner-extra-large-top', `${px(2.8)} ${px(2.8)} 0 0`],
  );
  return decls;
}

// ---------------------------------------------------------------------------------------
// Assemble
// ---------------------------------------------------------------------------------------

export function materialCss(ctx: ThemeContext): string {
  const c = colorsFor(ctx);
  return joinCss([
    rule([':root', 'body'], [...systemDecls(c, { floating: false }), ...typeAndShape(ctx)]),
    rule('body', [...resolveTable(c, MESSAGES_BODY), ...resolveTable(c, ANGULAR_MATERIAL)]),
    rule(ANGULAR_MATERIAL_HOSTS, resolveTable(c, ANGULAR_MATERIAL)),
    rule('body', [
      ['background-color', 'transparent'],
      ['background-image', 'none'],
    ]),
    ...MESSAGES_COMPONENTS.map(([sel, table]) => rule(sel.split(/\s*,\s*/), resolveTable(c, table))),
    rule(M3_OVERLAY_HOSTS, [
      ...systemDecls(c, { floating: true }),
      ['--mat-menu-container-color', floating(c)],
      ['--mat-dialog-container-color', floating(c)],
      ['--mat-select-panel-background-color', floating(c)],
      ['--mat-autocomplete-background-color', floating(c)],
    ]),
    rule(M3_FLOATING, [['background-color', floating(c)]]),
  ]);
}
