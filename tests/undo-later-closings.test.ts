// What a set-aside is to undo when its item's closing never reached the tab (#736, later-closings.ts): the rows it counts
// by, and the lines it leaves open. Pure, on rows built as the write path logs them. Synthetic data only.

import { describe, expect, it } from "vitest";
import { ITEMS_TAB } from "../src/shared/items/line";
import { buildLogRow, type Exact, formatExact, type LogEntry } from "../src/shared/log/format";
import { groupLog, type LogChange, parseLog } from "../src/shared/log/read";
import { closingLanded } from "../src/shared/undo/later-closings";
import type { PlanContext } from "../src/shared/undo/plan";
import { DEMO_PERSON } from "./helpers/log-rows";

const [CLICK, FINISH, AGAIN] = ["20261114-152005-a1b2c3", "20261115-090000-b2c3d4", "20261116-100400-c3d4e5"] as const;
const ADDED = "2026-11-10T08:00:00+01:00";
const INBOX = { path: "2026 Demo Finances / Demo scans", id: "folder-inbox" };
const ASIDE = { path: "2026 Demo Finances / Not business", id: "folder-aside" };
/** Every column a closing logs, in the tab's order. */
const COLUMNS = ["Key", "Added", "Resolved", "Resolved by", "How", "Change", "Dismissed because"];

const exact = (text: string): Exact => (text === "" ? { kind: "empty" } : { kind: "text", text });

type Row = Partial<LogEntry> & { run: string };
function entry({ run, ...over }: Row): LogEntry {
  return {
    ...{ time: new Date("2026-11-14T14:20:05.000Z"), offsetMinutes: 60, run, change: `${run}-1` },
    ...{ person: DEMO_PERSON, why: "The admin set a receipt aside: Not a receipt", via: "app", version: "0.1.0" },
    ...{ kind: "cell", where: "Tool spreadsheet" },
    ...over,
  } as LogEntry;
}

const moved = (over: Partial<LogEntry> = {}, run: string = CLICK): LogEntry =>
  entry({
    ...{ run, kind: "file moved", where: "Drive", what: { name: "Scan 1.pdf", id: "scan-1" } },
    ...{ oldValue: "Scan 1.pdf", newValue: "Scan 1.pdf", from: INBOX, to: ASIDE },
    ...over,
  });

type Cells = Record<string, string>;
/** An open line's cells, and what a closing by `run` gives them, in words: the log masks a run of eight digits. */
const OPEN: Cells = Object.fromEntries(COLUMNS.slice(2).map((column) => [column, ""]));
const WORD: Cells = { [CLICK]: "first", [FINISH]: "second", [AGAIN]: "third" };
const closedBy = (run: string, over: Cells = {}): Cells => ({
  ...{ Resolved: `${WORD[run]} time`, "Resolved by": "The admin", How: "The admin set it aside" },
  Change: `${WORD[run]} change`,
  ...over,
});
const nameOf = (row: number): Cells => ({ Key: `3|file:scan-${row}`, Added: ADDED });

/** The rows of a closing: the cells that name the line as they are, and those it fills. */
const closing = (row: number, run: string, { was = {}, gives = closedBy(run), over = {} }: Partial<Closing> = {}) =>
  Object.entries({ ...nameOf(row), ...gives }).map(([column, now]) =>
    entry({
      ...{ run, tab: ITEMS_TAB, row, column, newExact: exact(now) },
      oldExact: exact(column in nameOf(row) ? now : (was[column] ?? "")),
      ...over,
    }),
  );
interface Closing {
  was: Cells;
  gives: Cells;
  over: Partial<LogEntry>;
}

/** What of the first change landed, with these cells on each line now, by the row the log has for it. */
function landed(rows: LogEntry[], now: Record<number, Cells | "gone">, takenBack: readonly string[] = []) {
  const groups = groupLog(parseLog(rows.map(buildLogRow), 2026));
  const change = groups.changes.get(`${CLICK}-1`)!;
  const ctx = {
    groups,
    isTakenBack: (c: LogChange) => takenBack.includes(c.run),
    cell: ({ tab, row, column }: { tab: string; row: number; column: string }) => {
      const cells = now[row]!;
      if (cells === "gone") return { kind: "row not named", tab, why: "gone" };
      const text = { ...nameOf(row), ...OPEN, ...cells }[column]!;
      // Each line is one further down by now.
      const seen = { text, exact: formatExact(exact(text)) };
      return { where: "Tool spreadsheet", tab, row, col: COLUMNS.indexOf(column), ...seen, seen };
    },
  } as unknown as PlanContext;
  const { change: as, open } = closingLanded(change, ctx);
  return { isAsLogged: as === change, by: [...new Set(as.rows.map((r) => `${r.kind} of ${r.run}`))], as, open };
}
const AS_LOGGED = { isAsLogged: true, open: [] };

