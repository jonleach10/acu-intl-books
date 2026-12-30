// Claude's status on this Mac (#62, 62a, Seam 2): pure, with no Claude. What each sign-in check means, when Claude
// is on, support's sign-in (Q4 (a)), and every text the admin reads about Claude. No test here, or anywhere, runs
// `claude`: the real check is 62b's, in claude-cli.ts.

import { describe, expect, it } from "vitest";
import {
  CLAUDE_TEXT,
  claudeOff,
  claudeOn,
  claudeStatus,
  claudeStatusText,
  waitingHead,
  type ClaudeCheck,
  type ClaudeSessionPort,
  type ClaudeStatus,
} from "../src/shared/reading/claude-status";

const SUPPORT = "support@example.org";

describe("claudeStatus", () => {
  it.each<[string, ClaudeCheck]>([
    ["signed in with an account", { state: "signed-in", account: "admin@example.org" }],
    ["signed in with no account the check can print", { state: "signed-in", account: null }],
    ["not signed in", { state: "not-signed-in" }],
    ["not answering", { state: "not-answering" }],
    ["not installed", { state: "not-installed" }],
  ])("keeps the check as the status when %s", (_what, check) => {
    expect(claudeStatus(check, SUPPORT)).toEqual(check);
  });

  it("is support's account when the check's account is support's email, in any case and with spaces around it", () => {
    expect(claudeStatus({ state: "signed-in", account: SUPPORT }, SUPPORT)).toEqual({ state: "support-account" });
    expect(claudeStatus({ state: "signed-in", account: " Support@Example.ORG " }, SUPPORT)).toEqual({
      state: "support-account",
    });
    expect(claudeStatus({ state: "signed-in", account: SUPPORT }, "SUPPORT@example.org")).toEqual({
      state: "support-account",
    });
  });

  it("is never support's account when the check prints no account, or Settings has no support email", () => {
    expect(claudeStatus({ state: "signed-in", account: null }, SUPPORT)).toEqual({ state: "signed-in", account: null });
    expect(claudeStatus({ state: "signed-in", account: SUPPORT }, null)).toEqual({
      state: "signed-in",
      account: SUPPORT,
    });
    expect(claudeStatus({ state: "signed-in", account: "" }, "")).toEqual({ state: "signed-in", account: "" });
    expect(claudeStatus({ state: "signed-in", account: " " }, "  ")).toEqual({ state: "signed-in", account: " " });
  });

  it("never makes a signed-out check support's account", () => {
    expect(claudeStatus({ state: "not-signed-in" }, SUPPORT)).toEqual({ state: "not-signed-in" });
  });
});

describe("claudeOn", () => {
  it.each<[ClaudeStatus, boolean]>([
    [{ state: "signed-in", account: "admin@example.org" }, true],
    [{ state: "signed-in", account: null }, true],
    [{ state: "not-signed-in" }, false],
    [{ state: "not-answering" }, false],
    [{ state: "not-installed" }, false],
    [{ state: "support-account" }, false],
  ])("is %o: %s", (status, on) => {
    expect(claudeOn(status)).toBe(on);
  });
});

describe("claudeOff", () => {
  it.each<[ClaudeStatus, boolean]>([
    [{ state: "signed-in", account: null }, false],
    [{ state: "not-answering" }, false],
    [{ state: "not-signed-in" }, true],
    [{ state: "not-installed" }, true],
    [{ state: "support-account" }, true],
  ])("is %o: %s, since off is not signed in, not installed or support's account (plan 62 §5.2)", (status, off) => {
    expect(claudeOff(status)).toBe(off);
  });
});

