// A Missing Receipt Form made for one bank line and filed there in one click: the form is filled in and signed, its PDF goes
// into the line's month folder, the line gets the chip and "Missing Receipt Form" after its Details, and its Missing Receipt
// item is closed. The app reaches this through forms.ts alone, and `fileForm` by its one route: a one-way door, which a
// test holds.
//
// 1. `prepareForms` gives each line's card, before anything is typed. It only reads.
// 2. `previewForm` gives the PDF and what a click would do. It only reads.
// 3. `checkForm` is that click's check: it looks and plans again, and names each cell the write rests on for the overwrite
//    only the app may build.
// 4. `fileForm` looks once more at the line, the limit and the signature, and then writes. All of it is one Change.
//
// - The cells, the folder and the name are the ones the command line's `record` and `file` give a form. The file says beside
//   that what it is and what it reads (stored-scan.ts).
// - The line is found by its key, never by a row number, and the write path compares it again in the read just before it
//   writes. A line that has a receipt by then is left alone. An old N/A of a run's (`isOldMark`) and its note give way to the
//   form in one write, as they do to a receipt filed by hand, and undo puts both back.
// - The order is: the form, the line, the item. A write that stops leaves at most a form in the month's folder that no line
//   has. The answer names the folder, and undo moves the form to Duplicates, also later and whatever the line shows by then.
//   Asking again makes another form beside it and files that: the first can still be undone.
// - The signature's picture goes into the PDF alone. It is never uploaded by itself, and no message or log row has it.

import { createHash } from "node:crypto";
import { scrubBankIds } from "../../shared/bank-ids";
import { monthFolderPath } from "../../shared/config";
import { type CalendarDate, formatDate, MONTH_NAMES } from "../../shared/dates";
import { FileTooLargeError } from "../../shared/drive-bytes";
import type { YearSheet } from "../../shared/finance-sheets/open";
import type { DriveFile } from "../../shared/google/drive";
import { refusedByGoogle, unlessGone } from "../../shared/google-errors";
import { fingerprintOf, formatKey, type ItemKey, parseBankLineKey } from "../../shared/items/key";
import {
  addedNow,
  isTypedIn,
  type ItemLine,
  LINE_TWICE,
  type LineToWrite,
  newestByKey,
  newLine,
  stateOf,
  type StoredLine,
  TYPED_IN_ITS_LINE,
} from "../../shared/items/line";
import { ItemReader, ItemStore } from "../../shared/items/store";
import { formatMoney } from "../../shared/money";
import { rowWords } from "../../shared/no-row/rows";
import { moneyInTeller, readRecord } from "../../shared/payment-side";
import type { VendorNames } from "../../shared/reading/free/vendors";
import { localIso } from "../../shared/run-lock/record";
import { parseMonthTab } from "../../shared/tabs";
import { resolveNames } from "../amazon-receipts/naming";
import { appendedDetails, writeSheetUpdates } from "../amazon-receipts/sheet-writes";
import { filesIn } from "../amazon-receipts/upload";
import { isCalled } from "./bank-side";
import { type ByHandBy, type ByHandWrites, monthFolder, OneChange, type SeenAt, seenIn } from "./by-hand";
import {
  type ByHandOn,
  type ByHandYear,
  cellsOf,
  type FoundLine,
  type LineName,
  lineSeen,
  linesOf,
  type LookPorts,
  readOnce,
} from "./by-hand-look";
import {
  findBooking,
  type FormBooking,
  type FormRequest,
  type NotPlanned,
  planForm,
  planUntyped,
  type UntypedForm,
} from "./form-plan";
import { buildMdrPdf, canSignWith, type FormValues, MDR_NOTE } from "./mdr";
import { showsMoneyIn } from "./record-plan";
import { newestYear } from "./receipt-look";
import { type InboxSheetRow, readInboxRows } from "./rows";
import { nameOnRow } from "./run";
import { changesTo, contentMark, NOTHING_STORED, type RecordKind } from "./stored-scan";

/** Where forms are made and filed. */
export interface FormOn extends Pick<ByHandOn, "tool" | "drive" | "program"> {
  years: readonly ByHandYear[];
  /** The signature's picture on this Mac; null when none is installed. Asked again right before a form is filed. */
  signature: () => Promise<Uint8Array | null>;
  /** The bank's bookings that may be this line's, from its kept exports; none when there are none. */
  bookings: (line: InboxSheetRow) => Promise<readonly FormBooking[]>;
  /** The vendor rules, which know the bank's names of a vendor. Asked only for a line with a booking. */
  rules: () => Promise<readonly VendorNames[]>;
}

