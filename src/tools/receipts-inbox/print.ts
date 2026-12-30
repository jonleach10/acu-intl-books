// Prints an email's HTML to PDF in headless Chromium, with JavaScript off: an email is untrusted
// content. Remote images still load, so a receipt keeps its logo and layout.

import { chromium } from "playwright";

export async function printHtml(html: string): Promise<Buffer> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
    await page.setContent(html, { waitUntil: "load", timeout: 30_000 });
    return await page.pdf({ format: "A4", printBackground: true, margin: { top: "12mm", bottom: "12mm", left: "10mm", right: "10mm" } });
  } finally {
    await browser.close();
  }
}
