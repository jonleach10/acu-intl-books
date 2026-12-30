// Seam 2 (#57): the month status planner, pure, on synthetic cells. Each bank line is Done, Waiting or Needs You;
// each month takes the worst of its lines and month-level gaps. Made-up vendors and amounts.

import { describe, expect, it } from "vitest";
import { planMonthStatus, type StatusInput } from "../src/app/server/month-status";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import type { CalendarDate } from "../src/shared/dates";
import type { CellInfo } from "../src/shared/sheet-cells";

const CHIP = cell("Receipt", { chipUris: ["https://drive.google.com/file/d/demo-file-1/view"] });

/** A month tab's bank line, in the seven month columns: Date, Vendor, Amount, Category, Details, Receipt, Reference. */
function line(date: string | CellInfo, vendor: string, amount: string, category: string, receipt: CellInfo = cell("")) {
  return [
    typeof date === "string" ? cell(date) : date,
    cell(vendor),
    cell(amount),
    cell(category),
    cell(""),
    receipt,
    cell(""),
  ];
}

function tab(title: string, rows: CellInfo[][]) {
  return { title, cells: [headerRow(), ...rows] };
}

const day = (text: string): CalendarDate => {
  const [d, m, y] = text.split(".").map(Number) as [number, number, number];
  return { year: y, month: m, day: d };
};

/** `cashCells`: the one Cash tab's, as a sheet by itself has it. */
function plan({
  cashCells = null,
  ...over
}: Partial<StatusInput> & Pick<StatusInput, "monthTabs"> & { cashCells?: CellInfo[][] | null }) {
  return planMonthStatus({
    cashTabs: cashCells === null ? [] : [{ title: "Cash", cells: cashCells }],
    waitForReceiptDays: 7,
    cashWithdrawalCategory: "CASH WITHDRAW",
    today: day("02.11.2026"),
    ...over,
  });
}

describe("a bank line's state", () => {
  it("is Done with a receipt chip and a Category, or with N/A and a Category", () => {
    const result = plan({
      monthTabs: [
        tab("(10) October 2026", [
          line("01.10.2026", "Muster Bakery", "€4.20", "Groceries", CHIP),
          line("02.10.2026", "Bank fee", "€4.40", "Bank Fees", cell("N/A")),
        ]),
      ],
    });

    expect(result.months[0]!.lines.map((l) => l.state)).toEqual(["done", "done"]);
  });

  it.each([
    ["14.11.2026", 7, "waiting"],
    ["15.11.2026", 7, "needs-you"],
    ["10.11.2026", 3, "waiting"],
    ["11.11.2026", 3, "needs-you"],
  ] as const)("with no receipt, booked 08.11.2026, on %s with a %i-day wait, is %s", (today, wait, state) => {
    const result = plan({
      today: day(today),
      waitForReceiptDays: wait,
      monthTabs: [tab("(11) November 2026", [line("08.11.2026", "Kranich Stationers", "€12.50", "Office")])],
    });

    expect(result.months[0]!.lines[0]).toMatchObject({ state, missingReceipt: true, noCategory: false });
  });

  it("with no receipt, says from when it needs the admin: the booking date plus the wait", () => {
    const result = plan({
      monthTabs: [tab("(11) November 2026", [line("08.11.2026", "Kranich Stationers", "€12.50", "Office")])],
    });

    expect(result.months[0]!.lines[0]!.needsYouFrom).toEqual(day("15.11.2026"));
  });

  it("is timed the same when the date is a Sheets serial", () => {
    // 46334 is 08.11.2026 as Sheets counts days.
    const serial = cell("46334", 46334);
    const result = plan({
      today: day("14.11.2026"),
      monthTabs: [tab("(11) November 2026", [line(serial, "Kranich Stationers", "€12.50", "Office")])],
    });

    expect(result.months[0]!.lines[0]).toMatchObject({ state: "waiting", needsYouFrom: day("15.11.2026") });
  });

  it("with no receipt and a date that can't be read, needs the admin: it can't be timed", () => {
    const result = plan({
      monthTabs: [tab("(11) November 2026", [line("sometime", "Kranich Stationers", "€12.50", "Office")])],
    });

    expect(result.months[0]!.lines[0]).toMatchObject({ state: "needs-you", needsYouFrom: null });
  });

  it("with no Category, needs the admin at once, with a receipt or while its receipt is still waiting", () => {
    const result = plan({
      today: day("09.11.2026"),
      monthTabs: [
        tab("(11) November 2026", [
          line("08.11.2026", "Fiktiv Books", "€27.90", "", CHIP),
          line("08.11.2026", "Beispielbahn Tickets", "€14.60", ""),
        ]),
      ],
    });

    expect(result.months[0]!.lines.map((l) => [l.state, l.missingReceipt, l.noCategory])).toEqual([
      ["needs-you", false, true],
      ["needs-you", true, true],
    ]);
  });

  it("counts a row whose Category needs no receipt but has no N/A yet as missing, with the wait (Q3)", () => {
    const result = plan({
      today: day("20.10.2026"),
      monthTabs: [tab("(10) October 2026", [line("30.09.2026", "Account Management", "€4.40", "Bank Fees")])],
    });

    expect(result.months[0]!.lines[0]).toMatchObject({ state: "needs-you", missingReceipt: true });
  });
});

