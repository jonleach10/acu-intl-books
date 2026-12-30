// Send to Support and Send Again when the app is given a way to Google Drive (report-drive.ts), through the app's HTTP API
// on the fakes: what lands in the Tool folder and in the log, what the admin is told when it doesn't, and that a report
// gets there once. The last test here lists every file that can reach it. Synthetic data: demo people, Macs, IDs and
// DE00 IBANs.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LogEntryView, LogRunView, ReportPreview, ReportSent, SupportView } from "../src/app/api";
import type { AppOptions } from "../src/app/server/app";
import { QUIT_WHILE_SAVING } from "../src/app/server/lifetime";
import {
  AFTER_NEXT_RUN,
  AGAIN_OR_CALL,
  IN_A_MINUTE,
  REPORTS_FOLDER,
  reportsInDrive,
  STUCK_AFTER_MS,
  TOO_SLOW,
  WAIT_FOR_DRIVE_MS,
  WHEN_ONLINE,
} from "../src/app/server/report-drive";
import type { AppHono } from "../src/app/server/routes";
import { SEND_AGAIN_BODY, SEND_WAITS_FOR_ACCOUNT_MS, WAIT_FOR_SETTINGS_MS } from "../src/app/server/routes/problems";
import { SETTINGS_WAIT_MS } from "../src/app/server/routes/settings";
import {
  IN_DRIVE,
  IN_DRIVE_NO_DRAFT,
  IN_DRIVE_WITH_DRAFT,
  NOT_FOR_DRIVE,
  ON_THIS_MAC,
  REPORT_GONE,
  UNREADABLE,
} from "../src/app/server/send-report";
import { NOT_ON_THIS_DRIVE } from "../src/app/server/tool-drive";
import { googleDown } from "../src/sandbox/fakes/google-down";
import type { FakePorts } from "../src/sandbox/fakes/ports";
import { FakeReportFiles } from "../src/sandbox/fakes/report-files";
import { FakeSetup } from "../src/sandbox/fakes/setup";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { buildLogRow, LOG_COLUMNS, LOG_TAB } from "../src/shared/log/format";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { REPORT_SENT_WHY } from "../src/shared/problem-report/report";
import { launchFromDataFolder } from "../src/shared/program";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { REPORT_STAYS } from "../src/shared/undo/history";
import {
  buildApp,
  demoFakes,
  events,
  FINANCE,
  gate,
  get,
  line,
  plantSupportRun,
  post,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { logRows } from "./helpers/log-rows";
import { fillSettings } from "./helpers/settings";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const IBAN = "DE00 1234 5678 9012 3456 78";
/** What the made-up failure says: values a report must never hold. */
const SECRETS = ["Erika Example", "Example Vendor", "€12.34", "/Users/erika-example/receipt.pdf", "CanaryErrorWords"];
const SAID = `${SECRETS.join(" ")} from ${IBAN}`;

const OFFLINE = `${ON_THIS_MAC} ${WHEN_ONLINE}`;

/** The demo's fakes with the year's log, which a run made in January. */
function withYearsLog(): ReturnType<typeof demoFakes> {
  const on = demoFakes();
  addYearsLog(on.fakes, on.toolFolder, "log-2026");
  return on;
}

function addYearsLog(fakes: FakePorts, toolFolder: string, id: string): void {
  fakes.drive.placeSpreadsheet(toolFolder, id, "Log 2026");
  const made = buildLogRow({
    time: new Date("2026-01-02T09:00:00.000Z"),
    offsetMinutes: 60,
    run: "20260102-100000-aaaaaa",
    person: "Support S (support@example.org)",
    why: "The first change of 2026 starts its log",
    change: "",
    kind: "log made",
    where: "Drive",
    via: "CLI fill-categories",
    version: "0.1.0",
  });
  void fakes.sheet(id).addTab(
    LOG_TAB,
    [[...LOG_COLUMNS], made].map((row) => row.map((text) => cell(text))),
  );
}

const OTHER_TOOL = "demo-other-tool-spreadsheet";

/** Another program's tool spreadsheet beside the demo's, set up and with a log of its own. */
function withOtherTool(): ReturnType<typeof demoFakes> {
  const on = withYearsLog();
  const { fakes } = on;
  const folder = fakes.drive.addPath(["Other tool (test copy)"]);
  fakes.drive.placeSpreadsheet(folder, OTHER_TOOL, "Other tool (test copy) – settings and state");
  void fakes.sheet(OTHER_TOOL).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  void fillSettings(fakes, OTHER_TOOL, PROGRAM);
  addYearsLog(fakes, folder, "other-log-2026");
  return on;
}

/** The app with a way to Drive, on fakes of its own unless given another app's. */
function build(opts: Partial<AppOptions> & { on?: ReturnType<typeof demoFakes>; files?: FakeReportFiles } = {}) {
  const { files = new FakeReportFiles(), on = withYearsLog(), ...app } = opts;
  const built = buildApp({ reportFiles: files, reportsInDrive, on, ...app });
  return { ...built, files, on };
}
type Built = ReturnType<typeof build>;

async function preview(app: AppHono, problemId: string | null, words = "Words."): Promise<ReportPreview> {
  const res = await post(app, "/api/problems/report/preview", { problemId, words });
  expect(res.status).toBe(200);
  return (await res.json()) as ReportPreview;
}

/** Previews a report on an error with real values in its text. */
const previewError = ({ app, ctx }: Built, words = ""): Promise<ReportPreview> =>
  preview(app, ctx.problems.recordError(new Error(SAID), { source: "months" }).id, words);

async function answer(res: Response): Promise<ReportSent> {
  expect(res.status).toBe(200);
  return (await res.json()) as ReportSent;
}
const send = async (app: AppHono, shown: ReportPreview): Promise<ReportSent> =>
  answer(await post(app, "/api/problems/report/send", { previewId: shown.previewId }));
const again = (app: AppHono, reportName: unknown): Promise<Response> =>
  post(app, "/api/problems/report/send-again", { reportName });
const sentAgain = async (app: AppHono, shown: ReportPreview): Promise<ReportSent> =>
  answer(await again(app, shown.reportName));
const unsent = async (app: AppHono): Promise<string[]> =>
  ((await (await get(app, "/api/support")).json()) as SupportView).unsent;

const idOf = (report: { reportName: string }): string => report.reportName.replace("Problem report ", "");
const reportFolders = ({ fakes }: Built) => fakes.drive.folders.filter((f) => f.name === REPORTS_FOLDER);

/** The files in every Problem reports folder, by name, with their text. */
function inDrive(built: Built): [string, string][] {
  const folders = reportFolders(built).map((f) => f.id);
  return built.fakes.drive.files
    .filter((f) => folders.includes(f.folderId))
    .map((f) => [f.name, Buffer.from(built.fakes.drive.bytes.get(f.id)!).toString("utf8")]);
}

const rows = (built: Built) => logRows(built.fakes, built.toolFolder);
const kinds = async (built: Built) => (await rows(built)).map((r) => r.Kind);

/** Has a Drive call do its work and then lose the answer, once. */
function loseAnswer(fakes: FakePorts, method: "upload" | "createFolder", nth = 1): void {
  const real = fakes.drive[method].bind(fakes.drive) as (...args: unknown[]) => Promise<unknown>;
  let calls = 0;
  (fakes.drive as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
    const made = await real(...args);
    if (++calls === nth) throw googleDown("demo");
    return made;
  };
}

/** Nothing at Google can be reached until the function it gives is called. */
function goOffline(fakes: FakePorts): () => void {
  const { openSheets, openDrive, whoAmI } = fakes;
  const down = () => Promise.reject(googleDown(TOOL));
  Object.assign(fakes, { openSheets: down, openDrive: down, whoAmI: down });
  return () => void Object.assign(fakes, { openSheets, openDrive, whoAmI });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Send to Support, with a way to Drive", () => {
  it("makes the folder in the Tool folder and saves the previewed text there, byte for byte", async () => {
    const built = build();
    const shown = await preview(built.app, null, "The months look odd. Größe, €, 🙂");

    const sent = await send(built.app, shown);

    expect(sent).toEqual({
      saved: "drive",
      reportName: shown.reportName,
      draft: expect.stringMatching(/^mailto:support@example\.org\?/),
      message: IN_DRIVE_WITH_DRAFT,
    });
    expect(IN_DRIVE_WITH_DRAFT).toContain("The report is saved for support in Google Drive.");
    expect(reportFolders(built)).toEqual([expect.objectContaining({ parentId: built.toolFolder })]);
    expect(inDrive(built)).toEqual([[`${idOf(shown)}.txt`, shown.text]]);
    expect(built.files.files.get(`${idOf(shown)}.txt`)).toBe(shown.text);
    expect(await unsent(built.app)).toEqual([]);
    expect(built.served).toEqual([]);
  });

  it("uses that folder for every later report", async () => {
    const built = build();
    for (const words of ["First.", "Second."]) await send(built.app, await preview(built.app, null, words));

    expect(reportFolders(built)).toHaveLength(1);
    expect(inDrive(built)).toHaveLength(2);
    expect((await kinds(built)).filter((k) => k === "folder made")).toHaveLength(1);
  });

  it("saves the error's own words beside it, bank details out, which the report names and the draft doesn't", async () => {
    const built = build();
    const shown = await previewError(built);
    const error = `${idOf(shown)}-error.txt`;

    const sent = await send(built.app, shown);

    expect(shown.text).toContain(`\nError text: beside this report, ${error}\n`);
    const files = inDrive(built);
    // The error's file first: a report that is there never names one that isn't.
    expect(files.map(([name]) => name)).toEqual([error, `${idOf(shown)}.txt`]);
    for (const value of SECRETS) expect(files[0]![1]).toContain(value);
    expect(files[0]![1]).not.toMatch(/DE00|1234 5678/);
    expect(files[1]![1]).toBe(shown.text);
    const draft = decodeURIComponent(sent.draft!);
    expect(draft).toContain("The report is in Google Drive, in the Tool folder's Problem reports folder.");
    expect(draft).not.toMatch(/error\.txt|Mac/);
  });

  it("logs the folder and each file before it is made, as one change by the app under the send's own ID", async () => {
    const built = build();
    const { drive } = built.fakes;
    const before: unknown[] = [];
    for (const method of ["createFolder", "upload"] as const) {
      const real = drive[method].bind(drive) as (...args: unknown[]) => Promise<unknown>;
      (drive as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
        before.push([method, (await kinds(built)).filter((k) => k !== "log made").length]);
        return real(...args);
      };
    }
    const shown = await previewError(built);

    await send(built.app, shown);

    expect(before).toEqual([
      ["createFolder", 1],
      ["upload", 2],
      ["upload", 3],
    ]);
    const logged = (await rows(built)).filter((r) => r.Kind !== "log made");
    expect(logged.map((r) => r.Kind)).toEqual(["folder made", "file uploaded", "file uploaded"]);
    const run = logged[0]!.Run!;
    expect(run).not.toBe(idOf(shown));
    for (const row of logged)
      expect(row).toMatchObject({ Run: run, Change: `${run}-1`, Via: "app", Where: "Drive", Why: REPORT_SENT_WHY });
    // The report's name is whole, so support can find its rows.
    expect(logged.map((r) => r.What!.replace(/ \([^()]+\)$/, ""))).toEqual([
      REPORTS_FOLDER,
      `${idOf(shown)}-error.txt`,
      `${idOf(shown)}.txt`,
    ]);
    const action = (await readLog(built.fakes, built.toolFolder)).runs.at(-1);
    expect(action).toMatchObject({ kind: "single action", started: null, finished: null });
  });

  it("is one line in Run History that names the report's file, and offers no undo", async () => {
    const built = build();
    const shown = await previewError(built);
    await send(built.app, shown);

    const { entries } = (await (await get(built.app, "/api/log")).json()) as { entries: LogEntryView[] };
    const [entry] = entries;
    const { lines } = (await (await get(built.app, `/api/log/runs/${entry!.id}`)).json()) as LogRunView;

    const what = `Added ${idOf(shown)}-error.txt to ${REPORTS_FOLDER}`;
    expect(entry).toMatchObject({ kind: "change", what });
    expect(lines).toMatchObject([{ kind: "change", what, noUndo: REPORT_STAYS }]);
  });

  it("says what to do instead of a draft when Settings give no address for support", async () => {
    const built = build();
    setting(built, "Support email", "");

    expect(await send(built.app, await preview(built.app, null))).toMatchObject({
      saved: "drive",
      draft: null,
      message: IN_DRIVE_NO_DRAFT,
    });
  });

  it("keeps one report when it is pressed twice at once", async () => {
    const built = build();
    const shown = await previewError(built);

    const both = await Promise.all([send(built.app, shown), send(built.app, shown)]);

    expect(both.map((s) => s.saved)).toEqual(["drive", "drive"]);
    expect(inDrive(built)).toHaveLength(2);
    expect(reportFolders(built)).toHaveLength(1);
  });

  it("keeps Quit waiting until it is done", async () => {
    const built = build();
    const shown = await preview(built.app, null);
    const reached = gate();
    const { open, opened } = gate();
    const upload = built.fakes.drive.upload.bind(built.fakes.drive);
    built.fakes.drive.upload = async (opts) => {
      reached.open();
      await opened;
      return upload(opts);
    };
    const sending = send(built.app, shown);
    await reached.opened;

    expect(built.ctx.lifetime.quit()).toEqual({ status: 409, error: QUIT_WHILE_SAVING });
    open();
    await sending;
    expect(built.ctx.lifetime.quit()).toEqual({ status: 202 });
  });
});

