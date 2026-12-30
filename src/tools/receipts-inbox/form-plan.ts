// A Missing Receipt Form worked out from a bank line, pure: its values from the line, the bank's booking and Settings,
// with the items, purpose and attendees the admin types; or why there can't be one. Nothing here writes, files or makes
// a PDF. What it plans, `buildMdrPdf` can print: both go by the same check, `formProblem`. No text holds a row number.

import { type CalendarDate, compareDates } from "../../shared/dates";
import { filesTo } from "../../shared/files-to";
import { hasLegalName } from "../../shared/legal-name";
import { tryParseMoney } from "../../shared/money";
import type { Program } from "../../shared/program";
import { formatMoneyFor } from "../../shared/program-format";
import { vendorNameProblem } from "../../shared/vendor-name";
import { type FormMaker, type FormProblem, formProblem, type FormValues, type PaidBy, purchasedFrom } from "./mdr";
import { BANK_DETAILS, showsMoneyIn } from "./record-plan";
import type { InboxSheetRow } from "./rows";
import { cleanLines } from "./typed-lines";

/** What a form needs of the bank's booking. The bank formats' own rows fit it. */
export interface FormBooking {
  bookingDate: CalendarDate;
  /** Signed: negative is money out. */
  amountCents: number;
  /** The bank's kind of booking, such as "card" or "direct-debit". One not known here is the admin's to name. */
  kind: string;
  /** Who was paid, in the bank's own words. */
  counterparty: string;
  /** When the card was used; null when the bank doesn't say. */
  purchasedAt: { date: CalendarDate } | null;
}

/** The Settings a form is made from. */
export type FormProgram = FormMaker["program"] &
  Pick<Program, "formLimitCents" | "signer" | "attendeeTerms" | "blankForm" | "cashWithdrawalCategory">;

export interface FormRequest {
  line: InboxSheetRow;
  /** True for money in, false for a payment out, by the import record or the line's look; null when neither says. */
  moneyIn: boolean | null;
  /** The one booking of the line's date and amount (findBooking); null when there is none, or several. */
  booking: FormBooking | null;
  /**
   * The bank's name for who was paid is the line's vendor. Without that the booking may be another payment's, so nothing of
   * it goes on the form.
   */
  isIts: boolean;
  /** What the admin typed and picked. */
  typed: {
    items: string;
    purpose: string;
    /** Left out: Settings' attendee terms. Empty: none. */
    attendees?: string;
    /** Used only when the booking doesn't say. */
    paidBy?: PaidBy;
    /** The admin looked, and something was paid for. Used only where nothing says which side the line is on. */
    isPayment?: boolean;
  };
  today: CalendarDate;
  program: FormProgram;
}

export type FormPlan =
  | {
      ok: true;
      form: FormValues;
      /** The blank form's Drive file ID, from Settings. */
      blankForm: string;
      /** "Files to: Example Vendor, 01.10.2026, €12.34, October". */
      filesTo: string;
      /** Sentences for the admin to read before the form is made. */
      warnings: string[];
      /** That it goes in the place of an old N/A, in a sentence; null for any other line. True only until it is filed. */
      replaces: string | null;
    }
  | NotPlanned;

/** What the admin types or picks. */
export type TypedField = keyof FormRequest["typed"];

export interface NotPlanned {
  ok: false;
  why: string;
  /** The field to change; left out when it is nothing the admin typed. */
  field?: TypedField;
}

/** A form before anything is typed. */
export interface UntypedForm extends Pick<FormValues, "purchaseDate" | "amountCents" | "signer" | "signedOn"> {
  ok: true;
  /** The vendor as the form has it, with the bank's own words when it has any. */
  purchasedFrom: string;
  /** What to ask, where the admin has to say that something was paid for; null where that is known. */
  asksPayment: string | null;
  /** Null: the booking doesn't say, so the admin has to pick. */
  paidBy: PaidBy | null;
  /** What Attendees start from; "" for nothing. */
  attendees: string;
  filesTo: string;
  warnings: string[];
  replaces: string | null;
}

