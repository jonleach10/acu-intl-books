// The problems the app ran into this launch: one AppProblems per app, beside AppRuns and
// AppAmazon, keeping the last 10 in memory. Recording one writes nothing anywhere. A problem holds its code,
// where it happened and its error cleaned (frames.ts): never the error's text, except in `raw`, which stays in memory
// for the file Send to Support (send-report.ts) keeps on this Mac. stuckView gives a problem's plain words;
// previewReport builds the report the admin sees before sending, reading the run's log once and writing
// nothing. The routes in routes/problems.ts only call this module.

import { randomBytes } from "node:crypto";
import { homedir, release, userInfo } from "node:os";
import { fileURLToPath } from "node:url";
import type { ReportPreview, StuckView, SupportView } from "../api";
import { AmazonUnreachableError, type PageKind } from "../../shared/amazon/session";
import type { LogPort } from "../../shared/log/store";
import { PlainError } from "../../shared/plain-error";
import { codeOf, errorForLog, factsForLog } from "../../shared/problem-report/classify";
import { PROBLEM_WORDS, type ProblemCode } from "../../shared/problem-report/codes";
import { type CleanError, cleanError, cleanForLog, errorText, ownPlaces } from "../../shared/problem-report/frames";
import { checkReport, cleanWords, WORDS_REFUSED, type WordsRefusal } from "../../shared/problem-report/gate";
import { readLogSummary } from "../../shared/problem-report/log-summary";
import {
  buildReport,
  parseRunId,
  type LogSummary,
  type ReportCatalogue,
  type ReportInput,
  reportName,
  type RunId,
} from "../../shared/problem-report/report";
import type { UpdateCheck } from "../../shared/problem-report/update-check";
import { isAboutFinanceSheets, type Program } from "../../shared/program";
import { macParts, newRunId } from "../../shared/run-lock/record";
import type { Outcome } from "../../shared/run-steps";
import { SETTINGS, type SettingValues } from "../../shared/settings";
import { VERSION } from "../../shared/version";
import { cutAddresses } from "./amazon-addresses";
import { FINISH_LAST_IMPORT } from "./finish-import-run";
import { IMPORT_BANK_FILE } from "./import-run";
import { plural } from "./month-words";
import { NO_SETTINGS_TAB, NOTHING_PICKED, SETTINGS_NEED_FIXING } from "./program-source";
import { ownWords } from "./told";
import { within } from "./within";

/** Where the app met the problem. */
export type ProblemSource =
  /** A run that failed, lost its lock, or noted a problem as it went on. */
  | "run"
  /** A run that couldn't start: the tool spreadsheet, the lock or Google refused it. */
  | "start"
  /** The months screen's read. */
  | "months"
  /** Settings that need fixing, or a tool spreadsheet or lock the run panel couldn't read: nobody had clicked Start. */
  | "settings"
  /** The Runs screen's read of the log. */
  | "log"
  /** The preview of a bank export the admin chose. Kept without its text, which could quote the file. */
  | "import-preview"
  /** A page the Amazon window didn't know, or a window that didn't open. */
  | "amazon"
  /** The check of Claude's sign-in on this Mac. */
  | "claude-check"
  /** A run the screen asked about is gone: the app restarted during it. */
  | "restart"
  /** A click that failed or stopped half way (`clickFailed`). */
  | "click"
  /** A page's own read (`pageUnread`). */
  | PageRead;

/** The admin's clicks, as a problem and its report name them. Fixed words: a click's Why in the log may name a vendor. */
const CLICKS = [
  "Filing a receipt",
  "Setting a receipt aside",
  "Undoing a change",
  "Labelling an item",
  "Dismissing an item",
  "Reopening an item",
  "Setting a Category or Tag",
  "Changing a rule",
  "Opening a month",
  "Closing a month",
  "Taking a rule offer",
  "Stopping rule offers",
  "Filing a cash receipt",
  "Filing a Missing Receipt Form",
  "Adding cash withdrawals",
] as const;
export type Click = (typeof CLICKS)[number];

