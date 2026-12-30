// The structural guard on a real disk (pr-review of 59f09d2, #96 S2-1). macOS's disk folds more letters than
// toLowerCase does: U+017F (long s) folds to "s", so "./ſhots/scenes" opens src/sandbox/shots/scenes.ts. The guard
// must judge the path the disk opens, not the spelling in the import. On a disk that doesn't fold (Linux CI) the
// import doesn't resolve, which fails closed too.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findImportViolations } from "./helpers/import-graph";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sandbox-imports-disk-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function onDisk(files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

const walk = (entry: string) => findImportViolations([join(root, entry)], root);
/** Caught by the rule, or, on a disk that doesn't fold, an import that doesn't resolve. */
const CAUGHT = expect.stringMatching(/^(rule|unresolved)$/);
/** Each violation's reason, as "rule" when it is the expected rule and "unresolved" when the import doesn't resolve. */
const reasons = (entry: string, rule: RegExp) =>
  walk(entry).map((v) => (/doesn't resolve/.test(v.reason) ? "unresolved" : rule.test(v.reason) ? "rule" : v.reason));

describe("the structural guard, on a disk that folds letter case", () => {
  it("catches the sandbox's run reaching a shots module through a case-folded folder name", () => {
    onDisk({
      "src/sandbox/shots/scenes.ts": `export const scenes = [];\n`,
      "src/sandbox/run.ts": `import { scenes } from "./ſhots/scenes";\nexport const s = scenes;\n`,
    });
    expect(reasons("src/sandbox/run.ts", /only that folder may import/)).toEqual([CAUGHT]);
  });

  it("catches loadConfig reached through a case-folded folder name", () => {
    onDisk({
      "src/shared/config.ts": `export function loadConfig() {}\nexport function parseConfig() {}\n`,
      "src/sandbox/run.ts": `import { loadConfig } from "../ſhared/config";\nexport const c = loadConfig;\n`,
    });
    expect(reasons("src/sandbox/run.ts", /loadConfig/)).toEqual([CAUGHT]);
  });

  it("still catches the browser reached through a case-folded folder name", () => {
    onDisk({
      "src/sandbox/shots/browser.ts": `import { chromium } from "playwright";\nexport const c = chromium;\n`,
      "src/sandbox/run.ts": `import { c } from "./ſhots/browser";\nexport const b = c;\n`,
    });
    expect(reasons("src/sandbox/run.ts", /only that folder may import/)).toEqual([CAUGHT]);
  });

  it("lets the real browser.ts, spelled as on disk, import playwright", () => {
    onDisk({ "src/sandbox/shots/browser.ts": `import { chromium } from "playwright";\nexport const c = chromium;\n` });
    expect(walk("src/sandbox/shots/browser.ts")).toEqual([]);
  });
});
