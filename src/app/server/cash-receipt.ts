// The admin's click that files a receipt on the Cash tab, and what it would do, said before the click. This is the app's one way
// to cash.ts, which plans it, checks it and writes it.
//
// - The preview only reads. The app keeps each plan it showed, with what was typed for it, under a mark, and the click names
//   the mark: so it files just what the admin saw, on the place they chose, or nothing. No answer holds a row number.
// - The click is a single action (single-action.ts): one Change, refused while a run is going, and like a filing on a bank
//   line it waits its turn in the receipts' line. It is a one-way door that a test holds.

import { randomUUID } from "node:crypto";
import { scrubBankIds } from "../../shared/bank-ids";
import { cashLineKind } from "../../shared/cash-book/layout";
import type { CashLineOutcome } from "../../shared/cash-book/plan-line";
import type { CalendarDate } from "../../shared/dates";
import { ITEMS_TAB } from "../../shared/items/line";
import { ItemLineRefused } from "../../shared/items/store";
import type { Program } from "../../shared/program";
import { formatDateFor, formatMoneyFor } from "../../shared/program-format";
import { readingFromForm } from "../../shared/reading/correct/form";
import { rulesGive, sameName } from "../../shared/rules/match";
import { WriteRefused } from "../../shared/write-path/run";
import {
  type CashAsk,
  type CashChoice,
  type CashOn,
  CASH_SAYS,
  checkCash,
  type FiledOnCash,
  fileOnCashTab,
  planCash,
  type WorkedCash,
} from "../../tools/receipts-inbox/cash";
import type { CashFiled, CashNotFiled, CashPlace, CashPreview, FileCashBody, PreviewCashBody } from "../api";
import { handingOver, holdingLock, NOT_ITS_TURN } from "./file-receipt";
import { dayOf } from "./month-tabs";
import type { Click } from "./problems";
import type { CashLook } from "./receipts";
import type { AppContext } from "./routes";
import { type ActionApp, type ActionResult, type CheckWork, notYetMs, singleAction } from "./single-action";
import { told } from "./told";
import { CHECK_WRITE, readOnlyPorts, sentences } from "./work-ports";

export const NOT_THE_CARD = "A cash receipt needs its vendor, its total, its date, what it was for and its Category.";
export const NOT_A_CASH_FILING =
  "Filing a cash receipt needs the mark that came with its preview, and the line you chose.";
export const NOT_A_CATEGORY = "Choose a Category from the list, or leave it empty.";
export const CASH_HALF_FILED = "Filing this receipt on the Cash tab stopped half way.";
const TELL_SUPPORT = "Click Leave for Later, and tell support.";
const IF_A_COPY = "If it's a copy, click Leave for Later, and tell support.";
/** What the click is called in the problem that is kept when it fails, and to whoever finds the lock held. */
const FILING: Click = "Filing a cash receipt";
const TOLD = { lock: "File a cash receipt", doing: FILING };

/** A plan the admin was shown, and what filing by it rests on. Its lines have their row numbers, so it stays here. */
interface Shown {
  scan: string;
  ask: CashAsk;
  plan: CashLineOutcome;
  places: CashChoice[];
}

/**
 * One for each time the typing stopped. Many receipts can wait for a run to end, each with a mark from before it. The oldest
 * goes first, and its click is then refused as changed.
 */
const PLANS_KEPT = 1000;

/** The plans that were shown, kept while the app is open. After that its page is a new one too. */
export class AppCash {
  private readonly shown = new Map<string, Shown>();

  keep(plan: Shown): string {
    const mark = randomUUID();
    this.shown.set(mark, plan);
    if (this.shown.size > PLANS_KEPT) this.shown.delete(this.shown.keys().next().value!);
    return mark;
  }

  /** Null for a mark that isn't this receipt's. */
  shownFor(scan: string, mark: string): Shown | null {
    const plan = this.shown.get(mark);
    return plan?.scan === scan ? plan : null;
  }
}

// --- The preview ---

type PreviewApp = Pick<ActionApp, "opts" | "runDeps">;

