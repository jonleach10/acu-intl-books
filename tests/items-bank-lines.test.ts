// How a needs-attention item points at a bank line: by its tab, date, amount and place among equal lines, never by its
// row number. Made-up vendors and amounts.

import { describe, expect, it } from "vitest";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { toSheetsSerial } from "../src/shared/dates";
import { bankLineSubjects, findBankLine } from "../src/shared/items/bank-lines";
import { formatKey, parseKey, type RowSubject } from "../src/shared/items/key";
import { EURO_MONEY } from "../src/shared/money";
import { moneyOf, parseMoneyFormat } from "../src/shared/program-format";
import { type CellInfo, HeaderNotFoundError } from "../src/shared/sheet-cells";

const TAB = "(7) July 2026";
const line = (date: string | CellInfo, vendor: string, amount: string | CellInfo): CellInfo[] => [
  typeof date === "string" ? cell(date) : date,
  cell(vendor),
  typeof amount === "string" ? cell(amount) : amount,
];
const tab = (...lines: CellInfo[][]): CellInfo[][] => [headerRow(), ...lines];

/** Each bank line's row and the place it is known by, as `<cents>|<n>`; "none" when it can't be keyed. */
const places = (cells: CellInfo[][]): string[] =>
  bankLineSubjects(TAB, cells, EURO_MONEY).map(
    ({ row, subject }) => `${row}: ${subject === null ? "none" : `${subject.cents}|${subject.place}`}`,
  );
const subjectAt = (cells: CellInfo[][], row: number): RowSubject =>
  bankLineSubjects(TAB, cells, EURO_MONEY).find((l) => l.row === row)!.subject!;
const find = (subject: RowSubject, cells: CellInfo[][], title = TAB): number | null =>
  findBankLine(subject, title, cells, EURO_MONEY);

const BAKERY = line("14.07.2026", "Example Bakery", "€4.20");
const KIOSK = line("14.07.2026", "Example Kiosk", "€4.20");
const CAFE = line("14.07.2026", "Example Cafe", "€4.20");
const BOOKS = line("15.07.2026", "Example Books", "€24.90");

describe("a bank line's subject", () => {
  it("is its tab, date, cents and place among the tab's lines with the same date and amount", () => {
    expect(bankLineSubjects(TAB, tab(BAKERY, BOOKS), EURO_MONEY)).toEqual([
      {
        row: 2,
        subject: { type: "row", tab: TAB, date: { year: 2026, month: 7, day: 14 }, cents: 420, place: 1 },
      },
      {
        row: 3,
        subject: { type: "row", tab: TAB, date: { year: 2026, month: 7, day: 15 }, cents: 2490, place: 1 },
      },
    ]);
  });

  it("counts equal lines 1, 2, 3 from the top, whatever their vendor and whatever sits between them", () => {
    expect(places(tab(BAKERY, BOOKS, KIOSK, CAFE))).toEqual(["2: 420|1", "3: 2490|1", "4: 420|2", "5: 420|3"]);
  });

  it("leaves the places of the lines above alone when a line is added at the end", () => {
    const before = tab(BAKERY, BOOKS, KIOSK);
    expect(places([...before, CAFE]).slice(0, 3)).toEqual(places(before));
  });

  it("reads a date entered as a date, and money in, the ways the sheet holds them", () => {
    const serial = cell("Tue 14 Jul", { numberValue: toSheetsSerial({ year: 2026, month: 7, day: 14 }) });
    const cells = tab(
      line(serial, "Example Bakery", "€4.20"),
      line("14.07.2026", "Example Refund", cell("+€4.20", { numberValue: 4.2 })),
      line("14.07.2026", "Example Refund", "plus €4.20"),
      line("14.07.2026", "Example Refund", "-€4.20"),
    );
    expect(places(cells)).toEqual(["2: 420|1", "3: 420|2", "4: 420|3", "5: 420|4"]);
  });

  it("reads amounts in the program's own format", () => {
    const money = moneyOf({ moneyFormat: parseMoneyFormat("1.234,56 €")! });
    const cells = tab(line("14.07.2026", "Example Bakery", "1.004,20 €"));
    expect(bankLineSubjects(TAB, cells, money)[0]!.subject!.cents).toBe(100_420);
  });

  it.each([
    ["no date", "", "€4.20"],
    ["a date that isn't one", "31.02.2026", "€4.20"],
    ["a year typed alone", cell("2026", { numberValue: 2026 }), "€4.20"],
    ["a date past the year 9999", cell("far", { numberValue: 9_000_000 }), "€4.20"],
    ["no amount", "14.07.2026", ""],
    ["an amount that isn't one", "14.07.2026", "€4.2.0"],
  ])("is null with %s, and the line isn't counted among equal ones", (_why, date, amount) => {
    expect(places(tab(BAKERY, line(date, "Example Slip", amount), KIOSK))).toEqual(["2: 420|1", "3: none", "4: 420|2"]);
  });

  it("leaves out a row with neither a date nor a vendor, and finds the columns below a tab's heading", () => {
    const cells = [
      [cell("July")],
      [cell("Amount"), cell("Date"), cell("Vendor")],
      [cell("€4.20"), cell("14.07.2026"), cell("Example Bakery")],
      [],
      [cell("€99.00")],
    ];
    expect(places(cells)).toEqual(["3: 420|1"]);
  });
});

