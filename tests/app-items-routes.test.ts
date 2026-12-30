// Seam 1: the needs-attention list through the app's HTTP API, in-process on the fake ports: with the months, on a
// month's bank lines, one item, and a month's closed items. The words themselves are tests/app-items.test.ts's. Made-up vendors, amounts and file IDs;
// every IBAN is DE00.

import { describe, expect, it } from "vitest";
import type { ClosedItemsView, ItemDetail, MonthsView } from "../src/app/api";
import { createApp, type AppOptions, SHEET_UNREADABLE } from "../src/app/server/app";
import { memoryAssets } from "../src/app/server/assets";
import { ITEM_PARTLY_READ } from "../src/app/server/item-answers";
import { ITEM_GONE, ITEMS_UNREADABLE, NOT_A_MONTH } from "../src/app/server/routes/items";
import { STORED_MISSING } from "../src/app/server/stored-items";
import { monthPage, type MonthPageView, pageAtFirst } from "../src/app/web/month-view";
import { monthRow } from "../src/app/web/months-view";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { cell, type FakeSheets, headerRow } from "../src/sandbox/fakes/sheets";
import { parseConfig } from "../src/shared/config";
import { NO_FINANCE_SHEETS } from "../src/shared/finance-sheets/open";
import { formatDate, parseDate } from "../src/shared/dates";
import { type ItemKey, itemIdOf, keyTextOf, type RowSubject, type Subject } from "../src/shared/items/key";
import { KINDS } from "../src/shared/items/kinds";
import { ITEM_COLUMNS, ITEMS_TAB, type LineToWrite, lineTexts, newLine, rowOf } from "../src/shared/items/line";
import { ITEM_LABELS_SETTING } from "../src/shared/items/labels";
import { type Program, programFromConfig } from "../src/shared/program";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import type { CellInfo } from "../src/shared/sheet-cells";
import { logLine } from "./helpers/log-places";
import { fillSettings, listSheets, placeTestCopies } from "./helpers/settings";

const PORT = 4321;
const TOKEN = "made-at-launch-for-this-test";
const HOST = `127.0.0.1:${PORT}`;
const FINANCE = "demo-test-copy";
const TOOL = "demo-tool-test";
const OCTOBER = "(10) October 2026";
const NOVEMBER = "(11) November 2026";
const IBAN = "DE00123456789012345678";
const CHIP = cell("Receipt", { chipUris: ["https://drive.google.com/file/d/demo-file-1/view"] });
const NONE = cell("");

const PROGRAM: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: FINANCE,
    testToolSpreadsheetId: TOOL,
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

/** A bank line: Date, Vendor, Amount, Category, Details, Receipt. */
const bank = (date: string, vendor: string, amount: string, category = "Books", receipt = NONE): CellInfo[] => [
  cell(date),
  cell(vendor),
  cell(amount),
  cell(category),
  NONE,
  receipt,
];

const file = (fileId: string): Subject => ({ type: "file", fileId });
const row = (tab: string, date: string, cents: number, place = 1): Subject => ({
  type: "row",
  tab,
  date: parseDate(date),
  cents,
  place,
});
const cashOf = (year: number, month: number): Subject => ({ type: "month", year, month });
const access = (permissionId: string): Subject => ({ type: "permission", fileId: "folder-1", permissionId });

const [MISSING, NO_ROW, UNSURE, NO_CATEGORY, RECHECK, CASH, SHARING] = [1, 2, 3, 7, 9, 10, 12] as const;
/** What the list says of every item of a kind (kinds.ts). */
const says = (kind: number): string => KINDS.get(kind)!.says!;
const keyOf = (kind: number, subject: Subject): ItemKey => ({
  kind,
  subject,
  fingerprint: KINDS.get(kind)!.fingerprint ? "abcdefg" : null,
});
const idOf = (kind: number, subject: Subject): string =>
  itemIdOf(lineTexts(newLine({ ...EMPTY, key: keyOf(kind, subject) }, "")).Key);
const EMPTY = { month: { year: 2026, month: 10 }, what: "", where: "", waitFrom: null, holds: null };

/** A stored line, open unless it says otherwise. */
const stored = (kind: number, subject: Subject, over: Partial<LineToWrite> = {}): LineToWrite => ({
  ...newLine({ ...EMPTY, key: keyOf(kind, subject) }, "2026-10-22T08:00:00+02:00"),
  ...over,
});
const closedOn = (resolved: string, over: Partial<LineToWrite> = {}): Partial<LineToWrite> => ({
  resolved,
  resolvedBy: { person: "Demo Admin" },
  how: "Filed in a run",
  ...over,
});
const tabCells = (lines: readonly LineToWrite[]): CellInfo[][] =>
  [[...ITEM_COLUMNS], ...lines.map((l) => rowOf(lineTexts(l), ITEM_COLUMNS))].map((r) => r.map((t) => cell(t)));

interface Setup extends Partial<AppOptions> {
  settings?: Record<string, string>;
  /** The Needs attention tab's lines; no tab when absent. */
  lines?: readonly LineToWrite[];
  /** The Item labels setting's Value; the two it starts with when absent. */
  labels?: string;
}

/** The app on 10.11.2026, with a tool spreadsheet whose Settings are filled in. */
async function build({ settings, lines, labels, ...opts }: Setup = {}) {
  const fakes = fakePorts(PROGRAM, { now: new Date("2026-11-10T09:00:00.000Z") });
  const tool = fakes.sheet(TOOL);
  await tool.addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  const labelled: Record<string, string> = labels === undefined ? {} : { [ITEM_LABELS_SETTING]: labels };
  await fillSettings(fakes, TOOL, PROGRAM, { ...settings, ...labelled });
  if (lines !== undefined) await tool.addTab(ITEMS_TAB, tabCells(lines));
  const logged: string[] = [];
  const app = createApp({
    token: TOKEN,
    workFolder: "/demo/downloads",
    port: PORT,
    person: { name: "the admin" },
    program: PROGRAM,
    ports: () => fakes,
    production: false,
    screens: memoryAssets({ "index.html": "<div id=root></div>" }),
    log: (l) => void logged.push(l),
    thisMac: { host: "Admin-Mac#aaaabbbb", pid: 4242, processAlive: () => false },
    ...opts,
  });
  return { app, fakes, tool, finance: fakes.sheet(FINANCE), logged };
}

type App = ReturnType<typeof createApp>;
const get = (app: App, path: string): Promise<Response> =>
  Promise.resolve(app.request(path, { headers: { host: HOST, cookie: `books-token=${TOKEN}` } }));
async function ok<T>(app: App, path: string): Promise<T> {
  const res = await get(app, path);
  if (res.status !== 200) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}
const months = (app: App) => ok<MonthsView>(app, "/api/months");
const names = (items: readonly { kindName: string; what: string }[]) => items.map((i) => `${i.kindName}: ${i.what}`);

/** October: a line with no receipt, a finished one, and one with no Category. November: one waiting. */
async function twoMonths(finance: FakeSheets): Promise<void> {
  await finance.addMonth(OCTOBER, [
    bank("03.10.2026", "Example Books", "€24.90"),
    bank("12.10.2026", "Example Kiosk", "€8.40", "Groceries", CHIP),
    bank("19.10.2026", "Sample Hardware", "€61.35", "", CHIP),
  ]);
  await finance.addMonth(NOVEMBER, [bank("09.11.2026", "Example Cafe", "€4.00")]);
}

