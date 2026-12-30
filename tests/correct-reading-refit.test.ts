import { describe, expect, it } from "vitest";
import { type CalendarDate, parseDate } from "../src/shared/dates";
import { parseMoneyFormat } from "../src/shared/program-format";
import { readingFromForm, type ReadingForm, type ShowFormat } from "../src/shared/reading/correct/form";
import { noLongerFitsWords, refit, type NoLongerFits, type RefitInput } from "../src/shared/reading/correct/refit";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import type { InboxRow } from "../src/tools/receipts-inbox/match";
import { validateManifest, type Reading } from "../src/tools/receipts-inbox/manifest";
import { openRows, readInboxRows } from "../src/tools/receipts-inbox/rows";
import { runFile } from "../src/tools/receipts-inbox/run";
import { FakeSheets, TEST_DRIVE, TEST_SHEET, YEAR_FOLDER, type RowSpec } from "./amazon-receipts-fakes";
import { TEST_PROGRAM } from "./helpers/program";
import { FakeInboxDrive } from "./receipts-inbox-fakes";

// Synthetic data only.
const OCTOBER = "(10) October 2026";
const rules = parseAliasTable({
  vendors: [
    { match: "KAUFMUSTER", vendor: "Kaufmuster" },
    { match: "MUSTER CAFE", vendor: "Muster Café" },
    { match: "EXAMPLE OFFICE", vendor: "Example Office Supplies" },
  ],
  credits: [],
  creditDefault: "PAYMENT",
});
const INPUT: RefitInput = { rules, personalCards: ["0007"] };
const date = (text: string): CalendarDate => parseDate(text);

const READING: Reading = {
  vendor: "Muster Café",
  amountCents: 1930,
  date: date("18.10.2026"),
  kind: "receipt",
  paidBy: "card",
  note: "Typed by the admin",
  card: "1234",
};
const ROW: InboxRow = {
  tab: OCTOBER,
  rowIndex: 41,
  date: date("20.10.2026"),
  amountCents: 1930,
  vendor: "Muster Café",
  category: "Food",
};

const reasonOf = (reading: Partial<Reading>, row: Partial<InboxRow> = {}): NoLongerFits["reason"] | "fits" => {
  const outcome = refit({ ...READING, ...reading }, { ...ROW, ...row }, INPUT);
  return outcome.fits ? "fits" : outcome.why.reason;
};

describe("refit: still fits", () => {
  it("the same amount inside the window", () => {
    expect(refit(READING, ROW, INPUT)).toEqual({ fits: true });
  });

  it("a receipt whose vendor changed still fits on its unique amount", () => {
    expect(reasonOf({ vendor: "Kaufmuster" })).toBe("fits");
  });

  it("an invoice whose vendor agrees, inside the invoice window", () => {
    expect(reasonOf({ kind: "invoice", paidBy: "transfer", card: null, date: date("01.10.2026") })).toBe("fits");
  });

  it("a receipt paid by transfer, or with a card not on the personal list", () => {
    expect(reasonOf({ paidBy: "transfer", card: null })).toBe("fits");
    expect(reasonOf({ card: "0008" })).toBe("fits");
  });
});

