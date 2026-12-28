/** Tiny argv helpers for the eval scripts (no dependency needed for two flags). */

/** `--name value` from argv, or undefined. */
export function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

export function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}