function setting({ fakes }: Built, name: string, value: string): void {
  fakes
    .sheet(TOOL)
    .tab("Settings")
    .grid.find((r) => r[0]!.text === name)![1] = cell(value);
}

describe("when it can't be saved in Drive", () => {
  const down = async (): Promise<never> => {
    throw googleDown(TOOL);
  };
  const broken = async (): Promise<never> => {
    throw new Error(SAID);
  };
  const denied = async (): Promise<never> => {
    throw Object.assign(new Error(SAID), { status: 403 });
  };
  const busy = async (): Promise<never> => {
    throw Object.assign(new Error(SAID), { status: 429 });
  };
  const logDown = ({ fakes, toolFolder }: Built): void => {
    const log = fakes.drive.files.find((f) => f.folderId === toolFolder && f.name === "Log 2026")!;
    fakes.sheet(log.id).throwOnBatch = googleDown(log.id);
  };

  it.each<[string, (built: Built) => void, string]>([
    ["Google can't be reached at all", (b) => void goOffline(b.fakes), WHEN_ONLINE],
    ["the log can't be added to", logDown, WHEN_ONLINE],
    ["Drive can't be reached", (b) => void (b.fakes.openDrive = down), WHEN_ONLINE],
    ["the folder can't be made", (b) => void (b.fakes.drive.createFolder = down), WHEN_ONLINE],
    ["the file can't be uploaded", (b) => void (b.fakes.drive.upload = down), WHEN_ONLINE],
    ["Google wants the app to slow down", (b) => void (b.fakes.drive.upload = busy), IN_A_MINUTE],
    ["this account can't open the folder", (b) => void (b.fakes.drive.findFolders = denied), AGAIN_OR_CALL],
    ["Google doesn't say who is signed in", (b) => void (b.fakes.whoAmI = broken), AGAIN_OR_CALL],
    [
      "the year has two logs",
      (b) => b.fakes.drive.placeSpreadsheet(b.toolFolder, "second-log", "Log 2026"),
      AGAIN_OR_CALL,
    ],
  ])("because %s: says so, lists it and leaves nothing half known", async (_what, fail, next) => {
    const built = build();
    await send(built.app, await preview(built.app, null, "Went well."));
    built.fakes.drive.folders = built.fakes.drive.folders.filter((f) => f.name !== REPORTS_FOLDER);
    const shown = await previewError(built);
    fail(built);

    const sent = await send(built.app, shown);

    expect(sent).toMatchObject({ saved: "mac-only", sendAgain: true, reportName: shown.reportName });
    expect(sent.message.startsWith(ON_THIS_MAC)).toBe(true);
    expect(sent.message.endsWith(next)).toBe(true);
    if (next === WHEN_ONLINE)
      expect(sent.message).toBe("The report is saved on this Mac. Send it again when you're online.");
    expect(decodeURIComponent(sent.draft!)).toContain("The report is on my Mac only");
    expect(await unsent(built.app)).toEqual([shown.reportName]);
    expect(inDrive(built).map(([name]) => name)).not.toContain(`${idOf(shown)}.txt`);
    // Neither the answer nor support's log repeats Google's words, or what it was asked for.
    const said = JSON.stringify([sent, built.served]);
    for (const value of [...SECRETS, TOOL, "googleapis"]) expect(said).not.toContain(value);
    expect(built.served).toEqual([expect.stringMatching(/^Problem report not saved in Google Drive: /)]);
  });

  it("doesn't say in Run History that the report is in Google Drive: its row is logged before the upload that failed", async () => {
    const built = build();
    built.fakes.drive.upload = down;
    await send(built.app, await preview(built.app, null));

    const { entries } = (await (await get(built.app, "/api/log")).json()) as { entries: LogEntryView[] };
    const { lines } = (await (await get(built.app, `/api/log/runs/${entries[0]!.id}`)).json()) as LogRunView;

    expect(lines).toMatchObject([{ kind: "change", noUndo: REPORT_STAYS }]);
    expect(JSON.stringify(lines)).not.toContain("in Google Drive");
  });

  it("tries nothing again by itself: not later, not on a read", async () => {
    const built = build();
    const upload = vi.fn(down);
    built.fakes.drive.upload = upload;
    await send(built.app, await preview(built.app, null));
    const logged = (await rows(built)).length;

    for (const path of ["/api/support", "/api/lock", "/api/months"]) await get(built.app, path);

    expect(upload).toHaveBeenCalledTimes(1);
    expect(await rows(built)).toHaveLength(logged);
  });

  it("answers in time when Google never does, and writes nothing once it has", async () => {
    const built = build();
    await get(built.app, "/api/months");
    const shown = await previewError(built);
    const { open, opened } = gate();
    const reached = gate();
    const makeFolder = built.fakes.drive.createFolder.bind(built.fakes.drive);
    built.fakes.drive.createFolder = async (...args) => {
      reached.open();
      await opened;
      return makeFolder(...args);
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const sending = send(built.app, shown);
    await reached.opened;
    await vi.advanceTimersByTimeAsync(WAIT_FOR_DRIVE_MS);
    const sent = await sending;
    vi.useRealTimers();
    open();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(sent).toMatchObject({ saved: "mac-only", message: `${ON_THIS_MAC} ${TOO_SLOW} ${IN_A_MINUTE}` });
    expect(inDrive(built)).toEqual([]);
    expect((await kinds(built)).filter((k) => k === "file uploaded")).toEqual([]);
    // The folder it was waiting for is the one Send Again uses.
    expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "drive" });
    expect(reportFolders(built)).toHaveLength(1);
  });

  /** Moves the page's and the app's timers on, a second at a time, so each one set on the way counts. */
  const pass = async (ms: number): Promise<void> => {
    for (let left = ms; left > 0; left -= 1_000) await vi.advanceTimersByTimeAsync(1_000);
  };
  /** Has the first upload wait until the function it gives is called; every other goes through. */
  const holdFirstUpload = ({ drive }: FakePorts): { land: () => void; reached: Promise<void> } => {
    const upload = drive.upload.bind(drive);
    const [reached, landing] = [gate(), gate()];
    let first = true;
    drive.upload = async (opts) => {
      if (first) {
        first = false;
        reached.open();
        await landing.opened;
      }
      return upload(opts);
    };
    return { land: landing.open, reached: reached.opened };
  };

  it("waits a minute for a send Google never answers, then sends the next, and a late upload makes no second file", async () => {
    const built = build();
    const shown = await preview(built.app, null);
    const other = await preview(built.app, null, "Another.");
    const { land, reached } = holdFirstUpload(built.fakes);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const first = send(built.app, shown);
    await reached;
    await pass(WAIT_FOR_DRIVE_MS);
    expect(await first).toMatchObject({ saved: "mac-only" });

    // The first may still land, so nothing goes past it yet.
    const early = sentAgain(built.app, shown);
    await pass(WAIT_FOR_DRIVE_MS + 5_000);
    expect(await early).toMatchObject({ saved: "mac-only", message: `${ON_THIS_MAC} ${TOO_SLOW} ${IN_A_MINUTE}` });
    expect(inDrive(built)).toEqual([]);

    await pass(STUCK_AFTER_MS);
    expect(await send(built.app, other)).toMatchObject({ saved: "drive" });
    expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "drive" });
    land();
    await pass(1_000);

    const names = [other, shown].map((s) => `${idOf(s)}.txt`);
    expect(inDrive(built).map(([name]) => name)).toEqual(names);
  });

  it("keeps Quit waiting while a write is on its way after the answer, and no longer than a minute", async () => {
    for (const lands of [true, false]) {
      const built = build();
      const shown = await preview(built.app, null);
      const { land, reached } = holdFirstUpload(built.fakes);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const sending = send(built.app, shown);
      await reached;
      await pass(WAIT_FOR_DRIVE_MS);
      expect(await sending).toMatchObject({ saved: "mac-only" });

      expect(built.ctx.lifetime.quit()).toEqual({ status: 409, error: QUIT_WHILE_SAVING });
      if (lands) land();
      await pass(lands ? 1_000 : STUCK_AFTER_MS);
      expect(built.ctx.lifetime.quit()).toEqual({ status: 202 });
      // It did land, though the admin was told no: Send Again finds it.
      expect(inDrive(built)).toHaveLength(lands ? 1 : 0);
      vi.useRealTimers();
    }
  });

  it.each(["upload", "createFolder"] as const)(
    "makes no second one when what landed (%s) isn't in Drive's list yet",
    async (method) => {
      const built = build();
      loseAnswer(built.fakes, method);
      const shown = await preview(built.app, null);
      await send(built.app, shown);
      const { drive } = built.fakes;
      const { listFileNames, findFolders } = drive;
      if (method === "upload") drive.listFileNames = async () => [];
      else drive.findFolders = async () => [];

      expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "drive" });

      Object.assign(drive, { listFileNames, findFolders });
      expect([reportFolders(built).length, inDrive(built).length]).toEqual([1, 1]);
    },
  );

  it.each([
    ["the folder", 0],
    ["a file, in a folder that is there", 1],
  ])(
    "isn't fooled by a 409 of the log's own for %s: nothing without its row, and no report called saved",
    async (_what, folders) => {
      const built = build();
      if (folders === 1) await send(built.app, await preview(built.app, null, "Makes the folder."));
      const before = inDrive(built).length;
      const log = built.fakes.sheet("log-2026");
      log.throwOnBatch = Object.assign(new Error("The operation was aborted."), { status: 409 });
      const shown = await previewError(built);

      expect(await send(built.app, shown)).toMatchObject({ saved: "mac-only", sendAgain: true });

      expect([reportFolders(built).length, inDrive(built).length]).toEqual([folders, before]);
      expect(await unsent(built.app)).toEqual([shown.reportName]);
      log.throwOnBatch = null;
      expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "drive" });
      expect(inDrive(built)).toHaveLength(before + 2);
    },
  );

  it.each<[string, (built: Built, id: string) => void]>([
    ["is in the trash", ({ fakes }, id) => void fakes.drive.trash.add(id)],
    ["is in a folder in the trash", (b) => void b.fakes.drive.trash.add(reportFolders(b)[0]!.id)],
    [
      "was renamed",
      ({ fakes }, id) =>
        void Object.assign(
          fakes.drive.files.find((f) => f.id === id)!,
          { name: "Kept.txt" },
        ),
    ],
    [
      "was moved",
      ({ fakes }, id) => {
        const elsewhere = fakes.drive.addPath(["Elsewhere"]);
        Object.assign(
          fakes.drive.files.find((f) => f.id === id)!,
          { folderId: elsewhere, parents: [elsewhere] },
        );
      },
    ],
  ])(
    "doesn't call a report saved when what an earlier try made %s, and the press after makes a new one",
    async (_what, change) => {
      const built = build();
      loseAnswer(built.fakes, "upload");
      const shown = await preview(built.app, null);
      await send(built.app, shown);
      const landed = built.fakes.drive.files.find((f) => f.name === `${idOf(shown)}.txt`)!.id;
      change(built, landed);

      expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "mac-only", sendAgain: true });
      expect(await unsent(built.app)).toEqual([shown.reportName]);
      expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "drive" });

      const { drive } = built.fakes;
      const [folder] = await drive.findFolders(built.toolFolder, REPORTS_FOLDER);
      expect(await drive.listFileNames(folder!)).toContain(`${idOf(shown)}.txt`);
    },
  );

  it("keeps the ID while Drive can't say what became of the earlier try", async () => {
    const built = build();
    loseAnswer(built.fakes, "upload");
    const shown = await preview(built.app, null);
    await send(built.app, shown);
    const { drive } = built.fakes;
    const { listFileNames, getFile } = drive;
    const landed = drive.files.find((f) => f.name === `${idOf(shown)}.txt`)!.id;
    // Only the file: the write path reads the folder's name before it, for the log's row.
    const cantSay = (id: string) => (id === landed ? down() : getFile.call(drive, id));
    Object.assign(drive, { listFileNames: async () => [], getFile: cantSay });

    expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "mac-only", message: OFFLINE });
    drive.getFile = getFile;
    expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "drive" });

    drive.listFileNames = listFileNames;
    expect(inDrive(built)).toHaveLength(1);
  });

  it("makes a new folder at once when Drive had listed the one that is in the trash now", async () => {
    const built = build();
    for (const words of ["Makes the folder.", "Finds it."])
      await send(built.app, await preview(built.app, null, words));
    built.fakes.drive.trash.add(reportFolders(built)[0]!.id);
    const shown = await preview(built.app, null);

    expect(await send(built.app, shown)).toMatchObject({ saved: "drive" });

    const [folder, ...more] = await built.fakes.drive.findFolders(built.toolFolder, REPORTS_FOLDER);
    expect(more).toEqual([]);
    expect(await built.fakes.drive.listFileNames(folder!)).toEqual([`${idOf(shown)}.txt`]);
  });

  it.each(["folder", "file"])(
    "makes nothing of a %s whose new ID comes only after a later send was let past it",
    async (which) => {
      const built = build();
      if (which === "file") await send(built.app, await preview(built.app, null, "Makes the folder."));
      const before = inDrive(built).length;
      const shown = await preview(built.app, null);
      const { drive } = built.fakes;
      const generateIds = drive.generateIds.bind(drive);
      const [reached, late] = [gate(), gate()];
      let first = true;
      drive.generateIds = async (count) => {
        if (first) {
          first = false;
          reached.open();
          await late.opened;
        }
        return generateIds(count);
      };
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const sending = send(built.app, shown);
      await reached.opened;
      await pass(WAIT_FOR_DRIVE_MS);
      expect(await sending).toMatchObject({ saved: "mac-only" });
      await pass(STUCK_AFTER_MS);
      expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "drive" });

      late.open();
      await pass(1_000);

      expect([reportFolders(built).length, inDrive(built).length - before]).toEqual([1, 1]);
    },
  );

  it("doesn't go by an earlier read of Settings when they can't be read just now", async () => {
    const built = build();
    const { openSheets } = built.fakes;
    await get(built.app, "/api/months");
    const shown = await preview(built.app, null);
    built.fakes.openSheets = (target) => (target.id === TOOL ? new Promise(() => undefined) : openSheets(target));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const sending = send(built.app, shown);
    await pass(WAIT_FOR_SETTINGS_MS + 1_000);

    expect(await sending).toMatchObject({ saved: "mac-only", message: expect.stringContaining(TOO_SLOW) });
    expect(reportFolders(built)).toEqual([]);
  });

  it("signs in again for the next request, and not after a send that went well", async () => {
    const on = withYearsLog();
    const ports = vi.fn(() => on.fakes);
    const built = build({ on, ports });
    const madeAgain = async (): Promise<number> => {
      await send(built.app, await preview(built.app, null));
      const before = ports.mock.calls.length;
      built.ctx.portsFor(built.ctx.settings.latest());
      return ports.mock.calls.length - before;
    };

    const good = await madeAgain();
    on.fakes.drive.upload = down;
    expect([good, await madeAgain()]).toEqual([0, 1]);
  });

  it("answers when neither the account, Settings nor Drive ever do", async () => {
    const built = build();
    const shown = await preview(built.app, null);
    const never = () => new Promise<never>(() => undefined);
    Object.assign(built.fakes, { whoAmI: never, openSheets: never, openDrive: never });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const sending = send(built.app, shown);
    await vi.advanceTimersByTimeAsync(SEND_WAITS_FOR_ACCOUNT_MS);
    await vi.advanceTimersByTimeAsync(WAIT_FOR_SETTINGS_MS);
    await vi.advanceTimersByTimeAsync(WAIT_FOR_DRIVE_MS);

    expect(await sending).toMatchObject({ saved: "mac-only", sendAgain: true });
  });
});