/** What filing it with these values would do, or why it can't be done. The Cash tab is read for it, as it is now. */
export async function previewCash(
  app: PreviewApp,
  cash: AppCash,
  program: Program,
  look: CashLook,
  scan: string,
  typed: PreviewCashBody,
): Promise<CashPreview> {
  const { unlogged, targets, finance } = app.runDeps(program);
  const ports = readOnlyPorts(unlogged, CHECK_WRITE);
  const { cashWithdrawalCategory } = program;
  const offered = look.categories.filter(
    ({ name, turnedOffOn }) =>
      // cash.ts refuses a payment the Category for cash from the bank.
      turnedOffOn === null && cashLineKind(name, "", cashWithdrawalCategory) !== "withdrawal",
  );
  const form = {
    vendor: typed.vendor,
    total: typed.total,
    date: typed.date,
    paidBy: "cash",
    card: "",
    kind: "receipt",
  };
  const read = readingFromForm(form, program, dayOf(ports.now()));
  const chosen = typed.category?.trim() ?? null;
  const asked = chosen ?? ruleCategory(look.rules, program, typed.vendor, read.ok ? read.reading.date : null);
  // The admin was shown it without its bank identifiers. A rule's that isn't one to choose gives none.
  const named = offered.find(({ name }) => sameName(scrubBankIds(name), scrubBankIds(asked)))?.name;
  const category = named ?? chosen ?? "";
  const preview: CashPreview = {
    plan: null,
    errors: {},
    why: null,
    category: scrubBankIds(category),
    categories: offered.map(({ name }) => scrubBankIds(name)),
  };

  if (!read.ok) {
    const { vendor, total, date } = read.errors;
    preview.errors = { ...(vendor && { vendor }), ...(total && { total }), ...(date && { date }) };
  }
  if (chosen !== null && chosen !== "" && named === undefined) preview.errors.category = NOT_A_CATEGORY;
  if (!read.ok || preview.errors.category !== undefined) return preview;
  if (look.why !== null) return { ...preview, why: look.why };

  const { vendor, amountCents, date } = read.reading;
  const ask: CashAsk = {
    document: { is: "scan", scan },
    receipt: { vendor, amountCents, date, whatFor: typed.whatFor },
    category: category === "" ? null : category,
  };
  const { tool, drive } = targets();
  const { years, contents } = look;
  const planned = await planCash(ports, { years, contents, tool, drive: drive(), program, finance }, ask);
  if (!planned.ok) return { ...preview, why: planned.why };
  const { outcome, goesTo } = planned;
  if (outcome.kind === "copy") return { ...preview, why: sentences(outcome.sentence, TELL_SUPPORT) };
  const choices = outcome.kind === "choose" ? outcome.choices : [{ label: null, files: outcome }];
  const mark = cash.keep({ scan, ask, plan: outcome, places: choices.map((c) => c.files) });
  const places = choices.map(({ label, files }) => placeOf(files, label, program));
  const asks = outcome.kind === "choose" ? sentences(outcome.asks, choices.length === 1 ? IF_A_COPY : "") : null;
  return { ...preview, plan: { mark, asks, places, filesTo: goesTo } };
}

function placeOf(files: CashChoice, label: string | null, program: Program): CashPlace {
  const { vendor, date, amountCents } = files.line;
  const words = [vendor, formatDateFor(program, date), formatMoneyFor(program, amountCents)].filter((w) => w !== "");
  return {
    label: label ?? words.join(", "),
    name: ["Cash", ...words].join(", "),
    says: files.sentence,
    details: files.kind === "new" ? files.line.details : null,
  };
}

/** What the vendor rules give a payment to this vendor; "" for nothing. No bank text says who it was, so the name does. */
function ruleCategory(
  rules: CashLook["rules"],
  { vendorName, matchWindowDays }: Program,
  vendor: string,
  date: CalendarDate | null,
): string {
  const row = { tab: "Cash", rowIndex: 0, date, amountCents: 0, vendor, category: "", tag: null, booking: null };
  return rulesGive(rules, [row], [], vendorName, matchWindowDays).category.out.get(0)?.gives ?? "";
}

// --- What a request asks ---

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** The card's fields in a request's body; null when it isn't that. */
export function typedIn(body: unknown): PreviewCashBody | null {
  if (!isRecord(body)) return null;
  const { vendor, total, date, whatFor, category } = body;
  if (typeof vendor !== "string" || typeof total !== "string" || typeof date !== "string") return null;
  if (typeof whatFor !== "string" || (category !== null && typeof category !== "string")) return null;
  return { vendor, total, date, whatFor, category };
}

export interface CashFiling extends FileCashBody {
  scan: string;
}

/** The filing a request's body asks for; null when it isn't one. */
export function cashFilingIn(scan: string, body: unknown): CashFiling | null {
  if (!isRecord(body)) return null;
  const { mark, place, behind } = body;
  if (typeof mark !== "string" || typeof place !== "number" || !Number.isInteger(place)) return null;
  if (behind !== undefined && behind !== true) return null;
  return { scan, mark, place, behind };
}

// --- The click ---

export interface CashAnswer {
  status: 200 | 404 | 409 | 410 | 422 | 502;
  body: CashFiled | CashNotFiled;
  /** What isn't as the pages have it any more: this receipt, or anything at all; null for nothing. */
  changed: "this" | "anything" | null;
}

