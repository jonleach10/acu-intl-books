// The import of a file over the year end into both years' finance sheets. Every write of either year is made to fail once:
// what is in the sheets and the record then, what the admin is told, and that the same file afterwards adds only what is
// missing. Through the app's HTTP API on the fakes. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { FinishPreview, ImportPreview, LogRunView, LogView } from "../src/app/api";
import { IMPORT_FAILED } from "../src/app/server/import-run";
import type { CsvBooking } from "../src/sandbox/demo-data/bank-csv";
import { cell, type FakeSheets, sheetRow } from "../src/sandbox/fakes/sheets";
import { AuthError } from "../src/shared/google-errors";
import { importWhy } from "../src/shared/log/import-why";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { withLog } from "../src/shared/write-path/run";
import { KEEP_FAILED } from "../src/tools/import-bank-statement/keep-export";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { events, FINANCE, get, lockRecord, plantSupportRun, post, PROGRAM, TOOL } from "./helpers/app-context";
import {
  booking,
  csv,
  FINANCE_TARGET,
  form,
  OLD,
  record,
  SEPTEMBER,
  TOOL_TARGET,
  withCookie,
} from "./helpers/bank-import";
import { demoContext, logRows } from "./helpers/log-rows";
import {
  DECEMBER,
  FEE_2026,
  FEE_2027,
  JANUARY,
  NEXT,
  recorded,
  type TwoYears,
  twoYears,
  USED_IN_DECEMBER,
  XMAS,
  YEAR_END,
} from "./helpers/two-years";
import { listSheets, placeTestCopies } from "./helpers/settings";

/** Before go-live: each year's sheet has a hidden import record of its own, and the tool spreadsheet none. */
async function ownRecords(): Promise<TwoYears> {
  const w = await twoYears();
  w.tool.tabs = w.tool.tabs.filter((t) => t.title !== LEDGER_TAB);
  for (const sheet of [w.finance, w.next]) await sheet.addTab(LEDGER_TAB, record(), { hidden: true });
  return w;
}

const send = async (w: TwoYears, path: string, body: FormData) =>
  w.app.request(path, { method: "POST", headers: withCookie, body });

async function preview(w: TwoYears, file: string): Promise<ImportPreview> {
  return (await (await send(w, "/api/import/preview", form(file))).json()) as ImportPreview;
}

async function start(w: TwoYears, ...bookings: CsvBooking[]): Promise<string> {
  const file = csv(...bookings);
  const shown = await preview(w, file);
  if (shown.state !== "ready") throw new Error(shown.message);
  const body = form(file);
  body.set("digest", shown.digest);
  const res = await send(w, "/api/import", body);
  if (res.status !== 202) throw new Error(`${res.status} ${await res.text()}`);
  return ((await res.json()) as { runId: string }).runId;
}

async function ended(w: TwoYears, runId: string) {
  const all = await events(w.app, runId);
  expect(lockRecord(w.fakes).run).toBe("");
  return {
    done: all.at(-1)!,
    steps: all.flatMap((e) => (e.type === "step" ? [e.name] : [])),
    lines: all.flatMap((e) => (e.type === "line" ? [e.text] : [])),
  };
}
const importFile = async (w: TwoYears, ...bookings: CsvBooking[]) => ended(w, await start(w, ...bookings));

/** A month's rows, Date and Vendor and Receipt; null when it has no tab. */
function rowsIn(sheets: FakeSheets, title: string): string[][] | null {
  const tab = sheets.tabs.find((t) => t.title === title);
  if (tab === undefined) return null;
  const [header, ...rows] = tab.grid;
  const columns = ["Date", "Vendor", "Receipt"].map((h) => header!.findIndex((c) => c.text === h));
  return rows.map((r) => columns.map((c) => r[c]?.text ?? ""));
}
const DECEMBER_ROWS = [
  ["28.12.2026", "Example Shop", ""],
  ["31.12.2026", "Example Bank", "N/A"],
];
const JANUARY_ROWS = [
  ["02.01.2027", "Example Shop", ""],
  ["04.01.2027", "Example Bank", "N/A"],
];

/** Every line of the import record, wherever it is: its fingerprint and its month tab. */
function recordLines(w: TwoYears): { print: string; tab: string }[] {
  const tab = LEDGER_HEADER.indexOf("Tab");
  return [w.tool, w.finance, w.next]
    .flatMap((s) => s.tabs.filter((t) => t.title === LEDGER_TAB))
    .flatMap((t) => t.grid.slice(4))
    .map((r) => ({ print: r[0]!.text, tab: r[tab]?.text ?? "" }));
}

/** How many rows December and January have, and how many lines the record has for each. */
const counts = (w: TwoYears) => ({
  rows: [rowsIn(w.finance, DECEMBER)?.length ?? 0, rowsIn(w.next, JANUARY)!.length],
  record: [DECEMBER, JANUARY].map((tab) => recordLines(w).filter((l) => l.tab === tab).length),
});

/** Every line is in its own year's sheet once, and in the record once. */
function isWhole(w: TwoYears): void {
  expect(rowsIn(w.finance, DECEMBER)).toEqual(DECEMBER_ROWS);
  expect(rowsIn(w.next, JANUARY)).toEqual(JANUARY_ROWS);
  expect([w.finance.titles(), w.next.titles()].map((t) => t.filter((n) => /\d{4}$/.test(n)))).toEqual([
    [SEPTEMBER, DECEMBER],
    [JANUARY],
  ]);
  const lines = recordLines(w);
  expect(lines.map((l) => l.tab).sort()).toEqual([JANUARY, JANUARY, DECEMBER, DECEMBER].sort());
  expect(new Set(lines.map((l) => l.print)).size).toBe(4);
}

