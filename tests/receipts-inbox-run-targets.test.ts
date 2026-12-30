// runFile with a named row that only a person may name: an Amazon row, or money in ("+€30.00").
// amazon-receipts owns Amazon rows, but a scan a person named for one is filed: the Amazon tool
// can't fetch every paper, such as a third-party seller's.

import { describe, expect, it } from "vitest";
import { driveFileUrl } from "../src/tools/amazon-receipts/sheet-writes";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { validateManifest, type Manifest } from "../src/tools/receipts-inbox/manifest";
import { runFile, type InboxRunResult } from "../src/tools/receipts-inbox/run";
import { FakeSheets, filledCell, TEST_DRIVE, TEST_SHEET, YEAR_FOLDER, type RowSpec } from "./amazon-receipts-fakes";
import { TEST_PROGRAM } from "./helpers/program";
import { FakeInboxDrive } from "./receipts-inbox-fakes";

const JUNE = "(6) June 2026";
const AMOUNT = 2;
const DETAILS = 4;
const RECEIPT = 5;
const INBOX = [YEAR_FOLDER, "TEST", "Receipts inbox"];
const aliases = parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" });

const summary = { vendor: "Amazon", amount: "€148.35", date: "10.06.2026", kind: "receipt", paidBy: "card" };
const creditNote = { vendor: "Amazon", amount: "€30.00", date: "14.06.2026", kind: "invoice", paidBy: "card" };

function scan(fileId: string, over: Record<string, unknown>): Record<string, unknown> {
  return { fileId, driveName: `${fileId}.pdf`, md5: `md5-${fileId}`, localPath: `downloads/receipts-inbox/${fileId}.pdf`, status: "new", ...over };
}

function world(rows: RowSpec[], scanCount = 1): { sheets: FakeSheets; drive: FakeInboxDrive; run: (m: Manifest) => Promise<InboxRunResult> } {
  const sheets = new FakeSheets({ [JUNE]: rows });
  const drive = new FakeInboxDrive();
  const inboxId = drive.addPath(INBOX);
  drive.addPath([YEAR_FOLDER, "TEST", "(6) June Receipts"]);
  for (let i = 1; i <= scanCount; i++) drive.addScan(inboxId, `file${i}`, `file${i}.pdf`, `md5-file${i}`);
  const run = (manifest: Manifest) =>
    runFile(
      { sheets, drive, mergePdfs: async () => ({ pages: 1, md5: "md5-merged" }), log: () => {} },
      {
        dryRun: false,
        manifest,
        aliases,
        program: { ...TEST_PROGRAM, personalCards: [] },
        years: [2026],
        mergedDir: "downloads/receipts-inbox/merged",
        targets: { sheet: TEST_SHEET, drive: TEST_DRIVE, production: false },
      },
    );
  return { sheets, drive, run };
}

/** The sheet shows money in as "+€30.00"; the cell holds the number. */
function holdNumber(sheets: FakeSheets, row: number, value: number): void {
  sheets.grids.get(JUNE)![row]![AMOUNT]!.numberValue = value;
}

describe("runFile: a row only a person may name", () => {
  it("files an order summary on a named Amazon row, and notes the order total against the charge", async () => {
    const w = world([{ date: "12.06.2026", vendor: "Amazon", amount: "€52.90", category: "Supplies" }]);
    const result = await w.run(validateManifest({ entries: [scan("file1", { read: summary, target: { tab: JUNE, row: 2 } })] }));

    expect(result.filed[0]).toMatchObject({ how: "target", name: "Amazon_€52.90_12.06.2026.pdf" });
    expect(w.sheets.cellAt(JUNE, 1, RECEIPT).chipUris).toEqual([driveFileUrl("file1")]);
    expect(w.sheets.cellAt(JUNE, 1, DETAILS).text).toBe("Receipt €148.35; charge €52.90");
  });

  it("files a credit note on a named money-in row", async () => {
    const w = world([{ date: "15.06.2026", vendor: "Amazon", amount: "+€30.00", category: "Refund" }]);
    holdNumber(w.sheets, 1, 30.00);
    const result = await w.run(validateManifest({ entries: [scan("file1", { read: creditNote, target: { tab: JUNE, row: 2 } })] }));

    expect(result.filed[0]).toMatchObject({ how: "target", name: "Amazon_€30.00_15.06.2026.pdf" });
    expect(w.sheets.cellAt(JUNE, 1, RECEIPT).chipUris).toEqual([driveFileUrl("file1")]);
  });

  it("never files a scan on an Amazon row by amount, and the to-scan list still leaves Amazon rows out", async () => {
    const w = world([{ date: "12.06.2026", vendor: "Amazon", amount: "€148.35", category: "Supplies" }]);
    const result = await w.run(validateManifest({ entries: [scan("file1", { read: summary })] }));

    expect(result.filed).toEqual([]);
    expect(result.waiting).toHaveLength(1);
    expect(result.stillWithoutReceipt).toEqual([]);
  });

  it("does not take a filled Amazon row for a copy of an Amazon scan: that row is amazon-receipts' business", async () => {
    const w = world([{ date: "12.06.2026", vendor: "Amazon", amount: "€148.35", category: "Supplies", receipt: filledCell("x") }]);
    const result = await w.run(validateManifest({ entries: [scan("file1", { read: summary })] }));

    expect(result.needsYou).toEqual([]);
    expect(result.waiting).toHaveLength(1);
  });
});
