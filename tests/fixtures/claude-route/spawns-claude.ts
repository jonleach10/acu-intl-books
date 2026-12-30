// Planted for tests/claude-route.test.ts: a module outside claude-cli.ts that runs Claude Code. The guard must catch
// it. Nothing imports it and nothing calls its function; it is only read as text.
import { spawn } from "node:child_process";

export function readWithClaude(prompt: string): void {
  spawn("claude", ["--print", prompt]);
}
