// Finishing a bank import that stopped between its two writes: the rows in the finance sheet, and their lines in the
// Import ledger, once that is in the tool spreadsheet. Every import the check finds stopped (recover-plan.ts) is planned
// together, so that afterwards it finds none:
// - where a year's rows landed, their ledger lines are added, with the stopped import's own time and file name, in one
//   append. They are made from the bank's file as it was kept in Drive. When the import's own Change didn't put it there,
//   every kept file is looked at, and one that is gone could be the one, so then nothing is written. Nor from a file
//   that may have been changed since it was put there;
// - where they never did, nothing is added. The log gets a row for each month tab that says so, and the check then lets
//   go of them: importing the file again adds the rows.
// When one part is in doubt, nothing at all is written. A finish that broke off is planned again from what is there, so
// starting it again adds no line twice.
//
// Nothing here changes a finance cell, and only the append and those log rows are writes.

import { createHash } from "node:crypto";
import { finishedWhy, neverLandedWhy, readImportWhy } from "../../shared/log/import-why";
import { isBefore, itemId, type LogGroups } from "../../shared/log/read";
import type { CalendarDate } from "../../shared/dates";
import type { Sheets } from "../../shared/google/sheets";
import type { Program } from "../../shared/program";
import { parseMonthTab, TEMPLATE_TAB } from "../../shared/tabs";
import type { ChangeKeys } from "../../shared/write-path/changes";
import type { LoggedPorts } from "../../shared/write-path/run";
import type { AliasTable } from "./aliases";
import { FORMATS } from "./bank-format";
import { type FinishTab, judgeYear, linesFromFile, loggedAs, type SheetTabs } from "./finish-plan";
import { LEDGER_TAB, type LedgerRow, readLedger } from "./ledger";
import { checkStoppedImport, loggedImports, type LoggedImport, type LoggedRow, stoppedImports } from "./recover-plan";
import { type PreviewPorts, readToolRecord, type ToolRecord } from "./run";
import { recordRequest } from "./sheet-plan";

type Reads = Pick<Sheets, "listTabs" | "readCells">;
type FinanceReads = Reads & Pick<Sheets, "readTabs">;

/** A file in Drive as it is now. */
export interface KeptFile {
  /** Null when it isn't text, and so no bank file's. */
  text: string | null;
  /** ISO, as Drive gives them. */
  createdTime?: string;
  modifiedTime?: string;
}

/** A new file's two times are the same, or as good as. */
const SAME_TIME_MS = 60_000;

/**
 * Whether a kept file may not be as it was put there. The log has no checksum of it, so Drive's two times tell. The app
 * never changes a file and gives it no time of its own, so for one it uploaded any other modified time counts, an earlier
 * one too: a new version can bring the time of the file it came from. A file put there by hand has had such a time from
 * the start, so only a later one counts for it. A rename moves the modified time. A move between folders may not, and
 * leaves the content as it was.
 */
function mayHaveChanged({ createdTime, modifiedTime }: KeptFile, uploaded: boolean): boolean {
  const since = Date.parse(modifiedTime ?? "") - Date.parse(createdTime ?? "");
  if (Number.isNaN(since)) return true;
  return (uploaded ? Math.abs(since) : since) > SAME_TIME_MS;
}

/** What planning a finish reads. None of it can write. */
export interface FinishPorts {
  /** Every open finance sheet, and the year it is for; null for the one sheet that nothing names a year for. */
  financeSheets: readonly { year: number | null; sheets: FinanceReads }[];
  /** The tool spreadsheet, which holds the ledger. */
  tool: Reads;
  readLogs: PreviewPorts["tool"]["readLogs"];
  /** The Drive IDs of every file in these years' Bank statements folders; null when they can't be told. */
  keptExports: (years: readonly number[]) => Promise<string[] | null>;
  /** A kept bank file by its Drive ID; null when it isn't there any more, or is too big to be one. */
  readExport: (fileId: string) => Promise<KeptFile | null>;
  /** The vendor rules as they are now; none while they can't be gone by. */
  aliases: () => Promise<AliasTable>;
}

/** What it writes through: its run's logged ports, with `LEDGER_TAB` summarised. */
export interface FinishWrites extends FinishPorts {
  tool: Reads & Pick<Sheets, "batchUpdate">;
  keys: ChangeKeys;
  logNoLines: LoggedPorts["logNoLines"];
  /** The run lock: asked before each write. */
  shouldStop: () => boolean;
  /** Told each part once it is written. */
  onDone: (part: FinishPart) => void;
}

export interface FinishOptions {
  program: Program;
  now: Date;
}

/** One month tab of a stopped import. */
export interface FinishPart {
  tab: string;
  /** The rows the import logged there. */
  rows: number;
  /** Their ledger lines are added, or none landed and the file has to be imported again. */
  outcome: "lines added" | "never landed";
  /** What importing the file again adds there, as the sheet will show it: the rows that never landed. */
  toImport: { date: CalendarDate; cents: number }[];
}

