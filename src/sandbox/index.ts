// npm run sandbox:run [-- --seed <n>] [--out <dir>]
//
// The monthly cycle on demo data, offline (docs/sandbox.md). The forbidden-file guard runs first and
// refuses in a checkout that holds or links real data. Writes every report and summary.md to
// sandbox-output/ (git-ignored) or --out, and prints the summary. Exit code 1 when the guard refuses or a
// planted case doesn't come out as planted. The run itself is runSandbox in run.ts.

import { resolve } from "node:path";
import { parseSandboxArgs, writeOutput } from "./cli";
import { runSandbox } from "./run";

const ROOT = resolve(import.meta.dirname, "../..");

try {
  const args = parseSandboxArgs(process.argv.slice(2), ROOT, process.env.INIT_CWD ?? process.cwd());
  const run = await runSandbox({
    seed: args.seed,
    root: ROOT,
    onStep: (n, name) => console.error(`Step ${n}: ${name}`),
  });
  writeOutput(args.out, run.files);
  console.log(`\n${run.summary}`);
  console.log(`Output: ${args.out}`);
  if (!run.ok) process.exitCode = 1;
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
