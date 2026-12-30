// A bank file over the year end, with two years' finance sheets open and one import record in the tool spreadsheet, through
// the app's HTTP API on the fakes: the preview, which covers both years. The import that follows it is
// app-import-over-years.test.ts's. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { ImportPreview, ImportRefusalKind } from "../src/app/api";
import {
  digestOf,
  planImport,
  type PlannedImport,
  type PreviewWork,
  RECORD_UNREAD,
} from "../src/app/server/import-preview";
import { logReader } from "../src/app/server/log-reader";
import type { CsvBooking } from "../src/sandbox/demo-data/bank-csv";
import { cell, type FakeSheets } from "../src/sandbox/fakes/sheets";
import { resolveDriveTarget } from "../src/shared/config";
import { AuthError } from "../src/shared/google-errors";
import { LOG_TAB } from "../src/shared/log/format";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { LEDGER_TAB, readLedger } from "../src/tools/import-bank-statement/ledger";
import { previewImport } from "../src/tools/import-bank-statement/run";
import { events, FINANCE, PROGRAM } from "./helpers/app-context";
import {
  booking,
  csv,
  FINANCE_TARGET,
  form,
  NAME,
  OLD,
  record,
  SHOP,
  TOOL_TARGET,
  withCookie,
  type World,
} from "./helpers/bank-import";
import { countRequests } from "./helpers/requests";
import {
  FEE_2026,
  FEE_2027,
  FINISHED,
  JANUARY,
  NEXT,
  NEXT_TARGET,
  recorded,
  recordLine,
  type TwoYears,
  twoYears,
  USED_IN_DECEMBER,
  XMAS,
  YEAR_END,
} from "./helpers/two-years";

const post = async (w: World, path: string, body: FormData) =>
  w.app.request(path, { method: "POST", headers: withCookie, body });

async function preview(w: World, ...bookings: CsvBooking[]): Promise<ImportPreview> {
  const res = await post(w, "/api/import/preview", form(csv(...bookings)));
  if (res.status !== 200) throw new Error(`${res.status} ${await res.text()}`);
  return (await res.json()) as ImportPreview;
}

async function ready(w: World, ...bookings: CsvBooking[]) {
  const view = await preview(w, ...bookings);
  if (view.state !== "ready") throw new Error(view.message);
  return view;
}

const file = (...bookings: CsvBooking[]) => ({ name: NAME, bytes: new TextEncoder().encode(csv(...bookings)) });

/** The plan as the run's check makes it, whose years no answer of the preview shows. */
async function planned(w: TwoYears, ...bookings: CsvBooking[]): Promise<PlannedImport> {
  const work: PreviewWork = {
    ports: w.fakes,
    program: PROGRAM,
    financeSheets: [
      { year: 2026, target: FINANCE_TARGET },
      { year: 2027, target: NEXT_TARGET },
    ],
    tool: TOOL_TARGET,
    drive: () => resolveDriveTarget(PROGRAM, {}),
    logs: logReader(w.fakes, PROGRAM, { production: false })!,
    otherRun: async () => null,
  };
  const plan = await planImport(work, file(...bookings));
  if (!("preview" in plan)) throw new Error(plan.message);
  return plan;
}

