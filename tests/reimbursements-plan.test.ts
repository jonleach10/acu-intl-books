import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDate } from "../src/shared/dates";
import { parseMoneyFormat } from "../src/shared/program-format";
import { type CellInfo, EMPTY_CELL } from "../src/shared/sheet-cells";
import type { LedgerRow } from "../src/tools/import-bank-statement/ledger";
import type { LedgerEntry } from "../src/shared/reimbursements/credits";
import { HEADERS } from "../src/shared/reimbursements/format";
import { type PlanInput, planReimbursements, readRepaidIn } from "../src/shared/reimbursements/plan";

const cell = (text: string): CellInfo =>
  text === "" ? EMPTY_CELL : { text, links: [], chipUris: [], numberValue: null };
const row = (...texts: string[]): CellInfo[] => texts.map(cell);
const EURO = { moneyFormat: parseMoneyFormat("€1,234.56")! };
const OCT = "(10) October 2026";
const NOV = "(11) November 2026";

const MONTH_HEADER = row("Date", "Vendor", "Amount", "Category", "Receipt");
const bank = (date: string, vendor: string, amount: string, category = "Travel") =>
  row(date, vendor, amount, category, "");
const monthTab = (title: string, ...rows: CellInfo[][]) => ({ title, cells: [MONTH_HEADER, ...rows] });

interface L {
  owedBy?: string;
  tab?: string;
  row?: number;
  date?: string;
  vendor?: string;
  amount?: string;
  repaidOn?: string;
  repaidIn?: string;
  withdrawn?: string;
}
/** Owed by, Tab, Row, Date, Vendor, Amount, Repaid on, Repaid in, Withdrawn, Notes. */
const line = (l: L = {}) =>
  row(
    l.owedBy ?? "Spring Group",
    l.tab ?? OCT,
    String(l.row ?? 2),
    l.date ?? "03.10.2026",
    l.vendor ?? "Example Vendor",
    l.amount ?? "€120.00",
    l.repaidOn ?? "",
    l.repaidIn ?? "",
    l.withdrawn ?? "",
    "",
  );

const ledger = (tab: string, date: string, cents: number, vendor: string): LedgerEntry => ({
  tab,
  bookingDate: parseDate(date),
  amountCents: cents,
  vendor,
});

const plan = (lines: CellInfo[][], monthTabs: PlanInput["monthTabs"], ledgerRows: LedgerEntry[] = []) =>
  planReimbursements({ cells: [row(...HEADERS), ...lines], monthTabs, ledger: ledgerRows, program: EURO });

/** October: row 2 Example Vendor €120, row 3 Muster Print €30, row 4 Example Taxi €20. */
const oct = monthTab(
  OCT,
  bank("03.10.2026", "Example Vendor", "€120.00"),
  bank("05.10.2026", "Muster Print", "€30.00", "Supplies"),
  bank("06.10.2026", "Example Taxi", "€20.00"),
);

describe("planReimbursements: totals", () => {
  it("totals each debtor key: open and repaid counts and totals, and withdrawn lines in no total", () => {
    const p = plan(
      [
        line({ owedBy: "Spring Group", row: 2 }),
        line({ owedBy: "spring  group ", row: 3, date: "05.10.2026", vendor: "Muster Print", amount: "€30.00" }),
        line({
          owedBy: "Spring Group",
          row: 4,
          date: "06.10.2026",
          vendor: "Example Taxi",
          amount: "€20.00",
          repaidOn: "20.10.2026",
          repaidIn: `${OCT} row 9`,
        }),
        line({
          owedBy: "SPRING GROUP",
          row: 4,
          date: "06.10.2026",
          vendor: "Example Taxi",
          amount: "€20.00",
          withdrawn: "05.11.2026: Marked by mistake",
        }),
        line({
          owedBy: "Another Program",
          row: 4,
          date: "06.10.2026",
          vendor: "Example Taxi",
          amount: "€20.00",
          withdrawn: "05.11.2026: Marked by mistake",
        }),
      ],
      [oct],
    );
    expect(p.totals).toEqual([
      {
        key: "spring group",
        owedBy: "Spring Group",
        openCount: 2,
        openCents: 15000,
        repaidCount: 1,
        repaidCents: 2000,
        withdrawnCount: 1,
      },
      {
        key: "another program",
        owedBy: "Another Program",
        openCount: 0,
        openCents: 0,
        repaidCount: 0,
        repaidCents: 0,
        withdrawnCount: 1,
      },
    ]);
  });

  it("leaves a line with both Repaid on and Withdrawn out of every total", () => {
    const p = plan(
      [line({ repaidOn: "20.10.2026", repaidIn: `${OCT} row 9`, withdrawn: "05.11.2026: Marked by mistake" })],
      [oct],
    );
    expect(p.totals).toEqual([
      {
        key: "spring group",
        owedBy: "Spring Group",
        openCount: 0,
        openCents: 0,
        repaidCount: 0,
        repaidCents: 0,
        withdrawnCount: 1,
      },
    ]);
    expect(p.linesToCheck.map((c) => c.kind)).toEqual(["repaid and withdrawn"]);
  });

  it("passes the header's shape and the unreadable lines through", () => {
    const p = planReimbursements({
      cells: [
        row("Program", "Tab", "Row", "Date", "Vendor", "Amount", "Repaid on", "Repaid in", "Notes"),
        row("Spring Group", OCT, "x"),
      ],
      monthTabs: [oct],
      ledger: [],
      program: EURO,
    });
    expect(p.header.kind).toBe("old");
    expect(p.unreadable).toEqual([{ sheetRow: 2, reason: 'Row "x" is not a row number' }]);
  });
});

