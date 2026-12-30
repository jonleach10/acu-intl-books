// A needs-attention item as one line of the tool spreadsheet: written as cells and read back, by column name. The
// columns and what each cell holds are the stored format, so they are literals here. Made-up kinds, names and IDs;
// every IBAN is DE00.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { toSheetsSerial } from "../src/shared/dates";
import { formatHolds, type HoldsCodec, parseHolds } from "../src/shared/items/holds";
import { KINDS, type Kinds } from "../src/shared/items/kinds";
import {
  cellTexts,
  ITEM_COLUMNS,
  type ItemColumn,
  type LineToWrite,
  lineTexts,
  newestByKey,
  newLine,
  readLines,
  rowOf,
  stateOf,
  type StoredLine,
  type UnknownLine,
} from "../src/shared/items/line";
import { type CellInfo, HeaderNotFoundError } from "../src/shared/sheet-cells";

const IBAN = "DE00123456789012345678";
const FILE_ID = "1Qx7Rk20384756291LmNopQrStUvWxYz0";
const PERMISSION_ID = "01234567890123456789";
const CHANGE = "20261114-152005-a1b2c3-3";

interface Example {
  note: string;
  count: number;
  scanFile: string;
  copies: { files: string[]; note: string }[];
}

/** A made-up kind's Holds, at version 2: version 1 had no `copies`. */
const EXAMPLE_CODEC: HoldsCodec<Example> = {
  version: 2,
  googleIds: ["scanFile", "files"],
  read({ note, count, scanFile, copies }, version) {
    if (typeof note !== "string" || typeof count !== "number" || typeof scanFile !== "string") return null;
    if (version === 1) return { note, count, scanFile, copies: [] };
    return Array.isArray(copies) ? { note, count, scanFile, copies: copies as Example["copies"] } : null;
  },
};
const EXAMPLE: Example = { note: "Two scans", count: 2, scanFile: FILE_ID, copies: [{ files: ["a1"], note: "x" }] };

const WITH_EXAMPLE: Kinds = new Map([
  ...KINDS,
  [
    99,
    {
      number: 99,
      name: "Example Kind",
      source: "stored",
      wait: null,
      dismissable: true,
      subjects: ["file"],
      fingerprint: true,
      holds: EXAMPLE_CODEC,
    },
  ],
]);

const line = (over: Partial<LineToWrite> = {}): LineToWrite => ({
  key: { kind: 99, subject: { type: "file", fileId: "demo-file-1" }, fingerprint: "abcdefg" },
  month: { year: 2026, month: 7 },
  added: "2026-11-14T15:20:05+01:00",
  what: "Example Books, 14.07.2026, €24.90",
  where: "Demo scans",
  waitFrom: { year: 2026, month: 11, day: 14 },
  label: "Ask Someone",
  resolved: "",
  resolvedBy: null,
  how: "",
  change: "",
  dismissedBecause: "",
  holds: null,
  ...over,
});

/** A tab with the header given, and each line's texts under it. */
const tab = (lines: LineToWrite[], headers: readonly string[] = ITEM_COLUMNS): CellInfo[][] => [
  headers.map((h) => cell(h)),
  ...lines.map((l) => rowOf(lineTexts(l, WITH_EXAMPLE), headers).map((t) => cell(t))),
];
const read = (cells: CellInfo[][]) => readLines(cells, WITH_EXAMPLE);
const known = (cells: CellInfo[][]): StoredLine[] => read(cells).filter((l): l is StoredLine => l.known);
const unknown = (cells: CellInfo[][]): UnknownLine[] => read(cells).filter((l): l is UnknownLine => !l.known);
/** A tab of one line, with some of its cells replaced by hand. */
const edited = (cells: Partial<Record<ItemColumn, string | CellInfo>>, from: LineToWrite = line()): CellInfo[][] => {
  const [header, row] = tab([from]);
  for (const [name, value] of Object.entries(cells)) {
    row![ITEM_COLUMNS.indexOf(name as ItemColumn)] = typeof value === "string" ? cell(value) : value;
  }
  return [header!, row!];
};

