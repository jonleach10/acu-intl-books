// The app's Amazon profile in Playwright: the quiet check in a hidden browser, and the visible window the admin
// signs in in. Thin Playwright code with no unit tests, as the live Amazon port; the decisions are in session.ts and
// the app's AppAmazon, tested on the fake. Only realPorts reaches this file, by dynamic import, so Playwright loads
// only when the app uses Amazon, and the structural guard keeps the sandbox off it (the playwright package rule).
//
// The admin types the password and the text code, approves a passkey or the Amazon app, and solves any CAPTCHA, in
// the window. This file never types, presses, reads the page or runs script in it: it watches the address of each of
// the window's tabs and reads the sign-in cookies' names, domains and expiry through readSignInCookies, never a
// value. tests/amazon-live-window-source.test.ts holds it to that, and to opening only the profile it is given.

import { existsSync } from "node:fs";
import { chromium, type BrowserContext, type Page } from "playwright";
import { classifyAmazonUrl, isOrderHistoryUrl, PAGES } from "../../tools/amazon-receipts/amazon/pages";
import {
  AmazonProfileInUseError,
  openFailure,
  readSignInCookies,
  type AmazonSessionPort,
  type AmazonWindow,
  type SignInCookies,
  type WaitOutcome,
} from "./session";

/** The same window size as the CLI's sign-in. */
const VIEWPORT = { width: 1280, height: 900 };

/** How long to give Chromium to let go of the profile after the window closes, before reading it once more. */
const PROFILE_RELEASE_MS = 1_000;

/** The app's profile at `profileDir`. The entry point names the folder; this file never picks one. */
export function liveAmazonSession(opts: { profileDir: string }): AmazonSessionPort {
  const { profileDir } = opts;
  return {
    quietCheck: async () => {
      // A GET never makes a profile: with no folder yet, no browser starts.
      if (!existsSync(profileDir)) return "none";
      return (await readProfile(profileDir)).status;
    },
    open: async () => {
      const context = await launch(profileDir, false);
      try {
        // Read before the first page loads, so Amazon hasn't changed them yet.
        const cookiesAtOpen = readSignInCookies(await context.cookies());
        const page = context.pages()[0] ?? (await context.newPage());
        await page.goto(PAGES.orders, { waitUntil: "domcontentloaded" });
        return amazonWindow(context, page, cookiesAtOpen, () => readProfileAfterClose(profileDir));
      } catch (err) {
        const failure = await openFailure(err, () => windowCloses(context));
        await context.close().catch(() => {});
        throw failure;
      }
    },
  };
}

/** How long a close may take to show after the load it stopped has failed. Playwright gives the failure first. */
const CLOSE_SHOWS_MS = 1_000;

/** Whether the window has closed, or does so now. One tab is the whole window while the first page loads. */
export async function windowCloses(context: BrowserContext): Promise<boolean> {
  if (context.pages().length === 0) return true;
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), CLOSE_SHOWS_MS);
    const closed = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    context.once("close", closed);
    for (const tab of context.pages()) tab.once("close", closed);
  });
}

async function launch(profileDir: string, headless: boolean): Promise<BrowserContext> {
  try {
    return await chromium.launchPersistentContext(profileDir, { headless, viewport: VIEWPORT });
  } catch (err) {
    // Chromium keeps a profile to one browser at a time.
    if (err instanceof Error && /ProcessSingleton|SingletonLock|profile.*in use/i.test(err.message))
      throw new AmazonProfileInUseError("The app's Amazon profile is open in another browser", { cause: err });
    throw err;
  }
}

/** The sign-in cookies the profile keeps, read in a hidden browser that loads no page. */
async function readProfile(profileDir: string): Promise<SignInCookies> {
  const hidden = await launch(profileDir, true);
  try {
    return readSignInCookies(await hidden.cookies());
  } finally {
    await hidden.close().catch(() => {});
  }
}

/** As readProfile, once the window has closed: Chromium may hold the profile for a moment, so one more try. */
async function readProfileAfterClose(profileDir: string): Promise<SignInCookies> {
  try {
    return await readProfile(profileDir);
  } catch (err) {
    if (!(err instanceof AmazonProfileInUseError)) throw err;
    await new Promise((resolve) => setTimeout(resolve, PROFILE_RELEASE_MS));
    return readProfile(profileDir);
  }
}

function amazonWindow(
  context: BrowserContext,
  page: Page,
  cookiesAtOpen: SignInCookies,
  profileAfterClose: () => Promise<SignInCookies>,
): AmazonWindow {
  let closed = false;
  context.once("close", () => (closed = true));
  return {
    landed: classifyAmazonUrl(page.url()),
    cookiesAtOpen,
    // Amazon's sign-in may open a tab of its own, or close the one it started in, so every tab counts.
    waitForOrderHistory: (timeoutMs) =>
      new Promise<WaitOutcome>((resolve) => {
        let done = false;
        const finish = (outcome: WaitOutcome): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          context.off("page", follow);
          context.off("close", onClose);
          resolve(outcome);
        };
        const onClose = (): void => finish("closed");
        const check = (tab: Page): void => {
          if (!isOrderHistoryUrl(tab.url())) return;
          void tab
            .waitForLoadState("domcontentloaded")
            .catch(() => {})
            .then(() => finish("loaded"));
        };
        const follow = (tab: Page): void => {
          tab.on("framenavigated", (frame) => {
            if (frame === tab.mainFrame()) check(tab);
          });
          tab.on("close", () => {
            if (context.pages().length === 0) finish("closed");
          });
          check(tab);
        };
        const timer = setTimeout(() => finish("timed-out"), timeoutMs);
        if (closed || context.pages().length === 0) return finish("closed");
        context.on("page", follow);
        context.on("close", onClose);
        for (const tab of context.pages()) follow(tab);
      }),
    signInCookies: async () => {
      if (!closed) {
        try {
          return readSignInCookies(await context.cookies());
        } catch (err) {
          if (!closed) throw err;
        }
      }
      return profileAfterClose();
    },
    bringToFront: async () => {
      const tabs = context.pages();
      await (tabs[tabs.length - 1] ?? page).bringToFront();
    },
    close: () => context.close().catch(() => {}),
  };
}
