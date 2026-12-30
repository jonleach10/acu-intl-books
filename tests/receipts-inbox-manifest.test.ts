import { describe, expect, it } from "vitest";
import { mergePull, readingOf, validateManifest } from "../src/tools/receipts-inbox/manifest";

// Synthetic data only.
function entry(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { fileId: "f1", driveName: "Scan 1.pdf", md5: "abc", localPath: "downloads/receipts-inbox/f1.pdf", status: "new", read: null, ...over };
}

const reading = { vendor: "Kaufmuster", amount: "€25.60", date: "07.06.2026", kind: "receipt", paidBy: "card" };

describe("validateManifest", () => {
  it("accepts an unread entry, a read one, an unreadable one, a target and a filed one", () => {
    const json = {
      entries: [
        entry({ fileId: "a", driveName: "A.pdf" }),
        entry({ fileId: "b", driveName: "B.pdf", read: { ...reading, note: "tip included" }, target: { tab: "(6) June 2026", row: 12 } }),
        entry({ fileId: "c", driveName: "C.pdf", read: { unreadable: "blurred" } }),
        entry({ fileId: "d", driveName: "D.pdf", read: reading, status: "filed", filed: { tab: "(6) June 2026", row: 12, name: "Kaufmuster_€25.60_08.06.2026.pdf" } }),
      ],
    };
    expect(validateManifest(json).entries).toHaveLength(4);
  });

  it("reads an entry's amount in cents and its date as a calendar date", () => {
    const [e] = validateManifest({ entries: [entry({ read: reading })] }).entries;
    expect(readingOf(e!)).toEqual({
      vendor: "Kaufmuster",
      amountCents: 2560,
      date: { year: 2026, month: 6, day: 7 },
      kind: "receipt",
      paidBy: "card",
      note: null,
      card: null,
    });
  });

  it("carries the card's last four digits into the reading", () => {
    const [e] = validateManifest({ entries: [entry({ read: { ...reading, card: "1111" } })] }).entries;
    expect(readingOf(e!)?.card).toBe("1111");
  });

  it("accepts a scan with parts and a scan marked as a duplicate of another", () => {
    const manifest = validateManifest({
      entries: [
        entry({ fileId: "a", driveName: "A.pdf", read: reading, parts: ["B.pdf", "C.pdf"] }),
        entry({ fileId: "b", driveName: "B.pdf", read: reading }),
        entry({ fileId: "c", driveName: "C.pdf" }),
        entry({ fileId: "d", driveName: "D.pdf", read: reading, duplicateOf: "A.pdf" }),
      ],
    });
    expect(manifest.entries[0]!.parts).toEqual(["B.pdf", "C.pdf"]);
    expect(manifest.entries[3]!.duplicateOf).toBe("A.pdf");
  });

  it("accepts an entry that came from an email, with the message and the part", () => {
    const [e] = validateManifest({ entries: [entry({ source: { gmailMessageId: "m1", part: 2 } })] }).entries;
    expect(e!.source).toEqual({ gmailMessageId: "m1", part: 2 });
  });

  it("accepts a discarded entry with its reason", () => {
    const [e] = validateManifest({ entries: [entry({ discarded: "newsletter, not a receipt" })] }).entries;
    expect(e!.discarded).toBe("newsletter, not a receipt");
  });

  it("accepts a copy already on the sheet with its row, and rejects one that is also filed or discarded", () => {
    const [e] = validateManifest({ entries: [entry({ read: reading, onSheet: { tab: "(6) June 2026", row: 12 } })] }).entries;
    expect(e!.onSheet).toEqual({ tab: "(6) June 2026", row: 12 });
    const filed = { tab: "(6) June 2026", row: 12, name: "Kaufmuster_€25.60_08.06.2026.pdf" };
    const onSheet = { tab: "(6) June 2026", row: 12 };
    expect(() => validateManifest({ entries: [entry({ onSheet: { tab: "(6) June 2026", row: 0 } })] })).toThrow(/"Scan 1\.pdf".*onSheet\.row/);
    expect(() => validateManifest({ entries: [entry({ onSheet, status: "filed", read: reading, filed })] })).toThrow(/"Scan 1\.pdf".*onSheet.*filed/);
    expect(() => validateManifest({ entries: [entry({ onSheet, discarded: "no" })] })).toThrow(/"Scan 1\.pdf".*onSheet.*discarded/);
  });

  it("accepts a receipt set aside as paid with a personal card, and rejects a bad card or one that is also filed", () => {
    const [e] = validateManifest({ entries: [entry({ read: reading, personalCard: "1111" })] }).entries;
    expect(e!.personalCard).toBe("1111");
    const filed = { tab: "(6) June 2026", row: 12, name: "Kaufmuster_€25.60_08.06.2026.pdf" };
    expect(() => validateManifest({ entries: [entry({ personalCard: "11" })] })).toThrow(/"Scan 1\.pdf".*personalCard/);
    expect(() => validateManifest({ entries: [entry({ personalCard: "1111", status: "filed", read: reading, filed })] })).toThrow(/"Scan 1\.pdf".*personalCard.*filed/);
  });

  it("rejects a discarded entry with an empty reason, or one that is also filed or a duplicate", () => {
    const filed = { tab: "(6) June 2026", row: 12, name: "Kaufmuster_€25.60_08.06.2026.pdf" };
    expect(() => validateManifest({ entries: [entry({ discarded: " " })] })).toThrow(/"Scan 1\.pdf".*discarded.*non-empty/);
    expect(() => validateManifest({ entries: [entry({ discarded: "no", status: "filed", read: reading, filed })] })).toThrow(/"Scan 1\.pdf".*discarded.*filed/);
    expect(() => validateManifest({ entries: [entry({ discarded: "no", filed })] })).toThrow(/"Scan 1\.pdf".*discarded.*filed/);
    expect(() =>
      validateManifest({ entries: [entry({ fileId: "a", driveName: "A.pdf", discarded: "no", duplicateOf: "B.pdf" }), entry({ fileId: "b", driveName: "B.pdf" })] }),
    ).toThrow(/"A\.pdf".*discarded.*duplicateOf/);
  });

  it("gives null for an unread entry and for an unreadable one", () => {
    const manifest = validateManifest({ entries: [entry(), entry({ fileId: "f2", read: { unreadable: "blurred" } })] });
    expect(manifest.entries.map(readingOf)).toEqual([null, null]);
  });
});

