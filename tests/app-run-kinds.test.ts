// What a kind of run may ask for (#465): parameters, a check before the start is answered, and Drive, Gmail and the
// tool spreadsheet through the log. No kind of the app's own asks for any of it yet, so test-only kinds do, through the
// app's own wiring on the fakes. Synthetic data only.

import { describe, expect, it, vi } from "vitest";
import { QUIT_WHILE_RUNNING } from "../src/app/server/lifetime";
import {
  FINISH_NOT_LOGGED,
  KindError,
  LOCK_LOST_AT_START,
  PREVIEW_WRITE,
  RUN_KINDS,
  type RunKindDef,
  type RunKinds,
  type StartResult,
} from "../src/app/server/runs";
import { told, UNEXPECTED_ERROR, UNTOLD_ERROR } from "../src/app/server/told";
import { CHECK_WRITE, readOnlyPorts } from "../src/app/server/work-ports";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { RELEASE_FAILED_MESSAGE, UNREFRESHED_MS } from "../src/shared/run-lock/lock";
import { RUN_LOCK_TAB, STALE_MS } from "../src/shared/run-lock/record";
import { DRIVE_METHODS } from "../src/shared/write-path/drive";
import { GMAIL_METHODS } from "../src/shared/write-path/gmail";
import { SHEETS_METHODS } from "../src/shared/write-path/run";
import {
  ADMIN,
  type Built,
  buildApp,
  demoFakes,
  events,
  FINANCE,
  gate,
  get,
  JANUARY,
  line,
  lockRecord,
  plantSupportRun,
  post,
  postBytes,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { fillYear } from "./helpers/finance-sheets";
import { logRows } from "./helpers/log-rows";
import { listSheets, placeTestCopies } from "./helpers/settings";

/** Text that must never leave the memory it was given in. */
const CANARY = "Quiet Canary Trading";
const FILE = new TextEncoder().encode(`Booking;Vendor;Amount\n06.01.2026;${CANARY};-3,00\n`);

/** A kind that does nothing, to change one part of. */
const PLAIN: RunKindDef = {
  what: "Try a demo run",
  usesAmazon: false,
  steps: async () => [{ name: "Say hello", run: async (ctx) => ctx.line("hello") }],
  finished: () => "Said hello",
};

const kinds = (demo: Partial<RunKindDef>): RunKinds => ({ ...RUN_KINDS, demo: { ...PLAIN, ...demo } });

/** Starts the demo kind as a later route will: on Settings' program, with what the request gave. */
async function start({ ctx }: Built, opts: { params?: unknown; preview?: boolean } = {}): Promise<StartResult> {
  const { program } = await ctx.settings.read({ fresh: true });
  return ctx.runs.start("demo", ctx.runDeps(program), opts);
}

const started = async (built: Built, opts: { params?: unknown; preview?: boolean } = {}): Promise<string> => {
  const result = await start(built, opts);
  if (result.status !== 202) throw new Error(`Not started: ${result.error}`);
  return result.runId;
};

/** Nothing of a run is anywhere: no log, no write in the finance sheet, no run to show, and the lock is free. */
async function expectNoTrace({ app, fakes, toolFolder }: Built): Promise<void> {
  expect(await fakes.drive.findSpreadsheet(toolFolder, "Log 2026")).toBeNull();
  expect([fakes.sheet(FINANCE).writes, fakes.sheet(FINANCE).batches]).toEqual([[], []]);
  expect(await (await get(app, "/api/runs/current")).json()).toBeNull();
  expect(lockRecord(fakes).run).toBe("");
}

describe("what a run's steps get", () => {
  it("moves a file in Drive with its log row first, under the run's ID", async () => {
    let logAtMove: string[] = [];
    const on = demoFakes();
    const { drive } = on.fakes;
    const inbox = drive.addPath(["2026 Demo Finances", "Demo test", "Receipts inbox"]);
    const month = drive.addPath(["2026 Demo Finances", "Demo test", "(1) January 2026 Receipts"]);
    drive.addScan(inbox, "scan1", "Scan 1.pdf", "md5-1");
    const move = drive.moveFile.bind(drive);
    drive.moveFile = async (id, opts) => {
      logAtMove = (await logRows(on.fakes, on.toolFolder)).map((r) => r.Kind!);
      return move(id, opts);
    };
    const built = buildApp({
      on,
      runKinds: kinds({
        steps: async ({ ports }) => [
          {
            name: "Move the scan",
            run: async () => {
              await (await ports.openDrive()).moveFile("scan1", { from: inbox, to: month, name: "Demo.pdf" });
            },
          },
        ],
      }),
    });

    const runId = await started(built);
    expect((await events(built.app, runId)).at(-1)).toMatchObject({ outcome: "finished" });

    expect(logAtMove).toEqual(["log made", "run started", "file moved"]);
    expect(drive.files.find((f) => f.id === "scan1")).toMatchObject({ folderId: month, name: "Demo.pdf" });
    const row = (await logRows(on.fakes, on.toolFolder)).find((r) => r.Kind === "file moved");
    expect(row).toMatchObject({ Run: runId, Person: ADMIN, Via: "app", Change: `${runId}-1`, Why: "Try a demo run" });
  });

  it("writes the tool spreadsheet and Gmail through the log too", async () => {
    const on = demoFakes();
    await on.fakes.sheet(TOOL).addTab("Demo tab", [[cell("Name"), cell("Note")]]);
    const built = buildApp({
      on,
      runKinds: kinds({
        steps: async ({ ports, targets }) => [
          {
            name: "Write a note and a label",
            run: async () => {
              const tool = await ports.openSheets(targets.tool);
              const tab = (await tool.listTabs()).find((t) => t.title === "Demo tab")!;
              await tool.writeCells(tab.sheetId, [{ row: 1, col: 0, value: { kind: "text", text: "Demo" } }]);
              await (await ports.openGmail()).ensureLabel("Demo label");
            },
          },
        ],
      }),
    });

    await events(built.app, await started(built));

    const rows = await logRows(on.fakes, on.toolFolder);
    expect(rows.map((r) => [r.Kind, r.Where])).toEqual([
      ["log made", "Drive"],
      ["run started", "Tool spreadsheet"],
      ["cell", "Tool spreadsheet"],
      ["label", "Gmail"],
      ["run finished", "Tool spreadsheet"],
    ]);
  });

  it("names the program, the finance sheet, the tool spreadsheet and the Drive folder", async () => {
    const seen: unknown[] = [];
    const built = buildApp({
      runKinds: kinds({
        steps: async ({ program, targets }) => {
          seen.push(program.programName, targets.financeSheets, targets.tool, targets.drive());
          return [];
        },
      }),
    });
    await events(built.app, await started(built));
    expect(seen).toEqual([
      "Demo program",
      [{ year: 2026, target: { id: FINANCE, isProduction: false, label: `test copy ${FINANCE}` } }],
      { id: TOOL, isProduction: false, label: `test tool spreadsheet ${TOOL}` },
      { testFolder: "Demo test", isProduction: false, label: "test folder Demo test" },
    ]);
  });

  it("logs a tab the kind sums up as one row per batch", async () => {
    const on = demoFakes();
    await on.fakes.sheet(TOOL).addTab("Demo record", [[cell("Line"), cell("Time")]]);
    const built = buildApp({
      on,
      runKinds: kinds({
        summarise: ["Demo record"],
        steps: async ({ ports, targets }) => [
          {
            name: "Add two lines",
            run: async () => {
              const tool = await ports.openSheets(targets.tool);
              const { sheetId } = (await tool.listTabs()).find((t) => t.title === "Demo record")!;
              const row = (text: string) => ({ values: [{ userEnteredValue: { stringValue: text } }] });
              await tool.batchUpdate([
                { appendCells: { sheetId, fields: "userEnteredValue", rows: [row("one"), row("two")] } },
              ]);
            },
          },
        ],
      }),
    });
    await events(built.app, await started(built));
    const added = (await logRows(on.fakes, on.toolFolder)).filter((r) => r.Kind === "row added");
    expect(added.map((r) => [r.Tab, r["New value"]])).toEqual([["Demo record", "2 lines"]]);
  });
});

describe("two years' finance sheets", () => {
  const NEXT = "demo-2027";

  async function twoYears(runKinds: RunKinds) {
    const on = demoFakes();
    const fee = (date: string) => line(date, "Demo Bank", "€4.40", "Bank Fees");
    await fillYear(on.fakes.sheet(FINANCE), 2026, { month: 12, lines: [fee("30.12.2026")] });
    await fillYear(on.fakes.sheet(NEXT), 2027, { month: 1, lines: [fee("04.01.2027")] });
    placeTestCopies(on.fakes.drive, PROGRAM, NEXT);
    await listSheets(on.fakes, TOOL, [2027, NEXT], [2026, FINANCE]);
    const built = buildApp({ on, runKinds });
    const { program } = await built.ctx.settings.read({ fresh: true });
    return { built, deps: built.ctx.runDeps(program) };
  }

  it("are one sheet to a run's steps", async () => {
    const { built, deps } = await twoYears(RUN_KINDS);
    const result = await built.ctx.runs.start("mark-no-receipt", deps);
    expect(result.status).toBe(202);
    const got = await events(built.app, (result as { runId: string }).runId);
    expect(got.at(-1)).toMatchObject({ outcome: "finished", counts: { marked: 2 } });
    expect(got.filter((e) => e.type === "step").map((e) => e.name)).toEqual([
      "Marking (12) December 2026",
      "Marking (1) January 2027",
    ]);
  });

  it("can be written one at a time, oldest first, with the tool spreadsheet beside them", async () => {
    const { built, deps } = await twoYears(
      kinds({
        steps: async ({ ports, targets }) =>
          targets.financeSheets.map(({ year, target }) => ({
            name: `Write ${year}`,
            run: async () => {
              const text = (t: string) => [{ row: 2, col: 1, value: { kind: "text" as const, text: t } }];
              const one = await ports.openSheets(target);
              const month = (await one.listTabs()).find((t) => t.title.endsWith(` ${year}`))!;
              await one.writeCells(month.sheetId, text(`Demo ${year}`));
              const tool = await ports.openSheets(targets.tool);
              const record = (await tool.listTabs()).find((t) => t.title === "Demo record")!;
              await tool.writeCells(record.sheetId, [{ ...text(`${year}`)[0]!, row: year! - 2024 }]);
            },
          })),
      }),
    );
    await built.fakes.sheet(TOOL).addTab("Demo record", [headerRow(["Line", "Year"])]);

    const result = await built.ctx.runs.start("demo", deps);
    expect((await events(built.app, (result as { runId: string }).runId)).at(-1)).toMatchObject({
      outcome: "finished",
    });

    const cells = (await logRows(built.fakes, built.toolFolder)).filter((r) => r.Kind === "cell");
    expect(cells.map((r) => [r.Where, r.Tab, r["New value"]])).toEqual([
      ["Finance sheet", "(12) December 2026", "Demo 2026"],
      ["Tool spreadsheet", "Demo record", "2026"],
      ["Finance sheet", "(1) January 2027", "Demo 2027"],
      ["Tool spreadsheet", "Demo record", "2027"],
    ]);
  });
});

describe("a kind's parameters", () => {
  interface Params {
    file: Uint8Array;
  }

  it("come from a route as a file's bytes, and a refusal goes back as the route's answer", async () => {
    const wanted = FILE.length;
    const demo: RunKindDef<Params, null> = {
      ...PLAIN,
      takesParams: true,
      check: async ({ params }) =>
        params.file.length === wanted
          ? { go: null }
          : { refuse: { status: 409, body: { error: "The file changed.", rows: 0 } } },
      steps: async ({ params }) => [{ name: "Read it", run: async (ctx) => ctx.count("bytes", params.file.length) }],
    };
    const built = buildApp({
      runKinds: { demo },
      routes: (app, ctx) =>
        app.post("/api/demo/import", async (c) => {
          const params: Params = { file: new Uint8Array(await c.req.arrayBuffer()) };
          const result = await ctx.runs.start("demo", ctx.runDeps(c.get("program")), { params });
          if (result.status === 202) return c.json({ runId: result.runId }, 202);
          return c.json("body" in result ? result.body : { error: result.error }, result.status);
        }),
    });
    const send = (body: Uint8Array<ArrayBuffer>) => postBytes(built.app, "/api/demo/import", body);

    const refused = await send(FILE.slice(1));
    expect([refused.status, await refused.json()]).toEqual([409, { error: "The file changed.", rows: 0 }]);
    const taken = await send(FILE);
    expect(taken.status).toBe(202);
    const { runId } = (await taken.json()) as { runId: string };
    expect((await events(built.app, runId)).at(-1)).toMatchObject({ counts: { bytes: wanted } });
  });

  it("reach its check and its steps, with what the check worked out", async () => {
    const built = buildApp({
      runKinds: {
        demo: {
          ...PLAIN,
          takesParams: true,
          check: async ({ params }) => ({ go: { bytes: params.file.length } }),
          steps: async ({ params, checked }) => [
            { name: "Read it", run: async (ctx) => ctx.count("bytes", checked.bytes + params.file.length) },
          ],
        } satisfies RunKindDef<Params, { bytes: number }>,
      },
    });
    const runId = await started(built, { params: { file: FILE } satisfies Params });
    expect((await events(built.app, runId)).at(-1)).toMatchObject({
      outcome: "finished",
      counts: { bytes: 2 * FILE.length },
    });
  });

  it("are needed by a kind that takes them, so the plain Start can't start it, and refused by one that doesn't", async () => {
    const built = buildApp({ runKinds: kinds({ takesParams: true }) });
    const res = await post(built.app, "/api/runs", { kind: "demo" });
    expect([res.status, await res.json()]).toEqual([
      422,
      { error: "Try a demo run can't start without what it works on" },
    ]);
    const plain = buildApp({ runKinds: kinds({}) });
    expect(await start(plain, { params: { file: FILE } })).toEqual({
      status: 422,
      error: "Try a demo run takes nothing to work on",
    });
    for (const { fakes } of [built, plain]) expect(fakes.sheet(TOOL).writes).toEqual([]);
  });

  /** Everything that outlives the call: answers, events, problems, the report, the log, the lock, Drive and the disk. */
  async function everythingKept(built: Built, result: StartResult): Promise<string> {
    const { app, ctx, fakes, served } = built;
    const answers = [JSON.stringify(result), ...served];
    if (result.status === 202) answers.push(JSON.stringify(await events(app, result.runId)));
    const problem = ctx.problems.latest();
    answers.push(JSON.stringify(problem));
    for (const path of ["/api/runs/current", "/api/lock", "/api/log", "/api/support", `/api/problems/${problem?.id}`])
      answers.push(await (await get(app, path)).text());
    const report = await post(app, "/api/problems/report/preview", { problemId: problem?.id ?? null, words: "" });
    answers.push(await report.text());
    answers.push(JSON.stringify(fakes.spreadsheets.journal), JSON.stringify(fakes.drive.uploads));
    answers.push([...fakes.disk.files].map(([path, bytes]) => `${path} ${text(bytes)}`).join());
    return answers.join("\n");
  }

  const text = (file: Uint8Array): string => new TextDecoder().decode(file);
  const quoting = (file: Uint8Array): Error => new Error(`Can't read line 2: ${text(file)}`, { cause: text(file) });

  it.each<[string, Partial<RunKindDef<Params>>]>([
    [
      "its check",
      {
        check: async ({ params }) => {
          throw quoting(params.file);
        },
      },
    ],
    [
      "making its steps",
      {
        steps: async ({ params }) => {
          throw quoting(params.file);
        },
      },
    ],
    [
      "a step",
      {
        steps: async ({ params }) => [
          {
            name: "Read the file",
            run: async () => {
              throw quoting(params.file);
            },
          },
        ],
      },
    ],
  ])("never show in anything kept when %s throws an error that quotes them", async (where, demo) => {
    const built = buildApp({ runKinds: kinds({ ...demo, takesParams: true } as Partial<RunKindDef>) });
    const result = await start(built, { params: { file: FILE } });
    const kept = await everythingKept(built, result);

    expect(kept.includes(CANARY)).toBe(false);
    expect(kept.includes(Buffer.from(CANARY).toString("base64").slice(4, 20))).toBe(false);
    // The bytes as JSON writes an array of them.
    expect(kept.includes([...new TextEncoder().encode(CANARY)].join(","))).toBe(false);
    expect(kept.includes(UNTOLD_ERROR)).toBe(true);
    // Support still learns what kind of error it was and where in the code.
    const code = where === "a step" ? "step-failed" : "start-failed";
    expect(built.ctx.problems.latest()).toMatchObject({ code, error: { class: "Error" } });
    expect(built.ctx.problems.latest()).not.toHaveProperty("raw");
    expect(lockRecord(built.fakes).run).toBe("");
  });

  it("never show when summing up the finished run throws an error that quotes them", async () => {
    const summingUp = {
      takesParams: true as const,
      finished: () => {
        throw quoting(FILE);
      },
    };
    const built = buildApp({ runKinds: kinds(summingUp) });
    const result = await start(built, { params: { file: FILE } });
    expect((await everythingKept(built, result)).includes(CANARY)).toBe(false);
    const got = await events(built.app, (result as { runId: string }).runId);
    expect(got.at(-2)).toEqual({ type: "line", text: `${FINISH_NOT_LOGGED}: ${UNTOLD_ERROR}` });
  });

  it("hold back a log error's own text at the run's first row too, but not the app's words for two logs", async () => {
    const firstStep = async (break_: (built: Built) => Promise<unknown>): Promise<unknown> => {
      const built = buildApp({ runKinds: kinds({ takesParams: true }) });
      await break_(built);
      const got = await events(built.app, await started(built, { params: { file: FILE } }));
      expect(built.ctx.problems.latest()).not.toHaveProperty("raw");
      return got.at(-1)!.message;
    };
    const failing = await firstStep(async ({ fakes }) => {
      fakes.drive.parentOf = async () => {
        throw new Error("Google's own text");
      };
    });
    expect(failing).toBe(`Step 1 of 1 failed: ${UNTOLD_ERROR}`);
    const twoLogs = await firstStep(async ({ fakes, toolFolder }) => {
      for (let i = 0; i < 2; i++) await fakes.drive.createSpreadsheet(toolFolder, "Log 2026");
    });
    expect(twoLogs).toContain('holds more than one log named "Log 2026"');
  });

  it("don't silence what the kind says on purpose, or what Google's error means", async () => {
    const failing = (err: Error) =>
      buildApp({
        runKinds: kinds({
          takesParams: true,
          steps: async () => [
            {
              name: "Fail",
              run: async () => {
                throw err;
              },
            },
          ],
        }),
      });
    const messageOf = async (err: Error): Promise<unknown> => {
      const built = failing(err);
      return (await events(built.app, await started(built, { params: {} }))).at(-1)!.message;
    };
    expect(await messageOf(new KindError("Two rows didn't land."))).toBe("Step 1 of 1 failed: Two rows didn't land.");
    expect(await messageOf(Object.assign(new Error(CANARY), { status: 503 }))).toBe(
      "Step 1 of 1 failed: The app couldn't reach Google.",
    );
  });
});

describe("what a screen is told of an error", () => {
  it("is the app's own sentence, from the error or one it wraps, else its kind, else that nobody expected it", () => {
    expect(told(new Error(CANARY, { cause: new KindError("Two rows didn't land.") }))).toBe("Two rows didn't land.");
    expect(told(new Error(CANARY, { cause: Object.assign(new Error(CANARY), { status: 429 }) }))).toBe(
      "Google asked the app to slow down.",
    );
    for (const err of [new Error(CANARY), CANARY, null, { message: CANARY }]) expect(told(err)).toBe(UNEXPECTED_ERROR);
  });
});

describe("a kind's check", () => {
  const refusing: Partial<RunKindDef> = {
    check: async () => ({ refuse: { status: 409, body: { error: "The plan changed.", preview: { rows: 3 } } } }),
  };

  it("refuses with its status and body: the lock is free, nothing is logged and no step starts", async () => {
    const steps = vi.fn(PLAIN.steps);
    const built = buildApp({ runKinds: kinds({ ...refusing, steps }) });

    const res = await post(built.app, "/api/runs", { kind: "demo" });

    expect([res.status, await res.json()]).toEqual([409, { error: "The plan changed.", preview: { rows: 3 } }]);
    expect(steps).not.toHaveBeenCalled();
    await expectNoTrace(built);
    // What a check says may name an account, so the server's own log gets the status only.
    expect(built.served).toEqual(["POST /api/runs: refused by the run's check (409)"]);
    // A refusal is an answer, not a problem for support.
    expect(built.ctx.problems.latest()).toBeNull();
  });

  it("runs while the lock is held, before the start is answered, and gives the steps what they need", async () => {
    const order: string[] = [];
    const built = buildApp({
      runKinds: kinds({
        check: async ({ sheets }) => {
          order.push(`check, lock held: ${lockRecord(built.fakes).run !== ""}`);
          return { go: (await sheets.listTabs()).length };
        },
        steps: async ({ checked }) => {
          order.push(`steps, ${String(checked)} tab`);
          return [];
        },
      }),
    });
    await built.fakes.sheet(FINANCE).addMonth(JANUARY);
    await started(built);
    expect(order).toEqual(["check, lock held: true", "steps, 1 tab"]);
  });

  it.each([
    ["the finance sheet", (open: Parameters<NonNullable<RunKindDef["check"]>>[0]) => open.sheets.addTab("Demo")],
    [
      "Drive",
      async (open: Parameters<NonNullable<RunKindDef["check"]>>[0]) =>
        (await open.ports.openDrive()).createFolder("drive", "Demo"),
    ],
  ])("can't write to %s", async (_what, write) => {
    const built = buildApp({
      runKinds: kinds({
        check: async (open) => {
          await write(open);
          return { go: null };
        },
      }),
    });
    expect(await start(built)).toEqual({ status: 502, error: CHECK_WRITE, problemId: expect.any(String) });
    await expectNoTrace(built);
    expect(built.fakes.sheet(FINANCE).titles()).toEqual([]);
    expect(built.fakes.drive.folders.some((f) => f.name === "Demo")).toBe(false);
  });

  it("that throws releases the lock and starts nothing, and is kept as a problem", async () => {
    const built = buildApp({
      runKinds: kinds({
        check: async () => {
          throw new Error("The demo tab is missing");
        },
      }),
    });
    expect(await start(built)).toEqual({
      status: 502,
      error: "Something went wrong before the run's first step.",
      problemId: expect.any(String),
    });
    await expectNoTrace(built);
    expect(built.ctx.problems.latest()).toMatchObject({ source: "start", run: { id: null, what: "Try a demo run" } });
  });

  it("says so when the lock couldn't be released, and the record goes stale by itself", async () => {
    let refuse = true;
    const built = buildApp({
      runKinds: kinds({
        check: async () => {
          if (!refuse) return { go: null };
          built.fakes.sheet(TOOL).throwOnTab = RUN_LOCK_TAB; // Google stops taking writes there.
          return { refuse: { status: 409, body: { error: "The plan changed.", preview: 1 } } };
        },
      }),
    });

    const result = await start(built);
    const error = `The plan changed. ${RELEASE_FAILED_MESSAGE}`;
    expect(result).toEqual({ status: 409, error, body: { error, preview: 1 } });
    expect(lockRecord(built.fakes).run).not.toBe("");

    built.fakes.sheet(TOOL).throwOnTab = null;
    refuse = false;
    expect(await start(built)).toMatchObject({ status: 409, error: expect.stringContaining("A run is going") });
    await built.fakes.clock.advance(STALE_MS + 1_000);
    expect(await start(built)).toMatchObject({ status: 202 });
  });

  it("holds off a second start, which is told of the first", async () => {
    const { open, opened } = gate();
    const reached = gate();
    const built = buildApp({
      runKinds: kinds({
        check: async () => {
          reached.open();
          await opened;
          return { go: null };
        },
      }),
    });
    const first = start(built);
    await reached.opened;

    const viaRoute = await post(built.app, "/api/runs", { kind: "demo" });
    const direct = await start(built);
    open();

    expect([viaRoute.status, direct.status]).toEqual([409, 409]);
    expect(((await viaRoute.json()) as { error: string }).error).toContain("A run is going: Try a demo run");
    const result = await first;
    expect(result.status).toBe(202);
    await events(built.app, (result as { runId: string }).runId);
    const { runs } = await readLog(built.fakes, built.toolFolder);
    expect(runs.map((r) => [r.kind, r.stopped])).toEqual([["run", false]]);
  });

  it("keeps Quit waiting, whichever route started the run", async () => {
    const { open, opened } = gate();
    const reached = gate();
    const built = buildApp({
      runKinds: kinds({
        check: async () => {
          reached.open();
          await opened;
          return { refuse: { status: 409, body: { error: "The plan changed." } } };
        },
      }),
    });
    const starting = start(built);
    await reached.opened;
    expect(built.ctx.lifetime.quit()).toEqual({ status: 409, error: QUIT_WHILE_RUNNING });
    open();
    await starting;
    expect(built.ctx.lifetime.quit()).toEqual({ status: 202 });
  });

  it("leaves nothing but the lock's record when the app dies in it, and the next launch takes that over", async () => {
    const reached = gate();
    const first = buildApp({
      runKinds: kinds({
        check: () => {
          reached.open();
          return new Promise(() => {}); // The process is gone: this never answers.
        },
      }),
    });
    void start(first);
    await reached.opened;
    expect(await first.fakes.drive.findSpreadsheet(first.toolFolder, "Log 2026")).toBeNull();

    const next = buildApp({
      on: first,
      runKinds: kinds({}),
      thisMac: { host: "Admin-Mac#aaaabbbb", pid: 5151, processAlive: (pid) => pid === 5151 },
    });
    const got = await events(next.app, await started(next));
    expect(got[0]).toMatchObject({
      type: "line",
      text: expect.stringMatching(/^The last run \(Try a demo run, .* stopped before its first step\./),
    });
    expect(got.at(-1)).toMatchObject({ outcome: "finished" });
    expect((await readLog(next.fakes, next.toolFolder)).runs).toHaveLength(1);
  });

  it.each([
    ["a step", PLAIN.steps],
    ["no steps", async () => []],
  ])("that outlasts its lock refuses the start and logs nothing, for a run with %s", async (_what, steps) => {
    const built = buildApp({
      runKinds: kinds({
        steps,
        check: async () => {
          plantSupportRun(built.fakes); // Another run has taken the lock.
          return { go: null };
        },
      }),
    });
    expect(await start(built)).toEqual({ status: 409, error: LOCK_LOST_AT_START.lost, problemId: expect.any(String) });
    expect(await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2026")).toBeNull();
    expect(await (await get(built.app, "/api/runs/current")).json()).toBeNull();
    expect(lockRecord(built.fakes).run).toBe("20261102-095500-cccccc");
    expect(built.ctx.problems.latest()).toMatchObject({ code: "lock-lost", source: "start", run: { id: null } });
  });

  it("refuses the start when Google stopped answering for the lock while it ran", async () => {
    const built = buildApp({
      runKinds: kinds({
        steps: async () => [],
        check: async () => {
          built.fakes.sheet(TOOL).throwOnTab = RUN_LOCK_TAB;
          await built.fakes.clock.advance(UNREFRESHED_MS + 60_000);
          return { go: null };
        },
      }),
    });
    expect(await start(built)).toEqual({
      status: 502,
      error: `${LOCK_LOST_AT_START.unrefreshed} ${RELEASE_FAILED_MESSAGE}`,
      problemId: expect.any(String),
    });
    expect(await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2026")).toBeNull();
  });

  it("that refuses doesn't lose the note about a run that had stopped: the next run tells it", async () => {
    let refuse = true;
    const built = buildApp({
      runKinds: kinds({
        check: async () =>
          refuse ? { refuse: { status: 409, body: { error: "The plan changed." } } } : { go: undefined },
      }),
    });
    plantSupportRun(built.fakes, new Date(built.fakes.now().getTime() - 2 * STALE_MS));
    expect((await start(built)).status).toBe(409);
    refuse = false;
    const notes = async (): Promise<number> =>
      (await events(built.app, await started(built))).filter((e) =>
        String(e.text).startsWith("The last run (Fill categories,"),
      ).length;
    expect(await notes()).toBe(1);
    expect(await notes()).toBe(0);
  });

  it("that note waits for a run: a preview, which no screen shows, neither tells it nor loses it", async () => {
    const built = buildApp({ runKinds: kinds({ preview: async () => [] }) });
    const told = async (preview: boolean): Promise<number> =>
      (await events(built.app, await started(built, { preview }))).filter((e) =>
        String(e.text).startsWith("The last run (Fill categories,"),
      ).length;
    plantSupportRun(built.fakes, new Date(built.fakes.now().getTime() - 2 * STALE_MS));
    // The first preview takes the lock over itself; the second finds the note waiting.
    expect([await told(true), await told(true), await told(false), await told(false)]).toEqual([0, 0, 1, 0]);
  });

  it("runs before a preview too, which gets what it worked out and reads Drive but can't write to it", async () => {
    const preview: NonNullable<RunKindDef["preview"]> = async ({ ports, checked }) => [
      {
        name: "Look",
        run: async (ctx) => {
          const drive = await ports.openDrive();
          ctx.count("files", (await drive.listFiles(built.toolFolder)).length);
          ctx.line(String(checked));
          await drive.createFolder("drive", "Demo");
        },
      },
    ];
    const built = buildApp({ runKinds: kinds({ check: async () => ({ go: "worked out" }), preview }) });
    const got = await events(built.app, await started(built, { preview: true }));
    expect(got.find((e) => e.type === "line")).toMatchObject({ text: "worked out" });
    expect(got.at(-1)).toMatchObject({
      outcome: "failed",
      counts: { files: 1 },
      message: `Step 1 of 1 failed: ${PREVIEW_WRITE}`,
    });
    expect(await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2026")).toBeNull();
  });
});

describe("a start whose log can't be opened", () => {
  it("releases the lock", async () => {
    const built = buildApp({ runKinds: kinds({}) });
    const { program } = await built.ctx.settings.read({ fresh: true });
    const logged = (): never => {
      throw new Error("The log's setting is missing");
    };
    const result = await built.ctx.runs.start("demo", { ...built.ctx.runDeps(program), logged });
    expect(result).toEqual({
      status: 502,
      error: "Something went wrong before the run's first step.",
      problemId: expect.any(String),
    });
    await expectNoTrace(built);
  });
});

describe("the ports that only read", () => {
  it("refuse every method the write path calls a write, and pass on every other", async () => {
    const { fakes } = demoFakes();
    const ports = readOnlyPorts(fakes, "Only reads");
    const opened = [
      [await ports.openSheets({ id: TOOL, isProduction: false, label: "" }), SHEETS_METHODS],
      [await ports.openDrive(), DRIVE_METHODS],
      [await ports.openGmail(), GMAIL_METHODS],
    ] as const;
    for (const [port, methods] of opened) {
      const on = port as unknown as Record<string, unknown>;
      expect(Object.keys(on).sort()).toEqual(Object.keys(methods).sort());
      for (const [name, place] of Object.entries(methods)) {
        if (place === "write") await expect((on[name] as () => Promise<never>)()).rejects.toThrow("Only reads");
      }
    }
    expect((await ports.openDrive()).driveId).toBe("drive");
    expect((await opened[0][0].listTabs()).map((t) => t.title)).toContain(RUN_LOCK_TAB);
  });
});

describe("the app's own kinds", () => {
  it("are two that take no parameters and have no check, and three that have both", () => {
    const withBoth = ["finish-last-import", "import-bank-file", "undo-last-run"] as const;
    const withNone = ["bring-in-receipts", "mark-no-receipt"] as const;
    expect(Object.keys(RUN_KINDS).sort()).toEqual([...withBoth, ...withNone].sort());
    for (const kind of withBoth)
      expect(RUN_KINDS[kind]).toMatchObject({ takesParams: true, check: expect.any(Function) });
    for (const kind of withNone) {
      expect(RUN_KINDS[kind]).not.toHaveProperty("check");
      expect(RUN_KINDS[kind]).not.toHaveProperty("takesParams");
    }
    expect(PROGRAM.testSpreadsheetId).toBe(FINANCE);
  });
});
