// Free reading, for one run: what the run knows (the month tabs' rows, the readings already waiting, the vendor rules)
// closed into the function readScans asks for. Pure: it reads a scan's text and answers. It logs, stores and sends
// nothing, and an answer that isn't sure holds a reason, never a piece of the text.

import type { ReaderPorts } from "../ports";
import { type FreeContext, judgeFreeReading, receiptOf } from "./judge";
import { type FreeParseInput, parseFreeReading } from "./parse";

/** What the sure rule and the parse need, and the run's own two. */
export interface FreeReaderContext extends Omit<FreeContext, "pending">, FreeParseInput {
  /** The readings already waiting for a row: read, not filed and not left out. */
  waiting: FreeContext["pending"];
  /** The program's currency, an ISO code. Free reading reads euros only, so in any other it is never sure. */
  currency: string;
}

/**
 * The reader for one run. Each sure reading joins the ones waiting, so a second copy of a receipt isn't sure: two
 * readings then want one row. Scans are read in the order they are given.
 */
export function freeReader(context: FreeReaderContext): NonNullable<ReaderPorts["freeRead"]> {
  const pending = [...context.waiting];
  return (scan, text) => {
    if (context.currency !== "EUR") return { sure: false, why: "other-currency" };
    const outcome = judgeFreeReading(parseFreeReading(text.pages, context), {
      ...context,
      // Read again, a scan doesn't compete with what it said before.
      pending: pending.filter((r) => r.id !== scan.fileId),
    });
    if (outcome.sure) pending.push(receiptOf(scan.fileId, outcome.reading));
    return outcome;
  };
}
