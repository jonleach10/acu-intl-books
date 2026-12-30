// The built screens read from disk at launch: only files inside the build folder. Made-up files in a temp folder.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diskAssets } from "../src/app/server/assets";

function folder(): { root: string; build: string } {
  const root = mkdtempSync(join(tmpdir(), "books-app-assets-"));
  const build = join(root, "build");
  mkdirSync(join(build, "assets"), { recursive: true });
  writeFileSync(join(build, "index.html"), "<!doctype html>");
  writeFileSync(join(build, "assets", "index-demo.js"), "export {};");
  writeFileSync(join(root, "outside.txt"), "not a screen");
  return { root, build };
}

describe("diskAssets", () => {
  it("reads a built file with its type", async () => {
    const { build } = folder();

    const asset = await diskAssets(build).get("assets/index-demo.js");

    expect([asset?.type, new TextDecoder().decode(asset?.body)]).toEqual([
      "text/javascript; charset=utf-8",
      "export {};",
    ]);
  });

  it.each([
    ["a file that isn't there", "assets/missing.js"],
    ["a folder", "assets"],
    ["a file outside the build folder", "../outside.txt"],
    ["the build folder itself", ""],
  ])("gives nothing for %s", async (_what, path) => {
    const { build } = folder();

    expect(await diskAssets(build).get(path)).toBeNull();
  });
});
