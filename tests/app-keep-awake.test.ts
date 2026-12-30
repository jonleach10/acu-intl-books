// The Mac stays awake while a run goes, and may sleep again however it ended. No process is started here: a fake takes the
// command's place. Made-up data only.

import { describe, expect, it, vi } from "vitest";
import { keepAwake } from "../src/app/server/keep-awake";
import { RUN_KINDS, type RunKindDef } from "../src/app/server/runs";
import { type Built, buildApp, events, gate, plantSupportRun, post } from "./helpers/app-context";

/** The app with a run kind of its own, and how many hold the Mac awake now. */
function build(demo: Partial<RunKindDef>) {
  const held = { now: 0, ever: 0 };
  const keep = () => {
    held.now++;
    held.ever++;
    let isHeld = true;
    return () => {
      if (isHeld) held.now--;
      isHeld = false;
    };
  };
  const kind: RunKindDef = {
    what: "Try a demo run",
    usesAmazon: false,
    steps: async () => [],
    finished: () => "Said hello",
    ...demo,
  };
  const built = buildApp({ keepAwake: keep, runKinds: { ...RUN_KINDS, demo: kind } });
  return { built, held };
}

async function start({ ctx }: Built, preview = false) {
  const { program } = await ctx.settings.read({ fresh: true });
  return ctx.runs.start("demo", ctx.runDeps(program), { preview });
}

describe("while a run goes, the Mac stays awake", () => {
  it.each([false, true])("from its start to its end, a preview too (%s)", async (preview) => {
    const { open, opened } = gate();
    const steps = async () => [{ name: "Wait", run: () => opened }];
    const { built, held } = build({ steps, preview: steps });
    const result = await start(built, preview);
    if (result.status !== 202) throw new Error("Not started");
    expect(held).toEqual({ now: 1, ever: 1 });
    open();
    await events(built.app, result.runId);
    await vi.waitFor(() => expect(held).toEqual({ now: 0, ever: 1 }));
  });

  it("until it has failed", async () => {
    const run = () => Promise.reject(new Error("Made up"));
    const { built, held } = build({ steps: async () => [{ name: "Fail", run }] });
    expect((await start(built)).status).toBe(202);
    await vi.waitFor(() => expect([built.ctx.runs.view()?.outcome, held.now]).toEqual(["failed", 0]));
  });

  it("until it has been stopped", async () => {
    const { open, opened } = gate();
    const later = vi.fn(async () => {});
    const { built, held } = build({
      steps: async () => [
        { name: "Wait", run: () => opened },
        { name: "Never", run: later },
      ],
    });
    const result = await start(built);
    if (result.status !== 202) throw new Error("Not started");
    expect((await post(built.app, `/api/runs/${result.runId}/stop`)).ok).toBe(true);
    expect(held.now).toBe(1);
    open();
    await vi.waitFor(() => expect([built.ctx.runs.view()?.outcome, held.now]).toEqual(["stopped", 0]));
    expect(later).not.toHaveBeenCalled();
  });

  it("and no longer when none was started", async () => {
    const { built, held } = build({});
    plantSupportRun(built.fakes);
    expect((await start(built)).status).toBe(409);
    expect(held).toEqual({ now: 0, ever: 1 });
  });
});

describe("the command", () => {
  /** Starts it with a fake process, which can fail as a real one does. */
  function command() {
    const calls: [string, readonly string[]][] = [];
    const told: string[] = [];
    const heard: Record<string, (what: unknown) => void> = {};
    const child = {
      on: vi.fn((event: string, hears: (what: unknown) => void) => {
        heard[event] = hears;
        return child;
      }),
      kill: vi.fn(() => true),
      unref: vi.fn(),
    };
    const keep = keepAwake((line) => void told.push(line), 4242, ((name: string, args: readonly string[]) => {
      calls.push([name, args]);
      return child;
    }) as never);
    return {
      keep,
      calls,
      told,
      child,
      fail: (err: Error) => heard.error!(err),
      exit: (code: number) => heard.exit!(code),
    };
  }

  it("ends with this process by itself, and sooner when the run ends", () => {
    const { keep, calls, child } = command();
    const letSleep = keep();
    expect(calls).toEqual([["/usr/bin/caffeinate", ["-i", "-w", "4242"]]]);
    expect([child.unref.mock.calls.length, child.kill.mock.calls.length]).toEqual([1, 0]);
    letSleep();
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it("that can't be started is told to support, and nothing is thrown", () => {
    const { keep, told, fail } = command();
    const letSleep = keep();
    fail(Object.assign(new Error("spawn failed"), { code: "ENOENT" }));
    expect(told).toEqual(["The Mac may fall asleep during this run: ENOENT"]);
    expect(letSleep).not.toThrow();
  });

  it("that throws at once is told too, and the run starts and ends all the same", async () => {
    const told: string[] = [];
    const refused = () => {
      throw Object.assign(new Error("spawn EPERM"), { code: "EPERM" });
    };
    const keep = keepAwake((line) => void told.push(line), 4242, refused);
    const built = buildApp({ keepAwake: keep });
    const { program } = await built.ctx.settings.read({ fresh: true });
    const result = await built.ctx.runs.start("mark-no-receipt", built.ctx.runDeps(program));
    expect(result.status).toBe(202);
    await vi.waitFor(() => expect(built.ctx.runs.busy()).toBe(false));
    expect(told).toEqual(["The Mac may fall asleep during this run: EPERM"]);
  });

  it("that ends by itself is told, and one that was let go isn't", () => {
    for (const isOver of [false, true]) {
      const { keep, told, exit } = command();
      const letSleep = keep();
      if (isOver) letSleep();
      exit(1);
      expect(told).toEqual(isOver ? [] : ["The Mac may fall asleep during this run: caffeinate ended by itself, 1"]);
    }
  });
});
