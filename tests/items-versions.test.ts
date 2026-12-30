// The program's two Macs can run different versions of the app on one Needs attention tab. Here a newer version writes
// lines, and an older one reads the tab, plans a run and writes what it planned. Made-up kinds, files and texts.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import type { HoldsCodec } from "../src/shared/items/holds";
import { formatKey, type ItemKey } from "../src/shared/items/key";
import { KINDS, type Kinds } from "../src/shared/items/kinds";
import {
  cellTexts,
  type FoundItem,
  ITEM_COLUMNS,
  type ItemColumn,
  type LineToWrite,
  lineTexts,
  newLine,
  readLines,
  rowOf,
  type StoredLine,
} from "../src/shared/items/line";
import { planLines } from "../src/shared/items/plan";

const ADDED = "2026-11-14T15:20:05+01:00";
const NOW = "2026-11-15T09:00:00+01:00";

const codec = (version: number): HoldsCodec<{ note: string }> => ({
  version,
  googleIds: [],
  read: ({ note }) => (typeof note === "string" ? { note } : null),
});
const withKind9 = (holds?: HoldsCodec): Kinds => new Map([...KINDS, [9, { ...KINDS.get(9)!, holds }]]);

/** This version, whose kind 9 holds version 1. */
const OLDER = withKind9(codec(1));
/** A later one: kind 9 holds version 2, there is a kind 13, and the tab has a column more, in the middle. */
const NEWER: Kinds = new Map([...withKind9(codec(2)), [13, { ...KINDS.get(2)!, number: 13, holds: codec(1) }]]);
const HEADER = [...ITEM_COLUMNS.slice(0, 5), "Later column", ...ITEM_COLUMNS.slice(5)];

const proposal = (cents: number): ItemKey => ({
  kind: 9,
  subject: {
    type: "row",
    tab: "(7) July 2026",
    date: { year: 2026, month: 7, day: 14 },
    cents,
    place: 1,
  },
  fingerprint: "aaaaaaa",
});
const LATER_KIND: ItemKey = { kind: 13, subject: { type: "file", fileId: "demo-file-1" }, fingerprint: null };
const A = proposal(100);
const B = proposal(200);

const found = (key: ItemKey, holds: object | null = { note: "Example" }): FoundItem => ({
  key,
  month: { year: 2026, month: 7 },
  what: "Example Books",
  where: "Finance sheet",
  waitFrom: null,
  holds,
});

/** A line as a version with these kinds writes it, with something in the later column. */
function written(key: ItemKey, kinds: Kinds, over: Partial<LineToWrite> = {}): string[] {
  const row = rowOf(lineTexts({ ...newLine(found(key), ADDED), ...over }, kinds), HEADER);
  row[HEADER.indexOf("Later column")] = "from the newer version";
  return row;
}
const DISMISSED = { resolved: NOW, dismissedBecause: "Not ours" };

const read = (tab: string[][], kinds: Kinds) =>
  readLines(
    tab.map((r) => r.map((t) => cell(t))),
    kinds,
  );

/** What the older version plans for a kind when a run that checked everything finds these keys. */
function olderPlans(tab: string[][], keys: ItemKey[], kind = 9, kinds = OLDER) {
  const { add, close } = planLines(
    read(tab, kinds),
    kind,
    { items: keys.map((k) => found(k)), checked: "everything" },
    kinds,
  );
  return { add: add.map((i) => formatKey(i.key, kinds)), close: close.map((l) => l.row) };
}

/** The tab after the older version's run: the closing cells of each line to close, by column, and each new line. */
function afterOlderRun(tab: string[][], keys: ItemKey[]): string[][] {
  const items = keys.map((k) => found(k));
  const { add, close } = planLines(read(tab, OLDER), 9, { items, checked: "everything" }, OLDER);
  const after = tab.map((r) => [...r]);
  for (const { row } of close) {
    const closing = cellTexts({ resolved: NOW, resolvedBy: { run: "20261115-090000-a1b2c3" }, how: "Gone in a run" });
    for (const [column, text] of Object.entries(closing)) after[row - 1]![HEADER.indexOf(column)] = text;
  }
  return [...after, ...add.map((i) => rowOf(lineTexts(newLine(i, NOW), OLDER), HEADER))];
}