describe("GET /api/months", () => {
  it("gives the list and its counts with the months, and says why nothing stored is in it with no tab", async () => {
    const { app, finance } = await build();
    await twoMonths(finance);

    const { items } = await months(app);

    expect(names(items.open)).toEqual([
      "Missing Receipt: Example Books, 03.10.2026, €24.90, October 2026",
      "No Category: Sample Hardware, 19.10.2026, €61.35, October 2026",
      "Missing Receipt: Example Cafe, 09.11.2026, €4.00, November 2026",
    ]);
    expect(items).toMatchObject({
      needsYou: 2,
      waiting: 1,
      months: [
        { month: "2026-11", needsYou: 0, waiting: 1 },
        { month: "2026-10", needsYou: 2, waiting: 0 },
      ],
      noMonth: null,
      missing: "The tool spreadsheet has no Needs attention tab yet, so only what the finance sheet shows is here.",
    });
  });

  // 08.10.2026 typed without its dots is a number, which Sheets takes for a day in the year 24082.
  it("shows cash whose date is a number typed without dots, so the admin can find it and fix it", async () => {
    const { app, finance, logged } = await build();
    await twoMonths(finance);
    const paid = (date: CellInfo) =>
      [date, cell("Example Market"), cell("€20.00"), NONE, cell("CASH PAYMENT"), NONE, NONE] satisfies CellInfo[];
    const typed = cell("8102026", { numberValue: 8102026 });
    await finance.addTab("Cash", [paid(typed), paid(typed), paid(cell("05.10.2026"))]);

    const { items } = await months(app);

    const cash = items.open.filter((i) => i.kind === CASH);
    expect(cash.map((i) => [i.what, i.id === null, i.cash!.withoutReceipt.length])).toEqual([
      ["Cash, October 2026", false, 1],
      ["Cash, August 24082", true, 2],
    ]);
    // The other month's cash still opens by its own address.
    expect((await ok<ItemDetail>(app, `/api/items/${idOf(CASH, cashOf(2026, 10))}`)).item.what).toBe(
      "Cash, October 2026",
    );
    expect(logged).toEqual([]);
  });

  it("counts a stored item in the tiles and in the list alike, from the one status", async () => {
    const lines = [
      stored(RECHECK, row(OCTOBER, "12.10.2026", 840), { what: "Example Kiosk, 12.10.2026, €8.40" }),
      stored(UNSURE, file("scan-1"), { month: { year: 2026, month: 11 }, what: "Kiosk receipt, 08.11.2026, €2.10" }),
    ];
    const { app, finance } = await build({ lines });
    await twoMonths(finance);

    const view = await months(app);

    // The kiosk's line was Done. November's line only waits, but its loose receipt needs the admin and is in no tile.
    expect(view.months.map((m) => [m.name, m.state, m.done, m.waiting, m.needsYou])).toEqual([
      ["November 2026", "needs-you", 0, 1, 0],
      ["October 2026", "needs-you", 0, 0, 3],
    ]);
    expect(view.year).toMatchObject({ done: 0, waiting: 1, needsYou: 3 });
    expect(view.items).toMatchObject({
      needsYou: 4,
      waiting: 1,
      months: [
        { month: "2026-11", needsYou: 1, waiting: 1 },
        { month: "2026-10", needsYou: 3, waiting: 0 },
      ],
      noMonth: null,
      missing: null,
    });
    for (const m of view.months) {
      const onLines = view.items.open.filter((i) => i.month?.key === m.key && i.line !== null);
      expect(onLines.filter((i) => i.state === "needs-you")).toHaveLength(m.needsYou);
      expect(onLines.filter((i) => i.state === "waiting")).toHaveLength(m.waiting);
    }
  });

  it("says everywhere that a month is done whose only open item is an old receipt with no bank line", async () => {
    const lines = [stored(4, file("scan-1"), { month: { year: 2026, month: 3 }, what: "Scan from 14.03.2026" })];
    const { app, finance } = await build({ lines });
    await finance.addMonth(OCTOBER, [bank("12.10.2026", "Example Kiosk", "€8.40", "Groceries", CHIP)]);

    const view = await months(app);

    expect(view.items).toMatchObject({
      needsYou: 1,
      months: [{ month: "2026-10", needsYou: 0, waiting: 0, apart: [idOf(4, file("scan-1"))] }],
    });
    expect(monthRow(view, view.months[0]!)).toEqual({ state: { label: "Done", tint: "done" }, notes: [] });
    const page = monthPage(view, "2026-10", pageAtFirst) as MonthPageView;
    expect(page.finish).toMatchObject({
      big: "Done",
      rest: "1 older receipt has no bank line. It stays in Receipts, and doesn't hold October 2026 open.",
      done: true,
    });
    // It is still on the month's page.
    expect(page.loose.map((slip) => slip.name)).toEqual(["Scan from 14.03.2026"]);
  });

  it("says that an item in no month is on no month's page", async () => {
    const lines = [stored(SHARING, access("p1"), { month: null }), stored(UNSURE, file("scan-1"), { month: null })];
    const one = await build({ lines: lines.slice(0, 1) });
    const two = await build({ lines });
    await twoMonths(one.finance);
    await twoMonths(two.finance);

    const first = (await months(one.app)).items;
    const second = (await months(two.app)).items;

    expect([first.needsYou, first.noMonth]).toEqual([3, "1 item is in no month, so no month's page lists it."]);
    expect([second.needsYou, second.noMonth]).toEqual([4, "2 items are in no month, so no month's page lists them."]);
    // Together with the months' own counts they make the whole.
    expect(second.months.reduce((n, m) => n + m.needsYou, 0) + 2).toBe(second.needsYou);
  });

  it("puts the item of a month with no tab on the newest tab before it", async () => {
    const lines = [stored(UNSURE, file("scan-1"), { month: { year: 2026, month: 12 } })];
    const { app, finance } = await build({ lines });
    await twoMonths(finance);

    const { items } = await months(app);

    expect(items.open.find((i) => i.kind === UNSURE)!.month).toEqual({
      year: 2026,
      month: 11,
      key: "2026-11",
      name: "November 2026",
    });
  });

  it.each<[string, () => ReturnType<typeof build>, string, number]>([
    [
      "no tool spreadsheet is set up",
      () => build({ program: { ...PROGRAM, testToolSpreadsheetId: null } }),
      STORED_MISSING.noTool,
      0,
    ],
    [
      "Google can't read the tool spreadsheet any more",
      async () => {
        const built = await build({ lines: [stored(UNSURE, file("scan-1"))] });
        await get(built.app, "/api/lock"); // The list of finance sheets is known from this read.
        built.tool.overview = async () => {
          throw new Error("The service is currently unavailable.");
        };
        return built;
      },
      STORED_MISSING.unusable,
      0,
    ],
    ["there is no Needs attention tab", () => build(), STORED_MISSING.noTab, 0],
    [
      "the tab can't be read",
      async () => {
        const built = await build({ lines: [stored(UNSURE, file("scan-1"))] });
        built.tool.onRead = (title) => {
          if (title === ITEMS_TAB) throw new Error("Sheets is down");
        };
        return built;
      },
      STORED_MISSING.unreadable,
      1,
    ],
    [
      "the tab has lost a column",
      async () => {
        const built = await build({ lines: [stored(UNSURE, file("scan-1"))] });
        built.tool.tab(ITEMS_TAB).grid[0]![0] = cell("Clef");
        return built;
      },
      STORED_MISSING.unreadable,
      1,
    ],
  ])("still gives the months and the live items when %s, and one sentence", async (_what, make, missing, lines) => {
    const { app, finance, logged } = await make();
    await twoMonths(finance);

    const view = await months(app);

    expect(view.items.open.map((i) => i.kind)).toEqual([MISSING, NO_CATEGORY, MISSING]);
    expect(view.items.missing).toBe(missing);
    expect(missing.match(/\./g)).toHaveLength(1);
    expect(view.months.map((m) => m.needsYou)).toEqual([0, 2]);
    expect(logged).toHaveLength(lines);
    for (const l of logged) expect(l).toMatch(/^GET \/api\/months: the Needs attention tab: /);
  });

  it("shows no months while Google hasn't given the list yet, and says the sheet couldn't be read", async () => {
    const built = await build();
    await twoMonths(built.finance);
    const { overview } = built.tool;
    built.tool.overview = async () => {
      throw new Error("The service is currently unavailable.");
    };

    const res = await get(built.app, "/api/months");

    expect([res.status, await res.json()]).toEqual([
      502,
      { error: SHEET_UNREADABLE, problemId: expect.any(String) as string },
    ]);
    expect(built.finance.reads.size).toBe(0);
    built.tool.overview = overview;
    expect((await months(built.app)).months).toHaveLength(2);
  });

  it.each<[string, (built: Awaited<ReturnType<typeof build>>) => unknown]>([
    [
      "the tool spreadsheet is the wrong one",
      ({ fakes }) => (fakes.drive.files.find((f) => f.id === TOOL)!.name = "Demo tool – settings and state"),
    ],
    ["the list has no open year", ({ fakes }) => listSheets(fakes, TOOL, [2026, FINANCE, "01.03.2027"])],
  ])("shows no months, never one year as if it were all, while %s, with the run panel's problem", async (_w, wrong) => {
    const built = await build();
    await twoMonths(built.finance);
    await wrong(built);

    const res = await get(built.app, "/api/months");
    const lock = await ok<{ state: string; problemId: string }>(built.app, "/api/lock");

    expect(lock.state).toBe("unavailable");
    expect([res.status, await res.json()]).toEqual([502, { error: NO_FINANCE_SHEETS, problemId: lock.problemId }]);
    const item = await get(built.app, `/api/items/${idOf(MISSING, row(OCTOBER, "03.10.2026", 2490))}`);
    expect([item.status, await item.json()]).toEqual([502, { error: SHEET_UNREADABLE, problemId: lock.problemId }]);
    expect(built.finance.reads.size).toBe(0);
  });

  it("has the stored items while another setting needs fixing", async () => {
    const { app, finance } = await build({ settings: { Signer: "" }, lines: [stored(UNSURE, file("scan-1"))] });
    await twoMonths(finance);
    expect(await ok(app, "/api/lock")).toMatchObject({ state: "unavailable" });

    const { items } = await months(app);

    expect([items.open.filter((i) => i.kind === UNSURE).length, items.missing]).toEqual([1, null]);
  });

  it("gives the bank lines a loose receipt names by the keys the lines have, one in another month in words", async () => {
    const [hardware, cafe] = [row(OCTOBER, "19.10.2026", 6135), row(NOVEMBER, "09.11.2026", 400)] as RowSubject[];
    const named = (as: "choice" | "copy", ...lines: RowSubject[]) => ({
      holds: { as, lines: lines.map(({ tab, date, cents, place }) => ({ tab, date: formatDate(date), cents, place })) },
    });
    const lines = [
      stored(UNSURE, file("scan-1"), named("choice", hardware!, cafe!)),
      stored(UNSURE, file("scan-2"), named("copy", hardware!)),
      stored(UNSURE, file("scan-3")),
    ];
    const { app, finance } = await build({ lines });
    await twoMonths(finance);

    const view = await months(app);

    const [first, ...others] = view.items.open.filter((i) => i.kind === UNSURE);
    expect(first!.names).toEqual({
      as: "choice",
      lines: [
        { key: view.months[1]!.lines[2]!.key, what: "19.10.2026, €61.35, October 2026" },
        { key: view.months[0]!.lines[0]!.key, what: "09.11.2026, €4.00, November 2026" },
      ],
    });
    expect(others.map((i) => i.names && [i.names.as, i.names.lines.length])).toEqual([["copy", 1], null]);
    // A copy is of a receipt that is on its line, so it says neither that it has none nor that none is clear.
    expect([first, ...others].map((i) => i!.says)).toEqual([
      [says(UNSURE)],
      ["It may be a copy of a receipt that is filed already."],
      [says(UNSURE)],
    ]);
    // One item reads no month tab, and still names them the same.
    expect((await ok<ItemDetail>(app, `/api/items/${first!.id}`)).item).toEqual(first);
  });

  it("says when each month's first wait ends, its cash too, and never the wait of a loose receipt", async () => {
    const lines = [
      stored(NO_ROW, file("scan-1"), { month: { year: 2026, month: 11 }, waitFrom: parseDate("08.11.2026") }),
    ];
    const { app, finance } = await build({ lines });
    await finance.addMonth(OCTOBER, [bank("03.10.2026", "Example Books", "€24.90")]);
    await finance.addMonth(NOVEMBER, [
      bank("09.11.2026", "Example Cafe", "€4.00"),
      bank("07.11.2026", "Example Kiosk", "€8.40"),
      bank("05.11.2026", "Example ATM", "€50.00", "CASH WITHDRAW", cell("N/A")),
    ]);
    await finance.addTab("Cash", []);

    const read = async () => (await months(app)).months.map((m) => m.firstWait);

    expect(await read()).toEqual(["14.11.2026", null]);
    for (const at of [1, 2]) finance.tab(NOVEMBER).grid[at]![5] = CHIP;
    // Only the cash is left, which waits to the month's end and seven days more.
    expect(await read()).toEqual(["07.12.2026", null]);
  });

  it("gives what an item holds only once its kind registers it", async () => {
    const { app, tool } = await build({ lines: [stored(UNSURE, file("scan-1"))] });
    const at = ITEM_COLUMNS.indexOf("Holds");
    tool.tab(ITEMS_TAB).grid[1]![at] = cell('{"v":1,"rows":["secret-of-a-later-version"]}');

    const res = await get(app, "/api/months");
    const text = await res.text();

    expect((JSON.parse(text) as MonthsView).items.open[0]!.holds).toBeNull();
    expect(text).not.toContain("secret-of-a-later-version");
  });
});