/** The reads of the pages the admin works on, by the same rule. */
const PAGE_READS = {
  receipts: "Reading the receipts",
  items: "Reading needs-attention items",
  line: "Reading a bank line",
  rules: "Reading the rules",
  year: "Reading a finished year",
  offer: "Working out a rule offer",
  cash: "Working out a cash receipt",
  forms: "Working out a Missing Receipt Form",
  withdrawals: "Looking for cash withdrawals",
} as const;
export type PageRead = keyof typeof PAGE_READS;

/** What a report may name beside the kinds of run. */
export const CLICKS_AND_READS: readonly string[] = [...CLICKS, ...Object.values(PAGE_READS)];

/** The app's own reads: they meet a problem again and again, and not by something the admin asked for. */
type OwnRead = "settings" | "months" | "log" | PageRead;
const OWN_READS: ReadonlySet<ProblemSource> = new Set<OwnRead>([
  ...(["settings", "months", "log"] as const),
  ...(Object.keys(PAGE_READS) as PageRead[]),
]);

/** The run a problem happened in, or the click or the read. */
export interface ProblemRun {
  /** The lock's run ID; null for a run that didn't start, and for a click or a read. */
  id: string | null;
  /** The kind of run's name, its `what`; or one of CLICKS_AND_READS. */
  what: string;
  step: { n: number; of: number } | null;
  /** Null for a run that didn't start, and for a click or a read that changed nothing. */
  outcome: Outcome | null;
  counts: Readonly<Record<string, number>>;
}

export interface AppProblem {
  /** The problem's own ID, for GET /api/problems/:id. Not a run ID. */
  id: string;
  code: ProblemCode;
  source: ProblemSource;
  at: Date;
  run?: ProblemRun;
  error?: CleanError;
  /**
   * The error's text and that of what it wraps, bank details masked (errorText): kept in memory for the file Send to Support keeps on this Mac.
   * Never in a report, a response or a log line.
   */
  raw?: string;
  amazonPage?: PageKind;
  /** The settings to fix, each a name in SETTINGS: a name typed in the sheet never gets here. */
  settingNames?: string[];
  /** How many a step's note counted, such as the Amazon invoices that couldn't be read. */
  noted?: number;
  /** The tool spreadsheet of the work that met it, as AppContext.toolOf names it; absent when there was none. */
  tool?: string;
}

export type NewProblem = Omit<AppProblem, "id" | "at" | "tool">;

/**
 * A previewed report, whole enough to be sent by itself: by then its problem may be one the app no longer keeps.
 */
export interface KeptReport {
  id: RunId;
  /** Exactly what the admin saw. */
  text: string;
  code: ProblemCode;
  /** The error's text for the second file, which `text` then names; null when there's none. */
  errorText: string | null;
  /** The tool spreadsheet it is from: the one its problem was met on, else the one at the preview. Null for none. */
  tool: string | null;
}

/** How many problems a launch keeps. */
export const MAX_PROBLEMS = 10;
/** How many previews are kept, and for how long: Send to Support sends a preview's ID back. */
export const MAX_PREVIEWS = 5;
export const PREVIEW_MS = 30 * 60_000;

export interface AppProblemsOptions {
  /** The app's folder: a stack frame inside it becomes `src/...`. This checkout's by default; an installed app gives its release's. */
  root?: string;
  now?: () => Date;
  /** A new problem's or preview's ID. */
  newId?: () => string;
  /** The tool spreadsheet of this program, else of the one the app is on now (AppContext.toolOf). Null, or absent, for none. */
  tool?: (program?: Program) => string | null;
}

export class AppProblems {
  private problems: AppProblem[] = [];
  /** For each kind of the app's own reads, the newest problem when one last went well. */
  private readonly wellAfter = new Map<ProblemSource, string>();
  private previews: { id: string; report: KeptReport; at: number }[] = [];
  private readonly root: string;
  private readonly now: () => Date;
  private readonly newId: () => string;
  readonly tool: (program?: Program) => string | null;

  constructor(opts: AppProblemsOptions = {}) {
    this.root = opts.root ?? fileURLToPath(new URL("../../../", import.meta.url));
    this.now = opts.now ?? (() => new Date());
    this.newId = opts.newId ?? (() => randomBytes(8).toString("hex"));
    this.tool = opts.tool ?? (() => null);
  }

