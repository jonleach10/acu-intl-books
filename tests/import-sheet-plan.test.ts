import { describe, expect, it } from "vitest";
import { toSheetsSerial, type CalendarDate } from "../src/shared/dates";
import type { CellInfo, ColumnValidation } from "../src/shared/google/sheets";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import type { SheetEntry } from "../src/tools/import-bank-statement/entries";
import { LEDGER_TAB, readLedger, type Ledger } from "../src/tools/import-bank-statement/ledger";
import {
  checkImport,
  planWrites,
  type PlannedRow,
  type PlanResult,
  type SheetPlan,
} from "../src/tools/import-bank-statement/sheet-plan";
import { cell, FakeSheets, headerRow, MONTH_HEADERS, sheetRow } from "./helpers/fake-import-sheets";

const SEP = "(9) September 2026";
const OCT = "(10) October 2026";
const NOV = "(11) November 2026";
const START: CalendarDate = { year: 2026, month: 9, day: 1 };
const NOW = new Date("2026-10-25T16:00:00.000Z");
/** The Template's headers: a month tab's seven, with Tag after Category. */
const TEMPLATE_HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];

function planned(date: string, cents: number, over: { fileIndex?: number; entry?: Partial<SheetEntry>; fp?: string } = {}): PlannedRow {
  const [day, month, year] = date.split(".").map(Number);
  const fileIndex = over.fileIndex ?? 0;
  const row = {
    line: fileIndex + 2,
    fileIndex,
    bookingDate: { year: year!, month: month!, day: day! },
    amountCents: cents,
    kind: "card",
    counterparty: "Somebody",
    identityText: `text ${date} ${cents} ${fileIndex}`,
    purchasedAt: null,
  } as BankRow;
  const entry: SheetEntry = {
    vendor: "Somebody",
    category: "",
    details: "",
    reference: "",
    rule: "—",
    aliasMatched: false,
    tags: [],
    flags: [],
    ...over.entry,
  };
  return { row, entry, fingerprint: over.fp ?? `fp-${date}-${cents}-${fileIndex}` };
}

/** A sheet with September and, unless told otherwise, a Template and no ledger. */
function world(opts: { oct?: boolean; template?: CellInfo[][] | null } = {}) {
  const sheets = new FakeSheets();
  sheets.addMonth(SEP, [sheetRow("03.09.2026", "Old", 3)]);
  if (opts.oct) sheets.addMonth(OCT, [sheetRow("01.10.2026", "Typed", 10), sheetRow("02.10.2026", "Typed", 20)]);
  if (opts.template !== null) sheets.addTab("Template", opts.template ?? [headerRow(TEMPLATE_HEADERS)], { hidden: true });
  return sheets;
}

async function plan(
  sheets: FakeSheets,
  rows: PlannedRow[],
  over: { ledger?: Ledger; start?: CalendarDate | null; validation?: Map<string, ColumnValidation> } = {},
): Promise<PlanResult> {
  const tabs = await sheets.listTabs();
  const grids = new Map<string, CellInfo[][]>();
  const validation = new Map<string, ColumnValidation>();
  for (const t of tabs) {
    grids.set(t.title, await sheets.readCells(t.title));
    validation.set(t.title, await sheets.readValidation(t.title));
  }
  return planWrites({
    rows,
    tabs,
    grids,
    validation: over.validation ?? validation,
    ledger: over.ledger ?? readLedger(null),
    start: over.start === undefined ? START : over.start,
    account: "DE00123456780000000000",
    source: "DE…0000_x.csv",
    importedAt: NOW,
  });
}

async function planOk(sheets: FakeSheets, rows: PlannedRow[], over: Parameters<typeof plan>[2] = {}): Promise<SheetPlan> {
  const result = await plan(sheets, rows, over);
  if ("fatal" in result) throw new Error(`fatal: ${result.fatal}`);
  return result.plan;
}

const fatalOf = async (sheets: FakeSheets, rows: PlannedRow[]) => {
  const result = await plan(sheets, rows);
  return "fatal" in result ? result.fatal : null;
};

const kinds = (requests: SheetPlan["requests"]) => requests.map((r) => Object.keys(r)[0]);

