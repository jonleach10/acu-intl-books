// The step that files receipts against the command line's `file`, on the demo data: from one inbox, once the admin has said
// yes to each line the step offers, both put the same receipts on the same bank lines, in the same folders, under the same
// names. Synthetic data only.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveDriveTarget, resolveSpreadsheet } from "../src/shared/config";
import { parseMonthTab } from "../src/shared/tabs";
import { generateDemoData } from "../src/sandbox/demo-data/generate";
import { finishedDemo } from "../src/sandbox/run";
import { type Manifest, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { type InboxRunResult, runFile } from "../src/tools/receipts-inbox/run";
import { cell } from "./amazon-receipts-fakes";
import {
  chips,
  confirmLines,
  inboxOf,
  isInInbox,
  runConfirmed,
  runStep,
  type StepWorld,
  undoFiling,
} from "./helpers/file-step-world";
import { storedFrom } from "./helpers/scan-files";
import { WHOLE_CYCLE } from "./helpers/whole-cycle";

const SEEDS = [1, 2, 3, 5, 8];

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Demo extends StepWorld {
  /** The CLI's manifest as `file` found it. */
  manifest: Manifest;
  /** What the cycle's own `file` did from there. */
  cycle: InboxRunResult;
}

/**
 * The demo as the cycle's `file` found it: the whole cycle, with what `file` and `mark-no-receipt` did put back. That it is
 * the same state is checked, not assumed: `file` run on it again must say what it said in the cycle.
 */
async function beforeFiling(seed: number): Promise<Demo> {
  const root = mkdtempSync(join(tmpdir(), "file-step-demo-"));
  roots.push(root);
  const data = await generateDemoData({ seed });
  const run = await finishedDemo({ seed, root, data });
  const manifest = validateManifest(structuredClone(run.manifest));
  const w: Demo = {
    ports: run.ports,
    program: run.program,
    finance: resolveSpreadsheet(run.program, {}),
    tool: { id: run.toolSpreadsheetId, isProduction: false, label: "the test tool spreadsheet" },
    aliases: data.aliases,
    drive: run.fakes.drive,
    sheets: run.fakes.sheets,
    year: data.config.year,
    stored: new Map(),
    confirmed: new Map(),
    runs: 0,
    manifest,
    cycle: run.filed,
  };
  const filed = new Set(manifest.entries.flatMap((e) => (e.status === "filed" ? [e.fileId] : [])));
  for (const { grid } of w.sheets.tabs.filter((t) => parseMonthTab(t.title))) {
    const header = grid.findIndex((r) => r.some((c) => c.text === "Receipt"));
    const [receipt, details] = ["Receipt", "Details"].map((name) => grid[header]!.findIndex((c) => c.text === name));
    for (const row of grid.slice(header + 1)) {
      const chip = /\/d\/([^/]+)/.exec(row[receipt!]?.chipUris[0] ?? "")?.[1];
      const marked = row[receipt!]?.text === "N/A" && row[details!]?.text.startsWith("No receipt needed: ");
      if (marked) row[details!] = cell("");
      if (marked || (chip !== undefined && filed.has(chip))) row[receipt!] = cell("");
    }
  }
  for (const entry of manifest.entries.filter((e) => e.status === "filed")) {
    const file = w.drive.files.find((f) => f.id === entry.fileId)!;
    const appProperties = { ...file.appProperties };
    delete appProperties.receiptMd5;
    Object.assign(file, { folderId: inboxOf(w), parents: [inboxOf(w)], name: entry.driveName, appProperties });
    entry.status = "new";
    delete entry.filed;
  }
  w.stored = storedFrom(manifest);
  return w;
}

/** Two of the inbox's scans made one receipt by a person, who names its line: the demo has none of several pages. */
function joinTwo(w: Demo): void {
  const [first, page] = w.cycle.needsYou.filter((n) => n.kind === "ambiguous");
  const waiting = page ?? w.cycle.waiting[0]!;
  const entry = w.manifest.entries.find((e) => e.fileId === first!.fileId)!;
  const { tab, rowIndex } = first!.candidates[0]!;
  entry.parts = [w.manifest.entries.find((e) => e.fileId === waiting.fileId)!.driveName];
  entry.target = { tab, row: rowIndex + 1 };
  w.stored = storedFrom(w.manifest);
}

/** The command line's `file`, off the log. */
function cliFile(w: Demo, dryRun: boolean): Promise<InboxRunResult> {
  return runFile(
    { sheets: w.sheets, drive: w.drive, mergePdfs: w.ports.mergePdfs, log: () => {} },
    {
      dryRun,
      manifest: w.manifest,
      aliases: w.aliases,
      program: w.program,
      years: [w.year],
      mergedDir: "/sandbox/local/merged",
      targets: { sheet: w.finance, drive: resolveDriveTarget(w.program, {}), production: false },
    },
  );
}

/** What `file` said of each scan. */
const saidOf = (r: InboxRunResult): string[] =>
  [
    ...r.filed.map((f) => [f.fileId, "filed", f.how, f.row.tab, f.row.rowIndex, f.name].join(" | ")),
    ...r.needsYou.map((n) => [n.fileId, n.kind, ...n.candidates.map((c) => `${c.tab} ${c.rowIndex}`)].join(" | ")),
    ...r.waiting.map((s) => `${s.fileId} | waiting`),
    ...r.cash.map((s) => `${s.fileId} | cash`),
  ].sort();

/**
 * Every line's receipt, and where every scan is. A combined file is told by its content: its ID is made as it goes up, and
 * the log asks for one first.
 */
function outcome(w: Demo) {
  const fileOf = (id: string) => w.drive.files.find((f) => f.id === id)!;
  const scans = new Set(w.manifest.entries.map((e) => e.fileId));
  return {
    lines: chips(w).map(([line, id]) => [line, scans.has(id) ? id : fileOf(id).md5Checksum, fileOf(id).name]),
    scans: w.manifest.entries.map(({ fileId }) => {
      const { name, folderId, appProperties } = fileOf(fileId);
      return [fileId, name, w.drive.folderName(folderId), appProperties.receiptMd5];
    }),
    cells: w.sheets.tabs
      .filter((t) => parseMonthTab(t.title))
      .map((t) => t.grid.map((row) => row.map((c, col) => (col === 5 ? "" : c.text)))),
  };
}

describe("on the demo data", () => {
  it.each(SEEDS)(
    "files the same receipts on the same bank lines as the CLI's `file` (seed %i)",
    WHOLE_CYCLE,
    async (seed) => {
      const [cli, app] = await Promise.all([beforeFiling(seed), beforeFiling(seed)]);
      expect(saidOf(await cliFile(cli, true))).toEqual(saidOf(cli.cycle));

      joinTwo(cli);
      joinTwo(app);
      const start = outcome(app);
      expect(outcome(cli)).toEqual(start);

      // By itself it files only the receipt whose line a person named; the CLI's others are what it asks the admin about.
      const asked = await runStep(app, { dryRun: true });
      expect(asked.outcome.counts).toEqual({ filed: 1 });
      await confirmLines(app);
      const preview = await runStep(app, { dryRun: true });
      expect(outcome(app)).toEqual(start);

      const said = await cliFile(cli, false);
      const live = await runStep(app);
      expect(outcome(app)).toEqual(outcome(cli));
      expect(live.outcome.counts).toEqual({ filed: said.filed.length });
      expect(preview.outcome.counts).toEqual(live.outcome.counts);
      expect([...said.problems, ...live.result.problems, ...live.result.leftOut]).toEqual([]);
      expect(preview.result).toEqual(live.result);
      expect(said.filed.length).toBeGreaterThan(5);
      expect(said.filed.filter((f) => f.scans.length === 2)).toHaveLength(1);
    },
  );

  it.each(SEEDS.slice(0, 3))(
    "files none of them again once each filing is undone (seed %i)",
    WHOLE_CYCLE,
    async (seed) => {
      const w = await beforeFiling(seed);
      joinTwo(w);
      const before = new Set(chips(w).map(([line]) => line));
      await runConfirmed(w);
      const filed = w.manifest.entries.filter((e) => !isInInbox(w, e.fileId));
      const parts = new Set(w.manifest.entries.flatMap((e) => e.parts ?? []));
      const receipts = filed.filter((e) => !parts.has(e.driveName));
      expect(receipts.length).toBeGreaterThan(5);
      for (const { fileId } of receipts) await undoFiling(w, fileId);

      const { result, outcome: run } = await runConfirmed(w);
      expect(run.counts).toEqual({ filed: 0 });
      expect(chips(w).filter(([line]) => !before.has(line))).toEqual([]);
      const undone = result.raise.filter((i) => i.reason === "undone" && i.lines.length > 0).map((i) => i.fileId);
      expect(receipts.map((e) => e.fileId).filter((id) => !undone.includes(id))).toEqual([]);
    },
  );
});
