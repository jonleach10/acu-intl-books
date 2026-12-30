// The app's Amazon sign-in decisions (#69, Seam 2): pure, with no browser. Where a store is supported, what a
// landing page means, what a finished sign-in means, and every text the admin reads.

import { describe, expect, it } from "vitest";
import {
  AMAZON_TEXT,
  afterLanding,
  afterSignIn,
  AmazonUnreachableError,
  AmazonWindowClosedError,
  netError,
  openFailure,
  readSignInCookies,
  storeState,
  type SignInCookies,
} from "../src/shared/amazon/session";

describe("storeState", () => {
  it("is none without a store, supported for amazon.de, and unsupported for any other store", () => {
    expect(storeState(null)).toBe("none");
    expect(storeState("www.amazon.de")).toBe("supported");
    expect(storeState("www.amazon.com")).toBe("unsupported");
    expect(storeState("amazon.de.example")).toBe("unsupported");
  });

  it("reads amazon.de as the same store, with or without www and in any case", () => {
    expect(storeState("amazon.de")).toBe("supported");
    expect(storeState("WWW.Amazon.De")).toBe("supported");
    expect(storeState("smile.amazon.de")).toBe("unsupported");
    expect(storeState("www.www.amazon.de")).toBe("unsupported");
  });
});

describe("afterLanding", () => {
  it("checks the cookie on the order history, waits on a sign-in page or a CAPTCHA, and calls any other page unexpected", () => {
    expect(afterLanding("ok")).toBe("check-cookie");
    expect(afterLanding("signin")).toBe("wait");
    expect(afterLanding("captcha")).toBe("wait");
    expect(afterLanding("foreign")).toBe("unexpected");
  });
});

describe("a page that didn't load in the window", () => {
  const load = (name: string) => new Error(`page.goto: net::${name} at https://amazon.example/planted`);
  const stays = async () => false;

  it.each([
    "ERR_INTERNET_DISCONNECTED",
    "ERR_NAME_NOT_RESOLVED",
    "ERR_NETWORK_CHANGED",
    "ERR_ADDRESS_UNREACHABLE",
    "ERR_CONNECTION_TIMED_OUT",
  ])("is a want of a connection for %s, however the window ends", async (name) => {
    for (const closes of [stays, async () => true]) {
      const failure = await openFailure(load(name), closes);
      expect(failure).toBeInstanceOf(AmazonUnreachableError);
      expect(netError(failure)).toBe(name);
    }
  });

  it("is a cancel when the window closes, and else the error as it was", async () => {
    // As Playwright words a close during a load, of the tab and of the whole browser.
    for (const message of ["net::ERR_ABORTED; maybe frame was detached?", "net::ERR_ABORTED at https://amazon.example"])
      expect(await openFailure(new Error(message), async () => true)).toBeInstanceOf(AmazonWindowClosedError);
    for (const err of [load("ERR_ABORTED"), load("ERR_CERT_DATE_INVALID"), new Error("Timeout 30000ms exceeded.")])
      expect(await openFailure(err, stays)).toBe(err);
  });

  it.each<[string, unknown, string | null]>([
    ["the name alone", load("ERR_CERT_DATE_INVALID"), "ERR_CERT_DATE_INVALID"],
    ["one it wraps", new Error("x", { cause: load("ERR_FAILED") }), "ERR_FAILED"],
    ["no other text", new Error("Went to https://amazon.example/ERR_PLANTED"), null],
    ["none with small letters", load("ERR_planted"), null],
    ["none that goes on in small letters or digits", load("ERR_FAILED7planted"), null],
    ["none longer than a name is", load(`ERR_${"A".repeat(37)}`), null],
    ["none from what isn't an error", { message: "net::ERR_FAILED" }, null],
  ])("gives the log %s", (_what, err, name) => {
    expect(netError(err)).toBe(name);
  });
});

// Playwright's `expires`, in seconds since 1970: a lasting cookie from an earlier sign-in, and one Amazon renewed.
const OLD_END = 1_790_000_000;
const NEW_END = 1_825_000_000;
const NONE: SignInCookies = { status: "missing", lastsUntil: null };
const SESSION: SignInCookies = { status: "session-only", lastsUntil: null };
const OLD: SignInCookies = { status: "persistent", lastsUntil: OLD_END };
const NEW: SignInCookies = { status: "persistent", lastsUntil: NEW_END };