describe("planWrites: splitting and order", () => {
  it("splits the rows by booking date into month tabs, oldest tab first", async () => {
    const p = await planOk(world({ oct: true }), [planned("05.10.2026", -100, { fileIndex: 0 }), planned("04.09.2026", -200, { fileIndex: 1 })]);
    expect(p.tabs.map((t) => [t.title, t.rows.length])).toEqual([[SEP, 1], [OCT, 1]]);
  });

  it("orders rows oldest first, and same-date rows in reverse file order", async () => {
    const rows = [
      planned("07.10.2026", -1, { fileIndex: 0 }),
      planned("05.10.2026", -2, { fileIndex: 1 }),
      planned("05.10.2026", -3, { fileIndex: 2 }),
      planned("05.10.2026", -4, { fileIndex: 3 }),
    ];
    const p = await planOk(world({ oct: true }), rows);
    expect(p.tabs[0]!.rows.map((r) => r.row.amountCents)).toEqual([-4, -3, -2, -1]);
  });

  it("is fatal for a row whose year matches no month tab", async () => {
    expect(await fatalOf(world(), [planned("05.01.2027", -100)])).toMatch(/2027.*2026.*new year/);
  });

  it("is fatal for a new ledger without a start date", async () => {
    expect(await plan(world(), [planned("04.09.2026", -100)], { start: null })).toEqual({
      fatal: "A new import ledger needs a start date.",
      refusal: "no-record",
    });
  });
});

describe("planWrites: new tabs", () => {
  it("duplicates Template, unhides the copy, then appends, with a fresh sheet ID", async () => {
    const sheets = world();
    const p = await planOk(sheets, [planned("05.10.2026", -100)]);
    const tab = p.tabs[0]!;
    expect(tab.isNew).toBe(true);
    const templateId = sheets.tab("Template").sheetId;
    const used = sheets.tabs.map((t) => t.sheetId);

    const tabRequests = p.requests.filter((r) => !r.addSheet && !(r.updateCells && r.updateCells.start?.sheetId !== tab.sheetId));
    expect(kinds(tabRequests.slice(0, 3))).toEqual(["duplicateSheet", "updateSheetProperties", "appendCells"]);
    expect(tabRequests[0]!.duplicateSheet).toMatchObject({ sourceSheetId: templateId, newSheetId: tab.sheetId, newSheetName: OCT });
    expect(used).not.toContain(tab.sheetId);
    expect(tabRequests[1]!.updateSheetProperties).toEqual({ properties: { sheetId: tab.sheetId, hidden: false }, fields: "hidden" });
    expect(tabRequests[2]!.appendCells!.sheetId).toBe(tab.sheetId);
  });

  it("places a new tab after the latest earlier month, else before the earliest later one", async () => {
    const sheets = new FakeSheets();
    sheets.addMonth("(7) July 2026");
    sheets.addTab("Notes", [headerRow()]);
    sheets.addMonth("(9) September 2026");
    sheets.addTab("Template", [headerRow(TEMPLATE_HEADERS)], { hidden: true });
    const p = await planOk(sheets, [planned("05.08.2026", -1), planned("05.06.2026", -2)]);
    const dup = (title: string) => p.requests.find((r) => r.duplicateSheet?.newSheetName === title)!.duplicateSheet!;
    expect(p.tabs.map((t) => t.title)).toEqual(["(6) June 2026", "(8) August 2026"]);
    expect(dup("(6) June 2026").insertSheetIndex).toBe(0); // before July, the earliest later month
    expect(dup("(8) August 2026").insertSheetIndex).toBe(2); // July has moved to 1, so after it is 2
  });

  it("places two new tabs of one run in order", async () => {
    const sheets = world();
    const p = await planOk(sheets, [planned("05.11.2026", -1), planned("05.10.2026", -2)]);
    const index = (title: string) => p.requests.find((r) => r.duplicateSheet?.newSheetName === title)!.duplicateSheet!.insertSheetIndex;
    expect(index(OCT)).toBe(1);
    expect(index(NOV)).toBe(2);
  });

  it("starts the first row after the Template's header", async () => {
    const p = await planOk(world(), [planned("05.10.2026", -100)]);
    expect(p.tabs[0]!.startRow).toBe(1);
  });
});

