// Seam 2 (#418): the lines the Cash tab lacks for the bank's cash withdrawals, pure. The withdrawals come from
// bankWithdrawals and the lines from readCashBook, on made-up cells. Made-up vendors, dates and amounts.

import { describe, expect, it } from "vitest";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { bankWithdrawals } from "../src/shared/cash-book/allocate";
import { planWithdrawalLines } from "../src/shared/cash-book/plan-withdrawals";
import { readCashBook } from "../src/shared/cash-book/read";
import { parseDate } from "../src/shared/dates";

const PROGRAM = { cashWithdrawalCategory: "Bargeld" };
const ATM = "Beispielbank ATM";

type BankLine = [date: string, amount: string, vendor?: string];

/** The bank's withdrawals on September's month tab, one per line: rows 2, 3 and on. */
function bank(...lines: BankLine[]) {
  const rows = lines.map(([date, amount, vendor = ATM]) =>
    [date, vendor, amount, "Bargeld", "", "N/A", ""].map((text) => cell(text)),
  );
  return bankWithdrawals({
    monthTabs: [{ title: "(9) September 2026", cells: [headerRow(), ...rows] }],
    program: PROGRAM,
  });
}

type TabLine = [date: string, amount: string, category: string, details: string];

/** The Cash tab's cells, one line each. */
function cashCells(...lines: TabLine[]) {
  return lines.map(([date, amount, category, details]) =>
    [date, ATM, amount, category, details, "", ""].map((text) => cell(text)),
  );
}

function cashTab(...lines: TabLine[]) {
  return readCashBook(cashCells(...lines), PROGRAM);
}

const withdrawal = (date: string, amount: string): TabLine => [date, amount, "Bargeld", ""];

/** The plan, with every fee known to be 0 unless the test gives them, by the withdrawal's place on the month tab. */
function plan(
  withdrawals: ReturnType<typeof bank>,
  lines: ReturnType<typeof cashTab>,
  fees: (number | null)[] = withdrawals.map(() => 0),
) {
  return planWithdrawalLines({ withdrawals, lines, feeOf: (w) => fees[w.row - 2]!, program: PROGRAM });
}

describe("planWithdrawalLines: the withdrawals", () => {
  it("adds a line for one the Cash tab lacks: the bank's date, vendor and whole amount, the program's Category", () => {
    expect(plan(bank(["04.09.2026", "€105.00"]), cashTab())).toEqual({
      add: [
        {
          kind: "withdrawal",
          date: parseDate("04.09.2026"),
          vendor: ATM,
          amountCents: 10500,
          category: "Bargeld",
          details: "",
          withdrawal: {
            tab: "(9) September 2026",
            row: 2,
            date: parseDate("04.09.2026"),
            vendor: ATM,
            amountCents: 10500,
          },
          feeOnTabCents: null,
        },
      ],
      feeUnknown: [],
      doubtful: [],
      doubtfulFees: [],
      undated: [],
      blankReceipt: [],
    });
  });

  it("adds nothing for one with a Cash line of its date and amount", () => {
    expect(plan(bank(["04.09.2026", "€100.00"]), cashTab(withdrawal("04.09.2026", "€100.00"))).add).toEqual([]);
  });

  it.each([
    ["one of eight days later", withdrawal("12.09.2026", "€100.00")],
    ["one of more", withdrawal("04.09.2026", "€111.00")],
    ["one of over a fifth less", withdrawal("04.09.2026", "€77.70")],
    ["a payment's line", ["04.09.2026", "€100.00", "", "CASH PAYMENT"] as TabLine],
  ])("doesn't take %s for it", (_, line) => {
    expect(plan(bank(["04.09.2026", "€100.00"]), cashTab(line)).add).toHaveLength(1);
  });

  it("pairs twins one to one: two withdrawals of one date and amount with one Cash line lack one", () => {
    const twins = bank(["04.09.2026", "€50.00"], ["04.09.2026", "€50.00"]);
    const line = withdrawal("04.09.2026", "€50.00");

    expect([1, 2].map((n) => plan(twins, cashTab(...Array<TabLine>(n).fill(line))).add.length)).toEqual([1, 0]);
  });

  it("gives the lines oldest first, and those of one date in the bank's order", () => {
    const withdrawals = bank(["20.09.2026", "€20.00"], ["04.09.2026", "€80.00"], ["04.09.2026", "€30.00"]);

    expect(plan(withdrawals, cashTab()).add.map((l) => l.amountCents)).toEqual([8000, 3000, 2000]);
  });

  it("adds none for a withdrawal whose date can't be read, and names it", () => {
    const result = plan(bank(["??", "€100.00"]), cashTab(), [null]);

    expect(result).toEqual({
      add: [],
      feeUnknown: [],
      doubtful: [],
      doubtfulFees: [],
      undated: [{ tab: "(9) September 2026", row: 2, date: null, vendor: ATM, amountCents: 10000 }],
      blankReceipt: [],
    });
  });

  it("keeps bank identifiers out of every vendor", () => {
    const vendor = "Beispielbank ATM DE00123412341234123412";
    const result = plan(
      bank(["04.09.2026", "€100.00", vendor], ["17.09.2026", "€60.00", vendor], ["??", "€20.00", vendor]),
      cashTab(),
      [500, null, null],
    );

    expect([result.add.length, result.feeUnknown.length, result.undated.length]).toEqual([2, 1, 1]);
    const unknown = result.feeUnknown.map((u) => u.withdrawal);
    for (const named of [...result.add, ...unknown, ...result.undated]) {
      expect(named.vendor).toBe("Beispielbank ATM …");
    }
  });
});

