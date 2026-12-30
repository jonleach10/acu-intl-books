// The log as a list of runs and single changes, in the words the Runs screen shows. Rows are built with
// `buildLogRow` and read back with the log's reader; a row a person edited by hand is planted after that, since the
// builder scrubs. Synthetic data only: any IBAN is DE00.

import { describe, expect, it } from "vitest";
import { buildLogRow, type Exact, type LogEntry } from "../src/shared/log/format";
import { groupLog, type LogGroups, type LogRow, parseLog } from "../src/shared/log/read";
import { REPORT_SENT_WHY } from "../src/shared/problem-report/report";
import { parseMoneyFormat } from "../src/shared/program-format";
import {
  type HistoryChange,
  history,
  historyChanges,
  historyLastRun,
  historyPage,
  IMPORT_NOT_YET,
  REPORT_STAYS,
  UNDO_STOPPED,
} from "../src/shared/undo/history";
import { UNDONE_WHOLE } from "../src/shared/write-path/run";
import { DEMO_PERSON, DEMO_PROGRAM } from "./helpers/log-rows";

const DEC = "(12) December 2026";
const IBAN = "DE00 1234 5678 9012 3456 78";
/** A row number no date, time or amount here holds, so its text in an answer is the row's. */
const ROW = 7777;
const US = { ...DEMO_PROGRAM, dateFormat: "MM/DD/YYYY" as const, moneyFormat: parseMoneyFormat("1.234,56 €")! };

const EMPTY: Exact = { kind: "empty" };
const text = (t: string): Exact => ({ kind: "text", text: t });

/** A run ID from its time, as `newRunId` makes it. */
const RUN_A = "20261215-180105-aaaaaa";
const RUN_B = "20261214-101205-bbbbbb";

/** `at` is Berlin winter time, "2026-12-15 18:01". */
const instant = (at: string) => new Date(`${at.replace(" ", "T")}:05+01:00`);

function entry(run: string, at: string, over: Partial<LogEntry> = {}): LogEntry {
  return {
    time: instant(at),
    offsetMinutes: 60,
    run,
    person: DEMO_PERSON,
    why: "Mark rows that need no receipt",
    change: "",
    kind: "cell",
    where: "Finance sheet",
    via: "app",
    version: "0.1.0",
    ...over,
  };
}
const started = (run: string, at: string, over: Partial<LogEntry> = {}) =>
  entry(run, at, { kind: "run started", where: "Tool spreadsheet", ...over });
const finished = (run: string, at: string, why: string, over: Partial<LogEntry> = {}) =>
  entry(run, at, { kind: "run finished", where: "Tool spreadsheet", why, ...over });
/** A row marked as needing no receipt, one Change. */
const marked = (run: string, n: number, at: string, vendor = `Shop ${n}`, over: Partial<LogEntry> = {}) =>
  entry(run, at, {
    change: `${run}-${n}`,
    why: "Its Category needs no receipt",
    tab: DEC,
    row: ROW,
    column: "Receipt",
    rowIs: `02.12.2026 · ${vendor} · €18.40`,
    oldExact: EMPTY,
    newExact: text("N/A"),
    ...over,
  });
const folderMade = (run: string, n: number, at: string) =>
  entry(run, at, {
    change: `${run}-${n}`,
    kind: "folder made",
    where: "Drive",
    why: "File receipts",
    what: { name: "December", id: `folder-${n}` },
  });

const log = (...entries: LogEntry[]): LogGroups => groupLog(parseLog(entries.map(buildLogRow), 2026));
const list = (groups: LogGroups, going: string | null = null, program: typeof US = DEMO_PROGRAM as typeof US) =>
  history(groups, { program, going });
const lines = (groups: LogGroups, id: string) =>
  historyChanges(groups, id, { program: DEMO_PROGRAM, going: null })!.lines;

