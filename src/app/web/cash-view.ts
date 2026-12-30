// A month's cash, opened, pure: each withdrawal with what used it, the payments with too little cash or no receipt, and the
// cash receipts still waiting. The same wherever a month's cash is opened. Every amount and every sum comes from the server.
// No DOM types here, so the tests run it on Node.

import type { CashPart, CashParts, CashReceipt, CashSums, CashUse } from "../api";
import { receiptAddress } from "./pages";

export const CASH_WORDS = {
  withdrawn: "Cash Withdrawn",
  columns: { from: "Withdrawal", date: "Date", withdrawn: "Withdrawn", used: "Used", left: "Left" },
  together: "Together",
  unused: "Nothing has used this cash yet.",
  noReceipt: "No receipt",
} as const;

const OLDEST_FIRST =
  "A payment uses the oldest cash first, so a receipt can use the cash that was left in an earlier month.";

/** A month's cash as the server gives it, with the receipts that wait for all months. */
export interface CashOpened {
  parts: CashParts;
  receipts: readonly CashReceipt[];
}

export interface CashUseView {
  name: string;
  date: string;
  used: string;
  notes: string[];
}

export interface CashWithdrawalView extends CashSums {
  name: string;
  date: string;
  open: boolean;
  uses: CashUseView[];
}

export interface CashLineView {
  name: string;
  date: string;
  amount: string;
  notes: string[];
}

export interface CashPartsView {
  withdrawals: CashWithdrawalView[];
  /** Null for fewer than two withdrawals: one says it all itself. */
  together: CashSums | null;
  /** The payments that no cash withdrawn covers, each with what it lacks. */
  short: { heading: string; lines: CashLineView[] } | null;
  noReceipt: { heading: string; lines: CashLineView[]; note: string | null } | null;
  waiting: { heading: string; receipts: { what: string; address: string }[]; note: string } | null;
}

/** `folded`: the withdrawals whose uses are folded away, by their place. */
export function cashPartsView({ parts, receipts }: CashOpened, folded: readonly number[]): CashPartsView {
  const { withdrawals, together, short, withoutReceipt } = parts;
  const many = withoutReceipt.length > 1;
  return {
    withdrawals: withdrawals.map(({ vendor, date, withdrawn, used, left, usedBy }, i) => ({
      ...{ name: nameOf(vendor), date, withdrawn, used, left },
      open: !folded.includes(i),
      uses: usedBy.map(useView),
    })),
    together: withdrawals.length < 2 ? null : together,
    short:
      short.length === 0
        ? null
        : { heading: `Cash Payments Over the Cash Withdrawn, ${short.length}`, lines: short.map(lineView) },
    noReceipt:
      withoutReceipt.length === 0
        ? null
        : {
            heading: `Cash Payments With No Receipt, ${withoutReceipt.length}`,
            lines: withoutReceipt.map(lineView),
            // Not beside a payment that lacks cash too: it may be the same one.
            note:
              short.length > 0
                ? null
                : many
                  ? "Their cash is counted as used. Only the receipts are missing."
                  : "Its cash is counted as used. Only the receipt is missing.",
          },
    waiting:
      receipts.length === 0
        ? null
        : {
            heading: `Cash Receipts Still Waiting, ${receipts.length}`,
            receipts: receipts.map(({ scan, what }) => ({ what, address: receiptAddress(scan) })),
            note: OLDEST_FIRST,
          },
  };
}

/** A click on a withdrawal folds what used it, or shows it again. */
export function withFolded(folded: readonly number[], place: number): number[] {
  return folded.includes(place) ? folded.filter((i) => i !== place) : [...folded, place];
}

function useView({ is, vendor, date, used, partOf, noReceipt }: CashUse): CashUseView {
  return {
    name: is === "fee" ? "Card fee" : nameOf(vendor),
    date,
    used,
    notes: [...(partOf === null ? [] : [`Part of ${partOf}`]), ...(noReceipt ? [CASH_WORDS.noReceipt] : [])],
  };
}

/** What is open of a Cash line. Its tab has a year only while more than one is open, and only then has it to be said. */
function lineView({ tab, vendor, date, amount, open }: CashPart): CashLineView {
  const notes = [...(open === amount ? [] : [`Part of ${amount}`]), ...(tab === "Cash" ? [] : [`On ${tab}`])];
  return { name: nameOf(vendor), date, amount: open, notes };
}

const nameOf = (vendor: string): string => (vendor === "" ? "No vendor" : vendor);