  /**
   * Keeps a problem; the oldest goes past 10. A problem met again before any other is the one already kept, under its
   * ID and with the newest error, so the list isn't filled with one problem. One that the app's own reads meet
   * (Settings and the lock every 20 seconds, the months, the log) is that one also with others kept since: two such reads
   * take turns, and would push a run's problem out in minutes. It is a new one once such a read went well in between. A
   * run's is always a new one.
   *
   * `program` is the one the failed work was on. A read can fail only after support changed the tool spreadsheet, and the
   * problem is still from the one before.
   */
  record(problem: NewProblem, program?: Program): AppProblem {
    const from = OWN_READS.has(problem.source) ? this.since(problem.source) : this.problems.length - 1;
    const at =
      problem.source === "run" ? -1 : this.problems.findLastIndex((p, i) => i >= from && sameProblem(p, problem));
    const again = this.problems[at];
    const tool = this.tool(program);
    const on = tool === null ? {} : { tool };
    const kept: AppProblem = { ...problem, ...on, id: again?.id ?? this.newId(), at: this.now() };
    this.problems = again === undefined ? [...this.problems, kept].slice(-MAX_PROBLEMS) : this.problems.with(at, kept);
    return kept;
  }

  /** One of the app's own reads went well: what it met before is over, and the same met again is a new problem. */
  readWell(source: OwnRead): void {
    const newest = this.problems.at(-1);
    if (newest !== undefined) this.wellAfter.set(source, newest.id);
  }

  /** Where the problems start that were kept since this read last went well. One gone from the ten was before them all. */
  private since(source: ProblemSource): number {
    const id = this.wellAfter.get(source);
    return this.problems.findIndex((p) => p.id === id) + 1;
  }

  /**
   * Keeps a problem from an error. Its code comes from the error's class, status and Node code, or a cause's when the
   * error wraps another (the gap export wraps findHeader's). `fallback` stands in for `step-failed`, where no step of a
   * run failed: a start is `start-failed`, a read of the months `read-failed`, one of the log `log-unread`, and the tool
   * spreadsheet has its own (toolFailed). `withoutText` keeps no `raw`: the text could quote a file the admin gave a run,
   * and `raw` is for a file on this Mac.
   */
  recordError(
    err: unknown,
    at: {
      source: ProblemSource;
      run?: ProblemRun;
      outcome?: Outcome;
      fallback?: ProblemCode;
      withoutText?: boolean;
      /** As `record`'s. */
      program?: Program;
    },
  ): AppProblem {
    const found = codeOf(err, at.outcome ?? "failed");
    const code = found.code === "step-failed" && at.fallback !== undefined ? at.fallback : found.code;
    const problem: NewProblem = {
      code,
      source: at.source,
      ...(at.run === undefined ? {} : { run: at.run }),
      error: cleanError(found.error, this.root),
      ...(at.withoutText ? {} : { raw: errorText(err) }),
    };
    return this.record(problem, at.program);
  }

  /**
   * Keeps a problem with the tool spreadsheet, met by a start or by the app's own read of it. When its error's kind says
   * nothing, it isn't set up only when the app itself said so; anything else is a check that went wrong.
   */
  toolFailed(
    err: unknown,
    at: { source: "start" | "settings"; run?: ProblemRun; withoutText?: boolean; program?: Program },
  ): AppProblem {
    return this.recordError(err, { ...at, fallback: ownWords(err) === null ? "tool-unread" : "tool-not-set-up" });
  }

  /**
   * Keeps a click that failed. `logged`: how many rows of the log it wrote before it stopped half way, null or 0 when
   * nothing was changed. Its error's text isn't kept: Google's can hold the name of a receipt's file, and a write's what
   * is in a cell.
   */
  clickFailed(
    err: unknown,
    click: Click,
    { logged, program }: { logged: number | null; program: Program },
  ): AppProblem {
    const run: ProblemRun = {
      ...{ id: null, what: click, step: null },
      ...(logged ? { outcome: "failed", counts: { "log rows": logged } } : { outcome: null, counts: {} }),
    };
    return this.recordError(err, { source: "click", run, fallback: "unexpected", withoutText: true, program });
  }

