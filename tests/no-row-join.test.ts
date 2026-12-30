import { describe, expect, it } from "vitest";
import { type CalendarDate, parseDate } from "../src/shared/dates";
import { joinCandidates, type JoinRefusal, planJoin } from "../src/shared/no-row/join";
import {
  type Manifest,
  type ManifestEntry,
  type RawReading,
  validateManifest,
} from "../src/tools/receipts-inbox/manifest";

// Synthetic data only: made-up vendors, amounts, dates and file IDs.
const date = (text: string): CalendarDate => parseDate(text);

const reading = (over: Partial<RawReading> = {}): RawReading => ({
  vendor: "Example Bakery",
  amount: "€12.00",
  date: "20.10.2026",
  kind: "receipt",
  paidBy: "card",
  ...over,
});

function entry(id: string, over: Partial<ManifestEntry> = {}): ManifestEntry {
  return {
    fileId: id,
    driveName: `${id}.pdf`,
    md5: `md5-${id}`,
    localPath: `/inbox/${id}.pdf`,
    status: "new",
    read: null,
    ...over,
  };
}

const THIS = entry("a", { read: reading() });
const READ = entry("b", { read: reading({ vendor: "Muster Market", amount: "€3.00", date: "22.10.2026" }) });
const UNREAD = entry("c");
const UNREADABLE = entry("u", { read: { unreadable: "the top half is cut off" } });
const GROUP = entry("f", { read: reading({ date: "24.10.2026" }), parts: ["g.pdf"] });
const PART = entry("g");

/** A manifest of the entries, validated as the cache would hold it. */
const manifestOf = (...entries: ManifestEntry[]): Manifest => validateManifest({ entries });
const find = (m: Manifest, id: string): ManifestEntry => m.entries.find((e) => e.fileId === id)!;

describe("joinCandidates", () => {
  const scanDates: Record<string, CalendarDate> = { c: date("25.10.2026"), u: date("15.10.2026") };
  const scanDate = (id: string): CalendarDate | null => scanDates[id] ?? null;

  it("offers every other waiting scan in the inbox, nearest first, then by Drive name, undated last", () => {
    const far = entry("e", { read: reading({ date: "01.12.2026" }) });
    const twin = entry("n", { read: reading({ date: "22.10.2026" }) });
    const undated = entry("d");
    const m = manifestOf(THIS, READ, UNREAD, undated, far, GROUP, PART, twin);
    const inInbox = new Set(["a", "b", "c", "d", "e", "f", "g", "n"]);
    const candidates = joinCandidates(m, "a", { inInbox, scanDate });
    expect(candidates.map((c) => [c.entry.fileId, c.daysApart])).toEqual([
      ["b", 2],
      ["n", 2],
      ["f", 4],
      ["c", 5],
      ["e", 42],
      ["d", null],
    ]);
  });

  it("never offers a part, a set-aside scan, a filed scan or a scan not in the inbox", () => {
    const m = manifestOf(
      THIS,
      GROUP,
      PART,
      READ,
      entry("h", { duplicateOf: "b.pdf" }),
      entry("i", { discarded: "Not business" }),
      entry("j", { onSheet: { tab: "(10) October 2026", row: 12 } }),
      entry("k", { personalCard: "0007" }),
      entry("l", { status: "filed", read: reading(), filed: { tab: "(10) October 2026", row: 14, name: "l.pdf" } }),
      entry("m"),
    );
    const inInbox = new Set(["a", "f", "g", "b", "h", "i", "j", "k", "l"]);
    expect(joinCandidates(m, "a", { inInbox, scanDate }).map((c) => c.entry.fileId)).toEqual(["b", "f"]);
  });

  it("dates an unread scan by its Drive date, which the caller passes", () => {
    const m = manifestOf(THIS, UNREADABLE);
    expect(joinCandidates(m, "a", { inInbox: new Set(["a", "u"]), scanDate })).toEqual([
      { entry: find(m, "u"), daysApart: 5 },
    ]);
  });
});

