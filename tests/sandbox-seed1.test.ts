// Seed 1's output stays byte-identical while #88 threads the program through the tools (plan §4.7, Q8 (a)).
// runSandbox for seed 1, in-process, and each output file's SHA-256 against the list recorded from `main` in
// tests/fixtures/sandbox-seed1.sha256 (one `<sha256>  <path>` line per file, text only). Any changed, new or
// missing file fails with its name. The last PR of #88 (E) removes this test and the list.
//
// To re-record the list, e.g. after a rebase onto a `main` whose seed-1 output changed, run this one command
// from the repo root, in a lane worktree (the sandbox's guard refuses elsewhere), on `main`'s code:
//
//   rm -rf sandbox-output/seed1-pin && npm run sandbox:run -- --seed 1 --out sandbox-output/seed1-pin && cd sandbox-output/seed1-pin && find . -type f | sed 's|^\./||' | LC_ALL=C sort | xargs shasum -a 256 > ../../tests/fixtures/sandbox-seed1.sha256
//
// Synthetic data only: the demo data is generated from the seed.

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runSandbox } from "../src/sandbox/run";
import { WHOLE_CYCLE } from "./helpers/whole-cycle";

const LIST = join(import.meta.dirname, "fixtures", "sandbox-seed1.sha256");

/** The recorded list: path to SHA-256. */
function recorded(): Map<string, string> {
  const lines = readFileSync(LIST, "utf8")
    .split("\n")
    .filter((l) => l !== "");
  return new Map(
    lines.map((line) => {
      const m = /^([0-9a-f]{64}) {2}(\S.*)$/.exec(line);
      if (!m) throw new Error(`Not a shasum line in ${LIST}: ${JSON.stringify(line)}`);
      return [m[2]!, m[1]!];
    }),
  );
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Skipped on Windows (#78a): the pin is POSIX output. The tools build each local path with the platform's join, so on
// Windows manifest.json's localPath values have backslashes and its bytes differ. The Linux jobs check the pin.
describe.skipIf(process.platform === "win32")("sandbox seed 1", WHOLE_CYCLE, () => {
  it("writes exactly the files recorded from main, each with the recorded SHA-256", async () => {
    const root = mkdtempSync(join(tmpdir(), "sandbox-seed1-"));
    roots.push(root);
    const run = await runSandbox({ seed: 1, root });

    const want = recorded();
    expect(want.size).toBeGreaterThan(0);
    const got = new Map(
      Object.entries(run.files).map(([path, text]) => [path, createHash("sha256").update(text, "utf8").digest("hex")]),
    );

    expect([...got.keys()].sort(), "the output's file list").toEqual([...want.keys()].sort());
    const changed = [...want].filter(([path, sha]) => got.get(path) !== sha).map(([path]) => path);
    expect(changed, "files whose bytes changed").toEqual([]);
  });
});
