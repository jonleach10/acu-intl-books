import { describe, expect, it } from "vitest";
import type { AmazonTransaction } from "../src/tools/amazon-receipts/amazon/transactions";
import { buildReceiptsReport, reportFileName } from "../src/tools/amazon-receipts/receipts-report";
import type { FilledEntry, NeedsYou, RunResult } from "../src/tools/amazon-receipts/run";
import type { OrderDocument } from "../src/tools/amazon-receipts/match";
import type { AmazonSheetRow } from "../src/tools/amazon-receipts/sheet-rows";
import type { CombinationGroup } from "../src/tools/amazon-receipts/sum-proposals";

// Synthetic data only.
const O1 = "302-0000000-0000001";
const D01 = "D01-0000000-0000009";
const CONTEXT = { date: "2026-10-25", sheetLabel: "test copy abc", driveLabel: "test folder TEST" };

function row(o: Partial<AmazonSheetRow> = {}): AmazonSheetRow {
  return {
    tab: "(7) July 2026",
    rowIndex: 13,
    tabYear: 2026,
    tabMonth: 7,
    date: { year: 2026, month: 7, day: 14 },
    amountCents: 8316,
    category: "",
    hasReceipt: false,
    orderId: null,
    dateText: "14.07.2026",
    amountText: "€83.16",
    receiptFileId: null,
    ...o,
  };
}

function filledEntry(o: Partial<FilledEntry> = {}): FilledEntry {
  return {
    row: row(),
    file: { id: "file1", name: "Amazon_€83.16_14.07.2026.pdf" },
    fileStatus: "uploaded",
    docKey: `${O1}/inv1`,
    orderId: O1,
    case: "unique",
    receipt: "chip",
    categorySet: true,
    note: null,
    noteNotWritten: null,
    ...o,
  };
}

function result(o: Partial<RunResult> = {}): RunResult {
  return {
    dryRun: false,
    scope: { tab: "(7) July 2026", since: null },
    window: { start: { year: 2026, month: 7, day: 7 }, transactions: 42, matchWindowDays: 3 },
    filled: [],
    needsYou: [],
    flags: { sharedInvoices: [] },
    proposedCombinations: [],
    problems: [],
    counts: { filled: 0, reusedFiles: 0, newFiles: 0, alreadyFilled: 5, needsYou: {}, problems: 0 },
    fatal: null,
    sessionLapsed: null,
    ...o,
  };
}

function charge(orderIds: string[], day: number, cents: number): AmazonTransaction {
  return { date: { year: 2026, month: 7, day }, amountCents: -cents, kind: "charge", orderIds, descriptor: "AMZN Mktp DE", paymentMethod: "x" };
}