describe("while something else is wrong", () => {
  it("works while a run holds the lock, and leaves the lock alone", async () => {
    const built = build();
    plantSupportRun(built.fakes);
    const lock = structuredClone(built.fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid);

    expect(await send(built.app, await preview(built.app, null))).toMatchObject({ saved: "drive" });

    expect(built.fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid).toEqual(lock);
  });

  it.each([
    ["with the lock free", () => {}],
    ["while a run holds the lock", plantSupportRun],
  ])("never makes the year's log, %s: with two, no run could start", async (_what, before) => {
    const built = build({ on: demoFakes() });
    before(built.fakes);

    const sent = await send(built.app, await preview(built.app, null));

    expect(sent).toMatchObject({ saved: "mac-only", sendAgain: true });
    expect(sent.message).toBe(
      "The report is saved on this Mac. Send it again after the next run, which makes this year's log.",
    );
    expect(built.fakes.drive.files.map((f) => f.id)).toEqual([TOOL, FINANCE]);
    expect(reportFolders(built)).toEqual([]);
  });

  it("doesn't promise that a run makes the log when its file holds something else, and leaves that alone", async () => {
    const built = build({ on: demoFakes() });
    built.fakes.drive.placeSpreadsheet(built.toolFolder, "notes", "Log 2026");
    await built.fakes.sheet("notes").addTab("Notes", [[cell("Somebody's own")]]);

    const sent = await send(built.app, await preview(built.app, null));

    expect(sent.message).toBe(
      `${ON_THIS_MAC} The file named "Log 2026" in the Tool folder isn't a log. ${AGAIN_OR_CALL}`,
    );
    expect(built.fakes.sheet("notes").titles()).toEqual(["Notes"]);
    expect(reportFolders(built)).toEqual([]);
  });

  it("makes no log when the year turns part-way, and goes on in the new year's once a run has made it", async () => {
    const built = build();
    const { drive, clock } = built.fakes;
    const makeFolder = drive.createFolder.bind(drive);
    drive.createFolder = async (...args) => {
      const id = await makeFolder(...args);
      await clock.advance(90 * 86_400_000);
      return id;
    };
    const shown = await preview(built.app, null);

    const sent = await send(built.app, shown);

    expect(sent.message).toBe(`${ON_THIS_MAC} ${AFTER_NEXT_RUN}`);
    expect(drive.files.map((f) => f.name).filter((name) => name.startsWith("Log "))).toEqual(["Log 2026"]);
    expect(inDrive(built)).toEqual([]);

    const started = await post(built.app, "/api/runs", { kind: "mark-no-receipt" });
    await events(built.app, ((await started.json()) as { runId: string }).runId);
    expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "drive" });
    expect((await logRows(built.fakes, built.toolFolder, 2027)).at(-1)).toMatchObject({ Kind: "file uploaded" });
  });

  it("works while Settings need fixing", async () => {
    const built = build();
    setting(built, "Signer", "");
    await get(built.app, "/api/lock");
    const { problemId } = (await (await get(built.app, "/api/support")).json()) as SupportView;

    expect(await send(built.app, await preview(built.app, problemId, ""))).toMatchObject({ saved: "drive" });
    expect(inDrive(built)).toHaveLength(1);
  });

  it("keeps out the names Settings do give while one has needed fixing since the app was opened", async () => {
    const built = build();
    setting(built, "Signer", "Erika Example");
    setting(built, "Date format", "nonsense");
    const shown = await preview(built.app, null, "Ask Erika Example about it.");

    expect(shown).toMatchObject({ wordsChanged: true });
    expect(await send(built.app, shown)).toMatchObject({ saved: "drive" });
    expect(inDrive(built)).toEqual([[`${idOf(shown)}.txt`, expect.not.stringContaining("Erika Example")]]);
  });

  it.each([
    ["alone", {}],
    ["with another setting to fix", { Signer: "" }],
  ])("writes nothing while the Shared drive isn't the tool spreadsheet's own, %s", async (_what, more) => {
    const built = build();
    built.fakes.drive.driveOf = async () => "another-drive";
    for (const [name, value] of Object.entries(more)) setting(built, name, value);

    const sent = await send(built.app, await preview(built.app, null));

    expect(sent.message).toBe(`${ON_THIS_MAC} ${NOT_ON_THIS_DRIVE} ${AGAIN_OR_CALL}`);
    expect(built.fakes.drive.files.map((f) => f.id)).toEqual([TOOL, FINANCE, "log-2026"]);
  });

  it("writes nothing beside a tool spreadsheet that is the other one, production's", async () => {
    const built = build();
    built.fakes.drive.files.find((f) => f.id === TOOL)!.name = "Demo tool – settings and state";

    expect(await send(built.app, await preview(built.app, null))).toMatchObject({ saved: "mac-only" });

    expect(built.fakes.drive.files.map((f) => f.id)).toEqual([TOOL, FINANCE, "log-2026"]);
    expect(reportFolders(built)).toEqual([]);
  });
});

