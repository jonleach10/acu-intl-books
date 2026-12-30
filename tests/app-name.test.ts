// The app's names (src/shared/app-name.ts): each place that spells one out holds the same one, no path has the shown
// name's apostrophe. Reads the tracked files; runs nothing but git ls-files.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_FOLDER, APP_ID, APP_NAME } from "../src/shared/app-name";
import { REPO_ROOT } from "./helpers/source-imports";

const text = (path: string): string => readFileSync(join(REPO_ROOT, path), "utf8");
const json = (path: string) => JSON.parse(text(path)) as Record<string, unknown>;

/** The tracked files that are text, by path. */
const files = new Map(
  execFileSync("git", ["ls-files", "-z"], { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\0")
    .filter(Boolean)
    .map((path) => [path, text(path)] as const)
    .filter(([, held]) => !held.includes("\0")),
);

describe("the app's names", () => {
  it("are the ones support chose", () => {
    expect([APP_NAME, APP_FOLDER, APP_ID]).toEqual(["ACU Int'l Books", "ACU Intl Books", "acu-intl-books"]);
  });

  it("are the same where they can't be imported", () => {
    expect(json("package.json")).toMatchObject({ name: APP_ID, displayName: APP_NAME });
    expect(json("package-lock.json")).toMatchObject({ name: APP_ID, packages: { "": { name: APP_ID } } });
    expect(text("src/app/web/index.html")).toContain(`<title>${APP_NAME}</title>`);
    expect(text("src/app/web/public/icon.svg")).toContain(`<title>${APP_NAME}</title>`);
    expect(text("launcher/launcher.applescript")).toContain(`display alert "${APP_NAME} didn't open"`);
  });

  it("have no apostrophe in a path or a file's name", () => {
    const inPath = [...files].filter(([, held]) => /(?:Application Support|Applications)\/ACU Int'l/.test(held));

    expect(inPath.map(([path]) => path)).toEqual([]);
    expect([...files.keys()].filter((path) => path.includes("'"))).toEqual([]);
  });
});