/** What the admin asks: a form for this line, with what they typed and picked. */
export interface FormAsk {
  line: LineName;
  typed: FormRequest["typed"];
}

/** What a click would do. */
export interface FormOffer {
  /** "Files to: Example Bakery, 20.10.2026, €14.00, October". */
  filesTo: string;
  /** The month's folder, and the form's name in it: one that the folder has already gets a number. */
  goesTo: { folder: string; name: string };
  /** Sentences for the admin to read before the form is made. */
  warnings: string[];
  /** As the plan has it (form-plan.ts): that it goes in the place of an old N/A. */
  replaces: string | null;
  /** Stands for what was seen: the click sends it back. */
  mark: string;
}

/** A line's form before anything is typed, with `mark` as FormOffer's. */
export type PreparedForm = (UntypedForm & { mark: string }) | NoForm;

type NoForm = NotPlanned;

/** A bank line as it is now, and the bank's booking of it: all that a form's fixed fields come from. */
export interface FormLine extends Pick<FormRequest, "moneyIn" | "booking" | "isIts"> {
  line: FoundLine;
  /** `moneyIn` of this line as it is by then, on the import record that was read. */
  sideOf: (line: FoundLine) => FormLine["moneyIn"];
  /** Of the line, its side, its booking, the settings a form shows and the day: not of what the admin types. */
  mark: string;
}

/** A form with all that files it: a caller hands it from the check to the write, and reads only its warnings. */
export interface WorkedForm {
  ask: FormAsk;
  at: FormLine;
  form: FormValues;
  /** As FormOffer's. */
  warnings: string[];
  /** The blank form's PDF. */
  blank: Uint8Array;
  /** Stands for the blank form and the signature it was made with. */
  papers: string;
}

export type CheckedForm =
  | { ok: true; go: WorkedForm; seen: SeenAt[] }
  /** `changed`: something isn't as the admin saw it. */
  | (NoForm & { changed: boolean });

export type FiledForm =
  | {
      is: "done";
      /** The Change to undo. */
      change: string;
      goesTo: FormOffer["goesTo"];
      /** What isn't in, though the form is filed. `error` is for support's log alone. */
      missed: string | null;
      error: unknown;
    }
  /** It stopped half way: what is in and what isn't, each a sentence. */
  | { is: "part"; done: string[]; left: string[]; change: string | null; error: unknown }
  /** Nothing was written. `changed` as for the check. */
  | { is: "refused"; why: string; changed: boolean }
  /** Its month has no folder yet, and the lock to make it under is held. Nothing was written. */
  | { is: "locked"; why: string };

/** `overwrite` is made of the check's `seen`. */
export type FormBy = Omit<ByHandBy, "mergePdfs">;

export const FORM_SAYS = {
  changed: "Something about this bank line changed since you looked. Read the page again.",
  papersChanged:
    "The blank form or the signature on this Mac changed since you looked. Read the page again, and look at the preview.",
  lineGone: "That bank line has changed in the finance sheet, or is gone. Read the page again.",
  noSignature: "The signature isn't installed on this Mac. Ask support to install it.",
  badSignature: "The signature on this Mac can't be used. Ask support to install it again.",
  noBlankForm: "The Blank form setting names a file that can't be opened. Ask support to correct it.",
  badBlankForm: "The file in the Blank form setting can't be filled in as the form. Ask support to correct it.",
  detailsHeld:
    'The Details of that bank line hold a link or a formula, so "Missing Receipt Form" can\'t be added after them. Ask support to change them.',
} as const;

const PDF = "application/pdf";
/** A blank form is one page. */
const MAX_BLANK_FORM = 5_000_000;
const MISSING_RECEIPT = 1;
const FORM: RecordKind = "missing-receipt-form";
/** The log's Why. */
const WHY = "The admin made and filed a Missing Receipt Form";
/** How its item ended, as the list shows it. */
const HOW = "The admin made a Missing Receipt Form";

const no = (why: string): NoForm => ({ ok: false, why });