describe("a month's bank lines in GET /api/months", () => {
  const linesOf = async (app: App, month: string) => (await months(app)).months.find((m) => m.key === month)!;

  it("gives the month's bank lines in the sheet's order, whose states add up to the month's own counts", async () => {
    // The bank line on 12.10. is finished but for a stored item.
    const lines = [stored(RECHECK, row(OCTOBER, "12.10.2026", 840))];
    const { app, finance } = await build({ lines });
    await finance.addMonth(OCTOBER, [
      bank("30.10.2026", "Example Cafe", "€4.00", "Groceries"),
      bank("12.10.2026", "Example Kiosk", "€8.40", "Groceries", CHIP),
      bank("08.11.2026", "Example Books", "€24.90"),
      bank("19.10.2026", "Sample Hardware", "€61.35", "Repairs", CHIP),
    ]);
    await finance.addMonth(NOVEMBER, [bank("09.11.2026", "Example Cafe", "€4.00")]);

    const view = await linesOf(app, "2026-10");

    expect(view.name).toBe("October 2026");
    expect(view.lines.map((l) => [l.date, l.vendor, l.amount, l.category, l.state])).toEqual([
      ["30.10.2026", "Example Cafe", "€4.00", "Groceries", "needs-you"],
      ["12.10.2026", "Example Kiosk", "€8.40", "Groceries", "needs-you"],
      ["08.11.2026", "Example Books", "€24.90", "Books", "waiting"],
      ["19.10.2026", "Sample Hardware", "€61.35", "Repairs", "done"],
    ]);
    const inState = (state: string) => view.lines.filter((l) => l.state === state).length;
    expect([view.lines.length, inState("done"), inState("waiting"), inState("needs-you")]).toEqual([4, 1, 1, 2]);
    expect([view.bankLines, view.done, view.waiting, view.needsYou]).toEqual([4, 1, 1, 2]);
  });

  it("tells apart what a Receipt cell holds, as the tools do", async () => {
    const DRIVE = "https://drive.google.com/file/d/demo-file-1/view";
    const SITE = "https://shop.example/receipts/d/77";
    const file1 = { kind: "file", fileId: "demo-file-1" };
    const [other, notNeeded, none] = [{ kind: "other" }, { kind: "not-needed" }, { kind: "none" }];
    const cases: [string, CellInfo, object][] = [
      ["a chip", CHIP, file1],
      ["a link to a Drive file", cell("Receipt", { links: [DRIVE] }), file1],
      ["a Drive link by ID", cell("Receipt", { links: ["https://drive.google.com/open?id=demo-file-1"] }), file1],
      [
        "two chips: the first",
        cell("a, b", { chipUris: [DRIVE, "https://drive.google.com/file/d/demo-file-2/view"] }),
        file1,
      ],
      ["a chip of something else, then a Drive file", cell("a, b", { chipUris: [SITE, DRIVE] }), file1],
      ["a chip before a link", cell("a", { chipUris: [DRIVE], links: ["https://docs.google.com/d/other"] }), file1],
      ["N/A that links to its Drive file", cell("N/A", { links: [DRIVE] }), file1],
      ["a Drive link behind no text", cell("", { links: [DRIVE] }), file1],
      ["a link to another site", cell("Receipt", { links: [SITE] }), other],
      ["a chip that isn't a file", cell("Shop", { chipUris: [SITE] }), other],
      [
        "a link to a Drive folder",
        cell("Folder", { links: ["https://drive.google.com/drive/folders/demo-folder"] }),
        other,
      ],
      ["an IBAN where a file's ID goes", cell("x", { links: [DRIVE.replace("demo-file-1", IBAN)] }), other],
      [
        "an IBAN there in small letters",
        cell("x", { links: [DRIVE.replace("demo-file-1", IBAN.toLowerCase())] }),
        other,
      ],
      ["an account number there", cell("x", { links: [DRIVE.replace("demo-file-1", "0012345678")] }), other],
      // Made up, in the shape of a real one, with a piece in it that the scrub takes for an IBAN.
      [
        "a file whose ID looks like it holds an IBAN",
        cell("x", { links: [DRIVE.replace("demo-file-1", "1aDE00ABCDEFGHIJKLMNOPbcdefghijkl")] }),
        { kind: "file", fileId: "1aDE00ABCDEFGHIJKLMNOPbcdefghijkl" },
      ],
      ["plain text", cell("Paper receipt"), other],
      ["an address as plain text", cell(DRIVE), other],
      ["a number", cell("12", { numberValue: 12 }), other],
      ["a word that starts like N/A", cell("Name missing"), other],
      ["N/A", cell("N/A"), notNeeded],
      ["N/A in small letters", cell(" n/a "), notNeeded],
      ["N/A with no slash", cell("NA"), notNeeded],
      ["N/A with its reason", cell("N/A, bank fee"), notNeeded],
      ["nothing", NONE, none],
      ["spaces", cell("  "), none],
    ];
    const { app, finance } = await build();
    await finance.addMonth(
      OCTOBER,
      cases.map(([what, receipt]) => bank("03.10.2026", what, "€1.00", "Books", receipt)),
    );

    const view = await linesOf(app, "2026-10");

    expect(view.lines.map((l) => [l.vendor, l.receipt])).toEqual(cases.map(([what, , receipt]) => [what, receipt]));
    // Only a cell with no text and no chip counts as a missing receipt, so only those lines need the admin.
    expect(view.lines.filter((l) => l.state !== "done").map((l) => l.vendor)).toEqual([
      "a Drive link behind no text",
      "nothing",
      "spaces",
    ]);
  });

  it("names each line by the key the list's items have, equal lines by their place", async () => {
    const { app, finance } = await build();
    await finance.addMonth(OCTOBER, [
      bank("03.10.2026", "Example Books", "€24.90"),
      bank("03.10.2026", "Example Kiosk", "€24.90", "Books", CHIP),
      bank("03.10.2026", "Example Cafe", "€24.90", ""),
      bank("soon", "Sample Hardware", "€61.35"),
      bank("12.10.2026", "Example Market", "about ten"),
    ]);

    const view = await linesOf(app, "2026-10");

    expect(view.lines.map((l) => l.key)).toEqual([
      "row:(10) October 2026|03.10.2026|2490|1",
      "row:(10) October 2026|03.10.2026|2490|2",
      "row:(10) October 2026|03.10.2026|2490|3",
      null,
      null,
    ]);
    const { open } = (await months(app)).items;
    expect(open).toHaveLength(4);
    for (const { line } of open) {
      const { tab, date, vendor, amount, key, category, position } = line!;
      expect(view.lines[position - 1]).toMatchObject({ tab, date, vendor, amount, key, category });
    }
  });

  // 08.10.2026 typed without its dots is a number, which Sheets takes for a day in the year 24082.
  it("shows a date or an amount that can't be read as it's written, and never fails on one", async () => {
    const typed = (n: number) => cell(String(n), { numberValue: n });
    const { app, finance, logged } = await build();
    await finance.addMonth(OCTOBER, [
      [typed(8102026), ...bank("", "No dots", "€1.00").slice(1)],
      [typed(9e15), ...bank("", "Not a day at all", "€1.00").slice(1)],
      [typed(-9), ...bank("", "Below zero", "€1.00").slice(1)],
      bank("31.02.2026", "No such day", "€1.00"),
      bank("", "No date", "€1.00"),
      bank("05.10.2026", "Words", "about ten"),
      bank("05.10.2026", "", ""),
      bank("05.10.2026", "Money in", "plus €5.00"),
    ]);

    const view = await linesOf(app, "2026-10");

    expect(view.lines.map((l) => [l.vendor, l.date, l.amount, l.state])).toEqual([
      ["No dots", "8102026", "€1.00", "waiting"],
      // Eight digits or more could be an account number, wherever they are.
      ["Not a day at all", "…", "€1.00", "needs-you"],
      ["Below zero", "-9", "€1.00", "needs-you"],
      ["No such day", "31.02.2026", "€1.00", "needs-you"],
      ["No date", "", "€1.00", "needs-you"],
      ["Words", "05.10.2026", "about ten", "needs-you"],
      ["", "05.10.2026", "", "needs-you"],
      ["Money in", "05.10.2026", "+€5.00", "needs-you"],
    ]);
    expect((await months(app)).months[0]).toMatchObject({ bankLines: 8, waiting: 1, needsYou: 7 });
    expect(logged).toEqual([]);
  });

  it("shows dates and money in the program's own formats", async () => {
    const { app, finance } = await build({
      settings: { "Date format": "YYYY-MM-DD", "Money format": "1.234,56 €" },
    });
    await finance.addMonth(OCTOBER, [bank("03.10.2026", "Example Books", "1.024,90 €")]);

    const { lines } = await linesOf(app, "2026-10");

    expect(lines[0]).toMatchObject({ date: "2026-10-03", amount: "1.024,90 €" });
  });

  it("gives no lines for a month tab that has none yet", async () => {
    const { app, finance } = await build();
    await finance.addMonth(OCTOBER, []);

    expect(await linesOf(app, "2026-10")).toMatchObject({ name: "October 2026", lines: [], firstWait: null });
  });

  it("finds the month's tab whichever year it is, and hidden or not, as the months screen does", async () => {
    const { app, fakes, finance } = await build();
    placeTestCopies(fakes.drive, PROGRAM, "demo-2025");
    await listSheets(fakes, TOOL, [2025, "demo-2025"], [2026, FINANCE]);
    await fakes.sheet("demo-2025").addMonth("(10) October 2025", [bank("03.10.2025", "Last year", "€1.00")]);
    await finance.addMonth(OCTOBER, [bank("03.10.2026", "This year", "€1.00")]);
    for (const sheet of [finance, fakes.sheet("demo-2025")]) for (const t of sheet.tabs) t.hidden = true;

    expect((await months(app)).months.map((m) => m.key)).toEqual(["2026-10", "2025-10"]);
    expect((await linesOf(app, "2025-10")).lines.map((l) => l.vendor)).toEqual(["Last year"]);
    expect((await linesOf(app, "2026-10")).lines.map((l) => l.vendor)).toEqual(["This year"]);
  });

  it("keeps apart the lines of two tabs that read as one month", async () => {
    const { app, finance } = await build({ lines: [stored(RECHECK, row("(01) January 2026", "05.01.2026", 100))] });
    await finance.addMonth("(1) January 2026", [bank("05.01.2026", "First", "€1.00", "Books", CHIP)]);
    await finance.addMonth("(01) January 2026", [
      bank("05.01.2026", "Second", "€1.00", "Books", CHIP),
      bank("06.01.2026", "Third", "€1.00", "Books", CHIP),
    ]);

    // The first is the one the page of the month finds.
    expect((await linesOf(app, "2026-01")).lines.map((l) => [l.vendor, l.state])).toEqual([["First", "done"]]);
    expect((await months(app)).months.map((m) => m.lines.length)).toEqual([1, 2]);
  });

  it.each<[string, (finance: FakeSheets) => void, string]>([
    [
      "Google can't list the tabs",
      (finance) => {
        finance.listTabs = async () => {
          throw new Error("Sheets is down");
        };
      },
      "read-failed",
    ],
    [
      "Google can't read the tab",
      (finance) => {
        finance.onRead = () => {
          throw new Error("Sheets is down");
        };
      },
      "read-failed",
    ],
    ["the tab lacks a column", (finance) => void (finance.tab(OCTOBER).grid[0]![5] = cell("Beleg")), "sheet-layout"],
  ])("answers 502 with the months screen's sentence when %s, and tells support", async (_what, breakIt, why) => {
    const { app, finance, logged } = await build();
    await twoMonths(finance);
    breakIt(finance);

    const res = await get(app, "/api/months");

    expect([res.status, await res.json()]).toEqual([502, { error: SHEET_UNREADABLE, problemId: expect.any(String) }]);
    expect(logged).toEqual([expect.stringContaining(`GET /api/months: ${why} (problem `)]);
    // Stuck and Call Support has it too.
    expect(await ok(app, "/api/support")).toMatchObject({ problemId: expect.any(String) });
  });

  it("still gives the lines when the stored items can't be read, says so, and tells support", async () => {
    const { app, finance, tool, logged } = await build({ lines: [stored(RECHECK, row(OCTOBER, "12.10.2026", 840))] });
    await twoMonths(finance);
    tool.onRead = (title) => {
      if (title === ITEMS_TAB) throw new Error("Sheets is down");
    };

    const view = await months(app);

    expect(view.months[1]!.lines.map((l) => l.state)).toEqual(["needs-you", "done", "needs-you"]);
    expect(view.items).toMatchObject({ missing: STORED_MISSING.unreadable, unread: true });
    expect(logged).toEqual([expect.stringMatching(logLine("GET /api/months: the Needs attention tab: Error"))]);
  });

  it("answers while Settings need fixing", async () => {
    const { app, finance } = await build({ settings: { Signer: "" } });
    await twoMonths(finance);
    expect(await ok(app, "/api/lock")).toMatchObject({ state: "unavailable" });

    expect((await linesOf(app, "2026-10")).lines).toHaveLength(3);
  });
});