describe("planReimbursements: mismatches", () => {
  it("lists nothing for a line that matches its row", () => {
    expect(plan([line()], [oct]).mismatches).toEqual([]);
  });

  it("matches the vendor ignoring case and spacing", () => {
    expect(plan([line({ vendor: " example  VENDOR" })], [oct]).mismatches).toEqual([]);
  });

  it("moved: the row at Tab and Row is another charge and one row in the tab has the line's date, amount and vendor", () => {
    const p = plan([line({ row: 3 })], [oct]);
    expect(p.mismatches).toHaveLength(1);
    expect(p.mismatches[0]).toMatchObject({ case: "moved", atRow: { row: 3, vendor: "Muster Print" } });
    expect(p.mismatches[0]!.fits.map((r) => r.row)).toEqual([2]);
  });

  it("moved: the row at Row is past the end of the tab", () => {
    const p = plan([line({ row: 40 })], [oct]);
    expect(p.mismatches[0]).toMatchObject({ case: "moved", atRow: null });
    expect(p.mismatches[0]!.fits.map((r) => r.row)).toEqual([2]);
  });

  it("several fit: more than one row has the line's date, amount and vendor", () => {
    const tab = monthTab(
      OCT,
      bank("01.10.2026", "Muster Print", "€8.00"),
      bank("03.10.2026", "Example Vendor", "€120.00"),
      bank("03.10.2026", "Example Vendor", "€120.00"),
    );
    const p = plan([line({ row: 2 })], [tab]);
    expect(p.mismatches[0]).toMatchObject({ case: "several fit" });
    expect(p.mismatches[0]!.fits.map((r) => r.row)).toEqual([3, 4]);
  });

  it("vendor differs: the row has the line's date and amount but another vendor, and no row fits whole", () => {
    const tab = monthTab(OCT, bank("03.10.2026", "Example Vendor GmbH", "€120.00"));
    const p = plan([line()], [tab]);
    expect(p.mismatches[0]).toMatchObject({
      case: "vendor differs",
      atRow: { row: 2, vendor: "Example Vendor GmbH" },
      fits: [],
    });
  });

  it("gone: the row is another charge and nothing fits", () => {
    const p = plan([line({ amount: "€99.00" })], [oct]);
    expect(p.mismatches[0]).toMatchObject({ case: "gone", atRow: { row: 2 }, fits: [] });
  });

  it("gone: the row is empty and nothing fits", () => {
    const tab = monthTab(OCT, row());
    expect(plan([line()], [tab]).mismatches[0]).toMatchObject({ case: "gone", fits: [] });
  });

  it("gone: the tab is gone", () => {
    expect(plan([line({ tab: "(9) September 2026" })], [oct]).mismatches[0]).toMatchObject({
      case: "gone",
      atRow: null,
      fits: [],
    });
  });

  it("tab unreadable: the line's tab has no header, so nothing can be said, and the tab is listed as skipped", () => {
    const broken = { title: OCT, cells: [row("Date", "Vendor")] };
    const p = plan([line()], [broken]);
    expect(p.mismatches[0]).toMatchObject({ case: "tab unreadable", atRow: null, fits: [] });
    expect(p.skippedTabs).toEqual([{ title: OCT, reason: expect.stringMatching(/No header row/) }]);
  });

  it("checks repaid lines, and leaves withdrawn lines out", () => {
    const p = plan(
      [
        line({ amount: "€99.00", repaidOn: "20.10.2026", repaidIn: `${OCT} row 9` }),
        line({ amount: "€98.00", withdrawn: "05.11.2026: Marked by mistake" }),
      ],
      [oct],
    );
    expect(p.mismatches.map((m) => m.line.sheetRow)).toEqual([2]);
  });
});

