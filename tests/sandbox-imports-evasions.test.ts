// Ways around the structural guard. Each one must fail the walk.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findImportViolations, type SourceFs } from "./helpers/import-graph";

/**
 * An in-memory source tree under the made-up repo root `/repo`. Files are keyed relative to it, or
 * by an absolute path when they sit outside it. `links` maps a path to the absolute path it
 * resolves to, as a link on disk would. The walker joins with the platform's separator, so on Windows (#78a) it asks
 * for `\repo\src\...`; the keys use `/`.
 */
function tree(files: Record<string, string>, links: Record<string, string> = {}): SourceFs {
  const key = (p: string): string => p.replaceAll("\\", "/").replace(/^\/repo\//, "");
  const realpath = (p: string): string => links[key(p)] ?? p;
  return {
    isFile: (p) => key(realpath(p)) in files,
    read: (p) => {
      const text = files[key(realpath(p))];
      if (text === undefined) throw new Error(`read of a missing file ${p}`);
      return text;
    },
    realpath,
  };
}

const check = (files: Record<string, string>, links: Record<string, string> = {}) =>
  findImportViolations(["/repo/src/sandbox/run.ts"], "/repo", tree(files, links));

const CONFIG = { "src/shared/config.ts": `export function loadConfig() {}\nexport function parseConfig() {}` };

/** A made-up repo in the OS temp folder, removed after each test. */
let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sandbox-imports-evasions-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function onDisk(repo: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
}

const walkOnDisk = (repo: string) => findImportViolations([join(repo, "src/sandbox/run.ts")], repo);

describe("a link inside the sandbox", () => {
  it("can't reach loadConfig through a link to config.ts", () => {
    onDisk(root, {
      ...CONFIG,
      "src/sandbox/run.ts": `import { loadConfig } from "./settings";\nexport const c = loadConfig;\n`,
    });
    symlinkSync("../shared/config.ts", join(root, "src/sandbox/settings.ts"));
    const violations = walkOnDisk(root);
    expect(violations.map((v) => v.chain)).toEqual([
      ["src/sandbox/run.ts", "src/sandbox/settings.ts", "src/shared/config.ts"],
    ]);
    expect(violations[0]?.reason).toMatch(/loadConfig/);
  });

  it("can't reach the real config.json through a link to it", () => {
    onDisk(root, {
      "config.json": "{}",
      "src/sandbox/run.ts": `import data from "./demo-config.json";\nexport default data;\n`,
    });
    symlinkSync("../../config.json", join(root, "src/sandbox/demo-config.json"));
    expect(walkOnDisk(root).map((v) => v.reason)).toEqual([expect.stringMatching(/real config\.json/)]);
  });

  it("can't reach a config.json outside the repo, through a link to a link", () => {
    const repo = join(root, "repo");
    onDisk(join(root, "production"), { "config.json": "{}" });
    onDisk(repo, { "src/sandbox/run.ts": `import data from "./demo-config.json";\nexport default data;\n` });
    symlinkSync("../production/config.json", join(repo, "config.json"));
    symlinkSync("../../config.json", join(repo, "src/sandbox/demo-config.json"));
    expect(walkOnDisk(repo)).not.toEqual([]);
  });

  it("can't reach a Google wrapper through a linked folder", () => {
    const violations = check(
      {
        "src/sandbox/run.ts": `import { Sheets } from "./g/sheets";`,
        "src/shared/google/sheets.ts": `export class Sheets {}`,
      },
      { "src/sandbox/g/sheets.ts": "/repo/src/shared/google/sheets.ts" },
    );
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/Google wrapper/)]);
  });

  it("still lets a link to an allowed module through", () => {
    const violations = check(
      { "src/sandbox/run.ts": `import { parseConfig } from "./settings";`, ...CONFIG },
      { "src/sandbox/settings.ts": "/repo/src/shared/config.ts" },
    );
    expect(violations).toEqual([]);
  });
});

describe("an import that leaves the repo", () => {
  it("fails, written as a relative path", () => {
    const violations = check({
      "src/sandbox/run.ts": `import data from "../../../production/config.json";\nexport default data;`,
      "/production/config.json": `{}`,
    });
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/outside the repo/)]);
  });

  it("fails, reached through a link", () => {
    const violations = check(
      {
        "src/sandbox/run.ts": `import data from "./data.json";\nexport default data;`,
        "/production/config.json": `{}`,
      },
      { "src/sandbox/data.json": "/production/config.json" },
    );
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/outside the repo/)]);
  });
});

