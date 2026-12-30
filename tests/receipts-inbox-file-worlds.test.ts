// `file` on the command line does what it did before the app's step could recover from a failure: the same calls to Google,
// printed lines, report and manifest, whether something failed or not, also for scans that somebody linked to a row by hand.
//
// The lists in tests/fixtures/ hold what it did then: digests of all of it, for made-up worlds, 30 to a line from seed 0.
// They were recorded by this test with the tool's folder as it was before any of it changed, and once more when the app
// got its name, after a run had shown that nothing but the report's title differed.
//
//   npx vitest run tests/receipts-inbox-file-worlds.test.ts -t "as it did before" -u
//
// records them. Recorded with a change in the tool they say nothing: restore src/tools/receipts-inbox to the commit
// before the change first. To see how a world differs, print its `did` here and with that folder.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { digest, type Failure, playFile } from "./helpers/file-worlds";

// A chip that is refused is printed there.
beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

const listed = (digests: readonly string[]): string =>
  digests.flatMap((_, i) => (i % 30 === 0 ? [`${digests.slice(i, i + 30).join(" ")}\n`] : [])).join("");

it("files as it did before when nothing fails", async () => {
  const digests: string[] = [];
  for (let seed = 0; seed < 3000; seed++) digests.push(digest((await playFile(seed)).did));
  await expect(listed(digests)).toMatchFileSnapshot("fixtures/receipts-inbox-file-worlds.txt");
}, 60_000);

// Each call of a world's run fails in turn, in each way, alone and with every call after it. Then comes a run in which
// nothing fails. A world's digest is of all of these.
it.each<[kind: "write" | "read", ways: Failure["way"][], worlds: number, failures: number]>([
  ["write", ["refused", "bad request", "landed"], 400, 3150],
  // A read has nothing to carry out.
  ["read", ["refused"], 100, 2352],
])(
  "files as it did before when a %s fails, and in the run after it",
  async (kind, ways, worlds, failures) => {
    const digests: string[] = [];
    let played = 0;
    for (let seed = 0; seed < worlds; seed++) {
      const all: string[] = [];
      const { calls } = await playFile(seed);
      for (const [i, call] of calls.entries())
        if (call === kind)
          for (const way of ways)
            for (const andAfter of [false, true]) {
              all.push(digest((await playFile(seed, {}, { at: i + 1, way, andAfter })).did));
              played++;
            }
      digests.push(digest(all.join(" ")));
    }
    await expect(listed(digests)).toMatchFileSnapshot(`fixtures/receipts-inbox-file-${kind}-fails.txt`);
    expect(played).toBe(failures);
  },
  60_000,
);

it("the worlds hold what could differ: receipts that file, and scans that `recover` would move", async () => {
  let filed = 0;
  let moved = 0;
  for (let seed = 0; seed < 600; seed++) {
    filed += (await playFile(seed)).result!.filed.length;
    moved += (await playFile(seed, { recover: true })).result!.finished.length;
  }
  expect(filed).toBeGreaterThan(200);
  expect(moved).toBeGreaterThan(10);
}, 60_000);
