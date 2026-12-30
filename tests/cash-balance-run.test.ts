import { describe, expect, it } from "vitest";
import { EMPTY_CELL, type CellInfo } from "../src/shared/sheet-cells";
import { cell, FakeSheets } from "../src/sandbox/fakes/sheets";
import { cashBalanceReportName, runCashBalance } from "../src/tools/cash-balance/run";
import type { Manifest } from "../src/tools/receipts-inbox/manifest";

/** A Cash tab row: A Date, B Vendor, C Amount, D Category, E Details, F running balance, G receipt. */
const cashRow = (
  date: string,
  vendor: string,
  amount: string,
  category: string,
  details: string,
  balance: string,
  receipt = false,
): CellInfo[] => [
  cell(date),
  cell(vendor),
  cell(amount),
  cell(category),
  cell(details),
  cell(balance),
  receipt ? cell(`${vendor}.pdf`, { chipUris: ["https://drive.example/file"] }) : EMPTY_CELL,
];

const waitingCashReceipt: Manifest = {
  entries: [
    {
      fileId: "scan-1",
      driveName: "Scan 1.pdf",
      md5: "md5-1",
      localPath: "dl/scan-1.pdf",
      status: "new",
      read: { vendor: "Bakery", amount: "€20.00", date: "10.06.2026", kind: "receipt", paidBy: "cash" },
    },
  ],
};

function sheet(cashRows: CellInfo[][]): FakeSheets {
  const sheets = new FakeSheets({
    Template: [],
    "(6) June 2026": [
      { date: "02.06.2026", vendor: "Bank", amount: "€100.00", category: "CASH WITHDRAW" },
      { date: "04.06.2026", vendor: "Shop", amount: "€10.00", category: "Groceries" },
    ],
    "(7) July 2026": [{ date: "02.07.2026", vendor: "Bank", amount: "€50.00", category: "CASH WITHDRAW" }],
  });
  void sheets.addTab("Cash", cashRows);
  return sheets;
}

const options = { sheetLabel: "Test copy", today: "2026-11-12" };