describe("planWrites: the Template", () => {
  const fatal = (template: CellInfo[][] | null) => fatalOf(world({ template }), [planned("05.10.2026", -100)]);

  it("is fatal when a new tab is needed and Template is missing, lacks one of its eight headers, or holds data rows", async () => {
    expect(await fatal(null)).toMatch(/Template/);
    expect(await fatal([headerRow(TEMPLATE_HEADERS.filter((h) => h !== "Reference"))])).toMatch(/Template/);
    expect(await fatal([headerRow(TEMPLATE_HEADERS), sheetRow("01.10.2026", "x", 1)])).toMatch(/Template.*data/);
  });

  it("is fatal when a new tab is needed and Template has no Tag header, naming all eight headers", async () => {
    expect(await fatal([headerRow(MONTH_HEADERS)])).toBe(
      'The "Template" tab does not have the headers Date, Vendor, Amount, Category, Tag, Details, Receipt, Reference. See the README (Month tabs and the Template tab) for how to make it.',
    );
  });

  it("makes the new tab from a Template with Tag, and writes the tag", async () => {
    const p = await planOk(world(), [planned("05.10.2026", -100, { entry: { tags: ["Book club"] } })]);
    expect(p.tabs[0]).toMatchObject({ title: OCT, isNew: true, hasTag: true });
    expect(p.expected.tabs[0]!.columns.Tag).toBe(4);
  });

  it("checks only that Tag is there, not where it sits", async () => {
    const tagLast = [...MONTH_HEADERS, "Tag"];
    const p = await planOk(world({ template: [headerRow(tagLast)] }), [planned("05.10.2026", -100)]);
    expect(p.expected.tabs[0]!.columns.Tag).toBe(7);
  });

  it("is not looked at when every row lands in an existing tab", async () => {
    expect(await fatalOf(world({ oct: true, template: null }), [planned("05.10.2026", -100)])).toBeNull();
    expect(await fatalOf(world({ oct: true, template: [headerRow(MONTH_HEADERS)] }), [planned("05.10.2026", -100)])).toBeNull();
  });
});

describe("planWrites: the Reference header", () => {
  const sixHeaders = (extra: string[] = []) => [cell("Date"), cell("Vendor"), cell("Amount"), cell("Category"), cell("Details"), cell("Receipt"), ...extra.map((e) => cell(e))];

  it("adds a missing Reference header when the cell right of Receipt is empty", async () => {
    const sheets = new FakeSheets();
    sheets.addTab(OCT, [sixHeaders(), sheetRow("01.10.2026", "Typed", 10).slice(0, 6)]);
    const p = await planOk(sheets, [planned("05.10.2026", -100)]);
    expect(p.tabs[0]!.headerFixed).toBe(true);
    expect(p.requests.find((r) => r.updateCells?.start?.columnIndex === 6)!.updateCells).toMatchObject({
      start: { sheetId: sheets.tab(OCT).sheetId, rowIndex: 0, columnIndex: 6 },
      rows: [{ values: [{ userEnteredValue: { stringValue: "Reference" } }] }],
    });
    expect(kinds(p.requests)).toContain("appendCells");
  });

  it("is fatal when that cell holds a value", async () => {
    const sheets = new FakeSheets();
    sheets.addTab(OCT, [sixHeaders(["Notes"])]);
    expect(await fatalOf(sheets, [planned("05.10.2026", -100)])).toMatch(/Reference/);
  });

  it("is fatal when a basic header is missing", async () => {
    const sheets = new FakeSheets();
    sheets.addTab(OCT, [[cell("Date"), cell("Vendor")]]);
    expect(await fatalOf(sheets, [planned("05.10.2026", -100)])).toMatch(/OCT|October/);
  });

  it("leaves a tab alone when Reference is already there", async () => {
    const p = await planOk(world({ oct: true }), [planned("05.10.2026", -100)]);
    expect(p.tabs[0]!.headerFixed).toBe(false);
  });
});

describe("planWrites: cells", () => {
  it("writes the date as a serial with dd.mm.yyyy, the amount as a positive number with the € format, and text as strings", async () => {
    const p = await planOk(
      world({ oct: true }),
      [planned("13.10.2026", -3760, { entry: { vendor: "Cloud", category: "Groceries", details: "47.00 USD @ 1.2500", reference: "302-0000000-0000001" } })],
    );
    const values = p.requests.find((r) => r.appendCells)!.appendCells!.rows![0]!.values!;
    expect(values).toEqual([
      { userEnteredValue: { numberValue: toSheetsSerial({ year: 2026, month: 10, day: 13 }) }, userEnteredFormat: { numberFormat: { type: "DATE", pattern: "dd.mm.yyyy" } } },
      { userEnteredValue: { stringValue: "Cloud" } },
      { userEnteredValue: { numberValue: 37.6 }, userEnteredFormat: { numberFormat: { type: "CURRENCY", pattern: '"€"#,##0.00' } } },
      { userEnteredValue: { stringValue: "Groceries" } },
      { userEnteredValue: { stringValue: "47.00 USD @ 1.2500" } },
      {},
      { userEnteredValue: { stringValue: "302-0000000-0000001" } },
    ]);
    expect(p.requests.find((r) => r.appendCells)!.appendCells!.fields).toBe("userEnteredValue,userEnteredFormat.numberFormat");
  });

  it("writes a credit as a positive amount too", async () => {
    const p = await planOk(world({ oct: true }), [planned("05.10.2026", 12000)]);
    expect(p.requests.find((r) => r.appendCells)!.appendCells!.rows![0]!.values![2]!.userEnteredValue).toEqual({ numberValue: 120 });
  });
});

