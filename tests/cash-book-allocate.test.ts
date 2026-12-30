// Seam 2 (#65a): the cash allocator, pure, on synthetic cells. Each Cash tab payment uses up the oldest cash still
// unspent, in two passes (plan §4.1, Q1 (c)). Made-up vendors and amounts.

import { describe, expect, it } from "vitest";
import { allocateCash as allocateTabs, type AllocateInput, cashRuns } from "../src/shared/cash-book/allocate";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import type { CellInfo } from "../src/shared/sheet-cells";
import { planCashBalance } from "../src/tools/cash-balance/balance";

const DEFAULT = { cashWithdrawalCategory: "CASH WITHDRAW" };

/** With the one Cash tab a sheet by itself has. */
type OneTab = Omit<AllocateInput, "cashTabs"> & { cashCells: CellInfo[][] };
const allocateCash = ({ cashCells, ...input }: OneTab) =>
  allocateTabs({ ...input, cashTabs: [{ title: "Cash", cells: cashCells }] });

interface AllocateCase {
  tabs: { title: string; cells: CellInfo[][] }[];
  cash: CellInfo[][];
}

/** A month tab's bank line, in the seven month columns: Date, Vendor, Amount, Category, Details, Receipt, Reference. */
function bankLine(date: string, amount: string, category = "CASH WITHDRAW", vendor = "Beispielbank ATM"): CellInfo[] {
  return [cell(date), cell(vendor), cell(amount), cell(category), cell(""), cell("N/A"), cell("")];
}

function tab(title: string, rows: CellInfo[][]) {
  return { title, cells: [headerRow(), ...rows] };
}

/** A Cash tab payment line (no header): Date, Vendor, Amount, Category, Details, balance, receipt. */
function paid(date: string, amount: string, vendor = "Fiktiv Kiosk", receipt = "Paper receipt"): CellInfo[] {
  return [cell(date), cell(vendor), cell(amount), cell(""), cell("CASH PAYMENT"), cell(""), cell(receipt)];
}

/** A line of either tab with this Amount cell: both have it in the third column. */
const withAmount = (row: CellInfo[], amount: CellInfo): CellInfo[] => row.map((c, i) => (i === 2 ? amount : c));

describe("allocateCash: carry-over between months", () => {
  it("uses up cash withdrawn at a month's end with payments on both sides of it: nothing is left or short", () => {
    const result = allocateCash({
      monthTabs: [tab("(9) September 2026", [bankLine("29.09.2026", "€100.00")]), tab("(10) October 2026", [])],
      cashCells: [paid("30.09.2026", "€40.00"), paid("02.10.2026", "€60.00")],
      program: DEFAULT,
    });

    expect(result.withdrawals.map((w) => [w.tab, w.row, w.cashCents, w.leftCents])).toEqual([
      ["(9) September 2026", 2, 10000, 0],
    ]);
    expect(result.payments.map((p) => [p.line.row, p.shortCents])).toEqual([
      [1, 0],
      [2, 0],
    ]);
    expect([result.leftCents, result.shortCents]).toEqual([0, 0]);
  });
});

describe("allocateCash: the plan's worked examples (§4.1)", () => {
  it("leaves cash on the newer withdrawal when the older one is used up first", () => {
    const result = allocateCash({
      monthTabs: [
        tab("(9) September 2026", [bankLine("04.09.2026", "€100.00")]),
        tab("(10) October 2026", [bankLine("03.10.2026", "€50.00")]),
      ],
      cashCells: [paid("20.09.2026", "€30.00"), paid("05.10.2026", "€90.00")],
      program: DEFAULT,
    });

    expect(result.withdrawals.map((w) => [w.tab, w.usedBy, w.leftCents])).toEqual([
      [
        "(9) September 2026",
        [
          { tab: "Cash", row: 1, cents: 3000 },
          { tab: "Cash", row: 2, cents: 7000 },
        ],
        0,
      ],
      ["(10) October 2026", [{ tab: "Cash", row: 2, cents: 2000 }], 3000],
    ]);
    expect(result.payments.map((p) => p.shortCents)).toEqual([0, 0]);
    expect([result.leftCents, result.shortCents]).toEqual([3000, 0]);
  });

  it("leaves a payment short when the cash withdrawn is all used up", () => {
    const result = allocateCash({
      monthTabs: [tab("(9) September 2026", [bankLine("04.09.2026", "€100.00")]), tab("(10) October 2026", [])],
      cashCells: [paid("12.09.2026", "€55.00"), paid("01.10.2026", "€75.00", "Muster Wochenmarkt")],
      program: DEFAULT,
    });

    expect(result.payments.map((p) => [p.line.vendor, p.uses, p.shortCents])).toEqual([
      ["Fiktiv Kiosk", [{ tab: "(9) September 2026", row: 2, cents: 5500 }], 0],
      ["Muster Wochenmarkt", [{ tab: "(9) September 2026", row: 2, cents: 4500 }], 3000],
    ]);
    expect([result.leftCents, result.shortCents]).toEqual([0, 3000]);
  });
});

