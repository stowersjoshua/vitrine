/**
 * `vitrine up [<profile>]` and `vitrine down [<profile>]`: start or quit the apps of a
 * `[profiles.<name>]` table.
 *
 * `up` launches, in order and `delay-ms` apart, the apps that are not running yet (no niri
 * window and no answer on the control socket) and leaves running ones alone. With
 * `focus = "<id>"` it then waits (bounded) until the windows it opened are shown, so a
 * later window can't take focus from the one asked for, and focuses that app. Made for
 * niri's `spawn-at-startup`.
 *
 * `down` sends `quit` over each app's control socket.
 *
 * Without a name both use the profile called "default", or list the profiles.
 */
import * as fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { loadConfig, resolveProfile } from '../../core/config';
import { controlSocketPath } from '../../core/control';
import { configFile } from '../../core/paths';
import type { ProfileSpec, VitrineConfig } from '../../core/types';
import { ControlError, probeStatuses, sendControl } from '../control-client';
import { CliError, UsageError, type CliContext } from '../context';
import { launchApp } from '../launcher';
import { runningState } from '../running';
import { makeStyle, table } from '../style';
import { focusOrLaunch } from './focus';

/** The profile `vitrine up` and `vitrine down` use without a name. */
export const DEFAULT_PROFILE = 'default';
/** How long `up` waits for the windows it opened before focusing `focus`. */
export const UP_WAIT_MS = 20_000;
const POLL_MS = 250;

export interface ProfileDeps {
  sleep?: (ms: number) => Promise<void>;
  /** Override {@link UP_WAIT_MS} (tests). */
  waitMs?: number;
}

/** Print the profiles; exit code 1 when there are none. */
function listProfiles(ctx: CliContext, config: VitrineConfig, verb: 'up' | 'down'): number {
  const s = makeStyle(ctx.stdout, ctx.env);
  const profiles = Object.values(config.profiles);
  if (profiles.length === 0) {
    throw new CliError(
      `No profiles are configured. Add one to ${config.path ?? configFile({ env: ctx.env })} (\`vitrine config --edit\`), e.g.\n\n` +
        `  [profiles.${DEFAULT_PROFILE}]\n  apps = ["outlook", "teams", "google-messages"]\n  focus = "outlook"\n\n` +
        `then run \`vitrine ${verb}\` (or name it and run \`vitrine ${verb} <name>\`).`,
    );
  }
  const rows = profiles.map((p) => [s.bold(p.name), p.apps.join(', '), p.focus ? s.dim(`focus ${p.focus}`) : '']);
  ctx.stdout.write(`${s.bold('Profiles')} ${s.dim(`(vitrine ${verb} <name>)`)}:\n${table(rows, '  ')}\n`);
  return 0;
}

/** The profile named `name` (default: "default"), or an exit code after listing the profiles. */
function chooseProfile(ctx: CliContext, name: string | undefined, verb: 'up' | 'down', list = false): ProfileSpec | number {
  const { config, warnings } = loadConfig({ env: ctx.env });
  const e = makeStyle(ctx.stderr, ctx.env);
  for (const w of warnings) if (w.startsWith('profiles')) ctx.stderr.write(`${e.warn} config: ${w}\n`);
  if (list) return listProfiles(ctx, config, verb);
  if (name === undefined) {
    if (!Object.hasOwn(config.profiles, DEFAULT_PROFILE)) return listProfiles(ctx, config, verb);
    name = DEFAULT_PROFILE;
  }
  try {
    return resolveProfile(config, name);
  } catch (err) {
    throw new CliError((err as Error).message);
  }
}

/** Wait until every app in `ids` reports a visible window, or `waitMs` passes. Returns the ids still not shown. */
export async function waitForWindows(
  ctx: Pick<CliContext, 'env'>,
  ids: readonly string[],
  waitMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<string[]> {
  const deadline = Date.now() + waitMs;
  let pending = [...ids];
  while (pending.length > 0) {
    const statuses = await probeStatuses(pending, ctx.env, 300);
    pending = pending.filter((id) => statuses.get(id)?.visible !== true);
    if (pending.length === 0 || Date.now() >= deadline) break;
    await sleep(POLL_MS);
  }
  return pending;
}

export async function runUp(args: string[], ctx: CliContext, deps: ProfileDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { list: { type: 'boolean', short: 'l' } } });
  if (positionals.length > 1) throw new UsageError('up takes one profile name');
  const profile = chooseProfile(ctx, positionals[0], 'up', values.list === true);
  if (typeof profile === 'number') return profile;

  const s = makeStyle(ctx.stdout, ctx.env);
  const e = makeStyle(ctx.stderr, ctx.env);
  const sleep = deps.sleep ?? ((ms: number) => delay(ms));
  const running = await runningState(ctx, profile.apps);
  const launched: string[] = [];
  const failed: string[] = [];
  for (const id of profile.apps) {
    if ((running.get(id)?.state ?? 'no') !== 'no') {
      ctx.stdout.write(`${s.dim('·')} ${id} ${s.dim('is already running')}\n`);
      continue;
    }
    if (launched.length > 0 && profile.delayMs > 0) await sleep(profile.delayMs);
    try {
      await launchApp(ctx, id, { quiet: true });
      launched.push(id);
      ctx.stdout.write(`${s.ok} started ${id}\n`);
    } catch (err) {
      failed.push(id);
      ctx.stderr.write(`${e.fail} ${id}: ${(err as Error).message}\n`);
    }
  }

  if (profile.focus && !failed.includes(profile.focus)) {
    if (launched.length > 0) {
      const late = await waitForWindows(ctx, launched, deps.waitMs ?? UP_WAIT_MS, sleep);
      if (late.length > 0) ctx.stderr.write(`${e.warn} no window yet from ${late.join(', ')}; focusing ${profile.focus} anyway\n`);
    }
    if ((await focusOrLaunch(ctx, profile.focus, { control: true })) !== 0) failed.push(profile.focus);
  }
  return failed.length > 0 ? 1 : 0;
}

type QuitResult = 'quit' | 'not-running' | { error: string };

async function quitApp(ctx: CliContext, id: string): Promise<QuitResult> {
  if (!fs.existsSync(controlSocketPath(id, ctx.env as NodeJS.ProcessEnv))) return 'not-running';
  try {
    const res = await sendControl(id, { cmd: 'quit' }, { env: ctx.env, timeoutMs: 3000 });
    return res.ok ? 'quit' : { error: res.error };
  } catch (err) {
    if (err instanceof ControlError && err.code === 'not-running') return 'not-running';
    // The app may exit before its reply gets out.
    if (err instanceof ControlError && err.code === 'closed') return 'quit';
    return { error: (err as Error).message };
  }
}

export async function runDown(args: string[], ctx: CliContext): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  if (positionals.length > 1) throw new UsageError('down takes one profile name');
  const profile = chooseProfile(ctx, positionals[0], 'down');
  if (typeof profile === 'number') return profile;

  const s = makeStyle(ctx.stdout, ctx.env);
  const e = makeStyle(ctx.stderr, ctx.env);
  const results = await Promise.all(profile.apps.map((id) => quitApp(ctx, id)));
  let status = 0;
  profile.apps.forEach((id, i) => {
    const r = results[i]!;
    if (r === 'quit') ctx.stdout.write(`${s.ok} quit ${id}\n`);
    else if (r === 'not-running') ctx.stdout.write(`${s.dim('·')} ${id} ${s.dim('is not running')}\n`);
    else {
      status = 1;
      ctx.stderr.write(`${e.fail} ${id}: ${r.error}\n`);
    }
  });
  return status;
}
