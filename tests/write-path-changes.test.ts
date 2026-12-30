// Change keys (#52b §2.6, #55 R3): a filing's cells, moves and upload share one Change, even when one writeCells
// call holds several filings; Changes are numbered in first-seen order (R6). And the two rules for a filled cell:
// an exact rewrite of the same chip is accepted and logged; an append that keeps the cell's
// whole text is accepted with old and new logged. Anything else in a filled cell is still refused. On the
// fakes; synthetic data.

import { describe, expect, it } from "vitest";
import type { SpreadsheetTarget } from "../src/shared/config";
import { withLog } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import type { CellInfo, CellWrite } from "../src/shared/sheet-cells";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const OCTOBER = "(10) October 2026";
const CHIP = (id: string) => `https://drive.google.com/file/d/${id}/view`;

/** A month row: date, vendor, amount, Category, Details, Receipt. */
const line = (
  date: string,
  vendor: string,
  amount: string,
  details: CellInfo = cell(""),
  receipt: CellInfo = cell(""),
) => [cell(date), cell(vendor), cell(amount), cell("Groceries"), details, receipt];

async function setUp() {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
  const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
  const inbox = fakes.drive.addPath(["2026 Demo Finances", "Demo scans"]);
  const month = fakes.drive.addPath(["2026 Demo Finances", "(10) October 2026 Receipts"]);
  const october = await fakes
    .sheet(FINANCE.id)
    .addMonth(OCTOBER, [
      line("01.10.2026", "Demo Shop", "€12.50"),
      line("02.10.2026", "Demo Market", "€7.20"),
      line(
        "03.10.2026",
        "Demo Cafe",
        "€4.10",
        cell("Team lunch"),
        cell("Demo Cafe.pdf", { chipUris: [CHIP("scan-9")] }),
      ),
    ]);
  const logged = withLog(fakes, demoContext(tool));
  const sheet = await logged.openSheets(FINANCE);
  return { fakes, toolFolder, inbox, month, october, logged, sheet };
}

const chip = (row: number, id: string): CellWrite => ({ row, col: 5, value: { kind: "fileChip", uri: CHIP(id) } });
const details = (row: number, text: string): CellWrite => ({ row, col: 4, value: { kind: "text", text } });

describe("change keys (R3, R6)", () => {
  it("two rows written in one call, each assigned, are two Changes in first-seen order", async () => {
    const { fakes, toolFolder, logged, sheet, october } = await setUp();
    logged.assign("scan-1", "Filed: exact amount, one open row", { cells: [{ tab: OCTOBER, row: 1 }] });
    logged.assign("scan-2", "Filed: exact amount and date", { cells: [{ tab: OCTOBER, row: 2 }] });

    await sheet.writeCells(october.sheetId, [chip(2, "scan-2"), chip(1, "scan-1"), details(1, "Shop note")]);

    const rows = (await logRows(fakes, toolFolder)).filter((r) => r.Kind === "cell");
    expect(rows.map((r) => [r.Row, r.Change, r.Why])).toEqual([
      ["3", `${DEMO_RUN}-1`, "Filed: exact amount and date"],
      ["2", `${DEMO_RUN}-2`, "Filed: exact amount, one open row"],
      ["2", `${DEMO_RUN}-2`, "Filed: exact amount, one open row"],
    ]);
  });

  it("a move and the cells of one key share its Change, whichever comes first", async () => {
    const { fakes, toolFolder, inbox, month, logged, sheet, october } = await setUp();
    fakes.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");
    logged.assign("scan-1", "Filed: exact amount, one open row", {
      cells: [{ tab: OCTOBER, row: 1 }],
      files: ["scan-1"],
    });

    await sheet.writeCells(october.sheetId, [chip(1, "scan-1")]);
    await (await logged.openDrive()).moveFile("scan-1", { from: inbox, to: month, name: "Demo Shop.pdf" });

    const rows = (await logRows(fakes, toolFolder)).slice(1);
    expect(rows.map((r) => [r.Kind, r.Change])).toEqual([
      ["cell", `${DEMO_RUN}-1`],
      ["file moved", `${DEMO_RUN}-1`],
    ]);
  });

  it("an upload inside under(key) joins the key's Change, as do the moves of its parts", async () => {
    const { fakes, toolFolder, inbox, month, logged } = await setUp();
    fakes.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");
    fakes.drive.addScan(inbox, "scan-2", "Scan 0002.pdf", "m2");
    fakes.disk.writeFileSync("/demo/combined.pdf", new TextEncoder().encode("%PDF demo"));
    logged.assign("scan-1", "Filed: combined scans", { files: ["scan-1", "scan-2"] });
    const drive = await logged.openDrive();

    await logged.under("scan-1", "Filed: combined scans", () =>
      drive.upload({
        folderId: month,
        name: "Demo Shop.pdf",
        localPath: "/demo/combined.pdf",
        mimeType: "application/pdf",
      }),
    );
    await drive.moveFile("scan-1", { from: inbox, to: month, name: "Demo Shop (part 1).pdf" });
    await drive.moveFile("scan-2", { from: inbox, to: month, name: "Demo Shop (part 2).pdf" });

    const rows = (await logRows(fakes, toolFolder)).slice(1);
    expect(new Set(rows.map((r) => r.Change))).toEqual(new Set([`${DEMO_RUN}-1`]));
    expect(rows.map((r) => r.Kind)).toEqual(["file uploaded", "file moved", "file moved"]);
  });

  it("an unassigned write keeps 52a's rule: one Change per call, after the keyed ones it follows", async () => {
    const { fakes, toolFolder, inbox, logged, sheet, october } = await setUp();
    const dupes = fakes.drive.addPath(["2026 Demo Finances", "Duplicates"]);
    fakes.drive.addScan(inbox, "scan-5", "Scan 0005.pdf", "m5");
    logged.assign("scan-1", "Filed: exact amount, one open row", { cells: [{ tab: OCTOBER, row: 1 }] });

    await sheet.writeCells(october.sheetId, [chip(1, "scan-1")]);
    await (await logged.openDrive()).moveFile("scan-5", { from: inbox, to: dupes, name: "Scan 0005.pdf" });

    const rows = (await logRows(fakes, toolFolder)).slice(1);
    expect(rows.map((r) => [r.Kind, r.Change, r.Why])).toEqual([
      ["cell", `${DEMO_RUN}-1`, "Filed: exact amount, one open row"],
      ["file moved", `${DEMO_RUN}-2`, "File receipts"],
    ]);
  });
});