/** Each open finance sheet by its year, for FormOn. One that isn't listed by year has its newest month tab's. */
export function openYears(ports: Pick<LookPorts, "openSheets" | "now">, sheets: readonly YearSheet[]) {
  return Promise.all(
    sheets.map(async ({ year, target }): Promise<ByHandYear> => {
      const its = year ?? newestYear(await (await ports.openSheets(target)).listTabs());
      return { year: its ?? ports.now().getFullYear(), sheet: target };
    }),
  );
}

/** The line, with all that a form's fixed fields come from; null when it isn't there any more. It only reads. */
async function lineForForm(ports: LookPorts, on: FormOn, name: LineName): Promise<FormLine | null> {
  const line = await findLine(ports, on, name);
  if (line === null) return null;
  const [sideOf, bookings] = await Promise.all([sideTeller(ports, on, line), on.bookings(line.row)]);
  const moneyIn = sideOf(line);
  const booking = findBooking(bookings, line.row);
  const isIts = booking !== null && (await isBookingOf(on, line, booking));
  const { programName, legalName, moneyFormat, dateFormat, signer, attendeeTerms, blankForm } = on.program;
  const mark = fingerprintOf([
    lineSeen(line, true),
    JSON.stringify([moneyIn, isIts]),
    JSON.stringify(booking && [booking.amountCents, booking.kind, booking.counterparty, booking.purchasedAt?.date]),
    JSON.stringify([programName, legalName, moneyFormat, dateFormat, signer, attendeeTerms, blankForm]),
    formatDate(dayOf(ports)),
  ]);
  return { line, moneyIn, sideOf, booking, isIts, mark };
}

/**
 * Tells money in from a payment out as filing a receipt on the line does (sheet-lines.ts): by the import record, else by the
 * line's look.
 */
async function sideTeller(ports: LookPorts, on: FormOn, { year }: FoundLine): Promise<FormLine["sideOf"]> {
  const sheets = await ports.openSheets(year.sheet);
  const record = await readRecord(sheets, await sheets.listTabs(), () => ports.openSheets(on.tool));
  const byRecord = moneyInTeller(record === null || record === "unreadable" ? [] : record);
  const byLook = moneyInTeller([]);
  return ({ row }) => {
    const sided = { ...row, showsIn: showsMoneyIn(row) };
    return byRecord(sided) ?? byLook(sided);
  };
}

/**
 * Whether the one booking of the line's date and amount is surely the line's: the bank's name for who was paid starts with
 * the vendor, or a vendor rule knows it. An export may lack the line's own booking and have another payment's of that day and
 * amount. Of two lines that share those, one booking says nothing.
 */
async function isBookingOf(on: FormOn, line: FoundLine, booking: FormBooking): Promise<boolean> {
  const { vendor } = line.row;
  return line.alike === 1 && isCalled(line.row, booking, [{ vendor, match: vendor }, ...(await on.rules())]);
}

/**
 * Each line's card or why it can have no form, in the order asked. One line's refusal is that line's alone. It only reads:
 * each tab once, however many lines are on it.
 */
export async function prepareForms(ports: LookPorts, on: FormOn, names: readonly LineName[]): Promise<PreparedForm[]> {
  const once = readingOnce(ports);
  let papers: ReturnType<typeof papersNow> | null = null;
  const prepare = async (name: LineName): Promise<PreparedForm> => {
    const at = await lineForForm(once, on, name);
    if (at === null) return no(FORM_SAYS.lineGone);
    const { line, moneyIn, booking, isIts } = at;
    const plan = planUntyped({ line: line.row, moneyIn, booking, isIts, today: dayOf(ports), program: on.program });
    if (!plan.ok) return plan;
    if (areDetailsHeld(line)) return no(FORM_SAYS.detailsHeld);
    const its = await (papers ??= papersNow(ports, on));
    return its.ok ? { ...plan, mark: markOf(at, its.papers) } : its;
  };
  return Promise.all(names.map(prepare));
}

/** What stands for the blank form and the signature as they are now, without fetching the form; or why there is no form. */
async function papersNow(ports: LookPorts, on: FormOn): Promise<{ ok: true; papers: string } | NoForm> {
  const signed = await signatureOn(on);
  if (!signed.ok) return signed;
  const drive = await ports.openDrive();
  const blank = await unlessGone(() => drive.getFile(on.program.blankForm!));
  if (blank === null) return no(FORM_SAYS.noBlankForm);
  // A Google document has none, and is no PDF.
  if (blank.md5Checksum === undefined) return no(FORM_SAYS.badBlankForm);
  return { ok: true, papers: papersOf(blank.md5Checksum, signed.signature) };
}

