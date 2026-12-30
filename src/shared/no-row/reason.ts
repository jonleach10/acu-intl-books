// A receipt with no row: why a picked bank line's amount differs from the receipt's total. Pure. Asked
// only when they differ; Tip only when the bank line is more; Other with up to 80 characters. The
// admin may add up to 80 characters of their own for the Details note. Both texts are trimmed and
// scrubbed of bank identifiers before anything keeps them. `differenceNote` is the Details note's text: with no
// reason, exactly the note `receipts-inbox file` writes today.

import { scrubBankIds } from "../bank-ids";
import { formatMoneyIn, type MoneyFormat } from "../program-format";

/** The most characters in Other's text. */
export const REASON_MAX = 80;
/** The most characters in the admin's words for the Details note: Other's limit. */
export const WORDS_MAX = 80;

export type FilingReason = { kind: "tip" } | { kind: "other"; text: string };

/** Whether to ask why, and the difference: the bank line minus the receipt's total, in cents. */
export type ReasonAsk = { ask: false } | { ask: true; tipOffered: boolean; differenceCents: number };

export function reasonAsk(totalCents: number, rowCents: number): ReasonAsk {
  if (rowCents === totalCents) return { ask: false };
  return { ask: true, tipOffered: rowCents > totalCents, differenceCents: rowCents - totalCents };
}

export type CheckedReason =
  | { ok: true; reason: FilingReason | null; words: string | null }
  | { ok: false; field: "reason" | "words"; why: string };

/**
 * The reason and words as kept: trimmed and scrubbed, blank words as none. With nothing to ask (the amounts are
 * equal), no note is written, so neither is kept.
 */
export function checkReason(
  ask: ReasonAsk,
  input: { reason?: FilingReason | null; words?: string | null },
): CheckedReason {
  if (!ask.ask) return { ok: true, reason: null, words: null };

  const words = (input.words ?? "").trim();
  if (length(words) > WORDS_MAX)
    return { ok: false, field: "words", why: `Keep your words to ${WORDS_MAX} characters or fewer.` };

  const reason = input.reason ?? null;
  if (reason === null) {
    const why = ask.tipOffered
      ? "Choose why the amounts differ: Tip or Other."
      : "Choose Other and say why the amounts differ.";
    return { ok: false, field: "reason", why };
  }
  if (reason.kind === "tip" && !ask.tipOffered)
    return { ok: false, field: "reason", why: "Tip is only for a bank line that is more than the receipt." };
  if (reason.kind === "other") {
    const text = reason.text.trim();
    if (text === "") return { ok: false, field: "reason", why: "Say why the amounts differ." };
    if (length(text) > REASON_MAX)
      return { ok: false, field: "reason", why: `Keep the reason to ${REASON_MAX} characters or fewer.` };
  }

  return {
    ok: true,
    reason: reason.kind === "tip" ? { kind: "tip" } : { kind: "other", text: reasonValue(reason) },
    words: words === "" ? null : scrubBankIds(words),
  };
}

/** The reason as `filing.reason` and the change's Why keep it: "tip", or Other's text, trimmed and scrubbed. */
export function reasonValue(reason: FilingReason): string {
  return reason.kind === "tip" ? "tip" : scrubBankIds(reason.text.trim());
}

/**
 * The Details note: `Receipt €12.00; charge €14.00`, then `: <reason>`, then `; <words>`, in the program's money
 * format. With no reason and the default format, exactly the text `receipts-inbox file` writes (run.ts:538).
 */
export function differenceNote(
  f: { readonly moneyFormat: MoneyFormat },
  receiptCents: number,
  chargeCents: number,
  reason: FilingReason | null,
  words: string | null,
): string {
  const note = `Receipt ${formatMoneyIn(f.moneyFormat, receiptCents)}; charge ${formatMoneyIn(f.moneyFormat, chargeCents)}`;
  const said = words === null ? "" : scrubBankIds(words.trim());
  return `${note}${reason === null ? "" : `: ${reasonValue(reason)}`}${said === "" ? "" : `; ${said}`}`;
}

/** Characters as a person counts them, not UTF-16 units. */
function length(text: string): number {
  return [...text].length;
}
