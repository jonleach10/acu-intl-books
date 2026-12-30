// The Needs attention tab's store (doors 1 and 5): it adds lines and does one of five things to a line, through the write
// path, can do nothing else, and logs enough for undo to find the line again. On the fakes, as a click through the app's
// own wiring, and through the real Sheets wrapper to the Google stand-in. Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { OAuth2Client } from "google-auth-library";
import { afterEach, describe, expect, it } from "vitest";
import { singleAction } from "../src/app/server/single-action";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import type { SpreadsheetTarget } from "../src/shared/config";
import { googleClients } from "../src/shared/google/clients";
import { Sheets } from "../src/shared/google/sheets";
import { formatKey, type ItemKey } from "../src/shared/items/key";
import {
  type FoundItem,
  ITEM_COLUMNS,
  type ItemLine,
  ITEMS_TAB,
  type LineToWrite,
  lineTexts,
  newestByKey,
  newLine,
  rowOf,
  stateOf,
  type StoredLine,
} from "../src/shared/items/line";
import { planLines } from "../src/shared/items/plan";
import { ItemReader, ItemStore, type LineAction, type LineRefusal } from "../src/shared/items/store";
import { groupLog, parseLog } from "../src/shared/log/read";
import { LogStore } from "../src/shared/log/store";
import type { SheetsPorts } from "../src/shared/ports";
import type { CellInfo } from "../src/shared/sheet-cells";
import { planUndo } from "../src/shared/undo/plan";
import { adminOverwrite, type SeenCell } from "../src/shared/write-path/admin-overwrite";
import { type LoggedPorts, withLog, WriteRefused } from "../src/shared/write-path/run";
import { startGoogleStandIn } from "./google-stand-in";
import { accountShape } from "./guard-plants";
import { buildApp, demoFakes, plantSupportRun, TOOL } from "./helpers/app-context";
import { DEMO_PROGRAM, DEMO_RUN, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const ADDED = "2026-11-14T15:20:05+01:00";
const LATER = "2026-11-15T09:00:00+01:00";
const WHY = "The admin changed an item";
const MONTH = "(11) November 2026";
const FINANCE: SpreadsheetTarget = { id: "demo-finance", isProduction: false, label: "the test copy" };
const at = (column: (typeof ITEM_COLUMNS)[number]) => ITEM_COLUMNS.indexOf(column);

const fileKey = (fileId: string): ItemKey => ({ kind: 3, subject: { type: "file", fileId }, fingerprint: null });
const found = (fileId: string): FoundItem => ({
  key: fileKey(fileId),
  month: { year: 2026, month: 11 },
  what: "Example Shop, €12.50",
  where: "Receipts inbox",
  waitFrom: null,
  holds: null,
});
const lineFor = (fileId: string, added = ADDED, over: Partial<LineToWrite> = {}): LineToWrite => ({
  ...newLine(found(fileId), added),
  ...over,
});
const CLOSED = { resolved: LATER, resolvedBy: { person: "The admin" }, how: "Filed by hand" };
const DISMISSED = { ...CLOSED, how: "", dismissedBecause: "It's a copy" };

const BY_ADMIN = { at: LATER, by: { person: "The admin" }, change: "" };
const CLOSE: LineAction = { do: "close", how: "Filed by hand", ...BY_ADMIN };
const DISMISS: LineAction = { do: "dismiss", because: "It's a copy", ...BY_ADMIN };
const REOPEN: LineAction = { do: "reopen" };
const WAIT: LineAction = { do: "wait", from: { year: 2026, month: 11, day: 20 } };
const label = (text: string): LineAction => ({ do: "label", label: text });

const cellsOfLines = (lines: readonly LineToWrite[], header: readonly string[] = ITEM_COLUMNS) =>
  [[...header], ...lines.map((l) => rowOf(lineTexts(l), header))].map((r) => r.map((t) => cell(t)));
const known = (lines: readonly ItemLine[]): StoredLine[] => lines.filter((l): l is StoredLine => l.known);
const byFile = (lines: readonly ItemLine[], fileId: string, added = ADDED): StoredLine =>
  known(lines).find((l) => formatKey(l.key) === formatKey(fileKey(fileId)) && l.added === added)!;

interface World {
  fakes: FakePorts;
  tool: SpreadsheetTarget;
  toolFolder: string;
  logged: LoggedPorts;
  store: ItemStore;
  /** Every request the store sent, before the write path. */
  sent: sheets_v4.Schema$Request[];
}

/** A tool spreadsheet with these lines on its Needs attention tab, a month tab, and the store on the logged ports. */
async function world(lines: readonly LineToWrite[] = [], header: readonly string[] = ITEM_COLUMNS): Promise<World> {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-15T08:00:00.000Z") });
  const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
  await fakes.sheet(tool.id).addTab(ITEMS_TAB, cellsOfLines(lines, header));
  await fakes
    .sheet(FINANCE.id)
    .addTab(MONTH, [
      ["Date", "Vendor", "Amount", "Details"].map((t) => cell(t)),
      ["03.11.2026", "Example Shop", "€12.50", ""].map((t) => cell(t)),
    ]);
  const logged = withLog(fakes, demoContext(tool, { via: "app", why: WHY, holdsLock: false }));
  const sent: sheets_v4.Schema$Request[] = [];
  const spied: LoggedPorts = {
    ...logged,
    openSheets: async (target) => {
      const inner = await logged.openSheets(target);
      return {
        ...inner,
        batchUpdate: (requests: sheets_v4.Schema$Request[]) => {
          sent.push(...requests);
          return inner.batchUpdate(requests);
        },
      } as SheetsPorts;
    },
  };
  return { fakes, tool, toolFolder, logged, store: await ItemStore.open(spied, tool), sent };
}

const grid = ({ fakes, tool }: World) => fakes.sheet(tool.id).tab(ITEMS_TAB).grid;
const texts = (w: World) => grid(w).map((r) => ITEM_COLUMNS.map((_, i) => r[i]?.text ?? ""));
const changed = async (w: World) => (await logRows(w.fakes, w.toolFolder)).filter((r) => r.Kind !== "log made");
const states = async (w: World) => (await w.store.read()).map((l) => l.known && stateOf(l));

/** As the app does it: the filled cells among those the action writes are named as they show now. */
async function byClick(w: World, line: StoredLine, action: LineAction, seen?: readonly SeenCell[]) {
  const overwrite = adminOverwrite(seen ?? (await w.store.cellsOf(line, action)));
  return w.logged.under("item", WHY, () => w.store.act([line], action), overwrite);
}

/** What undo would do with every change logged so far, on the sheets as they are now. */
async function undo({ fakes, tool }: World) {
  const logs = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, tool.id);
  const groups = groupLog(parseLog(await (await logs.find(2026))!.read(), 2026));
  const tabs = new Map([
    [ITEMS_TAB, await fakes.sheet(tool.id).readCells(ITEMS_TAB)],
    [MONTH, await fakes.sheet(FINANCE.id).readCells(MONTH)],
  ]);
  return planUndo([...groups.changes.values()], groups, {
    cells: (_where, tab) => tabs.get(tab) ?? null,
    file: () => null,
    labels: () => null,
    labelId: () => null,
    testCopy: true,
    inboxes: [],
    folderGone: () => false,
    duplicatesTwice: () => false,
    monthFolder: () => true,
  });
}

