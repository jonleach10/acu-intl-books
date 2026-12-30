// Persistent, headed amazon.de browser profile. A person signs in to it by hand;
// every other run checks the session first and stops with a clear message if it has lapsed.

import { chromium, type BrowserContext, type Page } from "playwright";
import { AmazonSessionError } from "./errors";
import { classifyAmazonUrl, PAGES, type PageKind } from "./pages";

// The error lives in ./errors, so code that never opens a browser can use it without Playwright.
export { AmazonSessionError };

/** Opens the profile in `profileDir`, in a window of its own. */
export async function openAmazon(profileDir: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    viewport: { width: 1280, height: 900 },
  });
  const page = context.pages()[0] ?? (await context.newPage());
  return { context, page };
}

/** Opens the order history and reports where Amazon sent the browser. */
async function checkSession(page: Page): Promise<PageKind> {
  await page.goto(PAGES.orders, { waitUntil: "domcontentloaded" });
  return classifyAmazonUrl(page.url());
}

export async function requireSignedIn(page: Page): Promise<void> {
  const kind = await checkSession(page);
  if (kind === "signin") throw new AmazonSessionError("Not signed in to amazon.de. Sign in to Amazon in the app.", kind);
  if (kind === "captcha") {
    throw new AmazonSessionError("Amazon is asking for a CAPTCHA. Sign in to Amazon in the app and solve it there.", kind);
  }
  if (kind === "foreign") throw new AmazonSessionError(`Unexpected page after opening order history: ${page.url()}`, kind);
}

/** Random 2–5 s pause between page loads, to keep the request rate low. */
export function politeDelay(): Promise<void> {
  return new Promise((r) => setTimeout(r, 2000 + Math.random() * 3000));
}