describe("Send Again", () => {
  it("uploads the bytes saved on this Mac, after a restart too, and takes the report off the list", async () => {
    const built = build();
    const back = goOffline(built.fakes);
    const shown = await previewError(built, "Größe, €, 🙂");
    expect(await send(built.app, shown)).toMatchObject({ saved: "mac-only", message: OFFLINE });
    back();
    const restarted = build({ on: built.on, files: built.files });
    expect(await (await get(restarted.app, "/api/support")).json()).toMatchObject({
      unsent: [shown.reportName],
      sendAgain: true,
    });

    const sent = await sentAgain(restarted.app, shown);

    expect(sent).toMatchObject({ saved: "drive", reportName: shown.reportName, message: IN_DRIVE_WITH_DRAFT });
    expect(sent.sendAgain).toBeUndefined();
    expect(decodeURIComponent(sent.draft!)).toContain(PROBLEM_WORDS["step-failed"].stuck);
    const names = [`${idOf(shown)}-error.txt`, `${idOf(shown)}.txt`];
    expect(inDrive(restarted)).toEqual(names.map((name) => [name, built.files.files.get(name)]));
    expect(inDrive(restarted)[1]![1]).toBe(shown.text);
    expect(await unsent(restarted.app)).toEqual([]);
    expect(await unsent(build({ on: built.on, files: built.files }).app)).toEqual([]);
  });

  it.each<[string, (fakes: FakePorts) => void]>([
    ["the report", (fakes) => loseAnswer(fakes, "upload", 2)],
    ["the error's file", (fakes) => loseAnswer(fakes, "upload", 1)],
    ["the folder", (fakes) => loseAnswer(fakes, "createFolder")],
  ])("makes no second copy when %s did land and only the answer was lost", async (_what, lose) => {
    const built = build();
    lose(built.fakes);
    const shown = await previewError(built);
    expect(await send(built.app, shown)).toMatchObject({ saved: "mac-only", message: OFFLINE });
    expect(await unsent(built.app)).toEqual([shown.reportName]);

    expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "drive" });

    expect(
      inDrive(built)
        .map(([name]) => name)
        .sort(),
    ).toEqual([`${idOf(shown)}-error.txt`, `${idOf(shown)}.txt`]);
    expect(reportFolders(built)).toHaveLength(1);
    expect(await unsent(built.app)).toEqual([]);
  });

  it("logs nothing when all of it is there already", async () => {
    const built = build();
    loseAnswer(built.fakes, "upload");
    const shown = await preview(built.app, null);
    await send(built.app, shown);
    const before = await rows(built);

    await sentAgain(built.app, shown);

    expect(await rows(built)).toEqual(before);
  });

  it("logs a second try under an ID of its own, so no two changes share one", async () => {
    const built = build();
    const upload = built.fakes.drive.upload.bind(built.fakes.drive);
    built.fakes.drive.upload = () => Promise.reject(googleDown(TOOL));
    const shown = await preview(built.app, null);
    await send(built.app, shown);
    built.fakes.drive.upload = upload;

    await sentAgain(built.app, shown);

    const { runs } = await readLog(built.fakes, built.toolFolder);
    // After the log's own row, one change for each try.
    expect(runs.map((r) => r.changes.length)).toEqual([0, 1, 1]);
  });

  it("sends the report without naming its error's file once that is gone from this Mac, and leaves the report as it is", async () => {
    const built = build();
    const back = goOffline(built.fakes);
    const shown = await previewError(built, "Error text: my own words.");
    await send(built.app, shown);
    back();
    const [error, report] = [`${idOf(shown)}-error.txt`, `${idOf(shown)}.txt`];
    built.files.files.delete(error);

    expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "drive" });

    const line = `Error text: beside this report, ${error}\n`;
    expect(shown.text).toContain(line);
    expect(inDrive(built)).toEqual([[report, shown.text.replace(line, "")]]);
    expect(inDrive(built)[0]![1]).toContain("  Error text: my own words.\n");
    expect(built.files.files.get(report)).toBe(shown.text);
  });

  it("says why again when it still can't be saved, and leaves it on the list", async () => {
    const built = build();
    goOffline(built.fakes);
    const shown = await preview(built.app, null);
    await send(built.app, shown);

    expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "mac-only", sendAgain: true, message: OFFLINE });
    expect(await unsent(built.app)).toEqual([shown.reportName]);
  });

  it("holds back a report that names what Settings give now, or that someone changed, and still offers a draft", async () => {
    const built = build();
    const back = goOffline(built.fakes);
    const shown = await preview(built.app, null, "Ask Sam Supporter about it.");
    await send(built.app, shown);
    back();
    setting(built, "Support name", "Sam Supporter");
    await get(built.app, "/api/months");

    const sent = await sentAgain(built.app, shown);

    // However often it is pressed, so the page has nothing to offer.
    expect(sent).toMatchObject({
      saved: "mac-only",
      sendAgain: false,
      message: `${ON_THIS_MAC} ${NOT_FOR_DRIVE}`,
    });
    expect(sent.draft).not.toBeNull();
    expect(inDrive(built)).toEqual([]);
    expect(built.served.at(-1)).toMatch(/^Problem report not sent again: the gate refused line \d+ by its deny rule$/);
  });

  it("holds it back too just after a restart, when Settings answer only after the request has stopped waiting for them", async () => {
    const built = build();
    const back = goOffline(built.fakes);
    const shown = await preview(built.app, null, "Ask Sam Supporter about it.");
    await send(built.app, shown);
    back();
    setting(built, "Support name", "Sam Supporter");
    const restarted = build({ on: built.on, files: built.files });
    const { openSheets } = built.fakes;
    built.fakes.openSheets = async (target) => {
      if (target.id === TOOL) await new Promise((resolve) => setTimeout(resolve, SETTINGS_WAIT_MS + 1_500));
      return openSheets(target);
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const sending = sentAgain(restarted.app, shown);
    for (let s = 0; s < 20; s++) await vi.advanceTimersByTimeAsync(1_000);

    expect(await sending).toMatchObject({ saved: "mac-only", sendAgain: false });
    expect(inDrive(restarted)).toEqual([]);
  });

  it("answers in words for a report it can't read, one that is gone, and a body that isn't its own", async () => {
    const built = build();
    goOffline(built.fakes);
    const shown = await preview(built.app, null);
    await send(built.app, shown);

    built.files.failing = { name: /./, code: "EACCES" };
    expect(await sentAgain(built.app, shown)).toMatchObject({
      saved: "mac-only",
      message: `${ON_THIS_MAC} ${UNREADABLE}`,
    });
    built.files.failing = null;
    built.files.files.clear();
    for (const name of [shown.reportName, idOf(shown), "", "../secrets", "Problem report ../x"]) {
      const res = await again(built.app, name);
      expect([res.status, await res.json()]).toEqual([404, { error: REPORT_GONE }]);
    }
    for (const name of [undefined, null, 7]) {
      const res = await again(built.app, name);
      expect([res.status, await res.json()]).toEqual([400, { error: SEND_AGAIN_BODY }]);
    }
  });

  it("stays listed when this Mac can't note that it was sent, and a second press finds it in Drive", async () => {
    const built = build();
    const shown = await preview(built.app, null);
    built.files.failing = { name: /-sent\.txt$/, code: "ENOSPC" };

    expect(await send(built.app, shown)).toMatchObject({ saved: "drive", message: expect.stringContaining(IN_DRIVE) });
    built.files.failing = null;

    expect(await unsent(built.app)).toEqual([shown.reportName]);
    await sentAgain(built.app, shown);
    expect(await unsent(built.app)).toEqual([]);
    expect(inDrive(built)).toHaveLength(1);
  });
});