describe("planReimbursements: possible repayments", () => {
  /** November: row 2 a credit of €120 from Spring Group (by the ledger's sign), row 3 a credit of €150. */
  const nov = monthTab(
    NOV,
    bank("03.11.2026", "Spring Group", "€120.00", "Other"),
    bank("04.11.2026", "Spring Group", "€150.00", "Other"),
  );
  const signs = [ledger(NOV, "03.11.2026", 12000, "Spring Group"), ledger(NOV, "04.11.2026", 15000, "Spring Group")];

  it("suggests a credit equal to one open line dated before it, told by the bank's sign whatever its Category", () => {
    const p = plan([line()], [oct, nov], signs);
    const one = p.possibleRepayments.filter((r) => r.kind === "one line");
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({
      credit: { tab: NOV, row: 2, amountCents: 12000, bySign: true },
      key: "spring group",
      owedBy: "Spring Group",
      sheetRows: [2],
    });
    expect(one[0]!.lineIds).toEqual([p.lines[0]!.id]);
  });

  it("suggests a credit equal to all of one debtor's open lines dated before it", () => {
    const p = plan(
      [line(), line({ row: 3, date: "05.10.2026", vendor: "Muster Print", amount: "€30.00" })],
      [oct, nov],
      signs,
    );
    const all = p.possibleRepayments.filter((r) => r.kind === "all before");
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ credit: { row: 3, amountCents: 15000 }, sheetRows: [2, 3] });
    expect(p.possibleRepaymentCount).toBe(2);
  });

  it("suggests nothing from a debit, even one in the PAYMENT category, when the ledger says it's negative", () => {
    const debitNov = monthTab(NOV, bank("03.11.2026", "Spring Group", "€120.00", "PAYMENT"));
    const p = plan([line()], [oct, debitNov], [ledger(NOV, "03.11.2026", -12000, "Spring Group")]);
    expect(p.possibleRepayments).toEqual([]);
    expect(p.possibleRepaymentCount).toBe(0);
  });

  it("falls back to the PAYMENT category for a row with no ledger row, and counts it", () => {
    const handNov = monthTab(NOV, bank("03.11.2026", "Spring Group", "€120.00", "PAYMENT"));
    const p = plan([line()], [oct, handNov], []);
    expect(p.possibleRepayments).toHaveLength(1);
    expect(p.possibleRepayments[0]!.credit.bySign).toBe(false);
    expect(p.creditsWithoutSign).toBe(1);
  });

  it("counts month rows whose ledger rows disagree on the sign, and suggests nothing from them", () => {
    const p = plan(
      [line()],
      [oct, nov],
      [ledger(NOV, "03.11.2026", 12000, "Spring Group"), ledger(NOV, "03.11.2026", -12000, "Spring Group")],
    );
    expect(p.splitRows).toBe(1);
    expect(p.possibleRepayments.map((r) => r.credit.row)).not.toContain(2);
  });

  it("leaves out a credit any line's Repaid in already names", () => {
    const p = plan(
      [
        line(),
        line({
          owedBy: "Another Program",
          row: 4,
          date: "06.10.2026",
          vendor: "Example Taxi",
          amount: "€20.00",
          repaidOn: "03.11.2026",
          repaidIn: `${NOV} row 2`,
        }),
      ],
      [oct, nov],
      signs,
    );
    expect(p.possibleRepayments.map((r) => r.credit.row)).not.toContain(2);
  });

  it("suggests open lines only, and only those dated before the credit", () => {
    const p = plan(
      [
        line({ repaidOn: "01.11.2026", repaidIn: `${OCT} row 9` }),
        line({ withdrawn: "05.11.2026: Marked by mistake" }),
        line({ date: "03.11.2026" }),
      ],
      [oct, nov],
      signs,
    );
    expect(p.possibleRepayments).toEqual([]);
  });

  it("gives one suggestion per equal line, for each debtor", () => {
    const p = plan([line(), line({ owedBy: "Another Program" })], [oct, nov], signs);
    const one = p.possibleRepayments.filter((r) => r.kind === "one line" && r.credit.row === 2);
    expect(one.map((r) => [r.owedBy, r.sheetRows])).toEqual([
      ["Spring Group", [2]],
      ["Another Program", [3]],
    ]);
    expect(p.possibleRepaymentCount).toBe(1);
  });

  it("doesn't call a single line 'all before'", () => {
    const p = plan([line()], [oct, nov], signs);
    expect(p.possibleRepayments.map((r) => r.kind)).toEqual(["one line"]);
  });
});