async function finishTheLast(w: TwoYears): Promise<void> {
  const shown = (await (await get(w.app, "/api/import/unfinished")).json()) as FinishPreview;
  if (shown.state !== "ready") throw new Error(`${shown.state}: ${shown.message}`);
  const res = await post(w.app, "/api/import/finish", { digest: shown.digest });
  const { runId } = (await res.json()) as { runId: string };
  expect((await ended(w, runId)).done).toMatchObject({ outcome: "finished" });
}

/** What the admin does after an import that broke off, and what each part took: then every line is in, once. */
async function doTheRest(w: TwoYears, file = YEAR_END, whole: () => void = () => isWhole(w)): Promise<string[]> {
  const did: string[] = [];
  const shown = await preview(w, csv(...file));
  if (shown.state === "refused") {
    expect(shown.kind).toBe("earlier-import-unfinished");
    await finishTheLast(w);
    did.push("finish");
  }
  const left = await preview(w, csv(...file));
  if (left.state === "ready" && left.counts.new > 0) {
    const { done } = await importFile(w, ...file);
    expect(done).toMatchObject({ outcome: "finished", counts: { imported: left.counts.new } });
    did.push(`import ${left.counts.new}`);
  }
  const res = await post(w.app, "/api/runs", { kind: "mark-no-receipt" });
  const { done } = await ended(w, ((await res.json()) as { runId: string }).runId);
  const { marked } = done.counts as { marked: number };
  if (marked > 0) did.push(`mark ${marked}`);
  whole();
  return did;
}

const lost = () => Object.assign(new Error("socket hang up: EXAMPLE SHOP"), { code: "ECONNRESET" });
const NO_GOOGLE = PROBLEM_WORDS["google-unreachable"].stuck;
const badRequest = () => Object.assign(new Error("Bad request"), { status: 400 });

type How = "refused" | "taken" | "not taken";
/** The `nth` batch to this spreadsheet fails: refused by Google, or its answer lost, with the rows in or not. */
function failBatch(sheets: FakeSheets, how: How, nth = 1): void {
  const batchUpdate = sheets.batchUpdate.bind(sheets);
  let n = 0;
  sheets.batchUpdate = async (requests) => {
    if (++n !== nth) return batchUpdate(requests);
    if (how === "taken") await batchUpdate(requests);
    throw how === "refused" ? badRequest() : lost();
  };
}
/** Something happens right after the first batch to this sheet: `then`. */
function afterBatch(sheets: FakeSheets, then: () => void): void {
  const batchUpdate = sheets.batchUpdate.bind(sheets);
  sheets.batchUpdate = async (requests) => {
    sheets.batchUpdate = batchUpdate;
    await batchUpdate(requests);
    then();
  };
}
function failOnce(sheets: FakeSheets, method: "listTabs" | "writeCells"): void {
  const real = sheets[method].bind(sheets);
  Object.assign(sheets, {
    [method]: async () => {
      Object.assign(sheets, { [method]: real });
      throw lost();
    },
  });
}
const inStep = (w: TwoYears, n: number) => lockRecord(w.fakes).step.startsWith(`${n} of 5`);

/** `then` runs once, when the import's step `n` first reads this sheet's Template: it has its record and log by then. */
function whilePlanning(w: TwoYears, sheets: FakeSheets, n: number, then: () => void | Promise<void>): void {
  const readCells = sheets.readCells.bind(sheets);
  let done = false;
  sheets.readCells = async (title, range) => {
    if (title === "Template" && inStep(w, n) && !done) {
      done = true;
      await then();
    }
    return readCells(title, range);
  };
}
/** `then` runs once, when step `n` first asks this sheet for its tabs: before it reads anything else of it. */
function atItsStart(w: TwoYears, sheets: FakeSheets, n: number, then: () => void | Promise<void>): void {
  const listTabs = sheets.listTabs.bind(sheets);
  let done = false;
  sheets.listTabs = async () => {
    if (inStep(w, n) && !done) {
      done = true;
      await then();
    }
    return listTabs();
  };
}
/** Another Mac's run takes the lock, and this one hears of it at its next refresh. */
async function loseTheLock(w: TwoYears): Promise<void> {
  plantSupportRun(w.fakes);
  await w.fakes.clock.advance(61_000);
}
/** That run ends. */
function freeTheLock(w: TwoYears): void {
  const row = w.tool.tab("Run lock").grid[1]!;
  row.forEach((_, i) => (row[i] = cell("")));
}

const ALL_STEPS = [
  "Keeping the file in Bank statements",
  "Adding the rows for 2026",
  "Marking 2026's rows that need no receipt",
  "Adding the rows for 2027",
  "Marking 2027's rows that need no receipt",
];