describe("an older version, on a line with a kind, a column and a Holds it doesn't know", () => {
  const tab = [HEADER, written(LATER_KIND, NEWER)];

  it("keeps the line as unknown, with every cell it has a name for", () => {
    const cells = Object.fromEntries(ITEM_COLUMNS.map((c): [ItemColumn, string] => [c, tab[1]![HEADER.indexOf(c)]!]));
    expect(read(tab, OLDER)).toEqual([{ known: false, row: 2, cells }]);
  });

  it("plans nothing for it, whichever kind the run is for, and can't plan the kind itself", () => {
    for (const kind of OLDER.keys()) expect(olderPlans(tab, [], kind)).toEqual({ add: [], close: [] });
    expect(() => olderPlans(tab, [], 13)).toThrow("No kind 13");
  });
});

describe("an older version, on an open line of a kind it knows with a later version's Holds", () => {
  const tab = [HEADER, written(A, NEWER)];

  it("reads the line, and says its Holds is from a later version", () => {
    expect(read(tab, OLDER)).toMatchObject([
      { known: true, row: 2, key: A, holds: { state: "later", text: '{"v":2,"note":"Example"}' } },
    ]);
  });

  it("never closes it, though its cause is gone for the older version", () => {
    expect(olderPlans(tab, [])).toEqual({ add: [], close: [] });
  });

  it("adds no second line beside it when it finds the item too", () => {
    expect(olderPlans(tab, [A])).toEqual({ add: [], close: [] });
  });

  it("does the same when it has no Holds for that kind at all", () => {
    for (const keys of [[], [A]]) expect(olderPlans(tab, keys, 9, withKind9())).toEqual({ add: [], close: [] });
  });

  it("closes no other open line of the same key either, so the next run adds none beside it", () => {
    for (const rows of [
      [written(A, NEWER), written(A, OLDER)],
      [written(A, OLDER), written(A, NEWER)],
    ]) {
      const after = afterOlderRun([HEADER, ...rows], []);
      expect(after).toEqual([HEADER, ...rows]);
      expect(olderPlans(after, [A])).toEqual({ add: [], close: [] });
    }
  });

  it("leaves a dismissed one dismissed", () => {
    expect(olderPlans([HEADER, written(A, NEWER, DISMISSED)], [A])).toEqual({ add: [], close: [] });
  });

  it("still closes a line whose Holds somebody garbled by hand, which no version can read", () => {
    for (const garbled of ["not JSON", '{"note":"no version"}', '{"v":1}']) {
      const row = written(A, OLDER);
      row[HEADER.indexOf("Holds")] = garbled;
      expect(olderPlans([HEADER, row], []).close).toEqual([2]);
    }
  });
});

describe("an older version's run on a newer version's tab", () => {
  const lines = [written(LATER_KIND, NEWER), written(A, NEWER), written(B, OLDER)];
  const before = [HEADER, ...lines];
  const C = proposal(300);

  it("changes only the closing cells of the line it closes, and adds its own at the end", () => {
    const after = afterOlderRun(before, [C]);
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3));
    const changed = HEADER.filter((_, i) => after[3]![i] !== before[3]![i]);
    expect(changed).toEqual(["Resolved", "Resolved by", "How"]);
    expect(after).toHaveLength(5);
    expect(after[4]![HEADER.indexOf("Later column")]).toBe("");
  });

  it("leaves the newer version's lines as it wrote them, for the newer version to read", () => {
    const after = read(afterOlderRun(before, [C]), NEWER);
    expect(after.slice(0, 2)).toEqual(read(before, NEWER).slice(0, 2));
    expect(after.every((l) => l.known)).toBe(true);
  });

  it("can't write a line it read back whole, which would lose a Holds it can't read", () => {
    const [line] = read([HEADER, written(A, NEWER)], OLDER) as StoredLine[];
    expect(() => lineTexts(line!, OLDER)).toThrow("must be what its kind registered");
    expect(() => lineTexts(line!, withKind9())).toThrow("no Holds registered");
  });
});
