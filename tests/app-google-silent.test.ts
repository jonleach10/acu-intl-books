// The app's real start against a Google that takes a request and never answers it, with limits of two seconds or less:
// a page, a save, an undo and a run each end, a write is sent once, and after each the next request works, the lock is
// free and Quit is allowed. The Google stand-in, the real ports and the real server; made-up data only.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MonthsView, RunView, UndoPreview } from "../src/app/api";
import { PARTLY_SAVED } from "../src/app/server/single-action";
import { startApp } from "../src/app/server/start";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { parseConfig } from "../src/shared/config";
import { ITEM_COLUMNS, ITEMS_TAB } from "../src/shared/items/line";
import { programFromConfig } from "../src/shared/program";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { CATEGORIES_HEADERS, CATEGORIES_TAB } from "../src/shared/settings";
import { startGoogleStandIn, type GoogleStandIn, type StandInRequest } from "./google-stand-in";
import { CATEGORIES, rulesNow, tabCells } from "./helpers/rule-tabs";
import { fillSettings, placeTestCopies } from "./helpers/settings";

// Each run would wait two real seconds for the run lock.
vi.mock("../src/shared/clock", async (importOriginal) =>
  (await import("./helpers/quick-clock")).withQuickClock(await importOriginal()),
);

const FINANCE = "demo-test-copy";
const TOOL = "demo-tool-test";
const JANUARY = "(1) January 2026";
const CATEGORY = 3;
const RECEIPT = 5;
/** Long enough that a busy Mac still answers a request that isn't hung. */
const LIMITS = { read: 500, write: 2000, upload: 2000, token: 500 };
const SLOW = { timeout: 60_000 };
const UNREACHED = "The app couldn't reach Google.";

const PROGRAM = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: FINANCE,
    toolSpreadsheetId: "demo-tool",
    testToolSpreadsheetId: TOOL,
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "{n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

let standIn: GoogleStandIn;
let exit: { mock: { calls: unknown[][] } };
beforeEach(async () => {
  exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  standIn = await startGoogleStandIn({ driveName: "Demo drive" });
  const tool = standIn.spreadsheets.sheet(TOOL);
  await tool.addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  const toolFolder = standIn.drive.addPath(["2026 Demo Finances", "Demo test", "Demo tool (test copy)"]);
  standIn.drive.placeSpreadsheet(toolFolder, TOOL, "Demo tool (test copy) – settings and state");
  await fillSettings({ sheet: (id: string) => standIn.spreadsheets.sheet(id) }, TOOL, PROGRAM);
  placeTestCopies(standIn.drive, PROGRAM, FINANCE);
  const { tabs } = rulesNow({});
  await tool.addTab("Vendors", [...tabs.vendors.map((r) => [...r])]);
  await tool.addTab("Credits", [...tabs.credits.map((r) => [...r])]);
  await tool.addTab("Tags", [...tabs.tags.map((r) => [...r])]);
  await tool.addTab(CATEGORIES_TAB, tabCells(CATEGORIES_HEADERS, [...CATEGORIES, { Category: "Bank Fees" }]));
  await tool.addTab(ITEMS_TAB, [ITEM_COLUMNS.map((c) => cell(c))]);
  await standIn.spreadsheets.sheet(FINANCE).addMonth(
    JANUARY,
    [
      ["05.01.2026", "Demo Bank", "€4.40", "Bank Fees"],
      ["06.01.2026", "Example Books", "€13.00", ""],
      ["07.01.2026", "Example Kiosk", "€14.00", ""],
      ["08.01.2026", "Example Shop", "€15.00", ""],
    ].map((row) => [...row, "", ""].map((text) => cell(text))),
  );
});
afterEach(async () => {
  expect(standIn.refused, "the stand-in refused a call").toEqual([]);
  await standIn.stop();
  vi.restoreAllMocks();
});

