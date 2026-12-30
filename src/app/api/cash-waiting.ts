// The cash withdrawals that aren't on the Cash tab yet, and adding them to it. Re-exported by src/app/api.ts. The amounts in
// cents are for the balance after adding, which follows what the admin selects and types; the rest is ready to show.

/** A withdrawal of the bank's with no line of its own on the Cash tab. */
export interface CashWaitingLine {
  /** Names it while the digest stands. */
  id: string;
  date: string;
  /** The Cash tab it goes on. */
  year: number;
  /** The bank's amount: the cash and the card fee together. */
  amount: string;
  amountCents: number;
  /** How the amount splits: `fee` null for none. All of it is null when no bank file says the card fee. */
  split: { cash: string; fee: string | null } | null;
  /** What adding it does to the balance; null while the card fee isn't known. */
  addsCents: number | null;
  /** The card fee has its line on the Cash tab already: only the withdrawal's own is added. */
  isFeeThere: boolean;
  /**
   * The line on the Cash tab that may be it, or its card fee, already. A null date can't be read. `same`: another withdrawal of
   * the bank's has its very date and amount, so the finance sheet may have one twice.
   */
  mayBe: { is: "withdrawal" | "fee" | "same"; date: string | null; amount: string } | null;
}

/** A year's Cash tab. */
export interface CashBalance {
  year: number;
  /** Null when its last line has none that can be read. */
  cents: number | null;
}

/** GET /api/cash/withdrawals. It only reads. */
export type CashWaiting =
  /** Why none can be shown or added, in a sentence. */
  | { state: "refused"; why: string }
  | {
      state: "ready";
      /** Oldest first. */
      lines: CashWaitingLine[];
      /** Of the open years, the oldest first. */
      balances: CashBalance[];
      /** Withdrawals that can't be added as they are, a sentence each, and what couldn't be read. */
      notes: string[];
      /** How the program writes money, for what the admin types. */
      money: { prefix: string; suffix: string; group: string; decimal: "." | "," };
      /** Changes when the withdrawals, their card fees or the Cash tab do. */
      digest: string;
    };

/** POST /api/cash/withdrawals. `cashCents`: how much was cash, for one whose card fee isn't known. */
export interface CashAddBody {
  digest: string;
  lines: { id: string; cashCents?: number }[];
}

export interface CashAdded {
  withdrawals: number;
  fees: number;
  /** The change in the log, for its undo; null when Google didn't say which it is. */
  change: string | null;
  /** Every line is in, and this isn't. */
  missed?: string;
  /** The problem kept of what `missed` says. */
  problemId?: string;
}

/** With a `change` when some of the lines are in. A 409 says that something changed since. */
export interface CashNotAdded {
  error: string;
  change?: string;
  problemId?: string;
}