/** The level-2 headings in order. */
function sections(markdown: string): string[] {
  return [...markdown.matchAll(/^## (.+)$/gm)].map((m) => m[1]!);
}

describe("buildReceiptsReport", () => {
  it("has its sections in order, and says None. for empty ones", () => {
    const text = buildReceiptsReport(result(), CONTEXT).toString();
    expect(text).toContain("# ACU Int'l Books: Amazon receipts\n");
    expect(sections(text)).toEqual(["Summary", "Filled", "Needs you", "Proposed combinations", "Flags", "Problems"]);
    expect(text).toContain("Every row below was written and re-checked");
    expect(text.match(/^None\.$/gm)).toHaveLength(5);
  });

  it("ends the Summary with a logged run's log rows, keeping every row before them", () => {
    const plain = buildReceiptsReport(result(), CONTEXT).toString();
    const logged = buildReceiptsReport(result(), CONTEXT, [
      ["Log rows", 6],
      ["Refused (filled cell)", 0],
    ]).toString();
    expect(logged).toContain("| Problems | 0 |\n| Log rows | 6 |\n| Refused (filled cell) | 0 |\n");
    expect(plain).not.toContain("Log rows");
  });

  it("marks a dry run in the title, the opening line and the Would fill heading", () => {
    const text = buildReceiptsReport(result({ dryRun: true, filled: [filledEntry({ fileStatus: "would-upload" })] }), CONTEXT).toString();
    expect(text).toContain("# ACU Int'l Books: Amazon receipts — DRY RUN");
    expect(text).toContain("Dry run: nothing uploaded or written");
    expect(sections(text)).toEqual(["Summary", "Would fill", "Needs you", "Proposed combinations", "Flags", "Problems"]);
  });

  it("opens with the date, labels, scope and window", () => {
    const text = buildReceiptsReport(result(), CONTEXT).toString();
    expect(text).toContain("2026-10-25");
    expect(text).toContain("Sheet: test copy abc");
    expect(text).toContain("Drive: test folder TEST");
    expect(text).toContain("Tab: (7) July 2026");
    expect(text).toContain("07.07.2026");
    expect(text).toContain("42 transactions");
    expect(text).toContain("3 days");
  });

  it("shows the filled columns, and lists hyperlink fallbacks and notes not written under Flags", () => {
    const filled = [
      filledEntry({ note: "No seller invoice – Amazon order summary attached", case: "no-seller-invoice" }),
      filledEntry({ row: row({ rowIndex: 20 }), receipt: "hyperlink", noteNotWritten: { note: "Refund – original invoice attached", found: "kept" }, case: "refund-fallback", fileStatus: "reused" }),
    ];
    const text = buildReceiptsReport(result({ filled }), CONTEXT).toString();
    expect(text).toContain("| Tab | Row | Date | Amount | File | New or reused | Order | Case | Receipt | Category set | Note |");
    expect(text).toContain("| (7) July 2026 | 14 | 14.07.2026 | €83.16 | Amazon_€83.16_14.07.2026.pdf | new |");
    expect(text).toContain("House Items");
    expect(text).toMatch(/### Hyperlink fallbacks[\s\S]*\(7\) July 2026 row 21/);
    expect(text).toMatch(/### Notes not written[\s\S]*Details already holds "kept"/);
    expect(text).toMatch(/### No seller invoice/);
    expect(text).toMatch(/### Refund fallback/);
  });

  it("lists each filled charge's items with gross and discount share in an Items section after Filled", () => {
    const filled = [
      filledEntry({
        note: "Items: Kabel x2 22.22, Lampe 33.33 (-3.33)",
        items: [
          { name: "Kabel", quantity: 2, grossCents: 2222, discountShareCents: 133 },
          { name: "Lampe | Schreibtisch", quantity: 1, grossCents: 3333, discountShareCents: 200 },
        ],
      }),
      filledEntry({ row: row({ rowIndex: 20, amountCents: 500 }) }), // no items known: not listed
    ];
    const text = buildReceiptsReport(result({ filled }), CONTEXT).toString();
    expect(sections(text)).toEqual(["Summary", "Filled", "Items", "Needs you", "Proposed combinations", "Flags", "Problems"]);
    expect(text).toContain("| Tab | Row | Charge | Item | Quantity | Gross | Discount share |");
    expect(text).toContain("| (7) July 2026 | 14 | €83.16 | Kabel | 2 | €22.22 | -€1.33 |");
    expect(text).toContain("| (7) July 2026 | 14 | €83.16 | Lampe \\| Schreibtisch | 1 | €33.33 | -€2.00 |");
    expect(text).not.toContain("| (7) July 2026 | 21 | €5.00 |"); // its row in the Items table would read like this
    expect(text).toContain("Items: Kabel x2 22.22, Lampe 33.33 (-3.33)");
  });

  it("leaves the discount share blank for an item with none, and has no Items section without items", () => {
    const withItems = buildReceiptsReport(result({ filled: [filledEntry({ items: [{ name: "Lampe", quantity: 1, grossCents: 3333, discountShareCents: 0 }] })] }), CONTEXT).toString();
    expect(withItems).toContain("| (7) July 2026 | 14 | €83.16 | Lampe | 1 | €33.33 |  |");
    expect(sections(buildReceiptsReport(result({ filled: [filledEntry()] }), CONTEXT).toString())).not.toContain("Items");
  });

  it("shows the combined case, and lists combined PDFs under Flags", () => {
    const filled = [filledEntry({ case: "combined", file: { id: "f", name: "Amazon_€83.16_14.07.2026 (combined 2).pdf" } })];
    const text = buildReceiptsReport(result({ filled }), CONTEXT).toString();
    expect(text).toMatch(/\| combined \|/);
    expect(text).toMatch(/### Combined PDFs[\s\S]*\(7\) July 2026 row 14/);
    expect(text).toContain("(combined 2).pdf");
  });

  it("lists the candidate charges of an ambiguous row with order links, and uses the summary URL for D01 orders", () => {
    const needsYou: NeedsYou[] = [
      { kind: "ambiguous", row: row(), candidates: [charge([O1], 13, 8316), charge([D01], 12, 8316)] },
      { kind: "no-document", row: row({ rowIndex: 14 }), orderIds: [D01] },
    ];
    const text = buildReceiptsReport(result({ needsYou }), CONTEXT).toString();
    expect(text).toContain(`[${O1}](https://www.amazon.de/your-orders/order-details?orderID=${O1})`);
    expect(text).toContain(`[${D01}](https://www.amazon.de/gp/css/summary/print.html?orderID=${D01})`);
    expect(text).toContain("13.07.2026 €83.16");
  });

  it("shows one table per kind, a shared invoice gap, and files left in Drive", () => {
    const needsYou: NeedsYou[] = [
      { kind: "bad-date", row: row({ date: null, dateText: "1.7" }) },
      { kind: "error", row: row(), message: "Order x: boom" },
      { kind: "sheet-skip", row: row(), reason: "receipt-filled", found: "by hand", leftInDrive: { id: "f", name: "left.pdf" } },
      { kind: "ambiguous-invoice", row: row(), orderIds: [O1], candidates: [{ id: "a", orderId: O1, kind: "invoice", totalCents: 500 }] },
    ];
    const flags = { sharedInvoices: [{ orderId: O1, file: { id: "f", name: "shared.pdf" }, totalCents: 11_807, chargedCents: 10_450, gapCents: 1357, charges: 2 }] };
    const text = buildReceiptsReport(result({ needsYou, flags, problems: ["(7) July 2026 F14: expected chip"] }), CONTEXT).toString();
    expect(text).toContain("### Bad date");
    expect(text).toContain("Fix the date");
    expect(text).toContain("Order x: boom");
    expect(text).toContain("receipt-filled");
    expect(text).toContain("by hand");
    expect(text).toContain("invoice a €5.00");
    expect(text).toContain("**€13.57**");
    expect(text).toMatch(/### Left in Drive[\s\S]*left\.pdf/);
    expect(text).toMatch(/## Problems\n\n- \(7\) July 2026 F14: expected chip/);
  });
});

describe("buildReceiptsReport: proposed combinations", () => {
  const doc = (id: string, totalCents: number | null): OrderDocument => ({ id, orderId: O1, kind: "invoice", totalCents });
  const member = (rowIndex: number, cents: number, open = true) => ({ row: row({ rowIndex, amountCents: cents }), transaction: charge([O1], 13, cents), open });
  const group = (o: Partial<CombinationGroup<AmazonSheetRow>>): CombinationGroup<AmazonSheetRow> => ({
    orderIds: [O1],
    charges: [member(13, 3615)],
    unreadable: [],
    outcome: { kind: "none", chargedCents: 3615, invoicedCents: 3916 },
    ...o,
  });

  it("comes after Needs you, and says None. when nothing is proposed", () => {
    const text = buildReceiptsReport(result(), CONTEXT).toString();
    expect(sections(text)).toEqual(["Summary", "Filled", "Needs you", "Proposed combinations", "Flags", "Problems"]);
    expect(text).toMatch(/## Proposed combinations\n\nNone\.\n/);
  });

  it("lists each charge's invoices per option, the invoices on no charge and the unreadable ones, and says nothing was attached", () => {
    const a = doc("a", 1000);
    const b = doc("b", 2615);
    const c = doc("c", 300);
    const option = (sets: OrderDocument[][], leftover: OrderDocument[]) => ({
      charges: sets.map((invoices, n) => ({ ...member(13 + n, [3615, 1300][n]!), invoices })),
      leftover,
    });
    const g = group({
      charges: [member(13, 3615), member(14, 1300)],
      unreadable: [doc("x", null)],
      outcome: { kind: "proposal", options: [option([[a, b], [c, doc("d", 1000)]], []), option([[b, c, doc("e", 700)], [a, doc("f", 300)]], [])] },
    });
    const text = buildReceiptsReport(result({ proposedCombinations: [g] }), CONTEXT).toString();
    expect(text).toContain("Nothing was attached");
    expect(text).toContain(`### Order [${O1}](https://www.amazon.de/your-orders/order-details?orderID=${O1})`);
    expect(text).toContain("| Option | Tab | Row | Date | Charge | Invoices |");
    expect(text).toContain("| 1 | (7) July 2026 | 14 | 14.07.2026 | €36.15 | invoice a €10.00 + invoice b €26.15 |");
    expect(text).toContain("| 1 | (7) July 2026 | 15 | 14.07.2026 | €13.00 | invoice c €3.00 + invoice d €10.00 |");
    expect(text).toContain("| 2 | (7) July 2026 | 14 | 14.07.2026 | €36.15 | invoice b €26.15 + invoice c €3.00 + invoice e €7.00 |");
    expect(text).toContain("- Not used, total unreadable: invoice x");
    expect(text).not.toContain("Not on any charge");
  });

  it("lists the invoices left over under their option, and marks a filled row", () => {
    const a = doc("a", 3615);
    const g = group({
      charges: [member(12, 1000, false), member(13, 3615)],
      outcome: { kind: "proposal", options: [{ charges: [{ ...member(12, 1000, false), invoices: [doc("f", 1000)] }, { ...member(13, 3615), invoices: [a] }], leftover: [doc("c", 300)] }] },
    });
    const text = buildReceiptsReport(result({ proposedCombinations: [g] }), CONTEXT).toString();
    expect(text).toContain("| 1 | (7) July 2026 | 13 (filled) | 14.07.2026 | €10.00 | invoice f €10.00 |");
    expect(text).toContain("- Option 1, not on any charge: invoice c €3.00");
  });

  it("shows one invoice proposed for several charges", () => {
    const s = doc("s", 3500);
    const g = group({
      charges: [member(13, 2000), member(14, 1500)],
      outcome: { kind: "proposal", options: [{ charges: [{ ...member(13, 2000), invoices: [s] }, { ...member(14, 1500), invoices: [s] }], leftover: [] }] },
    });
    const text = buildReceiptsReport(result({ proposedCombinations: [g] }), CONTEXT).toString();
    expect(text).toContain("| 1 | (7) July 2026 | 14 | 14.07.2026 | €20.00 | invoice s €35.00 (shared) |");
    expect(text).toContain("| 1 | (7) July 2026 | 15 | 14.07.2026 | €15.00 | invoice s €35.00 (shared) |");
  });

  it("says why nothing is proposed: no fit with the difference, too many options, too many invoices", () => {
    const groups = [
      group({ outcome: { kind: "none", chargedCents: 3500, invoicedCents: 4800 }, unreadable: [doc("x", null)] }),
      group({ outcome: { kind: "too-many-options" } }),
      group({ outcome: { kind: "too-many-invoices", invoices: 11 } }),
    ];
    const text = buildReceiptsReport(result({ proposedCombinations: groups }), CONTEXT).toString();
    expect(text).toContain("No combination adds up to the cent. The charges come to €35.00 and the readable invoices not already on another row to €48.00, a difference of €13.00.");
    expect(text).toContain("More than 5 combinations add up to the charges, so none is proposed.");
    expect(text).toContain("The orders have 11 invoices, more than the 10 the rule works with, so none is proposed.");
    expect(text).toContain("| (7) July 2026 | 14 | 14.07.2026 | €36.15 |");
    expect(text).toContain("- Not used, total unreadable: invoice x");
  });
});

describe("reportFileName", () => {
  const none = () => false;

  it("adds the date, -dry-run and -test-copy", () => {
    expect(reportFileName("2026-10-25", { dryRun: false, testCopy: false }, none)).toBe("amazon-receipts-2026-10-25.md");
    expect(reportFileName("2026-10-25", { dryRun: true, testCopy: true }, none)).toBe("amazon-receipts-2026-10-25-dry-run-test-copy.md");
  });

  it("adds -2, -3 when the file exists, and never overwrites", () => {
    const taken = new Set(["amazon-receipts-2026-10-25.md", "amazon-receipts-2026-10-25-2.md"]);
    expect(reportFileName("2026-10-25", { dryRun: false, testCopy: false }, (n) => taken.has(n))).toBe("amazon-receipts-2026-10-25-3.md");
  });
});
