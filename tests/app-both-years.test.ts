// Two years' finance sheets open at once, through the app's HTTP API on the fakes, as around New Year: the list in the tool
// spreadsheet is what opens them, and nothing is wired by hand. The two sheets hold the same tab numbers, as a copied sheet
// may. Made-up data only.

import { describe, expect, it } from "vitest";
import type { LineSaved, MonthsView, RulePreview, StuckView, UndoPreview } from "../src/app/api";
import { SHEET_UNREADABLE } from "../src/app/server/routes/months";
import { googleDown } from "../src/sandbox/fakes/google-down";
import { cell, type FakeSheets } from "../src/sandbox/fakes/sheets";
import { bankLineKey, type RowSubject } from "../src/shared/items/key";
import { parseDate } from "../src/shared/dates";
import { FINANCE_SHEETS_TAB } from "../src/shared/finance-sheets/list";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { SETTINGS_TAB } from "../src/shared/settings";
import type { CellInfo } from "../src/shared/sheet-cells";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import {
  type Built,
  buildApp,
  demoFakes,
  events,
  FINANCE,
  get,
  line,
  lockRecord,
  post,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { cashLine } from "./helpers/finance-sheets";
import { bank, CATEGORY, HEADERS, itemLines, lineApp, OCTOBER, recordLines } from "./helpers/line-app";
import { countRequests } from "./helpers/requests";
import { type ListRow, listSheets, placeTestCopies } from "./helpers/settings";

/** As long as a real spreadsheet's ID, and made up. */
const NEXT = "1Demo2027SheetAbCdEfGhIjKlMnOpQrStUvWxYz_-9";
const DECEMBER = "(12) December 2026";
const JANUARY = "(1) January 2027";
const BOTH: ListRow[] = [
  [2027, `https://docs.google.com/spreadsheets/d/${NEXT}/edit#gid=0`],
  [2026, FINANCE],
];

const RECEIPT = 5;
const FEE = (date: string) => line(date, "Demo Bank", "€9.90", "Bank Fees");
const withdrawn = (date: string, amount: string) => line(date, "Demo ATM", amount, "CASH WITHDRAW", "N/A");

interface Sheets {
  list?: readonly ListRow[];
  december?: CellInfo[][];
  january?: CellInfo[][];
}

const LINES_2026 = () => [
  line("29.12.2026", "Demo Books", "€24.90", "Books"),
  FEE("30.12.2026"),
  withdrawn("31.12.2026", "€50.00"),
];
const LINES_2027 = () => [
  line("04.01.2027", "Demo Books", "€24.90", "Books"),
  FEE("05.01.2027"),
  withdrawn("06.01.2027", "€80.00"),
];

/** The app on 20.01.2027, with December's sheet and January's, and what each list row opens. */
async function build({ list = BOTH, december = LINES_2026(), january = LINES_2027() }: Sheets = {}): Promise<Built> {
  const on = demoFakes(new Date("2027-01-20T09:00:00.000Z"));
  const [last, next] = [on.fakes.sheet(FINANCE), on.fakes.sheet(NEXT)];
  await last.addMonth("(11) November 2026", [line("30.11.2026", "Demo Cafe", "€4.00", "", "N/A")]);
  await last.addMonth(DECEMBER, december);
  await last.addTab("Cash", [cashLine("31.12.2026", "Demo Market", "€20.00", "", "CASH PAYMENT", "", "Paper")]);
  // The same tabs in the same order, so the same numbers.
  await next.addTab("Template");
  await next.addMonth(JANUARY, january);
  await next.addTab("Cash", [cashLine("07.01.2027", "Demo Market", "€30.00", "", "CASH PAYMENT", "", "Paper")]);
  placeTestCopies(on.fakes.drive, PROGRAM, NEXT);
  await listSheets(on.fakes, TOOL, ...list);
  return buildApp({ on });
}

const json = async <T>(answer: Promise<Response>, status = 200): Promise<T> => {
  const res = await answer;
  if (res.status !== status) throw new Error(`${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
};
const months = ({ app }: Built) => json<MonthsView>(get(app, "/api/months"));
const cellsOf = (sheet: FakeSheets) => structuredClone(sheet.tabs.map((t) => [t.title, t.grid]));

describe("the months of both years", () => {
  it("are in one list, newest first, each as its own sheet alone gives it", async () => {
    const both = await months(await build());
    const only2026 = await months(await build({ list: [[2026, FINANCE]] }));
    const only2027 = await months(await build({ list: [[2027, NEXT]] }));

    expect(both.months.map((m) => m.name)).toEqual(["January 2027", "December 2026", "November 2026"]);
    const withoutNotes = (view: MonthsView) => view.months.map((m) => ({ ...m, notes: [] }));
    expect(withoutNotes(both)).toEqual([...withoutNotes(only2027), ...withoutNotes(only2026)]);
    // But for their cash, which is counted across: January's payment uses what December still had (#633).
    const notes = (view: MonthsView) => view.months.map((m) => m.notes);
    expect(notes(both)).toEqual([["Cash unaccounted: €80.00."], [], []]);
    expect([notes(only2027), notes(only2026)]).toEqual([
      [["Cash unaccounted: €50.00."]],
      [["Cash unaccounted: €30.00."], []],
    ]);
    // December's cash is the one item less.
    expect(both.items.needsYou).toBe(only2026.items.needsYou + only2027.items.needsYou - 1);
    const cash = (view: MonthsView) => view.items.open.filter((i) => i.cash !== null).map((i) => i.where);
    expect([cash(both), cash(only2026)]).toEqual([["Cash 2027"], ["Cash"]]);
  });

  it("have the tiles of the newest year with a bank line: 2026's while January is empty, 2027's from its first line", async () => {
    const empty = (await months(await build({ january: [] }))).year!;
    expect([empty.scope, empty.bankLines, empty.bankLinesNote]).toEqual(["2026 so far", 4, "November to December"]);

    const first = (await months(await build({ january: [FEE("04.01.2027")] }))).year!;
    expect([first.scope, first.bankLines, first.bankLinesNote]).toEqual(["2027 so far", 1, "January"]);
  });

  it("are the old year's alone while the new sheet has no month tab, only its opening cash line", async () => {
    const built = await build();
    const next = built.fakes.sheet(NEXT);
    next.tabs = next.tabs.filter((t) => t.title !== JANUARY);
    next.tab("Cash").grid = [cashLine("01.01.2027", "", "", "", "CASH CARRIED OVER", "")];
    const [both, only2026] = [await months(built), await months(await build({ list: [[2026, FINANCE]] }))];
    // But for what to do about December's cash: with 2027's Cash tab here, nobody is asked about the turn of the year.
    const cash = (view: MonthsView) => view.items.open.find((i) => i.cash !== null)!;
    expect(cash(only2026).says[1]).toMatch(/^Cash withdrawn in 2026 and spent in 2027/);
    expect(cash(both).says[1]).toMatch(/^Look in Receipts for those that were paid in cash/);
    cash(both).says = cash(only2026).says;
    expect(both).toEqual(only2026);
  });

  it("leave out a finished year, and never open its sheet", async () => {
    const built = await build({
      list: [
        [2027, NEXT],
        [2026, FINANCE, "15.01.2027"],
      ],
    });
    expect((await months(built)).months.map((m) => m.name)).toEqual(["January 2027"]);
    expect(built.fakes.sheet(FINANCE).reads.size).toBe(0);
  });

  it.each([
    ["2026's", FINANCE],
    ["2027's", NEXT],
  ])("aren't shown at all when %s sheet can't be read", async (_whose, id) => {
    const built = await build();
    const sheet = built.fakes.sheet(id);
    const { listTabs, readTabs } = sheet;
    for (const method of ["listTabs", "readTabs"]) {
      Object.assign(sheet, { [method]: () => Promise.reject(googleDown(id)) });
      const { error } = await json<{ error: string }>(get(built.app, "/api/months"), 502);
      expect(error).toBe(SHEET_UNREADABLE);
      Object.assign(sheet, { listTabs, readTabs });
    }
    expect((await months(built)).months).toHaveLength(3);
  });
});

describe("Mark rows that need no receipt", () => {
  it("marks both years in one run, each row its own change under its tab's name, as its preview counts", async () => {
    const built = await build();
    const start = async (body: object) => {
      const { runId } = await json<{ runId: string }>(
        post(built.app, "/api/runs", { kind: "mark-no-receipt", ...body }),
        202,
      );
      return events(built.app, runId);
    };
    const receipts = () => [
      built.fakes.sheet(FINANCE).cellAt(DECEMBER, 2, RECEIPT).text,
      built.fakes.sheet(NEXT).cellAt(JANUARY, 2, RECEIPT).text,
    ];

    const preview = await start({ preview: true });
    expect(preview.at(-1)).toMatchObject({ outcome: "finished", counts: { marked: 2 } });
    expect(receipts()).toEqual(["", ""]);

    const run = await start({});
    expect(run.at(-1)).toMatchObject({ outcome: "finished", counts: { marked: 2 } });
    expect(receipts()).toEqual(["N/A", "N/A"]);
    const { runs } = await readLog(built.fakes, built.toolFolder, 2027);
    expect(runs[0]!.changes.map((c) => [...new Set(c.rows.map((r) => r.tab))])).toEqual([[DECEMBER], [JANUARY]]);
  });
});

/** A third year, from before the app: its sheet has no Cash tab, no Tag column and no import record. */
const OLDEST = "1Demo2025SheetAbCdEfGhIjKlMnOpQrStUvWxYz_-9";
const DECEMBER_2025 = "(12) December 2025";
const OLD_HEADERS = HEADERS.filter((h) => h !== "Tag");
const oldLine = (date: string, vendor: string, amount: string, category = "", receipt = "") =>
  [date, vendor, amount, category, "", receipt].map((t) => cell(t));

/** Adds 2025's sheet with these lines to the app's two, and opens it beside them. */
async function addOldest({ fakes }: Built, ...lines: CellInfo[][]): Promise<FakeSheets> {
  const oldest = fakes.sheet(OLDEST);
  await oldest.addTab(DECEMBER_2025, [OLD_HEADERS.map((h) => cell(h)), ...lines]);
  placeTestCopies(fakes.drive, PROGRAM, OLDEST);
  await listSheets(fakes, TOOL, ...BOTH, [2025, OLDEST]);
  return oldest;
}

describe("three open years, the oldest from before the app", () => {
  const LINES_2025 = [
    oldLine("29.12.2025", "Demo Books", "€24.90", "Books"),
    oldLine("30.12.2025", "Demo Bank", "€9.90", "Bank Fees"),
  ];

  it("have their months in one list, newest first, each as its own sheet alone gives it", async () => {
    const both = await months(await build());
    const built = await build();
    await addOldest(built, ...LINES_2025);
    const three = await months(built);
    await listSheets(built.fakes, TOOL, [2025, OLDEST]);
    const only2025 = await months(built);

    expect(three.months.map((m) => m.name)).toEqual([
      "January 2027",
      "December 2026",
      "November 2026",
      "December 2025",
    ]);
    expect(three.months).toEqual([...both.months, ...only2025.months]);
    expect(three.items.needsYou).toBe(both.items.needsYou + only2025.items.needsYou);
    expect(three.year).toEqual(both.year);
  });

  it("are marked in one run, each row in its own sheet", async () => {
    const built = await build();
    const oldest = await addOldest(built, ...LINES_2025);
    const { runId } = await json<{ runId: string }>(post(built.app, "/api/runs", { kind: "mark-no-receipt" }), 202);

    expect((await events(built.app, runId)).at(-1)).toMatchObject({ outcome: "finished", counts: { marked: 3 } });
    expect([
      oldest.cellAt(DECEMBER_2025, 2, OLD_HEADERS.indexOf("Receipt")).text,
      built.fakes.sheet(FINANCE).cellAt(DECEMBER, 2, RECEIPT).text,
      built.fakes.sheet(NEXT).cellAt(JANUARY, 2, RECEIPT).text,
    ]).toEqual(["N/A", "N/A", "N/A"]);
    const { runs } = await readLog(built.fakes, built.toolFolder, 2027);
    const tabs = runs[0]!.changes.flatMap((c) => c.rows.map((r) => r.tab));
    expect([...new Set(tabs)].sort()).toEqual([JANUARY, DECEMBER_2025, DECEMBER]);
  });
});

describe("a list whose sheet is another year's", () => {
  it("starts no run, names the tab, writes nothing and lets go of the lock, and shows no months", async () => {
    const built = await build({
      list: [
        [2026, FINANCE],
        [2028, NEXT],
      ],
    });
    const before = [FINANCE, NEXT].map((id) => cellsOf(built.fakes.sheet(id)));
    const says = `The finance sheet for 2028 has a month tab from 2027, "${JANUARY}". Call support.`;

    for (const body of [{}, { preview: true }]) {
      const refused = await json<{ error: string }>(
        post(built.app, "/api/runs", { kind: "mark-no-receipt", ...body }),
        502,
      );
      expect(refused.error).toBe(says);
    }

    expect(lockRecord(built.fakes).run).toBe("");
    expect(await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2027")).toBeNull();
    expect([FINANCE, NEXT].map((id) => cellsOf(built.fakes.sheet(id)))).toEqual(before);
    expect((await json<{ error: string }>(get(built.app, "/api/months"), 502)).error).toBe(says);
  });
});

describe("a list that can't be used", () => {
  it("may be in order itself: Settings that don't say whose list it is are named too", async () => {
    const built = await build();
    const { grid } = built.fakes.sheet(TOOL).tab(SETTINGS_TAB);
    grid.find((r) => r[0]?.text === "Test folder")![1] = cell("");
    // Undo reads the finance sheets too, and the log it reads beside them is fine.
    for (const path of ["/api/months", "/api/undo/last-run"]) {
      const { error } = await json<{ error: string }>(get(built.app, path), 502);
      expect(error).toMatch(/until the tool spreadsheet's Settings and Finance sheets tab can be used\.$/);
    }
  });

  it.each<[string, ListRow[] | null]>([
    ["no open year", []],
    [
      "a row to fix",
      [
        [2026, FINANCE],
        [2026, NEXT],
      ],
    ],
    ["no tab", null],
  ])(
    "is its own problem on Months and in the run panel, with %s: no screen that reads a finance sheet works",
    async (_how, list) => {
      const built = await build();
      const tool = built.fakes.sheet(TOOL);
      if (list === null) tool.tabs = tool.tabs.filter((t) => t.title !== FINANCE_SHEETS_TAB);
      else await listSheets(built.fakes, TOOL, ...list);

      const { problemId } = await json<{ problemId: string }>(get(built.app, "/api/months"), 502);
      const view = await json<StuckView>(get(built.app, `/api/problems/${problemId}`));

      const words = PROBLEM_WORDS["finance-sheets-need-fixing"];
      expect([view.stuck, view.works]).toEqual([words.stuck, [words.works]]);
      expect(await json(get(built.app, "/api/lock"))).toMatchObject({ state: "unavailable", problemId });
    },
  );
});

describe("a click on a line of either year", () => {
  const OTHER_LINE = "16.01.2027";
  const sides: [string, string, string, string][] = [
    ["2026", FINANCE, OCTOBER, "03.10.2026"],
    ["2027", NEXT, JANUARY, OTHER_LINE],
  ];

  /** One line with no Category in each year's sheet, at the same place, and the rules and the items beside them. */
  async function twoLines(): Promise<Built> {
    const on = demoFakes();
    placeTestCopies(on.fakes.drive, PROGRAM, NEXT);
    await listSheets(on.fakes, TOOL, ...BOTH);
    const built = await lineApp({ on, lines: [bank("03.10.2026", "Example Cafe", "€24.90")] });
    const header = HEADERS.map((h) => cell(h));
    const inJanuary = bank(OTHER_LINE, "Example Cafe", "€24.90");
    await on.fakes.sheet(NEXT).addTab(JANUARY, [header, inJanuary]);
    // As before go-live: each year's sheet has an import record of its own, with its own line.
    await recordLines(built, JANUARY, [inJanuary], NEXT);
    return built;
  }
  const category = ({ fakes }: Built, id: string, tab: string) => fakes.sheet(id).cellAt(tab, 1, CATEGORY).text;
  const lastChange = async (built: Built) => (await readLog(built.fakes, built.toolFolder)).rows.at(-1)!.change;
  async function undo(built: Built, id: string): Promise<void> {
    const path = `/api/undo/changes/${id}`;
    const { digest } = await json<UndoPreview>(get(built.app, path));
    await json(post(built.app, path, { digest }));
  }

  it.each(sides)("sets a Category on %s's sheet alone, and undo clears it there", async (_year, id, tab, date) => {
    const built = await twoLines();
    const [other] = sides.filter((s) => s[1] !== id);
    const untouched = cellsOf(built.fakes.sheet(other![1]));
    const on: RowSubject = { type: "row", tab, date: parseDate(date), cents: 2490, place: 1 };
    const path = `/api/lines/${encodeURIComponent(bankLineKey(on))}`;

    const { seen } = await json<{ seen: string }>(get(built.app, path));
    const saved = await json<LineSaved>(post(built.app, `${path}/category`, { category: "Books", seen }));
    expect([category(built, id, tab), saved.missed]).toEqual(["Books", undefined]);

    await undo(built, saved.change!);
    expect(category(built, id, tab)).toBe("");
    expect(cellsOf(built.fakes.sheet(other![1]))).toEqual(untouched);
  });

  it("sets a Category on a line of a third year, from before the app, and undo clears it there", async () => {
    const built = await twoLines();
    const oldest = await addOldest(built, oldLine("03.12.2025", "Example Cafe", "€24.90", "", "N/A"));
    const others = () => [FINANCE, NEXT].map((id) => cellsOf(built.fakes.sheet(id)));
    const before = others();
    const on: RowSubject = { type: "row", tab: DECEMBER_2025, date: parseDate("03.12.2025"), cents: 2490, place: 1 };
    const path = `/api/lines/${encodeURIComponent(bankLineKey(on))}`;
    const now = () => oldest.cellAt(DECEMBER_2025, 1, OLD_HEADERS.indexOf("Category")).text;

    const { seen } = await json<{ seen: string }>(get(built.app, path));
    const saved = await json<LineSaved>(post(built.app, `${path}/category`, { category: "Books", seen }));
    expect(now()).toBe("Books");

    await undo(built, saved.change!);
    expect(now()).toBe("");
    expect(others()).toEqual(before);
  });

  it.each(sides)("labels an item on a line of %s, and undo takes the label off", async (_year, _id, tab) => {
    const built = await twoLines();
    const item = (await months(built)).items.open.find((i) => i.where === tab)!;
    const path = `/api/items/${item.id}`;

    const { seen } = await json<{ seen: string }>(get(built.app, path));
    await json(post(built.app, `${path}/label`, { label: "Ask Someone", seen }));
    expect(itemLines(built).map((l) => [l.Where, l.Label])).toEqual([[tab, "Ask Someone"]]);

    // The line stays, with nothing to label: undo leaves an item's added line as it is.
    const again = await json<{ seen: string }>(get(built.app, path));
    await json(post(built.app, `${path}/label`, { label: "", seen: again.seen }));
    await undo(built, await lastChange(built));
    expect(itemLines(built).map((l) => l.Label)).toEqual(["Ask Someone"]);
  });

  it("fills the lines of both years by a rule, and undoing it from either year's line clears both", async () => {
    const add = {
      do: "add",
      tab: "Vendors",
      fields: { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Example Cafe", Category: "Books" },
    };
    for (const side of [0, 1]) {
      const built = await twoLines();
      await months(built);
      const { lines, digest } = await json<RulePreview>(post(built.app, "/api/rules/preview", add));
      expect(lines).toBe(2);
      await json(post(built.app, "/api/rules/change", { ...add, digest }));
      const both = () => sides.map(([, id, tab]) => category(built, id, tab));
      expect(both()).toEqual(["Books", "Books"]);

      const [action] = (await readLog(built.fakes, built.toolFolder)).runs;
      const filled = action!.changes.filter((c) => c.rows.some((r) => r.tab === sides[side]![2]));
      await undo(built, filled[0]!.id);
      expect(both()).toEqual(["", ""]);
    }
  });
});

describe("a problem report", () => {
  it("never holds a listed sheet's ID, also once the list can't be used any more", async () => {
    const built = await build();
    await months(built);
    for (const words of [`It is ${FINANCE} again`, `It is ${NEXT} again`]) {
      for (const list of [BOTH, []] as const) {
        await listSheets(built.fakes, TOOL, ...list);
        await get(built.app, "/api/months");
        const { problemId } = await json<{ problemId: string | null }>(get(built.app, "/api/support"));
        const res = await post(built.app, "/api/problems/report/preview", { problemId, words });
        const answer = await res.text();
        expect([200, 422]).toContain(res.status);
        expect([answer.includes(FINANCE), answer.includes(NEXT)]).toEqual([false, false]);
      }
    }
    expect(built.served.join("\n")).not.toMatch(new RegExp(`${FINANCE}|${NEXT}`));
  });
});

describe("what opening the months asks Google Sheets for", () => {
  /** The Sheets requests of one read of the months: Google allows 60 a minute for the person, on all their Macs. */
  const asked = async (list: readonly ListRow[], record: "in the tool spreadsheet" | "in each sheet" | "nowhere") => {
    const built = await build({ list });
    const places = { "in the tool spreadsheet": [TOOL], "in each sheet": [FINANCE, NEXT], nowhere: [] };
    for (const id of places[record])
      await built.fakes.sheet(id).addTab(LEDGER_TAB, [LEDGER_HEADER.map((h) => cell(h))]);
    await months(built);
    const names = { [TOOL]: "tool", [FINANCE]: "2026", [NEXT]: "2027" };
    const requests = countRequests(built.fakes, names);
    await months(built);
    return requests.names.filter((name) => !name.startsWith("drive"));
  };

  const ONE = [
    "tool overview",
    "tool readCells Settings",
    "tool readCells Finance sheets",
    "2026 listTabs",
    "2026 readTabs",
  ];

  it("is five requests with one sheet open and one for the import record, and two more with a second sheet", async () => {
    const one = [...ONE, "tool readCells Import ledger"];
    expect(await asked([[2026, FINANCE]], "in the tool spreadsheet")).toEqual(one);
    const both = await asked(BOTH, "in the tool spreadsheet");
    expect(both.sort()).toEqual([...one, "2027 listTabs", "2027 readTabs"].sort());
  });

  it("looks for a record in each sheet while the tool spreadsheet has none, by the list it has read", async () => {
    const two = [...ONE, "2027 listTabs", "2027 readTabs"];
    const records = ["2026 readCells Import ledger", "2027 readCells Import ledger"];
    expect(await asked([[2026, FINANCE]], "in each sheet")).toEqual([...ONE, records[0]]);
    expect((await asked(BOTH, "in each sheet")).sort()).toEqual([...two, ...records].sort());
    // A sheet that lists none isn't asked for one.
    expect(await asked([[2026, FINANCE]], "nowhere")).toEqual(ONE);
    expect((await asked(BOTH, "nowhere")).sort()).toEqual(two.sort());
  });
});
