// The Missing Receipt Forms the admin makes: their cards, their PDFs, and the click that files one. This is the app's one
// way to records.ts, which plans, checks and writes a form.
//
// - Preparing and previewing only read, with no lock, so they answer while a run goes. What an answer needs of Google is
//   read once, however many lines are asked for.
// - Filing one is a single action (single-action.ts): one Change, refused while a run is going. It is a
//   one-way door: only its route reaches it, and a test fails if anything else does.
// - No answer holds a row number, a file's ID, or anything of the signature but the signed form itself.

import type { GivenIds } from "../../shared/given-ids";
import { ItemLineRefused } from "../../shared/items/store";
import type { Program } from "../../shared/program";
import { formatDateFor, formatMoneyFor } from "../../shared/program-format";
import { WriteRefused } from "../../shared/write-path/run";
import { FormBookings } from "../../tools/receipts-inbox/form-bookings";
import {
  checkForm,
  type FiledForm,
  fileForm,
  type FormAsk,
  type FormOn,
  openYears,
  prepareForms,
  type PreparedForm as Prepared,
  previewForm,
  type WorkedForm,
} from "../../tools/receipts-inbox/records";
import type { FormFiled, FormLineName, FormNotFiled, PreparedForm } from "../api";
import { handingOver, holdingLock } from "./file-receipt";
import type { Click } from "./problems";
import { rulesIn } from "./rules-in";
import { type ActionApp, type ActionResult, singleAction } from "./single-action";
import { told } from "./told";
import { CHECK_WRITE, readOnlyPorts, type ReadWork, sentences } from "./work-ports";

export const FORM_HALF_FILED = "Filing this form stopped half way.";
/** What the click is called in the problem that is kept when it fails, and to whoever finds the lock held. */
const FILING: Click = "Filing a Missing Receipt Form";
const TOLD = { lock: "File a Missing Receipt Form", doing: FILING };

/** The vendor rules take up to five reads, Google gives a person 60 a minute, and Approve All asks for them at each form. */
const RULES_KEPT_MS = 5 * 60_000;

type Vendors = Awaited<ReturnType<FormOn["rules"]>>;

/** What the forms keep for as long as the app is open. */
export class AppForms {
  readonly bookings = new FormBookings();
  private rules: { program: Program; at: number; read: Promise<Vendors> } | null = null;

  /** The vendor rules, for a few minutes. By older ones a booking is at most taken for another vendor's, and left out. */
  vendors({ ports, program, targets }: Pick<ReadWork, "ports" | "program" | "targets">): Promise<Vendors> {
    const at = ports.now().getTime();
    if (this.rules?.program === program && at - this.rules.at < RULES_KEPT_MS) return this.rules.read;
    const read = ports.openSheets(targets.tool).then(async (tool) => (await rulesIn(tool)).vendors);
    this.rules = { program, at, read };
    read.catch(() => (this.rules = null));
    return read;
  }

  constructor(
    /** The month folders that clicks made: the receipts' clicks have the same ones, or the two could each make one. */
    readonly folders: GivenIds,
  ) {}
}

type FormsApp = Pick<ActionApp, "opts" | "runDeps">;

/** Each line's card, or why it can have no form, in the order asked. */
export async function preparedForms(
  app: FormsApp,
  forms: AppForms,
  program: Program,
  lines: readonly FormLineName[],
): Promise<PreparedForm[]> {
  const { ports, on } = await toRead(app, forms, program);
  const prepared = await prepareForms(ports, on, lines);
  return prepared.map((form, i) => cardOf(lines[i]!, form, program));
}

/** The signed form with what was typed, or why there can be none, with the field to change. */
export async function previewedForm(app: FormsApp, forms: AppForms, program: Program, ask: FormAsk) {
  const { ports, on } = await toRead(app, forms, program);
  return previewForm(ports, on, ask);
}

async function toRead(app: FormsApp, forms: AppForms, program: Program) {
  const { unlogged, targets } = app.runDeps(program);
  const ports = readOnlyPorts(unlogged, CHECK_WRITE);
  return { ports, on: await formOn(app, forms, { ports, program, targets: targets() }) };
}

async function formOn(
  app: Pick<FormsApp, "opts">,
  forms: AppForms,
  work: Pick<ReadWork, "ports" | "program" | "targets">,
): Promise<FormOn> {
  const { ports, program, targets } = work;
  const { tool, financeSheets } = targets;
  const drive = targets.drive();
  const [years, bookings] = await Promise.all([
    openYears(ports, financeSheets),
    forms.bookings.on(ports, { program, target: drive }),
  ]);
  const signature = app.opts.signature ?? (async () => null);
  return { years, tool, drive, program, signature, bookings, rules: () => forms.vendors(work) };
}

function cardOf({ year, key }: FormLineName, form: Prepared, program: Program): PreparedForm {
  const line = { year, key };
  if (!form.ok) return { line, card: null, why: form.why };
  const { filesTo, purchasedFrom, purchaseDate, amountCents, signer, signedOn, mark } = form;
  const { asksPayment, paidBy, attendees, warnings, replaces } = form;
  const says = replaces === null ? warnings : [replaces, ...warnings];
  const fixed = {
    purchasedFrom,
    date: formatDateFor(program, purchaseDate),
    amount: formatMoneyFor(program, amountCents),
    signer,
    signedOn: formatDateFor(program, signedOn),
  };
  return { line, card: { filesTo, fixed, asksPayment, paidBy, attendees, says, mark }, why: null };
}

// --- What a request asks ---

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function lineIn(value: unknown): FormLineName | null {
  if (!isRecord(value)) return null;
  const { year, key } = value;
  return Number.isInteger(year) && typeof key === "string" ? { year: year as number, key } : null;
}

