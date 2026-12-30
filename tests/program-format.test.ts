import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/shared/config";
import { addDays, formatDate, fromDayNumber, toDayNumber } from "../src/shared/dates";
import { formatMoney } from "../src/shared/money";
import { programFromConfig } from "../src/shared/program";
import {
  DATE_FORMATS,
  formatDateFor,
  formatDateIn,
  formatMoneyFor,
  formatMoneyIn,
  parseMoneyFormat,
  tryParseDateIn,
  tryParseMoneyIn,
} from "../src/shared/program-format";
import { AMAZON_ORIGIN } from "../src/tools/amazon-receipts/amazon/pages";
import { HOUSE_ITEMS } from "../src/tools/amazon-receipts/sheet-writes";
import { FORMATS } from "../src/tools/import-bank-statement/bank-format";
import { TO_PROCESS_LABEL } from "../src/tools/receipts-inbox/label-email";
import { windowOf } from "../src/tools/receipts-inbox/match";
import { NO_RECEIPT } from "../src/shared/no-receipt";
import { PERSONAL_FOLDER } from "../src/tools/receipts-inbox/run";

/** A config.json of today's shape, synthetic, as tests/config.test.ts builds it. */
const TODAYS_CONFIG = {
  spreadsheetId: "abc123",
  testSpreadsheetId: "copy456",
  sharedDriveName: "Demo drive",
  testDriveFolder: "TEST",
  yearFolderTemplate: "{year} Demo Finances",
  monthFolderTemplate: "({n}) {month} {year} Receipts",
  vendorName: "Amazon",
  matchWindowDays: 3,
  legalName: "Example Program GmbH",
  reportsDir: "/reports",
  receiptsInboxFolder: "Receipts inbox",
  personalCards: ["0007"],
};

describe("the current program, from config.json", () => {
  const program = programFromConfig(parseConfig(TODAYS_CONFIG));

  it("shows money exactly as formatMoney does, across a spread of amounts", () => {
    const cents = [
      0, 1, 5, 9, 10, 99, 100, 101, 999, 1000, 1235, 9999, 10000, 99999, 100000, 123456, 999999, 1000000, 123_456_789,
      100_000_000_000,
    ];
    for (const c of [...cents, ...cents.map((c) => -c)])
      expect(formatMoneyFor(program, c), String(c)).toBe(formatMoney(c));
    expect(() => formatMoneyFor(program, 1.5)).toThrow(/integer/);
  });

  it("shows dates exactly as formatDate does, across a spread of dates", () => {
    const start = toDayNumber({ year: 1999, month: 12, day: 25 });
    for (let d = start; d < start + 12_000; d += 37) {
      const date = fromDayNumber(d);
      expect(formatDateFor(program, date)).toBe(formatDate(date));
    }
    expect(formatDateFor(program, { year: 2026, month: 2, day: 28 })).toBe("28.02.2026");
  });

  it("keeps every config.json value as parseConfig read it", () => {
    expect(program).toMatchObject(parseConfig(TODAYS_CONFIG));
  });

  it("holds the values today's code has built in, and none it doesn't", () => {
    expect(program.currency).toBe("EUR");
    expect(program.dateFormat).toBe("DD.MM.YYYY");
    expect(program.bankFormat).toBe(FORMATS[0]!.id);
    expect(program.duplicatesFolder).toBe("Duplicates");
    expect(program.personalCardsFolder).toBe(PERSONAL_FOLDER);
    expect(program.emailLabel).toBe(TO_PROCESS_LABEL);
    // Nor the form's limit: only Settings say it.
    expect(program.formLimitCents).toBeNull();
    expect(program.amazonStore).toBe(new URL(AMAZON_ORIGIN).host);
    expect(program.amazonCategory).toBe(HOUSE_ITEMS);
    expect(NO_RECEIPT[program.cashWithdrawalCategory]).toBe("cash withdrawal");
    expect([program.waitForReceiptDays, program.waitForBankDays, program.waitForClaudeDays]).toEqual([7, 5, 3]);
    // No code has the legal name: config.json's, or none.
    expect(program.legalName).toBe("Example Program GmbH");
    expect(programFromConfig(parseConfig({ ...TODAYS_CONFIG, legalName: undefined })).legalName).toBe("");
    // Settings config.json doesn't hold and no code has: blank until the program's Settings give them.
    expect(program.programName).toBeNull();
    expect(program.signer).toBeNull();
    expect(program.attendeeTerms).toBeNull();
    expect(program.blankForm).toBeNull();
    expect(program.supportName).toBeNull();
    expect(program.supportEmail).toBeNull();
    expect(program.bankStatementsFolder).toBeNull();
  });

  it("has the receipt windows windowOf uses", () => {
    const date = { year: 2026, month: 7, day: 10 };
    expect(windowOf({ kind: "receipt", date })).toEqual({
      from: date,
      to: addDays(date, program.receiptWindowAfterDays),
    });
    expect(windowOf({ kind: "invoice", date })).toEqual({
      from: addDays(date, -program.invoiceWindowBeforeDays),
      to: addDays(date, program.invoiceWindowAfterDays),
    });
  });
});

