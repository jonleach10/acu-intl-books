// Seam 2 (#395): where a new cash receipt goes on the Cash tab, pure. The lines come from readCashBook on made-up
// cells, so the planner is tested on what the reader returns. Made-up vendors, dates and amounts.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { planCashLine } from "../src/shared/cash-book/plan-line";
import { readCashBook } from "../src/shared/cash-book/read";
import { parseDate } from "../src/shared/dates";
import { parseMoneyFormat } from "../src/shared/program-format";
import type { CellInfo } from "../src/shared/sheet-cells";

const PROGRAM = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" } as const;
const CHIP = cell("Kiosk receipt", { chipUris: ["https://drive.google.com/file/d/demo-cash-1/view"] });

interface TabLine {
  date?: string;
  vendor?: string;
  amount?: string;
  category?: string;
  details?: string;
  receipt?: CellInfo;
}

/** The Cash tab's lines as readCashBook returns them, one per entry; each a €8.40 payment on the receipt's day unless it says otherwise. */
function cashTab(...lines: TabLine[]) {
  return readCashBook(
    lines.map((l) => [
      cell(l.date ?? "12.10.2026"),
      cell(l.vendor ?? "Example Kiosk"),
      cell(l.amount ?? "€8.40"),
      cell(l.category ?? ""),
      cell(l.details ?? "CASH PAYMENT"),
      cell(""),
      l.receipt ?? cell(""),
    ]),
    { cashWithdrawalCategory: "CASH WITHDRAW" },
  );
}

const WITHDRAWAL: TabLine = { vendor: "Beispielbank ATM", category: "CASH WITHDRAW", details: "" };
const RECEIPT = { vendor: "Example Kiosk", amountCents: 840, date: parseDate("12.10.2026") };

function plan(lines: ReturnType<typeof cashTab>, receipt: Partial<Parameters<typeof planCashLine>[0]["receipt"]> = {}) {
  return planCashLine({
    lines,
    receipt: { ...RECEIPT, ...receipt },
    today: parseDate("20.10.2026"),
    program: PROGRAM,
  });
}

/** The outcome, for a receipt that isn't refused. */
function outcome(...args: Parameters<typeof plan>) {
  const p = plan(...args);
  if (!p.ok) throw new Error(`Refused: ${p.why}`);
  return p.outcome;
}

describe("planCashLine: no line fits", () => {
  it("plans a new line after the last one, with its date, vendor, amount and Details", () => {
    const lines = cashTab({ ...WITHDRAWAL, amount: "€100.00" }, { amount: "€5.00" });

    expect(outcome(lines)).toEqual({
      kind: "new",
      line: {
        date: { year: 2026, month: 10, day: 12 },
        vendor: "Example Kiosk",
        amountCents: 840,
        details: "CASH PAYMENT",
      },
      sentence: "Files to: Cash, Example Kiosk, 12.10.2026, €8.40.",
    });
  });

  it("puts What For after CASH PAYMENT, trimmed, and a blank one as none", () => {
    expect(outcome([], { whatFor: " stamps " })).toMatchObject({ line: { details: "CASH PAYMENT stamps" } });
    expect(outcome([], { whatFor: "  " })).toMatchObject({ line: { details: "CASH PAYMENT" } });
  });

  it("is the same plan once another line was added, so that several receipts can be filed one after the other", () => {
    const other = { vendor: "Example Florist", amount: "€6.66" };
    expect(outcome(cashTab(WITHDRAWAL, other))).toEqual(outcome(cashTab(WITHDRAWAL)));
  });
});

describe("planCashLine: refusals", () => {
  it.each([0, -840])("refuses a total of %i cents, with no outcome", (amountCents) => {
    expect(plan(cashTab({}), { amountCents })).toEqual({ ok: false, why: "The total must be more than zero." });
  });

  it("refuses a date after today, with no outcome, and takes today's", () => {
    expect(plan([], { date: parseDate("21.10.2026") })).toEqual({ ok: false, why: "The date can't be after today." });
    expect(plan([], { date: parseDate("20.10.2026") }).ok).toBe(true);
  });

  it("refuses a date after today even when a line fits it", () => {
    expect(plan(cashTab({ date: "20.10.2026" }), { date: parseDate("21.10.2026") }).ok).toBe(false);
  });
});