describe("planWrites: where rows land", () => {
  it("predicts the start row as the last non-empty row plus one", async () => {
    const sheets = world({ oct: true });
    sheets.tab(OCT).grid.push([], [], [cell("")], []); // blank rows after the data do not count
    const p = await planOk(sheets, [planned("05.10.2026", -100), planned("06.10.2026", -200)]);
    expect(p.tabs[0]!.startRow).toBe(3);
  });

  it("counts a value in any column as data", async () => {
    const sheets = world({ oct: true });
    sheets.tab(OCT).grid.push([], [cell(""), cell(""), cell(""), cell(""), cell("a note")]);
    const p = await planOk(sheets, [planned("05.10.2026", -100)]);
    expect(p.tabs[0]!.startRow).toBe(5);
  });

  it("flags a row older than the tab's last dated row, but still imports it", async () => {
    const p = await planOk(world({ oct: true }), [planned("01.10.2026", -100), planned("02.10.2026", -200), planned("03.10.2026", -300)]);
    expect(p.review.filter((r) => r.kind === "out-of-order")).toHaveLength(1);
    expect(p.review.find((r) => r.kind === "out-of-order")!.text).toContain(OCT);
    expect(p.tabs[0]!.rows).toHaveLength(3);
  });

  it("flags nothing for a new tab", async () => {
    const p = await planOk(world(), [planned("05.10.2026", -100)]);
    expect(p.review.filter((r) => r.kind === "out-of-order")).toEqual([]);
  });

  it("reports appended rows that fall outside the tab's Category dropdown range", async () => {
    const sheets = world({ oct: true });
    const narrow = { options: ["PAYMENT"], ranges: [{ startRow: 1, endRow: 4 }] };
    const validation = new Map([[OCT, narrow]]);
    const p = await planOk(sheets, [planned("05.10.2026", -100), planned("06.10.2026", -200)], { validation });
    const item = p.review.find((r) => r.kind === "outside-validation")!;
    expect(item.text).toContain(OCT);
    expect(item.text).toContain("row 5");
  });

  it("reports nothing when every appended row is inside the dropdown range", async () => {
    const p = await planOk(world({ oct: true }), [planned("05.10.2026", -100)]);
    expect(p.review.filter((r) => r.kind === "outside-validation")).toEqual([]);
  });
});

describe("planWrites: possible hand-entered duplicates", () => {
  it("flags a new row when the tab holds more rows with its date and amount than the ledger does", async () => {
    const sheets = world({ oct: true }); // holds 01.10 €10.00 and 02.10 €20.00, typed by hand
    const p = await planOk(sheets, [planned("02.10.2026", -2000), planned("03.10.2026", -2000)]);
    const dups = p.review.filter((r) => r.kind === "possible-duplicate");
    expect(dups).toHaveLength(1);
    expect(dups[0]!.text).toContain("02.10.2026");
  });

  it("does not flag it when the ledger accounts for the tab's rows", async () => {
    const sheets = world({ oct: true });
    const ledger = readLedger([
      [cell("Imports start"), cell("01.09.2026")],
      [cell("Account"), cell("…0000")],
      [],
      ["Fingerprint", "Booking date", "Amount", "Vendor", "Tab", "Imported at", "Source"].map((t) => cell(t)),
      [cell("aa"), cell("02.10.2026"), cell("-20", -20), cell("V"), cell(OCT)],
    ]);
    const p = await planOk(sheets, [planned("02.10.2026", -2000)], { ledger });
    expect(p.review.filter((r) => r.kind === "possible-duplicate")).toEqual([]);
  });
});

