// A problem report for support: built only from typed fields, never from an error's text, a
// cell or the lock record, and rendered as plain text in the allow-list's lines. gate.ts checks the text
// before anyone sees it. The only free text is the admin's own words, readied by cleanWords first. A frame's
// function name can come from data at run time, so one that holds a deny-list value is dropped: the frame keeps
// its file, line and column, and the report is still made.

import type { LogKind, LogWhere } from "../log/format";
import { localIso } from "../run-lock/record";
import type { Outcome } from "../run-steps";
import { SETTINGS } from "../settings";
import type { PageKind } from "../../tools/amazon-receipts/amazon/pages";
import { PROBLEM_WORDS, type ProblemCode } from "./codes";
import { denyPattern, holdsDenied } from "./deny";
import type { CleanError, CleanFrame } from "./frames";
import { UPDATE_STEPS, type UpdateCheck } from "./update-check";

/** A run ID as the run lock makes one (`newRunId`): `<YYYYMMDD>-<HHMMSS>-<6 hex>`. */
export const RUN_ID_SOURCE = String.raw`\d{8}-\d{6}-[0-9a-f]{6}`;
const RUN_ID = new RegExp(`^${RUN_ID_SOURCE}$`);

declare const runIdBrand: unique symbol;
/** A run ID that has been checked. Only parseRunId makes one. */
export type RunId = string & { readonly [runIdBrand]: true };

/** The text as a RunId when it has a run ID's shape, else null. */
export function parseRunId(text: string): RunId | null {
  return RUN_ID.test(text) ? (text as RunId) : null;
}

/** What the admin and support call a report. */
export function reportName(id: RunId): string {
  return `Problem report ${id}`;
}

/** The report's ID in the name the admin and support call it by, or null when that names none. */
export function reportIdIn(name: string): RunId | null {
  const id = parseRunId(name.replace(/^Problem report /, ""));
  return id !== null && reportName(id) === name ? id : null;
}

/**
 * The file that holds a report, and the one that holds its error's text, which the report names: the same on the admin's
 * Mac and in Google Drive. The other two are on the Mac alone: `tool` says which tool spreadsheet the report is from, and
 * `sent` that it is in Drive too.
 */
export function reportFileNames(id: RunId): { report: string; error: string; tool: string; sent: string } {
  return { report: `${id}.txt`, error: `${id}-error.txt`, tool: `${id}-tool.txt`, sent: `${id}-sent.txt` };
}

/** The log's Why for a report saved in Google Drive. It names no problem: the report does. Undo knows such a change by it. */
export const REPORT_SENT_WHY = "The admin sent a problem report to support";

/**
 * A report's text without the line that names its error's file, for one whose file is gone: a report never names a file
 * that isn't beside it. The admin's own words are indented, so no line of theirs is taken.
 */
export function withoutErrorFile(text: string): string {
  return text.replace(/^Error text: .*\n/m, "");
}

/** One of the run's log rows, as a report may show it: its Time, Change, Kind and Where, never a value. */
export interface LogSummaryRow {
  /** The row's Time, ISO 8601 with its offset, as the log writes it. */
  time: string;
  /** The number of the row's Change within the run: `<run ID>-<change>`. */
  change: number;
  kind: LogKind;
  where: LogWhere;
}

/** What the log says of the problem's run. log-summary.ts builds it from the log. */
export type LogSummary =
  | { readable: false; run: RunId }
  | {
      readable: true;
      run: RunId;
      /** The year of the `Log <year>` spreadsheet read. */
      year: number;
      /** The run's rows in the log, and how many of them are masked. */
      rows: number;
      masked: number;
      /** Whether the run's `run started` and `run finished` rows are there. */
      started: boolean;
      finished: boolean;
      /** The run's last rows, oldest first. A report shows the last 50. */
      shown: readonly LogSummaryRow[];
      /** The run's rows before `shown`. */
      earlier: number;
    };

/** The most log rows a report shows. */
export const MAX_LOG_ROWS = 50;

