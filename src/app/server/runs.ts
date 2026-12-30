// The app's writing runs: at most one at a time, held in memory. A run takes the run lock in the tool
// spreadsheet, does its steps (run-steps.ts) and keeps every event, so a screen that connects late, or reloads,
// is told the whole run from the start. The lock is released when the run ends, however it ends. The routes in
// app.ts only call this module. A kind of run that uses Amazon marks its Amazon steps: they are left out when
// the run goes without Amazon, and a sign-out, or a page the app doesn't know, during one ends that step only
// (amazonStep). A kind may have a preview: its steps, reading only, under the same lock, off the write path, so it writes
// nothing and logs nothing.
//
// A kind may take parameters, and may have a check: it runs once the lock is held and before the start is answered,
// only reads, and either gives the steps what they need or refuses. A refused start leaves nothing behind: the lock is
// released, nothing is logged and no step starts. If the app dies in the check, only the lock's record is left, and the
// next run takes it over.
//
// An error is told by what kind of error it is, never by its text (told.ts): it can hold a spreadsheet's ID, or quote
// what the admin gave the run. What a kind means to say it throws as a KindError. The error itself is kept as a problem.
// Parameters can be a bank file's bytes: they are handed to the kind and kept nowhere else, the problem included.

import type { MiddlewareHandler } from "hono";
import type { LockView, Refused, RunEvent, RunKind, RunView } from "../api";
import { AMAZON_TEXT } from "../../shared/amazon/session";
import type { Clock } from "../../shared/clock";
import type { SpreadsheetTarget } from "../../shared/config";
import type { FinanceSheetsTarget } from "../../shared/finance-sheets/open";
import { PlainError } from "../../shared/plain-error";
import type { AmazonSession, SheetsPorts } from "../../shared/ports";
import { PROBLEM_WORDS } from "../../shared/problem-report/codes";
import type { Program } from "../../shared/program";
import type { DateFormat } from "../../shared/program-format";
import {
  type LockPorts,
  type LockStatus,
  readLockRecord,
  RELEASE_FAILED_MESSAGE,
  takeLock,
} from "../../shared/run-lock/lock";
import { bannerText, judge, refusal, type Claimant, type Verdict, whichMac } from "../../shared/run-lock/record";
import { type NoteCode, type RunResult, startSteps, type Step, type StepAt } from "../../shared/run-steps";
import type { ChangeKeys } from "../../shared/write-path/changes";
import type { LogFound, LoggedPorts } from "../../shared/write-path/run";
import { AmazonSessionError, type SessionErrorKind } from "../../tools/amazon-receipts/amazon/errors";
import { markNoReceiptTab, monthTabs } from "../../tools/receipts-inbox/no-receipt";
import type { AccessVariables } from "./access";
import { withoutAddresses } from "./amazon-addresses";
import { FINISH_LAST_IMPORT } from "./finish-import-run";
import { IMPORT_BANK_FILE } from "./import-run";
import { type KeepAwake, mayFallAsleep } from "./keep-awake";
import { type AppProblem, AppProblems, type ProblemRun } from "./problems";
import type { ReceiptsOnThisMac } from "./receipts";
import { BRING_IN_RECEIPTS } from "./receipts-run";
import { told, UNTOLD_ERROR } from "./told";
import { UNDO_LAST_RUN } from "./undo";
import {
  CHECK_WRITE,
  type CheckAnswer,
  type ReadPorts,
  readOnlyPorts,
  type ReadWork,
  type Refusal,
  sentences,
  type Targets,
  type WriteWork,
} from "./work-ports";

/** What a run needs, opened when it starts. */
export interface RunDeps {
  /** The tool spreadsheet, the clock and this Mac's processes. Throws when the tool spreadsheet isn't set up. */
  lock: () => Promise<LockPorts>;
  /** Who is starting the run, and from which Mac. */
  claimant: () => Promise<Claimant>;
  /**
   * The ports on the write path: every write logged first, under this run ID, Via `app`. A run holds the lock, whose
   * run ID it gives, and an admin's single action doesn't. `summarise` names the tabs logged as one row per batch.
   */
  logged: (run: {
    runId: string;
    person: string;
    why: string;
    holdsLock: boolean;
    summarise?: readonly string[];
    /** What `findLog` gave, when it was asked first. */
    log?: LogFound;
    /** False: never makes a year's log (LogRunContext.makesLog). */
    makesLog?: false;
  }) => LoggedPorts;
  /** Looks up this year's log ahead of the first write. It only reads, and says in the admin's words when there are two. */
  findLog: () => Promise<LogFound>;
  /** The ports off the write path, for a check or a preview: they only read, so nothing is logged. */
  unlogged: ReadPorts;
  program: Program;
  /** What `sheets` opens: the open finance sheets as one, each year's that isn't finished. */
  finance: SpreadsheetTarget;
  /**
   * The same, with each month of a finished year that is open for changes: only a single action that asks for it, and what
   * reads a line or a change for one, open this. No run does.
   */
  withOpened: FinanceSheetsTarget;
  /** Where the program's records are, each by itself. */
  targets: () => Targets;
  /** Amazon, for a run's Amazon steps; opened on first use and closed when the run ends. */
  amazon: () => Promise<AmazonSession>;
  /** Where a run's steps read and write their files on this Mac. */
  workFolder: string;
  receiptsOnThisMac: ReceiptsOnThisMac | null;
  dateFormat: DateFormat;
}