  /** Keeps a page's read that failed, without its error's text as a click's. */
  pageUnread(err: unknown, read: PageRead, program: Program): AppProblem {
    const run: ProblemRun = { id: null, what: PAGE_READS[read], step: null, outcome: null, counts: {} };
    return this.recordError(err, { source: read, run, fallback: "unexpected", withoutText: true, program });
  }

  /**
   * Keeps an Amazon window that didn't open, or that couldn't reach Amazon. What stopped it is never Google's, whatever
   * kind of error it is. The text can hold the address the window was sent to, so its addresses are cut.
   */
  windowFailed(err: unknown): AppProblem {
    return this.record({
      code: err instanceof AmazonUnreachableError ? "amazon-unreachable" : "amazon-window-failed",
      source: "amazon",
      error: cleanError(err, this.root),
      raw: cutAddresses(errorText(err)),
    });
  }

  /**
   * What a request's Settings read said, null when all was well. A problem is kept as Settings that need fixing, with
   * the settings' names, a list of finance sheets that does, or a tool spreadsheet that isn't set up. Google's refusal to
   * read them isn't kept here, since a request that needs no Settings goes on without them: settingsFailed keeps it, for
   * one that shows it.
   */
  settingsRead(problem: string | null): AppProblem | null {
    if (problem === null) return null;
    if (problem.startsWith(SETTINGS_NEED_FIXING)) {
      // ProgramSource joins its errors after SETTINGS_NEED_FIXING with spaces: each starts a sentence.
      const sentences = problem
        .slice(SETTINGS_NEED_FIXING.length)
        .trim()
        .split(/(?<=\.) (?=\S)/);
      const settingNames = settingNamesIn(sentences);
      // With both to fix it is the list's: without the list the months can't be read either.
      if (sentences.some(isAboutFinanceSheets)) {
        const named = settingNames.length > 0 ? { settingNames } : {};
        return this.record({ code: "finance-sheets-need-fixing", source: "settings", ...named });
      }
      return this.record({ code: "settings-need-fixing", source: "settings", settingNames });
    }
    if (problem === NO_SETTINGS_TAB || problem === NOTHING_PICKED) {
      return this.record({ code: "tool-not-set-up", source: "settings" });
    }
    return null;
  }

  /**
   * The problem when Settings couldn't be used, for a start they refused or for the run panel, which says why Start is
   * unavailable: the one settingsRead keeps, or one from the error that stopped Settings being read.
   */
  settingsFailed(problem: string, error: unknown, source: "start" | "settings", program: Program): AppProblem {
    return this.settingsRead(problem) ?? this.toolFailed(error ?? new PlainError(problem), { source, program });
  }

  get(id: string): AppProblem | null {
    return this.problems.find((p) => p.id === id) ?? null;
  }

  /** The newest problem, or the run's or the start's that it is only another sign of. */
  latest(): AppProblem | null {
    const newest = this.problems.at(-1);
    return newest === undefined ? null : this.sameAs(newest);
  }

  /**
   * The problem to report for this one. When it is only the app's own read meeting what a run or a start had just met, it
   * is theirs, whatever else was met since: that one says what the admin was doing. "Just" ends when such a read goes
   * well, and for the log when any of the app's own reads does: nothing reads the log until the admin opens Runs, which
   * can be hours later. Otherwise it is itself. An error of no known kind is theirs only from the same place: any two
   * can share that code.
   */
  sameAs(problem: AppProblem): AppProblem {
    if (!OWN_READS.has(problem.source)) return problem;
    const reads = problem.source === "log" ? [...OWN_READS] : [problem.source];
    const from = Math.max(...reads.map((source) => this.since(source)));
    const isTheirs = (p: AppProblem): boolean =>
      !OWN_READS.has(p.source) &&
      p.code === problem.code &&
      (p.code !== "unexpected" || causeOf(p) === causeOf(problem));
    return this.problems.slice(from).findLast(isTheirs) ?? problem;
  }

  /**
   * A kept problem in the server's log: its code and ID, then its error's kind and place. Never the error's text. With
   * `err`, the kind and place come from the error itself, and from the innermost one it wraps.
   */
  forLog(id: string, err?: unknown): string {
    const problem = this.get(id);
    const line = `${problem?.code ?? "a problem"} (problem ${id})`;
    if (err !== undefined) return `${line} ${factsForLog(err, this.root)}`;
    return problem?.error === undefined ? line : `${line} ${cleanForLog(problem.error)}`;
  }