/** A stopped import, and what finishing it does. */
export interface FinishedImport {
  /** The bank file's name, as the ledger has it. */
  source: string;
  /** ISO. */
  importedAt: string;
  parts: FinishPart[];
}

/** Why nothing can be finished: support has to look. */
export type FinishRefusal =
  /** The ledger or a log can't be read or gone by, or an import's time is gone from the log. */
  | "record-not-ready"
  /** It isn't certain that the rows are in the sheet as logged, nor that none is. */
  | "rows-unsure"
  /** The ledger has some of its lines only, or more than it has rows. */
  | "record-differs"
  /** Its rows are for a year whose finance sheet isn't open, or that sheet lacks a month the ledger names. */
  | "sheet-not-open"
  /** There are two Bank statements folders in one place, or Google won't let the app read one. */
  | "folder-unread"
  /** No kept file is the one it read, two could be, or one that could be is gone. */
  | "file-not-found"
  /** The file it read, or could have, may have been changed in Drive since it was put there. */
  | "file-changed"
  /** The file's lines aren't the logged ones. */
  | "file-differs"
  /** The ledger has a line that is one of its own or looks like it, from another import. */
  | "line-in-record";

export type FinishPlan =
  | { kind: "nothing" }
  /** `look`: for "rows-unsure", how many rows of the stopped imports each month tab has, for support to look for. */
  | { kind: "refused"; refusal: FinishRefusal; look?: { tab: string; rows: number }[] }
  | { kind: "ready"; imports: FinishedImport[]; digest: string; writes: PlannedFinish[] };

/** One stopped import's writes. */
interface PlannedFinish extends FinishedImport {
  recordSheetId: number;
  lines: FinishTab[];
}

const refused = (refusal: FinishRefusal): FinishPlan => ({ kind: "refused", refusal });

/**
 * Whether every import that has its record in the tool spreadsheet finished, from that and the logs alone. Without a
 * ledger there none can have stopped: the ledger is then in the finance sheet, written with the rows. False also when it
 * can't be told.
 */
export async function everyImportFinished(
  { tool, readLogs }: Pick<FinishPorts, "tool" | "readLogs">,
  now: Date,
): Promise<boolean> {
  if (!(await tool.listTabs()).some((t) => t.title === LEDGER_TAB)) return true;
  const record = await readToolRecord(readLedger(null), { sheets: tool, otherFinanceSheets: [], readLogs }, now);
  if ("fatal" in record) return false;
  return checkStoppedImport(record.log, record.importedAts, record.oldestYear).kind === "clear";
}

/** What finishing every stopped import would do. It only reads. */
export async function planFinish(ports: FinishPorts, opts: FinishOptions): Promise<FinishPlan> {
  const place = {
    sheets: ports.tool,
    otherFinanceSheets: ports.financeSheets.map((f) => f.sheets),
    readLogs: ports.readLogs,
  };
  const record = await readToolRecord(readLedger(null), place, opts.now);
  if ("fatal" in record) return refused("record-not-ready");
  const check = checkStoppedImport(record.log, record.importedAts, record.oldestYear);
  if (check.kind === "clear") return { kind: "nothing" };
  if (check.refusal === "import-time-lost") return refused("record-not-ready");

  const all = loggedImports(record.log);
  const stopped = stoppedImports(record.log, record.importedAts, record.oldestYear);
  const sheets = await readSheets(ports.financeSheets);
  /** The ledger's lines, and those planned here for an older import. */
  const counted: Pick<LedgerRow, "tab" | "bookingDate" | "amountCents" | "vendor">[] = [...record.ledger.rows];
  const known = new Set(record.ledger.rows.map((r) => r.fingerprint));
  /** Every stopped import's rows that the ledger lacks, by month tab: what support looks for. */
  const unsure = (): FinishPlan => {
    const rows = stopped.flatMap((one) => (unrecordedYears(one, record) ?? [one.rows]).flat());
    const tabs = [...Map.groupBy(rows, (r) => r.tab)].map(([tab, its]) => ({ tab, rows: its.length }));
    return { kind: "refused", refusal: "rows-unsure", look: tabs };
  };

  const writes: PlannedFinish[] = [];
  for (const one of stopped) {
    const [source, ...moreSources] = one.sources;
    const years = unrecordedYears(one, record);
    if (source === undefined || moreSources.length > 0 || one.undoBrokeOff) return unsure();
    if (years === null) return refused("record-differs");
    const planned: PlannedFinish = {
      source,
      importedAt: one.importedAt,
      parts: [],
      recordSheetId: record.sheetId,
      lines: [],
    };
    const landed: LoggedRow[][] = [];
    for (const rows of years) {
      const its = sheetOf(sheets, parseMonthTab(rows[0]!.tab)?.year, record.ledger.rows);
      if (its === undefined) return refused("sheet-not-open");
      const became = judgeYear({
        stopped: one,
        rows,
        others: all.filter((o) => o.importedAt !== one.importedAt),
        ledger: counted,
        tabs: its.tabs,
        otherSheets: sheets.filter((s) => s !== its).map((s) => s.tabs),
      });
      if (became === "unsure") return unsure();
      for (const tab of new Set(rows.map((r) => r.tab))) {
        const its = rows.filter((r) => r.tab === tab);
        planned.parts.push(
          became === "landed"
            ? { tab, rows: its.length, outcome: "lines added", toImport: [] }
            : { tab, rows: its.length, outcome: "never landed", toImport: its.map(dateAndAmount) },
        );
      }
      if (became === "landed") landed.push(rows);
    }
    if (landed.length > 0) {
      const lines = await linesOf(one, landed, record, ports, opts.program);
      if (typeof lines === "string") return refused(lines);
      // A line that another import has, two that look the same included: which one is this one's can't be told for sure.
      const prints = lines.flatMap((t) => t.rows.map((r) => r.fingerprint));
      if (prints.some((p) => known.has(p))) return refused("line-in-record");
      for (const p of prints) known.add(p);
      planned.lines = lines;
      counted.push(
        ...lines.flatMap(({ title, rows }) =>
          rows.map(({ row, vendor }) => ({
            tab: title,
            bookingDate: row.bookingDate,
            amountCents: row.amountCents,
            vendor,
          })),
        ),
      );
    }
    writes.push(planned);
  }
  const imports = writes.map(({ source, importedAt, parts }) => ({ source, importedAt, parts }));
  const prints = writes.map((w) => w.lines.map((t) => t.rows.map((r) => r.fingerprint)));
  const digest = createHash("sha256")
    .update(JSON.stringify([imports, prints]))
    .digest("hex");
  return { kind: "ready", imports, digest, writes };
}