describe("the list", () => {
  it("holds runs and single changes together, newest first by their place in the log, never by run ID", () => {
    // The autumn clock change: the run logged second has the earlier local time, and so the earlier ID.
    const first = "20261025-025500-cccccc";
    const second = "20261025-021000-dddddd";
    const single = "20261025-021500-eeeeee";
    const groups = log(
      started(first, "2026-10-25 02:55"),
      finished(first, "2026-10-25 02:56", "Marked 0 rows"),
      started(second, "2026-10-25 02:10"),
      finished(second, "2026-10-25 02:11", "Marked 0 rows"),
      marked(single, 1, "2026-10-25 02:15"),
    );

    expect(list(groups).map((e) => [e.id, e.kind])).toEqual([
      [single, "change"],
      [second, "run"],
      [first, "run"],
    ]);
  });

  it("puts this year's log before last year's, whatever order the years were read in", () => {
    const old = parseLog([started("20261231-100000-aaaaaa", "2026-12-31 10:00")].map(buildLogRow), 2026);
    const now = parseLog([started("20270102-100000-bbbbbb", "2027-01-02 10:00")].map(buildLogRow), 2027);

    expect(list(groupLog([...now, ...old])).map((e) => e.id)).toEqual([
      "20270102-100000-bbbbbb",
      "20261231-100000-aaaaaa",
    ]);
  });

  it("says what an app run was, when, who and how it ended", () => {
    const groups = log(
      started(RUN_A, "2026-12-15 18:01"),
      marked(RUN_A, 1, "2026-12-15 18:02"),
      finished(RUN_A, "2026-12-15 18:03", "Marked 1 row"),
    );

    expect(list(groups)).toEqual([
      {
        id: RUN_A,
        kind: "run",
        what: "Mark rows that need no receipt",
        when: "15.12.2026, 18:01 to 18:03",
        who: "The admin (admin@example.org), in the app",
        ended: "Marked 1 row",
        tags: ["Last Run"],
      },
    ]);
  });

  it("says a command-line run came from the command line, and never names its tool", () => {
    const cli = {
      via: "CLI receipts-inbox file",
      why: "File receipts",
      person: "Support (support@example.org)",
    };
    const groups = log(
      started(RUN_B, "2026-12-14 10:12", cli),
      finished(RUN_B, "2026-12-14 10:15", "Filed 0 receipts", { ...cli, why: "Filed 0 receipts" }),
    );

    const [run] = list(groups);

    const who = "Support (support@example.org), from the command line";
    expect(run).toMatchObject({ what: "File receipts", who, fromCommandLine: true });
    expect(JSON.stringify(run)).not.toMatch(/CLI|receipts-inbox/);
  });

  it("names a single change by its own words, with its one time and no ending", () => {
    const groups = log(marked(RUN_A, 1, "2026-12-15 18:01", "Riverside Cabs"));

    expect(list(groups)).toEqual([
      {
        id: RUN_A,
        kind: "change",
        what: "Marked Riverside Cabs, 02.12.2026, €18.40, December as needing no receipt",
        when: "15.12.2026, 18:01",
        who: "The admin (admin@example.org), in the app",
        ended: null,
        tags: [],
      },
    ]);
  });

  it("counts the others when one action made several changes", () => {
    const three = log(...[1, 2, 3].map((n) => marked(RUN_A, n, "2026-12-15 18:01")));
    const two = log(...[1, 2].map((n) => marked(RUN_A, n, "2026-12-15 18:01")));

    expect(list(three)[0]!.what).toBe(
      "Marked Shop 1, 02.12.2026, €18.40, December as needing no receipt, and 2 more changes",
    );
    expect(list(two)[0]!.what).toMatch(/, and 1 more change$/);
  });

  it("shows dates and amounts in the program's own formats", () => {
    const groups = log(
      marked(RUN_A, 1, "2026-12-15 18:01", "Riverside Cabs", { rowIs: "02.12.2026 · Cabs · 18,40 €" }),
    );

    expect(list(groups, null, US)[0]).toMatchObject({
      when: "12/15/2026, 18:01",
      what: "Marked Cabs, 12/02/2026, 18,40 €, December as needing no receipt",
    });
  });

  it.each([
    ["within one minute", "2026-12-15 18:01", "2026-12-15 18:01", "15.12.2026, 18:01"],
    ["over midnight", "2026-12-15 23:58", "2026-12-16 00:03", "15.12.2026, 23:58 to 16.12.2026, 00:03"],
  ])("gives the times of a run %s", (_what, from, to, when) => {
    const groups = log(started(RUN_A, from), finished(RUN_A, to, "Marked 0 rows"));
    expect(list(groups)[0]!.when).toBe(when);
  });

  it("lists a year's log whose first entry never got in, by what the log says of it", () => {
    const groups = log(
      entry(RUN_A, "2026-12-15 18:01", {
        kind: "log made",
        where: "Drive",
        why: "The first change of 2026 starts its log",
        what: { name: "Log 2026", id: "log-1" },
      }),
    );

    expect(list(groups)[0]).toMatchObject({
      what: "The first change of 2026 starts its log",
      tags: ["Changed Nothing"],
    });
  });
});

