// Importing one year's lines from a bank file (#436). Bank files overlap the year end, and each year has its own finance
// sheet, so every booked line must land in exactly one of them, whatever the order of the files and the sheets.
// Synthetic data only.

import { describe, expect, it } from "vitest";
import { type CalendarDate, formatDate, parseDate } from "../src/shared/dates";
import type { AliasTable } from "../src/tools/import-bank-statement/aliases";
import { COMMERZBANK_HEADER, commerzbank } from "../src/tools/import-bank-statement/formats/commerzbank";
import { LEDGER_TAB, readLedger } from "../src/tools/import-bank-statement/ledger";
import {
  againstRecord,
  runImport,
  type ImportOptions,
  type ImportResult,
} from "../src/tools/import-bank-statement/run";
import { importYears } from "../src/tools/import-bank-statement/years";
import { FakeSheets, headerRow } from "./helpers/fake-import-sheets";
import { TEST_PROGRAM } from "./helpers/program";
import { forAllAsync, type Gen } from "./helpers/property";

const ACCOUNT = "DE00123456780000000000";
const DEC = "(12) December 2026";
const JAN = "(1) January 2027";
const TEMPLATE_HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];
const ALIASES: AliasTable = { vendors: [], credits: [], creditDefault: "PAYMENT" };

type Year = 2026 | 2027;
const START: Record<Year, CalendarDate> = { 2026: parseDate("01.12.2026"), 2027: parseDate("01.01.2027") };

/** A booked card line: the day the bank booked it, the shop, whole euros, and when the card was used (ISO). */
const booked = (date: string, shop: string, euros: number, used = "2026-12-28 09:12:05"): string =>
  `${date};${date};Debit;${shop}, MUSTERSTADT  DE Karte Nr. 1234 56XX XXXX 0000 Kartenzahlung Mastercard Debit ${used};-${euros},00;EUR;${ACCOUNT};;;${shop};`;

/** A line the bank hasn't booked yet: it has no booking date. */
const pending = (authorized: string, shop: string, euros: number): string =>
  `;;Debit;${shop}/MUSTERSTADT authorized on ${authorized}, 10:05;-${euros},00;EUR;${ACCOUNT};;;${shop};`;

/** An export, newest line first as the bank gives it. */
const file = (...lines: string[]): string => [COMMERZBANK_HEADER, ...lines].join("\r\n");

/**
 * The 2026 sheet, and the 2027 one as support makes it from a copy of that one: no 2026 month, no import record, and an
 * empty January made from Template.
 */
async function worlds(): Promise<Record<Year, FakeSheets>> {
  const sheet = async (month: string, headers?: string[]): Promise<FakeSheets> => {
    const sheets = new FakeSheets();
    await sheets.addTab(month, [headerRow(headers)]);
    await sheets.addTab("Template", [headerRow(TEMPLATE_HEADERS)], { hidden: true });
    return sheets;
  };
  return { 2026: await sheet(DEC), 2027: await sheet(JAN, TEMPLATE_HEADERS) };
}

/** One import. The first one into a sheet gives its start date, as today. */
function go(sheets: FakeSheets, text: string, over: Partial<ImportOptions> = {}): Promise<ImportResult> {
  return runImport(
    { sheets, log: () => {} },
    {
      fileName: "demo.csv",
      text,
      aliases: ALIASES,
      program: TEST_PROGRAM,
      start: null,
      dryRun: false,
      target: { id: "copy", isProduction: false, label: "test copy copy" },
      now: new Date("2027-01-04T09:00:00.000Z"),
      ...over,
    },
  );
}

/** One import of one year's lines into that year's sheet. */
function goYear(
  sheets: FakeSheets,
  year: Year,
  text: string,
  over: Partial<ImportOptions> = {},
): Promise<ImportResult> {
  const start = sheets.titles().includes(LEDGER_TAB) ? null : START[year];
  return go(sheets, text, { year, start, ...over });
}

/** "date vendor amount" of every row on every month tab, sorted, with the tab when asked. */
function linesIn(sheets: FakeSheets): string[] {
  return sheets.tabs
    .filter((t) => /^\(\d+\) /.test(t.title))
    .flatMap((t) => t.grid.slice(1).map((r) => `${t.title}: ${r[0]!.text} ${r[1]!.text} ${r[2]!.text}`))
    .sort();
}

