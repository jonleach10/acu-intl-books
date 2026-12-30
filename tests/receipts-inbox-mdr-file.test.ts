import { describe, expect, it } from "vitest";
import { driveFileUrl } from "../src/tools/amazon-receipts/sheet-writes";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { type Manifest, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { runFile } from "../src/tools/receipts-inbox/run";
import { FakeSheets, TEST_DRIVE, TEST_SHEET, YEAR_FOLDER, type RowSpec } from "./amazon-receipts-fakes";
import { TEST_PROGRAM } from "./helpers/program";
import { FakeInboxDrive } from "./receipts-inbox-fakes";

// Synthetic data only. Columns are Date, Vendor, Amount, Category, Details, Receipt (0 to 5).
const MARCH = "(3) March 2026";
const RECEIPT = 5;
const DETAILS = 4;
const MARCH_FOLDER = "(3) March Receipts";
const INBOX = [YEAR_FOLDER, "TEST", "Receipts inbox"];
const MDR_NAME = "Kaufmuster_€38.27_17.03.2026_MDR.pdf";
const aliases = parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" });

const kaufmusterRow: RowSpec = { date: "17.03.2026", vendor: "KAUFMUSTER MUSTERSTADT", amount: "€38.27", category: "Food/Drinks" };

/** The entry `record` makes for a Missing Receipt Form, for row 2 of March. */
function mdrEntry(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    fileId: "file1",
    driveName: MDR_NAME,
    md5: "md5-file1",
    localPath: `downloads/receipts-inbox/records/${MDR_NAME}`,
    status: "new",
    read: { vendor: "Kaufmuster", amount: "€38.27", date: "17.03.2026", kind: "receipt", paidBy: "card", note: "Missing Receipt Form made by Example Program GmbH" },
    target: { tab: MARCH, row: 2 },
    mdr: true,
    ...over,
  };
}

function world(rows: RowSpec[], inboxName = MDR_NAME) {
  const sheets = new FakeSheets({ [MARCH]: rows });
  const drive = new FakeInboxDrive();
  const inboxId = drive.addPath(INBOX);
  const monthId = drive.addPath([YEAR_FOLDER, "TEST", MARCH_FOLDER]);
  drive.addScan(inboxId, "file1", inboxName, "md5-file1");
  const run = (manifest: Manifest, dryRun = false) =>
    runFile(
      { sheets, drive, mergePdfs: async () => ({ pages: 0, md5: "" }), log: () => {} },
      {
        dryRun,
        manifest,
        aliases,
        program: TEST_PROGRAM,
        years: [2026],
        mergedDir: "downloads/receipts-inbox/merged",
        targets: { sheet: TEST_SHEET, drive: TEST_DRIVE, production: false },
      },
    );
  return { sheets, drive, inboxId, monthId, run };
}

describe("runFile: a Missing Receipt Form", () => {
  it("keeps its _MDR name in the month folder, chips it and writes the note into an empty Details", async () => {
    const w = world([kaufmusterRow]);
    const result = await w.run(validateManifest({ entries: [mdrEntry()] }));
    const file = w.drive.files[0]!;
    expect(file.folderId).toBe(w.monthId);
    expect(file.name).toBe(MDR_NAME);
    expect(w.sheets.cellAt(MARCH, 1, RECEIPT).chipUris).toEqual([driveFileUrl("file1")]);
    expect(w.sheets.cellAt(MARCH, 1, DETAILS).text).toBe("Missing Receipt Form");
    expect(result.manifest.entries[0]).toMatchObject({ status: "filed", filed: { tab: MARCH, row: 2, name: MDR_NAME } });
    expect(result.filed[0]).toMatchObject({ name: MDR_NAME, note: "Missing Receipt Form" });
    expect(result.problems).toEqual([]);
  });

  it("adds the note after the Details text already there, and only once", async () => {
    const w = world([{ ...kaufmusterRow, details: "Snacks for the craft evening" }]);
    await w.run(validateManifest({ entries: [mdrEntry()] }));
    expect(w.sheets.cellAt(MARCH, 1, DETAILS).text).toBe("Snacks for the craft evening; Missing Receipt Form");

    const again = world([{ ...kaufmusterRow, details: "Snacks; Missing Receipt Form" }]);
    const result = await again.run(validateManifest({ entries: [mdrEntry()] }));
    expect(again.sheets.cellAt(MARCH, 1, DETAILS).text).toBe("Snacks; Missing Receipt Form");
    expect(result.problems).toEqual([]);
  });

  it("takes the row's amount and date for the name, and drops the inbox's (2)", async () => {
    const w = world([kaufmusterRow], "Kaufmuster_€38.27_17.03.2026_MDR (2).pdf");
    await w.run(validateManifest({ entries: [mdrEntry({ driveName: "Kaufmuster_€38.27_17.03.2026_MDR (2).pdf" })] }));
    expect(w.drive.files[0]!.name).toBe(MDR_NAME);
  });

  it("gives a (2) after _MDR when the month folder already has the name", async () => {
    const w = world([kaufmusterRow]);
    w.drive.addFile(w.monthId, MDR_NAME);
    await w.run(validateManifest({ entries: [mdrEntry()] }));
    expect(w.drive.files.find((f) => f.id === "file1")!.name).toBe("Kaufmuster_€38.27_17.03.2026_MDR(2).pdf");
  });

  it("gives an ordinary scan for the row its standard name, as before", async () => {
    const plain = mdrEntry();
    delete plain.mdr;
    const w = world([{ ...kaufmusterRow, details: "Snacks" }]);
    await w.run(validateManifest({ entries: [plain] }));
    expect(w.drive.files[0]!.name).toBe("Kaufmuster_€38.27_17.03.2026.pdf");
    expect(w.sheets.cellAt(MARCH, 1, DETAILS).text).toBe("Snacks");
  });

  it("is not filed when the named row has another amount: the row shifted and holds another payment", async () => {
    const w = world([{ ...kaufmusterRow, vendor: "BACKMUSTER, Musterstadt", amount: "€29.35" }]);
    const result = await w.run(validateManifest({ entries: [mdrEntry()] }));
    expect(result.filed).toEqual([]);
    expect(result.needsYou).toMatchObject([{ kind: "target-invalid" }]);
    expect(result.needsYou[0]!.message).toContain("€29.35");
    expect(w.sheets.writes).toEqual([]);
    expect(w.drive.moves).toEqual([]);
    expect(result.manifest.entries[0]).toMatchObject({ status: "new" });
  });

  it("is not filed when the named row has another date", async () => {
    const w = world([{ ...kaufmusterRow, date: "18.03.2026" }]);
    const result = await w.run(validateManifest({ entries: [mdrEntry()] }));
    expect(result.filed).toEqual([]);
    expect(result.needsYou).toMatchObject([{ kind: "target-invalid" }]);
    expect(w.sheets.writes).toEqual([]);
  });

  it("names the form as it would file it in a dry run, and writes nothing", async () => {
    const w = world([kaufmusterRow]);
    const result = await w.run(validateManifest({ entries: [mdrEntry()] }), true);
    expect(result.filed[0]).toMatchObject({ name: MDR_NAME });
    expect(w.sheets.writes).toEqual([]);
    expect(w.drive.moves).toEqual([]);
  });
});
