// What opening a bank line answers from (LineReads, kept-reads.ts): how often it asks Google, that the answer is the one a
// read of the sheets gives, and all that drops what was kept. Through the app's routes on the fakes. Made-up data.

import { describe, expect, it, vi } from "vitest";
import type { LineSaved, MonthsView, RuleOfferAnswer, UndoPreview } from "../src/app/api";
import { KEEP_READS_MS, KeptReads, LineReads } from "../src/app/server/kept-reads";
import { LINE_CHANGED, readLine as readFromSheets } from "../src/app/server/lines";
import { ONLY_READS } from "../src/app/server/routes/lifetime";
import { SHEET_UNREADABLE } from "../src/app/server/routes/months";
import { RuleOffers } from "../src/app/server/rule-offer";
import { RUN_KINDS } from "../src/app/server/runs";
import { STORED_MISSING } from "../src/app/server/stored-items";
import { cell, FakeSheets } from "../src/sandbox/fakes/sheets";
import { bankLineKey, type RowSubject } from "../src/shared/items/key";
import { ITEMS_TAB } from "../src/shared/items/line";
import type { Ports } from "../src/shared/ports";
import type { Program } from "../src/shared/program";
import { RULES_NOT_SET_UP } from "../src/shared/rules/load";
import { SETTINGS_TAB } from "../src/shared/settings";
import type { CellInfo } from "../src/shared/sheet-cells";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { type Built, demoFakes, FINANCE, gate, get, post, PROGRAM, send, TOOL } from "./helpers/app-context";
import {
  bank,
  CATEGORY,
  HEADERS,
  type LineApp,
  lineApp,
  linePath,
  OCTOBER,
  readLine,
  recordLines,
  subject,
  TAG,
} from "./helpers/line-app";
import { forAllAsync, type Gen } from "./helpers/property";
import { countRequests } from "./helpers/requests";
import { listSheets, placeTestCopies } from "./helpers/settings";

const day = (n: number): string => `${String(n).padStart(2, "0")}.10.2026`;
/** Ten lines, on rows 2 to 11, all with the Category Travel. */
const LINES = () => Array.from({ length: 10 }, (_, i) => bank(day(i + 1), `Example Shop ${i}`, "€4.44", "Travel"));
const at = (i: number): RowSubject => subject(day(i + 1), 444);
const [A, B, C] = [at(0), at(1), at(2)];

const months = async (built: Built): Promise<MonthsView> => {
  const res = await get(built.app, "/api/months");
  expect(res.status).toBe(200);
  return (await res.json()) as MonthsView;
};
const build = (opts: LineApp = {}): Promise<Built> => lineApp({ lines: LINES(), ...opts });
/** Somebody types it in the sheet, on the line of `at(i)`. */
const typed = (built: Built, i: number, category: string): void =>
  void (built.fakes.sheet(FINANCE).tab(OCTOBER).grid[i + 1]![CATEGORY] = cell(category));
const categoryOf = async (built: Built, on: RowSubject): Promise<string> => (await readLine(built, on)).line.category;

/** 2027's finance sheet, and its month with the same name, days and amounts as October's. */
const NEXT = "demo-2027";
const NEXT_OCTOBER = "(10) October 2027";
const nextYear = (on: RowSubject): RowSubject => ({ ...on, tab: NEXT_OCTOBER, date: { ...on.date, year: 2027 } });

/**
 * The app with both years' sheets open. The two months have the same number and the same lines but for the year, 2027's
 * with the Category Supplies and a dropdown of its own. Only 2027's lines are in an import record, its own sheet's.
 */
async function bothYears(): Promise<Built> {
  const on = demoFakes();
  placeTestCopies(on.fakes.drive, PROGRAM, NEXT);
  await listSheets(on.fakes, TOOL, [2027, NEXT], [2026, FINANCE]);
  const lines = Array.from({ length: 10 }, (_, i) => bank(day(i + 1), "Example Books", "€4.44", "Travel"));
  const built = await lineApp({ on, lines, tagOptions: ["Field Trip"], recorded: false });
  const next = on.fakes.sheet(NEXT);
  const nextLines = lines.map(([date, vendor, amount]) =>
    bank(date!.text.replace("2026", "2027"), vendor!.text, amount!.text, "Supplies"),
  );
  await next.addTab(NEXT_OCTOBER, [HEADERS.map((h) => cell(h)), ...nextLines]);
  next.tab(NEXT_OCTOBER).tagOptions = ["Next Trip"];
  await recordLines(built, NEXT_OCTOBER, nextLines, NEXT);
  return built;
}

/** Counts the reads of the spreadsheets from now on. A read of several tabs at once is one. */
function counted({ fakes }: Built): { readonly reads: number } {
  const count = { reads: 0 };
  for (const sheet of [FINANCE, NEXT, TOOL].map((id) => fakes.sheet(id))) {
    let inside = false;
    const own = {
      listTabs: sheet.listTabs.bind(sheet),
      readCells: sheet.readCells.bind(sheet),
      readTabs: sheet.readTabs.bind(sheet),
      readValidation: sheet.readValidation.bind(sheet),
    };
    sheet.listTabs = () => (count.reads++, own.listTabs());
    sheet.readCells = (title, range) => {
      if (!inside) count.reads++;
      return own.readCells(title, range);
    };
    // The fake reads each tab by itself, all before its first await.
    sheet.readTabs = (titles) => {
      count.reads++;
      inside = true;
      const read = own.readTabs(titles);
      inside = false;
      return read;
    };
    sheet.readValidation = (title, column) => (count.reads++, own.readValidation(title, column));
  }
  return count;
}

