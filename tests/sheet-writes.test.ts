import { describe, expect, it } from "vitest";
import { toSheetsSerial } from "../src/shared/dates";
import { EMPTY_CELL, type CellInfo, type CellWrite } from "../src/shared/google/sheets";
import type { SheetRow } from "../src/tools/amazon-receipts/match";
import {
  checkTabWrites,
  detailsNote,
  driveFileUrl,
  HOUSE_ITEMS,
  planTabWrites,
  writeSheetUpdates,
  type RowOutcome,
  type RowToWrite,
  type SheetsPort,
} from "../src/tools/amazon-receipts/sheet-writes";

// Synthetic data only. Columns are Date, Vendor, Amount, Category, Details, Receipt (0 to 5).
const HEADER = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"];
const RECEIPT = 5;
const CATEGORY = 3;
const DETAILS = 4;
const JUNE = "(6) June 2026";
const JULY = "(7) July 2026";
const ORDER = "302-0000000-0000001";

function cell(text: string, extra: Partial<CellInfo> = {}): CellInfo {
  return { ...EMPTY_CELL, text, ...extra };
}

function chipCell(fileId: string): CellInfo {
  return cell("@", { chipUris: [driveFileUrl(fileId)] });
}

function headerRow(names: readonly string[] = HEADER): CellInfo[] {
  return names.map((n) => cell(n));
}

function gridRow(o: { date?: CellInfo; vendor?: string; amount?: string; category?: string; details?: string; receipt?: CellInfo } = {}): CellInfo[] {
  return [
    o.date ?? cell("16.06.2026"),
    cell(o.vendor ?? "Amazon"),
    cell(o.amount ?? "€83.16"),
    cell(o.category ?? ""),
    cell(o.details ?? ""),
    o.receipt ?? EMPTY_CELL,
  ];
}

/** Header at row 0, so the first data row is row 1. */
function grid(...rows: CellInfo[][]): CellInfo[][] {
  return [headerRow(), ...rows];
}

function sheetRow(o: Partial<SheetRow> = {}): SheetRow {
  return {
    tab: o.tab ?? JUNE,
    rowIndex: o.rowIndex ?? 1,
    tabYear: 2026,
    tabMonth: 6,
    date: o.date === undefined ? { year: 2026, month: 6, day: 16 } : o.date,
    amountCents: o.amountCents ?? 8316,
    category: o.category ?? "",
    hasReceipt: o.hasReceipt ?? false,
    orderId: null,
  };
}

function toWrite(
  o: { row?: Partial<SheetRow>; id?: string; name?: string; note?: string | null; vendor?: string; category?: string | null } = {},
): RowToWrite {
  return {
    row: sheetRow(o.row),
    vendor: o.vendor ?? "Amazon",
    category: o.category === undefined ? HOUSE_ITEMS : o.category,
    file: { id: o.id ?? "f1", name: o.name ?? "Amazon_€83.16_16.06.2026.pdf" },
    note: o.note === undefined ? null : o.note,
  };
}

function chipWrite(row: number, id = "f1"): CellWrite {
  return { row, col: RECEIPT, value: { kind: "fileChip", uri: driveFileUrl(id) } };
}

function textWrite(row: number, col: number, text: string): CellWrite {
  return { row, col, value: { kind: "text", text } };
}

function filled(outcome: RowOutcome | undefined) {
  if (outcome?.status !== "filled") throw new Error(`Expected a filled outcome, got ${JSON.stringify(outcome)}`);
  return outcome;
}

function skipped(outcome: RowOutcome | undefined) {
  if (outcome?.status !== "skipped") throw new Error(`Expected a skipped outcome, got ${JSON.stringify(outcome)}`);
  return outcome;
}

describe("driveFileUrl", () => {
  it("builds the plain view URL", () => {
    expect(driveFileUrl("abc123")).toBe("https://drive.google.com/file/d/abc123/view");
  });
});

