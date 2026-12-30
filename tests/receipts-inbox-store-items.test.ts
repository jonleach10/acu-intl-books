// What the reading step found, put on the Needs attention tab by a run: through the write path, on the fakes, with plans
// made as the step makes them. Synthetic data only.

import { describe, expect, it } from "vitest";
import { type FakePorts, fakePorts } from "../src/sandbox/fakes/ports";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import type { SpreadsheetTarget } from "../src/shared/config";
import { parseDate } from "../src/shared/dates";
import { KINDS } from "../src/shared/items/kinds";
import { ITEM_COLUMNS, type ItemColumn, ITEMS_TAB, stateOf, type StoredLine } from "../src/shared/items/line";
import { ItemReader } from "../src/shared/items/store";
import { groupLog, parseLog } from "../src/shared/log/read";
import { LogStore } from "../src/shared/log/store";
import { UndoWriter } from "../src/shared/undo/carry-out";
import { readNow } from "../src/shared/undo/now";
import { planUndo, undoReads } from "../src/shared/undo/plan";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { type LoggedPorts, withLog } from "../src/shared/write-path/run";
import type { KnownReceipt } from "../src/tools/receipts-inbox/known-receipts";
import type { ManifestEntry } from "../src/tools/receipts-inbox/manifest";
import { planReadingItems, type ReadingItemPlan, REPLACED } from "../src/tools/receipts-inbox/reading-items";
import { storeReadingItems } from "../src/tools/receipts-inbox/store-items";
import { DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

/** What a receipt turned out to be: the kinds that name no bank line are enough to change from one to another. */
type Is = "waiting" | "cash" | "personal-card" | "locked";
/** The receipts in the inbox, by file ID. */
type Receipts = Record<string, Is>;

const NAMES = new Map([...KINDS].map(([number, { name }]) => [number, name]));
const at = (column: ItemColumn): number => ITEM_COLUMNS.indexOf(column);

interface World {
  fakes: FakePorts;
  tool: SpreadsheetTarget;
  toolFolder: string;
  runs: number;
}

async function world(): Promise<World> {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z") });
  const { tool, toolFolder } = await toolSpreadsheetIn(fakes);
  await fakes.sheet(tool.id).addTab(ITEMS_TAB, [headerRow([...ITEM_COLUMNS])]);
  return { fakes, tool, toolFolder, runs: 0 };
}

const rows = (w: World) => w.fakes.sheet(w.tool.id).tab(ITEMS_TAB).grid;
const lines = async (w: World): Promise<StoredLine[]> =>
  (await new ItemReader(w.fakes.sheet(w.tool.id)).read()).filter((l) => l.known);
const fileOf = ({ key: { subject } }: Pick<StoredLine, "key">): string =>
  subject.type === "file" ? subject.fileId : "";
const open = async (w: World): Promise<StoredLine[]> => (await lines(w)).filter((l) => stateOf(l) === "open");
/** The open items, as "<file ID> <kind>", in the order of their names. */
const openItems = async (w: World): Promise<string[]> =>
  (await open(w)).map((l) => `${fileOf(l)} ${NAMES.get(l.key.kind)}`).sort();

/** The plan for these receipts, from the tab as it is now. */
async function planFor(w: World, receipts: Receipts): Promise<ReadingItemPlan> {
  const known = Object.entries(receipts).map(([fileId, is]): KnownReceipt => {
    const entry: ManifestEntry = {
      fileId,
      driveName: `${fileId}.pdf`,
      md5: `md5-${fileId}`,
      localPath: `/demo/${fileId}.pdf`,
      status: "new",
      read: null,
    };
    return {
      receipt: { entry, pages: [entry] },
      text:
        is === "locked"
          ? { ok: false, why: "locked", message: "It needs a password." }
          : { ok: true, from: "mac", pages: [""] },
      answer: is === "locked" || is === "waiting" ? null : is,
      lines: [],
      mayChange: false,
    };
  });
  return planReadingItems({
    manifest: { entries: known.map((k) => k.receipt.entry) },
    known,
    noted: [],
    arrived: new Map(),
    stored: await new ItemReader(w.fakes.sheet(w.tool.id)).read(),
    today: parseDate("14.11.2026"),
    inbox: "Receipts inbox",
    formats: DEMO_PROGRAM,
  });
}

function runPorts(w: World): { logged: LoggedPorts; runId: string } {
  const runId = `20261114-1520${String(w.runs++).padStart(2, "0")}-a1b2c3`;
  return { runId, logged: withLog(w.fakes, demoContext(w.tool, { run: runId, via: "app" })) };
}

/** A run stores a plan; the one for these receipts unless it is given one made before. */
async function run(w: World, receipts: Receipts, over: { plan?: ReadingItemPlan; lockLost?: () => boolean } = {}) {
  const { logged, runId } = runPorts(w);
  const { plan = await planFor(w, receipts), lockLost = () => false } = over;
  const counts = await storeReadingItems({ logged, lockLost }, { tool: w.tool, runId }, plan);
  return { ...counts, runId };
}

function type(w: World, row: number, column: ItemColumn, text: string): void {
  const line = rows(w)[row]!;
  line[at(column)] = { ...(line[at(column)] ?? cell("")), text };
}

/** The log's rows of a run, the log's own left out. */
const logged = async (w: World, runId: string) =>
  (await logRows(w.fakes, w.toolFolder)).filter((r) => r.Run === runId && r.Kind !== "log made");

describe("storing what the reading step found", () => {
  it("puts every item on the tab, open, and closes the lines over with their How, the run and the Change", async () => {
    const w = await world();
    const first = await run(w, { a: "waiting", b: "personal-card", c: "locked", d: "waiting" });
    expect(first).toMatchObject({ added: 4, leftOpen: 0 });
    type(w, 1, "Label", "Ask Someone");

    const second = await run(w, { a: "personal-card", b: "personal-card", d: "locked", e: "cash" });
    expect(second).toMatchObject({ added: 1, leftOpen: 0 });
    expect(await openItems(w)).toEqual([
      "a Personal Card?",
      "b Personal Card?",
      "d Couldn't Read",
      "e Receipt With No Row",
    ]);
    expect((await open(w)).map((l) => [fileOf(l), l.label]).filter(([, l]) => l !== "")).toEqual([
      ["a", "Ask Someone"],
    ]);

    const closed = (await lines(w))
      .filter((l) => stateOf(l) === "closed")
      .sort((x, y) => (fileOf(x) < fileOf(y) ? -1 : 1));
    const by = { run: second.runId };
    expect(closed.map((l) => [fileOf(l), l.how, l.resolvedBy])).toEqual([
      ["a", REPLACED, by],
      ["c", "No longer in the inbox", by],
      ["d", REPLACED, by],
    ]);
    // Each closing is a Change of its own, which its line names; a replaced receipt's new line is in it too.
    const log = await logged(w, second.runId);
    const inChange = (id: string) => new Set(log.filter((r) => r.Change === id).map((r) => r.Kind));
    expect(new Set(closed.map((l) => l.change)).size).toBe(3);
    expect(closed.map((l) => [...inChange(l.change)])).toEqual([
      ["cell", "row added"],
      ["cell"],
      ["cell", "row added"],
    ]);
    expect(new Set(log.map((r) => r.Change)).size).toBe(4);
  });

  it("closes a receipt's lines and adds its new one in one write", async () => {
    const w = await world();
    await run(w, { a: "waiting" });
    const plan = await planFor(w, { a: "locked" });
    const { batches } = w.fakes.sheet(w.tool.id);
    const before = batches.length;
    await run(w, {}, { plan });
    expect(batches).toHaveLength(before + 1);
    expect(await openItems(w)).toEqual(["a Couldn't Read"]);
  });

  it("adds and closes nothing when the same plan is made again, and then writes and logs nothing", async () => {
    const w = await world();
    const receipts: Receipts = { a: "waiting", b: "locked" };
    await run(w, receipts);
    const plan = await planFor(w, receipts);
    expect(plan).toEqual({ raise: [], replaces: [], settle: [] });
    const before = JSON.stringify(rows(w));
    const { runId, ...counts } = await run(w, receipts);
    expect(counts).toEqual({ added: 0, leftOpen: 0 });
    expect(JSON.stringify(rows(w))).toBe(before);
    expect(await logged(w, runId)).toEqual([]);
  });

  it.each(["How", "Resolved by", "Change", "Dismissed because"] as const)(
    "leaves a line as it is when somebody typed under %s, before the plan or after it",
    async (column) => {
      for (const isBefore of [true, false]) {
        const w = await world();
        await run(w, { a: "waiting", b: "waiting", c: "waiting" });
        // The first is to be replaced, and the second closed.
        const now: Receipts = { a: "locked", c: "locked" };
        const early = await planFor(w, now);
        type(w, 1, column, "I'll do this one");
        type(w, 2, column, "This one too");
        const typed = JSON.stringify(rows(w).slice(1, 3));
        expect(await run(w, now, isBefore ? {} : { plan: early })).toMatchObject({ added: 0, leftOpen: 2 });
        expect(JSON.stringify(rows(w).slice(1, 3))).toBe(typed);
        expect(await openItems(w)).toEqual(["a Receipt With No Row", "b Receipt With No Row", "c Couldn't Read"]);
      }
    },
  );

  it("leaves a receipt when a cell is filled between the look and the write, and does the others", async () => {
    const w = await world();
    await run(w, { a: "waiting", b: "waiting" });
    const plan = await planFor(w, { a: "locked", b: "locked", c: "waiting" });
    const sheet = w.fakes.sheet(w.tool.id);
    const readCells = sheet.readCells.bind(sheet);
    let reads = 0;
    sheet.readCells = async (title, range) => {
      const cells = await readCells(title, range);
      if (title === ITEMS_TAB && ++reads === 1) type(w, 1, "How", "Mine");
      return cells;
    };
    expect(await run(w, {}, { plan })).toMatchObject({ added: 1, leftOpen: 1 });
    expect(await openItems(w)).toEqual(["a Receipt With No Row", "b Couldn't Read", "c Receipt With No Row"]);
  });

  it("passes over a line that is gone, or closed by the other Mac, and does the others", async () => {
    const w = await world();
    await run(w, { a: "waiting", b: "waiting", c: "waiting", d: "waiting" });
    const plan = await planFor(w, { a: "locked", b: "locked", d: "locked" });
    // The other Mac closes b's item some minutes before this run writes, and someone takes a's and c's lines out.
    type(w, 2, "Resolved", "2026-11-14T15:00:00+01:00");
    rows(w).splice(3, 1);
    rows(w).splice(1, 1);
    const closed = JSON.stringify(rows(w)[1]);
    // Known fault: leftOpen should be 0. b's line is closed, but it counts as one somebody typed in, so the run says that
    // it "was changed by hand". Only that message is wrong: nothing is written over b's line. A closing time equal to
    // the run's own, to the second and in the same time zone, gives 0 and hides it.
    expect(await run(w, {}, { plan })).toMatchObject({ added: 0, leftOpen: 1 });
    expect(JSON.stringify(rows(w)[1])).toBe(closed);
    expect(await openItems(w)).toEqual(["d Couldn't Read"]);
    await run(w, { a: "locked", b: "locked", d: "locked" });
    expect(await openItems(w)).toEqual(["a Couldn't Read", "b Couldn't Read", "d Couldn't Read"]);
  });

  it("counts an item that the other Mac added meanwhile as there, and adds no second one", async () => {
    const w = await world();
    const plan = await planFor(w, { a: "waiting", b: "waiting" });
    await run(w, { a: "waiting" });
    expect(await run(w, {}, { plan })).toMatchObject({ added: 1, leftOpen: 0 });
    expect(await openItems(w)).toEqual(["a Receipt With No Row", "b Receipt With No Row"]);
  });
});

describe("a run that breaks off", () => {
  const BEFORE: Receipts = { a: "waiting", b: "waiting", c: "waiting", d: "waiting" };
  const NOW: Receipts = { a: "locked", b: "personal-card", e: "cash", f: "waiting" };
  const WANTED = ["a Couldn't Read", "b Personal Card?", "e Receipt With No Row", "f Receipt With No Row"];

  /** The world before the run, with a label to lose. */
  async function start(): Promise<World> {
    const w = await world();
    await run(w, BEFORE);
    type(w, 1, "Label", "Ask Someone");
    return w;
  }

  /** The next run finishes it: no receipt has two items, none has lost its label. */
  async function finish(w: World): Promise<void> {
    const kept = (await open(w)).map(fileOf);
    expect(kept.filter((id) => id === "a" || id === "b").sort()).toEqual(["a", "b"]);
    await run(w, NOW);
    expect(await openItems(w)).toEqual(WANTED);
    expect((await open(w)).find((l) => fileOf(l) === "a")!.label).toBe("Ask Someone");
    expect(await planFor(w, NOW)).toEqual({ raise: [], replaces: [], settle: [] });
  }

  it.each([true, false])(
    "at any of its writes ends, with the next run, in the same open items (that write landed: %s)",
    async (hasLanded) => {
      let cutAt = 0;
      for (let isDone = false; !isDone; cutAt++) {
        const w = await start();
        const sheet = w.fakes.sheet(w.tool.id);
        const batchUpdate = sheet.batchUpdate.bind(sheet);
        let n = 0;
        sheet.batchUpdate = async (requests) => {
          const isCut = n++ === cutAt;
          if (isCut && !hasLanded) throw new Error("Cut off");
          await batchUpdate(requests);
          if (isCut) throw new Error("The answer was lost");
        };
        isDone = await run(w, NOW).then(
          () => true,
          () => false,
        );
        sheet.batchUpdate = batchUpdate;
        await finish(w);
      }
      // Two closed, two replaced, and the new ones together; the last turn cuts nothing.
      expect(cutAt).toBe(6);
    },
  );

  it("fails when the log can't take a row, with that change not made", async () => {
    const w = await start();
    const log = w.fakes.sheet((await w.fakes.drive.findSpreadsheet(w.toolFolder, "Log 2026"))!);
    const before = JSON.stringify(rows(w));
    log.throwOnBatch = new Error("Sheets is down");
    await expect(run(w, NOW)).rejects.toThrow("Sheets is down");
    expect(JSON.stringify(rows(w))).toBe(before);
    log.throwOnBatch = null;
    await finish(w);
  });

  it("writes nothing more once the lock is lost, wherever that is", async () => {
    for (let held = 0; held <= 5; held++) {
      const w = await start();
      const { batches } = w.fakes.sheet(w.tool.id);
      const before = batches.length;
      let asked = 0;
      await run(w, NOW, { lockLost: () => asked++ >= held });
      expect(batches).toHaveLength(before + held);
      await finish(w);
    }
  });
});

describe("a first run over a full inbox", () => {
  const MANY: Receipts = Object.fromEntries(
    Array.from({ length: 120 }, (_, i) => [`r${String(i).padStart(3, "0")}`, "waiting" as const]),
  );
  /** How many lines each write to the tool spreadsheet added. */
  const linesAdded = (w: World): number[] =>
    w.fakes.sheet(w.tool.id).batches.map((b) => b.flatMap((r) => r.appendCells?.rows ?? []).length);

  it("adds the new receipts 50 at a time, in one Change", async () => {
    const w = await world();
    const { added, runId } = await run(w, MANY);
    expect([added, linesAdded(w)]).toEqual([120, [50, 50, 20]]);
    expect((await open(w)).map(fileOf).sort()).toEqual(Object.keys(MANY));
    expect(new Set((await logged(w, runId)).map((r) => r.Change)).size).toBe(1);
  });

  it.each([true, false])(
    "cut off at the second write, has each once after the next run (landed: %s)",
    async (landed) => {
      const w = await world();
      const sheet = w.fakes.sheet(w.tool.id);
      const batchUpdate = sheet.batchUpdate.bind(sheet);
      let n = 0;
      sheet.batchUpdate = async (requests) => {
        const isCut = ++n === 2;
        if (isCut && !landed) throw new Error("Cut off");
        await batchUpdate(requests);
        if (isCut) throw new Error("The answer was lost");
      };
      await expect(run(w, MANY)).rejects.toThrow();
      expect(await open(w)).toHaveLength(landed ? 100 : 50);
      sheet.batchUpdate = batchUpdate;
      expect((await run(w, MANY)).added).toBe(landed ? 20 : 70);
      expect((await open(w)).map(fileOf).sort()).toEqual(Object.keys(MANY));
    },
  );

  it("asks about the lock before each 50, and the next run adds the rest", async () => {
    const w = await world();
    let asked = 0;
    expect((await run(w, MANY, { lockLost: () => asked++ >= 1 })).added).toBe(50);
    expect((await run(w, MANY)).added).toBe(70);
    expect((await open(w)).map(fileOf).sort()).toEqual(Object.keys(MANY));
  });
});

describe("Undo Last Run", () => {
  it("reopens the item a run replaced and leaves the new one, so the receipt shows twice until the next run", async () => {
    const w = await world();
    await run(w, { a: "waiting" });
    const { runId } = await run(w, { a: "locked" });
    await undoRun(w, runId);
    expect(await openItems(w)).toEqual(["a Couldn't Read", "a Receipt With No Row"]);
    await run(w, { a: "locked" });
    expect(await openItems(w)).toEqual(["a Couldn't Read"]);
  });

  /** As the app's own undo does it: planned from the log, and written through the write path. */
  async function undoRun(w: World, runId: string): Promise<void> {
    const store = new LogStore({ drive: w.fakes.drive, openSpreadsheet: async (id) => w.fakes.sheet(id) }, w.tool.id);
    const groups = groupLog(parseLog(await (await store.find(2026))!.read(), 2026));
    const changes = [...groups.changes.values()].filter((c) => c.id.startsWith(runId));
    const { logged: ports } = runPorts(w);
    const sheets = {
      "Finance sheet": () => ports.openSheets(w.tool),
      "Tool spreadsheet": () => ports.openSheets(w.tool),
    };
    const reads = undoReads(changes, groups);
    const duplicatesFolder = DEMO_PROGRAM.duplicatesFolder;
    const plan = planUndo(
      changes,
      groups,
      await readNow(
        reads,
        { sheets, drive: () => ports.openDrive(), gmail: () => ports.openGmail() },
        { testCopy: true, inboxes: [], duplicatesFolder, monthFolder: () => true },
      ),
    );
    expect(plan.kept).toEqual([]);
    const writer = new UndoWriter({ ports, sheets }, plan, {
      duplicatesFolder,
      labelNames: reads.labelNames,
      overwrite: adminOverwrite,
    });
    for (const change of changes) expect(await writer.undo(change, "Undone")).toEqual({ kind: "undone", missed: [] });
  }
});