describe("planReimbursements: repaid lines", () => {
  const nov = monthTab(
    NOV,
    bank("03.11.2026", "Spring Group", "€120.00", "Other"),
    bank("04.11.2026", "Example Vendor", "€50.00", "Travel"),
  );
  const signs = [ledger(NOV, "03.11.2026", 12000, "Spring Group"), ledger(NOV, "04.11.2026", -5000, "Example Vendor")];
  const repaid = (repaidOn: string, repaidIn: string) =>
    plan([line({ repaidOn, repaidIn })], [oct, nov], signs).repaymentsToCheck;

  it("passes a Repaid in that names a credit dated the Repaid on", () => {
    expect(repaid("03.11.2026", `${NOV} row 2`)).toEqual([]);
    expect(repaid("03.11.2026", `${NOV}, 2`)).toEqual([]);
    expect(repaid("03.11.2026", `${NOV}!2`)).toEqual([]);
  });

  it("lists a repayment to check when the credit's date isn't the Repaid on", () => {
    expect(repaid("04.11.2026", `${NOV} row 2`).map((r) => r.problem)).toEqual(["date differs"]);
  });

  it("lists a repayment to check when Repaid on isn't a date", () => {
    expect(repaid("early November", `${NOV} row 2`).map((r) => r.problem)).toEqual(["repaid on unreadable"]);
  });

  it("lists a repayment to check when the row is a debit", () => {
    expect(repaid("04.11.2026", `${NOV} row 3`).map((r) => r.problem)).toEqual(["not a credit"]);
  });

  it("lists a repayment to check when the row or the tab isn't there", () => {
    expect(repaid("03.11.2026", `${NOV} row 9`).map((r) => r.problem)).toEqual(["row not found"]);
    expect(repaid("03.11.2026", "(12) December 2026 row 2").map((r) => r.problem)).toEqual(["row not found"]);
  });

  it("lists a repayment to check when Repaid in can't be read", () => {
    expect(repaid("03.11.2026", "November").map((r) => r.problem)).toEqual(["repaid in unreadable"]);
  });

  it("lists a repayment to check when its tab couldn't be read", () => {
    const p = plan(
      [line({ repaidOn: "03.11.2026", repaidIn: `${NOV} row 2` })],
      [oct, { title: NOV, cells: [row("x")] }],
      signs,
    );
    expect(p.repaymentsToCheck.map((r) => r.problem)).toEqual(["tab unreadable"]);
  });

  it("doesn't check a withdrawn line", () => {
    const p = plan(
      [line({ repaidOn: "04.11.2026", repaidIn: "nowhere", withdrawn: "05.11.2026: Marked by mistake" })],
      [oct, nov],
      signs,
    );
    expect(p.repaymentsToCheck).toEqual([]);
  });
});

describe("readRepaidIn", () => {
  it("reads the tab and the row in each form", () => {
    expect(readRepaidIn(`${NOV} row 12`)).toEqual({ tab: NOV, row: 12 });
    expect(readRepaidIn(`${NOV}: 12`)).toEqual({ tab: NOV, row: 12 });
    expect(readRepaidIn(`${NOV} Row 12`)).toEqual({ tab: NOV, row: 12 });
    expect(readRepaidIn("row 12")).toBeNull();
    expect(readRepaidIn(`${NOV} row 0`)).toBeNull();
    expect(readRepaidIn("")).toBeNull();
  });
});

describe("src/shared/reimbursements", () => {
  it("imports nothing from tools, the app or Google: its inputs are plain values", () => {
    const dir = join(import.meta.dirname, "../src/shared/reimbursements");
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
    expect(files.sort()).toEqual(["credits.ts", "format.ts", "month-rows.ts", "owed-by.ts", "plan.ts", "statement.ts"]);
    for (const f of files) {
      const specifiers = [...readFileSync(join(dir, f), "utf8").matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]!);
      expect(
        specifiers.filter((s) => /tools\/|app\/|google|real-ports/.test(s)),
        f,
      ).toEqual([]);
    }
  });
});

describe("planReimbursements: inputs", () => {
  it("takes the Import ledger's own rows, which carry more fields", () => {
    // Typed as the ledger reader's own row, so typecheck fails if a LedgerRow stops fitting LedgerEntry.
    const fromLedger: LedgerRow = {
      fingerprint: "abc",
      bookingDate: parseDate("03.11.2026"),
      amountCents: 12000,
      tab: NOV,
      vendor: "Spring Group",
      purchased: null,
    };
    const nov = monthTab(NOV, bank("03.11.2026", "Spring Group", "€120.00", "Other"));
    expect(plan([line()], [oct, nov], [fromLedger]).possibleRepaymentCount).toBe(1);
  });
});