describe("detailsNote", () => {
  it("gives the refund note for a refund fallback", () => {
    expect(detailsNote({ flag: "refund-fallback", shared: null })).toBe("Refund – original invoice attached");
  });

  it("names the charge count and order for a shared invoice", () => {
    expect(detailsNote({ flag: null, shared: { charges: 4, orderId: ORDER } })).toBe(`1 invoice covers 4 charges · order ${ORDER}`);
  });

  it("flags a missing seller invoice", () => {
    expect(detailsNote({ flag: "no-seller-invoice", shared: null })).toBe("No seller invoice – Amazon order summary attached");
  });

  it("joins the no-seller-invoice and shared notes with a semicolon", () => {
    expect(detailsNote({ flag: "no-seller-invoice", shared: { charges: 2, orderId: ORDER } })).toBe(
      `No seller invoice – Amazon order summary attached; 1 invoice covers 2 charges · order ${ORDER}`,
    );
  });

  it("gives only the refund note when a refund fallback is also shared", () => {
    expect(detailsNote({ flag: "refund-fallback", shared: { charges: 3, orderId: ORDER } })).toBe("Refund – original invoice attached");
  });

  it("gives no shared note for one charge, and null for an ordinary row", () => {
    expect(detailsNote({ flag: null, shared: { charges: 1, orderId: ORDER } })).toBeNull();
    expect(detailsNote({ flag: null, shared: null })).toBeNull();
  });

  it("gives the items note alone for an ordinary row, and none when it is null or absent", () => {
    expect(detailsNote({ flag: null, shared: null, items: "Items: Lampe 33.33" })).toBe("Items: Lampe 33.33");
    expect(detailsNote({ flag: null, shared: null, items: null })).toBeNull();
  });

  it("puts the items note after the other notes", () => {
    expect(detailsNote({ flag: "no-seller-invoice", shared: null, items: "Items: Lampe 33.33" })).toBe(
      "No seller invoice – Amazon order summary attached; Items: Lampe 33.33",
    );
    expect(detailsNote({ flag: "refund-fallback", shared: null, items: "Items: Lampe 33.33" })).toBe("Refund – original invoice attached; Items: Lampe 33.33");
  });
});

