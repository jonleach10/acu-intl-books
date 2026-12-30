// The app's real start (startApp, start.ts) against the Google stand-in: the real ports and sign-in from token files in
// a temp folder, the real Google wrappers through googleapis, the real loopback listener (kept, to check it listens on
// 127.0.0.1 only), and the run lock, Settings, months and runs read and written in the fakes behind the stand-in. Then
// a full run, POST /api/runs to its end, with its writes checked in the fakes. The test network guard refuses anything
// that would leave. Synthetic data only.
//
// The run is "Mark rows that need no receipt" (mark-no-receipt): the app's only kind of run today, and it writes the
// sheet needing only month tabs with bank lines, Settings, a Run lock tab and the tool spreadsheet in its folder, where
// the run's log goes. No Amazon, no Gmail.

import type { ServerType } from "@hono/node-server";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MonthsView, ReportPreview, SupportView } from "../src/app/api";
import { appPaths, installedLaunch, releaseFiles } from "../src/app/server/paths";
import { startApp } from "../src/app/server/start";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { parseConfig } from "../src/shared/config";
import { ITEM_COLUMNS, ITEMS_TAB } from "../src/shared/items/line";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { type Program, programFromConfig } from "../src/shared/program";
import { READ_BACK_MS } from "../src/shared/run-lock/lock";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB, readRecord } from "../src/shared/run-lock/record";
import type { CellInfo } from "../src/shared/sheet-cells";
import { monthTabTitle } from "../src/shared/tabs";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";
import { appDriver, launchLink } from "./helpers/app-driver";
import { waits } from "./helpers/quick-clock";
import { fillSettings, placeTestCopies } from "./helpers/settings";

/** Every server the real loopback listener starts, unchanged, kept so a test can ask where it listens. */
const listeners = vi.hoisted(() => [] as ServerType[]);
vi.mock("../src/app/server/serve", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/app/server/serve")>();
  return {
    ...actual,
    listenOnLoopback: async (...args: Parameters<typeof actual.listenOnLoopback>) => {
      const server = await actual.listenOnLoopback(...args);
      listeners.push(server);
      return server;
    },
  };
});

// Each run would wait two real seconds for the run lock. "a full run" checks that it still asks to.
vi.mock("../src/shared/clock", async (importOriginal) =>
  (await import("./helpers/quick-clock")).withQuickClock(await importOriginal()),
);

const FINANCE = "demo-test-copy";
const TOOL = "demo-tool-test";

const PROGRAM: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: FINANCE,
    toolSpreadsheetId: "demo-tool",
    testToolSpreadsheetId: TOOL,
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

/** A month tab's bank line: date, vendor, amount, Category, Details, Receipt. */
const line = (date: string, vendor: string, amount: string, category = ""): CellInfo[] =>
  [date, vendor, amount, category, "", ""].map((text) => cell(text));

let standIn: GoogleStandIn;
beforeEach(async () => {
  standIn = await startGoogleStandIn({ driveName: "Demo drive" });
  const sheets = { sheet: (id: string) => standIn.spreadsheets.sheet(id) };
  // The tool spreadsheet in its Tool folder, with Settings and a Run lock tab, as tool-setup leaves it.
  const toolFolder = standIn.drive.addPath(["2026 Demo Finances", "Demo test", "Demo tool (test copy)"]);
  await standIn.spreadsheets.sheet(TOOL).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  standIn.drive.placeSpreadsheet(toolFolder, TOOL, "Demo tool (test copy) – settings and state");
  await fillSettings(sheets, TOOL, PROGRAM);
  placeTestCopies(standIn.drive, PROGRAM, FINANCE);
  // The finance sheet's test copy: two months, a bank fee in each, and a row that needs a receipt.
  const finance = standIn.spreadsheets.sheet(FINANCE);
  await finance.addMonth("(1) January 2026", [
    line("05.01.2026", "Demo Bank", "€4.40", "Bank Fees"),
    line("06.01.2026", "Fiktiv Books", "€13.00"),
  ]);
  await finance.addMonth("(2) February 2026", [line("05.02.2026", "Demo Bank", "€4.40", "Bank Fees")]);
});
afterEach(async () => {
  expect(standIn.refused, "the stand-in refused a call").toEqual([]);
  await standIn.stop();
});

