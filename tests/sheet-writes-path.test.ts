// writeSheetUpdates (shared by amazon-receipts and receipts-inbox file) through the one write path (#52b): what it
// writes must pass the path's rules, so the path never refuses the run's own follow-up writes. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { SpreadsheetTarget } from "../src/shared/config";
import type { Ports, SheetsPorts } from "../src/shared/ports";
import type { CellWrite } from "../src/shared/sheet-cells";
import { withLog } from "../src/shared/write-path/run";
import { appendedDetails, driveFileUrl, writeSheetUpdates } from "../src/tools/amazon-receipts/sheet-writes";
import { MDR_NOTE } from "../src/tools/receipts-inbox/mdr";
import { type FakePorts, fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const OCTOBER = "(10) October 2026";

describe("appendedDetails", () => {
  it("keeps the Details' text whole at the start, so the note is text added after it (Q-B (a))", () => {
    expect(appendedDetails(" Team lunch, 4 people", MDR_NOTE)).toBe(` Team lunch, 4 people; ${MDR_NOTE}`);
    expect(appendedDetails("\nTeam lunch  ", MDR_NOTE)).toBe(`\nTeam lunch; ${MDR_NOTE}`);
  });

  it("writes the note alone into blank Details, and nothing when the Details already name it", () => {
    expect(appendedDetails("  ", MDR_NOTE)).toBe(MDR_NOTE);
    expect(appendedDetails(`Team lunch; ${MDR_NOTE.toLowerCase()}`, MDR_NOTE)).toBeNull();
  });
});

describe("a chip through the logged writeCells (Q-D (b))", () => {
  it("keeps a Drive file ID with a run of digits whole in New (exact)", async () => {
    // A Drive file ID as Drive gives them: 33 characters, mixed case, here with an 11-digit run inside.
    const fileId = "1Qx7Rk20384756291LmNopQrStUvWxYz0";
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    const october = await fakes
      .sheet(FINANCE.id)
      .addMonth(OCTOBER, [
        [cell("01.10.2026"), cell("Demo Shop"), cell("€12.50"), cell("Groceries"), cell(""), cell("")],
      ]);
    const sheet = await withLog(fakes, demoContext(tool)).openSheets(FINANCE);

    await sheet.writeCells(october.sheetId, [
      { row: 1, col: 5, value: { kind: "fileChip", uri: `https://drive.google.com/file/d/${fileId}/view` } },
    ]);

    const row = (await logRows(fakes, toolFolder)).find((r) => r.Kind === "cell")!;
    expect(row["New (exact)"]).toBe(`chip:${fileId}`);
    expect(row.Masked).toBe("");
  });
});

/** The finance sheet as Sheets behaves at its worst: `change` decides what of each write call lands. */
function misbehaving(fakes: FakePorts, change: (writes: CellWrite[]) => { lands: CellWrite[]; fails: boolean }) {
  return async (target: SpreadsheetTarget): Promise<SheetsPorts> => {
    const inner = await fakes.openSheets(target);
    if (target.id !== FINANCE.id) return inner;
    return {
      overview: () => inner.overview(),
      listTabs: () => inner.listTabs(),
      contents: (part) => inner.contents(part),
      readCells: (title, range) => inner.readCells(title, range),
      readTabs: (titles) => inner.readTabs(titles),
      readValidation: (title, column) => inner.readValidation(title, column),
      batchUpdate: (requests) => inner.batchUpdate(requests),
      addTab: (title) => inner.addTab(title),
      writeCells: async (sheetId, writes) => {
        const { lands, fails } = change([...writes]);
        await inner.writeCells(sheetId, lands);
        if (fails) throw new Error("Sheets answered 400 for the second batch");
      },
    };
  };
}

const demoRow = {
  tab: OCTOBER,
  rowIndex: 1,
  date: { year: 2026, month: 10, day: 1 },
  amountCents: 1250,
  category: "Groceries",
  hasReceipt: false,
};

describe("the run's own cell on the write path", () => {
  async function world(change: Parameters<typeof misbehaving>[1]) {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    const october = await fakes
      .sheet(FINANCE.id)
      .addMonth(OCTOBER, [
        [cell("01.10.2026"), cell("Demo Shop"), cell("€12.50"), cell("Groceries"), cell(""), cell("")],
      ]);
    const ports: Ports = { ...fakes, openSheets: misbehaving(fakes, change) };
    const logged = withLog(ports, demoContext(tool));
    return { fakes, toolFolder, october, logged, sheet: await logged.openSheets(FINANCE) };
  }

  it("falls back to a hyperlink when Sheets drops the chip and leaves its @, and logs Old @", async () => {
    // A dropped chip: its "@" placeholder lands, the chip run doesn't.
    const w = await world((writes) => ({
      lands: writes.map((x) => (x.value.kind === "fileChip" ? { ...x, value: { kind: "text", text: "@" } } : x)),
      fails: false,
    }));

    const result = await writeSheetUpdates(
      w.sheet,
      [
        {
          row: demoRow,
          vendor: "Demo Shop",
          category: null,
          file: { id: "demo-file-1", name: "Demo Shop.pdf" },
          note: null,
        },
      ],
      { dryRun: false, log: () => {} },
    );

    expect(w.logged.refused()).toEqual([]);
    expect(result.problems).toEqual([]);
    const receipt = (await w.fakes.sheet(FINANCE.id).readCells(OCTOBER))[1]![5]!;
    expect(receipt.links).toEqual([driveFileUrl("demo-file-1")]);
    const link = (await logRows(w.fakes, w.toolFolder)).find((r) => r["New (exact)"]?.startsWith("link:"))!;
    expect([link.Kind, link["Old value"], link["Old (exact)"]]).toEqual(["cell", "@", "text:@"]);
  });

  it("takes the same write again over the cells a part-failed call already wrote", async () => {
    let calls = 0;
    // The first call: the first cell lands, then Sheets fails the rest. Later calls land whole.
    const w = await world((writes) =>
      ++calls === 1 ? { lands: writes.slice(0, 1), fails: true } : { lands: writes, fails: false },
    );
    const writes: CellWrite[] = [
      { row: 1, col: 4, value: { kind: "text", text: "Team lunch" } },
      { row: 1, col: 5, value: { kind: "text", text: "N/A" } },
    ];

    await expect(w.sheet.writeCells(w.october.sheetId, writes)).rejects.toThrow(/400/);
    await w.sheet.writeCells(w.october.sheetId, writes);

    expect(w.logged.refused()).toEqual([]);
    const row = (await w.fakes.sheet(FINANCE.id).readCells(OCTOBER))[1]!;
    expect([row[4]!.text, row[5]!.text]).toEqual(["Team lunch", "N/A"]);
  });

  it("still refuses a cell the run wrote once someone has changed it", async () => {
    const w = await world((writes) => ({ lands: writes, fails: false }));
    await w.sheet.writeCells(w.october.sheetId, [{ row: 1, col: 5, value: { kind: "text", text: "N/A" } }]);
    await w.fakes
      .sheet(FINANCE.id)
      .writeCells(w.october.sheetId, [{ row: 1, col: 5, value: { kind: "text", text: "see email" } }]);

    await w.sheet.writeCells(w.october.sheetId, [{ row: 1, col: 5, value: { kind: "text", text: "N/A" } }]);

    expect(w.logged.refused().map((r) => r.reason)).toEqual(["filled"]);
  });
});

describe("writeSheetUpdates through the write path", () => {
  it("adds the form's note after hand-typed Details that start with a space, and logs it", async () => {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { tool } = await toolSpreadsheetIn(fakes);
    await fakes
      .sheet(FINANCE.id)
      .addMonth(OCTOBER, [
        [cell("01.10.2026"), cell("Demo Cafe"), cell("€42.80"), cell("Meals"), cell(" Team lunch, 4 people"), cell("")],
      ]);
    const logged = withLog(fakes, demoContext(tool));
    const sheet = await logged.openSheets(FINANCE);

    const result = await writeSheetUpdates(
      sheet,
      [
        {
          row: {
            tab: OCTOBER,
            rowIndex: 1,
            date: { year: 2026, month: 10, day: 1 },
            amountCents: 4280,
            category: "Meals",
            hasReceipt: false,
          },
          vendor: "Demo Cafe",
          category: null,
          file: { id: "demo-form-1", name: "Demo Cafe_€42.80_01.10.2026_MDR.pdf" },
          note: MDR_NOTE,
          appendNote: true,
        },
      ],
      { dryRun: false, log: () => {} },
    );

    expect(logged.refused()).toEqual([]);
    expect(result.problems).toEqual([]);
    const details = (await fakes.sheet(FINANCE.id).readCells(OCTOBER))[1]![4]!;
    expect(details.text).toBe(` Team lunch, 4 people; ${MDR_NOTE}`);
  });
});
