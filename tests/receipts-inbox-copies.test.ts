// Equal files among the receipts: which contents are settled, and which open receipts are left out for them. Synthetic data
// only.

import { describe, expect, it } from "vitest";
import type { CalendarDate } from "../src/shared/dates";
import type { RowSubject } from "../src/shared/items/key";
import { settledContent, withoutCopies } from "../src/tools/receipts-inbox/copies";
import { openReceipts } from "../src/tools/receipts-inbox/known-receipts";
import { planScans, type ScanFile, type ScansInput } from "../src/tools/receipts-inbox/scans";

const JUNE = "(6) June 2026";
const LINE: RowSubject = {
  type: "row",
  tab: JUNE,
  date: { year: 2026, month: 6, day: 7 },
  cents: 2560,
  place: 1,
};

/** An unread PDF in the inbox whose content is "same", unless said otherwise. */
const file = (fileId: string, over: Partial<ScanFile> = {}): ScanFile => ({
  fileId,
  name: `Scan ${fileId}.pdf`,
  md5: "same",
  mimeType: "application/pdf",
  folder: "inbox",
  later: false,
  fromInbox: false,
  email: null,
  mergedInto: null,
  arrived: null,
  decisions: {},
  read: null,
  ...over,
});
const day = (n: number): CalendarDate => ({ year: 2026, month: 6, day: n });
const row = (receiptFileId: string) => ({ tab: JUNE, rowIndex: 4, receiptFileId });
type Lines = Partial<Pick<ScansInput, "rows" | "cash">>;

/** The open receipts that stay on the list, and those left out, by file ID; `files` are one year's, or each year's. */
function look(
  files: ScanFile[] | [ScanFile[], ScanFile[]],
  lines: Lines = {},
  named: Record<string, RowSubject> = {},
  notLines: Record<string, string[]> = {},
  onList: string[] = [],
) {
  const beside = new Map(Object.entries(notLines).map(([id, marks]) => [id, { notLines: marks }]));
  const years = Array.isArray(files[0]) ? (files as ScanFile[][]) : [files as ScanFile[]];
  const loads = years.map((of) => {
    const input: ScansInput = { files: of, rows: [], cash: [], localDir: "local", ...lines };
    return {
      ...planScans(input),
      named: new Map(Object.entries(named)),
      settled: settledContent(input),
      files: new Map(of.map((f) => [f.fileId, f])),
      cameIn: new Map(of.flatMap((f) => (f.arrived === null ? [] : [[f.fileId, f.arrived.day] as const]))),
    };
  });
  const open = loads.flatMap(({ manifest }) => openReceipts(manifest, { beside }));
  const { receipts, copies } = withoutCopies(open, loads, new Set(onList));
  const ids = (of: typeof receipts): string[] => of.map((r) => r.entry.fileId).sort();
  return { shown: ids(receipts), copies: ids(copies) };
}

describe("equal files that are all open", () => {
  it("are one receipt, the first that came in, whatever order they are listed in", () => {
    const files = [
      file("c", { arrived: day(3) }),
      file("b", { arrived: day(1) }),
      file("a", { arrived: day(1) }),
      file("no day"),
    ];
    const one = { shown: ["a"], copies: ["b", "c", "no day"] };
    expect(look(files)).toEqual(one);
    expect(look([...files].reverse())).toEqual(one);
  });

  it("are left alone when their contents differ", () => {
    expect(look([file("a"), file("b", { md5: "other" })])).toEqual({ shown: ["a", "b"], copies: [] });
  });

  it("are the one somebody named a bank line or made a form for, and never fewer than those", () => {
    const first = file("a", { arrived: day(1) });
    expect(look([first, file("b", { arrived: day(2) })], {}, { b: LINE })).toEqual({ shown: ["b"], copies: ["a"] });
    const form = file("b", { arrived: day(2), decisions: { mdr: true } });
    expect(look([first, form])).toEqual({ shown: ["b"], copies: ["a"] });
    expect(look([first, form], {}, { a: LINE })).toEqual({ shown: ["a", "b"], copies: [] });
  });

  it("are the one somebody said isn't on a bank line, or that line would be suggested again", () => {
    const files = [file("a", { arrived: day(1) }), file("b", { arrived: day(2) })];
    expect(look(files, {}, {}, { b: ["mark"] })).toEqual({ shown: ["b"], copies: ["a"] });
    const settled = file("settled", { folder: "not-business" });
    expect(look([...files, settled], {}, {}, { b: ["mark"] }).shown).toEqual(["b"]);
  });
});

describe("equal files of which one is on the list", () => {
  const files = [file("old", { arrived: day(1) }), file("listed", { arrived: day(2) })];
  const list = (named: Record<string, RowSubject>, onList: string[], more: ScanFile[] = []) =>
    look([...files, ...more], {}, named, {}, onList);

  it("are that one, also when another came in first", () => {
    expect(list({}, ["listed"])).toEqual({ shown: ["listed"], copies: ["old"] });
  });

  it("are the first that came in again once that is on it too", () => {
    expect(list({}, ["listed", "old"])).toEqual({ shown: ["old"], copies: ["listed"] });
  });

  it("are that one also when somebody named a line for another, which stays too until it is on the list", () => {
    expect(list({ old: LINE }, ["listed"])).toEqual({ shown: ["listed", "old"], copies: [] });
    expect(list({ old: LINE }, ["listed", "old"])).toEqual({ shown: ["old"], copies: ["listed"] });
  });

  it("are none once one of them is settled", () => {
    const settled = file("settled", { folder: "not-business" });
    expect(list({}, ["listed"], [settled]).copies.sort()).toEqual(["listed", "old"]);
  });
});

