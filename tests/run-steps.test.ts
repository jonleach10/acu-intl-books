import { describe, expect, it } from "vitest";
import type { LockStatus } from "../src/shared/run-lock/lock";
import { startSteps, type RunEvent, type Step } from "../src/shared/run-steps";

// A writing run's steps (#53 §5.2, §6.1): it checks for a stop and for the lock between steps, never inside
// one, and tells what happens as events. The lock here is a stand-in that answers with a set status.

function lockSaying(...statuses: LockStatus[]) {
  const labels: string[] = [];
  return {
    labels,
    step: async (label: string): Promise<LockStatus> => {
      labels.push(label);
      return statuses.shift() ?? "held";
    },
  };
}

function recorder() {
  const events: RunEvent[] = [];
  return { events, emit: (e: RunEvent) => events.push(e) };
}

describe("startSteps", () => {
  it("runs each step in order and tells it as events, ending finished with the counts", async () => {
    const { events, emit } = recorder();
    const lock = lockSaying();
    const steps: Step[] = [
      { name: "Marking (1) January 2026", run: async (ctx) => ctx.line("3 rows marked") },
      {
        name: "Marking (2) February 2026",
        run: async (ctx) => {
          ctx.count("marked", 2);
          ctx.count("marked", 1);
        },
      },
    ];

    const outcome = await startSteps(steps, { lock, emit }).done;

    expect(outcome).toEqual({ outcome: "finished", counts: { marked: 3 } });
    expect(events).toEqual([
      { type: "step", n: 1, of: 2, name: "Marking (1) January 2026" },
      { type: "line", text: "3 rows marked" },
      { type: "step", n: 2, of: 2, name: "Marking (2) February 2026" },
      { type: "done", outcome: "finished", counts: { marked: 3 } },
    ]);
    expect(lock.labels).toEqual(["1 of 2: Marking (1) January 2026", "2 of 2: Marking (2) February 2026"]);
  });

  it("tells a step's own words for what the run did, scrubbed, and only when the run finished", async () => {
    const says: Step = { name: "A", run: async (ctx) => ctx.result("Imported 2 rows from DE00123456780000009876.") };
    const breaks: Step = {
      name: "B",
      run: async () => {
        throw new Error("No answer");
      },
    };
    const end = (...steps: Step[]) => startSteps(steps, { lock: lockSaying(), emit: () => {} }).done;

    expect(await end(says)).toEqual({ outcome: "finished", counts: {}, message: "Imported 2 rows from …." });
    expect(await end(says, breaks)).toMatchObject({ outcome: "failed", message: "Step 2 of 2 failed: No answer" });
  });

  it("stops after the step it is in: step 2 of 3 finishes and step 3 never starts", async () => {
    const { events, emit } = recorder();
    const ran: string[] = [];
    const started: { run?: ReturnType<typeof startSteps> } = {};
    const steps: Step[] = ["A", "B", "C"].map((name) => ({
      name,
      run: async () => {
        if (name === "B") started.run!.stop();
        ran.push(name);
      },
    }));

    started.run = startSteps(steps, { lock: lockSaying(), emit });
    const result = await started.run.done;

    expect(ran).toEqual(["A", "B"]);
    expect(result.outcome).toBe("stopped");
    expect(events.map((e) => e.type)).toEqual(["step", "step", "stopping", "done"]);
    expect(events.at(-1)).toEqual({
      type: "done",
      outcome: "stopped",
      counts: {},
      message: "Stopped after step 2 of 3. What it did is kept.",
    });
  });

  /** Runs steps of three pieces each, which ask before each piece, and stops the run in the piece given. */
  async function inPieces(names: string[], stopIn: string) {
    const { events, emit } = recorder();
    const did: string[] = [];
    const started: { run?: ReturnType<typeof startSteps> } = {};
    const steps: Step[] = names.map((name) => ({
      name,
      run: async (ctx) => {
        ctx.result("All of it is done.");
        for (const n of [1, 2, 3]) {
          if (ctx.shouldStop()) return;
          ctx.progress(n, 3, "receipt");
          did.push(`${name}${n}`);
          if (`${name}${n}` === stopIn) started.run!.stop();
        }
      },
    }));
    started.run = startSteps(steps, { lock: lockSaying(), emit });
    return { did, events, result: await started.run.done };
  }

  it("stops inside a step that asks and leaves the rest, and says so", async () => {
    const { did, events, result } = await inPieces(["A", "B", "C"], "B2");
    expect(did).toEqual(["A1", "A2", "A3", "B1", "B2"]);
    expect(result).toEqual({
      outcome: "stopped",
      counts: {},
      message: "Stopped in step 2 of 3. What it did is kept.",
    });
    expect(events.slice(-4)).toEqual([
      { type: "progress", n: 1, of: 3, piece: "receipt" },
      { type: "progress", n: 2, of: 3, piece: "receipt" },
      { type: "stopping" },
      { type: "done", ...result },
    ]);
  });

  it("is stopped, not finished, when the step that leaves the rest is the last one", async () => {
    expect((await inPieces(["A"], "A1")).result).toEqual({
      outcome: "stopped",
      counts: {},
      message: "Stopped in step 1 of 1. What it did is kept.",
    });
  });

  it("stops after a step that asks when the stop came in its last piece, so nothing of it was left", async () => {
    const { did, result } = await inPieces(["A", "B"], "A3");
    expect(did).toEqual(["A1", "A2", "A3"]);
    expect(result.message).toBe("Stopped after step 1 of 2. What it did is kept.");
  });

  it("ignores a stop that comes after the run ended: done stays its last event", async () => {
    const { events, emit } = recorder();
    const run = startSteps([{ name: "A", run: async () => {} }], { lock: lockSaying(), emit });
    await run.done;

    run.stop();

    expect(events.map((e) => e.type)).toEqual(["step", "done"]);
  });

  it("ends as it would when one who listens to its events throws", async () => {
    const steps: Step[] = [
      { name: "A", run: async (ctx) => ctx.line("1 row marked") },
      { name: "B", run: async (ctx) => ctx.count("marked", 1) },
    ];

    const result = await startSteps(steps, {
      lock: lockSaying(),
      emit: () => {
        throw new Error("Controller is already closed");
      },
    }).done;

    expect(result).toEqual({ outcome: "finished", counts: { marked: 1 } });
  });

  it("ends failed when a step throws, with the error scrubbed, and runs no later step", async () => {
    const { events, emit } = recorder();
    const ran: string[] = [];
    const steps: Step[] = [
      {
        name: "A",
        run: async () => {
          throw new Error("Couldn't write to DE00123456780000009876");
        },
      },
      { name: "B", run: async () => void ran.push("B") },
    ];

    const result = await startSteps(steps, { lock: lockSaying(), emit }).done;

    expect(ran).toEqual([]);
    expect(result).toEqual({ outcome: "failed", counts: {}, message: "Step 1 of 2 failed: Couldn't write to …" });
    expect(events.at(-1)).toEqual({ type: "done", ...result });
  });

  it.each([
    ["lost", "Another run took the lock. What this run did is kept."],
    ["unrefreshed", "Couldn't keep the lock: Google didn't answer. What this run did is kept."],
  ] as const)("ends lost-lock before the next step when the lock is %s", async (status, message) => {
    const { events, emit } = recorder();
    const ran: string[] = [];
    const steps: Step[] = ["A", "B"].map((name) => ({ name, run: async () => void ran.push(name) }));

    const result = await startSteps(steps, { lock: lockSaying("held", status), emit }).done;

    expect(ran).toEqual(["A"]);
    expect(result).toEqual({ outcome: "lost-lock", counts: {}, message });
    expect(events.map((e) => e.type)).toEqual(["step", "done"]);
  });

  it("starts a step that asks for the lock itself without it, and then ends as it would", async () => {
    const { emit } = recorder();
    const ran: string[] = [];
    const steps: Step[] = [
      { name: "A", run: async () => void ran.push("A") },
      { name: "B", asksForLock: true, run: async () => void ran.push("B") },
    ];
    const result = await startSteps(steps, { lock: lockSaying("held", "lost"), emit }).done;
    expect([ran, result.outcome]).toEqual([["A", "B"], "finished"]);
  });

  // #52b §2.9: the app writes its log's run finished, and releases the lock, here.
  it("runs beforeDone with the result once the steps end, before the done event", async () => {
    const { events, emit } = recorder();
    const seen: string[] = [];
    const result = await startSteps([{ name: "A", run: async (ctx) => ctx.count("marked", 1) }], {
      lock: lockSaying(),
      emit,
      beforeDone: async (r) => {
        seen.push(`${r.outcome} ${r.counts.marked} after ${events.map((e) => e.type).join(",")}`);
      },
    }).done;
    expect(seen).toEqual(["finished 1 after step"]);
    expect(result.outcome).toBe("finished");
    expect(events.map((e) => e.type)).toEqual(["step", "done"]);
  });

  it("keeps the outcome when beforeDone throws", async () => {
    const { events, emit } = recorder();
    const result = await startSteps([{ name: "A", run: async () => {} }], {
      lock: lockSaying(),
      emit,
      beforeDone: async () => {
        throw new Error("the log is down");
      },
    }).done;
    expect(result).toEqual({ outcome: "finished", counts: {} });
    expect(events.at(-1)).toEqual({ type: "done", outcome: "finished", counts: {} });
  });
});

