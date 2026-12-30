import { describe, expect, it } from "vitest";
import { parseMoneyFormat } from "../src/shared/program-format";
import { type CellInfo, EMPTY_CELL, HeaderNotFoundError } from "../src/shared/sheet-cells";
import { HEADERS, lineIdRow, readTab } from "../src/shared/reimbursements/format";

const cell = (text: string): CellInfo =>
  text === "" ? EMPTY_CELL : { text, links: [], chipUris: [], numberValue: null };
const row = (...texts: string[]): CellInfo[] => texts.map(cell);

const EURO = { moneyFormat: parseMoneyFormat("€1,234.56")! };
const OCT = "(10) October 2026";

/** Owed by, Tab, Row, Date, Vendor, Amount, Repaid on, Repaid in, Withdrawn, Notes. */
const line = (o: Partial<Record<(typeof HEADERS)[number], string>> = {}): CellInfo[] =>
  row(
    o["Owed by"] ?? "Spring Group",
    o.Tab ?? OCT,
    o.Row ?? "2",
    o.Date ?? "02.10.2026",
    o.Vendor ?? "Example Vendor",
    o.Amount ?? "€120.00",
    o["Repaid on"] ?? "",
    o["Repaid in"] ?? "",
    o.Withdrawn ?? "",
    o.Notes ?? "",
  );