describe("a file over the year end", () => {
  it("goes into both years' sheets in one run, the older year first and done before the newer one is written", async () => {
    const w = await twoYears();
    const order: string[] = [];
    for (const [name, sheets] of [
      ["2026", w.finance],
      ["record", w.tool],
      ["2027", w.next],
    ] as const) {
      const [batchUpdate, writeCells] = [sheets.batchUpdate.bind(sheets), sheets.writeCells.bind(sheets)];
      sheets.batchUpdate = async (requests) => {
        order.push(`${name} rows`);
        return batchUpdate(requests);
      };
      if (name !== "record")
        sheets.writeCells = async (...args) => {
          order.push(`${name} marks`);
          return writeCells(...args);
        };
    }

    const { done, steps, lines } = await importFile(w, ...YEAR_END);

    expect(done).toMatchObject({
      outcome: "finished",
      counts: { kept: 1, imported: 4, months: 2, marked: 2 },
      message:
        "Imported 4 rows into December 2026 and January 2027. The bank file is kept in Bank statements. Marked 2 rows as needing no receipt.",
    });
    expect(steps).toEqual(ALL_STEPS);
    expect(lines).toEqual([
      "Bank statements: DE…0000_EUR_31-10-2026_0930.csv added",
      `${DECEMBER}: 2 rows added, in a new tab`,
      `${DECEMBER}: 1 row marked`,
      `${JANUARY}: 2 rows added`,
      `${JANUARY}: 1 row marked`,
    ]);
    expect(order).toEqual(["2026 rows", "record rows", "2026 marks", "2027 rows", "record rows", "2027 marks"]);
    isWhole(w);
    expect(await preview(w, csv(...YEAR_END))).toMatchObject({ counts: { new: 0, alreadyIn: 4 }, kept: true });
  });

  it("is kept once, in the folder of its last booking's year", async () => {
    const w = await twoYears();
    await importFile(w, ...YEAR_END);
    const { uploads, folders } = w.fakes.drive;
    const above = (id: string): string[] => {
      const folder = folders.find((f) => f.id === id);
      return folder === undefined ? [] : [...above(folder.parentId), folder.name];
    };
    expect(uploads.map((u) => above(u.folderId))).toEqual([["2027 Demo Finances", "Demo test", "Bank statements"]]);
  });

  it("is one change in the log, which the Runs screen tells by both months", async () => {
    const w = await twoYears();
    await importFile(w, ...YEAR_END);
    const rows = (await logRows(w.fakes, w.toolFolder, 2027)).filter((r) =>
      r.Why!.startsWith("Imported from the bank export"),
    );
    expect(new Set(rows.map((r) => r.Kind))).toEqual(
      new Set(["folder made", "file uploaded", "tab added", "row added"]),
    );
    expect(new Set(rows.map((r) => r.Change)).size).toBe(1);
    expect(rows.filter((r) => r.Tab === LEDGER_TAB).map((r) => r["New value"])).toEqual(["2 lines", "2 lines"]);

    const log = (await (await get(w.app, "/api/log")).json()) as Extract<LogView, { state: "ready" }>;
    const run = (await (await get(w.app, `/api/log/runs/${log.entries[0]!.id}`)).json()) as LogRunView;
    expect(run.lines[0]).toMatchObject({ what: "Imported bank lines into December 2026 and January 2027" });
  });

  it("has the three steps of today when only one year has new rows, and leaves the other sheet alone", async () => {
    const steps = ["Keeping the file in Bank statements", "Adding the rows", "Marking rows that need no receipt"];
    const older = await twoYears();
    recorded(older, USED_IN_DECEMBER, FEE_2027);
    const { done, steps: had } = await importFile(older, ...YEAR_END);
    expect([had, done.message]).toEqual([
      steps,
      "Imported 2 rows into December. The bank file is kept in Bank statements. Marked 1 row as needing no receipt.",
    ]);
    expect([older.next.batches, older.next.writes]).toEqual([[], []]);

    const newer = await twoYears();
    recorded(newer, XMAS, FEE_2026);
    expect(await importFile(newer, ...YEAR_END)).toMatchObject({ steps, done: { counts: { imported: 2, months: 1 } } });
    expect([newer.finance.batches, newer.finance.writes]).toEqual([[], []]);
    for (const w of [older, newer]) expect(counts(w).record).toEqual([2, 2]);
  });

  it("goes by each sheet's own record before go-live", async () => {
    const w = await ownRecords();
    expect((await importFile(w, ...YEAR_END)).done).toMatchObject({ outcome: "finished", counts: { imported: 4 } });
    isWhole(w);
    for (const sheet of [w.finance, w.next]) expect(sheet.tab(LEDGER_TAB).grid.slice(4)).toHaveLength(2);
  });

  it("is only kept when nothing in it is new", async () => {
    const w = await twoYears();
    recorded(w, XMAS, FEE_2026, USED_IN_DECEMBER, FEE_2027);
    expect(await importFile(w, ...YEAR_END)).toMatchObject({
      steps: ["Keeping the file in Bank statements"],
      done: { message: "The bank file is kept in Bank statements. It had no new rows." },
    });
  });
});

const IN_2026 = "The rows for 2026 are in the finance sheet.";
const NONE_2027 = "No row for 2027 was added.";
const AGAIN = "Import the file again afterwards.";
const CHOOSE_AGAIN =
  "Choose the file again: the app then shows Finish the Last Import, a new preview, or why you need support.";
const TRY_AGAIN = "Import the file again, and call support if it keeps happening.";

interface Broken {
  what: string;
  /** Makes the write fail. */
  arm: (w: TwoYears) => void;
  step: number;
  says: string;
  /** What is in then, 2026's and 2027's. */
  rows: [number, number];
  record: [number, number];
  /** What the admin then does, until every line is in once. */
  then: string[];
}

