// How a document of the Amazon run is named and identified, and the plan of one chosen option of a proposal
// (sum-proposals.ts): which document each charge's row gets. The run and the plan share the naming, so an option is
// filed under the name, folder and key a run gives the same invoices. Pure: no file, network or Google access.

import { createHash } from "node:crypto";
import { type CalendarDate, compareDates, formatDate } from "../../shared/dates";
import { formatMoney } from "../../shared/money";
import { combineItems } from "./invoices/items";
import type { SheetRow } from "./match";
import { receiptBaseName, sharedInvoiceBaseName } from "./naming";
import type { FilingProposal, LoadedDocument } from "./run";
import type { AmazonSheetRow } from "./sheet-rows";
import type { CombinationOption } from "./sum-proposals";
import { amazonDocKey } from "./upload";

export const COMBINED_ID = "combined-";

export interface NamingOptions {
  vendorName: string;
  /** The folder names from the drive root to a month's folder. */
  folderPath: (year: number, month: number) => string[];
}

/**
 * The name and month folder of a document for `rows`: one row's amount and date, or, for several, the document's total
 * and their earliest date. Null when several rows share a document whose total is unknown or isn't above zero, since a
 * name holds an amount. `parts` is the number of invoices in a combined document.
 */
export function nameDocument(
  rows: readonly SheetRow[],
  totalCents: number | null,
  parts: number | undefined,
  opts: NamingOptions,
): { baseName: string; folderPath: string[] } | null {
  const marker = parts === undefined ? undefined : `combined ${parts}`;
  let baseName: string;
  let nameDate: CalendarDate;
  if (rows.length === 1) {
    nameDate = rows[0]!.date!;
    baseName = receiptBaseName(opts.vendorName, rows[0]!.amountCents, nameDate, marker);
  } else {
    if (totalCents === null || totalCents <= 0) return null;
    const dates = rows.map((r) => r.date!);
    nameDate = dates.reduce((best, date) => (compareDates(date, best) < 0 ? date : best));
    baseName = sharedInvoiceBaseName(opts.vendorName, totalCents, dates, marker);
  }
  return { baseName, folderPath: opts.folderPath(nameDate.year, nameDate.month) };
}

/**
 * A combined set as one document, not yet merged: an id from the parts (stable across runs, so the Drive
 * file is found again), the smallest order ID, the summed total and the joined items.
 */
export function combinedDocument(parts: readonly LoadedDocument[]): LoadedDocument {
  const keys = parts.map((p) => amazonDocKey(p.orderId, p.id));
  return {
    id: `${COMBINED_ID}${createHash("sha256").update(keys.join("\n")).digest("hex").slice(0, 16)}`,
    orderId: parts.map((p) => p.orderId).sort()[0]!,
    kind: "invoice",
    totalCents: parts.reduce((sum, p) => sum + (p.totalCents ?? 0), 0),
    localPath: null,
    items: combineItems(parts.map((p) => p.items)),
  };
}

/** An option of a run's proposal: the invoices chosen for each charge of its group. */
export type ChosenOption = Pick<CombinationOption<AmazonSheetRow, LoadedDocument>, "charges">;

/** One option of a group as a person chose it, with what the plan has to know of the group. */
export interface Choice {
  option: ChosenOption;
  /** The group's (SolvedGroup.invoices), each once for every order that lists it. */
  invoices: readonly LoadedDocument[];
  /**
   * What each receipt already on the option's rows is: the `amazonDocKey` tag of the Drive file with that ID (the row's
   * `receiptFileId`), or null for a file with no tag, such as one put in by hand.
   */
  receipts: ReadonlyMap<string, string | null>;
}

/** The option can't be filed as it is. The message is a sentence for a person. */
export class OptionRefusedError extends Error {
  override name = "OptionRefusedError";
}

/** A charge with the copies of its invoices that it files, in id order, as a run joins them, and their document's key. */
type PlannedCharge = ChosenOption["charges"][number] & { own: LoadedDocument[]; key: string };

/**
 * What to file for a chosen option, one per charge that still needs a receipt, for fileProposals. Several invoices are
 * one combined document, still to be merged; one invoice is that invoice; and one invoice for several charges is named
 * over all of them, a charge that already has its receipt included, though that one gets nothing.
 *
 * Throws an OptionRefusedError when the invoices don't add up to their charges, but for one invoice shared by several
 * charges, which a run attaches whatever the gap; and when a receipt already filed holds an invoice that the option
 * gives to another charge, as after a part of another option was filed.
 */
