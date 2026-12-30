// sandbox:run's flags and its output folder. The entry point, index.ts, calls these and runSandbox.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

export interface SandboxArgs {
  seed: number;
  /** Absolute. */
  out: string;
}

/** `[--seed <n>] [--out <dir>]`: seed 1 and `<root>/sandbox-output` unless given. `--out` is taken from `cwd`. */
export function parseSandboxArgs(argv: readonly string[], root: string, cwd: string): SandboxArgs {
  const { values } = parseArgs({ args: [...argv], options: { seed: { type: "string" }, out: { type: "string" } } });
  const seed = values.seed === undefined ? 1 : Number(values.seed);
  if (!/^\d+$/.test(values.seed ?? "1") || !Number.isSafeInteger(seed))
    throw new Error(`--seed must be a whole number from 0, not "${values.seed}"`);
  return { seed, out: values.out === undefined ? join(root, "sandbox-output") : resolve(cwd, values.out) };
}

/** Writes each file under `dir`, making folders as needed. Files already there with other names are left alone. */
export function writeOutput(dir: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
}