describe("runCashBalance", () => {
  it("reads the month tabs, the Cash tab and the manifest, and reports the unaccounted cash", async () => {
    const sheets = sheet([
      cashRow("02.06.2026", "Bank", "€100.00", "CASH WITHDRAW", "", "€100.00"),
      cashRow("08.06.2026", "Bakery", "€30.00", "Food", "CASH PAYMENT", "€70.00"),
      cashRow("09.06.2026", "Kiosk", "€5.00", "Food", "CASH PAYMENT", "€60.00", true),
    ]);

    const run = await runCashBalance({ sheets, loadManifest: () => waitingCashReceipt }, options);

    expect(run.balance.totals).toEqual({
      carriedOverCents: 0,
      withdrawnCents: 15000,
      accountedCents: 3500,
      feesCents: 0,
      waitingCents: 2000,
      unaccountedCents: 9500,
    });
    expect(run.report.toString()).toBe(
      [
        "# ACU Int'l Books: Cash balance",
        "",
        "2026-11-12. Sheet: Test copy. Read-only: nothing was written to the sheet.",
        "",
        "## Headline",
        "",
        "Unaccounted cash: €95.00 (withdrawn less the Cash tab payments and the cash receipts waiting in the manifest).",
        "",
        "## Totals",
        "",
        "| Item | Amount |",
        "| --- | --- |",
        "| Withdrawn (month tabs) | €150.00 |",
        "| Accounted for (Cash tab payments) | €35.00 |",
        "| Waiting in the manifest | €20.00 |",
        "| Unaccounted | €95.00 |",
        "",
        "## Per month",
        "",
        "| Month | Withdrawn | Cash payments | Receipts waiting | Balance at month end |",
        "| --- | --- | --- | --- | --- |",
        "| June 2026 | €100.00 | €35.00 | €20.00 | €65.00 |",
        "| July 2026 | €50.00 | €0.00 | €0.00 | €65.00 |",
        "",
        "## Withdrawals check",
        "",
        "Matched by date and amount.",
        "",
        "| Month-tab withdrawal with no Cash tab partner: tab | Row | Date | Amount |",
        "| --- | --- | --- | --- |",
        "| (7) July 2026 | 2 | 02.07.2026 | €50.00 |",
        "",
        "## Payments without a receipt",
        "",
        "Cash tab payment rows with an empty receipt cell.",
        "",
        "| Cash row | Date | Vendor | Amount |",
        "| --- | --- | --- | --- |",
        "| 2 | 08.06.2026 | Bakery | €30.00 |",
        "",
        "## Balance check",
        "",
        "Rows where the balance column differs from the balance recomputed from the amounts.",
        "",
        "| Cash row | Shown | Expected |",
        "| --- | --- | --- |",
        "| 3 | €60.00 | €65.00 |",
        "",
      ].join("\n"),
    );
  });

  it("writes nothing to the sheet and reads only the month tabs and the Cash tab", async () => {
    const sheets = sheet([cashRow("02.06.2026", "Bank", "€100.00", "CASH WITHDRAW", "", "€100.00")]);

    await runCashBalance({ sheets, loadManifest: () => ({ entries: [] }) }, options);

    expect(sheets.writes).toEqual([]);
    expect(sheets.batches).toEqual([]);
    expect([...sheets.reads.keys()].sort()).toEqual(["(6) June 2026", "(7) July 2026", "Cash"]);
  });

  it("says so when every euro is accounted for, and lists a month tab it could not read", async () => {
    const sheets = new FakeSheets({
      "(6) June 2026": [{ date: "02.06.2026", vendor: "Bank", amount: "€100.00", category: "CASH WITHDRAW" }],
    });
    void sheets.addTab("(8) August 2026", [[cell("nothing here")]]);
    void sheets.addTab("Cash", [
      cashRow("02.06.2026", "Bank", "€100.00", "CASH WITHDRAW", "", "€100.00"),
      cashRow("08.06.2026", "Bakery", "€100.00", "Food", "CASH PAYMENT", "€0.00", true),
    ]);

    const run = await runCashBalance({ sheets, loadManifest: () => ({ entries: [] }) }, options);
    const text = run.report.toString();

    expect(run.balance.totals.unaccountedCents).toBe(0);
    expect(text).toContain("## Headline\n\nThe cash withdrawn is fully accounted for.\n");
    expect(text).toContain("## Tabs skipped\n\n- (8) August 2026: ");
    expect(text).toContain("## Withdrawals check\n\nEvery withdrawal has its partner.\n");
    expect(text).toContain("## Payments without a receipt\n\nNone.\n");
    expect(text).toContain("## Balance check\n\nThe balance column agrees with the amounts.\n");
  });

  it("counts an amount by the number its cell holds, and lists one that can't be read instead of calling all accounted for", async () => {
    const sheets = new FakeSheets({
      "(6) June 2026": [{ date: "03.06.2026", vendor: "Bank", amount: "€100.00", category: "CASH WITHDRAW" }],
    });
    const paid = cashRow("05.06.2026", "Bakery", "", "Food", "CASH PAYMENT", "", true);
    paid[2] = cell("100.00 €", 100);
    paid[5] = cell("0.00 €", 0);
    void sheets.addTab("Cash", [
      cashRow("03.06.2026", "Bank", "€100.00", "CASH WITHDRAW", "", "€100.00"),
      paid,
      cashRow("06.06.2026", "Kiosk", "a few euros", "Food", "CASH PAYMENT", "€0.00", true),
    ]);

    const run = await runCashBalance({ sheets, loadManifest: () => ({ entries: [] }) }, options);
    const text = run.report.toString();

    expect(run.balance.totals.unaccountedCents).toBe(0);
    expect(text).toContain("The cash withdrawn is accounted for by the amounts that can be read.");
    expect(text).toContain("| Cash | 3 | 06.06.2026 | Kiosk | a few euros |");
    expect(text).toContain("The balance column agrees with the amounts.");
  });

  describe("with the lines the app adds", () => {
    const JANUARY = "(1) January 2027";
    const run = async (cash: CellInfo[][], bank = "€111.00") => {
      const sheets = new FakeSheets({
        [JANUARY]: [{ date: "05.01.2027", vendor: "Bank", amount: bank, category: "CASH WITHDRAW" }],
      });
      void sheets.addTab("Cash", cash);
      const { balance, report } = await runCashBalance({ sheets, loadManifest: () => ({ entries: [] }) }, options);
      return { ...balance, text: report.toString() };
    };
    const TAKEN = cashRow("05.01.2027", "Bank", "€111.00", "CASH WITHDRAW", "", "€111.00", true);
    const FEE = cashRow("05.01.2027", "Bank", "€4.44", "", "CARD FEE", "€106.56", true);

    it("counts a card fee as cash the bank kept: 111.00 less 4.44 and 106.56 leaves nothing", async () => {
      const paid = cashRow("08.01.2027", "Bakery", "€106.56", "Food", "CASH PAYMENT", "€0.00", true);
      const { totals, months, balanceMismatches, missingOnCashTab, missingOnMonthTabs, text } = await run([
        TAKEN,
        FEE,
        paid,
      ]);
      expect(totals).toMatchObject({
        withdrawnCents: 11100,
        accountedCents: 10656,
        feesCents: 444,
        unaccountedCents: 0,
      });
      expect(months.map((m) => m.balanceCents)).toEqual([0]);
      expect([balanceMismatches, missingOnCashTab, missingOnMonthTabs]).toEqual([[], [], []]);
      expect(text).toContain("The cash withdrawn is fully accounted for.");
      expect(text).toContain("| Card fees (Cash tab) | €4.44 |");
    });

    it("counts the cash carried over beside what is withdrawn: 22.20 and 111.00 less 4.44 and 44.40 leaves 84.36", async () => {
      const { totals, months, balanceMismatches, missingOnMonthTabs, text } = await run([
        cashRow("01.01.2027", "", "€22.20", "", "CASH CARRIED OVER", "€22.20"),
        cashRow("05.01.2027", "Bank", "€111.00", "CASH WITHDRAW", "", "€133.20", true),
        cashRow("05.01.2027", "Bank", "€4.44", "", "CARD FEE", "€128.76", true),
        cashRow("08.01.2027", "Bakery", "€44.40", "Food", "CASH PAYMENT", "€84.36", true),
      ]);
      expect(totals).toMatchObject({ carriedOverCents: 2220, withdrawnCents: 11100, unaccountedCents: 8436 });
      expect(months.map((m) => m.balanceCents)).toEqual([8436]);
      expect([balanceMismatches, missingOnMonthTabs]).toEqual([[], []]);
      expect(text).toContain(
        "Unaccounted cash: €84.36 (withdrawn and carried over less the Cash tab payments, the card fees and the cash receipts waiting in the manifest).",
      );
    });

    it("goes by the Details, whatever the Category: neither a fee nor the opening line is a withdrawal", async () => {
      const { totals, missingOnMonthTabs } = await run([
        cashRow("01.01.2027", "", "€22.20", "CASH WITHDRAW", "CASH CARRIED OVER", "€22.20"),
        cashRow("05.01.2027", "Bank", "€111.00", "CASH WITHDRAW", "", "€133.20", true),
        cashRow("05.01.2027", "Bank", "€4.44", "CASH WITHDRAW", "CARD FEE", "€128.76", true),
      ]);
      expect([totals.unaccountedCents, missingOnMonthTabs]).toEqual([12876, []]);
    });

    it("takes no line as large as the withdrawal for its fee, as the app doesn't, and lists an opening amount it can't read", async () => {
      const { totals, unreadAmounts } = await run([
        cashRow("01.01.2027", "", "some", "", "CASH CARRIED OVER", ""),
        TAKEN,
        cashRow("05.01.2027", "Bank", "€111.00", "", "CARD FEE", "€0.00", true),
      ]);
      expect(totals).toMatchObject({ feesCents: 0, unaccountedCents: 11100 });
      expect(unreadAmounts.map((u) => [u.row, u.shows])).toEqual([[1, "some"]]);
    });

    it("lists a card fee of a day with no withdrawal, which the totals leave out and the balance counts", async () => {
      const { totals, months, feesLeftOver, balanceMismatches, text } = await run([
        TAKEN,
        cashRow("06.01.2027", "Bank", "€4.44", "", "CARD FEE", "€106.56", true),
        cashRow("08.01.2027", "Bakery", "€106.56", "Food", "CASH PAYMENT", "€0.00", true),
      ]);
      expect(totals).toMatchObject({ feesCents: 0, unaccountedCents: 444 });
      expect([months.at(-1)!.balanceCents, balanceMismatches]).toEqual([0, []]);
      expect(feesLeftOver).toEqual([{ row: 2, date: "06.01.2027", vendor: "Bank", amountCents: 444 }]);
      expect(text).toContain("## Card fees that fit no withdrawal\n");
      expect(text).toContain("| 2 | 06.01.2027 | Bank | €4.44 |");

      const fits = await run([TAKEN, FEE]);
      expect([fits.feesLeftOver, fits.text.includes("fit no withdrawal")]).toEqual([[], false]);
    });
  });

  it("stops when the sheet has no Cash tab", async () => {
    const sheets = new FakeSheets({ "(6) June 2026": [] });
    await expect(runCashBalance({ sheets, loadManifest: () => ({ entries: [] }) }, options)).rejects.toThrow(
      "No tab Cash",
    );
  });
});

describe("cashBalanceReportName", () => {
  it("names the report by date, marks the test copy and numbers a name already taken", () => {
    const taken = new Set(["cash-balance-2026-11-12-test-copy.md", "cash-balance-2026-11-12-test-copy-2.md"]);
    expect(cashBalanceReportName("2026-11-12", { testCopy: true }, () => false)).toBe(
      "cash-balance-2026-11-12-test-copy.md",
    );
    expect(cashBalanceReportName("2026-11-12", { testCopy: false }, () => false)).toBe("cash-balance-2026-11-12.md");
    expect(cashBalanceReportName("2026-11-12", { testCopy: true }, (n) => taken.has(n))).toBe(
      "cash-balance-2026-11-12-test-copy-3.md",
    );
  });
});