/** Ports that open each spreadsheet once, and list its tabs and read each tab once. */
function readingOnce(ports: LookPorts): LookPorts {
  const opened = new Map<string, ReturnType<LookPorts["openSheets"]>>();
  const open: LookPorts["openSheets"] = async (target) => {
    const sheets = await ports.openSheets(target);
    let listed: ReturnType<typeof sheets.listTabs> | null = null;
    const read = new Map<string, ReturnType<typeof sheets.readTabs>>();
    const tab = (title: string) => {
      const reading = read.get(title) ?? sheets.readTabs([title]);
      read.set(title, reading);
      return reading;
    };
    const { readCells } = readOnce(sheets);
    return {
      ...sheets,
      listTabs: () => (listed ??= sheets.listTabs()),
      readTabs: async (titles) => (await Promise.all(titles.map(tab))).flat(),
      readCells: (title, range) => (range === undefined ? readCells(title) : sheets.readCells(title, range)),
    };
  };
  return {
    ...ports,
    openSheets: (target) => {
      const sheets = opened.get(target.id) ?? open(target);
      opened.set(target.id, sheets);
      return sheets;
    },
  };
}

/** The filled-in form, and what a click would do with it; or why there can't be one. It writes nothing. */
export async function previewForm(
  ports: LookPorts,
  on: FormOn,
  ask: FormAsk,
): Promise<{ ok: true; pdf: Uint8Array; offer: FormOffer } | NoForm> {
  const at = await lineForForm(ports, on, ask.line);
  if (at === null) return no(FORM_SAYS.lineGone);
  const made = await makeForm(on, at, ask.typed, dayOf(ports), blankIn(ports));
  if (!made.ok) return made;
  const { filesTo, warnings, replaces, form, pdf, papers } = made;
  const goesTo = { folder: folderOf(on, at.line).at(-1)!, name: baseNameOf(form, at.line) };
  return { ok: true, pdf, offer: { filesTo, goesTo, warnings, replaces, mark: markOf(at, papers) } };
}

/** What a click sends back: the line's part first, then that of the blank form and the signature. */
const markOf = ({ mark }: FormLine, papers: string): string => `${mark}-${papers}`;

/** Looks and plans again, for the click that sent `mark`. It only reads. */
export async function checkForm(ports: LookPorts, on: FormOn, ask: FormAsk, mark: string): Promise<CheckedForm> {
  const at = await lineForForm(ports, on, ask.line);
  if (at === null) return { ...no(FORM_SAYS.lineGone), changed: true };
  const changed = at.mark !== mark.split("-")[0];
  const made = await makeForm(on, at, ask.typed, dayOf(ports), blankIn(ports));
  if (!made.ok) return { ...made, changed };
  const { form, warnings, blank, papers } = made;
  if (changed) return { ...no(FORM_SAYS.changed), changed };
  if (mark !== markOf(at, papers)) return { ...no(FORM_SAYS.papersChanged), changed: true };
  const itemReader = new ItemReader(readOnce(await ports.openSheets(on.tool)));
  const items = openItems(await itemReader.read(), itemOf(at.line));
  if (typeof items === "string") return { ...no(items), changed };
  const filing = { line: at.line, isOn: false };
  const seen = await seenIn({ itemReader }, { filing, items, plan: { note: MDR_NOTE } });
  return { ok: true, go: { ask, at, form, warnings, blank, papers }, seen };
}

/**
 * Files what was checked. It throws only while nothing is logged or written. One that stops later says what is in and what
 * isn't, and undo takes back what is.
 */