describe("the reads of opened bank lines", () => {
  it("are the rule tabs, the Categories and the tags once, for ten lines one after the other", async () => {
    const built = await build();
    await months(built);
    const count = counted(built);
    await readLine(built, A);
    // The tool spreadsheet's four tabs in one, the Tag column's dropdown, and the finance sheet's import record.
    expect(count.reads).toBe(3);
    for (let i = 1; i < 10; i++) expect(await categoryOf(built, at(i))).toBe("Travel");
    expect(count.reads).toBe(3);
  });

  it("are as many with the import record in the tool spreadsheet", async () => {
    const built = await build();
    const [finance, tool] = [built.fakes.sheet(FINANCE), built.fakes.sheet(TOOL)];
    await tool.addTab(LEDGER_TAB, finance.tab(LEDGER_TAB).grid);
    await months(built);
    const count = counted(built);
    for (let i = 0; i < 10; i++) await readLine(built, at(i));
    expect(count.reads).toBe(3);
  });

  it("after a save are one look with the months', and none are left for the line beside them or the next one", async () => {
    const built = await build();
    await months(built);
    const { seen } = await readLine(built, A);
    expect((await post(built.app, `${linePath(A)}/category`, { seen, category: "Books" })).status).toBe(200);
    const count = counted(built);
    // The page sends both at once, the line first.
    const [line] = await Promise.all([readLine(built, A), months(built)]);
    expect(line.line.category).toBe("Books");
    const after = count.reads;
    expect([await categoryOf(built, A), await categoryOf(built, B)]).toEqual(["Books", "Travel"]);
    expect(count.reads).toBe(after);
    // Read Again asks for everything.
    typed(built, 0, "Supplies");
    await months(built);
    expect(await categoryOf(built, A)).toBe("Supplies");
    expect(count.reads).toBeGreaterThan(after + 4);
  });

  it("after a save are that same one look while the rule offer it may be worth is worked out", async () => {
    const readsAfterSave = async (isOffered: boolean): Promise<number> => {
      const built = await build();
      await months(built);
      const { seen } = await readLine(built, A);
      await post(built.app, `${linePath(A)}/category`, { seen, category: "Books" });
      // The offer waits at its first read, for as long as the page needs for the line and the months.
      const { opened, open } = gate();
      const { opened: asked, open: ask } = gate();
      const openFor = vi.spyOn(RuleOffers.prototype, "openFor").mockImplementation(async () => {
        ask();
        await opened;
        return { offer: null, why: { category: null, tag: null }, says: [] };
      });
      const offer = isOffered ? post(built.app, `${linePath(A)}/offer`, { set: ["category"] }) : null;
      if (isOffered) await asked;
      const count = counted(built);
      await Promise.all([readLine(built, A), months(built)]);
      expect(await categoryOf(built, A)).toBe("Books");
      open();
      expect((await offer)?.status ?? 200).toBe(200);
      openFor.mockRestore();
      return count.reads;
    };
    expect(await readsAfterSave(true)).toBe(await readsAfterSave(false));
  });

  it("of an offer that fails in that look are dropped with all of it", async () => {
    const built = await build();
    await months(built);
    const { seen } = await readLine(built, A);
    await post(built.app, `${linePath(A)}/category`, { seen, category: "Books" });
    const openFor = vi.spyOn(RuleOffers.prototype, "openFor").mockImplementation(async ({ sheets }) => {
      await sheets.readTabs([OCTOBER]);
      throw new Error("Sheets is down");
    });
    expect((await post(built.app, `${linePath(A)}/offer`, { set: ["category"] })).status).toBe(502);
    openFor.mockRestore();
    typed(built, 1, "Supplies");
    expect(await categoryOf(built, B)).toBe("Supplies");
  });

  it("of an offer asked for at another time are its own, and drop nothing", async () => {
    const built = await build();
    await months(built);
    await readLine(built, A);
    typed(built, 0, "Books");
    const count = counted(built);
    const res = await post(built.app, `${linePath(A)}/offer`, { set: ["category"] });
    // It goes by what the line holds now, not by what was read before.
    expect(((await res.json()) as RuleOfferAnswer).offer!.rules[0]!.category).toBe("Books");
    const own = count.reads;
    expect(own).toBeGreaterThan(4);
    await categoryOf(built, B);
    expect(count.reads).toBe(own);
  });

  // Google gives a person 60 a minute, and the admin goes through a list. What guards the write is all still here.
  it.each([
    [15, "one year's sheet", build, []],
    [19, "two years' sheets", bothYears, ["2027's listTabs"]],
  ])("are %i for one line with %s open, from its opening to the months after its save", async (all, _, app, lists) => {
    const built = await app();
    await built.fakes.sheet(TOOL).addTab(LEDGER_TAB, [LEDGER_HEADER.map((h) => cell(h))]);
    await months(built);
    const setBooks = async (on: RowSubject) => {
      const { seen } = await readLine(built, on);
      expect((await post(built.app, `${linePath(on)}/category`, { seen, category: "Books" })).status).toBe(200);
      // As the page sends them: the offer first, and the line and the months beside it.
      const offer = post(built.app, `${linePath(on)}/offer`, { set: ["category"] });
      await Promise.all([offer, readLine(built, on), months(built)]);
      expect((await offer).status).toBe(200);
      await readLine(built, on);
    };
    await setBooks(A); // Makes the log.
    const log = (await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2026"))!;
    const spreadsheets = { [FINANCE]: "finance", [NEXT]: "2027's", [TOOL]: "tool", [log]: "log" };
    const { names } = countRequests(built.fakes, spreadsheets);
    await setBooks(B);
    const reads = names.filter((name) => /^(finance|2027's|tool|log) (?!batchUpdate)/.test(name));
    const written = names.indexOf("finance batchUpdate");
    const before = reads.slice(0, names.slice(0, written).filter((name) => reads.includes(name)).length);
    expect(reads).toHaveLength(all);
    // The first request with Settings anew and the first look at the lock, the log, the check, the second look at the lock,
    // the line found again, and the compare just before the write.
    expect(before.sort()).toEqual(
      [
        ...["finance listTabs", ...lists],
        ...["finance listTabs", ...lists],
        ...Array<string>(3).fill(`finance readCells ${OCTOBER}`),
        "log contents",
        "tool overview",
        "tool readCells Run lock",
        "tool readTabs",
      ].sort(),
    );
    expect(reads.slice(before.length).sort()).toEqual(
      [
        // Each once, for the line, the months and the offer beside it.
        ...["finance listTabs", ...lists],
        ...["finance readTabs", ...lists.map(() => "2027's readTabs")],
        `finance readValidation ${OCTOBER}`,
        "tool readTabs",
        // The offer's own.
        "tool listTabs",
        `tool readCells ${SETTINGS_TAB}`,
      ].sort(),
    );
  });

  it("don't wait for a read of the months that is on its way", async () => {
    const built = await build();
    const { reached, release } = heldMonths(built);
    const reading = months(built);
    await reached;
    expect(await categoryOf(built, A)).toBe("Travel");
    release();
    await reading;
  });
});

/** The next read of the months gets its cells, then waits. */
function heldMonths({ fakes }: Built): { reached: Promise<void>; release: () => void } {
  const finance = fakes.sheet(FINANCE);
  const readTabs = finance.readTabs.bind(finance);
  const [there, go] = [gate(), gate()];
  finance.readTabs = async (titles) => {
    finance.readTabs = readTabs;
    const read = await readTabs(titles);
    there.open();
    await go.opened;
    return read;
  };
  return { reached: there.opened, release: go.open };
}

/** The finance sheet's next read of a tab, by itself or with others, gets its cells, then waits. */
function heldRead({ fakes }: Built, id = FINANCE): { reached: Promise<void>; release: () => void } {
  const sheet = fakes.sheet(id);
  const readCells = sheet.readCells.bind(sheet);
  const [there, go] = [gate(), gate()];
  sheet.readCells = async (title, range) => {
    sheet.readCells = readCells;
    const read = await readCells(title, range);
    there.open();
    await go.opened;
    return read;
  };
  return { reached: there.opened, release: go.open };
}

interface Drawn {
  lines: CellInfo[][];
  hasTag: boolean;
  tagOptions: string[];
  inTool: boolean;
  recorded: boolean;
}
const VENDORS = ["Example Books", "Example Payer", "Example Kiosk", "example books ", ""];
const drawMonth = (g: Gen): Drawn => {
  const hasTag = g.bool(0.8);
  const line = (g: Gen) => {
    const amount = `${g.pick(["", "", "plus "])}€${g.int(1, 3)}.00`;
    const category = g.pick(["", " ", "Books", "Travel", "Refunds", "Unlisted"]);
    const cells = bank(day(g.int(1, 3)), g.pick(VENDORS), amount, category, g.pick(["", "Events", "Term 1, Events"]));
    return hasTag ? cells : cells.filter((_, col) => col !== TAG);
  };
  return {
    lines: g.array(1, 12, line),
    hasTag,
    tagOptions: g.array(0, 3, (g) => g.pick(["Field Trip", "Old Tag", "Events", "A, B"])),
    inTool: g.bool(),
    recorded: g.bool(),
  };
};
/** The app with the drawn month, and with `twoYears` 2027's too: the same lines, each with the Category Supplies. */
async function drawnApp({ lines, hasTag, tagOptions, inTool, recorded }: Drawn, twoYears = false): Promise<Built> {
  const headers = hasTag ? HEADERS : HEADERS.filter((h) => h !== "Tag");
  const on = demoFakes();
  if (twoYears) {
    placeTestCopies(on.fakes.drive, PROGRAM, NEXT);
    await listSheets(on.fakes, TOOL, [2027, NEXT], [2026, FINANCE]);
  }
  const built = await lineApp({ on, headers, lines, tagOptions, recorded: false });
  if (recorded) await recordLines(built, OCTOBER, lines, inTool ? TOOL : FINANCE);
  if (!twoYears) return built;
  const next = on.fakes.sheet(NEXT);
  const nextLines = lines.map((cells) =>
    cells.map((c, col) => (col === 0 ? cell(c.text.replace("2026", "2027")) : col === CATEGORY ? cell("Supplies") : c)),
  );
  await next.addTab(NEXT_OCTOBER, [headers.map((h) => cell(h)), ...nextLines]);
  next.tab(NEXT_OCTOBER).tagOptions = ["Next Trip"];
  if (recorded) await recordLines(built, NEXT_OCTOBER, nextLines, inTool ? TOOL : NEXT);
  return built;
}

describe("a line opened from kept reads", () => {
  it("is the line a read of the sheets gives, for every line of drawn months", async () => {
    let opened = 0;
    await forAllAsync({ seed: 20261226, runs: 25 }, drawMonth, async (drawn) => {
      const built = await drawnApp(drawn);
      const keys = (await months(built)).months.flatMap((m) => m.lines.flatMap((l) => l.key ?? []));
      const { program, tool } = built.ctx.settings.lastRead()!;
      const fresh = [];
      for (const key of keys) fresh.push(await readFromSheets(built.ctx.runDeps(program), tool, key));
      const count = counted(built);
      for (const [i, key] of keys.entries()) {
        const res = await get(built.app, `/api/lines/${encodeURIComponent(key)}`);
        expect([res.status, await res.json()]).toEqual([200, fresh[i]]);
        if (i === 0) expect(count.reads).toBeLessThanOrEqual(3);
        opened++;
      }
      expect(count.reads).toBeLessThanOrEqual(3);
    });
    expect(opened).toBeGreaterThan(80);
  });
});

/** What a request answers, whatever it says. */
type Answer = { status: number; body: unknown };
const answer = async (built: Built, path: string): Promise<Answer> => {
  const res = await get(built.app, path);
  return { status: res.status, body: await res.json() };
};
const MONTHS = "/api/months";
const ORDERS = ["the line first", "the months first"] as const;
type Order = (typeof ORDERS)[number];
/** Sends the line's request and the months', in this order at the same moment, and gives the line's answer first. */
async function look(built: Built, path: string, order: Order): Promise<[line: Answer, months: Answer]> {
  if (order === "the line first") return Promise.all([answer(built, path), answer(built, MONTHS)]);
  const [months, line] = await Promise.all([answer(built, MONTHS), answer(built, path)]);
  return [line, months];
}
/** A change of the app's own that ends now. */
const changed = (built: Built): Promise<void> => built.ctx.lineReads.whileChanging(async () => {});
/** Saves Books on the line, as the page does. */
async function saveBooks(built: Built, on: RowSubject): Promise<void> {
  const { seen } = await readLine(built, on);
  expect((await post(built.app, `${linePath(on)}/category`, { seen, category: "Books" })).status).toBe(200);
}
/** The Category each of these answers shows for the line. */
function shown([line, months]: [Answer, Answer], on: RowSubject): (string | undefined)[] {
  const lines = (months.body as MonthsView).months.flatMap((m) => m.lines);
  const inMonths = lines.find((l) => l.key === bankLineKey(on))?.category;
  return [(line.body as { line: { category: string } }).line.category, inMonths];
}

describe.each(ORDERS)("the look after a change, %s", (order) => {
  it.each([
    [4, "one year's sheet open", build],
    [6, "two years' sheets open", bothYears],
  ])("takes %i reads with %s, wherever the import record is", async (all, _, app) => {
    for (const inTool of [false, true]) {
      const built = await app();
      if (inTool) await built.fakes.sheet(TOOL).addTab(LEDGER_TAB, [LEDGER_HEADER.map((h) => cell(h))]);
      await months(built);
      await saveBooks(built, A);
      const count = counted(built);
      expect(shown(await look(built, linePath(A), order), A)).toEqual(["Books", "Books"]);
      expect(count.reads).toBe(all);
    }
  });

  it.each([1, 2])(
    "answers both as reads of the sheets do, for every line of drawn months of %i years",
    async (years) => {
      let looked = 0;
      await forAllAsync({ seed: 20261227 + years, runs: 12 }, drawMonth, async (drawn) => {
        const built = await drawnApp(drawn, years === 2);
        const fresh = await months(built);
        const keys = fresh.months.flatMap((m) => m.lines.flatMap((l) => l.key ?? []));
        const { program, tool } = built.ctx.settings.lastRead()!;
        const freshLines = [];
        for (const key of keys) freshLines.push(await readFromSheets(built.ctx.runDeps(program), tool, key));
        for (const [i, key] of keys.entries()) {
          await changed(built);
          const [line, beside] = await look(built, `/api/lines/${encodeURIComponent(key)}`, order);
          expect([line, beside]).toEqual([
            { status: 200, body: freshLines[i] },
            { status: 200, body: fresh },
          ]);
          looked++;
        }
      });
      expect(looked).toBeGreaterThan(40);
    },
  );

  it("shows one moment when a cell changes between the two requests, and the change at Read Again", async () => {
    const built = await build();
    await months(built);
    await saveBooks(built, A);
    const { reached, release } = heldMonths(built);
    const [first, second] = order === "the line first" ? [linePath(A), MONTHS] : [MONTHS, linePath(A)];
    const one = answer(built, first);
    await reached;
    typed(built, 0, "Supplies");
    const other = answer(built, second);
    release();
    const [line, beside] = order === "the line first" ? [await one, await other] : [await other, await one];
    expect(shown([line, beside], A)).toEqual(["Books", "Books"]);

    const again = await answer(built, MONTHS);
    expect(shown([await answer(built, linePath(A)), again], A)).toEqual(["Supplies", "Supplies"]);
  });

  it("holds the save when the first of them began before it ended", async () => {
    const built = await build();
    await months(built);
    const { opened: go, open: finish } = gate();
    const saving = built.ctx.lineReads.whileChanging(async () => {
      await go;
      typed(built, 0, "Books");
    });
    const { reached, release } = heldRead(built);
    const [first, second] = order === "the line first" ? [linePath(A), MONTHS] : [MONTHS, linePath(A)];
    const early = answer(built, first);
    await reached;
    finish();
    await saving;
    const late = await answer(built, second);
    release();
    // The early one was asked before the write, and says what was there then.
    const [line, beside] = order === "the line first" ? [await early, late] : [late, await early];
    expect(shown([line, beside], A)).toEqual(order === "the line first" ? ["Travel", "Books"] : ["Books", "Travel"]);
    expect(shown(await look(built, linePath(A), order), A)).toEqual(["Books", "Books"]);
  });

  it("takes nothing from a request that began before the save and is answered after it", async () => {
    const built = await build();
    const { reached, release } = heldRead(built);
    const early = answer(built, order === "the line first" ? linePath(A) : MONTHS);
    await reached;
    await built.ctx.lineReads.whileChanging(async () => typed(built, 0, "Books"));
    release();
    await early;
    expect(shown(await look(built, linePath(A), order), A)).toEqual(["Books", "Books"]);
  });

  // The months do without the tool spreadsheet, and the line never does.
  it.each<[string, string, "listTabs" | "readTabs" | "readValidation", number, number]>([
    ["the list of tabs", FINANCE, "listTabs", 502, 502],
    ["the months' tabs", FINANCE, "readTabs", 502, 502],
    ["the dropdown", FINANCE, "readValidation", 502, 200],
    ["the tool spreadsheet's tabs", TOOL, "readTabs", 502, 200],
  ])("says what it always says when %s can't be read, and keeps none of it", async (_, id, method, line, beside) => {
    const built = await build();
    await months(built);
    await saveBooks(built, A);
    const sheet = built.fakes.sheet(id);
    let asked = 0;
    sheet[method] = async () => {
      asked++;
      await new Promise((resolve) => setImmediate(resolve));
      throw new Error("Sheets is down");
    };
    const answers = await look(built, linePath(A), order);
    // It isn't a tab that is gone, so nobody asks a second time.
    expect([asked, ...answers.map((a) => a.status)]).toEqual([1, line, beside]);
    expect(answers[0].body).toEqual({ error: SHEET_UNREADABLE, problemId: expect.any(String) });
    if (beside === 502) expect(answers[1].body).toMatchObject({ error: SHEET_UNREADABLE });
    else {
      const { missing } = (answers[1].body as MonthsView).items;
      expect(missing).toBe(id === TOOL ? STORED_MISSING.unreadable : null);
    }

    // The class's own again.
    Reflect.deleteProperty(sheet, method);
    typed(built, 0, "Supplies");
    expect(shown([await answer(built, linePath(A)), await answer(built, MONTHS)], A)).toEqual(["Supplies", "Supplies"]);
  });

  it("still opens the line when the Needs attention tab is gone since Settings were read", async () => {
    const built = await build();
    await months(built);
    await saveBooks(built, A);
    const tool = built.fakes.sheet(TOOL);
    tool.tabs = tool.tabs.filter((t) => t.title !== ITEMS_TAB);
    const [line, beside] = await look(built, linePath(A), order);
    expect([line, beside]).toMatchObject([
      { status: 200, body: { line: { category: "Books" }, missing: [] } },
      { status: 200, body: { items: { missing: STORED_MISSING.unreadable } } },
    ]);
  });

  it("still opens the line when another month's tab goes between the list and the read", async () => {
    const built = await build();
    const finance = built.fakes.sheet(FINANCE);
    await finance.addTab("(9) September 2026", [HEADERS.map((h) => cell(h))]);
    await months(built);
    await saveBooks(built, A);
    const listed = await finance.listTabs();
    finance.listTabs = async () => listed;
    finance.tab("(9) September 2026").title = "Renamed";
    const [line, beside] = await look(built, linePath(A), order);
    expect([line, beside]).toMatchObject([
      { status: 200, body: { line: { category: "Books" } } },
      { status: 502, body: { error: SHEET_UNREADABLE } },
    ]);
  });

  it.each<[string, (next: FakeSheets) => Promise<void>]>([
    [
      "can't be read",
      async (next) => {
        next.readTabs = () => Promise.reject(new Error("Sheets is down"));
      },
    ],
    [
      "has a month's tab that goes between the list and the read",
      async (next) => {
        const listed = await next.listTabs();
        next.listTabs = async () => listed;
        next.tab(NEXT_OCTOBER).title = "Renamed";
      },
    ],
  ])("still opens this year's line when the other year's sheet %s", async (_what, breaks) => {
    const built = await bothYears();
    await months(built);
    await saveBooks(built, A);
    await breaks(built.fakes.sheet(NEXT));
    const [line, beside] = await look(built, linePath(A), order);
    expect([line, beside]).toMatchObject([
      { status: 200, body: { line: { category: "Books" }, missing: [] } },
      { status: 502, body: { error: SHEET_UNREADABLE } },
    ]);
  });

  // The months do without the tool spreadsheet's record, and nobody does without one the finance sheet lists.
  it.each<[string, string, number]>([
    ["tool spreadsheet", TOOL, 200],
    ["finance sheet", FINANCE, 502],
  ])(
    "says what it always says when the import record is gone from the %s since it was listed",
    async (_, id, beside) => {
      const built = await build();
      const sheet = built.fakes.sheet(id);
      if (id === TOOL) await sheet.addTab(LEDGER_TAB, [LEDGER_HEADER.map((h) => cell(h))]);
      await months(built);
      await saveBooks(built, A);
      const listed = await sheet.listTabs();
      sheet.listTabs = async () => listed;
      sheet.tab(LEDGER_TAB).title = "Renamed";
      const answers = await look(built, linePath(A), order);
      expect(answers.map((a) => a.status)).toEqual([502, beside]);
      expect(answers[0].body).toEqual({ error: SHEET_UNREADABLE, problemId: expect.any(String) });
      // The items came in the same request.
      if (beside === 200) expect((answers[1].body as MonthsView).items.missing).toBeNull();
    },
  );

  it("gives the line opened once more what it read only when the line came first, and never a third time", async () => {
    const built = await build();
    await months(built);
    await saveBooks(built, A);
    await look(built, linePath(A), order);
    typed(built, 0, "Supplies");
    const count = counted(built);
    const isFirst = order === "the line first";
    expect(await categoryOf(built, A)).toBe(isFirst ? "Books" : "Supplies");
    expect(count.reads).toBe(isFirst ? 0 : 5);
    typed(built, 0, "Travel");
    expect(await categoryOf(built, A)).toBe("Travel");
  });

  it("shares nothing over a run that starts in between, while it goes and once it ended", async () => {
    const { opened: go, open: finish } = gate();
    const { opened: started, open: start } = gate();
    const run = async () => {
      start();
      await go;
      typed(built, 0, "Supplies");
    };
    const steps = async () => [{ name: "Made up", run }];
    const kind = { what: "A demo run", usesAmazon: false, steps, finished: () => "Done" };
    const built: Built = await build({ app: { runKinds: { ...RUN_KINDS, "made-up": kind } } });
    await months(built);
    await saveBooks(built, A);
    const [first, second] = order === "the line first" ? [linePath(A), MONTHS] : [MONTHS, linePath(A)];
    const ask = async (one: Promise<Answer>, other: Promise<Answer>) =>
      shown(order === "the line first" ? [await one, await other] : [await other, await one], A);
    const before = answer(built, first);
    await before;
    const { runs, runDeps, settings } = built.ctx;
    expect((await runs.start("made-up", runDeps(settings.latest()))).status).toBe(202);
    await started;
    typed(built, 0, "Travel");
    const [was, during] = order === "the line first" ? ["Books", "Travel"] : ["Travel", "Books"];
    expect(await ask(before, answer(built, second))).toEqual([was, during]);
    finish();
    while (runs.busy()) await new Promise((resolve) => setImmediate(resolve));
    expect(shown([await answer(built, linePath(A)), await answer(built, MONTHS)], A)).toEqual(["Supplies", "Supplies"]);
  });
});

describe("the look after a change", () => {
  it("reads the tool spreadsheet only once every year's months are there, so an item is never older than its line", async () => {
    const built = await bothYears();
    await months(built);
    await saveBooks(built, A);
    const { reached, release } = heldRead(built, NEXT);
    const { names } = countRequests(built.fakes, { [FINANCE]: "finance", [NEXT]: "2027's", [TOOL]: "tool" });
    const line = answer(built, linePath(A));
    await reached;
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(names.filter((name) => name.startsWith("tool"))).toEqual([]);
    release();
    expect((await line).status).toBe(200);
    expect(names.filter((name) => name.startsWith("tool"))).toEqual(["tool readTabs"]);
  });

  it.each<[string, LineApp, "before" | "since", string[]]>([
    // The tabs that are there, the one that isn't, and the list that says so.
    ["was missing when Settings were read", {}, "before", ["tool readTabs", "tool readTabs", "tool listTabs"]],
    ["is gone since, with no other tab to read", { items: null }, "since", ["tool readTabs", "tool listTabs"]],
  ])("sends no request twice for a rule tab that %s", async (_what, app, when, asked) => {
    const built = await build(app);
    const tool = built.fakes.sheet(TOOL);
    const drop = () => void (tool.tabs = tool.tabs.filter((t) => t.title !== "Tags"));
    if (when === "before") drop();
    await months(built);
    if (when === "since") drop();
    await changed(built);
    const { names } = countRequests(built.fakes, { [FINANCE]: "finance", [TOOL]: "tool" });
    expect(await readLine(built, A)).toMatchObject({ choices: null, missing: [RULES_NOT_SET_UP] });
    expect(names.filter((name) => name.startsWith("tool"))).toEqual(asked);
  });

  it("is over after two seconds: the months then ask for everything", async () => {
    const built = await build();
    await months(built);
    await saveBooks(built, A);
    await readLine(built, A);
    typed(built, 0, "Supplies");
    built.fakes.clock.advance(2_000);
    expect(shown([await answer(built, linePath(B)), await answer(built, MONTHS)], A)[1]).toBe("Supplies");
  });
});

describe("two years' lines of the same day and amount, opened one after the other", () => {
  it.each([
    ["2026's first", [A, nextYear(A), B, nextYear(B)]],
    ["2027's first", [nextYear(A), A, nextYear(B), B]],
  ])("are each its own sheet's: %s", async (_which, opened) => {
    const built = await bothYears();
    await months(built);
    const { program, tool } = built.ctx.settings.lastRead()!;
    const fresh = [];
    for (const on of opened) fresh.push(await readFromSheets(built.ctx.runDeps(program), tool, bankLineKey(on)));
    const kept = [];
    for (const on of opened) kept.push(await readLine(built, on));
    expect(kept).toEqual(fresh);
    for (const [i, { line, choices, rules }] of kept.entries()) {
      const isNext = opened[i]!.tab === NEXT_OCTOBER;
      const own = isNext ? ["Supplies", "Next Trip", "Books"] : ["Travel", "Field Trip", ""];
      const trip = choices!.tag!.choices.find((tag) => tag.endsWith("Trip"));
      expect([line.category, trip, rules!.category]).toEqual(own);
    }
  });

  it("list no year's tabs again: ten lines of each take the rules, a dropdown a year and 2027's record", async () => {
    const built = await bothYears();
    await months(built);
    const count = counted(built);
    for (let i = 0; i < 10; i++) {
      await readLine(built, at(i));
      await readLine(built, nextYear(at(i)));
    }
    // Each year's record is looked for in its own sheet, by the list the months read, and only 2027's has one.
    expect(count.reads).toBe(1 + 2 + 1);
  });

  it("are saved in their own year's sheet, and only that line shows it", async () => {
    const built = await bothYears();
    await months(built);
    await readLine(built, A);
    const { seen } = await readLine(built, nextYear(A));
    expect((await post(built.app, `${linePath(nextYear(A))}/category`, { seen, category: "Books" })).status).toBe(200);
    expect([await categoryOf(built, A), await categoryOf(built, nextYear(A))]).toEqual(["Travel", "Books"]);
  });
});

describe("a line changed in the sheet within the minute", () => {
  it("may show as it was, is never saved over, and is as it is now at the next look", async () => {
    const built = await build();
    await months(built);
    typed(built, 1, "Books");
    const { line, seen } = await readLine(built, B);
    expect(line.category).toBe("Travel");

    const res = await post(built.app, `${linePath(B)}/category`, { seen, category: "Supplies" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: LINE_CHANGED, line: { line: { category: "Books" } } });
    expect(built.fakes.sheet(FINANCE).tab(OCTOBER).grid[2]![CATEGORY]!.text).toBe("Books");
    expect(await categoryOf(built, B)).toBe("Books");
  });

  it("shows at the second look, and then every other line does too", async () => {
    const built = await build();
    await months(built);
    typed(built, 0, "Books");
    typed(built, 1, "Books");
    expect([await categoryOf(built, A), await categoryOf(built, A)]).toEqual(["Travel", "Books"]);
    expect(await categoryOf(built, B)).toBe("Books");
  });

  it("shows once the minute is over", async () => {
    const built = await build();
    await months(built);
    typed(built, 0, "Books");
    typed(built, 1, "Books");
    built.fakes.clock.advance(KEEP_READS_MS - 1);
    expect(await categoryOf(built, A)).toBe("Travel");
    built.fakes.clock.advance(1);
    expect(await categoryOf(built, B)).toBe("Books");
  });

  it("shows once the months are read again, and so does a Category that was added", async () => {
    const built = await build();
    await months(built);
    await readLine(built, A);
    typed(built, 0, "Books");
    const { grid } = built.fakes.sheet(TOOL).tab("Categories");
    grid.push(grid[0]!.map((h) => cell(h.text === "Category" ? "Games" : "")));
    await months(built);
    const { line, choices } = await readLine(built, A);
    expect([line.category, choices!.category!.choices.includes("Games")]).toEqual(["Books", true]);
  });

  it("shows once the months are read, two seconds after the line that was asked for right after a save", async () => {
    const built = await build();
    await months(built);
    const { seen } = await readLine(built, A);
    expect((await post(built.app, `${linePath(A)}/category`, { seen, category: "Books" })).status).toBe(200);
    await readLine(built, A);
    const { grid } = built.fakes.sheet(TOOL).tab("Categories");
    grid.push(grid[0]!.map((h) => cell(h.text === "Category" ? "Games" : "")));
    built.fakes.clock.advance(2_000);
    await months(built);
    expect((await readLine(built, B)).choices!.category!.choices).toContain("Games");
  });

  it("shows at once on any line, once one had something missing or was gone", async () => {
    const built = await build({ categories: [] });
    await months(built);
    expect((await readLine(built, A)).choices).toBeNull();
    const { grid } = built.fakes.sheet(TOOL).tab("Categories");
    grid.push(grid[0]!.map((h) => cell(h.text === "Category" ? "Games" : "")));
    expect((await readLine(built, B)).choices!.category!.choices).toContain("Games");

    expect((await get(built.app, linePath(subject(day(20), 444)))).status).toBe(409);
    typed(built, 2, "Books");
    expect(await categoryOf(built, C)).toBe("Books");
  });
});

describe("what drops the kept reads", () => {
  it("shows a line as it is after its save and after its undo, and the others too", async () => {
    const built = await build();
    await months(built);
    const { seen } = await readLine(built, A);
    const saved = await post(built.app, `${linePath(A)}/category`, { seen, category: "Books" });
    expect(saved.status).toBe(200);
    expect([await categoryOf(built, A), await categoryOf(built, B)]).toEqual(["Books", "Travel"]);

    const path = `/api/undo/changes/${((await saved.json()) as LineSaved).change}`;
    const { digest } = (await (await get(built.app, path)).json()) as UndoPreview;
    expect((await post(built.app, path, { digest })).status).toBe(200);
    expect(await categoryOf(built, A)).toBe("Travel");
  });

  describe("isn't a request that was told to come again with nothing begun", () => {
    const none = () => true;
    /** The months and A were read, and B is another Category in the sheet since. */
    const typedSince = async () => {
      const built = await build();
      await months(built);
      await readLine(built, A);
      typed(built, 1, "Books");
      return built;
    };

    it("so the next line still opens from them", async () => {
      const built = await typedSince();
      const count = counted(built);
      for (let i = 0; i < 3; i++) await built.ctx.lineReads.whileChanging(async () => {}, none);
      expect([await categoryOf(built, B), count.reads]).toEqual(["Travel", 0]);
    });

    it("but they stay dropped when a change ended meanwhile, or goes on", async () => {
      for (const isOver of [true, false]) {
        const built = await typedSince();
        const { open, opened } = gate();
        let other: Promise<void> | null = null;
        await built.ctx.lineReads.whileChanging(async () => {
          other = built.ctx.lineReads.whileChanging(() => (isOver ? Promise.resolve() : opened));
          if (isOver) await other;
        }, none);
        expect([isOver, await categoryOf(built, B)]).toEqual([isOver, "Books"]);
        open();
        await other;
      }
    });

    it("and when a line was opened meanwhile, which has read the sheet itself", async () => {
      const built = await typedSince();
      await built.ctx.lineReads.whileChanging(async () => expect(await categoryOf(built, B)).toBe("Books"), none);
      expect(await categoryOf(built, B)).toBe("Books");
    });
  });

  // From the app's own table of routes, so one that is added later is here too, whatever its module does.
  it("is every request that isn't a GET, by the app's own table of routes, but for those that only read", async () => {
    const { app } = await build();
    const table = app.routes.filter((r) => r.method !== "GET" && r.method !== "ALL");
    const all = [...new Set(table.map((r) => `${r.method} ${r.path.replace(/:\w+|\*/g, "made-up")}`))];
    const isOnlyRead = (route: string) => ONLY_READS.some((at) => at.test(route.replace("POST ", "")));
    // That none of them writes is app-forms.test.ts's and app-rule-offer.test.ts's.
    expect(all.filter(isOnlyRead).sort()).toEqual([
      "POST /api/forms/prepare",
      "POST /api/forms/preview",
      "POST /api/lines/made-up/offer",
      "POST /api/offers/made-up/preview",
    ]);
    const routes = all.filter((route) => !isOnlyRead(route));
    expect(routes.length).toBeGreaterThan(15);
    for (const route of routes) {
      const built = await build();
      await months(built);
      await readLine(built, A);
      typed(built, 1, "Books");
      const [method, path] = route.split(" ") as [string, string];
      await (await send(built.app, method, path)).text();
      expect([route, await categoryOf(built, B)]).toEqual([route, "Books"]);
    }
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("is a new route's %s that writes, though it fails", async (method) => {
    const built = await build({
      app: {
        routes: (app) =>
          void app.on(method, "/api/made-up", () => {
            typed(built, 1, "Books");
            throw new Error("Made up");
          }),
      },
    });
    await months(built);
    await readLine(built, A);
    expect((await send(built.app, method, "/api/made-up")).status).toBe(500);
    expect(await categoryOf(built, B)).toBe("Books");
  });

  it("is such a request also for what is read while it goes, and for a read that began before it", async () => {
    const { opened: go, open: finish } = gate();
    const { opened: started, open: start } = gate();
    const built = await build({
      app: {
        routes: (app) =>
          void app.post("/api/made-up", async (c) => {
            start();
            await go;
            typed(built, 1, "Books");
            return c.json({});
          }),
      },
    });
    const { reached, release } = heldMonths(built);
    const reading = months(built);
    await reached;
    const writing = post(built.app, "/api/made-up");
    await started;
    release();
    await reading;
    await readLine(built, A);
    finish();
    await writing;
    expect(await categoryOf(built, B)).toBe("Books");
  });

  // Sign In Now's run starts with no request, so nothing but the runs themselves can say so.
  it("is a run that no request started, while it goes and once it ended", async () => {
    const { opened: go, open: finish } = gate();
    const { opened: started, open: start } = gate();
    const steps = async () => [
      {
        name: "Made up",
        run: async () => {
          start();
          await go;
          typed(built, 3, "Books");
        },
      },
    ];
    const kind = { what: "A demo run", usesAmazon: false, steps, finished: () => "Done" };
    const built: Built = await build({ app: { runKinds: { ...RUN_KINDS, "made-up": kind } } });
    await months(built);
    await readLine(built, A);
    const { runs, runDeps, settings } = built.ctx;
    expect((await runs.start("made-up", runDeps(settings.latest()))).status).toBe(202);
    await started;
    for (const i of [1, 2]) {
      typed(built, i, "Books");
      expect(await categoryOf(built, at(i))).toBe("Books");
    }
    await months(built);
    finish();
    while (runs.busy()) await new Promise((resolve) => setImmediate(resolve));
    expect(await categoryOf(built, at(3))).toBe("Books");
  });

  it("is a run that came and went between two looks, and a read of the months from before it", async () => {
    const run = async () => typed(built, 1, "Books");
    const steps = async () => [{ name: "Made up", run }];
    const kind = { what: "A demo run", usesAmazon: false, steps, finished: () => "Done" };
    const built: Built = await build({ app: { runKinds: { ...RUN_KINDS, "made-up": kind } } });
    const { reached, release } = heldMonths(built);
    const reading = months(built);
    await reached;
    const { runs, runDeps, settings } = built.ctx;
    expect((await runs.start("made-up", runDeps(settings.latest()))).status).toBe(202);
    while (runs.busy()) await new Promise((resolve) => setImmediate(resolve));
    release();
    await reading;
    expect(await categoryOf(built, B)).toBe("Books");
  });

  // A request that failed drops one program's ports, and another Google account that signs in drops them all.
  it.each(["dropPorts", "dropAllPorts"] as const)("is the app's own %s", async (drop) => {
    const built = await build();
    await months(built);
    await readLine(built, A);
    typed(built, 1, "Books");
    built.ctx[drop](built.ctx.settings.latest());
    expect(await categoryOf(built, B)).toBe("Books");
  });

  it("is a read that failed", async () => {
    const built = await build();
    await months(built);
    const finance = built.fakes.sheet(FINANCE);
    const readValidation = finance.readValidation.bind(finance);
    finance.readValidation = () => Promise.reject(new Error("Sheets is down"));
    expect((await get(built.app, linePath(A))).status).toBe(502);
    finance.readValidation = readValidation;
    typed(built, 1, "Books");
    expect(await categoryOf(built, B)).toBe("Books");
  });
});

describe("LineReads by itself", () => {
  const target = (id: string) => ({ id, isProduction: false, label: "demo" });
  const world = () => {
    const sheet = new FakeSheets();
    void sheet.addTab(OCTOBER, [HEADERS.map((h) => cell(h)), ...LINES()]);
    let now = 1_000_000;
    const ports: Pick<Ports, "openSheets" | "now"> = { openSheets: async () => sheet, now: () => new Date(now) };
    const reads = new LineReads({ busy: () => false, view: () => null }, () => TOOL);
    let n = 0;
    /** Reads the month's tab for another line, and says whether Google was asked. */
    const asks = async (program = PROGRAM, id = FINANCE): Promise<boolean> => {
      const before = sheet.reads.get(OCTOBER) ?? 0;
      const sheets = await reads.forLine(program, { state: "none" }, `line ${n++}`)(ports).openSheets(target(id));
      await sheets.readCells(OCTOBER);
      return sheet.reads.get(OCTOBER) !== before;
    };
    return { asks, moveClock: (ms: number) => void (now += ms) };
  };

  it.each<[string, Program, string]>([
    ["another spreadsheet", PROGRAM, "another-sheet"],
    ["a program from other Settings", { ...PROGRAM }, FINANCE],
  ])("shares nothing with %s", async (_what, program, id) => {
    const { asks } = world();
    expect([await asks(), await asks()]).toEqual([true, false]);
    expect(await asks(program, id)).toBe(true);
  });

  it("keeps nothing past a minute, nor once this Mac's clock was set back", async () => {
    const { asks, moveClock } = world();
    expect([await asks(), await asks()]).toEqual([true, false]);
    moveClock(-3_600_000);
    expect([await asks(), await asks()]).toEqual([true, false]);
    moveClock(KEEP_READS_MS);
    expect(await asks()).toBe(true);
  });

  it("never puts the months' answer over what a line asked Google for later", async () => {
    const kept = new KeptReads();
    const sheet = new FakeSheets();
    await sheet.addTab(OCTOBER, [[cell("Before")]]);
    const { opened, open } = gate();
    const slow = {
      listTabs: () => sheet.listTabs(),
      readCells: (title: string) => sheet.readCells(title),
      readValidation: (title: string) => sheet.readValidation(title),
      readTabs: async (titles: readonly string[]) => {
        const read = await sheet.readTabs(titles);
        await opened;
        return read;
      },
    };
    const text = async (at: number) => (await kept.of(sheet, FINANCE, () => at).readCells(OCTOBER))[0]![0]!.text;
    const reading = kept.from(slow, FINANCE, () => 1_000).readTabs([OCTOBER]);
    sheet.tab(OCTOBER).grid[0]![0] = cell("After");
    expect(await text(1_001)).toBe("After");
    open();
    await reading;
    expect(await text(1_002)).toBe("After");
  });

  it("gives the caller its own ports back while nothing may be kept", () => {
    const reads = new LineReads({ busy: () => true, view: () => null }, () => TOOL);
    const { fakes } = demoFakes();
    expect(reads.forLine(PROGRAM, { state: "none" }, bankLineKey(A))(fakes)).toBe(fakes);
    expect(reads.forMonths(PROGRAM, { state: "none" })(fakes)).toBe(fakes);
  });
});
