// The gh text hook's entry point: `tsx scripts/guard/gh-hook.ts`, run by .claude/hooks/gh-text-check before every
// Bash call, with the hook's JSON on stdin. Exit 0 lets the call run; exit 2 blocks it, and Claude reads why on
// stderr. A failure to run blocks too. See checkGhCommand in ./gh.

import { readFileSync } from "node:fs";
import { checkGhCommand } from "./gh";
import { realPaths, realPorts } from "./real-ports";

try {
  const input = JSON.parse(readFileSync(0, "utf8")) as {
    tool_name?: unknown;
    tool_input?: { command?: unknown };
    cwd?: unknown;
  };
  if (input.tool_name === "Bash") {
    const command = input.tool_input?.command;
    if (typeof command !== "string") throw new Error("the Bash call has no command.");
    const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd();
    const said: string[] = [];
    const say = (line: string) => void said.push(`The gh text check: ${line}`);
    const problems = await checkGhCommand(command, cwd, process.env, realPorts, realPaths(), say);
    if (problems.length > 0) {
      const refused = "The gh text check refused this command. Nothing below shows a value.";
      process.stderr.write(`${[...said, refused, ...problems].join("\n")}\n`);
      process.exitCode = 2;
    } else if (said.length > 0) {
      // Claude Code shows a hook's stderr only when it blocks. This is how one that lets the call run is heard.
      process.stdout.write(`${JSON.stringify({ systemMessage: said.join("\n") })}\n`);
    }
  }
} catch (err) {
  process.stderr.write(
    `The gh text check couldn't run, so the command is blocked: ${err instanceof Error ? err.message : err}\n`,
  );
  process.exitCode = 2;
}