describe("a report that isn't from the tool spreadsheet in use", () => {
  const BY_EMAIL =
    "The report is saved on this Mac. It may be from another tool spreadsheet, so it can't go in Google Drive. Tell support the report's name.";
  const onOther = { ...PROGRAM, testToolSpreadsheetId: OTHER_TOOL };
  const support = async (app: AppHono) => (await (await get(app, "/api/support")).json()) as SupportView;

  /** A report with an error's file, kept on this Mac since Google was away. */
  async function kept(opts: Parameters<typeof build>[0] = {}) {
    const built = build({ on: withOtherTool(), ...opts });
    const back = goOffline(built.fakes);
    const shown = await previewError(built);
    expect(await send(built.app, shown)).toMatchObject({ saved: "mac-only" });
    back();
    return { built, shown };
  }

  /** Nothing in any folder for reports, and no log has a row more. */
  async function refused(built: Built, shown: ReportPreview): Promise<void> {
    const cells = JSON.stringify(["log-2026", "other-log-2026"].map((id) => built.fakes.sheet(id).tabs));

    const sent = await sentAgain(built.app, shown);

    expect(sent).toEqual({
      saved: "mac-only",
      sendAgain: false,
      reportName: shown.reportName,
      draft: expect.stringMatching(/^mailto:support@example\.org\?/),
      message: BY_EMAIL,
    });
    expect(decodeURIComponent(sent.draft!)).toContain("The report is on my Mac only");
    expect(reportFolders(built)).toEqual([]);
    expect(built.fakes.drive.uploads).toEqual([]);
    expect(JSON.stringify(["log-2026", "other-log-2026"].map((id) => built.fakes.sheet(id).tabs))).toBe(cells);
  }

  it("is refused by Send Again with nothing written, is offered by email only, and goes once the app is back on its own", async () => {
    const { built, shown } = await kept();
    const { on, files } = built;
    const other = build({ on, files, program: onOther });
    await get(other.app, "/api/months");

    expect(await support(other.app)).toMatchObject({
      unsent: [shown.reportName],
      emailOnly: [
        {
          reportName: shown.reportName,
          message: BY_EMAIL,
          draft: expect.stringMatching(/^mailto:support@example\.org/),
        },
      ],
    });
    await refused(other, shown);
    expect(await unsent(other.app)).toEqual([shown.reportName]);

    const own = build({ on, files });
    expect(await support(own.app)).not.toHaveProperty("emailOnly");
    expect(await sentAgain(own.app, shown)).toMatchObject({ saved: "drive" });
    expect(reportFolders(own)).toEqual([expect.objectContaining({ parentId: on.toolFolder })]);
  });

  it("is one saved before reports said which they are from, too", async () => {
    const { built, shown } = await kept({ reportsInDrive: undefined });
    expect([...built.files.files.keys()].sort()).toEqual([`${idOf(shown)}-error.txt`, `${idOf(shown)}.txt`]);
    const now = build({ on: built.on, files: built.files });
    await get(now.app, "/api/months");

    expect((await support(now.app)).emailOnly).toMatchObject([{ reportName: shown.reportName, message: BY_EMAIL }]);
    await refused(now, shown);
  });

  it("is one whose file for that is cut short or empty, and one whose file can't be read is sent nowhere", async () => {
    const { built, shown } = await kept();
    const name = `${idOf(shown)}-tool.txt`;
    const whole = built.files.files.get(name)!;
    for (const text of [whole.slice(0, -20), ""]) {
      built.files.files.set(name, text);
      expect((await support(built.app)).emailOnly).toMatchObject([{ reportName: shown.reportName }]);
      await refused(built, shown);
    }
    built.files.files.set(name, whole);
    built.files.failing = { name: /-tool\.txt$/, code: "EACCES" };
    expect(await support(built.app)).not.toHaveProperty("emailOnly");
    expect(await sentAgain(built.app, shown)).toMatchObject({
      saved: "mac-only",
      sendAgain: true,
      message: `${ON_THIS_MAC} ${UNREADABLE}`,
    });
    expect(built.fakes.drive.uploads).toEqual([]);
  });

  it("says which it is from in a file on this Mac alone, and never by the spreadsheet's ID", async () => {
    const { built, shown } = await kept();
    const note = `${idOf(shown)}-tool.txt`;
    expect(built.files.files.get(note)).toMatch(/^Problem report \S+ is from the tool spreadsheet .*: [0-9a-f]{64}\n$/);

    expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "drive" });

    expect(inDrive(built).map(([name]) => name)).not.toContain(note);
    const said = JSON.stringify([...built.files.files, inDrive(built), await support(built.app), built.served]);
    expect(said).not.toContain(TOOL);
  });

  it("is one about a problem met before support changed the spreadsheet, at its first send, but not one met since", async () => {
    const setup = new FakeSetup({ token: true, picked: TOOL });
    const installed = { program: launchFromDataFolder(null), setup: { ports: setup, data: setup } };
    const built = build({ on: withOtherTool(), ...installed });
    await get(built.app, "/api/months");
    const { id } = built.ctx.problems.recordError(new Error(SAID), { source: "months" });
    const before = await preview(built.app, id, "Shown before the change.");
    setup.writePicked(OTHER_TOOL);
    await built.ctx.settings.read({ fresh: true });

    for (const shown of [before, await preview(built.app, id, "Shown after it.")])
      expect(await send(built.app, shown)).toMatchObject({ saved: "mac-only", sendAgain: false, message: BY_EMAIL });
    expect(built.fakes.drive.uploads).toEqual([]);

    expect(await send(built.app, await previewError(built, "Met on the new one."))).toMatchObject({ saved: "drive" });
    expect(await send(built.app, await preview(built.app, null))).toMatchObject({ saved: "drive" });
  });

  it.each([
    ["/api/months", FINANCE],
    ["/api/lock", TOOL],
    ["/api/log", TOOL],
    ["/api/undo/last-run", TOOL],
    ["a run's start", FINANCE],
    ["a run", "Drive"],
  ])("is one about work that began before the change and failed only after it: %s", async (what, slow) => {
    const setup = new FakeSetup({ token: true, picked: TOOL });
    const installed = { program: launchFromDataFolder(null), setup: { ports: setup, data: setup } };
    const built = build({ on: withOtherTool(), ...installed });
    await get(built.app, "/api/months");
    const { app, fakes } = built;
    await fakes.sheet(FINANCE).addMonth("(1) January 2026", [line("05.01.2026", "Demo Bank", "€9.90", "Bank Fees")]);
    const { openSheets, openDrive } = fakes;
    const [reached, failing] = [gate(), gate()];
    const fail = async (): Promise<never> => {
      reached.open();
      await failing.opened;
      throw new Error(SAID);
    };
    fakes.openSheets = (target) => (target.id === slow ? fail() : openSheets(target));
    // A run opens Drive for its log, in its first step. Before that, only the start's Settings read does.
    if (slow === "Drive") fakes.openDrive = () => (built.ctx.runs.view() === null ? openDrive() : fail());
    const working = what.startsWith("/") ? get(app, what) : post(app, "/api/runs", { kind: "mark-no-receipt" });
    await reached.opened;
    Object.assign(fakes, { openSheets, openDrive });
    setup.writePicked(OTHER_TOOL);
    await built.ctx.settings.read({ fresh: true });
    failing.open();
    const answered = (await (await working).json()) as { problemId?: string; runId?: string };
    if (answered.runId !== undefined) await events(app, answered.runId);
    const problemId = answered.problemId ?? built.ctx.runs.view()?.problemId ?? null;
    expect(problemId).toEqual(expect.any(String));

    const shown = await preview(app, problemId);
    expect(await send(app, shown)).toMatchObject({ saved: "mac-only", sendAgain: false, message: BY_EMAIL });
    expect(built.files.files.get(`${idOf(shown)}-error.txt`)).toContain(SECRETS[0]);
    expect(fakes.drive.uploads).toEqual([]);
  });

  it("is one from an app with no tool spreadsheet too, and the first answer says so as Send Again does", async () => {
    const built = build({ program: { ...PROGRAM, testToolSpreadsheetId: null } });
    const shown = await preview(built.app, null);

    const first = await send(built.app, shown);

    expect(first).toMatchObject({ saved: "mac-only", sendAgain: false, message: BY_EMAIL });
    expect(await sentAgain(built.app, shown)).toEqual(first);
    expect(built.fakes.drive.uploads).toEqual([]);
  });
});

