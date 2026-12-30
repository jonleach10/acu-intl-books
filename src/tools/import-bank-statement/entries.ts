// Turns a BankRow into what the sheet row holds: Vendor, Category, Details and Reference. Pure.

import { creditCategory, normaliseName, resolveAlias, tagsFor, type AliasTable } from "./aliases";
import type { BankRow } from "./bank-format";

export type EntryFlag = "amazon-no-order-id" | "several-order-ids" | "foreign-not-read";

export interface SheetEntry {
  vendor: string;
  /** "" when blank. */
  category: string;
  details: string;
  reference: string;
  /**
   * What decided the Category: "alias", "credit rule: …", "default …", "alias credit category" or "—". Ends in
   * ", turned off" when it names a turned-off Category, so gives none.
   */
  rule: string;
  /** False when the vendor is the raw counterparty. */
  aliasMatched: boolean;
  /** The Tag cell is these joined with ", ". Empty when tagging is off or no rule applies. */
  tags: string[];
  flags: EntryFlag[];
}

export function toSheetEntry(row: BankRow, aliases: AliasTable, vendorName: string): SheetEntry {
  const alias = resolveAlias(aliases, row.counterparty);
  const vendor = alias?.vendor ?? row.counterparty;
  const flags: EntryFlag[] = [];

  const category = categoryOf(row, aliases, alias);
  if (row.amazonOrderIds.length > 1) flags.push("several-order-ids");
  if (normaliseName(vendor) === normaliseName(vendorName) && row.amazonOrderIds.length === 0) flags.push("amazon-no-order-id");
  if (row.foreignNotRead) flags.push("foreign-not-read");

  return {
    vendor,
    ...category,
    details: detailsOf(row),
    reference: row.amazonOrderIds.length === 1 ? row.amazonOrderIds[0]! : row.amazonOrderIds.length > 1 ? "" : (row.sepaReference ?? ""),
    aliasMatched: alias !== null,
    tags: aliases.tags && aliases.tags.length > 0 ? tagsFor(alias, row.bookingDate.month) : [],
    flags,
  };
}

function categoryOf(row: BankRow, aliases: AliasTable, alias: ReturnType<typeof resolveAlias>): { category: string; rule: string } {
  const none = { category: "", rule: "—" };
  if (row.amountCents > 0) {
    // Only its vendor's own rule gives a currency exchange one: the credit rules and the default are for income.
    if (row.kind === "currency-exchange" && alias?.creditCategory === undefined) return none;
    // Every other credit gets one, unless it is turned off: sheet amounts are positive, so Category is the only sign of a credit.
    return creditCategory(aliases, alias, row);
  }
  return alias?.category ? { category: alias.category, rule: "alias" } : none;
}

function detailsOf(row: BankRow): string {
  // A note is written only into an empty Details, so an Amazon row keeps it empty.
  if (row.amazonOrderIds.length > 0) return "";
  switch (row.kind) {
    case "transfer":
    case "direct-debit":
      return row.purpose ?? "";
    case "card": {
      const { foreign } = row;
      if (!foreign) return "";
      const fee = foreign.feeCents ? `, incl. ${euros(foreign.feeCents)} fee` : "";
      return `${foreign.amount} ${foreign.currency} @ ${foreign.rate}${fee}`;
    }
    case "cash":
      return row.cashFeeCents ? `incl. ${euros(row.cashFeeCents)} card fee` : "";
    case "currency-exchange":
      return row.exchange ? `Currency exchange: ${row.exchange.amount} ${row.exchange.currency}` : "Currency exchange";
    default:
      return "";
  }
}

function euros(cents: number): string {
  return `€${(cents / 100).toFixed(2)}`;
}