/** A sign-in in a temp folder: a made-up OAuth client and a token valid for an hour. The screens, a stub page. */
function launchFiles() {
  const dir = mkdtempSync(join(tmpdir(), "app-start-stand-in-"));
  const oauthClient = join(dir, "oauth-client.json");
  const googleToken = join(dir, "google-token.json");
  writeFileSync(oauthClient, JSON.stringify({ installed: { client_id: "stand-in", client_secret: "stand-in" } }));
  writeFileSync(
    googleToken,
    JSON.stringify({
      access_token: "stand-in",
      refresh_token: "stand-in-refresh",
      expiry_date: Date.now() + 3_600_000,
    }),
  );
  const screens = join(dir, "screens");
  mkdirSync(screens);
  writeFileSync(join(screens, "index.html"), "<!doctype html><title>Demo screens</title>");
  return {
    signIn: { oauthClient, googleToken },
    screens,
    appAmazonProfile: join(dir, "amazon"),
    workFolder: join(dir, "downloads"),
    problemReports: join(dir, "problem-reports"),
    signature: join(dir, "signature.png"),
    codeRoot: dir,
  };
}

/** Starts the real app on port 0, on the stand-in, and swaps the launch link for the cookie. */
async function launch(files = launchFiles()) {
  const log: string[] = [];
  const link = await startApp({
    program: PROGRAM,
    production: false,
    port: 0,
    ...files,
    log: (l) => void log.push(l),
    google: standIn.target,
  });
  const origin = new URL(link).origin;
  const first = await fetch(link, { redirect: "manual" });
  const cookie = first.headers.get("set-cookie")?.split(";")[0] ?? "";
  const get = (path: string) => fetch(`${origin}${path}`, { headers: { cookie } });
  const post = (path: string, body: unknown) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { link, origin, first, cookie, get, post, log };
}

/** The run lock as the tool spreadsheet holds it. */
const lockRecord = () =>
  readRecord(
    standIn.spreadsheets
      .sheet(TOOL)
      .tab(RUN_LOCK_TAB)
      .grid.map((r) => r.map((c) => c.text)),
  ).record;

describe("startApp against the Google stand-in", () => {
  it("swaps the launch link for the cookie, serves on loopback, and answers the lock, months and current run", async () => {
    const app = await launch();

    expect(app.link).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=/);
    // The server listens on 127.0.0.1 only: one on every address would answer the link just the same.
    const listening = listeners.at(-1)!.address() as AddressInfo;
    expect([listening.address, listening.port]).toEqual(["127.0.0.1", Number(new URL(app.link).port)]);
    expect(app.first.status).toBe(303);
    expect(app.cookie).toMatch(/^books-token=/);

    const lock = await app.get("/api/lock");
    expect([lock.status, await lock.json()]).toEqual([200, { state: "free" }]);

    const months = await app.get("/api/months");
    expect(months.status).toBe(200);
    const view = (await months.json()) as { sheet: string; months: { tab: string; bankLines: number }[] };
    expect(view.sheet).toBe("test copy");
    expect(view.months.map((m) => [m.tab, m.bankLines])).toEqual([
      ["(2) February 2026", 1],
      ["(1) January 2026", 2],
    ]);

    const current = await app.get("/api/runs/current");
    expect([current.status, await current.json()]).toEqual([200, null]);

    // Claude Code's real check isn't there yet, so the launch's check and Check Again both find it not installed.
    const notInstalled = {
      state: "not-installed",
      line: "Claude Code isn't installed on this Mac, so months run without Claude. Call support.",
      on: false,
    };
    expect(await (await app.get("/api/claude/status")).json()).toEqual(notInstalled);
    expect((await app.post("/api/claude/check", {})).status).toBe(202);
    await expect.poll(async () => (await app.get("/api/claude/status")).json()).toEqual(notInstalled);
    expect(standIn.requests.filter((r) => r.method !== "GET")).toEqual([]);

    const page = await app.get("/");
    expect(await page.text()).toContain("Demo screens");

    // It read Google only through the stand-in, signed in from the token file with no refresh.
    const paths = new Set(standIn.requests.map((r) => r.path));
    expect(paths).toContain(`/v4/spreadsheets/${TOOL}`);
    expect(paths).toContain(`/v4/spreadsheets/${FINANCE}`);
    expect(standIn.tokensIssued).toEqual([]);
    expect(standIn.requests.every((r) => r.token === "stand-in")).toBe(true);
  });
});

