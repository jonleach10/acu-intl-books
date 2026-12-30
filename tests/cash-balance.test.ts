import { describe, expect, it } from "vitest";
import { planCashBalance } from "../src/tools/cash-balance/balance";
import type { ManifestEntry } from "../src/tools/receipts-inbox/manifest";
import { type CellInfo, EMPTY_CELL } from "../src/shared/google/sheets";

const cell = (text: string, chip = false): CellInfo => ({ text, links: [], chipUris: chip ? ["https://drive.example/file"] : [], numberValue: null });

const HEADER = ["Date", "Vendor", "Amount", "Category", "Details"].map((t) => cell(t));
const bankRow = (date: string, vendor: string, amount: string, category: string): CellInfo[] => [cell(date), cell(vendor), cell(amount), cell(category), EMPTY_CELL];
const monthTab = (title: string, rows: CellInfo[][]) => ({ title, cells: [HEADER, ...rows] });

/** A Cash tab row: A Date, B Vendor, C Amount, D Category, E Details, F balance, G receipt. */
const cashRow = (date: string, vendor: string, amount: string, category: string, details: string, balance: string, receipt = ""): CellInfo[] => [
  cell(date),
  cell(vendor),
  cell(amount),
  cell(category),
  cell(details),
  cell(balance),
  receipt === "" ? EMPTY_CELL : cell(receipt, true),
];

const cashEntry = (name: string, amount: string, date: string, extra: Partial<ManifestEntry> = {}): ManifestEntry => ({
  fileId: name,
  driveName: name,
  md5: "x",
  localPath: `/tmp/${name}`,
  status: "new",
  read: { vendor: "Bakery", amount, date, kind: "receipt", paidBy: "cash" },
  ...extra,
});

describe("planCashBalance", () => {
  const june = monthTab("(6) June 2026", [
    bankRow("02.06.2026", "Bank", "-€500.00", "CASH WITHDRAW"),
    bankRow("04.06.2026", "Shop", "-€12.00", "Supplies"),
  ]);
  const july = monthTab("(7) July 2026", [bankRow("02.07.2026", "Bank", "€300.00", "CASH WITHDRAW"), bankRow("20.07.2026", "Bank", "€200.00", "CASH WITHDRAW")]);

  const cash = [
    cashRow("02.06.2026", "Bank", "€500.00", "CASH WITHDRAW", "", "€500.00"),
    cashRow("05.06.2026", "Bakery", "€40.00", "Food", "CASH PAYMENT", "€460.00", "receipt.pdf"),
    cashRow("02.07.2026", "Bank", "€300.00", "CASH WITHDRAW", "", "€760.00"),
    cashRow("13.07.2026", "Kiosk", "€60.00", "Food", "CASH PAYMENT cash for kiosk", "€700.00"),
  ];

  it("totals per month and overall, with the unaccounted amount as the headline", () => {
    const result = planCashBalance({
      cashCells: cash,
      monthTabs: [june, july],
      manifest: [cashEntry("a.pdf", "€25.00", "10.07.2026")],
    });
    expect(result.months).toEqual([
      { year: 2026, month: 6, withdrawnCents: 50000, paymentsCents: 4000, waitingCents: 0, balanceCents: 46000 },
      { year: 2026, month: 7, withdrawnCents: 50000, paymentsCents: 6000, waitingCents: 2500, balanceCents: 70000 },
    ]);
    expect(result.totals).toEqual({
      carriedOverCents: 0,
      withdrawnCents: 100000,
      accountedCents: 10000,
      feesCents: 0,
      waitingCents: 2500,
      unaccountedCents: 87500,
    });
  });

  it("lists a month-tab withdrawal missing from the Cash tab, and the reverse", () => {
    const extraCash = [...cash, cashRow("15.07.2026", "Bank", "€80.00", "CASH WITHDRAW", "", "€770.00")];
    const result = planCashBalance({ cashCells: extraCash, monthTabs: [june, july], manifest: [] });
    expect(result.missingOnCashTab).toEqual([{ tab: "(7) July 2026", row: 3, date: "20.07.2026", amountCents: 20000 }]);
    expect(result.missingOnMonthTabs).toEqual([{ row: 5, date: "15.07.2026", amountCents: 8000 }]);
  });

  it("pairs withdrawals by date and absolute amount, one to one", () => {
    const twice = monthTab("(6) June 2026", [bankRow("02.06.2026", "Bank", "€50.00", "CASH WITHDRAW"), bankRow("02.06.2026", "Bank", "-€50.00", "CASH WITHDRAW")]);
    const once = [cashRow("02.06.2026", "Bank", "€50.00", "CASH WITHDRAW", "", "€50.00")];
    const result = planCashBalance({ cashCells: once, monthTabs: [twice], manifest: [] });
    expect(result.missingOnCashTab).toHaveLength(1);
    expect(result.missingOnMonthTabs).toHaveLength(0);
  });

  it("lists payments with an empty receipt cell", () => {
    const result = planCashBalance({ cashCells: cash, monthTabs: [june, july], manifest: [] });
    expect(result.paymentsWithoutReceipt).toEqual([{ row: 4, date: "13.07.2026", vendor: "Kiosk", amountCents: 6000 }]);
  });

  it("counts only unfiled cash receipts that are not duplicates or parts", () => {
    const manifest: ManifestEntry[] = [
      cashEntry("a.pdf", "€9.00", "10.06.2026"),
      cashEntry("filed.pdf", "€99.00", "10.06.2026", { status: "filed", filed: { tab: "Cash", row: 2, name: "filed.pdf" } }),
      cashEntry("dup.pdf", "€9.00", "10.06.2026", { duplicateOf: "a.pdf" }),
      cashEntry("b.pdf", "€6.00", "11.06.2026", { parts: ["b2.pdf"] }),
      cashEntry("b2.pdf", "€6.00", "11.06.2026"),
      { ...cashEntry("card.pdf", "€7.00", "11.06.2026"), read: { vendor: "Shop", amount: "€7.00", date: "11.06.2026", kind: "receipt", paidBy: "card" } },
      { ...cashEntry("unread.pdf", "€7.00", "11.06.2026"), read: null },
    ];
    const result = planCashBalance({ cashCells: cash, monthTabs: [june, july], manifest });
    expect(result.totals.waitingCents).toBe(1500);
    expect(result.months[0]!.waitingCents).toBe(1500);
  });

  it("lists rows where the shown balance differs from the recomputed one", () => {
    const wrong = [...cash.slice(0, 3), cashRow("13.07.2026", "Kiosk", "€60.00", "Food", "CASH PAYMENT", "€710.00", "r.pdf")];
    const result = planCashBalance({ cashCells: wrong, monthTabs: [june, july], manifest: [] });
    expect(result.balanceMismatches).toEqual([{ row: 4, shownCents: 71000, expectedCents: 70000 }]);
  });

  it("skips a month tab with no header and reports it", () => {
    const result = planCashBalance({ cashCells: cash, monthTabs: [{ title: "(8) August 2026", cells: [[cell("nothing")]] }], manifest: [] });
    expect(result.skippedTabs).toHaveLength(1);
    expect(result.skippedTabs[0]).toContain("(8) August 2026");
  });

  it("ignores empty rows and an empty Cash tab", () => {
    const result = planCashBalance({ cashCells: [[EMPTY_CELL, EMPTY_CELL, EMPTY_CELL]], monthTabs: [], manifest: [] });
    expect(result.months).toEqual([]);
    expect(result.totals.unaccountedCents).toBe(0);
  });
});