/** A step of a run. An Amazon step (`amazon`) is left out when the run goes without Amazon. */
export interface KindStep extends Step {
  amazon?: true;
}

/** What a run's steps, a preview's included, have on this Mac. */
interface OnThisMac {
  /**
   * The folder a run reads and writes its files in: the installed app's cache, or the checkout's downloads/. It may not
   * be there yet, and it can be rebuilt, so nothing only this Mac has belongs in it.
   */
  workFolder: string;
  /** What reads and keeps the receipts here; null when the app was given none. */
  receiptsOnThisMac: ReceiptsOnThisMac | null;
}

/** What the start was given (`params`), and what the kind's check worked out from it (`checked`). */
interface Given<P, C> {
  params: P;
  checked: C;
}

/** What a run's steps are made from. `keys` tells the log which writes are one Change: `ports`, for code that needs no more. */
export interface StepsWork<P, C> extends WriteWork, Given<P, C>, OnThisMac {
  /** The run's own ID, for a record that names the run which made or closed it. */
  runId: string;
  amazon: () => Promise<AmazonSession>;
  keys: ChangeKeys;
  /**
   * Whether the run lock is gone, or nobody can say that it isn't: this Mac slept, or Google stopped answering. For a
   * step to ask just before a write that would be wrong after another run's. Between steps the run asks by itself.
   */
  lockLost: () => boolean;
}

/**
 * A kind of run: what it is called, whether it uses Amazon, and its steps. `P` is what a start gives it and `C` what its
 * check works out. The route that starts it reads `P` from the request, so nothing here looks at it.
 */
export interface RunKindDef<P = unknown, C = unknown> {
  what: string;
  /** Checked for an Amazon sign-in before it starts. */
  usesAmazon: boolean;
  /** It can't start without parameters. A start that gives none, or gives some to a kind without this, is refused. */
  takesParams?: true;
  /**
   * Runs once the lock is held and before the start is answered, for a run or its preview. Its ports refuse every write.
   * It gives the steps what they need, or refuses: then the lock is released and the screen gets its answer.
   */
  check?(work: ReadWork & { params: P }): Promise<CheckAnswer<C>>;
  steps(work: StepsWork<P, C>): Promise<KindStep[]>;
  /** The finished run's counts in words: the log's `run finished` Why. */
  finished: (counts: Readonly<Record<string, number>>) => string;
  /** An import's, whose last step adds cash withdrawals to the Cash tab: its preview says so before the click. */
  addsCashLines?: true;
  /** Tabs whose writes are logged as one "<n> lines" row per batch, not a row per cell: the Import ledger. */
  summarise?: readonly string[];
  /**
   * The kind's preview, when it has one: the same steps, reading only, counting under the same keys what the
   * run would do. Its ports refuse any write, and it gets no Change keys, since it logs nothing.
   */
  preview?(work: ReadWork & Given<P, C> & OnThisMac): Promise<KindStep[]>;
}

/** What a kind means to tell the admin when it can't go on. */
export class KindError extends PlainError {
  override name = "KindError";
}

/** Stands in for an error whose text is held back, its cause: whoever tells the failure sees only this one's words. */
class HeldBack extends Error {}

export type RunKinds = Readonly<Record<string, RunKindDef>>;

/**
 * The app's kinds of run: the ones POST /api/runs starts by name, and the import, Finish the last import and Undo Last
 * Run, which their own routes start. Tests may pass AppRuns more, such as one that uses Amazon.
 */
export const RUN_KINDS: Readonly<
  Record<RunKind | "import-bank-file" | "finish-last-import" | "undo-last-run", RunKindDef>
