// planScans on drawn folders and rows, sound and unsound: names used twice, links to nothing and in circles, values no
// check would take, files listed twice. Synthetic data only.

import { describe, expect, it } from "vitest";
import { type ManifestEntry, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { planScans, type ScanDecisions, type ScanFile, type ScansInput } from "../src/tools/receipts-inbox/scans";
import { caseSeed, forAll, type Gen, generator } from "./helpers/property";

const IDS = ["a", "b", "c", "d", "e", "f", "g", "h"];
const FOLDERS = ["inbox", "inbox", "month", "month", "duplicates", "personal-cards", "not-business"] as const;
const TABS = ["(6) June 2026", "(7) July 2026"];
const READING = {
  vendor: "Kaufmuster",
  amount: "€25.60",
  date: "07.06.2026",
  kind: "receipt",
  paidBy: "card",
} as const;

/** The value on some files, a bad one on a few, and nothing on the rest. */
function maybe<T>(g: Gen, p: number, value: () => T, bad: T): T | undefined {
  if (!g.bool(p)) return undefined;
  return g.bool(0.15) ? bad : value();
}

function drawDecisions(g: Gen): ScanDecisions {
  const place = { tab: g.pick(TABS), row: g.bool(0.1) ? null : g.int(1, 30) };
  const drawn: Partial<Record<keyof ScanDecisions, unknown>> = {
    target: maybe(g, 0.1, () => place, { tab: "June", row: 1 }),
    mdr: maybe(g, 0.1, () => true, false),
    partOf: maybe(g, 0.35, () => ({ fileId: g.pick(IDS), place: g.int(2, 4) }), { fileId: g.pick(IDS), place: 0.5 }),
    pages: maybe(g, 0.2, () => g.int(2, 4), -1),
    duplicateOf: maybe(g, 0.15, () => g.pick(IDS), ""),
    discarded: maybe(g, 0.2, () => "Not business", " "),
    onSheet: maybe(g, 0.2, () => place, { tab: "", row: 0 }),
    personalCard: maybe(g, 0.2, () => "1111", "11111"),
  };
  return Object.fromEntries(Object.entries(drawn).filter(([, v]) => v !== undefined)) as ScanDecisions;
}

function drawFile(g: Gen, fileId: string): ScanFile {
  const reads: ManifestEntry["read"][] = [null, READING, { unreadable: "Too faint" }, { ...READING, amount: "24" }];
  return {
    fileId,
    name: g.bool(0.03) ? " " : `Scan ${g.int(1, 9)}.pdf`,
    md5: g.bool(0.03) ? null : `md5-${g.int(1, 5)}`,
    mimeType: g.bool(0.9) ? "application/pdf" : g.pick(["image/jpeg", null]),
    folder: g.pick(FOLDERS),
    later: g.bool(0.05),
    fromInbox: g.bool(0.7),
    email: g.bool(0.2) ? { gmailMessageId: g.pick(["m1", "m2"]), part: g.int(0, 3) } : null,
    // Mostly one combined file, which rows often point at, so whole groups come up.
    mergedInto: g.bool(0.35) ? (g.bool(0.8) ? "h" : g.pick(IDS)) : null,
    arrived: g.bool() ? { year: 2026, month: g.int(6, 7), day: g.int(1, 28) } : null,
    decisions: drawDecisions(g),
    read: g.pick(reads),
  };
}

function draw(g: Gen): ScansInput {
  const files = IDS.filter(() => g.bool(0.8)).map((id) => drawFile(g, id));
  if (files.length > 0 && g.bool(0.1)) files.push(drawFile(g, g.pick(files).fileId));
  return {
    files,
    rows: g.array(0, 6, (h) => ({
      tab: h.pick(TABS),
      rowIndex: h.int(1, 30),
      receiptFileId: h.bool(0.8) ? (h.bool(0.2) ? "h" : h.pick(IDS)) : null,
    })),
    cash: g.array(0, 1, (h) => ({ row: h.int(1, 9), receiptFileId: h.pick(IDS) })),
    localDir: "local",
  };
}

const RUNS = 1500;

describe("planScans, on drawn folders and rows", () => {
  it("never throws, and always gives a manifest a load takes as it is", () => {
    const seen = { filed: 0, merged: 0, parts: 0, duplicateOf: 0, discarded: 0, onSheet: 0, personalCard: 0 };
    forAll({ seed: 479, runs: RUNS }, draw, (input) => {
      const before = structuredClone(input);
      const { manifest } = planScans(input);
      expect(validateManifest(structuredClone(manifest))).toEqual(manifest);
      expect(input).toEqual(before);
      for (const e of manifest.entries) {
        for (const k of ["filed", "parts", "duplicateOf", "discarded", "onSheet", "personalCard"] as const)
          if (e[k] !== undefined) seen[k]++;
        if (e.filed?.merged) seen.merged++;
      }
    });
    // The cases reach every state, or the property says little.
    for (const [what, times] of Object.entries(seen)) expect([what, times > 20]).toEqual([what, true]);
  });

  it("gives the same answer whatever order the files come in", () => {
    forAll({ seed: 480, runs: RUNS }, draw, (input) => {
      if (new Set(input.files.map((f) => f.fileId)).size < input.files.length) return;
      const g = generator(caseSeed(1, input.files.length));
      const shuffled = input.files
        .map((f) => [g.next(), f] as const)
        .sort(([a], [b]) => a - b)
        .map(([, f]) => f);
      expect(planScans({ ...input, files: shuffled })).toEqual(planScans(input));
      expect(planScans({ ...input, files: [...input.files].reverse() })).toEqual(planScans(input));
    });
  });

  it("drops no file in silence: only a combined file, or a month folder's that says nothing of an inbox", () => {
    forAll({ seed: 481, runs: RUNS }, draw, (input) => {
      const { manifest, notes } = planScans(input);
      const told = new Set([...manifest.entries, ...notes].map((x) => x.fileId));
      const combined = new Set(input.files.map((f) => f.mergedInto));
      for (const f of input.files) {
        if (told.has(f.fileId)) continue;
        expect(f.folder).not.toBe("inbox");
        const unknown = f.folder === "month" && !f.fromInbox && f.email === null && f.mergedInto === null;
        expect(combined.has(f.fileId) || unknown).toBe(true);
      }
    });
  });

  it("says filed only of a scan in a month folder that a row points at, and links only what the files say", () => {
    forAll({ seed: 482, runs: RUNS }, draw, (input) => {
      const { manifest, notes } = planScans(input);
      const fileOf = new Map(input.files.map((f) => [f.fileId, f]));
      const pointsAt = (id: string | null, tab: string, row: number): boolean =>
        id !== null &&
        (tab === "Cash"
          ? input.cash.some((l) => l.receiptFileId === id && l.row === row)
          : input.rows.some((r) => r.receiptFileId === id && r.tab === tab && r.rowIndex + 1 === row));
      for (const e of manifest.entries) {
        const f = fileOf.get(e.fileId)!;
        expect(e.status === "filed").toBe(f.folder === "month");
        if (e.filed) {
          const { tab, row } = e.filed;
          expect(pointsAt(f.fileId, tab, row) || pointsAt(f.mergedInto, tab, row)).toBe(true);
        }
        const places = (e.parts ?? []).map((name) => {
          const page = manifest.entries.filter((p) => p.driveName === name);
          expect(page).toHaveLength(1);
          const { partOf } = fileOf.get(page[0]!.fileId)!.decisions;
          expect(partOf!.fileId).toBe(e.fileId);
          return partOf!.place;
        });
        expect(places).toEqual([...new Set(places)].sort((a, b) => a - b));
      }
      // A page is linked or noted, never neither.
      const linked = new Set(manifest.entries.flatMap((e) => e.parts ?? []));
      for (const e of manifest.entries) {
        if (fileOf.get(e.fileId)!.decisions.partOf === undefined) continue;
        const noted = notes.some((n) => n.kind === "page-unlinked" && n.fileId === e.fileId);
        expect(linked.has(e.driveName) !== noted).toBe(true);
      }
    });
  });

  it("holds back every file a later version wrote, by name, and never has one among the scans", () => {
    forAll({ seed: 581, runs: RUNS }, draw, (input) => {
      const { manifest, notes } = planScans(input);
      const heldBack = notes.filter((n) => n.kind === "later-version").map((n) => n.fileId);
      expect(new Set(heldBack)).toEqual(new Set(input.files.filter((f) => f.later).map((f) => f.fileId)));
      const later = new Set(heldBack);
      expect(manifest.entries.filter((e) => later.has(e.fileId))).toEqual([]);
    });
  });

  it("notes a file at most once for each thing", () => {
    forAll({ seed: 483, runs: RUNS }, draw, (input) => {
      const keys = planScans(input).notes.map((n) => `${n.kind} ${n.fileId}`);
      expect(new Set(keys).size).toBe(keys.length);
    });
  });
});
