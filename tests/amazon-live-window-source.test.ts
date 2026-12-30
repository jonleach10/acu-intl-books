import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The app's Amazon window (#69, story 77) is thin Playwright code with no unit tests, like the live Amazon port. The
// admin signs in there, so the app must never see, store or type the password: this test holds the source to that.
// It may open only the profile it is given, watch where the window goes, and read the sign-in cookies' names, domains
// and expiry (readSignInCookies, which tests/amazon-session.test.ts holds to never depending on a value), never a
// value. No test opens it.
const SOURCE = readFileSync(resolve(import.meta.dirname, "../src/shared/amazon/live-window.ts"), "utf8");
/** The code without its comments, so a comment that names a forbidden call doesn't count. */
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

describe("the app's Amazon window's source", () => {
  it("opens only the profile it is given, never support's CLI profile or a path of its own", () => {
    const launches = [...CODE.matchAll(/launchPersistentContext\(([^,)]+)/g)].map((m) => m[1]!.trim());
    expect(launches.length).toBeGreaterThan(0);
    expect(new Set(launches)).toEqual(new Set(["profileDir"]));
    expect(CODE).not.toMatch(/PATHS|\.profiles|amazonProfile/);
  });

  it.each([
    ["attaches to a running browser", /connectOverCDP|\.connect\(|launchServer/],
    ["types or presses keys", /\.fill\(|\.type\(|\.press\(|keyboard|pressSequentially|insertText/],
    ["runs script in the page", /\.evaluate|evaluateHandle|addInitScript|exposeBinding|exposeFunction/],
    ["reads the page's content", /\.content\(|innerHTML|innerText|textContent|inputValue/],
    ["finds elements", /locator|getBy[A-Z]|\.\$\(|\.\$\$\(|\.\$eval|\.\$\$eval|querySelector/],
    ["listens to requests or responses", /\.route\(|on\("request|on\("response|waitForRequest|waitForResponse/],
    ["reads a cookie's value", /\.value\b/],
    ["takes screenshots", /screenshot/],
  ])("never %s", (_what, pattern) => {
    expect(CODE).not.toMatch(pattern);
  });

  it("reads cookies only through readSignInCookies", () => {
    const cookieReads = [...CODE.matchAll(/\.cookies\(\)/g)].length;
    expect(cookieReads).toBeGreaterThan(0);
    expect([...CODE.matchAll(/readSignInCookies\(await [a-z]+\.cookies\(\)\)/g)].length).toBe(cookieReads);
  });
});
