import { describe, expect, it } from "vitest";
import { SameFolderNameError } from "../src/shared/google-errors";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { validateManifest, type Manifest } from "../src/tools/receipts-inbox/manifest";
import { buildInboxReport } from "../src/tools/receipts-inbox/report";
import { runFile, type InboxRunResult } from "../src/tools/receipts-inbox/run";
import { undoneKey } from "../src/tools/receipts-inbox/auto-file";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import {
  cell,
  FakeSheets,
  filledCell,
  TEST_DRIVE,
  TEST_SHEET,
  YEAR_FOLDER,
  type RowSpec,
} from "./amazon-receipts-fakes";
import { FakeInboxDrive } from "./receipts-inbox-fakes";
import { driveFileUrl } from "../src/tools/amazon-receipts/sheet-writes";
import { TEST_PROGRAM } from "./helpers/program";
import type { CellInfo } from "../src/shared/sheet-cells";
import type { ChangeKeys } from "../src/shared/write-path/changes";

// Synthetic data only. Columns are Date, Vendor, Amount, Category, Details, Receipt (0 to 5).
const JUNE = "(6) June 2026";
const RECEIPT = 5;
const DETAILS = 4;
const JUNE_FOLDER = "(6) June Receipts";
const INBOX = [YEAR_FOLDER, "TEST", "Receipts inbox"];
const aliases = parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" });
const PRODUCTION_DRIVE = { testFolder: null, isProduction: true, label: "PRODUCTION" };

const reading = { vendor: "Kaufmuster", amount: "€25.60", date: "07.06.2026", kind: "receipt", paidBy: "card" };

function manifestOf(...entries: Record<string, unknown>[]): Manifest {
  return validateManifest({ entries });
}

function scan(fileId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    fileId,
    driveName: `Scan ${fileId}.pdf`,
    md5: `md5-${fileId}`,
    localPath: `downloads/receipts-inbox/${fileId}.pdf`,
    status: "new",
    read: reading,
    ...over,
  };
}

interface World {
  sheets: FakeSheets;
  drive: FakeInboxDrive;
  inboxId: string;
  monthId: string;
  logs: string[];
  merges: { paths: readonly string[]; outPath: string }[];
  run: (
    manifest: Manifest,
    over?: {
      dryRun?: boolean;
      keys?: ChangeKeys;
      undone?: ReadonlySet<string>;
      importRecord?: () => Promise<CellInfo[][]>;
    },
  ) => Promise<InboxRunResult>;
}

/** An Import ledger tab: a card payment of €25.60 at Kaufmuster in June for each [booking date, Purchased]. */
async function withLedger(w: World, bookings: [string, string][]): Promise<void> {
  await w.sheets.addTab(
    LEDGER_TAB,
    [
      LEDGER_HEADER.map((h) => cell(h)),
      ...bookings.map(([booked, purchased], i) =>
        [`fp${i}`, booked, "-€25.60", "Kaufmuster", JUNE, "01.07.2026 10:00:00", "test.csv", purchased].map((t) =>
          cell(t),
        ),
      ),
    ],
    { hidden: true },
  );
}

const MERGED_DIR = "downloads/receipts-inbox/merged";

/** Drive has the inbox with one scan per manifest entry (ids "file1", "file2", ...), in that order. */
function world(rows: RowSpec[], scans: { name?: string; md5?: string; mimeType?: string }[] = [{}]): World {
  const sheets = new FakeSheets({ [JUNE]: rows });
  const drive = new FakeInboxDrive();
  const inboxId = drive.addPath(INBOX);
  const monthId = drive.addPath([YEAR_FOLDER, "TEST", JUNE_FOLDER]);
  scans.forEach((s, i) =>
    drive.addScan(inboxId, `file${i + 1}`, s.name ?? `Scan file${i + 1}.pdf`, s.md5 ?? `md5-file${i + 1}`, s.mimeType),
  );
  const logs: string[] = [];
  const merges: World["merges"] = [];
  const mergePdfs = async (paths: readonly string[], outPath: string) => {
    merges.push({ paths, outPath });
    return { pages: paths.length + 1, md5: `md5-merged${merges.length}` };
  };
  const run: World["run"] = (manifest, over = {}) =>
    runFile(
      {
        sheets,
        drive,
        mergePdfs,
        log: (line) => logs.push(line),
        ...(over.keys ? { keys: over.keys } : {}),
        ...(over.importRecord ? { importRecord: over.importRecord } : {}),
      },
      {
        dryRun: over.dryRun ?? false,
        manifest,
        aliases,
        program: TEST_PROGRAM,
        years: [2026],
        mergedDir: MERGED_DIR,
        targets: { sheet: TEST_SHEET, drive: TEST_DRIVE, production: false },
        ...(over.undone ? { undone: over.undone } : {}),
      },
    );
  return { sheets, drive, inboxId, monthId, logs, merges, run };
}

const kaufmusterRow: RowSpec = {
  date: "08.06.2026",
  vendor: "Kaufmuster",
  amount: "€25.60",
  category: "Food/Drinks",
};