describe("a set-aside whose closing never landed", () => {
  it("counts without it while the item is open, and says which line that is", () => {
    const { by, open, as } = landed([moved(), ...closing(2, CLICK)], { 2: OPEN });
    expect(by).toEqual([`file moved of ${CLICK}`]);
    expect(as.targets.map((t) => t.kind)).toEqual(["file"]);
    expect(open.map(({ tab, row }) => [tab, row])).toEqual([[ITEMS_TAB, 2]]);
    // The cells that name the line too, so that a sort since the plan shows.
    expect(open[0]!.cells.map(({ col, seen }) => [COLUMNS[col], "text" in seen && seen.text])).toEqual([
      ["Key", "3|file:scan-2"],
      ["Added", ADDED],
      ["Resolved", ""],
      ["Resolved by", ""],
      ["How", ""],
      ["Change", ""],
    ]);
  });

  it.each([
    ["the admin's second click", {}],
    ["the next run", { How: "No longer in the inbox", "Resolved by": "run second" }],
  ])("counts with the closing of %s in its place", (_, over) => {
    const gives = closedBy(FINISH, over);
    const { by, open, as } = landed([moved(), ...closing(2, CLICK), ...closing(2, FINISH, { gives })], { 2: gives });
    expect([by, open]).toEqual([[`file moved of ${CLICK}`, `cell of ${FINISH}`], []]);
    expect(as.id).toBe(`${CLICK}-1`);
    expect(as.targets.map((t) => t.newest.run)).toEqual([CLICK, ...Array<string>(6).fill(FINISH)]);
  });

  it("goes by the click that landed when a second one failed there too", () => {
    const rows = [moved(), ...closing(2, CLICK), ...closing(2, FINISH), ...closing(2, AGAIN)];
    expect(landed(rows, { 2: closedBy(AGAIN) }).by).toEqual([`file moved of ${CLICK}`, `cell of ${AGAIN}`]);
    expect(landed(rows, { 2: OPEN }).by).toEqual([`file moved of ${CLICK}`]);
  });

  it("takes each of a receipt's items by itself: one that a run closed, and one that is open", () => {
    const rows = [moved(), ...closing(2, CLICK), ...closing(3, CLICK), ...closing(3, FINISH)];
    const { by, open } = landed(rows, { 2: OPEN, 3: closedBy(FINISH) });
    expect([by, open.map((o) => o.row)]).toEqual([[`file moved of ${CLICK}`, `cell of ${FINISH}`], [2]]);
  });
});

describe("a set-aside counts as it is logged", () => {
  const both = [moved(), ...closing(2, CLICK), ...closing(2, FINISH)];
  const [FOUND_LABELLED, DISMISSED] = [
    { was: { How: "Typed" } },
    { gives: closedBy(FINISH, { "Dismissed because": "A copy" }) },
  ];
  it.each<[string, LogEntry[], Record<number, Cells | "gone">]>([
    ["its closing landed", [moved(), ...closing(2, CLICK)], { 2: closedBy(CLICK) }],
    ["a person cleared only a part of its closing", [moved(), ...closing(2, CLICK)], { 2: { How: "Typed" } }],
    ["the item's line is gone", [moved(), ...closing(2, CLICK)], { 2: "gone" }],
    ["somebody changed the later closing", both, { 2: closedBy(FINISH, { How: "Typed" }) }],
    [
      "the item was dismissed since",
      [moved(), ...closing(2, CLICK), ...closing(2, FINISH, DISMISSED)],
      { 2: DISMISSED.gives },
    ],
    [
      "the later closing found the line otherwise",
      [moved(), ...closing(2, CLICK), ...closing(2, FINISH, FOUND_LABELLED)],
      { 2: closedBy(FINISH) },
    ],
    [
      "the later change closed another receipt's item too",
      [...both, ...closing(3, FINISH)],
      { 2: closedBy(FINISH), 3: closedBy(FINISH) },
    ],
    ["the later change moved a file too", [...both, moved({}, FINISH)], { 2: closedBy(FINISH) }],
    [
      "the later change is an undo",
      [moved(), ...closing(2, CLICK), ...closing(2, FINISH, { over: { undoes: `${AGAIN}-1` } })],
      { 2: closedBy(FINISH) },
    ],
    // Nothing says that these are the first change's to take back.
    [
      "the log masked what the later one gave",
      [moved(), ...closing(2, CLICK), ...closing(2, FINISH, { over: { newExact: null } })],
      { 2: closedBy(FINISH) },
    ],
  ])("when %s", (_, rows, now) => {
    expect(landed(rows, now)).toMatchObject(AS_LOGGED);
  });

  it("when the later closing was undone, and a person typed the same again", () => {
    expect(landed(both, { 2: closedBy(FINISH) }, [FINISH])).toMatchObject(AS_LOGGED);
  });

  it.each<[string, LogEntry[]]>([
    [
      "a filing",
      [
        moved(),
        entry({ run: CLICK, where: "Finance sheet", tab: "(10) October 2026", row: 2, column: "Receipt" }),
        ...closing(2, CLICK),
      ],
    ],
    ["a change that moved nothing", closing(2, CLICK)],
    ["a change with no item", [moved()]],
    ["an undo", [moved({ undoes: `${AGAIN}-1` }), ...closing(2, CLICK, { over: { undoes: `${AGAIN}-1` } })]],
  ])("when it is %s", (_, rows) => {
    expect(landed(rows, { 2: OPEN })).toMatchObject(AS_LOGGED);
  });
});
