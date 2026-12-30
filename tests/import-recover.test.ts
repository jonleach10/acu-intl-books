// The stopped-import check's pure part (#54 §5.3, 54a): the import's Change Why names its file and its `Imported at`
// (Q18 (a)); every import that added rows to the finance sheet is compared with the Import ledger's lines of the same
// `Imported at`. Log rows are built directly, or written through `withLog` over the fakes and read back through
// `LogStore`. Synthetic data only: DE00 IBANs, invented vendors, people by role.

import { describe, expect, it } from "vitest";
import { maskIban, scrubBankIds } from "../src/shared/bank-ids";
import type { SpreadsheetTarget } from "../src/shared/config";
import type { CellInfo } from "../src/shared/sheet-cells";
import { neverLandedWhy } from "../src/shared/log/import-why";
import { groupLog, parseLog, type LogRow } from "../src/shared/log/read";
import { LogStore } from "../src/shared/log/store";
import { UNDONE_WHOLE, withLog } from "../src/shared/write-path/run";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import {
  checkStoppedImport,
  importWhy,
  ledgerImportedAts,
  readImportWhy,
} from "../src/tools/import-bank-statement/recover-plan";
import { IMPORT_WHY } from "../src/tools/import-bank-statement/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./helpers/log-rows";

const FILE = "DE00123456780000000000_EUR_31-10-2026_0930.csv";
const SOURCE = maskIban(FILE);
const AT = new Date("2026-10-25T16:00:00.000Z");
const ISO = AT.toISOString();
const OLDER_ISO = "2026-10-20T09:30:00.000Z";
const OCTOBER = "(10) October 2026";
const NOVEMBER = "(11) November 2026";

// ---------------------------------------------------------------------------------------------------------------
// Log rows, built directly

let next = 0;
/** One log row; every column blank unless given. Each call takes the next place in the 2026 log. */
function logRow(over: Partial<LogRow>): LogRow {
  return {
    place: { year: 2026, index: next++ },
    time: "",
    run: "20261025-170000-a1b2c3",
    person: DEMO_PERSON,
    why: "",
    tab: "",
    row: null,
    column: "",
    oldValue: "",
    newValue: "",
    what: "",
    from: "",
    to: "",
    change: "",
    kind: "",
    where: "",
    via: "CLI import-bank-statement",
    rowIs: "",
    oldExact: "",
    newExact: "",
    masked: false,
    undoes: "",
    version: "0.1.0",
    ...over,
  };
}

/** The `row added` cells an import logs for one month-tab row: Date, Vendor, Amount, Category, Details. */
function addedRow(change: string, why: string, tab: string, row: number): LogRow[] {
  return ["Date", "Vendor", "Amount", "Category", "Details"].map((column) =>
    logRow({ change, why, tab, row, column, kind: "row added", where: "Finance sheet" }),
  );
}

/** An import's Change: its month-tab rows on the finance sheet and, unless it stopped, the ledger's summary row. */
function importChange(
  change: string,
  why: string,
  rows: readonly (readonly [string, number])[],
  opts: { ledger?: boolean } = {},
): LogRow[] {
  const out = rows.flatMap(([tab, row]) => addedRow(change, why, tab, row));
  if (opts.ledger ?? true) {
    out.push(
      logRow({
        change,
        why,
        tab: LEDGER_TAB,
        kind: "row added",
        where: "Tool spreadsheet",
        newValue: `${rows.length} lines`,
      }),
    );
  }
  return out;
}

const WHY = importWhy(SOURCE, AT);
const OLDER_WHY = importWhy(SOURCE, new Date(OLDER_ISO));
const THREE_ROWS = [
  [OCTOBER, 7],
  [OCTOBER, 8],
  [NOVEMBER, 2],
] as const;

const times = (n: number, iso: string) => Array<string>(n).fill(iso);

// ---------------------------------------------------------------------------------------------------------------