describe("GET /api/items/:id", () => {
  const open = (app: App, id: string) => ok<ItemDetail>(app, `/api/items/${id}`);
  const answer = async (app: App, id: string) => {
    const res = await get(app, `/api/items/${id}`);
    return [res.status, await res.json()];
  };
  const GONE = [404, { error: "This item is no longer open." }];

  it("gives a bank line's item as the list has it, with the labels and what can be done", async () => {
    const lines = [
      stored(MISSING, row(OCTOBER, "03.10.2026", 2490), { label: "Ask Someone" }),
      stored(RECHECK, row(OCTOBER, "03.10.2026", 2490)),
    ];
    const { app, finance } = await build({ lines, labels: "Ask Someone, Waiting for the Vendor" });
    await twoMonths(finance);
    const listed = (await months(app)).items.open.find((i) => i.what.startsWith("Example Books"))!;

    const detail = await open(app, listed.id!);

    expect(detail).toEqual({
      item: listed,
      labels: ["Ask Someone", "Waiting for the Vendor"],
      offers: { label: true, dismiss: true, reopen: false },
      missing: null,
      seen: expect.stringMatching(/^[a-z]{7}$/),
    });
    expect(listed).toMatchObject({
      kindName: "Recheck Proposal",
      says: [says(RECHECK), says(MISSING)],
      label: "Ask Someone",
      also: [{ id: idOf(MISSING, row(OCTOBER, "03.10.2026", 2490)), kindName: "Missing Receipt" }],
    });
  });

  it("gives another item of the same bank line as its own, with the listed one beside it", async () => {
    const line = row(OCTOBER, "03.10.2026", 2490);
    const { app, finance } = await build({ lines: [stored(RECHECK, line)], labels: "Ask Someone" });
    await twoMonths(finance);

    const { item, offers } = await open(app, idOf(MISSING, line));

    expect(item).toMatchObject({
      id: idOf(MISSING, line),
      kindName: "Missing Receipt",
      says: [says(MISSING), says(RECHECK)],
      also: [{ id: idOf(RECHECK, line), kindName: "Recheck Proposal" }],
    });
    expect(offers).toEqual({ label: true, dismiss: false, reopen: false });
  });

  it("gives each item of the list, in every kind, as the list has it", async () => {
    const lines = [
      stored(UNSURE, file("scan-1"), { month: { year: 2026, month: 12 }, what: "Kiosk receipt" }),
      stored(SHARING, access("p1"), { month: null }),
      stored(RECHECK, row(OCTOBER, "12.10.2026", 840)),
      stored(RECHECK, row(OCTOBER, "01.10.2026", 999), { what: "Example Bakery, 01.10.2026, €9.99" }),
      stored(RECHECK, row("(8) August 2026", "02.08.2026", 100), { month: { year: 2026, month: 8 } }),
    ];
    const { app, finance } = await build({ lines });
    await twoMonths(finance);
    await finance.addTab("Cash", [
      ["08.10.2026", "Example Market", "€20.00", "", "CASH PAYMENT", "", ""].map((t) => cell(t)),
    ]);
    const { items } = await months(app);
    expect(new Set(items.open.map((i) => i.about))).toEqual(new Set(["row", "file", "permission", "month"]));

    for (const listed of items.open) expect((await open(app, listed.id!)).item).toEqual(listed);
  });

  it("names an item that was added more than once, once", async () => {
    const lines = [stored(UNSURE, file("scan-1"), { what: "Old" }), stored(UNSURE, file("scan-1"), { what: "New" })];
    const { app } = await build({ lines });

    const { item } = await open(app, idOf(UNSURE, file("scan-1")));

    expect(item).toMatchObject({
      what: "New",
      says: [expect.any(String), "This item was added more than once. The newest one shows."],
    });
  });

  it("gives a dismissed item with its reason, and offers to reopen it", async () => {
    const over = closedOn("2026-11-03T08:40:00+01:00", { dismissedBecause: "The vendor is right", how: "Dismissed" });
    const { app, finance } = await build({
      lines: [stored(RECHECK, row(OCTOBER, "12.10.2026", 840), over)],
      labels: "Ask Someone",
    });
    await twoMonths(finance);

    const { item, offers } = await open(app, idOf(RECHECK, row(OCTOBER, "12.10.2026", 840)));

    expect(item).toMatchObject({
      state: "dismissed",
      closedAt: "03.11.2026 at 08:40",
      closedBy: "Demo Admin",
      because: "The vendor is right",
      month: { key: "2026-10" },
    });
    expect(offers).toEqual({ label: false, dismiss: false, reopen: true });
  });

  it("gives an item that a run closed, and offers nothing", async () => {
    const { app } = await build({
      lines: [stored(UNSURE, file("scan-1"), closedOn("2026-11-03T08:40:00+01:00"))],
      labels: "Ask Someone",
    });

    const { item, offers } = await open(app, idOf(UNSURE, file("scan-1")));

    expect(item).toMatchObject({ state: "closed", how: "Filed in a run" });
    expect(offers).toEqual({ label: false, dismiss: false, reopen: false });
  });

  it.each([
    ["no ID an item could have", "not-an-item"],
    ["an ID that reads as text but no key", Buffer.from("hello").toString("base64url")],
    ["a kind this version doesn't know", Buffer.from("99/file:scan-1").toString("base64url")],
    ["an item nobody added", idOf(UNSURE, file("scan-never"))],
    ["a bank line that has its receipt", idOf(MISSING, row(OCTOBER, "12.10.2026", 840))],
    ["a bank line that isn't there", idOf(MISSING, row(OCTOBER, "30.10.2026", 1))],
    ["a bank line of a month with no tab", idOf(MISSING, row("(1) January 2026", "02.01.2026", 1))],
    ["a month with no unaccounted cash", idOf(CASH, cashOf(2026, 10))],
  ])("answers 404 for %s", async (_what, id) => {
    const { app, finance, logged } = await build({ lines: [stored(UNSURE, file("scan-1"))] });
    await twoMonths(finance);

    expect(await answer(app, id)).toEqual(GONE);
    expect(ITEM_GONE).toBe("This item is no longer open.");
    expect(logged).toEqual([]);
  });

  it("answers 404 for a stored item while there is no tab, and offers no label for a live one", async () => {
    const { app, finance } = await build({ labels: "Ask Someone" });
    await twoMonths(finance);

    expect(await answer(app, idOf(UNSURE, file("scan-1")))).toEqual(GONE);
    const live = await open(app, idOf(MISSING, row(OCTOBER, "03.10.2026", 2490)));
    expect(live).toMatchObject({ offers: { label: false }, missing: null });
  });

  it("never calls a stored item gone when the tab can't be read, and says part of a live one may be missing", async () => {
    const { app, finance, tool, logged } = await build({
      lines: [stored(UNSURE, file("scan-1"))],
      labels: "Ask Someone",
    });
    await twoMonths(finance);
    tool.onRead = (title) => {
      if (title === ITEMS_TAB) throw new Error("Sheets is down");
    };

    expect(await answer(app, idOf(UNSURE, file("scan-1")))).toEqual([
      502,
      { error: ITEMS_UNREADABLE, problemId: expect.any(String) },
    ]);
    expect(await open(app, idOf(MISSING, row(OCTOBER, "03.10.2026", 2490)))).toMatchObject({
      item: { kindName: "Missing Receipt" },
      offers: { label: false, dismiss: false, reopen: false },
      missing: ITEM_PARTLY_READ,
    });
    // The address an admin's log line names has no item in it: an ID holds a date and an amount.
    expect(logged).toEqual([
      expect.stringMatching(logLine("GET /api/items/:id: the Needs attention tab: Error")),
      expect.stringMatching(logLine("GET /api/items/:id: the Needs attention tab: Error")),
    ]);
  });

  it("answers 502 in plain words when the finance sheet can't be read", async () => {
    const { app, finance, logged } = await build();
    await twoMonths(finance);
    finance.onRead = () => {
      throw new Error("Sheets is down");
    };

    const id = idOf(MISSING, row(OCTOBER, "03.10.2026", 2490));

    expect(await answer(app, id)).toEqual([502, { error: SHEET_UNREADABLE, problemId: expect.any(String) }]);
    expect(logged).toEqual([expect.stringMatching(logLine("GET /api/items/:id: unexpected \\(problem \\w+\\) Error"))]);
  });
});

