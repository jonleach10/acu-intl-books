import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findImportViolations, type SourceFs } from "./helpers/import-graph";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const FIXTURES = join(REPO_ROOT, "tests/fixtures/sandbox-imports");

/** Every TypeScript file under src/sandbox/, at any depth. */
function sandboxFiles(): string[] {
  const dir = join(REPO_ROOT, "src/sandbox");
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((p) => /\.(c|m)?tsx?$/.test(p))
    .map((p) => join(dir, p))
    .sort();
}

describe("the sandbox's imports", () => {
  it("never reach a Google wrapper, the live Amazon port, a tool entry point or loadConfig", () => {
    const files = sandboxFiles();
    expect(files).toContain(join(REPO_ROOT, "src/sandbox/forbidden-files.ts"));
    expect(findImportViolations(files, REPO_ROOT)).toEqual([]);
  });
});

// Small modules on disk that import the real forbidden targets, so the walker is proved on the real tree.
describe("findImportViolations on the real source tree", () => {
  const walk = (name: string) => findImportViolations([join(FIXTURES, name)], REPO_ROOT);

  it("catches the real Google wrappers, through a hop", () => {
    expect(walk("reaches-google.ts")).toEqual([
      {
        chain: [
          "tests/fixtures/sandbox-imports/reaches-google.ts",
          "tests/fixtures/sandbox-imports/hop.ts",
          "src/shared/google/sheets.ts",
        ],
        reason: expect.stringMatching(/Google wrapper/),
      },
    ]);
  });

  it.each([
    ["reaches-amazon-port.ts", "src/tools/amazon-receipts/amazon-port.ts"],
    ["reaches-load-config.ts", "src/shared/config.ts"],
    ["reaches-entry-point.ts", "src/tools/tool-setup/index.ts"],
  ])("catches %s", (name, target) => {
    expect(walk(name).map((v) => v.chain.at(-1))).toEqual([target]);
  });

  it("lets parseConfig, a type from a Google wrapper and the Amazon replay port through", () => {
    expect(walk("allowed.ts")).toEqual([]);
  });
});

/**
 * A path in the made-up tree, relative to `/repo`. The walker joins with the platform's separator, so on Windows
 * (#78a) it asks for `\repo\src\...`; the tree's keys use `/`.
 */
