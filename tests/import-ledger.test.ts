import { describe, expect, it } from "vitest";
import { EMPTY_CELL, type CellInfo } from "../src/shared/google/sheets";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import {
  checkLedgerPreconditions,
  diffAgainstLedger,
  fingerprint,
  ledgerCreationRows,
  ledgerRowCells,
  readLedger,
  type Ledger,
} from "../src/tools/import-bank-statement/ledger";

const IBAN = "DE00123456780000000000";
const START = { year: 2026, month: 10, day: 1 };

function row(over: Partial<BankRow> = {}): BankRow {
  return {
    line: 2,
    fileIndex: 0,
    bookingDate: { year: 2026, month: 10, day: 5 },
    amountCents: -300,
    kind: "fee",
    counterparty: "Account management",
    bankCategory: null,
    purpose: null,
    sepaReference: null,
    amazonOrderIds: [],
    foreign: null,
    foreignNotRead: false,
    exchange: null,
    cashFeeCents: null,
    identityText: "Card fee Account 1",
    purchasedAt: null,
    ...over,
  };
}

const cell = (text: string, numberValue: number | null = null): CellInfo => ({ ...EMPTY_CELL, text, numberValue });

/** An Import ledger tab as the API returns it. */
function ledgerGrid(
  rows: { fp: string; date: string; cents: number; tab?: string; vendor?: string; purchased?: string }[],
  start = "01.10.2026",
  tail = "…0000",
  header: readonly string[] = [
    "Fingerprint",
    "Booking date",
    "Amount",
    "Vendor",
    "Tab",
    "Imported at",
    "Source",
    "Purchased",
  ],
): CellInfo[][] {
  return [
    [cell("Imports start"), cell(start)],
    [cell("Account"), cell(tail)],
    [],
    header.map((t) => cell(t)),
    ...rows.map((r) => [
      cell(r.fp),
      cell(r.date),
      cell(String(r.cents / 100), r.cents / 100),
      cell(r.vendor ?? "V"),
      cell(r.tab ?? "(10) October 2026"),
      cell("2026-10-06T09:00:00.000Z"),
      cell("EUR_06-10-2026.csv"),
      ...(r.purchased === undefined ? [] : [cell(r.purchased)]),
    ]),
  ];
}

const fp = (r: BankRow) => fingerprint("commerzbank", IBAN, r);

describe("fingerprint", () => {
  it("is a SHA-256 hex digest that ignores whitespace in the booking text", () => {
    expect(fp(row())).toMatch(/^[0-9a-f]{64}$/);
    expect(fp(row({ identityText: "Card  fee Acc ount 1" }))).toBe(fp(row()));
  });

  it("differs with the date, the amount, the text, the account and the format", () => {
    const base = fp(row());
    expect(fp(row({ bookingDate: { year: 2026, month: 10, day: 6 } }))).not.toBe(base);
    expect(fp(row({ amountCents: -301 }))).not.toBe(base);
    expect(fp(row({ identityText: "other" }))).not.toBe(base);
    expect(fingerprint("commerzbank", "DE00999999990000000000", row())).not.toBe(base);
    expect(fingerprint("other", IBAN, row())).not.toBe(base);
  });
});