describe("two folders of that name", () => {
  const twoFolders = ({ fakes, toolFolder }: Built): void => {
    // Listed the newest first, so the order they come in settles nothing.
    fakes.drive.folders.push(
      { id: "newer", parentId: toolFolder, name: REPORTS_FOLDER, createdTime: "2026-11-01T10:00:01.000Z" },
      { id: "older", parentId: toolFolder, name: REPORTS_FOLDER, createdTime: "2026-11-01T10:00:00.000Z" },
    );
  };

  it("never stop a report: the oldest is used", async () => {
    const built = build();
    twoFolders(built);

    expect(await send(built.app, await preview(built.app, null))).toMatchObject({ saved: "drive" });

    expect(built.fakes.drive.files.filter((f) => f.name.endsWith(".txt")).map((f) => f.folderId)).toEqual(["older"]);
    expect(reportFolders(built)).toHaveLength(2);
  });

  it("are both looked in, so a report that landed in the newer one isn't sent twice", async () => {
    const built = build();
    twoFolders(built);
    loseAnswer(built.fakes, "upload");
    const shown = await preview(built.app, null);
    await send(built.app, shown);
    built.fakes.drive.files.find((f) => f.name === `${idOf(shown)}.txt`)!.folderId = "newer";

    expect(await sentAgain(built.app, shown)).toMatchObject({ saved: "drive" });

    expect(inDrive(built)).toHaveLength(1);
  });

  it("can be made by two Macs that send at once, and both reports are there", async () => {
    const one = build();
    const two = build({ on: one.on });
    const [a, b] = [await preview(one.app, null, "From one."), await preview(two.app, null, "From two.")];

    const both = await Promise.all([send(one.app, a), send(two.app, b)]);

    expect(both.map((s) => s.saved)).toEqual(["drive", "drive"]);
    expect([reportFolders(one).length, inDrive(one).length]).toEqual([2, 2]);
    expect(await send(one.app, await preview(one.app, null, "Later."))).toMatchObject({ saved: "drive" });
  });
});

