// A needs-attention item's key: its written form is stored in the tool spreadsheet and never changes, so the texts here
// are literals. A change to one of them is a change to the stored format. Synthetic IDs, titles and amounts only.

import { describe, expect, it } from "vitest";
import { scrubBankIds } from "../src/shared/bank-ids";
import { fingerprintOf, formatKey, type ItemKey, itemIdOf, keyTextOf, parseKey } from "../src/shared/items/key";
import { KINDS } from "../src/shared/items/kinds";
import { forAll, type Gen } from "./helpers/property";

const DATE = { year: 2026, month: 7, day: 14 };
const row = (over: Partial<Extract<ItemKey["subject"], { type: "row" }>> = {}): ItemKey["subject"] => ({
  type: "row",
  tab: "(7) July 2026",
  date: DATE,
  cents: 1235,
  place: 1,
  ...over,
});
const FILE_ID = "1aB_cD-eF2gH3iJ4kL5mN6oP7qR8sT9uV";
/** Twenty digits, as Google gives a person's permission. */
const PERMISSION_ID = "01234567890123456789";

/** Each subject under each kind that takes it, and the exact text the tab holds. */
const WRITTEN: [string, ItemKey][] = [
  ["1/row:(7) July 2026|14.07.2026|1235|1", { kind: 1, subject: row(), fingerprint: null }],
  ["7/row:(7) July 2026|14.07.2026|0|12", { kind: 7, subject: row({ cents: 0, place: 12 }), fingerprint: null }],
  ["8/row:(7) July 2026|14.07.2026|1235|1#abcdefg", { kind: 8, subject: row(), fingerprint: "abcdefg" }],
  ["9/row:(7) July 2026|14.07.2026|1235|2#abcdefg", { kind: 9, subject: row({ place: 2 }), fingerprint: "abcdefg" }],
  ["11/row:(7) July 2026|14.07.2026|1235|1#abcdefg", { kind: 11, subject: row(), fingerprint: "abcdefg" }],
  [`2/file:${FILE_ID}`, { kind: 2, subject: { type: "file", fileId: FILE_ID }, fingerprint: null }],
  [`11/file:${FILE_ID}#abcdefg`, { kind: 11, subject: { type: "file", fileId: FILE_ID }, fingerprint: "abcdefg" }],
  ["10/month:2026-07", { kind: 10, subject: { type: "month", year: 2026, month: 7 }, fingerprint: null }],
  [
    `12/perm:${FILE_ID}|${PERMISSION_ID}#abcdefg`,
    {
      kind: 12,
      subject: { type: "permission", fileId: FILE_ID, permissionId: PERMISSION_ID },
      fingerprint: "abcdefg",
    },
  ],
];

