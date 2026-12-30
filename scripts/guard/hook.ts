// The git hooks' entry point: `tsx scripts/guard/hook.ts <hook> [args]`, run by the shims in .githooks/ from the
// checkout the hook belongs to. Exit 0 lets git go on; anything else stops it. A failure to run stops it too.

import { readFileSync } from "node:fs";
import { HOOKS, type HookName } from "./hooks";
import { realPaths, realPorts } from "./real-ports";
import { runHook } from "./run-hook";

const [hook, ...args] = process.argv.slice(2);

try {
  if (!HOOKS.includes(hook as HookName)) throw new Error(`Unknown hook: ${hook}.`);
  const stdin = hook === "pre-push" ? readFileSync(0, "utf8") : "";
  process.exitCode = await runHook(hook as HookName, args, stdin, process.env, realPorts, realPaths(), (text) =>
    process.stderr.write(text),
  );
} catch (err) {
  process.stderr.write(
    `The real-data guard (${hook}) couldn't run, so git stops: ${err instanceof Error ? err.message : err}\n`,
  );
  process.exitCode = 2;
}