describe("a write that fails, and the same file afterwards", () => {
  const broken: Broken[] = [
    {
      what: "the file in Drive",
      arm: (w) => void (w.fakes.drive.upload = () => Promise.reject(lost())),
      step: 1,
      says: KEEP_FAILED.failed,
      rows: [0, 0],
      record: [0, 0],
      then: ["import 4"],
    },
    {
      what: "the folder the file goes in",
      arm: (w) => void (w.fakes.drive.createFolder = () => Promise.reject(lost())),
      step: 1,
      says: KEEP_FAILED.failed,
      rows: [0, 0],
      record: [0, 0],
      then: ["import 4"],
    },
    {
      what: "2026's rows, refused",
      arm: (w) => failBatch(w.finance, "refused"),
      step: 2,
      says: `The rows couldn't be added, so none of them is in the sheet. ${CHOOSE_AGAIN}`,
      rows: [0, 0],
      record: [0, 0],
      then: ["finish", "import 4"],
    },
    {
      what: "2026's rows, the answer lost and the rows not in",
      arm: (w) => failBatch(w.finance, "not taken"),
      step: 2,
      says: `It isn't known whether the rows for 2026 were added. ${CHOOSE_AGAIN} ${NONE_2027} ${AGAIN}`,
      rows: [0, 0],
      record: [0, 0],
      then: ["finish", "import 4"],
    },
    {
      what: "2026's rows, the answer lost and the rows in",
      arm: (w) => failBatch(w.finance, "taken"),
      step: 2,
      says: `It isn't known whether the rows for 2026 were added. ${CHOOSE_AGAIN} ${NONE_2027} ${AGAIN}`,
      rows: [2, 0],
      record: [0, 0],
      then: ["finish", "import 2", "mark 1"],
    },
    {
      what: "2026's record lines, not in",
      arm: (w) => failBatch(w.tool, "not taken"),
      step: 2,
      says: `The rows for 2026 are in the finance sheet, but the import record may not have them. ${CHOOSE_AGAIN} ${NONE_2027} ${AGAIN}`,
      rows: [2, 0],
      record: [0, 0],
      then: ["finish", "import 2", "mark 1"],
    },
    {
      what: "2026's record lines, in all the same",
      arm: (w) => failBatch(w.tool, "taken"),
      step: 2,
      says: `The rows for 2026 are in the finance sheet, but the import record may not have them. ${CHOOSE_AGAIN} ${NONE_2027} ${AGAIN}`,
      rows: [2, 0],
      record: [2, 0],
      then: ["import 2", "mark 1"],
    },
    {
      what: "the check of 2026's rows, which can't be read",
      arm: (w) => afterBatch(w.finance, () => failOnce(w.finance, "listTabs")),
      step: 2,
      says: `The rows for 2026 were added, but the app couldn't check them, and hasn't marked the ones that need no receipt. Look at them in the finance sheet, then start Mark rows that need no receipt. ${NONE_2027} ${AGAIN}`,
      rows: [2, 0],
      record: [2, 0],
      then: ["import 2", "mark 1"],
    },
    {
      what: "2026's marks",
      arm: (w) => failOnce(w.finance, "writeCells"),
      step: 3,
      says: `The rows for 2026 were added, but the ones that need no receipt may not all be marked. Start Mark rows that need no receipt to do the rest. ${NONE_2027} ${AGAIN}`,
      rows: [2, 0],
      record: [2, 0],
      then: ["import 2", "mark 1"],
    },
    {
      what: "2027's rows, refused",
      arm: (w) => failBatch(w.next, "refused"),
      step: 4,
      says: `${IN_2026} The rows for 2027 couldn't be added, so none of them is in the sheet. ${CHOOSE_AGAIN}`,
      rows: [2, 0],
      record: [2, 0],
      then: ["finish", "import 2"],
    },
    {
      what: "2027's rows, the answer lost and the rows not in",
      arm: (w) => failBatch(w.next, "not taken"),
      step: 4,
      says: `${IN_2026} It isn't known whether the rows for 2027 were added. ${CHOOSE_AGAIN}`,
      rows: [2, 0],
      record: [2, 0],
      then: ["finish", "import 2"],
    },
    {
      what: "2027's rows, the answer lost and the rows in",
      arm: (w) => failBatch(w.next, "taken"),
      step: 4,
      says: `${IN_2026} It isn't known whether the rows for 2027 were added. ${CHOOSE_AGAIN}`,
      rows: [2, 2],
      record: [2, 0],
      then: ["finish", "mark 1"],
    },
    {
      what: "2027's record lines, not in",
      arm: (w) => failBatch(w.tool, "not taken", 2),
      step: 4,
      says: `${IN_2026} The rows for 2027 are in the finance sheet, but the import record may not have them. ${CHOOSE_AGAIN}`,
      rows: [2, 2],
      record: [2, 0],
      then: ["finish", "mark 1"],
    },
    {
      what: "2027's record lines, in all the same",
      arm: (w) => failBatch(w.tool, "taken", 2),
      step: 4,
      says: `${IN_2026} The rows for 2027 are in the finance sheet, but the import record may not have them. ${CHOOSE_AGAIN}`,
      rows: [2, 2],
      record: [2, 2],
      then: ["mark 1"],
    },
    {
      what: "the check of 2027's rows, which can't be read",
      arm: (w) => afterBatch(w.next, () => failOnce(w.next, "listTabs")),
      step: 4,
      says: `${IN_2026} The rows for 2027 were added, but the app couldn't check them, and hasn't marked the ones that need no receipt. Look at them in the finance sheet, then start Mark rows that need no receipt.`,
      rows: [2, 2],
      record: [2, 2],
      then: ["mark 1"],
    },
    {
      what: "2027's marks",
      arm: (w) => failOnce(w.next, "writeCells"),
      step: 5,
      says: `${IN_2026} The rows for 2027 were added, but the ones that need no receipt may not all be marked. Start Mark rows that need no receipt to do the rest.`,
      rows: [2, 2],
      record: [2, 2],
      then: ["mark 1"],
    },
  ];

  it.each(broken)("$what", async ({ arm, step, says, rows, record: lines, then }) => {
    const w = await twoYears();
    const { upload, createFolder } = w.fakes.drive;
    arm(w);
    const { done } = await importFile(w, ...YEAR_END);
    expect(done).toMatchObject({ outcome: "failed", message: `Step ${step} of 5 failed: ${says}` });
    expect(counts(w)).toEqual({ rows, record: lines });
    // Nothing of the file is in what the app keeps of it.
    const kept = w.ctx.problems.get(w.ctx.runs.view()!.problemId!);
    expect(JSON.stringify([done, kept, w.served])).not.toMatch(/EXAMPLE|DE00/);

    Object.assign(w.fakes.drive, { upload, createFolder });
    expect(await doTheRest(w)).toEqual(then);
  });

  it("before go-live, 2027's rows refused: the same file can be imported again at once", async () => {
    const w = await ownRecords();
    failBatch(w.next, "refused");
    const { done } = await importFile(w, ...YEAR_END);
    expect(done.message).toBe(
      `Step 4 of 5 failed: ${IN_2026} The rows for 2027 couldn't be added, so none of them is in the sheet. ${TRY_AGAIN}`,
    );
    expect(await doTheRest(w)).toEqual(["import 2"]);
  });

  it("before go-live, 2026's rows with the answer lost: it names the year nobody knows of", async () => {
    for (const how of ["taken", "not taken"] as const) {
      const w = await ownRecords();
      failBatch(w.finance, how);
      const { done } = await importFile(w, ...YEAR_END);
      expect(done.message).toBe(
        `Step 2 of 5 failed: It isn't known whether the rows for 2026 were added. Choose the file again: its preview shows which rows are in the sheet. ${NONE_2027} ${AGAIN}`,
      );
      expect(await doTheRest(w)).toEqual(how === "taken" ? ["import 2", "mark 1"] : ["import 4"]);
    }
  });

  // Every write is logged before it is made, so without its log row it isn't made.
  const NOT_ADDED = `couldn't be added, so none of them is in the sheet. ${CHOOSE_AGAIN}`;
  const NO_LINES = `are in the finance sheet, but the import record may not have them. ${CHOOSE_AGAIN}`;
  const NO_MARKS =
    "were added, but the ones that need no receipt may not all be marked. Start Mark rows that need no receipt to do the rest.";
  type NotLogged = [
    what: string,
    year: "finance" | "next",
    nth: number,
    says: string,
    rows: number[],
    record: number[],
    then: string[],
  ];
  it.each<NotLogged>([
    ["2026's rows", "finance", 1, `Step 2 of 5 failed: The rows ${NOT_ADDED}`, [0, 0], [0, 0], ["import 4"]],
    [
      "2026's record lines",
      "finance",
      2,
      `Step 2 of 5 failed: The rows for 2026 ${NO_LINES} ${NONE_2027} ${AGAIN}`,
      [2, 0],
      [0, 0],
      ["finish", "import 2", "mark 1"],
    ],
    [
      "2026's marks",
      "finance",
      3,
      `Step 3 of 5 failed: The rows for 2026 ${NO_MARKS} ${NONE_2027} ${AGAIN}`,
      [2, 0],
      [2, 0],
      ["import 2", "mark 1"],
    ],
    [
      "2027's rows",
      "next",
      1,
      `Step 4 of 5 failed: ${IN_2026} The rows for 2027 ${NOT_ADDED}`,
      [2, 0],
      [2, 0],
      ["import 2"],
    ],
    [
      "2027's record lines",
      "next",
      2,
      `Step 4 of 5 failed: ${IN_2026} The rows for 2027 ${NO_LINES}`,
      [2, 2],
      [2, 0],
      ["finish", "mark 1"],
    ],
    [
      "2027's marks",
      "next",
      3,
      `Step 5 of 5 failed: ${IN_2026} The rows for 2027 ${NO_MARKS}`,
      [2, 2],
      [2, 2],
      ["mark 1"],
    ],
  ])("the log, just before %s", async (_what, year, nth, says, rows, lines, then) => {
    const w = await twoYears();
    whilePlanning(w, w[year], year === "finance" ? 2 : 4, async () => {
      const id = await w.fakes.drive.findSpreadsheet(w.toolFolder, "Log 2027");
      failBatch(w.fakes.sheet(id!), "refused", nth);
    });
    expect((await importFile(w, ...YEAR_END)).done.message).toBe(says);
    expect(counts(w)).toEqual({ rows, record: lines });
    expect(await doTheRest(w)).toEqual(then);
  });

  it("a check afterwards that finds a wrong row in 2026 leaves 2027 alone", async () => {
    const w = await twoYears();
    afterBatch(w.finance, () => {
      w.finance.tab(DECEMBER).grid[1]![2] = cell("€99.99");
    });
    const { done } = await importFile(w, ...YEAR_END);
    expect(done.message).toBe(
      `Step 2 of 5 failed: The rows for 2026 were added, but the check afterwards found something in the finance sheet or the import record that isn't as it should be. Call support. ${NONE_2027} ${AGAIN}`,
    );
    expect(counts(w)).toEqual({ rows: [2, 0], record: [2, 0] });
  });
});

