/**
 * Control channel between the `vitrine` CLI and a running app process.
 *
 * Each running app listens on a Unix socket at `controlSocketPath(id)`.
 * Wire format: one JSON object per line (newline-delimited JSON).
 * The client sends one ControlRequest; the server replies with one ControlResponse and closes.
 *
 * Server side: src/main/control.ts. Client side: src/cli (sendControl()).
 */
import * as path from 'node:path';
import { runtimeDir } from './paths';

export type ControlCommand =
  | 'status' // → ControlStatus
  | 'focus' // raise the window (via niri IPC when available)
  | 'reload' // reload the page
  | 'reload-theme' // re-read palette + config and re-inject CSS
  | 'toggle-glass' // toggle transparency on/off for this session
  | 'set-opacity' // args: { opacity: number }
  | 'devtools' // open detached devtools
  | 'inspect' // → InspectReport (surface census of the live page)
  | 'navigate' // args: { url: string } (must pass decideLink as internal)
  | 'dnd' // args: { on?: boolean } (omitted = toggle) → { dnd: boolean }
  | 'screenshot' // args: { path?: string } → { file: string; width: number; height: number } (PNG with alpha)
  | 'quit';

export interface ControlRequest {
  cmd: ControlCommand;
  args?: Record<string, unknown>;
}

export type ControlResponse<T = unknown> = { ok: true; result?: T } | { ok: false; error: string };

export interface ControlStatus {
  id: string;
  pid: number;
  url: string;
  title: string;
  unread: number | null;
  glass: boolean;
  opacity: number;
  dnd: boolean;
  visible: boolean;
  paletteSource: string;
  electron: string;
  chrome: string;
  uptimeSec: number;
}

/** One colour-bearing custom property seen on the live page. */
export interface InspectToken {
  name: string; // e.g. "--colorNeutralBackground1"
  value: string; // computed value
  /** Selector-ish description of where it was declared or read, e.g. ":root", ".fui-FluentProvider". */
  scope: string;
}

/** A large element that paints an opaque background (a candidate to make translucent). */
export interface InspectSurface {
  selector: string; // best-effort unique-ish selector (tag#id.class[data-*])
  background: string; // computed background-color
  areaPct: number; // share of the viewport it covers, 0–100
  /** Custom property the background likely comes from, when detectable. */
  token?: string;
}

export interface InspectReport {
  app: string;
  url: string;
  takenAt: string; // ISO timestamp
  frames: number;
  tokens: InspectToken[];
  surfaces: InspectSurface[];
  /** Where the full JSON report was written. */
  file?: string;
}

export function controlSocketPath(id: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(runtimeDir({ env }), `control-${id}.sock`);
}