export async function fileForm(ports: ByHandWrites, on: FormOn, worked: WorkedForm, by: FormBy): Promise<FiledForm> {
  const { ask, at } = worked;
  const { program } = on;
  const refused = (why: string, changed = false): FiledForm => ({ is: "refused", why, changed });
  const change = new OneChange(ports, WHY, by.overwrite, by.folders);

  // What takes the longest to read first, so that the line, the limit and the signature are looked at last.
  const month = monthFolder(change, on, at.line.row);
  const isThere = await month.isThere;
  const whyNotMade = isThere ? null : await month.whyNotMade();
  if (whyNotMade !== null) return refused(whyNotMade);
  const drive = await change.drive();
  // There can be two folders of the month: neither may have the name yet.
  const inMonth = await filesIn(drive, await month.ids());
  const store = await ItemStore.open(ports, on.tool);
  const sheets = await ports.openSheets(at.line.year.sheet);

  const line = await findLine(ports, on, ask.line);
  if (line === null) return refused(FORM_SAYS.lineGone, true);
  const today = dayOf(ports);
  const lineNow = { ...at, line, moneyIn: at.sideOf(line) };
  const made = await makeForm(on, lineNow, ask.typed, today, async () => worked.blank);
  if (!made.ok) return refused(made.why, true);
  const { form, pdf } = made;
  const isSame =
    line.row.rowIndex === at.line.row.rowIndex &&
    lineSeen(line, true) === lineSeen(at.line, true) &&
    JSON.stringify(form) === JSON.stringify(worked.form);
  if (!isSame) return refused(FORM_SAYS.changed, true);
  if (made.papers !== worked.papers) return refused(FORM_SAYS.papersChanged, true);
  const goesTo = { folder: month.name, name: resolveNames([baseNameOf(form, line)], namesOf(inMonth))[0]! };

  const part = async (done: string[], left: string[]): Promise<FiledForm> => {
    if (!change.hasBegun) throw change.error ?? new Error("Nothing was written, and nothing says why");
    const { error } = change;
    // The log may be what failed, and then its Change can't be named either.
    return { is: "part", done, left, change: await change.changeId().catch(() => null), error };
  };

  if (!isThere) {
    try {
      const held = await month.makeUnderLock(by);
      if (held !== null) return { is: "locked", why: held };
    } catch (err) {
      change.error ??= err;
      return part([], ["The month's folder may not be there yet.", NOT_ON_LINE]);
    }
  }

  let file: DriveFile;
  const rowsBefore = ports.rowsLogged();
  try {
    const md5 = md5Of(pdf);
    file = await drive.upload({
      // The older one, as a receipt filed by hand goes to.
      folderId: (await month.ids())[0]!,
      name: goesTo.name,
      bytes: pdf,
      mimeType: PDF,
      // As `file` tags each scan it moves into a month's folder.
      appProperties: { receiptMd5: md5 },
      properties: storedOn(form, md5),
    });
  } catch (err) {
    change.error ??= err;
    // Its row is logged before it is sent, so with no row it never was.
    if (refusedByGoogle(err) || ports.rowsLogged() === rowsBefore)
      return part([], [`The form isn't in the folder "${goesTo.folder}".`, NOT_ON_LINE]);
    const unsure = `It isn't known whether the form is in the folder "${goesTo.folder}": Google didn't answer.`;
    return part([], [unsure, NOT_ON_LINE, "If it's there, Undo moves it to Duplicates."]);
  }

  const { isOn, hasNote } = await putOnLine(change, sheets, line, file, program.vendorName);
  if (isOn !== true) {
    const notOn =
      isOn === null ? "It isn't known whether the form is on the bank line: Google didn't answer." : NOT_ON_LINE;
    const noted = hasNote ? [`The bank line's Details say "${MDR_NOTE}" already.`] : [];
    // No word on Details: undo leaves them once somebody else has written on the line.
    return part(
      [`The form is in the folder "${goesTo.folder}".`, ...noted],
      [notOn, "Undo moves the form to Duplicates."],
    );
  }

  const now = ports.now();
  const offset = -now.getTimezoneOffset();
  let missed: string | null = null;
  try {
    // Read now, and not at the check: the other Mac may have labelled the item since.
    const items = openItems(await store.read(), itemOf(line));
    if (typeof items === "string") throw new Error(items);
    // A live item has no line until something is kept of it: this one is added closed, and names the Change for Reopen.
    const over = items.length > 0 ? [] : [itemLine(line, on, addedNow(now, offset))];
    const closing = { how: HOW, at: localIso(now, offset), by: { person: by.person } };
    await change.under((changeId) => store.close(items, over, closing, () => changeId()));
  } catch (err) {
    change.error ??= err;
    // The write may have landed all the same.
    missed = "The form is filed, but the Needs attention tab may not say so.";
  }
  return { is: "done", change: (await change.changeId())!, goesTo, missed, error: change.error };
}

const NOT_ON_LINE = "The form isn't on the bank line.";

