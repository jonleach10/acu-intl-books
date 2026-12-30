// What the months screens decide apart from a month's own page: the month the address asks for, when the window's focus
// reads the months again, what a failed read leaves on the screen, each month's row, the sidebar's count and the items in
// no month. Pure, on Node. Synthetic data.

import { describe, expect, it } from "vitest";
import type { ItemView, MonthLine } from "../src/app/api";
import {
  afterFailure,
  askedMonth,
  failureWords,
  FOCUS_READ_EVERY_MS,
  monthAddress,
  monthRow,
  noMonthOpened,
  noMonthView,
  pressNoMonth,
  readOnFocus,
  sidebarCount,
} from "../src/app/web/months-view";
import { bankLine, cash, item, octoberView, onLine } from "./helpers/month-items";

describe("the address", () => {
  it("names the month whose page is open, so Back and a reload keep it, and none for the list", () => {
    expect([monthAddress("2026-10"), monthAddress(null)]).toEqual(["?month=2026-10", "/"]);
    expect(askedMonth(monthAddress("2026-10"))).toBe("2026-10");
    expect([askedMonth(""), askedMonth("?month=")]).toEqual([null, null]);
  });
});

describe("reading again when the window comes back into focus (Q4)", () => {
  it("reads at most once every 30 seconds", () => {
    expect(FOCUS_READ_EVERY_MS).toBe(30_000);
    expect(readOnFocus(100_000, 100_000 + 29_999)).toBe(false);
    expect(readOnFocus(100_000, 130_000)).toBe(true);
  });

  it("reads on the first focus when nothing has been read yet", () => {
    expect(readOnFocus(null, 5)).toBe(true);
  });
});

describe("a read that fails", () => {
  const failure = { message: "Couldn't read the sheet.", problemId: "p1" };
  const shown = { state: "shown", view: octoberView(), failure: null } as const;

  it("keeps what was read before, and says so with the day it was read", () => {
    const after = afterFailure(shown, failure);

    expect(after).toEqual({ ...shown, failure });
    expect(failureWords(after)).toBe("Couldn't read the sheet. This page shows what was read on 10.11.2026.");
    // A second one takes the first one's place.
    expect(afterFailure(after, { message: "Gone." })).toEqual({ ...shown, failure: { message: "Gone." } });
  });

  it("is all there is when nothing was read before", () => {
    const first = afterFailure({ state: "loading" }, failure);

    expect(first).toEqual({ state: "failed", failure });
    expect(failureWords(first)).toBe("Couldn't read the sheet.");
    expect([failureWords(shown), failureWords({ state: "loading" })]).toEqual([null, null]);
  });
});

describe("a month's row in the list", () => {
  const row = (month: Partial<MonthLine>, open: ItemView[] = [], unread = false) => {
    const view = octoberView({ month, open, items: { unread } });
    return monthRow(view, view.months[0]!);
  };
  const done = { state: "done", stateLabel: "Done" } as const;

  it("isn't called done while its items couldn't be read, and says the rest as the server does", () => {
    expect(row(done, [], true).state).toEqual({ label: "Not Known", tint: null });
    expect(row(done).state).toEqual({ label: "Done", tint: "done" });
    for (const [state, stateLabel] of [
      ["waiting", "Waiting"],
      ["needs-you", "Needs You"],
    ] as const)
      expect(row({ state, stateLabel }, [], true).state).toEqual({ label: stateLabel, tint: state });
  });

  it("says how many more items need the admin than the bank lines it counts, after the server's notes", () => {
    const books = bankLine({ vendor: "Example Books", state: "needs-you" });
    const others = [
      cash(),
      item({ id: "scan" }),
      item({ id: "later", state: "waiting" }),
      item({ id: "no", month: null }),
    ];
    const notes = ["Cash unaccounted: €37.60."];

    expect(row({ notes, needsYou: 1 }, [onLine(1, books), ...others]).notes).toEqual([
      ...notes,
      "2 more items need you, on no bank line.",
    ]);
    expect(row({ needsYou: 0 }, [item({ id: "scan" })]).notes).toEqual(["1 item needs you, on no bank line."]);
    expect(row({ needsYou: 1 }, [onLine(1, books)]).notes).toEqual([]);
  });

  it("leaves out the old receipts that don't hold the month open", () => {
    const months = [{ month: "2026-10", needsYou: 1, waiting: 0, apart: ["old"] }];
    const view = octoberView({ open: [item({ id: "old" }), item({ id: "scan" })], items: { months } });
    expect(monthRow(view, view.months[0]!).notes).toEqual(["1 item needs you, on no bank line."]);
  });
});