describe("importWhy and readImportWhy (Q18 (a))", () => {
  it("names the masked file and the Imported at, after IMPORT_WHY", () => {
    expect(WHY).toBe(`Imported from the bank export ${SOURCE}, Imported at ${ISO}`);
    expect(WHY.startsWith(IMPORT_WHY)).toBe(true);
  });

  it("survives the log's scrubbing whole: a masked name and an ISO time hold no bank identifier", () => {
    expect(SOURCE).not.toContain("DE00123456780000000000");
    expect(scrubBankIds(WHY)).toBe(WHY);
  });

  it("reads back the file and the Imported at", () => {
    expect(readImportWhy(WHY)).toEqual({ kind: "named", source: SOURCE, importedAt: ISO });
  });

  it("takes the last Imported at, so a file name holding the words can't shift it", () => {
    const odd = "Example export, Imported at noon.csv";
    expect(readImportWhy(importWhy(odd, AT))).toEqual({ kind: "named", source: odd, importedAt: ISO });
  });

  it("gives unnamed for IMPORT_WHY alone, as the first imports logged it, and lost for a longer one with no such time", () => {
    expect(readImportWhy(IMPORT_WHY)).toEqual({ kind: "unnamed" });
    expect(readImportWhy(`${IMPORT_WHY} ${SOURCE}, Imported at 25.10.2026 16:00`)).toEqual({ kind: "lost" });
    for (const cut of [WHY.slice(0, -1), WHY.replace(ISO, "…"), `${IMPORT_WHY} ${SOURCE}`, `${IMPORT_WHY}s`])
      expect(readImportWhy(cut), cut).toEqual({ kind: "lost" });
  });

  it("gives null for a Why that isn't an import's", () => {
    expect(readImportWhy("No receipt needed: bank fee")).toBeNull();
    expect(readImportWhy("")).toBeNull();
  });
});

describe("ledgerImportedAts", () => {
  const top = [
    [cell("Imports start"), cell("01.10.2026")],
    [cell("Account"), cell("…0000")],
    [],
    LEDGER_HEADER.map((h) => cell(h)),
  ];
  const line = (fp: string, at: string): CellInfo[] =>
    [fp, "07.10.2026", "-3", "Example Shop", OCTOBER, at, SOURCE, ""].map((t) => cell(t));

  it("gives each ledger line's Imported at, in order", () => {
    expect(ledgerImportedAts([...top, line("aa", OLDER_ISO), line("bb", ISO), line("cc", ISO)])).toEqual([
      OLDER_ISO,
      ISO,
      ISO,
    ]);
  });

  it("skips a row with no fingerprint, as readLedger does, and gives none for no tab", () => {
    expect(ledgerImportedAts([...top, line("", ISO), line("aa", ISO)])).toEqual([ISO]);
    expect(ledgerImportedAts(null)).toEqual([]);
  });

  it("throws when the header is missing, as readLedger does", () => {
    expect(() => ledgerImportedAts([[cell("Imports start")]])).toThrow();
  });
});

