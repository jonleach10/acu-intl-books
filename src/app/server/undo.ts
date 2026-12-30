// Undo in the app: what an undo would do, and doing it. Undo Last Run is a run (`UNDO_LAST_RUN`), and undoing one change
// is a single action (`undoChange`). Both plan again when they start, from the log and the records as they are then, and
// write only when the digest is still the one the admin saw. What to undo is the planner's (src/shared/undo/plan.ts), and
// carrying it out is carry-out.ts's; here are the reads, the words for the screen, and the admin's leave to change filled
// cells, which only the app may give.

import { monthFolderPath, receiptsInboxPath } from "../../shared/config";
import { groupLog, lastRun, type LogChange, type LogGroups, type LogRow, parseLog } from "../../shared/log/read";
import type { DrivePorts, Ports, SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { type CarriedOut, type Missed, UndoWriter } from "../../shared/undo/carry-out";
import { isImportedRow } from "../../shared/undo/handlers";
import { historyChanges, IMPORT_NOT_YET } from "../../shared/undo/history";
import { type KnownNow, readNow } from "../../shared/undo/now";
import { planUndo, type UndoPlan, undoReads } from "../../shared/undo/plan";
import {
  changeWords,
  effectWords,
  endsAnItem,
  folderName,
  keptWords,
  LEFT_IN_MONTH,
  leftWords,
} from "../../shared/undo/words";
import { adminOverwrite } from "../../shared/write-path/admin-overwrite";
import type { LeftView, UndoDone, UndoPreview } from "../api";
import { cashStays, changesCash, finishedTab, finishedYearOf, finishedYears } from "./finished-years";
import { logReader } from "./log-reader";
import { filledSince, keptOf, onlyFilling } from "./rule-fills";
import type { KindStep, RunKindDef } from "./runs";
import type { SeenAt } from "./single-action";
import type { CheckAnswer, ReadPorts, ReadWork, Refusal, Targets, WriteWork } from "./work-ports";

export const UNDO_CHANGED = "Something changed since you looked. Here is the undo as it stands now.";
export const NOTHING_TO_UNDO = "There's nothing to undo.";
export const NOTHING_LEFT_TO_UNDO = "Nothing here can be undone. Each change says why.";
export const NO_SUCH_CHANGE =
  "That change isn't in this year's or last year's log any more. Close this to read the list again.";

/** What an undo is of: the last run, or one change with the rest of its single action, and what a vendor rule in it filled since. */
export type UndoTarget = { of: "last run" } | { of: "change"; id: string };

/** An undo as planned, with what its words need. */
export interface PlannedUndo {
  plan: UndoPlan;
  /** The label names the plan read, for the log. */
  labelNames: readonly string[];
  /** What each filing leaves in the month's folder, by its Change, as it is told once that is undone. */
  left: ReadonlyMap<string, LeftView[]>;
  preview: UndoPreview;
}

type PlanWork = Pick<ReadWork, "sheets" | "program" | "targets"> & { ports: ReadPorts };

/**
 * Reads the logs and what the target's changes touched, and plans. It only reads. `going` is the run that holds the lock,
 * if any: it isn't the last run until it ends. Null when the logs don't hold the change.
 */
export async function planTarget(
  work: PlanWork,
  target: UndoTarget,
  going: string | null = null,
): Promise<PlannedUndo | null> {
  const { ports, program, targets } = work;
  const groups = await readGroups(ports, program, targets);
  let changes: readonly LogChange[];
  let runId: string;
  if (target.of === "change") {
    const change = groups.changes.get(target.id);
    if (change === undefined) return null;
    [changes, runId] = [[change], change.run];
  } else {
    const run = lastRun(groups, { skip: (r) => r.stopped && r.id === going });
    if (run === null) return unavailable(null, NOTHING_TO_UNDO);
    [changes, runId] = [run.changes, run.id];
  }
  const entry = historyChanges(groups, runId, { program, going })?.entry ?? null;
  // Never the run before instead: the admin would undo something they didn't mean.
  if (target.of === "last run" && changes.some((c) => c.rows.some(isImportedRow))) {
    return unavailable(entry, IMPORT_NOT_YET);
  }

  // What a vendor rule filled in later clicks goes back with it, but only when the rule itself does.
  const later = target.of === "change" ? filledSince(changes[0]!, groups) : null;
  const all = [...changes, ...(later?.filled ?? [])];
  const reads = undoReads(all, groups);
  const now = await readNow(
    reads,
    {
      sheets: { "Finance sheet": async () => work.sheets, "Tool spreadsheet": () => ports.openSheets(targets.tool) },
      drive: () => ports.openDrive(),
      gmail: () => ports.openGmail(),
    },
    {
      testCopy: !targets.tool.isProduction,
      duplicatesFolder: program.duplicatesFolder,
      finishedYear: (tab) => finishedTab(program, tab),
      ...(await uploadFolders(changes, work)),
    },
  );
  const oneByOne = onlyFilling(groups);
  let plan = planUndo(all, groups, now, oneByOne);
  if (later !== null && later.cells.size > 0) {
    // Undone already: that undo may have left a line that Google wouldn't clear.
    const goesBack = later.rule.undoneWhole || plan.undo.includes(later.rule);
    plan = goesBack ? { ...plan, kept: keptOf(plan, later) } : planUndo(changes, groups, now, oneByOne);
  }
  const cashOf = plan.steps.flatMap((s) => {
    if (s.kind !== "cell" || s.where !== "Finance sheet" || s.column !== "Category" || !("text" in s.seen)) return [];
    const year = finishedYearOf(program, s.tab);
    return year !== null && changesCash(program, s.seen.text, s.showed) ? [year] : [];
  });
  if (cashOf.length > 0) return unavailable(entry, cashStays(cashOf[0]!));
  const inbox = await finishedInboxOf(plan, work);
  if (inbox !== null) return unavailable(entry, inboxIsShut(inbox));
  const n = plan.undo.length;
  const leftTold = plan.leftInMonth.map((left) => {
    const by = historyChanges(groups, left.movedBy.run, { program, going })!.entry;
    const told = (before: boolean): LeftView => leftWords(left, by, before, program);
    return { change: left.change, before: told(true), after: told(false) };
  });
  const left = new Map(
    [...Map.groupBy(leftTold, (l) => l.change)].map(([change, all]) => [change, all.map((l) => l.after)]),
  );
  return {
    plan,
    labelNames: reads.labelNames,
    left,
    preview: {
      entry,
      undo: plan.undo.map((change) => ({
        what: changeWords(change, program),
        effect: effectWords(plan.steps.filter((s) => s.change === change.id)),
      })),
      kept: plan.kept.map(({ change, reason }) => ({
        what: changeWords(change, program),
        because: keptWords(reason, program),
      })),
      ...(leftTold.length === 0 ? {} : { left: leftTold.map((l) => l.before) }),
      confirm: n === 0 ? null : target.of === "change" && n === 1 ? "Undo Change" : `Undo ${changesIn(n, "C")}`,
      nothing: n > 0 ? null : plan.kept.length > 0 ? NOTHING_LEFT_TO_UNDO : NOTHING_TO_UNDO,
      digest: plan.digest,
    },
  };
}

const NO_PLAN: UndoPlan = {
  ...{ steps: [], undo: [], kept: [], untouched: [] },
  ...{ leftInMonth: [], together: [], digest: "" },
};

function unavailable(entry: UndoPreview["entry"], nothing: string): PlannedUndo {
  const preview = { entry, undo: [], kept: [], confirm: null, nothing, digest: "" };
  return { plan: NO_PLAN, labelNames: [], left: new Map(), preview };
}

/**
 * This year's and last year's logs, grouped, and with `everyOpenYear` those since the oldest open finance sheet's too. A log
 * that isn't there has no rows.
 */
export async function readGroups(
  ports: ReadPorts,
  program: Program,
  targets: Targets,
  { everyOpenYear = false } = {},
): Promise<LogGroups> {
  const logs = logReader(ports, program, { production: targets.tool.isProduction });
  if (logs === null) return groupLog([]);
  const year = ports.now().getFullYear();
  const open = everyOpenYear ? targets.financeSheets.flatMap((s) => s.year ?? []) : [];
  const first = Math.min(year - 1, ...open);
  const rows = await Promise.all(
    Array.from({ length: year - first + 1 }, async (_, n) => {
      const y = first + n;
      const log = await logs.find(y);
      return log === null ? [] : parseLog(await log.read(), y);
    }),
  );
  return groupLog(rows.flat());
}

/**
 * The folders an upload among these changes may have gone into, or a filing's scans: the receipts inboxes, and the months'
 * folders by name. They are the ones of the year it was logged in and of the years beside it, since a receipt filed in
 * January can be December's. No inbox is looked for when nothing was uploaded.
 */
async function uploadFolders(
  changes: readonly LogChange[],
  { ports, program, targets }: PlanWork,
): Promise<Pick<KnownNow, "inboxes" | "monthFolder">> {
  const yearsOf = (rows: readonly LogRow[]) => [
    ...new Set(rows.flatMap(({ place: { year } }) => [year - 1, year, year + 1])),
  ];
  const monthFolder = (to: string): boolean =>
    yearsOf(changes.flatMap((c) => c.rows)).some((year) =>
      Array.from({ length: 12 }, (_, i) => monthFolderPath(program, targets.drive(), year, i + 1).at(-1)!).includes(
        folderName(to),
      ),
    );
  const years = yearsOf(changes.flatMap((c) => c.rows.filter((r) => r.kind === "file uploaded")));
  if (years.length === 0) return { inboxes: [], monthFolder };
  const drive = await ports.openDrive();
  const inboxes: string[] = [];
  for (const year of years) {
    const id = await folderAt(drive, receiptsInboxPath(program, targets.drive(), year));
    if (id !== null) inboxes.push(id);
  }
  return { inboxes, monthFolder };
}

export const inboxIsShut = (year: number): string =>
  `This would put a receipt back in the receipts inbox of ${year}, which is finished, so nobody would find it there. Call support.`;

/** The finished year whose receipts inbox an undo would move a file into; null for none. No page reads that inbox. */
async function finishedInboxOf({ steps }: UndoPlan, { ports, program, targets }: PlanWork): Promise<number | null> {
  const folders = new Set(steps.flatMap((s) => (s.kind === "move file" ? [s.to] : [])));
  const years = finishedYears(program);
  if (folders.size === 0 || years.length === 0) return null;
  const drive = await ports.openDrive();
  for (const { year } of years) {
    const inbox = await folderAt(drive, receiptsInboxPath(program, targets.drive(), year));
    if (inbox !== null && folders.has(inbox)) return year;
  }
  return null;
}

export async function folderAt(drive: Pick<DrivePorts, "driveId" | "findFolder">, path: readonly string[]) {
  let at: string | null = drive.driveId;
  for (const name of path) {
    if (at === null) return null;
    at = await drive.findFolder(at, name);
  }
  return at;
}

/** Whether the undo the admin confirmed is still the one there is, or why not. */
function confirmed(planned: PlannedUndo | null, digest: string): CheckAnswer<PlannedUndo> {
  if (planned === null) return refused(404, { error: NO_SUCH_CHANGE });
  const { preview } = planned;
  if (preview.digest !== digest) return refused(409, { error: UNDO_CHANGED, preview });
  if (preview.nothing !== null) return refused(422, { error: preview.nothing, preview });
  return { go: planned };
}

function refused(status: Refusal["status"], body: Refusal["body"]): { refuse: Refusal } {
  return { refuse: { status, body } };
}

/** Undoes planned changes on a run's or a click's ports, and says what became of each. */
class Undoing {
  private readonly writer: UndoWriter;
  private readonly changed: { change: LogChange; because: string }[] = [];
  /** The changes that are back whole, in words. */
  readonly back: string[] = [];
  readonly kept: UndoDone["kept"] = [];
  /** What isn't back of the changes that aren't back whole. */
  readonly missed: string[] = [];
  /** What the filings that are back whole leave in the month's folder. */
  readonly left: LeftView[] = [];
  /** How many changes are back whole, and how many only in part. */
  undone = 0;
  inPart = 0;

  constructor(
    private readonly planned: PlannedUndo,
    private readonly work: {
      ports: WriteWork["ports"];
      sheets: SheetsPorts;
      program: Program;
      targets: Targets;
    },
  ) {
    const { ports, sheets, program, targets } = work;
    this.writer = new UndoWriter(
      {
        ports,
        sheets: { "Finance sheet": async () => sheets, "Tool spreadsheet": () => ports.openSheets(targets.tool) },
      },
      planned.plan,
      { duplicatesFolder: program.duplicatesFolder, labelNames: planned.labelNames, overwrite: adminOverwrite },
    );
  }

  /**
   * Undoes the changes, and calls `told` once each is counted. One that no longer is as planned is kept. Its row in the
   * log, and those of the changes that are back whole, wait for `note`.
   */
  async undo(changes: readonly LogChange[], told: () => void = () => {}): Promise<void> {
    const words = new Map(changes.map((change) => [change, changeWords(change, this.work.program)]));
    await this.writer.undoAll(
      changes.map((change) => ({ change, why: `Undo of a change the admin asked for: ${words.get(change)!}` })),
      ({ change }, result) => {
        this.count(change, words.get(change)!, result);
        told();
      },
    );
  }

  private count(change: LogChange, what: string, result: CarriedOut): void {
    const { program } = this.work;
    if (result.kind === "kept") {
      const because = keptWords({ kind: "changed since" }, program);
      this.changed.push({ change, because });
      this.kept.push({ what, because });
      return;
    }
    if (result.missed.length === 0) {
      this.undone++;
      this.back.push(what);
      this.left.push(...(this.planned.left.get(change.id) ?? []));
    } else {
      this.inPart++;
    }
    // Once each: an item's five closing cells are one thing to the admin.
    for (const words of new Set(result.missed.map(missedWords))) this.missed.push(`${words}: ${what}`);
  }

  /** Logs what became of the changes since the last call: which are back whole, and which were kept. */
  async note(): Promise<void> {
    await this.writer.noteBack();
    await this.logKept(this.changed.splice(0));
  }

  /** The planned changes it keeps that still need their row in the log: none that is undone already, or told before. */
  toLog(): { change: LogChange; because: string }[] {
    const { program } = this.work;
    return this.planned.plan.kept.flatMap(({ change, reason }) => {
      if (reason.kind === "already undone" || reason.kind === "an undo") return [];
      const because = keptWords(reason, program);
      return change.keptBy.some((r) => r.why === because) ? [] : [{ change, because }];
    });
  }

  async logKept(kept: readonly { change: LogChange; because: string }[]): Promise<void> {
    await this.work.ports.logKept(kept.map(({ change, because }) => ({ undoes: change.id, why: because })));
  }
}

function missedWords(missed: Missed): string {
  switch (missed.kind) {
    case "cell":
      return endsAnItem(missed) ? "The needs-attention item isn't as it was" : `${missed.column} isn't as it was`;
    case "file":
      return `${missed.name} isn't back in its folder`;
    case "labels":
      return "The email's labels aren't as they were";
    case "details":
      return "The file's details aren't as they were";
  }
}

/** "1 change", "12 changes"; `Change` with a capital for a button. */
function changesIn(n: number, c: "c" | "C" = "c"): string {
  return `${n} ${c}hange${n === 1 ? "" : "s"}`;
}

function summaryOf(undone: number, kept: number, inPart: number): string {
  return [
    `Undid ${changesIn(undone)}`,
    ...(kept > 0 ? [`kept ${kept}`] : []),
    ...(inPart > 0 ? [`${inPart} only in part`] : []),
  ].join("; ");
}

/** A run's line for a change it kept, as many as its count says. */
function keptLine({ what, because }: UndoDone["kept"][number]): string {
  return `Kept. ${because}: ${what}`;
}

/** What a run says when Google stops answering in the middle: the error's own words come after it. */
export const BROKE_OFF =
  "The undo broke off. What it put back so far stays, and starting it again goes on with the rest.";

/** How many changes one step takes back. A stop falls between two steps, so between two changes too. */
const IN_A_STEP = 5;

/** The changes of each step, in order: five, or as many more as it takes to split none that only go together. */
function stepsOfUndo({ undo, together }: UndoPlan): LogChange[][] {
  const lastOf = new Map<string, number>();
  for (const ids of together) {
    const last = undo.findLastIndex((c) => ids.includes(c.id));
    for (const id of ids) lastOf.set(id, last);
  }
  const steps: LogChange[][] = [];
  for (let at = 0; at < undo.length;) {
    let end = Math.min(at + IN_A_STEP, undo.length);
    for (let i = at; i < end; i++) end = Math.max(end, (lastOf.get(undo[i]!.id) ?? 0) + 1);
    steps.push(undo.slice(at, end));
    at = end;
  }
  return steps;
}

/** Undo Last Run. It starts from its own route, with the digest of the preview the admin confirmed. */
export const UNDO_LAST_RUN: RunKindDef<{ digest: string }, PlannedUndo> = {
  what: "Undo the last run",
  usesAmazon: false,
  takesParams: true,
  // The lock is this run's own by now, and it has no row in the log yet, so no run counts as going.
  check: async (work) => confirmed(await planTarget(work, { of: "last run" }), work.params.digest),
  steps: async ({ ports, sheets, program, targets, checked }) => {
    const undoing = new Undoing(checked, { ports, sheets, program, targets });
    const { undo } = checked.plan;
    const steps: KindStep[] = [];
    let last = 0;
    for (const some of stepsOfUndo(checked.plan)) {
      const first = last + 1;
      last += some.length;
      steps.push({
        name: `Undoing ${some.length === 1 ? `change ${last}` : `changes ${first} to ${last}`} of ${undo.length}`,
        run: async (ctx) => {
          try {
            const now = () => ({
              undone: undoing.undone,
              inPart: undoing.inPart,
              kept: undoing.kept.length,
              missed: undoing.missed.length,
              left: undoing.left.length,
            });
            let last = now();
            // Counted one by one, so a step that fails says what it did.
            await undoing.undo(some, () => {
              const { undone, inPart, kept, missed, left } = last;
              last = now();
              ctx.count("undone", last.undone - undone);
              ctx.count("kept", last.kept - kept);
              ctx.count("inPart", last.inPart - inPart);
              for (const k of undoing.kept.slice(kept)) ctx.line(keptLine(k));
              for (const m of undoing.missed.slice(missed)) ctx.line(m);
              for (const { what, how } of undoing.left.slice(left)) ctx.line(`${LEFT_IN_MONTH}: ${what}. ${how}`);
            });
            await undoing.note();
          } catch (err) {
            ctx.line(BROKE_OFF);
            // Whatever is noted now needn't be looked at again. When Google can't take it either, the next undo looks.
            await undoing.note().catch(() => {});
            throw err;
          }
        },
      });
    }
    const kept = undoing.toLog();
    if (kept.length > 0) {
      steps.push({
        name: `Noting what is kept: ${changesIn(kept.length)}`,
        run: async (ctx) => {
          await undoing.logKept(kept);
          ctx.count("kept", kept.length);
          for (const { change, because } of kept) ctx.line(keptLine({ what: changeWords(change, program), because }));
        },
      });
    }
    return steps;
  },
  finished: (counts) => summaryOf(counts.undone ?? 0, counts.kept ?? 0, counts.inPart ?? 0),
};

/** What an undo in a single action checks: the plan, and each cell with what it shows. */
export async function checkUndo(
  work: ReadWork,
  target: UndoTarget,
  digest: string,
): Promise<{ go: PlannedUndo; seen: SeenAt[] } | { refuse: Refusal }> {
  const answer = confirmed(await planTarget(work, target), digest);
  return "refuse" in answer ? answer : { go: answer.go, seen: seenIn(answer.go) };
}

/** The cells the plan changes, with what it read in each. One that an earlier step writes is that step's to look at. */
export function seenIn({ plan }: PlannedUndo): SeenAt[] {
  return plan.steps.flatMap((s) =>
    s.kind === "cell" && "text" in s.seen
      ? [{ where: s.where, tab: s.tab, row: s.row, col: s.col, seen: s.seen.text }]
      : [],
  );
}

/**
 * Carries out a single action's undo, and says what became of it. Null when nothing was as planned any more: then nothing
 * is written or logged, and the caller answers as for any change since.
 */
export async function undoNow(work: WriteWork, planned: PlannedUndo): Promise<UndoDone | null> {
  const undoing = new Undoing(planned, work);
  try {
    await undoing.undo(planned.plan.undo);
  } catch (err) {
    await undoing.note().catch(() => {});
    throw err;
  }
  if (undoing.undone + undoing.inPart === 0) return null;
  await undoing.note();
  const kept = undoing.toLog();
  await undoing.logKept(kept);
  const told = [
    ...undoing.kept,
    ...kept.map(({ change, because }) => ({ what: changeWords(change, work.program), because })),
  ];
  return {
    summary: summaryOf(undoing.undone, told.length, undoing.inPart),
    undone: undoing.back,
    kept: told,
    missed: undoing.missed,
    ...(undoing.left.length === 0 ? {} : { left: undoing.left }),
  };
}

/** The ports an undo's preview reads by, from the app's own. */
export type PreviewPorts = Pick<Ports, "openSheets" | "openDrive" | "openGmail" | "now">;