describe("a file equal to one that is settled", () => {
  const month: Partial<ScanFile> = { folder: "month", fromInbox: true };
  it.each<[string, Partial<ScanFile>, Lines]>([
    ["is on a bank line", month, { rows: [row("settled")] }],
    ["is an Amazon invoice on a bank line", { folder: "month" }, { rows: [row("settled")] }],
    ["is on the Cash tab", month, { cash: [{ row: 4, receiptFileId: "settled" }] }],
    ["is a page of the PDF on a bank line", { ...month, mergedInto: "combined" }, { rows: [row("combined")] }],
    ["is in the inbox with a bank line already", {}, { rows: [row("settled")] }],
    ["is in Personal cards", { folder: "personal-cards" }, {}],
    ["is in Not business", { folder: "not-business" }, {}],
    ["was discarded in the inbox", { decisions: { discarded: "A newsletter" } }, {}],
    ["was paid with a personal card, in the inbox", { decisions: { personalCard: "0007" } }, {}],
  ])("%s: it is left out", (_, over, lines) => {
    const { shown, copies } = look([file("settled", over), file("equal")], lines);
    expect(copies).toEqual(["equal"]);
    expect(shown.filter((id) => id !== "settled")).toEqual([]);
  });

  it.each<[string, Partial<ScanFile>, Lines]>([
    ["no line points at it in the month folder", month, {}],
    ["it is only a copy itself, in Duplicates", { folder: "duplicates" }, {}],
    ["it is only a copy itself, in the inbox", { decisions: { duplicateOf: "equal" } }, {}],
    ["Drive gives it no checksum", { ...month, md5: null }, { rows: [row("settled")] }],
  ])("it stays when %s, or nobody would be shown the receipt", (_, over, lines) => {
    expect(look([file("settled", over), file("equal")], lines)).toEqual({ shown: ["equal"], copies: [] });
  });

  describe("to a copy of another receipt", () => {
    const kept = (over: Partial<ScanFile> = {}) => file("kept", { md5: "its own", ...over });
    const copy = (over: Partial<ScanFile> = {}) =>
      file("copy", { folder: "duplicates", decisions: { duplicateOf: "kept" }, ...over });

    it("is left out, wherever the copy lies, and the original is on the list while it is on no line", () => {
      for (const folder of ["duplicates", "inbox"] as const) {
        const files = [kept(), copy({ folder }), file("equal")];
        expect(look(files)).toEqual({ shown: ["kept"], copies: ["equal"] });
      }
      const filed = [kept({ folder: "month", fromInbox: true }), copy(), file("equal")];
      expect(look(filed, { rows: [row("kept")] })).toEqual({ shown: [], copies: ["equal"] });
    });

    it("is left out from either year's inbox once the original lies in the other year's month folder", () => {
      const filed = kept({ folder: "month", fromInbox: true });
      const only = { shown: [], copies: ["equal"] };
      expect(look([[filed], [copy(), file("equal")]], { rows: [row("kept")] })).toEqual(only);
      expect(look([[filed, file("equal")], [copy()]], { rows: [row("kept")] })).toEqual(only);
    });

    it("is left out too once the original was set aside as a copy of a third", () => {
      const third = file("third", { md5: "third" });
      const files = [third, kept({ folder: "duplicates", decisions: { duplicateOf: "third" } }), copy(), file("equal")];
      expect(look(files)).toEqual({ shown: ["third"], copies: ["equal"] });
    });

    it.each<[string, ScanFile[]]>([
      ["isn't in any folder", [copy()]],
      ["is a copy of this one", [kept({ decisions: { duplicateOf: "copy" } }), copy()]],
      ["has the same content", [kept({ md5: "same", folder: "month", fromInbox: true }), copy()]],
      ["has no checksum", [kept({ md5: null, folder: "month" }), copy()]],
    ])("stays when the receipt kept %s, or nobody would be shown it", (_, files) => {
      expect(look([...files, file("equal")]).shown).toEqual(["equal"]);
    });
  });

  it("stays when somebody named a bank line for it", () => {
    const files = [file("settled", month), file("equal")];
    expect(look(files, { rows: [row("settled")] }, { equal: LINE }).shown).toEqual(["equal"]);
  });
});

describe("a receipt that isn't one whole file", () => {
  const page = file("page", { md5: "page 2", decisions: { partOf: { fileId: "first", place: 2 } } });
  it("is never left out, and takes no other off the list", () => {
    const first = file("first", { arrived: day(1), decisions: { pages: 2 } });
    expect(look([first, page, file("equal")])).toEqual({ shown: ["equal", "first"], copies: [] });
  });

  it("nor is one that support is told something about", () => {
    const missing = file("first", { arrived: day(1), decisions: { pages: 2 } });
    expect(look([missing, file("equal")])).toEqual({ shown: ["equal", "first"], copies: [] });
    const settled = file("settled", { folder: "not-business" });
    expect(look([missing, settled])).toEqual({ shown: ["first"], copies: [] });
  });
});
