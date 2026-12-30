// The logged Drive (#52b §2.3): a run's uploads, folders made and moves are logged before Drive makes them, with
// IDs from `generateIds`, so a failed write leaves a row and never a file nobody logged. Reads log nothing. On
// the fakes; synthetic data.

import { describe, expect, it, vi } from "vitest";
import { withLog } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

const PDF = { localPath: "/demo/scan.pdf", mimeType: "application/pdf" };

async function setUp() {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
  const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
  const inbox = fakes.drive.addPath(["2026 Demo Finances", "Demo scans"]);
  fakes.disk.writeFileSync(PDF.localPath, new TextEncoder().encode("%PDF-1.4 demo"));
  const logged = withLog(fakes, demoContext(tool));
  return { fakes, toolFolder, inbox, logged };
}

describe("the logged Drive: uploads", () => {
  it("logs the upload under an ID from generateIds, and the file gets that ID", async () => {
    const { fakes, toolFolder, logged } = await setUp();
    const drive = await logged.openDrive();
    const year = await drive.findFolder(drive.driveId, "2026 Demo Finances");
    const month = await drive.findFolder(year!, "Demo scans");

    const file = await drive.upload({ ...PDF, folderId: month!, name: "Demo Shop_€12.50_02.10.2026.pdf" });

    expect(file.id).toBe("gen1");
    const rows = await logRows(fakes, toolFolder);
    expect(rows.map((r) => r.Kind)).toEqual(["log made", "file uploaded"]);
    expect(rows[1]).toMatchObject({
      Where: "Drive",
      What: "Demo Shop_€12.50_02.10.2026.pdf (gen1)",
      To: `2026 Demo Finances / Demo scans [${month}]`,
      Run: DEMO_RUN,
      Change: `${DEMO_RUN}-1`,
      Why: "File receipts",
    });
  });

  it("logs the upload before the file is in Drive (Q1)", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    const rowsAtUpload: string[][] = [];
    const upload = fakes.drive.upload.bind(fakes.drive);
    fakes.drive.upload = async (opts) => {
      rowsAtUpload.push((await logRows(fakes, toolFolder)).map((r) => r.Kind ?? ""));
      return upload(opts);
    };

    await (await logged.openDrive()).upload({ ...PDF, folderId: inbox, name: "a.pdf" });

    expect(rowsAtUpload).toEqual([["log made", "file uploaded"]]);
  });

  it("makes no file and no row when generateIds fails", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    fakes.drive.failGenerateIds = new Error("Drive is down");

    await expect((await logged.openDrive()).upload({ ...PDF, folderId: inbox, name: "a.pdf" })).rejects.toThrow(
      "Drive is down",
    );

    expect(fakes.drive.uploads).toEqual([]);
    expect(await logRows(fakes, toolFolder)).toEqual([]);
  });

  it("makes no file when the log can't be appended to", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    await logged.start();
    const logId = (await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!;
    fakes.sheet(logId).throwOnBatch = new Error("Sheets is down");

    await expect((await logged.openDrive()).upload({ ...PDF, folderId: inbox, name: "a.pdf" })).rejects.toThrow(
      "Sheets is down",
    );

    expect(fakes.drive.uploads).toEqual([]);
  });
});