describe("how a run ended", () => {
  const unfinished = () => log(started(RUN_A, "2026-12-15 18:01"), marked(RUN_A, 1, "2026-12-15 18:02"));

  it("is Stopped, with what it did kept, when it has no finishing row", () => {
    expect(list(unfinished())[0]).toMatchObject({
      when: "15.12.2026, 18:01 to 18:02",
      ended: "Stopped before the end. What it did is kept.",
      tags: ["Last Run", "Stopped"],
    });
  });

  it("is Going Now when the lock record names that run", () => {
    expect(list(unfinished(), RUN_A)[0]).toMatchObject({
      when: "15.12.2026, from 18:01",
      ended: "Still going. This list fills in when it ends.",
      tags: ["Going Now"],
    });
  });

  it("is Stopped while the lock record names another run", () => {
    expect(list(unfinished(), RUN_B)[0]!.tags).toContain("Stopped");
  });

  it("is its finishing words once it has them, though the lock isn't cleared yet", () => {
    const groups = log(started(RUN_A, "2026-12-15 18:01"), finished(RUN_A, "2026-12-15 18:03", "Marked 0 rows"));

    expect(list(groups, RUN_A)[0]).toMatchObject({ ended: "Marked 0 rows", tags: ["Changed Nothing"] });
  });
});

describe("a run over the New Year whose start is in a log that isn't read", () => {
  const run = "20251231-235900-aaaaaa";
  const start = "A run whose start isn't in this year's or last year's log";

  it("says it was a run, with only what's known: its ending, and when it ended", () => {
    const groups = log(marked(run, 2, "2026-01-01 00:01"), finished(run, "2026-01-01 00:02", "Marked 2 rows"));

    expect(list(groups)).toEqual([
      {
        id: run,
        kind: "run",
        what: start,
        when: "01.01.2026, until 00:02",
        who: "The admin (admin@example.org), in the app",
        ended: "Marked 2 rows",
        tags: ["Last Run"],
      },
    ]);
  });

  it("is Stopped when it never finished, until the last thing it logged", () => {
    expect(list(log(marked(run, 2, "2026-01-01 00:01")))[0]).toMatchObject({
      what: start,
      when: "01.01.2026, until 00:01",
      ended: "Stopped before the end. What it did is kept.",
      tags: ["Last Run", "Stopped"],
    });
  });

  it("isn't said to have changed nothing: what it did before isn't known", () => {
    expect(list(log(finished(run, "2026-01-01 00:02", "Marked 2 rows")))[0]!.tags).toEqual([]);
  });

  it("gives each change its date, since the day it began isn't known", () => {
    const groups = log(marked(run, 2, "2026-01-01 00:01"), finished(run, "2026-01-01 00:02", "Marked 2 rows"));
    expect(lines(groups, run)[0]).toMatchObject({ time: "01.01.2026 at 00:01" });
  });
});

