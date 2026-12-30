// Collects Your Wallet > Transactions back to a given date. The first 20 rows are embedded in the
// page; each later 20 arrive from get-transactions when the list's own scroll view nears its end.
// That scroll view only moves for a real mouse wheel over it (scrollTo() does nothing), and the
// wheel must be over the last row: hovering an earlier one scrolls the list back up to it.

import type { Page, Response } from "playwright";
import { type CalendarDate, compareDates, formatDate } from "../../../shared/dates";
import { classifyAmazonUrl, PAGES } from "./pages";
import { AmazonSessionError, politeDelay } from "./session";
import {
  type AmazonTransaction,
  parseEmbeddedTransactions,
  parseTransactionsResponse,
  TRANSACTIONS_PATH,
} from "./transactions";

const ROW_TEXT = /Order #/;
/** Wheel attempts per page before giving up: a load can miss a scroll. */
const WHEEL_ATTEMPTS = 5;
const WHEEL_WAIT_MS = 4_000;
/** 20 rows a page; 200 pages is far beyond any real history and stops a runaway loop. */
const MAX_PAGES = 200;

/**
 * Every transaction dated on or after `since`, newest first, as Amazon lists them. Identical rows
 * are kept. The browser must be signed in (requireSignedIn).
 */
export async function collectTransactions(page: Page, since: CalendarDate): Promise<AmazonTransaction[]> {
  await page.goto(PAGES.transactions, { waitUntil: "load" });
  const kind = classifyAmazonUrl(page.url());
  if (kind !== "ok") throw new AmazonSessionError(`Transactions: Amazon redirected to ${page.url()} (${kind})`, kind);

  const nextData = await page.locator("script#__NEXT_DATA__").textContent();
  if (!nextData) throw new Error("Transactions page has no embedded data (script#__NEXT_DATA__)");
  const first = parseEmbeddedTransactions(nextData);
  const all = [...first.transactions];
  let nextKey = first.nextKey;

  for (let pages = 1; nextKey !== null && !reaches(all, since); pages++) {
    if (pages >= MAX_PAGES) throw new Error(`Transactions: stopped after ${MAX_PAGES} pages without reaching ${formatDate(since)}`);
    const response = await scrollForNextPage(page);
    const next = parseTransactionsResponse(await response.text());
    all.push(...next.transactions);
    nextKey = next.nextKey;
    await politeDelay();
  }

  return all.filter((t) => compareDates(t.date, since) >= 0);
}

/** The list is newest first, so once its last row is older than `since` nothing further is needed. */
function reaches(transactions: readonly AmazonTransaction[], since: CalendarDate): boolean {
  const oldest = transactions.at(-1);
  return oldest !== undefined && compareDates(oldest.date, since) < 0;
}

async function scrollForNextPage(page: Page): Promise<Response> {
  const response = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === TRANSACTIONS_PATH,
    { timeout: WHEEL_ATTEMPTS * WHEEL_WAIT_MS + 10_000 },
  );
  for (let attempt = 1; attempt <= WHEEL_ATTEMPTS; attempt++) {
    await page.getByText(ROW_TEXT).last().hover();
    await page.mouse.wheel(0, 5000);
    if (await settlesWithin(response, WHEEL_WAIT_MS)) break;
  }
  const res = await response;
  if (!res.ok()) throw new Error(`Transactions: get-transactions answered ${res.status()}`);
  return res;
}

function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((r) => setTimeout(() => r(false), ms)),
  ]);
}
