/**
 * `vitrine niri [--print] [--write] [--check] [--force] [--niri-version X.Y]`
 *
 * niri live-reloads included files, and a rules file it can't parse costs the user their
 * whole config: on reload niri keeps the old one and shows an error, but at the next login it
 * starts with its built-in defaults (no outputs, no binds). So `--write` never puts an
 * unvalidated file in place:
 *   1. a config whose binds the generator had to skip (two apps with the same key) is
 *      refused. A key niri would reject never gets this far: loadConfig drops it with a
 *      config warning, which is printed first, so the missing bind is visible;
 *   2. the rules go to a temp file next to the target and, when `niri` is on PATH, are
 *      checked with `niri validate -c <temp>`;
 *   3. only then is the temp file renamed over the rules file (atomic).
 * `--force` skips 1 and 2 (with a warning). Without niri the file is written with a warning.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../../core/config';
import {
  bindConflicts,
  generateNiriKdl,
  includeLine,
  isGeneratedKdl,
  NIRI_TARGET,
  niriConfigFile,
  rulesIncluded,
  supports,
  type NiriKdlResult,
} from '../../core/niri';
import { formatNiriVersion, niriVersion, parseNiriVersion, type NiriVersion } from '../../core/niri-ipc';
import { homeDir } from '../../core/paths';
import type { VitrineConfig } from '../../core/types';
import { CliError, UsageError, type CliContext } from '../context';
import { readFileOr } from '../fsutil';
import { launcherCommand } from '../launcher';
import { makeStyle, tildify } from '../style';

export interface DetectedVersion {
  version?: NiriVersion;
  raw?: string;
  from: 'flag' | 'ipc' | 'binary' | 'none';
}

/** The niri version to generate for: --niri-version, the running niri (IPC), `niri --version`, or unknown. */
export async function detectNiriVersion(ctx: CliContext, flag?: string): Promise<DetectedVersion> {
  if (flag !== undefined) {
    const v = parseNiriVersion(flag);
    if (!v) throw new UsageError(`--niri-version ${JSON.stringify(flag)} is not a version like 26.04`);
    return { version: v, raw: flag, from: 'flag' };
  }
  const ipc = await niriVersion({ env: ctx.env, timeoutMs: 1000 });
  const fromIpc = parseNiriVersion(ipc);
  if (fromIpc) return { version: fromIpc, raw: ipc!, from: 'ipc' };
  const bin = ctx.which('niri');
  if (bin) {
    const r = await ctx.exec(bin, ['--version'], { timeoutMs: 3000 });
    const v = parseNiriVersion(r.stdout.replace(/^niri\s+/i, ''));
    if (v) return { version: v, raw: r.stdout.trim(), from: 'binary' };
  }
  return { from: 'none' };
}

/** Generate the rules exactly as `--write` would (also used by `doctor` to detect a stale file). */
export function generateFor(
  ctx: CliContext,
  config: Pick<VitrineConfig, 'niri' | 'apps'> & Partial<Pick<VitrineConfig, 'profiles'>>,
  version?: NiriVersion,
): NiriKdlResult {
  return generateNiriKdl(config, { ...(version ? { version } : {}), launcher: launcherCommand(ctx).argv });
}

async function validate(ctx: CliContext, file: string): Promise<{ ok: boolean; output: string } | undefined> {
  const bin = ctx.which('niri');
  if (!bin) return undefined;
  const r = await ctx.exec(bin, ['validate', '-c', file], { timeoutMs: 15_000 });
  const output = `${r.stdout}${r.stderr}`.trim();
  return { ok: r.code === 0 && !r.error, output: r.error ? `${r.error} ${output}`.trim() : output };
}

/**
 * The generator's warnings about binds it skipped: these refuse `--write` without `--force`.
 * For a config from loadConfig that means duplicates only (invalid keys were already dropped
 * there, with a config warning); a hand-built config can still have a bad key here.
 */
export function bindWarnings(result: NiriKdlResult): string[] {
  const own = (result as NiriKdlResult & { bindWarnings?: unknown }).bindWarnings;
  if (Array.isArray(own)) return own.filter((w): w is string => typeof w === 'string');
  return result.warnings.filter((w) => /\.niri\.bind\b/.test(w) || /\bbind\b/i.test(w.split(':')[0] ?? ''));
}

/** A temp file next to `file` (same filesystem, so the final rename is atomic). */
function tempNextTo(file: string): string {
  return path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
}

function indent(text: string): string {
  return text.replace(/^/gm, '    ');
}

