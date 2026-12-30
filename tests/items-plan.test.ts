// Which needs-attention lines a run adds and closes, from the lines on the tab, one kind and what the run found.
// Made-up kinds, files and lines.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { formatKey, type ItemKey } from "../src/shared/items/key";
import { type FoundItem, ITEM_COLUMNS, lineTexts, newLine, readLines, rowOf, stateOf } from "../src/shared/items/line";
import { type Checked, planLines } from "../src/shared/items/plan";

const NOW = "2026-11-15T09:00:00+01:00";

/** A recheck proposal on the bank line with these cents. */
const proposal = (cents: number, fingerprint = "aaaaaaa"): ItemKey => ({
  kind: 9,
  subject: { type: "row", tab: "(7) July 2026", date: { year: 2026, month: 7, day: 14 }, cents, place: 1 },
  fingerprint,
});
const duplicate = (fileId: string): ItemKey => ({
  kind: 11,
  subject: { type: "file", fileId },
  fingerprint: "aaaaaaa",
});
const found = (key: ItemKey): FoundItem => ({
  key,
  month: { year: 2026, month: 7 },
  what: "Example Books",
  where: "Finance sheet",
  waitFrom: null,
  holds: null,
});

type State = "open" | "closed" | "dismissed";

/** The tab as cells, one line per key and state, oldest first. A key given as text is written as it is. */
function tab(...lines: [ItemKey | string, State][]): string[][] {
  return [
    [...ITEM_COLUMNS],
    ...lines.map(([key, state]) => {
      const texts = lineTexts({
        ...newLine(found(typeof key === "string" ? proposal(1) : key), "2026-11-14T15:20:05+01:00"),
        resolved: state === "open" ? "" : NOW,
        dismissedBecause: state === "dismissed" ? "Not ours" : "",
      });
      return rowOf(typeof key === "string" ? { ...texts, Key: key } : texts, ITEM_COLUMNS);
    }),
  ];
}

const read = (texts: string[][]) => readLines(texts.map((r) => r.map((t) => cell(t))));
const plan = (texts: string[][], keys: ItemKey[], checked: Checked = "everything", kind = 9) => {
  const { add, close } = planLines(read(texts), kind, { items: keys.map(found), checked });
  return { add: add.map((i) => formatKey(i.key)), close: close.map((l) => l.row) };
};

const A = proposal(100);
const B = proposal(200);

describe("what a run adds", () => {
  it.each<[string, State[], number]>([
    ["there is no line", [], 1],
    ["the newest is closed", ["closed"], 1],
    ["the newest is closed, after a dismissed one", ["dismissed", "closed"], 1],
    ["the newest is open", ["open"], 0],
    ["the newest is open, after a closed one", ["closed", "open"], 0],
    ["the newest is dismissed", ["dismissed"], 0],
    ["the newest is dismissed, after a closed one", ["closed", "dismissed"], 0],
  ])("with its cause there, when %s", (_why, states, added) => {
    const result = plan(tab(...states.map((s): [ItemKey, State] => [A, s])), [A]);
    expect(result).toEqual({ add: added === 1 ? [formatKey(A)] : [], close: [] });
  });

  it("is what the run found, whole and in its order, and one line for one key found twice", () => {
    const items = [found(B), found(A), { ...found(B), what: "again" }];
    expect(planLines([], 9, { items, checked: "everything" }).add).toEqual([items[0], items[1]]);
  });

  it("is a new item when the fingerprint is new, beside a dismissed one that stays as it is", () => {
    const changed = proposal(100, "bbbbbbb");
    expect(plan(tab([A, "dismissed"]), [changed])).toEqual({ add: [formatKey(changed)], close: [] });
  });

  it("is a new item when the fingerprint is new, and the open one from before closes", () => {
    const changed = proposal(100, "bbbbbbb");
    expect(plan(tab([A, "open"]), [changed])).toEqual({ add: [formatKey(changed)], close: [2] });
  });
});