describe("runFile: filing a matched receipt", () => {
  it("moves the file to the month folder under the standard name, writes the chip and marks the entry filed", async () => {
    const w = world([kaufmusterRow]);
    const result = await w.run(manifestOf(scan("file1")));

    const file = w.drive.files[0]!;
    expect(file.name).toBe("Kaufmuster_€25.60_08.06.2026.pdf");
    expect(file.folderId).toBe(w.monthId);
    expect(file.appProperties).toEqual({ receiptMd5: "md5-file1" });
    expect(w.sheets.cellAt(JUNE, 1, RECEIPT).chipUris).toEqual([driveFileUrl("file1")]);

    expect(result.manifest.entries[0]).toMatchObject({
      status: "filed",
      filed: { tab: JUNE, row: 2, name: "Kaufmuster_€25.60_08.06.2026.pdf" },
    });
    expect(result.filed).toHaveLength(1);
    expect(result.filed[0]).toMatchObject({ name: "Kaufmuster_€25.60_08.06.2026.pdf", receipt: "chip" });
    expect(result.needsYou).toEqual([]);
    expect(result.problems).toEqual([]);
  });

  it("writes the chip again after the move, so the cell shows the file's new name", async () => {
    const w = world([kaufmusterRow]);
    const movesAtWrite: number[] = [];
    const write = w.sheets.writeCells.bind(w.sheets);
    w.sheets.writeCells = async (sheetId, writes) => {
      movesAtWrite.push(w.drive.moves.length);
      return write(sheetId, writes);
    };
    await w.run(manifestOf(scan("file1")));

    const chipWrites = w.sheets.writes.filter((x) =>
      x.writes.some((c) => c.row === 1 && c.col === RECEIPT && c.value.kind === "fileChip"),
    );
    expect(chipWrites).toHaveLength(2);
    expect(movesAtWrite.at(-1)).toBe(1);
    expect(w.sheets.writes.at(-1)!.writes).toEqual([
      { row: 1, col: RECEIPT, value: { kind: "fileChip", uri: driveFileUrl("file1") } },
    ]);
  });

  it("creates the month folder when it is missing", async () => {
    const w = world([{ ...kaufmusterRow, date: "08.06.2026" }]);
    w.drive.folders.splice(
      w.drive.folders.findIndex((f) => f.name === JUNE_FOLDER),
      1,
    );
    await w.run(manifestOf(scan("file1")));
    expect(w.drive.folders.some((f) => f.name === JUNE_FOLDER)).toBe(true);
    expect(w.drive.files[0]!.name).toBe("Kaufmuster_€25.60_08.06.2026.pdf");
  });

  describe("a month with two folders (#683)", () => {
    async function twoFolders(scans?: Parameters<typeof world>[1]) {
      const w = world([kaufmusterRow], scans);
      const { parentId, name } = w.drive.folders.find((f) => f.id === w.monthId)!;
      const newer = await w.drive.createFolder(parentId, name);
      return { ...w, newer };
    }

    it("files into the older one, under a name that is free in both", async () => {
      const w = await twoFolders();
      w.drive.addFile(w.newer, "Kaufmuster_€25.60_08.06.2026.pdf");
      const result = await w.run(manifestOf(scan("file1")));
      expect([result.filed.length, result.problems]).toEqual([1, []]);
      expect(w.drive.files[0]).toMatchObject({ folderId: w.monthId, name: "Kaufmuster_€25.60_08.06.2026(2).pdf" });
    });

    it("puts a receipt of two pages in the older one, with the file made of them", async () => {
      const w = await twoFolders([{}, {}]);
      const pages = [scan("file1", { parts: ["Scan file2.pdf"] }), scan("file2")];
      expect((await w.run(manifestOf(...pages))).filed).toHaveLength(1);
      expect(w.drive.files.filter((f) => f.folderId === w.monthId)).toHaveLength(3);
      expect(w.drive.files).toHaveLength(3);
    });

    it("finds a copy in the newer one", async () => {
      const w = await twoFolders();
      w.drive.addScan(w.newer, "old", "By hand.pdf", "md5-file1");
      const result = await w.run(manifestOf(scan("file1")));
      expect([result.filed, result.needsYou.map((n) => n.kind)]).toEqual([[], ["duplicate"]]);
    });

    it("still fails when the inbox is there twice", async () => {
      const w = await twoFolders();
      const { parentId, name } = w.drive.folders.find((f) => f.id === w.inboxId)!;
      await w.drive.createFolder(parentId, name);
      await expect(w.run(manifestOf(scan("file1")))).rejects.toThrow(SameFolderNameError);
    });
  });

  it("gives a second receipt for the same name a (2) suffix", async () => {
    const w = world([kaufmusterRow]);
    w.drive.addFile(w.monthId, "Kaufmuster_€25.60_08.06.2026.pdf");
    await w.run(manifestOf(scan("file1")));
    expect(w.drive.files[0]!.name).toBe("Kaufmuster_€25.60_08.06.2026(2).pdf");
  });

  it("does nothing new on a second run", async () => {
    const w = world([kaufmusterRow]);
    const first = await w.run(manifestOf(scan("file1")));
    const writesAfterFirst = w.sheets.writes.length;
    const movesAfterFirst = w.drive.moves.length;

    const second = await w.run(first.manifest);
    expect(w.sheets.writes.length).toBe(writesAfterFirst);
    expect(w.drive.moves.length).toBe(movesAfterFirst);
    expect(second.filed).toEqual([]);
    expect(second.needsYou).toEqual([]);
    expect(second.manifest).toEqual(first.manifest);
  });

  it("changes nothing in a dry run, and reports what it would file", async () => {
    const w = world([kaufmusterRow]);
    const result = await w.run(manifestOf(scan("file1")), { dryRun: true });
    expect(w.sheets.writes).toEqual([]);
    expect(w.drive.moves).toEqual([]);
    expect(w.drive.files[0]!.folderId).toBe(w.inboxId);
    expect(result.filed[0]).toMatchObject({ name: "Kaufmuster_€25.60_08.06.2026.pdf" });
    expect(result.manifest.entries[0]!.status).toBe("new");
  });

  it("files a receipt for a row a person named, and notes the difference in Details", async () => {
    const w = world([{ ...kaufmusterRow, amount: "€27.10", date: "20.06.2026" }]);
    const result = await w.run(manifestOf(scan("file1", { target: { tab: JUNE, row: 2 } })));
    expect(w.drive.files[0]!.name).toBe("Kaufmuster_€27.10_20.06.2026.pdf");
    expect(w.sheets.cellAt(JUNE, 1, DETAILS).text).toBe("Receipt €25.60; charge €27.10");
    expect(result.filed[0]).toMatchObject({ how: "target" });
  });
});

