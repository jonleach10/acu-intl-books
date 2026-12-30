// planScans: the app's scans, worked out from Drive's folders and the finance sheet's rows. Each case is a list of
// files and rows, and every manifest it gives goes through validateManifest. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell, filledCell, sheetRow } from "./amazon-receipts-fakes";
import { readCashBook } from "../src/shared/cash-book/read";
import { FakeScanStore } from "../src/sandbox/fakes/scan-store";
import { EMPTY_CELL } from "../src/shared/sheet-cells";
import { type ManifestEntry, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { readInboxRows } from "../src/tools/receipts-inbox/rows";
import {
  countNotes,
  planScans as plan,
  SCAN_NOTES,
  type ScanFile,
  type ScanPlan,
  type ScanStore,
  type ScansInput,
} from "../src/tools/receipts-inbox/scans";
import { LATER_VERSION } from "../src/tools/receipts-inbox/stored-scan";

const JUNE = "(6) June 2026";
const READING = {
  vendor: "Kaufmuster",
  amount: "€25.60",
  date: "07.06.2026",
  kind: "receipt",
  paidBy: "card",
} as const;

/** An unread PDF in the inbox, unless said otherwise. */
function file(id: string, over: Partial<ScanFile> = {}): ScanFile {
  return {
    fileId: id,
    name: `Scan ${id}.pdf`,
    md5: `md5-${id}`,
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
  };
}

/** A scan `file` has filed: in a month folder, with its tag. */
const filed = (id: string, over: Partial<ScanFile> = {}): ScanFile =>
  file(id, { folder: "month", fromInbox: true, name: `Kaufmuster ${id}.pdf`, ...over });

const row = (rowIndex: number, receiptFileId: string | null, tab = JUNE) => ({ tab, rowIndex, receiptFileId });

/** planScans on these files, its manifest checked as every load checks one. */
function planScans(files: readonly ScanFile[], over: Partial<ScansInput> = {}): ScanPlan {
  const result = plan({ files, rows: [], cash: [], localDir: "local", ...over });
  expect(validateManifest(structuredClone(result.manifest))).toEqual(result.manifest);
  return result;
}

const entryOf = (p: ScanPlan, id: string): ManifestEntry | undefined => p.manifest.entries.find((e) => e.fileId === id);
const notesOf = (p: ScanPlan): string[] => p.notes.map((n) => `${n.fileId}: ${n.kind}`);

describe("a scan in the inbox", () => {
  it("is new, with its decisions, its reading and its email", () => {
    const p = planScans([
      file("a", {
        email: { gmailMessageId: "m1", part: 2 },
        read: READING,
        decisions: { target: { tab: JUNE, row: 9 }, mdr: true },
      }),
    ]);
    expect(p).toEqual({
      manifest: {
        entries: [
          {
            fileId: "a",
            driveName: "Scan a.pdf",
            md5: "md5-a",
            localPath: "local/a.pdf",
            status: "new",
            read: READING,
            target: { tab: JUNE, row: 9 },
            mdr: true,
            source: { gmailMessageId: "m1", part: 2 },
          },
        ],
      },
      notes: [],
    });
  });

  it("keeps why it can't be read, and why it was set aside", () => {
    const p = planScans([
      file("a", { read: { unreadable: "Too faint" } }),
      file("b", { decisions: { discarded: "A newsletter" } }),
      file("c", { decisions: { onSheet: { tab: JUNE, row: 4 } } }),
      file("d", { decisions: { personalCard: "0007" } }),
    ]);
    expect(p.notes).toEqual([]);
    expect(entryOf(p, "a")).toMatchObject({ status: "new", read: { unreadable: "Too faint" } });
    expect(entryOf(p, "b")).toMatchObject({ status: "new", discarded: "A newsletter" });
    expect(entryOf(p, "c")).toMatchObject({ status: "new", onSheet: { tab: JUNE, row: 4 } });
    expect(entryOf(p, "d")).toMatchObject({ status: "new", personalCard: "0007" });
  });

  it("that isn't a PDF is in the notes, not in the manifest", () => {
    const p = planScans([
      file("a", { name: "Photo.jpg", mimeType: "image/jpeg" }),
      file("b", { name: "Doc", mimeType: null, md5: null }),
    ]);
    expect(p.manifest.entries).toEqual([]);
    expect(p.notes).toEqual([
      { kind: "not-a-pdf", fileId: "b", name: "Doc" },
      { kind: "not-a-pdf", fileId: "a", name: "Photo.jpg" },
    ]);
  });

  it("that a row's chip points at is still new, and noted", () => {
    const p = planScans([file("a")], { rows: [row(4, "a")] });
    expect(entryOf(p, "a")).toMatchObject({ status: "new" });
    expect(entryOf(p, "a")).not.toHaveProperty("filed");
    expect(notesOf(p)).toEqual(["a: row-outside-month"]);
  });

  it("is new again when somebody moved it back from a month folder", () => {
    const p = planScans([file("a", { fromInbox: true, mergedInto: "gone" })]);
    expect(entryOf(p, "a")).toMatchObject({ status: "new" });
    expect(p.notes).toEqual([]);
  });
});

describe("a scan in a month folder", () => {
  it("is filed on the row whose chip points at it, under its name in Drive", () => {
    const p = planScans([filed("a", { read: READING, email: { gmailMessageId: "m1", part: 1 } })], {
      rows: [row(3, null), row(4, "other"), row(5, "a")],
    });
    expect(p.notes).toEqual([]);
    expect(p.manifest.entries).toEqual([
      {
        fileId: "a",
        driveName: "Kaufmuster a.pdf",
        md5: "md5-a",
        localPath: "local/a.pdf",
        status: "filed",
        read: READING,
        source: { gmailMessageId: "m1", part: 1 },
        filed: { tab: JUNE, row: 6, name: "Kaufmuster a.pdf" },
      },
    ]);
  });

  it("takes its row from the tabs as the tools read them: an Amazon row, money in, and a chip or a link", () => {
    const cells = [
      ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"].map((h) => cell(h)),
      sheetRow({ vendor: "Kaufmuster", receipt: filledCell("a") }),
      sheetRow({ vendor: "Amazon", receipt: filledCell("b") }),
      sheetRow({ vendor: "Kaufmuster", receipt: cell("c", { links: ["https://drive.google.com/open?id=c"] }) }),
    ];
    const p = planScans([filed("a"), filed("b"), filed("c")], {
      rows: readInboxRows(JUNE, cells, "Amazon", { forTargets: true }),
    });
    expect(p.notes).toEqual([]);
    expect(p.manifest.entries.map((e) => e.filed?.row)).toEqual([2, 3, 4]);
  });

  it("is filed on the Cash tab when a Cash line's chip points at it", () => {
    const line = (receipt = EMPTY_CELL) =>
      [cell("12.06.2026"), cell("Kiosk"), cell("€8.40"), cell(""), cell("CASH PAYMENT"), cell("")].concat(receipt);
    const cash = readCashBook([line(), line(filledCell("a"))], { cashWithdrawalCategory: "CASH WITHDRAW" });
    const p = planScans([filed("a")], { cash });
    expect(p.notes).toEqual([]);
    expect(entryOf(p, "a")!.filed).toEqual({ tab: "Cash", row: 2, name: "Kaufmuster a.pdf" });
  });

  it("that no chip points at is in the notes, not in the manifest", () => {
    const p = planScans([filed("a"), filed("b", { fromInbox: false, email: { gmailMessageId: "m1", part: 1 } })], {
      rows: [row(4, null)],
    });
    expect(p.manifest.entries).toEqual([]);
    expect(notesOf(p)).toEqual(["a: no-row", "b: no-row"]);
  });

  it("that never came from the inbox is in neither, with a chip or without", () => {
    const p = planScans([filed("a", { fromInbox: false }), filed("b", { fromInbox: false })], { rows: [row(4, "a")] });
    expect(p).toEqual({ manifest: { entries: [] }, notes: [] });
  });

  it("that two rows point at is filed on the first of them, and noted", () => {
    const p = planScans([filed("a")], { rows: [row(4, "a"), row(8, "a")] });
    expect(entryOf(p, "a")!.filed).toMatchObject({ tab: JUNE, row: 5 });
    expect(notesOf(p)).toEqual(["a: several-rows"]);
  });

  it("is filed whatever was decided about it before, and the decision it overtakes is noted", () => {
    const p = planScans([filed("a", { decisions: { discarded: "Not business", target: { tab: JUNE, row: 5 } } })], {
      rows: [row(4, "a")],
    });
    expect(entryOf(p, "a")).toMatchObject({ status: "filed", target: { tab: JUNE, row: 5 } });
    expect(entryOf(p, "a")).not.toHaveProperty("discarded");
    expect(notesOf(p)).toEqual(["a: value-dropped"]);
  });
});

describe("a scan set aside", () => {
  it("is what its folder's own value says", () => {
    const p = planScans([
      file("a", { folder: "duplicates", decisions: { onSheet: { tab: JUNE, row: 4 } } }),
      file("b", { folder: "personal-cards", decisions: { personalCard: "1111" } }),
      file("c", { folder: "not-business", decisions: { discarded: "Not business" } }),
    ]);
    expect(p.notes).toEqual([]);
    expect(p.manifest.entries.map((e) => [e.status, e.onSheet, e.personalCard, e.discarded])).toEqual([
      ["new", { tab: JUNE, row: 4 }, undefined, undefined],
      ["new", undefined, "1111", undefined],
      ["new", undefined, undefined, "Not business"],
    ]);
  });

  it("is in Duplicates as a copy of another scan too, with nothing for support", () => {
    const p = planScans([file("a"), file("b", { folder: "duplicates", decisions: { duplicateOf: "a" } })]);
    expect(entryOf(p, "b")).toMatchObject({ status: "new", duplicateOf: "Scan a.pdf" });
    expect(p.notes).toEqual([]);
  });

  it("is in the notes, not in the manifest, without a value", () => {
    const p = planScans([
      file("a", { folder: "duplicates", read: READING }),
      file("b", { folder: "personal-cards", fromInbox: true }),
      file("c", { folder: "not-business" }),
    ]);
    expect(p.manifest.entries).toEqual([]);
    expect(notesOf(p)).toEqual(["a: no-value", "b: no-value", "c: no-value"]);
  });

  it("keeps the decision it has when somebody moved it to another of these folders, and is noted", () => {
    const p = planScans([file("a", { folder: "duplicates", decisions: { discarded: "A newsletter" } })]);
    expect(entryOf(p, "a")).toMatchObject({ status: "new", discarded: "A newsletter" });
    expect(notesOf(p)).toEqual(["a: no-value"]);
  });

  it("is noted when a row's chip still points at it", () => {
    const p = planScans([file("a", { folder: "duplicates", decisions: { onSheet: { tab: JUNE, row: 4 } } })], {
      rows: [row(4, "a")],
    });
    expect(entryOf(p, "a")).toMatchObject({ onSheet: { tab: JUNE, row: 4 } });
    expect(notesOf(p)).toEqual(["a: row-outside-month"]);
  });
});

/** A page of the receipt whose first page is `of`. */
const page = (of: string, place: number) => ({ partOf: { fileId: of, place } });

describe("a receipt of several pages", () => {
  it("has its pages on the first one, by name, in page order", () => {
    const p = planScans([
      file("c", { decisions: page("a", 3) }),
      file("a", { decisions: { pages: 3 } }),
      file("b", { decisions: page("a", 2) }),
    ]);
    expect(p.notes).toEqual([]);
    expect(entryOf(p, "a")!.parts).toEqual(["Scan b.pdf", "Scan c.pdf"]);
    expect(entryOf(p, "b")).not.toHaveProperty("parts");
  });

  it("still in the inbox, though a row points at the file made of its pages, is new and noted", () => {
    const scans = [
      file("a", { decisions: { pages: 2 } }),
      file("b", { decisions: page("a", 2) }),
      file("all", { folder: "month", mergedFrom: "a" }),
    ];
    const p = planScans(scans, { rows: [row(4, "all")] });
    expect(p.manifest.entries.map((e) => [e.fileId, e.status])).toEqual([
      ["a", "new"],
      ["b", "new"],
    ]);
    expect(notesOf(p)).toEqual(["a: pages-on-row"]);
    // One that no row points at, as a filing left it that stopped before its row, says nothing.
    expect(planScans(scans).notes).toEqual([]);
  });

  it("filed as one combined file: each page is on its row, only the first names the file, and the file is no scan", () => {
    const p = planScans(
      [
        filed("a", { mergedInto: "all", decisions: { pages: 2 } }),
        filed("b", { mergedInto: "all", decisions: page("a", 2) }),
        filed("all", { name: "Kaufmuster_combined.pdf" }),
      ],
      { rows: [row(4, "all")] },
    );
    expect(p.notes).toEqual([]);
    expect(p.manifest.entries.map((e) => e.fileId)).toEqual(["a", "b"]);
    expect(entryOf(p, "a")).toMatchObject({
      status: "filed",
      parts: ["Kaufmuster b.pdf"],
      filed: {
        tab: JUNE,
        row: 5,
        name: "Kaufmuster a.pdf",
        merged: { fileId: "all", name: "Kaufmuster_combined.pdf" },
      },
    });
    expect(entryOf(p, "b")!.filed).toEqual({ tab: JUNE, row: 5, name: "Kaufmuster b.pdf" });
  });

  it("knows the first page of a combined file by a page that names it, when it holds no count of its own", () => {
    const p = planScans(
      [
        filed("a", { mergedInto: "all" }),
        filed("b", { mergedInto: "all", decisions: page("a", 2) }),
        filed("all", { name: "All.pdf" }),
      ],
      { rows: [row(4, "all")] },
    );
    expect(p.notes).toEqual([]);
    expect(entryOf(p, "a")!.filed!.merged).toEqual({ fileId: "all", name: "All.pdf" });
  });

  it("doesn't guess the first page of a combined file when nothing on its pages says", () => {
    const p = planScans([filed("a", { mergedInto: "all" }), filed("b", { mergedInto: "all" }), filed("all")], {
      rows: [row(4, "all")],
    });
    expect(p.manifest.entries.map((e) => [e.status, e.filed!.row, e.filed!.merged, e.parts])).toEqual([
      ["filed", 5, undefined, undefined],
      ["filed", 5, undefined, undefined],
    ]);
    expect(notesOf(p)).toEqual(["a: first-page-unknown", "b: first-page-unknown"]);
  });

  it("is noted, and stays filed, when its combined file is gone", () => {
    const p = planScans(
      [
        filed("a", { mergedInto: "all", decisions: { pages: 2 } }),
        filed("b", { mergedInto: "all", decisions: page("a", 2) }),
      ],
      { rows: [row(4, "all")] },
    );
    expect(entryOf(p, "a")!.filed).toEqual({ tab: JUNE, row: 5, name: "Kaufmuster a.pdf" });
    expect(notesOf(p)).toEqual(["a: combined-gone"]);
  });

  it("is noted when a page is gone: in the middle by the places, at the end only by the first page's count", () => {
    const known = planScans([file("a", { decisions: { pages: 3 } }), file("b", { decisions: page("a", 2) })]);
    expect(entryOf(known, "a")!.parts).toEqual(["Scan b.pdf"]);
    expect(notesOf(known)).toEqual(["a: pages-missing"]);
    expect(notesOf(planScans([file("a", { decisions: { pages: 2 } })]))).toEqual(["a: pages-missing"]);

    const middle = planScans([file("a"), file("c", { decisions: page("a", 3) })]);
    expect(notesOf(middle)).toEqual(["a: pages-missing"]);
    const end = planScans([file("a"), file("b", { decisions: page("a", 2) })]);
    expect(notesOf(end)).toEqual([]);
  });

  it("leaves a page unlinked, and notes it, when its first page is gone", () => {
    const p = planScans([file("b", { decisions: page("a", 2) }), filed("d", { decisions: page("c", 2) })], {
      rows: [row(4, "d")],
    });
    expect(p.manifest.entries.map((e) => [e.fileId, e.status, e.parts])).toEqual([
      ["d", "filed", undefined],
      ["b", "new", undefined],
    ]);
    expect(notesOf(p).sort()).toEqual(["b: page-unlinked", "d: page-unlinked"]);
  });

  it("links a page by its file ID when another scan has its name, a page of another receipt or not", () => {
    const p = planScans([
      file("a", { decisions: { pages: 2 } }),
      file("b", { decisions: page("a", 2), name: "Scan.pdf" }),
      file("c", { decisions: { pages: 2 } }),
      file("d", { decisions: page("c", 2), name: "Scan.pdf" }),
      file("other", { name: "Scan.pdf" }),
    ]);
    expect(p.notes).toEqual([]);
    expect(["a", "c"].map((id) => entryOf(p, id)!.parts)).toEqual([["b"], ["d"]]);
    expect(["b", "d", "other"].map((id) => entryOf(p, id)!.driveName)).toEqual(["b", "d", "Scan.pdf"]);
    expect(validateManifest(structuredClone(p.manifest))).toEqual(p.manifest);
  });

  // `file` would file the first page by itself, as a whole receipt, if nothing said that a page is missing.
  it.each<[string, ScanFile[]]>([
    [
      "shares its place",
      [
        file("a", { decisions: { pages: 2 } }),
        file("b", { decisions: page("a", 2) }),
        file("c", { decisions: page("a", 2) }),
      ],
    ],
    [
      "lies beyond the count, with one before it gone",
      [
        file("a", { decisions: { pages: 3 } }),
        file("b", { decisions: page("a", 2) }),
        file("d", { decisions: page("a", 4) }),
      ],
    ],
    ["has no place of its own", [file("a"), file("b", { decisions: page("a", 1) })]],
  ])("is noted on its first page when a page %s", (_what, files) => {
    expect(notesOf(planScans(files))).toContain("a: pages-missing");
  });

  it("links the pages it can and notes the ones it can't", () => {
    const p = planScans([
      file("a"),
      file("b", { decisions: page("a", 2) }),
      file("c", { decisions: page("a", 3) }),
      file("d", { decisions: page("a", 3) }),
    ]);
    expect(entryOf(p, "a")!.parts).toEqual(["Scan b.pdf"]);
    expect(notesOf(p).sort()).toEqual(["a: pages-missing", "c: page-unlinked", "d: page-unlinked"]);
  });

  it.each([
    [
      "a page of a page",
      [file("a"), file("b", { decisions: page("a", 2) }), file("c", { decisions: page("b", 2) })],
      ["c"],
    ],
    [
      "pages of each other",
      [file("a", { decisions: page("b", 2) }), file("b", { decisions: page("a", 2) })],
      ["a", "b"],
    ],
    ["a page of itself", [file("a", { decisions: page("a", 2) })], ["a"]],
    [
      "two pages in one place",
      [file("a"), file("b", { decisions: page("a", 2) }), file("c", { decisions: page("a", 2) })],
      ["b", "c"],
    ],
    ["a place before the second", [file("a"), file("b", { decisions: page("a", 1) })], ["b"]],
    [
      "a receipt left out",
      [file("a", { decisions: { discarded: "A newsletter" } }), file("b", { decisions: page("a", 2) })],
      ["b"],
    ],
  ])("leaves %s unlinked", (_what, files, unlinked) => {
    const p = planScans(files);
    expect(notesOf(p).filter((n) => n.endsWith("page-unlinked"))).toEqual(unlinked.map((id) => `${id}: page-unlinked`));
    for (const id of unlinked) {
      const { driveName } = entryOf(p, id)!;
      expect(p.manifest.entries.flatMap((e) => e.parts ?? [])).not.toContain(driveName);
    }
  });

  it("keeps a page left in the inbox linked to its filed receipt, and notes it", () => {
    const p = planScans(
      [
        filed("a", { mergedInto: "all", decisions: { pages: 2 } }),
        file("b", { decisions: page("a", 2) }),
        filed("all"),
      ],
      { rows: [row(4, "all")] },
    );
    expect(entryOf(p, "a")!.parts).toEqual(["Scan b.pdf"]);
    expect(entryOf(p, "b")!.status).toBe("new");
    expect(notesOf(p)).toEqual(["b: page-apart"]);
  });
});

describe("a copy of another scan", () => {
  const copy = (id: string, of: string, over: Partial<ScanFile> = {}) =>
    file(id, { ...over, decisions: { duplicateOf: of } });

  it("names the scan kept, filed by now or not", () => {
    const p = planScans([file("a"), copy("b", "a"), filed("c"), copy("d", "c")], { rows: [row(4, "c")] });
    expect(p.notes).toEqual([]);
    expect(entryOf(p, "b")!.duplicateOf).toBe("Scan a.pdf");
    expect(entryOf(p, "d")!.duplicateOf).toBe("Kaufmuster c.pdf");
  });

  it.each([
    ["is gone", [copy("b", "a")]],
    ["shares its name", [file("a"), file("x", { name: "Scan a.pdf" }), copy("b", "a")]],
    ["is a copy itself", [file("k"), copy("a", "k"), copy("b", "a")]],
    ["is a page", [file("k"), file("a", { decisions: page("k", 2) }), copy("b", "a")]],
    ["is itself", [copy("b", "b")]],
  ])("is still left out, with the reason, when the scan kept %s", (_what, files) => {
    const p = planScans(files);
    expect(entryOf(p, "b")).toMatchObject({ status: "new", discarded: "A copy of another scan" });
    expect(entryOf(p, "b")).not.toHaveProperty("duplicateOf");
    expect(notesOf(p)).toEqual(["b: copy-unlinked"]);
  });

  it("keeps its pages to itself: they are no copies of the scan kept, and stay out with it", () => {
    const p = planScans([file("a"), copy("b", "a"), file("c", { decisions: page("b", 2) })]);
    expect(entryOf(p, "b")).toMatchObject({ duplicateOf: "Scan a.pdf", parts: ["Scan c.pdf"] });
    expect(p.notes).toEqual([]);
  });

  it.each([
    ["here", [file("a")]],
    ["in another year's folders", []],
  ])("whose page alone was moved is open and whole, with the original %s", (_where, original) => {
    const decisions = { ...page("b", 2), duplicateOf: "a" };
    const p = planScans([
      ...original,
      file("b", { decisions: { pages: 2 } }),
      file("c", { folder: "duplicates", decisions }),
    ]);
    expect(entryOf(p, "b")!.parts).toEqual(["Scan c.pdf"]);
    expect([entryOf(p, "c")!.duplicateOf, entryOf(p, "c")!.discarded]).toEqual([undefined, undefined]);
  });
});

describe("what a person did by hand", () => {
  it("a file listed twice, moved while the folders were read, is left out and noted", () => {
    const p = planScans([file("a"), filed("a"), file("b")], { rows: [row(4, "a")] });
    expect(p.manifest.entries.map((e) => e.fileId)).toEqual(["b"]);
    expect(notesOf(p)).toEqual(["a: listed-twice"]);
  });

  it("two files with one name are two scans", () => {
    const p = planScans([file("a", { name: "Scan.pdf" }), file("b", { name: "Scan.pdf" })]);
    expect(p.manifest.entries.map((e) => e.driveName)).toEqual(["Scan.pdf", "Scan.pdf"]);
    expect(p.notes).toEqual([]);
  });

  it("a copy filed on a second row is filed there", () => {
    const p = planScans([filed("a", { md5: "same" }), filed("b", { md5: "same" })], {
      rows: [row(4, "a"), row(8, "b")],
    });
    expect(p.manifest.entries.map((e) => e.filed!.row)).toEqual([5, 9]);
    expect(p.notes).toEqual([]);
  });

  it("a combined file put in the inbox is a scan again", () => {
    const p = planScans([file("all"), filed("a", { mergedInto: "all" })]);
    expect(entryOf(p, "all")!.status).toBe("new");
    expect(notesOf(p)).toEqual(["a: no-row"]);
  });
});

describe("what can't be used", () => {
  it("is left off the scan, and noted, never thrown", () => {
    const p = planScans([
      file("a", { read: { ...READING, amount: "25.60" } }),
      file("b", { decisions: { target: { tab: "June", row: 3 } } }),
      file("c", { email: { gmailMessageId: "m1", part: Number.NaN } }),
      file("d", { decisions: { personalCard: "12345" } }),
      file("e", { read: { unreadable: " " } }),
    ]);
    expect(p.manifest.entries).toEqual(
      ["a", "b", "c", "d", "e"].map((id) => ({
        fileId: id,
        driveName: `Scan ${id}.pdf`,
        md5: `md5-${id}`,
        localPath: `local/${id}.pdf`,
        status: "new",
        read: null,
      })),
    );
    expect(notesOf(p)).toEqual(["a", "b", "c", "d", "e"].map((id) => `${id}: value-dropped`));
  });

  it("includes two decisions against each other: the scan is open again", () => {
    const p = planScans([file("a", { decisions: { discarded: "Not business", personalCard: "1111" } })]);
    expect(entryOf(p, "a")).not.toHaveProperty("discarded");
    expect(entryOf(p, "a")).not.toHaveProperty("personalCard");
    expect(notesOf(p)).toEqual(["a: value-dropped"]);
  });

  it("takes the decision its folder goes with over another", () => {
    const p = planScans([
      file("a", { folder: "personal-cards", decisions: { discarded: "Not business", personalCard: "1111" } }),
    ]);
    expect(entryOf(p, "a")).toMatchObject({ personalCard: "1111" });
    expect(notesOf(p)).toEqual(["a: value-dropped"]);
  });

  it("is the whole file when it has no checksum or no name", () => {
    const p = planScans([file("a", { md5: null }), file("b", { name: " " })]);
    expect(p.manifest.entries).toEqual([]);
    expect(notesOf(p).sort()).toEqual(["a: unusable-file", "b: unusable-file"]);
  });
});

describe("a file a later version of the app wrote", () => {
  it("is held back wherever it lies, and never among the scans", () => {
    for (const folder of ["inbox", "month", "duplicates", "personal-cards", "not-business"] as const) {
      const p = planScans([file("a", { folder, later: true }), file("b")], { rows: [row(3, "a")] });
      expect(p.manifest.entries.map((e) => e.fileId)).toEqual(["b"]);
      expect(p.notes).toEqual([{ kind: "later-version", fileId: "a", name: "Scan a.pdf" }]);
    }
    expect(SCAN_NOTES["later-version"]).toBe(LATER_VERSION);
  });

  it("leaves its pages and its copies noted, so none is filed as if it stood alone", () => {
    const p = planScans([
      file("a", { later: true }),
      file("b", { decisions: { partOf: { fileId: "a", place: 2 } } }),
      file("c", { decisions: { duplicateOf: "a" } }),
    ]);
    expect(notesOf(p).sort()).toEqual(["a: later-version", "b: page-unlinked", "c: copy-unlinked"]);
    expect(entryOf(p, "c")!.discarded).toBeDefined();
  });
});

describe("a decision whose bank line is gone from the sheet", () => {
  const gone = { tab: JUNE, row: null };

  it("still keeps a copy of its receipt out, in the inbox and in Duplicates", () => {
    for (const folder of ["inbox", "duplicates"] as const) {
      const p = planScans([file("a", { folder, decisions: { onSheet: gone } })]);
      expect(entryOf(p, "a")).toMatchObject({
        status: "new",
        discarded: expect.stringContaining("isn't on the sheet"),
      });
      expect(notesOf(p)).toEqual(["a: line-gone"]);
    }
  });

  it("is left off a scan that was to be filed on it, and noted", () => {
    const p = planScans([file("a", { decisions: { target: gone }, read: READING })]);
    expect(entryOf(p, "a")).toMatchObject({ status: "new", read: READING });
    expect(entryOf(p, "a")).not.toHaveProperty("target");
    expect(notesOf(p)).toEqual(["a: line-gone"]);
  });
});

describe("countNotes", () => {
  it("counts each kind in words that hold no name and no ID", () => {
    const p = planScans([
      filed("SECRET-1", { name: "Kaufmuster_€25.60_07.06.2026.pdf" }),
      filed("SECRET-2", { name: "Kaufmuster_€8.00_07.06.2026.pdf" }),
      file("SECRET-3", { mimeType: "image/png" }),
    ]);
    expect(countNotes(p.notes)).toEqual([
      ["In the inbox, but not a PDF", 1],
      ["In a month folder, but no row that can be read points at it", 2],
    ]);
  });
});

describe("FakeScanStore", () => {
  const { manifest } = planScans([file("a"), file("b")]);

  it("keeps the manifest it is given apart from the caller's own", async () => {
    const store: ScanStore = new FakeScanStore(manifest);
    const loaded = await store.load();
    expect(loaded).toMatchObject({ manifest, notes: [] });
    loaded.manifest.entries[0]!.discarded = "A newsletter";
    expect((await store.load()).manifest).toEqual(manifest);
  });

  it("gives a scan's local path, and the properties a test set for it", async () => {
    const store = new FakeScanStore(manifest);
    store.properties.set("a", { some: "value" });
    const scans = await store.load();
    expect(await store.localFile(manifest.entries[0]!)).toBe("local/a.pdf");
    expect([await scans.propertiesOf("a", []), await scans.propertiesOf("b", [])]).toEqual([{ some: "value" }, {}]);
  });
});
