// One month of a finished year open for changes, through the app's HTTP API on the fakes: opening and closing it, what then
// can be changed in it, and that everything else of the year stays as it is, whatever runs beside it. Made-up data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type {
  FinishedYear,
  LineDetail,
  LineSaved,
  MonthsView,
  OpenedChanges,
  ReceiptFiled,
  ScanDetail,
  UndoDone,
  UndoPreview,
} from "../src/app/api";
import { cashStays } from "../src/app/server/finished-years";
import { LINE_CHANGED } from "../src/app/server/lines";
import { monthWasClosed } from "../src/app/server/month-words";
import { CANT_OPEN, LIST_CHANGED, OPEN_SAYS } from "../src/app/server/open-month";
import { NOTHING_SAVED, PARTLY_SAVED } from "../src/app/server/single-action";
import { inboxIsShut } from "../src/app/server/undo";
import { googleDown } from "../src/sandbox/fakes/google-down";
import { cell } from "../src/sandbox/fakes/sheets";
import { receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { FINANCE_SHEETS_TAB } from "../src/shared/finance-sheets/list";
import { CATEGORIES_TAB, SETTINGS_TAB } from "../src/shared/settings";
import {
  ADMIN,
  atLook,
  type Built,
  buildApp,
  events,
  FINANCE,
  get,
  plantSupportRun,
  post,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { json, launch, WAYS, worked, worldOf } from "./helpers/finance-sheet-ways";
import {
  add2025,
  addOpenColumns,
  allOf,
  APRIL,
  CAFE,
  finish2025,
  FINISHED_ON,
  LAST,
  MARCH,
  openElsewhere,
  openIn,
} from "./helpers/finished-year";
import { BOOKS, HEADERS, itemLines, linePath, OCTOBER } from "./helpers/line-app";
import { itemOn as itemOnScan, receiptsApp } from "./helpers/receipts-app";
import { fileEdges, REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const CATEGORY = HEADERS.indexOf("Category");
const TODAY = "02.11.2026";
const MARCH_MONTH = { year: 2025, month: 3 };
const CLOSED = monthWasClosed("March 2025");

const months = (built: Pick<Built, "app">) => json<MonthsView>(get(built.app, "/api/months"));
const errorOf = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];
const open = (built: Pick<Built, "app">, key = "2025-03") => post(built.app, `/api/months/${key}/open`);
/** Opens it, and reads the months again as the page then does. */
async function opened(built: Pick<Built, "app">, key = "2025-03"): Promise<void> {
  await json(open(built, key));
  await months(built);
}
const close = (built: Pick<Built, "app">, key = "2025-03") => post(built.app, `/api/months/${key}/close`);
const logged = async (built: Built) => (await readLog(built.fakes, built.toolFolder)).rows;

/** The app beside a finished 2025, whose months can be opened, and its sheet. */
async function world(columns = true) {
  const on = await worked();
  const last = await add2025(on);
  if (columns) addOpenColumns(on);
  const built = buildApp({ on, opensMonths: true });
  await months(built);
  return { ...built, last };
}

/** Sets March's line with no Category. The page reads the line first, and it is as the page read it unless `seen` is given. */
async function setCafe(built: Pick<Built, "app">, category: string, seen?: string): Promise<Response> {
  const from = seen ?? (await json<LineDetail>(get(built.app, linePath(CAFE)))).seen;
  return post(built.app, `${linePath(CAFE)}/category`, { category, seen: from });
}
/** The same on a line of the open year. */
async function setBooks(built: Pick<Built, "app">, category: string): Promise<Response> {
  const { seen } = await json<LineDetail>(get(built.app, linePath(BOOKS)));
  return post(built.app, `${linePath(BOOKS)}/category`, { category, seen });
}
const cafes = (last: Awaited<ReturnType<typeof world>>["last"]) => last.cellAt(MARCH, 1, CATEGORY).text;

describe("opening a month", () => {
  it("fills the year's three cells, logs that as one change by name, and every page is told", async () => {
    const built = await world();
    const { last } = built;
    const was = allOf(last);
    const before = (await logged(built)).length;

    expect(await json(open(built))).toEqual({ saved: true });

    expect(openIn(built)).toEqual([MARCH, TODAY, ADMIN]);
    const rows = (await logged(built)).slice(before);
    expect(rows.map((r) => [r.where, r.tab, r.column, r.oldValue, r.newValue, r.why])).toEqual(
      [
        ["Open month", MARCH],
        ["Opened on", TODAY],
        ["Opened by", ADMIN],
      ].map(([column, now]) => [
        "Tool spreadsheet",
        FINANCE_SHEETS_TAB,
        column,
        "",
        now,
        "The admin opened March 2025 for changes",
      ]),
    );
    expect(new Set(rows.map((r) => r.change)).size).toBe(1);
    expect((await months(built)).finishedYears).toEqual([
      {
        year: 2025,
        finishedOn: FINISHED_ON,
        canOpen: true,
        opened: { key: "2025-03", name: "March 2025", on: TODAY, by: "Demo admin" },
      } satisfies FinishedYear,
    ]);
    // Another Mac's app, which has read nothing yet.
    expect((await months(launch(built, "a checkout", { opensMonths: true }))).finishedYears[0]!.opened?.name).toBe(
      "March 2025",
    );
    expect(allOf(last)).toEqual(was);
  });

  it("writes once for a double click, on Open and on Close", async () => {
    const built = await world();
    const { batches } = built.fakes.sheet(TOOL);
    const before = batches.length;
    expect((await Promise.all([open(built), open(built)])).map((r) => r.status)).toEqual([200, 200]);
    expect(batches).toHaveLength(before + 1);
    expect((await Promise.all([close(built), close(built)])).map((r) => r.status)).toEqual([200, 200]);
    expect(batches).toHaveLength(before + 2);
    expect(openIn(built)).toEqual(["", "", ""]);
  });

  it("is refused while another month of the year is open, until that is closed", async () => {
    const built = await world();
    await opened(built);
    expect(await errorOf(await open(built, "2025-04"))).toEqual([409, OPEN_SAYS.otherOpen(MARCH_MONTH)]);
    // Closing one that isn't open closes no other.
    await json(close(built, "2025-04"));
    expect(openIn(built)[0]).toBe(MARCH);
    await json(close(built));
    await opened(built, "2025-04");
    expect(openIn(built)[0]).toBe(APRIL);
  });

  it.each<[string, string, (w: World) => unknown, number, string | RegExp]>([
    ["a month of an open year", "2026-10", () => {}, 422, OPEN_SAYS.notFinished(2026)],
    ["a year that isn't in the list", "2024-10", () => {}, 422, OPEN_SAYS.notFinished(2024)],
    ["a month with no tab", "2025-07", () => {}, 422, OPEN_SAYS.noTab({ year: 2025, month: 7 })],
    [
      "a month with two tabs",
      "2025-03",
      ({ last }) => last.addTab("(03) March 2025"),
      422,
      OPEN_SAYS.twoTabs(MARCH_MONTH),
    ],
    ["no month at all", "march", () => {}, 400, "That isn't a month the app can open or close."],
    ["any month while a run is going", "2025-03", ({ fakes }) => plantSupportRun(fakes), 409, /^A run is going/],
    [
      "any month while Settings need fixing",
      "2025-03",
      ({ fakes }) => {
        fakes
          .sheet(TOOL)
          .tab(SETTINGS_TAB)
          .grid.find((r) => r[0]?.text === "Signer")![1] = cell("");
      },
      422,
      /need fixing|are fixed/,
    ],
  ])("is refused for %s", async (_what, key, plant, status, says) => {
    const built = await world();
    await plant(built);
    const rows = (await logged(built)).length;
    const [is, error] = await errorOf(await open(built, key));
    expect(is).toBe(status);
    expect(error).toMatch(says);
    expect(openIn(built)).toEqual(["", "", ""]);
    expect(await logged(built)).toHaveLength(rows);
  });

  it("can't be done, and changes nothing else, while the tab doesn't have the three columns", async () => {
    const built = await world(false);
    expect((await months(built)).finishedYears).toEqual([
      { year: 2025, finishedOn: FINISHED_ON, canOpen: false, opened: null },
    ]);
    expect(await errorOf(await open(built))).toEqual([422, CANT_OPEN]);
    expect((await get(built.app, "/api/years/2025")).status).toBe(200);
  });

  // A slip in one of the three headers looks the same to the reader as no columns at all.
  it.each<[string, string, string[], string]>([
    ["misspelled", "Opened on", ["Opend on"], 'has no header "Opened on"'],
    ["there twice", "Open month", ["Open month", "open  Month"], 'has "Open month" more than once in its header row'],
  ])("says which header is %s, on the page and in the refusal", async (_what, name, instead, says) => {
    const built = await world();
    const { grid } = built.fakes.sheet(TOOL).tab(FINANCE_SHEETS_TAB);
    const [first, ...more] = instead;
    grid[0]![grid[0]!.findIndex((c) => c.text === name)] = cell(first!);
    grid[0]!.push(...more.map((h) => cell(h)));
    const why = `No month can be opened for changes: The Finance sheets tab ${says}. Call support.`;
    const { finishedYears } = await months(built);
    expect(finishedYears).toEqual([
      { year: 2025, finishedOn: FINISHED_ON, canOpen: false, opened: null, cantOpen: why },
    ]);
    expect(await errorOf(await open(built))).toEqual([422, why]);
    expect((await get(built.app, "/api/years/2025")).status).toBe(200);
  });

  it.each<[string, (w: World) => void]>([
    ["another Mac opens another month", (w) => openElsewhere(w, APRIL)],
    ["the year is open again", (w) => finish2025(w, "")],
    [
      "a row comes in above it",
      (w) => {
        const { grid } = w.fakes.sheet(TOOL).tab(FINANCE_SHEETS_TAB);
        grid.splice(1, 0, [cell("2024"), cell("demo-2024"), cell("20.02.2025")]);
      },
    ],
  ])("writes and logs nothing when %s between the look and the write", async (_what, meanwhile) => {
    const built = await world();
    const rows = (await logged(built)).length;
    const { grid } = built.fakes.sheet(TOOL).tab(FINANCE_SHEETS_TAB);
    let after: unknown;
    atLook(built.fakes, 2, () => {
      meanwhile(built);
      after = structuredClone(grid);
    });
    expect(await errorOf(await open(built))).toEqual([409, LIST_CHANGED]);
    expect(grid).toEqual(after);
    expect(await logged(built)).toHaveLength(rows);
  });

  it("says that part may be saved when Google stops at its one write, and the same click then opens it", async () => {
    const built = await world();
    const tool = built.fakes.sheet(TOOL);
    tool.throwOnBatch = new Error("socket hang up");
    const [status, error] = await errorOf(await open(built));
    expect([status, error]).toEqual([502, expect.stringContaining(PARTLY_SAVED)]);
    expect(openIn(built)).toEqual(["", "", ""]);
    tool.throwOnBatch = null;
    await opened(built);
    expect(openIn(built)[0]).toBe(MARCH);
  });

  it("stands for no month while the cell holds something else, which the next opening writes over", async () => {
    const built = await world();
    openElsewhere(built, "March");
    const view = await months(built);
    expect([view.months.length, view.finishedYears[0]!.opened]).toEqual([1, null]);
    await opened(built);
    expect(openIn(built)).toEqual([MARCH, TODAY, ADMIN]);
  });

  it("isn't undone: closing it is the way back, and the preview says so", async () => {
    const built = await world();
    await opened(built);
    const { change } = (await logged(built)).at(-1)!;
    const path = `/api/undo/changes/${change}`;
    const { digest, undo, kept } = await json<UndoPreview>(get(built.app, path));
    expect([undo, kept]).toEqual([
      [],
      [
        {
          what: "Opened March 2025 for changes",
          because: "It opened or closed a month for changes: Use the button on that month's page instead",
        },
      ],
    ]);
    expect((await post(built.app, path, { digest })).status).toBe(422);
    expect(openIn(built)[0]).toBe(MARCH);
  });
});

describe("a line of the open month", () => {
  it("takes a Category, which writes that one cell of the year and nothing about an item", async () => {
    const built = await world();
    const { last } = built;
    await opened(built);
    const [tabs] = allOf(last);
    const items = itemLines(built).length;
    const { change } = await json<LineSaved>(setCafe(built, "Books"));

    expect(cafes(last)).toBe("Books");
    expect(last.writes).toEqual([]);
    expect(last.batches).toHaveLength(1);
    last.tab(MARCH).grid[1]![CATEGORY] = cell("");
    expect(allOf(last)[0]).toEqual(tabs);
    expect(itemLines(built)).toHaveLength(items);
    const rows = (await logged(built)).filter((r) => r.change === change);
    expect(rows.map((r) => [r.where, r.tab, r.column, r.newValue])).toEqual([
      ["Finance sheet", MARCH, "Category", "Books"],
    ]);
  });

  it("is offered no rule, as an offer reads the unfinished years alone, and isn't said to have changed", async () => {
    const built = await world();
    await opened(built);
    await json(setCafe(built, "Books"));
    const offer = post(built.app, `${linePath(CAFE)}/offer`, { set: ["category"] });
    expect(await json(offer)).toEqual({ offer: null, why: { category: null, tag: null }, says: [] });
  });

  it("is saved once for a double click", async () => {
    const built = await world();
    await opened(built);
    const { seen } = await json<LineDetail>(get(built.app, linePath(CAFE)));
    const both = await Promise.all([setCafe(built, "Books", seen), setCafe(built, "Books", seen)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(built.last.batches).toHaveLength(1);
  });

  it("is the only one: a line of another month of the year is refused", async () => {
    const built = await world();
    await opened(built, "2025-04");
    const was = allOf(built.last);
    const res = await post(built.app, `${linePath(CAFE)}/category`, {
      category: "Books",
      seen: "aaaaaaa-aaaaaaa-aaaaaaa",
    });
    expect(await errorOf(res)).toEqual([409, CLOSED]);
    expect(allOf(built.last)).toEqual(was);
  });

  it("is refused once the month is closed", async () => {
    const built = await world();
    await opened(built);
    const { seen } = await json<LineDetail>(get(built.app, linePath(CAFE)));
    await json(close(built));
    const was = allOf(built.last);
    expect(await errorOf(await setCafe(built, "Books", seen))).toEqual([409, CLOSED]);
    expect(allOf(built.last)).toEqual(was);
  });

  // The list is read twice in a click: with Settings at its start, and by itself just before the write.
  it.each<[string, (w: World) => void]>([
    ["is closed on another Mac", (w) => openElsewhere(w, "")],
    ["is closed and another opened there", (w) => openElsewhere(w, APRIL)],
    ["is of a year that isn't finished any more", (w) => finish2025(w, "")],
  ])("writes and logs nothing when its month %s between the look and the write", async (_what, meanwhile) => {
    const built = await world();
    await opened(built);
    const { seen } = await json<LineDetail>(get(built.app, linePath(CAFE)));
    const was = allOf(built.last);
    const rows = (await logged(built)).length;
    let reads = 0;
    built.fakes.sheet(TOOL).onRead = (title) => {
      if (title === FINANCE_SHEETS_TAB && ++reads === 2) meanwhile(built);
    };

    expect(await errorOf(await setCafe(built, "Books", seen))).toEqual([409, CLOSED]);

    expect(reads).toBe(2);
    expect(allOf(built.last)).toEqual(was);
    expect(await logged(built)).toHaveLength(rows);
  });

  it("saves nothing when that last look fails", async () => {
    const built = await world();
    await opened(built);
    const { seen } = await json<LineDetail>(get(built.app, linePath(CAFE)));
    const was = allOf(built.last);
    const rows = (await logged(built)).length;
    let reads = 0;
    built.fakes.sheet(TOOL).onRead = (title) => {
      if (title === FINANCE_SHEETS_TAB && ++reads === 2) throw new Error("socket hang up");
    };
    const [status, error] = await errorOf(await setCafe(built, "Books", seen));
    expect([status, error]).toEqual([502, expect.stringContaining(NOTHING_SAVED)]);
    expect(allOf(built.last)).toEqual(was);
    expect(await logged(built)).toHaveLength(rows);
  });

  it("that changed since is told as any line that did, not as one of a closed month", async () => {
    const built = await world();
    await opened(built);
    const { seen } = await json<LineDetail>(get(built.app, linePath(CAFE)));
    built.last.tab(MARCH).grid[1]![HEADERS.indexOf("Date")] = cell("04.03.2025");
    const was = allOf(built.last);
    expect(await errorOf(await setCafe(built, "Books", seen))).toEqual([409, LINE_CHANGED]);
    expect(allOf(built.last)).toEqual(was);
  });

  it("isn't in the way of an open year when its sheet can't be read, and says so itself", async () => {
    const built = await world();
    const { last } = built;
    const { change } = await json<LineSaved>(setBooks(built, "Travel"));
    await opened(built);
    const { seen } = await json<LineDetail>(get(built.app, linePath(CAFE)));
    const { readCells, listTabs } = last;
    const fails = () => Promise.reject(googleDown(LAST));
    Object.assign(last, { listTabs: fails, readCells: fails });
    const was = allOf(last);

    const path = `/api/undo/changes/${change!}`;
    const { digest } = await json<UndoPreview>(get(built.app, path));
    await json(post(built.app, path, { digest }));
    await json(setBooks(built, "Books"));
    expect((await setCafe(built, "Books", seen)).status).toBe(502);
    // Its tabs can't be listed, but the month can be read: what is written goes by a tab's number, which nobody has.
    Object.assign(last, { readCells });
    expect((await setCafe(built, "Books", seen)).status).toBe(502);
    expect(allOf(last)).toEqual(was);

    Object.assign(last, { listTabs });
    await json(setCafe(built, "Books", seen));
    expect(cafes(last)).toBe("Books");
  });

  it("costs a click on an open year's line no more looks at the list", async () => {
    const built = await world();
    await opened(built);
    const { seen } = await json<LineDetail>(get(built.app, linePath(BOOKS)));
    let reads = 0;
    built.fakes.sheet(TOOL).onRead = (title) => void (reads += title === FINANCE_SHEETS_TAB ? 1 : 0);
    await json(post(built.app, `${linePath(BOOKS)}/category`, { category: "Books", seen }));
    expect(reads).toBe(1);
  });

  it("becomes no cash withdrawal, and stops being none: that cash was carried over", async () => {
    const built = await world();
    const cash = built.ctx.settings.latest().cashWithdrawalCategory;
    const { grid } = built.fakes.sheet(TOOL).tab(CATEGORIES_TAB);
    grid.push([cell(cash)]);
    await opened(built);
    expect(await errorOf(await setCafe(built, cash))).toEqual([422, cashStays(2025)]);
    built.last.tab(MARCH).grid[1]![CATEGORY] = cell(cash);
    const was = allOf(built.last);
    expect(await errorOf(await setCafe(built, "Books"))).toEqual([422, cashStays(2025)]);
    expect(allOf(built.last)).toEqual(was);
  });
});

describe("undo of a change in the open month", () => {
  const pathOf = (change: string) => `/api/undo/changes/${change}`;
  async function changed() {
    const built = await world();
    await opened(built);
    const { change } = await json<LineSaved>(setCafe(built, "Books"));
    return { ...built, path: pathOf(change!) };
  }

  it("puts the cell back", async () => {
    const built = await changed();
    const { digest } = await json<UndoPreview>(get(built.app, built.path));
    const done = await json<UndoDone>(post(built.app, built.path, { digest }));
    expect(done.undone).toHaveLength(1);
    expect(cafes(built.last)).toBe("");
  });

  it("is kept after the closing, with the month to open, and works once it is open again", async () => {
    const built = await changed();
    await json(close(built));
    await months(built);
    const preview = await json<UndoPreview>(get(built.app, built.path));
    expect(preview.kept.map((k) => k.because)).toEqual([
      "March 2025 is finished: Open it for changes, then undo this change on the Runs page",
    ]);
    expect((await post(built.app, built.path, { digest: preview.digest })).status).toBe(422);
    expect(cafes(built.last)).toBe("Books");

    await opened(built);
    await months(built);
    const { digest } = await json<UndoPreview>(get(built.app, built.path));
    await json(post(built.app, built.path, { digest }));
    expect(cafes(built.last)).toBe("");
  });

  it("writes nothing when the month is closed on another Mac between the look and the write", async () => {
    const built = await changed();
    const { digest } = await json<UndoPreview>(get(built.app, built.path));
    const rows = (await logged(built)).length;
    let reads = 0;
    built.fakes.sheet(TOOL).onRead = (title) => {
      if (title === FINANCE_SHEETS_TAB && ++reads === 2) openElsewhere(built, "");
    };
    expect(await errorOf(await post(built.app, built.path, { digest }))).toEqual([409, CLOSED]);
    expect(cafes(built.last)).toBe("Books");
    expect(await logged(built)).toHaveLength(rows);
  });

  it("moves no receipt back into the inbox of a finished year, where no page would show it", async () => {
    const w = await receiptsApp();
    await add2025(w, "");
    const inbox = receiptsInboxPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), 2025);
    const scan = w.put(inbox, "Scan 1.pdf");
    await w.items([itemOnScan(3, scan)]);
    await months(w);
    const { aside } = await w.ok<ScanDetail>(`/api/scans/${scan}`);
    const { change } = await json<ReceiptFiled>(
      post(w.app, `/api/scans/${scan}/set-aside`, { reason: "not-a-receipt", mark: aside!.mark }),
    );
    const folderOf = async () => w.fakes.drive.parentOf(scan);
    const setAside = await folderOf();
    expect(setAside).not.toBe(w.fakes.drive.addPath(inbox));

    finish2025(w);
    await months(w);
    const { digest, nothing } = await json<UndoPreview>(get(w.app, pathOf(change!)));
    expect(nothing).toBe(inboxIsShut(2025));
    expect((await post(w.app, pathOf(change!), { digest })).status).toBe(422);
    expect(await folderOf()).toBe(setAside);
  });

  it("doesn't give a line back to the cash withdrawals", async () => {
    const on = await worked();
    const last = await add2025(on, "");
    addOpenColumns(on);
    const built = { ...buildApp({ on, opensMonths: true }), last };
    const cash = built.ctx.settings.latest().cashWithdrawalCategory;
    last.tab(MARCH).grid[1]![CATEGORY] = cell(cash);
    await months(built);
    const { change } = await json<LineSaved>(setCafe(built, "Books"));
    finish2025(built);
    await months(built);
    await opened(built);
    await months(built);
    const { digest, nothing } = await json<UndoPreview>(get(built.app, pathOf(change!)));
    expect(nothing).toBe(cashStays(2025));
    expect((await post(built.app, pathOf(change!), { digest })).status).toBe(422);
    expect(cafes(last)).toBe("Books");
  });
});

describe("what was changed since the month was opened", () => {
  const changes = async (built: Pick<Built, "app">) => {
    await months(built);
    return (await json<OpenedChanges>(get(built.app, "/api/months/2025-03/changes"))).changes;
  };

  it("is each change in it that stands, since the newest opening, and none of another month", async () => {
    const built = await world();
    await opened(built);
    expect(await changes(built)).toEqual([]);
    const first = await json<LineSaved>(setCafe(built, "Books"));
    await json(post(built.app, `${linePath(BOOKS)}/category`, { category: "Books", seen: await seenOf(built) }));
    const says = "Changed Category for Example Cafe, 03.03.2025, €22.20, March";
    expect(await changes(built)).toEqual([says]);

    await json(setCafe(built, "Travel"));
    expect(await changes(built)).toEqual([says, says]);
    await json(close(built));
    expect(await changes(built)).toEqual([]);
    await opened(built);
    expect(await changes(built)).toEqual([]);
    expect(first.change).toBeTruthy();
  });

  it("leaves out one that was undone", async () => {
    const built = await world();
    await opened(built);
    const { change } = await json<LineSaved>(setCafe(built, "Books"));
    const path = `/api/undo/changes/${change!}`;
    const { digest } = await json<UndoPreview>(get(built.app, path));
    await json(post(built.app, path, { digest }));
    expect(await changes(built)).toEqual([]);
  });

  it("has the undo of a change from before it was opened", async () => {
    const built = await world();
    await opened(built);
    const { change } = await json<LineSaved>(setCafe(built, "Books"));
    await json(close(built));
    await months(built);
    await opened(built);
    expect(await changes(built)).toEqual([]);
    const path = `/api/undo/changes/${change!}`;
    const { digest } = await json<UndoPreview>(get(built.app, path));
    await json(post(built.app, path, { digest }));
    expect(cafes(built.last)).toBe("");
    expect(await changes(built)).toEqual(["Changed Category for Example Cafe, 03.03.2025, €22.20, March"]);
  });

  const seenOf = async (built: Pick<Built, "app">) => (await json<LineDetail>(get(built.app, linePath(BOOKS)))).seen;
});

describe("while a month of a finished year is open", () => {
  it.each(Object.keys(WAYS))("nothing in that year's sheet changes by %s", async (way) => {
    const built = await worldOf(way);
    const last = await add2025(built);
    addOpenColumns(built);
    openElsewhere(built, MARCH);
    const was = allOf(last);
    const send = await WAYS[way]!(built);
    const beside = launch(built, "the installed app", { opensMonths: true });
    const res = await send(beside.app);
    const { runId } = res.headers.get("content-type")?.includes("json")
      ? ((await res.json()) as { runId?: string })
      : {};
    if (runId !== undefined) await events(beside.app, runId);

    expect(beside.opened).toContain(FINANCE);
    expect(allOf(last)).toEqual(was);
    // The clicks on a line and on a change look for theirs in the open month too, and a receipt can go on a line of it.
    // Nothing else opens the year at all.
    const looks = ["/api/lines", "/api/scans", "/undo/changes"].some((part) => way.includes(part));
    if (!looks) expect(beside.opened).not.toContain(LAST);
  });

  it("a run marks its open year alone, and Undo Last Run keeps to that", async () => {
    const built = await world();
    await opened(built);
    const october = built.fakes.sheet(FINANCE).tab(OCTOBER).grid;
    october[3]![HEADERS.indexOf("Receipt")] = cell("");
    const was = allOf(built.last);
    const { runId } = (await (await post(built.app, "/api/runs", { kind: "mark-no-receipt" })).json()) as {
      runId: string;
    };
    expect((await events(built.app, runId)).at(-1)).toMatchObject({ outcome: "finished", counts: { marked: 1 } });
    expect(allOf(built.last)).toEqual(was);
  });
});

describe("until the app is told that it may open months", () => {
  it("reads every month as closed, whatever the tab says, and opens none", async () => {
    const on = await worked();
    const last = await add2025(on);
    addOpenColumns(on);
    openElsewhere(on, MARCH);
    const built = buildApp({ on });
    expect((await months(built)).finishedYears[0]).toMatchObject({ canOpen: false, opened: null });
    const was = allOf(last);
    const res = await post(built.app, `${linePath(CAFE)}/category`, {
      category: "Books",
      seen: "aaaaaaa-aaaaaaa-aaaaaaa",
    });
    expect(res.status).toBe(409);
    expect(await errorOf(await open(built, "2025-04"))).toEqual([422, CANT_OPEN]);
    expect([openIn(built)[0], allOf(last)]).toEqual([MARCH, was]);
  });

  // The way in to a write in a finished year: a one-way door. Whoever opens it changes this test.
  it("isn't told by any entry point, route, run step, tool or script; only the sandbox may", () => {
    const naming = [...sourceFiles("src"), ...sourceFiles("scripts")].filter((f) =>
      /opensMonths: true/.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    expect(naming.filter((f) => !f.startsWith("src/sandbox/"))).toEqual([]);
  });

  it("opening one is reached by its route alone", () => {
    const door = "src/app/server/open-month.ts";
    const importers = (dir: string) =>
      fileEdges(dir)
        .edges.filter((e) => e.to === door)
        .map((e) => e.from);
    expect([importers("src"), importers("scripts")]).toEqual([["src/app/server/routes/open-month.ts"], []]);
  });

  it("only setting a line, filing a receipt and undoing one change ask for the opened month", () => {
    const naming = sourceFiles("src").filter((f) => /inOpenMonth: true/.test(readFileSync(join(REPO_ROOT, f), "utf8")));
    expect(naming.sort()).toEqual([
      "src/app/server/file-receipt.ts",
      "src/app/server/routes/undo.ts",
      "src/app/server/set-line.ts",
    ]);
  });
});

type World = Awaited<ReturnType<typeof world>>;