describe("a month's state", () => {
  const done = line("01.11.2026", "Muster Bakery", "€4.20", "Groceries", CHIP);
  const waiting = line("01.11.2026", "Kranich Stationers", "€12.50", "Office");
  const needsYou = line("01.11.2026", "Fiktiv Books", "€27.90", "");
  const on = (rows: CellInfo[][]) =>
    plan({ today: day("03.11.2026"), monthTabs: [tab("(11) November 2026", rows)] }).months[0]!.state;

  it("is Done when every bank line is", () => {
    expect(on([done, done])).toBe("done");
  });

  it("is Waiting when its only open lines are waiting", () => {
    expect(on([done, waiting])).toBe("waiting");
  });

  it("is Needs You when any line needs the admin", () => {
    expect(on([done, waiting, needsYou])).toBe("needs-you");
  });

  it("is Done with no bank lines", () => {
    expect(on([])).toBe("done");
  });

  it("moves with a stored item on no bank line, which is in no tile", () => {
    const month = (state: "waiting" | "needs-you") =>
      plan({
        today: day("03.11.2026"),
        monthTabs: [tab("(11) November 2026", [done])],
        items: [{ year: 2026, month: 11, line: null, state }],
      }).months[0]!;

    expect(month("waiting").state).toBe("waiting");
    expect(month("needs-you").state).toBe("needs-you");
    expect(month("needs-you").counts).toMatchObject({ bankLines: 1, done: 1, waiting: 0, needsYou: 0 });
  });

  it("holds an item of a month with no tab on the newest tab before it, else on the oldest", () => {
    const states = (year: number, month: number) =>
      plan({
        monthTabs: [tab("(1) January 2027", []), tab("(9) September 2026", []), tab("(11) November 2026", [])],
        items: [{ year, month, line: null, state: "needs-you" }],
      }).months.map((m) => m.state);

    expect(states(2026, 11)).toEqual(["done", "needs-you", "done"]);
    expect(states(2026, 12)).toEqual(["done", "needs-you", "done"]);
    expect(states(2026, 10)).toEqual(["done", "done", "needs-you"]);
    expect(states(2027, 5)).toEqual(["needs-you", "done", "done"]);
    expect(states(2025, 12)).toEqual(["done", "done", "needs-you"]);
  });
});

describe("a stored item on a bank line", () => {
  const NOVEMBER = "(11) November 2026";
  const rows = [
    line("01.11.2026", "Muster Bakery", "€4.20", "Groceries", CHIP),
    line("01.11.2026", "Kranich Stationers", "€12.50", "Office"),
    line("01.11.2026", "Fiktiv Books", "€27.90", ""),
  ];
  const november = (...items: { tab?: string; row: number; state: "waiting" | "needs-you" }[]) =>
    plan({
      today: day("03.11.2026"),
      monthTabs: [tab(NOVEMBER, rows)],
      items: items.map(({ tab = NOVEMBER, row, state }) => ({ year: 2026, month: 11, line: { tab, row }, state })),
    });

  it.each([
    // The three lines are Done, Waiting and Needs You by themselves.
    [2, "waiting", ["waiting", "waiting", "needs-you"]],
    [2, "needs-you", ["needs-you", "waiting", "needs-you"]],
    [3, "waiting", ["done", "waiting", "needs-you"]],
    [3, "needs-you", ["done", "needs-you", "needs-you"]],
    [4, "waiting", ["done", "waiting", "needs-you"]],
  ] as const)(
    "in row %i that is %s makes the line the worse of the two, and the tiles count it",
    (row, state, want) => {
      const result = november({ row, state });
      const month = result.months[0]!;
      const count = (s: string) => want.filter((w) => w === s).length;

      expect(month.lines.map((l) => l.state)).toEqual(want);
      expect(month.counts).toMatchObject({
        bankLines: 3,
        done: count("done"),
        waiting: count("waiting"),
        needsYou: count("needs-you"),
      });
      expect(result.year!.counts).toEqual(month.counts);
    },
  );

  it("changes neither the receipts still missing nor what they add up to", () => {
    const { missing, missingCents } = november().months[0]!.counts;
    expect(november({ row: 2, state: "needs-you" }).months[0]!.counts).toMatchObject({ missing, missingCents });
  });

  it("takes the worst of two on one line, whichever comes first", () => {
    for (const states of [["waiting", "needs-you"] as const, ["needs-you", "waiting"] as const]) {
      expect(november(...states.map((state) => ({ row: 2, state }))).months[0]!.lines[0]!.state).toBe("needs-you");
    }
  });

  it("whose row holds no bank line, or whose tab isn't there, still moves its month and is in no tile", () => {
    const doneOnly = (at: { tab: string; row: number }) =>
      plan({
        monthTabs: [tab(NOVEMBER, rows.slice(0, 1))],
        items: [{ year: 2026, month: 11, line: at, state: "needs-you" }],
      }).months[0]!;
    for (const at of [
      { tab: NOVEMBER, row: 9 },
      { tab: "(12) December 2026", row: 2 },
    ]) {
      expect(doneOnly(at)).toMatchObject({ state: "needs-you", counts: { bankLines: 1, done: 1, needsYou: 0 } });
    }
  });
});