describe("the marks", () => {
  const change = "20261215-190000-cccccc";
  const undo = "20261215-200000-dddddd";
  const nothing = "20261215-210000-eeeeee";

  it("marks the newest run that changed something, passing over a change, an undo and a run that changed nothing", () => {
    const groups = log(
      started(RUN_B, "2026-12-14 10:12"),
      marked(RUN_B, 1, "2026-12-14 10:13"),
      finished(RUN_B, "2026-12-14 10:15", "Marked 1 row"),
      started(RUN_A, "2026-12-15 18:01"),
      marked(RUN_A, 1, "2026-12-15 18:02"),
      finished(RUN_A, "2026-12-15 18:03", "Marked 1 row"),
      marked(change, 1, "2026-12-15 19:00"),
      started(undo, "2026-12-15 20:00"),
      marked(undo, 1, "2026-12-15 20:01", "Shop 1", { undoes: `${RUN_B}-1` }),
      finished(undo, "2026-12-15 20:02", "Undid 1 change"),
      started(nothing, "2026-12-15 21:00"),
      finished(nothing, "2026-12-15 21:01", "Marked 0 rows"),
    );

    expect(list(groups).map((e) => [e.id, e.tags])).toEqual([
      [nothing, ["Changed Nothing"]],
      [undo, ["Undo"]],
      [change, []],
      [RUN_A, ["Last Run"]],
      [RUN_B, []],
    ]);
  });

  it("leaves Last Run on the run before one going now, though the going one has changed something", () => {
    const groups = log(
      started(RUN_B, "2026-12-14 10:12"),
      marked(RUN_B, 1, "2026-12-14 10:13"),
      finished(RUN_B, "2026-12-14 10:15", "Marked 1 row"),
      started(RUN_A, "2026-12-15 18:01"),
      marked(RUN_A, 1, "2026-12-15 18:02"),
    );

    expect(list(groups, RUN_A).map((e) => e.tags)).toEqual([["Going Now"], ["Last Run"]]);
  });

  it("says a stopped run changed nothing, but not a going one that may still", () => {
    const groups = log(started(RUN_A, "2026-12-15 18:01"));

    expect(list(groups)[0]!.tags).toEqual(["Stopped", "Changed Nothing"]);
    expect(list(groups, RUN_A)[0]!.tags).toEqual(["Going Now"]);
  });
});

describe("the last run with its changes", () => {
  const opts = (going: string | null = null) => ({ program: DEMO_PROGRAM, going });

  it("is the entry marked Last Run, however many entries came after it", () => {
    const groups = log(
      started(RUN_B, "2026-12-14 10:12"),
      marked(RUN_B, 1, "2026-12-14 10:13", "Riverside Cabs"),
      finished(RUN_B, "2026-12-14 10:15", "Marked 1 row"),
      ...Array.from({ length: 25 }, (_, i) =>
        marked(`20261215-1801${String(i).padStart(2, "0")}-aaaaaa`, 1, "2026-12-15 18:01"),
      ),
    );

    expect(historyPage(history(groups, opts()), null)!.entries.flatMap((e) => e.tags)).toEqual([]);
    expect(historyLastRun(groups, opts())).toMatchObject({
      entry: { id: RUN_B, ended: "Marked 1 row", tags: ["Last Run"] },
      lines: [{ what: "Marked Riverside Cabs, 02.12.2026, €18.40, December as needing no receipt" }],
      nothingAfter: 0,
    });
  });

  it("comes with how many runs that ended after it changed nothing, more than a page of them too", () => {
    const stopped = "20261215-170000-cccccc";
    const undo = "20261215-171000-dddddd";
    const groups = log(
      started("20261213-100000-eeeeee", "2026-12-13 10:00"),
      finished("20261213-100000-eeeeee", "2026-12-13 10:01", "Marked 0 rows"), // Before it, so not counted.
      started(RUN_B, "2026-12-14 10:12"),
      marked(RUN_B, 1, "2026-12-14 10:13"),
      finished(RUN_B, "2026-12-14 10:15", "Marked 1 row"),
      ...Array.from({ length: 21 }, (_, i) => `20261215-1601${String(i).padStart(2, "0")}-ffffff`).flatMap((run) => [
        started(run, "2026-12-15 16:01"),
        finished(run, "2026-12-15 16:02", "Marked 0 rows"),
      ]),
      started(stopped, "2026-12-15 17:00"), // Stopped before it changed anything.
      marked("20261215-170500-abcdef", 1, "2026-12-15 17:05"), // The admin's single change.
      started(undo, "2026-12-15 17:10"),
      marked(undo, 1, "2026-12-15 17:11", "Shop 1", { undoes: `${RUN_B}-1` }),
      finished(undo, "2026-12-15 17:12", "Undid 1 change"),
      started(RUN_A, "2026-12-15 18:01"), // Going: it may still change something.
    );

    expect(historyLastRun(groups, opts(RUN_A))).toMatchObject({ entry: { id: RUN_B }, nothingAfter: 22 });
  });

  it("is none when no run changed anything, or the only one that did is still going", () => {
    const nothing = log(started(RUN_B, "2026-12-14 10:12"), finished(RUN_B, "2026-12-14 10:15", "Marked 0 rows"));
    const going = log(started(RUN_A, "2026-12-15 18:01"), marked(RUN_A, 1, "2026-12-15 18:02"));

    expect(historyLastRun(nothing, opts())).toBeNull();
    expect(historyLastRun(going, opts(RUN_A))).toBeNull();
  });
});

