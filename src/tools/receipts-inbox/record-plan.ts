// What a labelled record would be, pure: an order record for a bank line, a cash payment record for a Cash line or typed
// cash details, or why there can't be one. Nothing here writes, files or sends. The plan is what `buildRecordPdf` takes,
// and the payment it belongs to as a value for a later writer: no words, and no line of the cover, hold a row number.

import type { CashLine } from "../../shared/cash-book/read";
import { type CalendarDate, compareDates, MONTH_NAMES } from "../../shared/dates";
import { hasLegalName } from "../../shared/legal-name";
import { tryParseMoney } from "../../shared/money";
import { formatMoneyFor } from "../../shared/program-format";
import { parseMonthTab } from "../../shared/tabs";
import { vendorNameProblem } from "../../shared/vendor-name";
import type { AttachmentCheck, CheckedAttachment } from "./attachments";
import { type CoverSpec, coverLines, type RecordProgram } from "./record";
import type { InboxSheetRow } from "./rows";
import { cleanLines } from "./typed-lines";

/** The payment a record is for. */
export type RecordPayment =
  | {
      from: "bank-line";
      line: InboxSheetRow;
      /** The bank's sign says it is money in. The sheet's amounts are positive, so the row alone can't always tell. */
      moneyIn: boolean;
      /** How the bank's booking says it was paid; null when there is no booking, or it doesn't say. */
      bookingPaidBy: "card" | "transfer" | null;
    }
  | { from: "cash-line"; line: CashLine }
  | { from: "cash-details"; vendor: string; amountCents: number; date: CalendarDate };

export interface RecordRequest {
  kind: "order-record" | "cash-payment";
  payment: RecordPayment;
  /** The admin's pick, used only for a bank line whose booking doesn't say. */
  pickedPaidBy?: "card" | "transfer";
  /** What the admin typed for the cover. */
  lines: readonly string[];
  /** What checkAttachments found for the files given. */
  attachments: AttachmentCheck;
  today: CalendarDate;
  program: RecordProgram;
}

/** The line a record belongs to: for the writer, never for the admin. */
export type BelongsTo =
  | { on: "bank-line"; tab: string; /** 0-based, as InboxSheetRow has it. */ rowIndex: number }
  | { on: "cash-line"; /** 1-based, as CashLine has it. */ row: number }
  | { on: "no-line" };

export type RecordPlan =
  | {
      ok: true;
      spec: CoverSpec;
      belongsTo: BelongsTo;
      attachments: CheckedAttachment[];
      /** Sentences for the admin to read before the record is made. */
      warnings: string[];
    }
  | { ok: false; why: string };

/** The same request gives a deep-equal plan, so it can be planned again at confirm and compared with the preview's. */
export function planRecord(request: RecordRequest): RecordPlan {
  const { payment, today } = request;
  const refuse = (why: string): RecordPlan => ({ ok: false, why });

  const kind = payment.from === "bank-line" ? "order-record" : "cash-payment";
  if (request.kind !== kind) {
    return refuse(
      kind === "order-record"
        ? "A bank line takes an order record, not a cash payment record."
        : "A cash payment takes a cash payment record, not an order record.",
    );
  }

  const paid = payment.from === "cash-details" ? payment : payment.line;
  const noRecord = whyNoRecord(payment);
  if (noRecord !== null) return refuse(noRecord);
  if (paid.date === null) return refuse("The date can't be read. Correct it in the sheet first.");
  if (compareDates(paid.date, today) > 0) return refuse("The date can't be after today.");
  if (!hasLegalName(request.program)) return refuse("The Legal name setting is empty. Ask support to fill it in.");

  const vendorName = cleanLines([paid.vendor], { asOneLine: true });
  if (!vendorName.ok) {
    return refuse(
      `The lines of the vendor's name together read as ${BANK_DETAILS}. Write the name without them${inSheetFirst(payment)}.`,
    );
  }
  const vendor = vendorName.lines.join(" ");
  const vendorProblem = vendorNameProblem(vendor);
  if (vendorProblem !== null) return refuse(vendorProblem);

  const paidBy = payment.from === "bank-line" ? (payment.bookingPaidBy ?? request.pickedPaidBy) : "cash";
  if (paidBy === undefined) return refuse("Select how it was paid.");

  const { attachments, refused, warnings } = request.attachments;
  if (refused.length > 0) return refuse(refused.map((r) => r.sentence).join(" "));
  if (kind === "order-record" && attachments.length === 0) {
    return refuse("An order record needs at least one screenshot of the order.");
  }

  const typed = cleanLines(request.lines);
  if (!typed.ok) {
    const lines = `Lines ${typed.from} ${typed.to === typed.from + 1 ? "and" : "to"} ${typed.to}`;
    return refuse(
      `${lines} together read as ${BANK_DETAILS}. Take those out. If they are other numbers, put a word between them.`,
    );
  }
  const spec: CoverSpec = {
    kind,
    vendor,
    date: paid.date,
    amountCents: amountOf(payment),
    paidBy,
    month: monthOf(payment, paid.date),
    lines: typed.lines,
  };
  const cantPrint = whyCantPrint(spec, request);
  if (cantPrint !== null) return refuse(cantPrint);

  return {
    ok: true,
    spec,
    belongsTo: belongsTo(payment),
    attachments: [...attachments],
    warnings: [
      ...(vendorName.leftOut || typed.leftOut ? ["Bank details were left out of the record's text."] : []),
      ...warnings.map((w) => w.sentence),
    ],
  };
}