describe("runFile: one payment in several scans", () => {
  // file1 is the card slip for the charge; file2 is the itemised bill, a different total.
  const slipAndBill = () =>
    manifestOf(
      scan("file1", { parts: ["Scan file2.pdf"] }),
      scan("file2", {
        read: { vendor: "Kaufmuster", amount: "€18.00", date: "07.06.2026", kind: "invoice", paidBy: "card" },
      }),
    );

  it("combines the scans into one file for the chip, and files each scan under its own name", async () => {
    const w = world([kaufmusterRow], [{}, {}]);
    const result = await w.run(slipAndBill());

    expect(w.merges).toEqual([
      {
        paths: ["downloads/receipts-inbox/file1.pdf", "downloads/receipts-inbox/file2.pdf"],
        outPath: `${MERGED_DIR}/file1.pdf`,
      },
    ]);
    expect(w.drive.uploads).toMatchObject([
      {
        folderId: w.monthId,
        name: "Kaufmuster_€25.60_08.06.2026.pdf",
        localPath: `${MERGED_DIR}/file1.pdf`,
        mimeType: "application/pdf",
        appProperties: { receiptMd5: "md5-merged1" },
      },
    ]);
    expect(w.sheets.cellAt(JUNE, 1, RECEIPT).chipUris).toEqual([driveFileUrl("upload1")]);

    const byId = (id: string) => w.drive.files.find((f) => f.id === id)!;
    expect(byId("file1")).toMatchObject({
      folderId: w.monthId,
      name: "Kaufmuster_€25.60_07.06.2026.pdf",
      appProperties: { receiptMd5: "md5-file1", mergedInto: "upload1" },
    });
    expect(byId("file2")).toMatchObject({
      folderId: w.monthId,
      name: "Kaufmuster_€18.00_07.06.2026.pdf",
      appProperties: { receiptMd5: "md5-file2", mergedInto: "upload1" },
    });

    expect(result.manifest.entries).toMatchObject([
      {
        status: "filed",
        filed: {
          tab: JUNE,
          row: 2,
          name: "Kaufmuster_€25.60_07.06.2026.pdf",
          merged: { fileId: "upload1", name: "Kaufmuster_€25.60_08.06.2026.pdf" },
        },
      },
      { status: "filed", filed: { tab: JUNE, row: 2, name: "Kaufmuster_€18.00_07.06.2026.pdf" } },
    ]);
    expect(result.filed).toHaveLength(1);
    expect(result.filed[0]).toMatchObject({
      name: "Kaufmuster_€25.60_08.06.2026.pdf",
      pages: 3,
      scans: [
        { driveName: "Scan file1.pdf", name: "Kaufmuster_€25.60_07.06.2026.pdf" },
        { driveName: "Scan file2.pdf", name: "Kaufmuster_€18.00_07.06.2026.pdf" },
      ],
    });
    expect(result.needsYou).toEqual([]);
    expect(result.waiting).toEqual([]);
    expect(result.problems).toEqual([]);
  });

  it("combines in a dry run, but uploads, writes and moves nothing", async () => {
    const w = world([kaufmusterRow], [{}, {}]);
    const result = await w.run(slipAndBill(), { dryRun: true });
    expect(w.merges).toHaveLength(1);
    expect(w.drive.uploads).toEqual([]);
    expect(w.drive.moves).toEqual([]);
    expect(w.sheets.writes).toEqual([]);
    expect(result.filed[0]).toMatchObject({ name: "Kaufmuster_€25.60_08.06.2026.pdf", pages: 3 });
    expect(result.manifest.entries.map((e) => e.status)).toEqual(["new", "new"]);
  });

  it("does nothing new on a second run", async () => {
    const w = world([kaufmusterRow], [{}, {}]);
    const first = await w.run(slipAndBill());
    const second = await w.run(first.manifest);
    expect(w.drive.uploads).toHaveLength(1);
    expect(second.filed).toEqual([]);
    expect(second.needsYou).toEqual([]);
  });

  it("keeps the whole group in the inbox when a part has no reading", async () => {
    const w = world([kaufmusterRow], [{}, {}]);
    const result = await w.run(
      manifestOf(scan("file1", { parts: ["Scan file2.pdf"] }), scan("file2", { read: { unreadable: "page 2 only" } })),
    );
    expect(result.needsYou.map((n) => [n.kind, n.driveName])).toEqual([["part-unread", "Scan file1.pdf"]]);
    expect(result.needsYou[0]!.message).toMatch(/Scan file2\.pdf/);
    expect(w.merges).toEqual([]);
    expect(w.sheets.writes).toEqual([]);
    expect(w.drive.moves).toEqual([]);
  });

  it("keeps the whole group in the inbox when a part's content is already in the month folder", async () => {
    const w = world([kaufmusterRow], [{}, {}]);
    w.drive.addScan(w.monthId, "earlier", "Kaufmuster_€18.00_07.06.2026.pdf", "md5-file2");
    const result = await w.run(slipAndBill());
    expect(result.needsYou.map((n) => [n.kind, n.driveName])).toEqual([["duplicate", "Scan file1.pdf"]]);
    expect(w.drive.uploads).toEqual([]);
    expect(w.drive.moves).toEqual([]);
  });

  it("leaves a scan marked as a duplicate in the inbox and lists it with the scan kept", async () => {
    const w = world([kaufmusterRow], [{}, {}]);
    const result = await w.run(manifestOf(scan("file1", { duplicateOf: "Scan file2.pdf" }), scan("file2")));
    expect(result.duplicates).toEqual([{ driveName: "Scan file1.pdf", keptAs: "Scan file2.pdf" }]);
    expect(result.filed.map((f) => f.driveName)).toEqual(["Scan file2.pdf"]);
    expect(result.needsYou).toEqual([]);
    expect(w.drive.files.find((f) => f.id === "file1")!.folderId).toBe(w.inboxId);
    expect(result.manifest.entries[0]!.status).toBe("new");
  });

  it("leaves a discarded scan out, lists it with its reason and never files it", async () => {
    const w = world([kaufmusterRow], [{}, {}]);
    const result = await w.run(manifestOf(scan("file1", { discarded: "not for the sheet" }), scan("file2")));
    expect(result.discarded).toEqual([{ driveName: "Scan file1.pdf", reason: "not for the sheet" }]);
    expect(result.filed.map((f) => f.driveName)).toEqual(["Scan file2.pdf"]);
    expect(result.needsYou).toEqual([]);
    expect(w.drive.files.find((f) => f.id === "file1")!.folderId).toBe(w.inboxId);
    expect(result.manifest.entries[0]!.status).toBe("new");
  });
});

