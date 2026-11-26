/**
 * Boolean environment flags (VITRINE_DEBUG…), read the same way by the CLI and the app.
 *
 * Pure, no dependencies: used by src/cli and src/main.
 */

/** Values that turn a flag off, compared trimmed and lower-cased. */
const OFF_VALUES: ReadonlySet<string> = new Set(['', '0', 'false', 'no', 'off']);

/**
 * Is flag `name` on? Unset, `''`, `0`, `false`, `no` and `off` (any case, surrounding
 * whitespace ignored) are off; any other value is on.
 */
export function envFlag(name: string, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const v = env[name];
  return v !== undefined && !OFF_VALUES.has(v.trim().toLowerCase());
}