describe("an item that turns into another", () => {
  const replace = async (w: World, lines: readonly StoredLine[], raise: readonly LineToWrite[]) => {
    const seen = await Promise.all(lines.map((l) => w.store.cellsOf(l, CLOSE)));
    const closing = { how: "Filed by hand", ...BY_ADMIN };
    return w.logged.under("item", WHY, () => w.store.replace(lines, raise, closing), adminOverwrite(seen.flat()));
  };

  it("is closed, and the other raised, in one write; also when both have one key, the new one added later", async () => {
    const w = await world([lineFor("scan-1"), lineFor("scan-2")]);
    const [first, second] = known(await w.store.read()) as [StoredLine, StoredLine];
    await replace(w, [first], [lineFor("scan-1"), lineFor("scan-2")]);
    // The second is open already, so it gets no line.
    expect(await states(w)).toEqual(["closed", "open", "open"]);
    const lines = known(await w.store.read());
    expect(lines[2]!.key).toEqual(first.key);
    expect(newestByKey(lines).get(formatKey(first.key))).toEqual(lines[2]);
    expect(new Set((await changed(w)).map((r) => r.Change)).size).toBe(1);

    const writes = w.sent.length;
    const gone = { ...second, added: LATER };
    await expect(replace(w, [second], [])).resolves.toBeUndefined();
    await expect(w.store.replace([gone], [lineFor("scan-3")], { how: "x", ...BY_ADMIN })).rejects.toThrow("gone");
    expect(w.sent.length).toBeGreaterThan(writes);
    expect(await states(w)).toEqual(["closed", "closed", "open"]);
  });
});