describe("GET /api/items/closed", () => {
  const closedIn = (app: App, month: string) => ok<ClosedItemsView>(app, `/api/items/closed?month=${month}`);

  it("gives a month's closed and dismissed items, newest first, with who, when and how", async () => {
    const lines = [
      stored(UNSURE, file("scan-1"), closedOn("2026-10-23T08:40:00+02:00", { what: "First" })),
      stored(RECHECK, row(OCTOBER, "12.10.2026", 840), {
        ...closedOn("2026-11-04T19:05:00+01:00", { what: "Second", how: "Dismissed" }),
        dismissedBecause: "The vendor is right",
      }),
      stored(UNSURE, file("scan-2"), {
        ...closedOn("2026-11-01T07:00:00+01:00", { what: "Third" }),
        resolvedBy: { run: "20261101-070000-aaaaaa" },
      }),
      stored(UNSURE, file("scan-3"), closedOn("2026-11-05T07:00:00+01:00", { month: { year: 2026, month: 11 } })),
      stored(UNSURE, file("scan-4"), { what: "Still open" }),
    ];
    const { app, finance } = await build({ lines });
    await twoMonths(finance);

    const view = await closedIn(app, "2026-10");

    expect(view.month).toBe("October 2026");
    expect(view.closed.map((c) => [c.what, c.state, c.closedAt, c.closedBy, c.how, c.because])).toEqual([
      ["Second", "dismissed", "04.11.2026 at 19:05", "Demo Admin", "Dismissed", "The vendor is right"],
      ["Third", "closed", "01.11.2026 at 07:00", "A run", "Filed in a run", ""],
      ["First", "closed", "23.10.2026 at 08:40", "Demo Admin", "Filed in a run", ""],
    ]);
  });

  it("leaves out a labelled item whose cause is back: its line was closed, and the sheet shows it open", async () => {
    const over = closedOn("2026-11-04T19:05:00+01:00");
    const lines = [
      stored(MISSING, row(OCTOBER, "03.10.2026", 2490), over),
      stored(MISSING, row(OCTOBER, "12.10.2026", 840), over),
      stored(CASH, cashOf(2026, 10), over),
    ];
    const { app, finance } = await build({ lines });
    await twoMonths(finance);
    await finance.addTab("Cash", [
      ["08.10.2026", "Example Market", "€20.00", "", "CASH PAYMENT", "", ""].map((t) => cell(t)),
    ]);

    const { closed } = await closedIn(app, "2026-10");

    expect(closed.map((c) => c.id)).toEqual([idOf(MISSING, row(OCTOBER, "12.10.2026", 840))]);
  });

  it("is empty for a month with no tab, whose items are with the month whose page shows them", async () => {
    const over = closedOn("2026-11-04T19:05:00+01:00", { month: { year: 2026, month: 12 } });
    const { app, finance } = await build({ lines: [stored(UNSURE, file("scan-1"), over)] });
    await twoMonths(finance);

    expect(await closedIn(app, "2026-12")).toEqual({ month: "December 2026", closed: [] });
    expect((await closedIn(app, "2026-11")).closed).toHaveLength(1);
  });

  it("is empty while there is no tab, and says so when the tab can't be read", async () => {
    const none = await build();
    const down = await build({ lines: [stored(UNSURE, file("scan-1"))] });
    down.tool.onRead = (title) => {
      if (title === ITEMS_TAB) throw new Error("Sheets is down");
    };

    expect(await closedIn(none.app, "2026-10")).toEqual({ month: "October 2026", closed: [] });
    const res = await get(down.app, "/api/items/closed?month=2026-10");
    expect([res.status, await res.json()]).toEqual([502, { error: ITEMS_UNREADABLE, problemId: expect.any(String) }]);
    expect(down.logged).toEqual([
      expect.stringMatching(logLine("GET /api/items/closed: the Needs attention tab: Error")),
    ]);
  });

  it.each<[string, string]>([
    ["/api/items/closed?month=2026-10", "GET /api/items/closed"],
    [`/api/items/${idOf(UNSURE, file("scan-1"))}`, "GET /api/items/:id"],
  ])("tells support when the tool spreadsheet can't be used: %s", async (path, route) => {
    const { app, tool, logged } = await build({ lines: [stored(UNSURE, file("scan-1"))] });
    tool.overview = async () => {
      throw new Error("Sheets is down");
    };
    const res = await get(app, path);
    expect([res.status, await res.json()]).toEqual([502, { error: ITEMS_UNREADABLE, problemId: expect.any(String) }]);
    expect(logged).toEqual([expect.stringMatching(logLine(`${route}: unexpected \\(problem \\w+\\) Error`))]);
  });

  it.each(["", "?month=", "?month=2026-13", "?month=October"])("asks for the month when given %j", async (query) => {
    const { app } = await build();
    const res = await get(app, `/api/items/closed${query}`);
    expect([res.status, await res.json()]).toEqual([400, { error: NOT_A_MONTH }]);
  });

  it("answers 502 in plain words when the finance sheet can't be read", async () => {
    const { app, finance, logged } = await build({ lines: [stored(UNSURE, file("scan-1"), closedOn("2026-11-01"))] });
    finance.listTabs = async () => {
      throw new Error("Sheets is down");
    };
    const res = await get(app, "/api/items/closed?month=2026-10");
    expect([res.status, await res.json()]).toEqual([502, { error: SHEET_UNREADABLE, problemId: expect.any(String) }]);
    expect(logged).toEqual([
      expect.stringMatching(logLine("GET /api/items/closed: unexpected \\(problem \\w+\\) Error")),
    ]);
  });
});