describe("runFile: what stays in the inbox", () => {
  it("leaves a receipt with no bank row waiting, and writes nothing", async () => {
    const w = world([{ ...kaufmusterRow, amount: "€99.00" }]);
    const result = await w.run(manifestOf(scan("file1")));
    expect(result.waiting).toHaveLength(1);
    expect(result.waiting[0]).toMatchObject({ driveName: "Scan file1.pdf" });
    expect(w.drive.files[0]!.folderId).toBe(w.inboxId);
    expect(w.sheets.writes).toEqual([]);
    expect(result.manifest.entries[0]!.status).toBe("new");
  });

  it("lists a receipt paid with a personal card as Personal card?, even on an exact match: no move, no manifest change (Q2 (b))", async () => {
    const w = world([kaufmusterRow, { ...kaufmusterRow, vendor: "Frischmuster", amount: "€30.00" }], [{}, {}]);
    const result = await w.run(
      manifestOf(
        scan("file1", { read: { ...reading, card: "1111" } }),
        scan("file2", { read: { ...reading, amount: "€30.00", card: "4321" } }),
      ),
    );
    expect(result.filed.map((f) => f.driveName)).toEqual(["Scan file2.pdf"]);
    expect(result.needsYou).toEqual([
      expect.objectContaining({ kind: "personal-card?", driveName: "Scan file1.pdf", candidates: [] }),
    ]);
    expect(w.drive.files.find((f) => f.id === "file1")!.folderId).toBe(w.inboxId);
    expect(w.drive.folders.some((f) => f.name === "Personal cards")).toBe(false);
    expect(result.manifest.entries[0]).toEqual(
      manifestOf(scan("file1", { read: { ...reading, card: "1111" } })).entries[0],
    );
    expect(result.counts).toMatchObject({ waiting: 0, filed: 1, needsYou: { "personal-card?": 1 } });
    const report = buildInboxReport(result, {
      date: "2026-10-28",
      sheetLabel: "test copy",
      driveLabel: "test folder",
    }).toString();
    expect(report).toContain("| Needs you: personal card? | 1 |");
    expect(report).toContain("### Personal card?");
    expect(report).toContain("| Scan file1.pdf | Kaufmuster €25.60 07.06.2026 (receipt) |");
    expect(report).not.toContain("1111");
    expect(report).not.toContain("Personal cards");
  });

  it("lists a personal-card receipt in a dry run too, and again on the next run until a person settles it", async () => {
    const w = world([{ ...kaufmusterRow, vendor: "Frischmuster" }]);
    const manifest = manifestOf(scan("file1", { read: { ...reading, card: "1111" } }));
    const dry = await w.run(manifest, { dryRun: true });
    const first = await w.run(manifest);
    const second = await w.run(first.manifest);
    expect(w.drive.moves).toEqual([]);
    for (const r of [dry, first, second]) expect(r.needsYou.map((n) => n.kind)).toEqual(["personal-card?"]);
    expect(second.manifest).toEqual(manifest);
  });

  it("lists a receipt paid in cash under Paid in cash, even on an exact row, and leaves it in the inbox", async () => {
    const w = world([kaufmusterRow]);
    const result = await w.run(manifestOf(scan("file1", { read: { ...reading, paidBy: "cash" } })));
    expect(result.cash).toEqual([
      { fileId: "file1", driveName: "Scan file1.pdf", reading: expect.objectContaining({ paidBy: "cash" }) },
    ]);
    expect(result.filed).toEqual([]);
    expect(result.waiting).toEqual([]);
    expect(result.needsYou).toEqual([]);
    expect(result.counts).toMatchObject({ cash: 1, filed: 0, waiting: 0 });
    expect(w.drive.files[0]!.folderId).toBe(w.inboxId);
    expect(w.sheets.writes).toEqual([]);
    expect(result.manifest.entries[0]!.status).toBe("new");
    const report = buildInboxReport(result, {
      date: "2026-11-19",
      sheetLabel: "test copy",
      driveLabel: "test folder",
    }).toString();
    expect(report).toContain("| Paid in cash | 1 |");
    expect(report).toContain("| Scan file1.pdf | Kaufmuster €25.60 07.06.2026 (receipt) |");
  });

  it("files a receipt paid in cash on a row a person named", async () => {
    const w = world([kaufmusterRow]);
    const result = await w.run(
      manifestOf(scan("file1", { read: { ...reading, paidBy: "cash" }, target: { tab: JUNE, row: 2 } })),
    );
    expect(result.filed).toEqual([expect.objectContaining({ driveName: "Scan file1.pdf", how: "target" })]);
    expect(result.cash).toEqual([]);
  });

  it("files a receipt paid by transfer only when its vendor agrees", async () => {
    const w = world([{ ...kaufmusterRow, vendor: "Discounto" }]);
    const result = await w.run(manifestOf(scan("file1", { read: { ...reading, paidBy: "transfer" } })));
    expect(result.filed).toEqual([]);
    expect(result.needsYou.map((n) => n.kind)).toEqual(["vendor-disagrees"]);
    const report = buildInboxReport(result, {
      date: "2026-11-19",
      sheetLabel: "test copy",
      driveLabel: "test folder",
    }).toString();
    expect(report).toContain("| Needs you: invoice or transfer: the vendor does not agree | 1 |");
  });

  it("keeps a file whose MD5 is already in the month folder in the inbox, as a duplicate", async () => {
    const w = world([kaufmusterRow]);
    w.drive.addScan(w.monthId, "earlier", "Kaufmuster_€25.60_08.06.2026.pdf", "md5-file1");
    const result = await w.run(manifestOf(scan("file1")));
    expect(result.needsYou.map((n) => n.kind)).toEqual(["duplicate"]);
    expect(w.drive.moves).toEqual([]);
    expect(w.sheets.writes).toEqual([]);
    expect(result.manifest.entries[0]!.status).toBe("new");
  });

  it("sends an ambiguous receipt, an unreadable scan, an unread scan and a non-PDF to Needs you", async () => {
    const w = world(
      [kaufmusterRow, { ...kaufmusterRow, vendor: "Discounto" }],
      [{}, { name: "Scan file2.pdf" }, { name: "Scan file3.pdf" }, { name: "Photo.jpg", mimeType: "image/jpeg" }],
    );
    const manifest = manifestOf(
      scan("file1", { read: { ...reading, vendor: "Bakery" } }),
      scan("file2", { read: { unreadable: "blurred" } }),
      scan("file3", { read: null }),
    );
    const result = await w.run(manifest);
    expect(result.needsYou.map((n) => [n.kind, n.driveName])).toEqual([
      ["ambiguous", "Scan file1.pdf"],
      ["unreadable", "Scan file2.pdf"],
      ["unread", "Scan file3.pdf"],
      ["not-a-pdf", "Photo.jpg"],
    ]);
    expect(w.drive.moves).toEqual([]);
  });

  it("skips a row that was filled by hand since the sheet was read, and leaves the file in the inbox", async () => {
    const w = world([kaufmusterRow]);
    w.sheets.onRead = (_title, count, grid) => {
      if (count === 2) grid[1]![RECEIPT] = cell("by hand");
    };
    const result = await w.run(manifestOf(scan("file1")));
    expect(result.needsYou.map((n) => n.kind)).toEqual(["sheet-skip"]);
    expect(w.drive.files[0]!.folderId).toBe(w.inboxId);
    expect(result.manifest.entries[0]!.status).toBe("new");
  });
});

