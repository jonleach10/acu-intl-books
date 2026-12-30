// Where the Import ledger is read and written, once a tool spreadsheet can hold it (ADR 0001). Pure: the
// caller reads both tabs with readLedger and acts on the answer.
//
// | Tool spreadsheet | Ledger in it | Ledger in finance sheet               | Result                              |
// | ---------------- | ------------ | ------------------------------------- | ----------------------------------- |
// | no               | n/a          | any                                   | the finance sheet's, as today       |
// | yes              | yes          | no                                    | the tool spreadsheet's              |
// | yes              | yes          | yes, every old line also in the new   | the tool spreadsheet's, with a note |
// | yes              | yes          | yes, holding a line the new one lacks | refused: the two disagree           |
// | yes              | no           | yes                                   | refused: copy it first              |
// | yes              | no           | no                                    | CLI: a new one in the tool spreadsheet (with a start date); app: refused |
//
// The third row is: refuse only when the old ledger is ahead, not whenever the two differ. "In finance sheet" is any
// open finance sheet, one a year, and a line only one of them holds is enough to refuse.

import type { Ledger } from "./ledger";

export type LedgerRefusal = "import-records-disagree" | "import-record-not-copied" | "import-record-not-set-up";

export type LedgerPlace =
  | { kind: "place"; where: "finance-sheet" | "tool-spreadsheet"; note: string | null }
  | { kind: "refused"; refusal: LedgerRefusal; message: string };

export const OLD_LEDGER_NOTE = "The old import record is still in the finance sheet; support removes it by hand.";

export interface LedgerPlaceInput {
  /** The tool spreadsheet's ledger; null when the target has no tool spreadsheet. */
  tool: Ledger | null;
  /** The ledger of the finance sheet at hand. */
  finance: Ledger;
  /** The ledgers of the other open finance sheets: the one new ledger must hold every year's old lines. */
  others?: readonly Ledger[];
  /** Only the command line may start a new ledger; the app sends the admin to support. */
  via: "cli" | "app";
}

export function placeLedger({ tool, finance, others = [], via }: LedgerPlaceInput): LedgerPlace {
  if (tool === null) return { kind: "place", where: "finance-sheet", note: null };

  const old = [finance, ...others].filter((l) => l.exists);
  if (tool.exists) {
    if (old.length === 0) return { kind: "place", where: "tool-spreadsheet", note: null };
    const ahead = linesMissingFrom(tool, old);
    if (ahead === 0) return { kind: "place", where: "tool-spreadsheet", note: OLD_LEDGER_NOTE };
    return {
      kind: "refused",
      refusal: "import-records-disagree",
      message: `The finance sheet's import record holds ${ahead} ${ahead === 1 ? "line" : "lines"} that the tool spreadsheet's lacks, so the two disagree and nothing was imported. Call support.`,
    };
  }

  if (old.length > 0) {
    return {
      kind: "refused",
      refusal: "import-record-not-copied",
      message:
        "The import record is in the finance sheet, not yet in the tool spreadsheet, so nothing was imported. Support has to copy it first.",
    };
  }

  if (via === "cli") return { kind: "place", where: "tool-spreadsheet", note: null };
  return {
    kind: "refused",
    refusal: "import-record-not-set-up",
    message: "The import record isn't ready, so nothing was imported. Call support.",
  };
}

/**
 * How many of the old ledgers' lines the new one lacks, by fingerprint and count: identical rows share a
 * fingerprint, so an old ledger holding one more copy of a line is ahead by one (as diffAgainstLedger counts).
 */
function linesMissingFrom(next: Ledger, old: readonly Ledger[]): number {
  const inNext = new Map<string, number>();
  for (const row of next.rows) inNext.set(row.fingerprint, (inNext.get(row.fingerprint) ?? 0) + 1);
  let missing = 0;
  for (const row of old.flatMap((l) => l.rows)) {
    const left = inNext.get(row.fingerprint) ?? 0;
    if (left > 0) inNext.set(row.fingerprint, left - 1);
    else missing += 1;
  }
  return missing;
}