describe("createRequire", () => {
  it.each([
    [
      "bound to require",
      `import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);\nexport const g = require("googleapis");`,
    ],
    [
      "bound to another name",
      `import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\nexport const c = load("../shared/config.ts").loadConfig;`,
    ],
    ["from module", `import { createRequire } from "module";\nexport const r = createRequire(import.meta.url);`],
    ["renamed", `import { createRequire as make } from "node:module";\nexport const r = make(import.meta.url);`],
    [
      "through a namespace import",
      `import * as m from "node:module";\nexport const r = m.createRequire(import.meta.url);`,
    ],
    ["through a default import", `import m from "node:module";\nexport const r = m.createRequire(import.meta.url);`],
    ["through a dynamic import", `export const r = async () => (await import("node:module")).createRequire;`],
    ["re-exported", `export { createRequire } from "node:module";`],
  ])("fails %s", (_form, code) => {
    const violations = check({ "src/sandbox/run.ts": code, ...CONFIG });
    expect(violations.some((v) => /createRequire/.test(v.reason))).toBe(true);
  });

  it("fails in a module the sandbox reaches, and shows the chain", () => {
    const violations = check({
      "src/sandbox/run.ts": `import { go } from "../tools/thing/run";`,
      "src/tools/thing/run.ts": `import { createRequire } from "node:module";\nexport const go = createRequire;`,
    });
    expect(violations.map((v) => v.chain)).toEqual([["src/sandbox/run.ts", "src/tools/thing/run.ts", "node:module"]]);
  });

  it("lets the rest of node:module through", () => {
    const code = `import { isBuiltin } from "node:module";\nimport type { Module } from "node:module";\nexport const b = isBuiltin;`;
    expect(check({ "src/sandbox/run.ts": code })).toEqual([]);
  });
});

describe("a forbidden path written in another case, as macOS's disk accepts", () => {
  it.each(["Config.json", "CONFIG.JSON", "config/Vendor-Aliases.json"])(
    "can't reach the real config file written as %s, on disk",
    (spelling) => {
      onDisk(root, {
        "config.json": "{}",
        "config/vendor-aliases.json": "{}",
        "src/sandbox/run.ts": `import data from "../../${spelling}";\nexport default data;\n`,
      });
      // On a case-sensitive disk the import doesn't resolve, so the walk fails closed instead.
      expect(walkOnDisk(root)).not.toEqual([]);
    },
  );

  it.each([
    ["Config.json", /the real config\.json/],
    ["src/shared/Google/sheets.ts", /Google wrapper/],
    ["src/tools/amazon-receipts/Amazon-Port.ts", /live Amazon port/],
    ["src/tools/thing/Index.ts", /entry point/],
    ["src/shared/Config.ts", /loadConfig/],
  ])("catches %s", (path, reason) => {
    const specifier = `../../${path}`.replace("../../src/", "../");
    const violations = check({
      "src/sandbox/run.ts": `import { loadConfig } from "${specifier}";\nexport const c = loadConfig;`,
      [path]: `export function loadConfig() {}`,
    });
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(reason)]);
  });

  it("catches a blocked package name in another case", () => {
    const violations = check({ "src/sandbox/run.ts": `import { google } from "GoogleAPIs";` });
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/Google or Playwright package/)]);
  });
});

describe("a relative path into node_modules", () => {
  it.each([
    ["googleapis", "../../node_modules/googleapis/build/src/index.js"],
    ["playwright", "../../node_modules/playwright/index.mjs"],
    ["a package that isn't blocked", "../../node_modules/pdf-lib/cjs/index.js"],
    ["a folder in another case", "../../Node_Modules/googleapis/build/src/index.js"],
  ])("fails for %s", (_pkg, specifier) => {
    const violations = check({
      "src/sandbox/run.ts": `import * as pkg from "${specifier}";\nexport { pkg };`,
      [specifier.replace("../../", "")]: `export const x = 1;`,
    });
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/node_modules/)]);
  });

  it("fails when a link leads there", () => {
    const violations = check(
      { "src/sandbox/run.ts": `import "./g.js";`, "node_modules/googleapis/index.js": `export {};` },
      { "src/sandbox/g.js": "/repo/node_modules/googleapis/index.js" },
    );
    expect(violations.map((v) => v.reason)).toEqual([expect.stringMatching(/node_modules/)]);
  });
});