describe("a sign-in that Google withdraws while the app is open", () => {
  it("shows how to sign in again, on the months and at a click, and nothing sends the admin to support", async () => {
    const app = await launch();
    expect((await app.get("/api/months")).status).toBe(200);
    standIn.refuseAccess = true;

    const { stuck } = PROBLEM_WORDS["google-signed-out"];
    expect(stuck).toBe(
      "The app isn't signed in to Google any more. Click Quit, open ACU Int'l Books from the Dock, then sign in to Google.",
    );
    const months = await app.get("/api/months");
    expect([months.status, await months.json()]).toMatchObject([502, { error: `Couldn't read the sheet: ${stuck}` }]);
    const clicked = await app.post("/api/runs", { kind: "mark-no-receipt" });
    expect(await clicked.json()).toMatchObject({ error: stuck });
  });
});

describe("a month's bank lines on the stand-in, through the real Google wrappers", () => {
  it("asks Sheets for the list of tabs, the month's tab and the Needs attention tab if there is one, all reads", async () => {
    const DRIVE = "https://drive.google.com/file/d/demo-file-1/view";
    const receipts = [
      cell("Receipt", { chipUris: [DRIVE] }),
      cell("Receipt", { links: [DRIVE] }),
      cell("Receipt", { links: ["https://shop.example/receipts/77"] }),
      cell("N/A"),
      cell(""),
    ];
    await standIn.spreadsheets
      .sheet(FINANCE)
      .addMonth("(3) March 2026", [
        ...receipts.map((receipt) => [...line("05.03.2026", "Fiktiv Books", "€13.00", "Books").slice(0, 5), receipt]),
      ]);
    const app = await launch();
    /** Every request the answer made, by spreadsheet; a write would show its method. */
    const asked = async (path: string) => {
      const before = standIn.requests.length;
      const res = await app.get(path);
      const sent = standIn.requests.slice(before).filter((r) => r.path.startsWith("/v4/"));
      return { status: res.status, body: await res.json(), sent: sent.map((r) => `${r.method} ${r.path}`) };
    };
    const [finance, tool] = [FINANCE, TOOL].map((id) => `GET /v4/spreadsheets/${id}`) as [string, string];

    // The tool spreadsheet's tabs, Settings and list of finance sheets, then the finance sheet's tabs and its month tabs,
    // at once. The look for an import record of its own, since the tool spreadsheet has none, goes by that list of its tabs.
    const months = await asked("/api/months");
    expect([months.status, months.sent]).toEqual([200, [tool, tool, tool, finance, finance]]);

    // The real wrapper reads a chip, a link and text back as they are.
    const march = (months.body as MonthsView).months.find((m) => m.key === "2026-03")!;
    expect(march.lines.map((l) => l.receipt)).toEqual([
      { kind: "file", fileId: "demo-file-1" },
      { kind: "file", fileId: "demo-file-1" },
      { kind: "other" },
      { kind: "not-needed" },
      { kind: "none" },
    ]);

    await standIn.spreadsheets.sheet(TOOL).addTab(ITEMS_TAB, [ITEM_COLUMNS.map((c) => cell(c))]);
    const { sent } = await asked("/api/months");
    // The same, then the Needs attention tab.
    expect(sent).toEqual([tool, tool, tool, finance, finance, tool]);
    expect(app.log).toEqual([]);
  });

  it("asks two requests of a finance sheet for a whole year's months and its Cash tab", async () => {
    const finance = standIn.spreadsheets.sheet(FINANCE);
    for (let month = 3; month <= 12; month++) {
      const booked = `05.${String(month).padStart(2, "0")}.2026`;
      await finance.addMonth(monthTabTitle(2026, month), [line(booked, "Fiktiv Books", "€13.00", "Books")]);
    }
    await finance.addTab("Cash", [line("06.12.2026", "Demo Bank", "€50.00", "CASH WITHDRAW")]);
    const app = await launch();
    standIn.requests.length = 0;

    const view = (await (await app.get("/api/months")).json()) as { months: { tab: string; bankLines: number }[] };

    expect(view.months.map((m) => m.bankLines)).toEqual([...Array(11).fill(1), 2]);
    const toFinance = standIn.requests.filter((r) => r.path === `/v4/spreadsheets/${FINANCE}`);
    // The list of tabs, which also says that it has no import record of its own, then the thirteen tabs.
    expect(toFinance.map((r) => new URLSearchParams(r.query).getAll("ranges").length)).toEqual([0, 13]);
    expect(app.log).toEqual([]);
  });
});

