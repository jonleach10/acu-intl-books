// Carrying out an undo where the app's test copy can't show it: email labels and file properties, which the test copy
// keeps or has none of, a chip Google drops, and what didn't land. On the fakes, as production has them. Synthetic data.

import { describe, expect, it } from "vitest";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { groupLog, type LogChange, type LogGroups, parseLog } from "../src/shared/log/read";
import { LOG_TAB } from "../src/shared/log/format";
import { ITEMS_TAB } from "../src/shared/items/line";
import type { CellInfo, CellValue } from "../src/shared/sheet-cells";
import { UndoWriter } from "../src/shared/undo/carry-out";
import { readNow } from "../src/shared/undo/now";
import { exactNow, planUndo, undoReads, type UndoStep } from "../src/shared/undo/plan";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { type LoggedPorts, withLog } from "../src/shared/write-path/run";
import { DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./helpers/log-rows";

const OCT = "(10) October 2026";
const FINANCE = { id: "demo-finance", isProduction: true, label: "the finance sheet" };
const CHIP = (id: string) => `https://drive.google.com/file/d/${id}/view`;
const UNDO_RUN = "20261115-090000-d4e5f6";

async function world() {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z") });
  const { tool, toolFolder } = await toolSpreadsheetIn(fakes);
  await fakes
    .sheet(FINANCE.id)
    .addMonth(OCT, [["01.10.2026", "Example Shop", "€12.50", "Books", "", ""].map((t) => cell(t))]);
  const logged = (run?: string) => withLog(fakes, demoContext(tool, run === undefined ? {} : { run }));
  /** One change, written and logged as a run's. */
  const change = async (body: (ports: LoggedPorts) => Promise<unknown>) => {
    const ports = logged();
    await ports.under("one", "File receipts", () => body(ports));
  };
  const groups = async (): Promise<LogGroups> => {
    const id = (await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!;
    const rows = await fakes.sheet(id).readCells(LOG_TAB);
    return groupLog(
      parseLog(
        rows.slice(1).map((r) => r.map((c) => c.text)),
        2026,
      ),
    );
  };
  /** Plans the undo of every change that isn't an undo, as the app does on production. */
  const planned = async () => {
    const all = await groups();
    const targets = [...all.changes.values()].filter((c) => c.rows.some((r) => r.undoes === ""));
    const ports = logged(UNDO_RUN);
    const reads = undoReads(targets, all);
    const sheets = {
      "Finance sheet": () => ports.openSheets(FINANCE),
      "Tool spreadsheet": () => ports.openSheets(tool),
    };
    const { duplicatesFolder } = DEMO_PROGRAM;
    const known = { testCopy: false, inboxes: [], duplicatesFolder, monthFolder: () => true };
    const now = await readNow(reads, { sheets, drive: () => ports.openDrive(), gmail: () => ports.openGmail() }, known);
    const plan = planUndo(targets, all, now);
    const opts = { duplicatesFolder, labelNames: reads.labelNames, overwrite: adminOverwrite };
    return { plan, targets, writer: new UndoWriter({ ports, sheets }, plan, opts) };
  };
  /** Undoes all of them together, in the sheet's order: what became of each, and whether Google stopped answering. */
  const undoAll = async (meanwhile: () => void) => {
    const { plan, writer } = await planned();
    meanwhile();
    const results = new Map<number, string>();
    const row = (c: LogChange) => c.rows[0]!.row!;
    const all = plan.undo.map((change) => ({ change, why: "Undo of a change" }));
    const stopped = await writer
      .undoAll(
        all,
        ({ change }, r) => void results.set(row(change), r.kind === "kept" ? "kept" : `${r.missed.length} missed`),
      )
      .then(
        () => false,
        () => true,
      );
    await writer.noteBack();
    const after = await groups();
    const whole = plan.undo.filter((c) => after.changes.get(c.id)!.undoneWhole).map(row);
    return { results: Object.fromEntries(results), stopped, whole: whole.sort() };
  };
  /** Undoes the only one. */
  const undo = async (meanwhile = () => {}) => {
    const { plan, targets, writer } = await planned();
    const target = targets[0]!;
    meanwhile();
    const result = await writer.undo(target, "Undo of a change");
    await writer.noteBack();
    const after = await groups();
    const undone = after.rows.filter((r) => r.undoes === target.id && r.kind !== "undo");
    return { plan, result, undone, whole: after.changes.get(target.id)!.undoneWhole };
  };
  return { fakes, tool, change, groups, undo, undoAll, logged };
}

const receipt = (fakes: FakePorts) => fakes.sheet(FINANCE.id).cellAt(OCT, 1, 5);
async function writeReceipt(
  ports: LoggedPorts,
  value: Parameters<Awaited<ReturnType<LoggedPorts["openSheets"]>>["writeCells"]>[1][0]["value"],
) {
  const sheets = await ports.openSheets(FINANCE);
  const { sheetId } = (await sheets.listTabs()).find((t) => t.title === OCT)!;
  await sheets.writeCells(sheetId, [{ row: 1, col: 5, value }]);
}

describe("an email's labels", () => {
  async function labelled() {
    const w = await world();
    const { gmail } = w.fakes;
    gmail.labels.set("Receipts", ["mail-1"]);
    gmail.labels.set("Processed/Filed", []);
    gmail.inbox.add("mail-1");
    await w.change(async (ports) => {
      const mail = await ports.openGmail();
      const [receipts, filed] = [await mail.labelId("Receipts"), await mail.labelId("Processed/Filed")];
      await mail.modifyLabels("mail-1", { add: [filed!], remove: [receipts!, "INBOX"] });
    });
    return { ...w, gmail };
  }

  it("go back as they were, named in the log by their names", async () => {
    const { gmail, undo } = await labelled();
    const { result, undone } = await undo();
    expect(result).toEqual({ kind: "undone", missed: [] });
    expect(new Set(await gmail.getLabelIds("mail-1"))).toEqual(new Set(["label:Receipts", "INBOX"]));
    expect(undone.map((r) => [r.kind, r.from, new Set(r.to.split(", "))])).toEqual([
      ["label", "Processed/Filed", new Set(["Receipts", "INBOX"])],
    ]);
  });

  it("stay when somebody changed them between the plan and the write, with nothing logged", async () => {
    const { gmail, undo } = await labelled();
    const { result, undone } = await undo(() => void gmail.inbox.add("mail-1"));
    expect([result, undone]).toEqual([{ kind: "kept" }, []]);
    expect(await gmail.getLabelIds("mail-1")).toContain("label:Processed/Filed");
  });
});

describe("a scan its filing didn't move", () => {
  async function notMoved() {
    const w = await world();
    const { drive } = w.fakes;
    const [inbox, month] = [drive.addPath(["Demo", "Inbox"]), drive.addPath(["Demo", "October"])];
    const { id } = drive.putFile(inbox, "Scan 1.pdf", Buffer.from("scan"));
    drive.failMove = id;
    await w.change(async (ports) => {
      await writeReceipt(ports, { kind: "fileChip", uri: CHIP(id) });
      const logged = await ports.openDrive();
      await logged.moveFile(id, { from: inbox, to: month, name: "Example Shop.pdf" }).catch(() => {});
    });
    drive.failMove = null;
    return { ...w, id, month, scan: drive.files.find((f) => f.id === id)! };
  }

  it("stays in the inbox, with nothing logged of it, and the filing is back whole", async () => {
    const { undo, fakes, scan } = await notMoved();
    const was = structuredClone(scan);
    const { result, undone, whole } = await undo();
    expect([result, whole]).toEqual([{ kind: "undone", missed: [] }, true]);
    expect(undone.map((r) => r.kind)).toEqual(["cell"]);
    expect([receipt(fakes).chipUris, scan]).toEqual([[], was]);
  });

  it("keeps the filing on its line when another run moves it between the plan and the write", async () => {
    const { undo, fakes, id, month, scan } = await notMoved();
    const { result, undone } = await undo(() => void Object.assign(scan, { folderId: month, parents: [month] }));
    expect([result, undone]).toEqual([{ kind: "kept" }, []]);
    expect(receipt(fakes).chipUris).toEqual([CHIP(id)]);
  });
});

describe("an item its set-aside didn't close", () => {
  const LINE = ["key", "added", ""];
  /** A file that was set aside, its item's line still open, and the undo of that by these steps. */
  async function notClosed() {
    const { fakes, tool, change, groups, logged } = await world();
    const { drive } = fakes;
    const [inbox, aside] = [drive.addPath(["Demo", "Inbox"]), drive.addPath(["Demo", "Aside"])];
    const { id, name } = drive.putFile(inbox, "Scan 1.pdf", Buffer.from("scan"));
    await change(async (ports) => (await ports.openDrive()).moveFile(id, { from: inbox, to: aside, name }));
    const sheet = fakes.sheet(tool.id);
    await sheet.addTab(
      ITEMS_TAB,
      [["Key", "Added", "Resolved"], LINE].map((r) => r.map((t) => cell(t))),
    );
    const { grid } = sheet.tab(ITEMS_TAB);
    const [set] = (await groups()).changes.values();
    const of = { change: set!.id };
    const cells = LINE.map((text, col) => ({ col, seen: { text, exact: exactNow(cell(text)) } }));
    const steps: UndoStep[] = [
      { ...of, kind: "move file", fileId: id, from: aside, to: inbox, name },
      { ...of, kind: "item stays open", where: "Tool spreadsheet", tab: ITEMS_TAB, row: 1, cells },
    ];
    const undo = async () => {
      const ports = logged(UNDO_RUN);
      const sheets = {
        "Finance sheet": () => ports.openSheets(FINANCE),
        "Tool spreadsheet": () => ports.openSheets(tool),
      };
      const opts = { duplicatesFolder: "Duplicates", labelNames: [], overwrite: adminOverwrite };
      const writer = new UndoWriter({ ports, sheets }, { steps, together: [] }, opts);
      const result = await writer.undo(set!, "Undo of a change");
      await writer.noteBack();
      const after = await groups();
      const undone = after.rows.filter((r) => r.undoes === set!.id && r.kind !== "undo").map((r) => r.kind);
      const isBack = (await drive.parentOf(id)) === inbox;
      return { result, undone, isBack, whole: after.changes.get(set!.id)!.undoneWhole };
    };
    return { drive, grid, undo };
  }

  it("stays as it is, with nothing logged of it, and the change is back whole", async () => {
    const { grid, undo } = await notClosed();
    const before = structuredClone(grid);
    expect(await undo()).toEqual({
      result: { kind: "undone", missed: [] },
      undone: ["file moved"],
      isBack: true,
      whole: true,
    });
    expect(grid).toEqual(before);
  });

  it.each<[string, (grid: CellInfo[][]) => unknown]>([
    ["closed", (grid) => (grid[1]![2] = cell("now"))],
    ["moved down by a line above it", (grid) => grid.splice(1, 0, [cell("other"), cell("added"), cell("")])],
  ])("keeps the change when it was %s since the plan, with nothing written or logged", async (_, since) => {
    const { grid, undo } = await notClosed();
    since(grid);
    expect(await undo()).toEqual({ result: { kind: "kept" }, undone: [], isBack: false, whole: false });
  });

  it("is told when it was closed while the file moved, and the change isn't back whole", async () => {
    const { drive, grid, undo } = await notClosed();
    const { moveFile } = drive;
    drive.moveFile = async (...args) => {
      const file = await moveFile.apply(drive, args);
      grid[1]![2] = cell("now");
      return file;
    };
    expect(await undo()).toEqual({
      result: { kind: "undone", missed: [{ kind: "cell", tab: ITEMS_TAB, column: "Resolved" }] },
      undone: ["file moved"],
      isBack: true,
      whole: false,
    });
  });
});

describe("a file's details", () => {
  it("take their old value back, and none for one the file didn't have", async () => {
    const { fakes, change, undo } = await world();
    const folder = fakes.drive.addPath(["Demo", "Inbox"]);
    const { id } = fakes.drive.putFile(folder, "Scan.pdf", Buffer.from("x"));
    await fakes.drive.setProperties(id, { "scan.vendor": "Before" });
    await change(async (ports) =>
      (await ports.openDrive()).setProperties(id, { "scan.vendor": "After", "scan.new": "1" }),
    );
    expect((await undo()).result).toEqual({ kind: "undone", missed: [] });
    expect((await fakes.drive.getFile(id)).properties).toEqual({ "scan.vendor": "Before", "scan.new": "none" });
  });
});

describe("a chip", () => {
  /** Two scans; a change put the second's chip over the first's. */
  async function replaced() {
    const w = await world();
    const { drive } = w.fakes;
    const folder = drive.addPath(["Demo", "October"]);
    const [first, second] = ["Shop.pdf", "Other.pdf"].map((name) => drive.putFile(folder, name, Buffer.from(name)).id);
    const sheet = w.fakes.sheet(FINANCE.id);
    const { sheetId } = (await sheet.listTabs()).find((t) => t.title === OCT)!;
    await sheet.writeCells(sheetId, [{ row: 1, col: 5, value: { kind: "fileChip", uri: CHIP(first!) } }]);
    const over = adminOverwrite([{ tab: OCT, row: 1, col: 5, seen: receipt(w.fakes).text }]);
    const ports = w.logged();
    await ports.under(
      "over",
      "The admin chose another scan",
      () => writeReceipt(ports, { kind: "fileChip", uri: CHIP(second!) }),
      over,
    );
    expect(receipt(w.fakes).chipUris).toEqual([CHIP(second!)]);
    return { ...w, first: first!, sheet };
  }

  it("that was written over comes back to the same file", async () => {
    const { fakes, undo, first } = await replaced();
    expect((await undo()).result).toEqual({ kind: "undone", missed: [] });
    expect(receipt(fakes).chipUris).toEqual([CHIP(first)]);
  });

  it("that Google drops comes back as a link to the same file, by its name", async () => {
    const { fakes, undo, first, sheet } = await replaced();
    const { result, undone } = await undo(() => void (sheet.dropsChips = true));
    expect(result).toEqual({ kind: "undone", missed: [] });
    expect([receipt(fakes).text, receipt(fakes).links]).toEqual(["Shop.pdf", [CHIP(first)]]);
    expect(undone.at(-1)!.newExact).toContain(CHIP(first));
  });

  it("whose link can't take its place, since somebody typed there, is told as missed and not as kept", async () => {
    const { fakes, undo, sheet } = await replaced();
    const { result, undone, whole } = await undo(() => {
      sheet.dropsChips = true;
      // Undo asks for the file's name just before it writes the link.
      const getFile = fakes.drive.getFile.bind(fakes.drive);
      fakes.drive.getFile = async (id) => {
        if (receipt(fakes).text === "@") sheet.tab(OCT).grid[1]![5] = cell("Typed just now");
        return getFile(id);
      };
    });
    expect(result).toEqual({ kind: "undone", missed: [{ kind: "cell", tab: OCT, column: "Receipt" }] });
    expect([undone.length > 0, whole, receipt(fakes).text]).toEqual([true, false, "Typed just now"]);
  });

  it("made by a run that only linked a file is kept, with a reason that blames nobody, once the file has another name", async () => {
    const { fakes, change, undo } = await world();
    const folder = fakes.drive.addPath(["Demo", "October"]);
    const file = fakes.drive.putFile(folder, "Shop.pdf", Buffer.from("x"));
    await change((ports) => writeReceipt(ports, { kind: "fileChip", uri: CHIP(file.id) }));
    // Sheets shows the name the file had when the chip was made.
    receipt(fakes).text = "Shop.pdf";
    file.name = "Better name.pdf";
    const { plan } = await undo();
    expect(plan.kept.map((k) => k.reason)).toEqual([{ kind: "words by the chip", column: "Receipt" }]);
  });
});

describe("lines undone in one write", () => {
  const RECEIPT = 5;
  /** Two lines, by their sheet rows 2 and 3, and a change to each one's Receipt, by the run's logged sheet. */
  async function two(first: CellValue, then: CellValue) {
    const w = await world();
    const sheet = w.fakes.sheet(FINANCE.id);
    const { grid, sheetId } = sheet.tab(OCT);
    grid.push(["02.10.2026", "Example Cafe", "€4.00", "Books", "", ""].map((t) => cell(t)));
    const at = (value: CellValue) => [1, 2].map((row) => ({ row, col: RECEIPT, value }));
    await sheet.writeCells(sheetId, at(first));
    const ports = w.logged();
    const logged = await ports.openSheets(FINANCE);
    for (const write of at(then)) {
      const seen = adminOverwrite([{ tab: OCT, row: write.row, col: RECEIPT, seen: grid[write.row]![RECEIPT]!.text }]);
      await ports.under(`line ${write.row}`, "A receipt", () => logged.writeCells(sheetId, [write]), seen);
    }
    /** Types in the first line at the undo's nth read of the tab: 1 is its look, 2 the write path's own. */
    const typeAt = (nth: number, text: string) => {
      const before = sheet.reads.get(OCT)!;
      sheet.onRead = (_title, count) =>
        void (count === before + nth && (sheet.tab(OCT).grid[1]![RECEIPT] = cell(text)));
    };
    const receipts = () =>
      sheet
        .tab(OCT)
        .grid.slice(1)
        .map((r) => r[RECEIPT]!);
    return { ...w, sheet, typeAt, receipts };
  }
  const NOT_NEEDED: CellValue = { kind: "text", text: "N/A" };
  const NOTHING: CellValue = { kind: "clear" };

  it("keeps the one somebody typed in just before the write, and says so", async () => {
    const { undoAll, typeAt, receipts } = await two(NOTHING, NOT_NEEDED);
    const { results, whole } = await undoAll(() => typeAt(2, "Typed just now"));
    expect([results, whole]).toEqual([{ 2: "kept", 3: "0 missed" }, [3]]);
    expect(receipts().map((c) => c.text)).toEqual(["Typed just now", ""]);
  });

  it.each([
    ["typed in before the look", 1, "Typed just now"],
    ["typed in just before the write", 2, "Typed just now"],
    // It shows what the undo would have put back, so only the write path knows that the undo didn't.
    ["cleared before the look", 1, ""],
    ["cleared just before the write", 2, ""],
  ])("tells the one %s as kept, though Google's answer to the write is lost", async (_what, nth, text) => {
    const { undoAll, typeAt, sheet } = await two(NOTHING, NOT_NEEDED);
    const { results, stopped, whole } = await undoAll(() => {
      typeAt(nth, text);
      const writeCells = sheet.writeCells.bind(sheet);
      sheet.writeCells = async (...args) => {
        await writeCells(...args);
        throw new Error("socket hang up");
      };
    });
    expect([results, stopped, whole]).toEqual([{ 2: "kept", 3: "0 missed" }, true, [3]]);
  });

  it("leaves out those that get a chip back, so one Google drops becomes a link to its file", async () => {
    const { fakes, undoAll, sheet, receipts } = await two({ kind: "fileChip", uri: CHIP("scan-a") }, NOT_NEEDED);
    fakes.drive.addScan(fakes.drive.addPath(["Demo", "October"]), "scan-a", "Shop.pdf", "a");
    const { results } = await undoAll(() => void (sheet.dropsChips = true));
    expect(results).toEqual({ 2: "0 missed", 3: "0 missed" });
    expect(receipts().map((c) => [c.text, c.links])).toEqual([
      ["Shop.pdf", [CHIP("scan-a")]],
      ["Shop.pdf", [CHIP("scan-a")]],
    ]);
  });
});

describe("what didn't land", () => {
  it("is told, and isn't written again", async () => {
    const { fakes, change, undo } = await world();
    await change((ports) => writeReceipt(ports, { kind: "text", text: "N/A" }));
    const sheet = fakes.sheet(FINANCE.id);
    let writes = 0;
    const { result } = await undo(() => {
      sheet.writeCells = async () => void writes++; // Google says yes and changes nothing.
    });
    expect([result, writes]).toEqual([{ kind: "undone", missed: [{ kind: "cell", tab: OCT, column: "Receipt" }] }, 1]);
  });
});