describe("planWithdrawalLines: a line that a person typed another way", () => {
  /** The rows of the withdrawals added, and of those that wait for a look with the line each may be. */
  function told(withdrawals: ReturnType<typeof bank>, lines: ReturnType<typeof cashTab>, fees?: (number | null)[]) {
    const { add, doubtful } = plan(withdrawals, lines, fees);
    return {
      added: add.map((l) => [l.kind, l.date.day, l.amountCents]),
      waits: doubtful.map((d) => [d.withdrawal.row, d.line.date?.day ?? null, d.line.amountCents]),
    };
  }

  it.each<[string, TabLine, (number | null)[]]>([
    ["seven days before", withdrawal("13.09.2026", "€55.50"), [2, 13, 5550]],
    ["seven days after", withdrawal("27.09.2026", "€55.50"), [2, 27, 5550]],
    ["without the card fee", withdrawal("20.09.2026", "€51.06"), [2, 20, 5106]],
    ["both", withdrawal("18.09.2026", "€51.06"), [2, 18, 5106]],
    ["with no date that can be read", withdrawal("soon", "€55.50"), [2, null, 5550]],
    ["without the Category, to the day", ["20.09.2026", "€55.50", "", ""], [2, 20, 5550]],
    ["without the Category, days off and without the card fee", ["18.09.2026", "€51.06", "", "cash"], [2, 18, 5106]],
  ])("%s: neither it nor its fee is added, and both are named", (_, line, waits) => {
    const bankLine = bank(["20.09.2026", "€55.50"]);
    expect(told(bankLine, cashTab(line), [444])).toEqual({ added: [], waits: [waits] });
    expect(plan(bankLine, cashTab(line), [null]).feeUnknown).toEqual([]);
  });

  it("without a card fee well over €10.00: neither it nor its fee is added", () => {
    const bankLine = bank(["20.09.2026", "€222.00"]);
    const line = withdrawal("18.09.2026", "€205.35");
    expect(told(bankLine, cashTab(line), [1665])).toEqual({ added: [], waits: [[2, 18, 20535]] });
    expect(told(bankLine, cashTab(line), [null])).toEqual({ added: [], waits: [[2, 18, 20535]] });
  });

  it("goes by the balance of a line without a Category: one that takes money out is no withdrawal", () => {
    const lineWith = (amount: string, details: string, balance: string) =>
      ["19.09.2026", ATM, amount, details === "" ? "Bargeld" : "", details, balance, ""].map((t) => cell(t));
    const tab = (after: string) =>
      readCashBook([lineWith("€99.90", "", "€99.90"), lineWith("€55.50", "a note", after)], PROGRAM);
    const bankLine = bank(["20.09.2026", "€55.50"]);
    expect(told(bankLine, tab("€44.40")).added).toEqual([["withdrawal", 20, 5550]]);
    expect(told(bankLine, tab("€155.40")).waits).toEqual([[2, 19, 5550]]);
    // A balance that says nothing leaves it to a person.
    expect(told(bankLine, tab("")).waits).toEqual([[2, 19, 5550]]);
  });

  it("pairs one to one, the nearest first, and adds the rest", () => {
    const two = bank(["10.09.2026", "€55.50"], ["14.09.2026", "€55.50"]);
    expect(told(two, cashTab(withdrawal("13.09.2026", "€55.50")))).toEqual({
      added: [["withdrawal", 10, 5550]],
      waits: [[3, 13, 5550]],
    });
  });

  it("leaves a line alone that is another withdrawal's to the day and the cent", () => {
    const two = bank(["10.09.2026", "€55.50"], ["14.09.2026", "€55.50"]);
    expect(told(two, cashTab(withdrawal("14.09.2026", "€55.50")))).toEqual({
      added: [["withdrawal", 10, 5550]],
      waits: [],
    });
  });

  it("adds none when a line typed days off has another one's very date, and that one's is days off too", () => {
    const two = bank(["03.09.2026", "€55.50"], ["10.09.2026", "€55.50"]);
    const lines = cashTab(withdrawal("10.09.2026", "€55.50"), withdrawal("17.09.2026", "€55.50"));
    expect(told(two, lines)).toEqual({ added: [], waits: [[2, 17, 5550]] });
  });
});

