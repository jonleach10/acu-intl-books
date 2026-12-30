// Months in a sentence, as an import's preview and its result name them, and the cash lines whose amount can't be read.

import { describe, expect, it } from "vitest";
import type { MonthGap, UnreadCash } from "../src/app/server/month-status";
import { cashNextStep, gapSentences, monthsInWords, noCashTab } from "../src/app/server/month-words";
import { parseMoneyFormat } from "../src/shared/program-format";

const of = (year: number, ...months: number[]) => months.map((month) => ({ year, month }));

describe("months in a sentence", () => {
  it.each([
    [[], ""],
    [of(2026, 10), "October"],
    [of(2026, 10, 11), "October and November"],
    [of(2026, 9, 10, 11), "September, October and November"],
    [[...of(2026, 12), ...of(2027, 1)], "December 2026 and January 2027"],
  ])("%j is %s", (months, words) => {
    expect(monthsInWords(months)).toBe(words);
  });
});

describe("what to do about a month's cash", () => {
  const NOTHING = { leftCents: 0, shortCents: 0, withoutReceipt: [], notCounted: { before: true, after: true } };
  const PAID = { tab: "Cash", row: 5, date: null, vendor: "Example Market", cents: 500 };
  const next = (year: number, month: number, gap: Partial<Parameters<typeof cashNextStep>[0]>, on: number) =>
    cashNextStep({ year, month, ...NOTHING, ...gap }, { year: on, month: 1, day: 12 });
  const CORRECT =
    "Look in Receipts for those that were paid in cash. If something on the Cash tab is wrong or missing, ask support.";
  const ASK = "A cash withdrawal may be missing, or an amount may be wrong. Ask support to look at the Cash tab.";
  const OVER_NEW_YEAR =
    "Cash withdrawn in 2026 and spent in 2027 can show in both years for now. Ask support before you change anything.";

  it("is Receipts, for cash left and payments with no receipt", () => {
    expect(next(2026, 10, { leftCents: 100 }, 2026)).toBe(CORRECT);
    expect(next(2026, 1, { withoutReceipt: [PAID] }, 2027)).toBe(CORRECT);
  });

  it("is support for payments with too little cash, and first where that cash may be from before New Year", () => {
    const from = (year: number) =>
      `If the cash was withdrawn in ${year}, ask support before you change anything. Otherwise: ${CORRECT}`;
    expect(next(2027, 2, { shortCents: 100 }, 2027)).toBe(ASK);
    expect(next(2026, 10, { shortCents: 100, withoutReceipt: [PAID] }, 2026)).toBe(from(2025));
  });

  it("is to ask support first where the turn of the year can be all there is to it", () => {
    expect(next(2026, 12, { leftCents: 100 }, 2027)).toBe(OVER_NEW_YEAR);
    expect(next(2027, 1, { shortCents: 100 }, 2027)).toBe(OVER_NEW_YEAR);
    // December's, before the year is over.
    expect(next(2026, 12, { leftCents: 100 }, 2026)).toBe(CORRECT);
  });

  it("asks nobody about a turn of the year that is counted across, both years being open (#633)", () => {
    const across = { before: false, after: false };
    expect(next(2026, 12, { leftCents: 100, notCounted: { before: true, after: false } }, 2027)).toBe(CORRECT);
    expect(next(2027, 1, { shortCents: 100, notCounted: across }, 2027)).toBe(ASK);
    expect(next(2027, 2, { shortCents: 100, notCounted: across }, 2027)).toBe(ASK);
  });

  it("is nothing more when only an amount can't be read, which says itself what to fix", () => {
    expect(next(2026, 10, {}, 2026)).toBeNull();
  });
});

describe("a year whose finance sheet has no Cash tab", () => {
  const titles = (...names: string[]) => names.map((title) => ({ title }));
  const MONTHS = titles("(12) December 2025", "(1) January 2026", "(2) February 2026");

  it("is named, once however many months it has, and none is when each has one", () => {
    expect(noCashTab(MONTHS, titles("Cash 2026"))).toEqual([
      "The finance sheet for 2025 has no Cash tab, so its cash isn't here.",
    ]);
    expect(noCashTab(MONTHS, [])).toHaveLength(2);
    expect(noCashTab(MONTHS, titles("Cash 2025", "Cash 2026"))).toEqual([]);
  });

  it("isn't guessed at when a Cash tab doesn't say its year", () => {
    expect(noCashTab(MONTHS, titles("Cash"))).toEqual([]);
  });
});

describe("cash lines whose amount can't be read", () => {
  const PROGRAM = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" } as const;
  const OCTOBER = { year: 2026, month: 10 };
  const line = (vendor: string, day: number | null, on: UnreadCash["on"] = "cash line"): UnreadCash => ({
    on,
    vendor,
    date: day === null ? null : { ...OCTOBER, day },
  });
  const says = (...unread: UnreadCash[]) => {
    const gap: MonthGap = {
      kind: "cash-unaccounted",
      cashTabs: ["Cash"],
      ...OCTOBER,
      leftCents: 0,
      shortCents: 0,
      withdrawals: [],
      shortPayments: [],
      withoutReceipt: [],
      unread,
      notCounted: { before: true, after: true },
      across: null,
      state: "needs-you",
      needsYouFrom: { year: 2026, month: 11, day: 7 },
    };
    return gapSentences(PROGRAM, OCTOBER, gap);
  };

  it("are named, three at most, with no bank identifier", () => {
    expect(says(line("Example Bank 12345678", 3, "bank line"))).toEqual([
      "The amount of the bank line Example Bank … on 03.10.2026 can't be read. Ask support to correct it.",
    ]);
    expect(says(line("Example Kiosk", 4), line("", null))).toEqual([
      "The amounts of the cash line Example Kiosk on 04.10.2026 and the cash line can't be read. Ask support to correct them.",
    ]);
    const five = [1, 2, 3, 4, 5].map((day) => line("Example Kiosk", day));
    expect(says(...five)[0]).toContain("on 03.10.2026 and 2 more lines can't be read.");
  });
});