describe("planTabWrites: what is written", () => {
  it("gives an ordinary purchase a chip and House Items, and no Details write", () => {
    const { writes, outcomes } = planTabWrites([toWrite()], grid(gridRow()), "chip");
    expect(writes).toEqual([chipWrite(1), textWrite(1, CATEGORY, HOUSE_ITEMS)]);
    expect(filled(outcomes[0])).toMatchObject({ receipt: "chip", categorySet: true, noteSet: null, noteNotWritten: null });
  });

  it("leaves a filled Category alone", () => {
    const { writes, outcomes } = planTabWrites([toWrite({ row: { category: "Food/Drinks" } })], grid(gridRow({ category: "Food/Drinks" })), "chip");
    expect(writes).toEqual([chipWrite(1)]);
    expect(filled(outcomes[0]).categorySet).toBe(false);
  });

  it("gives a refund a chip and no Category write", () => {
    const { writes, outcomes } = planTabWrites([toWrite({ row: { category: "Refund" } })], grid(gridRow({ category: "Refund" })), "chip");
    expect(writes).toEqual([chipWrite(1)]);
    expect(filled(outcomes[0]).categorySet).toBe(false);
  });

  it("gives a refund-fallback row the refund note in Details", () => {
    const note = "Refund – original invoice attached";
    const { writes, outcomes } = planTabWrites([toWrite({ row: { category: "Refund" }, note })], grid(gridRow({ category: "Refund" })), "chip");
    expect(writes).toEqual([chipWrite(1), textWrite(1, DETAILS, note)]);
    expect(filled(outcomes[0]).noteSet).toBe(note);
  });

  it("fills the row without the note when Details is already filled", () => {
    const note = "No seller invoice – Amazon order summary attached";
    const { writes, outcomes } = planTabWrites([toWrite({ note })], grid(gridRow({ category: "House Items", details: "Gift for Anna" })), "chip");
    expect(writes).toEqual([chipWrite(1)]);
    expect(filled(outcomes[0])).toMatchObject({ noteSet: null, noteNotWritten: { note, found: "Gift for Anna" } });
  });

  it("gives two rows that share an invoice a chip each to the same file, and the shared note", () => {
    const note = `1 invoice covers 2 charges · order ${ORDER}`;
    const rows = [toWrite({ row: { rowIndex: 1 }, note }), toWrite({ row: { rowIndex: 2 }, note })];
    const { writes } = planTabWrites(rows, grid(gridRow({ category: "House Items" }), gridRow({ category: "House Items" })), "chip");
    expect(writes).toEqual([chipWrite(1), textWrite(1, DETAILS, note), chipWrite(2), textWrite(2, DETAILS, note)]);
  });

  it("gives a non-Amazon vendor a chip only, and re-checks that vendor's name", () => {
    const row = gridRow({ vendor: "Kaufmuster" });
    const { writes, outcomes } = planTabWrites([toWrite({ vendor: "Kaufmuster", category: null })], grid(row), "chip");
    expect(writes).toEqual([chipWrite(1)]);
    expect(filled(outcomes[0]).categorySet).toBe(false);

    const other = planTabWrites([toWrite({ vendor: "Kaufmuster", category: null })], grid(gridRow({ vendor: "Discounto" })), "chip");
    expect(skipped(other.outcomes[0]).reason).toBe("row-changed");
  });

  it("still writes exactly the Receipt when nothing else is needed", () => {
    const { writes } = planTabWrites([toWrite()], grid(gridRow({ category: "Food/Drinks" })), "chip");
    expect(writes).toEqual([chipWrite(1)]);
  });

  it("writes a hyperlink with the file name as the label in hyperlink style", () => {
    const { writes, outcomes } = planTabWrites([toWrite({ name: "Amazon_€83.16_16.06.2026.pdf" })], grid(gridRow({ category: "x" })), "hyperlink");
    expect(writes).toEqual([
      { row: 1, col: RECEIPT, value: { kind: "hyperlink", url: driveFileUrl("f1"), label: "Amazon_€83.16_16.06.2026.pdf" } },
    ]);
    expect(filled(outcomes[0]).receipt).toBe("hyperlink");
  });

  it("finds the header when the columns are in another order under a title row", () => {
    const order = ["Receipt", "Details", "Category", "Amount", "Vendor", "Date"];
    const cells = [
      [cell("Household 2026"), EMPTY_CELL, EMPTY_CELL, EMPTY_CELL, EMPTY_CELL, EMPTY_CELL],
      headerRow(order),
      [EMPTY_CELL, EMPTY_CELL, EMPTY_CELL, cell("€83.16"), cell("Amazon"), cell("16.06.2026")],
    ];
    const { writes } = planTabWrites([toWrite({ row: { rowIndex: 2 } })], cells, "chip");
    expect(writes).toEqual([
      { row: 2, col: 0, value: { kind: "fileChip", uri: driveFileUrl("f1") } },
      textWrite(2, 2, HOUSE_ITEMS),
    ]);
  });

  it("orders the writes by row, then Receipt, Category, Details", () => {
    const note = "Refund – original invoice attached";
    const rows = [toWrite({ row: { rowIndex: 2 }, note }), toWrite({ row: { rowIndex: 1 } })];
    const { writes } = planTabWrites(rows, grid(gridRow(), gridRow()), "chip");
    expect(writes.map((w) => [w.row, w.col])).toEqual([
      [1, RECEIPT],
      [1, CATEGORY],
      [2, RECEIPT],
      [2, CATEGORY],
      [2, DETAILS],
    ]);
  });
});