describe("readTab", () => {
  it("reads a current header: the order for a new tab, nothing missing", () => {
    expect(HEADERS).toEqual([
      "Owed by",
      "Tab",
      "Row",
      "Date",
      "Vendor",
      "Amount",
      "Repaid on",
      "Repaid in",
      "Withdrawn",
      "Notes",
    ]);
    const tab = readTab([row(...HEADERS), line({ Notes: "Paint for the posters" })], EURO);
    expect(tab.header.kind).toBe("current");
    expect(tab.header.missing).toEqual([]);
    expect(tab.unreadable).toEqual([]);
    expect(tab.lines).toHaveLength(1);
    const l = tab.lines[0]!;
    expect(l).toMatchObject({
      sheetRow: 2,
      owedBy: "Spring Group",
      tab: OCT,
      row: 2,
      date: { day: 2, month: 10, year: 2026 },
      vendor: "Example Vendor",
      amountCents: 12000,
      repaidOn: "",
      repaidOnDate: null,
      repaidIn: "",
      withdrawn: null,
      notes: "Paint for the posters",
      state: "open",
    });
    expect(l.cells.Notes).toBe("Paint for the posters");
    expect(l.cells["Owed by"]).toBe("Spring Group");
  });

  it("finds columns by name, in any order", () => {
    const order = [
      "Notes",
      "Amount",
      "Owed by",
      "Withdrawn",
      "Tab",
      "Row",
      "Repaid in",
      "Date",
      "Vendor",
      "Repaid on",
    ] as const;
    const values: Record<string, string> = {
      Notes: "n",
      Amount: "€5.00",
      "Owed by": "Another Program",
      Withdrawn: "",
      Tab: OCT,
      Row: "7",
      "Repaid in": "",
      Date: "03.10.2026",
      Vendor: "Muster Print",
      "Repaid on": "",
    };
    const tab = readTab([row(...order), row(...order.map((h) => values[h]!))], EURO);
    expect(tab.lines[0]).toMatchObject({
      owedBy: "Another Program",
      row: 7,
      amountCents: 500,
      vendor: "Muster Print",
      notes: "n",
    });
  });

  it("reads the old header: Program for Owed by, no Withdrawn column, and says what is missing", () => {
    const old = ["Program", "Tab", "Row", "Date", "Vendor", "Amount", "Repaid on", "Repaid in", "Notes"];
    const tab = readTab(
      [row(...old), row("Spring Group", OCT, "2", "02.10.2026", "Example Vendor", "€120.00", "", "", "a note")],
      EURO,
    );
    expect(tab.header.kind).toBe("old");
    expect(tab.header.missing).toEqual(["Owed by", "Withdrawn"]);
    expect(tab.header.owedByAs).toBe("Program");
    expect(tab.lines[0]).toMatchObject({ owedBy: "Spring Group", withdrawn: null, state: "open", notes: "a note" });
    expect(tab.lines[0]!.cells.Withdrawn).toBe("");
  });

  it("reads a header with Owed by but no Withdrawn as old, missing Withdrawn only", () => {
    const h = HEADERS.filter((x) => x !== "Withdrawn");
    const tab = readTab([row(...h)], EURO);
    expect(tab.header).toMatchObject({ kind: "old", missing: ["Withdrawn"], owedByAs: "Owed by" });
  });

  it("reads a header with Program and Withdrawn as old, missing Owed by only", () => {
    const h = HEADERS.map((x) => (x === "Owed by" ? "Program" : x));
    const tab = readTab([row(...h)], EURO);
    expect(tab.header).toMatchObject({ kind: "old", missing: ["Owed by"], owedByAs: "Program" });
  });

  it("throws a HeaderNotFoundError when neither Owed by nor Program is there", () => {
    const h = HEADERS.filter((x) => x !== "Owed by");
    expect(() => readTab([row(...h)], EURO)).toThrow(HeaderNotFoundError);
  });

  it("throws when Withdrawn appears twice", () => {
    expect(() => readTab([row(...HEADERS, "Withdrawn")], EURO)).toThrow(/Withdrawn.*more than once/);
  });

  it("tells the three states", () => {
    const tab = readTab(
      [
        row(...HEADERS),
        line(),
        line({ "Repaid on": "20.10.2026", "Repaid in": `${OCT} row 9` }),
        line({ Withdrawn: "05.11.2026: Marked by mistake" }),
      ],
      EURO,
    );
    expect(tab.lines.map((l) => l.state)).toEqual(["open", "repaid", "withdrawn"]);
    expect(tab.lines[1]!.repaidOnDate).toEqual({ day: 20, month: 10, year: 2026 });
    expect(tab.lines[2]!.withdrawn).toEqual({ date: { day: 5, month: 11, year: 2026 }, reason: "Marked by mistake" });
    expect(tab.linesToCheck).toEqual([]);
  });

  it("reads a line with both Repaid on and Withdrawn as withdrawn, and lists it to check", () => {
    const tab = readTab(
      [
        row(...HEADERS),
        line({ "Repaid on": "20.10.2026", "Repaid in": `${OCT} row 9`, Withdrawn: "05.11.2026: Marked by mistake" }),
      ],
      EURO,
    );
    expect(tab.lines[0]!.state).toBe("withdrawn");
    expect(tab.linesToCheck).toEqual([{ sheetRow: 2, lineId: tab.lines[0]!.id, kind: "repaid and withdrawn" }]);
  });

  it("lists a Withdrawn cell that isn't DD.MM.YYYY: <reason> to check, and still reads the line as withdrawn", () => {
    const bad = ["05.11.2026", "Marked by mistake", "5.11.2026: typo", "31.02.2026: no such day", "05.11.2026:   "];
    const tab = readTab([row(...HEADERS), ...bad.map((w) => line({ Withdrawn: w }))], EURO);
    expect(tab.lines.map((l) => l.state)).toEqual(bad.map(() => "withdrawn"));
    expect(tab.lines.map((l) => l.withdrawn)).toEqual(bad.map(() => null));
    expect(tab.linesToCheck.map((c) => [c.sheetRow, c.kind])).toEqual(
      bad.map((_, i) => [i + 2, "withdrawn unreadable"]),
    );
  });

  it("reads the Withdrawn reason with its own colons and trims it", () => {
    const tab = readTab([row(...HEADERS), line({ Withdrawn: " 05.11.2026:  Wrong row: it was row 4 " })], EURO);
    expect(tab.lines[0]!.withdrawn).toEqual({
      date: { day: 5, month: 11, year: 2026 },
      reason: "Wrong row: it was row 4",
    });
  });

  it("reads a Withdrawn reason with its own colons when no space follows the date's colon", () => {
    const tab = readTab([row(...HEADERS), line({ Withdrawn: "05.11.2026:Moved: it was row 4" })], EURO);
    expect(tab.lines[0]!.withdrawn).toEqual({
      date: { day: 5, month: 11, year: 2026 },
      reason: "Moved: it was row 4",
    });
    expect(tab.linesToCheck).toEqual([]);
  });

  it("reads amounts through the program's money format", () => {
    const de = { moneyFormat: parseMoneyFormat("1.234,56 €")! };
    const tab = readTab([row(...HEADERS), line({ Amount: "2.222,22 €" })], de);
    expect(tab.lines[0]!.amountCents).toBe(222222);
    const inEuro = readTab([row(...HEADERS), line({ Amount: "2.222,22 €" })], EURO);
    expect(inEuro.lines).toEqual([]);
    expect(inEuro.unreadable).toEqual([{ sheetRow: 2, reason: 'Amount "2.222,22 €" is not an amount' }]);
  });

  it("reads a date entered as a date (a serial number)", () => {
    const dated = line();
    dated[3] = { text: "2026-10-02", links: [], chipUris: [], numberValue: 46297 };
    const tab = readTab([row(...HEADERS), dated], EURO);
    expect(tab.lines[0]!.date).toEqual({ day: 2, month: 10, year: 2026 });
  });

  it("skips empty rows and lists lines it can't read, with the reason", () => {
    const tab = readTab(
      [
        row(...HEADERS),
        row("", "", "", "", "", "", "", "", "", ""),
        line({ "Owed by": " " }),
        line({ Tab: "" }),
        line({ Row: "two" }),
        line({ Row: "0" }),
        line({ Date: "2.10.2026" }),
        line({ Amount: "lots" }),
        line(),
      ],
      EURO,
    );
    expect(tab.unreadable).toEqual([
      { sheetRow: 3, reason: "Owed by is empty" },
      { sheetRow: 4, reason: "Tab is empty" },
      { sheetRow: 5, reason: 'Row "two" is not a row number' },
      { sheetRow: 6, reason: 'Row "0" is not a row number' },
      { sheetRow: 7, reason: 'Date "2.10.2026" is not DD.MM.YYYY' },
      { sheetRow: 8, reason: 'Amount "lots" is not an amount' },
    ]);
    expect(tab.lines.map((l) => l.sheetRow)).toEqual([9]);
  });

  it("finds the header below a title row", () => {
    const tab = readTab([row("Reimbursements"), row(...HEADERS), line()], EURO);
    expect(tab.header.rowIndex).toBe(1);
    expect(tab.lines[0]!.sheetRow).toBe(3);
  });
});