describe("what the reads ask Google for", () => {
  /** Every Sheets request of `ask`, as the wrapper makes them: one for a list of tabs, one for the tabs read at once. */
  async function requests(built: Awaited<ReturnType<typeof build>>, ask: () => Promise<unknown>): Promise<string[]> {
    const seen: string[] = [];
    for (const [name, sheet] of [
      ["finance", built.finance],
      ["tool", built.tool],
    ] as const) {
      const [list, overview, read] = [sheet.listTabs, sheet.overview, sheet.readCells].map((f) => f.bind(sheet)) as [
        FakeSheets["listTabs"],
        FakeSheets["overview"],
        FakeSheets["readCells"],
      ];
      let within = false;
      sheet.listTabs = async () => {
        if (!within) seen.push(`${name}: its tabs`);
        return list();
      };
      // One request, though the fake lists the tabs inside it.
      sheet.overview = async () => {
        seen.push(`${name}: its tabs`);
        within = true;
        return overview().finally(() => void (within = false));
      };
      sheet.readCells = async (title, range) => {
        seen.push(`${name}: ${title}`);
        return read(title, range);
      };
      // The wrapper sends nothing for no titles.
      sheet.readTabs = async (titles) => {
        if (titles.length > 0) seen.push(`${name}: ${titles.join(" + ")}`);
        return Promise.all(titles.map(async (title) => ({ title, cells: await read(title) })));
      };
    }
    await ask();
    return seen;
  }
  const TODAY = [
    "tool: its tabs",
    "tool: Settings",
    "tool: Finance sheets",
    "finance: its tabs",
    `finance: ${OCTOBER} + ${NOVEMBER} + Cash`,
  ];
  const line = row(OCTOBER, "03.10.2026", 2490);
  const LINES = [
    stored(UNSURE, file("scan-1")),
    stored(UNSURE, file("scan-2"), closedOn("2026-11-04T19:05:00+01:00")),
    stored(RECHECK, line),
  ];
  const sheets = async (setup: Setup) => {
    const built = await build(setup);
    await twoMonths(built.finance);
    await built.finance.addTab("Cash", [
      ["08.10.2026", "Example Market", "€20.00", "", "CASH PAYMENT", "", ""].map((t) => cell(t)),
    ]);
    return built;
  };

  it("adds the one tab to the months' own requests, and none while it isn't there", async () => {
    const before = await sheets({});
    const after = await sheets({ lines: LINES });

    // Before go-live the import record is the finance sheet's own: the list of its tabs says there is none.
    expect(await requests(before, () => months(before.app))).toEqual(TODAY);
    expect(await requests(after, () => months(after.app))).toEqual([...TODAY, "tool: Needs attention"]);
  });

  it("answers 502, not the other months, when a tab goes between the list of tabs and the read", async () => {
    const { app, finance, logged } = await sheets({});
    const listed = await finance.listTabs();
    finance.listTabs = async () => listed;
    finance.tab(NOVEMBER).title = "(11) renamed";

    const res = await get(app, "/api/months");

    expect([res.status, await res.json()]).toEqual([502, { error: SHEET_UNREADABLE, problemId: expect.any(String) }]);
    expect(logged).toEqual([expect.stringContaining("GET /api/months: read-failed (problem ")]);
  });

  it.each<[string, string, string[]]>([
    ["a receipt", idOf(UNSURE, file("scan-1")), ["tool: Needs attention", "finance: its tabs"]],
    ["a closed receipt", idOf(UNSURE, file("scan-2")), ["tool: Needs attention", "finance: its tabs"]],
    ["a bank line", idOf(MISSING, line), ["tool: Needs attention", "finance: its tabs", `finance: ${OCTOBER}`]],
    ["a month's cash", idOf(CASH, cashOf(2026, 10)), ["tool: Needs attention", ...TODAY.slice(3)]],
    ["a receipt nobody added", idOf(UNSURE, file("scan-9")), ["tool: Needs attention"]],
    ["no ID an item could have", "not-an-item", []],
  ])("reads for one item only what it is worked out from: %s", async (_what, id, asked) => {
    const built = await sheets({ lines: LINES });
    await months(built.app);

    expect(await requests(built, () => get(built.app, `/api/items/${id}`))).toEqual(asked);
  });

  it("reads for a month's closed items the tab and the months there are, and a month's tab only when it must", async () => {
    const closed = closedOn("2026-11-04T19:05:00+01:00");
    const plain = await sheets({ lines: LINES });
    const live = await sheets({ lines: [...LINES, stored(MISSING, line, closed)] });
    const without = await sheets({});
    for (const { app } of [plain, live, without]) await months(app);
    const ask = (built: typeof plain, month: string) =>
      requests(built, () => get(built.app, `/api/items/closed?month=${month}`));

    expect(await ask(plain, "2026-10")).toEqual(["tool: Needs attention", "finance: its tabs"]);
    expect(await ask(live, "2026-10")).toEqual(["tool: Needs attention", "finance: its tabs", `finance: ${OCTOBER}`]);
    expect(await ask(without, "2026-10")).toEqual([]);
  });
});