describe("planTabWrites: checks against the fresh read", () => {
  it("skips a row whose Receipt was filled since, writing nothing else for it", () => {
    const { writes, outcomes } = planTabWrites([toWrite({ note: "A note" })], grid(gridRow({ receipt: cell("Amazon_€83.16_16.06.2026.pdf") })), "chip");
    expect(writes).toEqual([]);
    expect(skipped(outcomes[0])).toMatchObject({ reason: "receipt-filled", found: "Amazon_€83.16_16.06.2026.pdf" });
  });

  it("drops only the Category write when Category was filled since the match", () => {
    const { writes, outcomes } = planTabWrites([toWrite({ row: { category: "" } })], grid(gridRow({ category: "Food/Drinks" })), "chip");
    expect(writes).toEqual([chipWrite(1)]);
    expect(filled(outcomes[0]).categorySet).toBe(false);
  });

  it("skips a row whose date, amount or vendor differs, as when a row was inserted above", () => {
    const changed = [gridRow({ date: cell("17.06.2026") }), gridRow({ amount: "€12.00" }), gridRow({ vendor: "Discounto" })];
    for (const row of changed) {
      const { writes, outcomes } = planTabWrites([toWrite()], grid(row), "chip");
      expect(writes).toEqual([]);
      expect(skipped(outcomes[0]).reason).toBe("row-changed");
    }
  });

  it("skips a row that is past the end of the tab", () => {
    const { outcomes } = planTabWrites([toWrite({ row: { rowIndex: 9 } })], grid(gridRow()), "chip");
    expect(skipped(outcomes[0]).reason).toBe("row-changed");
  });

  it("skips a purchase that has become a refund", () => {
    const { writes, outcomes } = planTabWrites([toWrite({ row: { category: "" } })], grid(gridRow({ category: "Refund" })), "chip");
    expect(writes).toEqual([]);
    expect(skipped(outcomes[0]).reason).toBe("row-changed");
  });

  it("matches a date stored as a serial number", () => {
    const serial = cell("June 16", { numberValue: toSheetsSerial({ year: 2026, month: 6, day: 16 }) });
    const { outcomes } = planTabWrites([toWrite()], grid(gridRow({ date: serial })), "chip");
    expect(outcomes[0]?.status).toBe("filled");
  });

  it("throws on a row that already has a receipt, a duplicate tab and row, and an empty note", () => {
    const cells = grid(gridRow());
    expect(() => planTabWrites([toWrite({ row: { hasReceipt: true } })], cells, "chip")).toThrow();
    expect(() => planTabWrites([toWrite(), toWrite()], cells, "chip")).toThrow();
    expect(() => planTabWrites([toWrite({ note: "" })], cells, "chip")).toThrow();
  });
});

describe("checkTabWrites", () => {
  const plan = () => planTabWrites([toWrite({ note: "A note" })], grid(gridRow()), "chip").outcomes;
  const landed = () => grid(gridRow({ category: HOUSE_ITEMS, details: "A note", receipt: chipCell("f1") }));

  it("returns nothing when everything landed", () => {
    expect(checkTabWrites(plan(), landed())).toEqual({ missingReceipts: [], problems: [] });
  });

  it("reports a chip without the file id as missing", () => {
    const after = grid(gridRow({ category: HOUSE_ITEMS, details: "A note", receipt: chipCell("other") }));
    const result = checkTabWrites(plan(), after);
    expect(result.missingReceipts).toEqual(plan());
    expect(result.problems).toEqual([]);
  });

  it("reports wrong Category or Details text as a problem", () => {
    const after = grid(gridRow({ category: "Food/Drinks", details: "Other", receipt: chipCell("f1") }));
    const result = checkTabWrites(plan(), after);
    expect(result.missingReceipts).toEqual([]);
    expect(result.problems).toEqual([
      `${JUNE} D2: expected "${HOUSE_ITEMS}", found "Food/Drinks"`,
      `${JUNE} E2: expected "A note", found "Other"`,
    ]);
  });
});