export function planChosenSets({ option, invoices, receipts }: Choice, opts: NamingOptions): FilingProposal[] {
  for (const charge of option.charges) checkSum(charge, option.charges);
  const charges = option.charges.map((charge): PlannedCharge => {
    const own = charge.invoices.map((i) => ownCopy(i.id, charge, invoices)).sort((a, b) => compareText(a.id, b.id));
    return { ...charge, own, key: keyOf(own) };
  });
  for (const charge of charges) checkReceipt(charge, charges, invoices, receipts);

  return charges.filter(isToFile).map(({ row, own, key }): FilingProposal => {
    const unmerged = own.length > 1 ? own : undefined;
    // By key, as a run groups them: charges that list a PDF under different orders each file their own copy.
    const sharing = charges.filter((c) => c.key === key).map((c) => c.row);
    const document = unmerged ? combinedDocument(unmerged) : own[0]!;
    const named = nameDocument(sharing, document.totalCents, unmerged?.length, opts);
    if (!named) {
      const why = document.totalCents === null ? "can't be read" : `is ${formatMoney(document.totalCents)}`;
      throw new OptionRefusedError(`The total of an invoice shared by several charges ${why}.`);
    }
    const onTab = (rows: readonly AmazonSheetRow[]) => rows.filter((r) => r.tab === row.tab);
    return {
      row,
      document,
      key,
      ...named,
      case: unmerged ? "combined" : sharing.length >= 2 ? "shared-invoice" : "unique",
      flag: null,
      charges: sharing.length,
      ...(unmerged ? { parts: unmerged.length, unmerged } : {}),
      rowName: {
        orderId: row.orderId,
        alike: onTab(charges.map((c) => c.row)).filter((r) => showsTheSame(r, row)).length,
        sharing: onTab(sharing).length,
      },
    };
  });
}

/** The charge still needs its receipt. */
function isToFile({ row, open }: PlannedCharge): boolean {
  return open && !row.hasReceipt;
}

/**
 * The charge's own copy of an invoice. A PDF listed under several of its orders is kept under the smallest order ID, as
 * a run keeps it (`collapse` in run.ts): the ID is in the file's key, so a second one would be a second file.
 */
function ownCopy(id: string, charge: ChosenOption["charges"][number], invoices: readonly LoadedDocument[]) {
  const { row, transaction } = charge;
  const [own] = invoices
    .filter((i) => i.id === id && transaction.orderIds.includes(i.orderId))
    .sort((a, b) => compareText(a.orderId, b.orderId));
  if (!own)
    throw new Error(`${row.tab} row ${row.rowIndex + 1}: no order of the charge lists an invoice of the option`);
  return own;
}

/** The key of what a charge files: its one invoice's, or its combined set's. `own` is in id order. */
function keyOf(own: readonly LoadedDocument[]): string {
  const document = own.length > 1 ? combinedDocument(own) : own[0]!;
  return amazonDocKey(document.orderId, document.id);
}

/** Refuses a charge whose invoices don't add up to it, unless it only shares one invoice with other charges. */
function checkSum(charge: ChosenOption["charges"][number], charges: ChosenOption["charges"]): void {
  const { row, invoices } = charge;
  const charged = `${formatMoney(row.amountCents)} charged on ${formatDate(row.date!)}`;
  if (invoices.length === 0) throw new OptionRefusedError(`This option has no invoice for the ${charged}.`);

  const sharing = charges.filter((c) => c.invoices.some((i) => invoices.some((mine) => mine.id === i.id)));
  if (sharing.length > 1) {
    if (sharing.every((c) => c.invoices.length === 1)) return;
    throw new OptionRefusedError(`An invoice for the ${charged} is on two charges of this option.`);
  }
  const totals = invoices.flatMap((i) => i.totalCents ?? []);
  if (totals.length < invoices.length)
    throw new OptionRefusedError(`An invoice for the ${charged} has a total that can't be read.`);
  const total = totals.reduce((sum, cents) => sum + cents, 0);
  if (total !== row.amountCents)
    throw new OptionRefusedError(
      `The invoices of this option come to ${formatMoney(total)}, not the ${charged}, so it can't be filed.`,
    );
}

/**
 * Refuses the option when the receipt on this charge's row holds an invoice that the option gives to another charge
 * still to be filed. The receipt is known by its key, which every set of the charge's invoices has its own of.
 */
function checkReceipt(
  charge: PlannedCharge,
  charges: readonly PlannedCharge[],
  invoices: readonly LoadedDocument[],
  receipts: Choice["receipts"],
): void {
  const { row, transaction } = charge;
  if (!row.hasReceipt || row.receiptFileId === null) return;
  const key = receipts.get(row.receiptFileId);
  if (key === undefined) throw new Error(`${row.tab} row ${row.rowIndex + 1}: what its receipt is wasn't looked up`);
  if (key === null || key === charge.key) return;

  const listed = invoices.filter((i) => transaction.orderIds.includes(i.orderId)).map((i) => i.id);
  const own = [...new Set(listed)].sort(compareText).map((id) => ownCopy(id, charge, invoices));
  // At most MAX_INVOICES invoices, so at most 1,023 sets.
  for (let set = 1; set < 2 ** own.length; set++) {
    const held = own.filter((_, n) => set & (1 << n));
    if (keyOf(held) !== key) continue;
    if (charges.some((c) => isToFile(c) && c.own.some((i) => held.some((h) => h.id === i.id))))
      throw new OptionRefusedError(
        `The receipt of the ${formatMoney(row.amountCents)} charge on ${formatDate(row.date!)} already holds an invoice this option gives to another charge.`,
      );
    return;
  }
}

/** Whether two rows of a tab show the same date, amount and order, so nothing on them tells one from the other. */
function showsTheSame(a: AmazonSheetRow, b: AmazonSheetRow): boolean {
  return compareDates(a.date!, b.date!) === 0 && a.amountCents === b.amountCents && a.orderId === b.orderId;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