describe("adding lines", () => {
  it("puts each after the last line, in one write, logged first as one change", async () => {
    const w = await world([lineFor("scan-1")]);

    const result = await w.store.add([lineFor("scan-2"), lineFor("scan-3", LATER)]);

    expect(result).toEqual({ added: [lineFor("scan-2"), lineFor("scan-3", LATER)], there: [] });
    expect(texts(w).slice(1)).toEqual(
      [lineFor("scan-1"), lineFor("scan-2"), lineFor("scan-3", LATER)].map((l) => rowOf(lineTexts(l), ITEM_COLUMNS)),
    );
    expect(w.sent).toHaveLength(1);
    const rows = await changed(w);
    expect(new Set(rows.map((r) => r.Kind))).toEqual(new Set(["row added"]));
    expect(new Set(rows.map((r) => r.Change)).size).toBe(1);
    expect(rows.every((r) => r.Where === "Tool spreadsheet" && r.Tab === ITEMS_TAB && r["New value"] !== "")).toBe(
      true,
    );
  });

  it("goes by the tab's own header: a moved column, and one this version doesn't know", async () => {
    const w = await world([lineFor("scan-1")], ["Note", ...ITEM_COLUMNS.slice(1), "Key"]);

    await w.store.add([lineFor("scan-2")]);

    expect(known(await w.store.read()).map((l) => formatKey(l.key))).toEqual(["3/file:scan-1", "3/file:scan-2"]);
    expect(grid(w)[2]![0]?.text ?? "").toBe("");
  });

  it("adds none for an item that is open or dismissed now, and says which, but one for an item that is closed", async () => {
    const w = await world([
      lineFor("scan-1"),
      lineFor("scan-2", ADDED, DISMISSED),
      lineFor("scan-3", ADDED, CLOSED),
      // Its newest line decides, not its first.
      lineFor("scan-4", ADDED, CLOSED),
      lineFor("scan-4", LATER),
    ]);

    const result = await w.store.add(["scan-1", "scan-2", "scan-3", "scan-4"].map((f) => lineFor(f, LATER)));

    expect(result.there.map((k) => formatKey(k))).toEqual(["3/file:scan-1", "3/file:scan-2", "3/file:scan-4"]);
    expect(result.added.map((l) => formatKey(l.key))).toEqual(["3/file:scan-3"]);

    const sent = w.sent.length;
    expect((await w.store.add([lineFor("scan-1", LATER)])).added).toEqual([]);
    expect(await w.store.add([])).toEqual({ added: [], there: [] });
    expect(w.sent).toHaveLength(sent);
  });

  it.each([
    ["in the same second", ADDED, "2026-11-14T15:20:06+01:00"],
    ["by a clock that is behind, in its own offset", "2026-11-14T13:00:00+00:00", "2026-11-14T14:20:06+00:00"],
    ["west of Greenwich", "2026-11-14T09:00:00-05:00", "2026-11-14T09:20:06-05:00"],
    [
      "with its own milliseconds, so two Macs give two",
      "2026-11-14T15:20:04.217+01:00",
      "2026-11-14T15:20:06.217+01:00",
    ],
    ["later, as it is", LATER, LATER],
  ])("gives a line raised again a later Added than its last one: %s", async (_what, added, expected) => {
    const w = await world([lineFor("scan-1", ADDED, CLOSED)]);

    const result = await w.store.add([lineFor("scan-1", added)]);

    expect(result.added.map((l) => l.added)).toEqual([expected]);
    const newest = newestByKey(await w.store.read()).get("3/file:scan-1")!;
    expect([newest.row, stateOf(newest)]).toEqual([3, "open"]);
    // So neither is taken for the other.
    await w.store.act([newest], label("Ask Someone"));
  });

  it("refuses two lines for one item, one that isn't open, and one with no time, with nothing written", async () => {
    const w = await world();
    await expect(w.store.add([lineFor("scan-1"), lineFor("scan-1", LATER)])).rejects.toThrow("the same key");
    await expect(w.store.add([lineFor("scan-1", ADDED, CLOSED)])).rejects.toThrow("added open");
    await expect(w.store.add([lineFor("scan-1", ADDED, { dismissedBecause: "No" })])).rejects.toThrow("added open");
    for (const added of ["", "yesterday", "2026-13-14T15:20:05+01:00"]) {
      await expect(w.store.add([lineFor("scan-1", added)])).rejects.toThrow("needs the time");
    }
    expect([w.sent, await changed(w)]).toEqual([[], []]);
  });

  it("sends every cell as text, so none is read as a formula, and no bank identifier", async () => {
    const w = await world();
    await w.store.add([lineFor("scan-1", ADDED, { what: `=1+1 ${accountShape()}`, where: "+49" })]);
    const values = w.sent[0]!.appendCells!.rows![0]!.values!.map((v) => v.userEnteredValue);
    expect(values.every((v) => v === undefined || (v !== null && "stringValue" in v))).toBe(true);
    expect(texts(w)[1]![at("What")]).toBe("=1+1 …");

    const line = byFile(await w.store.read(), "scan-1");
    await w.store.act([line], { ...DISMISS, because: `Paid from ${accountShape()}`, by: { person: accountShape() } });
    expect(texts(w)[1]![at("Dismissed because")]).toBe("Paid from …");
    expect(JSON.stringify([w.sent, texts(w), await changed(w)])).not.toContain(accountShape());
  });
});