describe("planJoin: the pages", () => {
  it("This Scan First puts this scan's pages first and the other's after", () => {
    const result = planJoin(manifestOf(THIS, UNREAD), "a", "c", "this-first");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.pages).toEqual(["a", "c"]);
    expect(find(result.plan.manifest, "a").parts).toEqual(["c.pdf"]);
    expect(find(result.plan.manifest, "c").parts).toBeUndefined();
  });

  it("The Other Scan First makes the other scan the main one", () => {
    const result = planJoin(manifestOf(THIS, UNREAD), "a", "c", "other-first");
    if (!result.ok) throw new Error(result.words);
    expect(result.plan.pages).toEqual(["c", "a"]);
    expect(find(result.plan.manifest, "c").parts).toEqual(["a.pdf"]);
    expect(find(result.plan.manifest, "a").parts).toBeUndefined();
  });

  it("joining a group keeps its parts' order: after this scan, or before it", () => {
    const m = manifestOf(THIS, GROUP, PART);
    const first = planJoin(m, "a", "f", "this-first");
    if (!first.ok) throw new Error(first.words);
    expect(first.plan.pages).toEqual(["a", "f", "g"]);
    expect(find(first.plan.manifest, "a").parts).toEqual(["f.pdf", "g.pdf"]);
    expect(find(first.plan.manifest, "f").parts).toBeUndefined();

    const second = planJoin(m, "a", "f", "other-first");
    if (!second.ok) throw new Error(second.words);
    expect(second.plan.pages).toEqual(["f", "g", "a"]);
    expect(find(second.plan.manifest, "f").parts).toEqual(["g.pdf", "a.pdf"]);
  });

  it("this scan's whole group follows the other when the other comes first", () => {
    const thisGroup = entry("a", { read: reading(), parts: ["p.pdf"] });
    const m = manifestOf(thisGroup, entry("p"), UNREAD);
    const result = planJoin(m, "a", "c", "other-first");
    if (!result.ok) throw new Error(result.words);
    expect(result.plan.pages).toEqual(["c", "a", "p"]);
    expect(find(result.plan.manifest, "c").parts).toEqual(["a.pdf", "p.pdf"]);
    expect(find(result.plan.manifest, "a").parts).toBeUndefined();
  });
});

describe("planJoin: the readings", () => {
  it("gives the first page this scan's reading", () => {
    const result = planJoin(manifestOf(THIS, READ), "a", "b", "other-first");
    if (!result.ok) throw new Error(result.words);
    expect(find(result.plan.manifest, "b").read).toEqual(THIS.read);
    expect(result.plan.readingAdded).toEqual(["b"]);
  });

  it("gives an unread and an unreadable page the group's reading", () => {
    const result = planJoin(manifestOf(THIS, GROUP, PART, UNREADABLE), "a", "f", "this-first");
    if (!result.ok) throw new Error(result.words);
    expect(find(result.plan.manifest, "g").read).toEqual(THIS.read);
    expect(result.plan.readingAdded).toEqual(["g"]);

    const unreadable = planJoin(manifestOf(THIS, UNREADABLE), "a", "u", "this-first");
    if (!unreadable.ok) throw new Error(unreadable.words);
    expect(find(unreadable.plan.manifest, "u").read).toEqual(THIS.read);
    expect(unreadable.plan.readingAdded).toEqual(["u"]);
  });

  it("leaves a read page that isn't first its own reading", () => {
    const result = planJoin(manifestOf(THIS, READ), "a", "b", "this-first");
    if (!result.ok) throw new Error(result.words);
    expect(find(result.plan.manifest, "b").read).toEqual(READ.read);
    expect(find(result.plan.manifest, "a").read).toEqual(THIS.read);
    expect(result.plan.readingAdded).toEqual([]);
  });
});