describe("a full run on the stand-in: Mark rows that need no receipt", () => {
  it("runs to the end through POST /api/runs, marks the bank fees, logs the run and frees the lock", async () => {
    const app = await launch();
    waits.length = 0;

    const started = await app.post("/api/runs", { kind: "mark-no-receipt" });
    expect(started.status).toBe(202);
    const { runId } = (await started.json()) as { runId: string };

    // The events stream ends after `done`.
    const text = await (await app.get(`/api/runs/${runId}/events`)).text();
    const events = text
      .split("\n\n")
      .map((block) => block.split("\n").find((l) => l.startsWith("data: ")))
      .filter((l): l is string => l !== undefined)
      .map((l) => JSON.parse(l.slice("data: ".length)) as { type: string });
    expect(events).toEqual([
      { type: "step", n: 1, of: 2, name: "Marking (1) January 2026" },
      { type: "line", text: "(1) January 2026: 1 row marked" },
      { type: "step", n: 2, of: 2, name: "Marking (2) February 2026" },
      { type: "line", text: "(2) February 2026: 1 row marked" },
      { type: "done", outcome: "finished", counts: { marked: 2 } },
    ]);

    // The writes, in the fakes behind the stand-in: each bank fee marked N/A, the other row left alone.
    const finance = standIn.spreadsheets.sheet(FINANCE);
    expect(finance.cellAt("(1) January 2026", 1, 5).text).toBe("N/A");
    expect(finance.cellAt("(1) January 2026", 2, 5).text).toBe("");
    expect(finance.cellAt("(2) February 2026", 1, 5).text).toBe("N/A");

    // The run's log: a spreadsheet the run made in the Tool folder, holding the run's rows under its run ID.
    const toolFolder = await standIn.drive.parentOf(TOOL);
    const logs = standIn.drive.files.filter((f) => f.folderId === toolFolder && f.id !== TOOL);
    expect(logs).toHaveLength(1);
    const logText = standIn.spreadsheets
      .sheet(logs[0]!.id)
      .tabs.flatMap((t) => t.grid.flat().map((c) => c.text))
      .join("\n");
    expect(logText).toContain(runId);
    expect(logText).toContain("Marked 2 rows");

    // The lock was taken for the run, with its pause before the claim is read back, and is free again.
    expect(waits).toEqual([READ_BACK_MS]);
    expect(lockRecord().run).toBe("");
    expect(await (await app.get("/api/lock")).json()).toEqual({ state: "free" });
    expect(await (await app.get("/api/runs/current")).json()).toMatchObject({
      runId,
      state: "done",
      outcome: "finished",
    });
    expect(app.log).toEqual([]);
  });
});