describe("the five actions", () => {
  it.each([
    [
      "close",
      lineFor("scan-1"),
      CLOSE,
      "closed",
      { Resolved: LATER, "Resolved by": "The admin", How: "Filed by hand" },
    ],
    [
      "dismiss",
      lineFor("scan-1"),
      DISMISS,
      "dismissed",
      { Resolved: LATER, "Resolved by": "The admin", "Dismissed because": "It's a copy" },
    ],
    [
      "reopen",
      lineFor("scan-1", ADDED, { ...DISMISSED, how: "By hand", change: `${DEMO_RUN}-7` }),
      REOPEN,
      "open",
      { Resolved: "", "Resolved by": "", How: "", Change: "", "Dismissed because": "" },
    ],
    ["label", lineFor("scan-1", ADDED, { label: "Later" }), label("Ask Someone"), "open", { Label: "Ask Someone" }],
    ["take a label off", lineFor("scan-1", ADDED, { label: "Later" }), label(""), "open", { Label: "" }],
    ["wait", lineFor("scan-1"), WAIT, "open", { "Wait from": "20.11.2026" }],
  ] as const)("%s: writes its own cells and no other, as one change", async (_what, line, action, state, cells) => {
    const w = await world([lineFor("scan-0"), line]);
    const expected = texts(w);
    for (const [column, text] of Object.entries(cells)) expected[2]![at(column as "Key")] = text;

    await byClick(w, byFile(await w.store.read(), "scan-1"), action);

    expect(texts(w)).toEqual(expected);
    expect(await states(w)).toEqual(["open", state]);
    expect(new Set((await changed(w)).map((r) => `${r.Kind} ${r.Row} ${r.Change}`)).size).toBe(1);
  });

  it("clears what an earlier closing left, so a close is never a dismissal, nor the other way round", async () => {
    // Resolved alone was cleared by hand.
    const w = await world([lineFor("scan-1", ADDED, { dismissedBecause: "It's a copy" })]);
    await byClick(w, byFile(await w.store.read(), "scan-1"), CLOSE);
    expect(await states(w)).toEqual(["closed"]);

    const v = await world([lineFor("scan-1", ADDED, { how: "Filed by hand" })]);
    await byClick(v, byFile(await v.store.read(), "scan-1"), DISMISS);
    expect([await states(v), texts(v)[1]![at("How")]]).toEqual([["dismissed"], ""]);
  });

  it("needs a reason to dismiss, and a time to close", async () => {
    const w = await world([lineFor("scan-1")]);
    const line = byFile(await w.store.read(), "scan-1");
    await expect(w.store.act([line], { ...DISMISS, because: " " })).rejects.toThrow("needs its reason");
    await expect(w.store.act([line], { ...CLOSE, at: "" })).rejects.toThrow("needs the time");
    expect(w.sent).toEqual([]);
  });

  it("does nothing the second time, so an action sent again after an unclear failure is harmless", async () => {
    const w = await world([lineFor("scan-1", ADDED, { label: "Later" })]);
    const line = byFile(await w.store.read(), "scan-1");
    for (const action of [label("Ask Someone"), CLOSE]) {
      await byClick(w, line, action);
      const sent = w.sent.length;
      // With the line as it was read before the first time.
      expect(await w.store.cellsOf(line, action)).toEqual([]);
      await w.store.act([line], action);
      expect(w.sent).toHaveLength(sent);
    }
  });

  it("does nothing when a close or a dismissal is sent again with a new time, but refuses another one", async () => {
    for (const action of [CLOSE, DISMISS]) {
      const w = await world([lineFor("scan-1")]);
      const line = byFile(await w.store.read(), "scan-1");
      await w.store.act([line], action);
      const before = [texts(w), w.sent.length];

      await w.store.act([line], { ...action, at: "2026-11-15T09:00:09+01:00", change: `${DEMO_RUN}-9` });
      expect([texts(w), w.sent.length]).toEqual(before);

      for (const other of [CLOSE, DISMISS].filter((a) => a !== action)) {
        await expect(w.store.act([line], other)).rejects.toMatchObject({ reason: "changed" });
      }
    }
  });

  it("raises an item again whose last line has an Added there can't be", async () => {
    const w = await world([lineFor("scan-1", ADDED, CLOSED)]);
    grid(w)[1]![at("Added")] = cell("2026-13-14T15:20:05+01:00");
    expect((await w.store.add([lineFor("scan-1"), lineFor("scan-2")])).added.map((l) => l.added)).toEqual([
      ADDED,
      ADDED,
    ]);
  });

  it("closes lines and adds ones closed already in one write, or none of it", async () => {
    const { at: closedAt, by } = BY_ADMIN;
    const closing = { how: "Set by hand", at: closedAt, by };
    const changeOf = ({ subject }: StoredLine["key"]) =>
      `${DEMO_RUN}-${subject.type === "file" && subject.fileId === "scan-1" ? 1 : 2}`;
    const w = await world([lineFor("scan-1"), lineFor("scan-3")]);
    const line = byFile(await w.store.read(), "scan-1");
    // An item that is open now isn't added beside its own line.
    await w.store.close([line], [lineFor("scan-2"), lineFor("scan-3")], closing, changeOf);
    const lines = known(await w.store.read());
    expect(lines.map((l) => [stateOf(l), l.how, l.change])).toEqual([
      ["closed", "Set by hand", `${DEMO_RUN}-1`],
      ["open", "", ""],
      ["closed", "Set by hand", `${DEMO_RUN}-2`],
    ]);
    expect(formatKey(lines[2]!.key)).toBe(formatKey(fileKey("scan-2")));
    expect(new Set((await changed(w)).map((r) => r.Change)).size).toBe(1);

    const other = byFile(await w.store.read(), "scan-3");
    grid(w)[2]![at("How")] = cell("Typed by hand");
    const before = [texts(w), w.sent.length];
    await expect(w.store.close([other], [lineFor("scan-4")], closing, changeOf)).rejects.toMatchObject({
      reason: "changed",
    });
    await w.store.close([], [], closing, changeOf);
    expect([texts(w), w.sent.length]).toEqual(before);
  });

  it("does several lines in one write, older lines of an item too, or none of them", async () => {
    const w = await world([lineFor("scan-1"), lineFor("scan-1", LATER), lineFor("scan-2")]);
    const { close } = planLines(await w.store.read(), 3, { items: [], checked: "everything" });
    expect(close.map((l) => l.row)).toEqual([2, 3, 4]);

    grid(w)[3]![at("How")] = cell("Typed by hand");
    await expect(w.store.act(close, CLOSE)).rejects.toMatchObject({ reason: "changed", line: close[2] });
    expect([await states(w), await changed(w)]).toEqual([["open", "open", "open"], []]);

    grid(w)[3]![at("How")] = cell("");
    await w.store.act(close, CLOSE);
    expect(await states(w)).toEqual(["closed", "closed", "closed"]);
    expect(new Set((await changed(w)).map((r) => r.Change)).size).toBe(1);
  });
});