/**
 * Finishes them, when that is still what `digest` stands for: the ledger lines first, then the rows that say what never
 * landed. An error may come after Google took the write; the next plan tells.
 */
export async function finishImport(
  ports: FinishWrites,
  opts: FinishOptions & { digest: string },
): Promise<"done" | "changed" | "lock lost"> {
  const plan = await planFinish(ports, opts);
  if (plan.kind !== "ready" || plan.digest !== opts.digest) return "changed";
  const { shouldStop, keys, tool, logNoLines, onDone } = ports;
  for (const { source, importedAt, parts, recordSheetId, lines } of plan.writes) {
    if (lines.length > 0) {
      if (shouldStop()) return "lock lost";
      const why = finishedWhy(source, importedAt);
      const append = recordRequest(recordSheetId, lines, { importedAt: new Date(importedAt), source });
      await keys.under(why, why, () => tool.batchUpdate([append]));
      for (const part of parts) if (part.outcome === "lines added") onDone(part);
    }
    for (const part of parts) {
      if (part.outcome !== "never landed") continue;
      if (shouldStop()) return "lock lost";
      await logNoLines(LEDGER_TAB, neverLandedWhy(part.tab, source, importedAt));
      onDone(part);
    }
  }
  return "done";
}

/** A judged row has both: one whose date or amount can't be read is never let go. */
function dateAndAmount(row: LoggedRow): FinishPart["toImport"][number] {
  const { date, cents } = loggedAs(row);
  return { date: date!, cents: cents! };
}

interface ReadSheet {
  year: number | null;
  tabs: SheetTabs;
}

/** Every open finance sheet as it is now, all its tabs but the two that never hold a bank line. */
async function readSheets(financeSheets: FinishPorts["financeSheets"]): Promise<ReadSheet[]> {
  const read: ReadSheet[] = [];
  for (const { year, sheets } of financeSheets) {
    const titles = (await sheets.listTabs()).map((t) => t.title).filter((t) => t !== TEMPLATE_TAB && t !== LEDGER_TAB);
    read.push({ year, tabs: new Map((await sheets.readTabs(titles)).map((t) => [t.title, t.cells])) });
  }
  return read;
}

/**
 * The sheet a year's bank lines are in: its own, or the only one when nothing names a year for it. That one has to have a
 * month of the year, since an import writes to no sheet without one (`planWrites`); every month of it that the ledger has a
 * line for; and no month of a later year. A next year's sheet that kept an old month, copied or tidied by hand, fails one
 * of these. Otherwise the rows are in a sheet that isn't open, and must not read as rows that never landed.
 */