describe("planTabWrites with appendNote", () => {
  const MDR = "Missing Receipt Form";
  const appending = (note = MDR): RowToWrite => ({ ...toWrite({ note, category: null }), appendNote: true });

  it("writes the note alone into an empty Details", () => {
    const { writes, outcomes } = planTabWrites([appending()], grid(gridRow()), "chip");
    expect(writes).toEqual([chipWrite(1), textWrite(1, DETAILS, MDR)]);
    expect(filled(outcomes[0])).toMatchObject({ noteSet: MDR, noteNotWritten: null });
  });

  it("adds the note after the Details text already there", () => {
    const { writes, outcomes } = planTabWrites([appending()], grid(gridRow({ details: "Snacks for the craft evening" })), "chip");
    expect(writes).toEqual([chipWrite(1), textWrite(1, DETAILS, `Snacks for the craft evening; ${MDR}`)]);
    expect(filled(outcomes[0])).toMatchObject({ noteSet: `Snacks for the craft evening; ${MDR}`, noteNotWritten: null });
  });

  it("does not add the note twice", () => {
    const { writes, outcomes } = planTabWrites([appending()], grid(gridRow({ details: `Snacks; ${MDR}` })), "chip");
    expect(writes).toEqual([chipWrite(1)]);
    expect(filled(outcomes[0])).toMatchObject({ noteSet: null, noteNotWritten: null });
  });

  it("leaves rows without it as before: a note only into an empty Details", () => {
    const { writes } = planTabWrites([toWrite({ note: MDR, category: null })], grid(gridRow({ details: "Snacks" })), "chip");
    expect(writes).toEqual([chipWrite(1)]);
  });

  it("is checked against the whole text after writing", () => {
    const { outcomes } = planTabWrites([appending()], grid(gridRow({ details: "Snacks" })), "chip");
    const landed = grid(gridRow({ details: `Snacks; ${MDR}`, receipt: chipCell("f1") }));
    expect(checkTabWrites(outcomes, landed)).toEqual({ missingReceipts: [], problems: [] });
    const lost = grid(gridRow({ details: "Snacks", receipt: chipCell("f1") }));
    expect(checkTabWrites(outcomes, lost).problems).toEqual([`${JUNE} E2: expected "Snacks; ${MDR}", found "Snacks"`]);
  });
});

/** In-memory Sheets. Tab n has sheetId n + 1. */
class FakeSheets implements SheetsPort {
  readonly calls: { sheetId: number; writes: CellWrite[] }[] = [];
  reads = 0;

  constructor(
    readonly grids: Record<string, CellInfo[][]>,
    private readonly opts: {
      onRead?: (title: string, grid: CellInfo[][], readNumber: number) => void;
      rejectChips?: boolean;
      /** A batch holding a chip to one of these files is refused with 400, as a whole. */
      rejectChipIds?: string[];
      dropChips?: boolean;
      dropLinks?: boolean;
      failWith?: unknown;
    } = {},
  ) {}

  async listTabs() {
    return Object.keys(this.grids).map((title, index) => ({ sheetId: index + 1, title, index, rowCount: 100, columnCount: 6 }));
  }

  async readCells(title: string) {
    this.opts.onRead?.(title, this.grids[title]!, this.reads++);
    return this.grids[title]!.map((r) => [...r]);
  }

  async writeCells(sheetId: number, writes: readonly CellWrite[]) {
    this.calls.push({ sheetId, writes: [...writes] });
    if (this.opts.failWith) throw this.opts.failWith;
    if (this.opts.rejectChips && writes.some((w) => w.value.kind === "fileChip")) throw { status: 400, message: "Invalid requests[0].updateCells: chip refused" };
    const refused = writes.find((w) => w.value.kind === "fileChip" && this.opts.rejectChipIds?.some((id) => w.value.kind === "fileChip" && w.value.uri === driveFileUrl(id)));
    if (refused) throw { status: 400, message: `Invalid requests[${writes.indexOf(refused)}].updateCells: chip refused` };
    const title = Object.keys(this.grids)[sheetId - 1]!;
    for (const { row, col, value } of writes) {
      let next: CellInfo = EMPTY_CELL;
      if (value.kind === "text") next = cell(value.text);
      if (value.kind === "fileChip") next = this.opts.dropChips ? cell("@") : cell("@", { chipUris: [value.uri] });
      if (value.kind === "hyperlink") next = this.opts.dropLinks ? cell(value.label) : cell(value.label, { links: [value.url] });
      this.grids[title]![row]![col] = next;
    }
  }
}