describe("which line it is", () => {
  it("is told by its key and Added after the tab was sorted, and after rows were put above it", async () => {
    const w = await world([lineFor("scan-1"), lineFor("scan-2"), lineFor("scan-3")]);
    const line = byFile(await w.store.read(), "scan-1");
    const [header, ...rows] = grid(w);
    grid(w).splice(0, grid(w).length, header!, [], ...rows.reverse());

    await w.store.act([line], label("Ask Someone"));

    expect(known(await w.store.read()).map((l) => [formatKey(l.key), l.label])).toEqual([
      ["3/file:scan-3", ""],
      ["3/file:scan-2", ""],
      ["3/file:scan-1", "Ask Someone"],
    ]);
  });

  it("is refused when another line takes its row between the store's look and the write path's", async () => {
    const w = await world([lineFor("scan-1"), lineFor("scan-2")]);
    const line = byFile(await w.store.read(), "scan-1");
    let reads = 0;
    w.fakes.sheet(w.tool.id).onRead = (title, _count, rows) => {
      // The second read of the tab from here is the write path's own.
      if (title === ITEMS_TAB && ++reads === 2) rows.splice(1, 2, rows[2]!, rows[1]!);
    };

    await expect(w.store.act([line], label("Ask Someone"))).rejects.toThrow(WriteRefused);

    expect(reads).toBeGreaterThanOrEqual(2);
    expect(known(await w.store.read()).map((l) => l.label)).toEqual(["", ""]);
    expect(await changed(w)).toEqual([]);
  });

  const MEDDLED: [what: string, reason: LineRefusal, action: LineAction, meddle: (rows: CellInfo[][]) => unknown][] = [
    ["is gone", "gone", CLOSE, (rows) => rows.splice(1, 1)],
    ["is there twice", "two alike", CLOSE, (rows) => rows.push([...rows[1]!])],
    ["has another label now", "changed", label("Ask Someone"), (rows) => (rows[1]![at("Label")] = cell("Later"))],
    [
      "has words where its wait goes",
      "changed",
      WAIT,
      (rows) => (rows[1]![at("Wait from")] = cell("after the holidays")),
    ],
    ["is closed already", "closed", label("Ask Someone"), (rows) => (rows[1]![at("Resolved")] = cell(LATER))],
    ["was closed by somebody else", "changed", CLOSE, (rows) => (rows[1]![at("Resolved")] = cell(ADDED))],
  ];
  it.each(MEDDLED)("is refused when it %s, with nothing logged or sent", async (_what, reason, action, meddle) => {
    const w = await world([lineFor("scan-1"), lineFor("scan-2")]);
    const line = byFile(await w.store.read(), "scan-1");
    meddle(grid(w));

    await expect(w.store.act([line], action)).rejects.toMatchObject({ reason });
    await expect(w.store.cellsOf(line, action)).rejects.toMatchObject({ reason });

    expect([w.sent, await changed(w)]).toEqual([[], []]);
  });

  it("can't be opened when it is open, though a closing cell was left filled", async () => {
    const w = await world([lineFor("scan-1", ADDED, { how: "Filed by hand" })]);
    await expect(w.store.act([byFile(await w.store.read(), "scan-1")], REOPEN)).rejects.toMatchObject({
      reason: "open",
    });
  });
});

