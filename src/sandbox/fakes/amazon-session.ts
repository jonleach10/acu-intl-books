// In-memory fake of the app's Amazon profile, an AmazonSessionPort with no browser. A test or the sandbox
// says what the profile holds, where each window lands, and how the admin finishes in it. A window's wait ends
// when the script says, or when the test calls `finish` (the admin signed in, or closed the window), or when the
// window is closed. Everything resolves at once, so nothing needs a timer.

import {
  AmazonProfileInUseError,
  type AmazonSessionPort,
  type AmazonWindow,
  type CookieStatus,
  openFailure,
  type PageKind,
  type SignInCookies,
  type WaitOutcome,
} from "../../shared/amazon/session";

/** One window: where it lands, and, if given, how its wait ends and the cookies then. */
export interface FakeWindowScript {
  landed: PageKind;
  /** Absent: the wait goes on until `finish` or the window closes. */
  outcome?: WaitOutcome;
  /** The sign-in cookies a sign-in in this window leaves; the profile's when absent. */
  cookies?: CookieStatus;
}

/** When the profile's lasting sign-in cookie ends, in Playwright's seconds since 1970, and how much later a new one does. */
const FIRST_END = 1_790_000_000;
const RENEWAL = 31_536_000;

export class FakeAmazonSession implements AmazonSessionPort {
  /** What the profile holds: no profile yet, or its sign-in cookies. */
  profile: CookieStatus | "none";
  /** Another browser has the profile open, so no browser starts on it: not the quiet check's, not the window. */
  inUseElsewhere = false;
  /** What starting a browser throws, for the quiet check and the window, such as when Chromium isn't there. */
  openFails: Error | null = null;
  /** The window opens and Amazon doesn't load: what Playwright throws. Goes through the real port's `openFailure`. */
  loadFails: Error | null = null;
  /** That load failed because the admin closed the window. */
  closedWhileLoading = false;
  /** One script per window, in order. After them, a window lands on the order history when signed in, else on sign-in. */
  scripts: FakeWindowScript[] = [];
  quietChecks = 0;
  windowsOpened = 0;
  windowsOpen = 0;
  fronted = 0;
  /** The timeout each wait was given. */
  waits: number[] = [];
  private ending: ((outcome: WaitOutcome) => void) | null = null;
  private cookiesNow: CookieStatus | null = null;
  /** When the profile's lasting cookie ends. */
  private lastsUntil = FIRST_END;
  /** The admin signed in in the open window, so its lasting cookie is a new one. */
  private renewed = false;

  constructor(opts: { profile?: CookieStatus | "none" } = {}) {
    this.profile = opts.profile ?? "none";
  }

  async quietCheck(): Promise<CookieStatus | "none"> {
    this.quietChecks++;
    // With no profile yet, no browser starts, so nothing about one can fail.
    if (this.profile !== "none") this.startBrowser();
    return this.profile;
  }

  /** Chromium opens a profile in one browser at a time, the app's own window included. */
  private startBrowser(): void {
    if (this.inUseElsewhere || this.windowsOpen > 0) throw new AmazonProfileInUseError("The profile is in use");
    if (this.openFails !== null) throw this.openFails;
  }

  async open(): Promise<AmazonWindow> {
    this.startBrowser();
    if (this.loadFails !== null) throw await openFailure(this.loadFails, async () => this.closedWhileLoading);
    const script = this.scripts.shift() ?? { landed: this.profile === "persistent" ? "ok" : "signin" };
    this.windowsOpened++;
    this.windowsOpen++;
    this.cookiesNow = null;
    this.renewed = false;
    const cookiesAtOpen = this.signInCookies();
    if (script.cookies) this.signIn(script.cookies);
    let closed = false;
    const ended = new Promise<WaitOutcome>((resolve) => {
      this.ending = resolve;
      if (script.outcome) resolve(script.outcome);
    });
    return {
      landed: script.landed,
      cookiesAtOpen,
      waitForOrderHistory: async (timeoutMs) => {
        this.waits.push(timeoutMs);
        const outcome = await ended;
        // The profile keeps a lasting cookie however the wait ended, as Chromium's does.
        if (this.cookieStatus() === "persistent") {
          this.profile = "persistent";
          if (this.renewed) this.lastsUntil += RENEWAL;
          this.renewed = false;
        }
        return outcome;
      },
      signInCookies: async () => this.signInCookies(),
      bringToFront: async () => {
        this.fronted++;
      },
      close: async () => {
        if (closed) return;
        closed = true;
        this.windowsOpen--;
        this.ending?.("closed");
        this.ending = null;
      },
    };
  }

  /** The admin finishes in the open window: the order history loads (with these cookies), or they close it. */
  finish(outcome: WaitOutcome, cookies?: CookieStatus): void {
    if (this.ending === null) throw new Error("No Amazon window is waiting");
    if (cookies) this.signIn(cookies);
    this.ending(outcome);
    this.ending = null;
  }

  /** A sign-in in the open window leaves these cookies; a lasting one is new, so it ends later. */
  private signIn(cookies: CookieStatus): void {
    this.cookiesNow = cookies;
    this.renewed = cookies === "persistent";
  }

  private cookieStatus(): CookieStatus {
    return this.cookiesNow ?? (this.profile === "none" ? "missing" : this.profile);
  }

  private signInCookies(): SignInCookies {
    const status = this.cookieStatus();
    if (status !== "persistent") return { status, lastsUntil: null };
    return { status, lastsUntil: this.renewed ? this.lastsUntil + RENEWAL : this.lastsUntil };
  }
}