describe("a filled cell: the two rules", () => {
  it("Q-A (a): rewriting a chip with the same file ID is accepted, and logged in the filing's Change", async () => {
    const { fakes, toolFolder, logged, sheet, october } = await setUp();
    logged.assign("scan-9", "Filed: exact amount, one open row", { cells: [{ tab: OCTOBER, row: 3 }] });

    await sheet.writeCells(october.sheetId, [chip(3, "scan-9")]);

    expect(logged.refused()).toEqual([]);
    const row = (await logRows(fakes, toolFolder)).find((r) => r.Kind === "cell")!;
    expect(row).toMatchObject({
      Row: "4",
      Column: "Receipt",
      Change: `${DEMO_RUN}-1`,
      "Old (exact)": "chip:scan-9",
      "New (exact)": "chip:scan-9",
    });
  });

  it("Q-A (a): a chip with another file ID is still refused", async () => {
    const { fakes, toolFolder, logged, sheet, october } = await setUp();

    await sheet.writeCells(october.sheetId, [chip(3, "scan-10")]);

    expect(logged.refused()).toEqual([
      { where: "Finance sheet", tab: OCTOBER, row: 4, column: "Receipt", reason: "filled" },
    ]);
    expect(await logRows(fakes, toolFolder)).toEqual([]);
    expect(fakes.sheet(FINANCE.id).tab(OCTOBER).grid[3]![5]!.chipUris).toEqual([CHIP("scan-9")]);
  });

  it("Q-B (a): an append that keeps the cell's whole text is accepted, with old and new logged", async () => {
    const { fakes, toolFolder, logged, sheet, october } = await setUp();

    await sheet.writeCells(october.sheetId, [details(3, "Team lunch; Missing Receipt Form")]);

    expect(logged.refused()).toEqual([]);
    const row = (await logRows(fakes, toolFolder)).find((r) => r.Kind === "cell")!;
    expect(row).toMatchObject({
      Column: "Details",
      "Old value": "Team lunch",
      "New value": "Team lunch; Missing Receipt Form",
      "Old (exact)": "text:Team lunch",
      "New (exact)": "text:Team lunch; Missing Receipt Form",
    });
    expect(fakes.sheet(FINANCE.id).tab(OCTOBER).grid[3]![4]!.text).toBe("Team lunch; Missing Receipt Form");
  });

  it("Q-B (a): an append that changes the old text is refused", async () => {
    const { logged, sheet, october } = await setUp();

    await sheet.writeCells(october.sheetId, [details(3, "Team dinner; Missing Receipt Form")]);

    expect(logged.refused()).toEqual([
      { where: "Finance sheet", tab: OCTOBER, row: 4, column: "Details", reason: "filled" },
    ]);
  });

  it("Q-B (a): the same text again is not an append, and is refused", async () => {
    const { logged, sheet, october } = await setUp();

    await sheet.writeCells(october.sheetId, [details(3, "Team lunch")]);

    expect(logged.refused()).toHaveLength(1);
  });
});