/** The answers of every address that reads items, for a sheet with everything in it. */
async function everyAnswer(built: Awaited<ReturnType<typeof build>>): Promise<{ path: string; text: string }[]> {
  const listed = (await months(built.app)).items.open;
  const ids = listed.flatMap((i) => [i.id, ...i.also.map((o) => o.id)]).filter((id) => id !== null);
  const paths = [
    "/api/months",
    ...ids.map((id) => `/api/items/${id}`),
    "/api/items/closed?month=2026-10",
    "/api/items/closed?month=2026-11",
  ];
  return Promise.all(
    paths.map(async (path) => {
      const res = await get(built.app, path);
      expect([path, res.status]).toEqual([path, 200]);
      return { path, text: await res.text() };
    }),
  );
}
/** Every text in a value, and what each ID in it says. */
function texts(value: unknown): string[] {
  if (typeof value === "string") return [value, keyTextOf(value) ?? ""];
  if (typeof value === "number") return [String(value)];
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(texts) : [];
}

describe("every address that reads items", () => {
  const closed = closedOn("2026-11-04T19:05:00+01:00", { how: "Dismissed", dismissedBecause: `Paid from ${IBAN}` });
  const LINES = [
    stored(UNSURE, file("scan-1"), { what: `Receipt ${IBAN}`, where: `Inbox ${IBAN}`, label: `Ask ${IBAN}` }),
    stored(SHARING, access("p1"), { month: null }),
    stored(RECHECK, row(OCTOBER, "03.10.2026", 2490)),
    stored(RECHECK, row(OCTOBER, "19.10.2026", 6135, 1), { ...closed, what: `Hardware ${IBAN}` }),
    stored(UNSURE, file("scan-2"), { ...closed, resolvedBy: { person: `Demo Admin ${IBAN}` } }),
  ];
  /** The bank lines start at row 737, so no date, amount or count can be taken for a row number. */
  async function deep() {
    const built = await build({ labels: `Ask Someone, ${IBAN}` });
    // Typed on the tab by hand, so not scrubbed as the writer would.
    await built.tool.addTab(ITEMS_TAB, tabCells(LINES));
    const grid = built.tool.tab(ITEMS_TAB).grid;
    grid[1]![ITEM_COLUMNS.indexOf("What")] = cell(`Receipt ${IBAN}`);
    grid[4]![ITEM_COLUMNS.indexOf("How")] = cell(`By transfer ${IBAN}`);
    grid[5]![ITEM_COLUMNS.indexOf("Resolved by")] = cell(`Demo Admin ${IBAN}`);
    const blank = Array.from({ length: 735 }, () => [NONE]);
    await built.finance.addMonth(OCTOBER, [
      ...blank,
      bank("03.10.2026", `Example Books ${IBAN}`, "€24.90", `Books ${IBAN}`),
      bank("12.10.2026", "Example ATM", "€50.00", "CASH WITHDRAW", cell("N/A")),
      bank("19.10.2026", "Sample Hardware", "€61.35", "", CHIP),
      bank("31.10.2026", `Example Cafe ${IBAN}`, `about ${IBAN}`),
    ]);
    await built.finance.addMonth(NOVEMBER, [...blank, bank("09.11.2026", "Example Cafe", "€4.00")]);
    await built.finance.addTab("Cash", [
      ...blank,
      ["13.10.2026", `Example Market ${IBAN}`, "€60.00", "", "CASH PAYMENT", "", ""].map((t) => cell(t)),
    ]);
    return built;
  }

  it("holds no row number, no sheet ID and no bank identifier", async () => {
    const answers = await everyAnswer(await deep());

    expect(answers.length).toBeGreaterThan(8);
    for (const { path, text } of answers) {
      const all = texts(JSON.parse(text)).join("\n");
      expect([path, /73[5-9]|74\d/.exec(all)?.[0]]).toEqual([path, undefined]);
      expect([path, all.includes(IBAN)]).toEqual([path, false]);
      for (const id of [FINANCE, TOOL, "demo-finance-sheet"]) expect([path, all.includes(id)]).toEqual([path, false]);
    }
    // The search found the values it looks for, scrubbed: they were there to leak.
    expect(answers.map((a) => a.text).join("\n")).toMatch(/Example Books ….*Receipt …/s);
  });

  /** Support's run in the Run lock record. */
  const lock = (built: Awaited<ReturnType<typeof build>>) => {
    built.tool.tab(RUN_LOCK_TAB).grid[1] = [
      "20261110-095500-cccccc",
      "Support S (support@example.org)",
      "CLI fill-categories",
      "Fill categories",
      "2026-11-10T09:55:00+01:00",
      "2026-11-10T08:59:00.000Z",
      "1 of 1: Fill categories",
      "Support-Mac#sssstttt:101",
    ].map((t) => cell(t));
  };

  it.each([
    ["free", "the tab", false, true],
    ["held", "the tab", true, true],
    ["free", "no tab", false, false],
    ["held", "no tab", true, false],
  ])("writes nothing, makes no tab and leaves the lock, with the lock %s and %s", async (_l, _t, held, tab) => {
    const built = tab ? await deep() : await build();
    if (!tab) await twoMonths(built.finance);
    if (held) lock(built);
    expect(await ok(built.app, "/api/lock")).toMatchObject({ state: held ? "held" : "free" });
    const state = (fakes: FakePorts) =>
      structuredClone({
        writes: fakes.spreadsheets.journal.length,
        sheets: [...new Set([TOOL, FINANCE, ...fakes.spreadsheets.ids()])].map((id) =>
          fakes.sheet(id).tabs.map((t) => [t.title, t.grid]),
        ),
        files: fakes.drive.files,
        folders: fakes.drive.folders,
        mail: fakes.gmail.modified,
      });
    const before = state(built.fakes);

    await everyAnswer(built);

    expect(state(built.fakes)).toEqual(before);
  });
});