/** The bank lines a request's body names; null when it isn't one or names none. */
export function linesIn(body: unknown): FormLineName[] | null {
  if (!isRecord(body) || !Array.isArray(body.lines) || body.lines.length === 0) return null;
  const lines = body.lines.map(lineIn);
  return lines.every((line) => line !== null) ? lines : null;
}

/** The form a request's body asks for; null when it isn't one. */
export function formIn(body: unknown): FormAsk | null {
  if (!isRecord(body)) return null;
  const { items, purpose, attendees, paidBy, isPayment } = body;
  const line = lineIn(body.line);
  if (line === null || typeof items !== "string" || typeof purpose !== "string") return null;
  if (attendees !== undefined && typeof attendees !== "string") return null;
  if (paidBy !== undefined && paidBy !== "card" && paidBy !== "cash" && paidBy !== "transfer") return null;
  if (isPayment !== undefined && isPayment !== true) return null;
  return { line, typed: { items, purpose, attendees, paidBy, isPayment } };
}

// --- The click ---

export interface FormAnswer {
  status: 200 | 400 | 404 | 409 | 410 | 422 | 502;
  body: FormFiled | FormNotFiled;
  /** Whether the bank lines may not be as the app's pages have them any more. */
  isChanged: boolean;
}

export const NOT_A_FORM = "A form needs its bank line, what was bought and what it was for.";

/** Files the form a request's body asks for, and gives the whole answer. It never throws. */
export async function approveForm(app: ActionApp, forms: AppForms, body: unknown): Promise<FormAnswer> {
  const ask = formIn(body);
  const mark = isRecord(body) ? body.mark : undefined;
  if (ask === null || typeof mark !== "string") return { status: 400, body: { error: NOT_A_FORM }, isChanged: false };
  // The single action has words of its own for a write that was refused, and would leave out what is in by then.
  const came: { filed?: FiledForm; logged?: number; warnings?: string[]; stoppedRun?: string } = {};
  const tell = (note: string): void => void (came.stoppedRun = note);
  const result = await singleAction<{ on: FormOn; worked: WorkedForm }, FiledForm>(app, {
    why: "The admin made and filed a Missing Receipt Form",
    click: FILING,
    check: async (work) => {
      const ports = handingOver(work);
      const on = await formOn(app, forms, { ...work, ports });
      const checked = await checkForm(ports, on, ask, mark);
      if (checked.ok) return { go: { on, worked: checked.go }, seen: checked.seen };
      const { changed, why, field } = checked;
      return { refuse: { status: changed ? 409 : 422, body: { error: why, ...(field && { field }) } } };
    },
    write: async ({ ports, program, overwrite, person }, { on, worked }) => {
      came.warnings = worked.warnings;
      came.filed = await fileForm(ports, on, worked, {
        person,
        overwrite,
        folders: forms.folders,
        whileLocked: (make) => holdingLock(app, app.runDeps(program), person, TOLD, tell, make),
      });
      came.logged = ports.rowsLogged();
      return came.filed;
    },
  });
  const answer = came.filed === undefined ? unwritten(result) : answerOf(app, came.filed, came);
  const { stoppedRun } = came;
  // Its record is gone from the lock, so no run finds it any more.
  return stoppedRun === undefined ? answer : { ...answer, body: { ...answer.body, stoppedRun } };
}

/** Settings, a run, the check, or Google. */
function unwritten(result: ActionResult<FiledForm>): FormAnswer {
  if (result.status === 200) throw new Error("A form that was filed has its answer");
  // Never the cells that changed: they have their row numbers.
  const { error, field, runGoing, problemId } = result.body as FormNotFiled;
  const body = { error, ...(field && { field }), ...(runGoing && { runGoing }), ...(problemId && { problemId }) };
  return { status: result.status, body, isChanged: result.status === 409 && !runGoing };
}

function answerOf(
  app: ActionApp,
  filed: FiledForm,
  { logged = 0, warnings = [] }: { logged?: number; warnings?: string[] },
): FormAnswer {
  const program = app.settings.latest();
  /** Keeps what failed as a problem, for the answer to name. A line or an item that changed meanwhile is none. */
  const tellSupport = (what: string, error: unknown): { problemId?: string } => {
    // The real ports keep a failed sign-in, so the next click signs in again.
    app.dropPorts(program);
    const isRefused = error instanceof WriteRefused || error instanceof ItemLineRefused;
    const id = isRefused ? undefined : app.problems.clickFailed(error, FILING, { logged, program }).id;
    const forSupport = id === undefined ? app.problems.errorLine(error) : app.problems.forLog(id, error);
    app.opts.log(`${FILING}: ${what}: ${forSupport}`);
    return id === undefined ? {} : { problemId: id };
  };
  switch (filed.is) {
    case "done": {
      const { change, missed, error } = filed;
      const more = missed === null ? {} : { missed, ...tellSupport("its item may be open", error) };
      const says = `Filed the Missing Receipt Form on the payment. Made by ${program.programName ?? program.legalName}.`;
      const body = { says, change, warnings, ...more };
      return { status: 200, body, isChanged: true };
    }
    case "part": {
      const { done, left, change, error } = filed;
      const named = tellSupport("it stopped half way", error);
      const said = sentences(FORM_HALF_FILED, told(error, ""));
      return { status: 502, body: { error: said, done, left, change, ...named }, isChanged: true };
    }
    case "refused":
      return { status: filed.changed ? 409 : 422, body: { error: filed.why }, isChanged: filed.changed };
    case "locked":
      return { status: 409, body: { error: filed.why, runGoing: true }, isChanged: false };
  }
}