// #77, plan 77 §4.3: the app records a problem from the error a step threw, and from a step's note. The error goes
// to onError only: the done event, which the screens get, carries the result as it was.
describe("startSteps tells the app of problems", () => {
  class DemoLayoutError extends Error {
    override name = "DemoLayoutError";
  }

  it("gives onError the error object a step threw, and the step", async () => {
    const thrown = new DemoLayoutError("No header row in MARKER-TAB");
    const seen: unknown[] = [];
    const steps: Step[] = [
      { name: "A", run: async () => {} },
      {
        name: "B",
        run: async () => {
          throw thrown;
        },
      },
    ];

    await startSteps(steps, { lock: lockSaying(), emit: () => {}, onError: (err, step) => seen.push(err, step) }).done;

    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(thrown);
    expect(seen[1]).toEqual({ n: 2, of: 2, name: "B" });
  });

  it("keeps the error out of the result and the done event", async () => {
    const { events, emit } = recorder();
    const steps: Step[] = [
      {
        name: "A",
        run: async () => {
          throw new DemoLayoutError("No header row in MARKER-TAB");
        },
      },
    ];

    const result = await startSteps(steps, { lock: lockSaying(), emit, onError: () => {} }).done;

    expect(result).toEqual({
      outcome: "failed",
      counts: {},
      message: "Step 1 of 1 failed: No header row in MARKER-TAB",
    });
    expect(Object.keys(events.at(-1)!).sort()).toEqual(["counts", "message", "outcome", "type"]);
    expect(JSON.stringify(events)).not.toContain("DemoLayoutError");
    expect(JSON.stringify(events)).not.toContain("stack");
  });

  it("calls onError for nothing but a step's error: a finished, stopped or lost-lock run gives none", async () => {
    const seen: unknown[] = [];
    const onError = (err: unknown): void => void seen.push(err);
    const steps: Step[] = ["A", "B"].map((name) => ({ name, run: async () => {} }));

    await startSteps(steps, { lock: lockSaying(), emit: () => {}, onError }).done;
    await startSteps(steps, { lock: lockSaying("held", "lost"), emit: () => {}, onError }).done;
    const stopping = startSteps(steps, { lock: lockSaying(), emit: () => {}, onError });
    stopping.stop();
    await stopping.done;

    expect(seen).toEqual([]);
  });

  it("ends failed as before when onError itself throws", async () => {
    const steps: Step[] = [
      {
        name: "A",
        run: async () => {
          throw new Error("the step's own error");
        },
      },
    ];

    const result = await startSteps(steps, {
      lock: lockSaying(),
      emit: () => {},
      onError: () => {
        throw new Error("the listener's");
      },
    }).done;

    expect(result).toEqual({ outcome: "failed", counts: {}, message: "Step 1 of 1 failed: the step's own error" });
  });

  it("gives onNote a step's note, with the step, and the run goes on to finish", async () => {
    const { events, emit } = recorder();
    const notes: unknown[] = [];
    const ran: string[] = [];
    const steps: Step[] = [
      {
        name: "Amazon invoices",
        run: async (ctx) => {
          ctx.note("amazon-invoices-unreadable", 3);
          ran.push("A");
        },
      },
      { name: "B", run: async () => void ran.push("B") },
    ];

    const result = await startSteps(steps, {
      lock: lockSaying(),
      emit,
      onNote: (code, n, step) => void notes.push({ code, n, step }),
    }).done;

    expect(notes).toEqual([
      { code: "amazon-invoices-unreadable", n: 3, step: { n: 1, of: 2, name: "Amazon invoices" } },
    ]);
    expect(ran).toEqual(["A", "B"]);
    expect(result).toEqual({ outcome: "finished", counts: {} });
    expect(events.map((e) => e.type)).toEqual(["step", "step", "done"]);
  });

  it("gives onCaught an error a step got over, the object itself, and the run goes on to finish", async () => {
    const { events, emit } = recorder();
    const caught: unknown[] = [];
    const err = new Error("not for a screen");
    const steps: Step[] = [
      { name: "A", run: async (ctx) => ctx.caught(err) },
      { name: "B", run: async () => {} },
    ];
    const onCaught = (e: unknown, step: unknown): void => {
      caught.push([e, step]);
      throw new Error("the listener's");
    };

    const result = await startSteps(steps, { lock: lockSaying(), emit, onCaught }).done;

    expect(caught).toEqual([[err, { n: 1, of: 2, name: "A" }]]);
    expect(result).toEqual({ outcome: "finished", counts: {} });
    expect(JSON.stringify(events)).not.toContain("not for a screen");
  });

  it("goes on when no one listens for notes, or the listener throws", async () => {
    const steps: Step[] = [{ name: "A", run: async (ctx) => ctx.note("amazon-invoices-unreadable", 1) }];

    const quiet = await startSteps(steps, { lock: lockSaying(), emit: () => {} }).done;
    const throwing = await startSteps(steps, {
      lock: lockSaying(),
      emit: () => {},
      onNote: () => {
        throw new Error("the listener's");
      },
    }).done;

    expect([quiet.outcome, throwing.outcome]).toEqual(["finished", "finished"]);
  });

  it.each([0, -1, 1.5, Number.NaN])("ignores a note of %s", async (n) => {
    const notes: unknown[] = [];
    const steps: Step[] = [{ name: "A", run: async (ctx) => ctx.note("amazon-invoices-unreadable", n) }];

    await startSteps(steps, { lock: lockSaying(), emit: () => {}, onNote: (...args) => void notes.push(args) }).done;

    expect(notes).toEqual([]);
  });
});
