// sandbox:shots shows several scenes at a time (src/sandbox/shots/side-by-side.ts). shots.md lists them, and the PNGs are
// written, in the scenes' order, so two runs of a commit can be compared.

import { setImmediate as turn } from "node:timers/promises";
import { expect, it } from "vitest";
import { sideBySide } from "../src/sandbox/shots/side-by-side";

/** Lets `turns` turns of the event loop pass, so the items end in an order the test chooses. */
async function wait(turns: number): Promise<void> {
  for (let i = 0; i < turns; i++) await turn();
}

it("gives the results in the items' order, though a later one ends first", async () => {
  const ended: number[] = [];
  const results = await sideBySide([9, 1, 5, 2], 3, async (turns) => {
    await wait(turns);
    ended.push(turns);
    return turns * 10;
  });
  expect(results).toEqual([90, 10, 50, 20]);
  expect(ended).not.toEqual([9, 1, 5, 2]);
});

it("does as many at a time as it's told, and no more", async () => {
  let now = 0;
  let most = 0;
  await sideBySide([1, 2, 3, 4, 5, 6, 7], 3, async () => {
    most = Math.max(most, ++now);
    await wait(2);
    now--;
  });
  expect(most).toBe(3);
});

it("starts no other once one throws, and throws only when those under way have ended", async () => {
  const started: string[] = [];
  const ended: string[] = [];
  const run = sideBySide(["slow", "breaks", "never"], 2, async (name) => {
    started.push(name);
    if (name === "breaks") throw new Error("the browser didn't start");
    await wait(5);
    ended.push(name);
  });
  await expect(run).rejects.toThrow("the browser didn't start");
  expect(started).toEqual(["slow", "breaks"]);
  expect(ended).toEqual(["slow"]);
});