describe("a line's cells", () => {
  it("are these fourteen columns, in this order", () => {
    expect(ITEM_COLUMNS).toEqual([
      "Key",
      "Kind",
      "Month",
      "Added",
      "What",
      "Where",
      "Wait from",
      "Label",
      "Resolved",
      "Resolved by",
      "How",
      "Change",
      "Dismissed because",
      "Holds",
    ]);
  });

  it("hold these texts", () => {
    const full = line({
      resolved: "2026-11-15T09:00:00+01:00",
      resolvedBy: { run: "20261115-090000-a1b2c3" },
      how: "Filed in a run",
      change: CHANGE,
      dismissedBecause: "Not ours",
      holds: EXAMPLE,
    });
    expect(lineTexts(full, WITH_EXAMPLE)).toEqual({
      Key: "99/file:demo-file-1#abcdefg",
      Kind: "99",
      Month: "2026-07",
      Added: "2026-11-14T15:20:05+01:00",
      What: "Example Books, 14.07.2026, €24.90",
      Where: "Demo scans",
      "Wait from": "14.11.2026",
      Label: "Ask Someone",
      Resolved: "2026-11-15T09:00:00+01:00",
      "Resolved by": "run 20261115-090000-a1b2c3",
      How: "Filed in a run",
      Change: CHANGE,
      "Dismissed because": "Not ours",
      Holds: `{"v":2,"note":"Two scans","count":2,"scanFile":"${FILE_ID}","copies":[{"files":["a1"],"note":"x"}]}`,
    });
    const { holds, ...rest } = full;
    expect(read(tab([full]))).toEqual([{ known: true, row: 2, ...rest, holds: { state: "read", data: holds } }]);
  });

  it("are blank where the line has nothing, and read back as nothing", () => {
    const bare = line({ month: null, waitFrom: null, label: "", what: "", where: "" });
    const texts = lineTexts(bare, WITH_EXAMPLE);
    expect(ITEM_COLUMNS.filter((c) => texts[c] !== "")).toEqual(["Key", "Kind", "Added"]);
    expect(read(tab([bare]))).toEqual([{ known: true, row: 2, ...bare, holds: { state: "none" } }]);
  });

  it("are found by column name, in any order, with a column this version doesn't know ignored and left blank", () => {
    const headers = ["Later column", ...[...ITEM_COLUMNS].reverse(), "Another"];
    const cells = tab([line({ holds: EXAMPLE })], headers);
    expect(cells[1]![0]!.text).toBe("");
    expect(cells[1]!.at(-1)!.text).toBe("");
    cells[1]![0] = cell("something new");
    expect(read(cells)).toEqual(read(tab([line({ holds: EXAMPLE })])));
  });

  it("can be written for the changed fields alone, a cleared one as blank", () => {
    expect(cellTexts({ label: "", how: "You dismissed it", resolvedBy: { person: "The admin" } })).toEqual({
      Label: "",
      "Resolved by": "The admin",
      How: "You dismissed it",
    });
  });

  it("refuse a tab without every column, or with one twice", () => {
    expect(() => read([ITEM_COLUMNS.slice(1).map((h) => cell(h))])).toThrow(HeaderNotFoundError);
    expect(() => read(tab([], [...ITEM_COLUMNS, "What"]))).toThrow(HeaderNotFoundError);
    expect(() => rowOf(lineTexts(line(), WITH_EXAMPLE), ITEM_COLUMNS.slice(1))).toThrow(HeaderNotFoundError);
  });

  it("read past a blank row, and keep each line's own row number", () => {
    const [header, a, b] = tab([line(), line({ label: "" })]);
    expect(read([header!, a!, [], b!]).map((l) => l.row)).toEqual([2, 4]);
  });
});