describe("planWrites: the ledger", () => {
  it("creates the hidden ledger tab first and appends one ledger row per imported row", async () => {
    const sheets = world({ oct: true });
    const p = await planOk(sheets, [planned("05.10.2026", -100), planned("06.10.2026", -200)]);
    expect(p.ledgerIsNew).toBe(true);
    expect(p.requests[0]!.addSheet!.properties).toMatchObject({ title: LEDGER_TAB, hidden: true });
    expect(p.requests[1]!.updateCells!.rows).toHaveLength(4);
    const last = p.requests.at(-1)!.appendCells!;
    expect(last.sheetId).toBe(p.requests[0]!.addSheet!.properties!.sheetId);
    expect(last.rows).toHaveLength(2);
  });

  it("only appends to an existing ledger", async () => {
    const sheets = world({ oct: true });
    const ledgerCells = [
      [cell("Imports start"), cell("01.09.2026")],
      [cell("Account"), cell("…0000")],
      [],
      ["Fingerprint", "Booking date", "Amount", "Vendor", "Tab", "Imported at", "Source", "Purchased"].map((t) => cell(t)),
    ];
    sheets.addTab(LEDGER_TAB, ledgerCells, { hidden: true });
    const p = await planOk(sheets, [planned("05.10.2026", -100)], { ledger: readLedger(ledgerCells), start: null });
    expect(p.ledgerIsNew).toBe(false);
    expect(kinds(p.requests)).not.toContain("addSheet");
    expect(p.requests.at(-1)!.appendCells!.sheetId).toBe(sheets.tab(LEDGER_TAB).sheetId);
  });
});

describe("planWrites: the Tag column", () => {
  const TAG_HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];
  /** A sheetRow with an empty Tag cell after Category. */
  const tagged = (r: CellInfo[], tag = ""): CellInfo[] => [...r.slice(0, 4), cell(tag), ...r.slice(4)];
  const tagWorld = () => {
    const sheets = new FakeSheets();
    sheets.addTab(OCT, [headerRow(TAG_HEADERS), tagged(sheetRow("01.10.2026", "Typed", 10), "Book club")]);
    sheets.addTab("Template", [headerRow(TAG_HEADERS)], { hidden: true });
    return sheets;
  };
  const rowsOf = (sheets: FakeSheets, title: string) => sheets.tab(title).grid.map((r) => r.map((c) => c.text));
  const withTags = (date: string, tags: string[]) => planned(date, -100, { entry: { vendor: "Bus", tags } });

  async function checkAfter(sheets: FakeSheets, p: SheetPlan) {
    await sheets.batchUpdate(p.requests);
    const tabs = await sheets.listTabs();
    const grids = new Map<string, CellInfo[][]>();
    for (const t of tabs) grids.set(t.title, await sheets.readCells(t.title));
    return checkImport(p.expected, { tabs, grids });
  }

  it("writes the tags, joined with a comma, into the Tag column of an existing tab and never touches earlier rows", async () => {
    const sheets = tagWorld();
    const p = await planOk(sheets, [withTags("05.10.2026", ["Field trips", "Book club"]), withTags("06.10.2026", [])]);
    expect(await checkAfter(sheets, p)).toEqual([]);
    const grid = rowsOf(sheets, OCT);
    expect(grid[1]![4]).toBe("Book club"); // the hand-entered tag stays
    expect(grid[2]).toEqual(["05.10.2026", "Bus", "€1.00", "", "Field trips, Book club", "", "", ""]);
    expect(grid[3]![4]).toBe("");
    expect(p.review.filter((r) => r.kind === "no-tag-column")).toEqual([]);
  });

  it("writes the tags into a new tab copied from a Template that has the column", async () => {
    const sheets = tagWorld();
    const p = await planOk(sheets, [withTags("05.11.2026", ["Book club"])]);
    expect(p.tabs[0]!.isNew).toBe(true);
    expect(await checkAfter(sheets, p)).toEqual([]);
    expect(rowsOf(sheets, NOV)[1]![4]).toBe("Book club");
  });

  it("gives a tab without a Tag column no tag, and lists the tab", async () => {
    const sheets = world({ oct: true });
    const p = await planOk(sheets, [withTags("05.10.2026", ["Book club"]), withTags("06.10.2026", ["Book club"])]);
    expect(await checkAfter(sheets, p)).toEqual([]);
    expect(rowsOf(sheets, OCT)[3]).toEqual(["05.10.2026", "Bus", "€1.00", "", "", "", ""]);
    const items = p.review.filter((r) => r.kind === "no-tag-column");
    expect(items).toHaveLength(1);
    expect(items[0]!.text).toContain(OCT);
    expect(items[0]!.text).toMatch(/2 rows/);
  });

  it("does not list a tab without a Tag column when no row has a tag", async () => {
    const p = await planOk(world({ oct: true }), [withTags("05.10.2026", [])]);
    expect(p.review.filter((r) => r.kind === "no-tag-column")).toEqual([]);
  });

  it("checkImport finds a wrong Tag", async () => {
    const sheets = tagWorld();
    const p = await planOk(sheets, [withTags("05.10.2026", ["Book club"])]);
    sheets.afterWrite = (s) => {
      s.tab(OCT).grid[2]![4] = cell("Field trips");
    };
    const problems = await checkAfter(sheets, p);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/Tag: expected "Book club", found "Field trips"/);
  });
});

