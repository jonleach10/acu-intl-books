// The app's Amazon sign-in: the session port, the pure decisions about a sign-in, and every text the admin
// reads about it. Types and pure functions only, so any module may import this one. The real port is Playwright, in
// live-window.ts beside this file, reached only by realPorts' dynamic import; the fake is
// src/sandbox/fakes/amazon-session.ts. The app never sees, stores or types the password: the admin signs in in the
// visible window, and the app reads only where the window is and the sign-in cookies' names, domains and expiry.

import { AMAZON_ORIGIN, signInCookieStatus, type PageKind } from "../../tools/amazon-receipts/amazon/pages";

export type { PageKind };

/** What the profile's amazon.de sign-in cookies say (signInCookieStatus): kept, ends with the window, or none. */
export type CookieStatus = "persistent" | "session-only" | "missing";

/**
 * The sign-in cookies as the app reads them: their status, and when the lasting sign-in cookie ends, in seconds since
 * 1970 (Playwright's `expires`), or null when there is none. A new sign-in gives a new cookie that ends later.
 */
export interface SignInCookies {
  status: CookieStatus;
  lastsUntil: number | null;
}

/** A browser cookie as the app may read it: its name, domain and expiry, never its value. */
export interface CookieMeta {
  name: string;
  domain: string;
  expires: number;
}

/** The only way the app reads Amazon's cookies: names, domains and expiry, never a value. */
export function readSignInCookies(cookies: readonly CookieMeta[]): SignInCookies {
  const ends = cookies
    .filter((c) => c.name === "at-acbde" && isAmazonDe(c.domain) && c.expires !== -1)
    .map((c) => c.expires);
  return { status: signInCookieStatus(cookies), lastsUntil: ends.length > 0 ? Math.max(...ends) : null };
}

function isAmazonDe(domain: string): boolean {
  return domain === "amazon.de" || domain.endsWith(".amazon.de");
}

/** How the wait for the order history ended. */
export type WaitOutcome = "loaded" | "closed" | "timed-out";

/** The app's Amazon profile on this Mac. */
export interface AmazonSessionPort {
  /** Reads the profile's sign-in cookies in a hidden browser, loading no page. "none" when there is no profile yet. */
  quietCheck(): Promise<CookieStatus | "none">;
  /**
   * Opens the visible window on the store's order history. Throws AmazonProfileInUseError when it is open elsewhere,
   * and what `openFailure` says when Amazon doesn't load.
   */
  open(): Promise<AmazonWindow>;
}

/** The visible window, open on Amazon. */
export interface AmazonWindow {
  /** Where the order history load ended. */
  landed: PageKind;
  /** The profile's sign-in cookies as the window opened, before Amazon could change them. */
  cookiesAtOpen: SignInCookies;
  /** Waits until the order history loads in any of the window's tabs, the window closes, or the time is up. */
  waitForOrderHistory(timeoutMs: number): Promise<WaitOutcome>;
  /** The sign-in cookies now; once the window has closed, what the profile kept. */
  signInCookies(): Promise<SignInCookies>;
  bringToFront(): Promise<void>;
  close(): Promise<void>;
}

/** Chromium refused the profile: another browser has it open. */
export class AmazonProfileInUseError extends Error {
  /** What a problem report and the server's log say of it. */
  override name = "AmazonProfileInUseError";
}

/** The window opened, and Amazon couldn't be reached from this Mac. */
export class AmazonUnreachableError extends Error {
  override name = "AmazonUnreachableError";
}

/** The window closed while Amazon was loading: the admin closed it, which is a cancel. */
export class AmazonWindowClosedError extends Error {
  override name = "AmazonWindowClosedError";
}

/** Chromium's name for a page that didn't load, in Playwright's message: capitals and underscores, at most 40. */
const NET_ERROR = /\bnet::(ERR_[A-Z_]{1,36})(?![A-Za-z0-9_])/;
/** How deep a wrapped error's causes are looked at. */
const MAX_CAUSES = 5;

/** That name, such as ERR_NAME_NOT_RESOLVED, from the error or one it wraps: the one part of its text a log may hold. */
export function netError(err: unknown): string | null {
  let at = err;
  for (let depth = 0; depth < MAX_CAUSES && at instanceof Error; depth++) {
    const name = NET_ERROR.exec(at.message)?.[1];
    if (name !== undefined) return name;
    at = at.cause;
  }
  return null;
}

/** Chromium's names for a connection that isn't there: this Mac's, or the way to Amazon. */
const NO_CONNECTION: ReadonlySet<string | null> = new Set([
  "ERR_INTERNET_DISCONNECTED",
  "ERR_NAME_NOT_RESOLVED",
  "ERR_NETWORK_CHANGED",
  "ERR_ADDRESS_UNREACHABLE",
  "ERR_CONNECTION_TIMED_OUT",
]);

/**
 * What open() throws when Amazon didn't load in the window. `closes`: whether the window closes, or has closed. A close
 * stops the load, which Chromium calls ERR_ABORTED as it does other stops, so only the window itself can say.
 */
export async function openFailure(err: unknown, closes: () => Promise<boolean>): Promise<unknown> {
  if (NO_CONNECTION.has(netError(err))) return new AmazonUnreachableError("Amazon couldn't be reached", { cause: err });
  return (await closes())
    ? new AmazonWindowClosedError("The window closed while Amazon was loading", { cause: err })
    : err;
}