describe("bank identifiers in a line", () => {
  it("are replaced in every text a person or a record gave", () => {
    const texts = lineTexts(
      line({
        what: `Paid from ${IBAN}`,
        where: `Folder ${IBAN}`,
        label: `Ask ${IBAN}`,
        resolvedBy: { person: `Admin ${IBAN}` },
        how: `By ${IBAN}`,
        dismissedBecause: `Mandate 12345678 of ${IBAN}`,
        holds: { ...EXAMPLE, note: IBAN, copies: [{ files: [], note: `deep ${IBAN}` }] },
      }),
      WITH_EXAMPLE,
    );
    expect(Object.values(texts).filter((t) => t.includes("DE00") || t.includes("12345678"))).toEqual([]);
    expect(texts["Dismissed because"]).toBe("Mandate … of …");
    expect(texts.Holds).toContain('"note":"deep …"');
  });

  it("are replaced in the texts of a line somebody typed by hand, when it is read", () => {
    const [l] = known(edited({ What: `Paid from ${IBAN}`, "Dismissed because": IBAN, "Resolved by": IBAN }));
    expect(JSON.stringify(l)).not.toContain("DE00");
  });

  it("are replaced in a Holds typed by hand, when it is read, and the fields the kind names keep Google's IDs", () => {
    const typed = {
      v: 2,
      note: `Paid from ${IBAN}`,
      count: 2,
      scanFile: PERMISSION_ID,
      copies: [{ files: [PERMISSION_ID, IBAN], note: PERMISSION_ID, [`to ${IBAN}`]: "x" }],
    };
    const [l] = known(edited({ Holds: JSON.stringify(typed) }));
    expect(l!.holds).toEqual({
      state: "read",
      data: {
        note: "Paid from …",
        count: 2,
        scanFile: PERMISSION_ID,
        copies: [{ files: [PERMISSION_ID, "…"], note: "…", "to …": "x" }],
      },
    });
  });

  it("are replaced in a Holds that can't be read, too", () => {
    for (const text of [`{"v":3,"note":"${IBAN}"}`, `{"v":2,"note":"${IBAN}"}`, `Paid from ${IBAN}`]) {
      const [l] = known(edited({ Holds: text }));
      expect(l!.holds).toMatchObject({ text: text.replace(IBAN, "…") });
    }
  });

  it("leave Google's own IDs whole in Key and in the Holds fields the kind names", () => {
    const sharing = line({
      key: {
        kind: 12,
        subject: { type: "permission", fileId: FILE_ID, permissionId: PERMISSION_ID },
        fingerprint: "abcdefg",
      },
    });
    expect(lineTexts(sharing, WITH_EXAMPLE).Key).toBe(`12/perm:${FILE_ID}|${PERMISSION_ID}#abcdefg`);
    const holds = { ...EXAMPLE, scanFile: PERMISSION_ID, copies: [{ files: [PERMISSION_ID], note: PERMISSION_ID }] };
    const text = lineTexts(line({ holds }), WITH_EXAMPLE).Holds;
    expect(text).toContain(`"scanFile":"${PERMISSION_ID}"`);
    expect(text).toContain(`"files":["${PERMISSION_ID}"],"note":"…"`);
  });

  it("leave a run's ID and a change's ID whole, though each starts with eight digits", () => {
    const closed = line({ resolvedBy: { run: "20261114-152005-a1b2c3" }, change: CHANGE });
    const [l] = known(tab([closed]));
    expect(l!.change).toBe(CHANGE);
    expect(l!.resolvedBy).toEqual({ run: "20261114-152005-a1b2c3" });
  });

  it("are replaced in a Change or a run that isn't one of ours", () => {
    const texts = cellTexts({ change: IBAN, resolvedBy: { run: IBAN } });
    expect(texts).toEqual({ "Resolved by": "run …", Change: "…" });
  });
});

describe("a line this version can't read", () => {
  it.each<[string, Partial<Record<ItemColumn, string>>]>([
    ["a kind a later version added", { Key: "13/file:demo-file-1", Kind: "13" }],
    ["a subject a later version added", { Key: "2/tag:demo", Kind: "2" }],
    ["a key in a later version's form", { Key: "v2:2/file:demo-file-1", Kind: "2" }],
    ["a kind that isn't its key's", { Kind: "2" }],
    ["a kind that isn't a number", { Kind: "Sharing" }],
    ["no key", { Key: "" }],
    ["no kind", { Kind: "" }],
  ])("is kept as unknown, with its row and every cell: %s", (_why, cells) => {
    const [header, row] = edited(cells);
    const lines = read([header!, row!, ...tab([line()]).slice(1)]);
    expect(lines.map((l) => [l.row, l.known])).toEqual([
      [2, false],
      [3, true],
    ]);
    expect((lines[0] as UnknownLine).cells).toEqual({ ...lineTexts(line(), WITH_EXAMPLE), ...cells });
  });

  it("is never dropped: every row with anything in a column is a line", () => {
    for (const column of ITEM_COLUMNS) {
      const only = ITEM_COLUMNS.map((c) => cell(c === column ? "x" : ""));
      expect(unknown([ITEM_COLUMNS.map((c) => cell(c)), only])).toHaveLength(1);
    }
  });

  it("isn't made by a Holds it can't read: the line counts, and its Holds is kept as text", () => {
    for (const text of ["not JSON", "[1]", "null", '{"note":"no version"}', '{"v":0}', '{"v":1.5}', '{"v":2}']) {
      const [l] = known(edited({ Holds: text }));
      expect(l!.holds).toEqual({ state: "unreadable", text });
    }
    const text = '{"v":3,"note":"later"}';
    expect(known(edited({ Holds: text }))[0]!.holds).toEqual({ state: "later", text });
  });

  it("isn't made by a month or a wait typed wrong: each reads as blank", () => {
    const [l] = known(edited({ Month: "July", "Wait from": "soon" }));
    expect([l!.month, l!.waitFrom]).toEqual([null, null]);
  });

  it("isn't made by a wait entered as a date, or by spaces around a key and a kind", () => {
    const day = { year: 2026, month: 11, day: 20 };
    const entered = cell("Fri 20 Nov", { numberValue: toSheetsSerial(day) });
    const [l] = known(edited({ Key: " 99/file:demo-file-1#abcdefg ", Kind: " 99 ", "Wait from": entered }));
    expect(l!.waitFrom).toEqual(day);
  });
});

