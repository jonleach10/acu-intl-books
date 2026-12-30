// What the page of a finished year's month says of opening it for changes and closing it: open-month-view.ts, and what
// finished-view.ts shows of a month that is open. On Node. Made-up data only.

import { describe, expect, it } from "vitest";
import type { FinishedYear } from "../src/app/api";
import { finishedMonthPage, openedMonthLines, yearCard, type YearRead } from "../src/app/web/finished-view";
import {
  type OpenAction,
  openAtFirst,
  openedWords,
  openMonthView,
  openNotices,
  openReducer,
} from "../src/app/web/open-month-view";
import { finishedLine, LINES, YEAR, yearView } from "./helpers/finished-view";
import { octoberView } from "./helpers/month-items";

const MARCH = { key: "2025-03", name: "March 2025" };
const APRIL = { key: "2025-04", name: "April 2025" };
const opened = (month: typeof MARCH, over = {}) => ({ ...month, on: "10.11.2026", by: "Demo Admin", ...over });
const SHUT: FinishedYear = { ...YEAR, canOpen: true };
const OPEN: FinishedYear = { ...SHUT, opened: opened(MARCH) };
const after = (...actions: OpenAction[]) => actions.reduce(openReducer, openAtFirst);
const HELD = "A run is going.";

describe("the button", () => {
  it("isn't there for a year whose months can't be opened", () => {
    expect(openMonthView(YEAR, MARCH, openAtFirst, null)).toBeNull();
  });

  it("opens a closed month, and closes an open one", () => {
    expect(openMonthView(SHUT, MARCH, openAtFirst, null)).toEqual({
      alert: null,
      result: null,
      button: { step: "open", label: "Open for Changes", why: null, note: null },
      step: null,
    });
    expect(openMonthView(OPEN, MARCH, openAtFirst, null)!.button).toEqual({
      step: "close",
      label: "Close Month",
      why: null,
      note: "Select a bank line to change it.",
    });
  });

  it("says why it is unavailable: a run, or another month of the year that is open", () => {
    expect(openMonthView(OPEN, MARCH, openAtFirst, HELD)!.button).toMatchObject({
      why: "Close Month is unavailable. A run is going.",
      note: null,
    });
    expect(openMonthView(OPEN, APRIL, openAtFirst, null)!.button).toMatchObject({
      step: "open",
      why: "Open for Changes is unavailable. March 2025 is open for changes. Close it first.",
    });
  });
});

describe("the confirm", () => {
  const asks = after({ type: "pressed", step: "open" });
  const closes = after({ type: "pressed", step: "close" });

  it("says before opening what can be changed, that it stays open, and who may have read the month", () => {
    const { button, step } = openMonthView(SHUT, MARCH, asks, null)!;
    expect(button).toBeNull();
    expect(step).toMatchObject({
      title: "Open March 2025 for changes?",
      confirm: "Open for Changes",
      cancel: "Cancel",
      sending: false,
      why: null,
    });
    expect(step!.says.join(" ")).toMatch(
      /Category and tag.*No run and no bank import.*stays open until somebody closes it.*rest of 2025 stays finished.*finance contact may have read/,
    );
  });

  it("lists before closing what was changed, as far as that is known", () => {
    const says = (state: ReturnType<typeof after>) => {
      const { says, changes, then } = openMonthView(OPEN, MARCH, state, null)!.step!;
      return [says[0], changes, then !== null];
    };
    expect(says(closes)).toEqual(["Looking at what was changed...", [], true]);
    expect(says(openReducer(closes, { type: "changes-read", changes: [] }))).toEqual([
      "Nothing was changed since it was opened.",
      [],
      false,
    ]);
    expect(says(openReducer(closes, { type: "changes-read", changes: ["Changed Category"] }))).toEqual([
      "Changed since it was opened:",
      ["Changed Category"],
      true,
    ]);
    expect(says(openReducer(closes, { type: "changes-unread", message: "Try again." }))).toEqual([
      "What was changed since it was opened can't be shown. Try again.",
      [],
      true,
    ]);
  });

  it("asks before closing to finish a receipt whose file is still in the inbox", () => {
    const first = (halfFiled?: number) => {
      const read = openReducer(closes, { type: "changes-read", changes: ["Filed"], halfFiled });
      return openMonthView(OPEN, MARCH, read, null)!.step!.first;
    };
    expect(first()).toBeNull();
    expect(first(1)).toMatch(/^1 receipt is on its bank line, .*Finish it on the Receipts page before you close/);
    expect(first(2)).toMatch(
      /^2 receipts are on their bank lines, .*Finish them on the Receipts page before you close/,
    );
  });

  it("goes when the month was opened or closed elsewhere meanwhile", () => {
    expect(openMonthView(OPEN, MARCH, asks, null)).toMatchObject({ step: null, button: { step: "close" } });
    expect(openMonthView(SHUT, MARCH, closes, null)).toMatchObject({ step: null, button: { step: "open" } });
  });

  it("can't be confirmed while a run is going, nor cancelled while it is sent", () => {
    expect(openMonthView(SHUT, MARCH, asks, HELD)!.step!.why).toBe("Open for Changes is unavailable. A run is going.");
    const sent = openReducer(asks, { type: "sent" });
    expect(openMonthView(SHUT, MARCH, sent, HELD)!.step).toMatchObject({ sending: true, why: null });
    expect(openReducer(sent, { type: "cancelled" })).toBe(sent);
    expect(openReducer(sent, { type: "pressed", step: "close" })).toBe(sent);
    expect(openReducer(asks, { type: "cancelled" })).toEqual(openAtFirst);
  });

  it("stays with the reason when it is refused", () => {
    const failure = { message: "April 2025 is open for changes. Close it first." };
    const refused = after({ type: "pressed", step: "open" }, { type: "sent" }, { type: "failed", failure });
    expect(openMonthView(SHUT, MARCH, refused, null)).toMatchObject({ alert: failure, step: { sending: false } });
  });

  it("takes an answer about the changes only for the confirm that asked", () => {
    expect(openReducer(asks, { type: "changes-read", changes: ["Changed Category"] })).toBe(asks);
    expect(openReducer(openAtFirst, { type: "changes-unread", message: "No." })).toBe(openAtFirst);
  });
});

