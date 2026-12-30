// In-memory fake of Claude Code's sign-in on this Mac: it answers what a test or the sandbox says, and starts nothing.

import type { ClaudeCheck, ClaudeSessionPort } from "../../shared/reading/claude-status";

export class FakeClaudeSession implements ClaudeSessionPort {
  /** Set: a check throws it instead of answering. */
  fails: Error | null = null;
  /** Set: a check ends only once this does. A promise that never settles is a check that hangs. */
  until: Promise<void> | null = null;
  /** How many checks were asked for. */
  checks = 0;

  constructor(public answer: ClaudeCheck = { state: "not-installed" }) {}

  async check(): Promise<ClaudeCheck> {
    this.checks++;
    await this.until;
    if (this.fails !== null) throw this.fails;
    return this.answer;
  }
}