describe("the sidebar's count", () => {
  const count = (needsYou: number, unread = false) =>
    sidebarCount({ state: "shown", view: octoberView({ items: { needsYou, unread } }), failure: null });

  it("is the server's, and is said in words", () => {
    expect([count(1), count(31)]).toEqual([
      { shown: "1", said: "1 item needs you" },
      { shown: "31", said: "31 items need you" },
    ]);
  });

  it("says that it is short when some items couldn't be read, also when it knows of none", () => {
    expect([count(1, true), count(31, true), count(0, true)]).toEqual([
      { shown: "1+", said: "At least 1 item needs you. Some items couldn't be read." },
      { shown: "31+", said: "At least 31 items need you. Some items couldn't be read." },
      { shown: "-", said: "Some items couldn't be read, so it isn't known how many need you." },
    ]);
  });

  it("isn't there with nothing to do, or while it isn't known", () => {
    expect([
      count(0),
      sidebarCount({ state: "loading" }),
      sidebarCount({ state: "failed", failure: { message: "Couldn't read the sheet." } }),
    ]).toEqual([null, null, null]);
  });
});

describe("the items in no month", () => {
  it("are listed under the server's sentence, one open at a time, and nothing is there without any", () => {
    const sharing = item({
      id: "sharing",
      month: null,
      what: "A shared folder",
      where: "Demo drive",
      label: "Ask Someone",
    });
    const view = octoberView({
      open: [item({ id: "in-october" }), sharing, item({ id: null, month: null })],
      items: { noMonth: "2 items are in no month, so no month's page lists them." },
    });

    const shown = noMonthView(view, "sharing")!;

    expect(shown.says).toBe("2 items are in no month, so no month's page lists them.");
    expect(shown.slips.map((s) => [s.name, s.open])).toEqual([
      ["A shared folder", true],
      ["A receipt", false],
    ]);
    expect(shown.slips[0]!.facts).toEqual([
      { term: "Where It Is", texts: ["Demo drive"] },
      { term: "Label", texts: ["Ask Someone"] },
    ]);
    expect(noMonthView(octoberView({ open: [item({})] }), null)).toBeNull();
  });

  it("have their label on the closed slip, and among what an opened one says", () => {
    const view = octoberView({
      open: [item({ id: "a", month: null, label: "Ask Someone" }), item({ id: "b", month: null })],
      items: { noMonth: "2 items are in no month, so no month's page lists them." },
    });
    const tags = (open: string | null) => noMonthView(view, open)!.slips.map((s) => s.tag);

    expect([tags(null), tags("a")]).toEqual([
      ["Ask Someone", null],
      [null, null],
    ]);
  });

  it("are open one at a time, and a press closes the one that was", () => {
    const view = octoberView({
      open: [item({ id: "a", month: null }), item({ id: "b", month: null })],
      items: { noMonth: "2 items are in no month, so no month's page lists them." },
    });
    const pressed = (open: string | null, key: string) => pressNoMonth(noMonthView(view, open), key);

    expect(noMonthOpened(noMonthView(view, "a"))).toEqual(["a"]);
    expect([pressed(null, "a"), pressed("a", "b"), pressed("a", "a")]).toEqual([
      { open: "a", closed: [] },
      { open: "b", closed: ["a"] },
      { open: null, closed: ["a"] },
    ]);
  });
});