describe("refit: no longer fits, and why", () => {
  it("a new total", () => {
    expect(refit({ ...READING, amountCents: 1770 }, ROW, INPUT)).toEqual({
      fits: false,
      why: { reason: "total", totalCents: 1770, rowCents: 1930 },
    });
  });

  it("a total the rule would ask about as a tip is reported as the total", () => {
    // The bank line is up to 25% more than the receipt, same vendor: the rule's "tip?".
    expect(refit({ ...READING, amountCents: 1600 }, ROW, INPUT)).toEqual({
      fits: false,
      why: { reason: "total", totalCents: 1600, rowCents: 1930 },
    });
  });

  it("a date outside the window", () => {
    expect(refit({ ...READING, date: date("02.10.2026") }, ROW, INPUT)).toEqual({
      fits: false,
      why: { reason: "date", date: date("02.10.2026"), rowDate: date("20.10.2026") },
    });
    expect(reasonOf({ date: date("21.10.2026") })).toBe("date");
  });

  it("an invoice whose vendor disagrees with the bank line", () => {
    expect(refit({ ...READING, kind: "invoice", vendor: "Example Office Supplies" }, ROW, INPUT)).toEqual({
      fits: false,
      why: { reason: "vendor", vendor: "Example Office Supplies", rowVendor: "Muster Café" },
    });
  });

  it("a receipt paid by transfer whose vendor disagrees with the bank line (#61a's transfer rule)", () => {
    expect(
      refit({ ...READING, paidBy: "transfer", card: null, vendor: "Example Office Supplies" }, ROW, INPUT),
    ).toEqual({
      fits: false,
      why: { reason: "vendor", vendor: "Example Office Supplies", rowVendor: "Muster Café" },
    });
  });

  it("paid in cash", () => {
    expect(refit({ ...READING, paidBy: "cash", card: null }, ROW, INPUT)).toEqual({
      fits: false,
      why: { reason: "cash" },
    });
  });

  it("paid with a personal card", () => {
    expect(refit({ ...READING, card: "0007" }, ROW, INPUT)).toEqual({ fits: false, why: { reason: "personal-card" } });
  });

  it("a bank line only a person may name", () => {
    expect(reasonOf({}, { targetOnly: "amazon" })).toBe("named-only");
    expect(reasonOf({}, { targetOnly: "money-in" })).toBe("named-only");
  });

  it("the first reason that holds wins, in the order of NoLongerFits", () => {
    expect(reasonOf({ card: "0007", amountCents: 999 })).toBe("personal-card");
    expect(reasonOf({ paidBy: "cash", card: null, amountCents: 999 }, { targetOnly: "amazon" })).toBe("cash");
    expect(reasonOf({ amountCents: 999 }, { targetOnly: "amazon" })).toBe("named-only");
    expect(reasonOf({ amountCents: 999, date: date("01.09.2026") })).toBe("total");
    expect(reasonOf({ kind: "invoice", vendor: "Kaufmuster", date: date("01.07.2026") })).toBe("date");
  });

  it("every reading the rule doesn't file on the row gets a reason", () => {
    const readings: Partial<Reading>[] = [];
    for (const amountCents of [1930, 1600, 1000, 3000])
      for (const day of ["01.08.2026", "15.10.2026", "18.10.2026", "20.10.2026", "25.10.2026"])
        for (const kind of ["receipt", "invoice"] as const)
          for (const vendor of ["Muster Café", "Kaufmuster"])
            for (const paidBy of ["card", "transfer"] as const)
              readings.push({ amountCents, date: date(day), kind, vendor, paidBy });
    for (const r of readings)
      for (const row of [{}, { targetOnly: "amazon" as const }]) {
        const outcome = refit({ ...READING, ...r }, { ...ROW, ...row }, INPUT);
        if (!outcome.fits) expect(["named-only", "total", "date", "vendor"]).toContain(outcome.why.reason);
      }
  });
});

describe("noLongerFitsWords", () => {
  const GERMAN_ISO: ShowFormat = { moneyFormat: parseMoneyFormat("1.234,56 €")!, dateFormat: "YYYY-MM-DD" };
  const EURO: ShowFormat = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" };

  it.each<[NoLongerFits, string]>([
    [{ reason: "total", totalCents: 1770, rowCents: 1930 }, "The total is now €17.70; the bank line is €19.30."],
    [
      { reason: "date", date: date("04.10.2026"), rowDate: date("24.10.2026") },
      "The date is now 04.10.2026, too far from the bank line's 24.10.2026.",
    ],
    [
      { reason: "vendor", vendor: "Example Office Supplies", rowVendor: "Muster Café" },
      "The vendor is now Example Office Supplies; the bank line's is Muster Café.",
    ],
    [{ reason: "cash" }, "It's now paid in cash, so it can't be on a bank line."],
    [{ reason: "personal-card" }, "It's now paid with a personal card."],
    [{ reason: "named-only" }, "Only a person can put a receipt on this bank line."],
  ])("%j", (why, words) => {
    expect(noLongerFitsWords(why, EURO)).toBe(words);
  });

  it("names amounts and dates in the program's format", () => {
    expect(noLongerFitsWords({ reason: "total", totalCents: 222222, rowCents: 1930 }, GERMAN_ISO)).toBe(
      "The total is now 2.222,22 €; the bank line is 19,30 €.",
    );
    expect(
      noLongerFitsWords({ reason: "date", date: date("04.10.2026"), rowDate: date("24.10.2026") }, GERMAN_ISO),
    ).toBe("The date is now 2026-10-04, too far from the bank line's 2026-10-24.");
  });

  it("never names a row number", () => {
    const row = { ...ROW, rowIndex: 41 };
    for (const r of [
      { amountCents: 1770 },
      { date: date("02.10.2026") },
      { kind: "invoice" as const, vendor: "Kaufmuster" },
    ]) {
      const outcome = refit({ ...READING, ...r }, row, INPUT);
      if (outcome.fits) throw new Error("expected no fit");
      const words = noLongerFitsWords(outcome.why, EURO);
      expect(words).not.toMatch(/\b4[12]\b/);
      expect(words).not.toMatch(/row/i);
    }
  });
});

