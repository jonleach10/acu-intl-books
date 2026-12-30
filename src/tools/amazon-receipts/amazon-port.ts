// The real Amazon side of a run: opens the signed-in browser on first use, collects transactions, lists
// and downloads an order's documents and reads their totals. Thin Playwright code with no unit tests;
// run.ts holds the logic and is tested with a fake of this port.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { BrowserContext, Page } from "playwright";
import type { CalendarDate } from "../../shared/dates";
import { collectTransactions } from "./amazon/collect-transactions";
import { primeReceiptLink } from "./amazon/memberships";
import { downloadDocument, type DocumentLink, listOrderDocuments } from "./amazon/orders";
import { D01_ORDER_ID, orderSummaryUrl } from "./amazon/pages";
import { openAmazon, politeDelay, requireSignedIn } from "./amazon/session";
import type { AmazonTransaction } from "./amazon/transactions";
import { readDocumentItems } from "./invoices/items";
import { readDocumentTotal } from "./invoices/parse";
import type { AmazonPort, LoadedDocument } from "./run";

/** Where the port works on this Mac: the entry point says, so nothing here knows whose they are. */
export interface AmazonFolders {
  /** The signed-in browser profile. */
  profileDir: string;
  /** Each document is saved in its order's folder here. */
  downloads: string;
}

/** An Amazon port that opens the browser on its first call, so a run with nothing pending never opens it. */
export function createAmazonPort(folders: AmazonFolders): { port: AmazonPort; close: () => Promise<void> } {
  let session: Promise<{ context: BrowserContext; page: Page }> | null = null;
  let pageLoads = 0;

  const open = (): Promise<{ context: BrowserContext; page: Page }> => {
    session ??= (async () => {
      const opened = await openAmazon(folders.profileDir);
      try {
        await requireSignedIn(opened.page);
      } catch (err) {
        await opened.context.close();
        throw err;
      }
      pageLoads++; // the sign-in check loaded a page
      return opened;
    })();
    return session;
  };

  /** Waits a random 2-5 s before every page load after the first. */
  const pace = async (): Promise<void> => {
    if (pageLoads++ > 0) await politeDelay();
  };

  const download = async (context: BrowserContext, link: DocumentLink): Promise<LoadedDocument> => {
    await pace();
    const doc = await downloadDocument(context, link, folders.downloads);
    const bytes = await readFile(doc.path);
    const md5 = createHash("md5").update(bytes).digest("hex");
    return {
      id: doc.id,
      orderId: doc.orderId,
      kind: doc.kind,
      totalCents: await readDocumentTotal(bytes),
      localPath: doc.path,
      md5,
      items: await readDocumentItems(bytes),
    };
  };

  const port: AmazonPort = {
    async collectTransactions(since: CalendarDate): Promise<AmazonTransaction[]> {
      const { page } = await open();
      return collectTransactions(page, since);
    },

    async loadOrderDocuments(orderId: string): Promise<LoadedDocument[]> {
      const { context, page } = await open();
      await pace();
      const documents: LoadedDocument[] = [];
      for (const link of await listOrderDocuments(page, orderId)) {
        documents.push(
          link.kind === "order-summary"
            ? { id: "order-summary", orderId, kind: "order-summary", totalCents: null, localPath: null }
            : await download(context, link),
        );
      }
      return documents;
    },

    async downloadSummary(orderId: string): Promise<LoadedDocument> {
      const { context } = await open();
      const link = D01_ORDER_ID.test(orderId) ? primeReceiptLink(orderId) : { orderId, kind: "order-summary" as const, url: orderSummaryUrl(orderId) };
      return download(context, link);
    },
  };

  return {
    port,
    close: async () => {
      if (session) await (await session.catch(() => null))?.context.close();
    },
  };
}
