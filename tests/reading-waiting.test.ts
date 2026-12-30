// Receipts waiting on Claude (#62, 62a, kind 5, Seam 2): pure, with no store and no Claude. What a run's reading
// step raises, changes and resolves on the kind 5 lines, and what Keep Waiting does. Plan 62 §5.4; Q6 (a): the line's
// Wait from is the only "waiting since"; Q7 (a): Claude going off makes open Waiting lines Needs You, and Keep Waiting
// isn't offered while it's off. File IDs are made up.

import { describe, expect, it } from "vitest";
import { CLAUDE_TEXT, type ClaudeStatus } from "../src/shared/reading/claude-status";
import { keepWaiting, planWaiting, type WaitingInput, type WaitLine } from "../src/shared/reading/waiting";

const ON: ClaudeStatus = { state: "signed-in", account: null };
const OFF: ClaudeStatus = { state: "not-signed-in" };
const TODAY = "20.11.2026";

function plan(over: Partial<WaitingInput>) {
  return planWaiting({
    waiting: [],
    settled: [],
    open: [],
    status: ON,
    today: TODAY,
    waitForClaudeDays: 3,
    ...over,
  });
}

const line = (fileId: string, waitFrom: string, state: WaitLine["state"] = "waiting"): WaitLine => ({
  fileId,
  waitFrom,
  state,
});

describe("planWaiting: a new waiting scan", () => {
  it("raises a Waiting line from today when Claude is on and didn't answer", () => {
    const p = plan({ waiting: [{ fileId: "scan-a", why: "claude-failed" }] });
    expect(p).toEqual({ raise: [line("scan-a", TODAY)], update: [], resolve: [] });
  });

  it("raises a Needs You line at once when Claude is off", () => {
    for (const status of [
      { state: "not-signed-in" },
      { state: "not-installed" },
      { state: "support-account" },
    ] as const) {
      const p = plan({ status, waiting: [{ fileId: "scan-a", why: "claude-off" }] });
      expect(p.raise).toEqual([line("scan-a", TODAY, "needs-you")]);
    }
  });

  it("raises Needs You at once when the run went without Claude, even if the status says on", () => {
    const p = plan({ status: ON, waiting: [{ fileId: "scan-a", why: "claude-off" }] });
    expect(p.raise).toEqual([line("scan-a", TODAY, "needs-you")]);
  });

  it("raises Needs You at once when the program waits 0 days for Claude", () => {
    const p = plan({ waitForClaudeDays: 0, waiting: [{ fileId: "scan-a", why: "claude-failed" }] });
    expect(p.raise).toEqual([line("scan-a", TODAY, "needs-you")]);
  });

  it("raises one line for a scan listed twice", () => {
    const p = plan({
      waiting: [
        { fileId: "scan-a", why: "claude-failed" },
        { fileId: "scan-a", why: "claude-failed" },
      ],
    });
    expect(p.raise).toEqual([line("scan-a", TODAY)]);
  });

  it("raises lines in the order the scans waited", () => {
    const p = plan({
      waiting: [
        { fileId: "scan-c", why: "claude-failed" },
        { fileId: "scan-a", why: "claude-failed" },
      ],
    });
    expect(p.raise.map((l) => l.fileId)).toEqual(["scan-c", "scan-a"]);
  });
});