describe("the key's written form", () => {
  it.each(WRITTEN)("is %s, and reads back", (text, key) => {
    expect(formatKey(key)).toBe(text);
    expect(parseKey(text)).toEqual(key);
  });

  it("covers every kind's every subject but the four other file kinds", () => {
    const written = new Set(WRITTEN.map(([, k]) => `${k.kind} ${k.subject.type}`));
    const all = [...KINDS.values()].flatMap((k) => k.subjects.map((s) => `${k.number} ${s}`));
    expect(all.filter((k) => !written.has(k))).toEqual(["3 file", "4 file", "5 file", "6 file"]);
  });

  it.each([
    "(7) July 2026",
    "  Two  spaces  ",
    "[Old] {copy} (2) (3)",
    "a|b|c",
    "July|14.07.2026|1235|1",
    "50/50",
    "row:x",
    "#abcdefg",
    "Übersicht – Müsterdorf",
    "'quoted' \"title\"",
    "line\nbreak",
  ])("keeps the tab title %j whole, with a fingerprint and without", (tab) => {
    for (const key of [
      { kind: 1, subject: row({ tab }), fingerprint: null },
      { kind: 9, subject: row({ tab }), fingerprint: "zyxwvut" },
    ]) {
      expect(parseKey(formatKey(key))).toEqual(key);
    }
  });

  it("keeps an amount of eight digits or more whole, so two large amounts never share a key", () => {
    const [a, b] = [12_345_678, 12_345_679].map((cents) =>
      formatKey({ kind: 1, subject: row({ cents }), fingerprint: null }),
    );
    expect(a).toBe("1/row:(7) July 2026|14.07.2026|12345678|1");
    expect(b).not.toBe(a);
  });

  it("reads any key back as it was written, and gives two different keys two different texts", () => {
    const TITLE = ["(7) July 2026", "|", "#", "/", " ", "1", "14.07.2026", "row:", "abcdefg", "ü"];
    const id = (g: Gen): string => g.array(1, 30, (h) => h.pick([..."aZ09_-xYk7"])).join("");
    const letters = (g: Gen): string => Array.from({ length: 7 }, () => g.pick([..."abcxyz"])).join("");
    const draw = (g: Gen): ItemKey => {
      const spec = g.pick([...KINDS.values()]);
      const type = g.pick(spec.subjects);
      const fingerprint = spec.fingerprint ? letters(g) : null;
      const subject = {
        row: () =>
          row({
            tab: g.array(1, 5, (h) => h.pick(TITLE)).join(""),
            date: { year: g.int(1000, 9999), month: g.int(1, 12), day: g.int(1, 28) },
            cents: g.int(0, 99_999_999_999),
            place: g.int(1, 200),
          }),
        file: () => ({ type: "file" as const, fileId: id(g) }),
        month: () => ({ type: "month" as const, year: g.int(1000, 9999), month: g.int(1, 12) }),
        permission: () => ({ type: "permission" as const, fileId: id(g), permissionId: id(g) }),
      }[type]();
      return { kind: spec.number, subject, fingerprint };
    };
    const seen = new Map<string, string>();
    forAll({ seed: 581, runs: 5000 }, draw, (key) => {
      const text = formatKey(key);
      const back = parseKey(text)!;
      expect(formatKey(back)).toBe(text);
      // A title or an ID the scrub changes reads back scrubbed; anything else reads back as it was.
      if (JSON.stringify(back).includes("…")) return;
      expect(back).toEqual(key);
      const was = JSON.stringify(key);
      expect(seen.get(text) ?? was).toBe(was);
      seen.set(text, was);
    });
    expect(seen.size).toBeGreaterThan(4000);
  });
});

describe("a key this version can't read", () => {
  it.each([
    ["blank", ""],
    ["no kind", "file:abc"],
    ["a kind a later version added", "13/file:abc"],
    ["kind 0", "0/file:abc"],
    ["a kind with a leading zero", "02/file:abc"],
    ["a subject a later version added", "2/tag:abc"],
    ["a subject of another kind", "2/month:2026-07"],
    ["a version in front", "v2:2/file:abc"],
    ["a fingerprint missing", "9/row:(7) July 2026|14.07.2026|1235|1"],
    ["a fingerprint a kind doesn't have", "1/row:(7) July 2026|14.07.2026|1235|1#abcdefg"],
    ["a fingerprint of eight letters", "9/row:(7) July 2026|14.07.2026|1235|1#abcdefgh"],
    ["a fingerprint in capitals", "9/row:(7) July 2026|14.07.2026|1235|1#ABCDEFG"],
    ["a date that isn't one", "1/row:(7) July 2026|31.02.2026|1235|1"],
    ["a place of 0", "1/row:(7) July 2026|14.07.2026|1235|0"],
    ["a place with a leading zero", "1/row:(7) July 2026|14.07.2026|1235|01"],
    ["a signed amount", "1/row:(7) July 2026|14.07.2026|-1235|1"],
    ["a part more", "2/file:abc|def"],
    ["no tab title", "1/row:|14.07.2026|1235|1"],
    ["month 13", "10/month:2026-13"],
    ["a space after it", "2/file:abc "],
  ])("reads as null: %s", (_why, text) => {
    expect(parseKey(text)).toBeNull();
  });
});