describe("planWithdrawalLines: the card fees", () => {
  const fee = (date: string, amount: string): TabLine => [date, amount, "", "CARD FEE"];

  it("adds a CARD FEE line right after the withdrawal's own when the fee is known", () => {
    const withdrawals = bank(["04.09.2026", "€105.00"], ["20.09.2026", "€55.00"]);

    expect(plan(withdrawals, cashTab(), [500, 420]).add).toMatchObject([
      { kind: "withdrawal", amountCents: 10500 },
      {
        kind: "fee",
        date: parseDate("04.09.2026"),
        vendor: ATM,
        amountCents: 500,
        category: "",
        details: "CARD FEE",
        withdrawalRow: null,
      },
      { kind: "withdrawal", amountCents: 5500 },
      { kind: "fee", date: parseDate("20.09.2026"), amountCents: 420, withdrawalRow: null },
    ]);
  });

  it("adds only the fee's line when the withdrawal has its own already, and says which row that is", () => {
    const lines = cashTab(withdrawal("01.09.2026", "€20.00"), withdrawal("04.09.2026", "€105.00"));

    expect(plan(bank(["04.09.2026", "€105.00"]), lines, [500]).add).toMatchObject([
      { kind: "fee", amountCents: 500, withdrawalRow: 2 },
    ]);
  });

  it("adds none for a fee of 0, or one with a line on the withdrawal's date", () => {
    const withdrawals = bank(["04.09.2026", "€105.00"]);
    const line = withdrawal("04.09.2026", "€105.00");

    expect(plan(withdrawals, cashTab(line), [0]).add).toEqual([]);
    expect(plan(withdrawals, cashTab(line, fee("04.09.2026", "€5.00")), [500]).add).toEqual([]);
    // The sheet's fee stands when it isn't the bank's: a second line would count a fee twice.
    expect(plan(withdrawals, cashTab(line, fee("04.09.2026", "€4.20")), [500]).add).toEqual([]);
    expect(plan(withdrawals, cashTab(line, fee("12.09.2026", "€5.00")), [500]).add).toHaveLength(1);
  });

  it("adds none, but names it, while a fee line of that amount within the week is nobody else's", () => {
    const one = bank(["10.09.2026", "€55.50"]);
    const own = withdrawal("10.09.2026", "€55.50");
    const told = (withdrawals: typeof one, fees: number[], ...lines: TabLine[]) => {
      const { add, doubtfulFees } = plan(withdrawals, cashTab(...lines), fees);
      return {
        added: add.map((l) => [l.kind, l.date.day]),
        waits: doubtfulFees.map((d) => [d.withdrawal.row, d.feeCents, d.line.date?.day ?? null]),
      };
    };
    for (const [date, day] of [
      ["03.09.2026", 3],
      ["17.09.2026", 17],
      ["soon", null],
    ] as const)
      expect(told(one, [444], own, fee(date, "€4.44"))).toEqual({ added: [], waits: [[2, 444, day]] });
    // Another amount, or a week and a day: it's another fee.
    expect(told(one, [444], own, fee("11.09.2026", "€3.33")).added).toEqual([["fee", 10]]);
    expect(told(one, [444], own, fee("18.09.2026", "€4.44")).added).toEqual([["fee", 10]]);

    const two = bank(["10.09.2026", "€55.50"], ["12.09.2026", "€66.60"]);
    const both = [own, withdrawal("12.09.2026", "€66.60")];
    // The other one's to the day, so this one's is missing.
    expect(told(two, [444, 444], ...both, fee("12.09.2026", "€4.44"))).toEqual({ added: [["fee", 10]], waits: [] });
    // Two lines for two fees, each days off, one of them on the other's day.
    const late = [fee("12.09.2026", "€4.44"), fee("19.09.2026", "€4.44")];
    expect(told(two, [444, 444], ...both, ...late)).toEqual({ added: [], waits: [[2, 444, 19]] });
  });

  it("takes no line as large as the withdrawal for its fee: the fee is added, or asked about", () => {
    const withdrawals = bank(["04.09.2026", "€105.00"]);
    const lines = cashTab(withdrawal("04.09.2026", "€105.00"), fee("04.09.2026", "€105.00"));

    expect(plan(withdrawals, lines, [500]).add).toMatchObject([{ kind: "fee", amountCents: 500 }]);
    expect(plan(withdrawals, lines, [null]).feeUnknown).toHaveLength(1);
  });

  it("adds nothing for a withdrawal whose fee isn't known, and names it, on the tab or not", () => {
    const one = bank(["04.09.2026", "€105.00"]);
    const named = { tab: "(9) September 2026", row: 2, date: parseDate("04.09.2026"), vendor: ATM, amountCents: 10500 };
    for (const [lines, isOnTab] of [
      [[], false],
      [[withdrawal("04.09.2026", "€105.00")], true],
    ] as const) {
      const result = plan(one, cashTab(...lines), [null]);
      expect(result.add).toEqual([]);
      expect(result.feeUnknown).toEqual([{ withdrawal: named, isOnTab }]);
    }
  });

  it("adds only the withdrawal when its fee's line is there, known or not, and says what that fee is", () => {
    for (const known of [500, null])
      expect(plan(bank(["04.09.2026", "€105.00"]), cashTab(fee("04.09.2026", "€5.00")), [known]).add).toMatchObject([
        { kind: "withdrawal", amountCents: 10500, feeOnTabCents: 500 },
      ]);
  });

  it("holds back the withdrawal too while a fee line of another day may be its fee, or be the one not known", () => {
    const one = bank(["10.09.2026", "€222.00"]);
    const near = cashTab(fee("08.09.2026", "€16.65"));
    for (const known of [1665, null]) {
      const { add, feeUnknown, doubtfulFees } = plan(one, near, [known]);
      expect([add, feeUnknown]).toEqual([[], []]);
      expect(doubtfulFees).toMatchObject([
        { isOnTab: false, feeCents: known, line: { date: parseDate("08.09.2026"), amountCents: 1665 } },
      ]);
    }
    // Of two, the one whose fee is known has the line. The other's is asked for.
    const two = bank(["10.09.2026", "€222.00"], ["11.09.2026", "€111.00"]);
    const { doubtfulFees, feeUnknown } = plan(two, near, [1665, null]);
    expect([doubtfulFees, feeUnknown].map((l) => l.map((u) => u.withdrawal.row))).toEqual([[2], [3]]);
  });

  it("doesn't name a withdrawal whose fee isn't known when the Cash tab has its fee line", () => {
    const lines = cashTab(withdrawal("04.09.2026", "€105.00"), fee("04.09.2026", "€5.00"));

    expect(plan(bank(["04.09.2026", "€105.00"]), lines, [null])).toEqual({
      add: [],
      feeUnknown: [],
      doubtful: [],
      doubtfulFees: [],
      undated: [],
      blankReceipt: [expect.objectContaining({ row: 1 }), expect.objectContaining({ row: 2 })],
    });
  });

  describe("two withdrawals on one date", () => {
    const two = bank(["04.09.2026", "€100.00"], ["04.09.2026", "€55.00"]);
    const both = [withdrawal("04.09.2026", "€100.00"), withdrawal("04.09.2026", "€55.00")];
    const feesAdded = (line: TabLine, fees: (number | null)[]) =>
      plan(two, cashTab(...both, line), fees).add.map((l) => l.amountCents);

    it("doesn't give the fee line to the one known to have no fee", () => {
      expect(feesAdded(fee("04.09.2026", "€5.00"), [0, 500])).toEqual([]);
    });

    it("gives the fee line to the one with that fee, and adds the other's", () => {
      expect(feesAdded(fee("04.09.2026", "€4.20"), [500, 420])).toEqual([500]);
    });

    it("leaves a fee line to the withdrawal whose line is right above it, also when that one's fee isn't known", () => {
      const [first, second] = both as [TabLine, TabLine];
      for (const line of [fee("04.09.2026", "€5.00"), fee("04.09.2026", "€4.20")]) {
        // The second one's fee is €5.00, and its line is there or not.
        const { add } = plan(two, cashTab(first, line), [null, 500]);
        expect(add.map((l) => [l.kind, l.amountCents])).toEqual([
          ["withdrawal", 5500],
          ["fee", 500],
        ]);
        expect(plan(two, cashTab(first, line, second), [null, 500]).add).toMatchObject([
          { kind: "fee", amountCents: 500, withdrawalRow: 3 },
        ]);
      }
    });

    it("asks about a fee line of that day that is under neither and isn't the known fee", () => {
      const kiosk: TabLine = ["04.09.2026", "€8.80", "", "CASH PAYMENT"];
      const { add, doubtfulFees, feeUnknown } = plan(two, cashTab(...both, kiosk, fee("04.09.2026", "€4.20")), [
        null,
        500,
      ]);
      expect([add, doubtfulFees.map((d) => d.withdrawal.row), feeUnknown.map((u) => u.withdrawal.row)]).toEqual([
        [],
        [3],
        [2],
      ]);
    });

    it("gives the only fee line under both to the one with that fee, as when it was added later, and names the other", () => {
      const { add, doubtfulFees, feeUnknown } = plan(two, cashTab(...both, fee("04.09.2026", "€5.00")), [500, null]);
      expect([add, doubtfulFees, feeUnknown.map((u) => u.withdrawal.row)]).toEqual([[], [], [3]]);
    });

    it("gives each its own when both fee lines stand under both withdrawals", () => {
      const lines = cashTab(...both, fee("04.09.2026", "€5.00"), fee("04.09.2026", "€4.20"));
      for (const fees of [
        [500, 420],
        [null, 420],
        [500, null],
        [null, null],
      ]) {
        const { add, doubtfulFees, feeUnknown } = plan(two, lines, fees);
        expect([add, doubtfulFees, feeUnknown]).toEqual([[], [], []]);
      }
    });

    it("gives the fee line to the one whose fee is known before the one whose fee isn't", () => {
      const result = plan(two, cashTab(...both, fee("04.09.2026", "€5.00")), [null, 500]);

      expect([result.add, result.feeUnknown.map((u) => u.withdrawal.row)]).toEqual([[], [2]]);
    });
  });
});