describe("validateManifest: errors name the entry and the field", () => {
  const bad = (over: Record<string, unknown>) => () => validateManifest({ entries: [entry(over)] });

  it("rejects a manifest without entries", () => {
    expect(() => validateManifest({})).toThrow(/entries/);
    expect(() => validateManifest(null)).toThrow(/manifest/);
  });

  it("rejects a vendor with a slash or an underscore, which cannot go in a file name", () => {
    expect(bad({ read: { ...reading, vendor: "Fish/Chips" } })).toThrow(/"Scan 1\.pdf".*read\.vendor/);
    expect(bad({ read: { ...reading, vendor: "Frischmuster_Markt" } })).toThrow(/"Scan 1\.pdf".*read\.vendor/);
    expect(bad({ read: { ...reading, vendor: "" } })).toThrow(/read\.vendor/);
  });

  it("rejects an amount that is not like €25.60, or is zero", () => {
    expect(bad({ read: { ...reading, amount: "25,60" } })).toThrow(/"Scan 1\.pdf".*read\.amount/);
    expect(bad({ read: { ...reading, amount: "€0.00" } })).toThrow(/read\.amount/);
  });

  it("rejects a date that is not a real DD.MM.YYYY", () => {
    expect(bad({ read: { ...reading, date: "2026-06-07" } })).toThrow(/read\.date/);
    expect(bad({ read: { ...reading, date: "31.02.2026" } })).toThrow(/read\.date/);
  });

  it("rejects an unknown kind or paidBy, a non-string note, and an empty unreadable reason", () => {
    expect(bad({ read: { ...reading, kind: "bill" } })).toThrow(/read\.kind/);
    expect(bad({ read: { ...reading, paidBy: "paypal" } })).toThrow(/read\.paidBy/);
    expect(bad({ read: { ...reading, note: 5 } })).toThrow(/read\.note/);
    expect(bad({ read: { unreadable: "" } })).toThrow(/read\.unreadable/);
  });

  it("rejects a card that is not four digits", () => {
    for (const card of ["111", "11110", "****1111", 1111]) expect(bad({ read: { ...reading, card } })).toThrow(/"Scan 1\.pdf".*read\.card/);
  });

  it("rejects a target that is not a month tab and a row number, and a filed entry without filed", () => {
    expect(bad({ target: { tab: "Summary", row: 12 } })).toThrow(/target\.tab/);
    expect(bad({ target: { tab: "(6) June 2026", row: 0 } })).toThrow(/target\.row/);
    expect(bad({ status: "filed", read: reading })).toThrow(/filed/);
    expect(bad({ status: "done" })).toThrow(/status/);
  });

  it("rejects parts and duplicate links that name no scan, the scan itself, or a scan in another group", () => {
    const of = (...entries: Record<string, unknown>[]) => () => validateManifest({ entries });
    const a = (over: Record<string, unknown>) => entry({ fileId: "a", driveName: "A.pdf", read: reading, ...over });
    const b = (over: Record<string, unknown> = {}) => entry({ fileId: "b", driveName: "B.pdf", read: reading, ...over });
    const c = (over: Record<string, unknown> = {}) => entry({ fileId: "c", driveName: "C.pdf", read: reading, ...over });

    expect(of(a({ parts: [] }))).toThrow(/"A\.pdf".*parts/);
    expect(of(a({ parts: ["Nope.pdf"] }))).toThrow(/"A\.pdf".*parts.*"Nope\.pdf"/);
    expect(of(a({ parts: ["A.pdf"] }))).toThrow(/"A\.pdf".*parts.*itself/);
    expect(of(a({ parts: ["B.pdf"] }), b(), c({ parts: ["B.pdf"] }))).toThrow(/"C\.pdf".*parts.*"B\.pdf".*already a part/);
    expect(of(a({ parts: ["B.pdf"] }), b({ parts: ["C.pdf"] }), c())).toThrow(/"B\.pdf".*parts.*is itself a part/);
    expect(of(a({ parts: ["B.pdf"] }), b({ duplicateOf: "C.pdf" }), c())).toThrow(/"B\.pdf".*duplicateOf.*is a part/);
    expect(of(a({ duplicateOf: "Nope.pdf" }))).toThrow(/"A\.pdf".*duplicateOf.*"Nope\.pdf"/);
    expect(of(a({ duplicateOf: "A.pdf" }))).toThrow(/"A\.pdf".*duplicateOf.*itself/);
    expect(of(a({ duplicateOf: "B.pdf" }), b({ duplicateOf: "C.pdf" }), c())).toThrow(/"A\.pdf".*duplicateOf.*"B\.pdf".*is a duplicate/);
    expect(of(a({ parts: ["B.pdf"] }), b(), c({ duplicateOf: "B.pdf" }))).toThrow(/"C\.pdf".*duplicateOf.*"B\.pdf".*is a part/);
  });

  it("rejects an email source without a message id or a part number", () => {
    expect(bad({ source: { part: 1 } })).toThrow(/"Scan 1\.pdf".*source\.gmailMessageId/);
    expect(bad({ source: { gmailMessageId: "m1", part: 0 } })).toThrow(/source\.part/);
  });

  it("rejects a missing file id, and two entries with one file id", () => {
    expect(bad({ fileId: "" })).toThrow(/fileId/);
    expect(() => validateManifest({ entries: [entry(), entry({ driveName: "Other.pdf" })] })).toThrow(/"Other\.pdf".*fileId.*twice/);
  });
});

describe("mergePull", () => {
  const listed = (fileId: string, name: string) => ({ fileId, driveName: name, md5: `md5-${fileId}`, localPath: `downloads/receipts-inbox/${fileId}.pdf` });

  it("adds new Drive files unread and keeps every existing entry, read and filed ones too", () => {
    const existing = validateManifest({
      entries: [
        entry({ fileId: "a", driveName: "A.pdf", read: reading }),
        entry({ fileId: "b", driveName: "B.pdf", read: reading, status: "filed", filed: { tab: "(6) June 2026", row: 3, name: "Kaufmuster_€25.60_08.06.2026.pdf" } }),
      ],
    });
    // b was moved out of the inbox, so Drive no longer lists it.
    const merged = mergePull(existing, [listed("a", "A.pdf"), listed("c", "C.pdf")]);
    expect(merged.entries.map((e) => [e.fileId, e.status, e.read === null])).toEqual([
      ["a", "new", false],
      ["b", "filed", false],
      ["c", "new", true],
    ]);
    expect(merged.entries[2]).toMatchObject({ driveName: "C.pdf", md5: "md5-c", localPath: "downloads/receipts-inbox/c.pdf" });
  });
});
