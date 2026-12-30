// Finishing an import that stopped between its bank lines and their record lines: at every write it can stop at, with the
// sheet as it was left or changed by hand since, and with other imports before and after. Then the same file is imported
// again. Each line of the file must be in the sheet once and in the record once, or nothing is written and support is
// called. A line too many in the record is the worst there is: it hides a bank line, and nothing says so.
// Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { historyChanges } from "../src/shared/undo/history";
import type { CellInfo } from "../src/shared/sheet-cells";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { DEMO_PROGRAM, logRows } from "./helpers/log-rows";
import { forAllAsync, type Gen } from "./helpers/property";
import {
  ALIASES,
  at,
  booked,
  DEC,
  everything,
  file,
  FINANCE,
  finish,
  type Finished,
  grouped,
  gridOf,
  importFile,
  importFromCommandLine,
  JAN,
  planned,
  readLogs,
  recordLines,
  rowsIn,
  session,
  SOURCE,
  typed,
  type World,
  world,
  type Year,
  YEARS,
} from "./helpers/stopped-import";

/** Three lines of 2026 and two of 2027, newest first. */
const YEAR_END = file(
  booked("04.01.2027", "BAKER", 7),
  booked("01.01.2027", "KIOSK", 5),
  booked("31.12.2026", "KIOSK", 5),
  booked("31.12.2026", "GROCER", 20),
  booked("30.12.2026", "BAKER", 7),
);
const DECEMBER_ROWS = ["30.12.2026 BAKER €7.00", "31.12.2026 GROCER €20.00", "31.12.2026 KIOSK €5.00"];
const JANUARY_ROWS = ["01.01.2027 KIOSK €5.00", "04.01.2027 BAKER €7.00"];
/** The rows are in, and their record lines aren't. */
const NO_RECORD = { at: 4, applied: false };
/** The rows were logged, and never written. */
const NO_ROWS = { at: 2, applied: false };

const partsOf = ({ parts }: Finished) => parts.map((p) => `${p.tab}: ${p.rows}, ${p.outcome}`);
const refusal = ({ plan }: Finished) => (plan.kind === "refused" ? plan.refusal : plan.kind);
const fatals = (results: { fatal: string | null }[]) => results.map((r) => r.fatal);

/** The finish is refused with this, and neither a sheet nor the log gets anything from it. */
async function refuses(w: World, why: string): Promise<void> {
  const [before, log] = [everything(w), (await logRows(w.fakes, w.toolFolder, 2027)).length];
  expect(refusal(await finish(w, at(8)))).toBe(why);
  expect(everything(w)).toEqual(before);
  // Its own `run started`.
  expect(await logRows(w.fakes, w.toolFolder, 2027)).toHaveLength(log + 1);
}

/** 2026's sheet has a month, but not December, nor has the record a line of it: an import has to make the tab. */
async function worldWithoutDecember(): Promise<World> {
  const w = await world();
  w.sheets[2026].tabs = w.sheets[2026].tabs.filter((t) => t.title !== DEC);
  await w.sheets[2026].addMonth("(10) October 2026");
  w.toolSheet.tab(LEDGER_TAB).grid.splice(4, 1);
  return w;
}

/** The file goes in once more, and then each of its lines is in the sheet once and in the record once. */
async function goesIn(w: World, now: Date, text = YEAR_END, wanted = [DECEMBER_ROWS, JANUARY_ROWS]): Promise<void> {
  const again = await importFile(w, now, text);
  expect(again.map((r) => [r.fatal, r.problems])).toEqual([
    [null, []],
    [null, []],
  ]);
  expect(YEARS.map((year) => rowsIn(w, year))).toEqual(wanted);
  const prints = recordLines(w).map((l) => l[0]);
  expect(prints).toHaveLength(wanted.flat().length);
}

// ---------------------------------------------------------------------------------------------------------------

const NOTHING: string[] = [];
const ADD_DEC = [`${DEC}: 3, lines added`];
const LOST_DEC = [`${DEC}: 3, never landed`];
const ADD_JAN = [`${JAN}: 2, lines added`];
const LOST_JAN = [`${JAN}: 2, never landed`];

/** The write the import stopped at, whether it was applied, and what finishing does. */
const STOPS = [
  [1, false, NOTHING],
  [1, true, LOST_DEC],
  [2, false, LOST_DEC],
  [2, true, ADD_DEC],
  [3, false, ADD_DEC],
  [3, true, ADD_DEC],
  [4, false, ADD_DEC],
  [4, true, NOTHING],
  [5, false, NOTHING],
  [5, true, LOST_JAN],
  [6, false, LOST_JAN],
  [6, true, ADD_JAN],
  [7, false, ADD_JAN],
  [7, true, ADD_JAN],
  [8, false, ADD_JAN],
  [8, true, NOTHING],
] as const;

describe("an import of two years, stopped at each write, finished, then imported again", () => {
  it.each(STOPS)("write %i, applied %s: %j", async (nth, applied, parts) => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: { at: nth, applied } });
    const finance = structuredClone([w.sheets[2026].tabs, w.sheets[2027].tabs]);

    const done = await finish(w, at(2));
    expect([partsOf(done), done.ended]).toEqual([parts, parts.length === 0 ? null : "done"]);
    // No finance cell changes, and there is nothing left to finish.
    expect([w.sheets[2026].tabs, w.sheets[2027].tabs]).toEqual(finance);
    expect((await planned(w, at(3))).kind).toBe("nothing");

    await goesIn(w, at(4));
  });

  it.each([
    [1, false],
    [1, true],
    [2, false],
    [2, true],
  ])("a finish that stops at its own write %i, applied %s, is started again", async (nth, applied) => {
    for (const stop of [NO_RECORD, NO_ROWS]) {
      const w = await world();
      await importFile(w, at(1), YEAR_END, { stop });
      const first = await finish(w, at(2), { stop: { at: nth, applied } });
      // Rows that never landed take one write only.
      expect(first.ended).toBe(stop === NO_ROWS && nth === 2 ? "done" : "failed");
      await finish(w, at(3));
      expect((await planned(w, at(4))).kind).toBe("nothing");
      await goesIn(w, at(5));
    }
  });

  it("stops again on the second try, and is finished again", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_ROWS });
    expect(partsOf(await finish(w, at(2)))).toEqual(LOST_DEC);
    // The file is in Drive already, so only the first try's change has its upload.
    await importFile(w, at(3), YEAR_END, { stop: NO_RECORD });
    expect(w.fakes.drive.uploads).toHaveLength(1);
    expect(partsOf(await finish(w, at(4)))).toEqual(ADD_DEC);
    await goesIn(w, at(5));
  });

  it("finishes in the new year what stopped on New Year's Eve", async () => {
    const eve = new Date("2026-12-31T09:00:00.000Z");
    const w = await world(eve);
    await importFile(w, eve, YEAR_END, { stop: NO_RECORD });
    expect(partsOf(await finish(w, at(2)))).toEqual(ADD_DEC);
    await goesIn(w, at(3));
  });
});