  /** An error in the server's log, when no problem is kept for it. */
  errorLine(err: unknown): string {
    return errorForLog(err, this.root);
  }

  /** Keeps a previewed report for Send to Support, and gives the preview's ID. */
  keepPreview(report: KeptReport): string {
    const at = this.now().getTime();
    const id = this.newId();
    this.previews = [...this.previews.filter((p) => at - p.at < PREVIEW_MS), { id, report, at }].slice(-MAX_PREVIEWS);
    return id;
  }

  /** A report previewed in the last 30 minutes, or null. */
  preview(id: string): KeptReport | null {
    const at = this.now().getTime();
    return this.previews.find((p) => p.id === id && at - p.at < PREVIEW_MS)?.report ?? null;
  }
}

function sameProblem(a: AppProblem, b: NewProblem): boolean {
  return (
    a.source === b.source &&
    a.code === b.code &&
    a.run?.what === b.run?.what &&
    // A click that stopped half way stays, when the one that finishes it can't begin.
    a.run?.outcome === b.run?.outcome &&
    a.amazonPage === b.amazonPage &&
    (a.settingNames ?? []).join("\n") === (b.settingNames ?? []).join("\n") &&
    (!SAYS_NO_CAUSE.has(a.code) || causeOf(a) === causeOf(b))
  );
}

/** The codes for an error of no known kind, in a read, a click or an Amazon window: two causes can share one. */
const SAYS_NO_CAUSE: ReadonlySet<ProblemCode> = new Set([
  "read-failed",
  "unexpected",
  "tool-unread",
  "log-unread",
  "amazon-window-failed",
]);

/** What tells two such errors apart: the class, and the first place in the app's own code. */
function causeOf({ error }: NewProblem): string {
  return error === undefined ? "" : `${error.class} ${ownPlaces(error)[0] ?? ""}`;
}

/** Every setting's name, longest first, so a name that starts another's is tried after it. */
const NAMES_LONGEST_FIRST = SETTINGS.map((s) => s.name).sort((a, b) => b.length - a.length);

/**
 * The settings Settings' errors name, as SETTINGS has them, in the errors' order. Each error starts with its setting,
 * after "Row <n>, " when it has a row (readSettings, settingsErrors). An error that names none adds nothing, so a
 * name typed in the sheet never gets into a report.
 */
export function settingNamesIn(errors: readonly string[]): string[] {
  const names: string[] = [];
  for (const error of errors) {
    const rest = error.replace(/^Row \d+, /, "");
    const name = NAMES_LONGEST_FIRST.find((n) => rest.startsWith(`${n}:`) || rest.startsWith(`${n} `));
    if (name !== undefined && !names.includes(name)) names.push(name);
  }
  return names;
}

/** The codes for which starting the run again may help. */
const START_AGAIN: ReadonlySet<ProblemCode> = new Set([
  "google-busy",
  "google-unreachable",
  "lock-lost",
  "tool-unread",
  "step-failed",
  "start-failed",
  "app-restarted",
]);

/** Where a run can be started again: the run panel says why Start is unavailable, and reads the lock again itself. */
const BY_START: ReadonlySet<ProblemSource> = new Set(["run", "start", "settings", "restart"]);

/** A window that didn't open on Amazon: Sign In to Amazon tries again. */
const WINDOW_CODES: ReadonlySet<ProblemCode> = new Set(["amazon-window-failed", "amazon-unreachable"]);

/** The codes whose words on what still works don't fit a log that can't be read: the finance sheet may be fine. */
const NOT_THE_LOGS: ReadonlySet<ProblemCode> = new Set(["sheet-layout", "settings-need-fixing"]);

/**
 * What is stuck, what was done is kept, and what still works, in plain words. `sameAs`: the ID of the problem to report
 * for this one (AppProblems.sameAs).
 */