function dayOf({ now }: Pick<LookPorts, "now">): CalendarDate {
  const at = now();
  return { year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate() };
}

/** The bank line where it is now; null when it isn't there, or its date or amount can't be read any more. */
async function findLine(
  ports: Pick<LookPorts, "openSheets">,
  on: Pick<FormOn, "years" | "program">,
  { year: of, key }: LineName,
): Promise<FoundLine | null> {
  const subject = parseBankLineKey(key);
  const year = on.years.find((y) => y.year === of);
  if (subject === null || year === undefined) return null;
  const sheets = await ports.openSheets(year.sheet);
  const isIts = (title: string): boolean => parseMonthTab(title) !== null && scrubBankIds(title) === subject.tab;
  const tab = (await sheets.listTabs()).find((t) => isIts(t.title));
  if (tab === undefined) return null;
  const [read] = await sheets.readTabs([tab.title]);
  const found = linesOf(year, { ...read!, sheetId: tab.sheetId }, on.program).filter((l) => l.name.key === key);
  return found.length === 1 ? found[0]! : null;
}

interface MadeForm extends Pick<WorkedForm, "form" | "blank" | "papers"> {
  ok: true;
  filesTo: string;
  warnings: string[];
  replaces: string | null;
  pdf: Uint8Array;
}

/** The form planned from the line, signed and printed; or the first thing that stops it. */
async function makeForm(
  on: FormOn,
  { line, moneyIn, booking, isIts }: Pick<FormLine, "line" | "moneyIn" | "booking" | "isIts">,
  typed: FormRequest["typed"],
  today: CalendarDate,
  blankForm: (fileId: string) => Promise<Uint8Array | null>,
): Promise<MadeForm | NoForm> {
  const { program } = on;
  const plan = planForm({ line: line.row, moneyIn, booking, isIts, typed, today, program });
  if (!plan.ok) return plan;
  if (areDetailsHeld(line)) return no(FORM_SAYS.detailsHeld);
  const signed = await signatureOn(on);
  if (!signed.ok) return signed;
  const { signature } = signed;
  const blank = await blankForm(plan.blankForm);
  if (blank === null) return no(FORM_SAYS.noBlankForm);
  const { form, filesTo, warnings, replaces } = plan;
  try {
    // The plan says that every text prints and the signature opens, so only the blank form can be wrong.
    const pdf = await buildMdrPdf(form, blank, signature, { program, day: today });
    return { ok: true, form, filesTo, warnings, replaces, blank, pdf, papers: papersOf(md5Of(blank), signature) };
  } catch {
    return no(FORM_SAYS.badBlankForm);
  }
}

/** Whether Details hold something that the form's note can't be added after. */
function areDetailsHeld(line: FoundLine): boolean {
  const { formula, links, chipUris, text } = cellsOf(line).Details.cell;
  const isHeld = formula || links.length + chipUris.length > 0;
  return isHeld && appendedDetails(text, MDR_NOTE) !== null;
}

/** The picture to sign with, or why there is none. */
async function signatureOn(on: Pick<FormOn, "signature">): Promise<{ ok: true; signature: Uint8Array } | NoForm> {
  const signature = await on.signature();
  if (signature === null) return no(FORM_SAYS.noSignature);
  return (await canSignWith(signature)) ? { ok: true, signature } : no(FORM_SAYS.badSignature);
}
const md5Of = (bytes: Uint8Array): string => createHash("md5").update(bytes).digest("hex");

const papersOf = (blankMd5: string, signature: Uint8Array): string => fingerprintOf([blankMd5, md5Of(signature)]);

/** Fetches the blank form; null when Drive has no such file, or one that is no form by its size. */
const blankIn =
  (ports: Pick<LookPorts, "openDrive">) =>
  async (fileId: string): Promise<Uint8Array | null> => {
    const drive = await ports.openDrive();
    try {
      return await unlessGone(() => drive.readBytes(fileId, MAX_BLANK_FORM));
    } catch (err) {
      if (err instanceof FileTooLargeError) return null;
      throw err;
    }
  };

/** The folder of the line's month, as folder names from the drive's root. */
const folderOf = ({ program, drive }: Pick<FormOn, "program" | "drive">, { row }: FoundLine): string[] =>
  monthFolderPath(program, drive, row.date!.year, row.date!.month);

const baseNameOf = ({ vendor }: FormValues, { row }: FoundLine): string => nameOnRow({ mdr: true }, vendor, row);