describe("cashRuns", () => {
  it.each([
    [["Cash"], [["Cash"]]],
    [["Cash 2025", "Cash 2026", "Cash 2027"], [["Cash 2025", "Cash 2026", "Cash 2027"]]],
    [
      ["Cash 2027", "Cash 2025", "Cash 2028"],
      [["Cash 2025"], ["Cash 2027", "Cash 2028"]],
    ],
    [[], []],
  ])("makes of %j the runs %j: years that follow each other", (titles, runs) => {
    expect(cashRuns(titles)).toEqual(runs);
  });
});

describe("allocateCash: across the year end (#633)", () => {
  const DECEMBER = tab("(12) December 2026", [bankLine("29.12.2026", "€100.00")]);
  const JANUARY = tab("(1) January 2027", [bankLine("20.01.2027", "€50.00")]);
  const opening = (amount: string, details = "CASH CARRIED OVER", category = "") => [
    cell("01.01.2027"),
    cell(""),
    cell(amount),
    cell(category),
    cell(details),
    cell(""),
    cell(""),
  ];
  const both = (first: CellInfo[][], next: CellInfo[][]) =>
    allocateTabs({
      monthTabs: [DECEMBER, JANUARY],
      cashTabs: [
        { title: "Cash 2026", cells: first },
        { title: "Cash 2027", cells: next },
      ],
      program: DEFAULT,
    });

  it("lets a payment of January use December's cash, and names each by its own Cash tab", () => {
    const { withdrawals, payments, leftCents, shortCents } = both(
      [paid("30.12.2026", "€60.00")],
      [paid("02.01.2027", "€40.00", "Muster Wochenmarkt")],
    );
    // The two lines have the same row, each on its own tab.
    expect(withdrawals.map((w) => [w.tab, w.usedBy, w.leftCents])).toEqual([
      [
        "(12) December 2026",
        [
          { tab: "Cash 2026", row: 1, cents: 6000 },
          { tab: "Cash 2027", row: 1, cents: 4000 },
        ],
        0,
      ],
      ["(1) January 2027", [], 5000],
    ]);
    expect(payments.map((p) => [p.tab, p.line.vendor, p.shortCents])).toEqual([
      ["Cash 2026", "Fiktiv Kiosk", 0],
      ["Cash 2027", "Muster Wochenmarkt", 0],
    ]);
    expect([leftCents, shortCents]).toEqual([5000, 0]);
  });

  it.each(["", "€40.00"])(
    "counts the opening line for nothing beside the old year's own lines: amount %j",
    (amount) => {
      const result = both([paid("30.12.2026", "€60.00")], [opening(amount), paid("02.01.2027", "€40.00")]);
      expect(result.carried).toEqual([]);
      expect([result.leftCents, result.shortCents, result.payments.length]).toEqual([5000, 0, 2]);
    },
  );

  /** The old year finished: 2027's sheet alone. */
  const alone = (...cells: CellInfo[][]) =>
    allocateTabs({ monthTabs: [JANUARY], cashTabs: [{ title: "Cash 2027", cells }], program: DEFAULT });

  it("has the cash carried over once the old year is finished, and uses it before any withdrawal", () => {
    const result = alone(opening("€40.00"), paid("02.01.2027", "€40.00"), paid("21.01.2027", "€10.00"));
    expect(result.carried).toMatchObject([
      { tab: "Cash 2027", row: 1, year: 2027, month: 1, amountCents: 4000, leftCents: 0 },
    ]);
    expect(result.withdrawals.map((w) => [w.usedBy, w.leftCents])).toEqual([
      [[{ tab: "Cash 2027", row: 3, cents: 1000 }], 4000],
    ]);
    // Without its amount, the payment of 02.01 takes the cash of 20.01.
    expect(alone(opening(""), paid("02.01.2027", "€40.00"))).toMatchObject({ carried: [], leftCents: 1000 });
  });

  it("takes an opening line for no withdrawal, whatever its Category, and for no payment", () => {
    const result = alone(opening("€40.00", "Cash carried over from 2026", "CASH WITHDRAW"));
    expect([result.carried.length, result.withdrawals.length, result.payments.length]).toEqual([1, 1, 0]);
  });
});