async function launch() {
  const dir = mkdtempSync(join(tmpdir(), "app-google-silent-"));
  const signIn = { oauthClient: join(dir, "oauth-client.json"), googleToken: join(dir, "google-token.json") };
  writeFileSync(signIn.oauthClient, JSON.stringify({ installed: { client_id: "made-up", client_secret: "made-up" } }));
  writeFileSync(
    signIn.googleToken,
    JSON.stringify({ access_token: "made-up", refresh_token: "made-up-refresh", expiry_date: Date.now() + 3_600_000 }),
  );
  const screens = join(dir, "screens");
  mkdirSync(screens);
  writeFileSync(join(screens, "index.html"), "<!doctype html><title>Demo screens</title>");
  const link = await startApp({
    program: PROGRAM,
    production: false,
    port: 0,
    signIn,
    screens,
    appAmazonProfile: join(dir, "amazon"),
    signature: join(dir, "signature.png"),
    workFolder: join(dir, "downloads"),
    problemReports: join(dir, "problem-reports"),
    codeRoot: dir,
    log: () => undefined,
    google: { ...standIn.target, limits: LIMITS },
  });
  const origin = new URL(link).origin;
  const first = await fetch(link, { redirect: "manual" });
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!;
  const json = async (res: Response) => ({ status: res.status, body: (await res.json()) as unknown });
  const get = async (path: string) => json(await fetch(`${origin}${path}`, { headers: { cookie } }));
  const send = (path: string, body: unknown) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const post = async (path: string, body: unknown) => json(await send(path, body));

  /** Saves a Category on the bank line in this row of January, as the screen does: it reads the line first. */
  const line = async (row: number) => {
    const { months } = (await get("/api/months")).body as MonthsView;
    const path = `/api/lines/${encodeURIComponent(months[0]!.lines[row - 1]!.key!)}`;
    const { seen } = (await get(path)).body as { seen: string };
    return () => post(`${path}/category`, { seen, category: "Books" });
  };
  /** Starts the run and waits for its end: how it went, or why it didn't start. */
  const run = async () => {
    const started = await post("/api/runs", { kind: "mark-no-receipt" });
    if (started.status !== 202) return started;
    const { runId } = started.body as { runId: string };
    await (await fetch(`${origin}/api/runs/${runId}/events`, { headers: { cookie } })).text();
    return { status: 202, body: (await get("/api/runs/current")).body as RunView };
  };
  const expectWell = async () => {
    expect((await get("/api/lock")).body).toEqual({ state: "free" });
    expect((await get("/api/months")).status).toBe(200);
  };
  const expectQuit = async () => {
    expect((await send("/api/quit", {})).status).toBe(202);
    await expect.poll(() => exit.mock.calls.length).toBe(1);
  };
  return { get, post, line, run, expectWell, expectQuit };
}

const shows = (row: number, col: number): string => standIn.spreadsheets.sheet(FINANCE).cellAt(JANUARY, row, col).text;
const isTo =
  (id: string, method: string) =>
  (r: StandInRequest): boolean =>
    r.method === method && r.path.startsWith(`/v4/spreadsheets/${id}`);
const sent = (which: (r: StandInRequest) => boolean): number => standIn.requests.filter(which).length;
/** The year's log, once a run or a save has made it. */
const logId = (): string => standIn.drive.files.find((f) => /^Log \d{4}$/.test(f.name))!.id;

describe("a page", () => {
  it("the months: the page gets its answer in the app's own words, and the next one has the months", SLOW, async () => {
    const app = await launch();
    standIn.hang(isTo(FINANCE, "GET"), { times: 3 });
    const failed = await app.get("/api/months");
    expect([failed.status, failed.body]).toEqual([
      502,
      expect.objectContaining({ error: expect.stringContaining("Couldn't read the sheet.") }),
    ]);
    await app.expectWell();
    await app.expectQuit();
  });

  it("the look at the lock: every one of six is answered, and the next one finds the lock free", SLOW, async () => {
    const app = await launch();
    standIn.hang(isTo(TOOL, "GET"), { times: 18 });
    const looks = await Promise.all(Array.from({ length: 6 }, () => app.get("/api/lock")));
    for (const { body } of looks) expect(body).toMatchObject({ state: "unavailable" });
    // Looks sent together may share a read of Settings, so some of the 18 can be left.
    await expect.poll(async () => (await app.get("/api/lock")).body, { timeout: 20_000 }).toEqual({ state: "free" });
    await app.expectQuit();
  });
});