describe("once it is closed", () => {
  const closedWith = (...read: OpenAction[]) =>
    after({ type: "pressed", step: "close" }, ...read, { type: "sent" }, { type: "done" });

  it.each<[OpenAction[], string]>([
    [[{ type: "changes-read", changes: [] }], "March 2025 is closed. Nothing was changed."],
    [[{ type: "changes-read", changes: ["one"] }], "March 2025 is closed. 1 change was made. The Runs page shows it."],
    [
      [{ type: "changes-read", changes: ["one", "two"] }],
      "March 2025 is closed. 2 changes were made. The Runs page shows each.",
    ],
    [[], "March 2025 is closed. The Runs page shows each change."],
  ])("says so with how much was changed: %#", (read, says) => {
    expect(openMonthView(SHUT, MARCH, closedWith(...read), null)!.result).toBe(says);
  });

  it("says nothing of it once the month is open again, nor after an opening", () => {
    expect(openMonthView(OPEN, MARCH, closedWith(), null)!.result).toBeNull();
    const done = after({ type: "pressed", step: "open" }, { type: "sent" }, { type: "done" });
    expect(done).toEqual(openAtFirst);
  });
});

describe("what tells of an open month elsewhere", () => {
  it("is a notice on Months for each, with what is known of its opening", () => {
    expect(openNotices([OPEN, YEAR])).toEqual([
      {
        key: "2025-03",
        says: "March 2025 is open for changes. Opened by Demo Admin on 10.11.2026.",
        go: "Go to March 2025",
      },
    ]);
    expect(openedWords(opened(MARCH, { on: null }))).toBe("Opened by Demo Admin.");
    expect(openedWords(opened(MARCH, { on: null, by: "" }))).toBe("");
  });

  it("is its year's line, closed or opened", () => {
    const read: YearRead = { state: "shown", view: yearView(), failure: null };
    expect(yearCard(OPEN, false, undefined).changing).toBe("March is open for changes");
    expect(yearCard(OPEN, true, read).inside!.months.map((m) => m.open)).toEqual([null, "Open for changes", null]);
    expect(yearCard(SHUT, true, read)).toMatchObject({ changing: null });
  });
});

describe("the page of an open month", () => {
  const read = (over = {}): YearRead => ({ state: "shown", view: yearView(over), failure: null });

  it("says since when, and its lines open to their form", () => {
    const { month } = finishedMonthPage(OPEN, "2025-03", read());
    expect([month!.big, month!.rest]).toEqual([
      "Open for Changes",
      "Opened by Demo Admin on 10.11.2026. The rest of 2025 stays finished.",
    ]);
    // Only a line with no receipt says how one gets there.
    expect(month!.rows.map((r) => r.opens)).toEqual(
      LINES.map((l) => ({
        line: l.key,
        file: l.receipt.kind === "none" ? expect.stringContaining("on the Receipts page") : null,
      })),
    );
  });

  it("opens no line of another month, nor of one that is closed, which says how to open it", () => {
    for (const [year, asked] of [
      [OPEN, "2025-04"],
      [SHUT, "2025-03"],
    ] as const)
      expect(finishedMonthPage(year, asked, read()).month!.rows.every((r) => r.opens === null)).toBe(true);
    expect(finishedMonthPage(SHUT, "2025-03", read()).month!.rest).toBe(
      "2025 was finished on 20.02.2026. You can read this month. To change something in it, open it first.",
    );
  });

  it("says why no month opens when support has something to fix in the list", () => {
    const cantOpen =
      'No month can be opened for changes: The Finance sheets tab has no header "Opened on". Call support.';
    expect(finishedMonthPage({ ...YEAR, cantOpen }, "2025-03", read()).month!.rest).toBe(
      `2025 was finished on 20.02.2026. You can read this month. ${cantOpen}`,
    );
  });

  it("says why a line that can't be named has no form, and sends nobody into the finance sheet", () => {
    const months = [{ ...MARCH, lines: [finishedLine({ vendor: "Example Cafe", key: null })] }];
    expect(finishedMonthPage(OPEN, "2025-03", read({ months })).month!.rows[0]!.opens).toEqual({
      notSet: "Its date or its amount can't be read, so its Category can't be set here. Call support.",
    });
  });

  it("gives its lines to the form that saves them, and no other month's", () => {
    const view = { ...octoberView(), finishedYears: [OPEN] };
    expect(openedMonthLines(view, { 2025: read() })).toEqual([yearView().months[1]]);
    expect(openedMonthLines(view, {})).toEqual([]);
    expect(openedMonthLines({ ...view, finishedYears: [SHUT] }, { 2025: read() })).toEqual([]);
    expect(openedMonthLines(null, {})).toEqual([]);
  });
});