describe("a key that couldn't be read back", () => {
  it.each<[string, ItemKey]>([
    ["an unknown kind", { kind: 13, subject: row(), fingerprint: null }],
    ["another kind's subject", { kind: 10, subject: row(), fingerprint: null }],
    ["no fingerprint where one is needed", { kind: 9, subject: row(), fingerprint: null }],
    ["a fingerprint where none is", { kind: 1, subject: row(), fingerprint: "abcdefg" }],
    ["a place of 0", { kind: 1, subject: row({ place: 0 }), fingerprint: null }],
    ["cents that aren't whole", { kind: 1, subject: row({ cents: 17.5 }), fingerprint: null }],
    ["cents below 0", { kind: 1, subject: row({ cents: -1235 }), fingerprint: null }],
    ["cents too large to be exact", { kind: 1, subject: row({ cents: 2 ** 53 }), fingerprint: null }],
    ["an empty tab title", { kind: 1, subject: row({ tab: "" }), fingerprint: null }],
    ["a day that isn't one", { kind: 1, subject: row({ date: { ...DATE, day: 32 } }), fingerprint: null }],
    ["an empty file ID", { kind: 2, subject: { type: "file", fileId: "" }, fingerprint: null }],
    ["a file ID with a bar", { kind: 2, subject: { type: "file", fileId: "a|b" }, fingerprint: null }],
  ])("is never written: %s", (_why, key) => {
    expect(() => formatKey(key)).toThrow(/can't write a key/);
  });
});

describe("bank identifiers in a key", () => {
  it("keeps a twenty-digit permission ID whole", () => {
    const text = formatKey({
      kind: 12,
      subject: { type: "permission", fileId: FILE_ID, permissionId: PERMISSION_ID },
      fingerprint: "abcdefg",
    });
    expect(text).toContain(`|${PERMISSION_ID}#`);
  });

  it("keeps a long digit run in a file ID", () => {
    const fileId = "1Qx7Rk20384756291LmNopQrStUvWxYz0";
    expect(formatKey({ kind: 2, subject: { type: "file", fileId }, fingerprint: null })).toBe(`2/file:${fileId}`);
  });

  it("scrubs a tab title, and the key still reads back to the same text", () => {
    const text = formatKey({
      kind: 1,
      subject: row({ tab: "July DE00123456789012345678 12345678" }),
      fingerprint: null,
    });
    expect(text).toBe("1/row:July … …|14.07.2026|1235|1");
    expect(formatKey(parseKey(text)!)).toBe(text);
  });

  it("scrubs the shape of an IBAN inside a Google ID, as the log does, and the key still reads back", () => {
    const text = formatKey({
      kind: 2,
      subject: { type: "file", fileId: "1a_DE00123456789012345678_z" },
      fingerprint: null,
    });
    expect(text).toBe("2/file:1a_…_z");
    expect(formatKey(parseKey(text)!)).toBe(text);
  });

  it("names no part of the key it refuses", () => {
    const refuse = (): string =>
      formatKey({ kind: 1, subject: row({ tab: "DE00123456789012345678", place: 0 }), fingerprint: null });
    expect(refuse).toThrow("This version can't write a key of kind 1 for a row subject");
  });
});

describe("an item's ID for the screens", () => {
  it.each(WRITTEN)("holds %s in letters a page's address can carry, and reads back", (text) => {
    const id = itemIdOf(text);
    expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(keyTextOf(id)).toBe(text);
  });

  it("is base64url", () => {
    expect(itemIdOf("10/month:2026-07")).toBe("MTAvbW9udGg6MjAyNi0wNw");
  });

  it("reads back a title that isn't plain letters", () => {
    const text = "1/row:Übersicht – Müsterdorf|14.07.2026|1235|1";
    expect(keyTextOf(itemIdOf(text))).toBe(text);
  });

  it.each(["", "MTAvbW9udGg6MjAyNi0wNw==", "a b", "MTAv.bW9", "_w", "A"])("is null for %j, which isn't one", (id) => {
    expect(keyTextOf(id)).toBeNull();
  });
});

describe("a fingerprint", () => {
  it("is the same seven letters for the same parts, for good", () => {
    expect(fingerprintOf(["Category", "Groceries", "Travel"])).toBe("gtpffnt");
    expect(fingerprintOf([])).toBe("cfadhrw");
  });

  it("changes with any part, their order, and where one part ends", () => {
    const all = [["ab", "c"], ["a", "bc"], ["abc"], ["c", "ab"], ["ab", "c", ""], ["AB", "c"], ["ab ", "c"]];
    expect(new Set(all.map(fingerprintOf)).size).toBe(all.length);
  });

  it("is seven small letters, never a digit, and the bank-identifier scrub leaves 10,000 of them unchanged", () => {
    const made = Array.from({ length: 10_000 }, (_, i) => fingerprintOf(["Example Vendor", String(i)]));
    expect(made.filter((f) => !/^[a-z]{7}$/.test(f))).toEqual([]);
    expect(made.filter((f) => scrubBankIds(f) !== f)).toEqual([]);
    expect(new Set(made).size).toBe(10_000);
  });
});