/** What a form for this line has before the admin types anything, or why the line can have none, whatever is typed. */
export function planUntyped(request: Omit<FormRequest, "typed">): UntypedForm | NotPlanned {
  // Nothing typed changes the other fields, so any words stand for it here.
  const anything = { items: "Items", purpose: "Purpose", attendees: "", paidBy: "card", isPayment: true } as const;
  const plan = planForm({ ...request, typed: anything });
  if (!plan.ok) return plan;
  const { form, filesTo, warnings, replaces } = plan;
  const { purchaseDate, amountCents, signer, signedOn } = form;
  const paidBy = bookingPaidBy(itsBooking(request));
  const attendees = request.program.attendeeTerms ?? "";
  const asksPayment = isSideUnknown(request) ? ASKS_PAYMENT : null;
  return {
    ok: true,
    purchasedFrom: purchasedFrom(form),
    purchaseDate,
    amountCents,
    signer,
    signedOn,
    asksPayment,
    paidBy,
    attendees,
    filesTo,
    warnings,
    replaces,
  };
}

const REPLACES =
  "This bank line has an N/A under Receipt, from an earlier Category that needed no receipt. The form replaces the N/A and its note in Details.";

/** What the admin is asked where nothing says which side the line is on. */
export const ASKS_PAYMENT =
  "Nothing says whether this bank line is a payment out. It may be money in, such as a refund, or a cash withdrawal. Look at the bank statement, and say whether something was paid for.";

/** The same request gives a deep-equal plan, so it can be planned again at approval and compared with the preview's. */
export function planForm(request: FormRequest): FormPlan {
  const { line, typed, today, program } = request;
  const booking = itsBooking(request);
  const refuse = (why: string, field?: TypedField): FormPlan => ({
    ok: false,
    why,
    ...(field === undefined ? {} : { field }),
  });

  const noForm = whyNoForm(request);
  if (noForm !== null) return refuse(noForm);
  if (line.date === null) return refuse("The date can't be read. Ask support to correct it.");
  if (compareDates(line.date, today) > 0) return refuse("The date can't be after today.");
  if (!hasLegalName(program)) return refuse("The Legal name setting is empty. Ask support to fill it in.");
  if (!program.signer) return refuse("The Signer setting is empty. Ask support to fill it in.");
  if (!program.blankForm) return refuse("The Blank form setting is empty. Ask support to fill it in.");

  const vendor = cleanLines([line.vendor], { asOneLine: true });
  if (!vendor.ok) {
    return refuse(
      `The lines of the vendor's name together read as ${BANK_DETAILS}. Ask support to write the name without them.`,
    );
  }
  const vendorName = vendor.lines.join(" ");
  if (saysNothing(vendorName)) {
    return refuse(
      vendor.leftOut
        ? `The vendor's name reads as ${BANK_DETAILS}. Ask support to write the name without them.`
        : "The vendor's name is missing. Ask support to add it.",
    );
  }
  const vendorProblem = vendorNameProblem(vendorName);
  if (vendorProblem !== null) return refuse(`${vendorProblem} Ask support to change it.`);

  if (isSideUnknown(request) && typed.isPayment !== true) return refuse(ASKS_PAYMENT, "isPayment");
  const paidBy = bookingPaidBy(booking) ?? typed.paidBy;
  if (paidBy === undefined) return refuse("Select how it was paid.", "paidBy");

  const fields = {
    items: cleanLines([typed.items]),
    purpose: cleanLines([typed.purpose]),
    attendees: cleanLines([typed.attendees ?? program.attendeeTerms ?? ""]),
  };
  const texts = { items: "", purpose: "", attendees: "" };
  let leftOut = vendor.leftOut;
  for (const field of ["items", "purpose", "attendees"] as const) {
    const text = fields[field];
    if (!text.ok) {
      const lines = `Lines ${text.from} ${text.to === text.from + 1 ? "and" : "to"} ${text.to}`;
      return refuse(
        `${lines} of ${LABELS[field]} together read as ${BANK_DETAILS}. Take those out. If they are other numbers, put a word between them.`,
        field,
      );
    }
    texts[field] = text.lines.join("\n");
    leftOut ||= text.leftOut;
  }
  if (saysNothing(texts.items)) return refuse("Type what was bought in Items.", "items");
  if (saysNothing(texts.purpose)) return refuse("Type what it was for in Purpose.", "purpose");

  const bank = bankTextFor(booking, vendorName);
  const form: FormValues = {
    vendor: vendorName,
    bankText: bank.text,
    date: line.date,
    purchaseDate: booking?.purchasedAt?.date ?? line.date,
    amountCents: line.amountCents,
    paidBy,
    ...texts,
    signer: program.signer,
    signedOn: today,
  };
  const warnings = leftOut || bank.leftOut ? ["Bank details were left out of the form's text."] : [];

  const maker: FormMaker = { program, day: today };
  let problem = formProblem(form, maker);
  // Nobody can change the bank's text, so the form goes without one it can't print, as it does when there is no booking.
  if (form.bankText !== null && (problem?.field === "bankText" || problem?.field === "vendor")) {
    const alone = formProblem({ ...form, bankText: null }, maker);
    if (alone?.field !== "vendor") {
      form.bankText = null;
      warnings.push(
        problem.why === "room"
          ? "The bank's text doesn't fit on the form, so it was left out."
          : "The bank's text has letters the form can't print, so it was left out.",
      );
    }
    problem = alone;
  }
  if (problem !== null) {
    const { field } = problem;
    const isTyped = field === "items" || field === "purpose" || field === "attendees";
    return refuse(whyCantPrint(problem, program), isTyped ? field : undefined);
  }

  return {
    ok: true,
    form,
    blankForm: program.blankForm,
    filesTo: filesTo({ ...line, vendor: vendorName }, program),
    warnings,
    replaces: line.oldMark ? REPLACES : null,
  };
}