function sheetOf(
  sheets: readonly ReadSheet[],
  year: number | undefined,
  ledger: readonly Pick<LedgerRow, "tab">[],
): ReadSheet | undefined {
  if (year === undefined) return undefined;
  const own = sheets.find((s) => s.year === year);
  if (own !== undefined) return own;
  const [only, ...more] = sheets;
  if (only?.year !== null || more.length > 0) return undefined;
  const months = [...only.tabs.keys()].flatMap((title) => parseMonthTab(title)?.year ?? []);
  const recorded = ledger.map((l) => l.tab).filter((tab) => parseMonthTab(tab)?.year === year);
  const its = months.includes(year) && months.every((y) => y <= year) && recorded.every((tab) => only.tabs.has(tab));
  return its ? only : undefined;
}

/**
 * The rows of each year that the ledger has none of the import's lines for, oldest year first. Null when it has some of a
 * year's lines, or lines for rows that don't count: a year's lines go in together, so somebody changed the ledger.
 */
function unrecordedYears(one: LoggedImport, { ledger, importedAts }: ToolRecord): LoggedRow[][] | null {
  const yearOf = (tab: string) => parseMonthTab(tab)?.year;
  const lines = ledger.rows.filter((_, i) => importedAts[i] === one.importedAt);
  const years = [...new Set([...one.rows, ...lines].map((r) => yearOf(r.tab)))].sort((a = 0, b = 0) => a - b);
  const missing: LoggedRow[][] = [];
  for (const year of years) {
    const rows = one.rows.filter((r) => yearOf(r.tab) === year);
    const has = lines.filter((l) => yearOf(l.tab) === year).length;
    if (has === 0) missing.push(rows);
    else if (has !== rows.length) return null;
  }
  return missing;
}

/** The ledger lines of the years that landed, from the import's own file, or why they can't be made. */
async function linesOf(
  one: LoggedImport,
  landed: readonly LoggedRow[][],
  { ledger, log }: ToolRecord,
  { readExport, keptExports, aliases: rulesNow }: FinishPorts,
  program: Program,
): Promise<FinishTab[] | "folder-unread" | "file-not-found" | "file-changed" | "file-differs" | "line-in-record"> {
  const { own, before } = uploads(log, one);
  const known = own.length > 0 ? own : before;
  const inFolders = own.length > 0 ? [] : await keptExports(folderYears(one));
  if (inFolders === null) return "folder-unread";
  const formats = FORMATS.filter((f) => f.id === program.bankFormat);
  const aliases = await rulesNow();
  const found = new Map<string, FinishTab[]>();
  const wrong = new Set<"differs" | "recorded">();
  let changed = false;
  for (const id of new Set([...known, ...inFolders])) {
    const file = await readExport(id);
    const touched = file !== null && mayHaveChanged(file, known.includes(id));
    // The import's own is the file it read. Any other that changed matters only when it would give the lines.
    if (touched && own.includes(id)) return "file-changed";
    const text = file?.text ?? null;
    if (text === null) {
      // One the log knows may be the very file. Any other that is no bank file's text was never imported.
      if (known.includes(id)) return "file-not-found";
      continue;
    }
    const tabs: FinishTab[] = [];
    let why: "differs" | "recorded" | null = null;
    for (const rows of landed) {
      const lines = linesFromFile(text, { rows, ledger, formats, aliases });
      if (typeof lines === "string") why ??= lines;
      else tabs.push(...lines);
    }
    if (why === null) {
      changed ||= touched;
      found.set(tabs.flatMap((t) => t.rows.map((r) => r.fingerprint)).join(), tabs);
    } else wrong.add(why);
  }
  if (changed) return "file-changed";
  const [lines, ...different] = found.values();
  if (lines !== undefined) return different.length === 0 ? lines : "file-not-found";
  if (wrong.has("recorded")) return "line-in-record";
  return own.length > 0 ? "file-differs" : "file-not-found";
}

/** The Drive IDs of the bank files the log has: the import's own, which is the one it read, and all that came before it. */
function uploads(log: LogGroups, one: LoggedImport): { own: string[]; before: string[] } {
  const all = [...log.changes.values()].flatMap((change) =>
    readImportWhy(change.why) === null
      ? []
      : change.rows.flatMap((r) => {
          const id = r.kind === "file uploaded" ? itemId(r.what) : null;
          return id === null ? [] : [{ id, own: one.changes.includes(change.id), place: r.place }];
        }),
  );
  const ids = (some: typeof all) => some.map((u) => u.id);
  return {
    own: ids(all.filter((u) => u.own)),
    before: ids(all.filter((u) => !u.own && isBefore(u.place, one.rows[0]!.place))),
  };
}

/** The years whose folder its file may be in: that of the file's last booking, from its own rows' to the day it ran. */
function folderYears(one: LoggedImport): number[] {
  const first = Math.min(...one.rows.map((r) => parseMonthTab(r.tab)!.year));
  const last = Math.max(first, new Date(one.importedAt ?? 0).getFullYear());
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}
