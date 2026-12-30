// freeReader: the function a run gives readScans for free reading. What it answers for each scan, how its sure
// readings compete with the next scan's, and that a sure reading's row is the row `file` files it on. Synthetic
// data only.

import { describe, expect, it } from "vitest";
import { type CalendarDate, parseDate } from "../src/shared/dates";
import type { ScanText } from "../src/shared/reading/ports";
import { freeReader, type FreeReaderContext } from "../src/shared/reading/free/reader";
import { toRawReading } from "../src/shared/reading/free/reading";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { type ManifestEntry, validateManifest } from "../src/tools/receipts-inbox/manifest";
import type { InboxRow, ReadReceipt } from "../src/tools/receipts-inbox/match";
import { openRows, readInboxRows } from "../src/tools/receipts-inbox/rows";
import { runFile } from "../src/tools/receipts-inbox/run";
import { FakeSheets, type RowSpec, TEST_DRIVE, TEST_SHEET, YEAR_FOLDER } from "./amazon-receipts-fakes";
import { TEST_PROGRAM } from "./helpers/program";
import { FakeInboxDrive } from "./receipts-inbox-fakes";

const JUNE = "(6) June 2026";
const TODAY: CalendarDate = { year: 2026, month: 6, day: 30 };
const rules = parseAliasTable({
  vendors: [
    { match: "KAUFMUSTER", vendor: "Kaufmuster" },
    { match: "MUSTER CAFE", vendor: "Muster Café" },
    { match: "FIKTIV STROM", vendor: "Fiktiv Strom" },
  ],
  credits: [],
  creditDefault: "PAYMENT",
});

const scan = (fileId: string): ManifestEntry =>
  validateManifest({
    entries: [
      {
        fileId,
        driveName: `Scan ${fileId}.pdf`,
        md5: `md5-${fileId}`,
        localPath: `${fileId}.pdf`,
        status: "new",
        read: null,
      },
    ],
  }).entries[0]!;
const text = (...lines: string[]): ScanText => ({ pages: [lines.join("\n")], source: "text-layer" });

const TILL = text(
  "Kaufmuster",
  "Musterweg 12, Musterstadt",
  "07.06.2026 10:02",
  "Einkauf 25,60 EUR",
  "SUMME EUR 25,60",
  "Kartenzahlung",
);

function row(rowIndex: number, over: Partial<InboxRow> = {}): InboxRow {
  return {
    tab: JUNE,
    rowIndex,
    date: parseDate("08.06.2026"),
    amountCents: 2560,
    vendor: "Kaufmuster",
    category: "Groceries",
    ...over,
  };
}

const context = (over: Partial<FreeReaderContext> = {}): FreeReaderContext => ({
  rows: [row(1)],
  closedRows: [],
  waiting: [],
  // The bank says each row was bought the day before it was booked.
  purchased: () => parseDate("07.06.2026"),
  rules,
  personalCards: ["0007"],
  currency: "EUR",
  today: TODAY,
  oldestYear: null,
  amazonVendor: "Amazon",
  ...over,
});

describe("freeReader", () => {
  it("reads a receipt from its own text, and names its row", () => {
    expect(freeReader(context())(scan("a"), TILL)).toEqual({
      sure: true,
      reading: {
        vendor: "Kaufmuster",
        amountCents: 2560,
        date: parseDate("07.06.2026"),
        card: null,
      },
      row: row(1),
    });
  });

  it("a sure reading joins the ones waiting, so a second copy of the same receipt isn't sure", () => {
    const read = freeReader(context());
    expect(read(scan("a"), TILL).sure).toBe(true);
    expect(read(scan("b"), TILL)).toEqual({ sure: false, why: "several-rows" });
  });

  it("each reader starts afresh: one run's sure readings don't reach the next's", () => {
    const given = context();
    expect(freeReader(given)(scan("a"), TILL).sure).toBe(true);
    expect(freeReader(given)(scan("b"), TILL).sure).toBe(true);
    expect(given.waiting).toEqual([]);
  });

  it("a scan read again doesn't compete with its own earlier reading", () => {
    const waiting: ReadReceipt = {
      id: "a",
      vendor: "Kaufmuster",
      amountCents: 2560,
      date: parseDate("07.06.2026"),
      kind: "receipt",
      target: null,
      personal: false,
      paidBy: "card",
    };
    const read = freeReader(context({ waiting: [waiting] }));
    expect(read(scan("a"), TILL).sure).toBe(true);
    expect(read(scan("a"), TILL).sure).toBe(true);
    expect(read(scan("b"), TILL)).toEqual({ sure: false, why: "several-rows" });
  });

  it("when the only doubt is that no bank line fits, the answer carries the reading", () => {
    expect(freeReader(context({ rows: [] }))(scan("a"), TILL)).toEqual({
      sure: false,
      why: "no-row",
      reading: {
        vendor: "Kaufmuster",
        amountCents: 2560,
        date: parseDate("07.06.2026"),
        card: null,
      },
    });
  });

  it.each<[string, ScanText, Partial<FreeReaderContext>]>([
    ["no-total", text("Kaufmuster", "07.06.2026"), {}],
    ["several-totals", text("Kaufmuster", "07.06.2026", "Summe 25,60", "Gesamtbetrag 26,00"), {}],
    ["no-date", text("Kaufmuster", "Einkauf 25,60", "Summe 25,60"), {}],
    ["no-vendor", text("Fiktiv Grill", "07.06.2026", "Einkauf 25,60", "Summe 25,60"), {}],
    ["cash", text("Kaufmuster", "07.06.2026", "Einkauf 25,60", "Summe 25,60", "Bar"), {}],
    ["personal-card", text("Kaufmuster", "07.06.2026", "Einkauf 25,60", "Summe 25,60", "Karte **** 0007"), {}],
    ["not-by-card", text("Kaufmuster", "07.06.2026", "Einkauf 25,60", "Summe 25,60", "Per Lastschrift eingezogen"), {}],
    ["vendor-not-row's", TILL, { rows: [row(1, { vendor: "Muster Café" })] }],
    ["several-rows", TILL, { rows: [row(1), row(2)] }],
  ])("%s: the answer carries the reason only, with a bank line or without one", (why, receipt, over) => {
    expect(freeReader(context(over))(scan("a"), receipt)).toEqual({ sure: false, why });
  });

  it("gives no reading for a doubt beside the missing bank line", () => {
    const read = freeReader(context({ rows: [] }));
    for (const line of [
      "Karte **** 0007",
      "Bar",
      "Gesamtbetrag 26,00",
      "Per Lastschrift eingezogen",
      "Zahlung storniert",
    ])
      expect(read(scan("a"), text(...TILL.pages[0]!.split("\n"), line))).not.toHaveProperty("reading");
  });

  it("is never sure in a program whose currency isn't the euro, whose signs it can't read", () => {
    expect(freeReader(context({ currency: "USD" }))(scan("a"), TILL)).toEqual({ sure: false, why: "other-currency" });
  });
});

