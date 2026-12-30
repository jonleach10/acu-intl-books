// The text-only check's entry point, run by .claude/hooks/text-only-check before a Bash call that may hold words an "ask"
// rule stops for, with the hook's JSON on stdin. Exit 2 refuses the call, and Claude reads why on stderr. Anything else,
// a failure too, leaves the call to the permission rules, which ask as they did before. See textOnlyRefusal.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { askedWords, textOnlyRefusal } from "./text-only";

const input = JSON.parse(readFileSync(0, "utf8")) as { tool_name?: unknown; tool_input?: { command?: unknown } };
const command = input.tool_input?.command;
if (input.tool_name === "Bash" && typeof command === "string") {
  const settings = readFileSync(join(import.meta.dirname, "../../.claude/settings.json"), "utf8");
  const refusal = textOnlyRefusal(command, askedWords(settings));
  if (refusal !== null) {
    process.stderr.write(`${refusal}\n`);
    process.exitCode = 2;
  }
}