describe("the preview of a file over the year end", () => {
  it("covers both years at once: each line in its booking year, oldest first, and counts that add up", async () => {
    const w = await twoYears();
    const view = await ready(w, ...YEAR_END);
    expect(view.bookings).toEqual({ first: "20.08.2026", last: "04.01.2027" });
    expect(view.months).toEqual([
      { name: "December 2026", rows: 2, isNew: true },
      { name: "January 2027", rows: 2, isNew: false },
    ]);
    expect(view.rows.map((r) => [r.date, r.month, r.vendor])).toEqual([
      ["28.12.2026", "December 2026", "Example Shop"],
      ["31.12.2026", "December 2026", "Example Bank"],
      ["02.01.2027", "January 2027", "Example Shop"],
      ["04.01.2027", "January 2027", "Example Bank"],
    ]);
    // The pending row has no year, and is one row all the same.
    expect(view.counts).toEqual({ new: 4, alreadyIn: 0, pending: 1, beforeStart: 1 });
    expect(view.notes).toEqual([
      "1 row is still pending at the bank, so it's left out. It comes with a later export, once it's booked.",
      "1 row booked before 01.09.2026, when imports start, is left out.",
    ]);
  });

  it("gives each record's own start date, when the two sheets still keep one each", async () => {
    const w = await twoYears();
    w.tool.tabs = w.tool.tabs.filter((t) => t.title !== LEDGER_TAB);
    await w.finance.addTab(LEDGER_TAB, record(), { hidden: true });
    const later = record();
    later[0] = [cell("Imports start"), cell("03.01.2027")];
    await w.next.addTab(LEDGER_TAB, later, { hidden: true });
    const early = booking("02.01.2027", "EXAMPLE SHOP", -100);
    expect(await ready(w, FEE_2027, early, XMAS, OLD)).toMatchObject({
      counts: { new: 2, alreadyIn: 0, pending: 0, beforeStart: 2 },
      notes: [
        "1 row booked before 01.09.2026, when imports start, is left out.",
        "1 row booked before 03.01.2027, when imports start, is left out.",
      ],
    });
  });

  it("counts the lines of both years that are in the one record", async () => {
    const w = await twoYears();
    recorded(w, XMAS, FEE_2027);
    expect((await ready(w, ...YEAR_END)).counts).toEqual({ new: 2, alreadyIn: 2, pending: 1, beforeStart: 1 });
    recorded(w, FEE_2026, USED_IN_DECEMBER);
    expect(await ready(w, ...YEAR_END)).toMatchObject({
      counts: { new: 0, alreadyIn: 4, pending: 1, beforeStart: 1 },
      months: [],
      kept: false,
    });
  });

  it("notes a possible duplicate of either year", async () => {
    const w = await twoYears();
    const typed = (day: string) => [cell(day), cell("Typed"), cell("€2.50")];
    w.next.tab(JANUARY).grid.push(typed("04.01.2027"));
    expect((await ready(w, FEE_2027, XMAS)).notes).toEqual([
      expect.stringMatching(/^04\.01\.2027, Example Bank, €2\.50 may be a duplicate\./),
    ]);
  });

  it("plans only the sheets the file has lines for", async () => {
    const w = await twoYears();
    await ready(w, SHOP);
    const { names } = countRequests(w.fakes, { [NEXT]: "2027" });
    expect((await ready(w, FEE_2026, XMAS)).counts.new).toBe(2);
    // Asked once, for an old import record of its own.
    expect(names.filter((n) => n.startsWith("2027 "))).toEqual(["2027 listTabs"]);
    w.finance.reads.clear();
    expect((await ready(w, FEE_2027)).counts.new).toBe(1);
    expect(w.next.reads.has("Template")).toBe(true);
    expect(w.finance.reads.size).toBe(0);
  });

  it("reads each year's log once", async () => {
    const w = await twoYears();
    const log = w.fakes.sheet("demo-log-2027");
    await log.addTab(LOG_TAB);
    w.fakes.drive.placeSpreadsheet(w.toolFolder, "demo-log-2027", "Log 2027");
    await ready(w, SHOP);
    const { names } = countRequests(w.fakes, { "demo-log-2027": "log" });
    const reads = async (...bookings: CsvBooking[]) => {
      names.length = 0;
      await ready(w, ...bookings);
      return names.filter((n) => n.startsWith("log "));
    };
    const one = await reads(XMAS);
    expect(one).not.toEqual([]);
    expect(await reads(...YEAR_END)).toEqual(one);
  });

  it("goes by each sheet's own record while both still have theirs", async () => {
    const w = await twoYears();
    const { grid } = w.tool.tab(LEDGER_TAB);
    w.tool.tabs = w.tool.tabs.filter((t) => t.title !== LEDGER_TAB);
    await w.finance.addTab(LEDGER_TAB, structuredClone(grid), { hidden: true });
    expect(await preview(w, ...YEAR_END)).toMatchObject({ state: "refused", kind: "record-not-ready" });
    await w.next.addTab(LEDGER_TAB, structuredClone(grid), { hidden: true });
    expect((await ready(w, ...YEAR_END)).counts.new).toBe(4);
  });
});