describe("a run's changes", () => {
  it("come in the order they were made, each with its time, its words and its reason", () => {
    // Change 1's second row lands after change 2's: a keyed change's rows aren't always together.
    const groups = log(
      started(RUN_A, "2026-12-15 18:01"),
      marked(RUN_A, 1, "2026-12-15 18:02", "Riverside Cabs"),
      marked(RUN_A, 2, "2026-12-15 18:03", "City Transit", { why: "Marked by hand" }),
      marked(RUN_A, 1, "2026-12-15 18:04", "Riverside Cabs", { column: "Details", newExact: text("Taxi") }),
      finished(RUN_A, "2026-12-15 18:05", "Marked 2 rows"),
    );

    expect(lines(groups, RUN_A)).toEqual([
      {
        kind: "change",
        id: `${RUN_A}-1`,
        time: "18:02",
        what: "Marked Riverside Cabs, 02.12.2026, €18.40, December as needing no receipt",
        why: "Its Category needs no receipt",
        undone: null,
        noUndo: null,
      },
      {
        kind: "change",
        id: `${RUN_A}-2`,
        time: "18:03",
        what: "Marked City Transit, 02.12.2026, €18.40, December as needing no receipt",
        why: "Marked by hand",
        undone: null,
        noUndo: null,
      },
    ]);
  });

  it("give the date too when a change was made on a later day than the run began", () => {
    const groups = log(started(RUN_A, "2026-12-15 23:58"), marked(RUN_A, 1, "2026-12-16 00:03"));
    expect(lines(groups, RUN_A)[0]).toMatchObject({ time: "16.12.2026 at 00:03" });
  });

  it("say when one was undone, and when only part of it was", () => {
    const undo = "20261216-091200-cccccc";
    const groups = log(
      started(RUN_A, "2026-12-15 18:01"),
      marked(RUN_A, 1, "2026-12-15 18:02"),
      marked(RUN_A, 2, "2026-12-15 18:02"),
      marked(RUN_A, 3, "2026-12-15 18:02"),
      marked(undo, 1, "2026-12-16 09:12", "Shop 1", { undoes: `${RUN_A}-1` }),
      entry(undo, "2026-12-16 09:12", {
        change: `${undo}-1`,
        kind: "undo",
        where: "Tool spreadsheet",
        why: UNDONE_WHOLE,
        undoes: `${RUN_A}-1`,
      }),
      marked(undo, 2, "2026-12-16 09:13", "Shop 2", { undoes: `${RUN_A}-2` }),
    );

    expect(lines(groups, RUN_A).map((l) => l.kind === "change" && l.undone)).toEqual([
      "Undone on 16.12.2026 at 09:12",
      "Its undo on 16.12.2026 at 09:13 didn't finish",
      null,
    ]);
  });

  it("are none for a run that changed nothing, and null for one the logs don't hold", () => {
    const groups = log(started(RUN_A, "2026-12-15 18:01"));

    expect(lines(groups, RUN_A)).toEqual([]);
    expect(historyChanges(groups, RUN_B, { program: DEMO_PROGRAM, going: null })).toBeNull();
  });

  it("come with the entry the list gives", () => {
    const groups = log(started(RUN_A, "2026-12-15 18:01"), marked(RUN_A, 1, "2026-12-15 18:02"));
    const opts = { program: DEMO_PROGRAM, going: null };

    expect(historyChanges(groups, RUN_A, opts)!.entry).toEqual(history(groups, opts)[0]);
  });
});