> = {
  "import-bank-file": IMPORT_BANK_FILE as RunKindDef,
  "finish-last-import": FINISH_LAST_IMPORT as RunKindDef,
  "undo-last-run": UNDO_LAST_RUN as RunKindDef,
  "bring-in-receipts": BRING_IN_RECEIPTS,
  "mark-no-receipt": {
    what: "Mark rows that need no receipt",
    usesAmazon: false,
    // One step per month tab; each marked row is its own Change, so undo works row by row.
    steps: async ({ sheets, keys }) => markNoReceiptSteps(sheets, { dryRun: false, keys }),
    finished: (counts) => `Marked ${counts.marked ?? 0} ${counts.marked === 1 ? "row" : "rows"}`,
    // The same steps as a dry run: `marked` counts the rows a run would mark.
    preview: async ({ sheets }) => markNoReceiptSteps(sheets, { dryRun: true }),
  },
};

/** One step per month tab, marking its rows; a dry run reads the tab and plans, and says what it would mark. */
async function markNoReceiptSteps(
  sheets: SheetsPorts,
  opts: { dryRun: false; keys: ChangeKeys } | { dryRun: true },
): Promise<KindStep[]> {
  return (await monthTabs(sheets)).map((tab) => ({
    name: `${opts.dryRun ? "Previewing" : "Marking"} ${tab.title}`,
    run: async (ctx) => {
      const marks = await markNoReceiptTab(sheets, tab, opts);
      const rows = `${marks.length} ${marks.length === 1 ? "row" : "rows"}`;
      ctx.count("marked", marks.length);
      ctx.line(opts.dryRun ? `${tab.title}: would mark ${rows}` : `${tab.title}: ${rows} marked`);
    },
  }));
}

/** What a preview says when something in it tries to write: it never reaches the sheet. */
export const PREVIEW_WRITE = "A preview writes nothing, but one of its steps tried to";

/** What a start says when its lock was gone once its check was done: nothing was logged and no step started. */
export const LOCK_LOST_AT_START: Record<Exclude<LockStatus, "held">, string> = {
  lost: "Another run took the lock before this one could start. Try again when it finishes.",
  unrefreshed: "Google stopped answering before the run could start. Nothing was changed. Try again later.",
};

/** The stop of a run that has ended. Made here, so it holds nothing of the run. */
const NO_STOP = (): void => {};

/** A run that can't append its `run finished` row still finished: the run says so in a line. */
export const FINISH_NOT_LOGGED = "The run finished, but its run finished row couldn't be logged";

/**
 * How a run treats its Amazon steps: with Amazon, or without it, saying `line` first when there is one. `onLapse` is
 * told what Amazon showed when it signs out, or shows a page the app doesn't know, during the run. `onProblem` gets the
 * problem kept for such a page, before the run's done event.
 */
export type AmazonMode =
  | { use: true; onLapse: (kind: SessionErrorKind) => void; onProblem: (problemId: string) => void }
  | { use: false; line: string | null };

/**
 * An Amazon step that can't end the run: when Amazon signs out or shows a page the app doesn't know, the step ends with
 * a line saying so, `onLapse` is told which, and the run goes on to its next step. Such a page is noted as a problem
 * too, since support has to look at it. Any other error fails the step as usual.
 */
export function amazonStep(step: Step, onLapse: (kind: SessionErrorKind) => void): Step {
  return {
    name: step.name,
    run: async (ctx) => {
      try {
        await step.run(ctx);
      } catch (err) {
        if (!(err instanceof AmazonSessionError)) throw err;
        if (err.kind === "foreign") {
          ctx.line(AMAZON_TEXT.unexpectedLine);
          ctx.note("amazon-unexpected-page", 1);
        } else {
          ctx.line(AMAZON_TEXT.lapseLine);
        }
        onLapse(err.kind);
      }
    },
  };
}

export type StartResult =
  | { status: 202; runId: string }
  /**
   * Another run holds the lock, this app's own included, or took it during the check (409). The tool spreadsheet isn't
   * set up (422). Google didn't say who is signed in, couldn't open the finance sheet or stopped answering for the
   * lock (502). `problemId` is the problem it was kept as; a lock that is held is none.
   */
  | { status: 409 | 422 | 502; error: string; problemId?: string }
  /** The kind's check refused: `body` is the screen's answer, and `error` its sentence. */
  | { status: Refusal["status"]; error: string; body: Refusal["body"] };

export interface StartOptions {
  amazon?: AmazonMode;
  onEnd?: () => void;
  preview?: boolean;
  /** What the run works on, for a kind that takes it, as its route read it from the request. */
  params?: unknown;
}