describe("the digests", () => {
  it("are one for each year with new rows, and a year's own doesn't change with another year's record lines", async () => {
    const w = await twoYears();
    const before = await planned(w, ...YEAR_END);
    expect(before.parts.map((p) => [p.year, p.target.id])).toEqual([
      [2026, FINANCE],
      [2027, NEXT],
    ]);

    // As the record is once 2026's rows are written, and 2027's aren't.
    recorded(w, XMAS, FEE_2026);
    const after = await planned(w, ...YEAR_END);
    expect(after.parts).toEqual([before.parts[1]]);
    expect(after.preview.digest).not.toBe(before.preview.digest);

    recordLine(w, JANUARY);
    const changed = await planned(w, ...YEAR_END);
    expect(changed.parts[0]!.digest).not.toBe(before.parts[1]!.digest);
  });

  it("count a record line whose month can't be read for every year", async () => {
    const w = await twoYears();
    const before = await planned(w, ...YEAR_END);
    recordLine(w, "January");
    const after = await planned(w, ...YEAR_END);
    for (const i of [0, 1]) expect(after.parts[i]!.digest).not.toBe(before.parts[i]!.digest);
  });

  it("are what the importer's own plan of that year gives", async () => {
    const w = await twoYears();
    const { parts, text, aliases } = await planned(w, ...YEAR_END);
    const result = await previewImport(
      { sheets: w.next, tool: { sheets: w.tool, otherFinanceSheets: [], readLogs: async (y) => noLogs(y) } },
      { fileName: NAME, text, aliases, program: PROGRAM, year: 2027, target: NEXT_TARGET, now: w.fakes.now() },
    );
    expect(result.record).toEqual(readLedger(w.tool.tab(LEDGER_TAB).grid));
    expect(digestOf(result, file(...YEAR_END), PROGRAM, 2027)).toBe(parts[1]!.digest);
  });
});
const noLogs = (years: readonly number[]) => new Map(years.map((y) => [y, null]));