describe("what the log alone says of undoing", () => {
  const undo = "20261216-091200-cccccc";
  const opts = (going: string | null = null) => ({ program: DEMO_PROGRAM, going });
  const run = [
    started(RUN_A, "2026-12-15 18:01"),
    marked(RUN_A, 1, "2026-12-15 18:02"),
    marked(RUN_A, 2, "2026-12-15 18:02"),
    finished(RUN_A, "2026-12-15 18:03", "Marked 2 rows"),
  ];
  const undoRow = (id: string, n: number, why: string) =>
    entry(id, "2026-12-16 09:12", {
      change: `${id}-${n}`,
      kind: "undo",
      where: "Tool spreadsheet",
      why,
      undoes: `${RUN_A}-${n}`,
    });
  /** An undo run's start, and its first `n` changes, each back whole. */
  const undoing = (id: string, ...ns: number[]) => [
    started(id, "2026-12-16 09:12", { why: "Undo the last run" }),
    ...ns.flatMap((n) => [
      marked(id, n, "2026-12-16 09:12", `Shop ${n}`, { undoes: `${RUN_A}-${n}`, newExact: EMPTY }),
      undoRow(id, n, UNDONE_WHOLE),
    ]),
  ];
  const stoppedIn = (going: string | null, ...rows: LogEntry[]) =>
    historyLastRun(log(...run, ...rows), opts(going))!.undoStopped;

  it("is that an undo's own change can't be undone, and neither can an import's, nor the run it was", () => {
    const imported = log(
      ...run,
      started(RUN_B, "2026-12-15 19:00", { why: "Import the bank export" }),
      marked(RUN_B, 1, "2026-12-15 19:01", "Shop 1", { kind: "row added" }),
    );
    expect(historyLastRun(imported, opts())).toMatchObject({
      noUndo: IMPORT_NOT_YET,
      lines: [{ noUndo: IMPORT_NOT_YET }],
    });
    const undone = log(...run, ...undoing(undo, 1));
    expect(lines(undone, undo)).toMatchObject([{ noUndo: "An undo can't be undone" }]);
    expect(historyLastRun(undone, opts())!.noUndo).toBeNull();
  });

  it("is that sending a report to support can't be undone, also when only its folder was made", () => {
    const sent = (n: number, over: Partial<LogEntry>) =>
      entry(RUN_B, "2026-12-15 19:00", { change: `${RUN_B}-${n}`, where: "Drive", why: REPORT_SENT_WHY, ...over });
    const folder = sent(1, { kind: "folder made", what: { name: "Problem reports", id: "folder-1" } });
    const file = sent(1, { kind: "file uploaded", what: { name: `${RUN_A}.txt`, id: "file-1" } });
    for (const rows of [[folder], [file], [folder, file]])
      expect(lines(log(...rows), RUN_B)).toMatchObject([{ noUndo: REPORT_STAYS }]);
    expect(lines(log(folder, file), RUN_B)).toMatchObject([{ what: expect.stringContaining(`${RUN_A}.txt`) }]);

    // Any other file added can be undone, and so can a change that also wrote a cell, whatever its Why says.
    const other = sent(1, { kind: "file uploaded", why: "File receipts", what: { name: "a.pdf", id: "file-1" } });
    expect(lines(log(other), RUN_B)).toMatchObject([{ noUndo: null }]);
    const cellToo = marked(RUN_B, 1, "2026-12-15 19:00", "Shop 1", { why: REPORT_SENT_WHY });
    expect(lines(log(file, cellToo), RUN_B)).toMatchObject([{ noUndo: null }]);
  });

  it("is that the last run's undo stopped, while it has changes it never got to", () => {
    expect(stoppedIn(null)).toBeNull();
    expect(stoppedIn(null, ...undoing(undo, 1))).toBe(UNDO_STOPPED);
    // It got to every one, or said that it kept the rest, and only its last row is missing.
    expect(stoppedIn(null, ...undoing(undo, 1, 2))).toBeNull();
    expect(
      stoppedIn(null, ...undoing(undo, 1), undoRow(undo, 2, "Changed by hand in the sheet since the run")),
    ).toBeNull();
  });

  it("isn't that any more once a run goes, or another undo of it ended", () => {
    const again = "20261216-101200-dddddd";
    const rows = [...undoing(undo, 1), started(again, "2026-12-16 10:12", { why: "Undo the last run" })];
    expect(stoppedIn(again, ...rows)).toBeNull();
    // That one stopped before its first change, so the one before it is still to finish.
    expect(stoppedIn(null, ...rows)).toBe(UNDO_STOPPED);
    const ended = [...undoing(undo, 1), ...undoing(again, 2), finished(again, "2026-12-16 10:13", "Undid 1 change")];
    expect(stoppedIn(null, ...ended)).toBeNull();
  });

  it("is about the last run only: an undo that stopped is over once another run changed something", () => {
    const later = [
      ...undoing(undo, 1),
      started(RUN_B, "2026-12-16 11:00"),
      marked(RUN_B, 1, "2026-12-16 11:01"),
      finished(RUN_B, "2026-12-16 11:02", "Marked 1 row"),
    ];
    expect(historyLastRun(log(...run, ...later), opts())).toMatchObject({ entry: { id: RUN_B }, undoStopped: null });
  });
});