const namesOf = (files: readonly DriveFile[]): string[] => files.map((f) => f.name);

/** What the file says of itself: that the program made it, and what it reads. */
function storedOn(form: FormValues, md5: string): Record<string, string> {
  const read = {
    vendor: form.vendor,
    amount: formatMoney(form.amountCents),
    date: formatDate(form.date),
    kind: "receipt",
    paidBy: form.paidBy,
  } as const;
  return changesTo(
    // The app's own filings mark a form as a scan too. The admin typed and approved what it reads, on any line.
    {
      ...NOTHING_STORED,
      is: "scan",
      decisions: { record: FORM },
      reading: { read, by: "admin", content: contentMark(md5) },
    },
    {},
  );
}

/**
 * Writes the chip and the note as `file` does. `isOn` is true once the line has the form, by the sheet's own word when the
 * write failed; false when it hasn't, and null when that isn't known. `hasNote`: without the form, Details have the note,
 * which goes in before the link where Sheets refuses a chip.
 */
async function putOnLine(
  change: OneChange,
  sheets: Parameters<OneChange["lineSheet"]>[0],
  line: FoundLine,
  { id, name }: DriveFile,
  amazonVendor: string,
): Promise<{ isOn: boolean | null; hasNote: boolean }> {
  const { tab, rowIndex, date, amountCents, category, vendor } = line.row;
  const row = { tab, rowIndex, date, amountCents, category, hasReceipt: false };
  const toWrite = { row, vendor, category: null, file: { id, name }, note: MDR_NOTE, appendNote: true };
  try {
    const port = change.lineSheet(sheets, line, await sheets.listTabs(), async () => undefined);
    const { outcomes } = await writeSheetUpdates(port, [toWrite], { dryRun: false, log: () => {} });
    const [outcome] = outcomes;
    if (outcome!.status !== "filled") return { isOn: false, hasNote: false };
    if (outcome!.notLanded) {
      change.error ??= new Error("Google took the form for the bank line, but its Receipt cell doesn't show it");
      return { isOn: false, hasNote: outcome!.noteSet !== null };
    }
    return { isOn: true, hasNote: false };
  } catch (err) {
    change.error ??= err;
    // Google can fail a write that landed.
    const now = await sheets.readCells(tab).catch(() => null);
    const isOnTab = (): boolean => {
      try {
        const rows = now === null ? [] : readInboxRows(tab, now, amazonVendor, { forTargets: true });
        return rows.some((r) => r.receiptFileId === id);
      } catch {
        // Somebody changed the tab's columns since. The form is in its folder all the same, and the answer has to say so.
        return false;
      }
    };
    if (isOnTab()) return { isOn: true, hasNote: false };
    const { col, cell } = cellsOf(line).Details;
    const noted = appendedDetails(cell.text, MDR_NOTE);
    const hasNote = noted !== null && now?.[rowIndex]?.[col]?.text === noted;
    return { isOn: change.isLineUnsure ? null : false, hasNote };
  }
}

/** The bank line's Missing Receipt item. */
const itemOf = ({ subject }: FoundLine): ItemKey => ({ kind: MISSING_RECEIPT, subject, fingerprint: null });

/** The item's open lines, or why they can't be closed. It has none until something is kept of it, such as a label. */
function openItems(lines: readonly ItemLine[], item: ItemKey): StoredLine[] | string {
  const key = formatKey(item);
  const newest = newestByKey(lines).get(key);
  if (newest === undefined || stateOf(newest) !== "open") return [];
  const open = lines.filter((l): l is StoredLine => l.known && formatKey(l.key) === key && stateOf(l) === "open");
  if (open.some(isTypedIn)) return TYPED_IN_ITS_LINE;
  return new Set(open.map((l) => l.added)).size < open.length ? LINE_TWICE : open;
}

/** The item's first line, for one nothing was kept of. */
function itemLine(line: FoundLine, { program }: Pick<FormOn, "program">, added: string): LineToWrite {
  const { vendor, date, amount } = rowWords(line.row, program);
  const month = parseMonthTab(line.tab.title)!;
  const what = [vendor, date, amount, `${MONTH_NAMES[month.month - 1]} ${month.year}`].join(", ");
  return newLine({ key: itemOf(line), month, what, where: line.tab.title, waitFrom: null, holds: null }, added);
}