const inRepo = (p: string): string => p.replaceAll("\\", "/").replace(/^\/repo\//, "");

/** An in-memory source tree, keyed by path relative to the made-up repo root `/repo`. */
function tree(files: Record<string, string>): SourceFs {
  return {
    isFile: (p) => inRepo(p) in files,
    read: (p) => {
      const text = files[inRepo(p)];
      if (text === undefined) throw new Error(`read of a missing file ${p}`);
      return text;
    },
  };
}

const check = (files: Record<string, string>, entry = "src/sandbox/run.ts") =>
  findImportViolations([`/repo/${entry}`], "/repo", tree(files));

describe("findImportViolations", () => {
  it("catches a direct import of a Google wrapper", () => {
    const violations = check({
      "src/sandbox/run.ts": `import { findHeader } from "../shared/google/sheets";`,
      "src/shared/google/sheets.ts": `export const findHeader = 1;`,
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.chain).toEqual(["src/sandbox/run.ts", "src/shared/google/sheets.ts"]);
    expect(violations[0]?.reason).toMatch(/Google wrapper/);
  });

  it("catches a Google wrapper reached through other modules, and shows the chain", () => {
    const violations = check({
      "src/sandbox/run.ts": `import { step } from "./steps";`,
      "src/sandbox/steps.ts": `export { runThing as step } from "../tools/thing/run";`,
      "src/tools/thing/run.ts": `import { Gmail } from "../../shared/google/gmail";\nexport const runThing = Gmail;`,
      "src/shared/google/gmail.ts": `export class Gmail {}`,
    });
    expect(violations.map((v) => v.chain)).toEqual([
      ["src/sandbox/run.ts", "src/sandbox/steps.ts", "src/tools/thing/run.ts", "src/shared/google/gmail.ts"],
    ]);
  });

  it("catches the live Amazon port", () => {
    const violations = check({
      "src/sandbox/run.ts": `import { LiveAmazonPort } from "../tools/amazon-receipts/amazon-port";`,
      "src/tools/amazon-receipts/amazon-port.ts": `export class LiveAmazonPort {}`,
    });
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/live Amazon port/)]);
  });

  it("catches the app's live Amazon window by name, even if it stopped importing playwright (#69)", () => {
    const violations = check({
      "src/sandbox/run.ts": `import { liveAmazonSession } from "../shared/amazon/live-window";`,
      "src/shared/amazon/live-window.ts": `export const liveAmazonSession = 1;`,
    });
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/app's live Amazon window/)]);
  });

  it("catches the module that starts the Mac's text reader, and lets its port's types through", () => {
    const violations = check({
      "src/sandbox/run.ts": `import { macText } from "../shared/reading/mac-text-program";\nimport { macTextFrom } from "../shared/reading/mac-text";`,
      "src/shared/reading/mac-text-program.ts": `export const macText = 1;`,
      "src/shared/reading/mac-text.ts": `export const macTextFrom = 1;`,
    });
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/starts a program/)]);
  });

  it("catches the module that starts the Mac's picture tool, and lets its port's types through", () => {
    const violations = check({
      "src/sandbox/run.ts": `import { macPictures } from "../shared/reading/picture-program";\nimport type { PicturePort } from "../shared/reading/picture";`,
      "src/shared/reading/picture-program.ts": `export const macPictures = 1;`,
      "src/shared/reading/picture.ts": `export type PicturePort = 1;`,
    });
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/picture tool, which starts a program/)]);
  });

  it("lets the app's Amazon session types and decisions through", () => {
    const violations = check({
      "src/sandbox/run.ts": `import { afterSignIn } from "../shared/amazon/session";`,
      "src/shared/amazon/session.ts": `export const afterSignIn = 1;`,
    });
    expect(violations).toEqual([]);
  });

  it("lets the Amazon replay port through", () => {
    const violations = check({
      "src/sandbox/run.ts": `import { ReplayPort } from "../tools/amazon-receipts/replay-port";`,
      "src/tools/amazon-receipts/replay-port.ts": `export class ReplayPort {}`,
    });
    expect(violations).toEqual([]);
  });

  it("catches a tool's entry point, which reads config.json and the alias file when imported", () => {
    const violations = check({
      "src/sandbox/run.ts": `import "../tools/tool-setup/index";`,
      "src/tools/tool-setup/index.ts": `export {};`,
    });
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/entry point/)]);
  });

  it.each(["config.json", "config/vendor-aliases.json"])("catches an import of the real %s", (path) => {
    const violations = check({
      "src/sandbox/run.ts": `import data from "../../${path}";\nexport default data;`,
      [path]: `{}`,
    });
    expect(violations.map((v) => v.chain.at(-1))).toEqual([path]);
  });

  it("fails closed on a relative import that doesn't resolve", () => {
    const violations = check({ "src/sandbox/run.ts": `import "../../config.json";` });
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/doesn't resolve/)]);
  });

  const SHEETS = { "src/shared/google/sheets.ts": `export class Sheets {}` };

  it.each([
    ["export * from", `export * from "../shared/google/sheets";`],
    ["export * as", `export * as sheets from "../shared/google/sheets";`],
    ["a side-effect import", `import "../shared/google/sheets";`],
    ["a dynamic import", `export const load = () => import("../shared/google/sheets");`],
    ["require", `export const sheets = require("../shared/google/sheets");`],
    ["import = require", `import sheets = require("../shared/google/sheets");\nexport { sheets };`],
    ["a .js extension", `import { Sheets } from "../shared/google/sheets.js";`],
    ["a folder's index", `import { Sheets } from "../shared/google";`],
    ["an inline type that stays at runtime", `import { type Sheets } from "../shared/google/sheets";`],
  ])("catches %s", (_form, code) => {
    const violations = check({
      "src/sandbox/run.ts": code,
      ...SHEETS,
      "src/shared/google/index.ts": `export * from "./sheets";`,
    });
    expect(violations).not.toEqual([]);
    expect(violations.every((v) => /Google wrapper/.test(v.reason))).toBe(true);
  });

  it("fails closed on a dynamic import whose path isn't a plain string", () => {
    const violations = check({
      "src/sandbox/run.ts": `const at = "../shared/google/sheets";\nexport const m = import(at);`,
    });
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/plain string/)]);
  });

  it.each([
    ["import type", `import type { Sheets } from "../shared/google/sheets";`],
    ["export type", `export type { Sheets } from "../shared/google/sheets";`],
    ["a type in a type position", `export type S = typeof import("../shared/google/sheets");`],
  ])("lets %s through, since it is erased and can't build a client", (_form, code) => {
    expect(check({ "src/sandbox/run.ts": code, ...SHEETS })).toEqual([]);
  });

  describe("config.ts", () => {
    const CONFIG = {
      "src/shared/config.ts": `export function loadConfig() {}\nexport function parseConfig() {}\nexport const PATHS = {};`,
    };

    it.each([
      ["a named import", `import { loadConfig } from "../shared/config";`],
      ["a renamed import", `import { loadConfig as read } from "../shared/config";`],
      ["a namespace import", `import * as config from "../shared/config";`],
      ["a re-export", `export { loadConfig } from "../shared/config";`],
      ["export * from", `export * from "../shared/config";`],
      ["export * as", `export * as config from "../shared/config";`],
      ["a dynamic import", `export const c = () => import("../shared/config");`],
      ["import = require", `import config = require("../shared/config");\nexport { config };`],
    ])("catches loadConfig through %s", (_form, code) => {
      const violations = check({ "src/sandbox/run.ts": code, ...CONFIG });
      expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/loadConfig/)]);
    });

    it("catches loadConfig used by a module the sandbox reaches", () => {
      const violations = check({
        "src/sandbox/run.ts": `import { runThing } from "../tools/thing/run";`,
        "src/tools/thing/run.ts": `import { loadConfig } from "../../shared/config";\nexport const runThing = loadConfig;`,
        ...CONFIG,
      });
      expect(violations.map((v) => v.chain)).toEqual([
        ["src/sandbox/run.ts", "src/tools/thing/run.ts", "src/shared/config.ts"],
      ]);
    });

    it("lets the pure parts through", () => {
      const code = `import { parseConfig, PATHS, type Config } from "../shared/config";\nimport "../shared/config";`;
      expect(check({ "src/sandbox/run.ts": code, ...CONFIG })).toEqual([]);
    });
  });

  it("ignores node built-ins and packages that aren't blocked", () => {
    expect(
      check({ "src/sandbox/run.ts": `import { join } from "node:path";\nimport { PDFDocument } from "pdf-lib";` }),
    ).toEqual([]);
  });

  describe("the googleapis and playwright packages", () => {
    it.each([
      ["googleapis", `import { google } from "googleapis";`],
      ["a googleapis subpath", `import { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";`],
      ["googleapis-common", `import { Common } from "googleapis-common";`],
      ["a @googleapis package", `import { sheets } from "@googleapis/sheets";`],
      ["google-auth-library", `import { OAuth2Client } from "google-auth-library";`],
      ["playwright", `import { chromium } from "playwright";`],
      ["a playwright subpath", `import { chromium } from "playwright/test";`],
      ["playwright-core", `import { chromium } from "playwright-core";`],
      ["a @playwright package", `import { test } from "@playwright/test";`],
      ["a namespace import", `import * as pw from "playwright";\nexport { pw };`],
      ["a side-effect import", `import "googleapis";`],
      ["export * from", `export * from "googleapis";`],
      ["a dynamic import", `export const load = () => import("playwright");`],
      ["require", `export const g = require("googleapis");`],
      ["import = require", `import g = require("googleapis");\nexport { g };`],
      ["an inline type that stays at runtime", `import { type Auth } from "googleapis";`],
    ])("catches %s", (_form, code) => {
      const violations = check({ "src/sandbox/run.ts": code });
      expect(violations).toHaveLength(1);
      expect(violations[0]?.reason).toMatch(/Google or Playwright package/);
    });

    it("catches a package reached through other modules, and shows the chain", () => {
      const violations = check({
        "src/sandbox/run.ts": `import { go } from "../tools/thing/run";`,
        "src/tools/thing/run.ts": `import { chromium } from "playwright";\nexport const go = chromium;`,
      });
      expect(violations.map((v) => v.chain)).toEqual([["src/sandbox/run.ts", "src/tools/thing/run.ts", "playwright"]]);
    });

    it.each([
      ["import type", `import type { Auth } from "googleapis";`],
      ["export type", `export type { Auth } from "googleapis";`],
      ["a type in a type position", `export type G = typeof import("playwright");`],
    ])("lets %s through, since it is erased", (_form, code) => {
      expect(check({ "src/sandbox/run.ts": code })).toEqual([]);
    });

    it("doesn't block a package that only starts with the same letters", () => {
      expect(check({ "src/sandbox/run.ts": `import x from "playwright-extras-not-blocked";` })).toEqual([]);
    });
  });

  // Door 12: the screenshot stage's browser. One importer, one folder, one package.
  describe("the shots browser exception", () => {
    const BROWSER = "src/sandbox/shots/browser.ts";

    it("lets src/sandbox/shots/browser.ts import playwright", () => {
      expect(
        check({ [BROWSER]: `import { chromium } from "playwright";\nexport const c = chromium;` }, BROWSER),
      ).toEqual([]);
    });

    const BROWSER_CODE = `import { chromium } from "playwright";\nexport const c = chromium;`;

    it("catches the sandbox's run reaching the browser", () => {
      const violations = check({
        "src/sandbox/run.ts": `import { c } from "./shots/browser";`,
        [BROWSER]: BROWSER_CODE,
      });
      expect(violations.map((v) => v.chain)).toEqual([["src/sandbox/run.ts", BROWSER]]);
      expect(violations[0]?.reason).toMatch(/src\/sandbox\/shots/);
    });

    it("catches the browser reached through a hop outside the shots folder", () => {
      const violations = check({
        "src/sandbox/run.ts": `import { go } from "./steps";`,
        "src/sandbox/steps.ts": `export { c as go } from "./shots/run";`,
        "src/sandbox/shots/run.ts": `export { c } from "./browser";`,
        [BROWSER]: BROWSER_CODE,
      });
      expect(violations.map((v) => v.chain)).toEqual([
        ["src/sandbox/run.ts", "src/sandbox/steps.ts", "src/sandbox/shots/run.ts"],
      ]);
    });

    it("catches a module outside the shots folder importing any shots module, even one that stays off the browser", () => {
      const violations = check({
        "src/sandbox/run.ts": `import { scenes } from "./shots/scenes";`,
        "src/sandbox/shots/scenes.ts": `export const scenes = [];`,
      });
      expect(violations.map((v) => v.chain)).toEqual([["src/sandbox/run.ts", "src/sandbox/shots/scenes.ts"]]);
    });

    it("lets the shots folder's own modules reach the browser", () => {
      const files = {
        "src/sandbox/shots/index.ts": `import { go } from "./run";\nexport { go };`,
        "src/sandbox/shots/run.ts": `export { c as go } from "./browser";`,
        [BROWSER]: BROWSER_CODE,
      };
      expect(check(files, "src/sandbox/shots/index.ts")).toEqual([]);
    });

    it("catches another shots module importing playwright itself", () => {
      const violations = check({ "src/sandbox/shots/run.ts": BROWSER_CODE }, "src/sandbox/shots/run.ts");
      expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/Google or Playwright package/)]);
    });

    it.each([
      ["playwright-core", `import { chromium } from "playwright-core";`],
      ["a @playwright package", `import { test } from "@playwright/test";`],
      ["a playwright subpath", `import { test } from "playwright/test";`],
      ["playwright in other letter case", `import { chromium } from "Playwright";`],
      ["googleapis", `import { google } from "googleapis";`],
      ["google-auth-library", `import { OAuth2Client } from "google-auth-library";`],
    ])("still catches the browser importing %s", (_form, code) => {
      const violations = check({ [BROWSER]: code }, BROWSER);
      expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/Google or Playwright package/)]);
    });

    it.each([
      ["a Google wrapper", `import { Sheets } from "../../shared/google/sheets";`, "src/shared/google/sheets.ts"],
      ["loadConfig", `import { loadConfig } from "../../shared/config";`, "src/shared/config.ts"],
      [
        "the live Amazon port",
        `import { L } from "../../tools/amazon-receipts/amazon-port";`,
        "src/tools/amazon-receipts/amazon-port.ts",
      ],
      ["a tool's entry point", `import "../../tools/tool-setup/index";`, "src/tools/tool-setup/index.ts"],
    ])("still catches the browser importing %s", (_form, code, target) => {
      const violations = check({ [BROWSER]: code, [target]: `export function loadConfig() {}` }, BROWSER);
      expect(violations.map((v) => v.chain)).toEqual([[BROWSER, target]]);
    });

    it.each([
      ["another folder", "src/sandbox/other/browser.ts"],
      ["another name in the shots folder", "src/sandbox/shots/browser2.ts"],
      ["the folder in other letter case", "src/sandbox/Shots/browser.ts"],
      ["the file in other letter case", "src/sandbox/shots/Browser.ts"],
    ])("gives no exception to a browser.ts look-alike in %s", (_where, path) => {
      const violations = check({ [path]: BROWSER_CODE }, path);
      expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/Google or Playwright package/)]);
    });

    /** `tree`, with links: each key is a written path whose real path is the value. */
    const linked = (files: Record<string, string>, links: Record<string, string>): SourceFs => ({
      ...tree(files),
      realpath: (p) => {
        const at = inRepo(p);
        const to = links[at];
        return to === undefined ? p : `/repo/${to}`;
      },
    });

    it("gives no exception to a link elsewhere that leads to browser.ts", () => {
      const fs = linked({ "src/sandbox/shim.ts": BROWSER_CODE }, { "src/sandbox/shim.ts": BROWSER });
      const violations = findImportViolations(["/repo/src/sandbox/shim.ts"], "/repo", fs);
      expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/Google or Playwright package/)]);
    });

    it("gives no exception to browser.ts when it is a link to a file elsewhere", () => {
      const fs = linked({ [BROWSER]: BROWSER_CODE }, { [BROWSER]: "src/sandbox/elsewhere.ts" });
      const violations = findImportViolations([`/repo/${BROWSER}`], "/repo", fs);
      expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/Google or Playwright package/)]);
    });

    it("catches a module outside the shots folder importing a link that leads into it", () => {
      const fs = linked(
        { "src/sandbox/run.ts": `import "./shim";`, "src/sandbox/shim.ts": `export {};` },
        { "src/sandbox/shim.ts": "src/sandbox/shots/scenes.ts" },
      );
      const violations = findImportViolations(["/repo/src/sandbox/run.ts"], "/repo", fs);
      expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/only that folder may import/)]);
    });

    // pr-review of 59f09d2, finding 2: a shots module that gets a page from browser.ts must not reach past it.
    it("catches a shots module that lifts the request filter and opens a saved profile through its page", () => {
      const scene = `import { openShotBrowser } from "./browser";
export async function scene(): Promise<void> {
  const shots = await openShotBrowser(4391);
  const page = await shots.newPage({ width: 1280, height: 800 });
  await page.context().unrouteAll();
  await page.context().browser()?.browserType().launchPersistentContext(".profiles/amazon", { headless: false });
}`;
      const violations = check(
        { "src/sandbox/shots/scene.ts": scene, [BROWSER]: BROWSER_CODE },
        "src/sandbox/shots/scene.ts",
      );
      expect(violations.map((v) => v.chain)).toEqual([["src/sandbox/shots/scene.ts"]]);
      expect(violations[0]?.reason).toMatch(/\.context\(.*unroute.*browserType.*launchPersistentContext.*\.profiles/);
    });

    it.each([
      ["a saved profile", "launchPersistentContext"],
      ["a profile folder", "userDataDir"],
      ["the profiles folder", "'.profiles/amazon'"],
      ["the profiles folder in other letter case", "'.Profiles/amazon'"],
      ["an attach over CDP", "connectOverCDP"],
      ["an attach to a browser server", "b.connect("],
      ["a browser server", "launchServer"],
      ["another browser engine", "firefox"],
      ["another browser engine", "webkit"],
      ["a way to a browser type", "browserType"],
      ["removing the request filter", "unroute"],
      ["a page's context", "page.context()"],
    ])("catches a shots module naming %s (%s)", (_what, code) => {
      const violations = check(
        { "src/sandbox/shots/scene.ts": `export const x = ${code};` },
        "src/sandbox/shots/scene.ts",
      );
      expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/names .* in src\/sandbox\/shots\//)]);
    });

    it("lets the same words through outside the shots folder, where the browser can't be reached", () => {
      expect(check({ "src/sandbox/run.ts": `export const note = "the page.context() of a report";` })).toEqual([]);
    });
  });
});
