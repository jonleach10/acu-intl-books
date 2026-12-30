// The app when the year's log was only half made: a run and a single action finish it, a preview and the screens' reads
// leave it as it is, and a run refused for the lock never gets to it. On the fakes, through the app's own wiring.
// Synthetic data only.

import { beforeEach, describe, expect, it } from "vitest";
import type { LogView } from "../src/app/api";
import { LOG_UNREADABLE } from "../src/app/server/routes/log";
import { singleAction } from "../src/app/server/single-action";
import { UNEXPECTED_ERROR } from "../src/app/server/told";
import { cell, type FakeSheets } from "../src/sandbox/fakes/sheets";
import { LOG_TAB } from "../src/shared/log/format";
import {
  type Built,
  buildApp,
  events,
  FINANCE,
  get,
  JANUARY,
  line,
  plantSupportRun,
  post,
} from "./helpers/app-context";
import { logRows } from "./helpers/log-rows";

let built: Built;
/** The year's log: Google's new file, with nothing written in it. */
let half: FakeSheets;

beforeEach(async () => {
  built = buildApp();
  await built.fakes.sheet(FINANCE).addMonth(JANUARY, [line("07.01.2026", "Demo Bank", "€3.00", "Bank Fees")]);
  half = built.fakes.sheet(await built.fakes.drive.createSpreadsheet(built.toolFolder, "Log 2026"));
});

const kinds = async () => (await logRows(built.fakes, built.toolFolder)).map((r) => r.Kind);
const receipt = () => built.fakes.sheet(FINANCE).cellAt(JANUARY, 1, 5).text;

async function start(body: Record<string, unknown> = {}) {
  const res = await post(built.app, "/api/runs", { kind: "mark-no-receipt", ...body });
  expect(res.status).toBe(202);
  const { runId } = (await res.json()) as { runId: string };
  return (await events(built.app, runId)).at(-1)!;
}

describe("a half-made log in the app", () => {
  it("is finished by the run the admin starts, which makes its changes", async () => {
    expect(await start()).toMatchObject({ type: "done", outcome: "finished" });
    // Its Receipt and its Details.
    expect(await kinds()).toEqual(["log made", "run started", "cell", "cell", "run finished"]);
    expect(receipt()).toBe("N/A");
  });

  it("is left as it is by a preview", async () => {
    expect(await start({ preview: true })).toMatchObject({ outcome: "finished", counts: { marked: 1 } });
    expect([half.titles(), half.batches, half.writes]).toEqual([["Sheet1"], [], []]);
  });

  it("is never reached by a run refused for the lock", async () => {
    plantSupportRun(built.fakes);
    const before = structuredClone(half.tabs);
    const res = await post(built.app, "/api/runs", { kind: "mark-no-receipt" });
    expect(res.status).toBe(409);
    expect([half.tabs, half.batches]).toEqual([before, []]);
  });

  it("is finished by a single action, whose change is logged", async () => {
    const result = await singleAction(built.ctx, {
      why: "The admin set the Category",
      click: "Setting a Category or Tag",
      check: async () => ({ go: null, seen: [] }),
      write: async ({ sheets }) => {
        const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
        await sheets.writeCells(sheetId, [{ row: 1, col: 4, value: { kind: "text", text: "Fee" } }]);
      },
    });
    expect(result).toMatchObject({ status: 200 });
    expect(await kinds()).toEqual(["log made", "cell"]);
  });

  it("is an empty list on the Runs screen, not a failure, and stays as it is", async () => {
    const res = await get(built.app, "/api/log");
    expect(res.status).toBe(200);
    expect((await res.json()) as LogView).toMatchObject({ state: "ready", entries: [], last: null });
    expect((await get(built.app, "/api/log/runs/20261102-095500-cccccc")).status).toBe(404);
    expect([half.titles(), half.batches]).toEqual([["Sheet1"], []]);
    expect(built.served).toEqual([]);
  });

  it("isn't what a file with something else in it is: the run fails and leaves it alone, and the screen can't read it", async () => {
    half.tab("Sheet1").grid.push([cell("Shopping list")]);
    const done = await start();
    expect(done).toMatchObject({ outcome: "failed", message: expect.stringContaining(UNEXPECTED_ERROR) });
    expect(half.batches).toEqual([]);
    expect(receipt()).toBe("");
    const res = await get(built.app, "/api/log");
    expect([res.status, await res.json()]).toEqual([502, { error: LOG_UNREADABLE, problemId: expect.any(String) }]);
  });
});

describe("a log in use in the app", () => {
  it("doesn't stop the admin's next run when somebody put an empty column in front", async () => {
    expect(await start()).toMatchObject({ outcome: "finished" });
    for (const row of half.tab(LOG_TAB).grid) row.unshift(cell(""));
    expect(await start()).toMatchObject({ outcome: "finished" });
  });
});
