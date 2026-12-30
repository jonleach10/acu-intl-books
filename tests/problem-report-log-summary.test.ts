// The run's log rows as a problem report may give them (#77, plan 77 Q1 (b)): the run ID, the log's year, how many
// rows and how many masked, whether the run started and finished, and each Change row's Time, Change, Kind and Where.
// Never a row's values. Synthetic data: demo people, vendors and IDs.

import { describe, expect, it } from "vitest";
import { LOG_COLUMNS } from "../src/shared/log/format";
import { parseLog } from "../src/shared/log/read";
import type { LogPort } from "../src/shared/log/store";
import { readLogSummary, summariseLog } from "../src/shared/problem-report/log-summary";
import { buildReport, parseRunId } from "../src/shared/problem-report/report";
import { checkReport } from "../src/shared/problem-report/gate";

const RUN = parseRunId("20261114-152005-a1b2c3")!;
const OTHER = "20261114-160000-ffffff";

/** One log row's cells, in the log's column order. Every value column holds a marker a report must never show. */
function row(over: Partial<Record<(typeof LOG_COLUMNS)[number], string>>): string[] {
  const cells: Record<string, string> = {
    Time: "2026-11-14T15:20:05+01:00",
    Run: RUN,
    Person: "MARKER-PERSON The admin (admin@example.org)",
    Why: "MARKER-WHY Example Vendor",
    Tab: "MARKER-TAB (11) November 2026",
    Row: "12",
    Column: "Receipt",
    "Old value": "MARKER-OLD",
    "New value": "MARKER-NEW €12.34",
    What: "MARKER-WHAT scan.pdf (demo-file-id-0000000000000000)",
    From: "MARKER-FROM",
    To: "MARKER-TO",
    Change: `${RUN}-1`,
    Kind: "cell",
    Where: "Finance sheet",
    Via: "app",
    "Row is": "MARKER-ROWIS 14.11.2026 · Example Vendor · €12.34",
    "Old (exact)": "",
    "New (exact)": "",
    Masked: "",
    Undoes: "",
    Version: "0.1.0",
    ...over,
  };
  return LOG_COLUMNS.map((c) => cells[c]!);
}

function runRow(kind: "run started" | "run finished", time: string): string[] {
  return row({ Kind: kind, Where: "Tool spreadsheet", Change: "", Time: time, Row: "", Column: "" });
}

const LOG = [
  row({ Run: OTHER, Change: `${OTHER}-1` }),
  runRow("run started", "2026-11-14T15:20:06+01:00"),
  row({ Time: "2026-11-14T15:20:07+01:00", Change: `${RUN}-1` }),
  row({ Time: "2026-11-14T15:20:08+01:00", Change: `${RUN}-2`, Masked: "yes", Kind: "file moved", Where: "Drive" }),
];

describe("summariseLog", () => {
  it("gives the run's rows as Time, Change, Kind and Where, and counts them", () => {
    const summary = summariseLog(parseLog(LOG, 2026), RUN, 2026);

    expect(summary).toEqual({
      readable: true,
      run: RUN,
      year: 2026,
      rows: 3,
      masked: 1,
      started: true,
      finished: false,
      shown: [
        { time: "2026-11-14T15:20:07+01:00", change: 1, kind: "cell", where: "Finance sheet" },
        { time: "2026-11-14T15:20:08+01:00", change: 2, kind: "file moved", where: "Drive" },
      ],
      earlier: 0,
    });
  });

  it("holds none of a row's values", () => {
    const summary = summariseLog(parseLog(LOG, 2026), RUN, 2026);

    expect(JSON.stringify(summary)).not.toMatch(/MARKER|Example Vendor|admin@example|demo-file-id|12\.34/);
  });

  it("knows a finished run", () => {
    const summary = summariseLog(
      parseLog([...LOG, runRow("run finished", "2026-11-14T15:21:00+01:00")], 2026),
      RUN,
      2026,
    );

    expect(summary).toMatchObject({ rows: 4, started: true, finished: true });
  });

  it("leaves out a row a later version wrote, with a Kind or Where it doesn't know, but counts it", () => {
    const summary = summariseLog(
      parseLog(
        [...LOG, row({ Change: `${RUN}-3`, Kind: "a later kind" }), row({ Change: `${RUN}-4`, Where: "Elsewhere" })],
        2026,
      ),
      RUN,
      2026,
    );

    expect(summary).toMatchObject({ rows: 5, earlier: 0 });
    expect(summary.readable && summary.shown.map((r) => r.change)).toEqual([1, 2]);
  });

  it("leaves out a row whose Change isn't the run's own", () => {
    const summary = summariseLog(
      parseLog([...LOG, row({ Change: `${OTHER}-9` }), row({ Change: "made up" })], 2026),
      RUN,
      2026,
    );

    expect(summary.readable && summary.shown.map((r) => r.change)).toEqual([1, 2]);
  });

  it("keeps the last 50 Change rows and counts the earlier ones", () => {
    const many = Array.from({ length: 53 }, (_, i) => row({ Change: `${RUN}-${i + 1}` }));
    const summary = summariseLog(parseLog(many, 2026), RUN, 2026);

    expect(summary).toMatchObject({ rows: 53, earlier: 3 });
    expect(summary.readable && summary.shown.map((r) => r.change)).toEqual(Array.from({ length: 50 }, (_, i) => i + 4));
  });

  it("gives no rows for a run the log doesn't hold", () => {
    expect(summariseLog(parseLog(LOG, 2026), parseRunId("20261114-170000-000000")!, 2026)).toMatchObject({
      readable: true,
      rows: 0,
      masked: 0,
      started: false,
      finished: false,
      shown: [],
    });
  });

  it("renders in a report that passes the gate", () => {
    const log = summariseLog(parseLog(LOG, 2026), RUN, 2026);
    const text = buildReport(
      {
        id: parseRunId("20261114-153000-abcdef")!,
        made: { now: new Date("2026-11-14T14:30:00Z"), offsetMinutes: 60 },
        version: "0.1.0",
        node: "v22.11.0",
        os: "24.1.0",
        sheet: "test copy",
        code: "step-failed",
        log,
      },
      [],
      { runs: [] },
    );

    expect(checkReport(text, [], { runs: [] })).toEqual({ ok: true });
    expect(text).toContain(`  15:20:08 · ${RUN}-2 · file moved · Drive`);
  });
});