describe("what a run closes", () => {
  it("is an open line whose cause is gone, and nothing that is closed or dismissed", () => {
    expect(plan(tab([A, "open"], [B, "closed"], [proposal(300), "dismissed"]), [])).toEqual({ add: [], close: [2] });
  });

  it("leaves an open line whose cause is still there", () => {
    expect(plan(tab([A, "open"], [B, "open"]), [B])).toEqual({ add: [], close: [2] });
  });

  it("is every open line of a key with two, so none is left open on the tab", () => {
    expect(plan(tab([A, "open"], [A, "open"]), []).close).toEqual([2, 3]);
  });

  it("follows the newest line: an older one left open under a closed or dismissed one stays", () => {
    expect(plan(tab([A, "open"], [A, "dismissed"], [B, "open"], [B, "closed"]), []).close).toEqual([]);
  });

  it("is only what the run checked", () => {
    const onlyB: Checked = (key) => key.subject.type === "row" && key.subject.cents === 200;
    expect(plan(tab([A, "open"], [B, "open"]), [], onlyB).close).toEqual([3]);
  });

  it("lets one run look for duplicates and another for missing chips, under one kind", () => {
    const chip: ItemKey = { ...A, kind: 11 };
    const files: Checked = (key) => key.subject.type === "file";
    expect(plan(tab([duplicate("a1"), "open"], [chip, "open"]), [], files, 11).close).toEqual([2]);
  });
});

describe("what a run leaves alone", () => {
  it("is every other kind's lines", () => {
    expect(plan(tab([duplicate("a1"), "open"]), [])).toEqual({ add: [], close: [] });
  });

  it("is a line it can't read, of its own kind too", () => {
    expect(plan(tab(["9/later:demo", "open"], ["v2:9/file:a1", "open"]), [])).toEqual({ add: [], close: [] });
  });

  it("is everything, on a second run that finds the same", () => {
    const before = read(tab([A, "open"], [B, "closed"], [proposal(300), "dismissed"]));
    const items = [B, proposal(300), proposal(400)].map(found);
    const first = planLines(before, 9, { items, checked: "everything" });
    const closedRows = new Set(first.close.map((l) => l.row));
    const after = [
      ...before.map((l) => (l.known && closedRows.has(l.row) ? { ...l, resolved: NOW } : l)),
      ...read([[...ITEM_COLUMNS], ...first.add.map((i) => rowOf(lineTexts(newLine(i, NOW)), ITEM_COLUMNS))]).map(
        (l) => ({ ...l, row: l.row + 10 }),
      ),
    ];
    expect(first.add.map((i) => formatKey(i.key))).toEqual([formatKey(B), formatKey(proposal(400))]);
    expect(after.filter((l) => l.known && stateOf(l) === "open")).toHaveLength(2);
    expect(planLines(after, 9, { items, checked: "everything" })).toEqual({ add: [], close: [] });
  });
});

// A line inserted by hand between two equal ones makes the lower one the third (items-bank-lines.test.ts). These pin what
// the next run then does with an item stored for the lower line.
describe("after a line is inserted between two equal ones", () => {
  const second: ItemKey = { ...A, subject: { ...A.subject, place: 2 } as ItemKey["subject"] };
  const third: ItemKey = { ...A, subject: { ...A.subject, place: 3 } as ItemKey["subject"] };

  it("an open item closes at the old place and is added at the new one", () => {
    expect(plan(tab([second, "open"]), [third])).toEqual({ add: [formatKey(third)], close: [2] });
  });

  it("a dismissed item comes back once, at the new place", () => {
    expect(plan(tab([second, "dismissed"]), [third])).toEqual({ add: [formatKey(third)], close: [] });
    expect(plan(tab([second, "dismissed"], [third, "dismissed"]), [third])).toEqual({ add: [], close: [] });
  });
});

describe("what a run can't ask for", () => {
  it("is a kind this version doesn't know, or an item of another kind", () => {
    expect(() => planLines([], 13, { items: [], checked: "everything" })).toThrow("No kind 13");
    expect(() => plan([[...ITEM_COLUMNS]], [duplicate("a1")])).toThrow("kind 11");
  });
});