describe("finding a subject's bank line", () => {
  it("gives the row of each line, through its key's text", () => {
    const cells = tab(BAKERY, BOOKS, KIOSK, CAFE);
    for (const { row, subject } of bankLineSubjects(TAB, cells, EURO_MONEY)) {
      const key = parseKey(formatKey({ kind: 1, subject: subject!, fingerprint: null }))!;
      expect(find(key.subject as RowSubject, cells)).toBe(row);
    }
  });

  it("follows the line when other lines move it down", () => {
    expect(find(subjectAt(tab(KIOSK), 2), tab(BOOKS, BOOKS, KIOSK))).toBe(4);
  });

  it("finds none when the line is gone, or its date or amount can't be read any more", () => {
    const books = subjectAt(tab(BAKERY, BOOKS), 3);
    expect(find(books, tab(BAKERY))).toBeNull();
    expect(find(books, tab(BAKERY, line("15.7.", "Example Books", "€24.90")))).toBeNull();
    expect(find(books, tab(BAKERY, line("15.07.2026", "Example Books", "about 25")))).toBeNull();
  });

  it("finds none in another tab, even one with an equal line", () => {
    expect(find(subjectAt(tab(BAKERY), 2), tab(BAKERY), "(8) August 2026")).toBeNull();
  });

  it("finds the line on a tab whose title the scrub changes", () => {
    const title = "July DE00123456789012345678";
    const subject = bankLineSubjects(title, tab(BAKERY), EURO_MONEY)[0]!.subject!;
    const stored = parseKey(formatKey({ kind: 1, subject, fingerprint: null }))!.subject as RowSubject;
    expect(find(stored, tab(BAKERY), title)).toBe(2);
  });

  it("throws when the tab's columns aren't there, and never says the line is gone", () => {
    expect(() => find(subjectAt(tab(BAKERY), 2), [[cell("Date"), cell("Vendor")]])).toThrow(HeaderNotFoundError);
  });
});

// The place is a count from the top, so a change above an equal line moves it. The import only adds lines at the end, so
// this takes an edit by hand, or support's repair of a date. These pin what happens, so a change to it is a choice.
describe("equal lines changed by hand", () => {
  const before = tab(BAKERY, KIOSK);
  const kiosk = subjectAt(before, 3);

  it("a line inserted between two equal ones takes the lower one's place, and the lower one becomes the next", () => {
    const after = tab(BAKERY, CAFE, KIOSK);
    expect(places(after)).toEqual(["2: 420|1", "3: 420|2", "4: 420|3"]);
    // The kiosk's key now finds the cafe's line. The line above both keeps its place.
    expect(find(kiosk, after)).toBe(3);
    expect(find(subjectAt(before, 2), after)).toBe(2);
  });

  it("an inserted line with another date or amount moves nothing", () => {
    expect(find(kiosk, tab(BAKERY, BOOKS, KIOSK))).toBe(4);
  });

  it("an equal line deleted above, or its date fixed into another, moves the lower one up", () => {
    for (const after of [tab(KIOSK), tab(line("13.07.2026", "Example Bakery", "€4.20"), KIOSK)]) {
      expect(find(kiosk, after)).toBeNull();
      expect(places(after).at(-1)).toMatch(/420\|1$/);
    }
  });
});