const ledgerLines = (sheets: FakeSheets): string[][] =>
  sheets.titles().includes(LEDGER_TAB)
    ? sheets
        .tab(LEDGER_TAB)
        .grid.slice(4)
        .map((r) => r.map((c) => c.text))
    : [];

/** The last lines of December and the first of January. */
const YEAR_END = file(
  booked("04.01.2027", "BAKER", 7, "2027-01-02 10:00:00"),
  booked("01.01.2027", "KIOSK", 5, "2026-12-31 23:58:00"),
  booked("31.12.2026", "KIOSK", 5, "2026-12-30 08:00:00"),
  booked("31.12.2026", "GROCER", 20),
  booked("30.12.2026", "BAKER", 7),
);

describe("importYears", () => {
  const yearsOf = (text: string) => importYears(commerzbank.parse(text).booked);

  it("gives the years a file has booked lines in, oldest first, with how many lines each has", () => {
    expect(yearsOf(YEAR_END)).toEqual([
      { year: 2026, lines: 3 },
      { year: 2027, lines: 2 },
    ]);
  });

  it("goes by the booking date, and leaves out a pending line, which has none", () => {
    const text = file(pending("30.12.2026", "GROCER", 20), booked("02.01.2027", "KIOSK", 5, "2026-12-30 08:00:00"));
    expect(yearsOf(text)).toEqual([{ year: 2027, lines: 1 }]);
  });

  it("gives none for a file with no booked line", () => {
    expect(yearsOf(file(pending("30.12.2026", "GROCER", 20)))).toEqual([]);
  });
});

describe("againstRecord", () => {
  it("says of the years with no open sheet what is new, already in and before the start, open years left out", async () => {
    const { 2026: sheet } = await worlds();
    await goYear(sheet, 2026, YEAR_END);
    const record = readLedger(sheet.tab(LEDGER_TAB).grid);
    const text = file(
      booked("04.01.2027", "BAKER", 7),
      booked("01.01.2027", "KIOSK", 5),
      // One copy of this line is in the record, so the other is new.
      booked("31.12.2026", "GROCER", 20),
      booked("31.12.2026", "GROCER", 20),
      booked("30.12.2026", "BAKER", 7),
      booked("30.11.2026", "BAKER", 7),
      pending("30.12.2026", "GROCER", 20),
    );
    const said = (...open: number[]) => againstRecord(text, { program: TEST_PROGRAM, record, open: new Set(open) });

    expect(said(2027)).toEqual({ new: [{ year: 2026, lines: 1 }], alreadyIn: 2, beforeStart: 1 });
    expect(said(2026)).toEqual({ new: [{ year: 2027, lines: 2 }], alreadyIn: 0, beforeStart: 0 });
    expect(said(2026, 2027)).toEqual({ new: [], alreadyIn: 0, beforeStart: 0 });
    expect(said().new).toEqual([
      { year: 2026, lines: 1 },
      { year: 2027, lines: 2 },
    ]);
  });
});

