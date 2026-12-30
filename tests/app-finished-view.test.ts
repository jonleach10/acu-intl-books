// What the screens say of a finished year: finished-view.ts, on Node. Made-up data only.

import { describe, expect, it } from "vitest";
import {
  afterYearFailure,
  finishedMonthPage,
  finishedYearAsked,
  yearCard,
  type YearRead,
  yearsToRead,
} from "../src/app/web/finished-view";
import { finishedLine, LINES, YEAR, yearView } from "./helpers/finished-view";
import { octoberView } from "./helpers/month-items";

const VIEW = { ...octoberView(), finishedYears: [YEAR, { ...YEAR, year: 2024 }] };
const read = (over = {}): YearRead => ({ state: "shown", view: yearView(over), failure: null });
const FAILED = { message: "Couldn't read it.", problemId: "p1" };

describe("which finished years are read", () => {
  it("is those that are open on the page and the one of the month in the address, each once", () => {
    expect(yearsToRead(VIEW, [], null)).toEqual([]);
    expect(yearsToRead(VIEW, [2024], null)).toEqual([2024]);
    expect(yearsToRead(VIEW, [2025], "2025-03")).toEqual([2025]);
    expect(yearsToRead(VIEW, [], "2025-03")).toEqual([2025]);
    // A year that isn't finished any more.
    expect(yearsToRead(octoberView(), [2025], "2025-03")).toEqual([]);
    expect(yearsToRead(null, [2025], "2025-03")).toEqual([]);
  });

  it("goes by the year in the address: a month of an open year is none", () => {
    expect(finishedYearAsked(VIEW, "2025-03")).toBe(VIEW.finishedYears[0]);
    expect(finishedYearAsked(VIEW, "2026-10")).toBeNull();
    expect(finishedYearAsked(VIEW, null)).toBeNull();
  });
});

describe("a finished year's line", () => {
  it("says when the year was finished, and nothing more while it is closed", () => {
    expect(yearCard(YEAR, false, read())).toEqual({
      name: "2025",
      finished: "Finished on 20.02.2026",
      changing: null,
      open: false,
      inside: null,
    });
  });

  it("has each month with how many bank lines it has, and how many have no receipt", () => {
    const { inside } = yearCard(YEAR, true, read());
    expect(inside).toEqual({
      loading: null,
      failure: null,
      months: [
        { key: "2025-01", name: "January", note: "No bank lines", open: null },
        { key: "2025-03", name: "March", note: "4 bank lines, 1 with no receipt", open: null },
        { key: "2025-04", name: "April", note: "1 bank line", open: null },
      ],
    });
  });

  it("says that it loads, and what went wrong; a later failure keeps the months and says how old they are", () => {
    expect(yearCard(YEAR, true, undefined).inside).toMatchObject({ loading: "Loading 2025...", months: [] });
    const failed = afterYearFailure(undefined, FAILED);
    expect(yearCard(YEAR, true, failed).inside).toEqual({ loading: null, failure: FAILED, months: [] });
    const later = yearCard(YEAR, true, afterYearFailure(read(), FAILED)).inside!;
    expect(later.failure).toEqual({
      message: "Couldn't read it. This page shows what was read on 10.11.2026.",
      problemId: "p1",
    });
    expect(later.months).toHaveLength(3);
  });
});

describe("a finished month's page", () => {
  it("says that the year is finished, counts the receipts, and shows every line at once", () => {
    const page = finishedMonthPage(YEAR, "2025-03", read());
    expect(page).toMatchObject({
      title: "March 2025",
      lede: "Bank lines on the test copy, read on 10.11.2026.",
      loading: null,
      failure: null,
    });
    expect(page.month).toMatchObject({
      big: "Finished",
      rest: "2025 was finished on 20.02.2026. You can read this month, but nothing in it can be changed.",
      counts: "4 bank lines: 2 have a receipt, 1 needs none and 1 has none.",
    });
    expect(page.month!.rows.map((r) => [r.name, r.tag, r.category, r.receipt.text])).toEqual([
      ["Example Bus", "Excursion", "Travel", "Open Receipt"],
      ["Example Post", "", "Books", "Not a Drive file"],
      ["Example Cafe", "", "", "No receipt"],
      ["Demo Bank", "", "Bank Fees", "Not needed"],
    ]);
    expect(page.month!.rows.map((r) => r.receipt.link)).toEqual([
      "https://drive.google.com/file/d/demo-file/view",
      null,
      null,
      null,
    ]);
  });

  it.each([
    [[], "No bank lines."],
    [LINES.slice(0, 1), "1 bank line: 1 has a receipt."],
    [[LINES[2]!, LINES[2]!], "2 bank lines: 2 have none."],
    [[LINES[0]!, LINES[3]!, LINES[3]!], "3 bank lines: 1 has a receipt and 2 need none."],
  ])("words its counts: %#", (lines, says) => {
    const months = [{ key: "2025-03", name: "March 2025", lines }];
    expect(finishedMonthPage(YEAR, "2025-03", read({ months })).month!.counts).toBe(says);
  });

  it("has a name for a line with no vendor, and shows two that can't be named apart", () => {
    const line = finishedLine({ vendor: "", key: null });
    const months = [{ key: "2025-03", name: "March 2025", lines: [line, line] }];
    const { rows } = finishedMonthPage(YEAR, "2025-03", read({ months })).month!;
    expect(rows.map((r) => [r.key, r.name])).toEqual([
      ["line 0", "No vendor"],
      ["line 1", "No vendor"],
    ]);
  });

  it("loads, fails, or has no such month, each in words", () => {
    expect(finishedMonthPage(YEAR, "2025-03", undefined)).toMatchObject({ title: "2025", loading: "Loading 2025..." });
    const failed = afterYearFailure(undefined, FAILED);
    expect(finishedMonthPage(YEAR, "2025-03", failed)).toMatchObject({ failure: FAILED, month: null });
    expect(finishedMonthPage(YEAR, "2025-07", read())).toMatchObject({
      failure: { message: "The test copy for 2025 has no tab for this month." },
      month: null,
    });
  });
});