describe("just before a year is written", () => {
  it("what changed in 2027 once 2026 is in stops 2027 alone, and says so", async () => {
    const w = await twoYears();
    atItsStart(w, w.next, 4, () => {
      w.next.tab(JANUARY).grid.push(sheetRow({ date: "04.01.2027", amount: "€2.50", vendor: "Typed" }));
    });
    const { done } = await importFile(w, ...YEAR_END);
    expect(done.message).toBe(
      `Step 4 of 5 failed: ${IN_2026} Something changed after the preview, so no row for 2027 was added. Choose the file again and check the new preview.`,
    );
    expect(counts(w)).toEqual({ rows: [2, 1], record: [2, 0] });
    expect(await preview(w, csv(...YEAR_END))).toMatchObject({ counts: { new: 2, alreadyIn: 2 } });
  });

  it("a new record line of 2027's stops 2027, where 2026's own new ones don't", async () => {
    const w = await twoYears();
    atItsStart(w, w.next, 4, () => recorded(w, FEE_2027));
    expect((await importFile(w, ...YEAR_END)).done.message).toContain("so no row for 2027 was added.");
    expect(counts(w).rows).toEqual([2, 0]);
  });

  it("what changed in 2026 stops both, and names no year", async () => {
    const w = await twoYears();
    atItsStart(w, w.finance, 2, () => recorded(w, XMAS));
    expect((await importFile(w, ...YEAR_END)).done.message).toBe(
      "Step 2 of 5 failed: Something changed after the preview, so no row was added. Choose the file again and check the new preview.",
    );
    expect(counts(w).rows).toEqual([0, 0]);
  });

  it("a 2027 sheet that can't be read is never told as rows that were added", async () => {
    const w = await twoYears();
    whilePlanning(w, w.next, 4, () => Promise.reject(lost()));
    expect((await importFile(w, ...YEAR_END)).done.message).toBe(
      `Step 4 of 5 failed: ${NO_GOOGLE} ${IN_2026} The app couldn't read what it needs, so no row for 2027 was added. ${TRY_AGAIN}`,
    );
    expect(await doTheRest(w)).toEqual(["import 2"]);
  });

  it.each([
    ["a sign-in that is gone", () => new AuthError("invalid_grant: EXAMPLE SHOP"), "google-signed-out"],
    ["Google's request limit", () => Object.assign(new Error("EXAMPLE SHOP"), { status: 429 }), "google-busy"],
  ] as const)("%s is told by name when a finance sheet can't be read", async (_, refused, code) => {
    const w = await twoYears();
    atItsStart(w, w.next, 2, () => Promise.reject(refused()));
    expect((await importFile(w, ...YEAR_END)).done.message).toBe(
      `Step 2 of 5 failed: ${PROBLEM_WORDS[code].stuck} The app couldn't read what it needs, so no row was added. ${TRY_AGAIN}`,
    );
    expect(await doTheRest(w)).toEqual(["import 4"]);
  });

  it("a finance sheet that can't be read is never told as an import record that isn't ready", async () => {
    const UNREAD = "The app couldn't read what it needs, so no row";
    // 2027's, which is only looked at for an old record while 2026 is written.
    const first = await twoYears();
    atItsStart(first, first.next, 2, () => Promise.reject(lost()));
    expect((await importFile(first, ...YEAR_END)).done.message).toBe(
      `Step 2 of 5 failed: ${NO_GOOGLE} ${UNREAD} was added. ${TRY_AGAIN}`,
    );
    expect(await doTheRest(first)).toEqual(["import 4"]);

    const second = await twoYears();
    atItsStart(second, second.finance, 4, () => Promise.reject(lost()));
    expect((await importFile(second, ...YEAR_END)).done.message).toBe(
      `Step 4 of 5 failed: ${NO_GOOGLE} ${IN_2026} ${UNREAD} for 2027 was added. ${TRY_AGAIN}`,
    );
    expect(await doTheRest(second)).toEqual(["import 2"]);

    // The year's own sheet, while its old record is still there.
    const old = await twoYears();
    await old.next.addTab(LEDGER_TAB, record(), { hidden: true });
    const readCells = old.next.readCells.bind(old.next);
    old.next.readCells = async (title, range) => {
      if (title === LEDGER_TAB && inStep(old, 4)) throw lost();
      return readCells(title, range);
    };
    expect((await importFile(old, ...YEAR_END)).done.message).toBe(
      `Step 4 of 5 failed: ${NO_GOOGLE} ${IN_2026} ${UNREAD} for 2027 was added. ${TRY_AGAIN}`,
    );
    expect(counts(old)).toEqual({ rows: [2, 0], record: [2, 0] });
  });

  it("a sheet that isn't ready any more is named by its year", async () => {
    const w = await twoYears();
    atItsStart(w, w.next, 4, () => void (w.next.tabs = w.next.tabs.filter((t) => t.title !== "Template")));
    expect((await importFile(w, ...YEAR_END)).done.message).toBe(
      `Step 4 of 5 failed: ${IN_2026} ${NONE_2027} The finance sheet for 2027 isn't ready for an import: It has no Template tab. Call support.`,
    );

    const first = await twoYears();
    atItsStart(first, first.finance, 2, () => {
      first.finance.tabs = first.finance.tabs.filter((t) => t.title !== "Template");
    });
    expect((await importFile(first, ...YEAR_END)).done.message).toBe(
      "Step 2 of 5 failed: The finance sheet for 2026 isn't ready for an import: It has no Template tab. Call support.",
    );
  });

  it("2027's month tabs gone: nothing is said of importing the days before it, which are in", async () => {
    const w = await twoYears();
    atItsStart(w, w.next, 4, () => void (w.next.tabs = w.next.tabs.filter((t) => t.title !== JANUARY)));
    expect((await importFile(w, ...YEAR_END)).done.message).toBe(
      `Step 4 of 5 failed: ${IN_2026} ${NONE_2027} This file has bookings from 2027, but the finance sheet has no months for 2027. Call support.`,
    );
  });

  it("the log is read again before 2027: an import that stopped meanwhile stops it", async () => {
    const w = await twoYears();
    atItsStart(w, w.next, 4, async () => {
      const logged = withLog(w.fakes, demoContext(TOOL_TARGET, { via: "app", why: "Import the bank file" }));
      const why = importWhy("DE…0000.csv", new Date("2027-01-05T08:00:00.000Z"));
      const values = ["06.09.2026", "Other", "1"].map((t) => ({ userEnteredValue: { stringValue: t } }));
      const { sheetId } = w.finance.tab(SEPTEMBER);
      const append = { appendCells: { sheetId, rows: [{ values }], fields: "userEnteredValue" } };
      const sheets = await logged.openSheets(FINANCE_TARGET);
      await logged.under(why, why, () => sheets.batchUpdate([append]));
    });
    expect((await importFile(w, ...YEAR_END)).done.message).toBe(
      `Step 4 of 5 failed: ${IN_2026} ${NONE_2027} An earlier import may not have finished, so nothing can be imported. Call support.`,
    );
    expect(counts(w).rows).toEqual([2, 0]);
  });

  it("an old hidden record with a line the new one lacks stops the import, in the sheet it doesn't write yet too", async () => {
    const w = await twoYears();
    atItsStart(
      w,
      w.finance,
      2,
      async () => void (await w.next.addTab(LEDGER_TAB, [...record(), [cell("a1b2")]], { hidden: true })),
    );
    expect((await importFile(w, ...YEAR_END)).done.message).toBe(
      "Step 2 of 5 failed: The import record isn't ready, so nothing can be imported. Call support.",
    );
    expect(counts(w).rows).toEqual([0, 0]);
  });
});

