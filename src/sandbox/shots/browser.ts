// The screenshot stage's browser (docs/sandbox.md, stage 2). The only file the structural guard lets import
// playwright, and only files in this folder may import it (door 12).
// It starts a fresh, headless Chromium with a temporary profile, fenced four ways so it reaches only the app on 127.0.0.1:
//   1. every request goes through isAllowedUrl, and anything else is aborted and its host recorded;
//   2. service workers are blocked, so no request gets round the filter;
//   3. no host name resolves except 127.0.0.1;
//   4. every other address goes to a proxy on a port where nothing listens. Chromium sends loopback direct.
// tests/shots-browser-source.test.ts checks the fences stay and that no saved profile is ever opened.

import { chromium, type Browser, type Page } from "playwright";
import type { MadeUpFile } from "./made-up-file";
import { isAllowedUrl } from "./url";

export const CHROMIUM_MISSING = "Chromium isn't installed for Playwright. Run npx playwright install chromium.";

/** Chromium flags for fences 3 and 4. Port 9 is the discard port: nothing listens there. */
const FENCE_ARGS = ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--proxy-server=http://127.0.0.1:9"];

export interface Viewport {
  width: number;
  height: number;
}

/** An ARIA role, as Playwright finds elements by. */
export type Role = Parameters<Page["getByRole"]>[0];

/**
 * A page with a scene's steps and nothing else. Playwright's own page, its context and its browser stay in this
 * file, so no other module can lift the request filter or start another browser (pr-review of 59f09d2).
 */
export interface ShotPage {
  /** Goes to a path on the app, such as "/" or "/?token=…". */
  goto(path: string): Promise<void>;
  /** Clicks the element with this role and accessible name. */
  click(role: Role, name: string): Promise<void>;
  /** Types the text into the field with this role and accessible name, replacing what it held. */
  fill(role: Role, name: string, text: string): Promise<void>;
  /** Clicks the button that opens the Mac's file window, and answers the window with this file. */
  giveFile(button: string, file: MadeUpFile): Promise<void>;
  /** Waits until the text shows, and throws if it doesn't within 5 seconds, or `withinMs`. */
  expectText(text: string, withinMs?: number): Promise<void>;
  /** The whole page as a PNG, with animations stopped and the caret hidden. */
  screenshot(): Promise<Uint8Array>;
  close(): Promise<void>;
}

const STEP_TIMEOUT_MS = 5_000;

export interface ShotBrowser {
  /** A page in its own fresh context, fenced to the app at `port`. */
  newPage(viewport: Viewport): Promise<ShotPage>;
  /** The host of every request the filter aborted or the app's CSP refused, in order, for shots.md. */
  blockedHosts(): string[];
  /** Chromium's version, for shots.md. */
  version(): string;
  close(): Promise<void>;
}

/** Starts the fenced Chromium for the app listening on 127.0.0.1 at `port`. */
export async function openShotBrowser(port: number): Promise<ShotBrowser> {
  let browser: Browser;
  try {
    browser = await chromium.launch({ headless: true, args: FENCE_ARGS });
  } catch (err) {
    if (err instanceof Error && err.message.includes("Executable doesn't exist"))
      throw new Error(CHROMIUM_MISSING, { cause: err });
    throw err;
  }
  const blocked: string[] = [];

  return {
    newPage: async (viewport) => {
      const context = await browser.newContext({
        viewport,
        serviceWorkers: "block",
        acceptDownloads: false,
        reducedMotion: "reduce",
      });
      await context.route("**/*", async (route) => {
        const url = route.request().url();
        if (isAllowedUrl(url, port)) return route.continue();
        blocked.push(hostOf(url));
        return route.abort("blockedbyclient");
      });
      // The app's CSP refuses an off-site style, font, script or fetch inside Chromium, before the filter above could
      // see it. Each refusal is recorded as blocked too, so a screen reaching outside the app still fails the run
      // (pr-review of 16e8728).
      await context.exposeBinding("__shotsRefused", (_source, uri: unknown) => void blocked.push(hostOf(String(uri))));
      await context.addInitScript({
        content: "document.addEventListener('securitypolicyviolation', (e) => window.__shotsRefused(e.blockedURI));",
      });
      const page = await context.newPage();
      return {
        goto: async (path) => {
          if (!path.startsWith("/")) throw new Error(`A scene goes to a path on the app, not ${path}`);
          await page.goto(`http://127.0.0.1:${port}${path}`);
        },
        click: (role, name) => page.getByRole(role, { name }).click({ timeout: STEP_TIMEOUT_MS }),
        fill: (role, name, text) => page.getByRole(role, { name }).fill(text, { timeout: STEP_TIMEOUT_MS }),
        giveFile: async (button, file) => {
          const payload = payloadOf(file);
          const [chooser] = await Promise.all([
            page.waitForEvent("filechooser", { timeout: STEP_TIMEOUT_MS }),
            page.getByRole("button", { name: button }).click({ timeout: STEP_TIMEOUT_MS }),
          ]);
          await chooser.setFiles(payload);
        },
        expectText: (text, withinMs = STEP_TIMEOUT_MS) =>
          page.getByText(text).first().waitFor({ state: "visible", timeout: withinMs }),
        screenshot: () => page.screenshot({ fullPage: true, animations: "disabled", caret: "hide" }),
        close: () => context.close(),
      };
    },
    blockedHosts: () => [...blocked],
    version: () => browser.version(),
    close: () => browser.close(),
  };
}

/**
 * A made-up file as Playwright takes one from memory. Given a string, Playwright opens the file at that path, so only bytes
 * pass, copied into an object of this function's own.
 */
function payloadOf(file: MadeUpFile): { name: string; mimeType: string; buffer: Buffer } {
  const bytes: unknown = file?.bytes;
  if (!(bytes instanceof Uint8Array)) throw new Error("A scene gives the page a made-up file's bytes, never a path");
  return { name: file.name, mimeType: file.type, buffer: Buffer.from(bytes) };
}

/** The host only, never the path or query, so a blocked request's details stay out of the report. */
function hostOf(url: string): string {
  try {
    return new URL(url).host || "(no host)";
  } catch {
    return "(not a URL)";
  }
}