export async function run(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      print: { type: 'boolean' },
      write: { type: 'boolean' },
      check: { type: 'boolean' },
      force: { type: 'boolean' },
      'niri-version': { type: 'string' },
    },
  });
  if (positionals.length > 0) throw new UsageError('niri takes no arguments');
  const s = makeStyle(ctx.stdout, ctx.env);
  const e = makeStyle(ctx.stderr, ctx.env);
  const home = homeDir({ env: ctx.env });
  const env = ctx.env;

  // Config warnings first (stderr, so --print's stdout stays pure KDL): a bind key niri would
  // reject is dropped at load time, and this is where the user sees that it's missing.
  const { config, warnings: configWarnings } = loadConfig({ env });
  for (const w of configWarnings) ctx.stderr.write(`${e.warn} config: ${w}\n`);
  const detected = await detectNiriVersion(ctx, values['niri-version']);
  const result = generateFor(ctx, config, detected.version);
  for (const w of result.warnings) ctx.stderr.write(`${e.warn} ${w}\n`);
  if (detected.from === 'none' && (values.write || values.check)) {
    ctx.stderr.write(e.dim(`niri not detected; generating for niri ${formatNiriVersion(NIRI_TARGET)} (use --niri-version to override)\n`));
  }

  const doPrint = values.print === true || (!values.write && !values.check);
  if (doPrint) ctx.stdout.write(result.text);
  let status = 0;
  const rulesFile = config.niri.rulesFile;

  /** The `niri validate` result for the generated text, when --write already ran it. */
  let validated: { ok: boolean; output: string } | undefined | null = null;

  if (values.write) {
    const existing = readFileOr(rulesFile);
    if (existing !== undefined && !isGeneratedKdl(existing) && !values.force) {
      throw new CliError(`${rulesFile} exists and was not generated by Vitrine; move it away or use --force.`);
    }
    const badBinds = bindWarnings(result);
    if (badBinds.length > 0 && !values.force) {
      const n = badBinds.length;
      throw new CliError(
        `not writing ${tildify(rulesFile, home)}: fix the bind warning${n === 1 ? '' : 's'} above in your Vitrine config ` +
          `(two apps can't share a key; give ${n === 1 ? 'one of them' : 'each duplicate'} a different bind or remove it), ` +
          `or use --force to write the rules without the skipped bind${n === 1 ? '' : 's'}.`,
      );
    }
    if (existing === result.text) {
      ctx.stdout.write(`${s.ok} ${tildify(rulesFile, home)} is up to date\n`);
    } else {
      fs.mkdirSync(path.dirname(rulesFile), { recursive: true });
      const tmp = tempNextTo(rulesFile);
      try {
        fs.writeFileSync(tmp, result.text, { mode: 0o644 });
        validated = await validate(ctx, tmp);
        if (validated && !validated.ok) {
          if (!values.force) {
            throw new CliError(
              `niri validate rejected the generated rules, so ${tildify(rulesFile, home)} was left as it was:\n${indent(validated.output)}\n` +
                'Please report this with your Vitrine config; --force writes the file anyway.',
            );
          }
          ctx.stderr.write(`${e.warn} niri validate rejected the generated rules; writing them anyway (--force):\n${indent(validated.output)}\n`);
        } else if (!validated) {
          ctx.stderr.write(`${e.warn} niri is not on PATH, so the rules were written without \`niri validate\`; check niri's config error notifications\n`);
        }
        fs.renameSync(tmp, rulesFile);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
      ctx.stdout.write(
        `${s.ok} wrote ${tildify(rulesFile, home)} (${Object.keys(config.apps).length} window rules, ${result.binds.length} binds` +
          `${validated?.ok ? ', validated by niri' : ''})\n`,
      );
    }
    const profiles = Object.keys(config.profiles);
    if (profiles.length > 0) {
      ctx.stdout.write(
        s.dim(
          `  autostart: the file ends with a commented-out spawn-at-startup line for ${profiles.length === 1 ? `profile ${profiles[0]}` : `each profile (${profiles.join(', ')})`};\n` +
            '  copy one into your niri config to start that profile at login\n',
        ),
      );
    }

    const userConfig = niriConfigFile({ env });
    const search = rulesIncluded(rulesFile, readFileOr, { env });
    if (detected.version && !supports(detected.version, 'include')) {
      ctx.stdout.write(
        `${s.warn} niri ${formatNiriVersion(detected.version)} has no \`include\` (needs >= 25.11): paste the file's contents into ${tildify(userConfig, home)} instead.\n`,
      );
    } else if (search.found) {
      ctx.stdout.write(s.dim(`  included from ${tildify(search.found.file, home)}:${search.found.line}; niri reloads it automatically\n`));
    } else {
      const line = includeLine(rulesFile, userConfig, home, detected.version);
      ctx.stdout.write(
        `\n${s.warn} ${tildify(userConfig, home)} does not include it yet. Add this line near the ${s.bold('end')} of that file\n` +
          `  (after your own window rules, so Vitrine's win):\n\n    ${s.cyan(line)}\n\n` +
          s.dim('  Vitrine never edits your niri config itself.\n'),
      );
    }
    // Generated binds override the user's binds of the same key (the include comes later).
    const userText = search.visited.map((f) => (path.resolve(f) === path.resolve(rulesFile) ? '' : (readFileOr(f) ?? ''))).join('\n');
    for (const b of bindConflicts(result.binds, userText)) {
      ctx.stdout.write(`${s.warn} ${b.key} is also bound in your niri config; Vitrine's bind (focus ${b.appId}) will win if included after it\n`);
    }
  }

  if (values.check) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vitrine-niri-'));
    const tmp = path.join(tmpDir, 'vitrine.kdl');
    try {
      let r = validated;
      if (r === null) {
        fs.writeFileSync(tmp, result.text);
        r = await validate(ctx, tmp);
      }
      if (!r) {
        ctx.stdout.write(`${s.warn} niri is not installed here; skipped \`niri validate\`\n`);
      } else if (r.ok) {
        ctx.stdout.write(`${s.ok} niri validate: the generated rules parse${detected.raw ? s.dim(` (niri ${detected.raw.replace(/^niri\s+/i, '')})`) : ''}\n`);
      } else {
        status = 1;
        ctx.stdout.write(`${s.fail} niri validate rejected the generated rules:\n${r.output.replace(/^/gm, '    ')}\n`);
      }
      const userConfig = niriConfigFile({ env });
      if (r && values.write && fs.existsSync(userConfig) && rulesIncluded(rulesFile, readFileOr, { env }).found) {
        const full = await validate(ctx, userConfig);
        if (full && !full.ok) {
          status = 1;
          ctx.stdout.write(`${s.fail} niri validate ${tildify(userConfig, home)} failed:\n${full.output.replace(/^/gm, '    ')}\n`);
        } else if (full) {
          ctx.stdout.write(`${s.ok} niri validate: ${tildify(userConfig, home)} parses with the rules included\n`);
        }
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  return status;
}