describe("groups", () => {
  const run = (...changes: LogEntry[]) => log(started(RUN_A, "2026-12-15 18:01"), ...changes);
  const nMarked = (n: number, from = 1) =>
    Array.from({ length: n }, (_, i) => marked(RUN_A, from + i, "2026-12-15 18:02"));
  /** Each line as its words, and a group's as how many it holds. */
  const shape = (groups: LogGroups) =>
    lines(groups, RUN_A).map((l) => (l.kind === "change" ? l.what.split(",")[0] : [l.words, l.changes.length]));

  it("aren't made of three changes of one kind", () => {
    expect(shape(run(...nMarked(3)))).toEqual(["Marked Shop 1", "Marked Shop 2", "Marked Shop 3"]);
  });

  it("give the first two of four, then the count of the rest, with the rest inside", () => {
    const groups = run(...nMarked(4));

    expect(shape(groups)).toEqual(["Marked Shop 1", "Marked Shop 2", ["Marked 2 more rows as needing no receipt", 2]]);
    const last = lines(groups, RUN_A).at(-1)!;
    expect(last.kind === "more" && last.changes.map((c: HistoryChange) => c.what.split(",")[0])).toEqual([
      "Marked Shop 3",
      "Marked Shop 4",
    ]);
  });

  it("say the ticket's example, and part thousands", () => {
    expect(shape(run(...nMarked(14))).at(-1)).toEqual(["Marked 12 more rows as needing no receipt", 12]);
    expect(shape(run(...nMarked(1202))).at(-1)).toEqual(["Marked 1,200 more rows as needing no receipt", 1200]);
  });

  it("sit where their third change was made, and leave another kind alone", () => {
    const groups = run(
      ...nMarked(2),
      folderMade(RUN_A, 3, "2026-12-15 18:03"),
      ...nMarked(1, 4),
      folderMade(RUN_A, 5, "2026-12-15 18:04"),
      ...nMarked(1, 6),
    );

    expect(shape(groups)).toEqual([
      "Marked Shop 1",
      "Marked Shop 2",
      "Made the folder December",
      ["Marked 2 more rows as needing no receipt", 2],
      "Made the folder December",
    ]);
  });
});