/** Files the receipt, and gives the whole answer for the screen that asked. It never throws. */
export async function fileCash(
  app: ActionApp & Pick<AppContext, "monthFolders">,
  cash: AppCash,
  { scan, mark, place, behind }: CashFiling,
  forClick: (work: Pick<CheckWork, "ports" | "program" | "targets">) => Promise<Omit<CashOn, "finance">>,
): Promise<CashAnswer> {
  // Nothing between this and the single action below may wait: that is what keeps two from taking the last room.
  const waitMs = behind ? notYetMs(app) : 0;
  if (waitMs > 0) return { status: 409, body: { error: NOT_ITS_TURN, notYetMs: waitMs }, changed: null };
  const shown = cash.shownFor(scan, mark);
  const choice = shown?.places[place];
  if (!shown || !choice) return { status: 409, body: { error: CASH_SAYS.changed }, changed: null };
  const { ask, plan } = shown;
  // The single action has words of its own for a write that was refused, and would leave out what is in by then.
  const came: { filed?: FiledOnCash; logged?: number; isRefused?: true; stoppedRun?: string } = {};
  const tell = (note: string): void => void (came.stoppedRun = note);
  const result = await singleAction<{ on: CashOn; worked: WorkedCash }, FiledOnCash>(app, {
    why: "The admin filed a cash receipt",
    click: FILING,
    opens: [ITEMS_TAB],
    check: async (work) => {
      const ports = handingOver(work);
      const on = { ...(await forClick({ ...work, ports })), finance: app.runDeps(work.program).finance };
      const checked = await checkCash(ports, on, ask, { plan, choice });
      if (checked.ok) return { go: { on, worked: checked.go }, seen: checked.seen };
      came.isRefused = true;
      return { refuse: { status: checked.changed ? 409 : 422, body: { error: checked.why } } };
    },
    write: async ({ ports, program, overwrite, person }, { on, worked }) => {
      came.filed = await fileOnCashTab(ports, on, worked, {
        person,
        overwrite,
        folders: app.monthFolders,
        whileLocked: (make) => holdingLock(app, app.runDeps(program), person, TOLD, tell, make),
      });
      came.logged = ports.rowsLogged();
      return came.filed;
    },
  });
  const answer =
    came.filed === undefined ? unwritten(result, came.isRefused === true) : answerOf(app, came.filed, came.logged ?? 0);
  const { stoppedRun } = came;
  // Its record is gone from the lock, so no run finds it any more.
  return stoppedRun === undefined ? answer : { ...answer, body: { ...answer.body, stoppedRun } };
}

/** Settings, a run, the check, or Google. `byCheck`: the check looked at this receipt and refused it. */
function unwritten(result: ActionResult<FiledOnCash>, byCheck: boolean): CashAnswer {
  if (result.status === 200) throw new Error("A cash receipt that was filed has its answer");
  // Never the cells that changed: they have their row numbers.
  const { error, runGoing, problemId } = result.body as CashNotFiled;
  const isChanged = byCheck || (result.status === 409 && !runGoing);
  const body: CashNotFiled = {
    error,
    ...(runGoing && { runGoing }),
    ...(result.status === 422 && !byCheck && { refusesAll: true as const }),
    ...(problemId && { problemId }),
  };
  return { status: result.status, body, changed: isChanged ? "anything" : null };
}

function answerOf(app: ActionApp, filed: FiledOnCash, logged: number): CashAnswer {
  const program = app.settings.latest();
  /** Keeps what failed as a problem, for the answer to name. A line or an item that changed meanwhile is none. */
  const tellSupport = (what: string, error: unknown, isScanChanged = false): { problemId?: string } => {
    // The real ports keep a failed sign-in, so the next click signs in again.
    app.dropPorts(program);
    const isRefused = isScanChanged || error instanceof WriteRefused || error instanceof ItemLineRefused;
    const id = isRefused ? undefined : app.problems.clickFailed(error, FILING, { logged, program }).id;
    const forSupport = id === undefined ? app.problems.errorLine(error) : app.problems.forLog(id, error);
    app.opts.log(`${FILING}: ${what}: ${forSupport}`);
    return id === undefined ? {} : { problemId: id };
  };
  switch (filed.is) {
    case "done": {
      const { change, missed, error } = filed;
      const more = missed === null ? {} : { missed, ...tellSupport("its item may be open", error) };
      return { status: 200, body: { change, ...more }, changed: "this" };
    }
    case "part": {
      const { done, left, change, error } = filed;
      const named = tellSupport("it stopped half way", error, filed.isRefused);
      const said = sentences(CASH_HALF_FILED, told(error, ""));
      return { status: 502, body: { error: said, done, left, change, ...named }, changed: "this" };
    }
    case "refused": {
      const status = filed.why === CASH_SAYS.changed ? 409 : 422;
      return { status, body: { error: filed.why }, changed: "anything" };
    }
    case "locked":
      return { status: 409, body: { error: filed.why, runGoing: true }, changed: null };
  }
}