describe("readLedger", () => {
  it("gives an empty ledger for a missing tab", () => {
    expect(readLedger(null)).toMatchObject({ exists: false, start: null, accountTail: null, rows: [] });
  });

  it("reads the start date, the account and the rows", () => {
    const ledger = readLedger(ledgerGrid([{ fp: "aa", date: "05.10.2026", cents: -300 }]));
    expect(ledger.exists).toBe(true);
    expect(ledger.start).toEqual(START);
    expect(ledger.accountTail).toBe("0000");
    expect(ledger.rows).toEqual([
      {
        fingerprint: "aa",
        bookingDate: { year: 2026, month: 10, day: 5 },
        amountCents: -300,
        tab: "(10) October 2026",
        vendor: "V",
        purchased: null,
      },
    ]);
  });

  it("reads each row's Vendor and its Purchased date and time", () => {
    const ledger = readLedger(
      ledgerGrid([
        { fp: "aa", date: "05.10.2026", cents: -2560, vendor: " Lieferix ", purchased: "03.10.2026 12:34:56" },
      ]),
    );
    expect(ledger.rows[0]).toMatchObject({
      vendor: "Lieferix",
      purchased: { date: { year: 2026, month: 10, day: 3 }, time: "12:34:56" },
    });
  });

  it("gives no Purchased for a blank or unreadable cell", () => {
    const ledger = readLedger(
      ledgerGrid([
        { fp: "aa", date: "05.10.2026", cents: -300, purchased: "" },
        { fp: "bb", date: "05.10.2026", cents: -300, purchased: "31.02.2026 12:00:00" },
        { fp: "cc", date: "05.10.2026", cents: -300, purchased: "03.10.2026" },
      ]),
    );
    expect(ledger.rows.map((r) => r.purchased)).toEqual([null, null, null]);
  });

  it("still reads an older ledger made before the Purchased column", () => {
    const ledger = readLedger(
      ledgerGrid([{ fp: "aa", date: "05.10.2026", cents: -300 }], "01.10.2026", "…0000", [
        "Fingerprint",
        "Booking date",
        "Amount",
        "Vendor",
        "Tab",
        "Imported at",
        "Source",
      ]),
    );
    expect(ledger.rows).toEqual([expect.objectContaining({ fingerprint: "aa", vendor: "V", purchased: null })]);
  });

  it("reads a start date that someone retyped as a date serial", () => {
    expect(
      readLedger(
        ledgerGrid([], "", "…0000").map((r, i) => (i === 0 ? [cell("Imports start"), cell("1 Oct", 46296)] : r)),
      ).start,
    ).toEqual(START);
  });
});

describe("checkLedgerPreconditions", () => {
  const existing = readLedger(ledgerGrid([]));

  it("is fatal on a first import without a start date", () => {
    expect(checkLedgerPreconditions(readLedger(null), { start: null, account: IBAN })).toBe(
      "First import into this sheet: it needs a start date, the day after the last hand-entered booking.",
    );
    expect(checkLedgerPreconditions(readLedger(null), { start: START, account: IBAN })).toBeNull();
  });

  it("is fatal with a start date when the ledger exists", () => {
    expect(checkLedgerPreconditions(existing, { start: START, account: IBAN })).toContain(
      "A start date is only for the first import; the ledger already starts on ",
    );
    expect(checkLedgerPreconditions(existing, { start: null, account: IBAN })).toBeNull();
  });

  it("is fatal on an account mismatch, naming both masked accounts and no IBAN", () => {
    const message = checkLedgerPreconditions(existing, { start: null, account: "DE00123456780000001234" })!;
    expect(message).toContain("…1234");
    expect(message).toContain("…0000");
    expect(message).not.toContain("DE00");
  });

  it("is fatal when the ledger has no readable start date", () => {
    const broken: Ledger = { ...existing, start: null };
    expect(checkLedgerPreconditions(broken, { start: null, account: IBAN })).toMatch(/B1/);
  });
});