/**
 * The one booking of the line's date and amount; null when there is none, or several, such as twins or a payment and its
 * refund on one day. A line that shows money in is only a refund's.
 */
export function findBooking<B extends Pick<FormBooking, "bookingDate" | "amountCents">>(
  rows: readonly B[],
  line: InboxSheetRow,
): B | null {
  const { date, amountCents } = line;
  if (date === null || amountCents === 0) return null;
  const moneyIn = showsMoneyIn(line);
  const found = rows.filter(
    (r) =>
      Math.abs(r.amountCents) === amountCents &&
      (!moneyIn || r.amountCents > 0) &&
      compareDates(r.bookingDate, date) === 0,
  );
  return found.length === 1 ? found[0]! : null;
}

/** The booking that the form's name, day and way of paying come from; null when the line has none that is surely its own. */
function itsBooking({ booking, isIts }: Pick<FormRequest, "booking" | "isIts">): FormBooking | null {
  return isIts && booking !== null && booking.amountCents < 0 ? booking : null;
}

/** Neither the import record, the line's look nor its own booking says that it is a payment out: the admin has to. */
export function isSideUnknown(request: Pick<FormRequest, "moneyIn" | "booking" | "isIts">): boolean {
  return request.moneyIn === null && itsBooking(request) === null;
}

/**
 * How the booking says it was paid; null when there is none or it doesn't say, and then the admin has to pick. The bank
 * books cash only when it is withdrawn or paid in, and neither takes a form.
 */
export function bookingPaidBy(booking: Pick<FormBooking, "kind"> | null): PaidBy | null {
  switch (booking?.kind) {
    case "card":
      return "card";
    case "transfer":
    case "direct-debit":
      return "transfer";
    default:
      return null;
  }
}

/**
 * Why this payment takes no form at all, whatever is typed; null when it can have one. The one booking of its date and
 * amount can refuse it under any name: better no form than one for money in or for cash.
 */