export function stuckView(problem: AppProblem, sameAs = problem.id): StuckView {
  const words = PROBLEM_WORDS[problem.code];
  const names = problem.settingNames ?? [];
  const run = problem.run;
  return {
    problemId: problem.id,
    sameAs,
    title: title(problem),
    stuck:
      problem.code === "settings-need-fixing" && names.length > 0
        ? `Settings need fixing: ${names.join(", ")}.`
        : words.stuck,
    kept: kept(problem),
    // An import's own message says what to do next, and it is never to start the run again as it was. So does a finish's.
    works:
      isImport(problem.run) || isFinish(problem.run)
        ? []
        : [
            problem.source === "log" && NOT_THE_LOGS.has(problem.code)
              ? PROBLEM_WORDS["log-unread"].works
              : words.works,
          ],
    canStartAgain:
      WINDOW_CODES.has(problem.code) ||
      (BY_START.has(problem.source) && run?.outcome !== "finished" && START_AGAIN.has(problem.code)),
  };
}

function title(problem: AppProblem): string {
  const what = problem.run?.what ?? "The run";
  switch (problem.source) {
    case "run":
      if (problem.run?.outcome !== "finished") return `${what} stopped`;
      // With an error it is one that a step got over, and a line of the run says what it left undone.
      return problem.error === undefined
        ? `${what} finished, but some rows wait`
        : `${what} finished, but left something undone`;
    case "start":
      return `${what} didn't start`;
    case "months":
      return "The months couldn't be read";
    case "settings":
      return "Runs can't start";
    case "log":
      return "The log couldn't be read";
    case "import-preview":
      return "The bank export couldn't be checked";
    case "amazon":
      return WINDOW_CODES.has(problem.code) ? "Amazon sign-in didn't start" : "Amazon sign-in stopped";
    case "claude-check":
      return "Claude's sign-in couldn't be checked";
    case "restart":
      return "The run stopped";
    case "click":
    case "receipts":
    case "items":
    case "line":
    case "rules":
    case "year":
    case "offer":
    case "cash":
    case "forms":
    case "withdrawals":
      return problem.run?.outcome == null ? `${what} didn't work` : `${what} stopped half way`;
  }
}

function kept(problem: AppProblem): string {
  const again = "Starting it again won't write anything twice.";
  if (problem.source === "restart") return `What the run did before the restart is kept. ${again}`;
  if (problem.source === "start") return "The run didn't start, so nothing was changed.";
  // It can show in a run's own line, where "Nothing was changed." would be about that run.
  if (problem.source === "log") return "The app was only reading, so nothing was changed.";
  // The save it follows is in, and so may the first of two rules be.
  if (problem.source === "offer") return "The bank line is saved. Looking for a rule changed nothing.";
  const run = problem.run;
  if (problem.source === "click" && run?.outcome === "failed")
    return "Part of it may be saved. The log shows what was.";
  if (problem.source !== "run" || run === undefined) return "Nothing was changed.";
  const inWords = isImport(run) ? importDone : isFinish(run) ? finishDone : isBringIn(run) ? bringInDone : countsDone;
  const done = inWords(run.counts);
  const what = done.length === 0 ? "What the run did is kept." : `What the run did is kept: ${done.join(", ")}.`;
  return run.outcome === "finished" || isImport(run) ? what : `${what} ${again}`;
}

function isImport(run: ProblemRun | undefined): boolean {
  return run?.what === IMPORT_BANK_FILE.what;
}

function isFinish(run: ProblemRun | undefined): boolean {
  return run?.what === FINISH_LAST_IMPORT.what;
}

/** By its name, which a test holds to the run's own. */
function isBringIn(run: ProblemRun): boolean {
  return run.what === "Bring in receipts";
}

/** Its other counts are in its lines. */
function bringInDone({ emailed = 0, read = 0, labelled = 0 }: ProblemRun["counts"]): string[] {
  return [
    ...(emailed > 0 ? [`${plural(emailed, "receipt")} brought in from email`] : []),
    ...(read > 0 ? [`${plural(read, "receipt")} read`] : []),
    ...(labelled > 0 ? [`${plural(labelled, "email")} labelled`] : []),
  ];
}

/** Rows that never reached the sheet are nothing it did. */
function finishDone({ recorded = 0 }: ProblemRun["counts"]): string[] {
  return recorded > 0 ? [`${plural(recorded, "row")} added to the import record`] : [];
}

