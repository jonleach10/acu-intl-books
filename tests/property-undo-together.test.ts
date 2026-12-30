// Undoing a list of changes together (`undoAll`) against undoing them one after the other (`undo`), on drawn cases: the
// same sheets, the same outcome for each change and the same log. Also when Google refuses a protected cell, and when it
// stops answering in the middle and the undo is done again. The real write path and planner, on the fakes. Synthetic data.

import { describe, expect, it } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { LOG_TAB } from "../src/shared/log/format";
import { groupLog, type LogChange, type LogGroups, parseLog } from "../src/shared/log/read";
import type { CellInfo, CellValue } from "../src/shared/sheet-cells";
import { type CarriedOut, UndoWriter } from "../src/shared/undo/carry-out";
import { readNow } from "../src/shared/undo/now";
import { planUndo, undoReads } from "../src/shared/undo/plan";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { withLog } from "../src/shared/write-path/run";
import { DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./helpers/log-rows";
import { forAllAsync, type Gen } from "./helpers/property";

const FINANCE = { id: "demo-finance", isProduction: true, label: "the finance sheet" };
const TABS = ["(9) September 2026", "(10) October 2026"] as const;
const HEADERS = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"];
const [AMOUNT, CATEGORY, DETAILS, RECEIPT] = [2, 3, 4, 5];
const CHIP = (id: string) => `https://drive.google.com/file/d/${id}/view`;

interface Cell {
  tab: number;
  row: number;
  col: number;
  to: string;
}
/** What a person does to a tab: types in a cell, adds a line above a row, or takes one out. */
type Hand = Cell | { tab: number; add: number } | { tab: number; remove: number };

interface World {
  /** A row above the headers, as in a sheet with a title. */
  title: string[] | null;
  lines: string[][][];
  /** Each change writes these cells, as one Change. */
  changes: Cell[][];
  byRun: boolean;
  since: Hand[];
  /** After the undo was planned, before it writes. */
  meanwhile: Hand[];
  google: "answers" | { protects: { tab: number; row: number } } | { stopsAt: number; written: boolean };
  /** Sheets drops each chip the undo puts back. */
  dropsChips: boolean;
}

/** Enough of them that most lines are the only one with their words: undo keeps many a change to one of two equal lines. */
const LINE = [
  ["01.10.2026", "02.10.2026", "03.10.2026", "04.10.2026"],
  ["Example Shop", "Example Cafe", "Example Books", "Example Fuel"],
  ["€4.00", "€5.00"],
  ["", "Books"],
  [""],
  [""],
];
const VALUES: Record<number, string[]> = {
  [AMOUNT!]: ["#7", "€9.00"],
  [CATEGORY!]: ["Books", "Travel", ""],
  [DETAILS!]: ["Two pages", ""],
  [RECEIPT!]: ["N/A", "chip:scan-a", "chip:scan-b", ""],
};

function drawCell(g: Gen): Cell {
  // A header now and then, whose text names the others' columns in the log.
  if (g.bool(0.04)) return { tab: g.int(0, 1), row: 0, col: DETAILS!, to: g.pick(["Notes", "Details"]) };
  const col = g.pick([CATEGORY!, CATEGORY!, CATEGORY!, DETAILS!, DETAILS!, AMOUNT!, RECEIPT!]);
  return { tab: g.pick([0, 1, 1]), row: g.int(1, 9), col, to: g.pick(VALUES[col]!) };
}
function drawChange(g: Gen): Cell[] {
  const first = drawCell(g);
  if (first.row === 0 || g.bool(0.5)) return [first];
  const same = { ...drawCell(g), tab: first.tab, row: first.row };
  return g.bool(0.7) ? [first, same] : [first, drawCell(g)];
}
function drawHand(g: Gen): Hand {
  if (g.bool(0.75)) return drawCell(g);
  const at = g.int(1, 9);
  return g.bool() ? { tab: g.int(0, 1), add: at } : { tab: g.int(0, 1), remove: at };
}
const drawWorld = (g: Gen): World => ({
  title: g.bool(0.15) ? ["Demo finances", "2026"] : null,
  lines: TABS.map(() => g.array(6, 9, (h) => LINE.map((texts) => h.pick(texts)))),
  changes: g.array(2, 14, drawChange),
  byRun: g.bool(),
  since: g.array(0, 2, drawHand),
  meanwhile: g.array(0, 1, drawHand),
  google: g.pick([
    "answers",
    "answers",
    { protects: { tab: g.int(0, 1), row: g.int(1, 9) } },
    { stopsAt: g.int(1, 5), written: g.bool() },
  ]),
  dropsChips: g.bool(0.3),
});

const valueOf = (text: string): CellValue => {
  if (text === "") return { kind: "clear" };
  if (text.startsWith("chip:")) return { kind: "fileChip", uri: CHIP(text.slice(5)) };
  return text.startsWith("#") ? { kind: "number", value: Number(text.slice(1)) } : { kind: "text", text };
};

type How = "one by one" | "together";

/** Plays the drawn case out from a fresh sheet, undoing it in one of the two ways, and gives all there is to compare. */
async function play(world: World, how: How) {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z") });
  const { tool, toolFolder } = await toolSpreadsheetIn(fakes);
  const finance = fakes.sheet(FINANCE.id);
  const top = world.title === null ? 0 : 1;
  for (const [i, tab] of TABS.entries()) {
    const rows = [...(world.title ? [world.title] : []), HEADERS, ...world.lines[i]!];
    await finance.addTab(
      tab,
      rows.map((r) => r.map((t) => cell(t))),
    );
  }
  const folder = fakes.drive.addPath(["Demo", "October"]);
  for (const id of ["scan-a", "scan-b"]) fakes.drive.addScan(folder, id, `${id}.pdf`, id);
  const grid = (tab: number): CellInfo[][] => finance.tab(TABS[tab]!).grid;

  const ports = withLog(fakes, demoContext(tool, { holdsLock: world.byRun }));
  await ports.start();
  const sheets = await ports.openSheets(FINANCE);
  const ids = new Map((await sheets.listTabs()).map((t) => [t.title, t.sheetId]));
  for (const [n, cells] of world.changes.entries()) {
    const at = cells.map((c) => ({ ...c, row: c.row + top }));
    const seen = at.map(({ tab, row, col }) => ({
      tab: TABS[tab]!,
      row,
      col,
      seen: grid(tab)[row]?.[col]?.text ?? "",
    }));
    const write = async () => {
      for (const tab of [0, 1]) {
        const own = at.filter((c) => c.tab === tab && c.row < grid(tab).length);
        await sheets.writeCells(
          ids.get(TABS[tab]!)!,
          own.map(({ row, col, to }) => ({ row, col, value: valueOf(to) })),
        );
      }
    };
    await ports.under(`change ${n}`, `Change ${n}`, write, adminOverwrite(seen));
  }
  await ports.finish("Done");

  const byHand = (hands: readonly Hand[]): void => {
    for (const h of hands) {
      const own = grid(h.tab);
      if ("add" in h)
        own.splice(
          h.add + top,
          0,
          LINE.map((texts) => cell(texts[0]!)),
        );
      else if ("remove" in h) own.splice(h.remove + top, 1);
      else if (own[h.row + top] !== undefined) own[h.row + top]![h.col] = cell(h.to.replace(/^chip:|^#/, ""));
    }
  };
  byHand(world.since);

  const groups = async (): Promise<LogGroups> => {
    const id = await fakes.drive.findSpreadsheet(toolFolder, "Log 2026");
    if (id === null) return groupLog([]);
    const rows = await fakes.sheet(id).readCells(LOG_TAB);
    return groupLog(
      parseLog(
        rows.slice(1).map((r) => r.map((c) => c.text)),
        2026,
      ),
    );
  };
  const targets = [...(await groups()).changes.values()].map((c) => c.id);

  const { google } = world;
  finance.dropsChips = world.dropsChips;
  const writeCells = finance.writeCells.bind(finance);
  let writes = 0;
  finance.writeCells = async (sheetId, cells) => {
    writes++;
    if (typeof google === "object" && "protects" in google) {
      const { tab, row } = google.protects;
      const isIt = sheetId === ids.get(TABS[tab]!) && cells.some((c) => c.row === row + top);
      if (isIt) throw Object.assign(new Error("You are trying to edit a protected cell"), { status: 400 });
    }
    const stops = typeof google === "object" && "stopsAt" in google && google.stopsAt === writes;
    if (stops && !google.written) throw new Error("socket hang up");
    await writeCells(sheetId, cells);
    if (stops) throw new Error("socket hang up");
  };

  let undos = 0;
  const undo = async (meanwhile: readonly Hand[]): Promise<{ results: [string, CarriedOut][]; stopped: boolean }> => {
    const all = await groups();
    const changes = targets.map((id) => all.changes.get(id)!);
    const own = withLog(fakes, demoContext(tool, { run: `20261115-09000${undos++}-d4e5f6`, holdsLock: false }));
    const open = {
      "Finance sheet": () => own.openSheets(FINANCE),
      "Tool spreadsheet": () => own.openSheets(tool),
    };
    const { duplicatesFolder } = DEMO_PROGRAM;
    const reads = undoReads(changes, all);
    const now = await readNow(
      reads,
      { sheets: open, drive: () => own.openDrive(), gmail: () => own.openGmail() },
      { testCopy: false, inboxes: [], duplicatesFolder, monthFolder: () => true },
    );
    const plan = planUndo(changes, all, now);
    byHand(meanwhile);
    const writer = new UndoWriter({ ports: own, sheets: open }, plan, {
      duplicatesFolder,
      labelNames: reads.labelNames,
      overwrite: adminOverwrite,
    });
    const results: [string, CarriedOut][] = [];
    const why = (c: LogChange) => `Undo of ${c.id}`;
    try {
      if (how === "together") {
        await writer.undoAll(
          plan.undo.map((change) => ({ change, why: why(change) })),
          ({ change }, result) => void results.push([change.id, result]),
        );
      } else for (const change of plan.undo) results.push([change.id, await writer.undo(change, why(change))]);
      return { results, stopped: false };
    } catch {
      return { results, stopped: true };
    } finally {
      await writer.noteBack();
    }
  };
  const first = await undo(world.meanwhile);
  // Until nothing is left, in both ways: what is planned again can undo more, once a header is back by which an older
  // change is found, and only one of the two ways may have broken off.
  const breaksOff = typeof google === "object" && "stopsAt" in google;
  for (let round = 0; breaksOff && round < 6; round++) {
    const next = await undo([]);
    if (next.results.length === 0 && !next.stopped) break;
  }

  const after = await groups();
  return {
    first,
    writes,
    sheet: TABS.map((_, i) => grid(i).map((r) => HEADERS.map((_h, c) => r[c] ?? cell("")))),
    /** Which are back whole, and for each what its undo logged: a write tried again by itself logs its rows again. */
    log: targets.map((id) => {
      const change = after.changes.get(id)!;
      const rows = change.undoneBy.map((r) =>
        [r.kind, r.why, r.undoes, r.tab, r.row, r.column, r.rowIs, r.oldExact, r.newExact, r.oldValue, r.newValue].join(
          "|",
        ),
      );
      return { id, whole: change.undoneWhole, rows: [...new Set(rows)] };
    }),
  };
}

describe("undoing changes together", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])(
    "comes out as undoing them one by one does (seed %i)",
    { timeout: 60_000 },
    async (seed) => {
      const seen = { fewer: 0, kept: 0, refused: 0, stopped: 0, undone: 0 };
      await forAllAsync({ seed, runs: 130 }, drawWorld, async (world) => {
        const [before, now] = [await play(world, "one by one"), await play(world, "together")];

        const marks = (of: typeof now) => of.log.filter((c) => c.whole).map((c) => c.id);
        const { google } = world;
        if (typeof google === "object" && "stopsAt" in google) {
          // Where it breaks off depends on how many writes there are, and what can still be undone after that depends on
          // where. So a cell is as it is one by one, or as when it had never broken off, and nothing else.
          const never = await play({ ...world, google: { stopsAt: Infinity, written: false } }, "one by one");
          const either = new Set([...marks(before), ...marks(never)]);
          expect(marks(now).filter((id) => !either.has(id))).toEqual([]);
          now.sheet.forEach((rows, tab) =>
            rows.forEach((r, row) =>
              r.forEach((c, col) => {
                const [was, whole] = [before.sheet[tab]![row]![col], never.sheet[tab]![row]![col]];
                expect([was, whole]).toContainEqual(c);
              }),
            ),
          );
        } else {
          expect(now.sheet).toEqual(before.sheet);
          expect(marks(now)).toEqual(marks(before));
        }
        // What became of each, and what the log says of it, in the same order.
        if (!before.first.stopped && !now.first.stopped) {
          expect(now.first.results).toEqual(before.first.results);
          expect(now.log).toEqual(before.log);
        }

        if (now.writes < before.writes) seen.fewer++;
        if (now.first.results.some(([, r]) => r.kind === "kept")) seen.kept++;
        if (now.first.results.some(([, r]) => r.kind === "undone" && r.missed.length > 0)) seen.refused++;
        if (now.first.stopped) seen.stopped++;
        seen.undone += now.log.filter((c) => c.whole).length;
      });
      // Each happens, so no part of this is empty.
      expect(seen.fewer).toBeGreaterThan(60);
      expect(seen.kept).toBeGreaterThan(1);
      expect(seen.refused).toBeGreaterThan(1);
      expect(seen.stopped).toBeGreaterThan(10);
      expect(seen.undone).toBeGreaterThan(400);
    },
  );
});
