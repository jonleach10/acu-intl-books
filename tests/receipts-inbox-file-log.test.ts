// receipts-inbox file through the one write path (#52b §4 step 7): runFile on the fake ports, wrapped by withLog as
// the entry point's logRun wraps them, and the log rows each filing produces. The rules (Q-A, Q-B) are pinned on
// synthetic cells in write-path-changes.test.ts; here runFile's own writes pass them. Synthetic data only.

import { describe, expect, it } from "vitest";
import { receiptsInboxPath, resolveDriveTarget, type SpreadsheetTarget } from "../src/shared/config";
import { withLog } from "../src/shared/write-path/run";
import { driveFileUrl } from "../src/tools/amazon-receipts/sheet-writes";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { type Manifest, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { runFile } from "../src/tools/receipts-inbox/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const OCTOBER = "(10) October 2026";
const DRIVE = resolveDriveTarget(DEMO_PROGRAM, {});
const aliases = parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" });
/** A filing's rows: its cells, moves and uploads. The run rows, the log made and a month folder made aren't its. */
const FILING_KINDS = new Set(["cell", "file moved", "file uploaded"]);
const READ = { vendor: "Kaufmuster", amount: "€38.27", date: "09.10.2026", kind: "receipt", paidBy: "card" };

function entry(fileId: string, driveName: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    fileId,
    driveName,
    md5: `md5-${fileId}`,
    localPath: `downloads/receipts-inbox/${fileId}.pdf`,
    status: "new",
    read: READ,
    ...over,
  };
}

async function world(details = "") {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
  const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
  await fakes
    .sheet(FINANCE.id)
    .addMonth(OCTOBER, [
      [cell("09.10.2026"), cell("KAUFMUSTER MUSTERSTADT EG"), cell("€38.27"), cell("Groceries"), cell(details), cell("")],
    ]);
  const inboxId = fakes.drive.addPath(receiptsInboxPath(DEMO_PROGRAM, DRIVE, 2026));
  const logged = withLog(fakes, demoContext(tool));
  const run = async (manifest: Manifest) =>
    runFile(
      {
        sheets: await logged.openSheets(FINANCE),
        drive: await logged.openDrive(),
        mergePdfs: fakes.mergePdfs,
        log: () => {},
        keys: logged,
      },
      {
        dryRun: false,
        manifest,
        aliases,
        program: DEMO_PROGRAM,
        years: [2026],
        mergedDir: "/demo/merged",
        targets: { sheet: FINANCE, drive: DRIVE, production: false },
      },
    );
  return { fakes, toolFolder, inboxId, logged, run };
}

describe("runFile through the write path", () => {
  it("logs a scan's chip, its move and its chip again after the rename as one Change, refusing nothing (Q-A)", async () => {
    const w = await world();
    w.fakes.drive.addScan(w.inboxId, "file1", "Scan 0001.pdf", "md5-file1");

    const result = await w.run(validateManifest({ entries: [entry("file1", "Scan 0001.pdf")] }));

    expect(result.filed).toHaveLength(1);
    expect(result.problems).toEqual([]);
    expect(w.logged.refused()).toEqual([]);
    const rows = (await logRows(w.fakes, w.toolFolder)).filter((r) => FILING_KINDS.has(r.Kind!));
    const chips = rows.filter((r) => r.Kind === "cell" && r.Column === "Receipt");
    // The chip, then the same chip again once the file has its standard name: the second is accepted (Q-A (a)).
    expect(chips.map((r) => r["New (exact)"])).toEqual(["chip:file1", "chip:file1"]);
    expect(chips[1]!["Old (exact)"]).toBe("chip:file1");
    expect(rows.filter((r) => r.Kind === "file moved")).toHaveLength(1);
    expect(new Set(rows.map((r) => r.Change))).toEqual(new Set([`${rows[0]!.Run}-1`]));
    const receipt = (await w.fakes.sheet(FINANCE.id).readCells(OCTOBER))[1]![5]!;
    expect(receipt.chipUris).toEqual([driveFileUrl("file1")]);
  });

  it("logs a Missing Receipt Form's note added after the Details as Old and New, in the filing's Change (Q-B)", async () => {
    const name = "Kaufmuster_€38.27_09.10.2026_MDR.pdf";
    const w = await world("Snacks for the craft evening");
    w.fakes.drive.addScan(w.inboxId, "file1", name, "md5-file1");

    const result = await w.run(
      validateManifest({
        entries: [
          entry("file1", name, {
            read: { ...READ, note: "Missing Receipt Form made by Example Program GmbH" },
            target: { tab: OCTOBER, row: 2 },
            mdr: true,
          }),
        ],
      }),
    );

    expect(result.filed).toHaveLength(1);
    expect(result.problems).toEqual([]);
    expect(w.logged.refused()).toEqual([]);
    const rows = (await logRows(w.fakes, w.toolFolder)).filter((r) => FILING_KINDS.has(r.Kind!));
    const details = rows.find((r) => r.Kind === "cell" && r.Column === "Details")!;
    expect(details["Old value"]).toBe("Snacks for the craft evening");
    expect(details["New value"]).toBe("Snacks for the craft evening; Missing Receipt Form");
    expect(new Set(rows.map((r) => r.Change)).size).toBe(1);
  });
});