function countsDone(counts: ProblemRun["counts"]): string[] {
  return Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([name, n]) => `${name} ${n}`);
}

/** In words of its own: "kept 1" of an undo is a change, and of an import its file. */
function importDone({ kept = 0, imported = 0, marked = 0, cashLines = 0 }: ProblemRun["counts"]): string[] {
  return [
    ...(kept > 0 ? ["the file in Drive"] : []),
    ...(imported > 0 ? [`${plural(imported, "row")} added`] : []),
    ...(marked > 0 ? [`${plural(marked, "row")} marked`] : []),
    ...(cashLines > 0 ? [`${plural(cashLines, "line")} added to the Cash tab`] : []),
  ];
}

/**
 * What a report must never hold (denyList), and whether every name is among it: the one on the admin's Google account, and
 * those Settings hold (ProgramSource.namesKnown).
 */
export interface Denied {
  values: readonly string[];
  namesKnown: boolean;
}

/** What the preview reads and who it must never name. */
export interface PreviewDeps {
  problems: AppProblems;
  /** The kinds of run, clicks and reads a report may name. */
  catalogue: ReportCatalogue;
  /** The values a report must never hold: asked once, and it may take seconds. */
  deny: () => Promise<Denied>;
  /** Whether the program's spreadsheets are production's. */
  production: boolean;
  now: Date;
  /** What the launcher's update check found at this launch; null, or absent, when nothing says. */
  updateCheck?: UpdateCheck | null;
  /** The year's log, or null when there's none; null when the tool spreadsheet isn't known. Reads only. */
  findLog: ((year: number) => Promise<LogPort | null>) | null;
  /** Whether Send to Support saves in Google Drive too: the report then says that its error's text is beside it. */
  toDrive: boolean;
  /** The server's line for support: names the gate's rule, never a value. */
  log: (line: string) => void;
}

export type PreviewAnswer = { status: 200; preview: ReportPreview } | { status: 404 | 422 | 500; error: string };

export const PROBLEM_GONE = "That problem isn't known any more: the app keeps the last ten of this launch.";
export const REPORT_UNSAFE = "The report couldn't be made safe to send.";
export const NOTHING_TO_REPORT = "Say in your words what went wrong.";
/** How long a preview waits for the run's log: without it the report says that the log wasn't readable. */
export const LOG_WAITS_MS = 5_000;

/**
 * The report for a problem, or the admin's own when `problemId` is null, with their words: built, then gated.
 * What is shown is kept under the preview's ID, so Send to Support saves exactly these bytes. Writes nothing.
 */