describe("what never reaches a string", () => {
  /** A log a person edited by hand: an IBAN in every text column, past the builder's scrub. */
  function planted(): LogGroups {
    const rows = parseLog(
      [
        started(RUN_A, "2026-12-15 18:01"),
        ...Array.from({ length: 5 }, (_, i) => marked(RUN_A, i + 1, "2026-12-15 18:02")),
        ...Array.from({ length: 5 }, (_, i) =>
          entry(RUN_A, "2026-12-15 18:02", {
            change: `${RUN_A}-${i + 6}`,
            kind: "file moved",
            where: "Drive",
            what: { name: "Scan.pdf", id: `scan-${i}` },
            to: { path: "2026 / Duplicates", id: "folder-dup" },
          }),
        ),
        finished(RUN_A, "2026-12-15 18:03", "Marked 5 rows"),
        marked(RUN_B, 1, "2026-12-15 19:00"),
      ].map(buildLogRow),
      2026,
    );
    return groupLog(
      rows.map((r): LogRow => ({
        ...r,
        person: `${r.person} ${IBAN}`,
        why: `${r.why} ${IBAN}`,
        rowIs: r.rowIs === "" ? "" : `02.12.2026 · Transfer ${IBAN} · €18.40`,
        what: r.what === "" ? "" : `Scan ${IBAN}.pdf (scan-1)`,
        to: r.to === "" ? "" : `2026 / Duplicates ${IBAN} [folder-dup]`,
      })),
    );
  }

  it("is a bank identifier, wherever the log held one", () => {
    const groups = planted();
    const all = JSON.stringify([list(groups), lines(groups, RUN_A), lines(groups, RUN_B)]);

    expect(all).toContain("more files to Duplicates …");
    expect(all).not.toMatch(/DE00|\d{4} \d{4}/);
  });

  it("is a bank identifier in a time the reader can't read, or in the run's own ID", () => {
    const rows = parseLog([marked(RUN_A, 1, "2026-12-15 18:02")].map(buildLogRow), 2026);
    const groups = groupLog(rows.map((r) => ({ ...r, time: IBAN, run: IBAN })));

    expect(JSON.stringify(list(groups))).not.toMatch(/DE00|\d{4} \d{4}/);
  });

  it("is a row number", () => {
    const groups = log(
      started(RUN_A, "2026-12-15 18:01"),
      ...[1, 2, 3, 4].map((n) => marked(RUN_A, n, "2026-12-15 18:02")),
    );

    expect(groups.rows.some((r) => r.row === ROW)).toBe(true);
    expect(JSON.stringify([list(groups), lines(groups, RUN_A)])).not.toContain(String(ROW));
  });
});

describe("a page of the list", () => {
  const entries = list(
    log(
      ...Array.from({ length: 45 }, (_, i) =>
        marked(`20261215-1801${String(i).padStart(2, "0")}-aaaaaa`, 1, "2026-12-15 18:01"),
      ),
    ),
  );

  it("is the newest 20, then the 20 after an entry, until there are no more", () => {
    const first = historyPage(entries, null)!;
    const second = historyPage(entries, first.entries.at(-1)!.id)!;
    const third = historyPage(entries, second.entries.at(-1)!.id)!;

    expect([first, second, third].map((p) => [p.entries.length, p.more])).toEqual([
      [20, true],
      [20, true],
      [5, false],
    ]);
    expect([...first.entries, ...second.entries, ...third.entries]).toEqual(entries);
  });

  it("says there are no more when the last page is a full one, and nothing comes after the oldest", () => {
    expect(historyPage(entries.slice(0, 20), null)!.more).toBe(false);
    expect(historyPage(entries, entries.at(-1)!.id)).toEqual({ entries: [], more: false });
  });

  it("is null for an entry the list doesn't hold", () => {
    expect(historyPage(entries, RUN_B)).toBeNull();
  });
});