/** Where the problem happened: a kind of run and its step, or the Settings it found wrong. */
export type ReportWhere = { run?: string; step?: { n: number; of: number } } | { settings: readonly string[] };

/** Everything a report is built from. No field takes text from an error, a cell or the lock record. */
export interface ReportInput {
  /** The report's own ID, made with its preview. Each send of it is logged under an ID of its own. */
  id: RunId;
  made: { now: Date; offsetMinutes: number };
  /** The app's version, `process.version` and `os.release()`. A value of the wrong shape shows as unknown. */
  version: string;
  node: string;
  os: string;
  /** Absent when nothing says, as under npm run app. */
  updateCheck?: UpdateCheck;
  sheet: "test copy" | "finance sheet";
  code: ProblemCode;
  where?: ReportWhere;
  outcome?: Outcome;
  /** The run's counts; shown with its outcome. */
  counts?: Readonly<Record<string, number>>;
  error?: CleanError;
  amazonPage?: PageKind;
  log?: LogSummary;
  /**
   * Where the error's text is, when it is kept; the report names the file. `beside`: with the report wherever that is, for
   * one that is to go in Google Drive too.
   */
  errorFile?: "on the Mac" | "beside";
  /** The admin's words, from cleanWords. */
  words?: string;
}

/** What the report may name: the app's kinds of run, by their `what`, and its clicks and reads, each in fixed words. */
export interface ReportCatalogue {
  runs: readonly string[];
}

const VERSION = /^\d+\.\d+\.\d+([-.][0-9A-Za-z.]+)?$/;
const NODE = /^v\d+\.\d+\.\d+$/;
const MACOS = /^\d+(\.\d+){0,3}$/;
const COUNT_NAME = /^[a-z][a-z -]{0,30}$/;
/** The names a report's `Where: Settings:` line may give. */
export const SETTING_NAMES: ReadonlySet<string> = new Set(SETTINGS.map((s) => s.name));

/**
 * The report's text, in the allow-list's lines. `deny` is the list checkReport is given: a frame's
 * function name that holds one of its values shows as `(anonymous)`.
 */
export function buildReport(input: ReportInput, deny: readonly string[], catalogue: ReportCatalogue): string {
  const lines = [
    "Problem report v1",
    `Report: ${input.id}`,
    `Made: ${made(input.made.now, input.made.offsetMinutes)}`,
    `Version: ${shaped(input.version, VERSION)} · Node: ${shaped(input.node, NODE)} · macOS: ${shaped(input.os, MACOS)}`,
    ...(input.updateCheck === undefined
      ? []
      : [`Update check: ${updateCheck(input.updateCheck, input.made.offsetMinutes)}`]),
    `Sheet: ${input.sheet}`,
    `What went wrong: ${PROBLEM_WORDS[input.code].stuck}`,
  ];
  const at = input.where === undefined ? null : where(input.where, catalogue);
  if (at !== null) lines.push(`Where: ${at}`);
  if (input.outcome !== undefined) {
    lines.push(`Outcome: ${input.outcome}`, `Done before it stopped: ${done(input.counts ?? {})}`);
  }
  if (input.error !== undefined) {
    const { class: name, status, code, frames } = input.error;
    lines.push(
      `Error: ${[name, status === null ? null : `status ${status}`, code === null ? null : `code ${code}`].filter((p) => p !== null).join(" · ")}`,
    );
    const denied = denyPattern(deny);
    if (frames.length > 0) lines.push("In the code:", ...frames.map((f) => `  ${frame(f, denied)}`));
  }
  if (input.amazonPage !== undefined) lines.push(`Amazon page: ${input.amazonPage}`);
  if (input.log !== undefined) lines.push(...log(input.log));
  if (input.errorFile !== undefined) {
    const { error } = reportFileNames(input.id);
    const at =
      input.errorFile === "beside" ? `beside this report, ${error}` : `on the admin's Mac, problem-reports/${error}`;
    lines.push(`Error text: ${at}`);
  }
  const words = input.words?.trim() ?? "";
  if (words !== "") {
    lines.push("In your words:", ...words.split("\n").map((l) => (l.trim() === "" ? "" : `  ${l.trimEnd()}`)));
  }
  return `${lines.join("\n")}\n`;
}