describe("checkImport", () => {
  async function applied(rows: PlannedRow[], tweak: (sheets: FakeSheets) => void = () => {}) {
    const sheets = world({ oct: true });
    const p = await planOk(sheets, rows);
    tweak(sheets);
    await sheets.batchUpdate(p.requests);
    return { sheets, p };
  }

  async function check(sheets: FakeSheets, p: SheetPlan, tweak: (sheets: FakeSheets) => void = () => {}) {
    tweak(sheets);
    const tabs = await sheets.listTabs();
    const grids = new Map<string, CellInfo[][]>();
    for (const t of tabs) grids.set(t.title, await sheets.readCells(t.title));
    return checkImport(p.expected, { tabs, grids });
  }

  const rows = () => [planned("05.10.2026", -100, { entry: { vendor: "A", details: "d" } }), planned("06.10.2026", -200, { entry: { vendor: "B" } })];

  it("passes on the expected grid", async () => {
    const { sheets, p } = await applied(rows());
    expect(await check(sheets, p)).toEqual([]);
  });

  it("passes for new tabs, too", async () => {
    const sheets = world();
    const p = await planOk(sheets, rows());
    await sheets.batchUpdate(p.requests);
    expect(await check(sheets, p)).toEqual([]);
  });

  it("reports a changed row", async () => {
    const { sheets, p } = await applied(rows());
    const problems = await check(sheets, p, (s) => {
      s.tab(OCT).grid[3]![1] = cell("Changed");
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/October 2026 row 4.*Vendor/);
  });

  it("reports a missing row", async () => {
    const { sheets, p } = await applied(rows());
    const problems = await check(sheets, p, (s) => {
      s.tab(OCT).grid.pop();
    });
    expect(problems.some((x) => /row 5.*missing/.test(x))).toBe(true);
  });

  it("reports rows that landed lower than predicted", async () => {
    const { sheets, p } = await applied(rows(), (s) => {
      s.tab(OCT).grid.push([cell("07.10.2026"), cell("Typed in between")]);
    });
    const problems = await check(sheets, p);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/shifted|landed/);
  });

  it("reports ledger rows that are missing", async () => {
    const { sheets, p } = await applied(rows());
    const problems = await check(sheets, p, (s) => {
      s.tab(LEDGER_TAB).grid.pop();
    });
    expect(problems.some((x) => x.includes(LEDGER_TAB) && /missing/.test(x))).toBe(true);
  });

  it("reports a new tab that is still hidden, and a ledger that is visible", async () => {
    const sheets = world();
    const p = await planOk(sheets, rows());
    await sheets.batchUpdate(p.requests);
    const problems = await check(sheets, p, (s) => {
      s.tab(OCT).hidden = true;
      s.tab(LEDGER_TAB).hidden = false;
    });
    expect(problems.some((x) => x.includes(OCT) && /hidden/.test(x))).toBe(true);
    expect(problems.some((x) => x.includes(LEDGER_TAB) && /visible|hidden/.test(x))).toBe(true);
  });

  it("reports a header fix that did not land", async () => {
    const sheets = new FakeSheets();
    sheets.addTab(OCT, [[cell("Date"), cell("Vendor"), cell("Amount"), cell("Category"), cell("Details"), cell("Receipt")]]);
    const p = await planOk(sheets, [planned("05.10.2026", -100)]);
    await sheets.batchUpdate(p.requests);
    expect(await check(sheets, p)).toEqual([]);
    const problems = await check(sheets, p, (s) => {
      s.tab(OCT).grid[0]![6] = cell("");
    });
    expect(problems.some((x) => /Reference/.test(x))).toBe(true);
  });
});