function whyNoForm({ line, moneyIn, booking, program }: FormRequest): string | null {
  if (showsMoneyIn(line) || (moneyIn ?? (booking !== null && booking.amountCents > 0))) {
    return "This is money in. A Missing Receipt Form is only for a payment out.";
  }
  const isWithdrawn = booking?.kind === "cash" && booking.amountCents < 0;
  if (isWithdrawn || line.category.toLowerCase() === program.cashWithdrawalCategory.trim().toLowerCase()) {
    return "This is a cash withdrawal. It needs no receipt, and so no form.";
  }
  const cents = tryParseMoney(line.amountText);
  if (cents === null) return "The amount can't be read. Ask support to correct it.";
  if (cents <= 0) return "The amount must be more than zero.";
  // hasReceipt says only that the cell isn't empty.
  if (line.hasReceipt && line.receiptFileId !== null) return "This payment has a receipt already.";
  if (program.formLimitCents === null)
    return "The Missing Receipt Form limit setting is empty. Ask support to fill it in.";
  if (cents > program.formLimitCents) {
    const limit = formatMoneyFor(program, program.formLimitCents);
    return `This payment is over the ${limit} limit for a Missing Receipt Form, so the vendor's receipt is needed.`;
  }
  // A run's own N/A for a Category the line no longer has gives way to the form, as it does to a receipt.
  if (line.hasReceipt && !line.oldMark) {
    return "The Receipt cell isn't empty, but it holds no receipt file, such as when the line is marked N/A. If this payment needs a form, ask support to clear the cell.";
  }
  return null;
}

/** Nothing typed, or no letter or digit in it: "…" is what's left where bank details were. */
function saysNothing(text: string): boolean {
  return /^[\s\p{P}]*$/u.test(text);
}

/** The bank's text for the brackets; null when there is none, or it says no more than the vendor's name. */
function bankTextFor(booking: FormBooking | null, vendor: string): { text: string | null; leftOut: boolean } {
  if (booking === null) return { text: null, leftOut: false };
  const clean = cleanLines([booking.counterparty], { asOneLine: true });
  if (!clean.ok) return { text: null, leftOut: true };
  const text = clean.lines.join(" ");
  const same = text.toLowerCase() === vendor.toLowerCase();
  return { text: saysNothing(text) || same ? null : text, leftOut: clean.leftOut };
}

/** The typed fields as the form calls them. */
const LABELS = { items: "Items", purpose: "Purpose", attendees: "Attendees" } as const;

/** What stops the form being printed, where it is and where to change it. */
function whyCantPrint(problem: FormProblem, program: FormProgram): string {
  if (problem.why === "character") {
    const { field, character } = problem;
    // A setting can hold a narrow space, which nobody can see in quotes.
    const cant = `The form can't print ${/\s/.test(character) ? "a special space" : `"${character}"`}, which is in`;
    const inSetting = (name: string) => `${cant} the ${name} setting. Ask support to write it another way there.`;
    switch (field) {
      case "items":
      case "purpose":
      case "attendees":
        return `${cant} ${LABELS[field]}. Write it another way.`;
      case "vendor":
        return `${cant} the vendor's name. Ask support to write the name another way.`;
      case "signer":
        return inSetting("Signer");
      case "amount":
        return `${cant} the Money format setting. Ask support to write the format another way there, such as €1,234.56 or PLN 1,234.56.`;
      case "statement":
        return inSetting(program.programName?.includes(character) ? "Program name" : "Legal name");
      default:
        return CALL_SUPPORT;
    }
  }

  switch (problem.field) {
    case "items":
    case "purpose":
    case "attendees":
      return `The text in ${LABELS[problem.field]} doesn't fit on the form's ${problem.lines} lines. Shorten it, or use fewer line breaks.`;
    case "vendor":
      return "The vendor's name doesn't fit on the form's Purchased From line. Ask support to shorten it.";
    case "signer":
      return "The Signer setting doesn't fit on the form's signature line. Ask support to shorten it there.";
    case "amount":
      return "An amount in the Money format setting doesn't fit on the form. Ask support to write the format a shorter way there, such as €1,234.56.";
    case "statement":
      return "The Program name and Legal name settings together don't fit on the form. Ask support to shorten one of them there.";
    default:
      return CALL_SUPPORT;
  }
}

/** For the dates and the bank's text, which the plan writes so that they print. */
const CALL_SUPPORT = "The form can't be made. Call support.";