describe("refit agrees with file: a reading runFile files on a row fits that row", () => {
  // Type the form, store its reading, run `file` on the fakes, and ask refit about the row it filed on.
  const TODAY: CalendarDate = { year: 2026, month: 11, day: 19 };
  const JUNE = "(6) June 2026";
  const INBOX = [YEAR_FOLDER, "TEST", "Receipts inbox"];
  const EURO: ShowFormat = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" };

  async function fileAndRefit(form: ReadingForm, sheetRows: RowSpec[]): Promise<void> {
    const typed = readingFromForm(form, EURO, TODAY);
    if (!typed.ok) throw new Error(`refused: ${JSON.stringify(typed.errors)}`);

    const sheets = new FakeSheets({ [JUNE]: sheetRows });
    const drive = new FakeInboxDrive();
    const inboxId = drive.addPath(INBOX);
    drive.addPath([YEAR_FOLDER, "TEST", "(6) June Receipts"]);
    drive.addScan(inboxId, "file1", "Scan file1.pdf", "md5-file1");
    const rows = openRows(
      readInboxRows(JUNE, await sheets.readCells(JUNE), TEST_PROGRAM.vendorName, { forTargets: true }),
    );

    const manifest = validateManifest({
      entries: [
        {
          fileId: "file1",
          driveName: "Scan file1.pdf",
          md5: "md5-file1",
          localPath: "downloads/receipts-inbox/file1.pdf",
          status: "new",
          read: typed.raw,
        },
      ],
    });
    const result = await runFile(
      { sheets, drive, mergePdfs: async () => ({ pages: 1, md5: "merged" }), log: () => {} },
      {
        dryRun: false,
        manifest,
        aliases: rules,
        program: TEST_PROGRAM,
        years: [2026],
        mergedDir: "downloads/merged",
        targets: { sheet: TEST_SHEET, drive: TEST_DRIVE, production: false },
      },
    );
    expect(result.filed).toHaveLength(1);
    const filed = result.filed[0]!.row;
    const row = rows.find((r) => r.tab === filed.tab && r.rowIndex === filed.rowIndex);
    expect(row).toBeDefined();
    expect(refit(typed.reading, row!, { rules, personalCards: TEST_PROGRAM.personalCards })).toEqual({ fits: true });
  }

  const form = (over: Partial<ReadingForm>): ReadingForm => ({
    vendor: "Kaufmuster",
    total: "€25.60",
    date: "07.06.2026",
    paidBy: "card",
    card: "",
    kind: "receipt",
    ...over,
  });

  it("one row of the amount", async () => {
    await fileAndRefit(form({}), [
      { date: "08.06.2026", vendor: "Kaufmuster", amount: "€25.60", category: "Groceries" },
    ]);
  });

  it("one row of the amount, another vendor's", async () => {
    await fileAndRefit(form({}), [{ date: "12.06.2026", vendor: "Muster Café", amount: "€25.60", category: "Food" }]);
  });

  it("two rows of the amount, one the vendor's", async () => {
    await fileAndRefit(form({}), [
      { date: "08.06.2026", vendor: "Muster Café", amount: "€25.60", category: "Food" },
      { date: "09.06.2026", vendor: "Kaufmuster", amount: "€25.60", category: "Groceries" },
    ]);
  });

  it("an invoice paid by transfer 30 days before its row", async () => {
    await fileAndRefit(
      form({
        vendor: "Example Office Supplies",
        total: "€45.00",
        date: "09.05.2026",
        paidBy: "transfer",
        kind: "invoice",
      }),
      [{ date: "08.06.2026", vendor: "Example Office Supplies", amount: "€45.00", category: "Office" }],
    );
  });
});