interface LiveRun {
  runId: string;
  /** Its name among the kinds. */
  kind: string;
  what: string;
  /** What it works on: a problem it meets is from there. */
  program: Program;
  events: RunEvent[];
  listeners: Set<(event: RunEvent) => void>;
  stop: () => void;
  /** The run's problem: kept before its done event, so a screen told it is done can ask for its stuck view. */
  problemId: string | null;
  /** A preview: its view and done event say so. */
  preview: boolean;
}

export class AppRuns {
  private latest: LiveRun | null = null;
  /** Every run this launch started, so a run asked for that isn't the latest can be told from one a restart lost. */
  private readonly startedHere = new Set<string>();
  /** Starts not answered yet. */
  private starts = 0;
  /** The start that is taking the lock, or is still in its check: `view()` gives its run only after that. */
  private starting: { kind: string } | null = null;
  /**
   * Notes about a stopped run whose lock a start took over, when that start then came to nothing or was a preview, which
   * no screen shows. Its record is gone, so the next run tells them.
   */
  private untold: string[] = [];

  /**
   * `problems` keeps what went wrong: a start that failed, a run that failed or lost its lock, a step's note. `log` gets
   * a line for a run that failed or lost its lock: no request is there to write one. `onRunEnd` is told of every run's end
   * but a preview's, whichever route started it, before its done event. `keepAwake` keeps the Mac awake while a run goes, a
   * preview too.
   */
  constructor(
    private readonly kinds: RunKinds = RUN_KINDS,
    private readonly problems: AppProblems = new AppProblems(),
    private readonly log: (line: string) => void = () => {},
    private readonly onRunEnd: () => void = () => {},
    private readonly keepAwake: KeepAwake = mayFallAsleep,
  ) {}

  /** The kind of run by its name, or null when there's none. */
  kind(name: unknown): RunKindDef | null {
    return typeof name === "string" && Object.hasOwn(this.kinds, name) ? this.kinds[name]! : null;
  }

  /**
   * Takes the lock and starts the run; the run goes on after this returns. `amazon` says how a run that uses Amazon
   * treats its Amazon steps; `onEnd` is told when a started run ends, however it ends. `preview` starts the kind's
   * preview instead: the lock is taken and released as for a run, and nothing else is written. `params` goes to the
   * kind's check and steps, and is let go of when the run ends.
   */
  async start(kind: string, deps: RunDeps, opts: StartOptions = {}): Promise<StartResult> {
    this.starts++;
    const start = { kind };
    this.starting ??= start;
    // From the start on, since a check can take long, until the run has ended or none was started.
    const letSleep = this.keepAwake();
    const { onEnd } = opts;
    const ended = (): void => {
      letSleep();
      onEnd?.();
    };
    let isGoing = false;
    try {
      const result = await this.begin(kind, deps, { ...opts, onEnd: ended });
      isGoing = result.status === 202;
      return result;
    } finally {
      if (!isGoing) letSleep();
      this.starts--;
      if (this.starting === start) this.starting = null;
    }
  }

  /** Whether a run is going or a start is on its way: the app mustn't end holding the lock, whichever route started it. */
  busy(): boolean {
    return this.starts > 0 || (this.view()?.state ?? "done") !== "done";
  }

