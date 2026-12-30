// The admin's click that puts one receipt on one bank line, and what it would do, said before the click; and the one that sets
// a receipt aside. This is the app's one way to by-hand.ts, which plans them, checks them and writes them. Each click is a
// single action (single-action.ts): one Change, refused while a run is going. No answer holds a row number: which cells
// changed stays on the server.

import {
  type AsideReason,
  type Ask,
  BY_HAND_CHANGED,
  BY_HAND_SAYS,
  type ByHandBy,
  type ByHandOn,
  checkByHand,
  type CheckedByHand,
  type CopyOf,
  type Look,
  type NoPlan,
  type Plan,
  planAside,
  planByHand,
  planTheRest,
  readingOf,
  type Worked,
  writeByHand,
  type WrittenByHand,
} from "../../tools/receipts-inbox/by-hand";
import type { GivenIds } from "../../shared/given-ids";
import { ITEMS_TAB } from "../../shared/items/line";
import type { Program } from "../../shared/program";
import { formFromReading } from "../../shared/reading/correct/form";
import { RELEASE_FAILED_MESSAGE, takeLock } from "../../shared/run-lock/lock";
import type { FilingOffer, LineOffer, ReceiptFiled, ReceiptLineName, ReceiptNotFiled, ScanDetail } from "../api";
import type { RunDeps } from "./runs";
import { type ActionApp, type ActionResult, type CheckWork, notYetMs, singleAction } from "./single-action";
import { told } from "./told";
import { type Refusal, sentences } from "./work-ports";

export const HALF_FILED = "Filing this receipt stopped half way.";
export const HALF_ASIDE = "Setting this receipt aside stopped half way.";
/** The page sends it again by itself, so nobody reads this. */
export const NOT_ITS_TURN = "Another change is being saved first.";

export type FilingAsk = Extract<Ask, { do: "file" }>;
export type AsideAsk = Extract<Ask, { do: "set aside" }>;

/** How each click is told: in the log, to whoever finds the lock held, and to support and the admin when it stops half way. */
const TOLD = {
  file: {
    why: "The admin filed a receipt",
    lock: "File a receipt",
    doing: "Filing a receipt",
    route: "POST /api/scans/:id/file",
    half: HALF_FILED,
  },
  "set aside": {
    why: "The admin set a receipt aside",
    lock: "Set a receipt aside",
    doing: "Setting a receipt aside",
    route: "POST /api/scans/:id/set-aside",
    half: HALF_ASIDE,
  },
} as const;

/** What a click sets the receipt aside with, or finishes that with; null when neither can be. It only reads the look. */
export const asideOn = (look: Look, scan: string): Promise<ScanDetail["aside"]> => planAside(look, scan);

/** What filing the receipt on this line would do, by a look that is there already, or why it can't be filed there. */
export async function offerOn(look: Look, scan: string, line: ReceiptLineName): Promise<LineOffer> {
  const plan = await planByHand(look, { do: "file", scan, line });
  const { program } = look.on;
  return plan.ok ? { offer: offerOf(plan, program), why: null } : { offer: null, why: plan.why };
}

/**
 * What is left of filing the receipt on the line it is on, for the same click to finish; null when it is done, and
 * "still-reading" while the Mac's reading of it has to say.
 */
export async function restOn(
  look: Look,
  scan: string,
  line: ReceiptLineName,
): Promise<FilingOffer | null | "still-reading"> {
  const plan = await planTheRest(look, { do: "file", scan, line });
  return plan === null || plan === "still-reading" ? plan : offerOf(plan, look.on.program);
}

function offerOf({ mark, note, replaces, differs, needs, state, goesTo, reads }: Plan, program: Program): FilingOffer {
  const { vendor, total, date, paidBy, kind } = formFromReading(readingOf({ read: reads })!, program);
  return {
    mark,
    // A plan that files on a line has it.
    filesTo: goesTo!,
    reads: { vendor, total, date, paidBy, kind },
    note,
    ...(replaces === null ? {} : { replaces }),
    // The reason is in Details with the receipt: they are one write.
    differs: differs.ask && state === "to do" ? { tipOffered: differs.tipOffered } : null,
    needs,
  };
}