describe("formatDateIn", () => {
  it("writes a date in each of the four Date formats", () => {
    const date = { year: 2026, month: 7, day: 5 };
    expect(formatDateIn("DD.MM.YYYY", date)).toBe("05.07.2026");
    expect(formatDateIn("DD/MM/YYYY", date)).toBe("05/07/2026");
    expect(formatDateIn("MM/DD/YYYY", date)).toBe("07/05/2026");
    expect(formatDateIn("YYYY-MM-DD", date)).toBe("2026-07-05");
  });

  it("knows exactly those four", () => {
    expect(DATE_FORMATS).toEqual(["DD.MM.YYYY", "DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"]);
  });
});

describe("tryParseDateIn", () => {
  it("reads back what formatDateIn writes, in each format", () => {
    const dates = [
      { year: 2026, month: 1, day: 1 },
      { year: 2026, month: 4, day: 30 },
      { year: 2028, month: 2, day: 29 },
      { year: 2026, month: 12, day: 31 },
    ];
    for (const f of DATE_FORMATS)
      for (const d of dates) expect(tryParseDateIn(f, formatDateIn(f, d)), `${f} ${formatDateIn(f, d)}`).toEqual(d);
  });

  it("is strict: two-digit day and month, four-digit year, the format's own separators", () => {
    for (const bad of ["1.2.2026", "01.02.26", "2026-2-1", "01-02-2026", "01/02/2026", "2026-02-01", "", "01.02.2026x"])
      expect(tryParseDateIn("DD.MM.YYYY", bad), bad).toBeNull();
    expect(tryParseDateIn("YYYY-MM-DD", "01.02.2026")).toBeNull();
    expect(tryParseDateIn("DD/MM/YYYY", "01.02.2026")).toBeNull();
  });

  it("refuses a year with a leading zero, which formatDateIn never writes and DD.MM.YYYY storage can't hold", () => {
    for (const f of DATE_FORMATS)
      expect(
        tryParseDateIn(f, formatDateIn(f, { year: 2026, month: 10, day: 18 }).replace("2026", "0226")),
        f,
      ).toBeNull();
    expect(tryParseDateIn("DD.MM.YYYY", "18.10.1000")).toEqual({ year: 1000, month: 10, day: 18 });
  });

  it("refuses a date the calendar doesn't have", () => {
    expect(tryParseDateIn("DD.MM.YYYY", "31.02.2026")).toBeNull();
    expect(tryParseDateIn("DD.MM.YYYY", "29.02.2025")).toBeNull();
    expect(tryParseDateIn("DD.MM.YYYY", "00.01.2026")).toBeNull();
    expect(tryParseDateIn("YYYY-MM-DD", "2026-13-01")).toBeNull();
    expect(tryParseDateIn("DD.MM.YYYY", "29.02.2028")).toEqual({ year: 2028, month: 2, day: 29 });
  });

  it("reads month and day in the format's order", () => {
    expect(tryParseDateIn("MM/DD/YYYY", "02/01/2026")).toEqual({ year: 2026, month: 2, day: 1 });
    expect(tryParseDateIn("DD/MM/YYYY", "02/01/2026")).toEqual({ year: 2026, month: 1, day: 2 });
  });

  it("trims surrounding spaces and refuses inner ones", () => {
    expect(tryParseDateIn("DD.MM.YYYY", "  07.06.2026 ")).toEqual({ year: 2026, month: 6, day: 7 });
    expect(tryParseDateIn("DD.MM.YYYY", "07. 06.2026")).toBeNull();
    expect(tryParseDateIn("YYYY-MM-DD", "2026 -06-07")).toBeNull();
  });
});