  private async begin(kind: string, deps: RunDeps, opts: StartOptions): Promise<StartResult> {
    const def = this.kind(kind);
    if (def === null) return { status: 422, error: `Unknown kind of run: ${kind}` };
    const preview = opts.preview === true;
    if (preview && def.preview === undefined) return { status: 422, error: noPreview(def) };
    const { params } = opts;
    const quiet = params !== undefined;
    /** For an error the app has no words for: with parameters, the reason why it says no more. */
    const untold = quiet ? UNTOLD_ERROR : undefined;
    if (quiet !== (def.takesParams === true)) return { status: 422, error: wrongParams(def) };
    // The lock's record, and so another Mac's banner, says a preview is going, not the run itself.
    const what = preview ? `${def.what} (preview)` : def.what;
    const { finished } = def;
    const { workFolder, receiptsOnThisMac, program } = deps;
    // A start that fails is kept as a problem, and its answer says it in the problem's words. A lock it can't reach or
    // take is the tool spreadsheet's.
    const at = {
      source: "start",
      run: { id: null, what, step: null, outcome: null, counts: {} },
      withoutText: quiet,
      program,
    } as const;
    const lockFailed = (err: unknown): StartResult => ({
      status: 422,
      ...refusedBy(this.problems.toolFailed(err, at), err),
    });
    const startFailed = (err: unknown): Refused =>
      refusedBy(this.problems.recordError(err, { ...at, fallback: "start-failed" }), err);
    let lockPorts: LockPorts;
    try {
      lockPorts = await deps.lock();
    } catch (err) {
      return lockFailed(err);
    }
    let claimant: Claimant;
    try {
      claimant = { ...(await deps.claimant()), what };
    } catch (err) {
      return { status: 502, ...startFailed(err) }; // Google didn't say who is signed in.
    }
    let taken;
    try {
      taken = await takeLock(lockPorts, claimant, { dateFormat: deps.dateFormat });
    } catch (err) {
      return lockFailed(err);
    }
    if (taken.kind === "refused") return { status: 409, error: taken.message };
    const { lock, takeover } = taken;
    /** Lets go of the lock when the start comes to nothing, and gives its answer: with a lock Google didn't clear, both. */
    const letGo = async (error: string): Promise<string> => {
      if (takeover !== null) this.untold.push(takeover);
      return sentences(error, (await lock.release()) === "failed" ? RELEASE_FAILED_MESSAGE : "");
    };

    // Amazon opens on the first Amazon step that asks for it, once per run, and closes when the run ends. Its errors, one
    // from opening it too, come in without their own text, so nothing the run says or keeps can hold a page's address.
    let amazon: Promise<AmazonSession> | null = null;
    const openAmazon = (): Promise<AmazonSession> => (amazon ??= withoutAddresses(() => deps.amazon()));
    const mode = opts.amazon ?? null;
    // `run started` comes with the first step, so a log that can't be reached fails that step before anything is
    // written. A run with no steps writes it with its `run finished`.
    let logged: LoggedPorts | null = null;
    let logStarted: Promise<void> | null = null;
    const startLog = (): Promise<void> => (logStarted ??= logged?.start() ?? Promise.resolve());
    let steps: Step[];
    try {
      // The run writes through the path, under the lock's run ID. A preview reads off the path and writes
      // nothing, so it logs nothing either: no `run started`, no `run finished` and no Change keys.
      if (!preview) {
        logged = deps.logged({
          runId: lock.runId,
          person: claimant.person,
          why: what,
          holdsLock: true,
          ...(def.summarise === undefined ? {} : { summarise: def.summarise }),
        });
      }
      const work = { program: deps.program, targets: deps.targets(), params };
      const reading = async (sentence: string) => {
        const ports = readOnlyPorts(deps.unlogged, sentence);
        return { ...work, ports, sheets: await ports.openSheets(deps.finance) };
      };
      let checked: unknown;
      if (def.check !== undefined) {
        const answer = await def.check(await reading(CHECK_WRITE));
        if ("refuse" in answer) {
          const { status, body } = answer.refuse;
          const error = await letGo(body.error);
          return { status, error, body: { ...body, error } };
        }
        checked = answer.go;
      }
      const all =
        logged === null
          ? await def.preview!({ ...(await reading(PREVIEW_WRITE)), checked, workFolder, receiptsOnThisMac })
          : await def.steps({
              ...work,
              runId: lock.runId,
              ports: logged,
              sheets: await logged.openSheets(deps.finance),
              amazon: openAmazon,
              keys: logged,
              lockLost: () => lock.status() !== "held",
              workFolder,
              receiptsOnThisMac,
              checked,
            });
      steps = all.flatMap((step) => {
        if (!step.amazon) return [step];
        if (mode !== null && !mode.use) return [];
        return [mode === null ? step : amazonStep(step, mode.onLapse)];
      });
      if (logged !== null && steps.length > 0) {
        const first = steps[0]!;
        steps[0] = {
          name: first.name,
          run: async (ctx) => {
            await startLog();
            await first.run(ctx);
          },
        };
      }
      // Last, so it covers the log's first row too.
      steps = steps.map((step) => ({
        name: step.name,
        asksForLock: step.asksForLock,
        run: async (ctx) => {
          try {
            await step.run(ctx);
          } catch (err) {
            throw new HeldBack(told(err, untold), { cause: err });
          }
        },
      }));
    } catch (err) {
      const { error, problemId } = startFailed(err);
      return { status: 502, error: await letGo(quiet ? told(err, untold) : error), problemId };
    }
    // A check can take long enough to lose the lock. A run looks at the lock before each step, but one with no steps
    // would go straight to its log rows. The empty step leaves the record as the claim wrote it: before its first step.
    const status = def.check === undefined ? "held" : await lock.step("");
    if (status !== "held") {
      const run = { id: null, what, step: null, outcome: null, counts: {} };
      const { id: problemId } = this.problems.record({ code: "lock-lost", source: "start", run }, program);
      return { status: status === "lost" ? 409 : 502, error: await letGo(LOCK_LOST_AT_START[status]), problemId };
    }

    const run: LiveRun = {
      runId: lock.runId,
      kind,
      what,
      program,
      events: [],
      listeners: new Set(),
      stop: NO_STOP,
      problemId: null,
      preview,
    };
    const emit = (event: RunEvent): void => {
      run.events.push(event);
      for (const listener of run.listeners) {
        // A screen that can't be told any more is dropped; the run goes on, and a reload replays it all.
        try {
          listener(event);
        } catch {
          run.listeners.delete(listener);
        }
      }
    };
    if (takeover !== null) this.untold.push(takeover);
    // No screen shows a preview, so the notes wait for a run.
    if (!preview) for (const text of this.untold.splice(0)) emit({ type: "line", text });
    if (mode !== null && !mode.use && mode.line !== null) emit({ type: "line", text: mode.line });
    // The lock is released, Amazon closed and `onEnd` told once, however the run ends.
    let ended: Promise<void> | null = null;
    const end = (): Promise<void> =>
      (ended ??= Promise.allSettled([lock.release(), amazon?.then((session) => session.close())]).then(() => {
        opts.onEnd?.();
        if (!preview) this.onRunEnd();
      }));
    // Only a finished run gets `run finished` (a run without it is taken as stopped), written before
    // the lock's release. Both come before the done event, so a screen told the run is done finds the lock free.
    // What went wrong is kept before the done event too: the error a step threw, the object itself and never
    // its message in an event, the ones a step got over, and each step's notes, added up by kind.
    let failure: { err: unknown; step: StepAt } | null = null;
    const caught: { err: unknown; step: StepAt }[] = [];
    const onCaught = (err: unknown, step: StepAt): void => void caught.push({ err, step });
    const notes = new Map<NoteCode, { n: number; step: StepAt }>();
    const onError = (err: unknown, step: StepAt): void =>
      void (failure = { err: err instanceof HeldBack ? err.cause : err, step });
    const onNote = (code: NoteCode, n: number, step: StepAt): void =>
      void notes.set(code, { n: (notes.get(code)?.n ?? 0) + n, step });
    const beforeDone = async (result: RunResult): Promise<void> => {
      if (logged !== null && result.outcome === "finished") {
        try {
          await startLog();
          await logged.finish(finished(result.counts));
        } catch (err) {
          emit({ type: "line", text: `${FINISH_NOT_LOGGED}: ${told(err, untold)}` });
        }
      }
      const onAmazonPage = mode?.use ? mode.onProblem : (): void => {};
      run.problemId = this.keepProblems(run, result, { failure, caught, notes }, quiet, onAmazonPage);
      await end();
    };
    // A preview's done event says so, so nothing reads its counts as what was done.
    const tell = (event: RunEvent): void => emit(preview && event.type === "done" ? { ...event, preview } : event);
    const started = startSteps(steps, { lock, emit: tell, beforeDone, onError, onNote, onCaught });
    run.stop = started.stop;
    this.latest = run;
    this.startedHere.add(run.runId);
    void started.done.finally(() => {
      // The latest run is kept to be shown. Its stop holds the steps, and they may hold the parameters. So would any
      // function made here, since it keeps all this call can see.
      run.stop = NO_STOP;
      return end();
    });
    return { status: 202, runId: lock.runId };
  }