describe("the log's list on the stand-in, through the real Google wrappers", () => {
  it("is empty before any run, then lists the run, sends Google reads only, and nothing for its changes", async () => {
    const app = await launch();
    /** A log route's answer, how many requests it made, and those that weren't reads. */
    const read = async (path: string) => {
      const before = standIn.requests.length;
      const res = await app.get(path);
      const sent = standIn.requests.slice(before);
      const writes = sent.filter((r) => r.method !== "GET");
      return { status: res.status, body: await res.json(), asked: sent.length, writes };
    };

    const empty = await read("/api/log");
    expect(empty).toEqual({
      status: 200,
      body: { state: "ready", entries: [], more: false, last: null, logUrl: null },
      asked: expect.any(Number),
      writes: [],
    });
    expect(empty.asked).toBeGreaterThan(0);
    const toolFolder = await standIn.drive.parentOf(TOOL);
    expect(standIn.drive.files.filter((f) => f.folderId === toolFolder)).toHaveLength(1); // No log made.

    const started = await app.post("/api/runs", { kind: "mark-no-receipt" });
    const { runId } = (await started.json()) as { runId: string };
    await (await app.get(`/api/runs/${runId}/events`)).text();

    const list = await read("/api/log");
    // The drive, the Tool folder, the two years' logs, this year's rows, and the lock.
    expect([list.status, list.asked, list.writes]).toEqual([200, 6, []]);
    expect(list.body).toMatchObject({
      entries: [{ id: runId, what: "Mark rows that need no receipt", ended: "Marked 2 rows", tags: ["Last Run"] }],
      logUrl: expect.stringMatching(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/.+/),
    });
    const one = await read(`/api/log/runs/${runId}`);
    expect([one.status, one.asked]).toEqual([200, 0]);
    expect((list.body as { last: unknown }).last).toEqual({
      ...(one.body as object),
      nothingAfter: 0,
      noUndo: null,
      undoStopped: null,
    });
    expect((one.body as { lines: { what: string }[] }).lines.map((l) => l.what)).toEqual([
      "Marked Demo Bank, 05.01.2026, €4.40, January as needing no receipt",
      "Marked Demo Bank, 05.02.2026, €4.40, February as needing no receipt",
    ]);
    expect(app.log).toEqual([]);
  });
});

describe("the real app on the stand-in, driven from the launch link it prints", () => {
  it("reads the launch link, previews Mark rows that need no receipt, then runs it live, with the same count", async () => {
    const link = await startApp({
      program: PROGRAM,
      production: false,
      port: 0,
      ...launchFiles(),
      log: () => undefined,
      google: standIn.target,
    });
    // The line the app prints is its link (src/app/server/index.ts): the driver reads its port and token from it.
    const launched = launchLink(`ACU Int'l Books is running on the test copy. Open:\n${link}\n`);
    expect(launched).not.toBeNull();
    const driver = appDriver(launched!);
    // The preview first: the count, and nothing marked.
    expect(await driver.run("mark-no-receipt", "preview")).toEqual({ outcome: "finished", counts: { marked: 2 } });
    expect(standIn.spreadsheets.sheet(FINANCE).cellAt("(1) January 2026", 1, 5).text).toBe("");
    // Then the run live: the same count, and the rows marked.
    expect(await driver.run("mark-no-receipt", "live")).toEqual({ outcome: "finished", counts: { marked: 2 } });
    expect(standIn.spreadsheets.sheet(FINANCE).cellAt("(1) January 2026", 1, 5).text).toBe("N/A");
  });
});