describe("planWithdrawalLines: only the withdrawals it is asked for", () => {
  const two = bank(["10.09.2026", "€55.50"], ["14.09.2026", "€55.50"]);
  const planFor = (lines: ReturnType<typeof cashTab>, over: Partial<Parameters<typeof planWithdrawalLines>[0]>) =>
    planWithdrawalLines({ withdrawals: two, lines, feeOf: () => 444, program: PROGRAM, ...over });
  const days = (lines: { date: { day: number } }[]) => lines.map((l) => l.date.day);

  it("adds and names no other, and the others still keep their own lines", () => {
    const isAsked = (w: { row: number }) => w.row === 3;
    expect(days(planFor(cashTab(), { isAsked }).add)).toEqual([14, 14]);
    // The first one's to the day: it isn't taken for the second one's, four days off.
    expect(days(planFor(cashTab(withdrawal("10.09.2026", "€55.50")), { isAsked }).add)).toEqual([14, 14]);
    const { add, doubtful } = planFor(cashTab(withdrawal("09.09.2026", "€51.06")), { isAsked });
    expect([days(add), doubtful]).toEqual([[14, 14], []]);
  });

  it("of twins, takes a line for the one whose fee is settled: the other isn't added later as if it were missing", () => {
    const twins = bank(["10.09.2026", "€55.50"], ["10.09.2026", "€55.50"]);
    const planOf = (lines: ReturnType<typeof cashTab>, over = {}) =>
      planFor(lines, { withdrawals: twins, feeOf: (w) => (w.row === 2 ? null : 444), ...over });
    expect(planOf(cashTab())).toMatchObject({ add: [{ kind: "withdrawal" }, { kind: "fee" }] });
    const after = cashTab(withdrawal("10.09.2026", "€55.50"), ["10.09.2026", "€4.44", "", "CARD FEE"]);
    const { add, feeUnknown } = planOf(after);
    expect([add, feeUnknown.map((u) => [u.withdrawal.row, u.isOnTab])]).toEqual([[], [[2, false]]]);
    // An import's new one leaves the line that is there to the older twin.
    const { add: added } = planOf(cashTab(withdrawal("10.09.2026", "€55.50")), {
      isAsked: (w: { row: number }) => w.row === 3,
    });
    expect(added.map((l) => l.kind)).toEqual(["withdrawal", "fee"]);
  });

  it("adds one that somebody says is another than the line that may be it, with its fee", () => {
    const lines = cashTab(withdrawal("09.09.2026", "€51.06"), ["09.09.2026", "€4.44", "", "CARD FEE"]);
    const { add, doubtful, doubtfulFees } = planFor(lines, { isAnother: () => true });
    expect(add.map((l) => [l.kind, l.date.day])).toEqual([
      ["withdrawal", 10],
      ["fee", 10],
      ["withdrawal", 14],
      ["fee", 14],
    ]);
    expect([doubtful, doubtfulFees]).toEqual([[], []]);
  });
});
