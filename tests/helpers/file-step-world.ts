// A small program on the fakes for the step that files receipts: a finance sheet, an inbox, the log, and the app's own scan
// store over them. A filing is undone by the app's own planner and writer, through the write path, so the log says what it
// will say in use. Synthetic data only.

import type { SpreadsheetTarget } from "../../src/shared/config";
import { receiptsInboxPath, resolveDriveTarget, resolveSpreadsheet } from "../../src/shared/config";
import { type CalendarDate, parseDate } from "../../src/shared/dates";
import { bankLineSubjects } from "../../src/shared/items/bank-lines";
import type { RowSubject } from "../../src/shared/items/key";
import { fileIdIn } from "../../src/shared/log/format";
import { groupLog, type LogChange, type LogGroups, parseLog } from "../../src/shared/log/read";
import { LogStore } from "../../src/shared/log/store";
import type { SheetsPorts } from "../../src/shared/ports";
import { moneyOf } from "../../src/shared/program-format";
import { FREE_READING_NOTES } from "../../src/shared/reading/free/reading";
import { type RunEvent, type RunResult, startSteps } from "../../src/shared/run-steps";
import { UndoWriter } from "../../src/shared/undo/carry-out";
import { readNow } from "../../src/shared/undo/now";
import { type KeptReason, type LeftInMonth, planUndo, undoReads } from "../../src/shared/undo/plan";
import { adminOverwrite } from "../../src/shared/write-path/admin-overwrite";
import { type LoggedPorts, withLog } from "../../src/shared/write-path/run";
import { type FakePorts, fakePorts } from "../../src/sandbox/fakes/ports";
import { memoryScanDisk } from "../../src/sandbox/fakes/scan-disk";
import { cell, headerRow } from "../../src/sandbox/fakes/sheets";
import { type AliasTable, parseAliasTable } from "../../src/tools/import-bank-statement/aliases";
import { fileStep, type FileStepOptions, type FileStepResult } from "../../src/tools/receipts-inbox/file-step";
import { DriveScanStore } from "../../src/tools/receipts-inbox/drive-scan-store";
import type { ManifestEntry, RawReading } from "../../src/tools/receipts-inbox/manifest";
import type { DecidedRow, LoadedScans, ScanDecisions, ScanStore } from "../../src/tools/receipts-inbox/scans";
import { changesTo, contentMark, type ReadingBy, readStored } from "../../src/tools/receipts-inbox/stored-scan";
import { DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./log-rows";
import { folderPaths, type ScanWorld, type Stored } from "./scan-files";

export const OCTOBER = "(10) October 2026";
export const NOVEMBER = "(11) November 2026";
export const RECEIPT = 5;

export interface StepWorld extends ScanWorld {
  ports: FakePorts;
  finance: SpreadsheetTarget;
  tool: SpreadsheetTarget;
  aliases: AliasTable;
  /** What is stored on each scan, by file ID: its reading and what was decided about it. */
  stored: Stored;
  /** The line the admin said yes to for a scan, by file ID: a `target` in `stored` goes before it. */
  confirmed: Map<string, RowSubject>;
  /** How many runs it has had: each has a Run ID of its own. */
  runs: number;
  /** The finance sheets as one, for an undo over two of them; the one sheet by default. */
  joined?: (ports: LoggedPorts) => Promise<SheetsPorts>;
}

/** The app's scan store on this world, with what `stored` says put on the files before each load. */
export class DriveScans extends DriveScanStore {
  constructor(private readonly world: StepWorld) {
    const { drive, sheets, program, year, ports } = world;
    super(
      { drive, sheets, disk: memoryScanDisk(ports.disk) },
      { program, target: resolveDriveTarget(program, {}), year, localDir: "/sandbox/local/receipts-inbox" },
    );
  }

  override async load(): Promise<LoadedScans> {
    putOnFiles(this.world);
    return super.load();
  }
}

/** Puts each scan's reading and decisions on its file, as a click before the run did. */
function putOnFiles({ drive, sheets, program, stored, confirmed }: StepWorld): void {
  const lineAt = ({ tab, row }: DecidedRow): RowSubject => {
    const lines = bankLineSubjects(tab, sheets.tab(tab).grid, moneyOf(program));
    const subject = lines.find((l) => l.row === row)?.subject;
    if (!subject) throw new Error(`No bank line is in ${tab} row ${row}`);
    return subject;
  };
  for (const [fileId, { read, decisions }] of stored) {
    const file = drive.files.find((f) => f.id === fileId)!;
    const held = file.properties ?? {};
    const { target, onSheet, mdr, ...others } = decisions;
    const line = target ? lineAt(target) : confirmed.get(fileId);
    const changes = changesTo(
      {
        ...readStored(held).stored,
        reading: read === null ? null : { read, by: madeBy(read), content: contentMark(file.md5Checksum!) },
        decisions: {
          ...others,
          ...(line ? { target: line } : {}),
          ...(onSheet ? { onSheet: lineAt(onSheet) } : {}),
          ...(mdr ? { record: "missing-receipt-form" } : {}),
        },
      },
      held,
    );
    file.properties = { ...held, ...changes };
  }
}

/** Who made a reading, by the note it has in a manifest: a file stores the word and not the note. */
function madeBy(read: NonNullable<ManifestEntry["read"]>): ReadingBy {
  const note = "note" in read ? read.note : undefined;
  if (note === FREE_READING_NOTES["text-layer"]) return "text";
  return note === FREE_READING_NOTES.ocr ? "ocr" : "admin";
}

export type Line = [date: string, vendor: string, amount: string];
export const bankLine = (line: Line) => [...line, "", "", "", ""].map((text) => cell(text));

/** October with these lines, an empty November, and an empty inbox. */
export async function stepWorld(lines: Line[]): Promise<StepWorld> {
  const ports = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z") });
  const { tool } = await toolSpreadsheetIn(ports);
  const finance = resolveSpreadsheet(DEMO_PROGRAM, {});
  const sheets = ports.sheet(finance.id);
  await sheets.addMonth(OCTOBER, lines.map(bankLine));
  await sheets.addMonth(NOVEMBER);
  await sheets.addTab("Cash", [headerRow()]);
  ports.drive.addPath(receiptsInboxPath(DEMO_PROGRAM, resolveDriveTarget(DEMO_PROGRAM, {}), 2026));
  const aliases = parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" });
  return {
    ports,
    finance,
    tool,
    aliases,
    program: DEMO_PROGRAM,
    drive: ports.drive,
    sheets,
    year: 2026,
    stored: new Map(),
    confirmed: new Map(),
    runs: 0,
  };
}

export const READ: RawReading = {
  vendor: "Example Bakery",
  amount: "€13.40",
  date: "05.10.2026",
  kind: "receipt",
  paidBy: "card",
};

/** A scan in the inbox with its reading and decisions stored on it; its file ID. */
export function addScan(
  w: StepWorld,
  name: string,
  read: Partial<RawReading> = {},
  decisions: ScanDecisions = {},
  content = name,
): string {
  const { id } = w.drive.putFile(inboxOf(w), `${name}.pdf`, Buffer.from(content));
  w.stored.set(id, { read: { ...READ, ...read }, decisions });
  return id;
}

export const inboxOf = (w: ScanWorld): string => w.drive.addPath(folderPaths(w)[0]![1]);
export const isInInbox = (w: ScanWorld, id: string): boolean =>
  w.drive.files.find((f) => f.id === id)!.folderId === inboxOf(w);

/** The month tabs' lines with a receipt: the line's words and the file its chip points at. */
export function chips(w: ScanWorld): [line: string, fileId: string][] {
  return w.sheets.tabs.flatMap(({ title, grid }) =>
    title.startsWith("(")
      ? grid.flatMap((row): [string, string][] => {
          const uri = row[RECEIPT]?.chipUris[0];
          const words = row.slice(0, 3).map((c) => c.text);
          return uri === undefined ? [] : [[`${title} ${words.join(" ")}`, /\/d\/([^/]+)/.exec(uri)![1]!]];
        })
      : [],
  );
}

/** The ports of a run of its own, on the write path. */
function loggedRun(w: StepWorld): LoggedPorts {
  const run = `20261114-1520${String(w.runs++).padStart(2, "0")}-a1b2c3`;
  return withLog(w.ports, demoContext(w.tool, { run, via: "app" }));
}

export async function logOf(w: StepWorld): Promise<LogGroups> {
  const store = new LogStore({ drive: w.drive, openSpreadsheet: async (id) => w.ports.sheet(id) }, w.tool.id);
  const log = await store.find(w.year);
  return groupLog(log === null ? [] : parseLog(await log.read(), w.year));
}

export interface Stepped {
  result: FileStepResult;
  outcome: RunResult;
  events: RunEvent[];
}

export interface StepOver extends Partial<
  Pick<FileStepOptions, "dryRun" | "open" | "log" | "unread" | "arrived" | "years" | "cash">
> {
  shouldStop?: () => boolean;
  scans?: ScanStore;
  today?: CalendarDate;
}

/** The step alone in a run, as the app would start it: written through the log, or for a preview on the bare ports. */
export async function runStep(w: StepWorld, over: StepOver = {}): Promise<Stepped> {
  const { shouldStop, scans = new DriveScans(w), ...options } = over;
  const logged = options.dryRun ? null : loggedRun(w);
  const from = logged ?? w.ports;
  const given: FileStepResult[] = [];
  const step = fileStep(
    {
      sheets: await from.openSheets(w.finance),
      drive: await from.openDrive(),
      mergePdfs: w.ports.mergePdfs,
      scans,
      ...(logged ? { keys: logged } : {}),
      ...(shouldStop ? { shouldStop } : {}),
    },
    {
      dryRun: false,
      aliases: w.aliases,
      program: w.program,
      years: [w.year],
      mergedDir: "/sandbox/local/merged",
      targets: { sheet: w.finance, drive: resolveDriveTarget(w.program, {}), production: false },
      unread: [],
      arrived: new Map(),
      open: [],
      today: parseDate("14.11.2026"),
      log: await logOf(w),
      cash: [{ title: "Cash", cells: w.sheets.tab("Cash").grid }],
      ...options,
    },
    async (result) => void given.push(result),
  );
  const events: RunEvent[] = [];
  const lock = { step: async () => "held" as const };
  const outcome = await startSteps([step], { lock, emit: (e) => events.push(e) }).done;
  if (given.length !== 1) throw new Error(`The step gave ${given.length} results: ${outcome.message}`);
  return { result: given[0]!, outcome, events };
}

/** The admin says yes to every line the step offers as the one that fits, as a preview gives them. */
export async function confirmLines(w: StepWorld): Promise<void> {
  const { result } = await runStep(w, { dryRun: true });
  for (const { reason, fileId, lines } of result.raise) if (reason === "confirm?") w.confirmed.set(fileId, lines[0]!);
}

/** The step once the admin has said yes to what it offers. */
export async function runConfirmed(w: StepWorld, over: StepOver = {}): Promise<Stepped> {
  await confirmLines(w);
  return runStep(w, over);
}

/** The changes of this scan that stand, in log order. */
const standing = (groups: LogGroups, fileId: string): LogChange[] =>
  [...groups.changes.values()].filter(
    (c) =>
      c.undoneBy.length === 0 &&
      c.targets.some((t) => (t.kind === "file" ? t.id === fileId : fileIdIn(t.newest.newExact) === fileId)),
  );

/** The app's plan for undoing these changes together, on the ports of a run of its own. */
export async function plannedUndo(w: StepWorld, groups: LogGroups, changes: readonly LogChange[]) {
  const ports = loggedRun(w);
  const sheets = {
    "Finance sheet": () => w.joined?.(ports) ?? ports.openSheets(w.finance),
    "Tool spreadsheet": () => ports.openSheets(w.tool),
  };
  const { duplicatesFolder } = w.program;
  const reads = undoReads(changes, groups);
  const now = await readNow(
    reads,
    { sheets, drive: () => ports.openDrive(), gmail: () => ports.openGmail() },
    { testCopy: true, inboxes: [inboxOf(w)], duplicatesFolder, monthFolder: () => true },
  );
  return { ports, sheets, duplicatesFolder, reads, plan: planUndo(changes, groups, now) };
}

/**
 * Why undo keeps each change of this scan that stands, in log order; null for one it would undo. Each is planned by itself,
 * or all of them together.
 */
export async function whyKept(w: StepWorld, fileId: string, how: "each" | "together"): Promise<(KeptReason | null)[]> {
  const groups = await logOf(w);
  const changes = standing(groups, fileId);
  const why: (KeptReason | null)[] = [];
  for (const change of changes) {
    const { plan } = await plannedUndo(w, groups, how === "each" ? [change] : changes);
    why.push(plan.kept.find((k) => k.change.id === change.id)?.reason ?? null);
  }
  return why;
}

/** What undoing the first change that stands of this scan leaves in the month's folder. */
export async function leftBy(w: StepWorld, fileId: string): Promise<LeftInMonth[]> {
  const groups = await logOf(w);
  return (await plannedUndo(w, groups, standing(groups, fileId).slice(0, 1))).plan.leftInMonth;
}

/** The admin undoes the filing that stands of this scan, as the app does: the newest change of it, or the first. */
export async function undoFiling(w: StepWorld, fileId: string, which: "newest" | "first" = "newest"): Promise<void> {
  await undoOf(w, standing(await logOf(w), fileId).at(which === "first" ? 0 : -1)!.id, fileId);
}

/** The admin undoes a change by its ID; `fileId` is a scan that has to be back in the inbox when the change had moved it. */
export async function undoOf(w: StepWorld, changeId: string, fileId: string): Promise<void> {
  const groups = await logOf(w);
  const change = groups.changes.get(changeId)!;
  const { ports, sheets, duplicatesFolder, reads, plan } = await plannedUndo(w, groups, [change]);
  const writer = new UndoWriter({ ports, sheets }, plan, {
    duplicatesFolder,
    labelNames: reads.labelNames,
    overwrite: adminOverwrite,
  });
  const done = await writer.undo(change, "Undone by the admin");
  await writer.noteBack();
  const hadMoved = change.targets.some((t) => t.kind === "file" && t.id === fileId && t.newest.kind === "file moved");
  if (done.kind !== "undone" || done.missed.length > 0 || (hadMoved && !isInInbox(w, fileId)))
    throw new Error(`The filing isn't undone: ${JSON.stringify(plan.kept.map((k) => k.reason))}`);
}

/** The run's lines, in order. */
export const linesSaid = ({ events }: Stepped): string[] => events.flatMap((e) => (e.type === "line" ? [e.text] : []));