describe("a filled cell", () => {
  it("changes only when the caller's overwrite names it as it shows, with the old value logged", async () => {
    const w = await world([lineFor("scan-1", ADDED, { label: "Later" })]);
    const line = byFile(await w.store.read(), "scan-1");

    await expect(w.store.act([line], label("Ask Someone"))).rejects.toThrow(WriteRefused);
    const seen = (await w.store.cellsOf(line, label("Ask Someone"))).map((c) =>
      c.col === at("Label") ? { ...c, seen: "Something else" } : c,
    );
    await expect(byClick(w, line, label("Ask Someone"), seen)).rejects.toThrow(WriteRefused);
    expect([texts(w)[1]![at("Label")], await changed(w)]).toEqual(["Later", []]);

    await byClick(w, line, label("Ask Someone"));
    expect((await changed(w)).filter((r) => r["Old value"] !== r["New value"])).toMatchObject([
      { Column: "Label", "Old value": "Later", "New value": "Ask Someone" },
    ]);
  });

  it("stops a run's close whole, so the item stays open and none is left half closed", async () => {
    const w = await world([lineFor("scan-1", ADDED, { dismissedBecause: "It's a copy" })]);
    const before = texts(w);
    await expect(w.store.act([byFile(await w.store.read(), "scan-1")], CLOSE)).rejects.toThrow(WriteRefused);
    expect([texts(w), await states(w), await changed(w)]).toEqual([before, ["open"], []]);
  });
});

describe("undo of what it writes", () => {
  const RUN: LineAction = { do: "close", how: "Filed in a run", at: LATER, by: { run: DEMO_RUN }, change: "" };

  it.each([
    ["the admin's dismissal", {}, DISMISS],
    ["the admin's close", {}, CLOSE],
    ["a run's close", {}, RUN],
    ["a reopening", DISMISSED, REOPEN],
    ["a label", { label: "Later" }, label("Ask Someone")],
    ["a new wait", {}, WAIT],
  ] as const)("takes back %s, wherever the line is by then", async (_what, over, action) => {
    const w = await world([lineFor("scan-0"), lineFor("scan-1", ADDED, over)]);
    const before = texts(w)[2]!;
    const line = byFile(await w.store.read(), "scan-1");
    const cells = adminOverwrite(await w.store.cellsOf(line, action));
    await w.logged.under(
      "item",
      WHY,
      (changeId) => w.store.act([line], "change" in action ? { ...action, change: changeId() } : action),
      cells,
    );
    // Nothing of it is masked: undo can't put back what it never saw.
    expect((await changed(w)).every((r) => r.Masked === "")).toBe(true);
    if ("change" in action) expect(texts(w)[2]![at("Change")]).toBe((await changed(w))[0]!.Change);
    const [header, first, second] = grid(w);
    grid(w).splice(0, 3, header!, second!, first!);

    const plan = await undo(w);

    expect(plan.kept).toEqual([]);
    const after = [...texts(w)[1]!];
    for (const step of plan.steps) {
      if (step.kind !== "cell") throw new Error(`Not a cell: ${step.kind}`);
      expect([step.tab, step.row]).toEqual([ITEMS_TAB, 1]);
      after[step.col] = step.value.kind === "text" ? step.value.text : "";
    }
    expect(after).toEqual(before);
  });

  const LARGE: ItemKey = {
    kind: 8,
    subject: { type: "row", tab: MONTH, date: { year: 2026, month: 11, day: 3 }, cents: 12_345_678, place: 1 },
    fingerprint: "abcdefg",
  };
  const GRANT: ItemKey = {
    kind: 12,
    subject: { type: "permission", fileId: "demo-file", permissionId: "12345678901234567890" },
    fingerprint: "abcdefg",
  };
  it.each([
    ["of €100,000.00 or more", LARGE, CLOSE],
    ["for a grant of access, whose ID is a long number", GRANT, DISMISS],
  ] as const)("takes back what was done to an item %s", async (_what, key, action) => {
    const w = await world([{ ...lineFor("scan-1"), key }]);
    const [line] = known(await w.store.read());
    await w.logged.under("item", WHY, () => w.store.act([line!], action));
    const plan = await undo(w);
    expect(plan.kept).toEqual([]);
    expect(plan.steps.length).toBeGreaterThan(0);
  });

  it("takes back two changes in the order they were written, though the later one asked for its ID first", async () => {
    const w = await world([lineFor("scan-1")]);
    const line = byFile(await w.store.read(), "scan-1");
    const failed = w.logged.under("a", WHY, async (changeId) => {
      changeId();
      throw new Error("Not yet");
    });
    await expect(failed).rejects.toThrow("Not yet");
    await w.logged.under("b", WHY, () => w.store.act([line], label("Later")));
    const labelled = byFile(await w.store.read(), "scan-1");
    const seen = adminOverwrite(await w.store.cellsOf(labelled, label("Ask Someone")));
    await w.logged.under("a", WHY, () => w.store.act([labelled], label("Ask Someone")), seen);

    expect((await undo(w)).kept).toEqual([]);
  });

  it("takes back a filing that closed an item in the same change, both parts", async () => {
    const w = await world([lineFor("scan-1")]);
    const line = byFile(await w.store.read(), "scan-1");
    const finance = await w.logged.openSheets(FINANCE);
    const { sheetId } = (await finance.listTabs()).find((t) => t.title === MONTH)!;
    await w.logged.under("filing", WHY, async (changeId) => {
      await finance.writeCells(sheetId, [{ row: 1, col: 3, value: { kind: "text", text: "Receipt filed" } }]);
      await w.store.act([line], { ...RUN, change: changeId() });
    });

    const plan = await undo(w);

    expect(plan.kept).toEqual([]);
    expect(new Set(plan.steps.map((s) => s.kind === "cell" && s.tab))).toEqual(new Set([MONTH, ITEMS_TAB]));
  });
});