describe("runImport with a year: a file across the year end", () => {
  it("puts each line in its own year's sheet, split between 31.12 and 01.01, and counts the others by year", async () => {
    const sheets = await worlds();
    const december = await goYear(sheets[2026], 2026, YEAR_END);
    const january = await goYear(sheets[2027], 2027, YEAR_END);

    expect([december.fatal, january.fatal]).toEqual([null, null]);
    expect([...december.problems, ...january.problems]).toEqual([]);
    expect(linesIn(sheets[2026])).toEqual([
      `${DEC}: 30.12.2026 BAKER €7.00`,
      `${DEC}: 31.12.2026 GROCER €20.00`,
      `${DEC}: 31.12.2026 KIOSK €5.00`,
    ]);
    expect(linesIn(sheets[2027])).toEqual([`${JAN}: 01.01.2027 KIOSK €5.00`, `${JAN}: 04.01.2027 BAKER €7.00`]);
    expect(december.skipped.otherYears).toEqual([{ year: 2027, lines: 2 }]);
    expect(january.skipped.otherYears).toEqual([{ year: 2026, lines: 3 }]);
    // Another year's line is only that: not also "before the start date".
    expect([december.skipped.beforeStart, january.skipped.beforeStart]).toEqual([0, 0]);
    expect([december.rowsInFile, january.rowsInFile]).toEqual([5, 5]);
  });

  it("records each line in its own sheet's import record only", async () => {
    const sheets = await worlds();
    await goYear(sheets[2026], 2026, YEAR_END);
    await goYear(sheets[2027], 2027, YEAR_END);
    const dates = (year: Year) => ledgerLines(sheets[year]).map((r) => r[1]);
    expect(dates(2026).sort()).toEqual(["30.12.2026", "31.12.2026", "31.12.2026"]);
    expect(dates(2027).sort()).toEqual(["01.01.2027", "04.01.2027"]);
    const prints = [2026, 2027].flatMap((y) => ledgerLines(sheets[y as Year]).map((r) => r[0]));
    expect(new Set(prints).size).toBe(5);
  });

  it("adds nothing to either sheet the second time", async () => {
    const sheets = await worlds();
    for (const year of [2026, 2027] as const) await goYear(sheets[year], year, YEAR_END);
    const before = structuredClone([sheets[2026].tabs, sheets[2027].tabs]);

    const december = await goYear(sheets[2026], 2026, YEAR_END);
    const january = await goYear(sheets[2027], 2027, YEAR_END);

    expect([december.imported, january.imported]).toEqual([[], []]);
    expect([december.skipped.alreadyImported, january.skipped.alreadyImported]).toEqual([3, 2]);
    expect([sheets[2026].batches.length, sheets[2027].batches.length]).toEqual([1, 1]);
    expect([sheets[2026].tabs, sheets[2027].tabs]).toEqual(before);
  });

  it("gives the same two sheets whichever year goes first", async () => {
    const forward = await worlds();
    for (const year of [2026, 2027] as const) await goYear(forward[year], year, YEAR_END);
    const backward = await worlds();
    for (const year of [2027, 2026] as const) await goYear(backward[year], year, YEAR_END);
    expect([backward[2026].tabs, backward[2027].tabs]).toEqual([forward[2026].tabs, forward[2027].tabs]);
  });

  it("works the same against one import record that holds both years' lines, whichever year goes first", async () => {
    for (const years of [
      [2026, 2027],
      [2027, 2026],
    ] as const) {
      const sheets = new FakeSheets();
      void sheets.addMonth(DEC);
      void sheets.addMonth(JAN);
      void sheets.addTab("Template", [headerRow(TEMPLATE_HEADERS)], { hidden: true });
      const results: ImportResult[] = [];
      for (const [i, year] of [...years, ...years].entries())
        results.push(await go(sheets, YEAR_END, { year, start: i === 0 ? START[2026] : null }));

      const lines = years.map((year) => (year === 2026 ? 3 : 2));
      expect(results.map((r) => r.fatal)).toEqual([null, null, null, null]);
      expect(results.map((r) => r.imported.length)).toEqual([...lines, 0, 0]);
      expect(results.map((r) => r.skipped.alreadyImported)).toEqual([0, 0, ...lines]);
      expect(results.flatMap((r) => [...r.info, ...r.problems])).toEqual([]);
      expect(ledgerLines(sheets)).toHaveLength(5);
    }
  });

  it("writes each record line byte for byte as one import of the whole file does: fingerprint and every cell", async () => {
    const both = (): FakeSheets => {
      const sheets = new FakeSheets();
      void sheets.addMonth(DEC);
      void sheets.addMonth(JAN);
      void sheets.addTab("Template", [headerRow(TEMPLATE_HEADERS)], { hidden: true });
      return sheets;
    };
    const whole = both();
    await go(whole, YEAR_END, { start: START[2026] });
    const byYear = both();
    await go(byYear, YEAR_END, { year: 2026, start: START[2026] });
    await go(byYear, YEAR_END, { year: 2027 });
    // The lines go in year by year, so only their order may differ.
    const lines = (sheets: FakeSheets) =>
      ledgerLines(sheets)
        .map((r) => JSON.stringify(r))
        .sort();
    expect(lines(byYear)).toEqual(lines(whole));
    expect(lines(whole)).toHaveLength(5);
  });

  it("files a card used on 30.12 and booked on 02.01 in January, and records the day it was used", async () => {
    const sheets = await worlds();
    const text = file(booked("02.01.2027", "GROCER", 20, "2026-12-30 18:45:10"), booked("30.12.2026", "BAKER", 7));
    await goYear(sheets[2026], 2026, text);
    await goYear(sheets[2027], 2027, text);

    expect(linesIn(sheets[2026])).toEqual([`${DEC}: 30.12.2026 BAKER €7.00`]);
    expect(linesIn(sheets[2027])).toEqual([`${JAN}: 02.01.2027 GROCER €20.00`]);
    expect(ledgerLines(sheets[2027])[0]!.at(-1)).toBe("30.12.2026 18:45:10");
  });

  it("imports a line pending over the year end once, in the year it is booked", async () => {
    const sheets = await worlds();
    const inDecember = file(pending("30.12.2026", "GROCER", 20), booked("30.12.2026", "BAKER", 7));
    const inJanuary = file(booked("02.01.2027", "GROCER", 20, "2026-12-30 10:05:00"), booked("30.12.2026", "BAKER", 7));
    const first: ImportResult[] = [];
    for (const year of [2026, 2027] as const) first.push(await goYear(sheets[year], year, inDecember));
    expect(first.map((r) => [r.fatal, r.imported.length, r.skipped.pending.length])).toEqual([
      [null, 1, 1],
      [null, 0, 1],
    ]);

    for (const year of [2026, 2027] as const) {
      const result = await goYear(sheets[year], year, inJanuary);
      expect([result.fatal, result.imported.length]).toEqual([null, year === 2026 ? 0 : 1]);
    }
    expect(linesIn(sheets[2026])).toEqual([`${DEC}: 30.12.2026 BAKER €7.00`]);
    expect(linesIn(sheets[2027])).toEqual([`${JAN}: 02.01.2027 GROCER €20.00`]);
  });

  it("predicts in a dry run what the live run writes, and writes nothing", async () => {
    const dry = await worlds();
    const live = await worlds();
    for (const year of [2026, 2027] as const) {
      const planned = await goYear(dry[year], year, YEAR_END, { dryRun: true });
      const written = await goYear(live[year], year, YEAR_END);
      expect(dry[year].batches).toEqual([]);
      expect(planned.imported).toEqual(written.imported);
      expect(planned.skipped).toEqual(written.skipped);
    }
  });
});

