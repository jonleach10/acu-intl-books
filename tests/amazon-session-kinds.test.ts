// What Amazon showed in place of the page asked for: every throw of AmazonSessionError in the live port's modules says
// which kind it was, and keeps the command line's message to the letter. The pages are stand-ins that only say where
// they ended up, so no browser starts. Synthetic addresses, order IDs and download uuids.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type BrowserContext, chromium, type Page, request } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collectTransactions } from "../src/tools/amazon-receipts/amazon/collect-transactions";
import { AmazonSessionError, type SessionErrorKind, throwIfLapsed } from "../src/tools/amazon-receipts/amazon/errors";
import { downloadDocument, listOrderDocuments, notPdfKind } from "../src/tools/amazon-receipts/amazon/orders";
import { requireSignedIn } from "../src/tools/amazon-receipts/amazon/session";
import { d, O1 } from "./amazon-receipts-fakes";

const SIGN_IN = "https://www.amazon.de/ap/signin?openid=demo";
const CAPTCHA = "https://www.amazon.de/errors/validateCaptcha?demo=1";
const FOREIGN = "https://elsewhere.example.test/demo-page?from=amazon";
const DOWNLOAD = "https://www.amazon.de/documents/download/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/invoice.pdf";
const SUMMARY = `https://www.amazon.de/gp/css/summary/print.html?orderID=${O1}`;

const REDIRECTS: [SessionErrorKind, string][] = [
  ["signin", SIGN_IN],
  ["captcha", CAPTCHA],
  ["foreign", FOREIGN],
];

/** A page that ends up at `url`, whatever is asked of it. */
const pageAt = (url: string): Page => ({ goto: async () => null, url: () => url }) as unknown as Page;

/** A profile whose download ends at `url` with this body. */
const answering = (url: string, body: string): BrowserContext =>
  ({
    request: {
      get: async () => ({
        ok: () => true,
        status: () => 200,
        url: () => url,
        body: async () => Buffer.from(body),
        headers: () => ({ "content-type": "text/html" }),
      }),
    },
  }) as unknown as BrowserContext;

async function thrown(work: Promise<unknown>): Promise<AmazonSessionError> {
  const err = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AmazonSessionError);
  return err as AmazonSessionError;
}

afterEach(() => void vi.restoreAllMocks());

describe("AmazonSessionError's kind", () => {
  it.each<[SessionErrorKind, string, string]>([
    ["signin", SIGN_IN, "Not signed in to amazon.de. Sign in to Amazon in the app."],
    ["captcha", CAPTCHA, "Amazon is asking for a CAPTCHA. Sign in to Amazon in the app and solve it there."],
    ["foreign", FOREIGN, `Unexpected page after opening order history: ${FOREIGN}`],
  ])("is %s from the sign-in check", async (kind, url, message) => {
    expect(await thrown(requireSignedIn(pageAt(url)))).toMatchObject({ kind, message });
  });

  it.each(REDIRECTS)("is %s from the transactions page", async (kind, url) => {
    const message = `Transactions: Amazon redirected to ${url} (${kind})`;
    expect(await thrown(collectTransactions(pageAt(url), d(1)))).toMatchObject({ kind, message });
  });

  it.each(REDIRECTS)("is %s from the invoice list", async (kind, url) => {
    const message = `Invoice list: Amazon redirected to ${url} (${kind})`;
    expect(await thrown(listOrderDocuments(pageAt(url), O1))).toMatchObject({ kind, message });
  });

  it.each(REDIRECTS)("is %s from the order summary", async (kind, url) => {
    const printing = { newContext: async () => ({ newPage: async () => pageAt(url) }), close: async () => {} };
    vi.spyOn(chromium, "launch").mockResolvedValue(printing as never);
    const context = { storageState: async () => ({}) } as unknown as BrowserContext;
    const message = `Order summary: Amazon redirected to ${url} (${kind})`;
    const work = downloadDocument(context, { orderId: O1, kind: "order-summary", url: SUMMARY }, "/demo/never-made");
    expect(await thrown(work)).toMatchObject({ kind, message });
  });

  it.each<[SessionErrorKind, string]>([...REDIRECTS, ["foreign", DOWNLOAD]])(
    "is %s from a download that isn't a PDF and ended at %s",
    async (kind, url) => {
      const context = answering(url, "<!doctype html><title>Demo page</title>");
      const work = downloadDocument(context, { orderId: O1, kind: "invoice", url: DOWNLOAD }, "/demo/never-made");
      // The message names the link asked for, as before, and not where it ended.
      const message = `Download of invoice ${DOWNLOAD} is not a PDF (text/html)`;
      expect(await thrown(work)).toMatchObject({ kind, message });
      expect(notPdfKind(url)).toBe(kind);
    },
  );
});

describe("where a download ended", () => {
  let server: Server | null = null;
  afterEach(async () => {
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(null)));
    server = null;
  });

  it("is the address after the redirects, as Playwright's response gives it", async () => {
    server = createServer((req, res) => {
      if (req.url === "/invoice.pdf") res.writeHead(302, { location: "/ap/signin" }).end();
      else res.writeHead(200, { "content-type": "text/html", connection: "close" }).end("<title>Demo sign-in</title>");
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const context = await request.newContext();
    try {
      const response = await context.get(`${origin}/invoice.pdf`);
      expect([response.status(), response.url()]).toEqual([200, `${origin}/ap/signin`]);
    } finally {
      await context.dispose();
    }
  });
});

describe("throwIfLapsed", () => {
  it("does nothing for a result whose session didn't lapse", () => {
    expect(() => throwIfLapsed({ sessionLapsed: null })).not.toThrow();
  });

  it.each(REDIRECTS)("gives the error back as %s, with no address and nothing wrapped", async (kind) => {
    const err = await thrown((async () => throwIfLapsed({ sessionLapsed: kind }))());
    expect(err.kind).toBe(kind);
    expect(err.message).not.toMatch(/:\/\/|amazon\.de/);
    expect(err.cause).toBeUndefined();
  });
});