describe("a file that can't be imported", () => {
  const drop = (sheets: FakeSheets, title: string) => void (sheets.tabs = sheets.tabs.filter((t) => t.title !== title));
  const refusal = (kind: ImportRefusalKind, message: string) => ({ state: "refused", kind, message });

  it("names the sheet that isn't ready by its year, whichever it is", async () => {
    for (const [year, sheetOf] of [
      [2026, (w: TwoYears) => w.finance],
      [2027, (w: TwoYears) => w.next],
    ] as const) {
      const w = await twoYears();
      drop(sheetOf(w), "Template");
      expect(await preview(w, ...YEAR_END)).toEqual(
        refusal(
          "sheet-not-ready",
          `The finance sheet for ${year} isn't ready for an import: It has no Template tab. Call support.`,
        ),
      );
    }
  });

  describe("since one of the sheets can't be read", () => {
    const COLD = "socket hang up: EXAMPLE SHOP";
    const down = () => Promise.reject(Object.assign(new Error(COLD), { code: "ECONNRESET" }));
    const says = (year: number, code: keyof typeof PROBLEM_WORDS = "google-unreachable") =>
      `${PROBLEM_WORDS[code].stuck} Couldn't read the finance sheet for ${year}. Try again, and call support if it keeps happening.`;
    const YEARS = [
      [2026, FINANCE],
      [2027, NEXT],
    ] as const;

    /** The preview is refused with these words, and nothing of the error's own is told. */
    async function tells(w: TwoYears, error: string, ...bookings: CsvBooking[]): Promise<void> {
      const res = await post(w, "/api/import/preview", form(csv(...bookings)));
      expect([res.status, await res.json()]).toEqual([502, { error, problemId: expect.any(String) }]);
      expect(w.served.join("\n")).not.toMatch(/EXAMPLE|DE00/);
    }

    it.each(["listTabs", "readCells", "readValidation"] as const)("names its year when %s fails", async (method) => {
      for (const [year, id] of YEARS) {
        const w = await twoYears();
        const sheets = w.fakes.sheet(id);
        const real = sheets[method];
        Object.assign(sheets, { [method]: down });
        await tells(w, says(year), ...YEAR_END);
        // The same kind of problem for support as before.
        expect(w.served.at(-1)).toContain("google-unreachable");
        Object.assign(sheets, { [method]: real });
        expect((await ready(w, ...YEAR_END)).counts.new).toBe(4);
      }
    });

    it("names its year when it can't be opened", async () => {
      for (const [year, id] of YEARS) {
        const w = await twoYears();
        const { openSheets } = w.fakes;
        w.fakes.openSheets = (target) => (target.id === id ? down() : openSheets(target));
        await tells(w, says(year), ...YEAR_END);
      }
    });

    it("names it also when the file has no line for it, and not the import record", async () => {
      const w = await twoYears();
      w.next.listTabs = down;
      await tells(w, says(2027), XMAS);
    });

    it("names the import record, and no year, when it's that one", async () => {
      const w = await twoYears();
      const readCells = w.tool.readCells.bind(w.tool);
      w.tool.readCells = async (title, range) => (title === LEDGER_TAB ? down() : readCells(title, range));
      await tells(w, `${PROBLEM_WORDS["google-unreachable"].stuck} ${RECORD_UNREAD}`, ...YEAR_END);
    });

    it("keeps the app's own words for a sheet with another year's month tab", async () => {
      const w = await twoYears();
      await w.next.addMonth("(2) February 2026", []);
      await tells(
        w,
        'The finance sheet for 2027 has a month tab from 2026, "(2) February 2026". Call support.',
        ...YEAR_END,
      );
    });

    const REASONS = [
      ["a lost connection", down, "google-unreachable"],
      ["a sign-in that is gone", () => Promise.reject(new AuthError(COLD)), "google-signed-out"],
      ["a request limit", () => Promise.reject(Object.assign(new Error(COLD), { status: 429 })), "google-busy"],
    ] as const;

    it.each(REASONS)("names it and the reason when Import is clicked: %s", async (_, fails, code) => {
      const w = await twoYears();
      const body = form(csv(...YEAR_END));
      body.set("digest", (await ready(w, ...YEAR_END)).digest);
      const { readCells } = w.next;
      w.next.readCells = async (title, range) =>
        title === "Template" ? fails() : readCells.call(w.next, title, range);
      const res = await post(w, "/api/import", body);
      expect([res.status, await res.json()]).toEqual([502, { error: says(2027, code), problemId: expect.any(String) }]);
    });
  });

  it("has a line of a year with no finance sheet", async () => {
    const w = await twoYears();
    const next = booking("03.01.2028", "EXAMPLE SHOP", -100);
    expect(await preview(w, next, ...YEAR_END)).toEqual(
      refusal(
        "year-not-in-sheet",
        "This file has bookings from 2028, but there is no finance sheet for 2028. Call support to import them. To import the rows before them now, download the file again with 31.12.2027 as its last day.",
      ),
    );
    expect(await preview(w, next)).toMatchObject({
      message: "This file has bookings from 2028, but there is no finance sheet for 2028. Call support.",
    });
    // Neither sheet was looked at further than its list of tabs.
    expect(w.next.reads.size).toBe(0);
  });

  it("has a line of a year whose sheet has no months", async () => {
    const w = await twoYears();
    drop(w.next, JANUARY);
    expect(await preview(w, ...YEAR_END)).toEqual(
      refusal(
        "year-not-in-sheet",
        "This file has bookings from 2027, but the finance sheet has no months for 2027. Call support to import them. To import the rows before them now, download the file again with 31.12.2026 as its last day.",
      ),
    );
  });

  it("has a new line of a finished year; one in the record is already in, and the sheet is never opened", async () => {
    const w = await twoYears({ list: FINISHED });
    const says = (rows: string) => refusal("year-not-in-sheet", `2026 is finished, but this file has ${rows}`);
    expect(await preview(w, ...YEAR_END)).toEqual(
      says("2 rows from 2026 that aren't in its finance sheet. Call support."),
    );
    recorded(w, XMAS);
    expect(await preview(w, ...YEAR_END)).toEqual(
      says("1 row from 2026 that isn't in its finance sheet. Call support."),
    );

    recorded(w, FEE_2026);
    const view = await ready(w, ...YEAR_END);
    expect(view.counts).toEqual({ new: 2, alreadyIn: 2, pending: 1, beforeStart: 1 });
    expect(view.notes).toContain("1 row booked before 01.09.2026, when imports start, is left out.");
    expect(w.finance.reads.size).toBe(0);
  });

  it("names the year with no sheet first, when another one is finished", async () => {
    const w = await twoYears({ list: FINISHED });
    const next = booking("03.01.2028", "EXAMPLE SHOP", -100);
    expect(await preview(w, next, XMAS)).toMatchObject({
      message: expect.stringMatching(/^This file has bookings from 2028, but /) as string,
    });
  });

  it("meets an old hidden record with a line the new one lacks, in either sheet", async () => {
    for (const sheetOf of [(w: TwoYears) => w.finance, (w: TwoYears) => w.next]) {
      const w = await twoYears();
      await sheetOf(w).addTab(LEDGER_TAB, [...record(), [cell("a1b2")]], { hidden: true });
      for (const line of [XMAS, FEE_2027])
        expect(await preview(w, line)).toMatchObject({ state: "refused", kind: "record-not-ready" });
    }
  });
});