describe("a kind's Holds", () => {
  it("reads an earlier version's, and says when one is from a later version", () => {
    const v1 = `{"v":1,"note":"Two scans","count":2,"scanFile":"a1"}`;
    expect(parseHolds(v1, EXAMPLE_CODEC)).toEqual({
      state: "read",
      data: { note: "Two scans", count: 2, scanFile: "a1", copies: [] },
    });
    expect(parseHolds(v1.replace('"v":1', '"v":3'), EXAMPLE_CODEC).state).toBe("later");
  });

  it("is a later version's for a kind that hasn't registered one, and can't be written", () => {
    expect(parseHolds('{"v":1}', undefined)).toEqual({ state: "later", text: '{"v":1}' });
    expect(parseHolds("not JSON", undefined)).toEqual({ state: "unreadable", text: "not JSON" });
    expect(() => formatHolds({}, undefined)).toThrow("no Holds registered");
    expect(formatHolds(null, undefined)).toBe("");
  });

  it("can't be written when the kind couldn't read it back", () => {
    expect(() => formatHolds({ note: 1 }, EXAMPLE_CODEC)).toThrow("must be what its kind registered");
    expect(() => formatHolds({ ...EXAMPLE, v: 9 }, EXAMPLE_CODEC)).toThrow("field called v");
  });

  it("can't carry a bank identifier in a field's name", () => {
    expect(() => formatHolds({ ...EXAMPLE, [IBAN]: "x" }, EXAMPLE_CODEC)).toThrow("field's name");
  });
});

describe("a line's state", () => {
  const RESOLVED = "2026-11-15T09:00:00+01:00";

  it("is open, closed, or dismissed when it is closed with a reason", () => {
    expect(stateOf(line())).toBe("open");
    expect(stateOf(line({ resolved: RESOLVED }))).toBe("closed");
    expect(stateOf(line({ resolved: RESOLVED, dismissedBecause: "Not ours" }))).toBe("dismissed");
    expect(stateOf(line({ dismissedBecause: "Not ours" }))).toBe("open");
  });

  it("is a key's newest line's by Added, wherever a sort has put it; the lower of two with the same one", () => {
    const lines = read(
      tab([
        line({ added: "2026-11-20T10:00:00+01:00" }),
        line({ resolved: RESOLVED, added: "2026-11-14T10:00:00+01:00" }),
        line({ key: { kind: 2, subject: { type: "file", fileId: "demo-file-1" }, fingerprint: null } }),
      ]),
    );
    const newest = newestByKey(lines.reverse(), WITH_EXAMPLE);
    expect(Object.fromEntries([...newest].map(([key, l]) => [key, l.row]))).toEqual({
      "99/file:demo-file-1#abcdefg": 2,
      "2/file:demo-file-1": 4,
    });
  });

  it("goes by the instant, not the text, and by the row where Added is the same or can't be read", () => {
    const newestOf = (...added: string[]) =>
      [...newestByKey(read(tab(added.map((a) => line({ added: a })))), WITH_EXAMPLE).values()].map((l) => l.row);
    expect(newestOf("2026-11-14T10:00:00+01:00", "2026-11-14T09:30:00+00:00")).toEqual([3]);
    expect(newestOf("2026-11-14T10:00:00+01:00", "2026-11-14T09:00:00+00:00")).toEqual([3]);
    expect(newestOf("2026-11-14T10:00:00+01:00", "yesterday")).toEqual([2]);
    expect(newestOf("yesterday", "")).toEqual([3]);
  });
});

describe("a new line", () => {
  it("is open, with no label, from what a run found and when", () => {
    const { key, month, what, where, waitFrom, holds } = line({ holds: EXAMPLE });
    expect(newLine({ key, month, what, where, waitFrom, holds }, "2026-11-14T15:20:05+01:00")).toEqual(
      line({ holds: EXAMPLE, label: "" }),
    );
  });
});
