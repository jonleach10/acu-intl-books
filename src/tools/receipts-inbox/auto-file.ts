// Pure: the auto-file rule, the one rule `receipts-inbox file` and the app file by. A receipt
// files by itself only on an exact amount and one open row in its date window, and for an invoice or a
// transfer only when the vendor agrees (matchReceipts). Then two tie-breaks, with the Import ledger: the one
// row of the vendor the card was used on the receipt's date (the bank's purchase date), and twins, as many
// receipts as rows of one vendor, amount and day, one to one (ties.ts). Cash and personal-card receipts never
// file by themselves. A receipt an undo took off a row never goes back on it by itself: it goes to a
// person, unless another row fits it. Anything uncertain goes to a person; nothing is attached on a guess.

import type { AliasTable } from "../import-bank-statement/aliases";
import type { PurchasedAt } from "../import-bank-statement/bank-format";
import type { LedgerRow } from "../import-bank-statement/ledger";
import { type InboxRow, matchReceipts, type ReadReceipt, type ReceiptDecision, vendorsAgreeByWords } from "./match";
import { purchaseClashes, purchaseDates, rowKey } from "./purchased";
import { type InboxSheetRow, targetRows } from "./rows";
import { breakByPurchaseDate, linkTwins, type Tie, type TieLink } from "./ties";

/** A receipt with its Drive name, which orders twins. */
export type AutoFileReceipt = ReadReceipt & { name: string };

export interface AutoFileOptions {
  /** The Import ledger's rows, read only; null with no ledger tab: no purchase dates and no twins. */
  ledger: readonly LedgerRow[] | null;
  undone: ReadonlySet<string>;
}

/**
 * The pair an undo took apart: a receipt's file ID and the row it was filed on. With no row, the receipt is kept off
 * every row, for a caller that can't be sure which row it was: rows move, and two can look the same.
 */
export function undoneKey(fileId: string, row?: Pick<InboxRow, "tab" | "rowIndex">): string {
  return row === undefined ? fileId : `${fileId}\u0000${rowKey(row)}`;
}

type Row = InboxRow & InboxSheetRow;

/**
 * One decision per receipt, in input order. `rows` are every non-Amazon row `file` read (readInboxRows with
 * forTargets): the open ones are matched, and all of them join the ledger's purchase dates.
 */
export function autoFile(
  receipts: readonly AutoFileReceipt[],
  rows: readonly InboxSheetRow[],
  aliases: AliasTable,
  opts: AutoFileOptions,
): ReceiptDecision[] {
  const open = targetRows(rows);
  const place = (some: readonly AutoFileReceipt[], skip?: (r: ReadReceipt, row: InboxRow) => boolean) =>
    breakTies(some, open, rows, aliases, opts.ledger, skip);
  if (opts.undone.size === 0) return place(receipts);

  // An undone row is left out for its receipt alone. Where that leaves the receipt with no row, and it would
  // have gone to (or been between) its undone row, a person decides; another row that fits still takes it.
  const isUndone = (r: ReadReceipt, row: InboxRow) =>
    opts.undone.has(undoneKey(r.id, row)) || opts.undone.has(undoneKey(r.id));
  const before = place(receipts);
  const undoneOf = (d: ReceiptDecision, was: ReceiptDecision): ReceiptDecision | null => {
    if (d.status === "matched" || d.status === "cash" || d.status === "personal") return null;
    const undoneRows =
      was.status === "matched" && was.how !== "target"
        ? [was.row].filter((row) => isUndone(d.receipt, row))
        : was.status === "needs-you" && d.status === "waiting"
          ? was.candidates.filter((row) => isUndone(d.receipt, row))
          : [];
    return undoneRows.length > 0
      ? { status: "needs-you", receipt: d.receipt, reason: "undone", candidates: undoneRows }
      : null;
  };
  // A receipt that goes to a person as undone wants no other row, so the rest are placed again without it: a row
  // it picked by amount in the second pass never stays a clash for another receipt.
  const undone = new Map<number, ReceiptDecision>();
  for (;;) {
    const rest = receipts.flatMap((_, i) => (undone.has(i) ? [] : [i]));
    const after = place(
      rest.map((i) => receipts[i]!),
      isUndone,
    );
    const more = rest.flatMap((i, k) => {
      const u = undoneOf(after[k]!, before[i]!);
      return u ? [[i, u] as const] : [];
    });
    if (more.length === 0) return receipts.map((_, i) => undone.get(i) ?? after[rest.indexOf(i)]!);
    for (const [i, u] of more) undone.set(i, u);
  }
}

/** matchReceipts on the open rows, then, with a ledger, the bank's purchase date and twins for receipts left between rows. */
function breakTies(
  receipts: readonly AutoFileReceipt[],
  open: readonly Row[],
  rows: readonly InboxSheetRow[],
  aliases: AliasTable,
  ledger: readonly LedgerRow[] | null,
  skip?: (r: ReadReceipt, row: InboxRow) => boolean,
): ReceiptDecision[] {
  const decisions = matchReceipts(receipts, open, aliases, skip);
  if (!ledger) return decisions;

  // matchReceipts' candidates are the open rows it was given.
  const ties: Tie<AutoFileReceipt, Row>[] = decisions.flatMap((d, i) =>
    d.status === "needs-you" && d.reason === "ambiguous" && d.receipt.kind === "receipt"
      ? [{ file: receipts[i]!, receipt: d.receipt, source: "manifest" as const, candidates: d.candidates as Row[] }]
      : [],
  );
  if (ties.length === 0) return decisions;

  const index = new Map(receipts.map((r, i) => [r, i]));
  const taken = new Set<Row>(decisions.flatMap((d) => (d.status === "matched" ? [d.row as Row] : [])));
  const link: TieLink<AutoFileReceipt, Row> = (file, row, how) => {
    const i = index.get(file)!;
    decisions[i] = { status: "matched", receipt: decisions[i]!.receipt, row, how };
    taken.add(row);
  };
  const purchased = purchaseDates(ledger, rows);
  const purchasedOf = (r: Row): PurchasedAt | null => purchased.get(rowKey(r)) ?? null;
  const stillTied = () => ties.filter((t) => decisions[index.get(t.file)!]!.status === "needs-you");

  // Both tie-breaks are new in `file`: the vendor test is the stricter, whole-word one.
  breakByPurchaseDate(ties, purchasedOf, taken, aliases, link, vendorsAgreeByWords);
  const clashes = purchaseClashes(ledger, rows);
  linkTwins({
    ties: stillTied(),
    waiting: decisions.flatMap((d, i) =>
      d.status === "needs-you" ? [{ file: receipts[i]!, candidates: d.candidates as Row[] }] : [],
    ),
    purchasedOf,
    clashed: (r) => clashes.has(rowKey(r)),
    taken,
    aliases,
    sheetOrder: new Map(open.map((r, i) => [r, i])),
    link,
    agree: vendorsAgreeByWords,
  });
  return decisions;
}
