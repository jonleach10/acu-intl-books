// planScans against the tools: after the demo cycle on the fakes, what it works out from the folders and the rows is
// what the CLI's manifest says of every scan. Then a person settles what the cycle left, through the tools' own move and
// filing, and does by hand what people do. Where Drive and the sheet can't say what the manifest knows, a test pins
// what is lost. Synthetic data only.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveDriveTarget, resolveSpreadsheet } from "../src/shared/config";
import { NO_KEYS } from "../src/shared/write-path/changes";
import { generateDemoData } from "../src/sandbox/demo-data/generate";
import type { DemoData, PlantedCaseId } from "../src/sandbox/demo-data/types";
import type { FakeGmail } from "../src/sandbox/fakes/gmail";
import type { FakeMerge } from "../src/sandbox/fakes/merge";
import { finishedDemo } from "../src/sandbox/run";
import { planLabels } from "../src/tools/receipts-inbox/label-email";
import { type Manifest, type ManifestEntry, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { moveOutOfInbox } from "../src/tools/receipts-inbox/move-out";
import { type InboxRunResult, runFile } from "../src/tools/receipts-inbox/run";
import { planScans, type ScanPlan } from "../src/tools/receipts-inbox/scans";
import { cell, filledCell } from "./amazon-receipts-fakes";
import {
  besideInbox,
  factsOf,
  folderPaths,
  scansInput,
  type ScanWorld,
  type Stored,
  storedFrom,
} from "./helpers/scan-files";
import { WHOLE_CYCLE } from "./helpers/whole-cycle";

interface Demo extends ScanWorld {
  data: DemoData;
  gmail: FakeGmail;
  merge: FakeMerge;
  /** The CLI's, as the tools leave it. */
  manifest: Manifest;
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** The demo cycle, split, emails, pull, reader, file and labels included, on this seed's data. */
async function demoCycle(seed: number): Promise<Demo> {
  const root = mkdtempSync(join(tmpdir(), "scans-cycle-"));
  roots.push(root);
  const data = await generateDemoData({ seed });
  const run = await finishedDemo({ seed, root, data });
  return {
    ...run.fakes,
    data,
    program: run.program,
    year: data.config.year,
    manifest: validateManifest(structuredClone(run.manifest)),
  };
}

const NOTHING: Stored = new Map();
const planned = async (w: ScanWorld, stored: Stored): Promise<ScanPlan> => {
  const plan = planScans(await scansInput(w, stored));
  expect(validateManifest(structuredClone(plan.manifest))).toEqual(plan.manifest);
  return plan;
};
const kinds = (plan: ScanPlan): string[] => plan.notes.map((n) => n.kind).sort();

/** The entry of a planted case's document. */
function scanOf(w: Demo, id: PlantedCaseId, document = 0): ManifestEntry {
  const name = w.data.planted.find((c) => c.id === id)!.documents[document]!;
  return w.manifest.entries.find((e) => e.driveName === name)!;
}

/** A planted case's bank line, as a person reads its place off the sheet. */
function rowOf(w: Demo, id: PlantedCaseId): { tab: string; row: number } {
  const booking = w.data.planted.find((c) => c.id === id)!.bank[0]!;
  for (const { title, grid } of w.sheets.tabs) {
    const at = grid.findIndex((r) => {
      const texts = r.map((c) => c.text);
      return [booking.date, booking.vendor, booking.amount].every((t) => texts.includes(t));
    });
    if (at >= 0 && title.startsWith("(")) return { tab: title, row: at + 1 };
  }
  throw new Error(`No row for ${id}`);
}

const receiptCell = (w: Demo, { tab, row }: { tab: string; row: number }) => {
  const { grid } = w.sheets.tab(tab);
  const col = grid.map((r) => r.findIndex((c) => c.text === "Receipt")).find((c) => c >= 0)!;
  return { grid, at: row - 1, col };
};

const folderIdOf = (w: Demo, path: string[]): string => w.drive.addPath(path);
const inboxId = (w: Demo): string => folderIdOf(w, folderPaths(w)[0]![1]);
const fileOf = (w: Demo, id: string) => w.drive.files.find((f) => f.id === id)!;

/** `file`, on this manifest. */
function fileRun(w: Demo, manifest: Manifest, dryRun: boolean): Promise<InboxRunResult> {
  const targets = {
    sheet: resolveSpreadsheet(w.program, {}),
    drive: resolveDriveTarget(w.program, {}),
    production: false,
  };
  return runFile(
    { sheets: w.sheets, drive: w.drive, mergePdfs: w.merge.merge, log: () => {} },
    {
      dryRun,
      manifest: validateManifest(manifest),
      aliases: w.data.aliases,
      program: w.program,
      years: [w.year],
      mergedDir: "/sandbox/local/merged",
      targets,
    },
  );
}

/** What `file` said of each scan, by file ID: where it goes, or why it stays. */
function saidOf(r: InboxRunResult): string[] {
  const at = (row: { tab: string; rowIndex: number }): string => `${row.tab} ${row.rowIndex + 1}`;
  return [
    ...r.filed.map((f) => [f.fileId, "filed", f.how, at(f.row), f.name, ...f.scans.map((s) => s.fileId)].join(" | ")),
    ...r.needsYou.map((n) => [n.fileId, n.kind, ...n.candidates.map(at)].join(" | ")),
    ...r.waiting.map((s) => `${s.fileId} | waiting`),
    ...r.cash.map((s) => `${s.fileId} | cash`),
    `${r.duplicates.length} copies, ${r.discarded.length} discarded, ${r.counts.alreadyFiled} filed before`,
  ].sort();
}

/**
 * What the cycle left open, settled as a person settles it: two scans are one receipt and file on the row they name, a
 * copy and a personal-card receipt go to their folders, an unreadable one isn't business, and a cash record is filed on
 * the Cash tab. The moves and the filing are the tools' own; the manifest is marked as a person marks it.
 */
async function settleByHand(w: Demo): Promise<{ first: ManifestEntry; page: ManifestEntry; cash: ManifestEntry }> {
  const [first, page] = [scanOf(w, "ambiguous-match"), scanOf(w, "waiting-receipt")];
  first.parts = [page.driveName];
  first.target = rowOf(w, "ambiguous-match");

  const setAside = async (entry: ManifestEntry, folder: string, mark: Partial<ManifestEntry>): Promise<void> => {
    const moved = await moveOutOfInbox(w.drive, {
      inboxId: inboxId(w),
      path: besideInbox(w, folder),
      scans: [{ fileId: entry.fileId, name: entry.driveName }],
      why: "Settled",
      keys: NO_KEYS,
      dryRun: false,
      taken: new Map(),
    });
    expect(moved.error).toBeNull();
    Object.assign(entry, mark);
  };
  const copy = scanOf(w, "duplicate-scan", 1);
  const { tab, row } = scanOf(w, "duplicate-scan").filed!;
  delete copy.duplicateOf;
  await setAside(copy, w.program.duplicatesFolder, { onSheet: { tab, row } });
  await setAside(scanOf(w, "personal-card"), w.program.personalCardsFolder, { personalCard: "0007" });
  await setAside(scanOf(w, "unreadable-scan"), "Not business", { discarded: "Not business" });

  const cash = scanOf(w, "cash-payment-record");
  const { grid } = w.sheets.tab("Cash");
  grid.push([
    ...["12.10.2026", "Market stall", "€9.00", "", "CASH PAYMENT", ""].map((text) => cell(text)),
    filledCell(cash.fileId),
  ]);
  await moveByHand(w, cash.fileId, folderPaths(w)[10]![1], { receiptMd5: cash.md5 });
  Object.assign(cash, { status: "filed", filed: { tab: "Cash", row: grid.length, name: cash.driveName } });

  const result = await fileRun(w, w.manifest, false);
  expect(result.problems).toEqual([]);
  expect(result.filed.map((f) => f.scans.length)).toEqual([2]);
  w.manifest = result.manifest;
  const now = (e: ManifestEntry): ManifestEntry => w.manifest.entries.find((x) => x.fileId === e.fileId)!;
  return { first: now(first), page: now(page), cash: now(cash) };
}

/** A move in Drive's own screens, with a tag only where the test gives it one. */
async function moveByHand(w: Demo, fileId: string, path: string[], appProperties = {}): Promise<void> {
  const file = fileOf(w, fileId);
  await w.drive.moveFile(fileId, { from: file.folderId, to: folderIdOf(w, path), name: file.name, appProperties });
}

const trash = (w: Demo, fileId: string): void => {
  w.drive.files = w.drive.files.filter((f) => f.id !== fileId);
};

describe("planScans after the demo cycle", () => {
  it.each([1, 2, 3, 5, 8, 13, 21, 34])(
    "says of every scan what the CLI's manifest says (seed %i)",
    WHOLE_CYCLE,
    async (seed) => {
      const w = await demoCycle(seed);
      const plan = await planned(w, storedFrom(w.manifest));
      expect(plan.notes).toEqual([]);
      expect(factsOf(plan.manifest)).toEqual(factsOf(w.manifest));
      // Each under the name it has in Drive now, a filed one's being the name it was filed under.
      for (const e of plan.manifest.entries) expect(e.driveName).toBe(fileOf(w, e.fileId).name);
      const nameFiled = new Map(w.manifest.entries.map((e) => [e.fileId, e.filed?.name]));
      expect(plan.manifest.entries.map((e) => e.filed?.name)).toEqual(
        plan.manifest.entries.map((e) => nameFiled.get(e.fileId)),
      );
      // The cycle leaves both kinds, emails among them, and the month folders hold Amazon's invoices too.
      const { entries } = plan.manifest;
      expect(entries.filter((e) => e.status === "filed").length).toBeGreaterThan(5);
      expect(entries.filter((e) => e.status === "new").length).toBeGreaterThan(5);
      expect(entries.filter((e) => e.source).length).toBeGreaterThan(1);
      expect(w.drive.files.filter((f) => f.appProperties.amazonDocKey).length).toBeGreaterThan(1);
    },
  );

  it.each([1, 2, 3])(
    "says it again once a person has settled the rest, a combined receipt and a cash one included (seed %i)",
    WHOLE_CYCLE,
    async (seed) => {
      const w = await demoCycle(seed);
      const { first, page, cash } = await settleByHand(w);
      const plan = await planned(w, storedFrom(w.manifest));
      expect(plan.notes).toEqual([]);
      expect(factsOf(plan.manifest)).toEqual(factsOf(w.manifest));
      const facts = factsOf(plan.manifest);
      expect(facts[first.fileId]).toMatchObject({ status: "filed", parts: [page.fileId] });
      expect(facts[first.fileId]!.merged).toBeTypeOf("string");
      expect(facts[page.fileId]).toMatchObject({ status: "filed", merged: undefined, row: facts[first.fileId]!.row });
      expect(facts[cash.fileId]!.row).toMatch(/^Cash \d+$/);
    },
  );

  it("makes `file` say the same as the CLI's manifest does, with two scans to combine", WHOLE_CYCLE, async () => {
    const w = await demoCycle(1);
    const [first, page] = [scanOf(w, "ambiguous-match"), scanOf(w, "waiting-receipt")];
    first.parts = [page.driveName];
    first.target = rowOf(w, "ambiguous-match");
    const { manifest } = await planned(w, storedFrom(w.manifest));

    const said = saidOf(await fileRun(w, manifest, true));
    expect(said).toEqual(saidOf(await fileRun(w, w.manifest, true)));
    expect(said.filter((s) => s.includes("| filed | target |"))).toHaveLength(1);
    expect(said.length).toBeGreaterThan(5);
  });

  it("leaves label-email nothing to change", WHOLE_CYCLE, async () => {
    const w = await demoCycle(1);
    const { manifest } = await planned(w, storedFrom(w.manifest));
    const labels = new Map<string, Set<string>>();
    const mark = (id: string, name: string) => labels.set(id, (labels.get(id) ?? new Set()).add(name));
    for (const [name, ids] of w.gmail.labels) for (const id of ids) mark(id, name);
    for (const id of w.gmail.inbox) mark(id, "INBOX");
    for (const id of w.gmail.unread) mark(id, "UNREAD");
    const plans = planLabels(manifest, labels);
    expect(plans.filter((p) => p.add.length + p.remove.length > 0)).toEqual([]);
    expect(plans.some((p) => p.state === "skipped" && p.filed > 0)).toBe(true);
  });
});

describe("planScans after a person's own changes", () => {
  it("a filed scan in another month's folder is still filed on its row", WHOLE_CYCLE, async () => {
    const w = await demoCycle(1);
    const { fileId } = scanOf(w, "duplicate-scan");
    await moveByHand(w, fileId, folderPaths(w)[2]![1]);
    const plan = await planned(w, storedFrom(w.manifest));
    expect(plan.notes).toEqual([]);
    expect(factsOf(plan.manifest)).toEqual(factsOf(w.manifest));
  });

  it("a renamed scan is the same scan, filed or waiting, and a copy still names it", WHOLE_CYCLE, async () => {
    const w = await demoCycle(1);
    const kept = scanOf(w, "duplicate-scan");
    fileOf(w, kept.fileId).name = "Renamed by hand.pdf";
    fileOf(w, scanOf(w, "waiting-receipt").fileId).name = "Also renamed.pdf";
    const plan = await planned(w, storedFrom(w.manifest));
    expect(plan.notes).toEqual([]);
    expect(factsOf(plan.manifest)).toEqual(factsOf(w.manifest));
    expect(plan.manifest.entries.find((e) => e.fileId === kept.fileId)!.filed!.name).toBe("Renamed by hand.pdf");
  });

  it("two files with one name are two scans, each as it was", WHOLE_CYCLE, async () => {
    const w = await demoCycle(1);
    fileOf(w, scanOf(w, "waiting-receipt").fileId).name = scanOf(w, "ambiguous-match").driveName;
    const plan = await planned(w, storedFrom(w.manifest));
    expect(plan.notes).toEqual([]);
    expect(factsOf(plan.manifest)).toEqual(factsOf(w.manifest));
  });

  it(
    "a row added above moves the filed row with it, where the CLI's manifest keeps the old number",
    WHOLE_CYCLE,
    async () => {
      const w = await demoCycle(1);
      const { fileId, filed } = scanOf(w, "duplicate-scan");
      const { grid } = w.sheets.tab(filed!.tab);
      const header = grid.findIndex((r) => r.some((c) => c.text === "Receipt"));
      grid.splice(header + 1, 0, []);
      const plan = await planned(w, storedFrom(w.manifest));
      expect(plan.notes).toEqual([]);
      expect(plan.manifest.entries.find((e) => e.fileId === fileId)!.filed).toMatchObject({ row: filed!.row + 1 });
    },
  );

  it("a scan whose chip was removed is only in the notes", WHOLE_CYCLE, async () => {
    const w = await demoCycle(1);
    const kept = scanOf(w, "duplicate-scan");
    const copy = scanOf(w, "duplicate-scan", 1);
    const { grid, at, col } = receiptCell(w, kept.filed!);
    grid[at]![col] = cell("");
    const plan = await planned(w, storedFrom(w.manifest));
    // Its copy can't name it any more, and still stays out.
    expect(kinds(plan)).toEqual(["copy-unlinked", "no-row"]);
    const [facts, cli] = [factsOf(plan.manifest), factsOf(w.manifest)];
    delete cli[kept.fileId];
    Object.assign(cli[copy.fileId]!, { duplicateOf: undefined, discarded: "A copy of another scan" });
    expect(facts).toEqual(cli);
  });

  it("a filed scan moved to Duplicates is only in the notes, with its chip", WHOLE_CYCLE, async () => {
    const w = await demoCycle(1);
    const { fileId } = scanOf(w, "twin-receipts");
    await moveByHand(w, fileId, besideInbox(w, w.program.duplicatesFolder));
    const plan = await planned(w, storedFrom(w.manifest));
    expect(kinds(plan)).toEqual(["no-value", "row-outside-month"]);
    expect(factsOf(plan.manifest)).not.toHaveProperty([fileId]);
  });

  it("a copy a person filed on a second row is filed there too", WHOLE_CYCLE, async () => {
    const w = await demoCycle(1);
    const copy = scanOf(w, "duplicate-scan", 1);
    const second = rowOf(w, "ambiguous-match");
    const { grid, at, col } = receiptCell(w, second);
    grid[at]![col] = filledCell(copy.fileId);
    await moveByHand(w, copy.fileId, folderPaths(w)[9]![1], { receiptMd5: copy.md5 });
    delete copy.duplicateOf;
    Object.assign(copy, { status: "filed", filed: { ...second, name: copy.driveName } });
    const plan = await planned(w, storedFrom(w.manifest));
    expect(plan.notes).toEqual([]);
    expect(factsOf(plan.manifest)).toEqual(factsOf(w.manifest));
    const kept = scanOf(w, "duplicate-scan");
    expect(copy.md5).toBe(kept.md5);
    expect(copy.filed!.row === kept.filed!.row && copy.filed!.tab === kept.filed!.tab).toBe(false);
  });

  it("a combined receipt whose second page is gone stays filed, and says a page is missing", WHOLE_CYCLE, async () => {
    const w = await demoCycle(1);
    const { first, page } = await settleByHand(w);
    trash(w, page.fileId);
    const plan = await planned(w, storedFrom(w.manifest));
    expect(kinds(plan)).toEqual(["pages-missing"]);
    const cli = factsOf(w.manifest);
    delete cli[page.fileId];
    cli[first.fileId]!.parts = undefined;
    expect(factsOf(plan.manifest)).toEqual(cli);
  });

  it("a combined receipt whose first page is gone leaves the other filed, on its own", WHOLE_CYCLE, async () => {
    const w = await demoCycle(1);
    const { first, page } = await settleByHand(w);
    trash(w, first.fileId);
    const plan = await planned(w, storedFrom(w.manifest));
    expect(kinds(plan)).toEqual(["page-unlinked"]);
    const cli = factsOf(w.manifest);
    delete cli[first.fileId];
    expect(factsOf(plan.manifest)).toEqual(cli);
    expect(cli[page.fileId]).toMatchObject({ status: "filed" });
  });
});

// What the ticket that decides how scans are stored has to put on a file. Each of these is something the CLI's manifest
// knows and neither a folder, a tag nor a chip says.
describe("what Drive and the sheet can't tell", () => {
  it(
    "with nothing stored: readings, decisions, and the first page and order of a combined file",
    WHOLE_CYCLE,
    async () => {
      const w = await demoCycle(1);
      const { first, page } = await settleByHand(w);
      const plan = await planned(w, NOTHING);
      const [cli, seen] = [factsOf(w.manifest), factsOf(plan.manifest)];

      const missing = Object.keys(cli).filter((id) => !(id in seen));
      expect(missing.sort()).toEqual(
        w.manifest.entries
          .filter((e) => e.onSheet ?? e.personalCard ?? e.discarded)
          .map((e) => e.fileId)
          .sort(),
      );
      expect(Object.keys(seen).filter((id) => !(id in cli))).toEqual([]);
      const lost = new Set(
        Object.entries(seen).flatMap(([id, facts]) =>
          Object.keys(facts).filter((k) => JSON.stringify(facts[k]) !== JSON.stringify(cli[id]![k])),
        ),
      );
      expect([...lost].sort()).toEqual(["merged", "parts", "read", "target"]);
      expect(kinds(plan)).toEqual(["first-page-unknown", "first-page-unknown", "no-value", "no-value", "no-value"]);
      // The status, the row, the email and the checksum need nothing stored, for the combined receipt's pages too.
      expect(seen[first.fileId]).toMatchObject({ status: "filed", row: cli[first.fileId]!.row });
      expect(seen[page.fileId]).toMatchObject({ status: "filed", row: cli[page.fileId]!.row });
    },
  );

  it("a paper scan filed by hand looks like a file that never was in the inbox", WHOLE_CYCLE, async () => {
    const w = await demoCycle(1);
    const { fileId } = scanOf(w, "waiting-receipt");
    const { grid, at, col } = receiptCell(w, rowOf(w, "ambiguous-match"));
    grid[at]![col] = filledCell(fileId);
    await moveByHand(w, fileId, folderPaths(w)[9]![1]);
    const plan = await planned(w, storedFrom(w.manifest));
    expect(plan.notes).toEqual([]);
    expect(factsOf(plan.manifest)).not.toHaveProperty([fileId]);
  });

  it("a combined file whose pages are all gone looks like one filed scan", WHOLE_CYCLE, async () => {
    const w = await demoCycle(1);
    const { first, page } = await settleByHand(w);
    trash(w, first.fileId);
    trash(w, page.fileId);
    const plan = await planned(w, storedFrom(w.manifest));
    expect(plan.notes).toEqual([]);
    expect(factsOf(plan.manifest)[first.filed!.merged!.fileId]).toMatchObject({
      status: "filed",
      row: `${first.filed!.tab} ${first.filed!.row}`,
      read: null,
    });
  });
});
