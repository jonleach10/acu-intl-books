// The Missing Receipt Form (MDR): the organisation's missing-receipt form, filled in by the program (the command line
// gives its legal name alone) for a bank row up to a limit that has no receipt. The template is a flat
// one-page PDF with no form fields, so the text is printed onto it at fixed positions, measured from the template; the
// form itself, its labels and its rules, is left as it is. All here is pure:
// buildMdrPdf only builds bytes. form-plan.ts works out a form's values from a bank line; record.ts uploads the
// command line's.

import { extname } from "node:path";
import { PDFDocument, StandardFontEmbedder, StandardFonts, rgb } from "pdf-lib";
import { type CalendarDate, compareDates, formatDate, MONTH_NAMES, tryParseDate } from "../../shared/dates";
import { makersLegalName } from "../../shared/legal-name";
import { formatMoney, tryParseMoney } from "../../shared/money";
import { madeByNames, type Program } from "../../shared/program";
import { formatDateFor, formatMoneyFor } from "../../shared/program-format";
import { parseMonthTab } from "../../shared/tabs";

/** The Details note a filed form adds to its row, after any text already there. */
export const MDR_NOTE = "Missing Receipt Form";

/** An example of the largest amount a spec's form may be for. A program's own limit is in its Settings (form-plan.ts). */
const LIMIT_CENTS = 10000;

export type PaidBy = "cash" | "card" | "transfer";

/** What a form says, and the payment it is for. */
export interface FormValues {
  /** The cleaned vendor name, used in the file name. */
  vendor: string;
  /** The vendor as the bank shows it, printed after the name in Purchased From; null prints the name alone. */
  bankText: string | null;
  /** The bank and sheet date: the file name and the row. */
  date: CalendarDate;
  /** The day of the purchase, printed as the Date of Transaction. */
  purchaseDate: CalendarDate;
  amountCents: number;
  /** For the form's reading: the form itself has no place for it. */
  paidBy: PaidBy;
  /** The row a person named, kept in the PDF's subject. */
  target?: { tab: string; row: number };
  items: string;
  purpose: string;
  /** May be empty (the form asks for attendees for meals only); newlines start new lines. */
  attendees: string;
  signer: string;
  signedOn: CalendarDate;
}

/** The command line's spec file. */
export interface MdrSpec extends FormValues {
  kind: "missing-receipt-form";
  bankText: string;
  target: { tab: string; row: number };
  /** The blank form (.pdf): absolute, or relative to the spec file's folder. */
  template: string;
  /** The signature image (.png, .jpg or .jpeg): absolute, or relative to the spec file's folder. */
  signature: string;
}

/** Who fills a form in, and on which day. */
export interface FormMaker {
  program: Pick<Program, "programName" | "legalName" | "moneyFormat" | "dateFormat">;
  day: CalendarDate;
}

/**
 * Whether a bank line still has the form's amount and date. A form stands for exactly one payment, so it goes on no line
 * that has moved or changed since.
 */
export function lineFitsForm(
  line: { amountCents: number; date: CalendarDate | null },
  form: { amountCents: number; date: CalendarDate },
): boolean {
  return line.amountCents === form.amountCents && line.date !== null && compareDates(line.date, form.date) === 0;
}

/** "November 6th, 2026". */
export function ordinalDate({ year, month, day }: CalendarDate): string {
  const teen = day % 100 >= 11 && day % 100 <= 13;
  const suffix = teen ? "th" : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[day % 10] ?? "th");
  return `${MONTH_NAMES[month - 1]} ${day}${suffix}, ${year}`;
}

