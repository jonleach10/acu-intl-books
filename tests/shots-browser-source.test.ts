import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { ShotBrowser, ShotPage } from "../src/sandbox/shots/browser";

// The screenshot browser is the one file allowed to import playwright (door 12, Q133). It must start a fresh,
// fenced Chromium. The names no shots file may contain (a saved profile, an attach, a browser type, the context)
// are a rule of the import guard itself (SHOTS_FORBIDDEN_NAMES in tests/helpers/import-graph.ts), which walks every
// file in the folder in tests/sandbox-imports.test.ts. This file keeps the fences and what browser.ts hands out.
const SOURCE = readFileSync(resolve(import.meta.dirname, "../src/sandbox/shots/browser.ts"), "utf8");

describe("the screenshot browser's source", () => {
  it.each([
    ["the request filter", "isAllowedUrl"],
    ["the request filter on every request", `route("**/*"`],
    ["service workers off", `serviceWorkers: "block"`],
    ["no name resolves", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    ["other addresses go to a dead proxy", "--proxy-server="],
    ["downloads off", "acceptDownloads: false"],
    // The app's CSP refuses an off-site request inside Chromium, where the request filter never sees it (pr-review
    // of 16e8728). Each refusal is recorded as blocked, so a screen reaching outside the app still fails the run.
    ["CSP refusals recorded as blocked", `addEventListener('securitypolicyviolation'`],
  ])("keeps %s", (_what, text) => {
    expect(SOURCE).toContain(text);
  });
});

// Checked by npm run typecheck. browser.ts hands out only these, never Playwright's page, context or browser, so
// no other shots module can reach the context to lift the request filter or start another browser.
describe("what browser.ts hands out", () => {
  it("is the shot browser's four calls and nothing else", () => {
    expectTypeOf<keyof ShotBrowser>().toEqualTypeOf<"newPage" | "blockedHosts" | "version" | "close">();
  });

  it("gives a page with a scene's steps only, never Playwright's page", () => {
    expectTypeOf<Awaited<ReturnType<ShotBrowser["newPage"]>>>().toEqualTypeOf<ShotPage>();
    // fill: a scene completes a form (door 12). It types into a field
    // on the fenced page; the request filter and the other fences are unchanged.
    // giveFile: a scene answers a file window with a made-up file (door 12), from memory only:
    // tests/shots-made-up-file.test.ts.
    expectTypeOf<keyof ShotPage>().toEqualTypeOf<
      "goto" | "click" | "fill" | "giveFile" | "expectText" | "screenshot" | "close"
    >();
  });
});
