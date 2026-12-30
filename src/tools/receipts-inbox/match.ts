// Pure: pairs each read receipt with the sheet row it pays for. A row qualifies on the exact amount
// and a bank date shortly after the receipt (an invoice: a long window). For an invoice and for anything
// paid by transfer the vendor must agree (a transfer by whole words); for the rest the vendor breaks ties. Anything not
// certain goes to a person, never attached on a guess. A receipt paid with a personal card is never matched,
// and one paid in cash never files by itself: both file only on a row a
// person named. autoFile (auto-file.ts) breaks the ties this leaves, by the bank's purchase date and twins.

import { addDays, type CalendarDate, compareDates } from "../../shared/dates";
import { type AliasTable, resolveAlias } from "../import-bank-statement/aliases";

/** A month-tab row with no receipt yet and a good date. */
export interface InboxRow {
  tab: string;
  rowIndex: number; // 0-based
  date: CalendarDate;
  amountCents: number; // positive
  vendor: string;
  category: string;
  /** Only a person may name this row (an Amazon row, or money in): never matched by amount. */
  targetOnly?: "amazon" | "money-in";
}

export interface ReadReceipt {
  id: string; // Drive file id
  vendor: string;
  amountCents: number;
  date: CalendarDate;
  kind: "receipt" | "invoice";
  /** A row named by a person: tab and the row number as the sheet shows it (1-based). */
  target: { tab: string; row: number } | null;
  /** Paid with one of the personal cards in config. */
  personal: boolean;
  /** How the reading says it was paid; null when unknown (a file read from its name), taken as a card. */
  paidBy: "card" | "cash" | "transfer" | null;
  /** It files by itself only on a row of its own vendor, whatever its kind. */
  vendorMustAgree?: boolean;
}

/** `undone` is set only by autoFile: the receipt's placement was a row an undo took it off. */
export type NeedsYouReason = "ambiguous" | "vendor-disagrees" | "clash" | "tip?" | "target-invalid" | "undone";

/** How a receipt found its row. `purchase-date` and `twin` are set only by autoFile. */
export type MatchHow = "unique" | "vendor" | "target" | "purchase-date" | "twin";

export type ReceiptDecision =
  | { status: "matched"; receipt: ReadReceipt; row: InboxRow; how: MatchHow }
  | { status: "needs-you"; receipt: ReadReceipt; reason: NeedsYouReason; candidates: InboxRow[] }
  | { status: "waiting"; receipt: ReadReceipt }
  | { status: "personal"; receipt: ReadReceipt }
  | { status: "cash"; receipt: ReadReceipt };

/**
 * `skip` leaves a row out for one receipt only, as if it weren't there for it (autoFile's undone pairs); other
 * receipts still see it. A row a person named is never skipped.
 */
export function matchReceipts(
  receipts: readonly ReadReceipt[],
  rows: readonly InboxRow[],
  aliases: AliasTable,
  skip: (receipt: ReadReceipt, row: InboxRow) => boolean = () => false,
): ReceiptDecision[] {
  // A row a person named belongs to that receipt; a receipt that only matched it by amount waits for the bank.
  const named = new Set<InboxRow>();
  const decided = receipts.map((receipt) =>
    decide(
      receipt,
      rows.filter((r) => !skip(receipt, r)),
      rows,
      aliases,
    ),
  );
  for (const d of decided) if (d.status === "matched" && d.how === "target") named.add(d.row);
  const decisions = decided.map((d): ReceiptDecision =>
    d.status === "matched" && d.how !== "target" && named.has(d.row) ? { status: "waiting", receipt: d.receipt } : d,
  );

  // One receipt per row: receipts that picked the same row all go to a person.
  const picks = new Map<InboxRow, number>();
  for (const d of decisions) if (d.status === "matched") picks.set(d.row, (picks.get(d.row) ?? 0) + 1);
  return decisions.map((d): ReceiptDecision =>
    d.status === "matched" && picks.get(d.row)! > 1 ? { status: "needs-you", receipt: d.receipt, reason: "clash", candidates: [d.row] } : d,
  );
}


