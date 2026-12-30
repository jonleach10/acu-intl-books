// `npm run lint` keeps what it found in .lint/ between runs, by each file's content. Here package.json's own line runs on
// a made-up project that has just passed, then a change is made that a cold lint refuses: the kept one must refuse it too.

import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { waitsForRealWork } from "./helpers/real-work";
import { REPO_ROOT } from "./helpers/source-imports";

waitsForRealWork("ESLint started on a small project in each test");

const { scripts } = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};

const config = (rules: Record<string, string>) => `export default [{ rules: ${JSON.stringify(rules)} }];\n`;

const PROJECT: Record<string, string> = {
  "package.json": JSON.stringify({ type: "module", scripts: { lint: scripts["lint"] } }),
  "eslint.config.js": config({ "no-debugger": "error" }),
  "count.js": "export const count = 1;\n",
  "loose.js": "export const same = (a, b) => a == b;\n",
};
const WRONG = { "count.js": "debugger;\nexport const count = 1;\n" };

let tmp: string;
let passed: string;

function put(folder: string, files: Record<string, string>): void {
  mkdirSync(folder, { recursive: true });
  for (const [path, text] of Object.entries(files)) writeFileSync(join(folder, path), text);
}

function lint(folder: string): { exit: number | null; said: string } {
  const { status, stdout, stderr } = spawnSync("npm", ["run", "lint"], { cwd: folder, encoding: "utf8" });
  return { exit: status, said: stdout + stderr };
}

/** Each file under .lint/. */
const kept = (folder: string): string[] =>
  readdirSync(join(folder, ".lint")).map((name) => join(folder, ".lint", name));

/** The passed project with what lint kept of it. ESLint names the kept file after the folder, so it gets a run here. */
function copyOfPassed(name: string): string {
  const folder = join(tmp, name);
  cpSync(passed, folder, { recursive: true, verbatimSymlinks: true });
  expect(lint(folder)).toMatchObject({ exit: 0 });
  expect(kept(folder)).toHaveLength(1);
  return folder;
}

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "books-lint-")));
  passed = join(tmp, "passed");
  put(passed, PROJECT);
  symlinkSync(join(REPO_ROOT, "node_modules"), join(passed, "node_modules"));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("a lint that kept its work refuses what a cold one refuses", () => {
  it("a stricter rule for a file that didn't change", () => {
    const folder = copyOfPassed("rule");
    put(folder, { "eslint.config.js": config({ "no-debugger": "error", eqeqeq: "error" }) });
    const { exit, said } = lint(folder);
    expect(said).toContain("eqeqeq");
    expect(exit).toBe(1);
  });

  it("a new error, told each time until it's put right", () => {
    const folder = copyOfPassed("told");
    put(folder, WRONG);
    expect(lint(folder).exit).toBe(1);
    const again = lint(folder);
    expect(again.said).toContain("no-debugger");
    expect(again.exit).toBe(1);
    put(folder, PROJECT);
    expect(lint(folder)).toMatchObject({ exit: 0 });
  });

  it("a new error, with the kept file half written, as by a run that was stopped", () => {
    const folder = copyOfPassed("half");
    put(folder, WRONG);
    for (const file of kept(folder)) writeFileSync(file, readFileSync(file, "utf8").slice(0, 200));
    const { exit, said } = lint(folder);
    expect(said).toContain("no-debugger");
    expect(exit).toBe(1);
  });
});