describe("what it adds", () => {
  it("is cell for cell what the import would have added, also when the vendor rules changed since", async () => {
    const vendor = (name: string) => ({ ...ALIASES, vendors: [{ match: "GROCER", vendor: name }] });
    const whole = await world();
    await importFile(whole, at(1), YEAR_END, { aliases: vendor("The Grocer") });
    const w = await world();
    await importFile(w, at(1), YEAR_END, { aliases: vendor("The Grocer"), stop: { at: 8, applied: false } });
    expect(recordLines(w)).toHaveLength(3);
    // The rule that gave the vendor is still there; another one is new.
    const now = vendor("The Grocer");
    now.vendors.push({ match: "BAKER", vendor: "The Baker" });
    await finish(w, at(2), { over: { aliases: async () => now } });
    expect(w.toolSheet.tab(LEDGER_TAB).grid).toEqual(whole.toolSheet.tab(LEDGER_TAB).grid);
    expect(recordLines(w).map((l) => l[3])).toContain("The Grocer");
    expect(new Set(recordLines(w).map((l) => l.at(-1)))).toEqual(new Set(["28.12.2026 09:12:05"]));
  });

  it("is one append for both years when neither has its lines, and one row in the log", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END);
    // Somebody took the import's lines out of the record.
    w.toolSheet.tab(LEDGER_TAB).grid.splice(5);
    const from = w.toolSheet.batches.length;
    expect(partsOf(await finish(w, at(2)))).toEqual([...ADD_DEC, ...ADD_JAN]);
    expect(w.toolSheet.batches.slice(from).map((b) => b.map((r) => r.appendCells?.rows?.length))).toEqual([[5]]);
    const rows = (await logRows(w.fakes, w.toolFolder, 2027)).filter((r) => r.Why!.startsWith("Finished"));
    expect(rows).toMatchObject([
      {
        Why: `Finished a stopped import: ${SOURCE}, Imported at ${at(1).toISOString()}`,
        Kind: "row added",
        Where: "Tool spreadsheet",
        Tab: LEDGER_TAB,
        "New value": "5 lines",
        Masked: "",
        Undoes: "",
      },
    ]);
  });

  it("a plan writes nothing and logs nothing", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_RECORD });
    const before = everything(w);
    const written = w.fakes.spreadsheets.journal.length;
    expect(await planned(w, at(2))).toMatchObject({
      kind: "ready",
      imports: [{ source: SOURCE, importedAt: at(1).toISOString() }],
    });
    expect(everything(w)).toEqual(before);
    // The run's own `run started`.
    expect(w.fakes.spreadsheets.journal).toHaveLength(written + 1);
  });
});

describe("the sheet changed by hand in between", () => {
  /** 2026's rows are in and unrecorded, and somebody changes the tab. */
  async function changed(change: (rows: ReturnType<typeof gridOf>) => void, text = YEAR_END): Promise<World> {
    const w = await world();
    await importFile(w, at(1), text, { stop: NO_RECORD });
    change(gridOf(w, 2026));
    return w;
  }

  it("a Category, a note, a vendor and a line below change nothing", async () => {
    const w = await changed((rows) => {
      rows[2]![3] = cell("Groceries");
      rows[2]![4] = cell("a note");
      rows[3]![1] = cell("Another name");
      rows.push(typed("02.12.2026", "€1.00"));
    });
    expect(partsOf(await finish(w, at(2)))).toEqual(ADD_DEC);
    await importFile(w, at(3), YEAR_END);
    expect(rowsIn(w, 2026)).toHaveLength(3);
    expect(recordLines(w)).toHaveLength(5);
  });

  it.each<[string, (rows: ReturnType<typeof gridOf>) => void]>([
    ["an amount", (rows) => void (rows[2]![2] = cell("€7.50"))],
    ["a date", (rows) => void (rows[2]![0] = cell("29.12.2026"))],
    ["a sorted tab", (rows) => void rows.splice(1, 4, rows[4]!, rows[3]!, rows[2]!, rows[1]!)],
    ["a line added above", (rows) => void rows.splice(1, 0, typed("02.12.2026", "€1.00"))],
    ["the line above taken out", (rows) => void rows.splice(1, 1)],
    ["one of its rows taken out", (rows) => void rows.splice(4, 1)],
    ["no Amount column any more", (rows) => void (rows[0]![2] = cell("Total"))],
  ])("%s: nothing is written", async (_, change) => {
    await refuses(await changed(change), "rows-unsure");
  });

  it.each([
    ["vendor", 1, "Other"],
    ["amount", 2, "€7.50"],
    ["date", 0, "29.12.2026"],
  ])("the only row's %s: nothing is written, since the row may be another's, or this one's", async (_, col, text) => {
    const one = file(booked("30.12.2026", "BAKER", 7));
    await refuses(await changed((rows) => void (rows[2]![col] = cell(text)), one), "rows-unsure");
    // The same once the row has moved.
    const moved = (rows: ReturnType<typeof gridOf>) => {
      rows[2]![col] = cell(text);
      rows.splice(1, 0, typed("02.12.2026", "€1.00"));
    };
    await refuses(await changed(moved, one), "rows-unsure");
  });

  it("a line typed in a month whose rows never landed: nothing is written, since no record line accounts for it", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_ROWS });
    gridOf(w, 2026).push(typed("02.12.2026", "€1.00"));
    await refuses(w, "rows-unsure");
  });

  it("another day's payment to the same vendor, which the record has: the row that never landed is let go", async () => {
    const w = await world();
    await importFile(w, at(1), file(booked("29.12.2026", "BAKER", 7)));
    await importFile(w, at(2), file(booked("30.12.2026", "BAKER", 7)), { stop: NO_ROWS });
    expect(partsOf(await finish(w, at(3)))).toEqual([`${DEC}: 1, never landed`]);
  });

  const BAKER = file(booked("30.12.2026", "BAKER", 7));
  it.each<[string, (row: ReturnType<typeof typed>) => void]>([
    ["amount and vendor", (r) => void ([r[1], r[2]] = [cell("Bakery Ltd"), cell("€7.50")])],
    ["date and vendor", (r) => void ([r[0], r[1]] = [cell("29.12.2026"), cell("Bakery Ltd")])],
    ["date and amount", (r) => void ([r[0], r[2]] = [cell("29.12.2026"), cell("€7.50")])],
    ["all three", (r) => void r.splice(0, 3, cell("29.12.2026"), cell("Bakery Ltd"), cell("€7.50"))],
  ])("%s of its only row corrected, where it is or moved: nothing is written", async (_, edit) => {
    await refuses(await changed((rows) => edit(rows[2]!), BAKER), "rows-unsure");
    const moved = (rows: ReturnType<typeof gridOf>) => {
      edit(rows[2]!);
      rows.splice(1, 1);
    };
    await refuses(await changed(moved, BAKER), "rows-unsure");
  });

  it.each<[string, (rows: ReturnType<typeof gridOf>) => void]>([
    ["that line redated", (rows) => void (rows[2]![0] = cell("28.12.2026"))],
    ["that line taken out", (rows) => void rows.splice(2, 1)],
  ])("its row corrected to another line's day and amount, and %s: nothing is written", async (_, other) => {
    const w = await world();
    await importFile(w, at(1), file(booked("29.12.2026", "KIOSK", 7)));
    await importFile(w, at(2), BAKER, { stop: NO_RECORD });
    gridOf(w, 2026)[3]![0] = cell("29.12.2026");
    other(gridOf(w, 2026));
    await refuses(w, "rows-unsure");
  });

  it("another line of its day and amount taken out just above it: nothing is written", async () => {
    const w = await world();
    await importFile(w, at(1), file(booked("30.12.2026", "KIOSK", 7)));
    await importFile(w, at(2), BAKER, { stop: NO_RECORD });
    gridOf(w, 2026).splice(2, 1);
    await refuses(w, "rows-unsure");
  });

  it("the line that looks just like it taken out: nothing is written, since the one left may be either", async () => {
    const w = await world();
    await importFile(w, at(1), BAKER);
    await importFile(w, at(2), file(booked("30.12.2026", "BAKER", 7, "17:00:00")), { stop: NO_RECORD });
    gridOf(w, 2026).splice(2, 1);
    await refuses(w, "rows-unsure");
  });

  it.each(["December 2026", `${DEC} `, `Copy of ${DEC}`, "(11) November 2026"])(
    "a month tab the import made, called %j now: nothing is written",
    async (title) => {
      const w = await worldWithoutDecember();
      await importFile(w, at(1), YEAR_END, { stop: NO_RECORD });
      w.sheets[2026].tab(DEC).title = title;
      await refuses(w, "rows-unsure");
    },
  );

  it("a row moved to another month's tab: nothing is written", async () => {
    const w = await world();
    await w.sheets[2026].addMonth("(11) November 2026");
    await importFile(w, at(1), BAKER, { stop: NO_RECORD });
    w.sheets[2026].tab("(11) November 2026").grid.push(...gridOf(w, 2026).splice(2, 1));
    await refuses(w, "rows-unsure");
  });

  it.each<[string, (w: World, take: () => CellInfo[]) => Promise<unknown> | unknown]>([
    ["the tab sorted with its header", (w) => gridOf(w, 2026).push(gridOf(w, 2026).shift()!)],
    ["its row dragged above the header", (w, take) => gridOf(w, 2026).unshift(take())],
    [
      "its row dragged above the header without its date",
      (w, take) => gridOf(w, 2026).unshift([cell(""), ...take().slice(1)]),
    ],
    [
      "its row moved to another month and dated there",
      async (w, take) => {
        await w.sheets[2026].addMonth("(11) November 2026", [take()]);
        w.sheets[2026].tab("(11) November 2026").grid[1]![0] = cell("30.11.2026");
      },
    ],
    [
      "its row moved to the Cash tab, which has no header, with another vendor",
      async (w, take) => {
        await w.sheets[2026].addTab("Cash", [typed("01.12.2026", "€50.00", "ATM"), take()]);
        w.sheets[2026].tab("Cash").grid[1]![1] = cell("Bakery");
      },
    ],
    ["its row moved to the other year's sheet", (w, take) => gridOf(w, 2027).push(take())],
    [
      "its row moved to the other year's sheet and dated there",
      (w, take) => {
        gridOf(w, 2027).push(take());
        gridOf(w, 2027)[1]![0] = cell("04.01.2027");
      },
    ],
    [
      "its row moved to the Cash tab with another amount",
      async (w, take) => {
        await w.sheets[2026].addTab("Cash", [take()]);
        w.sheets[2026].tab("Cash").grid[0]![2] = cell("€7.50");
      },
    ],
    // The same payment twice in a month whose record has it once.
    [
      "its row beside one like it that the record has, in another month",
      async (w, take) => {
        const like = typed("30.11.2026", "€7.00", "BAKER");
        await w.sheets[2026].addMonth("(11) November 2026", [like, take()]);
        w.sheets[2026].tab("(11) November 2026").grid[2]![0] = cell("30.11.2026");
        const line = structuredClone(w.toolSheet.tab(LEDGER_TAB).grid[4]!);
        line.splice(1, 4, cell("30.11.2026"), cell("-7"), cell("BAKER"), cell("(11) November 2026"));
        w.toolSheet.tab(LEDGER_TAB).grid.push(line);
      },
    ],
  ])("%s: nothing is written", async (_, hand) => {
    const w = await changed(() => {}, BAKER);
    await hand(w, () => gridOf(w, 2026).splice(2, 1)[0]!);
    await refuses(w, "rows-unsure");
  });

  it("a payment of another day and vendor, whatever the tab it is in: the rows are let go", async () => {
    const w = await world();
    await importFile(w, at(1), BAKER, { stop: NO_ROWS });
    await w.sheets[2026].addTab("Cash", [typed("30.12.2026", "€50.00", "ATM"), typed("02.12.2026", "€7.00", "Market")]);
    await w.sheets[2026].addMonth("(11) November 2026", [typed("30.11.2026", "€8.00", "BAKER")]);
    gridOf(w, 2026).unshift([cell("December"), cell("€7.00")]);
    expect(partsOf(await finish(w, at(2)))).toEqual([`${DEC}: 1, never landed`]);
  });

  it.each([NO_RECORD, NO_ROWS])(
    "a record line of the month with a date or an amount that can't be read, stopped at %j: nothing is written",
    async (stop) => {
      for (const [col, text] of [
        [1, "Dec 1"],
        [2, "three"],
      ] as const) {
        const w = await world();
        await importFile(w, at(1), BAKER, { stop });
        w.toolSheet.tab(LEDGER_TAB).grid[4]![col] = cell(text);
        await refuses(w, "rows-unsure");
      }
    },
  );

  it("a vendor with an account number in it is the same vendor in the log without", async () => {
    const vendor = "Baker DE00123456780000000000";
    const w = await world();
    const aliases = { ...ALIASES, vendors: [{ match: "BAKER", vendor }] };
    await importFile(w, at(1), BAKER, { stop: NO_RECORD, aliases });
    expect(gridOf(w, 2026)[2]![1]!.text).toBe(vendor);
    const done = await finish(w, at(2), { over: { aliases: async () => aliases } });
    expect(partsOf(done)).toEqual([`${DEC}: 1, lines added`]);
    expect(recordLines(w)[0]![3]).toBe("Baker …");
  });

  it("all of its rows taken out of one month, while the next has them: they did land, so nothing is written", async () => {
    const NOV = "(11) November 2026";
    const w = await world();
    await w.sheets[2026].addMonth(NOV);
    w.toolSheet.tab(LEDGER_TAB).grid[0]![1] = cell("01.11.2026");
    const text = file(booked("30.12.2026", "BAKER", 7), booked("30.11.2026", "KIOSK", 5));
    await importFile(w, at(1), text, { stop: NO_RECORD });
    w.sheets[2026].tab(NOV).grid.splice(1);
    await refuses(w, "rows-unsure");
  });

  it("the month tab renamed: nothing is written, though none of the rows is found", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_RECORD });
    w.sheets[2026].tab(DEC).title = "December, old";
    await refuses(w, "rows-unsure");
  });

  it("a month tab the import was to make isn't there: its rows never landed", async () => {
    const w = await worldWithoutDecember();
    await importFile(w, at(1), YEAR_END, { stop: NO_ROWS });
    expect(partsOf(await finish(w, at(2)))).toEqual(LOST_DEC);
    await importFile(w, at(3), YEAR_END);
    expect(rowsIn(w, 2026)).toEqual(DECEMBER_ROWS);
  });

  it("a payment typed where a row that never landed looks to be: nothing is written", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_ROWS });
    gridOf(w, 2026).push(typed("30.12.2026", "€7.00"));
    await refuses(w, "rows-unsure");
  });
});