describe("readLogSummary", () => {
  function port(rows: string[][]): LogPort {
    return {
      append: () => Promise.reject(new Error("a summary never appends")),
      read: () => Promise.resolve(rows),
    };
  }

  it("reads the run's year's log once when the run finished in it", async () => {
    const asked: number[] = [];

    const summary = await readLogSummary(async (year) => {
      asked.push(year);
      return port([...LOG, runRow("run finished", "2026-11-14T15:21:00+01:00")]);
    }, RUN);

    expect(asked).toEqual([2026]);
    expect(summary).toMatchObject({ readable: true, year: 2026, rows: 4, finished: true });
  });

  it("reads the next year's log too when the run didn't finish in its own year", async () => {
    const asked: number[] = [];

    const summary = await readLogSummary(async (year) => {
      asked.push(year);
      return year === 2026 ? port(LOG) : null;
    }, RUN);

    expect(asked).toEqual([2026, 2027]);
    expect(summary).toMatchObject({ readable: true, year: 2026, rows: 3, finished: false });
  });

  it("sees a run that crossed New Year's Eve finish, with its rows from both years' logs", async () => {
    // A change goes in the log of the year it happened in (write-path/run.ts), so such a run is in two logs.
    const late = parseRunId("20261231-235800-a1b2c3")!;
    const logs: Record<number, string[][]> = {
      2026: [
        row({ Run: late, Kind: "run started", Where: "Tool spreadsheet", Change: "", Row: "", Column: "" }),
        row({ Run: late, Time: "2026-12-31T23:59:00+01:00", Change: `${late}-1` }),
      ],
      2027: [
        row({ Run: late, Time: "2027-01-01T00:01:00+01:00", Change: `${late}-2` }),
        row({
          Run: late,
          Time: "2027-01-01T00:03:00+01:00",
          Kind: "run finished",
          Where: "Tool spreadsheet",
          Change: "",
          Row: "",
          Column: "",
        }),
      ],
    };

    const summary = await readLogSummary(async (year) => (logs[year] === undefined ? null : port(logs[year])), late);

    expect(summary).toMatchObject({ readable: true, year: 2026, rows: 4, started: true, finished: true, earlier: 0 });
    expect(summary.readable && summary.shown.map((r) => r.change)).toEqual([1, 2]);
  });

  it("says the log isn't readable when the next year's log can't be read", async () => {
    const summary = await readLogSummary(
      async (year) => (year === 2026 ? port(LOG) : Promise.reject(new Error("MARKER-GOOGLE"))),
      RUN,
    );

    expect(summary).toEqual({ readable: false, run: RUN });
  });

  it("says the log isn't readable when Google can't be reached, with the run's ID", async () => {
    const summary = await readLogSummary(() => Promise.reject(new Error("MARKER-GOOGLE demo-sheet-id")), RUN);

    expect(summary).toEqual({ readable: false, run: RUN });
  });

  it("says the log isn't readable when reading its rows fails", async () => {
    const failing: LogPort = { append: () => Promise.resolve(), read: () => Promise.reject(new Error("MARKER")) };

    expect(await readLogSummary(async () => failing, RUN)).toEqual({ readable: false, run: RUN });
  });

  it("gives no rows when the year has no log", async () => {
    expect(await readLogSummary(async () => null, RUN)).toMatchObject({ readable: true, year: 2026, rows: 0 });
  });
});
