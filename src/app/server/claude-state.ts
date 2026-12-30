// Claude's sign-in on this Mac, as the app knows it: one AppClaude per app, beside AppAmazon, held in memory. It checks
// once at launch and again when the admin asks, always in the background: no request, run or Quit waits for a check, so
// one that hangs, fails or answers after Quit leaves the app as it was. It writes nothing and sends nothing. The check
// itself is a port (ClaudeSessionPort). The routes in routes/claude-state.ts only call this module.
//
// The admin's account is in the signed-in line, so they can see which one this Mac uses. It goes into no log line and no
// problem.

import type { ClaudeView } from "../api";
import { errorFacts } from "../../shared/problem-report/frames";
import {
  CLAUDE_TEXT,
  type ClaudeCheck,
  claudeOn,
  type ClaudeSessionPort,
  claudeStatus,
  claudeStatusText,
} from "../../shared/reading/claude-status";
import type { AppProblems } from "./problems";

/** Check Again while this app's own run is starting, so there is no lock yet to name it by. */
export const CHECK_WHILE_RUNNING = "A run is going. Try again when it finishes.";

export interface AppClaudeOptions {
  /** Claude Code's sign-in on this Mac. */
  session: () => ClaudeSessionPort;
  /**
   * The Support email in Settings, or null while none could be read since launch: the account is then taken as the
   * admin's, and no run can start.
   */
  supportEmail: () => string | null;
  /** Keeps a check that failed, for Stuck. */
  problems: AppProblems;
  log: (line: string) => void;
}

export class AppClaude {
  /** The last check's answer; null until the launch's check has one. */
  private known: ClaudeCheck | null = null;
  private checking = false;

  constructor(private readonly opts: AppClaudeOptions) {}

  /**
   * Starts a check in the background, unless one is going. The launch calls it once, then only Check Again. There is no
   * time limit here: the port ends its own check, and until it does the state is `checking` and Claude is off.
   */
  check(): void {
    if (this.checking) return;
    this.checking = true;
    void this.run();
  }

  /** What the screens see, and whether Claude may read. It only looks: it never starts a check. */
  view(): ClaudeView {
    if (this.checking || this.known === null) return { state: "checking", line: CLAUDE_TEXT.checking, on: false };
    const status = claudeStatus(this.known, this.opts.supportEmail());
    return { state: status.state, line: claudeStatusText(status), on: claudeOn(status) };
  }

  private async run(): Promise<void> {
    // The launch goes on first. Getting the port is inside the try, since that may fail too.
    await Promise.resolve();
    try {
      this.known = await this.opts.session().check();
    } catch (err) {
      this.known = { state: "not-answering" };
      // The error's text can hold a path or the account, so the problem has its code only and the log Node's code.
      this.opts.problems.record({ code: "claude-not-answering", source: "claude-check" });
      const { code } = errorFacts(err);
      this.opts.log(`Claude's sign-in check failed${code === null ? "" : ` (${code})`}`);
    } finally {
      this.checking = false;
    }
  }
}