describe("two lines that look the same", () => {
  const TWINS = file(booked("30.12.2026", "BAKER", 7), booked("30.12.2026", "BAKER", 7));
  const ROWS = ["30.12.2026 BAKER €7.00", "30.12.2026 BAKER €7.00"];

  it.each([NO_RECORD, NO_ROWS])("in one file, stopped at %j", async (stop) => {
    const w = await world();
    await importFile(w, at(1), TWINS, { stop });
    expect((await finish(w, at(2))).ended).toBe("done");
    await goesIn(w, at(3), TWINS, [ROWS, []]);
  });

  it("the first one imported before: its fingerprint is in the record under another time, so nothing is written", async () => {
    const w = await world();
    await importFile(w, at(1), file(booked("30.12.2026", "BAKER", 7)));
    await importFile(w, at(2), TWINS, { stop: NO_RECORD });
    await refuses(w, "line-in-record");
  });

  it("the first one imported before, the second never landed: nothing is written, since the row may be either", async () => {
    const w = await world();
    await importFile(w, at(1), file(booked("30.12.2026", "BAKER", 7)));
    await importFile(w, at(2), TWINS, { stop: NO_ROWS });
    await refuses(w, "rows-unsure");
  });

  // The place shows the date, the amount and the vendor it should, but of another payment.
  it("another payment of that day and amount moved to the place of one that never landed: nothing is written", async () => {
    const w = await world();
    await importFile(w, at(1), file(booked("30.12.2026", "BAKER", 7)));
    const second = file(booked("30.12.2026", "BAKER", 7, "17:00:00"), booked("30.12.2026", "BAKER", 7));
    await importFile(w, at(2), second, { stop: NO_ROWS });
    gridOf(w, 2026).splice(1, 0, typed("02.12.2026", "€1.00"));
    await refuses(w, "rows-unsure");
  });
});