describe("allocateCash: its total is cash-balance's", () => {
  /** A Cash tab withdrawal line: kind 10 leaves these to cash-balance's pairing. */
  const cashWithdrawal = (date: string, amount: string): CellInfo[] => [
    cell(date),
    cell("Beispielbank ATM"),
    cell(amount),
    cell("CASH WITHDRAW"),
    cell(""),
    cell(""),
    cell(""),
  ];
  const CASES: [string, AllocateCase][] = [
    [
      "carry-over",
      {
        tabs: [tab("(9) September 2026", [bankLine("29.09.2026", "€100.00")]), tab("(10) October 2026", [])],
        cash: [paid("30.09.2026", "€40.00"), paid("02.10.2026", "€60.00")],
      },
    ],
    [
      "twins: two withdrawals of one date and amount, with their Cash tab lines",
      {
        tabs: [tab("(9) September 2026", [bankLine("04.09.2026", "€50.00"), bankLine("04.09.2026", "€50.00")])],
        cash: [
          cashWithdrawal("04.09.2026", "€50.00"),
          cashWithdrawal("04.09.2026", "€50.00"),
          paid("09.09.2026", "€75.00"),
        ],
      },
    ],
    [
      "same-day withdrawals of different amounts, and a payment with no receipt",
      {
        tabs: [tab("(9) September 2026", [bankLine("04.09.2026", "€20.00"), bankLine("04.09.2026", "€80.00")])],
        cash: [paid("04.09.2026", "€90.00", "Fiktiv Kiosk", ""), paid("15.09.2026", "€25.00")],
      },
    ],
    [
      "an undated payment",
      {
        tabs: [tab("(9) September 2026", [bankLine("04.09.2026", "€100.00")])],
        cash: [paid("sometime", "€30.00"), paid("12.09.2026", "€80.00")],
      },
    ],
    [
      "two years, and a payment before any withdrawal",
      {
        tabs: [
          tab("(12) December 2025", [bankLine("20.12.2025", "€60.00")]),
          tab("(1) January 2026", [bankLine("05.01.2026", "€40.00"), bankLine("06.01.2026", "€4.20", "Groceries")]),
        ],
        cash: [paid("18.12.2025", "€10.00"), paid("02.01.2026", "€55.00"), paid("07.01.2026", "€50.00")],
      },
    ],
    [
      "amounts by the number their cells hold, and two that can't be read",
      {
        tabs: [
          tab("(9) September 2026", [
            withAmount(bankLine("08.09.2026", ""), cell("100.00 €", 100)),
            bankLine("09.09.2026", "fifty"),
          ]),
        ],
        cash: [withAmount(paid("12.09.2026", ""), cell("12.50 €", 12.5)), paid("13.09.2026", "about 12")],
      },
    ],
    ["no withdrawals at all", { tabs: [tab("(9) September 2026", [])], cash: [paid("12.09.2026", "€20.00")] }],
  ];

  it.each(CASES)("left − short = cash-balance's unaccounted with no manifest: %s", (_name, c) => {
    const result = allocateCash({ monthTabs: c.tabs, cashCells: c.cash, program: DEFAULT });
    const cli = planCashBalance({ cashCells: c.cash, monthTabs: c.tabs, manifest: [] });

    expect(result.leftCents - result.shortCents).toBe(cli.totals.unaccountedCents);
  });

  it.each(CASES)("never leaves cash on a withdrawal and a payment short at once: %s", (_name, c) => {
    const result = allocateCash({ monthTabs: c.tabs, cashCells: c.cash, program: DEFAULT });

    expect(result.leftCents === 0 || result.shortCents === 0).toBe(true);
  });
});