describe("a line's ID", () => {
  const read = (l: CellInfo[], at = 0) =>
    readTab([row(...HEADERS), ...Array.from({ length: at }, () => row()), l], EURO).lines[0]!;

  it("gives back its sheet row", () => {
    expect(lineIdRow(read(line()).id)).toBe(2);
    expect(lineIdRow(read(line(), 5).id)).toBe(7);
  });

  it("is the same for the same cells at the same row", () => {
    expect(read(line()).id).toBe(read(line()).id);
  });

  it("changes when any of its cells changes", () => {
    const base = read(line()).id;
    for (const h of HEADERS) {
      const changed =
        h === "Row"
          ? "3"
          : h === "Amount"
            ? "€121.00"
            : h === "Date"
              ? "03.10.2026"
              : h === "Withdrawn"
                ? "05.11.2026: x"
                : `${h} changed`;
      expect(read(line({ [h]: changed })).id, h).not.toBe(base);
    }
  });

  it("changes when the line moves to another sheet row", () => {
    expect(read(line(), 1).id).not.toBe(read(line()).id);
  });

  it("reads as no row when it isn't an ID", () => {
    expect(lineIdRow("not an id")).toBeNull();
    expect(lineIdRow("")).toBeNull();
  });

  it("holds no cell text", () => {
    const id = read(line({ Vendor: "Example Vendor", Notes: "Spring Group paint" })).id;
    expect(Buffer.from(id, "base64url").toString()).not.toMatch(/Example|Spring/);
  });
});