describe("real values planted in every input", () => {
  it("are only in the error's file: not in the report, its names, the draft, the answers or the log's rows", async () => {
    const built = build({
      person: { name: "canary-user" },
      thisMac: { host: "Canary-Mac#aaaabbbb", pid: 4242, processAlive: (pid) => pid === 4242 },
    });
    const planted = { Signer: "Erika Example", "Support name": "Sam Supporter", "Program name": "Canary Program" };
    for (const [name, value] of Object.entries(planted)) setting(built, name, value);
    await get(built.app, "/api/months");
    const back = goOffline(built.fakes);
    const words = `${Object.values(planted).join(", ")}, canary-user on Canary-Mac, ${FINANCE}, ${IBAN}`;
    const shown = await previewError(built, words);
    const first = await send(built.app, shown);
    back();
    const second = await sentAgain(built.app, shown);

    const files = inDrive(built);
    expect(files).toHaveLength(2);
    const [error, report] = files as [[string, string], [string, string]];
    // Who sent it is the log's own column, and the address is where the draft goes.
    const logged = (await rows(built)).map((row) => ({ ...row, Person: "" }));
    const said = JSON.stringify([first, second])
      .replaceAll("support%40example.org", "")
      .replaceAll(/mailto:[^?]*/g, "");
    const real = [...SECRETS, ...Object.values(planted), "canary-user", "Canary-Mac", FINANCE, "DE00", "1234 5678"];
    for (const out of [report[1], error[0], report[0], said, JSON.stringify(logged), built.served.join("\n")])
      for (const value of real) expect(out).not.toContain(value);
    for (const value of SECRETS) expect(error[1]).toContain(value);
    expect(error[1]).not.toMatch(/DE00|1234 5678/);
  });
});