/** How filing it there stands now. Setting it aside has no offer: its mark is the page's. */
const offerNow = (ask: ClickAsk, plan: Plan | NoPlan, program: Program): Pick<ReceiptNotFiled, "offer"> =>
  ask.do === "file" ? { offer: plan.ok ? offerOf(plan, program) : null } : {};

/** The request's body as the filing it asks for; null when it isn't one. */
export function filingIn(scan: string, body: unknown): Click<FilingAsk> | null {
  if (!isRecord(body)) return null;
  const { mark, reason, words, isTotalRight, behind } = body;
  const line = lineIn(body.line);
  if (line === null || typeof mark !== "string") return null;
  if (words !== undefined && typeof words !== "string") return null;
  if ([isTotalRight, behind].some((is) => is !== undefined && is !== true)) return null;
  const why = reason === undefined ? null : reasonIn(reason);
  if (why === undefined) return null;
  return {
    ask: { do: "file", scan, line, reason: why, words: words ?? null, isTotalRight: isTotalRight === true },
    mark,
    behind: behind === true,
  };
}

const ASIDE_REASONS: readonly unknown[] = ["not-a-receipt", "not-ours", "copy"] satisfies AsideReason[];

/** The request's body as the receipt to set aside; null when it isn't that. */
export function asideIn(scan: string, body: unknown): Click<AsideAsk> | null {
  if (!isRecord(body)) return null;
  const { mark, reason, copyOf, behind } = body;
  if (typeof mark !== "string" || !ASIDE_REASONS.includes(reason)) return null;
  if (behind !== undefined && behind !== true) return null;
  const kept = copyOf === undefined ? null : keptIn(copyOf);
  if (kept === null && copyOf !== undefined) return null;
  const ask: AsideAsk = { do: "set aside", scan, reason: reason as AsideReason, copyOf: kept };
  return { ask, mark, behind: behind === true };
}

const keptIn = (copyOf: unknown): CopyOf | null =>
  isRecord(copyOf) && typeof copyOf.scan === "string" ? { scan: copyOf.scan } : lineIn(copyOf);

function lineIn(line: unknown): ReceiptLineName | null {
  if (!isRecord(line) || !Number.isInteger(line.year) || typeof line.key !== "string") return null;
  return { year: line.year as number, key: line.key };
}