describe("with one finance sheet open", () => {
  it("keeps today's sentences, but says of a year with no finance sheet that there is none", async () => {
    const w = await twoYears({ list: [[2026, FINANCE]] });
    expect(await preview(w, FEE_2027)).toMatchObject({
      kind: "year-not-in-sheet",
      message: "This file has bookings from 2027, but there is no finance sheet for 2027. Call support.",
    });
    w.finance.tab("Template").validation = { options: [], ranges: [] };
    expect(await preview(w, XMAS)).toMatchObject({
      message: "The finance sheet isn't ready for an import: Its Template tab has no Category dropdown. Call support.",
    });
  });
});

describe("the import", () => {
  const start = async (w: World, digest: string) => {
    const body = form(csv(...YEAR_END));
    body.set("digest", digest);
    return post(w, "/api/import", body);
  };

  it("into the one open year goes in beside a finished one's lines, and leaves that sheet alone", async () => {
    const w = await twoYears({ list: FINISHED });
    recorded(w, XMAS, FEE_2026);
    const { digest } = await ready(w, ...YEAR_END);

    const { runId } = (await (await start(w, digest)).json()) as { runId: string };
    expect((await events(w.app, runId)).at(-1)).toMatchObject({
      outcome: "finished",
      counts: { kept: 1, imported: 2, months: 1, marked: 1 },
    });
    expect(w.next.tab(JANUARY).grid.slice(1)).toHaveLength(2);
    expect([w.finance.reads.size, w.finance.batches, w.finance.writes]).toEqual([0, [], []]);
  });
});