// The preview, asked for over the app's loopback address before a live run.
describe("a preview on the stand-in, then the run", () => {
  it("sends no write to the finance sheet and makes no log, and counts what the run then marks", async () => {
    const app = await launch();
    const readEvents = async (runId: string) =>
      (await (await app.get(`/api/runs/${runId}/events`)).text())
        .split("\n\n")
        .map((block) => block.split("\n").find((l) => l.startsWith("data: ")))
        .filter((l): l is string => l !== undefined)
        .map((l) => JSON.parse(l.slice("data: ".length)) as { type: string; [k: string]: unknown });
    const toolFolder = await standIn.drive.parentOf(TOOL);
    const filesInToolFolder = () => standIn.drive.files.filter((f) => f.folderId === toolFolder).length;
    const filesBefore = filesInToolFolder();

    const started = await app.post("/api/runs", { kind: "mark-no-receipt", preview: true });
    expect(started.status).toBe(202);
    const { runId } = (await started.json()) as { runId: string };
    const previewed = (await readEvents(runId)).at(-1);

    expect(previewed).toEqual({ type: "done", outcome: "finished", counts: { marked: 2 }, preview: true });
    // Every request to the finance sheet was a read; the lock was taken and released on the tool spreadsheet.
    const toFinance = standIn.requests.filter((r) => r.path.startsWith(`/v4/spreadsheets/${FINANCE}`));
    expect(toFinance.length).toBeGreaterThan(0);
    expect(toFinance.filter((r) => r.method !== "GET")).toEqual([]);
    expect(standIn.spreadsheets.sheet(FINANCE).cellAt("(1) January 2026", 1, 5).text).toBe("");
    expect(filesInToolFolder()).toBe(filesBefore); // No log made.
    expect(lockRecord().run).toBe("");

    const live = await app.post("/api/runs", { kind: "mark-no-receipt" });
    const marked = (await readEvents(((await live.json()) as { runId: string }).runId)).at(-1);

    expect(marked).toEqual({ type: "done", outcome: "finished", counts: { marked: 2 } });
    expect(standIn.spreadsheets.sheet(FINANCE).cellAt("(1) January 2026", 1, 5).text).toBe("N/A");
    // The filter above sees writes: the run's own reach the finance sheet as non-GET requests.
    const writes = standIn.requests.filter(
      (r) => r.path.startsWith(`/v4/spreadsheets/${FINANCE}`) && r.method !== "GET",
    );
    expect(writes.length).toBeGreaterThan(0);
    expect(app.log).toEqual([]);
  });
});

describe("Send to Support on the real start, with a real folder", () => {
  it("saves the report and its error's text in Google Drive too, each logged before it is made, and lists none after", async () => {
    const files = launchFiles();
    const app = await launch(files);
    // A run makes the year's log: a report never does.
    const run = (await (await app.post("/api/runs", { kind: "mark-no-receipt" })).json()) as { runId: string };
    await (await app.get(`/api/runs/${run.runId}/events`)).text();
    const shown = (await (
      await app.post("/api/problems/report/preview", { problemId: null, words: "The months look odd." })
    ).json()) as ReportPreview;
    const before = standIn.requests.length;

    const sent = await (await app.post("/api/problems/report/send", { previewId: shown.previewId })).json();

    expect(sent).toMatchObject({ saved: "drive", reportName: shown.reportName });
    const toolFolder = standIn.drive.files.find((f) => f.id === TOOL)!.folderId;
    const [folder, ...more] = standIn.drive.folders.filter((f) => f.name === "Problem reports");
    expect([folder?.parentId, more]).toEqual([toolFolder, []]);
    const id = shown.reportName.replace("Problem report ", "");
    const saved = standIn.drive.files.filter((f) => f.folderId === folder!.id);
    expect(saved.map((f) => [f.name, Buffer.from(standIn.drive.bytes.get(f.id)!).toString("utf8")])).toEqual([
      [`${id}.txt`, shown.text],
    ]);
    // The log's row, then what it names: the folder, then the report.
    const writes = standIn.requests.slice(before).filter((r) => r.method !== "GET");
    expect(writes.map((r) => (r.path.startsWith("/v4/spreadsheets/") ? "log" : "drive"))).toEqual([
      "log",
      "drive",
      "log",
      "drive",
    ]);
    expect(lockRecord().run).toBe("");
    expect(statSync(join(files.problemReports, `${id}-sent.txt`)).mode & 0o777).toBe(0o600);

    const again = await launch(files);
    expect(await (await again.get("/api/support")).json()).toMatchObject({ unsent: [], sendAgain: true });
  });

  it("with no log yet keeps the report and its error's text 0600, sends Google nothing but reads, and lists the report after a restart", async () => {
    const files = launchFiles();
    const app = await launch(files);
    // A start the tool spreadsheet refuses: it has no Run lock tab.
    const tool = standIn.spreadsheets.sheet(TOOL);
    tool.tabs = tool.tabs.filter((t) => t.title !== RUN_LOCK_TAB);
    expect((await app.post("/api/runs", { kind: "mark-no-receipt" })).status).toBe(422);
    const before = (await (await app.get("/api/support")).json()) as SupportView;
    expect(before).toMatchObject({ email: "support@example.org", problemId: expect.any(String), unsent: [] });
    expect(existsSync(files.problemReports)).toBe(false);

    const shown = (await (
      await app.post("/api/problems/report/preview", { problemId: before.problemId, words: "It didn't start." })
    ).json()) as ReportPreview;
    const res = await app.post("/api/problems/report/send", { previewId: shown.previewId });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      saved: "mac-only",
      sendAgain: true,
      reportName: shown.reportName,
      message: "The report is saved on this Mac. Send it again after the next run, which makes this year's log.",
    });
    const id = shown.reportName.replace("Problem report ", "");
    const kept = [`${id}-error.txt`, `${id}-tool.txt`, `${id}.txt`];
    expect(readdirSync(files.problemReports).sort()).toEqual(kept);
    for (const name of kept) expect(statSync(join(files.problemReports, name)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(files.problemReports, `${id}.txt`), "utf8")).toBe(shown.text);
    // The error's own words, its place on this Mac with them, are in its own file alone.
    const error = readFileSync(join(files.problemReports, `${id}-error.txt`), "utf8");
    const words = error.split("\n").find((l) => l.startsWith("Error: "))!;
    expect(words.length).toBeGreaterThan("Error: ".length);
    expect(shown.text).not.toContain(words);
    expect(standIn.requests.filter((r) => r.method !== "GET")).toEqual([]);
    // The refused start's own line, and why the report isn't in Drive.
    expect(app.log).toEqual([
      expect.stringMatching(/^POST \/api\/runs: /),
      "Problem report not saved in Google Drive: NoLogYetError",
    ]);

    const again = await launch(files);
    expect(await (await again.get("/api/support")).json()).toMatchObject({ unsent: [shown.reportName] });
  });
});

