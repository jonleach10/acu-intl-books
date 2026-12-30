// `npm run typecheck` keeps its work in .typecheck/ between runs. Here package.json's own line runs on a made-up project
// of two files that has just passed, then each kind of change is made that a cold type check refuses: the kept one must
// refuse it too. TypeScript drops what it kept for most settings, but not for `target`, `module`, `moduleResolution` or
// `isolatedModules` (6.0.3), so the line keeps each tsconfig.json's work apart.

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
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { waitsForRealWork } from "./helpers/real-work";
import { REPO_ROOT } from "./helpers/source-imports";

waitsForRealWork("TypeScript started on two small projects in each test");

const { scripts } = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};

const config = (target: string) =>
  JSON.stringify({
    compilerOptions: { target, module: "preserve", lib: ["es2024"], types: [], strict: true, noEmit: true },
    include: ["*.ts"],
  });

/** Both projects, each with a regex flag that needs es2024 and a value that comes from another file. */
const PROJECT: Record<string, string> = {
  "package.json": JSON.stringify({ type: "module", scripts: { typecheck: scripts["typecheck"] } }),
  "tsconfig.json": config("es2024"),
  "count.ts": "export const count = (): number => 1;\n",
  "uses.ts": 'import { count } from "./count";\nexport const next: number = count() + 1;\nexport const any = /a/v;\n',
  "src/app/web/tsconfig.json": config("es2024"),
  "src/app/web/screen.ts": "export const any = /a/v;\n",
};

let tmp: string;
let passed: string;

function put(folder: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}

function typecheck(folder: string): { exit: number | null; said: string } {
  const { status, stdout, stderr } = spawnSync("npm", ["run", "typecheck"], { cwd: folder, encoding: "utf8" });
  return { exit: status, said: stdout + stderr };
}

/** Each file under .typecheck/, from the project's top. */
const kept = (folder: string): string[] =>
  readdirSync(join(folder, ".typecheck"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "books-typecheck-")));
  passed = join(tmp, "passed");
  put(passed, PROJECT);
  symlinkSync(join(REPO_ROOT, "node_modules"), join(passed, "node_modules"));
  expect(typecheck(passed)).toMatchObject({ exit: 0 });
  expect(kept(passed)).toHaveLength(2);
}, 30_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("a type check that kept its work refuses what a cold one refuses", () => {
  const WRONG = { "count.ts": 'export const count = (): string => "1";\n' };

  it.each<[string, (folder: string) => void, string]>([
    [
      "an older target in the root's config",
      (folder) => put(folder, { "tsconfig.json": config("es2017") }),
      "uses.ts(3,23): error TS1501",
    ],
    [
      "an older target in the screens' config",
      (folder) => put(folder, { "src/app/web/tsconfig.json": config("es2017") }),
      "src/app/web/screen.ts(1,23): error TS1501",
    ],
    ["a file deleted", (folder) => rmSync(join(folder, "count.ts")), "uses.ts(1,23): error TS2307"],
    ["a type changed in another file", (folder) => put(folder, WRONG), "uses.ts(2,14): error TS2322"],
    [
      "the same, with the kept files half written, as by a run that was stopped",
      (folder) => {
        put(folder, WRONG);
        for (const file of kept(folder)) writeFileSync(file, readFileSync(file, "utf8").slice(0, 200));
      },
      "uses.ts(2,14): error TS2322",
    ],
  ])("%s", (what, change, error) => {
    const folder = join(tmp, what.replaceAll(/\W+/g, "-"));
    cpSync(passed, folder, { recursive: true, verbatimSymlinks: true });
    change(folder);
    const { exit, said } = typecheck(folder);
    expect(said).toContain(error);
    expect(exit).not.toBe(0);
  });

  it("an error it has already told, until it's put right", () => {
    const folder = join(tmp, "told");
    cpSync(passed, folder, { recursive: true, verbatimSymlinks: true });
    put(folder, WRONG);
    expect(typecheck(folder).exit).not.toBe(0);
    expect(typecheck(folder).said).toContain("uses.ts(2,14): error TS2322");
    put(folder, PROJECT);
    expect(typecheck(folder)).toMatchObject({ exit: 0 });
  });
});