describe("runImport with a year: files that overlap, in any order", () => {
  /** Lines booked from 28.12 to 04.01, some of them alike, as an account's days hold them. */
  interface Case {
    lines: { day: number; text: string; shop: string; euros: number }[];
    /** The first file goes up to this day, the second starts on that one. */
    upTo: number;
    from: number;
    laterFirst: boolean;
    newYearFirst: boolean;
  }
  const DAYS = ["28.12.2026", "29.12.2026", "30.12.2026", "31.12.2026", "01.01.2027", "02.01.2027", "04.01.2027"];

  const draw = (g: Gen): Case => ({
    lines: g
      .array(1, 14, (h) => ({ day: h.int(0, DAYS.length - 1), shop: h.pick(["KIOSK", "BAKER"]), euros: h.int(1, 2) }))
      .sort((a, b) => b.day - a.day)
      .map((l) => ({ ...l, text: booked(DAYS[l.day]!, l.shop, l.euros) })),
    upTo: g.int(0, DAYS.length - 1),
    from: g.int(0, DAYS.length - 1),
    laterFirst: g.bool(),
    newYearFirst: g.bool(),
  });

  it("puts every booked line in exactly one sheet, once, and counts each line of a file once", async () => {
    await forAllAsync({ seed: 436, runs: 60 }, draw, async (c) => {
      const sheets = await worlds();
      const parts = [c.lines.filter((l) => l.day <= c.upTo), c.lines.filter((l) => l.day >= c.from)];
      if (c.laterFirst) parts.reverse();
      const years: Year[] = c.newYearFirst ? [2027, 2026] : [2026, 2027];
      // Each file twice: importing again must never add a line.
      for (const part of [...parts, ...parts]) {
        if (part.length === 0) continue;
        for (const year of years) {
          const r = await goYear(sheets[year], year, file(...part.map((l) => l.text)));
          expect([r.fatal, r.problems]).toEqual([null, []]);
          const others = r.skipped.otherYears!.reduce((n, y) => n + y.lines, 0);
          expect(r.imported.length + r.skipped.alreadyImported + r.skipped.beforeStart + others).toBe(part.length);
        }
      }
      for (const year of years) {
        const expected = c.lines
          .filter((l) => (l.day <= c.upTo || l.day >= c.from) && parseDate(DAYS[l.day]!).year === year)
          .map((l) => `${year === 2026 ? DEC : JAN}: ${DAYS[l.day]} ${l.shop} €${l.euros}.00`)
          .sort();
        expect(linesIn(sheets[year])).toEqual(expected);
        expect(ledgerLines(sheets[year])).toHaveLength(expected.length);
      }
    });
  });
});

