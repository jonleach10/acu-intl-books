// runFile with `recover`, as the app's step runs it, when Google fails part-way: what is on the sheet is filed, nobody is
// told to delete a receipt in use, and the next run finishes what is left. Without it, receipts-inbox-file-worlds.test.ts
// holds the command line to what it always did. Synthetic data only.

import { describe, expect, it } from "vitest";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { type Manifest, type ManifestEntry, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { type InboxRunResult, runFile } from "../src/tools/receipts-inbox/run";
import type { CellInfo } from "../src/shared/sheet-cells";
import {
  cell,
  FakeSheets,
  filledCell,
  type RowSpec,
  TEST_DRIVE,
  TEST_SHEET,
  YEAR_FOLDER,
} from "./amazon-receipts-fakes";
import { TEST_PROGRAM } from "./helpers/program";
import { FakeInboxDrive } from "./receipts-inbox-fakes";

const JUNE = "(6) June 2026";
const JULY = "(7) July 2026";
const RECEIPT = 5;
const FOLDERS = { [JUNE]: "(6) June Receipts", [JULY]: "(7) July Receipts" };
const TOP = [YEAR_FOLDER, "TEST"];

const JUNE_ROW: RowSpec = { date: "08.06.2026", vendor: "Kaufmuster", amount: "€25.60" };
const JULY_ROW: RowSpec = { date: "08.07.2026", vendor: "Example Books", amount: "€30.00" };
const JUNE_READ = { vendor: "Kaufmuster", amount: "€25.60", date: "07.06.2026", kind: "receipt", paidBy: "card" };
const JULY_READ = { ...JUNE_READ, vendor: "Example Books", amount: "€30.00", date: "07.07.2026" };

const scan = (fileId: string, read: object = JUNE_READ, over: object = {}) => ({
  fileId,
  driveName: `Scan ${fileId}.pdf`,
  md5: `md5-${fileId}`,
  localPath: `downloads/receipts-inbox/${fileId}.pdf`,
  status: "new",
  read,
  ...over,
});
/** A June receipt of two pages. */
const PAGES = [
  scan("p1", JUNE_READ, { parts: ["Scan p2.pdf"] }),
  scan("p2", { ...JUNE_READ, amount: "€3.00", kind: "invoice" }),
];

/** The sheet, the inbox and the entries, which each run hands on to the next: they are never a manifest file. */
function world(entries: object[], rows: Record<string, RowSpec[]> = { [JUNE]: [JUNE_ROW], [JULY]: [JULY_ROW] }) {
  const sheets = new FakeSheets(rows);
  const drive = new FakeInboxDrive();
  const inbox = drive.addPath([...TOP, "Receipts inbox"]);
  let manifest: Manifest = validateManifest({ entries });
  for (const e of manifest.entries) if (e.status === "new") drive.addScan(inbox, e.fileId, e.driveName, e.md5);
  const run = async (dryRun = false): Promise<InboxRunResult> => {
    const result = await runFile(
      { sheets, drive, mergePdfs: async () => ({ pages: 2, md5: "md5-merged" }), log: () => {} },
      {
        dryRun,
        manifest,
        aliases: parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" }),
        program: TEST_PROGRAM,
        years: [2026],
        mergedDir: "downloads/receipts-inbox/merged",
        targets: { sheet: TEST_SHEET, drive: TEST_DRIVE, production: false },
        recover: true,
      },
    );
    if (!dryRun) manifest = result.manifest;
    return result;
  };
  const write = sheets.writeCells.bind(sheets);
  return {
    sheets,
    drive,
    run,
    /** More scans in the inbox. */
    add(...more: object[]) {
      const { entries: added } = validateManifest({ entries: more });
      manifest.entries.push(...added);
      for (const e of added) drive.addScan(inbox, e.fileId, e.driveName, e.md5);
    },
    /** What a person decides about the scan, such as a row they name for it. */
    decide(id: string, decision: Partial<ManifestEntry>) {
      Object.assign(
        manifest.entries.find((e) => e.fileId === id)!,
        decision,
      );
    },
    entry: (id: string) => manifest.entries.find((e) => e.fileId === id)!,
    /** Writes to this tab fail: before they land, or once they have. */
    failWrites(tab: string, landed = false, then: () => void = () => {}) {
      sheets.writeCells = async (sheetId, writes) => {
        if (sheetId !== sheets.tab(tab).sheetId) return write(sheetId, writes);
        if (landed) await write(sheetId, writes);
        then();
        throw new Error("Backend error");
      };
    },
    googleIsBack() {
      sheets.writeCells = write;
      drive.failMove = null;
    },
    chipOf: (tab: string, row = 1): string | undefined =>
      /\/d\/([^/]+)/.exec(sheets.tab(tab).grid[row]![RECEIPT]!.chipUris[0] ?? "")?.[1],
    /** Each file's folder and name. */
    where: (id: string) => {
      const file = drive.files.find((f) => f.id === id)!;
      return `${drive.folderName(file.folderId)} / ${file.name}`;
    },
    statusOf: (id: string) => manifest.entries.find((e) => e.fileId === id)!.status,
  };
}

const errors = (r: InboxRunResult) => r.needsYou.map((n) => `${n.fileId}: ${n.message}`);
const IN_JUNE = `${FOLDERS[JUNE]} / Kaufmuster_€25.60_08.06.2026.pdf`;

describe("a run in which nothing fails", () => {
  it("makes the calls to Google it made before a failure could be recovered from, in that order", async () => {
    const w = world([...PAGES, scan("july", JULY_READ)]);
    const calls: string[] = [];
    const watch = (port: object, names: string[]) => {
      for (const name of names) {
        const own = (port as Record<string, (...args: unknown[]) => unknown>)[name]!.bind(port);
        Object.assign(port, {
          [name]: (...args: unknown[]) => {
            calls.push([name, ...args.slice(0, 1).filter((a) => typeof a !== "object")].join(" "));
            return own(...args);
          },
        });
      }
    };
    watch(w.sheets, ["listTabs", "readCells", "writeCells"]);
    watch(w.drive, ["findFolder", "findFolders", "listFiles", "createFolder", "upload", "moveFile"]);
    expect((await w.run()).filed).toHaveLength(2);
    const [year, test] = ["findFolder drive", "findFolder folder1"];
    // A month can have two folders (#683), so it's asked for all of them, in one call as before.
    const month = [year, test, "findFolders folder2"];
    expect(calls).toEqual([
      ...["listTabs", `readCells ${JUNE}`, `readCells ${JULY}`],
      ...[year, test, "findFolder folder2", "listFiles folder3"],
      ...[...month, ...month],
      ...[...month, "createFolder folder2", "upload"],
      "listTabs",
      ...[JUNE, JULY].flatMap((tab, i) => [`readCells ${tab}`, `writeCells ${i + 1}`, `readCells ${tab}`]),
      ...[...month, "moveFile p1", "moveFile p2"],
      ...[...month, "createFolder folder2", "moveFile july"],
      "writeCells 2",
    ]);
  });
});

describe("a month whose write fails", () => {
  it("leaves the months before it filed, their scans moved, and only its own receipts to the next run", async () => {
    const w = world([scan("june"), scan("july", JULY_READ)]);
    w.failWrites(JULY);
    const first = await w.run();
    expect(first.filed.map((f) => f.fileId)).toEqual(["june"]);
    expect(errors(first)).toEqual(["july: Sheet write failed: Backend error"]);
    expect([w.where("june"), w.where("july")]).toEqual([IN_JUNE, "Receipts inbox / Scan july.pdf"]);
    expect([w.statusOf("june"), w.statusOf("july")]).toEqual(["filed", "new"]);

    w.googleIsBack();
    const second = await w.run();
    expect([second.filed.map((f) => f.fileId), second.needsYou, second.problems]).toEqual([["july"], [], []]);
    expect([w.chipOf(JUNE), w.chipOf(JULY)]).toEqual(["june", "july"]);
  });

  it("writes to no month after it, and says why of each of their receipts", async () => {
    const w = world([scan("june"), scan("july", JULY_READ)]);
    w.failWrites(JUNE);
    const result = await w.run();
    expect(result.filed).toEqual([]);
    expect(errors(result)).toEqual(["june", "july"].map((id) => `${id}: Sheet write failed: Backend error`));
    expect(w.chipOf(JULY)).toBeUndefined();
  });

  it("files a receipt that is on its row all the same, and still says that the write failed", async () => {
    const w = world([scan("june")]);
    w.failWrites(JUNE, true);
    const result = await w.run();
    expect(result.filed.map((f) => [f.fileId, f.receipt])).toEqual([["june", "chip"]]);
    expect(w.where("june")).toBe(IN_JUNE);
    expect(result.problems).toEqual([expect.stringMatching(/^\(6\) June 2026: Sheet write failed: Backend error/)]);
  });
});

describe("a combined file, when the write fails", () => {
  const deleteIt = (r: InboxRunResult) => r.problems.filter((p) => /delete/i.test(p));

  it("isn't called unwritten when it is a later month that failed", async () => {
    const w = world([...PAGES, scan("july", JULY_READ)]);
    w.failWrites(JULY);
    const result = await w.run();
    expect(w.chipOf(JUNE)).toBe("upload1");
    expect(result.filed.map((f) => f.fileId)).toEqual(["p1"]);
    expect(deleteIt(result)).toEqual([]);
  });

  it("isn't called unwritten when its own month failed after the write landed", async () => {
    const w = world(PAGES);
    w.failWrites(JUNE, true);
    const result = await w.run();
    expect([result.filed.length, deleteIt(result)]).toEqual([1, []]);
  });

  it("isn't called unwritten when moving its pages fails", async () => {
    const w = world(PAGES);
    w.drive.failMove = "p1";
    expect(deleteIt(await w.run())).toEqual([]);
  });

  it("is in use when the write lands after the run looked, and the next run then finishes it", async () => {
    const w = world(PAGES);
    const write = w.sheets.writeCells.bind(w.sheets);
    let late = async (): Promise<void> => {};
    w.sheets.writeCells = async (sheetId, writes) => {
      late = () => write(sheetId, writes);
      throw new Error("Timed out");
    };
    const said = deleteIt(await w.run());
    expect(said).toEqual([expect.stringMatching(/Look at \(6\) June 2026 row 2 first: only if no row has the file/)]);
    await late();
    w.googleIsBack();
    const next = await w.run();
    expect([next.finished.map((f) => f.fileId), next.problems, w.drive.uploads.length]).toEqual([["p1"], [], 1]);
  });

  it("is to be deleted, as before, when a person filled its row during the run: it was never sent there", async () => {
    const w = world(PAGES);
    w.sheets.onRead = (title, count, grid) => {
      if (title === JUNE && count === 2) grid[1]![RECEIPT] = filledCell("by-hand");
    };
    expect(deleteIt(await w.run())).toEqual([
      expect.stringMatching(/the row was not written\. Delete it by hand before the next run\.$/),
    ]);
  });

  it.each<[string, (w: ReturnType<typeof world>) => void]>([
    ["the row has nothing when the run looks again", (w) => w.failWrites(JUNE)],
    [
      "the row can't be read again",
      (w) =>
        w.failWrites(JUNE, true, () => {
          w.sheets.readCells = () => Promise.reject(new Error("Backend error"));
        }),
    ],
    [
      "the row shows something that names no file",
      (w) => w.failWrites(JUNE, false, () => void (w.sheets.tab(JUNE).grid[1]![RECEIPT] = cell("@"))),
    ],
  ])("is to be looked at first when %s", async (_, fail) => {
    const w = world(PAGES);
    fail(w);
    const said = deleteIt(await w.run());
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/Look at .*\(6\) June 2026 row 2 first/);
    expect(said[0]).not.toContain("was not written");
  });
});