/** The store v1 reads: pages.ts knows amazon.de only. */
export const SUPPORTED_STORE = new URL(AMAZON_ORIGIN).host;

/**
 * Whether the program buys from Amazon, and whether the app can read its store. Settings takes any host name, so
 * amazon.de and www.amazon.de, in any case, are the same store.
 */
export function storeState(store: string | null): "none" | "supported" | "unsupported" {
  if (store === null) return "none";
  return bareHost(store) === bareHost(SUPPORTED_STORE) ? "supported" : "unsupported";
}

function bareHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

/** What the app does once the window has loaded the order history, or been sent elsewhere. */
export function afterLanding(kind: PageKind): "check-cookie" | "wait" | "unexpected" {
  switch (kind) {
    case "ok":
      return "check-cookie";
    case "signin":
    case "captcha":
      return "wait"; // The admin signs in, or solves the CAPTCHA, in the window.
    case "foreign":
      return "unexpected";
  }
}

/**
 * Whether a sign-in worked: the sign-in will outlast the window, and either the order history loaded or a
 * new lasting cookie arrived while the window was open. Amazon's own sign-ins, a passkey or the Amazon app, can close
 * the window or leave it short of the order history after the cookie is saved. A new cookie ends later than the one
 * the window opened with, if any: the same cookie is one Amazon didn't take, since it asked for a sign-in, so it
 * counts only with the orders. Signing in again after Amazon signed the profile out renews the cookie.
 */
export function afterSignIn(
  outcome: WaitOutcome,
  cookies: { now: SignInCookies; atOpen: SignInCookies },
): { signedIn: true } | { signedIn: false; reason: string } {
  const { now, atOpen } = cookies;
  if (outcome !== "loaded") {
    if (renewedInWindow(now, atOpen)) return { signedIn: true };
    return { signedIn: false, reason: outcome === "closed" ? AMAZON_TEXT.closed : AMAZON_TEXT.timedOut };
  }
  if (now.status === "persistent") return { signedIn: true };
  return { signedIn: false, reason: now.status === "session-only" ? AMAZON_TEXT.wontLast : AMAZON_TEXT.notSaved };
}

function renewedInWindow(now: SignInCookies, atOpen: SignInCookies): boolean {
  if (now.status !== "persistent" || now.lastsUntil === null) return false;
  return atOpen.lastsUntil === null || now.lastsUntil > atOpen.lastsUntil;
}

/** How long a sign-in may take before the window closes. */
export const SIGN_IN_WAIT_MS = 10 * 60_000;

/** Every text the admin reads about Amazon. Run lines are ASCII, since they can reach a log. */
export const AMAZON_TEXT = {
  /** Story 80, word for word. */
  banner: "Amazon is signed out, so Amazon rows can't get their invoices.",
  /** In the banner's place when the check at launch failed: Amazon may well be signed in. */
  unchecked: "The app couldn't check whether Amazon is signed in, so Amazon rows may not get their invoices.",
  /** Names no way of signing in: Amazon may ask for a password and a code, a passkey, or the Amazon app. */
  signingIn:
    "Sign in to Amazon in the window that opened. If Amazon offers Keep me signed in, select it. If a passkey doesn't work there, use your password or the Amazon app. The window closes when your orders show, or close it yourself if a page stops loading after you sign in.",
  thenRun: (what: string): string => `"${what}" starts once you're signed in.`,
  wontLast:
    "You signed in, but Amazon would forget it when the window closed. Sign in again, and if Amazon offers Keep me signed in, select it.",
  closed: "The Amazon window closed before you finished signing in. Sign in again when you're ready.",
  timedOut: "Signing in took more than 10 minutes, so the Amazon window closed. Sign in again when you're ready.",
  notSaved: "Your orders showed, but Amazon didn't save the sign-in. Sign in again.",
  inUseElsewhere: "The Amazon window from before is still open. Close it, then try again.",
  runUsing: "A run is using Amazon. Sign in when it finishes.",
  finishSigningIn: "Finish signing in, in the Amazon window, or click Cancel.",
  unexpected: "Amazon showed a page the app doesn't know, so Amazon rows can't get their invoices. Call support.",
  unsupported: (store: string): string => `The app reads only ${SUPPORTED_STORE} so far. Ask support about ${store}.`,
  noStore: "This program buys nothing from Amazon, so there's nothing to sign in to.",
  windowFailed: "The Amazon window didn't open. Try again, and call support if it keeps happening.",
  /** The window opened for a moment. The stuck panel under it says to check the connection. */
  unreachable:
    "The Amazon window closed because the app couldn't reach Amazon. Try again, and call support if it keeps happening.",
  /** A run's first line when it runs without Amazon. */
  skipLine: "Amazon is signed out, so this run leaves Amazon rows for the next run.",
  /** A run's line when Amazon signs out during it. */
  lapseLine: "Amazon signed out during the run, so the rest of the Amazon rows wait. Everything else goes on.",
  /** A run's line when Amazon shows a page the app doesn't know during it. `unexpected` is the notice after the run. */
  unexpectedLine:
    "Amazon showed a page the app doesn't know, so the rest of the Amazon rows wait. Everything else goes on.",
} as const;