describe("writeSheetUpdates", () => {
  const opts = { dryRun: false };
  const two = () => ({ [JUNE]: grid(gridRow(), gridRow()), [JULY]: grid(gridRow()) });

  it("makes one writeCells call per tab, with that tab's sheetId", async () => {
    const sheets = new FakeSheets(two());
    const rows = [toWrite({ row: { rowIndex: 1 } }), toWrite({ row: { tab: JULY, rowIndex: 1 }, id: "f2" }), toWrite({ row: { rowIndex: 2 }, id: "f3" })];
    const result = await writeSheetUpdates(sheets, rows, opts);
    expect(sheets.calls.map((c) => c.sheetId)).toEqual([1, 2]);
    expect(sheets.calls[0]!.writes.filter((w) => w.col === RECEIPT).length).toBe(2);
    expect(result.problems).toEqual([]);
  });

  it("makes no call for a tab where every row is skipped", async () => {
    const sheets = new FakeSheets({ [JUNE]: grid(gridRow({ receipt: cell("x") })) });
    const result = await writeSheetUpdates(sheets, [toWrite()], opts);
    expect(sheets.calls).toEqual([]);
    expect(skipped(result.outcomes[0]).reason).toBe("receipt-filled");
  });

  it("skips a row filled between the match and the re-read, and still writes the others", async () => {
    const sheets = new FakeSheets(
      { [JUNE]: grid(gridRow(), gridRow()) },
      { onRead: (_t, g, n) => { if (n === 0) g[1]![RECEIPT] = cell("by hand"); } },
    );
    const result = await writeSheetUpdates(sheets, [toWrite({ row: { rowIndex: 1 } }), toWrite({ row: { rowIndex: 2 }, id: "f2" })], opts);
    expect(skipped(result.outcomes[0]).reason).toBe("receipt-filled");
    expect(filled(result.outcomes[1]).receipt).toBe("chip");
    expect(sheets.calls.length).toBe(1);
  });

  it("skips the rows of a missing tab and writes the other tab", async () => {
    const sheets = new FakeSheets({ [JULY]: grid(gridRow()) });
    const result = await writeSheetUpdates(sheets, [toWrite(), toWrite({ row: { tab: JULY } })], opts);
    expect(skipped(result.outcomes[0]).reason).toBe("tab-missing");
    expect(result.outcomes[1]?.status).toBe("filled");
    expect(sheets.calls.map((c) => c.sheetId)).toEqual([1]);
  });

  it("when the tab's batch is refused, writes each chip on its own and a hyperlink only where a chip is refused alone", async () => {
    const log: string[] = [];
    const sheets = new FakeSheets({ [JUNE]: grid(gridRow(), gridRow(), gridRow()) }, { rejectChipIds: ["f2"] });
    const rows = [toWrite({ row: { rowIndex: 1 } }), toWrite({ row: { rowIndex: 2 }, id: "f2" }), toWrite({ row: { rowIndex: 3 }, id: "f3" })];
    const result = await writeSheetUpdates(sheets, rows, { ...opts, log: (line) => log.push(line) });

    expect(result.outcomes.map((o) => filled(o).receipt)).toEqual(["chip", "hyperlink", "chip"]);
    const june = sheets.grids[JUNE]!;
    expect(june[1]![RECEIPT]!.chipUris).toEqual([driveFileUrl("f1")]);
    expect(june[2]![RECEIPT]!.links).toEqual([driveFileUrl("f2")]);
    expect(june[3]![RECEIPT]!.chipUris).toEqual([driveFileUrl("f3")]);
    expect(june.slice(1).map((r) => r[CATEGORY]!.text)).toEqual([HOUSE_ITEMS, HOUSE_ITEMS, HOUSE_ITEMS]);
    expect(result.problems).toEqual([]);
    expect(log).toEqual([
      `${JUNE}: the batch of 3 chips was refused (400 Invalid requests[2].updateCells: chip refused); writing each chip on its own`,
      `${JUNE} F3: the chip for f2 was refused (400 Invalid requests[0].updateCells: chip refused); wrote a hyperlink`,
    ]);
  });

  it("writes hyperlinks for every row when each chip is refused on its own", async () => {
    const sheets = new FakeSheets({ [JUNE]: grid(gridRow(), gridRow()) }, { rejectChips: true });
    const result = await writeSheetUpdates(sheets, [toWrite({ row: { rowIndex: 1 } }), toWrite({ row: { rowIndex: 2 }, id: "f2" })], { ...opts, log: () => {} });
    expect(result.outcomes.map((o) => filled(o).receipt)).toEqual(["hyperlink", "hyperlink"]);
    expect(sheets.grids[JUNE]!.slice(1).map((r) => r[RECEIPT]!.links)).toEqual([[driveFileUrl("f1")], [driveFileUrl("f2")]]);
    expect(result.problems).toEqual([]);
  });

  describe("told to stop once the tab's batch is refused", () => {
    const FILES = ["f1", "f2", "f3"];

    /** Three rows whose batch is refused, on a run told to stop after `calls` calls to writeCells. */
    async function refused(o: { calls: number; row?: Parameters<typeof toWrite>[0]; uploaded?: string[]; landed?: number }) {
      const sheets = new FakeSheets({ [JUNE]: grid(gridRow(), gridRow(), gridRow()) });
      const write = sheets.writeCells.bind(sheets);
      sheets.writeCells = async (id, writes) => {
        if (sheets.calls.length > 0) return write(id, writes);
        // Sheets takes ten chips at a time: the batches before the refused one are in.
        await write(id, writes.slice(0, o.landed ?? 0));
        throw { status: 400, message: "refused" };
      };
      const rows = FILES.map((id, i) => toWrite({ category: null, ...o.row, row: { rowIndex: i + 1 }, id }));
      const result = await writeSheetUpdates(sheets, rows, {
        ...opts,
        log: () => {},
        shouldStop: () => sheets.calls.length >= o.calls,
        uploaded: new Set(o.uploaded),
      });
      const june = sheets.grids[JUNE]!.slice(1);
      return {
        statuses: result.outcomes.map((outcome) => outcome.status),
        chips: june.map((r) => r[RECEIPT]!.chipUris.length),
        categories: june.map((r) => r[CATEGORY]!.text),
        problems: result.problems,
      };
    }

    it("writes no row it hasn't begun", async () => {
      const { statuses, chips } = await refused({ calls: 1 });
      expect(chips).toEqual([0, 0, 0]);
      expect(statuses).toEqual(["not-reached", "not-reached", "not-reached"]);
    });

    it("stops between two chips", async () => {
      const { statuses, chips, problems } = await refused({ calls: 2 });
      expect(chips).toEqual([1, 0, 0]);
      expect(statuses).toEqual(["filled", "not-reached", "not-reached"]);
      expect(problems).toEqual([]);
    });

    it("writes no Category before a chip it won't write, and every chip whose Category is in", async () => {
      const before = await refused({ calls: 1, row: { category: HOUSE_ITEMS } });
      expect(before).toMatchObject({ chips: [0, 0, 0], categories: ["", "", ""] });

      const after = await refused({ calls: 2, row: { category: HOUSE_ITEMS } });
      expect(after).toMatchObject({ chips: [1, 1, 1], categories: [HOUSE_ITEMS, HOUSE_ITEMS, HOUSE_ITEMS] });
      expect(after.statuses).toEqual(["filled", "filled", "filled"]);
    });

    it("still writes the row of a file this run uploaded", async () => {
      const { statuses, chips } = await refused({ calls: 1, uploaded: ["f2"] });
      expect(chips).toEqual([0, 1, 0]);
      expect(statuses).toEqual(["not-reached", "filled", "not-reached"]);
    });

    it("counts a row that an earlier batch had written as filled", async () => {
      const { statuses, chips } = await refused({ calls: 1, landed: 1 });
      expect(chips).toEqual([1, 0, 0]);
      expect(statuses).toEqual(["filled", "not-reached", "not-reached"]);
    });
  });

  it("rethrows an error other than 400 from a chip written on its own", async () => {
    let call = 0;
    const sheets = new FakeSheets({ [JUNE]: grid(gridRow()) });
    const write = sheets.writeCells.bind(sheets);
    sheets.writeCells = async (id, writes) => {
      call++;
      if (call === 1) throw { status: 400, message: "refused" };
      if (writes.some((w) => w.value.kind === "fileChip")) throw { status: 500 };
      return write(id, writes);
    };
    await expect(writeSheetUpdates(sheets, [toWrite()], { ...opts, log: () => {} })).rejects.toEqual({ status: 500 });
  });

  it("rethrows any other error without retrying", async () => {
    const sheets = new FakeSheets(two(), { failWith: { status: 500 } });
    await expect(writeSheetUpdates(sheets, [toWrite()], opts)).rejects.toEqual({ status: 500 });
    expect(sheets.calls.length).toBe(1);
  });

  it("rewrites a chip that did not land as a hyperlink", async () => {
    const sheets = new FakeSheets({ [JUNE]: grid(gridRow()) }, { dropChips: true });
    const result = await writeSheetUpdates(sheets, [toWrite()], opts);
    expect(sheets.calls.length).toBe(2);
    expect(sheets.calls[1]!.writes).toEqual([{ row: 1, col: RECEIPT, value: { kind: "hyperlink", url: driveFileUrl("f1"), label: "Amazon_€83.16_16.06.2026.pdf" } }]);
    expect(filled(result.outcomes[0]).receipt).toBe("hyperlink");
    expect(result.problems).toEqual([]);
  });

  it("reports a receipt that is still missing after the hyperlink retry", async () => {
    const sheets = new FakeSheets({ [JUNE]: grid(gridRow()) }, { dropChips: true, dropLinks: true });
    const result = await writeSheetUpdates(sheets, [toWrite()], opts);
    expect(sheets.calls.length).toBe(2);
    expect(result.problems).toEqual([`${JUNE} F2: expected hyperlink for f1`]);
  });

  it("writes nothing in a dry run and returns the outcomes a live run gives", async () => {
    const rows = [toWrite({ row: { rowIndex: 1 } }), toWrite({ row: { rowIndex: 2 }, id: "f2", note: "A note" })];
    const dry = new FakeSheets({ [JUNE]: grid(gridRow(), gridRow()) });
    const live = new FakeSheets({ [JUNE]: grid(gridRow(), gridRow()) });
    const dryResult = await writeSheetUpdates(dry, rows, { ...opts, dryRun: true });
    const liveResult = await writeSheetUpdates(live, rows, opts);
    expect(dry.calls).toEqual([]);
    expect(dryResult.dryRun).toBe(true);
    expect(dryResult.outcomes).toEqual(liveResult.outcomes);
    expect(dryResult.problems).toEqual([]);
  });

  it("returns the outcomes in input order across tabs", async () => {
    const sheets = new FakeSheets(two());
    const rows = [
      toWrite({ row: { tab: JULY, rowIndex: 1 }, id: "f1" }),
      toWrite({ row: { rowIndex: 1 }, id: "f2" }),
      toWrite({ row: { tab: JULY, rowIndex: 1 }, id: "f3" }),
    ];
    // Two inputs share a tab and row, which is a caller bug.
    await expect(writeSheetUpdates(sheets, rows, opts)).rejects.toThrow();

    const fine = [rows[0]!, rows[1]!, toWrite({ row: { rowIndex: 2 }, id: "f3" })];
    const result = await writeSheetUpdates(new FakeSheets(two()), fine, opts);
    expect(result.outcomes.map((o) => filled(o).file.id)).toEqual(["f1", "f2", "f3"]);
    expect(result.outcomes.map((o) => o.row.tab)).toEqual([JULY, JUNE, JUNE]);
  });
});