describe("checkStoppedImport", () => {
  it("is clear with no import in the log", () => {
    expect(checkStoppedImport(groupLog([]), [])).toEqual({ kind: "clear" });
    const other = logRow({
      change: "r-1",
      why: "No receipt needed: bank fee",
      kind: "cell",
      where: "Finance sheet",
      tab: OCTOBER,
      row: 3,
      column: "Receipt",
    });
    expect(checkStoppedImport(groupLog([other]), [])).toEqual({ kind: "clear" });
  });

  it("is clear when the ledger holds one line per row the import added", () => {
    const log = groupLog(importChange("i-1", WHY, THREE_ROWS));
    expect(checkStoppedImport(log, times(3, ISO))).toEqual({ kind: "clear" });
  });

  it("refuses last-import-stopped when the ledger lacks the import's lines, naming the file, the time and the counts", () => {
    const log = groupLog(importChange("i-1", WHY, THREE_ROWS, { ledger: false }));

    const check = checkStoppedImport(log, times(5, OLDER_ISO));

    expect(check).toMatchObject({
      kind: "refused",
      refusal: "last-import-stopped",
      stopped: { changes: ["i-1"], sources: [SOURCE], importedAt: ISO, rows: 3, ledgerLines: 0 },
    });
    expect(check.kind === "refused" && check.message).toBe(
      `An earlier import, ${SOURCE} at ${ISO}, may not have finished: it logged 3 rows for the month tabs, and the import record has 0 lines for them. Nothing was imported this time. Call support.`,
    );
  });

  it("says one row and one line as one", () => {
    const why = importWhy("a.csv", AT);
    const message = (rows: readonly (readonly [string, number])[], lines: number) => {
      const check = checkStoppedImport(groupLog(importChange("i-1", why, rows)), times(lines, ISO));
      return check.kind === "refused" ? check.message : null;
    };
    expect(message([[OCTOBER, 7]], 0)).toContain(
      "it logged 1 row for the month tabs, and the import record has 0 lines for it.",
    );
    expect(message(THREE_ROWS, 1)).toContain(
      "it logged 3 rows for the month tabs, and the import record has 1 line for them.",
    );
  });

  it("refuses when only some of the lines are there, and when there are more lines than rows", () => {
    const log = groupLog(importChange("i-1", WHY, THREE_ROWS, { ledger: false }));
    expect(checkStoppedImport(log, times(2, ISO))).toMatchObject({ stopped: { rows: 3, ledgerLines: 2 } });
    expect(checkStoppedImport(log, times(4, ISO))).toMatchObject({ stopped: { rows: 3, ledgerLines: 4 } });
  });

  it("counts rows by tab and row: every cell of a row is one row, the same row number in two tabs is two", () => {
    const rows = [
      [OCTOBER, 2],
      [NOVEMBER, 2],
    ] as const;
    const log = groupLog(importChange("i-1", WHY, rows, { ledger: false }));
    expect(checkStoppedImport(log, [])).toMatchObject({ stopped: { rows: 2 } });
  });

  it("counts only row added cells on the finance sheet: not a header fix, a tab added or the ledger's own row", () => {
    const change = [
      logRow({ change: "i-1", why: WHY, kind: "tab added", where: "Finance sheet", tab: NOVEMBER }),
      logRow({
        change: "i-1",
        why: WHY,
        kind: "cell",
        where: "Finance sheet",
        tab: OCTOBER,
        row: 4,
        column: "Reference",
      }),
      ...importChange("i-1", WHY, [[NOVEMBER, 2]], { ledger: false }),
      logRow({
        change: "i-1",
        why: WHY,
        kind: "row added",
        where: "Finance sheet",
        tab: LEDGER_TAB,
        newValue: "1 line",
      }),
    ];
    expect(checkStoppedImport(groupLog(change), [])).toMatchObject({ stopped: { rows: 1, ledgerLines: 0 } });
  });

  it("counts only the ledger lines with the import's own Imported at", () => {
    const log = groupLog(importChange("i-1", WHY, THREE_ROWS));
    expect(checkStoppedImport(log, [...times(4, OLDER_ISO), ...times(3, ISO)])).toEqual({ kind: "clear" });
    expect(checkStoppedImport(log, [...times(3, OLDER_ISO), ISO])).toMatchObject({
      stopped: { rows: 3, ledgerLines: 1 },
    });
  });

  it("checks every import, not only the newest: a finished one doesn't hide an older stopped one", () => {
    const log = groupLog([
      ...importChange("i-1", OLDER_WHY, THREE_ROWS, { ledger: false }),
      ...importChange("i-2", WHY, [[NOVEMBER, 3]]),
    ]);
    expect(checkStoppedImport(log, [ISO])).toMatchObject({
      stopped: { changes: ["i-1"], importedAt: OLDER_ISO, rows: 3, ledgerLines: 0 },
    });
    expect(checkStoppedImport(log, [...times(3, OLDER_ISO), ISO])).toEqual({ kind: "clear" });
  });

  it("names the oldest when more than one is stopped, and says how many", () => {
    const log = groupLog([
      ...importChange("i-1", OLDER_WHY, THREE_ROWS, { ledger: false }),
      ...importChange("i-2", WHY, [[NOVEMBER, 3]], { ledger: false }),
    ]);
    const check = checkStoppedImport(log, []);
    expect(check).toMatchObject({ stopped: { changes: ["i-1"], importedAt: OLDER_ISO } });
    expect(check.kind === "refused" && check.message).toBe(
      `2 earlier imports may not have finished. The oldest, ${SOURCE} at ${OLDER_ISO}, logged 3 rows for the month tabs, and the import record has 0 lines for them. Nothing was imported this time. Call support.`,
    );
  });

  it("adds up the rows of every Change with one time, and names each file once", () => {
    const changes = (secondWhy: string) =>
      groupLog([
        ...importChange("i-1", WHY, THREE_ROWS),
        ...importChange("i-2", secondWhy, [[NOVEMBER, 3]], { ledger: false }),
      ]);
    const both = changes(importWhy("other.csv", AT));
    expect(checkStoppedImport(both, times(4, ISO))).toEqual({ kind: "clear" });
    const check = checkStoppedImport(both, times(3, ISO));
    expect(check).toMatchObject({
      stopped: { changes: ["i-1", "i-2"], sources: [SOURCE, "other.csv"], rows: 4, ledgerLines: 3 },
    });
    expect(check.kind === "refused" && check.message).toMatch(
      `An earlier import, ${SOURCE} and other.csv at ${ISO}, may not have finished: it logged 4 rows`,
    );
    // The two years of one file, a Change each.
    expect(checkStoppedImport(changes(WHY), times(3, ISO))).toMatchObject({ stopped: { sources: [SOURCE], rows: 4 } });
  });

  it("a later import that added no rows doesn't hide a stopped one: it is passed over", () => {
    const log = groupLog([
      ...importChange("i-1", OLDER_WHY, THREE_ROWS, { ledger: false }),
      // The export filed, then stopped before any row; nothing of it needs finishing.
      logRow({ change: "i-2", why: WHY, kind: "file uploaded", where: "Drive", what: `${SOURCE} (gen1)` }),
    ]);
    expect(checkStoppedImport(log, [])).toMatchObject({
      kind: "refused",
      stopped: { changes: ["i-1"], importedAt: OLDER_ISO, rows: 3 },
    });
  });

  it("counts no rows for an import an undo took back whole, and refuses one whose undo broke off", () => {
    const whole = logRow({ change: "u-1", why: UNDONE_WHOLE, kind: "undo", where: "Tool spreadsheet", undoes: "i-2" });
    const rows = [
      ...importChange("i-1", OLDER_WHY, THREE_ROWS),
      ...importChange("i-2", WHY, [[NOVEMBER, 3]], { ledger: false }),
      logRow({
        change: "u-1",
        why: "Undo",
        kind: "cell",
        where: "Finance sheet",
        tab: NOVEMBER,
        row: 3,
        column: "Date",
        undoes: "i-2",
      }),
    ];
    expect(checkStoppedImport(groupLog([...rows, whole]), times(3, OLDER_ISO))).toEqual({ kind: "clear" });
    // Its record line is still there, and would keep its bank line out.
    expect(checkStoppedImport(groupLog([...rows, whole]), [...times(3, OLDER_ISO), ISO])).toMatchObject({
      stopped: { changes: ["i-2"], rows: 0, ledgerLines: 1 },
    });
    for (const lines of [[], [ISO]])
      expect(checkStoppedImport(groupLog(rows), [...times(3, OLDER_ISO), ...lines])).toMatchObject({
        refusal: "last-import-stopped",
        stopped: { changes: ["i-2"] },
      });
  });

  it("lets go of the rows logged for a month tab before the row that says they never reached it, and of no others", () => {
    const letGo = (tab: string, at = ISO) =>
      logRow({
        change: "f-1",
        why: neverLandedWhy(tab, SOURCE, at),
        tab: LEDGER_TAB,
        kind: "row added",
        where: "Tool spreadsheet",
        newValue: "0 lines",
      });
    const rows = () => importChange("i-1", WHY, THREE_ROWS, { ledger: false });
    expect(checkStoppedImport(groupLog([...rows(), letGo(OCTOBER), letGo(NOVEMBER)]), [])).toEqual({ kind: "clear" });
    expect(checkStoppedImport(groupLog([...rows(), letGo(OCTOBER)]), [])).toMatchObject({ stopped: { rows: 1 } });
    // Another import's, and rows of this one that came after it.
    expect(checkStoppedImport(groupLog([...rows(), letGo(OCTOBER, OLDER_ISO)]), [])).toMatchObject({
      stopped: { rows: 3 },
    });
    expect(checkStoppedImport(groupLog([letGo(OCTOBER), ...rows()]), [])).toMatchObject({ stopped: { rows: 3 } });
  });

  it("finds a stopped import in either year's log, and the oldest over both", () => {
    next = 0;
    const thisYear = importChange("i-2", WHY, [[NOVEMBER, 3]], { ledger: false });
    const lastYear = importChange("i-1", OLDER_WHY, THREE_ROWS).map((r) => ({
      ...r,
      place: { year: 2025, index: 900 + r.place.index },
    }));
    const log = groupLog([...thisYear, ...lastYear]);
    expect(checkStoppedImport(log, times(3, OLDER_ISO))).toMatchObject({ stopped: { changes: ["i-2"] } });
    expect(checkStoppedImport(log, [ISO])).toMatchObject({ stopped: { changes: ["i-1"] } });
    expect(checkStoppedImport(log, [])).toMatchObject({ stopped: { changes: ["i-1"] } });
  });

  it("passes over an import from before the oldest log read: rows of its may be in one that wasn't", () => {
    // Two files in one run, the first logged just before midnight on New Year's Eve and the second just after.
    const eve = new Date(2026, 11, 31, 23, 59, 59);
    const why = (file: string) => importWhy(file, eve);
    const in2027 = importChange("i-2", why("b.csv"), [[NOVEMBER, 3]]).map((r) => ({
      ...r,
      place: { year: 2027, index: r.place.index },
    }));
    const lines = times(4, eve.toISOString());
    const both = groupLog([...importChange("i-1", why("a.csv"), THREE_ROWS), ...in2027]);
    expect(checkStoppedImport(both, lines, 2026)).toEqual({ kind: "clear" });
    expect(checkStoppedImport(both, lines.slice(1), 2026)).toMatchObject({ stopped: { rows: 4, ledgerLines: 3 } });
    // A year on, only the second file's log is read.
    expect(checkStoppedImport(groupLog(in2027), lines, 2027)).toEqual({ kind: "clear" });
    expect(checkStoppedImport(groupLog(in2027), lines)).toMatchObject({ stopped: { rows: 1, ledgerLines: 4 } });
  });

  it("refuses when an import's time is gone from the log, whatever else is right, unless an undo took it back", () => {
    const cut = WHY.replace(ISO, "…");
    const rows = importChange("i-2", cut, [[NOVEMBER, 3]], { ledger: false });
    const log = groupLog([...importChange("i-1", OLDER_WHY, THREE_ROWS), ...rows]);
    expect(checkStoppedImport(log, times(3, OLDER_ISO))).toEqual({
      kind: "refused",
      refusal: "import-time-lost",
      message:
        "An earlier import's log rows no longer say when it ran, so it isn't known whether it finished. Nothing was imported this time. Call support.",
    });
    const undone = logRow({ change: "u-1", why: UNDONE_WHOLE, kind: "undo", where: "Tool spreadsheet", undoes: "i-2" });
    expect(checkStoppedImport(groupLog([...rows, undone]), [])).toEqual({ kind: "clear" });
    // One that added no rows has nothing to finish.
    const filed = logRow({ change: "i-3", why: cut, kind: "file uploaded", where: "Drive", what: "a.csv (gen1)" });
    expect(checkStoppedImport(groupLog([filed]), [])).toEqual({ kind: "clear" });
  });

  it("passes over an import whose Why names no time, one write from an older version, and it hides no other", () => {
    const old = importChange("i-2", IMPORT_WHY, [[NOVEMBER, 3]], { ledger: false });
    expect(checkStoppedImport(groupLog(old), [])).toEqual({ kind: "clear" });
    const log = groupLog([...importChange("i-1", OLDER_WHY, THREE_ROWS, { ledger: false }), ...old]);
    expect(checkStoppedImport(log, [])).toMatchObject({ stopped: { changes: ["i-1"], rows: 3 } });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Through the write path: an import that stops between its finance batch and its ledger batch, read back.

describe("checkStoppedImport on a log written through withLog", () => {
  const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
  const text = (t: string) => ({ userEnteredValue: { stringValue: t } });
  const monthRow = (vendor: string) => ({ values: [text("07.10.2026"), text(vendor), text("-3"), text("Groceries")] });
  const ledgerLine = (fp: string) => ({
    values: [fp, "07.10.2026", "-3", "Example Shop", OCTOBER, ISO, SOURCE, ""].map(text),
  });

  async function setUp() {
    const fakes = fakePorts(DEMO_PROGRAM, { now: AT, person: DEMO_PERSON });
    const { tool } = await toolSpreadsheetIn(fakes);
    const october = await fakes
      .sheet(FINANCE.id)
      .addMonth(OCTOBER, [[cell("01.10.2026"), cell("Example Bank"), cell("€4.40")]]);
    const ledger = await fakes
      .sheet(tool.id)
      .addTab(
        LEDGER_TAB,
        [
          [cell("Imports start"), cell("01.10.2026")],
          [cell("Account"), cell("…0000")],
          [],
          LEDGER_HEADER.map((h) => cell(h)),
        ],
        { hidden: true },
      );
    const logged = withLog(
      fakes,
      demoContext(tool, { via: "CLI import-bank-statement", why: "Import the bank export", summarise: [LEDGER_TAB] }),
    );
    const finance = await logged.openSheets(FINANCE);
    const toolSheets = await logged.openSheets(tool);
    const check = async () => {
      const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, tool.id);
      const log = (await store.find(2026))!;
      const groups = groupLog(parseLog(await log.read(), 2026));
      return checkStoppedImport(groups, ledgerImportedAts(await fakes.sheet(tool.id).readCells(LEDGER_TAB)));
    };
    return { logged, finance, toolSheets, october, ledger, check };
  }

  it("refuses after the rows went in and the ledger lines didn't, and is clear once they did, under the same key", async () => {
    const w = await setUp();

    await w.logged.under("import", WHY, () =>
      w.finance.batchUpdate([
        {
          appendCells: {
            sheetId: w.october.sheetId,
            rows: [monthRow("Example Shop"), monthRow("Example Market")],
            fields: "userEnteredValue",
          },
        },
      ]),
    );

    expect(await w.check()).toMatchObject({
      kind: "refused",
      refusal: "last-import-stopped",
      stopped: { sources: [SOURCE], importedAt: ISO, rows: 2, ledgerLines: 0 },
    });

    await w.logged.under("import", WHY, () =>
      w.toolSheets.batchUpdate([
        {
          appendCells: {
            sheetId: w.ledger.sheetId,
            rows: [ledgerLine("aa"), ledgerLine("bb")],
            fields: "userEnteredValue",
          },
        },
      ]),
    );

    expect(await w.check()).toEqual({ kind: "clear" });
  });
});