describe("runImport with a year: what still refuses the whole file", () => {
  it.each([2026, 2027] as const)("an unreadable line of either year, importing %i", async (year) => {
    for (const date of ["31.12.2026", "01.01.2027"]) {
      const sheets = await worlds();
      const broken = booked(date, "GROCER", 20).replace("-20,00", "twenty");
      const result = await goYear(sheets[year], year, `${YEAR_END}\r\n${broken}`);
      expect(result.fatal).toMatch(/^1 row\(s\) in the file could not be read; nothing was written/);
      expect(result.problems).toEqual(["Line 7: amount is not a valid number"]);
      expect(sheets[year].batches).toEqual([]);
    }
  });

  it.each([2026, 2027] as const)(
    "another account's file, importing %i, even with no line of that year",
    async (year) => {
      const sheets = await worlds();
      await goYear(sheets[year], year, YEAR_END);
      const otherYear = year === 2026 ? "04.01.2027" : "30.12.2026";
      for (const text of [YEAR_END, file(booked(otherYear, "GROCER", 20))]) {
        const result = await goYear(sheets[year], year, text.replaceAll(ACCOUNT, "DE00123456780000009999"));
        expect(result.fatal).toMatch(/…9999.*…0000/);
      }
      expect(sheets[year].batches).toHaveLength(1);
    },
  );

  it("a year the sheet has no month tab for, so a year given with the wrong sheet writes nothing", async () => {
    const sheets = await worlds();
    const result = await goYear(sheets[2026], 2027, YEAR_END);
    expect(result.fatal).toMatch(/^Bookings dated 2027 have no month tabs \(the sheet holds 2026\)/);
    expect(sheets[2026].batches).toEqual([]);
  });
});

describe("runImport with a year: nothing of that year, or before the start", () => {
  it("writes nothing for a year the file has no line in, and says which years it has", async () => {
    const sheets = await worlds();
    const result = await goYear(sheets[2027], 2027, file(booked("30.12.2026", "BAKER", 7)));
    expect([result.fatal, result.imported]).toEqual([null, []]);
    expect(result.skipped.otherYears).toEqual([{ year: 2026, lines: 1 }]);
    expect(sheets[2027].batches).toEqual([]);
  });

  it("counts a line of the year booked before the start date as before the start, not as another year's", async () => {
    const sheets = await worlds();
    const result = await goYear(sheets[2026], 2026, YEAR_END, { start: parseDate("31.12.2026") });
    expect(result.imported.map((r) => formatDate(r.date))).toEqual(["31.12.2026", "31.12.2026"]);
    expect(result.skipped.beforeStart).toBe(1);
    expect(result.skipped.otherYears).toEqual([{ year: 2027, lines: 2 }]);
  });
});

describe("runImport without a year", () => {
  it("still refuses a file across the year end, in today's words", async () => {
    const sheets = await worlds();
    const result = await go(sheets[2026], YEAR_END, { start: START[2026] });
    expect(result.fatal).toBe(
      "Bookings dated 2027 have no month tabs (the sheet holds 2026); start a new year's sheet.",
    );
    expect(sheets[2026].batches).toEqual([]);
  });

  it("has no count by year in its result, and sends the same requests as with the file's one year", async () => {
    const oneYear = file(booked("31.12.2026", "GROCER", 20), booked("30.12.2026", "BAKER", 7));
    const plain = await worlds();
    const withYear = await worlds();
    const today = await go(plain[2026], oneYear, { start: START[2026] });
    const result = await goYear(withYear[2026], 2026, oneYear);

    expect(today.skipped).not.toHaveProperty("otherYears");
    expect(result).toEqual({ ...today, skipped: { ...today.skipped, otherYears: [] } });
    expect(plain[2026].batches).toHaveLength(1);
    expect(withYear[2026].batches).toEqual(plain[2026].batches);
  });
});