describe("what it can't do", () => {
  it("sends only added rows and single cells, never of a column an item was raised with but its name as it is", async () => {
    const w = await world([lineFor("scan-1", ADDED, { label: "Later" })]);
    await w.store.add([lineFor("scan-2")]);
    const name = [lineTexts(lineFor("scan-1")).Key, ADDED];
    for (const action of [label("Ask Someone"), WAIT, DISMISS, REOPEN, CLOSE]) {
      await byClick(w, byFile(await w.store.read(), "scan-1"), action);
    }

    expect(new Set(w.sent.flatMap((r) => Object.keys(r)))).toEqual(new Set(["appendCells", "updateCells"]));
    const cells = w.sent.flatMap((r) => (r.updateCells ? [r.updateCells] : []));
    // From a start cell, never over a range, which would clear what it gives no value for.
    expect(cells.every((u) => u.range === undefined && u.rows!.length === 1 && u.rows![0]!.values!.length === 1)).toBe(
      true,
    );
    const columns = new Set(cells.map((u) => ITEM_COLUMNS[u.start!.columnIndex!]!));
    expect([...columns].sort()).toEqual(
      ["Added", "Change", "Dismissed because", "How", "Key", "Label", "Resolved", "Resolved by", "Wait from"].filter(
        (c) => c !== "Change",
      ),
    );
    expect([texts(w)[1]![at("Key")], texts(w)[1]![at("Added")]]).toEqual(name);
  });

  it("makes no tab: without one it says to run tool-setup, and without its header it says what is missing", async () => {
    const fakes = fakePorts(DEMO_PROGRAM);
    const { tool } = await toolSpreadsheetIn(fakes);
    const open = () => ItemStore.open(withLog(fakes, demoContext(tool)), tool);
    const store = await open();
    await expect(store.read()).rejects.toThrow("has no Needs attention tab. Ask support to run tool-setup.");
    await expect(store.add([lineFor("scan-1")])).rejects.toMatchObject({ name: "NoItemsTab" });
    expect(fakes.sheet(tool.id).titles()).not.toContain(ITEMS_TAB);

    await fakes.sheet(tool.id).addTab(ITEMS_TAB, []);
    await expect((await open()).add([lineFor("scan-1")])).rejects.toMatchObject({ name: "HeaderNotFoundError" });
  });

  // Another file here is another way to write an item: a one-way door, with its own go. The scenes' file has the in-memory
  // fakes only, and nothing in the app or a tool imports the sandbox.
  // No run of the app stores its receipts yet, and tests/app-bring-in.test.ts says so. The admin's own filings are
  // reached by their click alone, and a test of theirs says so.
  it("is reached only by the admin's actions and filings, by setting a bank line, and by what stores a run's receipts", () => {
    const itself = "src/shared/items/store.ts";
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    expect(files).toContain(itself);
    const naming = files.filter(
      (f) => f !== itself && /items\/store|ItemStore|ItemReader/.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    expect(naming.sort()).toEqual([
      // Only to tell a line that changed meanwhile from a failure: it writes no item itself.
      "src/app/server/cash-receipt.ts",
      // Previewing and filing a form take the error of a line that changed, and nothing else.
      "src/app/server/forms.ts",
      "src/app/server/item-actions.ts",
      "src/app/server/set-line.ts",
      // Taking a rule offer: nothing reaches it, and tests/app-single-action.test.ts says so.
      "src/app/server/take-offer.ts",
      // The two bring-in files only read the tab.
      "src/sandbox/app-steps/bring-in.ts",
      "src/sandbox/shots/plant-items.ts",
      "src/tools/receipts-inbox/bring-in.ts",
      "src/tools/receipts-inbox/by-hand-look.ts",
      "src/tools/receipts-inbox/by-hand.ts",
      // Filing a cash receipt closes its item. What reaches it: receipts-inbox-cash.test.ts.
      "src/tools/receipts-inbox/cash.ts",
      // The form a click files: receipts-inbox-records.test.ts.
      "src/tools/receipts-inbox/records.ts",
      "src/tools/receipts-inbox/store-items.ts",
    ]);
  });
});

describe("as an admin's click", () => {
  /** Does an action through the app's own wiring, as the first route will. `meanwhile` runs after the check. */
  const click = (built: ReturnType<typeof buildApp>, action: LineAction, meanwhile = () => {}) =>
    singleAction(built.ctx, {
      why: WHY,
      click: "Labelling an item",
      check: async ({ ports, targets }) => {
        const reader = new ItemReader(await ports.openSheets(targets.tool));
        const line = byFile(await reader.read(), "scan-1");
        const cells = await reader.cellsOf(line, action);
        meanwhile();
        return { go: line, seen: cells.map((c) => ({ ...c, where: "Tool spreadsheet" as const })) };
      },
      write: async ({ ports, targets, overwrite }, line) => {
        const store = await ItemStore.open(ports, targets.tool);
        await ports.under("item", WHY, () => store.act([line], action), overwrite);
      },
    });

  async function app(lines: readonly LineToWrite[]) {
    const on = demoFakes();
    await on.fakes.sheet(TOOL).addTab(ITEMS_TAB, cellsOfLines(lines));
    const built = buildApp({ on });
    const rows = () => on.fakes.sheet(TOOL).tab(ITEMS_TAB).grid;
    return { built, rows, shows: () => rows()[1]![at("Label")]!.text };
  }

  it("changes a label, then changes it again over the first", async () => {
    const { built, shows } = await app([lineFor("scan-1")]);
    expect(await click(built, label("Ask Someone"))).toMatchObject({ status: 200, refused: [] });
    expect(shows()).toBe("Ask Someone");
    expect(await click(built, label("Later"))).toMatchObject({ status: 200, refused: [] });
    expect(shows()).toBe("Later");
  });

  it("is a 409 when the line moved since the check, and when a run is going, with nothing written", async () => {
    const { built, rows } = await app([lineFor("scan-1"), lineFor("scan-2")]);
    const swap = () => void rows().splice(1, 2, rows()[2]!, rows()[1]!);
    expect((await click(built, label("Ask Someone"), swap)).status).toBe(409);
    plantSupportRun(built.fakes);
    expect((await click(built, label("Ask Someone"))).status).toBe(409);
    expect(rows().map((r) => r[at("Label")]!.text)).toEqual(["Label", "", ""]);
  });
});

describe("on the Google stand-in", () => {
  const stops: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
  });

  it("adds a line and closes one through the real Sheets wrapper, and both read back", async () => {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-15T08:00:00.000Z") });
    const { tool, toolFolder } = await toolSpreadsheetIn(fakes);
    const standIn = await startGoogleStandIn({ driveName: "Demo drive", drive: fakes.drive });
    stops.push(() => standIn.stop());
    await standIn.spreadsheets.sheet(tool.id).addTab(ITEMS_TAB, cellsOfLines([lineFor("scan-1")]));
    const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
    auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
    const real = (id: string) => new Sheets(auth, id, googleClients(auth, standIn.target).sheets, async () => {});
    const logged = withLog(
      { ...fakes, openSheets: async (target) => (target.id === tool.id ? real(tool.id) : fakes.sheet(target.id)) },
      demoContext(tool, { via: "app", why: WHY, holdsLock: false }),
    );
    const store = await ItemStore.open(logged, tool);

    await store.add([lineFor("scan-2")]);
    await store.act([byFile(await store.read(), "scan-2")], DISMISS);

    const after = byFile(await store.read(), "scan-2");
    expect([after.row, stateOf(after), after.dismissedBecause]).toEqual([3, "dismissed", "It's a copy"]);
    expect(stateOf(byFile(await store.read(), "scan-1"))).toBe("open");
    expect(new Set((await logRows(fakes, toolFolder)).map((r) => r.Kind))).toEqual(
      new Set(["log made", "row added", "cell"]),
    );
    expect(standIn.refused).toEqual([]);
  });
});