describe("another import in the same logs", () => {
  const OTHER = file(booked("29.12.2026", "CHEMIST", 9), booked("28.12.2026", "CHEMIST", 8));

  it("one that ran after it is left as it is", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_RECORD });
    await importFromCommandLine(w, at(2), OTHER);
    const theirs = recordLines(w);
    expect(partsOf(await finish(w, at(3)))).toEqual(ADD_DEC);
    expect(recordLines(w).slice(0, 2)).toEqual(theirs);
    await importFile(w, at(4), YEAR_END);
    expect([rowsIn(w, 2026).length, rowsIn(w, 2027).length, recordLines(w).length]).toEqual([5, 2, 7]);
  });

  it("a command-line import that failed and was run again gets no second line in the record", async () => {
    const w = await world();
    expect((await importFromCommandLine(w, at(1), OTHER, { stop: NO_ROWS })).fatal).toMatch(/nothing was applied/);
    expect((await importFromCommandLine(w, at(2), OTHER)).fatal).toBeNull();
    // Nor is it let go: the rows may be either's.
    await refuses(w, "rows-unsure");
    expect(recordLines(w)).toHaveLength(2);
  });

  it("a command-line import whose rows are there and whose lines nobody copied gets none here either", async () => {
    const w = await world();
    await importFromCommandLine(w, at(1), OTHER, { copied: false });
    w.sheets[2026].tabs = w.sheets[2026].tabs.filter((t) => t.title !== LEDGER_TAB);
    await refuses(w, "rows-unsure");
  });

  it("one that later wrote the same line to the same row: nothing is written, since the row may be either's", async () => {
    const w = await world();
    const lines = file(booked("30.12.2026", "BAKER", 7));
    await importFile(w, at(1), lines, { stop: NO_ROWS });
    await importFromCommandLine(w, at(2), lines);
    await refuses(w, "rows-unsure");
  });

  it("one that later wrote other lines to the same rows: the earlier one's are let go", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_ROWS });
    await importFromCommandLine(w, at(2), OTHER);
    expect(partsOf(await finish(w, at(3)))).toEqual(LOST_DEC);
    await importFile(w, at(4), YEAR_END);
    expect([rowsIn(w, 2026).length, recordLines(w).length]).toEqual([5, 7]);
  });

  it("one that later wrote a payment like it to the same row: no line is added for it, whatever else looks like it", async () => {
    const w = await world();
    await importFile(w, at(1), file(booked("30.12.2026", "BAKER", 7)), { stop: NO_ROWS });
    await importFromCommandLine(w, at(2), file(booked("30.12.2026", "BAKER", 7, "17:00:00")));
    gridOf(w, 2026).push(typed("30.12.2026", "€7.00"));
    await refuses(w, "rows-unsure");
  });

  it("two that stopped are finished together, or neither is", async () => {
    const both = async () => {
      const w = await world();
      await importFile(w, at(1), YEAR_END, { stop: NO_RECORD });
      await importFromCommandLine(w, at(2), OTHER, { stop: NO_ROWS });
      return w;
    };
    const w = await both();
    expect(partsOf(await finish(w, at(3)))).toEqual([...ADD_DEC, `${DEC}: 2, never landed`]);
    expect((await planned(w, at(4))).kind).toBe("nothing");

    const unsure = await both();
    gridOf(unsure, 2026).push(typed("29.12.2026", "€9.00"));
    await refuses(unsure, "rows-unsure");
  });
});

describe("the two years of a file", () => {
  it("a year that never landed is let go without the finished one looking undone", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: { at: 6, applied: false } });
    expect(partsOf(await finish(w, at(2)))).toEqual(LOST_JAN);

    const groups = await grouped(w);
    const imported = [...groups.changes.values()].find((c) => c.why.startsWith("Imported"))!;
    expect(new Set(imported.rows.map((r) => r.tab))).toContain(DEC);
    expect([imported.undoneBy, imported.keptBy, imported.undoneWhole]).toEqual([[], [], false]);
    const program = DEMO_PROGRAM;
    const [, finishing] = groups.runs;
    expect(historyChanges(groups, finishing!.id, { program, going: null })).toMatchObject({
      entry: { tags: expect.not.arrayContaining(["Undo"]) },
      lines: [
        {
          what: `A stopped import's rows never reached ${JAN}`,
          why: `A stopped import's rows never reached ${JAN}`,
          noUndo: "A bank import can't be undone yet. Call support.",
        },
      ],
    });
    expect(recordLines(w)).toHaveLength(3);
    await goesIn(w, at(3));
  });

  it("only the year that isn't finished needs its finance sheet", async () => {
    const stopped = async (nth: number) => {
      const w = await world();
      await importFile(w, at(1), YEAR_END, { stop: { at: nth, applied: false } });
      return w;
    };
    const of2027 = (w: World) => ({ financeSheets: [{ year: 2027, sheets: w.sheets[2027] }] });
    const second = await stopped(8);
    expect(await planned(second, at(2), of2027(second))).toMatchObject({ kind: "ready" });
    const first = await stopped(4);
    expect(await planned(first, at(2), of2027(first))).toEqual({ kind: "refused", refusal: "sheet-not-open" });
  });

  it("one sheet that nothing names a year for is every year's", async () => {
    const w = await world();
    await importFile(w, at(1), file(booked("30.12.2026", "BAKER", 7)), { stop: NO_RECORD });
    const only = { year: null, sheets: w.sheets[2026] };
    expect(await planned(w, at(2), { financeSheets: [only] })).toMatchObject({ kind: "ready" });
    const two = [only, { year: null, sheets: w.sheets[2027] }];
    expect(await planned(w, at(2), { financeSheets: two })).toMatchObject({ refusal: "sheet-not-open" });
  });

  it("one sheet that nothing names a year for, with no month of the import's year, isn't the one it wrote to", async () => {
    // The import made December's tab, so a sheet without that tab alone can't tell whether its rows landed.
    const only = (sheets: World["sheets"][Year]) => ({ financeSheets: [{ year: null, sheets }] });
    const lines = file(booked("30.12.2026", "BAKER", 7));
    for (const stop of [NO_RECORD, NO_ROWS]) {
      const w = await worldWithoutDecember();
      await importFile(w, at(1), lines, { stop });
      expect(await planned(w, at(2), only(w.sheets[2027]))).toEqual({ kind: "refused", refusal: "sheet-not-open" });
      expect(await planned(w, at(2), only(w.sheets[2026]))).toMatchObject({ kind: "ready" });
    }
  });

  it("one sheet that nothing names a year for, which kept a month of the year before, isn't the one it wrote to", async () => {
    // A copy tidied by hand: the import made December's tab in the old sheet, and the new one still has an October.
    const only = (sheets: World["sheets"][Year]) => ({ financeSheets: [{ year: null, sheets }] });
    const NOT_OPEN = { kind: "refused", refusal: "sheet-not-open" };
    const OCT = "(10) October 2026";
    const lines = file(booked("30.12.2026", "BAKER", 7));

    // With a month of the new year.
    const w = await worldWithoutDecember();
    await importFile(w, at(1), lines, { stop: NO_RECORD });
    await w.sheets[2027].addMonth(OCT);
    expect(await planned(w, at(2), only(w.sheets[2027]))).toEqual(NOT_OPEN);

    // Before it has one: the record knows a November that this sheet lacks.
    const early = await worldWithoutDecember();
    await early.sheets[2026].addMonth("(11) November 2026");
    early.toolSheet.tab(LEDGER_TAB).grid[0]![1] = cell("01.11.2026");
    await importFile(early, at(1), file(booked("20.11.2026", "KIOSK", 5)));
    expect(early.toolSheet.tab(LEDGER_TAB).grid.at(-1)!.map((c) => c.text)).toContain("(11) November 2026");
    await importFile(early, at(2), lines, { stop: NO_RECORD });
    early.sheets[2027].tabs = early.sheets[2027].tabs.filter((t) => t.title !== JAN);
    await early.sheets[2027].addMonth(OCT);
    expect(await planned(early, at(3), only(early.sheets[2027]))).toEqual(NOT_OPEN);
    expect(await planned(early, at(3), only(early.sheets[2026]))).toMatchObject({ kind: "ready" });

    // The right sheet with that November renamed by hand can't be told apart either, until it has its name back.
    const nov = early.sheets[2026].tab("(11) November 2026");
    nov.title = "November (old)";
    expect(await planned(early, at(3), only(early.sheets[2026]))).toEqual(NOT_OPEN);
    nov.title = "(11) November 2026";
    expect(await planned(early, at(3), only(early.sheets[2026]))).toMatchObject({ kind: "ready" });
  });
});