/** What a text that can't stay is said to read as. */
export const BANK_DETAILS = "bank details, such as an account or card number";

/** Where a vendor's name is changed: in the sheet, unless it was typed for this record. */
function inSheetFirst(payment: RecordPayment): string {
  return payment.from === "cash-details" ? "" : " in the sheet first";
}

/** Why this payment takes no record at all, whatever else is asked; null when it can have one. */
function whyNoRecord(payment: RecordPayment): string | null {
  // By what it is, not by what it isn't: a kind of Cash line added later takes no record until it is one of these.
  if (payment.from === "cash-line" && payment.line.kind !== "payment") {
    return "This Cash line isn't a payment, so it takes no record.";
  }
  if (payment.from === "bank-line" && (payment.moneyIn || showsMoneyIn(payment.line))) {
    return "This is money in. A record is only for a payment out.";
  }
  if (payment.from === "bank-line" && tryParseMoney(payment.line.amountText) === null) {
    return "The amount can't be read. Correct it in the sheet first.";
  }
  const cents = amountOf(payment);
  if (!Number.isSafeInteger(cents) || cents <= 0) return "The amount must be more than zero.";
  if (payment.from !== "cash-details" && payment.line.hasReceipt) {
    // hasReceipt says only that the cell isn't empty.
    return payment.line.receiptFileId !== null
      ? "This payment has a receipt already."
      : "The Receipt cell isn't empty, but it holds no receipt file, such as when the line is marked N/A. If this payment needs a record, clear the cell in the sheet first.";
  }
  return null;
}

/** Money in as the sheet shows it: "+€30.00", or "plus €5.00" as a person types it. */
export function showsMoneyIn(line: InboxSheetRow): boolean {
  return line.targetOnly === "money-in" || /^\s*(?:\+|plus\b)/i.test(line.amountText);
}

/** The payment's cents. A bank line's amountCents has lost its sign, so an amount shown below 0 counts as none. */
function amountOf(payment: RecordPayment): number {
  if (payment.from === "cash-details") return payment.amountCents;
  if (payment.from === "cash-line") return payment.line.cents;
  return (tryParseMoney(payment.line.amountText) ?? 0) < 0 ? 0 : payment.line.amountCents;
}

/** "December 2026": a bank line's by its tab, which is where the admin finds it; a cash payment's by its date. */
function monthOf(payment: RecordPayment, date: CalendarDate): string {
  const { year, month } = (payment.from === "bank-line" ? parseMonthTab(payment.line.tab) : null) ?? date;
  return `${MONTH_NAMES[month - 1]} ${year}`;
}

function belongsTo(payment: RecordPayment): BelongsTo {
  if (payment.from === "bank-line") {
    return { on: "bank-line", tab: payment.line.tab, rowIndex: payment.line.rowIndex };
  }
  return payment.from === "cash-line" ? { on: "cash-line", row: payment.line.row } : { on: "no-line" };
}

/** Why the cover can't be printed: a character the font hasn't got, where it is and where to change it; null when it can. */
function whyCantPrint(spec: CoverSpec, { payment, today, program }: RecordRequest): string | null {
  const c = coverLines(spec, today, program)
    .flatMap((l) => [...l.text])
    .find((char) => !PRINTABLE.test(char));
  if (c === undefined) return null;

  const places: [text: string, fix: string][] = [
    [spec.vendor, `which is in the vendor's name. Write the name another way${inSheetFirst(payment)}.`],
    [spec.lines.join("\n"), "which is in the lines you typed. Write it another way."],
    [
      formatMoneyFor(program, spec.amountCents),
      "which is in the Money format setting. Ask support to write the format another way there, such as €1,234.56 or PLN 1,234.56.",
    ],
    [program.programName ?? "", "which is in the Program name setting. Ask support to write it another way there."],
    [program.legalName, "which is in the Legal name setting. Ask support to write it another way there."],
  ];
  const fix = places.find(([text]) => text.includes(c))?.[1] ?? "so it can't be made. Call support.";
  // The vendor and the lines hold plain spaces only, but a setting can hold a narrow one, which nobody can see in quotes.
  return `The record can't print ${/\s/.test(c) ? "a special space" : `"${c}"`}, ${fix}`;
}

/** The characters the record's font (Helvetica, in pdf-lib's WinAnsi encoding) can print: the builder throws on others. */
const PRINTABLE = /^[ -~\u00A0-\u00FFŒœŠšŸŽžƒˆ˜–—‘’‚“”„†‡•…‰‹›€™]$/u;