  /**
   * Keeps an ended run's problems, and gives the one its view names: a failed or lost-lock run's, else the last error a
   * step got over, else its last note's. A run that ended another way with neither has none. `onAmazonPage` gets the ID of the one kept for a page Amazon
   * showed that the app doesn't know.
   */
  private keepProblems(
    run: LiveRun,
    result: RunResult,
    {
      failure,
      caught,
      notes,
    }: {
      failure: { err: unknown; step: StepAt } | null;
      caught: readonly { err: unknown; step: StepAt }[];
      notes: ReadonlyMap<NoteCode, { n: number; step: StepAt }>;
    },
    withoutText: boolean,
    onAmazonPage: (problemId: string) => void,
  ): string | null {
    const about = (step: StepAt | null): ProblemRun => ({
      id: run.runId,
      what: run.what,
      step: step === null ? null : { n: step.n, of: step.of },
      outcome: result.outcome,
      counts: { ...result.counts },
    });
    const { program } = run;
    let id: string | null = null;
    for (const [code, note] of notes) {
      const noted = { code, source: "run", run: about(note.step), noted: note.n } as const;
      if (code === "amazon-unexpected-page") {
        id = this.problems.record({ ...noted, amazonPage: "foreign" }, program).id;
        onAmazonPage(id);
      } else {
        id = this.problems.record(noted, program).id;
      }
    }
    for (const { err, step } of caught) {
      id = this.problems.recordError(err, { source: "run", run: about(step), withoutText, program }).id;
      this.log(`${run.what}: ${this.problems.forLog(id)}`);
    }
    if (result.outcome === "failed" && failure !== null) {
      const at = { source: "run", run: about(failure.step), outcome: "failed", withoutText, program } as const;
      id = this.problems.recordError(failure.err, at).id;
      this.log(`${run.what}: ${this.problems.forLog(id)}`);
    } else if (result.outcome === "lost-lock") {
      const step = run.events.findLast((e) => e.type === "step");
      id = this.problems.record({ code: "lock-lost", source: "run", run: about(step ?? null) }, program).id;
      this.log(`${run.what}: ${this.problems.forLog(id)}`);
    }
    return id;
  }

