// What a loose receipt's item stores of the bank lines it names. Made-up tabs and amounts.

import { describe, expect, it } from "vitest";
import { formatHolds, parseHolds } from "../src/shared/items/holds";
import { KINDS } from "../src/shared/items/kinds";
import { COULDNT_READ_BECAUSE, namedIn, NAMED_LINES } from "../src/shared/items/named-lines";

const LINE = { tab: "(10) October 2026", date: "19.10.2026", cents: 6135, place: 1 };
const stored = (over: object) => JSON.stringify({ v: 1, as: "choice", lines: [LINE], ...over });
const edited = (over: object) => stored({ lines: [{ ...LINE, ...over }] });

describe("the bank lines a loose receipt names", () => {
  it("are stored in this form, which never changes without a new version", () => {
    expect(formatHolds({ as: "choice", lines: [LINE] }, NAMED_LINES)).toBe(
      '{"v":1,"as":"choice","lines":[{"tab":"(10) October 2026","date":"19.10.2026","cents":6135,"place":1}]}',
    );
  });

  it("come back as the bank lines an item's key names, a large amount whole", () => {
    const lines = [LINE, { ...LINE, cents: 123_456_78, place: 2 }];

    expect(namedIn(parseHolds(formatHolds({ as: "copy", lines }, NAMED_LINES), NAMED_LINES))).toEqual({
      as: "copy",
      lines: lines.map((l) => ({ type: "row", ...l, date: { year: 2026, month: 10, day: 19 } })),
    });
  });

  it("are nothing when the cell is blank, and an empty list when they are none", () => {
    expect(namedIn(parseHolds("", NAMED_LINES))).toBeNull();
    expect(namedIn(parseHolds(stored({ lines: [] }), NAMED_LINES))).toEqual({ as: "choice", lines: [] });
  });

  it.each([
    ["no list", stored({ lines: undefined })],
    ["a line that is a word", stored({ lines: ["October"] })],
    ["a line that is nothing", stored({ lines: [null] })],
    ["no tab", edited({ tab: " " })],
    ["a day there isn't", edited({ date: "31.02.2026" })],
    ["a date in another form", edited({ date: "1.10.2026" })],
    ["an amount that isn't in cents", edited({ cents: 61.35 })],
    ["an amount below zero", edited({ cents: -1 })],
    ["no place", edited({ place: 0 })],
    ["no word on why they are named", stored({ as: undefined })],
    ["another word", stored({ as: "duplicate" })],
  ])("can't be read, from %s", (_what, text) => {
    const held = parseHolds(text, NAMED_LINES);

    expect(held.state).toBe("unreadable");
    expect(namedIn(held)).toBeNull();
  });

  it("say why, in filing's own word, when the item was told", () => {
    const text = formatHolds({ as: "choice", lines: [], why: "tip?" }, NAMED_LINES);
    expect(text).toBe('{"v":1,"as":"choice","lines":[],"why":"tip?"}');
    expect(parseHolds(text, NAMED_LINES)).toEqual({
      state: "read",
      data: { as: "choice", lines: [], why: "tip?" },
    });
    expect(namedIn(parseHolds(text, NAMED_LINES))).toEqual({ as: "choice", lines: [], why: "tip?" });
    for (const why of ["", "Paid in cash", 7, null])
      expect(parseHolds(stored({ why }), NAMED_LINES).state).toBe("unreadable");
  });

  it("are what the two kinds of receipt that know a bank line store", () => {
    expect([...KINDS.values()].filter((k) => k.holds === NAMED_LINES).map((k) => k.name)).toEqual([
      "Receipt With No Row",
      "Unsure Match",
    ]);
  });
});

it("a scan that couldn't be read stores why, scrubbed, and nothing else", () => {
  const codec = KINDS.get(4)!.holds!;
  expect(codec).toBe(COULDNT_READ_BECAUSE);
  expect(formatHolds({ message: "Too faint, from DE00 1234 5678 1234 5678 90" }, codec)).toBe(
    `{"v":1,"message":"Too faint, from …"}`,
  );
  expect(parseHolds(`{"v":1,"message":" "}`, codec).state).toBe("unreadable");
});