describe("what reaches it", () => {
  // It writes to Google Drive with no lock, so only the two routes the admin's clicks go through may use it.
  it("is the real start and the sandbox, through the problem routes alone, and an app without it has no Send Again", async () => {
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    const naming = (what: RegExp) =>
      files
        .filter((f) => what.test(readFileSync(join(REPO_ROOT, f), "utf8")))
        .filter((f) => !/report-drive\.ts$/.test(f));
    expect(files).toContain("src/app/server/report-drive.ts");
    expect(naming(/report-drive/).sort()).toEqual([
      "src/app/server/start.ts",
      "src/sandbox/app-steps/app.ts",
      "src/sandbox/app-steps/report.ts",
      "src/sandbox/shots/stage.ts",
    ]);
    expect(naming(/reportsInDrive/).sort()).toEqual([
      "src/app/server/app.ts",
      "src/app/server/routes/problems.ts",
      "src/app/server/start.ts",
      "src/sandbox/app-steps/app.ts",
      "src/sandbox/shots/stage.ts",
    ]);

    const built = build({ reportsInDrive: undefined });
    const shown = await preview(built.app, null);
    const sent = await send(built.app, shown);
    expect(sent).not.toHaveProperty("sendAgain");
    expect(await (await get(built.app, "/api/support")).json()).not.toHaveProperty("sendAgain");
    expect((await again(built.app, shown.reportName)).status).toBe(404);
    expect(reportFolders(built)).toEqual([]);
  });
});