function decide(
  receipt: ReadReceipt,
  rows: readonly InboxRow[],
  allRows: readonly InboxRow[],
  aliases: AliasTable,
): ReceiptDecision {
  if (receipt.target) {
    const { tab, row } = receipt.target;
    const named = allRows.find((r) => r.tab === tab && r.rowIndex === row - 1);
    return named ? { status: "matched", receipt, row: named, how: "target" } : { status: "needs-you", receipt, reason: "target-invalid", candidates: [] };
  }

  if (receipt.personal) return { status: "personal", receipt };
  if (receipt.paidBy === "cash") return { status: "cash", receipt };
  const window = windowOf(receipt);
  const inWindow = rows.filter((r) => !r.targetOnly && compareDates(r.date, window.from) >= 0 && compareDates(r.date, window.to) <= 0);
  const candidates = inWindow.filter((r) => r.amountCents === receipt.amountCents);
  if (candidates.length === 0) {
    // Same vendor charged up to 25% more: probably the receipt without the tip. A person decides.
    const tips = inWindow.filter(
      (r) =>
        receipt.kind === "receipt" &&
        r.amountCents > receipt.amountCents &&
        r.amountCents * 4 <= receipt.amountCents * 5 &&
        vendorsAgree(receipt.vendor, r.vendor, aliases),
    );
    return tips.length > 0 ? { status: "needs-you", receipt, reason: "tip?", candidates: tips } : { status: "waiting", receipt };
  }

  const agreeing = candidates.filter((r) => vendorsAgree(receipt.vendor, r.vendor, aliases));
  if (receipt.kind === "invoice" || receipt.paidBy === "transfer" || receipt.vendorMustAgree) {
    // An invoice takes vendorsAgree; a transfer receipt takes the stricter vendorsAgreeByWords; one that must agree, the
    // strictest: one word inside a longer name ("Example" in "Example Garage") says too little.
    const agree =
      receipt.kind === "invoice" && !receipt.vendorMustAgree
        ? agreeing
        : candidates.filter((r) =>
            vendorsAgreeByWords(receipt.vendor, r.vendor, aliases, receipt.vendorMustAgree ? 2 : 1),
          );
    if (agree.length === 0) return { status: "needs-you", receipt, reason: "vendor-disagrees", candidates };
    if (agree.length === 1) return { status: "matched", receipt, row: agree[0]!, how: candidates.length === 1 ? "unique" : "vendor" };
    return { status: "needs-you", receipt, reason: "ambiguous", candidates: agree };
  }
  if (candidates.length === 1) return { status: "matched", receipt, row: candidates[0]!, how: "unique" };
  if (agreeing.length === 1) return { status: "matched", receipt, row: agreeing[0]!, how: "vendor" };
  return { status: "needs-you", receipt, reason: "ambiguous", candidates };
}

/** Bank dates that can pay the document: a receipt shortly after; an invoice a week before to 60 days after. */
export function windowOf(receipt: Pick<ReadReceipt, "kind" | "date">): { from: CalendarDate; to: CalendarDate } {
  return receipt.kind === "invoice"
    ? { from: addDays(receipt.date, -7), to: addDays(receipt.date, 60) }
    : { from: receipt.date, to: addDays(receipt.date, 5) };
}

/** Same vendor by name: one contains the other once stripped to letters and digits, or both resolve to one alias. */
export function vendorsAgree(a: string, b: string, aliases: AliasTable): boolean {
  const x = strip(a);
  const y = strip(b);
  if (x !== "" && y !== "" && (x.includes(y) || y.includes(x))) return true;
  return sameAlias(a, b, aliases);
}

/**
 * The stricter vendor test autoFile's rules file by (a transfer's vendor, the bank's purchase date, twins):
 * the same letters and digits, or one name's words a run of whole words in the other's, or one alias.
 * vendorsAgree's substring test takes "T&E" (letters "te") for part of "Café Muster"; this one doesn't. The
 * rules that predate it keep vendorsAgree, so nothing they filed changes. `atLeast` is how many words the shorter name
 * must have for its run in the longer one to count.
 */
export function vendorsAgreeByWords(a: string, b: string, aliases: AliasTable, atLeast = 1): boolean {
  const x = words(a);
  const y = words(b);
  const isIn = (short: string, long: string): boolean =>
    short.split(" ").length >= atLeast && ` ${long} `.includes(` ${short} `);
  if (x !== "" && y !== "" && (strip(a) === strip(b) || isIn(y, x) || isIn(x, y))) return true;
  return sameAlias(a, b, aliases);
}

function sameAlias(a: string, b: string, aliases: AliasTable): boolean {
  const aliasA = resolveAlias(aliases, a);
  const aliasB = resolveAlias(aliases, b);
  return aliasA !== null && aliasB !== null && aliasA.vendor === aliasB.vendor;
}

function strip(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** The name's words, lower case, one space apart: "T&E" is "t e". */
function words(name: string): string {
  return name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== "")
    .join(" ");
}