describe("the logged Drive: folders made", () => {
  it("logs folder made with its parent's path, and the folder gets the generated ID", async () => {
    const { fakes, toolFolder, logged } = await setUp();
    const drive = await logged.openDrive();
    const year = (await drive.findFolder(drive.driveId, "2026 Demo Finances"))!;

    const id = await drive.createFolder(year, "(10) October 2026 Receipts");

    expect(id).toBe("gen1");
    expect(await fakes.drive.findFolder(year, "(10) October 2026 Receipts")).toBe("gen1");
    const made = (await logRows(fakes, toolFolder)).find((r) => r.Kind === "folder made")!;
    expect(made).toMatchObject({
      Where: "Drive",
      What: "(10) October 2026 Receipts (gen1)",
      To: `2026 Demo Finances [${year}]`,
    });
  });

  it("knows the folders findFolders gave by their path, and logs nothing for asking", async () => {
    const { fakes, toolFolder, logged } = await setUp();
    const drive = await logged.openDrive();
    const year = (await drive.findFolder(drive.driveId, "2026 Demo Finances"))!;
    const reports = fakes.drive.addPath(["2026 Demo Finances", "Problem reports"]);

    expect(await drive.findFolders(year, "Problem reports")).toEqual([reports]);
    expect(await logRows(fakes, toolFolder)).toEqual([]);

    const parentOf = vi.spyOn(fakes.drive, "parentOf");
    await drive.upload({ ...PDF, folderId: reports, name: "a.pdf" });
    const uploaded = (await logRows(fakes, toolFolder)).find((r) => r.Kind === "file uploaded")!;
    expect(uploaded.To).toBe(`2026 Demo Finances / Problem reports [${reports}]`);
    // Asked only for the log's folder, never to walk up from this one.
    expect(parentOf).not.toHaveBeenCalledWith(reports);
  });

  it("knows a folder it made by its path, for a later move into it", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    const scan = fakes.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");
    const drive = await logged.openDrive();
    const year = (await drive.findFolder(drive.driveId, "2026 Demo Finances"))!;
    const october = await drive.createFolder(year, "(10) October 2026 Receipts");

    await drive.moveFile(scan.id, { from: inbox, to: october, name: "Demo Shop.pdf" });

    const moved = (await logRows(fakes, toolFolder)).find((r) => r.Kind === "file moved")!;
    expect(moved.To).toBe(`2026 Demo Finances / (10) October 2026 Receipts [${october}]`);
  });
});

describe("the logged Drive: moves", () => {
  it("logs the old and new names, and both folders as path [id] (R2), then moves", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    const october = fakes.drive.addPath(["2026 Demo Finances", "(10) October 2026 Receipts"]);
    fakes.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");
    const drive = await logged.openDrive();
    const year = (await drive.findFolder(drive.driveId, "2026 Demo Finances"))!;
    await drive.findFolder(year, "Demo scans");
    await drive.findFolder(year, "(10) October 2026 Receipts");

    await drive.moveFile("scan-1", { from: inbox, to: october, name: "Demo Shop_€12.50_02.10.2026.pdf" });

    const moved = (await logRows(fakes, toolFolder)).find((r) => r.Kind === "file moved")!;
    expect(moved).toMatchObject({
      Where: "Drive",
      What: "Demo Shop_€12.50_02.10.2026.pdf (scan-1)",
      "Old value": "Scan 0001.pdf",
      "New value": "Demo Shop_€12.50_02.10.2026.pdf",
      From: `2026 Demo Finances / Demo scans [${inbox}]`,
      To: `2026 Demo Finances / (10) October 2026 Receipts [${october}]`,
    });
    expect(fakes.drive.moves).toHaveLength(1);
  });

  it("names a folder the run never looked up by walking its parents to the drive root", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    const dupes = fakes.drive.addPath(["2026 Demo Finances", "Duplicates"]);
    fakes.drive.addScan(inbox, "scan-2", "Scan 0002.pdf", "m2");

    await (await logged.openDrive()).moveFile("scan-2", { from: inbox, to: dupes, name: "Scan 0002.pdf" });

    const moved = (await logRows(fakes, toolFolder)).find((r) => r.Kind === "file moved")!;
    expect(moved.From).toBe(`2026 Demo Finances / Demo scans [${inbox}]`);
    expect(moved.To).toBe(`2026 Demo Finances / Duplicates [${dupes}]`);
  });

  it("moves nothing when the log can't be appended to", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    const dupes = fakes.drive.addPath(["2026 Demo Finances", "Duplicates"]);
    fakes.drive.addScan(inbox, "scan-3", "Scan 0003.pdf", "m3");
    await logged.start();
    fakes.sheet((await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!).throwOnBatch = new Error(
      "Sheets is down",
    );

    await expect(
      (await logged.openDrive()).moveFile("scan-3", { from: inbox, to: dupes, name: "Scan 0003.pdf" }),
    ).rejects.toThrow("Sheets is down");

    expect(fakes.drive.moves).toEqual([]);
  });
});