/** Checks a missing-receipt-form spec and throws naming the field. */
export function parseMdrSpec(raw: unknown): MdrSpec {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("spec: expected an object");
  const o = raw as Record<string, unknown>;
  const fail = (field: string, why: string): never => {
    throw new Error(`spec: ${field} ${why}`);
  };
  const text = (field: string): string => {
    const v = o[field];
    return typeof v === "string" && v.trim() !== "" ? v.trim() : fail(field, "must be a non-empty string");
  };
  const date = (field: string): CalendarDate => {
    const v = o[field];
    return (
      (typeof v === "string" ? tryParseDate(v) : null) ??
      fail(field, `${JSON.stringify(v)} must be a real date like 17.03.2026`)
    );
  };
  const path = (field: string, exts: readonly string[]): string => {
    const v = o[field];
    if (typeof v !== "string" || !exts.includes(extname(v).toLowerCase()))
      fail(field, `${JSON.stringify(v)} must be a ${exts.join(", ")} file`);
    return v as string;
  };

  if (o.kind !== "missing-receipt-form") fail("kind", 'must be "missing-receipt-form"');
  const vendor = o.vendor;
  if (typeof vendor !== "string" || vendor.trim() === "" || vendor.includes("/") || vendor.includes("_")) {
    fail("vendor", 'must be a non-empty name without "/" or "_"');
  }
  const cents = typeof o.amount === "string" ? tryParseMoney(o.amount) : null;
  if (cents === null || cents <= 0 || cents > LIMIT_CENTS) {
    fail(
      "amount",
      `${JSON.stringify(o.amount)} must be a positive amount of ${formatMoney(LIMIT_CENTS)} or less, like €38.27`,
    );
  }
  if (o.paidBy !== "cash" && o.paidBy !== "card" && o.paidBy !== "transfer")
    fail("paidBy", 'must be "cash", "card" or "transfer"');

  const t = o.target;
  if (typeof t !== "object" || t === null || Array.isArray(t))
    fail("target", "must be an object with tab and row: a form is always for one row");
  const { tab, row } = t as Record<string, unknown>;
  if (typeof tab !== "string" || parseMonthTab(tab) === null)
    fail("target.tab", `${JSON.stringify(tab)} is not a month tab like "(3) March 2026"`);
  if (typeof row !== "number" || !Number.isInteger(row) || row < 1)
    fail("target.row", "must be a row number as the sheet shows it");

  if (o.attendees !== undefined && typeof o.attendees !== "string")
    fail("attendees", "must be a string (it may be empty)");

  return {
    kind: "missing-receipt-form",
    vendor: (vendor as string).trim(),
    bankText: text("bankText"),
    date: date("date"),
    purchaseDate: date("purchaseDate"),
    amountCents: cents!,
    paidBy: o.paidBy as MdrSpec["paidBy"],
    target: { tab: tab as string, row: row as number },
    items: text("items"),
    purpose: text("purpose"),
    attendees: ((o.attendees as string | undefined) ?? "").trim(),
    signer: text("signer"),
    signedOn: date("signedOn"),
    template: path("template", [".pdf"]),
    signature: path("signature", [".png", ".jpg", ".jpeg"]),
  };
}

export interface LayoutOptions {
  /** The width of a text at a font size. */
  measure: (text: string, size: number) => number;
  width: number;
  /** How many lines there are. */
  lines: number;
  /** Font sizes to try, largest first. */
  sizes: readonly number[];
}

/**
 * The text's lines at the largest size where it fits: wrapped at spaces, a new line at each newline (blank
 * lines dropped), every line within the width. Null when it does not fit even at the smallest size.
 */
export function layoutText(text: string, opts: LayoutOptions): { size: number; lines: string[] } | null {
  const paragraphs = text
    .split(/\r?\n/)
    .map((p) => p.split(/\s+/).filter((w) => w !== ""))
    .filter((words) => words.length > 0);
  for (const size of opts.sizes) {
    const lines: string[] = [];
    for (const words of paragraphs) {
      let current = "";
      for (const word of words) {
        const tryLine = current === "" ? word : `${current} ${word}`;
        if (current !== "" && opts.measure(tryLine, size) > opts.width) {
          lines.push(current);
          current = word;
        } else {
          current = tryLine;
        }
      }
      lines.push(current);
    }
    if (lines.length <= opts.lines && lines.every((l) => opts.measure(l, size) <= opts.width)) return { size, lines };
  }
  return null;
}

// Where the template's lines are, in its page coordinates (measured on the blank form and
// checked by rendering). The page is US Letter, 612 x 792, with its MediaBox origin at (-11.96, 11.99).
// Each rule is 0.96 thick; `y` is its bottom edge. The signature and date rules are drawn under a shift of
// (-1.85, -12.92), already applied here.
const PAGE = { width: 612, height: 792 };
const RULE = 0.96;
const FIELD_X = 118;
const FIELD_RIGHT = 575.5;
const LAYOUT = {
  transactionDate: { x: FIELD_X, right: 216, y: 688.92 },
  amount: { x: 323.5, right: 421.5, y: 688.92 },
  purchasedFrom: { x: FIELD_X, right: FIELD_RIGHT, y: 655.68 },
  items: { x: FIELD_X, right: FIELD_RIGHT, ys: [622.44, 589.2, 555.96] },
  purpose: { x: FIELD_X, right: FIELD_RIGHT, ys: [522.72, 489.48, 456.24] },
  attendees: { x: FIELD_X, right: FIELD_RIGHT, ys: [423, 389.76, 356.52] },
  signature: { x: 20, maxWidth: 190, maxHeight: 44, y: 283.12 },
  signerName: { x: 235, right: 419, y: 283.12, size: 10 },
  signedOn: { x: 476, right: 574, y: 283.12 },
  // Small print with no rule under it, in the empty strip between two of the form's labels: the one above
  // ends at 261, and the one below starts at 158. In line with both.
  statement: { x: 11.4, right: FIELD_RIGHT, baselines: [232, 222, 212] },
} as const;
/** The baseline sits this far above the top of its rule. */
const LIFT = 3;
const SIZES = [11, 10, 9, 8] as const;
const INK = rgb(0.08, 0.08, 0.08);