describe("claudeStatusText, the Settings line", () => {
  it("says the ticket's words, word for word, when Claude isn't signed in", () => {
    expect(claudeStatusText({ state: "not-signed-in" })).toBe("Claude: not signed in, months run without it");
  });

  it("names the account when the check prints it, and leaves it out when it doesn't", () => {
    expect(claudeStatusText({ state: "signed-in", account: "admin@example.org" })).toBe(
      "Claude: signed in as admin@example.org",
    );
    expect(claudeStatusText({ state: "signed-in", account: null })).toBe("Claude: signed in");
    expect(claudeStatusText({ state: "signed-in", account: "  " })).toBe("Claude: signed in");
  });

  it("gives each other state its own words", () => {
    expect(claudeStatusText({ state: "support-account" })).toBe(CLAUDE_TEXT.supportAccount);
    expect(claudeStatusText({ state: "not-installed" })).toBe(CLAUDE_TEXT.notInstalled);
    expect(claudeStatusText({ state: "not-answering" })).toBe(CLAUDE_TEXT.notAnswering);
    const lines = new Set(
      (["not-signed-in", "not-answering", "not-installed", "support-account"] as const).map((state) =>
        claudeStatusText({ state }),
      ),
    );
    expect(lines.size).toBe(4);
  });

  it("tells support's account to sign in with the admin's own, so this Mac uses the admin's subscription", () => {
    expect(CLAUDE_TEXT.supportAccount).toBe(
      "Claude is signed in with support's account. Sign in with your own, so this Mac uses your subscription.",
    );
  });
});

describe("waitingHead, the head line of a receipt waiting to be read", () => {
  it("says Claude isn't signed in when it isn't", () => {
    expect(waitingHead({ state: "not-signed-in" }, 0)).toBe(
      "Claude isn't signed in on this Mac, so this receipt wasn't read.",
    );
  });

  it("says why Claude can't read for each other state it's off in, never that it hasn't answered", () => {
    for (const state of ["not-installed", "support-account"] as const) {
      const head = waitingHead({ state }, 4);
      expect(head).toMatch(/so this receipt wasn't read\.$/);
      expect(head).not.toMatch(/hasn't answered/);
    }
  });

  it("counts the days Claude hasn't answered while it's on", () => {
    const on: ClaudeStatus = { state: "signed-in", account: null };
    expect(waitingHead(on, 4)).toBe("Claude hasn't answered for 4 days.");
    expect(waitingHead(on, 1)).toBe("Claude hasn't answered for 1 day.");
    expect(waitingHead(on, 0)).toBe("Claude hasn't answered today.");
  });

  it("counts the days from Wait from while Claude is signed in but not answering, since that isn't off", () => {
    const notAnswering: ClaudeStatus = { state: "not-answering" };
    expect(waitingHead(notAnswering, 4)).toBe("Claude hasn't answered for 4 days.");
    expect(waitingHead(notAnswering, 1)).toBe("Claude hasn't answered for 1 day.");
    expect(waitingHead(notAnswering, 0)).toBe("Claude hasn't answered today.");
  });
});

describe("CLAUDE_TEXT", () => {
  /** Every string the table gives, its functions called with sample values. */
  const everyText = (): string[] =>
    Object.values(CLAUDE_TEXT).flatMap((v): string[] => {
      if (typeof v === "string") return [v];
      if (typeof v === "function") return [1, 2].map((n) => (v as (n: number) => string)(n));
      return Object.values(v);
    });

  it("is ASCII only, so any line of it can reach a run line or the log", () => {
    const texts = everyText();
    expect(texts.length).toBeGreaterThan(10);
    for (const text of texts) expect(text).toMatch(/^[\x20-\x7e]+$/);
  });

  it("never says log in, please or sorry, and has no em dash", () => {
    for (const text of everyText()) expect(text).not.toMatch(/log ?in|please|sorry|—|–/i);
  });

  it("counts receipts in the run line", () => {
    expect(CLAUDE_TEXT.runLine(1)).toBe("Claude didn't answer, so 1 receipt waits for the next run.");
    expect(CLAUDE_TEXT.runLine(3)).toBe("Claude didn't answer, so 3 receipts wait for the next run.");
  });

  it("words a resolved line as read, held before reading, or no longer in the inbox", () => {
    expect(CLAUDE_TEXT.resolved).toEqual({
      read: "Read",
      held: "Held before reading",
      gone: "No longer in the inbox",
    });
  });
});

describe("ClaudeSessionPort", () => {
  it("is a check that answers with a ClaudeCheck, so a fake can stand in for claude-cli.ts", async () => {
    const fake: ClaudeSessionPort = { check: async () => ({ state: "not-installed" }) };
    expect(claudeStatus(await fake.check(), SUPPORT)).toEqual({ state: "not-installed" });
  });
});