describe("counts", () => {
  const october = tab("(10) October 2026", [
    line("01.10.2026", "Muster Bakery", "€4.20", "Groceries", CHIP),
    line("02.10.2026", "Bank fee", "€4.40", "Bank Fees", cell("N/A")),
    line("03.10.2026", "Kranich Stationers", "€12.50", "Office"),
    line("29.10.2026", "Beispiel Supplies", "€30.00", "Office"),
    line("30.10.2026", "Fiktiv Books", "€27.90", "", CHIP),
    line("31.10.2026", "Amazon", "plus €5.00", "refund"),
  ]);

  it("counts bank lines in each state, and the receipts still missing with their total of payments out", () => {
    const result = plan({ monthTabs: [october] });

    // 03.10 needs the admin (10.10 has passed); 29.10 and the 31.10 credit wait until 05.11 and 07.11; 30.10 has no Category.
    expect(result.months[0]!.counts).toEqual({
      bankLines: 6,
      done: 2,
      waiting: 2,
      needsYou: 2,
      missing: 3,
      missingCents: 4250,
    });
  });

  it("leaves out of the total what the record, the look or the Category says is a payment in", () => {
    const at = (date: string, cents: number) => ({
      tab: "(10) October 2026",
      bookingDate: day(date),
      amountCents: cents,
      vendor: "Example Books",
    });
    const of = (...rows: [date: string, amount: string, category: string][]) =>
      plan({
        monthTabs: [
          tab(
            "(10) October 2026",
            rows.map(([date, amount, category]) => line(date, "Example Books", amount, category)),
          ),
        ],
        record: [at("01.10.2026", 1000), at("02.10.2026", -1000), at("03.10.2026", 1000), at("03.10.2026", -1000)],
      }).months[0]!.counts.missingCents;

    expect(of(["01.10.2026", "€10.00", "Books"])).toBe(0);
    // The bank's sign counts before the Category.
    expect(of(["02.10.2026", "€10.00", "PAYMENT"])).toBe(1000);
    expect(of(["05.10.2026", "+€10.00", "Books"], ["05.10.2026", "€10.00", "refund"])).toBe(0);
    // Nobody can say: the record's two lines disagree, or it has none. A receipt is missing, so it counts.
    expect(of(["03.10.2026", "€10.00", "Books"], ["05.10.2026", "€10.00", "Books"])).toBe(2000);
  });

  it("puts months newest first", () => {
    const result = plan({
      monthTabs: [tab("(9) September 2026", []), october, tab("(11) November 2026", []), tab("Cash", [])],
    });

    expect(result.months.map((m) => m.tab)).toEqual(["(11) November 2026", "(10) October 2026", "(9) September 2026"]);
  });
});

describe("the year so far", () => {
  it("adds up the newest year's month tabs only, and names its first and last month", () => {
    const result = plan({
      monthTabs: [
        tab("(12) December 2025", [line("01.12.2025", "Fiktiv Books", "€27.90", "")]),
        tab("(8) August 2026", [line("01.08.2026", "Muster Bakery", "€4.20", "Groceries", CHIP)]),
        tab("(10) October 2026", [
          line("03.10.2026", "Kranich Stationers", "€12.50", "Office"),
          line("29.10.2026", "Beispiel Supplies", "€30.00", "Office"),
        ]),
        tab("(9) September 2026", [line("03.09.2026", "Beispielbahn Tickets", "€14.60", "Travel")]),
      ],
    });

    expect(result.year).toEqual({
      year: 2026,
      firstMonth: 8,
      lastMonth: 10,
      counts: { bankLines: 4, done: 1, waiting: 1, needsYou: 2, missing: 3, missingCents: 5710 },
      monthsNeedingYou: 2,
    });
  });

  it("is null when the sheet has no month tabs", () => {
    expect(plan({ monthTabs: [] }).year).toBeNull();
  });
});

describe("the tiles add up", () => {
  // A spread of cases: every state, both gaps on one row, an unreadable date, N/A, a credit, an empty month.
  const tabs = [
    tab("(9) September 2026", [
      line("01.09.2026", "Muster Bakery", "€4.20", "Groceries", CHIP),
      line("02.09.2026", "Bank fee", "€4.40", "Bank Fees", cell("N/A")),
      line("03.09.2026", "Kranich Stationers", "€12.50", ""),
      line("??", "Fiktiv Books", "€27.90", "Books"),
    ]),
    tab("(10) October 2026", [
      line("29.10.2026", "Beispiel Supplies", "€30.00", "Office"),
      line("31.10.2026", "Amazon", "plus €5.00", "refund"),
      line("01.10.2026", "Beispielbahn Tickets", "€14.60", "Travel", cell("see the folder")),
    ]),
    tab("(11) November 2026", []),
  ];

  it("done + waiting + needs you = bank lines, for each month and the year", () => {
    const result = plan({ monthTabs: tabs });

    for (const c of [...result.months.map((m) => m.counts), result.year!.counts]) {
      expect(c.done + c.waiting + c.needsYou).toBe(c.bankLines);
    }
    expect(result.year!.counts.bankLines).toBe(7);
  });

  it("missing and its total match the gap export's tally on the same cells", () => {
    const result = plan({ monthTabs: tabs });

    expect(result.months.map((m) => [m.tab, m.counts.missing, m.counts.missingCents])).toEqual([
      ["(11) November 2026", 0, 0],
      ["(10) October 2026", 2, 3000],
      ["(9) September 2026", 2, 4040],
    ]);
  });
});