describe("planCashLine: the words", () => {
  /** Every sentence and label an outcome shows. */
  function shown(o: ReturnType<typeof outcome>): string[] {
    return o.kind === "choose" ? [o.asks, ...o.choices.flatMap((c) => [c.label, c.files.sentence])] : [o.sentence];
  }

  it("shows dates and money in the program's formats", () => {
    const p = planCashLine({
      lines: cashTab({ date: "13.10.2026", amount: "€2,222.22" }),
      receipt: { ...RECEIPT, amountCents: 222222 },
      today: parseDate("19.10.2026"),
      program: { moneyFormat: parseMoneyFormat("1.234,56 €")!, dateFormat: "YYYY-MM-DD" },
    });

    expect(p).toMatchObject({
      outcome: { sentence: "Files to the Cash line already there: Example Kiosk, 2026-10-13, 2.222,22 €." },
    });
  });

  it("never shows a line's row number", () => {
    // Rows 77 and 78: no date or amount here holds either.
    const before = Array.from({ length: 76 }, () => ({ amount: "€5.00" }));
    const filed = { receipt: CHIP };
    const outcomes = [
      outcome(cashTab(...before, {})),
      outcome(cashTab(...before, {}, {})),
      outcome(cashTab(...before, filed, filed)),
      outcome(cashTab(...before, { amount: "€5.00" })),
    ];

    expect(outcomes.map((o) => o.kind)).toEqual(["existing", "choose", "copy", "new"]);
    // A new line has none: the writer finds its row.
    for (const o of outcomes.slice(0, 3)) expect(JSON.stringify(o)).toMatch(/[rR]ow":7[78]/);
    for (const text of outcomes.flatMap(shown)) expect(text).not.toMatch(/7[78]/);
  });

  it("keeps bank identifiers out of every outcome: the receipt's vendor and What For, and a line's vendor", () => {
    const vendor = "Example Kiosk DE00123412341234123412";
    const receipt = { vendor, whatFor: "stamps DE00 1234 1234 1234 1234 12, ref 123412341" };
    const line = { vendor };
    const outcomes = [
      outcome(cashTab(line), receipt),
      outcome(cashTab(line, line), receipt),
      outcome(cashTab({ ...line, receipt: CHIP }), receipt),
      outcome([], receipt),
    ];

    expect(outcomes.map((o) => o.kind)).toEqual(["existing", "choose", "copy", "new"]);
    for (const o of outcomes) expect(JSON.stringify(o)).not.toContain("1234");
    expect(outcomes[3]).toMatchObject({
      line: { vendor: "Example Kiosk …", details: "CASH PAYMENT stamps …, ref …" },
      sentence: "Files to: Cash, Example Kiosk …, 12.10.2026, €8.40.",
    });
  });

  it("names a line with no vendor by its date and amount", () => {
    expect(outcome(cashTab({ vendor: "" }))).toMatchObject({
      sentence: "Files to the Cash line already there: 12.10.2026, €8.40.",
    });
  });
});

describe("planCashLine: planned again", () => {
  it("gives a deep-equal plan for the same tab, and another once the tab has changed", () => {
    const tab: TabLine[] = [{ amount: "€5.00" }, { date: "13.10.2026" }];
    const before = plan(cashTab(...tab));

    expect(plan(cashTab(...tab))).toEqual(before);
    // The line got a receipt, moved down a row, or got a twin.
    expect(plan(cashTab(tab[0]!, { ...tab[1], receipt: CHIP }))).not.toEqual(before);
    expect(plan(cashTab(tab[0]!, tab[0]!, tab[1]!))).not.toEqual(before);
    expect(plan(cashTab(...tab, tab[1]!))).not.toEqual(before);
  });
});

describe("planCashLine: one line without a receipt fits", () => {
  it("names that line, by its own vendor and date, and its row as a value", () => {
    const lines = cashTab({ amount: "€5.00" }, { date: "13.10.2026", vendor: "EXAMPLE KIOSK" });

    expect(outcome(lines)).toEqual({
      kind: "existing",
      line: { row: 2, date: { year: 2026, month: 10, day: 13 }, vendor: "EXAMPLE KIOSK", amountCents: 840 },
      sentence: "Files to the Cash line already there: EXAMPLE KIOSK, 13.10.2026, €8.40.",
    });
  });

  it.each([
    ["4 days before", "08.10.2026", "new"],
    ["3 days before", "09.10.2026", "existing"],
    ["the same day", "12.10.2026", "existing"],
    ["3 days after", "15.10.2026", "existing"],
    ["4 days after", "16.10.2026", "new"],
  ])("a line dated %s the receipt: %s gives %s", (_, date, kind) => {
    expect(outcome(cashTab({ date })).kind).toBe(kind);
  });

  it.each([
    ["a withdrawal", { ...WITHDRAWAL }],
    ["a withdrawal whose Details say CASH PAYMENT", { category: "CASH WITHDRAW" }],
    ["a line that is neither", { details: "counted the box" }],
    ["a card fee", { details: "CARD FEE" }],
    ["a card fee with something in its receipt column", { details: "card fee", receipt: CHIP }],
    ["a date that can't be read", { date: "sometime" }],
    ["another amount", { amount: "€8.41" }],
  ])("%s never fits", (_, line) => {
    expect(outcome(cashTab(line)).kind).toBe("new");
  });
});

describe("planCashLine: two or more lines without a receipt fit", () => {
  it("offers those lines in tab order, then New Cash Line, each with what choosing it files", () => {
    const lines = cashTab(
      { date: "14.10.2026", vendor: "Kiosk am Platz" },
      { receipt: CHIP },
      { date: "11.10.2026" },
      { amount: "€5.00" },
    );

    expect(outcome(lines, { whatFor: "stamps" })).toEqual({
      kind: "choose",
      asks: "More than one line on the Cash tab fits. Which one is it? This may be a payment already on the Cash tab: Example Kiosk, 12.10.2026, €8.40.",
      choices: [
        {
          label: "Kiosk am Platz, 14.10.2026, €8.40",
          files: {
            kind: "existing",
            line: { row: 1, date: { year: 2026, month: 10, day: 14 }, vendor: "Kiosk am Platz", amountCents: 840 },
            sentence: "Files to the Cash line already there: Kiosk am Platz, 14.10.2026, €8.40.",
          },
        },
        {
          label: "Example Kiosk, 11.10.2026, €8.40",
          files: {
            kind: "existing",
            line: { row: 3, date: { year: 2026, month: 10, day: 11 }, vendor: "Example Kiosk", amountCents: 840 },
            sentence: "Files to the Cash line already there: Example Kiosk, 11.10.2026, €8.40.",
          },
        },
        {
          label: "New Cash Line",
          files: {
            kind: "new",
            line: {
              date: { year: 2026, month: 10, day: 12 },
              vendor: "Example Kiosk",
              amountCents: 840,
              details: "CASH PAYMENT stamps",
            },
            sentence: "Files to: Cash, Example Kiosk, 12.10.2026, €8.40.",
          },
        },
      ],
    });
  });
});

describe("planCashLine: the vendor says how sure it is", () => {
  const NEW = { label: "New Cash Line", files: { kind: "new" } };
  const asked = (...args: Parameters<typeof outcome>) => {
    const o = outcome(...args);
    if (o.kind !== "choose") throw new Error(o.kind);
    return o;
  };

  it("asks before it takes the line of another vendor that waits, with a new line beside it", () => {
    const o = asked(cashTab({ vendor: "Example Bakery", date: "13.10.2026" }));
    expect(o).toMatchObject({
      asks: "A line on the Cash tab fits, but for another vendor. Is it this payment?",
      choices: [{ label: "Example Bakery, 13.10.2026, €8.40", files: { kind: "existing", line: { row: 1 } } }, NEW],
    });
  });

  it("is sure of a line with the same vendor, however it is written, and of one with none", () => {
    for (const vendor of ["EXAMPLE  KIOSK", ""]) expect(outcome(cashTab({ vendor })).kind).toBe("existing");
  });

  it.each([
    ["another vendor", { vendor: "Example Bakery" }, "Example Bakery, 12.10.2026, €8.40"],
    ["another day", { date: "13.10.2026" }, "Example Kiosk, 13.10.2026, €8.40"],
    ["no vendor", { vendor: "" }, "12.10.2026, €8.40"],
  ])("offers only a new line, to be chosen, beside a filed one of %s, and names that", (_, line, words) => {
    expect(asked(cashTab({ ...line, receipt: CHIP }))).toMatchObject({
      asks: `This may be a payment already on the Cash tab: ${words}. If it's another one, choose New Cash Line.`,
      choices: [NEW],
    });
  });

  it("names the filed one of its own vendor and day beside another vendor's line that waits", () => {
    const o = asked(cashTab({ receipt: CHIP }, { vendor: "Example Bakery" }));
    expect(o.choices).toHaveLength(2);
    expect(o.asks).toMatch(/Is it this payment\? This may be a payment already on the Cash tab: Example Kiosk, 12/);
  });

  it("names those of the other year's tab, and offers none of them", () => {
    const on = { receipt: RECEIPT, today: parseDate("20.10.2026"), program: PROGRAM, lines: [] };
    const p = planCashLine({ ...on, otherYear: cashTab({ vendor: "Example Bakery" }, { amount: "€5.00" }) });
    expect(p).toMatchObject({
      outcome: { kind: "choose", asks: expect.stringContaining("Example Bakery, 12.10.2026, €8.40."), choices: [NEW] },
    });
    expect(planCashLine({ ...on, otherYear: cashTab({ amount: "€5.00" }) })).toMatchObject({
      outcome: { kind: "new" },
    });
  });
});

describe("planCashLine: every line that fits has a receipt", () => {
  it("calls the receipt a copy and names the filed line", () => {
    const lines = cashTab({ amount: "€5.00" }, { vendor: "EXAMPLE KIOSK", receipt: CHIP });

    expect(outcome(lines)).toEqual({
      kind: "copy",
      lines: [{ row: 2, date: { year: 2026, month: 10, day: 12 }, vendor: "EXAMPLE KIOSK", amountCents: 840 }],
      sentence: "This looks like a copy of a cash receipt already on the Cash tab: EXAMPLE KIOSK, 12.10.2026, €8.40.",
    });
  });

  it("names every filed line of that day, in tab order", () => {
    const o = outcome(cashTab({ receipt: CHIP }, { date: "11.10.2026", receipt: CHIP }, { receipt: CHIP }));

    expect(o).toMatchObject({
      kind: "copy",
      lines: [{ row: 1 }, { row: 3 }],
      sentence:
        "This looks like a copy of a cash receipt already on the Cash tab: " +
        "Example Kiosk, 12.10.2026, €8.40; Example Kiosk, 12.10.2026, €8.40.",
    });
  });

  it("counts text in the receipt column as a receipt", () => {
    expect(outcome(cashTab({ receipt: cell("Paper receipt") })).kind).toBe("copy");
  });

  it("isn't a copy when a line without a receipt fits as well", () => {
    expect(outcome(cashTab({ receipt: CHIP }, { date: "14.10.2026" }))).toMatchObject({
      kind: "existing",
      line: { row: 2 },
    });
  });

  it("isn't a copy when the filed line doesn't fit", () => {
    expect(outcome(cashTab({ date: "16.10.2026", receipt: CHIP })).kind).toBe("new");
  });
});