describe("an import that was undone", () => {
  /** Takes a year's imported rows out again as an undo would: cleared, and logged as taking the import back. */
  async function undo(w: World, now: Date, whole = true): Promise<void> {
    const change = [...(await grouped(w)).changes.values()].find((c) => c.why.startsWith("Imported"))!;
    const s = await session(w, now);
    const { sheetId, grid } = w.sheets[2026].tab(DEC);
    const cells = grid.flatMap((r, row) =>
      row < 2 ? [] : r.flatMap((c, col) => (c.text === "" ? [] : [{ tab: DEC, row, col, seen: c.text }])),
    );
    const sheets = await s.logged.openSheets(FINANCE[2026]);
    const clear = cells.map(({ row, col }) => ({ row, col, value: { kind: "clear" as const } }));
    await s.logged.takeBack(change.id, "Undo", () => sheets.writeCells(sheetId, clear), adminOverwrite(cells));
    if (whole) await s.logged.logUndone([change.id]);
  }

  it.each([undefined, NO_RECORD])("by an undo that broke off blocks the next import, stopped at %j", async (stop) => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, stop === undefined ? {} : { stop });
    await undo(w, at(2), false);
    expect((await importFile(w, at(3), YEAR_END))[0]).toMatchObject({ refusal: "last-import-stopped", imported: [] });
    await refuses(w, "rows-unsure");
  });

  it("after it stopped has nothing to finish, and the file goes in again", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_RECORD });
    await undo(w, at(2));
    expect(rowsIn(w, 2026)).toEqual([]);
    expect((await planned(w, at(3))).kind).toBe("nothing");
    await goesIn(w, at(4));
  });

  it("with its record lines still there isn't passed over: they would keep its bank lines out for good", async () => {
    const w = await world();
    const lines = file(booked("30.12.2026", "BAKER", 7));
    await importFile(w, at(1), lines);
    await undo(w, at(2));
    expect((await importFile(w, at(3), lines))[0]).toMatchObject({ refusal: "last-import-stopped", imported: [] });
    await refuses(w, "record-differs");
  });
});

describe("a Mac asleep during its import, while the other one finishes it", () => {
  const BAKER = file(booked("30.12.2026", "BAKER", 7));
  /** The import asks for the lock before its rows, then before its record lines: this Mac has lost it by the second time. */
  async function asleep(where: "in the rows' write" | "before the record's", otherMac: (w: World) => Promise<unknown>) {
    const w = await world();
    let lost = false;
    const sleep = async () => {
      if (lost) return;
      lost = true;
      await otherMac(w);
    };
    const [sheet, tool] = [w.sheets[2026], w.toolSheet];
    if (where === "in the rows' write") {
      const batchUpdate = sheet.batchUpdate.bind(sheet);
      sheet.batchUpdate = async (requests) => {
        await sleep();
        await batchUpdate(requests);
      };
    } else {
      // The first look at the record once the rows are in is the one the import takes when it wakes.
      const readCells = tool.readCells.bind(tool);
      tool.readCells = async (title, range) => {
        if (title === LEDGER_TAB && rowsIn(w, 2026).length > 0) {
          tool.readCells = readCells;
          await sleep();
        }
        return readCells(title, range);
      };
    }
    let asked = 0;
    const shouldStop = () => ++asked > 1;
    const results = await importFile(w, at(1), BAKER, { ports: { shouldStop } });
    return { w, results };
  }

  it("adds no line a second time that the other Mac added", async () => {
    const { w, results } = await asleep("before the record's", (w) => finish(w, at(2)));
    expect(results[0]).toMatchObject({ fatal: null, problems: [], writes: { rows: "applied", record: "applied" } });
    expect([rowsIn(w, 2026).length, recordLines(w).length]).toEqual([1, 1]);
    expect((await planned(w, at(3))).kind).toBe("nothing");
  });

  it("adds its lines when nobody did, so that a lock lost for nothing leaves no stopped import", async () => {
    const { w, results } = await asleep("before the record's", async () => {});
    expect(results[0]).toMatchObject({ fatal: null, problems: [] });
    expect(recordLines(w)).toHaveLength(1);
    expect((await planned(w, at(3))).kind).toBe("nothing");
  });

  it("adds the second year's lines although the first year's, of the same import, are there", async () => {
    const w = await world();
    let asked = 0;
    // Each year asks twice, and the lock is lost by the second year's second time.
    const results = await importFile(w, at(1), YEAR_END, { ports: { shouldStop: () => ++asked > 3 } });
    expect(asked).toBe(4);
    expect(results.map((r) => [r.fatal, r.problems])).toEqual([
      [null, []],
      [null, []],
    ]);
    expect(recordLines(w)).toHaveLength(5);
    expect((await planned(w, at(2))).kind).toBe("nothing");
  });

  it("adds them too once the other Mac let go of the rows, so that the next import is refused and nothing goes in twice", async () => {
    const { w } = await asleep("in the rows' write", (w) => finish(w, at(2)));
    expect([rowsIn(w, 2026).length, recordLines(w).length]).toEqual([1, 1]);
    expect((await importFile(w, at(4), BAKER))[0]).toMatchObject({ refusal: "last-import-stopped", imported: [] });
    await refuses(w, "record-differs");
  });
});

