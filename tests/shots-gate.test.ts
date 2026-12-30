// The screenshot stage's run gate (docs/sandbox.md, Stage 2): it holds the app's run at a step, so a shot can show a
// run that is going. Tested through the staged app's own routes, in-process, as the screens call them: no socket and
// no browser. The months are the demo sheet's, after a full sandbox run.

import { describe, expect, it } from "vitest";
import type { RunEvent, RunView, UndoPreview } from "../src/app/api";
import { SseParser } from "../src/app/web/run-panel";
import { opened, staged, type Opened } from "./helpers/shots-stage";
import { WHOLE_CYCLE } from "./helpers/whole-cycle";

async function start(app: Opened, kind = "mark-no-receipt"): Promise<string> {
  const res = await app.post("/api/runs", { kind });
  expect(res.status).toBe(202);
  return ((await res.json()) as { runId: string }).runId;
}

async function events(app: Opened, runId: string): Promise<RunEvent[]> {
  return new SseParser().push(await (await app.get(`/api/runs/${runId}/events`)).text());
}

describe("the run gate", WHOLE_CYCLE, () => {
  it("holds the app's run in the step it is told, until it is released", async () => {
    const stage = await staged("finished-demo");
    const app = await opened(stage);
    await stage.gate.hold(1);
    const runId = await start(app);
    await stage.gate.reached;

    const current = (await (await app.get("/api/runs/current")).json()) as RunView;
    expect(current).toMatchObject({ runId, state: "running", step: { n: 1 } });
    expect(current.step!.of).toBeGreaterThan(1);

    stage.gate.release();
    const all = await events(app, runId);
    expect(all.filter((e) => e.type === "step").map((e) => e.n)).toEqual(
      Array.from({ length: current.step!.of }, (_, i) => i + 1),
    );
    expect(all.at(-1)).toMatchObject({ type: "done", outcome: "finished" });
  });

  it("lets a run stopped while held finish its step, then stop: what a slow run shows", async () => {
    const stage = await staged("finished-demo");
    const app = await opened(stage);
    await stage.gate.hold(1);
    const runId = await start(app);
    await stage.gate.reached;

    expect((await app.post(`/api/runs/${runId}/stop`)).status).toBe(202);
    expect(((await (await app.get("/api/runs/current")).json()) as RunView).state).toBe("stopping");

    stage.gate.release();
    const all = await events(app, runId);
    expect(all.map((e) => e.type)).toEqual(["step", "stopping", "line", "done"]);
    const done = all.at(-1) as Extract<RunEvent, { type: "done" }>;
    expect(done.outcome).toBe("stopped");
    expect(done.message).toMatch(/^Stopped after step 1 of \d+\. What it did is kept\.$/);
  });

  it("holds once: the next run goes straight through, and the months read again on the way", async () => {
    const stage = await staged("finished-demo");
    const app = await opened(stage);
    await stage.gate.hold(1);
    const first = await start(app);
    await stage.gate.reached;
    stage.gate.release();
    await events(app, first);

    expect((await app.get("/api/months")).status).toBe(200);
    const second = await start(app);
    expect((await events(app, second)).at(-1)).toMatchObject({ type: "done", outcome: "finished" });
  });

  it("holds an undo in its first step, not its preview or its check, and in no other step", async () => {
    const stage = await staged("last-run-marks");
    const app = await opened(stage);
    await expect(stage.gate.hold(2)).rejects.toThrow(/step 1 only/);
    await stage.gate.hold(1);
    const { digest } = (await (await app.get("/api/undo/last-run")).json()) as UndoPreview;
    const res = await app.post("/api/undo/last-run", { digest });
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    await stage.gate.reached;
    expect(await (await app.get("/api/runs/current")).json()).toMatchObject({
      state: "running",
      step: { n: 1, of: 2 },
    });

    stage.gate.release();
    expect((await events(app, runId)).at(-1)).toMatchObject({ type: "done", counts: { undone: 8 } });
  });

  it.each([undefined, 1, 4, 10])(
    "holds the run that brings in receipts at receipt %s, the first when none is named, and in no other step",
    async (receipt) => {
      const stage = await staged("new-receipts");
      const app = await opened(stage);
      await expect(stage.gate.hold(1)).rejects.toThrow(/step 2 only/);
      await stage.gate.hold(2, receipt);
      const runId = await start(app, "bring-in-receipts");
      await stage.gate.reached;
      expect(await (await app.get("/api/runs/current")).json()).toMatchObject({
        state: "running",
        step: { n: 2, of: 3, name: "Reading new scans", at: { n: receipt ?? 1, of: 10 } },
      });

      stage.gate.release();
      expect((await events(app, runId)).at(-1)).toMatchObject({ type: "done", outcome: "finished" });
    },
  );

  it("refuses a step the run doesn't have", async () => {
    const stage = await staged("finished-demo");
    await expect(stage.gate.hold(99)).rejects.toThrow(/no step 99/);
  });
});