describe("a scan on its row but still in the inbox", () => {
  it("is moved by the next run, under the name it would have had, and never put on a second row", async () => {
    const w = world([scan("june")], { [JUNE]: [JUNE_ROW] });
    w.drive.failMove = "june";
    const first = await w.run();
    expect([first.filed, w.chipOf(JUNE), w.statusOf("june")]).toEqual([[], "june", "new"]);
    expect(first.stillWithoutReceipt).toEqual([]);
    // The bank import adds a line that would fit it too.
    w.sheets.tab(JUNE).grid.push(["09.06.2026", "Kaufmuster", "€25.60", "", "", ""].map((t) => cell(t)));

    w.googleIsBack();
    const preview = await w.run(true);
    const second = await w.run();
    for (const r of [preview, second]) {
      expect([r.filed, r.needsYou, r.waiting, r.problems]).toEqual([[], [], [], []]);
      expect(r.finished.map((f) => [f.fileId, f.row.rowIndex, f.scans.map((s) => s.name)])).toEqual([
        ["june", 1, ["Kaufmuster_€25.60_08.06.2026.pdf"]],
      ]);
    }
    expect([w.where("june"), w.statusOf("june"), w.chipOf(JUNE, 2)]).toEqual([IN_JUNE, "filed", undefined]);
    expect((await w.run()).finished).toEqual([]);
  });

  it("is moved when rows were inserted above it since, though a person had named its row", async () => {
    const w = world([scan("june", JUNE_READ, { target: { tab: JUNE, row: 2 } })]);
    w.drive.failMove = "june";
    await w.run();
    w.googleIsBack();
    const other: CellInfo[] = ["01.06.2026", "Example Books", "€8.00", "", "", ""].map((t) => cell(t));
    w.sheets.tab(JUNE).grid.splice(1, 0, other);
    const result = await w.run();
    expect(result.finished.map((f) => f.row.rowIndex)).toEqual([2]);
    expect(w.chipOf(JUNE, 1)).toBeUndefined();
  });

  it("still goes on another row a person names for it, as before, when no run left it there", async () => {
    const w = world([scan("june", JUNE_READ, { target: { tab: JUNE, row: 3 } })], {
      [JUNE]: [
        { ...JUNE_ROW, receipt: filledCell("june") },
        { ...JUNE_ROW, date: "09.06.2026" },
      ],
    });
    const result = await w.run();
    expect([result.filed.map((f) => f.row.rowIndex), result.finished]).toEqual([[2], []]);
  });

  it("goes to a person when a second row points at it since", async () => {
    const w = world([scan("june")]);
    w.drive.failMove = "june";
    await w.run();
    w.googleIsBack();
    w.sheets
      .tab(JUNE)
      .grid.push([...["09.06.2026", "Kaufmuster", "€25.60", "", ""].map((t) => cell(t)), filledCell("june")]);
    const result = await w.run();
    expect([result.filed, result.finished, w.drive.moves]).toEqual([[], [], []]);
    expect(result.needsYou.map((n) => [n.kind, n.candidates.map((c) => c.rowIndex)])).toEqual([["error", [1, 2]]]);
  });

  it("says so when a person has named another row for it since, which gets nothing", async () => {
    const w = world([scan("june")]);
    w.drive.failMove = "june";
    await w.run();
    w.googleIsBack();
    w.decide("june", { target: { tab: JULY, row: 2 } });
    for (const dryRun of [true, false]) {
      const result = await w.run(dryRun);
      expect(result.finished.map((f) => f.row.tab)).toEqual([JUNE]);
      expect(result.problems).toEqual([
        expect.stringMatching(/^Scan june\.pdf: .*\(6\) June 2026 row 2, .*\(7\) July 2026 row 2, wasn't used/),
      ]);
    }
    expect(w.chipOf(JULY)).toBeUndefined();
  });

  it("is a link like any other once it was taken off its row: what the run wrote on it vouches for nothing", async () => {
    const w = world([scan("june")]);
    w.drive.failMove = "june";
    await w.run();
    const { grid } = w.sheets.tab(JUNE);
    grid[1]![RECEIPT] = cell("");
    grid[1]![0] = cell("08.06.2025");
    expect((await w.run()).waiting).toHaveLength(1);
    w.googleIsBack();
    w.sheets.tab(JULY).grid[1]![RECEIPT] = filledCell("june");
    const result = await w.run();
    expect([result.finished, result.waiting.length, w.where("june")]).toEqual([
      [],
      1,
      "Receipts inbox / Scan june.pdf",
    ]);
  });

  it.each([
    ["no page moved", ["p1", "p2"]],
    ["only the first page moved", ["p2"]],
    ["only the second page moved", ["p1"]],
  ])("is moved with its receipt's other pages: %s", async (_, stuck) => {
    const w = world(PAGES);
    const move = w.drive.moveFile.bind(w.drive);
    w.drive.moveFile = async (id, opts) => {
      if (stuck.includes(id)) throw new Error("Drive is down");
      return move(id, opts);
    };
    await w.run();
    expect(stuck.map((id) => w.where(id))).toEqual(stuck.map((id) => `Receipts inbox / Scan ${id}.pdf`));

    w.drive.moveFile = move;
    const result = await w.run();
    expect([result.filed, result.needsYou, result.problems]).toEqual([[], [], []]);
    expect(result.finished.map((f) => f.scans.map((s) => s.fileId))).toEqual([stuck]);
    expect(w.drive.uploads).toHaveLength(1);
    expect([w.where("p1"), w.where("p2")]).toEqual([
      `${FOLDERS[JUNE]} / Kaufmuster_€25.60_07.06.2026.pdf`,
      `${FOLDERS[JUNE]} / Kaufmuster_€3.00_07.06.2026.pdf`,
    ]);
    for (const id of ["p1", "p2"])
      expect(w.drive.files.find((f) => f.id === id)!.appProperties.mergedInto).toBe("upload1");
    expect([w.statusOf("p1"), w.statusOf("p2"), (await w.run()).finished]).toEqual(["filed", "filed", []]);
  });

  describe("counts as filed for the other receipts of that run, in a dry run as in a live one:", () => {
    const invoice = { ...JUNE_READ, kind: "invoice" };
    async function stuck() {
      const w = world([scan("june", invoice)], { [JUNE]: [JUNE_ROW], [JULY]: [] });
      w.drive.failMove = "june";
      await w.run();
      w.googleIsBack();
      return w;
    }

    it("a rescan of it isn't put on another month's row that fits", async () => {
      const w = await stuck();
      w.sheets.tab(JULY).grid.push(["08.07.2026", "Kaufmuster", "€25.60", "", "", ""].map((t) => cell(t)));
      w.add(scan("again", invoice));
      for (const dryRun of [true, false])
        expect((await w.run(dryRun)).needsYou.map((n) => [n.fileId, n.kind])).toEqual([["again", "rescan?"]]);
    });

    it("another payment of its day and amount takes the next name", async () => {
      const w = await stuck();
      w.sheets.tab(JUNE).grid.push(["08.06.2026", "Kaufmuster", "€25.60", "", "", ""].map((t) => cell(t)));
      w.add(scan("twin", JUNE_READ, { target: { tab: JUNE, row: 3 } }));
      for (const dryRun of [true, false]) {
        const { filed, finished } = await w.run(dryRun);
        expect([finished[0]!.scans[0]!.name, filed[0]!.name]).toEqual([
          "Kaufmuster_€25.60_08.06.2026.pdf",
          "Kaufmuster_€25.60_08.06.2026(2).pdf",
        ]);
      }
    });
  });

  it("is told of when its move fails again, and tried again", async () => {
    const w = world([scan("june")]);
    w.drive.failMove = "june";
    await w.run();
    const again = await w.run();
    expect([again.finished, errors(again)]).toEqual([[], ["june: Moving the file failed: Drive is down"]]);
    w.googleIsBack();
    expect((await w.run()).finished).toHaveLength(1);
  });
});

describe("what a failed run says of the row it left a scan on", () => {
  const LINKED = filledCell("june");
  const ON_JUNE = { tab: JUNE, row: 2, date: "08.06.2026", amount: "€25.60" };
  const inInbox = "Receipts inbox / Scan june.pdf";

  it("is written after a write that failed, and moves the scan when that write lands late", async () => {
    // Only the run's word can move it: the reading doesn't fit the row, and the name a person gave is another row's now.
    const w = world([scan("june", { ...JUNE_READ, amount: "€18.00" }, { target: { tab: JUNE, row: 2 } })]);
    w.failWrites(JUNE);
    await w.run();
    expect(w.entry("june")).toMatchObject({ status: "new", left: ON_JUNE });
    expect(w.entry("june")).not.toHaveProperty("filed");
    w.googleIsBack();
    const { grid } = w.sheets.tab(JUNE);
    grid[1]![RECEIPT] = LINKED;
    grid.splice(
      1,
      0,
      ["01.06.2026", "Example Books", "€8.00", "", "", ""].map((t) => cell(t)),
    );
    expect((await w.run()).finished.map((f) => f.row.rowIndex)).toEqual([2]);
    expect([w.where("june"), w.entry("june").left]).toEqual([IN_JUNE, undefined]);
  });

  it("is no word for a row of another date or amount that a person linked since", async () => {
    for (const other of [
      { ...JULY_ROW, amount: "€25.60" },
      { ...JULY_ROW, date: "08.06.2026" },
    ]) {
      const w = world([scan("june")], { [JUNE]: [JUNE_ROW], [JULY]: [other] });
      w.failWrites(JUNE);
      await w.run();
      w.googleIsBack();
      w.sheets.tab(JUNE).grid.splice(1, 1);
      w.sheets.tab(JULY).grid[1]![RECEIPT] = LINKED;
      const result = await w.run();
      expect([result.finished, w.where("june"), w.entry("june").left]).toEqual([[], inInbox, undefined]);
    }
  });

  it.each<[string, (w: ReturnType<typeof world>) => void]>([
    ["the month couldn't be read before its write", (w) => failSecondRead(w, JUNE)],
    // July's receipt comes first in the inbox, so its month is written first.
    ["another month failed before it", (w) => w.failWrites(JULY)],
  ])("isn't written for a month that never went to Google: %s", async (_, fail) => {
    const w = world([scan("july", JULY_READ), scan("june")]);
    fail(w);
    const result = await w.run();
    expect(errors(result)).toContain("june: Sheet write failed: Backend error");
    expect(w.entry("june")).not.toHaveProperty("left");
  });

  it.each<[string, Partial<ManifestEntry>]>([
    ["discarded", { discarded: "Not business" }],
    ["put on the sheet by hand", { onSheet: { tab: JUNE, row: 2 } }],
    ["paid with a personal card", { personalCard: "1111" }],
  ])("doesn't stand in the way of a decision: %s", async (_, decision) => {
    const w = world([scan("june")]);
    w.drive.failMove = "june";
    await w.run();
    w.googleIsBack();
    w.decide("june", decision);
    expect(() => validateManifest({ entries: [w.entry("june")] })).not.toThrow();
    const result = await w.run();
    expect([result.finished, result.filed, w.where("june")]).toEqual([[], [], inInbox]);
    expect(w.entry("june")).not.toHaveProperty("left");
  });
});

/** The tab's second read of the run, which is the one before its write, fails. */
function failSecondRead(w: ReturnType<typeof world>, tab: string): void {
  const read = w.sheets.readCells.bind(w.sheets);
  let reads = 0;
  w.sheets.readCells = async (title) => {
    if (title === tab && ++reads === 2) throw new Error("Backend error");
    return read(title);
  };
}
