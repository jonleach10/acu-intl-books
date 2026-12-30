// Lists and downloads an order's documents from its invoice popover
// (/your-orders/invoice/popover?orderId=…), which opens as a page on its own.
//
// The popover is a `ul.invoice-list` of links: "Printable Order Summary" (an HTML page),
// "Invoice" or "Invoice 1…n" and "Credit note" (PDFs under /documents/download/<uuid>/), and
// sometimes "Request Invoice" (a contact form, ignored). The labels are English: the account is
// read in English.
//
// The uuid in a download link changes on every visit, but the PDF behind it does not (same bytes
// on two downloads), so a document's id is a hash of its content.

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
import type { OrderDocument } from "../match";
import type { SessionErrorKind } from "./errors";
import { AMAZON_ORIGIN, classifyAmazonUrl, invoicePopoverUrl } from "./pages";
import { AmazonSessionError } from "./session";

export const INVOICE_LIST_LINKS = "ul.invoice-list a";

export type DocumentKind = OrderDocument["kind"];

export interface DocumentLink {
  orderId: string;
  kind: DocumentKind;
  /** Valid for this visit only. */
  url: string;
}

export interface DownloadedDocument {
  orderId: string;
  kind: DocumentKind;
  /** Stable across runs (documentId). */
  id: string;
  path: string;
}

export interface LinkText {
  text: string;
  href: string;
}

const DOWNLOAD_PATH = /^(?:\/-\/[a-z]{2})?\/documents\/download\/([0-9a-f-]{36})\/invoice\.pdf$/;
const IGNORED_LABELS = new Set(["request invoice"]);

/** Turns the popover's links into documents. Throws on a label it does not know. */
export function parseInvoiceList(orderId: string, links: readonly LinkText[]): DocumentLink[] {
  const docs: DocumentLink[] = [];
  for (const { text, href } of links) {
    const label = text.replace(/\s+/g, " ").trim().toLowerCase();
    if (IGNORED_LABELS.has(label)) continue;
    const kind = documentKind(label);
    if (!kind) throw new Error(`Unknown invoice list entry ${JSON.stringify(text)} on order ${orderId}`);

    const url = new URL(href, AMAZON_ORIGIN);
    checkLink(kind, url, orderId);
    if (docs.some((d) => d.url === url.href)) throw new Error(`Order ${orderId} lists ${url.href} twice`);
    docs.push({ orderId, kind, url: url.href });
  }
  return docs;
}

function documentKind(label: string): DocumentKind | null {
  if (label === "printable order summary") return "order-summary";
  if (/^invoice( \d+)?$/.test(label)) return "invoice";
  if (/^credit note( \d+)?$/.test(label)) return "credit-note";
  return null;
}

function checkLink(kind: DocumentKind, url: URL, orderId: string): void {
  if (kind === "order-summary") {
    if (url.searchParams.get("orderID") !== orderId) {
      throw new Error(`Order ${orderId} links the summary of a different order: ${url.href}`);
    }
  } else if (!DOWNLOAD_PATH.test(url.pathname)) {
    throw new Error(`Order ${orderId} lists a ${kind} that is not a document download: ${url.href}`);
  }
}

/**
 * The first 16 hex digits of the PDF's SHA-256. The summary is printed fresh on every run, so its
 * bytes differ each time; an order has one, so it is just `order-summary`.
 */
export function documentId(kind: DocumentKind, pdf: Buffer): string {
  if (kind === "order-summary") return "order-summary";
  return createHash("sha256").update(pdf).digest("hex").slice(0, 16);
}

export function documentFileName(doc: Pick<DownloadedDocument, "kind" | "id">): string {
  return doc.kind === "order-summary" ? "order-summary.pdf" : `${doc.kind}-${doc.id}.pdf`;
}

/** The documents of one order. The browser must be signed in (requireSignedIn). */
export async function listOrderDocuments(page: Page, orderId: string): Promise<DocumentLink[]> {
  await page.goto(invoicePopoverUrl(orderId), { waitUntil: "domcontentloaded" });
  const kind = classifyAmazonUrl(page.url());
  if (kind !== "ok") throw new AmazonSessionError(`Invoice list: Amazon redirected to ${page.url()} (${kind})`, kind);

  const links: LinkText[] = [];
  for (const link of await page.locator(INVOICE_LIST_LINKS).all()) {
    links.push({ text: await link.innerText(), href: (await link.getAttribute("href")) ?? "" });
  }
  return parseInvoiceList(orderId, links);
}

/**
 * Saves a document to <downloads>/<orderId>/. PDFs are fetched with the profile's cookies. The
 * summary is an HTML page, printed to PDF in a headless browser that borrows the sign-in, since
 * Chromium prints only when headless and the profile runs headed.
 */
export async function downloadDocument(
  context: BrowserContext,
  link: DocumentLink,
  downloads: string,
): Promise<DownloadedDocument> {
  const pdf = link.kind === "order-summary" ? await printSummary(context, link.url) : await fetchPdf(context, link);
  const doc = { orderId: link.orderId, kind: link.kind, id: documentId(link.kind, pdf) };
  const dir = join(downloads, doc.orderId);
  await mkdir(dir, { recursive: true });
  const path = join(dir, documentFileName(doc));
  await writeFile(path, pdf);
  return { ...doc, path };
}

async function fetchPdf(context: BrowserContext, link: DocumentLink): Promise<Buffer> {
  const response = await context.request.get(link.url);
  if (!response.ok()) throw new Error(`Download of ${link.kind} ${link.url} answered ${response.status()}`);
  const body = await response.body();
  // A lapsed session answers 200 with the sign-in page, so check the file is a PDF.
  if (body.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new AmazonSessionError(
      `Download of ${link.kind} ${link.url} is not a PDF (${response.headers()["content-type"]})`,
      notPdfKind(response.url()),
    );
  }
  return body;
}

/**
 * What answered a download that isn't a PDF, by the address the request ended at after its redirects: the sign-in or a
 * CAPTCHA when it was sent there. Anything else, the download's own address included, is a page the tools don't know.
 */
export function notPdfKind(endedAt: string): SessionErrorKind {
  const kind = classifyAmazonUrl(endedAt);
  return kind === "ok" ? "foreign" : kind;
}

async function printSummary(context: BrowserContext, url: string): Promise<Buffer> {
  const browser = await chromium.launch({ headless: true });
  try {
    const printing = await browser.newContext({ storageState: await context.storageState() });
    const page = await printing.newPage();
    await page.goto(url, { waitUntil: "load" });
    const kind = classifyAmazonUrl(page.url());
    if (kind !== "ok") throw new AmazonSessionError(`Order summary: Amazon redirected to ${page.url()} (${kind})`, kind);
    return await page.pdf({ format: "A4", printBackground: true });
  } finally {
    await browser.close();
  }
}
