// A run's parameters can be a bank file, and are let go of when the run ends (#465). The latest run is kept to be shown,
// so this measures it: a weak hold on the parameters, garbage collection forced, and nothing left to find. No screen
// listens to the run here, since the fake clock keeps a stopped heartbeat, which the real clock doesn't.

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import type { RunKindDef } from "../src/app/server/runs";
import { type Built, buildApp } from "./helpers/app-context";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

/** Whether what `ref` holds goes: it is tried again, by count and not by time, so a busy Mac only makes it slower. */
async function goes(ref: WeakRef<object>): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    await pause();
    gc();
    if (ref.deref() === undefined) return true;
  }
  return false;
}

interface Params {
  file: Uint8Array;
}

/** One run, or a refused start, on a file of its own, and a weak hold on it. */
async function onAFile({ ctx }: Built): Promise<WeakRef<Params>> {
  const params: Params = { file: new Uint8Array(8) };
  const { program } = await ctx.settings.read({ fresh: true });
  await ctx.runs.start("demo", ctx.runDeps(program), { params });
  while (ctx.runs.busy()) await pause();
  return new WeakRef(params);
}

const demo = (over: Partial<RunKindDef<Params, Params>>): RunKindDef<Params, Params> => ({
  what: "Try a demo run",
  usesAmazon: false,
  takesParams: true,
  check: async ({ params }) => ({ go: params }),
  steps: async ({ params, checked }) => [
    { name: "Read it", run: async (ctx) => ctx.count("bytes", params.file.length + checked.file.length) },
  ],
  finished: () => "Read it",
  ...over,
});

describe("a run's parameters, once the run has ended", { timeout: 60_000 }, () => {
  it.each<[string, string | null, Partial<RunKindDef<Params, Params>>]>([
    ["finished", "finished", {}],
    [
      "failed, with an error that holds them",
      "failed",
      {
        steps: async ({ params }) => [
          {
            name: "Fail",
            run: async () => {
              throw new Error("No", { cause: params });
            },
          },
        ],
      },
    ],
    [
      "was refused by its check",
      null,
      { check: async () => ({ refuse: { status: 409, body: { error: "The file changed." } } }) },
    ],
  ])("are let go of when it %s", async (_how, outcome, over) => {
    const built = buildApp({ runKinds: { demo: demo(over) as RunKindDef } });
    const file = await onAFile(built);
    expect(built.ctx.runs.view()?.outcome ?? null).toBe(outcome);
    expect(await goes(file)).toBe(true);
    // The run is still there to be shown.
    expect(built.ctx.runs.view()?.outcome ?? null).toBe(outcome);
  });

  it("would be found if anything held them", async () => {
    const held: Params = { file: new Uint8Array(8) };
    expect(await goes(new WeakRef(held))).toBe(false);
    expect(held.file).toHaveLength(8);
  });
});