describe("kind 10: cash unaccounted, oldest cash first (#65a, Q1 (c))", () => {
  const atm = (date: string, amount: string, category = "CASH WITHDRAW") =>
    line(date, "Beispielbank ATM", amount, category, cell("N/A"));
  const september = tab("(9) September 2026", [
    atm("04.09.2026", "€100.00"),
    line("10.09.2026", "Muster Bakery", "€4.20", "Groceries", CHIP),
  ]);
  /** A Cash tab line (no header): Date, Vendor, Amount, Category, Details, balance, receipt. */
  const cashLine = (
    date: string,
    vendor: string,
    amount: string,
    category: string,
    details: string,
    receipt: string,
  ) => [cell(date), cell(vendor), cell(amount), cell(category), cell(details), cell(""), cell(receipt)];
  const withdrawal = cashLine("04.09.2026", "Beispielbank ATM", "€100.00", "CASH WITHDRAW", "", "");
  const payment = (date: string, amount: string, vendor = "Fiktiv Kiosk", receipt = "Paper receipt") =>
    cashLine(date, vendor, amount, "", "CASH PAYMENT", receipt);

  it("has no gap when the cash withdrawn is all paid out with receipts", () => {
    const month = plan({ monthTabs: [september], cashCells: [withdrawal, payment("12.09.2026", "€100.00")] })
      .months[0]!;

    expect([month.state, month.gaps]).toEqual(["done", []]);
  });

  it("gives neither month a gap when cash withdrawn at a month's end is spent on both sides of it (the review's probe)", () => {
    const result = plan({
      today: day("20.11.2026"),
      monthTabs: [
        tab("(9) September 2026", [atm("29.09.2026", "€100.00")]),
        tab("(10) October 2026", [line("01.10.2026", "Muster Bakery", "€4.20", "Groceries", CHIP)]),
      ],
      cashCells: [payment("30.09.2026", "€40.00"), payment("02.10.2026", "€60.00", "Muster Wochenmarkt")],
    });

    expect(result.months.map((m) => [m.tab, m.state, m.gaps])).toEqual([
      ["(10) October 2026", "done", []],
      ["(9) September 2026", "done", []],
    ]);
  });

  it("puts cash left on a withdrawal in the withdrawal's month, naming the withdrawal and what used it", () => {
    const result = plan({
      today: day("20.11.2026"),
      monthTabs: [
        tab("(9) September 2026", [atm("04.09.2026", "€100.00")]),
        tab("(10) October 2026", [atm("03.10.2026", "€50.00")]),
      ],
      cashCells: [payment("20.09.2026", "€30.00"), payment("05.10.2026", "€90.00", "Muster Wochenmarkt")],
    });
    const [october, september] = result.months;

    expect(september!.gaps).toEqual([]);
    expect(october!.gaps).toEqual([
      {
        kind: "cash-unaccounted",
        cashTabs: ["Cash"],
        year: 2026,
        month: 10,
        leftCents: 3000,
        shortCents: 0,
        withdrawals: [
          expect.objectContaining({
            tab: "(10) October 2026",
            row: 2,
            date: day("03.10.2026"),
            cashCents: 5000,
            usedBy: [{ tab: "Cash", row: 2, cents: 2000 }],
            leftCents: 3000,
          }),
        ],
        shortPayments: [],
        withoutReceipt: [],
        unread: [],
        notCounted: { before: true, after: true },
        across: null,
        state: "needs-you",
        needsYouFrom: day("07.11.2026"),
      },
    ]);
  });

  it("puts a short payment in the payment's month", () => {
    const result = plan({
      today: day("20.11.2026"),
      monthTabs: [tab("(9) September 2026", [atm("04.09.2026", "€100.00")]), tab("(10) October 2026", [])],
      cashCells: [payment("12.09.2026", "€55.00"), payment("01.10.2026", "€75.00", "Muster Wochenmarkt")],
    });
    const [october, september] = result.months;

    expect(september!.gaps).toEqual([]);
    expect(october!.gaps).toMatchObject([
      {
        year: 2026,
        month: 10,
        leftCents: 0,
        shortCents: 3000,
        withdrawals: [],
        shortPayments: [
          { line: { row: 2, date: day("01.10.2026"), vendor: "Muster Wochenmarkt", cents: 7500 }, shortCents: 3000 },
        ],
      },
    ]);
  });

  it.each([
    [7, "06.11.2026", "waiting"],
    [7, "07.11.2026", "needs-you"],
    [3, "02.11.2026", "waiting"],
    [3, "03.11.2026", "needs-you"],
  ] as const)(
    "with a %i-day wait, cash left on an October withdrawal on %s is %s: the month's last day plus the wait",
    (wait, today, state) => {
      const october = plan({
        today: day(today),
        waitForReceiptDays: wait,
        monthTabs: [tab("(10) October 2026", [atm("03.10.2026", "€50.00")])],
        cashCells: [payment("05.10.2026", "€20.00")],
      }).months[0]!;

      expect([october.state, october.gaps[0]!.state]).toEqual([state, state]);
    },
  );

  it("holds a payment line with no receipt in its month, with the same wait, and names it (Q3)", () => {
    const month = (today: string) =>
      plan({
        today: day(today),
        monthTabs: [september],
        cashCells: [withdrawal, payment("12.09.2026", "€100.00", "Fiktiv Kiosk", "")],
      }).months[0]!;

    expect(month("06.10.2026").state).toBe("waiting");
    expect(month("07.10.2026").state).toBe("needs-you");
    expect(month("07.10.2026").gaps).toMatchObject([
      {
        leftCents: 0,
        shortCents: 0,
        withoutReceipt: [{ row: 2, date: day("12.09.2026"), vendor: "Fiktiv Kiosk", cents: 10000 }],
        needsYouFrom: day("07.10.2026"),
      },
    ]);
  });

  it("shows a gap in a month with no tab on the newest tab before it, naming its own month", () => {
    const result = plan({
      today: day("20.12.2026"),
      monthTabs: [tab("(9) September 2026", []), tab("(10) October 2026", [atm("03.10.2026", "€50.00")])],
      cashCells: [payment("05.10.2026", "€50.00"), payment("02.11.2026", "€12.00", "Muster Wochenmarkt")],
    });
    const [october, september] = result.months;

    expect(september!.gaps).toEqual([]);
    expect(october!.gaps).toMatchObject([{ year: 2026, month: 11, shortCents: 1200, needsYouFrom: day("07.12.2026") }]);
  });

  it("counts the withdrawals of the program's Category", () => {
    const result = plan({
      cashWithdrawalCategory: "Bargeld",
      monthTabs: [tab("(9) September 2026", [atm("04.09.2026", "€100.00", "Bargeld"), atm("17.09.2026", "€35.00")])],
      cashCells: [payment("14.09.2026", "€100.00")],
    });

    expect(result.months[0]!.gaps).toEqual([]);
  });

  it("is in no tile: it has no row", () => {
    const result = plan({ monthTabs: [september], cashCells: [withdrawal, payment("12.09.2026", "€23.40")] });

    expect(result.months[0]!.gaps).toHaveLength(1);
    expect(result.months[0]!.counts).toMatchObject({ bankLines: 2, done: 2, waiting: 0, needsYou: 0 });
    expect(result.year!.counts).toMatchObject({ bankLines: 2, done: 2, needsYou: 0 });
  });

  describe("with a card fee's line on the Cash tab (#418)", () => {
    const fee = (date: string, amount: string) => cashLine(date, "Beispielbank ATM", amount, "", "CARD FEE", "");
    const gapsWith = (...cash: CellInfo[][]) =>
      plan({ monthTabs: [september], cashCells: [withdrawal, ...cash] }).months[0]!.gaps;

    it("counts the fee as accounted for: 100.00 withdrawn, a 5.00 fee and 95.00 paid leave no gap", () => {
      const month = plan({
        monthTabs: [september],
        cashCells: [withdrawal, fee("04.09.2026", "€5.00"), payment("12.09.2026", "€95.00")],
      }).months[0]!;

      expect([month.state, month.gaps]).toEqual(["done", []]);
    });

    it("leaves 5.00 unaccounted without the fee's line", () => {
      expect(gapsWith(payment("12.09.2026", "€95.00"))).toMatchObject([{ leftCents: 500, shortCents: 0 }]);
    });

    it("never takes a whole withdrawal for its fee: a line as large as it, or its own line typed as the fee", () => {
      expect(gapsWith(fee("04.09.2026", "€100.00"))).toMatchObject([{ leftCents: 10000, shortCents: 0 }]);
      const typedAsFee = cashLine("04.09.2026", "Beispielbank ATM", "€100.00", "CASH WITHDRAW", "CARD FEE", "");
      expect(plan({ monthTabs: [september], cashCells: [typedAsFee] }).months[0]!).toMatchObject({
        state: "needs-you",
        gaps: [{ leftCents: 10000, shortCents: 0 }],
      });
    });

    it("counts a fee line only for a withdrawal of its own date", () => {
      expect(gapsWith(fee("05.09.2026", "€5.00"), payment("12.09.2026", "€95.00"))).toMatchObject([
        { leftCents: 500, shortCents: 0 },
      ]);
    });

    it("never says the fee has no receipt", () => {
      expect(gapsWith(fee("04.09.2026", "€5.00"), payment("12.09.2026", "€90.00"))).toMatchObject([
        { leftCents: 500, withoutReceipt: [], withdrawals: [{ feeCents: 500, cashCents: 9500 }] },
      ]);
    });
  });

  describe("with an amount written another way", () => {
    const withAmount = (row: CellInfo[], amount: CellInfo) => row.map((c, i) => (i === 2 ? amount : c));

    it("counts a payment by the number its cell holds", () => {
      const other = withAmount(payment("13.09.2026", ""), cell("12.50 €", 12.5));
      const month = plan({ monthTabs: [september], cashCells: [payment("12.09.2026", "€40.00"), other] }).months[0]!;
      expect(month.gaps).toMatchObject([{ leftCents: 4750, unread: [] }]);
    });

    it("counts a withdrawal by the number its cell holds, so its month isn't Done", () => {
      const withdrawn = withAmount(atm("08.09.2026", ""), cell("100.00 €", 100));
      const month = plan({ monthTabs: [tab("(9) September 2026", [withdrawn])], cashCells: [] }).months[0]!;
      expect(month).toMatchObject({ state: "needs-you", gaps: [{ leftCents: 10000, unread: [] }] });
    });

    it("isn't Done over a payment or a withdrawal that is only text, and names it", () => {
      const cash = [payment("12.09.2026", "€100.00"), payment("13.09.2026", "about 12", "Muster Wochenmarkt")];
      expect(plan({ monthTabs: [september], cashCells: cash }).months[0]).toMatchObject({
        state: "needs-you",
        gaps: [{ leftCents: 0, unread: [{ on: "cash line", date: day("13.09.2026"), vendor: "Muster Wochenmarkt" }] }],
      });
      const withdrawn = tab("(9) September 2026", [atm("08.09.2026", "100 Euro")]);
      expect(plan({ monthTabs: [withdrawn], cashCells: [] }).months[0]).toMatchObject({
        state: "needs-you",
        gaps: [{ leftCents: 0, unread: [{ on: "bank line", vendor: "Beispielbank ATM" }] }],
      });
    });

    it("puts a line with no readable date either in the newest month, and leaves an empty amount alone", () => {
      const cash = [withdrawal, payment("12.09.2026", "€100.00"), payment("13.09.2026", "")];
      const monthTabs = [september, tab("(10) October 2026", [])];
      const gapsOf = (cashCells: CellInfo[][]) =>
        plan({ monthTabs, cashCells }).months.map((m) => m.gaps.map((g) => g.unread.length));
      expect(gapsOf(cash)).toEqual([[], []]);
      expect(gapsOf([...cash, payment("sometime", "a few")])).toEqual([[1], []]);
    });

    it("names a line once with two years' Cash tabs open, in its own year", () => {
      const { months } = plan({
        monthTabs: [tab("(12) December 2026", [atm("30.12.2026", "100 Euro")]), tab("(1) January 2027", [])],
        cashTabs: [
          { title: "Cash 2026", cells: [] },
          { title: "Cash 2027", cells: [payment("05.01.2027", "a few")] },
        ],
      });
      expect(months.map((m) => m.gaps.map((g) => [g.cashTabs, g.unread.length]))).toEqual([
        [[["Cash 2027"], 1]],
        [[["Cash 2026"], 1]],
      ]);
    });
  });

  describe("across the year end (#633)", () => {
    const DECEMBER = tab("(12) December 2026", [atm("29.12.2026", "€100.00")]);
    const JANUARY = tab("(1) January 2027", []);
    const opening = (amount: string) => cashLine("01.01.2027", "", amount, "", "CASH CARRIED OVER", "");
    const gapsOf = (input: Partial<StatusInput>) =>
      plan({ today: day("20.02.2027"), monthTabs: [DECEMBER, JANUARY], ...input }).months.map((m) => m.gaps);
    const both = (first: CellInfo[][], next: CellInfo[][]) => [
      { title: "Cash 2026", cells: first },
      { title: "Cash 2027", cells: next },
    ];

    it("has no gap in either month for cash withdrawn in December and spent in January", () => {
      const paid = [payment("30.12.2026", "€60.00")];
      for (const amount of ["", "€40.00"]) {
        const next = [opening(amount), payment("02.01.2027", "€40.00")];
        expect(gapsOf({ cashTabs: both(paid, next) })).toEqual([[], []]);
      }
    });

    it("has the cash that is left once, in the month it was withdrawn", () => {
      const cashTabs = both([payment("30.12.2026", "€60.00")], [opening(""), payment("02.01.2027", "€25.00")]);
      const [january, december] = gapsOf({ cashTabs });
      expect(january).toEqual([]);
      expect(december).toMatchObject([
        {
          ...{ year: 2026, month: 12, cashTabs: ["Cash 2026"], leftCents: 1500, shortCents: 0 },
          notCounted: { before: true, after: false },
        },
      ]);
    });

    it("has one gap of a month whose lines are on both tabs, which names both", () => {
      const old = payment("03.01.2027", "€70.00", "Fiktiv Kiosk", "");
      const [january, december] = gapsOf({ cashTabs: both([old], [payment("05.01.2027", "€50.00")]) });
      expect(december).toEqual([]);
      expect(january).toMatchObject([
        {
          ...{ month: 1, cashTabs: ["Cash 2027", "Cash 2026"], leftCents: 0, shortCents: 2000 },
          shortPayments: [{ line: { tab: "Cash 2027", row: 1 }, shortCents: 2000 }],
          withoutReceipt: [{ tab: "Cash 2026", row: 1, vendor: "Fiktiv Kiosk" }],
          notCounted: { before: false, after: true },
        },
      ]);
    });

    it("puts a line with no readable date in the newest month of its own sheet", () => {
      const undated = payment("sometime", "€100.00", "Fiktiv Kiosk", "");
      expect(gapsOf({ cashTabs: both([undated], []) }).map((gaps) => gaps.length)).toEqual([0, 1]);
      expect(gapsOf({ cashTabs: both([], [undated]) }).map((gaps) => gaps.length)).toEqual([1, 0]);
    });

    it("gives the new year alone what both gave together, once the old one is finished and its cash carried over", () => {
      const next = (amount: string, paid: string) => [opening(amount), payment("02.01.2027", paid)];
      const alone = (amount: string, paid: string) =>
        gapsOf({ monthTabs: [JANUARY], cashTabs: [{ title: "Cash 2027", cells: next(amount, paid) }] });
      const figures = (gaps: ReturnType<typeof gapsOf>) => {
        const sum = (of: "leftCents" | "shortCents") => gaps.flat().reduce((s, g) => s + g[of], 0);
        return [sum("leftCents"), sum("shortCents")];
      };
      // December left €40.00 of its €100.00: some of it is spent, all of it, and more.
      for (const [paid, left, short] of [
        ["€25.00", 1500, 0],
        ["€40.00", 0, 0],
        ["€52.00", 0, 1200],
      ] as const) {
        const together = gapsOf({ cashTabs: both([payment("30.12.2026", "€60.00")], next("", paid)) });
        expect([figures(together), figures(alone("€40.00", paid))]).toEqual([
          [left, short],
          [left, short],
        ]);
      }
      expect(alone("€40.00", "€25.00")[0]).toMatchObject([
        {
          ...{ month: 1, withoutReceipt: [], notCounted: { before: false }, across: null },
          withdrawals: [{ tab: "Cash 2027", row: 1, usedBy: [{ tab: "Cash 2027", row: 2, cents: 2500 }] }],
        },
      ]);
      // As today while the amount is empty: the year before isn't here to say.
      expect(alone("", "€25.00")[0]).toMatchObject([{ leftCents: 0, shortCents: 2500, notCounted: { before: true } }]);
    });

    it("names an opening line whose amount can't be read, but only while it counts", () => {
      const words = opening("40,00 Euro");
      const alone = gapsOf({ monthTabs: [JANUARY], cashTabs: [{ title: "Cash 2027", cells: [words] }] });
      expect(alone).toMatchObject([[{ leftCents: 0, unread: [{ on: "cash line", date: day("01.01.2027") }] }]]);
      const cashTabs = both([payment("30.12.2026", "€100.00")], [words]);
      expect(gapsOf({ cashTabs })).toEqual([[], []]);
    });

    describe("with an opening line whose date is wrong", () => {
      const dated = (typed: string, amount: string) => opening(amount).map((c, i) => (i === 0 ? cell(typed) : c));
      const alone = (...cells: CellInfo[][]) =>
        gapsOf({
          monthTabs: [JANUARY, tab("(2) February 2027", [])],
          cashTabs: [{ title: "Cash 2027", cells }],
        });

      it.each(["01.01.2026", "31.12.2026", "soon"])("takes one dated %s for its own year's", (typed) => {
        expect(alone(dated(typed, "€40.00"), payment("02.01.2027", "€25.00"))).toMatchObject([
          [],
          [{ year: 2027, month: 1, cashTabs: ["Cash 2027"], leftCents: 1500, notCounted: { before: false } }],
        ]);
      });

      it.each(["01.01.2026", "soon"])(
        "names one dated %s in January, as typed, when its amount can't be read",
        (typed) => {
          const date = typed === "soon" ? null : day(typed);
          expect(alone(dated(typed, "40,00 Euro"))).toMatchObject([
            [],
            [{ year: 2027, month: 1, cashTabs: ["Cash 2027"], unread: [{ on: "cash line", date }] }],
          ]);
        },
      );
    });

    it("says over which months the cash is counted, one with a payment and no tab too", () => {
      const across = (next: CellInfo[][]) =>
        gapsOf({ cashTabs: both([payment("30.12.2026", "€60.00")], next) })[1]![0]!.across;
      expect(across([])).toEqual({ from: { year: 2026, month: 12 }, to: { year: 2027, month: 1 } });
      expect(across([payment("03.02.2027", "€25.00")])).toEqual({
        ...{ from: { year: 2026, month: 12 }, to: { year: 2027, month: 2 } },
      });
      // One sheet's cash is of one year, whatever a line on it is dated.
      const cashTabs = [{ title: "Cash 2027", cells: [payment("30.12.2026", "€60.00")] }];
      expect(gapsOf({ monthTabs: [JANUARY], cashTabs })[0]![0]!.across).toBeNull();
    });

    describe("with more than two years", () => {
      const cashOf = (year: number, amount: string, ...cells: CellInfo[][]) => ({
        title: `Cash ${year}`,
        cells: [cashLine(`01.01.${year}`, "", amount, "", "CASH CARRIED OVER", ""), ...cells],
      });
      const DECEMBER_2025 = tab("(12) December 2025", [atm("29.12.2025", "€100.00")]);
      const JANUARY_2026 = tab("(1) January 2026", []);
      const range = (from: [number, number], to: [number, number]) => ({
        from: { year: from[0], month: from[1] },
        to: { year: to[0], month: to[1] },
      });

      it("spends cash of the first in the third, with the first one's opening line alone", () => {
        const monthTabs = [tab("(1) January 2025", []), DECEMBER_2025, JANUARY_2026, JANUARY];
        const three = (paid: string) =>
          gapsOf({
            monthTabs,
            cashTabs: [
              cashOf(2025, "€10.00"),
              cashOf(2026, "€100.00"),
              cashOf(2027, "€110.00", payment("05.01.2027", paid)),
            ],
          });
        expect(three("€110.00")).toEqual([[], [], [], []]);
        const across = range([2025, 1], [2027, 1]);
        expect(three("€85.00")).toMatchObject([[], [], [{ month: 12, leftCents: 2500, across }], []]);
        expect(three("€4.00")[3]).toMatchObject([
          { withdrawals: [{ tab: "Cash 2025", usedBy: [{ tab: "Cash 2027" }], leftCents: 600 }], across },
        ]);
      });

      it("ends a run where a year is missing, so that what is carried over isn't spent twice", () => {
        const apart = (paid: string) =>
          gapsOf({
            monthTabs: [DECEMBER_2025, JANUARY],
            cashTabs: [
              cashOf(2025, "", payment("30.12.2025", "€60.00")),
              cashOf(2027, "€40.00", payment("05.01.2027", paid)),
            ],
          });
        // 2025 still had €40.00, and 2027 began with them.
        const left = [{ year: 2025, month: 12, leftCents: 4000, shortCents: 0, across: null }];
        expect(apart("€40.00")).toMatchObject([[], left]);
        expect(apart("€50.00")).toMatchObject([[{ year: 2027, leftCents: 0, shortCents: 1000, across: null }], left]);
      });

      it("says for each run over which months its own cash is counted", () => {
        const gaps = gapsOf({
          monthTabs: [DECEMBER_2025, JANUARY_2026, tab("(1) January 2028", [atm("04.01.2028", "€50.00")])],
          cashTabs: [cashOf(2025, ""), cashOf(2026, "", payment("02.01.2026", "€20.00")), cashOf(2028, "")],
        });
        expect(gaps).toMatchObject([
          [{ year: 2028, leftCents: 5000, across: null }],
          [],
          [{ year: 2025, leftCents: 8000, across: range([2025, 12], [2026, 1]) }],
        ]);
      });

      it("says nothing of cash in a year from before the app, whose sheet has no Cash tab and no Tag", () => {
        const header = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"];
        const old = ["30.12.2025", "Beispielbank ATM", "€70.00", "CASH WITHDRAW", "", "N/A"];
        const before = { title: "(12) December 2025", cells: [header, old].map((r) => r.map((t) => cell(t))) };
        const { months, cash } = plan({
          today: day("20.02.2027"),
          monthTabs: [before, JANUARY_2026, DECEMBER, JANUARY],
          cashTabs: [
            cashOf(2026, "€40.00", payment("30.12.2026", "€60.00")),
            cashOf(2027, "€80.00", payment("02.01.2027", "€50.00")),
          ],
        });
        // 2026 began with €40.00 of its own, since no cash of 2025 is here: €140.00 in all, and €110.00 paid.
        const december = { month: 12, leftCents: 3000, across: range([2026, 1], [2027, 1]) };
        expect(months.map((m) => [m.tab, m.state, m.gaps])).toMatchObject([
          [JANUARY.title, "done", []],
          [DECEMBER.title, "needs-you", [december]],
          [JANUARY_2026.title, "done", []],
          [before.title, "done", []],
        ]);
        expect(cash.map((m) => [m.year, m.month])).toEqual([
          [2027, 1],
          [2026, 12],
          [2026, 1],
        ]);
      });
    });

    it("leaves out a year with no Cash tab", () => {
      const cashTabs = [{ title: "Cash 2027", cells: [] }];
      expect(gapsOf({ cashTabs })).toEqual([[], []]);
    });
  });

  it("lists every month with cash, newest first, a balanced one too, and one in which it was only spent", () => {
    const { cash } = plan({
      today: day("20.11.2026"),
      monthTabs: [
        tab("(8) August 2026", []),
        september,
        tab("(10) October 2026", []),
        tab("(11) November 2026", [atm("02.11.2026", "€50.00")]),
      ],
      cashCells: [payment("30.09.2026", "€60.00"), payment("04.10.2026", "€40.00")],
    });
    expect(cash.map((m) => [m.month, m.isBalanced, m.withdrawals.length])).toEqual([
      [11, false, 1],
      [10, true, 0],
      [9, true, 1],
    ]);
  });

  it("isn't worked out with no Cash tab", () => {
    const month = plan({ monthTabs: [september], cashCells: null }).months[0]!;

    expect([month.state, month.gaps]).toEqual(["done", []]);
  });
});