describe("the logged Drive: public properties (#59 P0, Q13 (a): one row per key)", () => {
  it("an upload with properties logs file uploaded, then a file properties row per key, in one Change", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();

    await (
      await logged.openDrive()
    ).upload({ ...PDF, folderId: inbox, name: "a.pdf", properties: { "scan.batch": "b-1", "scan.v": "1" } });

    const rows = await logRows(fakes, toolFolder);
    expect(rows.map((r) => r.Kind)).toEqual(["log made", "file uploaded", "file properties", "file properties"]);
    expect(new Set(rows.slice(1).map((r) => r.Change))).toEqual(new Set([`${DEMO_RUN}-1`]));
    expect(rows.slice(2)).toEqual([
      expect.objectContaining({
        Where: "Drive",
        What: "a.pdf (gen1)",
        Column: "scan.batch",
        "Old value": "",
        "New value": "b-1",
        "Old (exact)": "empty",
        "New (exact)": "text:b-1",
        Masked: "",
      }),
      expect.objectContaining({ Column: "scan.v", "New value": "1", "Old (exact)": "empty", "New (exact)": "text:1" }),
    ]);
    expect((await fakes.drive.getFile("gen1")).properties).toEqual({ "scan.batch": "b-1", "scan.v": "1" });
  });

  it("logs the upload's property rows before the file is in Drive", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    const rowsAtUpload: string[][] = [];
    const upload = fakes.drive.upload.bind(fakes.drive);
    fakes.drive.upload = async (opts) => {
      rowsAtUpload.push((await logRows(fakes, toolFolder)).map((r) => r.Kind ?? ""));
      return upload(opts);
    };

    await (await logged.openDrive()).upload({ ...PDF, folderId: inbox, name: "a.pdf", properties: { "scan.v": "1" } });

    expect(rowsAtUpload).toEqual([["log made", "file uploaded", "file properties"]]);
  });

  it("an upload without properties logs no property rows, as before", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();

    await (await logged.openDrive()).upload({ ...PDF, folderId: inbox, name: "a.pdf" });

    expect((await logRows(fakes, toolFolder)).map((r) => r.Kind)).toEqual(["log made", "file uploaded"]);
  });

  it("a move with properties logs file moved, then the property rows with their old values, in the file's key's Change, before the move", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    const dupes = fakes.drive.addPath(["2026 Demo Finances", "Duplicates"]);
    fakes.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");
    await fakes.drive.setProperties("scan-1", { "scan.target": "test" });
    const rowsAtMove: string[][] = [];
    const move = fakes.drive.moveFile.bind(fakes.drive);
    fakes.drive.moveFile = async (id, opts) => {
      rowsAtMove.push((await logRows(fakes, toolFolder)).map((r) => r.Kind ?? ""));
      return move(id, opts);
    };
    logged.assign("receipt-1", "A copy of a receipt already on the sheet", { files: ["scan-1"] });

    await (
      await logged.openDrive()
    ).moveFile("scan-1", {
      from: inbox,
      to: dupes,
      name: "Scan 0001.pdf",
      properties: { "scan.target": "none", "scan.v": "1" },
    });

    expect(rowsAtMove).toEqual([["log made", "file moved", "file properties", "file properties"]]);
    const rows = (await logRows(fakes, toolFolder)).slice(1);
    expect(rows.map((r) => [r.Change, r.Why])).toEqual(
      Array(3).fill([`${DEMO_RUN}-1`, "A copy of a receipt already on the sheet"]),
    );
    expect(rows.slice(1)).toEqual([
      expect.objectContaining({
        What: "Scan 0001.pdf (scan-1)",
        Column: "scan.target",
        "Old value": "test",
        "New value": "none",
        "Old (exact)": "text:test",
        "New (exact)": "text:none",
      }),
      expect.objectContaining({ Column: "scan.v", "Old value": "", "Old (exact)": "empty", "New (exact)": "text:1" }),
    ]);
    expect((await fakes.drive.getFile("scan-1")).properties).toEqual({ "scan.target": "none", "scan.v": "1" });
  });

  it("setProperties logs a row per key with old and new values before Drive writes them", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    fakes.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");
    await fakes.drive.setProperties("scan-1", { "scan.splitInto": "none" });
    const rowsAtWrite: string[][] = [];
    const write = fakes.drive.setProperties.bind(fakes.drive);
    fakes.drive.setProperties = async (id, properties) => {
      rowsAtWrite.push((await logRows(fakes, toolFolder)).map((r) => r.Kind ?? ""));
      return write(id, properties);
    };

    await (await logged.openDrive()).setProperties("scan-1", { "scan.splitInto": "4", "scan.v": "1" });

    expect(rowsAtWrite).toEqual([["log made", "file properties", "file properties"]]);
    const rows = (await logRows(fakes, toolFolder)).slice(1);
    expect(rows).toEqual([
      expect.objectContaining({
        Kind: "file properties",
        Where: "Drive",
        What: "Scan 0001.pdf (scan-1)",
        Column: "scan.splitInto",
        "Old value": "none",
        "New value": "4",
        "Old (exact)": "text:none",
        "New (exact)": "text:4",
        Change: `${DEMO_RUN}-1`,
      }),
      expect.objectContaining({
        Column: "scan.v",
        "Old (exact)": "empty",
        "New (exact)": "text:1",
        Change: `${DEMO_RUN}-1`,
      }),
    ]);
    expect((await fakes.drive.getFile("scan-1")).properties).toEqual({ "scan.splitInto": "4", "scan.v": "1" });
  });

  it("an empty value is logged as empty in the exact column", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    fakes.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");

    await (await logged.openDrive()).setProperties("scan-1", { "scan.note": "" });

    const [row] = (await logRows(fakes, toolFolder)).slice(1);
    expect(row).toMatchObject({ "New value": "", "New (exact)": "empty" });
  });

  it("writes no property when the log can't be appended to", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    fakes.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");
    await logged.start();
    fakes.sheet((await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!).throwOnBatch = new Error(
      "Sheets is down",
    );

    await expect((await logged.openDrive()).setProperties("scan-1", { "scan.v": "1" })).rejects.toThrow(
      "Sheets is down",
    );

    expect(fakes.drive.propertyWrites).toEqual([]);
  });

  it("a bank identifier in a value never reaches a log column, and the row says Masked", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    fakes.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");
    const iban = "DE00 1234 5678 9012 3456 78";

    await (await logged.openDrive()).setProperties("scan-1", { "scan.discarded": `Refund to ${iban}` });

    const [row] = (await logRows(fakes, toolFolder)).slice(1);
    expect(row!.Masked).toBe("yes");
    expect(row!["New (exact)"]).toBe("");
    for (const cell of Object.values(row!)) expect(cell.replaceAll(" ", "")).not.toContain("DE00123456");
  });
});

describe("the logged Drive: reads and spreadsheets", () => {
  it("logs nothing for reads", async () => {
    const { fakes, toolFolder, inbox, logged } = await setUp();
    fakes.drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");
    const drive = await logged.openDrive();

    await drive.listFiles(inbox);
    await drive.listFileNames(inbox);
    await drive.findByAppProperty(inbox, "receiptMd5", "m1");
    await drive.findAnywhereByAppProperty("receiptMd5", "m1");
    await drive.getFile("scan-1");
    await drive.parentOf("scan-1");
    await drive.findSpreadsheet(inbox, "None");

    expect(await logRows(fakes, toolFolder)).toEqual([]);
  });

  it("logs a spreadsheet made right after Drive makes it, since it has no ID before", async () => {
    const { fakes, toolFolder, logged } = await setUp();
    const drive = await logged.openDrive();
    const folder = (await drive.findFolder(drive.driveId, "2026 Demo Finances"))!;

    const id = await drive.createSpreadsheet(folder, "Demo export");

    const made = (await logRows(fakes, toolFolder)).find((r) => r.Kind === "spreadsheet made")!;
    expect(made).toMatchObject({ Where: "Drive", What: `Demo export (${id})`, To: `2026 Demo Finances [${folder}]` });
  });
});