  /** The run with this ID, if it is this app's latest. */
  get(runId: string): LiveRun | null {
    return this.latest?.runId === runId ? this.latest : null;
  }

  /** Whether this launch started the run, latest or not: a run it didn't start was lost to a restart. */
  ranHere(runId: string): boolean {
    return this.startedHere.has(runId);
  }

  /** Asks the run to stop, as startSteps does. False when there's no such run. */
  stop(runId: string): boolean {
    const run = this.get(runId);
    if (!run) return false;
    run.stop();
    return true;
  }

  /** This app's latest run, as the screens show it. */
  view(): RunView | null {
    const run = this.latest;
    if (!run) return null;
    const step = run.events.findLast((e) => e.type === "step");
    // A count from the step before is that one's, not this one's.
    const last = run.events.findLast((e) => e.type === "step" || e.type === "progress");
    const at = last?.type === "progress" ? { at: { n: last.n, of: last.of, piece: last.piece } } : {};
    const done = run.events.find((e) => e.type === "done");
    return {
      runId: run.runId,
      kind: run.kind,
      what: run.what,
      state: done ? "done" : run.events.some((e) => e.type === "stopping") ? "stopping" : "running",
      step: step ? { n: step.n, of: step.of, name: step.name, ...at } : null,
      outcome: done ? done.outcome : null,
      message: done?.message ?? null,
      problemId: run.problemId,
      ...(run.preview ? { preview: true as const } : {}),
    };
  }

  /**
   * The lock as the screens show it. `settings` is why Settings let no run start, or null: it comes before a lock that
   * can't be read, and a run that holds the lock before both. A lock that can't be read is kept as a problem.
   */
  async lockView(
    deps: Pick<RunDeps, "lock" | "dateFormat" | "program">,
    host: string,
    settings: Refused | null = null,
  ): Promise<LockView> {
    const unavailable = ({ error: message, problemId }: Refused): LockView => ({
      state: "unavailable",
      message,
      problemId,
    });
    const { program } = deps;
    const failed = (err: unknown): LockView =>
      unavailable(settings ?? refusedBy(this.problems.toolFailed(err, { source: "settings", program }), err));
    let record;
    let lockPorts: LockPorts;
    try {
      lockPorts = await deps.lock();
      record = await readLockRecord(lockPorts.sheets);
    } catch (err) {
      return failed(err);
    }
    if (record === null) return failed(new PlainError(NO_LOCK_TAB));
    const verdict = judge(record, lockPorts.clock.now(), { runId: "", host }, lockPorts.processAlive);
    if (verdict.kind !== "held") return settings === null ? { state: "free" } : unavailable(settings);
    const ours =
      this.latest !== null && this.latest.runId === record.run && !this.latest.events.some((e) => e.type === "done");
    const banner = bannerText(record, deps.dateFormat, host);
    // A run of this app that `latest` isn't yet. Its own start may still be taking the lock, so the record tells it.
    const byThisApp = record.via === "app" && whichMac(record.process, host) === "this";
    if (!ours && byThisApp && this.starting !== null)
      return { state: "held", ours: true, starting: this.starting.kind, banner };
    return { state: "held", ours, banner };
  }
}

export const NO_LOCK_TAB = "The tool spreadsheet has no Run lock tab. Ask support to run tool-setup.";

/** A run the screen asked about is gone: the app restarted during it. */
export const RUN_GONE = "The app restarted during the run.";

/**
 * Every write route but stop goes through this: while any run holds the lock, the app's own included,
 * it answers 409 naming the run, and writes nothing. It never takes the lock itself.
 */