describe("the bank's file", () => {
  async function stoppedWith(change: (w: World, id: string) => void): Promise<World> {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_RECORD });
    change(w, w.fakes.drive.uploads[0]!.id!);
    return w;
  }
  const put = (text: string) => (w: World, id: string) =>
    void w.fakes.drive.bytes.set(id, new TextEncoder().encode(text));

  it("gone from Drive: nothing is written", async () => {
    await refuses(await stoppedWith((w, id) => void w.fakes.drive.bytes.delete(id)), "file-not-found");
  });

  it.each([
    ["another file's lines", file(booked("30.12.2026", "BAKER", 7))],
    ["one line more", `${YEAR_END}\r\n${booked("29.12.2026", "BAKER", 7)}`],
    ["the same days and amounts in another order", YEAR_END.replace("GROCER", "KIOSK").replace("-20,00", "-21,00")],
    ["another account", YEAR_END.replaceAll("0000000000", "0000009999")],
    ["no bank file", "A;B\r\n1;2"],
    ["a line that can't be read", `${YEAR_END}\r\nx;y`],
  ])("with %s: nothing is written", async (_, text) => {
    await refuses(await stoppedWith(put(text)), "file-differs");
  });

  it.each([
    ["Details", 4, "Rent December", ["Example Landlord", "Rent January", "RE-12"]],
    ["Reference", 6, "RE-12", ["Example Landlord", "Rent December", "RE-13"]],
    ["Vendor", 1, "Example Landlord", ["Example Owner", "Rent December", "RE-12"]],
  ] as const)("with another %s of the same day and amount: nothing is written", async (_, col, shows, other) => {
    const transfer = (who: string, purpose: string, reference: string) =>
      file(
        `30.12.2026;30.12.2026;Transfer;${who} ${purpose} End-To-End Reference:${reference};-7,00;EUR;DE00123456780000000000;;;${who};${purpose}`,
      );
    const w = await world();
    await importFile(w, at(1), transfer("Example Landlord", "Rent December", "RE-12"), { stop: NO_RECORD });
    expect(gridOf(w, 2026)[2]![col]!.text).toBe(shows);
    put(transfer(other[0], other[1], other[2]))(w, w.fakes.drive.uploads[0]!.id!);
    await refuses(w, "file-differs");
  });

  it("with a vendor whose rule was changed since: nothing is written", async () => {
    const w = await world();
    const aliases = { ...ALIASES, vendors: [{ match: "BAKER", vendor: "The Baker" }] };
    await importFile(w, at(1), YEAR_END, { stop: NO_RECORD, aliases });
    await refuses(w, "file-differs");
  });

  const [BAKER, GROCER] = ["BAKER", "GROCER"].map((shop) => file(booked("30.12.2026", shop, 7))) as [string, string];
  /** The file was kept, and the import stopped before it logged a row. */
  const keptOnly = (fileName: string) => ({ stop: { at: 1, applied: false }, fileName });

  it("kept under another name: it is found all the same, and another file of this name isn't taken for it", async () => {
    const w = await world();
    await importFile(w, at(1), GROCER, keptOnly("december.csv"));
    await importFile(w, at(2), BAKER, keptOnly("export.csv"));
    await importFile(w, at(3), BAKER, { stop: NO_RECORD, fileName: "december.csv" });
    expect(w.fakes.drive.uploads).toHaveLength(2);
    expect(partsOf(await finish(w, at(4)))).toEqual([`${DEC}: 1, lines added`]);
    expect(recordLines(w).map((l) => l[3])).toEqual(["BAKER"]);
    const later = async (hour: number, text: string) =>
      (await importFile(w, at(hour), text)).map((r) => r.imported.length);
    expect([await later(5, BAKER), await later(6, GROCER)]).toEqual([
      [0, 0],
      [1, 0],
    ]);
  });

  it("not the import's own, and any kept file gone: nothing is written, since the one that is gone may be the one", async () => {
    for (const gone of [0, 1]) {
      const w = await world();
      await importFile(w, at(1), BAKER, keptOnly("one.csv"));
      await importFile(w, at(2), GROCER, keptOnly("two.csv"));
      await importFile(w, at(3), BAKER, { stop: NO_RECORD, fileName: "one.csv" });
      w.fakes.drive.bytes.delete(w.fakes.drive.uploads[gone]!.id!);
      await refuses(w, "file-not-found");
    }
  });

  it("two kept files that show the same row of two payments: nothing is written", async () => {
    const w = await world();
    const late = file(booked("30.12.2026", "BAKER", 7, "17:00:00"));
    await importFile(w, at(1), BAKER, keptOnly("one.csv"));
    await importFile(w, at(2), late, keptOnly("two.csv"));
    await importFile(w, at(3), BAKER, { stop: NO_RECORD, fileName: "one.csv" });
    await refuses(w, "file-not-found");
  });

  it("put in the folder by hand, so that no log has it: it is found there", async () => {
    const w = await world();
    const folder = w.fakes.drive.addPath(["2026 Demo Finances", "Demo test", "Bank statements"]);
    w.fakes.drive.putFile(folder, "Statement.pdf", Uint8Array.from([1, 2]));
    w.fakes.drive.putFile(folder, "by hand.csv", new TextEncoder().encode(BAKER), "text/csv");
    await importFile(w, at(1), BAKER, { stop: NO_RECORD });
    expect(w.fakes.drive.uploads).toEqual([]);
    expect(partsOf(await finish(w, at(2)))).toEqual([`${DEC}: 1, lines added`]);
  });

  it("whose line the command line recorded since: it says that the record has it", async () => {
    const w = await world();
    await importFile(w, at(1), BAKER, { stop: NO_RECORD });
    await importFromCommandLine(w, at(2), BAKER);
    await refuses(w, "line-in-record");
  });

  it("kept by an earlier import of the same name: the one whose lines are the logged ones is taken", async () => {
    const w = await world();
    await importFile(w, at(1), file(booked("28.12.2026", "KIOSK", 2)));
    await importFile(w, at(2), YEAR_END, { stop: NO_ROWS });
    await finish(w, at(3));
    await importFile(w, at(4), YEAR_END, { stop: NO_RECORD });
    expect(w.fakes.drive.uploads).toHaveLength(2);
    expect(partsOf(await finish(w, at(5)))).toEqual(ADD_DEC);
  });

  it("isn't looked for when no line is to be added", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_ROWS, keep: false });
    expect(partsOf(await finish(w, at(2)))).toEqual(LOST_DEC);
  });

  /**
   * As Drive marks a file that was changed, renamed or given a new version: another modified time, here in seconds from
   * the time it reached Drive.
   */
  const touched = (w: World, id: string, seconds: number | undefined) => {
    const kept = w.fakes.drive.files.find((f) => f.id === id)!;
    kept.modifiedTime =
      seconds === undefined ? undefined : new Date(Date.parse(kept.createdTime!) + seconds * 1000).toISOString();
  };
  const LATER = 24 * 60 * 60;
  const EARLIER = -2 * 24 * 60 * 60;
  /** The same payments, told apart only by a time the sheet doesn't show. */
  const RETIMED = YEAR_END.replaceAll("09:12:05", "17:40:00");

  it.each<[string, (w: World, id: string) => void]>([
    ["its content changed where the sheet doesn't show it", (w, id) => (put(RETIMED)(w, id), touched(w, id, LATER))],
    ["only its name changed", (w, id) => touched(w, id, LATER)],
    ["a new version brought an older file's time", (w, id) => (put(RETIMED)(w, id), touched(w, id, EARLIER))],
    [
      "it was saved as something that isn't text",
      (w, id) => (w.fakes.drive.bytes.set(id, Uint8Array.from([0xff, 0xfe])), touched(w, id, LATER)),
    ],
    ["Drive gives no time for it", (w, id) => touched(w, id, undefined)],
  ])("uploaded, and then %s: nothing is written", async (_, change) => {
    await refuses(await stoppedWith(change), "file-changed");
  });

  it("uploaded, with a moment between its two times, as Drive may give a new file: it is finished", async () => {
    const w = await stoppedWith((w, id) => touched(w, id, 3));
    expect(partsOf(await finish(w, at(2)))).toEqual(ADD_DEC);
  });

  it("put in by hand, it has had its time on the Mac from the start: only a later one stops it", async () => {
    for (const [seconds, outcome] of [
      [EARLIER, "ready"],
      [LATER, "file-changed"],
    ] as const) {
      const w = await world();
      const folder = w.fakes.drive.addPath(["2026 Demo Finances", "Demo test", "Bank statements"]);
      const byHand = w.fakes.drive.putFile(folder, "by hand.csv", new TextEncoder().encode(BAKER), "text/csv");
      touched(w, byHand.id, seconds);
      await importFile(w, at(1), BAKER, { stop: NO_RECORD });
      expect(refusal(await finish(w, at(2)))).toBe(outcome);
    }
  });

  it("uploaded by an earlier try, changed, and still showing the rows: nothing is written", async () => {
    const w = await world();
    await importFile(w, at(1), BAKER, keptOnly("one.csv"));
    await importFile(w, at(2), BAKER, { stop: NO_RECORD, fileName: "one.csv" });
    touched(w, w.fakes.drive.uploads[0]!.id!, LATER);
    await refuses(w, "file-changed");
  });

  it("another kept file that was changed, and shows none of the rows, is passed over", async () => {
    const w = await world();
    await importFile(w, at(1), GROCER, keptOnly("two.csv"));
    await importFile(w, at(2), BAKER, keptOnly("one.csv"));
    await importFile(w, at(3), BAKER, { stop: NO_RECORD, fileName: "one.csv" });
    touched(w, w.fakes.drive.uploads[0]!.id!, LATER);
    expect(partsOf(await finish(w, at(4)))).toEqual([`${DEC}: 1, lines added`]);
  });
});

