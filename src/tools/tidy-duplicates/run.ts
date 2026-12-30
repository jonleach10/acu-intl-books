// The tidy-duplicates run: folders and tabs in through ports, moves out through ports, the report out as a result.
// No Google calls here: `tidyPorts` builds the ports on a Drive and a sheet (the run's own, logged on the write
// path), and the caller names the report and writes it once the run's log is closed.
// Nothing is ever deleted: a copy moves to the Duplicates folder under its own name, or with a
// " (2)", " (3)" mark before the extension when that name is already there or taken earlier in the run.

import { type DriveTarget, monthFolderPath } from "../../shared/config";
import type { OpenTool } from "../../shared/payment-side";
import { PlainError } from "../../shared/plain-error";
import type { DrivePorts, SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import type { MarkdownReport } from "../../shared/report";
import { readSettings, SETTINGS_TAB } from "../../shared/settings";
import { parseMonthTab } from "../../shared/tabs";
import { type ChangeKeys, NO_KEYS } from "../../shared/write-path/changes";
import { filesIn, findMonthFolders, listMonthFolders } from "../amazon-receipts/upload";
import type { Manifest } from "../receipts-inbox/manifest";
import type { ScanFolder, ScanTab } from "../duplicate-scan/scan";
import { scanDuplicates } from "../duplicate-scan/scan";
import { type TidyPlan, planTidy } from "./plan";
import { type MoveOutcome, buildReport } from "./report";

/**
 * Folder names from the shared drive root to a year's Duplicates folder. The folder has the name the app gives it: the one
 * in the tool spreadsheet's Settings, or the built-in one when config.json names no tool spreadsheet. Settings that don't
 * name it stop the run before anything moves: under a guessed name the app wouldn't find the copies.
 */
export async function tidyTargetPath(
  program: Program,
  target: DriveTarget,
  openTool: OpenTool | undefined,
): Promise<(year: number) => string[]> {
  const folder = openTool === undefined ? program.duplicatesFolder : await folderInSettings(openTool);
  return (year) => [...monthFolderPath(program, target, year, 1).slice(0, -1), folder];
}

async function folderInSettings(openTool: OpenTool): Promise<string> {
  const tool = await openTool();
  const there = (await tool.listTabs()).some((t) => t.title === SETTINGS_TAB);
  const folder = there ? readSettings(await tool.readCells(SETTINGS_TAB)).values.duplicatesFolder : undefined;
  if (folder) return folder;
  throw new PlainError(
    "The tool spreadsheet's Settings don't give one name for the Duplicates folder. Nothing was moved. " +
      "Fill it in, in one row, then run again.",
  );
}

const CASH_TAB = "Cash";

/** A move's Why in the log. */
const MOVE_WHY = "A copy of a receipt already on the sheet";

/** A month folder with its Drive id, which a move needs. */
export interface TidyFolder extends ScanFolder {
  folderId: string;
}

export interface TidyPorts {
  listFolders(year: number): Promise<TidyFolder[]>;
  readTabs(): Promise<ScanTab[]>;
  loadManifest(): Manifest | null;
  /** The Duplicates folder's id, created when missing. Called only when a live run has a move to make. */
  ensureTargetFolder(year: number): Promise<string>;
  /** Names already in the Duplicates folder; empty when it does not exist yet. Never creates it. */
  targetNames(year: number): Promise<string[]>;
  moveFile(fileId: string, opts: { from: string; to: string; name: string }): Promise<void>;
  /** On the write path, each move is one Change, keyed by the file's ID; none for a dry run. */
  keys?: ChangeKeys;
  /** The run lock's: asked before each move. Once true, the copies left stay where they are, and the report says so. */
  shouldStop?: () => boolean;
}

/** What `tidyPorts` builds the run's ports on. */
export interface TidyWiring {
  drive: Pick<DrivePorts, "driveId" | "findFolder" | "findFolders" | "createFolder" | "listFiles" | "moveFile">;
  sheets: Pick<SheetsPorts, "listTabs" | "readCells">;
  /** Folder names from the shared drive root to a month's folder. */
  monthPath(year: number, month: number): readonly string[];
  /** Folder names from the shared drive root to the year's Duplicates folder. */
  targetPath(year: number): readonly string[];
  loadManifest(): Manifest | null;
}

/** The run's ports on a Drive and a sheet: the year's month folders, the month and Cash tabs, the Duplicates folder. */
export function tidyPorts(w: TidyWiring): TidyPorts {
  return {
    async listFolders(year) {
      const folders = await listMonthFolders(w.drive, (month) => w.monthPath(year, month));
      return folders.map((folder) => ({ ...folder, year }));
    },
    async readTabs() {
      const titles = (await w.sheets.listTabs()).sort((a, b) => a.index - b.index).map((t) => t.title);
      const tabs = [];
      for (const title of titles) {
        if (parseMonthTab(title) || title === CASH_TAB) tabs.push({ title, cells: await w.sheets.readCells(title) });
      }
      return tabs;
    },
    loadManifest: () => w.loadManifest(),
    async ensureTargetFolder(year) {
      // There can be two, as of a month's: the app's clicks make it too.
      return (await findMonthFolders(w.drive, w.targetPath(year), true))[0]!;
    },
    async targetNames(year) {
      return (await filesIn(w.drive, await findMonthFolders(w.drive, w.targetPath(year), false))).map((f) => f.name);
    },
    async moveFile(fileId, opts) {
      await w.drive.moveFile(fileId, opts);
    },
  };
}

export interface TidyOptions {
  year: number;
  dryRun: boolean;
  sheetLabel: string;
  driveLabel: string;
  isProduction: boolean;
  /** Folder names from the shared drive root to the Duplicates folder, for the report. */
  targetPath: readonly string[];
  /** YYYY-MM-DD, for the report. */
  today: string;
}

export interface TidyOutcome {
  plan: TidyPlan;
  outcomes: MoveOutcome[];
  /** The report, its Summary ending with the log's rows when the run was logged. */
  report: (logRows?: readonly [string, number][]) => MarkdownReport;
}

export async function runTidyDuplicates(ports: TidyPorts, opts: TidyOptions): Promise<TidyOutcome> {
  const folders = await ports.listFolders(opts.year);
  const tabs = await ports.readTabs();
  const plan = planTidy(scanDuplicates(folders, tabs, ports.loadManifest()));
  // By file, since a month can have two folders of one path.
  const folderOf = new Map(folders.flatMap((f) => f.files.map((file) => [file.id, f.folderId] as const)));
  const keys = ports.keys ?? NO_KEYS;

  const outcomes: MoveOutcome[] = [];
  const taken = new Set(plan.moves.length > 0 ? await ports.targetNames(opts.year) : []);
  let target: string | null = null;
  for (const m of plan.moves) {
    const name = freeName(m.name, taken);
    const movedAs = name === m.name ? {} : { movedAs: name };
    if (opts.dryRun) {
      outcomes.push({ fileId: m.fileId, status: "would-move", ...movedAs });
      continue;
    }
    if (ports.shouldStop?.()) break;
    // One Change per move; the Duplicates folder, when this run makes it, is a Change of its own.
    keys.assign(`tidy-duplicates:${m.fileId}`, MOVE_WHY, { files: [m.fileId] });
    try {
      const from = folderOf.get(m.fileId);
      if (from === undefined) throw new Error(`no folder id for ${m.folder}`);
      target ??= await ports.ensureTargetFolder(opts.year);
      await ports.moveFile(m.fileId, { from, to: target, name });
      outcomes.push({ fileId: m.fileId, status: "moved", ...movedAs });
    } catch (err) {
      taken.delete(name);
      outcomes.push({ fileId: m.fileId, status: "failed", error: (err as Error).message });
    }
  }

  const report = (logRows: readonly [string, number][] = []) =>
    buildReport(plan, outcomes, {
      today: opts.today,
      sheetLabel: opts.sheetLabel,
      driveLabel: opts.driveLabel,
      dryRun: opts.dryRun,
      targetPath: opts.targetPath,
      logRows,
    });
  return { plan, outcomes, report };
}

/** The run's counts in plain words: the console's last line, and the log's `run finished` row. */
export function tidySummaryLine(out: Pick<TidyOutcome, "plan" | "outcomes">, dryRun: boolean): string {
  const failed = out.outcomes.filter((o) => o.status === "failed").length;
  const skipped = out.plan.skipped.length;
  const spares = out.plan.spares.length;
  return (
    `${dryRun ? "Would move" : "Moved"} ${out.outcomes.length - failed}; ${failed} failed; ` +
    `${skipped} ${skipped === 1 ? "group" : "groups"} skipped; ${spares} ${spares === 1 ? "spare" : "spares"} listed`
  );
}

/** "tidy-duplicates-<date>[-dry-run][-test-copy].md", numbered from -2 when the name is taken. */
export function tidyReportName(
  today: string,
  flags: { dryRun: boolean; testCopy: boolean },
  exists: (name: string) => boolean,
): string {
  const base = `tidy-duplicates-${today}${flags.dryRun ? "-dry-run" : ""}${flags.testCopy ? "-test-copy" : ""}`;
  let name = `${base}.md`;
  for (let n = 2; exists(name); n++) name = `${base}-${n}.md`;
  return name;
}

/** The name itself when free, else the name with " (2)", " (3)" before its extension. Marks it taken. */
export function freeName(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let free = name;
  for (let n = 2; taken.has(free); n++) free = `${stem} (${n})${ext}`;
  taken.add(free);
  return free;
}