describe("planWaiting: an open line", () => {
  it("keeps its Wait from when its scan waits again, and raises no second line", () => {
    const p = plan({
      open: [line("scan-a", "19.11.2026")],
      waiting: [{ fileId: "scan-a", why: "claude-failed" }],
    });
    expect(p).toEqual({ raise: [], update: [], resolve: [] });
  });

  it("stays Waiting until Wait from plus the program's days, and is Needs You from that day", () => {
    const open = [line("scan-a", "18.11.2026")];
    expect(plan({ open, today: "20.11.2026" }).update).toEqual([]);
    expect(plan({ open, today: "21.11.2026" }).update).toEqual([line("scan-a", "18.11.2026", "needs-you")]);
    expect(plan({ open, today: "22.11.2026", waitForClaudeDays: 4 }).update).toEqual([
      line("scan-a", "18.11.2026", "needs-you"),
    ]);
  });

  it("turns Needs You when Claude goes off, keeping its Wait from (Q7 (a))", () => {
    const p = plan({
      status: OFF,
      open: [line("scan-a", TODAY)],
      waiting: [{ fileId: "scan-a", why: "claude-off" }],
    });
    expect(p.update).toEqual([line("scan-a", TODAY, "needs-you")]);
    expect(p.raise).toEqual([]);
  });

  it("turns Needs You when the run went without Claude, as a new scan in the same run does (Q7 (a))", () => {
    const p = plan({
      status: ON,
      open: [line("scan-old", "19.11.2026")],
      waiting: [
        { fileId: "scan-old", why: "claude-off" },
        { fileId: "scan-new", why: "claude-off" },
      ],
    });
    expect(p.raise).toEqual([line("scan-new", TODAY, "needs-you")]);
    expect(p.update).toEqual([line("scan-old", "19.11.2026", "needs-you")]);
  });

  it("stays Needs You when Claude comes back on, until the run reads it (Q7 (a))", () => {
    const open = [line("scan-a", TODAY, "needs-you")];
    expect(plan({ status: ON, open })).toEqual({ raise: [], update: [], resolve: [] });
    expect(plan({ status: ON, open, waiting: [{ fileId: "scan-a", why: "claude-failed" }] })).toEqual({
      raise: [],
      update: [],
      resolve: [],
    });
  });

  it("stays Waiting when Claude comes back on, its timer running from its Wait from", () => {
    const open = [line("scan-a", "19.11.2026")];
    expect(plan({ status: ON, open }).update).toEqual([]);
  });

  it("is left alone when its scan neither waited nor settled this run", () => {
    expect(plan({ open: [line("scan-a", TODAY)] })).toEqual({ raise: [], update: [], resolve: [] });
  });
});

describe("planWaiting: resolving", () => {
  it("resolves an open line as Read when free reading or Claude read its scan", () => {
    const p = plan({ open: [line("scan-a", "10.11.2026", "needs-you")], settled: [{ fileId: "scan-a", how: "read" }] });
    expect(p).toEqual({
      raise: [],
      update: [],
      resolve: [{ fileId: "scan-a", how: "read", words: "Read" }],
    });
  });

  it("resolves as held before reading, or no longer in the inbox, with their words", () => {
    const p = plan({
      open: [line("scan-a", TODAY), line("scan-b", TODAY)],
      settled: [
        { fileId: "scan-a", how: "held" },
        { fileId: "scan-b", how: "gone" },
      ],
    });
    expect(p.resolve).toEqual([
      { fileId: "scan-a", how: "held", words: CLAUDE_TEXT.resolved.held },
      { fileId: "scan-b", how: "gone", words: CLAUDE_TEXT.resolved.gone },
    ]);
    expect(CLAUDE_TEXT.resolved.held).toBe("Held before reading");
    expect(CLAUDE_TEXT.resolved.gone).toBe("No longer in the inbox");
  });

  it("resolves nothing for a scan settled with no open line", () => {
    expect(plan({ settled: [{ fileId: "scan-a", how: "read" }] })).toEqual({ raise: [], update: [], resolve: [] });
  });

  it("lets a settled scan win over a wait for the same scan: no raise, and its open line resolves", () => {
    const fresh = plan({
      waiting: [{ fileId: "scan-a", why: "claude-failed" }],
      settled: [{ fileId: "scan-a", how: "read" }],
    });
    expect(fresh).toEqual({ raise: [], update: [], resolve: [] });
    const open = plan({
      open: [line("scan-a", "01.11.2026")],
      waiting: [{ fileId: "scan-a", why: "claude-failed" }],
      settled: [{ fileId: "scan-a", how: "held" }],
    });
    expect(open).toEqual({
      raise: [],
      update: [],
      resolve: [{ fileId: "scan-a", how: "held", words: "Held before reading" }],
    });
  });

  it("resolves a line read by Claude on a later run, with Claude back on", () => {
    const first = plan({ status: OFF, waiting: [{ fileId: "scan-a", why: "claude-off" }] });
    expect(first.raise).toEqual([line("scan-a", TODAY, "needs-you")]);
    const next = plan({
      status: ON,
      today: "21.11.2026",
      open: first.raise,
      settled: [{ fileId: "scan-a", how: "read" }],
    });
    expect(next.resolve).toEqual([{ fileId: "scan-a", how: "read", words: "Read" }]);
  });
});