describe("the run lock", () => {
  it("lost before 2027's write: it adds none of 2027's", async () => {
    const w = await twoYears();
    whilePlanning(w, w.next, 4, () => loseTheLock(w));
    const runId = await start(w, ...YEAR_END);
    const done = (await events(w.app, runId)).at(-1)!;
    expect(done.message).toBe(
      `Step 4 of 5 failed: ${IN_2026} This Mac may have lost the run lock before the rows for 2027 were added, so it added none. Choose the file again: its preview shows what is in the sheet.`,
    );
    freeTheLock(w);
    expect(await doTheRest(w)).toEqual(["import 2"]);
  });

  it("lost during a year's write: that year's rows alone may be in twice", async () => {
    const during = async (year: "finance" | "next") => {
      const w = await twoYears();
      const sheets = w[year];
      const batchUpdate = sheets.batchUpdate.bind(sheets);
      sheets.batchUpdate = async (requests) => {
        await loseTheLock(w);
        return batchUpdate(requests);
      };
      return (await events(w.app, await start(w, ...YEAR_END))).at(-1)!.message;
    };
    const says = (year: number) =>
      `The rows for ${year} were added, but this Mac may have lost the run lock while it added them, so another run may have added them too. Look for rows that are in twice, and call support.`;
    // The other run may have had the same file, so no more is said of 2027 than what this Mac did.
    expect(await during("finance")).toBe(
      `Step 2 of 5 failed: ${says(2026)} This Mac added no row for 2027. Import the file again afterwards.`,
    );
    expect(await during("next")).toBe(`Step 4 of 5 failed: ${IN_2026} ${says(2027)}`);
  });

  it("lost between the years, or the run stopped there: 2026 is done, and the file adds 2027's afterwards", async () => {
    const cut = async (then: (w: TwoYears, runId: () => string) => Promise<unknown>) => {
      const w = await twoYears();
      let id = "";
      const writeCells = w.finance.writeCells.bind(w.finance);
      w.finance.writeCells = async (...args) => {
        w.finance.writeCells = writeCells;
        await writeCells(...args);
        id = lockRecord(w.fakes).run;
        await then(w, () => id);
      };
      const done = (await events(w.app, await start(w, ...YEAR_END))).at(-1)!;
      expect(counts(w)).toEqual({ rows: [2, 0], record: [2, 0] });
      if (lockRecord(w.fakes).run !== "") freeTheLock(w);
      expect(await doTheRest(w)).toEqual(["import 2"]);
      return done;
    };
    expect(await cut((w) => loseTheLock(w))).toMatchObject({
      outcome: "lost-lock",
      counts: { imported: 2, marked: 1 },
    });
    expect(await cut((w, runId) => post(w.app, `/api/runs/${runId()}/stop`))).toMatchObject({
      outcome: "stopped",
      message: "Stopped after step 3 of 5. What it did is kept.",
    });
  });
});