function reasonIn(reason: unknown): NonNullable<FilingAsk["reason"]> | undefined {
  if (!isRecord(reason)) return undefined;
  if (reason.kind === "tip") return { kind: "tip" };
  return reason.kind === "other" && typeof reason.text === "string" ? { kind: "other", text: reason.text } : undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

type ClickAsk = FilingAsk | AsideAsk;

/** What a request asks for. `behind`: others of the admin's were in line before it. */
interface Click<A extends ClickAsk> {
  ask: A;
  mark: string;
  behind: boolean;
}

/** What a click looks by, and the mark the pages offer for it now; null when they offer none. */
export interface ForClick {
  on: ByHandOn;
  offered: string | null;
}

export interface FilingAnswer {
  status: 200 | 404 | 409 | 410 | 422 | 502;
  body: ReceiptFiled | ReceiptNotFiled;
  /** What isn't as the pages have it any more: this receipt and its line, or anything at all; null for nothing. */
  changed: "these" | "anything" | null;
}

type ForThisClick = (work: Pick<CheckWork, "ports" | "program" | "targets">) => Promise<ForClick>;

/** Files the receipt, and gives the answer for the screen that asked. It never throws. */
export const fileReceipt = (
  app: ActionApp,
  click: Click<FilingAsk>,
  forClick: ForThisClick,
  folders: GivenIds,
): Promise<FilingAnswer> => carryOut(app, click, forClick, folders);

/** Sets the receipt aside, and answers as filing it does. */
export const setReceiptAside = (
  app: ActionApp,
  click: Click<AsideAsk>,
  forClick: ForThisClick,
  folders: GivenIds,
): Promise<FilingAnswer> => carryOut(app, click, forClick, folders);

/**
 * One that others were in line before is answered at once when it isn't its turn yet, with nothing begun: the page sends it
 * again.
 */
async function carryOut(
  app: ActionApp,
  { ask, mark, behind }: Click<ClickAsk>,
  forClick: ForThisClick,
  folders: GivenIds,
): Promise<FilingAnswer> {
  // Nothing between this and the single action below may wait: that is what keeps two from taking the last room.
  const waitMs = behind ? notYetMs(app) : 0;
  if (waitMs > 0) return { status: 409, body: { error: NOT_ITS_TURN, notYetMs: waitMs }, changed: null };
  const said = TOLD[ask.do];
  // The single action has words of its own for a write that was refused, and would leave out what is in by then.
  const came: {
    written?: WrittenByHand;
    logged?: number;
    isRefused?: true;
    onlyTheRest?: boolean;
    stoppedRun?: string;
  } = {};
  const tell = (note: string): void => void (came.stoppedRun = note);
  const result = await singleAction<{ on: ByHandOn; worked: Worked }, WrittenByHand>(app, {
    why: said.why,
    click: said.doing,
    opens: [ITEMS_TAB],
    // A receipt that is set aside touches no finance sheet.
    ...(ask.do === "file" ? { inOpenMonth: true } : {}),
    check: async (work) => {
      const ports = handingOver(work);
      const { on, offered } = await forClick({ ...work, ports });
      const checked = await checkByHand(ports, on, ask, mark);
      if (checked.ok) return { go: { on, worked: checked.go }, seen: checked.seen };
      came.isRefused = true;
      return { refuse: refusal(ask, checked, offered === mark, work.program) };
    },
    write: async ({ ports, program, overwrite, person, whyClosed }, { on, worked }) => {
      const { mergePdfs } = ports;
      const { filing } = worked;
      const deps = app.runDeps(program);
      const whileLocked: ByHandBy["whileLocked"] = (make) => holdingLock(app, deps, person, said, tell, make);
      came.onlyTheRest = ask.do === "file" ? filing?.isOn === true : worked.aside === null;
      came.written = await writeByHand(ports, on, worked, {
        person,
        overwrite,
        mergePdfs,
        whileLocked,
        folders,
        whyShut: async () => (filing === null ? null : whyClosed(filing.line.tab.title)),
      });
      came.logged = ports.rowsLogged();
      return came.written;
    },
  });
  const answer =
    came.written === undefined ? unwritten(result, came.isRefused === true) : answerOf(app, ask, came.written, came);
  const { stoppedRun } = came;
  // Its record is gone from the lock, so no run finds it any more.
  return stoppedRun === undefined ? answer : { ...answer, body: { ...answer.body, stoppedRun } };
}

/**
 * Takes the run lock as a run does, for the moment `make` needs it. `tell` gets the note about a run that stopped part-way,
 * when it takes over the lock that one left. `lock` names the click to whoever meets it, and `doing` to support.
 */
export async function holdingLock<T>(
  app: ActionApp,
  deps: RunDeps,
  person: string,
  { lock: what, doing }: { lock: string; doing: string },
  tell: (note: string) => void,
  make: () => Promise<T>,
): Promise<{ made: T } | { refused: string }> {
  const { host, pid } = app.opts.thisMac;
  const who = { person, via: "app", what, host, pid };
  const taken = await takeLock(await deps.lock(), who, { dateFormat: deps.dateFormat });
  if (taken.kind === "refused") return { refused: taken.message };
  if (taken.takeover !== null) tell(taken.takeover);
  try {
    return { made: await make() };
  } finally {
    if ((await taken.lock.release()) === "failed") app.opts.log(`${doing}: ${RELEASE_FAILED_MESSAGE}`);
  }
}

/**
 * The check's ports, which hand over each whole tab they read, so that the click compares its cells with that read and
 * makes no other. The write finds the line and the items again and refuses what changed since, as that asks for.
 */
export function handingOver({ ports, targets, look, looked }: CheckWork): CheckWork["ports"] {
  return {
    ...ports,
    openSheets: async (target) => {
      const sheets = await ports.openSheets(target);
      if (target.id === targets.tool.id) return { ...sheets, readCells: (tab) => look("Tool spreadsheet", tab) };
      return {
        ...sheets,
        readTabs: async (titles) => {
          const tabs = await sheets.readTabs(titles);
          for (const { title, cells } of tabs) looked("Finance sheet", title, cells);
          return tabs;
        },
      };
    },
  };
}

/** Refusals that say nothing of what the pages show: reading them again would help nobody. */
const NOTHING_CHANGED: readonly string[] = [
  BY_HAND_SAYS.notFetched,
  BY_HAND_SAYS.stillReading,
  BY_HAND_SAYS.copyOfWhat,
  BY_HAND_SAYS.keptFileGone,
];

/** `wasOffered`: the pages offer just this click, so when it can't be done any more, something changed since they looked. */
function refusal(
  ask: ClickAsk,
  { changed, why, plan }: Extract<CheckedByHand, { ok: false }>,
  wasOffered: boolean,
  program: Program,
): Refusal {
  if (why === BY_HAND_SAYS.notHere) return { status: 404, body: { error: why } };
  const isChanged = changed || (wasOffered && !plan.ok && !NOTHING_CHANGED.includes(why));
  return { status: isChanged ? 409 : 422, body: { error: why, ...offerNow(ask, plan, program) } };
}

/** Settings, a run, the check, or Google. `byCheck`: the check looked at this receipt and refused it. */
function unwritten(result: ActionResult<WrittenByHand>, byCheck: boolean): FilingAnswer {
  if (result.status === 200) throw new Error("A filing that was written has its answer");
  const { error, offer, runGoing, problemId } = result.body as ReceiptNotFiled;
  const body: ReceiptNotFiled = {
    error,
    ...(offer === undefined ? {} : { offer }),
    ...(runGoing ? { runGoing } : {}),
    ...(result.status === 422 && !byCheck ? { refusesAll: true } : {}),
    ...(problemId === undefined ? {} : { problemId }),
  };
  const isChanged = result.status === 404 || (result.status === 409 && !runGoing);
  return { status: result.status, body, changed: isChanged ? "anything" : null };
}

function answerOf(
  app: ActionApp,
  ask: ClickAsk,
  written: WrittenByHand,
  { onlyTheRest, logged = 0 }: { onlyTheRest?: boolean; logged?: number },
): FilingAnswer {
  switch (written.is) {
    case "done": {
      const { change } = written;
      const body = { change, ...(onlyTheRest && change !== null ? { onlyTheRest: true as const } : {}) };
      return { status: 200, body, changed: "these" };
    }
    case "part": {
      const { done, left, change, error, isRefused } = written;
      // The real ports keep a failed sign-in, so the same click again signs in again.
      const program = app.settings.latest();
      app.dropPorts(program);
      const { doing, route, half } = TOLD[ask.do];
      // A refusal keeps no problem, however far the click got: what is said of it says what to do.
      const problemId = isRefused ? undefined : app.problems.clickFailed(error, doing, { logged, program }).id;
      const forSupport =
        problemId === undefined ? app.problems.errorLine(error) : app.problems.forLog(problemId, error);
      app.opts.log(`${route}: it stopped half way: ${forSupport}`);
      const said = sentences(half, told(error, ""));
      const named = problemId === undefined ? {} : { problemId };
      return { status: 502, body: { error: said, done, left, change, ...named }, changed: "these" };
    }
    case "refused": {
      const { why, plan } = written;
      const status = why === BY_HAND_CHANGED ? 409 : 422;
      return { status, body: { error: why, ...offerNow(ask, plan, app.settings.latest()) }, changed: "anything" };
    }
    case "locked":
      return { status: 409, body: { error: written.why, runGoing: true }, changed: null };
  }
}