describe("diffAgainstLedger", () => {
  const rows = (n: number, over: Partial<BankRow> = {}) =>
    Array.from({ length: n }, (_, i) => row({ fileIndex: i, line: i + 2, ...over }));
  const inLedger = (n: number) =>
    readLedger(ledgerGrid(Array.from({ length: n }, () => ({ fp: fp(row()), date: "05.10.2026", cents: -300 }))));

  it("imports identical rows up to the count the ledger lacks", () => {
    const count = (inFile: number, inBook: number) =>
      diffAgainstLedger(rows(inFile), inLedger(inBook), START, fp).toImport.length;
    expect(count(3, 0)).toBe(3);
    expect(count(3, 3)).toBe(0);
    expect(count(4, 3)).toBe(1);
    expect(count(2, 3)).toBe(0);
  });

  it("counts the covered rows as already imported, and takes the newest (first in the file) as the extras", () => {
    const diff = diffAgainstLedger(rows(4), inLedger(3), START, fp);
    expect(diff.alreadyImported).toHaveLength(3);
    expect(diff.toImport.map((x) => x.row.fileIndex)).toEqual([0]);
    expect(diff.toImport[0]!.fingerprint).toBe(fp(row()));
  });

  it("says so when the ledger holds more than the file", () => {
    expect(diffAgainstLedger(rows(2), inLedger(3), START, fp).info).toHaveLength(1);
    expect(diffAgainstLedger(rows(3), inLedger(3), START, fp).info).toEqual([]);
  });

  it("returns only the rows an overlapping export has not got in the ledger", () => {
    const a = row({ amountCents: -100, identityText: "a", fileIndex: 0 });
    const b = row({ amountCents: -200, identityText: "b", fileIndex: 1 });
    const c = row({ amountCents: -400, identityText: "c", fileIndex: 2 });
    const ledger = readLedger(
      ledgerGrid([
        { fp: fp(b), date: "05.10.2026", cents: -200 },
        { fp: fp(c), date: "05.10.2026", cents: -400 },
      ]),
    );
    const diff = diffAgainstLedger([a, b, c], ledger, START, fp);
    expect(diff.toImport.map((x) => x.row)).toEqual([a]);
    expect(diff.alreadyImported).toEqual([b, c]);
  });

  it("drops rows booked before the start date and counts them", () => {
    const old = row({ bookingDate: { year: 2026, month: 9, day: 30 }, identityText: "old" });
    const diff = diffAgainstLedger([row(), old], readLedger(null), START, fp);
    expect(diff.beforeStart).toEqual([old]);
    expect(diff.toImport).toHaveLength(1);
  });
});

describe("ledgerRowCells", () => {
  const cells = ledgerRowCells({
    fingerprint: "abc123",
    row: row({ amountCents: -5415, purchasedAt: { date: { year: 2026, month: 10, day: 20 }, time: "12:13:14" } }),
    vendor: "Example Cloud",
    tab: "(10) October 2026",
    importedAt: new Date("2026-10-25T16:00:00.000Z"),
    source: "DE…0000_EUR_31-10-2026_0930.csv",
  });

  it("holds the hash, date, signed amount, vendor, tab, time, masked source and purchase time", () => {
    expect(cells.map((c) => c.userEnteredValue)).toEqual([
      { stringValue: "abc123" },
      { stringValue: "05.10.2026" },
      { numberValue: -54.15 },
      { stringValue: "Example Cloud" },
      { stringValue: "(10) October 2026" },
      { stringValue: "2026-10-25T16:00:00.000Z" },
      { stringValue: "DE…0000_EUR_31-10-2026_0930.csv" },
      { stringValue: "20.10.2026 12:13:14" },
    ]);
  });

  it("leaves Purchased empty when the row has no timestamp, and never holds the IBAN", () => {
    const none = ledgerRowCells({
      fingerprint: "x",
      row: row(),
      vendor: "V",
      tab: "T",
      importedAt: new Date(0),
      source: "s.csv",
    });
    expect(none[7]).toEqual({});
    expect(JSON.stringify(cells)).not.toContain("DE00");
  });
});

describe("ledgerCreationRows", () => {
  it("lays out the start date, the masked account, a blank row and the header", () => {
    const rows = ledgerCreationRows(START, IBAN);
    expect(rows.map((r) => r.values?.map((c) => c.userEnteredValue?.stringValue))).toEqual([
      ["Imports start", "01.10.2026"],
      ["Account", "…0000"],
      [],
      ["Fingerprint", "Booking date", "Amount", "Vendor", "Tab", "Imported at", "Source", "Purchased"],
    ]);
  });
});