describe("afterSignIn (story 78)", () => {
  it("is signed in when the order history loaded with a lasting cookie", () => {
    expect(afterSignIn("loaded", { now: NEW, atOpen: NONE })).toEqual({ signedIn: true });
    expect(afterSignIn("loaded", { now: OLD, atOpen: OLD })).toEqual({ signedIn: true });
  });

  // Amazon's own sign-ins, a passkey or the Amazon app, can close the window or leave it short of the order history
  // after the cookie is saved. Signing in again after Amazon signed the profile out renews a
  // lasting cookie that was already there, so it ends later than it did when the window opened.
  it.each([
    ["closed", "no cookie", NONE],
    ["closed", "a cookie that ended with the window", SESSION],
    ["closed", "an older lasting cookie Amazon no longer took", OLD],
    ["timed-out", "no cookie", NONE],
    ["timed-out", "an older lasting cookie Amazon no longer took", OLD],
  ] as const)(
    "on %s, is signed in when a lasting cookie arrived in the window (it had %s)",
    (outcome, _had, atOpen) => {
      expect(afterSignIn(outcome, { now: NEW, atOpen })).toEqual({ signedIn: true });
    },
  );

  it.each([
    ["loaded", SESSION, NONE, AMAZON_TEXT.wontLast],
    ["loaded", NONE, NONE, AMAZON_TEXT.notSaved],
    ["closed", NONE, NONE, AMAZON_TEXT.closed],
    ["closed", SESSION, NONE, AMAZON_TEXT.closed],
    // The same lasting cookie as at open is one Amazon didn't take, or it would have shown the orders.
    ["closed", OLD, OLD, AMAZON_TEXT.closed],
    ["timed-out", NONE, NONE, AMAZON_TEXT.timedOut],
    ["timed-out", OLD, OLD, AMAZON_TEXT.timedOut],
  ] as const)("on %s with %o now and %o at open, says why it isn't signed in", (outcome, now, atOpen, reason) => {
    expect(afterSignIn(outcome, { now, atOpen })).toEqual({ signedIn: false, reason });
  });
});

describe("readSignInCookies", () => {
  const cookie = (name: string, domain: string, expires: number, value = "x") => ({ name, domain, expires, value });

  it("gives the status and when amazon.de's lasting sign-in cookie ends", () => {
    expect(
      readSignInCookies([cookie("at-acbde", ".amazon.de", NEW_END), cookie("x-acbde", ".amazon.de", NEW_END)]),
    ).toEqual({ status: "persistent", lastsUntil: NEW_END });
  });

  it("has no end for a cookie that ends with the window, for another store's cookie, or for other cookies", () => {
    expect(readSignInCookies([cookie("at-acbde", ".amazon.de", -1)])).toEqual({
      status: "session-only",
      lastsUntil: null,
    });
    expect(readSignInCookies([cookie("at-acbde", ".amazon.com", NEW_END)])).toEqual(NONE);
    expect(readSignInCookies([cookie("session-id", ".amazon.de", NEW_END)])).toEqual(NONE);
    expect(readSignInCookies([])).toEqual(NONE);
  });

  it("takes the latest end when the profile holds the cookie twice, and never depends on a cookie's value", () => {
    const twice = [cookie("at-acbde", "www.amazon.de", OLD_END, "a"), cookie("at-acbde", ".amazon.de", NEW_END, "b")];
    expect(readSignInCookies(twice)).toEqual({ status: "persistent", lastsUntil: NEW_END });
    const otherValues = twice.map((c) => ({ ...c, value: "changed" }));
    expect(readSignInCookies(otherValues)).toEqual(readSignInCookies(twice));
  });
});

describe("the texts", () => {
  it("say the banner in story 80's words", () => {
    expect(AMAZON_TEXT.banner).toBe("Amazon is signed out, so Amazon rows can't get their invoices.");
  });

  it("tell the admin to keep the sign-in when it won't last", () => {
    expect(AMAZON_TEXT.wontLast).toBe(
      "You signed in, but Amazon would forget it when the window closed. Sign in again, and if Amazon offers Keep me signed in, select it.",
    );
  });

  it("name no way of signing in, since Amazon may ask for a password, a passkey or the Amazon app", () => {
    expect(AMAZON_TEXT.signingIn).toBe(
      "Sign in to Amazon in the window that opened. If Amazon offers Keep me signed in, select it. If a passkey doesn't work there, use your password or the Amazon app. The window closes when your orders show, or close it yourself if a page stops loading after you sign in.",
    );
  });

  it("name the run that waits, and the store that isn't supported", () => {
    expect(AMAZON_TEXT.thenRun("Mark rows that need no receipt")).toBe(
      '"Mark rows that need no receipt" starts once you\'re signed in.',
    );
    expect(AMAZON_TEXT.unsupported("www.amazon.com")).toBe(
      "The app reads only www.amazon.de so far. Ask support about www.amazon.com.",
    );
  });

  it("are ASCII sentences with no em dash, never say log in, and end with a period", () => {
    const texts = Object.values(AMAZON_TEXT).map((t) => (typeof t === "function" ? t("Demo run") : t));
    for (const text of texts) {
      expect(text).toMatch(/^[\x20-\x7e]+$/);
      expect(text).not.toMatch(/log ?in/i);
      expect(text).toMatch(/\.$/);
    }
  });
});