describe("a save", () => {
  /** The app with its log made, by a save that went well. */
  async function saving() {
    const app = await launch();
    expect((await (await app.line(1))()).status).toBe(200);
    standIn.requests.length = 0;
    return app;
  }

  it("whose log row is never answered changes nothing, and the next save goes in", SLOW, async () => {
    const app = await saving();
    const [save, other] = [await app.line(2), await app.line(3)];
    const toLog = isTo(logId(), "POST");
    standIn.hang(toLog);
    const answers = await Promise.all([save(), other()]);
    expect(answers[0]).toMatchObject({ status: 502, body: { error: expect.stringContaining(UNREACHED) } });
    // The later one waited for the hung one, and no longer.
    expect(answers[1]!.status).toBe(200);
    expect([shows(2, CATEGORY), shows(3, CATEGORY)]).toEqual(["", "Books"]);
    // The hung one once, and what a save that goes well sends: this one more says how many.
    const both = sent(toLog);
    expect((await (await app.line(4))()).status).toBe(200);
    expect(both).toBe(1 + (sent(toLog) - both));
    await app.expectWell();
    await app.expectQuit();
  });

  it.each([
    ["never reached Google", undefined, ""],
    ["landed", "landed" as const, "Books"],
  ])("whose write %s says that part of it may be saved, and is sent once", SLOW, async (_what, after, now) => {
    const app = await saving();
    const [save, other] = [await app.line(2), await app.line(3)];
    const toFinance = isTo(FINANCE, "POST");
    standIn.hang(toFinance, { after });
    const answers = await Promise.all([save(), other()]);
    expect(answers[0]).toMatchObject({ status: 502, body: { error: `${UNREACHED} ${PARTLY_SAVED}` } });
    expect(answers[1]!.status).toBe(200);
    expect([shows(2, CATEGORY), shows(3, CATEGORY)]).toEqual([now, "Books"]);
    expect(sent(toFinance)).toBe(2);
    await app.expectWell();
    await app.expectQuit();
  });

  it("whose undo is never answered says that part of it may be saved, and is sent once", SLOW, async () => {
    const app = await saving();
    const { change } = (await (await app.line(2))()).body as { change: string };
    const undo = `/api/undo/changes/${change}`;
    const { digest } = (await app.get(undo)).body as UndoPreview;
    const toFinance = isTo(FINANCE, "POST");
    standIn.hang(toFinance, { after: "landed" });
    const before = sent(toFinance);
    expect(await app.post(undo, { digest })).toMatchObject({
      status: 502,
      body: { error: expect.stringContaining(PARTLY_SAVED) },
    });
    expect(sent(toFinance)).toBe(before + 1);
    expect(shows(2, CATEGORY)).toBe("");
    await app.expectWell();
    await app.expectQuit();
  });
});

describe("a run", () => {
  const FEE_MARKED = "N/A";
  /** The first request `which` takes after `skip` of them. */
  const after = (skip: number, which: (r: StandInRequest) => boolean) => {
    let seen = 0;
    return (r: StandInRequest): boolean => which(r) && ++seen > skip;
  };

  // `refused`: the status of a start that never became a run; the others end as a failed run.
  it.each<[string, () => { which: (r: StandInRequest) => boolean; times?: number; refused?: number }]>([
    ["who is signed in", () => ({ which: (r) => r.path === "/drive/v3/about", times: 3, refused: 502 })],
    ["the claim of the lock", () => ({ which: isTo(TOOL, "POST"), refused: 422 })],
    ["a read of the finance sheet", () => ({ which: isTo(FINANCE, "GET"), times: 3, refused: 502 })],
    ["its log's row", () => ({ which: isTo(logId(), "POST") })],
    ["its write", () => ({ which: isTo(FINANCE, "POST") })],
  ])("ends when Google never answers %s, frees the lock, and the next one goes well", SLOW, async (_what, hung) => {
    const app = await launch();
    // The log is there, as it is on all but the year's first change.
    expect((await (await app.line(2))()).status).toBe(200);
    const { which, times, refused } = hung();
    standIn.requests.length = 0;
    standIn.hang(which, { times });
    const said = expect.stringContaining(UNREACHED);
    expect(await app.run()).toMatchObject(
      refused === undefined
        ? { status: 202, body: { state: "done", outcome: "failed", message: said } }
        : { status: refused, body: { error: said } },
    );
    expect(sent(isTo(FINANCE, "POST"))).toBeLessThanOrEqual(1);
    expect(shows(1, RECEIPT)).toBe("");
    await app.expectWell();

    expect((await app.run()).body).toMatchObject({ state: "done", outcome: "finished" });
    expect(shows(1, RECEIPT)).toBe(FEE_MARKED);
    await app.expectWell();
    await app.expectQuit();
  });

  it("goes on when only a refresh of its lock is never answered", SLOW, async () => {
    const app = await launch();
    standIn.hang(after(1, isTo(TOOL, "POST")));
    expect((await app.run()).body).toMatchObject({ state: "done", outcome: "finished" });
    expect(shows(1, RECEIPT)).toBe(FEE_MARKED);
    await app.expectWell();
    await app.expectQuit();
  });
});