export function noOtherRun(
  deps: (program: Program) => Pick<RunDeps, "lock" | "dateFormat">,
  host: string,
): MiddlewareHandler<{ Variables: AccessVariables }> {
  return async (c, next) => {
    const held = await otherRun(deps(c.get("program")), host);
    if (held !== null) return c.json({ error: held }, 409);
    return next();
  };
}

/**
 * The refusal naming the run that holds the lock, or null when none does. noOtherRun's check, for a run that starts
 * without a request: the one Sign In Now asked for. A tool spreadsheet that can't be read counts as no run: the
 * start then says what is wrong with it.
 */
export async function otherRun(d: Pick<RunDeps, "lock" | "dateFormat">, host: string): Promise<string | null> {
  const verdict = await lockNow(d, host).catch(() => null);
  return verdict?.kind === "held" ? refusal(verdict, d.dateFormat, host) : null;
}

/** What looking at the lock needs of a run's `RunDeps`: nothing that could take it. */
export interface LockLook extends Pick<RunDeps, "dateFormat"> {
  lock: () => Promise<
    Pick<LockPorts, "clock" | "processAlive"> & { sheets: Pick<LockPorts["sheets"], "listTabs" | "readCells"> }
  >;
}

/**
 * Why a change that takes no lock can't go ahead: a run is going, named (409), or nobody can say whether one is (422).
 * A run that can't read the lock stops when it tries to take it. An admin's single action never tries, so it has to be
 * refused here, with the error in `failed`. Null when the lock is free.
 */
export async function runInTheWay(d: LockLook, host: string): Promise<(Refusal & { failed?: unknown }) | null> {
  let verdict;
  try {
    verdict = await lockNow(d, host);
  } catch (err) {
    return { status: 422, body: { error: told(err, PROBLEM_WORDS["tool-unread"].stuck) }, failed: err };
  }
  if (verdict === null) return { status: 422, body: { error: NO_LOCK_TAB } };
  if (verdict.kind !== "held") return null;
  return { status: 409, body: { error: refusal(verdict, d.dateFormat, host), runGoing: true } };
}

/**
 * The ID of the run that holds the lock, as the banner takes it, or null when none does. It reads the record and never
 * takes the lock. Throws when the record can't be read: then nobody can say that a run isn't going.
 */
export async function runHoldingLock(d: Pick<RunDeps, "lock">, host: string): Promise<string | null> {
  const verdict = await lockNow(d, host);
  return verdict?.kind === "held" ? verdict.record.run.trim() : null;
}

/** The lock as it stands, for whoever only looks. Null when there is no Run lock tab. Throws when it can't be read. */
async function lockNow(d: Pick<LockLook, "lock">, host: string): Promise<Verdict | null> {
  const { sheets, clock, processAlive } = await d.lock();
  const record = await readLockRecord(sheets);
  return record && judge(record, clock.now(), { runId: "", host }, processAlive);
}

/** A run's events as server-sent events: every past event first, then each new one, ending after `done`. */
export function eventStream(run: Pick<LiveRun, "events" | "listeners">, clock: Clock): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  // Stops listening to the run. The stream ends after `done`, or when the screen goes away (a reload): then
  // `cancel` runs it, so nothing is sent on a closed stream.
  let detach = (): void => {};
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: RunEvent): void =>
        controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
      for (const event of run.events) send(event);
      if (run.events.some((e) => e.type === "done")) {
        controller.close();
        return;
      }
      // A comment every 15 seconds keeps the connection open while a step is long.
      const stopBeat = clock.every(15_000, () => controller.enqueue(encoder.encode(": heartbeat\n\n")));
      const listener = (event: RunEvent): void => {
        send(event);
        if (event.type === "done") {
          detach();
          controller.close();
        }
      };
      detach = () => {
        run.listeners.delete(listener);
        stopBeat();
      };
      run.listeners.add(listener);
    },
    cancel() {
      detach();
    },
  });
}

/** A preview asked of a kind that has none. */
export function noPreview(def: Pick<RunKindDef, "what">): string {
  return `${def.what} has no preview`;
}

/** A start without the parameters its kind needs, or with some for a kind that takes none. */
function wrongParams(def: Pick<RunKindDef, "what" | "takesParams">): string {
  return def.takesParams ? `${def.what} can't start without what it works on` : `${def.what} takes nothing to work on`;
}

/** The answer for a failure kept as this problem: the app's own sentence, or the problem's. */
function refusedBy(problem: AppProblem, err: unknown): Required<Refused> {
  return { error: told(err, PROBLEM_WORDS[problem.code].stuck), problemId: problem.id };
}
