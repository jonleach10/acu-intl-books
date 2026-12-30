// Labelling, dismissing and reopening a needs-attention item, through the app's HTTP API on the fake ports. Made-up
// vendors, amounts and file IDs; every IBAN is DE00.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ItemDetail, ItemRefused, LogEntryView } from "../src/app/api";
import {
  CANT_DISMISS,
  ITEM_GONE,
  NEEDS_A_REASON,
  NOT_A_LABEL,
  REASON_TOO_LONG,
  NO_CLOSING_CHANGE,
  REOPEN_UNDOES,
} from "../src/app/server/item-actions";
import { NOT_AN_ACTION } from "../src/app/server/routes/items";
import { LINE_TWICE, TYPED_IN_ITS_LINE } from "../src/app/server/stored-items";
import { UNDO_CHANGED } from "../src/app/server/undo";
import { CELL_CHANGED, NOTHING_SAVED, PARTLY_SAVED } from "../src/app/server/single-action";
import { cell } from "../src/sandbox/fakes/sheets";
import { parseDate } from "../src/shared/dates";
import { type ItemKey, itemIdOf, type Subject } from "../src/shared/items/key";
import { KINDS } from "../src/shared/items/kinds";
import {
  ITEM_COLUMNS,
  type ItemColumn,
  ITEMS_TAB,
  type LineToWrite,
  lineTexts,
  newLine,
  rowOf,
  type StoredLine,
} from "../src/shared/items/line";
import { ItemStore } from "../src/shared/items/store";
import { RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import type { CellInfo } from "../src/shared/sheet-cells";
import { withLog } from "../src/shared/write-path/run";
import {
  ADMIN,
  atLook,
  type Built,
  buildApp,
  demoFakes,
  FINANCE,
  get,
  line as bank,
  plantSupportRun,
  post,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { logRows } from "./helpers/log-rows";
import { reportOn } from "./helpers/problem-report";
import { countRequests } from "./helpers/requests";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const OCTOBER = "(10) October 2026";
const IBAN = "DE00123456789012345678";
const [ASK, WAITING] = ["Ask Someone", "Waiting for the Vendor"];
const [MISSING, UNSURE, RECHECK, SHARING] = [1, 3, 9, 12] as const;

const row = (date: string, cents: number): Subject => ({
  type: "row",
  tab: OCTOBER,
  date: parseDate(date),
  cents,
  place: 1,
});
const file = (fileId: string): Subject => ({ type: "file", fileId });
const access = (permissionId: string): Subject => ({ type: "permission", fileId: "folder-1", permissionId });
const BOOKS = row("03.10.2026", 2490);

const keyOf = (kind: number, subject: Subject): ItemKey => ({
  kind,
  subject,
  fingerprint: KINDS.get(kind)!.fingerprint ? "abcdefg" : null,
});
const stored = (kind: number, subject: Subject, over: Partial<LineToWrite> = {}): LineToWrite => ({
  ...newLine(
    {
      key: keyOf(kind, subject),
      month: { year: 2026, month: 10 },
      what: "Demo",
      where: "",
      waitFrom: null,
      holds: null,
    },
    "2026-10-22T08:00:00+02:00",
  ),
  ...over,
});
const idOf = (kind: number, subject: Subject): string => itemIdOf(lineTexts(stored(kind, subject)).Key);
const DISMISSED: Partial<LineToWrite> = {
  resolved: "2026-11-01T08:40:00+01:00",
  resolvedBy: { person: ADMIN },
  dismissedBecause: "The vendor is right",
};
const CLOSED: Partial<LineToWrite> = { ...DISMISSED, dismissedBecause: "", how: "Filed in a run" };

/** The app with October's one line that has no receipt, and a Needs attention tab with these lines; no tab for null. */
async function build(lines: readonly LineToWrite[] | null = [], on = demoFakes()): Promise<Built> {
  const built = buildApp({ on });
  await on.fakes
    .sheet(FINANCE)
    .addMonth(OCTOBER, [
      bank("03.10.2026", "Example Books", "€24.90", "Books"),
      bank("12.10.2026", "Example Kiosk", "€8.40", "Groceries", "N/A"),
    ]);
  if (lines !== null) {
    const rows = [[...ITEM_COLUMNS], ...lines.map((l) => rowOf(lineTexts(l), ITEM_COLUMNS))];
    await on.fakes.sheet(TOOL).addTab(
      ITEMS_TAB,
      rows.map((r) => r.map((t) => cell(t))),
    );
  }
  return built;
}

const grid = ({ fakes }: Built): CellInfo[][] => fakes.sheet(TOOL).tab(ITEMS_TAB).grid;
/** The tab's lines under its header, by column. */
const lines = (built: Built): Record<ItemColumn, string>[] =>
  grid(built)
    .slice(1)
    .map((r) => Object.fromEntries(ITEM_COLUMNS.map((c, i) => [c, r[i]?.text ?? ""])) as Record<ItemColumn, string>);
const put = (built: Built, at: number, column: ItemColumn, text: string): void =>
  void (grid(built)[at]![ITEM_COLUMNS.indexOf(column)] = cell(text));

async function act<T = ItemRefused>(built: Built, id: string, what: string, body?: unknown): Promise<[number, T]> {
  const res = await post(built.app, `/api/items/${id}/${what}`, body);
  return [res.status, (await res.json()) as T];
}
const read = async (built: Built, id: string): Promise<ItemDetail> =>
  (await (await get(built.app, `/api/items/${id}`)).json()) as ItemDetail;
/** A click on the item as it is now, or as the screen `seen` stands for showed it. */
async function click(built: Built, id: string, what: string, body: object, seen?: string) {
  return act(built, id, what, { ...body, seen: seen ?? (await read(built, id)).seen ?? "" });
}
const label = (built: Built, id: string, to: string, seen?: string) => click(built, id, "label", { label: to }, seen);
const dismiss = (built: Built, id: string, because = "It's right", seen?: string) =>
  click(built, id, "dismiss", { because }, seen);
const reopen = (built: Built, id: string, seen?: string, digest?: string) =>
  click(built, id, "reopen", digest === undefined ? {} : { digest }, seen);
const DONE = [200, { saved: true }];

/** The log's rows but for the one that says it was made. */
const logged = async ({ fakes, toolFolder }: Built) =>
  (await logRows(fakes, toolFolder)).filter((r) => r.Kind !== "log made");

/** Nothing was written anywhere, and no log was made. */
async function expectUntouched({ fakes, toolFolder }: Built): Promise<void> {
  for (const id of [FINANCE, TOOL]) expect([fakes.sheet(id).writes, fakes.sheet(id).batches]).toEqual([[], []]);
  expect(await fakes.drive.findSpreadsheet(toolFolder, "Log 2026")).toBeNull();
}

describe("labelling an item", () => {
  it("adds a live item's line with the label, logged first as one action by the admin, with no run rows", async () => {
    const built = await build();
    const id = idOf(MISSING, BOOKS);

    expect(await label(built, id, ASK)).toEqual(DONE);

    expect(lines(built)).toEqual([
      expect.objectContaining({
        Key: lineTexts(stored(MISSING, BOOKS)).Key,
        Kind: "1",
        Month: "2026-10",
        What: "Example Books, 03.10.2026, €24.90, October 2026",
        Where: OCTOBER,
        Label: ASK,
        Resolved: "",
        Holds: "",
      }),
    ]);
    const rows = await logged(built);
    expect(new Set(rows.map((r) => [r.Kind, r.Where, r.Tab, r.Via, r.Person, r.Why].join("|")))).toEqual(
      new Set([`row added|Tool spreadsheet|${ITEMS_TAB}|app|${ADMIN}|The admin labelled an item`]),
    );
    expect(new Set(rows.map((r) => r.Change)).size).toBe(1);
    const { runs } = await readLog(built.fakes, built.toolFolder);
    expect(runs.map((r) => r.kind)).toEqual(["single action"]);
    const log = await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2026");
    expect(built.fakes.spreadsheets.journal.map((e) => e.id).slice(-2)).toEqual([log, TOOL]);
    expect(await read(built, id)).toMatchObject({ item: { label: ASK, kindName: "Missing Receipt" } });
  });

  it("fills a stored item's Label, changes it and takes it off, on the one line", async () => {
    const built = await build([stored(UNSURE, file("scan-1"))]);
    const id = idOf(UNSURE, file("scan-1"));

    expect(await label(built, id, ` ${ASK} `)).toEqual(DONE);
    expect(lines(built).map((l) => l.Label)).toEqual([ASK]);
    expect(await label(built, id, WAITING)).toEqual(DONE);
    expect(lines(built).map((l) => l.Label)).toEqual([WAITING]);
    expect(await label(built, id, "")).toEqual(DONE);
    expect(lines(built).map((l) => l.Label)).toEqual([""]);

    const rows = (await logged(built)).filter((r) => r.Column === "Label");
    expect(rows.map((r) => [r["Old value"], r["New value"], r.Why])).toEqual([
      ["", ASK, "The admin labelled an item"],
      [ASK, WAITING, "The admin labelled an item"],
      [WAITING, "", "The admin took an item's label off"],
    ]);
  });

  it("takes a label off that Settings no longer have", async () => {
    const built = await build([stored(UNSURE, file("scan-1"), { label: "An old one" })]);
    expect(await label(built, idOf(UNSURE, file("scan-1")), "")).toEqual(DONE);
    expect(lines(built)[0]!.Label).toBe("");
  });

  it("changes the label that shows, on whichever item of the bank line it is", async () => {
    const built = await build([stored(RECHECK, BOOKS), stored(MISSING, BOOKS, { label: ASK })]);
    const id = idOf(RECHECK, BOOKS);
    expect((await read(built, id)).item).toMatchObject({ label: ASK });

    expect(await label(built, id, "")).toEqual(DONE);

    expect(lines(built).map((l) => l.Label)).toEqual(["", ""]);
    expect((await read(built, id)).item).toMatchObject({ label: "" });
  });

  it("changes the label of both when two items of the bank line have one, so that the line has one", async () => {
    const lines2 = [stored(RECHECK, BOOKS, { label: ASK }), stored(MISSING, BOOKS, { label: WAITING })];
    const built = await build(lines2);
    const id = idOf(RECHECK, BOOKS);
    expect(await label(built, id, "")).toEqual(DONE);
    expect(lines(built).map((l) => l.Label)).toEqual(["", ""]);
    expect((await read(built, id)).item.label).toBe("");
  });

  it("gives a live item a new line when its old one, labelled too, was closed and its cause is back", async () => {
    const built = await build([stored(MISSING, BOOKS, { ...CLOSED, label: WAITING })]);
    const id = idOf(MISSING, BOOKS);
    expect(await label(built, id, ASK)).toEqual(DONE);
    expect(lines(built).map((l) => [l.Label, l.Resolved === ""])).toEqual([
      [WAITING, false],
      [ASK, true],
    ]);
    expect((await read(built, id)).item).toMatchObject({ label: ASK });
  });

  it("writes nothing when there is no label to take off, or it has that one already", async () => {
    const built = await build([stored(UNSURE, file("scan-1"), { label: ASK })]);
    expect(await label(built, idOf(MISSING, BOOKS), "")).toEqual(DONE);
    expect(await label(built, idOf(UNSURE, file("scan-1")), ASK)).toEqual(DONE);
    await expectUntouched(built);
  });

  it("refuses a label that isn't in Settings", async () => {
    const built = await build([stored(UNSURE, file("scan-1"))]);
    for (const id of [idOf(UNSURE, file("scan-1")), idOf(MISSING, BOOKS)]) {
      expect(await label(built, id, "Something else")).toEqual([422, { error: NOT_A_LABEL }]);
    }
    await expectUntouched(built);
  });

  it("takes a label added to Settings since the app last read them", async () => {
    const built = await build([stored(UNSURE, file("scan-1"))]);
    const id = idOf(UNSURE, file("scan-1"));
    expect((await read(built, id)).labels).toEqual([ASK, WAITING]);
    const settings = built.fakes.sheet(TOOL).tab("Settings").grid;
    settings.find((r) => r[0]!.text === "Item labels")![1] = cell(`${ASK}, Next Week`);
    expect(await label(built, id, "Next Week")).toEqual(DONE);
  });
});

describe("dismissing an item", () => {
  it("fills its closing cells with the reason, the admin, the time and the action's own Change", async () => {
    const built = await build([stored(RECHECK, BOOKS)]);
    const id = idOf(RECHECK, BOOKS);

    expect(await dismiss(built, id, "  The vendor\n is right ")).toEqual(DONE);

    const [line] = lines(built);
    expect(line).toMatchObject({ "Resolved by": ADMIN, How: "", "Dismissed because": "The vendor is right" });
    expect(Date.parse(line!.Resolved)).toBe(built.fakes.now().getTime());
    const rows = await logged(built);
    expect(new Set(rows.map((r) => r.Change))).toEqual(new Set([line!.Change]));
    expect(rows[0]!.Why).toBe("The admin dismissed an item");
    const { item, offers } = await read(built, id);
    expect(item).toMatchObject({ state: "dismissed", because: "The vendor is right" });
    expect(offers).toEqual({ label: false, dismiss: false, reopen: true });
  });

  it.each([
    ["a kind that can't be", idOf(UNSURE, file("scan-1")), "It's right", CANT_DISMISS],
    ["a live item", idOf(MISSING, BOOKS), "It's right", CANT_DISMISS],
    ["no reason", idOf(RECHECK, BOOKS), " \n ", NEEDS_A_REASON],
    ["a reason that shows as nothing", idOf(RECHECK, BOOKS), "\u200b\u2060 \ufeff\u3164\u2800", NEEDS_A_REASON],
    ["a reason as long as a letter", idOf(RECHECK, BOOKS), "x".repeat(501), REASON_TOO_LONG],
  ])("refuses %s, with nothing written", async (_what, id, because, error) => {
    const built = await build([stored(UNSURE, file("scan-1")), stored(RECHECK, BOOKS)]);
    expect(await dismiss(built, id, because)).toEqual([422, { error }]);
    await expectUntouched(built);
  });

  it.each<ItemColumn>(["Resolved by", "How", "Change", "Dismissed because"])(
    "leaves what somebody typed under %s, which no screen shows, and says where to look",
    async (column) => {
      const built = await build([stored(RECHECK, BOOKS)]);
      put(built, 1, column, "Settled by phone");
      const id = idOf(RECHECK, BOOKS);
      expect(JSON.stringify(await read(built, id))).not.toContain("Settled by phone");
      expect(await dismiss(built, id)).toEqual([422, { error: TYPED_IN_ITS_LINE }]);
      await expectUntouched(built);
      // Its label isn't in the way of that.
      expect(await label(built, id, ASK)).toEqual(DONE);
      expect(lines(built)[0]![column]).toBe("Settled by phone");
    },
  );

  it("keeps a bank identifier in the reason out of the tab, the log and the answers", async () => {
    const built = await build([stored(SHARING, access("p1"))]);
    const id = idOf(SHARING, access("p1"));
    expect(await dismiss(built, id, `Paid from ${IBAN}`)).toEqual(DONE);
    const said = JSON.stringify([lines(built), await logged(built), await read(built, id), built.served]);
    expect(said).toContain("Paid from");
    expect(said).not.toContain(IBAN);
  });
});

describe("reopening an item", () => {
  it("clears a dismissed item's closing cells, and the log keeps the reason", async () => {
    const built = await build([stored(RECHECK, BOOKS)]);
    const id = idOf(RECHECK, BOOKS);
    await dismiss(built, id, "The vendor is right");

    expect(await reopen(built, id)).toEqual(DONE);

    const { Resolved, How, Change } = lines(built)[0]!;
    expect([Resolved, lines(built)[0]!["Resolved by"], How, Change, lines(built)[0]!["Dismissed because"]]).toEqual(
      Array(5).fill(""),
    );
    const reopened = (await logged(built)).filter((r) => r.Why === "The admin reopened an item");
    expect(reopened.find((r) => r.Column === "Dismissed because")).toMatchObject({
      "Old value": "The vendor is right",
      "New value": "",
    });
    expect((await read(built, id)).item).toMatchObject({ state: "needs-you" });
    // It can be dismissed again.
    expect(await dismiss(built, id)).toEqual(DONE);
  });

  /** A run sets the first line's Category and closes the scan's item with it, as one change. */
  async function closedByARun() {
    const built = await build([stored(UNSURE, file("scan-1"), { label: ASK })]);
    const tool = { id: TOOL, isProduction: false, label: "the tool spreadsheet" };
    const ports = withLog(built.fakes, {
      run: "20261101-090000-abcdef",
      person: ADMIN,
      via: "app",
      version: "0.0.0",
      why: "File receipts",
      holdsLock: true,
      toolSpreadsheet: tool,
    });
    await ports.start();
    const store = await ItemStore.open(ports, tool);
    const [line] = await store.read();
    await ports.under("filing", "Filed: exact amount, one open row", async (changeId) => {
      const sheets = await ports.openSheets({ id: FINANCE, isProduction: false, label: "the test copy" });
      const { sheetId } = (await sheets.listTabs()).find((t) => t.title === OCTOBER)!;
      await sheets.writeCells(sheetId, [{ row: 1, col: 5, value: { kind: "text", text: "by the run" } }]);
      const closing = { at: "2026-11-01T09:00:00+01:00", by: { run: "20261101-090000-abcdef" }, change: changeId() };
      await store.act([line as StoredLine], { do: "close", how: "Filed in a run", ...closing });
    });
    await ports.finish("Filed 1");
    const receipt = () => built.fakes.sheet(FINANCE).cellAt(OCTOBER, 1, 5).text;
    return { built, id: idOf(UNSURE, file("scan-1")), receipt };
  }

  it("undoes the change that closed an item, whole, and keeps its label", async () => {
    const { built, id, receipt } = await closedByARun();
    expect(await read(built, id)).toMatchObject({ item: { state: "closed" }, offers: { reopen: true } });

    // First what it puts back, since that is more than the item. Nothing is done without its digest.
    const before = structuredClone(grid(built));
    const [status, shown] = await reopen(built, id);
    expect([status, shown.error, shown.undo?.undo]).toEqual([
      409,
      REOPEN_UNDOES,
      [{ what: expect.stringContaining("Example Books"), effect: "Clears Receipt, reopens what it closed" }],
    ]);
    expect((await reopen(built, id, undefined, "of another undo"))[1]).toMatchObject({ error: UNDO_CHANGED, undo: {} });
    expect([receipt(), grid(built)]).toEqual(["by the run", before]);

    expect(await reopen(built, id, undefined, shown.undo!.digest)).toEqual(DONE);

    expect(receipt()).toBe("");
    expect(await read(built, id)).toMatchObject({
      item: { state: "needs-you", label: ASK },
      offers: { reopen: false },
    });
    expect(lines(built)[0]).toMatchObject({ Resolved: "", "Resolved by": "", How: "", Change: "" });
    const { runs } = await readLog(built.fakes, built.toolFolder);
    expect(runs.map((r) => [r.kind, r.isUndo])).toEqual([
      ["run", false],
      ["single action", true],
    ]);
  });

  it("says once that the item isn't as it was, when Google took the undo of its cells and shows none of it", async () => {
    const { built, id, receipt } = await closedByARun();
    const [, shown] = await reopen(built, id);
    built.fakes.sheet(TOOL).writeCells = async () => {};

    const [status, body] = await reopen(built, id, undefined, shown.undo!.digest);

    expect([status, body]).toEqual([
      200,
      { saved: true, missed: [expect.stringMatching(/^The needs-attention item isn't as it was: .*Example Books/)] },
    ]);
    expect([receipt(), (await read(built, id)).item.state]).toEqual(["", "closed"]);
  });

  it("says what changed since when the change that closed it can't be undone, and writes nothing", async () => {
    const { built, id, receipt } = await closedByARun();
    built.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![5] = cell("by hand");
    const before = structuredClone(grid(built));
    expect(await reopen(built, id)).toEqual([
      409,
      { error: "This item can't be reopened. Changed by hand in the sheet since the run." },
    ]);
    expect([receipt(), grid(built)]).toEqual(["by hand", before]);
  });

  it("never takes the receipt off an equal bank line, and keeps the item closed when it can't tell the two", async () => {
    const { built, id } = await closedByARun();
    const month = built.fakes.sheet(FINANCE).tab(OCTOBER).grid;
    // The same payment again, above the filed one and marked by hand alike.
    month.splice(1, 0, structuredClone(month[1]!));
    const before = structuredClone([month, grid(built)]);

    expect(await reopen(built, id)).toEqual([
      409,
      {
        error:
          "This item can't be reopened. Can't tell which row this was, since another has or had the same date, vendor and amount: Ask support to correct it.",
      },
    ]);
    expect([month, grid(built)]).toEqual(before);

    // Below it, and without the receipt, the other one stands in the way of nothing.
    month.push(...month.splice(1, 1));
    month.at(-1)![5] = cell("");
    const [, shown] = await reopen(built, id);
    expect(await reopen(built, id, undefined, shown.undo!.digest)).toEqual(DONE);
    expect(month[1]![5]!.text).toBe("");
  });

  it("sends the admin to support when the log doesn't hold the change that closed it", async () => {
    for (const change of ["", "20260101-000000-aaaaaa-1"]) {
      const built = await build([stored(UNSURE, file("scan-1"), { ...CLOSED, change })]);
      expect(await reopen(built, idOf(UNSURE, file("scan-1")))).toEqual([409, { error: NO_CLOSING_CHANGE }]);
      await expectUntouched(built);
    }
  });
});

describe("an item that isn't as the admin saw it", () => {
  const SCAN = idOf(UNSURE, file("scan-1"));

  it.each<[string, Partial<LineToWrite>, [ItemColumn, string], (b: Built, id: string, seen: string) => unknown]>([
    ["labelling", {}, ["Label", WAITING], (b, id, seen) => label(b, id, ASK, seen)],
    ["dismissing", {}, ["Label", WAITING], (b, id, seen) => dismiss(b, id, "It's right", seen)],
    ["reopening", DISMISSED, ["Dismissed because", "By somebody else"], reopen],
  ])("is a 409 with the item as it is now for %s, when the line changed since the screen", async (...test) => {
    const [, over, [column, text], clicked] = test;
    const built = await build([stored(RECHECK, BOOKS, over)]);
    const id = idOf(RECHECK, BOOKS);
    const { seen } = await read(built, id);
    put(built, 1, column, text);
    expect(await clicked(built, id, seen)).toEqual([409, { error: CELL_CHANGED, item: await read(built, id) }]);
    expect(JSON.stringify(await read(built, id))).toContain(text);
    await expectUntouched(built);
  });

  it("is a 409 when the bank line changed in the finance sheet since", async () => {
    const built = await build();
    const id = idOf(MISSING, BOOKS);
    const { seen } = await read(built, id);
    built.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![1] = cell("Another Vendor");
    expect((await label(built, id, ASK, seen))[0]).toBe(409);
    await expectUntouched(built);
  });

  it.each([
    ["labelling a dismissed item", (b: Built, id: string) => label(b, id, ASK), DISMISSED, "dismissed"],
    ["dismissing a dismissed item", (b: Built, id: string) => dismiss(b, id), DISMISSED, "dismissed"],
    ["dismissing a closed item", (b: Built, id: string) => dismiss(b, id), CLOSED, "closed"],
    ["reopening an open item", (b: Built, id: string) => reopen(b, id), {}, "needs-you"],
  ])("is a 409 with the item for %s", async (_what, click, over, state) => {
    const built = await build([stored(RECHECK, BOOKS, over)]);
    const [status, body] = await click(built, idOf(RECHECK, BOOKS));
    expect([status, body.error, body.item?.item.state]).toEqual([409, CELL_CHANGED, state]);
    await expectUntouched(built);
  });

  /**
   * Changes the sheet once the click has looked at it, at its last look at the lock. Set just before the click, since
   * the click's looks are counted from here.
   */
  const meanwhile = ({ fakes }: Built, change: () => void): void => atLook(fakes, 2, change);

  /** Changes the sheet once the click has read the items, while it reads the finance sheet to look at this one. */
  function duringTheLook({ fakes }: Built, change: () => void): void {
    const finance = fakes.sheet(FINANCE);
    const listTabs = finance.listTabs.bind(finance);
    let once = true;
    finance.listTabs = async () => {
      if (once) change();
      once = false;
      return listTabs();
    };
  }

  it("is a 409 with the item as it is now when the line changes while the click looks at it", async () => {
    const elsewhere = { "Dismissed because": "On the other Mac", Resolved: "2026-11-02T10:00:00+01:00", Change: "x" };
    const dismissedElsewhere = await build([stored(RECHECK, BOOKS)]);
    const id = idOf(RECHECK, BOOKS);
    const { seen } = await read(dismissedElsewhere, id);
    duringTheLook(dismissedElsewhere, () => {
      for (const [column, text] of Object.entries(elsewhere)) put(dismissedElsewhere, 1, column as ItemColumn, text);
    });
    // Not told to clear the cells: they are a real dismissal's.
    const [status, body] = await dismiss(dismissedElsewhere, id, "It's right", seen);
    expect([status, body.error, body.item?.item.state]).toEqual([409, CELL_CHANGED, "dismissed"]);

    const gone = await build([stored(UNSURE, file("scan-1"))]);
    const shown = (await read(gone, SCAN)).seen;
    duringTheLook(gone, () => void grid(gone).splice(1, 1));
    expect(await label(gone, SCAN, ASK, shown)).toEqual([409, { error: CELL_CHANGED, item: null }]);
    await expectUntouched(gone);
  });

  it("isn't changed by a bank line put in above its own, which no screen shows", async () => {
    const built = await build();
    const id = idOf(MISSING, BOOKS);
    const { seen } = await read(built, id);
    const { grid: october } = built.fakes.sheet(FINANCE).tab(OCTOBER);
    october.splice(1, 0, bank("02.10.2026", "Example Kiosk", "€8.40", "Groceries", "N/A"));
    expect(await label(built, id, ASK, seen)).toEqual(DONE);
  });

  it("says where to look when a person marked a live item's line dismissed, which reading it again won't cure", async () => {
    const built = await build([stored(MISSING, BOOKS, DISMISSED)]);
    expect(await label(built, idOf(MISSING, BOOKS), ASK)).toEqual([422, { error: TYPED_IN_ITS_LINE }]);
    await expectUntouched(built);
  });

  it("is a 409 when its label is typed over between the click's look and its write", async () => {
    const built = await build([stored(UNSURE, file("scan-1"))]);
    meanwhile(built, () => put(built, 1, "Label", WAITING));
    const [status, body] = await label(built, SCAN, ASK);
    expect([status, body.error, body.item?.item]).toEqual([
      409,
      CELL_CHANGED,
      expect.objectContaining({ label: WAITING }),
    ]);
    expect(lines(built).map((l) => l.Label)).toEqual([WAITING]);
    await expectUntouched(built);
  });

  it("is a 409 when a closing cell is filled by hand just then, and says nothing of what was typed", async () => {
    const built = await build([stored(RECHECK, BOOKS)]);
    meanwhile(built, () => put(built, 1, "Resolved by", "typed by hand"));
    const [status, body] = await dismiss(built, idOf(RECHECK, BOOKS));
    expect([status, body.error]).toEqual([409, CELL_CHANGED]);
    expect(body).not.toHaveProperty("changed");
    await expectUntouched(built);
  });

  it("changes its own line and no other when the tab is sorted just then, or refuses to change a filled cell", async () => {
    const sorted = async (from: string) => {
      const over = { label: from };
      const built = await build([stored(UNSURE, file("scan-1"), over), stored(UNSURE, file("scan-2"), over)]);
      meanwhile(built, () => void grid(built).splice(1, 2, grid(built)[2]!, grid(built)[1]!));
      const [status] = await label(built, SCAN, ASK);
      return [status, ...lines(built).map((l) => [l.Key.includes("scan-1"), l.Label])];
    };
    expect(await sorted("")).toEqual([200, [false, ""], [true, ASK]]);
    expect(await sorted(WAITING)).toEqual([409, [false, WAITING], [true, WAITING]]);
  });

  it("is a 409 with no item when its line was deleted just then", async () => {
    const built = await build([stored(UNSURE, file("scan-1"))]);
    meanwhile(built, () => void grid(built).splice(1, 1));
    expect(await label(built, SCAN, ASK)).toEqual([409, { error: CELL_CHANGED, item: null }]);
  });

  it("is a 409 that never calls the item gone when it can't be read again, and tells support", async () => {
    const built = await build([stored(UNSURE, file("scan-1"))]);
    meanwhile(built, () => {
      put(built, 1, "Label", WAITING);
      built.fakes.sheet(FINANCE).listTabs = async () => {
        throw new Error(`Sheets is down for ${IBAN}`);
      };
    });
    expect(await label(built, SCAN, ASK)).toEqual([409, { error: CELL_CHANGED }]);
    expect(built.served).toEqual([expect.stringMatching(/^POST \/api\/items\/:id\/label: Error at /)]);
    expect(built.served.join()).not.toContain(IBAN);
  });

  it("is a 409 when another Mac labelled the same live item just then, whose label stays", async () => {
    const built = await build();
    meanwhile(built, () => {
      const texts = rowOf(lineTexts(stored(MISSING, BOOKS, { label: WAITING })), ITEM_COLUMNS);
      grid(built).push(texts.map((t) => cell(t)));
    });
    const [status, body] = await label(built, idOf(MISSING, BOOKS), ASK);
    expect([status, body.item?.item]).toEqual([409, expect.objectContaining({ label: WAITING })]);
    expect(lines(built)).toHaveLength(1);
  });

  it.each([
    ["nobody added", idOf(UNSURE, file("scan-9"))],
    ["whose bank line has its receipt", idOf(MISSING, row("12.10.2026", 840))],
    ["with no ID an item could have", "not-an-item"],
  ])("is a 404 for one %s, for all three", async (_what, id) => {
    const built = await build();
    for (const answer of [await label(built, id, ASK), await dismiss(built, id), await reopen(built, id)]) {
      expect(answer).toEqual([404, { error: ITEM_GONE }]);
    }
    await expectUntouched(built);
  });
});

describe("the Runs page", () => {
  it("lists each click in words, newest first, by what the item is", async () => {
    const built = await build([stored(RECHECK, BOOKS)]);
    const missing = idOf(MISSING, row("12.10.2026", 840));
    const { grid: october } = built.fakes.sheet(FINANCE).tab(OCTOBER);
    october.find((r) => r[1]?.text === "Example Kiosk")![5] = cell("");
    await label(built, missing, ASK);
    await label(built, missing, "");
    await dismiss(built, idOf(RECHECK, BOOKS), "The vendor is right");
    await reopen(built, idOf(RECHECK, BOOKS));

    const { entries } = (await (await get(built.app, "/api/log")).json()) as { entries: LogEntryView[] };

    expect(entries.map((e) => e.what)).toEqual([
      "Reopened the Recheck Proposal item for 03.10.2026, €24.90, October",
      "Dismissed the Recheck Proposal item for 03.10.2026, €24.90, October",
      "Took the label off the Missing Receipt item for 12.10.2026, €8.40, October",
      "Labelled the Missing Receipt item for 12.10.2026, €8.40, October: Ask Someone",
    ]);
  });
});

describe("two Macs at the same moment", () => {
  it("leave a live item with one of their labels, and both in the log", async () => {
    const on = demoFakes();
    const here = await build([], on);
    const there = buildApp({ on, thisMac: { host: "Other-Mac#ccccdddd", pid: 7, processAlive: () => true } });
    const id = idOf(MISSING, BOOKS);
    // The first change of the year makes the log, so that both find it.
    await label(here, id, WAITING);
    await label(here, id, "");
    grid(here).splice(1);
    const log = on.fakes.sheet((await on.fakes.drive.findSpreadsheet(on.toolFolder, "Log 2026"))!);
    const append = log.batchUpdate.bind(log);
    let other: Promise<unknown> | null = null;
    log.batchUpdate = async (requests) => {
      await append(requests);
      // This Mac has seen no line, logged its own and not written it yet: the other's whole click falls here.
      if (other !== null) return;
      await on.fakes.clock.advance(3); // Milliseconds: the same second.
      await (other = label(there, id, WAITING));
    };

    expect(await label(here, id, ASK)).toEqual(DONE);
    expect(await other).toEqual(DONE);

    expect(lines(here).map((l) => l.Label)).toEqual([WAITING, ASK]);
    expect((await read(here, id)).item.label).toBe(WAITING);
    const labels = (await logged(here)).filter((r) => r.Column === "Label").map((r) => r["New value"]);
    expect(labels.slice(-2)).toEqual([ASK, WAITING]);
    // The two lines can be told apart, so the label can still be changed and taken off.
    expect(await label(here, id, ASK)).toEqual(DONE);
    expect(await label(there, id, "")).toEqual(DONE);
    expect((await read(here, id)).item.label).toBe("");
  });

  it("are told to call support when a line is there twice, which reading it again would never cure", async () => {
    const twice = stored(RECHECK, BOOKS);
    const built = await build([twice, twice]);
    const id = idOf(RECHECK, BOOKS);
    expect(await label(built, id, ASK)).toEqual([422, { error: LINE_TWICE }]);
    expect(await dismiss(built, id)).toEqual([422, { error: LINE_TWICE }]);
    await expectUntouched(built);
  });
});

describe("the guard", () => {
  const CLICKS = [
    ["label", (b: Built) => label(b, idOf(UNSURE, file("scan-1")), ASK)],
    ["dismiss", (b: Built) => dismiss(b, idOf(RECHECK, BOOKS))],
    ["reopen", (b: Built) => reopen(b, idOf(SHARING, access("p1")))],
  ] as const;
  const LINES = [stored(UNSURE, file("scan-1")), stored(RECHECK, BOOKS), stored(SHARING, access("p1"), DISMISSED)];

  it.each(CLICKS)("refuses %s while a run is going, naming it", async (_what, click) => {
    const built = await build(LINES);
    plantSupportRun(built.fakes);
    const [status, body] = await click(built);
    expect([status, body.error]).toEqual([409, expect.stringContaining("A run is going on another Mac")]);
    expect(body.runGoing).toBe(true);
    expect(body).not.toHaveProperty("item");
    await expectUntouched(built);
  });

  it.each(CLICKS)("refuses %s while Settings need fixing", async (_what, click) => {
    const built = await build(LINES);
    const settings = built.fakes.sheet(TOOL).tab("Settings").grid;
    settings.find((r) => r[0]!.text === "Signer")![1] = cell("");
    expect(await click(built)).toEqual([422, { error: expect.stringContaining("Signer: Fill in its Value.") }]);
    await expectUntouched(built);
  });

  it.each(CLICKS)("says to run the set-up step for %s when there is no tab", async (_what, click) => {
    const built = await build(null);
    const [status, body] = await click(built);
    expect([status, body.error]).toEqual([422, expect.stringContaining("no Needs attention tab")]);
    await expectUntouched(built);
  });

  it.each([
    ["label", null],
    ["label", []],
    ["label", { label: ASK }],
    ["label", { label: 5, seen: "" }],
    ["dismiss", { because: null, seen: "" }],
    ["dismiss", { because: "It's right" }],
    ["dismiss", "It's right"],
    ["reopen", {}],
  ])("answers 400 for %s with %j", async (what, body) => {
    const built = await build(LINES);
    expect(await act(built, idOf(UNSURE, file("scan-1")), what, body)).toEqual([400, { error: NOT_AN_ACTION }]);
    await expectUntouched(built);
  });
});

describe("a click that goes wrong", () => {
  it("says that nothing was changed when Google can't be reached, with no address or key in the server's log", async () => {
    const built = await build([stored(UNSURE, file("scan-1"))]);
    const id = idOf(UNSURE, file("scan-1"));
    const { seen } = await read(built, id);
    // The write's own look: the tab came with the first request before that.
    let looks = 0;
    built.fakes.sheet(TOOL).onRead = (title) => {
      if (title === ITEMS_TAB && ++looks === 2) throw new Error(`Sheets is down for ${IBAN}`);
    };
    const [status, body] = await label(built, id, ASK, seen!);
    expect([status, body.error]).toEqual([502, expect.stringContaining(NOTHING_SAVED)]);
    expect(await reportOn(built, body.problemId!)).toMatch(/^Where: Labelling an item$/m);
    expect(built.served.join()).not.toContain(IBAN);
    await expectUntouched(built);
  });

  it("says that part of it may be saved when the write fails after its log row, and can be sent again", async () => {
    const built = await build([stored(UNSURE, file("scan-1"))]);
    const tool = built.fakes.sheet(TOOL);
    const batchUpdate = tool.batchUpdate.bind(tool);
    tool.batchUpdate = async () => {
      throw new Error("Sheets is down");
    };
    const [status, body] = await label(built, idOf(UNSURE, file("scan-1")), ASK);
    expect([status, body.error]).toEqual([502, expect.stringContaining(PARTLY_SAVED)]);
    const report = await reportOn(built, body.problemId!);
    expect(report).toMatch(
      /^Where: Labelling an item\nOutcome: failed\nDone before it stopped: log rows \d+\nError: Error$/m,
    );
    tool.batchUpdate = batchUpdate;
    expect(await label(built, idOf(UNSURE, file("scan-1")), ASK)).toEqual(DONE);
    expect(lines(built)[0]!.Label).toBe(ASK);
  });
});

describe("the look before the write", () => {
  it("finds the log before its last look at the lock, and then only the log's row is between reading a cell and writing it", async () => {
    const built = await build([stored(UNSURE, file("scan-1"))]);
    const id = idOf(UNSURE, file("scan-1"));
    await label(built, id, WAITING); // Makes the log.
    const { fakes, toolFolder } = built;
    const logId = (await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!;
    const calls: string[] = [];
    const watch = (name: string, port: object, methods: readonly string[]): void => {
      const own = port as Record<string, (...args: unknown[]) => unknown>;
      for (const method of methods) {
        const call = own[method]!.bind(port);
        own[method] = (...args) => {
          calls.push(`${name} ${method}${method === "readCells" ? ` ${String(args[0])}` : ""}`);
          return call(...args);
        };
      }
    };
    const SHEET = ["listTabs", "readCells", "batchUpdate", "writeCells"];
    watch("tool", fakes.sheet(TOOL), SHEET);
    watch("log", fakes.sheet(logId), SHEET);
    watch("drive", fakes.drive, ["parentOf", "findSpreadsheet"]);

    expect(await label(built, id, ASK)).toEqual(DONE);

    // From the last look at the lock: a run that starts after it waits two seconds, and each call takes a part of one.
    expect(calls.slice(calls.lastIndexOf(`tool readCells ${RUN_LOCK_TAB}`))).toEqual([
      `tool readCells ${RUN_LOCK_TAB}`,
      `tool readCells ${ITEMS_TAB}`,
      "tool listTabs",
      `tool readCells ${ITEMS_TAB}`,
      "log batchUpdate",
      "tool batchUpdate",
    ]);
  });

  it.each([
    ["a label", ASK],
    ["taking it off", ""],
  ])("asks Google 17 times for %s, and no more than 9 of them have to follow one another", async (_what, to) => {
    const built = await build();
    const id = idOf(MISSING, BOOKS);
    await label(built, id, WAITING); // Makes the log and the item's line.
    const { seen } = await read(built, id);
    const logId = (await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2026"))!;
    const asked = countRequests(built.fakes, { [FINANCE]: "finance", [TOOL]: "tool", [logId]: "log" });

    expect(await label(built, id, to, seen)).toEqual(DONE);

    // Each takes about 0.4 seconds, so a click takes as long as those that follow one another.
    expect([asked.names.length, asked.inARow()]).toEqual([17, 9]);
    // Before it writes, a click reads Settings and the list of finance sheets again, looks at the lock, and reads
    // the items, all in one request, and looks at the lock once more.
    const last = asked.names.lastIndexOf(`tool readCells ${RUN_LOCK_TAB}`);
    const reads = asked.names.slice(0, last + 1).filter((name) => name.startsWith("tool read"));
    expect(reads).toEqual(["tool readTabs", `tool readCells ${RUN_LOCK_TAB}`]);
    // Those of the check, the account and the log are all answered before that last look, and only the write is after it.
    expect(asked.names.slice(last)).toEqual([
      `tool readCells ${RUN_LOCK_TAB}`,
      `tool readCells ${ITEMS_TAB}`,
      "tool listTabs",
      `tool readCells ${ITEMS_TAB}`,
      "log batchUpdate",
      "tool batchUpdate",
    ]);
  });

  it("makes no log for a click that changes nothing", async () => {
    const built = await build([stored(UNSURE, file("scan-1"), { label: ASK })]);
    expect(await label(built, idOf(UNSURE, file("scan-1")), ASK)).toEqual(DONE);
    await expectUntouched(built);
  });
});

describe("reading", () => {
  it("a GET of any of the three addresses, or of the item, writes nothing", async () => {
    const built = await build([stored(RECHECK, BOOKS)]);
    const id = idOf(RECHECK, BOOKS);
    for (const path of ["", "/label", "/dismiss", "/reopen"]) await get(built.app, `/api/items/${id}${path}`);
    await get(built.app, "/api/months");
    await expectUntouched(built);
  });

  it("a day passing writes nothing, after the app has read everything", async () => {
    vi.useFakeTimers();
    try {
      const built = await build([stored(RECHECK, BOOKS)]);
      for (const path of ["/api/months", `/api/items/${idOf(RECHECK, BOOKS)}`, "/api/lock"]) await get(built.app, path);
      await vi.advanceTimersByTimeAsync(86_400_000);
      await built.fakes.clock.advance(86_400_000);
      await expectUntouched(built);
    } finally {
      vi.useRealTimers();
    }
  });

  // Each of these only sends a heartbeat, stops the app or gives up waiting. A timer elsewhere needs a look: the app
  // writes on no timer of its own.
  it("no other file of the server has a timer", () => {
    const timed = sourceFiles("src/app").filter((f) =>
      /\b(setInterval|setTimeout|setImmediate)\(|clock\.every\(/.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    expect(timed.filter((f) => f.startsWith("src/app/server/")).sort()).toEqual([
      "src/app/server/runs.ts",
      "src/app/server/start.ts",
      "src/app/server/within.ts",
    ]);
  });
});