describe("the sentences of one year's import", () => {
  it("name no year, and are today's but for one", () => {
    expect(IMPORT_FAILED.changed).toBe(
      "Something changed after the preview, so no row was added. Choose the file again and check the new preview.",
    );
    expect(Object.values(IMPORT_FAILED).join(" ")).not.toMatch(/ for \d| {2}|undefined/);
  });

  it("send an import that may have stopped half-way to the file again, not to support", () => {
    const { refusedAndBlocked, unknownAndBlocked, recordUnsure } = IMPORT_FAILED;
    for (const says of [refusedAndBlocked, unknownAndBlocked, recordUnsure]) {
      expect(says.endsWith(CHOOSE_AGAIN)).toBe(true);
      expect(says).not.toMatch(/call support/i);
    }
  });
});

describe("three open years", () => {
  const DECEMBER_2025 = "(12) December 2025";
  const XMAS_2025 = booking("28.12.2025", "EXAMPLE SHOP 12", -990);

  /** 2025's sheet beside the two others, with a December that has one typed row. */
  async function threeYears(): Promise<{ w: TwoYears; oldest: FakeSheets }> {
    const w = await twoYears();
    const oldest = w.fakes.sheet("demo-2025");
    const { validation } = w.finance.tab("Template");
    await oldest.addMonth(
      DECEMBER_2025,
      [sheetRow({ date: "01.12.2025", amount: "€3.00", vendor: "Typed" })],
      validation,
    );
    placeTestCopies(w.fakes.drive, PROGRAM, "demo-2025");
    await listSheets(w.fakes, TOOL, [2025, "demo-2025"], [2026, FINANCE], [2027, NEXT]);
    return { w, oldest };
  }

  /** The same with imports that start in the oldest, so that a file can add rows to all three. */
  async function threeToFill(): ReturnType<typeof threeYears> {
    const { w, oldest } = await threeYears();
    w.tool.tab(LEDGER_TAB).grid[0]![1] = cell("01.12.2025");
    const { grid, validation } = w.finance.tab("Template");
    await oldest.addTab("Template", structuredClone(grid), { hidden: true, validation });
    return { w, oldest };
  }

  it("each get their own lines in one run, oldest first, when imports start in the oldest", async () => {
    const { w, oldest } = await threeToFill();

    const { done, lines } = await importFile(w, ...YEAR_END, XMAS_2025);

    expect(done).toMatchObject({
      outcome: "finished",
      counts: { kept: 1, imported: 6, months: 4, marked: 2 },
    });
    expect(lines.map(String).filter((l) => l.startsWith("(") && l.includes("added"))).toEqual([
      `${DECEMBER_2025}: 1 row added`,
      "(8) August 2026: 1 row added, in a new tab",
      `${DECEMBER}: 2 rows added, in a new tab`,
      `${JANUARY}: 2 rows added`,
    ]);
    expect(rowsIn(oldest, DECEMBER_2025)!.map((r) => r[1])).toEqual(["Typed", "Example Shop"]);
    expect(await preview(w, csv(...YEAR_END, XMAS_2025))).toMatchObject({ counts: { new: 0, alreadyIn: 6 } });
  });

  it("leave a year from before imports start as it is, and the other two get theirs", async () => {
    const { w, oldest } = await threeYears();
    const was = structuredClone(oldest.tabs);

    expect(await preview(w, csv(...YEAR_END, XMAS_2025))).toMatchObject({ counts: { new: 4, beforeStart: 2 } });
    const { done } = await importFile(w, ...YEAR_END, XMAS_2025);

    expect(done).toMatchObject({ outcome: "finished", counts: { kept: 1, imported: 4, months: 2, marked: 2 } });
    expect([oldest.tabs, oldest.batches, oldest.writes]).toEqual([was, [], []]);
    isWhole(w);
  });

  describe("an import that stops in the middle one, and the same file afterwards", () => {
    /** Two lines of each year. */
    const FILE = [FEE_2027, USED_IN_DECEMBER, FEE_2026, XMAS, booking("31.12.2025", "EXAMPLE BANK", -250), XMAS_2025];
    const ROWS_2025 = [
      ["01.12.2025", "Typed", ""],
      ["28.12.2025", "Example Shop", ""],
      ["31.12.2025", "Example Bank", "N/A"],
    ];
    const IN_2025 = "The rows for 2025 are in the finance sheet.";
    const RECORD_UNSURE = `The rows for 2026 are in the finance sheet, but the import record may not have them. ${CHOOSE_AGAIN}`;

    /** `rows` and `lines`: how many of 2026's are in its sheet and in the record then. */
    interface InTheMiddle extends Pick<Broken, "what" | "arm" | "step" | "says" | "then"> {
      rows: number;
      lines: number;
    }
    it.each<InTheMiddle>([
      {
        what: "its rows, refused",
        arm: (w) => failBatch(w.finance, "refused"),
        step: 4,
        says: `The rows for 2026 couldn't be added, so none of them is in the sheet. ${CHOOSE_AGAIN} ${NONE_2027}`,
        rows: 0,
        lines: 0,
        then: ["finish", "import 4"],
      },
      {
        what: "its rows, the answer lost and the rows not in",
        arm: (w) => failBatch(w.finance, "not taken"),
        step: 4,
        says: `It isn't known whether the rows for 2026 were added. ${CHOOSE_AGAIN} ${NONE_2027} ${AGAIN}`,
        rows: 0,
        lines: 0,
        then: ["finish", "import 4"],
      },
      {
        what: "its rows, the answer lost and the rows in",
        arm: (w) => failBatch(w.finance, "taken"),
        step: 4,
        says: `It isn't known whether the rows for 2026 were added. ${CHOOSE_AGAIN} ${NONE_2027} ${AGAIN}`,
        rows: 2,
        lines: 0,
        then: ["finish", "import 2", "mark 1"],
      },
      {
        what: "its record lines, not in",
        arm: (w) => failBatch(w.tool, "not taken", 2),
        step: 4,
        says: `${RECORD_UNSURE} ${NONE_2027} ${AGAIN}`,
        rows: 2,
        lines: 0,
        then: ["finish", "import 2", "mark 1"],
      },
      {
        what: "its record lines, in all the same",
        arm: (w) => failBatch(w.tool, "taken", 2),
        step: 4,
        says: `${RECORD_UNSURE} ${NONE_2027} ${AGAIN}`,
        rows: 2,
        lines: 2,
        then: ["import 2", "mark 1"],
      },
      {
        what: "its marks",
        arm: (w) => failOnce(w.finance, "writeCells"),
        step: 5,
        says: `The rows for 2026 were added, but the ones that need no receipt may not all be marked. Start Mark rows that need no receipt to do the rest. ${NONE_2027} ${AGAIN}`,
        rows: 2,
        lines: 2,
        then: ["import 2", "mark 1"],
      },
    ])("$what", async ({ arm, step, says, rows, lines, then }) => {
      const { w, oldest } = await threeToFill();
      const linesOf = (tab: string) => recordLines(w).filter((l) => l.tab === tab);
      arm(w);
      const { done } = await importFile(w, ...FILE);
      expect(done).toMatchObject({ outcome: "failed", message: `Step ${step} of 7 failed: ${IN_2025} ${says}` });

      // 2025 is done, marks and record lines too, and 2027 wasn't written at all.
      expect([rowsIn(oldest, DECEMBER_2025), linesOf(DECEMBER_2025).length]).toEqual([ROWS_2025, 2]);
      expect([rowsIn(w.finance, DECEMBER)?.length ?? 0, linesOf(DECEMBER).length]).toEqual([rows, lines]);
      expect([w.next.batches, w.next.writes, linesOf(JANUARY)]).toEqual([[], [], []]);

      const allIn = () => {
        expect(rowsIn(oldest, DECEMBER_2025)).toEqual(ROWS_2025);
        expect(rowsIn(w.finance, DECEMBER)).toEqual(DECEMBER_ROWS);
        expect(rowsIn(w.next, JANUARY)).toEqual(JANUARY_ROWS);
        expect([DECEMBER_2025, DECEMBER, JANUARY].map((tab) => linesOf(tab).length)).toEqual([2, 2, 2]);
        expect(new Set(recordLines(w).map((l) => l.print)).size).toBe(6);
      };
      expect(await doTheRest(w, FILE, allIn)).toEqual(then);
      expect(await preview(w, csv(...FILE))).toMatchObject({ counts: { new: 0, alreadyIn: 6 } });
    });
  });
});

describe("a line from before imports start", () => {
  it("stays out of both sheets", async () => {
    const w = await twoYears();
    expect(await preview(w, csv(OLD))).toMatchObject({ counts: { new: 0, beforeStart: 1 } });
    expect(rowsIn(w.finance, SEPTEMBER)!.map((r) => r[1])).toEqual(["Typed"]);
  });
});