describe("planJoin: every plan is a valid manifest", () => {
  it("passes validateManifest", () => {
    const m = manifestOf(THIS, READ, UNREAD, UNREADABLE, GROUP, PART);
    for (const other of ["b", "c", "u", "f"])
      for (const order of ["this-first", "other-first"] as const) {
        const result = planJoin(m, "a", other, order);
        if (!result.ok) throw new Error(result.words);
        expect(() => validateManifest(result.plan.manifest)).not.toThrow();
        expect(result.plan.manifest.entries.map((e) => e.fileId)).toEqual(m.entries.map((e) => e.fileId));
      }
  });

  it("doesn't change the manifest it is given", () => {
    const m = manifestOf(THIS, READ, GROUP, PART);
    const before = structuredClone(m);
    planJoin(m, "a", "b", "other-first");
    planJoin(m, "a", "f", "this-first");
    expect(m).toEqual(before);
  });
});

describe("planJoin: refusals", () => {
  const refusal = (m: Manifest, thisId: string, otherId: string): { why: JoinRefusal; words: string } | null => {
    const result = planJoin(m, thisId, otherId, "this-first");
    return result.ok ? null : { why: result.why, words: result.words };
  };
  const filed = entry("l", {
    status: "filed",
    read: reading(),
    filed: { tab: "(10) October 2026", row: 14, name: "l.pdf" },
  });

  it("refuses a scan joined to itself", () => {
    expect(refusal(manifestOf(THIS), "a", "a")).toEqual({ why: "self", words: "A scan can't be joined to itself." });
  });

  it("refuses a scan that isn't in the manifest", () => {
    expect(refusal(manifestOf(THIS), "a", "zz")?.why).toBe("not-found");
    expect(refusal(manifestOf(UNREAD), "zz", "c")?.why).toBe("not-found");
  });

  it("refuses a scan already part of another receipt", () => {
    expect(refusal(manifestOf(THIS, GROUP, PART), "a", "g")).toEqual({
      why: "part",
      words: "That scan is already part of another receipt.",
    });
  });

  it("refuses a filed scan, until a later update", () => {
    expect(refusal(manifestOf(THIS, filed), "a", "l")).toEqual({
      why: "filed",
      words: "That scan is filed. Adding a page to a filed receipt comes with a later update.",
    });
  });

  it("refuses a set-aside scan", () => {
    for (const aside of [
      entry("h", { duplicateOf: "c.pdf" }),
      entry("i", { discarded: "Not business" }),
      entry("j", { onSheet: { tab: "(10) October 2026", row: 12 } }),
      entry("k", { personalCard: "0007" }),
    ])
      expect(refusal(manifestOf(THIS, UNREAD, aside), "a", aside.fileId)?.why).toBe("set-aside");
  });

  it("refuses when this scan is no longer waiting", () => {
    expect(refusal(manifestOf({ ...filed, fileId: "a", driveName: "a.pdf" }, UNREAD), "a", "c")?.why).toBe(
      "not-waiting",
    );
    expect(refusal(manifestOf(entry("a", { read: reading(), discarded: "Not business" }), UNREAD), "a", "c")?.why).toBe(
      "not-waiting",
    );
    expect(refusal(manifestOf(THIS, GROUP, PART), "g", "a")?.why).toBe("not-waiting");
  });

  it("refuses when this scan has no reading to give the group", () => {
    expect(refusal(manifestOf(UNREAD, READ), "c", "b")?.why).toBe("no-reading");
    expect(refusal(manifestOf(UNREADABLE, READ), "u", "b")?.why).toBe("no-reading");
  });

  it("refuses a join validateManifest refuses, keeping its error", () => {
    // Two scans with one Drive name: a part named by it would name both.
    const m = manifestOf(THIS, UNREAD, entry("c2", { driveName: "c.pdf" }));
    const result = planJoin(m, "a", "c", "this-first");
    expect(result).toMatchObject({ ok: false, why: "invalid", words: "Those scans can't be joined as they stand." });
    if (!result.ok) expect(result.detail).toMatch(/names 2 scans/);
  });

  it("says every refusal in a sentence", () => {
    const m = manifestOf(THIS, GROUP, PART, filed, UNREAD);
    for (const [a, b] of [
      ["a", "a"],
      ["a", "zz"],
      ["a", "g"],
      ["a", "l"],
      ["c", "a"],
    ] as const) {
      const r = refusal(m, a, b);
      expect(r?.words).toMatch(/^[A-Z].*\.$/);
    }
  });
});