describe("what it can't go by", () => {
  it("a log that wasn't read, or an import whose time is gone from it", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_RECORD });
    const refusedAs = { kind: "refused", refusal: "record-not-ready" };
    expect(await planned(w, at(2), { readLogs: () => readLogs(w, [2027]) })).toEqual(refusedAs);
    const lost = await readLogs(w, YEARS);
    for (const row of lost.get(2027)!) row.why = row.why.replace(/Z$/, "");
    expect(await planned(w, at(2), { readLogs: async () => lost })).toEqual(refusedAs);
  });

  it("a record with some of the import's lines, or none at all", async () => {
    const some = await world();
    await importFile(some, at(1), YEAR_END);
    some.toolSheet.tab(LEDGER_TAB).grid.splice(5, 1);
    await refuses(some, "record-differs");
    const twice = await world();
    await importFile(twice, at(1), YEAR_END);
    twice.toolSheet.tab(LEDGER_TAB).grid.push(structuredClone(twice.toolSheet.tab(LEDGER_TAB).grid.at(-1)!));
    await refuses(twice, "record-differs");
    const none = await world();
    none.toolSheet.tabs = none.toolSheet.tabs.filter((t) => t.title !== LEDGER_TAB);
    expect(await planned(none, at(1))).toEqual({ kind: "refused", refusal: "record-not-ready" });
  });

  it("a plan that isn't the confirmed one any more, or a run lock that may be gone: nothing is written", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_RECORD });
    const before = everything(w);
    expect((await finish(w, at(2), { shouldStop: () => true })).ended).toBe("lock lost");
    expect(everything(w)).toEqual(before);
    const lost = await world();
    await importFile(lost, at(1), YEAR_END, { stop: NO_ROWS });
    const logged = (await logRows(lost.fakes, lost.toolFolder, 2027)).length;
    expect((await finish(lost, at(2), { shouldStop: () => true })).ended).toBe("lock lost");
    expect(await logRows(lost.fakes, lost.toolFolder, 2027)).toHaveLength(logged + 1);
    const grid = gridOf(w, 2026);
    const sorted = await finish(w, at(3), { before: () => void grid.splice(1, 0, typed("02.12.2026", "€1.00")) });
    expect(sorted.ended).toBe("changed");
    expect(recordLines(w)).toEqual([]);
  });

  it("another plan than the confirmed one, though it could be finished too: nothing is written", async () => {
    const w = await world();
    await importFile(w, at(1), YEAR_END, { stop: NO_RECORD });
    const log = await logRows(w.fakes, w.toolFolder, 2027);
    // Confirmed as rows that are in. Gone by the time it writes, so it would now let them go.
    const done = await finish(w, at(2), { before: () => void gridOf(w, 2026).splice(1) });
    expect([partsOf(done), done.ended]).toEqual([NOTHING, "changed"]);
    expect(recordLines(w)).toEqual([]);
    // Its own `run started`, and no row that lets anything go.
    expect(await logRows(w.fakes, w.toolFolder, 2027)).toHaveLength(log.length + 1);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("random files, stops and hands", () => {
  const DAYS = ["28.12.2026", "30.12.2026", "31.12.2026", "01.01.2027", "04.01.2027"];
  interface Line {
    day: number;
    shop: string;
    euros: number;
    /** Two payments alike but for their time are two lines that the sheet shows the same. */
    late: boolean;
  }
  const HANDS = ["category", "vendor", "amount", "sort", "above", "below", "alike", "take out the typed line"] as const;
  interface Case {
    lines: Line[];
    /** The lines of the first days, imported before. */
    upTo: number;
    stop: { at: number; applied: boolean };
    /** Another import after the stop, from the command line. */
    cli: Line[];
    hands: { what: (typeof HANDS)[number]; at: number }[];
    /** Where the finish itself breaks off. */
    again: { at: number; applied: boolean };
    /** The import that follows stops too, and is finished too. */
    twice: { at: number; applied: boolean } | null;
  }
  const linesOf = (g: Gen, min: number, max: number, lastDay: number, shops: string[]): Line[] =>
    g
      .array(min, max, (h) => ({
        day: h.int(0, lastDay),
        shop: h.pick(shops),
        euros: h.int(1, 2),
        late: h.bool(0.3),
      }))
      .sort((a, b) => b.day - a.day);
  const draw = (g: Gen): Case => ({
    lines: linesOf(g, 1, 6, DAYS.length - 1, ["KIOSK", "BAKER"]),
    upTo: g.int(-1, 2),
    stop: { at: g.int(1, 8), applied: g.bool() },
    cli: g.bool(0.45) ? linesOf(g, 1, 2, 2, ["CHEMIST", "BAKER"]) : [],
    hands: g.array(0, 3, (h) => ({ what: h.pick(HANDS), at: h.int(0, 9) })),
    again: { at: g.int(1, 4), applied: g.bool() },
    twice: g.bool(0.3) ? { at: g.int(1, 8), applied: g.bool() } : null,
  });
  const textOf = (lines: readonly Line[]) =>
    file(...lines.map((l) => booked(DAYS[l.day]!, l.shop, l.euros, l.late ? "17:00:00" : "09:12:05")));

  /** Every row an import made, by its own array: what it said when it landed, whatever a hand did to it since. */
  class Origin {
    private readonly said = new Map<object, string>();
    note(w: World): void {
      for (const year of YEARS)
        for (const r of gridOf(w, year).slice(1)) {
          const words = `${r[0]?.text ?? ""} ${r[1]?.text ?? ""} ${r[2]?.text ?? ""}`;
          if (!this.said.has(r) && !/^\s*$/.test(words)) this.said.set(r, words);
        }
    }
    rows(w: World, year: Year): string[] {
      this.note(w);
      return gridOf(w, year)
        .slice(1)
        .flatMap((r) => this.said.get(r) ?? [])
        .filter((words) => !words.includes("Typed"))
        .sort();
    }
  }

  function byHand(w: World, { what, at: nth }: Case["hands"][number]): void {
    const rows = gridOf(w, 2026);
    const imported = rows.slice(1).filter((r) => (r[1]?.text ?? "") !== "" && r[1]!.text !== "Typed");
    const one = imported[nth % Math.max(1, imported.length)];
    if (what === "sort")
      rows.splice(1, rows.length, ...rows.slice(1).sort((a, b) => (a[2]!.text < b[2]!.text ? 1 : -1)));
    else if (what === "above") rows.splice(1, 0, typed("02.12.2026", "€9.00"));
    else if (what === "below") rows.push(typed("02.12.2026", "€9.00"));
    else if (what === "alike") rows.push(typed(DAYS[nth % 3]!, `€${1 + (nth % 2)}.00`));
    else if (what === "take out the typed line") {
      const typedAt = rows.findIndex((r) => r[1]?.text === "Typed");
      if (typedAt > 0) rows.splice(typedAt, 1);
    } else if (one !== undefined) {
      if (what === "category") one[3] = cell("Groceries");
      if (what === "vendor") one[1] = cell("Another name");
      if (what === "amount") one[2] = cell("€99.00");
    }
  }

  /** Each case is up to eight runs of the app, so a part is longer than Vitest's 5 s when the Mac is busy. */
  const MANY_RUNS = { timeout: 30_000 };

  it.each([1, 2, 3, 4])("each line is in the sheet once and in the record once: part %i", MANY_RUNS, async (part) => {
    const seen = { finished: 0, letGo: 0, refused: 0, handsAndFinished: 0, cliAndFinished: 0, brokeOff: 0 };
    await forAllAsync({ seed: 585 * part, runs: 50 }, draw, async (c) => {
      const w = await world();
      const origin = new Origin();
      const earlier = c.lines.filter((l) => l.day <= c.upTo);
      if (earlier.length > 0) await importFile(w, at(1), textOf(earlier), { fileName: "earlier.csv" });
      await importFile(w, at(2), textOf(c.lines), { stop: c.stop });
      origin.note(w);
      if (c.cli.length > 0) {
        // It must hold no line the app's file has: the command line can't see the app's record.
        const cli = c.cli.map((l) => ({ ...l, shop: l.shop === "BAKER" ? "BAKER 2" : l.shop }));
        expect((await importFromCommandLine(w, at(3), textOf(cli))).fatal).toBeNull();
        origin.note(w);
      }
      for (const hand of c.hands) byHand(w, hand);

      const wanted = (year: Year) =>
        [...c.lines, ...c.cli.map((l) => ({ ...l, shop: l.shop === "BAKER" ? "BAKER 2" : l.shop }))]
          .filter((l) => DAYS[l.day]!.endsWith(String(year)))
          .map((l) => `${DAYS[l.day]} ${l.shop} €${l.euros}.00`)
          .sort();
      /** Finishes, broken off once on the way. False when it was refused: then nothing was written. */
      const finished = async (hour: number): Promise<boolean> => {
        const before = everything(w);
        const first = await finish(w, at(hour), { stop: c.again });
        if (first.ended === "failed") seen.brokeOff++;
        const second = await finish(w, at(hour + 1));
        if (first.plan.kind === "refused") {
          expect(second.plan.kind).toBe("refused");
          expect(everything(w)).toEqual(before);
          seen.refused++;
          return false;
        }
        expect((await planned(w, at(hour + 2))).kind).toBe("nothing");
        const outcomes = [...first.parts, ...second.parts].map((p) => p.outcome);
        if (outcomes.includes("lines added")) {
          seen.finished++;
          if (c.hands.length > 0) seen.handsAndFinished++;
          if (c.cli.length > 0) seen.cliAndFinished++;
        }
        if (outcomes.includes("never landed")) seen.letGo++;
        return true;
      };

      if (!(await finished(4))) return;
      if (c.twice !== null) {
        await importFile(w, at(7), textOf(c.lines), { stop: c.twice });
        origin.note(w);
        if (!(await finished(8))) return;
      }
      expect(fatals(await importFile(w, at(11), textOf(c.lines)))).toEqual([null, null]);
      expect(YEARS.map((year) => origin.rows(w, year))).toEqual(YEARS.map(wanted));
      expect(recordLines(w)).toHaveLength(YEARS.flatMap(wanted).length);
    });
    // Each kind of case came up often enough to say something.
    expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(0);
  });

  /** Two months of one year, few shops and amounts, and hands that correct, move and take out rows until they look alike. */
  const NOV = "(11) November 2026";
  const TWO_MONTHS = ["29.11.2026", "30.11.2026", "30.12.2026", "31.12.2026"];
  const ROUGH = [
    "amount",
    "date",
    "vendor",
    "reverse",
    "swap",
    "drop",
    "above",
    "below",
    "alike",
    "other month",
    "other month, redated",
    "with its header",
    "above the header",
    "cash",
    "other year",
  ] as const;
  interface Rough {
    before: Line[];
    lines: Line[];
    landed: boolean;
    cli: Line[];
    cliFails: boolean;
    hands: { what: (typeof ROUGH)[number]; at: number; tab: number }[];
    /** November's tab is there before the import, which else makes it. */
    november: boolean;
  }
  const shuffled = (g: Gen, min: number, max: number): Line[] =>
    g
      .array(min, max, (h) => ({
        day: h.int(0, 3),
        shop: h.pick(["KIOSK", "BAKER"]),
        euros: h.int(1, 3),
        late: h.bool(0.3),
      }))
      .sort((a, b) => b.day - a.day);
  const drawRough = (g: Gen): Rough => ({
    before: g.bool(0.6) ? shuffled(g, 1, 3) : [],
    lines: shuffled(g, 1, 4),
    landed: g.bool(),
    cli: g.bool(0.4) ? shuffled(g, 1, 2) : [],
    cliFails: g.bool(0.3),
    hands: g.array(0, 3, (h) => ({ what: h.pick(ROUGH), at: h.int(0, 9), tab: h.int(0, 1) })),
    november: g.bool(),
  });
  const roughText = (lines: readonly Line[]) =>
    file(...lines.map((l) => booked(TWO_MONTHS[l.day]!, l.shop, l.euros, l.late ? "17:00:00" : "09:12:05")));

  const monthsOf = (w: World) => w.sheets[2026].tabs.filter((t) => t.title === DEC || t.title === NOV);

  function roughHand(w: World, { what, at: nth, tab }: Rough["hands"][number]): void {
    const months = monthsOf(w);
    const rows = months[tab % months.length]!.grid;
    const other = months[(tab + 1) % months.length]!;
    const n = rows.length - 1;
    const i = 1 + (nth % Math.max(1, n));
    if (what === "above") rows.splice(1, 0, typed("02.12.2026", "€9.00"));
    else if (what === "below") rows.push(typed("02.12.2026", "€9.00"));
    else if (what === "alike") rows.push(typed(TWO_MONTHS[nth % 4]!, `€${1 + (nth % 3)}.00`));
    else if (n === 0) return;
    else if (what === "amount") rows[i]![2] = cell(`€${1 + (nth % 4)}.00`);
    else if (what === "date") rows[i]![0] = cell(TWO_MONTHS[nth % 4]!);
    else if (what === "vendor") rows[i]![1] = cell(nth % 2 ? "KIOSK" : "Shop");
    else if (what === "reverse") rows.splice(1, n, ...rows.slice(1).reverse());
    else if (what === "swap") [rows[1], rows[n]] = [rows[n]!, rows[1]!];
    else if (what === "with its header") rows.push(rows.shift()!);
    else {
      const [row] = rows.splice(i, 1);
      if (what === "above the header") rows.unshift(row!);
      if (what === "other month, redated") row![0] = cell(other.title === DEC ? "30.12.2026" : "30.11.2026");
      if (what.startsWith("other month")) other.grid.push(row!);
      if (what === "cash") w.sheets[2026].tab("Cash").grid.push(row!);
      if (what === "other year") gridOf(w, 2027).push(row!);
    }
  }

  it.each([1, 2, 3, 4])(
    "no row is lost or taken for another's, whatever hands did: part %i",
    MANY_RUNS,
    async (part) => {
      const seen: Record<string, number> = { support: 0, landed: 0, letGo: 0 };
      await forAllAsync({ seed: 9091 * part, runs: 60 }, drawRough, async (c) => {
        const w = await world();
        if (c.november) await w.sheets[2026].addMonth(NOV);
        w.toolSheet.tab(LEDGER_TAB).grid[0]![1] = cell("01.11.2026");
        await w.sheets[2026].addTab("Cash");
        const grids = () => monthsOf(w).map((t) => t.grid);
        if (c.before.length > 0) await importFile(w, at(1), roughText(c.before), { fileName: "before.csv" });
        const had = new Set(grids().flat());
        const stop = c.landed ? NO_RECORD : NO_ROWS;
        const [one] = await importFile(w, at(2), roughText(c.lines), { stop });
        if (one!.fatal === null) return;
        const ours = grids()
          .flat()
          .filter((r) => !had.has(r) && r[0]?.text !== "Date");
        if (c.cli.length > 0) {
          await importFromCommandLine(w, at(3), roughText(c.cli), c.cliFails ? { stop: NO_ROWS } : {});
        }
        const wasSaid = new Map(ours.map((r) => [r, r.slice(0, 3).map((t) => t.text)]));
        for (const hand of c.hands) roughHand(w, hand);

        const [before, record] = [everything(w), recordLines(w).length];
        const { plan } = await finish(w, at(4));
        if (plan.kind !== "ready") {
          expect([plan.kind, everything(w)]).toEqual(["refused", before]);
          seen.support!++;
          return;
        }
        expect((await planned(w, at(5))).kind).toBe("nothing");
        const [part] = plan.imports.find((i) => i.importedAt === at(2).toISOString())!.parts;
        const everywhere = YEARS.flatMap((year) => w.sheets[year].tabs.flatMap((t) => t.grid));
        const still = ours.filter((r) => everywhere.includes(r)).length;
        const added = part!.outcome === "lines added";
        if (added) {
          seen.landed!++;
          expect([c.landed, still, recordLines(w).length - record]).toEqual([true, ours.length, one!.imported.length]);
        } else {
          seen.letGo!++;
          // A row that a person moved to another tab and changed in two of the three looks like nothing of the import's.
          const kept = (r: CellInfo[]) => wasSaid.get(r)!.filter((text, i) => r[i]!.text === text).length;
          for (const r of ours) {
            if (!everywhere.includes(r)) continue;
            expect(kept(r), "a row let go that is there").toBeLessThan(2);
            seen.unknowable = (seen.unknowable ?? 0) + 1;
          }
        }
        // What went in goes in no second time, and what is let go can go in.
        const [again] = await importFile(w, at(6), roughText(c.lines));
        expect(again!.fatal).toBeNull();
        expect(again!.imported.length).toBeLessThanOrEqual(added ? 0 : one!.imported.length);
      });
      expect(Math.min(seen.support!, seen.landed!, seen.letGo!), JSON.stringify(seen)).toBeGreaterThan(0);
    },
  );

  it("with no hand in it, only two lines alike are ever refused", MANY_RUNS, async () => {
    await forAllAsync({ seed: 5850, runs: 60 }, draw, async (c) => {
      const lines = c.lines.filter((l, i) => c.lines.findIndex((o) => o.day === l.day && o.euros === l.euros) === i);
      const w = await world();
      const earlier = lines.filter((l) => l.day <= c.upTo);
      if (earlier.length > 0) await importFile(w, at(1), textOf(earlier), { fileName: "earlier.csv" });
      await importFile(w, at(2), textOf(lines), { stop: c.stop });
      expect((await finish(w, at(3))).plan.kind).not.toBe("refused");
      expect(fatals(await importFile(w, at(4), textOf(lines)))).toEqual([null, null]);
    });
  });
});