describe("runFile: the auto-file rule's tie-breaks, from the Import ledger (#61)", () => {
  const twoRows = (): World => world([kaufmusterRow, { ...kaufmusterRow, date: "09.06.2026" }]);
  const ledgerReads = (w: World) => w.sheets.reads.get(LEDGER_TAB) ?? 0;

  it("files on the one row bought on the receipt's date, and reads the ledger tab once, never writing it", async () => {
    const w = twoRows();
    await withLedger(w, [
      ["08.06.2026", "07.06.2026 12:00:00"],
      ["09.06.2026", "08.06.2026 12:00:00"],
    ]);
    const result = await w.run(manifestOf(scan("file1")));
    expect(result.filed).toEqual([
      expect.objectContaining({ how: "purchase-date", row: expect.objectContaining({ rowIndex: 1 }) }),
    ]);
    expect(result.needsYou).toEqual([]);
    expect(ledgerReads(w)).toBe(1);
    expect(w.sheets.writes.filter((x) => x.title === LEDGER_TAB)).toEqual([]);
    const report = buildInboxReport(result, {
      date: "2026-11-19",
      sheetLabel: "test copy",
      driveLabel: "test folder",
    }).toString();
    expect(report).toContain("| the bank's purchase date |");
    expect(report).toContain("Purchase dates: the Import ledger tab, read only.");
  });

  it("files twins one to one, by Drive name", async () => {
    const w = world([kaufmusterRow, { ...kaufmusterRow }], [{ name: "Scan b.pdf" }, { name: "Scan a.pdf" }]);
    await withLedger(w, [
      ["08.06.2026", "07.06.2026 12:00:00"],
      ["08.06.2026", "07.06.2026 12:00:00"],
    ]);
    const result = await w.run(
      manifestOf(scan("file1", { driveName: "Scan b.pdf" }), scan("file2", { driveName: "Scan a.pdf" })),
      { dryRun: true },
    );
    expect(result.filed.map((f) => [f.driveName, f.row.rowIndex, f.how])).toEqual([
      ["Scan b.pdf", 2, "twin"],
      ["Scan a.pdf", 1, "twin"],
    ]);
    const report = buildInboxReport(result, {
      date: "2026-11-19",
      sheetLabel: "test copy",
      driveLabel: "test folder",
    }).toString();
    expect(report).toContain("| twins |");
  });

  it("with no ledger tab, says so and leaves the tie to a person", async () => {
    const w = twoRows();
    const result = await w.run(manifestOf(scan("file1")), { dryRun: true });
    expect(result.needsYou.map((n) => n.kind)).toEqual(["ambiguous"]);
    expect(ledgerReads(w)).toBe(0);
    const report = buildInboxReport(result, {
      date: "2026-11-19",
      sheetLabel: "test copy",
      driveLabel: "test folder",
    }).toString();
    expect(report).toContain("No Import ledger tab. No tie was broken by the bank's purchase date or as twins.");
  });

  it("with a ledger tab it can't read, says why and leaves the tie to a person", async () => {
    const w = twoRows();
    await w.sheets.addTab(LEDGER_TAB, [[cell("Not a ledger")]]);
    const result = await w.run(manifestOf(scan("file1")), { dryRun: true });
    expect(result.needsYou.map((n) => n.kind)).toEqual(["ambiguous"]);
    expect(result.problems).toEqual([]);
    expect(result.ledgerNote).toMatch(/^The Import ledger tab can't be read \(No header row .*\)\. No tie was broken/);
  });

  describe("with the record from outside the finance sheet", () => {
    const record = (...bookings: [string, string][]): CellInfo[][] => [
      LEDGER_HEADER.map((h) => cell(h)),
      ...bookings.map(([booked, purchased], i) =>
        [`fp${i}`, booked, "-€25.60", "Kaufmuster", JUNE, "", "test.csv", purchased].map((t) => cell(t)),
      ),
    ];

    it("uses it, says so, and never looks at the finance sheet's own tab", async () => {
      const w = twoRows();
      // The old hidden tab says the other line.
      await withLedger(w, [
        ["08.06.2026", "08.06.2026 12:00:00"],
        ["09.06.2026", "07.06.2026 12:00:00"],
      ]);
      let reads = 0;
      const result = await w.run(manifestOf(scan("file1")), {
        importRecord: async () => {
          reads++;
          return record(["08.06.2026", "07.06.2026 12:00:00"], ["09.06.2026", "08.06.2026 12:00:00"]);
        },
      });
      expect(result.filed).toEqual([
        expect.objectContaining({ how: "purchase-date", row: expect.objectContaining({ rowIndex: 1 }) }),
      ]);
      expect(reads).toBe(1);
      expect(ledgerReads(w)).toBe(0);
      expect(result.ledgerNote).toBe("Purchase dates: the Import ledger tab in the tool spreadsheet, read only.");
    });

    it.each<[string, () => Promise<CellInfo[][]>, RegExp]>([
      ["that can't be reached", () => Promise.reject(new Error("no answer")), /can't be read \(no answer\)\. No tie/],
      ["with no header", async () => [[cell("Not a ledger")]], /can't be read \(No header row .*\)\. No tie/],
      ["that is empty", async () => record(), /^The Import ledger tab in the tool spreadsheet is empty\. No tie/],
    ])("%s: leaves the tie to a person, and files the rest", async (_what, importRecord, note) => {
      const w = world(
        [kaufmusterRow, { ...kaufmusterRow, date: "09.06.2026" }, { ...kaufmusterRow, amount: "€31.00" }],
        [{}, {}],
      );
      const result = await w.run(manifestOf(scan("file1"), scan("file2", { read: { ...reading, amount: "€31.00" } })), {
        importRecord,
      });
      expect(result.needsYou.map((n) => [n.fileId, n.kind])).toEqual([["file1", "ambiguous"]]);
      expect(result.filed.map((f) => f.fileId)).toEqual(["file2"]);
      expect(result.problems).toEqual([]);
      expect(result.ledgerNote).toMatch(note);
    });

    it("that is empty pairs no twins: their rows may have been bought on two days", async () => {
      // Two rows booked on one day, the card used on two. Two receipts of the first day: one at most is one of theirs.
      const bought = ["07.06.2026 12:00:00", "06.06.2026 12:00:00"];
      const twoDays = record(...bought.map((at): [string, string] => ["08.06.2026", at]));
      for (const cells of [twoDays, record()]) {
        const w = world([kaufmusterRow, { ...kaufmusterRow }], [{}, {}]);
        const result = await w.run(manifestOf(scan("file1"), scan("file2")), { importRecord: async () => cells });
        expect(result.filed).toEqual([]);
        expect(result.needsYou).toHaveLength(2);
      }
    });
  });

  it("never puts a receipt back on a row an undo took it off: it lists it for a person", async () => {
    const w = world([kaufmusterRow]);
    const result = await w.run(manifestOf(scan("file1")), {
      undone: new Set([undoneKey("file1", { tab: JUNE, rowIndex: 1 })]),
    });
    expect(result.filed).toEqual([]);
    expect(result.needsYou).toEqual([
      expect.objectContaining({ kind: "undone", candidates: [expect.objectContaining({ rowIndex: 1 })] }),
    ]);
    const report = buildInboxReport(result, {
      date: "2026-11-19",
      sheetLabel: "test copy",
      driveLabel: "test folder",
    }).toString();
    expect(report).toContain("| Needs you: taken off this row by an undo | 1 |");
  });
});

describe("runFile: a possible copy of a receipt already on the sheet (Q3 follow-up)", () => {
  const filledKaufmuster: RowSpec = { ...kaufmusterRow, receipt: filledCell("Kaufmuster_€25.60_08.06.2026.pdf") };

  it("lists a scan whose one filled row already has a receipt as a possible copy, naming the row: no move, no manifest change", async () => {
    const w = world([filledKaufmuster]);
    const manifest = manifestOf(scan("file1"));
    const result = await w.run(manifest);
    expect(result.needsYou).toEqual([
      expect.objectContaining({
        kind: "copy?",
        driveName: "Scan file1.pdf",
        reading: expect.objectContaining({ vendor: "Kaufmuster" }),
        candidates: [expect.objectContaining({ tab: JUNE, rowIndex: 1 })],
      }),
    ]);
    expect(w.drive.files[0]!.folderId).toBe(w.inboxId);
    expect(w.drive.folders.some((f) => f.name === "Duplicates")).toBe(false);
    expect(result.manifest).toEqual(manifest);
    expect(result.waiting).toEqual([]);
    expect(result.counts).toMatchObject({ waiting: 0, needsYou: { "copy?": 1 } });
    expect(w.sheets.writes).toEqual([]);
  });

  it("lists it again on the next run, and in a dry run, until a person settles it", async () => {
    const w = world([filledKaufmuster]);
    const dry = await w.run(manifestOf(scan("file1")), { dryRun: true });
    const first = await w.run(manifestOf(scan("file1")));
    const second = await w.run(first.manifest);
    expect(w.drive.moves).toEqual([]);
    for (const r of [dry, first, second]) expect(r.needsYou.map((n) => n.kind)).toEqual(["copy?"]);
  });

  it("keeps waiting when the filled row is another vendor, or when two filled rows could be it", async () => {
    const w = world(
      [
        { ...filledKaufmuster, vendor: "Frischmuster" },
        { ...filledKaufmuster, date: "09.06.2026", vendor: "Discounto" },
      ],
      [{}, {}],
    );
    const two = world([filledKaufmuster, { ...filledKaufmuster, date: "09.06.2026" }]);
    expect((await w.run(manifestOf(scan("file1")))).waiting).toHaveLength(1);
    expect((await two.run(manifestOf(scan("file1")))).waiting).toHaveLength(1);
    expect(w.drive.moves).toEqual([]);
    expect(two.drive.moves).toEqual([]);
  });

  it("keeps both waiting when two documents point at the same filled row, since one may be another payment", async () => {
    const w = world([filledKaufmuster], [{}, {}]);
    const result = await w.run(manifestOf(scan("file1"), scan("file2", { read: { ...reading, date: "06.06.2026" } })));
    expect(result.needsYou).toEqual([]);
    expect(result.waiting.map((x) => x.driveName)).toEqual(["Scan file1.pdf", "Scan file2.pdf"]);
    expect(w.drive.moves).toEqual([]);
  });

  it("lists each possible copy in the report with the row it matched, so a wrong match can be caught", async () => {
    const w = world([filledKaufmuster]);
    const result = await w.run(manifestOf(scan("file1")), { dryRun: true });
    const report = buildInboxReport(result, {
      date: "2026-10-28",
      sheetLabel: "test copy",
      driveLabel: "test folder",
    }).toString();
    expect(report).toContain("| Needs you: possible copy: already on the sheet | 1 |");
    expect(report).toContain("### Possible copy: already on the sheet");
    expect(report).toContain(`${JUNE} row 2: 08.06.2026 Kaufmuster €25.60`);
    expect(report).not.toContain("Duplicates");
  });
});

describe("runFile: a rescan of a receipt already filed, with another open row it could land on", () => {
  const filledKaufmuster: RowSpec = { ...kaufmusterRow, receipt: filledCell("Kaufmuster_€25.60_08.06.2026.pdf") };
  const openKaufmuster: RowSpec = { ...kaufmusterRow, date: "09.06.2026" };
  const invoice = { vendor: "Netzmuster", amount: "€41.90", date: "07.06.2026", kind: "invoice", paidBy: "transfer" };
  const netzmuster: RowSpec = { date: "15.06.2026", vendor: "Netzmuster", amount: "€41.90", category: "Telecom" };

  it("sends a receipt to a person when a filled row has its vendor, amount and date window", async () => {
    const w = world([filledKaufmuster, openKaufmuster]);
    const result = await w.run(manifestOf(scan("file1")));
    expect(result.filed).toEqual([]);
    expect(result.needsYou).toHaveLength(1);
    expect(result.needsYou[0]).toMatchObject({
      kind: "rescan?",
      driveName: "Scan file1.pdf",
      candidates: [expect.objectContaining({ tab: JUNE, rowIndex: 1 })],
    });
    expect(result.counts.needsYou).toEqual({ "rescan?": 1 });
    expect(w.drive.moves).toEqual([]);
    expect(w.sheets.writes).toEqual([]);
  });

  it("sends a scan to a person when a filed scan reads the same: vendor, amount and document date", async () => {
    const w = world([netzmuster]);
    const filedRow = { tab: JUNE, row: 2, name: "Netzmuster_€41.90_15.06.2026.pdf" };
    const result = await w.run(
      manifestOf(scan("file9", { status: "filed", filed: filedRow, read: invoice }), scan("file1", { read: invoice })),
    );
    expect(result.filed).toEqual([]);
    expect(result.needsYou.map((n) => n.kind)).toEqual(["rescan?"]);
    expect(w.sheets.writes).toEqual([]);
  });

  it("still files a monthly invoice when another month's invoice of the same amount is on the sheet", async () => {
    const w = world([
      netzmuster,
      { ...netzmuster, date: "28.06.2026", receipt: filledCell("Netzmuster_€41.90_28.06.2026.pdf") },
    ]);
    const result = await w.run(manifestOf(scan("file1", { read: invoice })));
    expect(result.filed.map((f) => f.row.rowIndex)).toEqual([1]);
    expect(result.needsYou).toEqual([]);
  });

  it("still files on a row a person named", async () => {
    const w = world([filledKaufmuster, openKaufmuster]);
    const result = await w.run(manifestOf(scan("file1", { target: { tab: JUNE, row: 3 } })));
    expect(result.filed.map((f) => f.row.rowIndex)).toEqual([2]);
    expect(result.needsYou).toEqual([]);
  });

  it("names the rescan in the report with the row it may repeat", async () => {
    const w = world([filledKaufmuster, openKaufmuster]);
    const result = await w.run(manifestOf(scan("file1")), { dryRun: true });
    const report = buildInboxReport(result, {
      date: "2026-11-02",
      sheetLabel: "test copy",
      driveLabel: "test folder",
    }).toString();
    expect(report).toContain("Rescan? Already on the sheet");
    expect(report).toContain(`${JUNE} row 2`);
  });
});

describe("runFile: a waiting entry whose file is not in the inbox", () => {
  // A run on the test copy may file from a copy of production's manifest, so every entry still waiting in
  // production's inbox is missing from the test inbox (#80).
  it("on the test Drive folder, counts it apart: not a Needs you error", async () => {
    const w = world([kaufmusterRow], [{}]);
    const result = await w.run(manifestOf(scan("file1"), scan("file9", { driveName: "Scan file9.pdf" })));

    expect(result.filed.map((f) => f.driveName)).toEqual(["Scan file1.pdf"]);
    expect(result.needsYou).toEqual([]);
    expect(result.notInTestInbox).toEqual([{ driveName: "Scan file9.pdf", missing: "Scan file9.pdf" }]);
    expect(result.counts.notInTestInbox).toBe(1);
    expect(result.manifest.entries[1]!.status).toBe("new");
  });

  it("shows the count in the report's Summary and lists each one, on the test Drive folder only", async () => {
    const w = world([kaufmusterRow], [{}]);
    const result = await w.run(manifestOf(scan("file1", { parts: ["Scan file2.pdf"] }), scan("file2"), scan("file9")), {
      dryRun: true,
    });
    const report = buildInboxReport(result, {
      date: "2026-11-14",
      sheetLabel: "test copy",
      driveLabel: "test folder",
    }).toString();

    expect(report).toContain("| Not in the test inbox (production's manifest) | 2 |");
    expect(report).not.toContain("Needs you: error");
    expect(report).toContain("## Not in the test inbox (production's manifest)");
    expect(report).toContain("| Scan file1.pdf | Scan file2.pdf |");
    expect(report).toContain("| Scan file9.pdf | Scan file9.pdf |");

    const production = buildInboxReport(await onProduction(manifestOf(scan("file1"), scan("file9"))), {
      date: "2026-11-14",
      sheetLabel: "test copy",
      driveLabel: "PRODUCTION",
    }).toString();
    expect(production).toContain("| Needs you: error | 1 |");
    expect(production).not.toContain("test inbox");
  });

  /** A dry run on the production Drive target, with only file1 in production's inbox. */
  async function onProduction(manifest: Manifest): Promise<InboxRunResult> {
    const sheets = new FakeSheets({ [JUNE]: [kaufmusterRow] });
    const drive = new FakeInboxDrive();
    drive.addScan(drive.addPath([YEAR_FOLDER, "Receipts inbox"]), "file1", "Scan file1.pdf", "md5-file1");
    return runFile(
      { sheets, drive, mergePdfs: async () => ({ pages: 1, md5: "md5-merged" }), log: () => {} },
      {
        dryRun: true,
        manifest,
        aliases,
        program: TEST_PROGRAM,
        years: [2026],
        mergedDir: MERGED_DIR,
        targets: { sheet: TEST_SHEET, drive: PRODUCTION_DRIVE, production: false },
      },
    );
  }

  it("on the production Drive target, is still a Needs you error, and nothing is counted apart", async () => {
    const result = await onProduction(manifestOf(scan("file1"), scan("file9")));

    expect(result.filed.map((f) => f.driveName)).toEqual(["Scan file1.pdf"]);
    expect(result.needsYou.map((n) => [n.kind, n.driveName, n.message])).toEqual([
      ["error", "Scan file9.pdf", "The file is not in the inbox folder any more"],
    ]);
    expect(result.notInTestInbox).toBeNull();
    expect(result.counts.notInTestInbox).toBe(0);
  });

  it("on the test Drive folder, counts a group whose part is missing, and leaves the group in the inbox", async () => {
    const w = world([kaufmusterRow], [{}]);
    const result = await w.run(manifestOf(scan("file1", { parts: ["Scan file2.pdf"] }), scan("file2")));

    expect(result.needsYou).toEqual([]);
    expect(result.notInTestInbox).toEqual([{ driveName: "Scan file1.pdf", missing: "Scan file2.pdf" }]);
    expect(result.counts.notInTestInbox).toBe(1);
    expect(w.merges).toEqual([]);
    expect(w.sheets.writes).toEqual([]);
    expect(w.drive.moves).toEqual([]);
  });

  it("on the production Drive target, a group whose part is missing is still a Needs you error", async () => {
    const result = await onProduction(manifestOf(scan("file1", { parts: ["Scan file2.pdf"] }), scan("file2")));

    expect(result.needsYou.map((n) => [n.kind, n.driveName, n.message])).toEqual([
      ["error", "Scan file1.pdf", "Part Scan file2.pdf is not in the inbox folder any more"],
    ]);
    expect(result.notInTestInbox).toBeNull();
  });

  it("on the test Drive folder, a part already filed is still an error: that is not about the test inbox", async () => {
    const w = world([kaufmusterRow], [{}, {}]);
    const result = await w.run(
      manifestOf(
        scan("file1", { parts: ["Scan file2.pdf"] }),
        scan("file2", { status: "filed", filed: { tab: JUNE, row: 2, name: "x.pdf" } }),
      ),
    );

    expect(result.needsYou.map((n) => [n.kind, n.driveName])).toEqual([["error", "Scan file1.pdf"]]);
    expect(result.notInTestInbox).toEqual([]);
  });

  // Production's manifest copied in: the main scan is missing from the test inbox too, and its part was filed on its own.
  it("on the test Drive folder, a part already filed is still an error when the main scan is missing too", async () => {
    const w = world([kaufmusterRow], []);
    const result = await w.run(
      manifestOf(
        scan("file1", { parts: ["Scan file2.pdf"] }),
        scan("file2", { status: "filed", filed: { tab: JUNE, row: 2, name: "x.pdf" } }),
      ),
      { dryRun: true },
    );

    expect(result.needsYou.map((n) => [n.kind, n.driveName, n.message])).toEqual([
      ["error", "Scan file1.pdf", "Part Scan file2.pdf is not in the inbox folder any more"],
    ]);
    expect(result.notInTestInbox).toEqual([]);
    expect(result.counts.notInTestInbox).toBe(0);
  });

  it("on the production Drive target, a missing main scan with a part already filed keeps its error", async () => {
    const result = await onProduction(
      manifestOf(
        scan("file5", { parts: ["Scan file6.pdf"] }),
        scan("file6", { status: "filed", filed: { tab: JUNE, row: 2, name: "x.pdf" } }),
      ),
    );

    expect(result.needsYou.map((n) => [n.kind, n.driveName, n.message])).toEqual([
      ["error", "Scan file5.pdf", "The file is not in the inbox folder any more"],
    ]);
    expect(result.notInTestInbox).toBeNull();
  });
});

describe("runFile: guard and the to-scan list", () => {
  it("refuses a live production target before any port is called", async () => {
    const boom = new Proxy(
      {},
      {
        get: () => () => {
          throw new Error("port called");
        },
      },
    ) as never;
    await expect(
      runFile(
        {
          sheets: boom,
          drive: boom,
          mergePdfs: boom,
          log: () => {
            throw new Error("port called");
          },
        },
        {
          dryRun: false,
          manifest: { entries: [] },
          aliases,
          program: { ...TEST_PROGRAM, personalCards: [] },
          years: [2026],
          mergedDir: "",
          targets: {
            sheet: { id: "p", isProduction: true, label: "PRODUCTION" },
            drive: TEST_DRIVE,
            production: false,
          },
        },
      ),
    ).rejects.toThrow(/Refusing to write to PRODUCTION/);
  });

  it("lists the rows still without a receipt, leaving out Amazon, filled and no-receipt rows", async () => {
    const w = world(
      [
        kaufmusterRow,
        { date: "09.06.2026", vendor: "Discounto", amount: "€6.00", category: "Food/Drinks" },
        { date: "10.06.2026", vendor: "Amazon", amount: "€11.40", category: "House Items" },
        {
          date: "11.06.2026",
          vendor: "Frischmuster",
          amount: "€7.00",
          category: "Food/Drinks",
          receipt: filledCell("x"),
        },
        { date: "12.06.2026", vendor: "Commerzbank", amount: "€2.75", category: "Bank Fees" },
        { date: "soon", vendor: "Bakery", amount: "€2.00", category: "Food/Drinks" },
      ],
      [{}],
    );
    const result = await w.run(manifestOf(scan("file1")));
    expect(result.stillWithoutReceipt.map((r) => [r.vendor, r.dateText, r.amountText])).toEqual([
      ["Discounto", "09.06.2026", "€6.00"],
      ["Bakery", "soon", "€2.00"],
    ]);
  });
});

// #52b §2.6 (#55 R3): what runFile tells the log about its Changes. The log's side (assign and under on the path)
// is pinned in write-path-changes.test.ts; the sandbox checks both together.
describe("runFile: each filing is one Change in the log", () => {
  function recordingKeys(): { calls: string[]; keys: ChangeKeys } {
    const calls: string[] = [];
    return {
      calls,
      keys: {
        assign: (key, why, what) =>
          calls.push(
            `assign ${key} "${why}" cells ${(what.cells ?? []).map((c) => `${c.tab}:${c.row}`).join(",")} files ${(what.files ?? []).join(",")}`,
          ),
        under: async (key, why, body) => {
          calls.push(`under ${key} "${why}"`);
          return body(() => "");
        },
      },
    };
  }

  it("assigns a filing's row and scan to the scan's key, before writing, with the rule as its Why", async () => {
    const w = world([kaufmusterRow]);
    const { calls, keys } = recordingKeys();

    await w.run(manifestOf(scan("file1")), { keys });

    expect(calls).toEqual([`assign file1 "Filed: the one open row with its amount" cells ${JUNE}:1 files file1`]);
  });

  it("assigns every scan of a combined payment to the main scan's key, and uploads the combined file under it", async () => {
    const w = world([kaufmusterRow], [{}, {}]);
    const { calls, keys } = recordingKeys();

    await w.run(
      manifestOf(
        scan("file1", { parts: ["Scan file2.pdf"] }),
        scan("file2", {
          read: { vendor: "Kaufmuster", amount: "€18.00", date: "07.06.2026", kind: "invoice", paidBy: "card" },
        }),
      ),
      { keys },
    );

    expect(calls).toEqual([
      `assign file1 "Filed: the one open row with its amount" cells ${JUNE}:1 files file1,file2`,
      `under file1 "Filed: the one open row with its amount"`,
    ]);
  });

  it("assigns nothing for a personal-card receipt or a possible copy: neither moves", async () => {
    const w = world(
      [kaufmusterRow, { ...kaufmusterRow, amount: "€30.00", receipt: filledCell("Kaufmuster_€30.00_08.06.2026.pdf") }],
      [{}, {}],
    );
    const { calls, keys } = recordingKeys();

    const result = await w.run(
      manifestOf(
        scan("file1", { read: { ...reading, card: "1111" } }),
        scan("file2", { read: { ...reading, amount: "€30.00" } }),
      ),
      { keys },
    );

    expect(result.needsYou.map((n) => n.kind)).toEqual(["personal-card?", "copy?"]);
    expect(calls).toEqual([]);
  });

  it("gives a filing by the bank's purchase date its own Why", async () => {
    const w = world([kaufmusterRow, { ...kaufmusterRow, date: "09.06.2026" }]);
    await withLedger(w, [
      ["08.06.2026", "07.06.2026 12:00:00"],
      ["09.06.2026", "08.06.2026 12:00:00"],
    ]);
    const { calls, keys } = recordingKeys();

    await w.run(manifestOf(scan("file1")), { keys });

    expect(calls).toEqual([
      `assign file1 "Filed: the one open row bought on the receipt's date" cells ${JUNE}:1 files file1`,
    ]);
  });

  it("changes nothing else: a dry run with keys files nothing and assigns as a live run would", async () => {
    const w = world([kaufmusterRow]);
    const { calls, keys } = recordingKeys();

    const result = await w.run(manifestOf(scan("file1")), { keys, dryRun: true });

    expect(result.filed).toHaveLength(1);
    expect(w.drive.moves).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});