describe("parseMoneyFormat", () => {
  it("reads the current program's example, €1,234.56, so it formats as formatMoney does", () => {
    const format = parseMoneyFormat("€1,234.56");
    expect(format).not.toBeNull();
    expect(formatMoneyIn(format!, 123456)).toBe("€1,234.56");
    expect(formatMoneyIn(format!, -1235)).toBe("-€12.35");
  });

  it("reads a symbol after the number, with dots grouping and a decimal comma", () => {
    const format = parseMoneyFormat("1.234,56 €")!;
    expect(formatMoneyIn(format, 123_456_789)).toBe("1.234.567,89 €");
    expect(formatMoneyIn(format, -5)).toBe("-0,05 €");
  });

  it("reads a made-up symbol after the number, a space grouping, and no grouping at all", () => {
    expect(formatMoneyIn(parseMoneyFormat("1 234.56 Ŧ")!, 100_000_000)).toBe("1 000 000.00 Ŧ");
    expect(formatMoneyIn(parseMoneyFormat("XQ 1234,56")!, 123456)).toBe("XQ 1234,56");
    expect(formatMoneyIn(parseMoneyFormat("1'234.56 Fr.")!, 99999)).toBe("999.99 Fr.");
  });

  it("reads an amount written in the format back into cents", () => {
    const euro = parseMoneyFormat("€1,234.56")!;
    const german = parseMoneyFormat("1.234,56 €")!;
    expect(tryParseMoneyIn(euro, "€60.00")).toBe(6000);
    expect(tryParseMoneyIn(euro, "€1,234.56")).toBe(123456);
    expect(tryParseMoneyIn(euro, "-€12.35")).toBe(-1235);
    expect(tryParseMoneyIn(euro, "60")).toBe(6000);
    expect(tryParseMoneyIn(german, "60,00 €")).toBe(6000);
    expect(tryParseMoneyIn(german, "1.234,5 €")).toBe(123450);
    expect(tryParseMoneyIn(german, "1234,56")).toBe(123456);
  });

  it("reads a zero with a minus, or a number that rounds to minus zero, as 0, never -0", () => {
    const euro = parseMoneyFormat("€1,234.56")!;
    const german = parseMoneyFormat("1.234,56 €")!;
    for (const zero of ["-€0.00", "€-0.00", "-0", "-0.0", '"-€0.00"'])
      expect([zero, Object.is(tryParseMoneyIn(euro, zero), 0)]).toEqual([zero, true]);
    for (const zero of ["-0,00 €", "-0 €", "-0"])
      expect([zero, Object.is(tryParseMoneyIn(german, zero), 0)]).toEqual([zero, true]);
    for (const zero of [-0, -0.001, -0.004])
      expect([zero, Object.is(tryParseMoneyIn(euro, zero), 0)]).toEqual([zero, true]);
    expect(tryParseMoneyIn(euro, "-€0.01")).toBe(-1);
    expect(tryParseMoneyIn(euro, -0.006)).toBe(-1);
  });

  it("refuses an amount written in another format", () => {
    const euro = parseMoneyFormat("€1,234.56")!;
    const german = parseMoneyFormat("1.234,56 €")!;
    for (const bad of ["", "€", "€60,00", "60.00 €", "€1,23.45", "€6.000", "seventy"])
      expect(tryParseMoneyIn(euro, bad), bad).toBeNull();
    for (const bad of ["€60.00", "60.00 €", "1,234.56 €"]) expect(tryParseMoneyIn(german, bad), bad).toBeNull();
  });

  it("refuses anything that isn't an example of 1234.56", () => {
    for (const bad of [
      "",
      "€",
      "€1,234",
      "€1,234.5",
      "€12,34.56",
      "€1,234.567",
      "1.234.56",
      "€1,234.56 extra 7",
      "EUR",
    ]) {
      expect(parseMoneyFormat(bad), bad).toBeNull();
    }
  });
});