describe("planWaiting: what the plan holds", () => {
  it("holds no text from a scan: only file IDs, dates, states and its own words", () => {
    const leak = { vendor: "Muster Cafe", text: "DE00 1234 5678 9012 3456 78", note: "card 0007" };
    const p = plan({
      waiting: [{ fileId: "scan-a", why: "claude-failed", ...leak } as never],
      settled: [{ fileId: "scan-b", how: "read", ...leak } as never],
      open: [{ ...line("scan-b", TODAY), ...leak } as never, { ...line("scan-c", "01.11.2026"), ...leak } as never],
    });
    expect(p.raise).toHaveLength(1);
    expect(p.update).toHaveLength(1);
    expect(p.resolve).toHaveLength(1);
    const json = JSON.stringify(p);
    for (const value of Object.values(leak)) expect(json).not.toContain(value);
  });

  it("refuses a date that isn't DD.MM.YYYY", () => {
    expect(() => plan({ today: "2026-11-20" })).toThrow(/DD\.MM\.YYYY/);
    expect(() => plan({ open: [line("scan-a", "2026-11-01")] })).toThrow(/DD\.MM\.YYYY/);
  });
});

describe("keepWaiting", () => {
  it("moves Wait from to today and puts the line back to Waiting, for another wait", () => {
    expect(keepWaiting(line("scan-a", "10.11.2026", "needs-you"), ON, TODAY)).toEqual({
      ok: true,
      line: line("scan-a", TODAY),
    });
  });

  it("is a Waiting line the next run leaves alone until the program's days have passed again", () => {
    const kept = keepWaiting(line("scan-a", "10.11.2026", "needs-you"), ON, TODAY);
    if (!kept.ok) throw new Error("expected Keep Waiting to work");
    expect(plan({ open: [kept.line], today: "22.11.2026" }).update).toEqual([]);
    expect(plan({ open: [kept.line], today: "23.11.2026" }).update).toEqual([line("scan-a", TODAY, "needs-you")]);
  });

  it("is refused while Claude is off, since waiting can't get the receipt read (Q7 (a))", () => {
    for (const status of [
      { state: "not-signed-in" },
      { state: "not-installed" },
      { state: "support-account" },
    ] as const) {
      expect(keepWaiting(line("scan-a", "10.11.2026", "needs-you"), status, TODAY)).toEqual({
        ok: false,
        reason: CLAUDE_TEXT.keepWaitingOff,
      });
    }
  });
});

// Signed in but not answering isn't off: off is not signed in, not installed or support's account, and the wait is
// skipped only then, since no retry can work until the admin signs in. A retry can work
// here, so the receipt waits the program's days (#62: "the receipt waits and is retried").
describe("Claude signed in but not answering", () => {
  const NOT_ANSWERING: ClaudeStatus = { state: "not-answering" };

  it("raises a new waiting scan as Waiting, for the program's days", () => {
    const p = plan({ status: NOT_ANSWERING, waiting: [{ fileId: "scan-a", why: "claude-failed" }] });
    expect(p.raise).toEqual([line("scan-a", TODAY)]);
  });

  it("leaves an open Waiting line Waiting until its days are up", () => {
    const open = [line("scan-a", "19.11.2026")];
    const waiting = [{ fileId: "scan-a", why: "claude-failed" }] as const;
    expect(plan({ status: NOT_ANSWERING, open, waiting }).update).toEqual([]);
    expect(plan({ status: NOT_ANSWERING, open, waiting, today: "22.11.2026" }).update).toEqual([
      line("scan-a", "19.11.2026", "needs-you"),
    ]);
  });

  it("lets the admin Keep Waiting", () => {
    expect(keepWaiting(line("scan-a", "17.11.2026", "needs-you"), NOT_ANSWERING, TODAY)).toEqual({
      ok: true,
      line: line("scan-a", TODAY),
    });
  });
});