describe("a sure reading's row is the row `file` files it on", () => {
  const INBOX = [YEAR_FOLDER, "TEST", "Receipts inbox"];

  /** Reads the scans in turn against the sheet's rows, files each sure reading with `file`, and gives both rows by scan. */
  async function compare(scans: Record<string, ScanText>, sheetRows: RowSpec[]) {
    const sheets = new FakeSheets({ [JUNE]: sheetRows });
    const drive = new FakeInboxDrive();
    const inboxId = drive.addPath(INBOX);
    drive.addPath([YEAR_FOLDER, "TEST", "(6) June Receipts"]);

    const rows = openRows(
      readInboxRows(JUNE, await sheets.readCells(JUNE), TEST_PROGRAM.vendorName, { forTargets: true }),
    );
    const read = freeReader(
      context({
        rows,
        // Bought the day before it was booked.
        purchased: (r) => ({ ...r.date, day: r.date.day - 1 }),
        personalCards: TEST_PROGRAM.personalCards,
        amazonVendor: TEST_PROGRAM.vendorName,
      }),
    );
    const judged: Record<string, number> = {};
    const entries = Object.entries(scans).flatMap(([id, receipt]) => {
      drive.addScan(inboxId, id, `Scan ${id}.pdf`, `md5-${id}`);
      const outcome = read(scan(id), receipt);
      if (!outcome.sure) return [];
      judged[id] = outcome.row.rowIndex;
      return [{ ...scan(id), read: toRawReading(outcome.reading, receipt.source) }];
    });
    const result = await runFile(
      { sheets, drive, mergePdfs: async () => ({ pages: 1, md5: "merged" }), log: () => {} },
      {
        dryRun: false,
        manifest: validateManifest({ entries }),
        aliases: rules,
        program: TEST_PROGRAM,
        years: [2026],
        mergedDir: "downloads/merged",
        targets: { sheet: TEST_SHEET, drive: TEST_DRIVE, production: false },
      },
    );
    expect(result.needsYou).toEqual([]);
    return { judged, filed: Object.fromEntries(result.filed.map((f) => [f.fileId, f.row.rowIndex])) };
  }

  it("for several scans of one run: its vendor's row among two of one amount, an invoice's paid by card, and a copy left out", async () => {
    const cafe = text(
      "Muster Café",
      "Musterweg 22, Musterstadt",
      "11.06.2026 09:15",
      "Kaffee 4,00",
      "Summe 4,00",
      "girocard",
    );
    const invoice = text(
      "Fiktiv Strom GmbH",
      "Fiktivring 3, Musterstadt",
      "Rechnungsnummer 17",
      "Rechnungsdatum 14.06.2026",
      "Strom 45,- €",
      "Gesamtbetrag 45,- €",
      "Bezahlt mit Mastercard",
    );
    const { judged, filed } = await compare({ till: TILL, cafe, copy: TILL, invoice }, [
      { date: "08.06.2026", vendor: "Kaufmuster", amount: "€25.60", category: "Groceries" },
      { date: "12.06.2026", vendor: "Kaufmuster", amount: "€4.00", category: "Groceries" },
      { date: "12.06.2026", vendor: "Muster Café", amount: "€4.00", category: "Events" },
      { date: "15.06.2026", vendor: "Fiktiv Strom", amount: "€45.00", category: "Utilities" },
    ]);
    expect(Object.keys(judged)).toEqual(["till", "cafe", "invoice"]);
    expect(filed).toEqual(judged);
  });
});

describe("the reader says nothing of what the receipt holds", () => {
  it("an unsure answer without a reading holds no text, amount or date from the scan", () => {
    const outcome = freeReader(context())(
      scan("a"),
      text("Kaufmuster", "07.06.2026", "Summe 25,60", "Gesamtbetrag 26,00", "IBAN DE00 1234 5678 9012 3456 78"),
    );
    expect(JSON.stringify(outcome)).toBe('{"sure":false,"why":"several-totals"}');
  });
});