/** What is printed on a form, by the name an error gives it. */
export type FormField =
  | "purchaseDate"
  | "amount"
  | "vendor"
  | "bankText"
  | "items"
  | "purpose"
  | "attendees"
  | "signer"
  | "signedOn"
  | "statement";

/** Why a form can't be printed: a character its font hasn't got, or a text with more than its lines hold. */
export type FormProblem =
  | { why: "character"; field: FormField; character: string }
  | {
      why: "room";
      /** `vendor` for Purchased From, bank text and all. */
      field: Exclude<FormField, "bankText">;
      lines: number;
      smallest: number;
    };

/** One text and its place on the form. */
interface Printed {
  field: Exclude<FormField, "bankText">;
  text: string;
  x: number;
  right: number;
  baselines: readonly number[];
  sizes: readonly number[];
}

/** What the form says in Purchased From. */
export function purchasedFrom({ vendor, bankText }: Pick<FormValues, "vendor" | "bankText">): string {
  return bankText === null ? vendor : `${vendor} (${bankText})`;
}

/** Every text of the form, in the order it is printed. */
function printedTexts(form: FormValues, maker?: FormMaker): Printed[] {
  const onRules = (
    field: Printed["field"],
    text: string,
    at: { x: number; right: number; y?: number; ys?: readonly number[] },
    sizes: readonly number[] = SIZES,
  ): Printed => {
    const baselines = (at.ys ?? [at.y!]).map((y) => y + RULE + LIFT);
    return { field, text, x: at.x, right: at.right, baselines, sizes };
  };
  const amount = maker ? formatMoneyFor(maker.program, form.amountCents) : formatMoney(form.amountCents);
  const from = purchasedFrom(form);
  return [
    onRules("purchaseDate", ordinalDate(form.purchaseDate), LAYOUT.transactionDate),
    onRules("amount", amount, LAYOUT.amount),
    onRules("vendor", from, LAYOUT.purchasedFrom),
    onRules("items", form.items, LAYOUT.items),
    onRules("purpose", form.purpose, LAYOUT.purpose),
    ...(form.attendees === "" ? [] : [onRules("attendees", form.attendees, LAYOUT.attendees)]),
    onRules("signer", form.signer, LAYOUT.signerName, [LAYOUT.signerName.size, 9, 8]),
    onRules("signedOn", ordinalDate(form.signedOn), LAYOUT.signedOn),
    ...(maker ? [{ field: "statement" as const, text: statement(maker), ...LAYOUT.statement, sizes: [8, 7] }] : []),
  ];
}

/** The line that says the program filled the form in, so nobody takes it for the vendor's. */
function statement({ program, day }: FormMaker): string {
  return `Filled in by ${madeByNames(program)} on ${formatDateFor(program, day)}. Not a document from the vendor.`;
}

/** Helvetica in the PDF's WinAnsi encoding: a font embedded in a PDF, or the same one on its own. */
type FormFont = Pick<StandardFontEmbedder, "encodeText" | "widthOfTextAtSize">;

function layOut({ text, x, right, baselines, sizes }: Printed, font: FormFont): ReturnType<typeof layoutText> {
  const measure = (t: string, size: number): number => font.widthOfTextAtSize(t, size);
  return layoutText(text, { measure, width: right - x, lines: baselines.length, sizes });
}

/** The first thing that stops the form being printed, by the builder's own rules but without a PDF; null when nothing does. */
export function formProblem(form: FormValues, maker?: FormMaker): FormProblem | null {
  const helvetica = StandardFonts.Helvetica as string as Parameters<typeof StandardFontEmbedder.for>[0];
  return problemIn(form, printedTexts(form, maker), StandardFontEmbedder.for(helvetica));
}

