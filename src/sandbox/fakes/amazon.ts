// In-memory Amazon fake, an AmazonPort for the amazon-receipts run.

import type { CalendarDate } from "../../shared/dates";
import { AmazonSessionError } from "../../tools/amazon-receipts/amazon/errors";
import type { AmazonTransaction } from "../../tools/amazon-receipts/amazon/transactions";
import type { AmazonPort, LoadedDocument } from "../../tools/amazon-receipts/run";

/** The order summary once downloaded, with the total read from it (or null when unreadable). */
export function summaryDownload(orderId: string, totalCents: number | null): LoadedDocument {
  return { id: "order-summary", orderId, kind: "order-summary", totalCents, localPath: `/dl/${orderId}/order-summary.pdf` };
}

export class FakeAmazon implements AmazonPort {
  transactions: AmazonTransaction[] = [];
  orders = new Map<string, LoadedDocument[]>();
  summaries = new Map<string, LoadedDocument>();
  failOrder = new Set<string>();
  /** The order at which Amazon stops answering as signed in, and the error it gives then. */
  sessionLapseAt: string | null = null;
  sessionLapse = new AmazonSessionError("lapsed", "signin");
  collectError: Error | null = null;
  calls = { collect: [] as CalendarDate[], load: [] as string[], summary: [] as string[] };

  async collectTransactions(since: CalendarDate): Promise<AmazonTransaction[]> {
    this.calls.collect.push(since);
    if (this.collectError) throw this.collectError;
    return this.transactions;
  }

  async loadOrderDocuments(orderId: string): Promise<LoadedDocument[]> {
    this.calls.load.push(orderId);
    if (orderId === this.sessionLapseAt) throw this.sessionLapse;
    if (this.failOrder.has(orderId)) throw new Error(`Cannot read ${orderId}`);
    return this.orders.get(orderId) ?? [];
  }

  async downloadSummary(orderId: string): Promise<LoadedDocument> {
    this.calls.summary.push(orderId);
    if (this.failOrder.has(orderId)) throw new Error(`Cannot print ${orderId}`);
    return this.summaries.get(orderId) ?? summaryDownload(orderId, null);
  }
}