export async function previewReport(
  deps: PreviewDeps,
  body: { problemId: string | null; words: string },
): Promise<PreviewAnswer> {
  const problem = body.problemId === null ? null : deps.problems.get(body.problemId);
  if (body.problemId !== null && problem === null) return { status: 404, error: PROBLEM_GONE };
  // The error's text is of the spreadsheets the problem was met on, whichever the app is on by now.
  const tool = problem === null ? deps.problems.tool() : (problem.tool ?? null);
  const run = problem?.run;
  const runId = run === undefined || run.id === null ? null : parseRunId(run.id);
  // Google is asked for the log and for the account's name at the same time, since it may answer neither.
  const reading = runId === null ? null : logSummary(deps.findLog, runId);
  const { values: deny, namesKnown } = await deps.deny();
  const words = cleanWords(body.words, deny);
  if (!words.ok) return { status: 422, error: WORDS_REFUSED[words.refused] };
  if (problem === null && words.words === "") return { status: 422, error: NOTHING_TO_REPORT };

  const offsetMinutes = -deps.now.getTimezoneOffset();
  const id = parseRunId(newRunId(deps.now, offsetMinutes, randomBytes(3).toString("hex")))!;
  const input: ReportInput = {
    id,
    made: { now: deps.now, offsetMinutes },
    version: VERSION,
    node: process.version,
    os: release(),
    sheet: deps.production ? "finance sheet" : "test copy",
    code: problem?.code ?? "admin-report",
    words: words.words,
  };
  if (deps.updateCheck) input.updateCheck = deps.updateCheck;
  if (problem !== null) {
    if (problem.settingNames !== undefined) input.where = { settings: problem.settingNames };
    else if (run !== undefined) input.where = { run: run.what, ...(run.step === null ? {} : { step: run.step }) };
    if (run !== undefined && run.outcome !== null) {
      input.outcome = run.outcome;
      input.counts = run.counts;
    }
    if (problem.error !== undefined) input.error = problem.error;
    if (problem.amazonPage !== undefined) input.amazonPage = problem.amazonPage;
    if (reading !== null) input.log = await reading;
  }

  // An error that says nothing gets no file, so the report names none.
  const said = problem?.raw !== undefined && problem.raw.trim() !== "" ? problem.raw : null;
  if (said !== null) input.errorFile = deps.toDrive ? "beside" : "on the Mac";

  // Through UTF-8 and back: the cut of long words can halve a character, and a file can't hold half of one.
  const text = Buffer.from(buildReport(input, deny, deps.catalogue), "utf8").toString("utf8");
  const gate = checkReport(text, deny, deps.catalogue);
  if (!gate.ok) {
    if (gate.part === "words" && gate.rule in WORDS_RULES)
      return { status: 422, error: WORDS_REFUSED[WORDS_RULES[gate.rule]!] };
    deps.log(`Problem report preview: the gate refused line ${gate.line} by its ${gate.rule} rule`);
    return { status: 500, error: REPORT_UNSAFE };
  }
  const previewId = deps.problems.keepPreview({ id, text, code: input.code, errorText: said, tool });
  const nameUnchecked = !namesKnown && words.words !== "";
  const preview = { previewId, reportName: reportName(id), text, wordsChanged: words.changed, nameUnchecked };
  return { status: 200, preview };
}

/** What the log says of a run, or that it wasn't readable when Google takes too long. It never throws. */
async function logSummary(find: PreviewDeps["findLog"], run: RunId): Promise<LogSummary> {
  const read = find === null ? null : await within(LOG_WAITS_MS, readLogSummary(find, run));
  return read ?? { readable: false, run };
}

/** The gate's rules on the words that the preview names to the admin. */
const WORDS_RULES: Readonly<Partial<Record<string, WordsRefusal>>> = {
  "iban-shape": "bank-details",
  "bank-id": "bank-details",
  email: "email",
  link: "link",
  "long-id": "long-id",
};

/**
 * Every value a report must never hold: each text in the program (its Settings and config.json's
 * fields: sheet and folder IDs and names, the program's and legal names, the signer, support's name and email, the
 * Amazon vendor name), support as the page names them, the signed-in account, the person at this Mac, the Mac's name and its letters, together and each
 * alone, the user's name, the home folder and the launch token. gate.ts ignores values shorter than four characters.
 */
export function denyList(opts: {
  programs: readonly (Program | Partial<SettingValues>)[];
  support: Pick<SupportView, "name" | "email">;
  token: string;
  host: string;
  person: string;
  signedIn: string | null;
}): string[] {
  const values: string[] = [];
  for (const named of [...opts.programs, opts.support]) texts(named, values, 0);
  const { name, letters } = macParts(opts.host);
  // A person types the name without its ending: "Demo-Mac" for "Demo-Mac.local".
  values.push(opts.token, opts.host, name, name.split(".")[0]!, letters ?? "", opts.person, homedir());
  if (opts.signedIn !== null) values.push(opts.signedIn, ...(nameAndEmail(opts.signedIn) ?? []));
  try {
    values.push(userInfo().username);
  } catch {
    // No user name to deny.
  }
  return [...new Set(values.filter((v) => v.trim() !== ""))];
}

/** The two parts of the signed-in account's "Name (email)", or null when Google gave its email alone (signedInAs). */
export function nameAndEmail(signedIn: string): string[] | null {
  return /^(.+) \((.+)\)$/.exec(signedIn)?.slice(1) ?? null;
}

function texts(value: unknown, out: string[], depth: number): void {
  if (depth > 4) return;
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) texts(v, out, depth + 1);
  else if (typeof value === "object" && value !== null) for (const v of Object.values(value)) texts(v, out, depth + 1);
}