function problemIn(form: FormValues, texts: readonly Printed[], font: FormFont): FormProblem | null {
  for (const { field, text } of texts) {
    const character = unprintable(text, font);
    if (character === null) continue;
    const inBankText = field === "vendor" && !form.vendor.includes(character);
    return { why: "character", field: inBankText ? "bankText" : field, character };
  }
  const tooLong = texts.find((t) => layOut(t, font) === null);
  if (!tooLong) return null;
  return { why: "room", field: tooLong.field, lines: tooLong.baselines.length, smallest: tooLong.sizes.at(-1)! };
}

/**
 * The filled-in form: the template's one page with the form's fields printed on its lines and the signature
 * on the signature line, and the legal name as the PDF's author. For a FormMaker, also a line of small print that says who
 * filled it in, and money as the program writes it. Throws while there is no legal name, and naming the field when a text
 * has a character Helvetica (WinAnsi) cannot print, or does not fit on its lines even at the smallest size.
 */
export async function buildMdrPdf(
  form: FormValues,
  templateBytes: Uint8Array,
  signatureBytes: Uint8Array,
  by: FormMaker | { legalName: string },
): Promise<Uint8Array> {
  const maker = "program" in by ? by : undefined;
  const legalName = makersLegalName("program" in by ? by.program : by);
  const pdf = await PDFDocument.load(templateBytes);
  const page = pdf.getPage(0);
  const { width, height } = page.getSize();
  if (pdf.getPageCount() !== 1 || Math.abs(width - PAGE.width) > 1 || Math.abs(height - PAGE.height) > 1) {
    throw new Error(
      `template: expected the organisation's one-page missing-receipt form (${PAGE.width} x ${PAGE.height} points), found ${pdf.getPageCount()} pages, the first ${Math.round(width)} x ${Math.round(height)}`,
    );
  }
  const day = maker ? formatDateFor(maker.program, form.date) : formatDate(form.date);
  pdf.setTitle(`Missing Receipt Form - ${form.vendor} - ${day}`);
  pdf.setAuthor(legalName);
  if (form.target) pdf.setSubject(`${form.target.tab}, row ${form.target.row}`);
  const font = await pdf.embedFont(StandardFonts.Helvetica);

  const texts = printedTexts(form, maker);
  const problem = problemIn(form, texts, font);
  if (problem !== null) throw new Error(problemText(problem, form));

  for (const text of texts) {
    if (text.field === "signer") {
      const image = await embedSignature(pdf, signatureBytes);
      const { x, y, maxWidth, maxHeight } = LAYOUT.signature;
      const scale = Math.min(maxWidth / image.width, maxHeight / image.height);
      page.drawImage(image, { x, y: y + RULE + 0.5, width: image.width * scale, height: image.height * scale });
    }
    const { size, lines } = layOut(text, font)!;
    lines.forEach((line, i) => page.drawText(line, { x: text.x, y: text.baselines[i]!, size, font, color: INK }));
  }

  return pdf.save();
}

function problemText(problem: FormProblem, form: FormValues): string {
  if (problem.why === "character") {
    return `spec: ${problem.field} has ${JSON.stringify(problem.character)}, which the form's font (Helvetica, WinAnsi) cannot print: write it another way`;
  }
  const field = problem.field === "vendor" && form.bankText !== null ? "vendor and bankText" : problem.field;
  const room = problem.lines === 1 ? "its line" : `its ${problem.lines} lines`;
  return `spec: ${field} does not fit on ${room} of the form even at ${problem.smallest} pt: shorten it`;
}

/** The first character Helvetica's WinAnsi encoding has no code for; null when it prints them all. */
function unprintable(text: string, font: FormFont): string | null {
  const printable = (s: string): boolean => {
    try {
      font.encodeText(s);
      return true;
    } catch {
      return false;
    }
  };
  if (printable(text.replace(/\r?\n/g, " "))) return null;
  return [...text].find((ch) => ch !== "\n" && ch !== "\r" && !printable(ch)) ?? "?";
}

/** Whether the picture can go on a form: a PNG or a JPEG that opens. */
export async function canSignWith(picture: Uint8Array): Promise<boolean> {
  try {
    await embedSignature(await PDFDocument.create(), picture);
    return true;
  } catch {
    return false;
  }
}

async function embedSignature(pdf: PDFDocument, bytes: Uint8Array) {
  const isPng = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isJpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8;
  if (isPng) return pdf.embedPng(bytes);
  if (isJpeg) return pdf.embedJpg(bytes);
  throw new Error("signature: the file is not a PNG or JPEG image");
}