/** "19.11.2026 14:32 (+01:00)". */
function made(now: Date, offsetMinutes: number): string {
  const iso = localIso(now, offsetMinutes);
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)} ${iso.slice(11, 16)} (${iso.slice(19)})`;
}

/** When the launcher last checked for an update, and what came of it. The admin sees the report, so it names no host. */
function updateCheck(check: UpdateCheck, offsetMinutes: number): string {
  const time = (iso: string) => made(new Date(iso), offsetMinutes);
  return `${check.at === undefined ? "time unknown" : time(check.at)}, ${found()}`;

  function found(): string {
    if ("none" in check) return "no update";
    if ("to" in check) return `updated from ${check.from} to ${check.to}`;
    const { failed } = check;
    if (failed === undefined) return "failed";
    if (failed.what === "install") return `the update to ${failed.to} didn't install: ${UPDATE_STEPS[failed.step]}`;
    const why = failed.curl === 0 ? "the answer names no release" : `no answer (curl ${failed.curl})`;
    return `failed: ${why}, failing since ${time(failed.since)}`;
  }
}

function shaped(value: string, pattern: RegExp): string {
  return pattern.test(value) ? value : "unknown";
}

function where(at: ReportWhere, catalogue: ReportCatalogue): string | null {
  if ("settings" in at) {
    const names = at.settings.filter((name) => SETTING_NAMES.has(name));
    return names.length === 0 ? "Settings" : `Settings: ${names.join(", ")}`;
  }
  const run = at.run !== undefined && catalogue.runs.includes(at.run) ? at.run : null;
  const step = at.step;
  const stepText =
    step !== undefined && Number.isInteger(step.n) && Number.isInteger(step.of) && step.n >= 1 && step.n <= step.of
      ? `step ${step.n} of ${step.of}`
      : null;
  const parts = [run, stepText].filter((p) => p !== null);
  return parts.length === 0 ? null : parts.join(", ");
}

function done(counts: Readonly<Record<string, number>>): string {
  const kept = Object.entries(counts).filter(([name, n]) => COUNT_NAME.test(name) && Number.isSafeInteger(n) && n >= 0);
  return kept.length === 0 ? "nothing" : kept.map(([name, n]) => `${name} ${n}`).join(", ");
}

function frame(f: CleanFrame, denied: RegExp | null): string {
  const at = f.line === null || f.column === null ? "" : `:${f.line}:${f.column}`;
  return `${holdsDenied(f.fn, denied) ? "(anonymous)" : f.fn} (${f.file}${at})`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function log(summary: LogSummary): string[] {
  if (!summary.readable) return [`Log: run ${summary.run}, not readable now`];
  const shown = summary.shown.slice(-MAX_LOG_ROWS);
  const earlier = summary.earlier + summary.shown.length - shown.length;
  const head =
    `Log: run ${summary.run}, Log ${summary.year}, ${plural(summary.rows, "row", "rows")} (${summary.masked} masked), ` +
    `run started: ${summary.started ? "yes" : "no"}, run finished: ${summary.finished ? "yes" : "no"}`;
  if (shown.length === 0) return [head];
  return [
    head,
    "Log rows:",
    ...(earlier > 0 ? [`  ${plural(earlier, "earlier row", "earlier rows")} not shown`] : []),
    ...shown.map((r) => `  ${time(r.time)} · ${summary.run}-${r.change} · ${r.kind} · ${r.where}`),
  ];
}

/** The time of day of an ISO time, or dashes when it isn't one. */
function time(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2}:\d{2})[+-]\d{2}:\d{2}$/.exec(iso)?.[1] ?? "--:--:--";
}