describe("allocateCash: the program's withdrawal Category", () => {
  it("counts the rows of the program's Category, ignoring case, and not CASH WITHDRAW's", () => {
    const result = allocateCash({
      monthTabs: [
        tab("(9) September 2026", [bankLine("04.09.2026", "€100.00", "Bargeld"), bankLine("17.09.2026", "€35.00")]),
      ],
      cashCells: [],
      program: { cashWithdrawalCategory: "BARGELD" },
    });

    expect(result.withdrawals.map((w) => [w.row, w.amountCents])).toEqual([[2, 10000]]);
  });
});

describe("allocateCash: the card fee (Q120, held)", () => {
  it("takes no fee by default: a withdrawal's cash is its bank amount", () => {
    const result = allocateCash({
      monthTabs: [tab("(9) September 2026", [bankLine("04.09.2026", "€100.00")])],
      cashCells: [],
      program: DEFAULT,
    });

    expect(result.withdrawals[0]).toMatchObject({ amountCents: 10000, feeCents: 0, cashCents: 10000 });
  });

  it("lowers a withdrawal's cash by the fee feeOf gives it, before allocation", () => {
    const result = allocateCash({
      monthTabs: [tab("(9) September 2026", [bankLine("04.09.2026", "€100.00"), bankLine("20.09.2026", "€50.00")])],
      cashCells: [paid("25.09.2026", "€140.00")],
      program: DEFAULT,
      feeOf: (w) => (w.row === 2 ? 250 : 0),
    });

    expect(result.withdrawals.map((w) => [w.row, w.feeCents, w.cashCents, w.leftCents])).toEqual([
      [2, 250, 9750, 0],
      [3, 0, 5000, 750],
    ]);
  });
});

describe("allocateCash: pass 2", () => {
  it("covers a payment dated before the only withdrawal from it: paid out of pocket and taken back later", () => {
    const result = allocateCash({
      monthTabs: [tab("(9) September 2026", [bankLine("10.09.2026", "€50.00")])],
      cashCells: [paid("05.09.2026", "€20.00")],
      program: DEFAULT,
    });

    expect(result.payments[0]).toMatchObject({ uses: [{ row: 2, cents: 2000 }], shortCents: 0 });
    expect([result.leftCents, result.shortCents]).toEqual([3000, 0]);
  });

  it("takes a payment with no readable date last, after every dated one", () => {
    const result = allocateCash({
      monthTabs: [tab("(9) September 2026", [bankLine("04.09.2026", "€100.00")])],
      cashCells: [paid("sometime", "€30.00", "Beispiel Copyshop"), paid("12.09.2026", "€80.00")],
      program: DEFAULT,
    });

    expect(result.payments.map((p) => [p.line.vendor, p.shortCents])).toEqual([
      ["Beispiel Copyshop", 1000],
      ["Fiktiv Kiosk", 0],
    ]);
  });

  it("uses a withdrawal with no readable date only in pass 2, after the dated ones", () => {
    const result = allocateCash({
      monthTabs: [tab("(9) September 2026", [bankLine("??", "€40.00"), bankLine("04.09.2026", "€100.00")])],
      cashCells: [paid("12.09.2026", "€120.00")],
      program: DEFAULT,
    });

    expect(result.withdrawals.map((w) => [w.row, w.date === null, w.leftCents])).toEqual([
      [3, false, 0],
      [2, true, 2000],
    ]);
    expect(result.payments[0]!.uses).toEqual([
      { tab: "(9) September 2026", row: 3, cents: 10000 },
      { tab: "(9) September 2026", row: 2, cents: 2000 },
    ]);
  });
});