describe("the installed app's launch on the stand-in", () => {
  // As main.ts lays it out (paths.ts): the screens and the OAuth client in the release, the token in the data folder,
  // and the launcher's run/server.json written once the server listens.
  it("starts from the paths in the app's home, writes server.json 0600 with its link, and answers from the fakes", async () => {
    const home = mkdtempSync(join(tmpdir(), "app-home-"));
    const paths = appPaths(home);
    const release = releaseFiles(paths.release("0.1.0"));
    const made = launchFiles();
    mkdirSync(release.screens, { recursive: true });
    writeFileSync(join(release.screens, "index.html"), "<!doctype html><title>Demo screens</title>");
    writeFileSync(release.oauthClient, readFileSync(made.signIn.oauthClient));
    mkdirSync(paths.data.dir, { recursive: true });
    writeFileSync(paths.data.googleToken, readFileSync(made.signIn.googleToken));
    mkdirSync(paths.run.dir, { recursive: true });
    const launched = installedLaunch({ home, release: release.dir, exists: existsSync });
    if (!launched.ok) throw new Error(launched.problem);

    const link = await startApp({
      program: PROGRAM,
      production: false,
      port: 0,
      screens: launched.screens,
      signIn: launched.signIn,
      appAmazonProfile: launched.appAmazonProfile,
      workFolder: launched.workFolder,
      problemReports: launched.problemReports,
      signature: launched.signature,
      codeRoot: launched.codeRoot,
      log: () => {},
      installed: {
        serverJson: paths.run.serverJson,
        updateJson: paths.run.updateJson,
        changesJson: release.changesJson,
      },
      google: standIn.target,
    });

    const written = JSON.parse(readFileSync(paths.run.serverJson, "utf8")) as {
      port: number;
      url: string;
      pid: number;
    };
    expect(written).toMatchObject({ url: link, pid: process.pid, port: Number(new URL(link).port) });
    expect(statSync(paths.run.serverJson).mode & 0o777).toBe(0o600);
    expect(dirname(launched.signIn.googleToken)).toBe(paths.data.dir);
    const first = await fetch(link, { redirect: "manual" });
    const cookie = first.headers.get("set-cookie")?.split(";")[0] ?? "";
    const lock = await fetch(`${new URL(link).origin}/api/lock`, { headers: { cookie } });
    expect(await lock.json()).toEqual({ state: "free" });
  });
});
