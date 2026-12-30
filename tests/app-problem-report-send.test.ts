// Seam 1 (#505): Send to Support through the app's HTTP API, in-process on the fakes. The previewed report is checked
// again and kept on this Mac with its error's text beside it, the answer gives an email draft that says where it is, and
// GET /api/support lists it. Nothing is written to Google, and nothing real leaves the error file. Synthetic data: demo
// people, Macs, IDs and DE00 IBANs.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReportPreview, ReportSent, RunView, SupportView } from "../src/app/api";
import type { AppOptions } from "../src/app/server/app";
import { MAX_PREVIEWS, MAX_PROBLEMS, PREVIEW_MS } from "../src/app/server/problems";
import type { AppHono } from "../src/app/server/routes";
import { SEND_BODY, SEND_WAITS_FOR_ACCOUNT_MS, WAIT_FOR_SETTINGS_MS } from "../src/app/server/routes/problems";
import { SETTINGS_WAIT_MS } from "../src/app/server/routes/settings";
import { RUN_KINDS, type RunKinds } from "../src/app/server/runs";
import {
  errorFileHeader,
  NO_ROOM,
  NOT_OUR_FOLDER,
  NOT_SAVED,
  PREVIEW_AGAIN,
  PREVIEW_GONE,
  SAVED_NO_DRAFT,
  SAVED_WITH_DRAFT,
  supportDraft,
} from "../src/app/server/send-report";
import { type FakePorts, fakePorts } from "../src/sandbox/fakes/ports";
import { FakeReportFiles } from "../src/sandbox/fakes/report-files";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { PROBLEM_CODES, PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { checkReport } from "../src/shared/problem-report/gate";
import { parseRunId } from "../src/shared/problem-report/report";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { VERSION } from "../src/shared/version";
import { buildApp, events, FINANCE, get, plantSupportRun, post, PROGRAM, TOOL } from "./helpers/app-context";
import { fillSettings } from "./helpers/settings";

const IBAN = "DE00 1234 5678 9012 3456 78";
/** What the made-up failure says: a value of each kind a report must never hold. */
const SECRETS = {
  sheet: FINANCE,
  person: "Erika Example",
  vendor: "Example Vendor",
  amount: "€12.34",
  path: "/Users/erika-example/Documents/receipt.pdf",
  link: "https://www.example.org/orders?id=77",
  words: "CanaryErrorWords",
} as const;
const SAID = `${Object.values(SECRETS).join(" ")} from ${IBAN}`;

const KINDS: RunKinds = {
  ...RUN_KINDS,
  "demo-secret-error": {
    what: "Fail with a secret",
    usesAmazon: false,
    steps: async () => [
      {
        name: "Secret",
        run: async () => {
          throw new Error(SAID);
        },
      },
    ],
    finished: () => "Failed",
  },
  "demo-notes": {
    what: "Get the demo invoices",
    usesAmazon: false,
    steps: async () => [{ name: "Invoices", run: async (ctx) => ctx.note("amazon-invoices-unreadable", 1) }],
    finished: () => "Got the demo invoices",
  },
};

/** The fakes with a tool spreadsheet, its Settings changed as given. */
function withSettings(settings: Record<string, string>): { fakes: FakePorts; toolFolder: string } {
  const fakes = fakePorts(PROGRAM, { now: new Date("2026-11-02T09:00:00.000Z") });
  void fakes.sheet(TOOL).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  const toolFolder = fakes.drive.addPath(["2026 Demo Finances", "Demo test", "Demo tool (test copy)"]);
  fakes.drive.placeSpreadsheet(toolFolder, TOOL, "Demo tool (test copy) – settings and state");
  void fillSettings(fakes, TOOL, PROGRAM, settings);
  return { fakes, toolFolder };
}

function build(opts: Partial<AppOptions> & { settings?: Record<string, string> } = {}) {
  const { settings, ...app } = opts;
  const files = new FakeReportFiles();
  const built = buildApp({ runKinds: KINDS, reportFiles: files, on: withSettings(settings ?? {}), ...app });
  return { ...built, files };
}

async function preview(app: AppHono, problemId: string | null, words = ""): Promise<ReportPreview> {
  const res = await post(app, "/api/problems/report/preview", { problemId, words });
  expect(res.status).toBe(200);
  return (await res.json()) as ReportPreview;
}

const send = (app: AppHono, previewId: unknown): Promise<Response> =>
  post(app, "/api/problems/report/send", { previewId });

async function sent(app: AppHono, previewId: string): Promise<ReportSent> {
  const res = await send(app, previewId);
  expect(res.status).toBe(200);
  return (await res.json()) as ReportSent;
}

const support = async (app: AppHono): Promise<SupportView> =>
  (await (await get(app, "/api/support")).json()) as SupportView;

/** Runs a kind to its end and gives its problem's ID. */
async function problemOf(app: AppHono, kind: string): Promise<string> {
  const res = await post(app, "/api/runs", { kind });
  expect(res.status).toBe(202);
  await events(app, ((await res.json()) as { runId: string }).runId);
  return ((await (await get(app, "/api/runs/current")).json()) as RunView).problemId!;
}

const idOf = (report: { reportName: string }): string => report.reportName.replace("Problem report ", "");

/** A draft's parts, read as a mail app reads a mailto: link. */
function draftParts(draft: string) {
  const [to = "", query = ""] = draft.replace(/^mailto:/, "").split("?");
  const fields = query.split("&").map((f) => f.split("=").map(decodeURIComponent) as [string, string]);
  return { to: decodeURIComponent(to), fields: Object.fromEntries(fields), names: fields.map(([name]) => name) };
}

/** Every write the fakes saw: sheets, Drive and Gmail. */
const writes = (fakes: FakePorts): unknown =>
  structuredClone([
    fakes.spreadsheets.journal.length,
    fakes.drive.files,
    fakes.drive.uploads.length,
    fakes.drive.moves.length,
    fakes.drive.propertyWrites.length,
    fakes.gmail.messages,
  ]);

afterEach(() => {
  vi.useRealTimers();
});

describe("Send to Support keeps the previewed report on this Mac", () => {
  it("answers where it is, its name, a draft and what to do, and keeps exactly the text the admin saw", async () => {
    const { app, files } = build();
    const shown = await preview(app, null, "The months look odd. Größe, €, 🙂");

    const answer = await sent(app, shown.previewId);

    expect(answer).toEqual({
      saved: "mac-only",
      reportName: shown.reportName,
      draft: expect.stringMatching(/^mailto:support@example\.org\?/),
      message: SAVED_WITH_DRAFT,
    });
    expect([...files.files]).toEqual([[`${idOf(shown)}.txt`, shown.text]]);
  });

  it("keeps the error's own words in a second file that the report names, bank details taken out", async () => {
    const { app, files } = build();
    const shown = await preview(app, await problemOf(app, "demo-secret-error"));
    const id = idOf(shown);

    await sent(app, shown.previewId);

    expect(shown.text).toContain(`\nError text: on the admin's Mac, problem-reports/${id}-error.txt\n`);
    expect([...files.files.keys()].sort()).toEqual([`${id}-error.txt`, `${id}.txt`]);
    const error = files.files.get(`${id}-error.txt`)!;
    for (const value of Object.values(SECRETS)) expect(error).toContain(value);
    expect(error).not.toMatch(/DE00|1234 5678/);
    expect(files.files.get(`${id}.txt`)).toBe(shown.text);
  });

  it("keeps the words of the error the report describes, when another one wraps it", async () => {
    const { app, files, ctx } = build();
    const cause = Object.assign(new Error("CanaryCause at example"), { code: "ENOTFOUND" });
    const problem = ctx.problems.recordError(new Error("The months couldn't be read", { cause }), { source: "months" });

    const shown = await preview(app, problem.id);
    await sent(app, shown.previewId);

    expect(shown.text).toContain("ENOTFOUND");
    const error = files.files.get(`${idOf(shown)}-error.txt`)!;
    expect(error).toContain("The months couldn't be read");
    expect(error).toContain("CanaryCause at example");
  });

  it("keeps the newest error's words when the same kind of problem is met again", async () => {
    const { app, files, ctx } = build();
    const first = ctx.problems.recordError(new Error("CanaryFirst"), { source: "months" });
    const again = ctx.problems.recordError(new TypeError("CanarySecond"), { source: "months" });
    expect(again.id).toBe(first.id);

    const shown = await preview(app, first.id);
    await sent(app, shown.previewId);

    expect(shown.text).toContain("Error: TypeError");
    const error = files.files.get(`${idOf(shown)}-error.txt`)!;
    expect(error).toContain("CanarySecond");
    expect(error).not.toContain("CanaryFirst");
  });

  it("says in the error's file which report it goes with, so one left alone after a restart explains itself", async () => {
    const { app, files, ctx } = build();
    const problem = ctx.problems.recordError(new Error("CanaryWords"), { source: "months" });
    const shown = await preview(app, problem.id);
    files.failing = { name: /[0-9a-f]{6}\.txt$/, code: "EIO" };
    expect((await send(app, shown.previewId)).status).toBe(500);
    files.failing = null;

    const restarted = build({ reportFiles: files });
    expect((await send(restarted.app, shown.previewId)).status).toBe(404);

    expect([...files.files.keys()]).toEqual([`${idOf(shown)}-error.txt`]);
    expect(files.files.get(`${idOf(shown)}-error.txt`)).toMatch(
      new RegExp(`^${errorFileHeader(shown.reportName)}\n\nError: CanaryWords\n`),
    );
  });

  it("keeps no second file, and names none, for a problem without an error or the admin's own report", async () => {
    const { app, files } = build();
    const noted = await preview(app, await problemOf(app, "demo-notes"));
    const own = await preview(app, null, "Words.");

    await sent(app, noted.previewId);
    await sent(app, own.previewId);

    for (const shown of [noted, own]) expect(shown.text).not.toContain("Error text:");
    expect([...files.files.keys()].sort()).toEqual([`${idOf(noted)}.txt`, `${idOf(own)}.txt`].sort());
  });

  it("keeps no second file for an error that says nothing", async () => {
    const { app, files, ctx } = build();
    const problem = ctx.problems.recordError("", { source: "months" });

    const shown = await preview(app, problem.id);
    await sent(app, shown.previewId);

    expect(shown.text).not.toContain("Error text:");
    expect([...files.files.keys()]).toEqual([`${idOf(shown)}.txt`]);
  });

  it("saves the error's text first, so no saved report ever names a file that isn't there", async () => {
    const { app, files } = build();
    const shown = await preview(app, await problemOf(app, "demo-secret-error"));
    files.failing = { name: /-error\.txt$/, code: "ENOSPC" };

    expect((await send(app, shown.previewId)).status).toBe(500);

    expect([...files.files.keys()]).toEqual([]);
  });

  it("finishes on a second press what a failure stopped halfway", async () => {
    const { app, files } = build();
    const shown = await preview(app, await problemOf(app, "demo-secret-error"));
    files.failing = { name: /[0-9a-f]{6}\.txt$/, code: "EIO" };
    expect((await send(app, shown.previewId)).status).toBe(500);
    expect((await support(app)).unsent).toEqual([]);

    files.failing = null;
    await sent(app, shown.previewId);

    expect([...files.files.keys()].sort()).toEqual([`${idOf(shown)}-error.txt`, `${idOf(shown)}.txt`]);
    expect((await support(app)).unsent).toEqual([shown.reportName]);
  });

  it("gives the same answer and keeps one report when it is pressed twice, and two at once", async () => {
    const { app, files } = build();
    const shown = await preview(app, null, "Words.");

    const answers = await Promise.all([sent(app, shown.previewId), sent(app, shown.previewId)]);
    answers.push(await sent(app, shown.previewId));

    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(files.files.size).toBe(1);
    expect((await support(app)).unsent).toEqual([shown.reportName]);
  });

  it("still saves a preview whose problem the app no longer keeps, its error's text with it", async () => {
    const { app, files, ctx } = build();
    const problemId = await problemOf(app, "demo-secret-error");
    const shown = await preview(app, problemId);
    for (let i = 0; i < MAX_PROBLEMS; i++) ctx.problems.recordError(new Error("later"), { source: "run" });
    expect((await get(app, `/api/problems/${problemId}`)).status).toBe(404);

    const answer = await sent(app, shown.previewId);

    expect(files.files.get(`${idOf(shown)}-error.txt`)).toContain(SECRETS.words);
    expect(draftParts(answer.draft!).fields.body).toContain(PROBLEM_WORDS["step-failed"].stuck);
  });

  it("keeps the same text the admin saw when a character was cut in half", async () => {
    const { app, files } = build();
    const shown = await preview(app, null, `${"ab ".repeat(700).slice(0, 1999)}🙂`);

    await sent(app, shown.previewId);

    const kept = files.files.get(`${idOf(shown)}.txt`)!;
    expect(kept).toBe(shown.text);
    expect(Buffer.from(kept, "utf8").toString("utf8")).toBe(kept);
  });
});

describe("a report that can't be sent", () => {
  it("answers 404 in plain words for a preview it doesn't know, or one that isn't kept any more", async () => {
    const { app, files } = build();
    const first = await preview(app, null, "First.");
    for (let i = 0; i < MAX_PREVIEWS; i++) await preview(app, null, `Later ${i}.`);

    for (const previewId of ["not-a-preview", "", first.previewId, "__proto__"]) {
      const res = await send(app, previewId);
      expect([res.status, await res.json()]).toEqual([404, { error: PREVIEW_GONE }]);
    }
    expect(files.files.size).toBe(0);
  });

  it("answers 404 for a preview older than 30 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-02T09:00:00.000Z") });
    const { app, files } = build();
    const shown = await preview(app, null, "Words.");

    vi.setSystemTime(Date.now() + PREVIEW_MS - 1);
    await sent(app, shown.previewId);
    vi.setSystemTime(Date.now() + 1);
    const res = await send(app, shown.previewId);

    expect([res.status, await res.json()]).toEqual([404, { error: PREVIEW_GONE }]);
    expect(files.files.size).toBe(1);
  });

  it("refuses a body that isn't a send's with 400", async () => {
    const { app } = build();
    for (const body of [{}, { previewId: 7 }, { previewId: null }, null, []]) {
      const res = await post(app, "/api/problems/report/send", body);
      expect([res.status, await res.json()]).toEqual([400, { error: SEND_BODY }]);
    }
  });

  it("refuses a send that doesn't come from the app's own page", async () => {
    const { app, files } = build();
    const shown = await preview(app, null, "Words.");

    const res = await app.request("/api/problems/report/send", {
      method: "POST",
      headers: {
        host: "127.0.0.1:4321",
        cookie: "books-token=made-at-launch-for-this-test",
        "content-type": "application/json",
      },
      body: JSON.stringify({ previewId: shown.previewId }),
    });

    expect(res.status).toBe(403);
    expect(files.files.size).toBe(0);
  });

  it("checks the text again: a name Settings give only now stops it, and a new preview leaves the name out", async () => {
    const { app, fakes, files, served } = build({ settings: { "Program name": "" } });
    // Settings can't be used yet, so the check can't know the signer's name.
    const shown = await preview(app, null, "Ask Erika Example about it.");
    expect(shown.text).toContain("Erika Example");
    const settings = fakes.sheet(TOOL).tab("Settings").grid;
    settings.find((r) => r[0]!.text === "Program name")![1] = cell("Demo program");
    settings.find((r) => r[0]!.text === "Signer")![1] = cell("Erika Example");

    const res = await send(app, shown.previewId);

    expect([res.status, await res.json()]).toEqual([422, { error: PREVIEW_AGAIN }]);
    expect(files.files.size).toBe(0);
    expect(served).toEqual([expect.stringMatching(/^Problem report not saved: .* line \d+ by its deny rule$/)]);
    const again = await preview(app, null, "Ask Erika Example about it.");
    expect(again.text).toContain("Ask … about it.");
    await sent(app, again.previewId);
  });

  it.each([
    ["ENOSPC", NO_ROOM],
    ["EDQUOT", NO_ROOM],
    ["EACCES", NOT_SAVED],
    ["ENOTDIR", NOT_OUR_FOLDER],
    ["EOWNER", NOT_OUR_FOLDER],
  ])("says so when this Mac can't keep it (%s), and support's log gets the code alone", async (code, error) => {
    const { app, files, served } = build();
    const shown = await preview(app, null, "Words.");
    files.failing = { name: /./, code };

    const res = await send(app, shown.previewId);

    expect([res.status, await res.json()]).toEqual([500, { error }]);
    expect(served).toEqual([`Problem report not saved on this Mac (${code})`]);
  });

  it("says it wasn't saved when the app was given no folder", async () => {
    const { app, served } = build({ reportFiles: undefined });
    const shown = await preview(app, null, "Words.");

    const res = await send(app, shown.previewId);

    expect([res.status, await res.json()]).toEqual([500, { error: NOT_SAVED }]);
    expect(served).toEqual(["Problem report not saved: this app was given no folder for reports"]);
    expect((await support(app)).unsent).toEqual([]);
  });
});

describe("the reports saved only on this Mac", () => {
  it("are listed newest first, and after a restart too", async () => {
    const files = new FakeReportFiles();
    for (const name of [
      "20261101-090000-aaaaaa.txt",
      "20261102-093000-bbbbbb.txt",
      "20261102-093000-bbbbbb-error.txt",
      "20251231-235959-ffffff.txt",
    ])
      files.files.set(name, "text");

    const { app } = build({ reportFiles: files });

    expect((await support(app)).unsent).toEqual([
      "Problem report 20261102-093000-bbbbbb",
      "Problem report 20261101-090000-aaaaaa",
      "Problem report 20251231-235959-ffffff",
    ]);
  });

  it("are left out, and support is still named, when the folder can't be read", async () => {
    const { app, files, served } = build();
    files.failing = { name: /./, code: "EACCES" };

    expect(await support(app)).toEqual({
      name: "Support",
      email: "support@example.org",
      problemId: null,
      unsent: [],
    });
    expect(served).toEqual(["Problem reports on this Mac couldn't be listed (EACCES)"]);
  });
});

describe("when a report is written, and where", () => {
  it("is only on Send: not at launch, on a read or on a preview", async () => {
    const { app, files } = build();
    const problemId = await problemOf(app, "demo-secret-error");
    for (const path of ["/api/support", `/api/problems/${problemId}`, "/api/problems/report/send", "/api/months"])
      await get(app, path);
    await preview(app, problemId, "Words.");

    expect([files.saves, files.files.size]).toEqual([0, 0]);
  });

  it("writes nothing to Google", async () => {
    const { app, fakes } = build();
    const shown = await preview(app, await problemOf(app, "demo-secret-error"));
    const before = writes(fakes);

    await sent(app, shown.previewId);
    await support(app);

    expect(writes(fakes)).toEqual(before);
  });

  it("works while another run holds the lock, and leaves the lock alone", async () => {
    const { app, fakes, files } = build();
    plantSupportRun(fakes);
    const lock = structuredClone(fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid);
    const shown = await preview(app, null, "Words.");

    await sent(app, shown.previewId);

    expect(files.files.size).toBe(1);
    expect(fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid).toEqual(lock);
  });

  it("works while Settings need fixing, with a draft to the Support email they still give", async () => {
    const { app, files } = build({ settings: { Signer: "" } });
    await get(app, "/api/lock");
    const shown = await preview(app, (await support(app)).problemId);

    const answer = await sent(app, shown.previewId);

    expect(files.files.size).toBe(1);
    expect(draftParts(answer.draft!).to).toBe("support@example.org");
  });

  it("works while Google can't be reached at all, with no draft before Settings were ever read", async () => {
    const { app, fakes, files } = build();
    fakes.openSheets = () => Promise.reject(Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }));
    fakes.whoAmI = () => Promise.reject(Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }));
    const shown = await preview(app, null, "Words.");

    const answer = await sent(app, shown.previewId);

    expect(answer).toMatchObject({ saved: "mac-only", draft: null, message: SAVED_NO_DRAFT });
    expect(files.files.size).toBe(1);
  });
});

describe("the draft's address is the one Settings have when it is sent", () => {
  const set = (fakes: FakePorts, name: string, value: string): void => {
    fakes
      .sheet(TOOL)
      .tab("Settings")
      .grid.find((r) => r[0]!.text === name)![1] = cell(value);
  };

  it.each([
    ["cleared", ""],
    ["no address", "ask at the desk"],
  ])("so there's no draft once it is %s", async (_what, value) => {
    const { app, fakes, files } = build();
    const shown = await preview(app, null, "Words.");
    set(fakes, "Support email", value);

    expect(await sent(app, shown.previewId)).toMatchObject({ draft: null, message: SAVED_NO_DRAFT });
    expect(files.files.size).toBe(1);
  });

  it("so a new one is used at once", async () => {
    const { app, fakes } = build();
    const shown = await preview(app, null, "Words.");
    set(fakes, "Support email", "new-support@example.org");

    expect(draftParts((await sent(app, shown.previewId)).draft!).to).toBe("new-support@example.org");
  });

  it("and the last one they gave when Google can't be reached now", async () => {
    const { app, fakes, files } = build();
    const shown = await preview(app, null, "Words.");
    fakes.openSheets = () => Promise.reject(Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }));

    expect(draftParts((await sent(app, shown.previewId)).draft!).to).toBe("support@example.org");
    expect(files.files.size).toBe(1);
  });

  it("and the report is saved, with the last address, when Google never answers", async () => {
    const { app, fakes, files } = build();
    const shown = await preview(app, null, "Words.");
    const never = () => new Promise<never>(() => undefined);
    fakes.whoAmI = never;
    fakes.openSheets = never;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const answer = sent(app, shown.previewId);
    await vi.advanceTimersByTimeAsync(SEND_WAITS_FOR_ACCOUNT_MS);
    expect(files.files.size).toBe(1); // Saved before Settings are asked.
    await vi.advanceTimersByTimeAsync(WAIT_FOR_SETTINGS_MS);

    expect(draftParts((await answer).draft!).to).toBe("support@example.org");
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["Settings couldn't be read just before", {}, true],
    ["a setting needs fixing", { Signer: "" }, false],
  ])("and the same when Google never answers and %s, so they are read again first", async (_what, settings, down) => {
    const { app, fakes, files } = build({ settings });
    await get(app, "/api/months");
    if (down) fakes.openSheets = () => Promise.reject(Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }));
    await get(app, "/api/months");
    const shown = await preview(app, null, "Words.");
    const never = () => new Promise<never>(() => undefined);
    fakes.whoAmI = never;
    fakes.openSheets = never;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const answer = sent(app, shown.previewId);
    await vi.advanceTimersByTimeAsync(SETTINGS_WAIT_MS + SEND_WAITS_FOR_ACCOUNT_MS);
    expect(files.files.size).toBe(1);
    await vi.advanceTimersByTimeAsync(WAIT_FOR_SETTINGS_MS);

    expect(draftParts((await answer).draft!).to).toBe("support@example.org");
  });
});

describe("the email draft", () => {
  const ID = parseRunId("20261102-100000-aaaaaa")!;
  const draft = (email: string | null) =>
    supportDraft({ email, id: ID, code: "step-failed", version: "0.1.0", saved: "mac-only" });

  it("holds the report's name, one sentence on what went wrong, where the report is and the version, no more", async () => {
    const { app } = build();
    const shown = await preview(app, await problemOf(app, "demo-secret-error"), "My own words.");

    const parts = draftParts((await sent(app, shown.previewId)).draft!);

    expect(parts).toEqual({
      to: "support@example.org",
      names: ["subject", "body"],
      fields: {
        subject: shown.reportName,
        body: [
          "A step of the run failed.",
          "The report is on my Mac only, in the app's problem-reports folder.",
          `App version: ${VERSION}`,
        ].join("\r\n"),
      },
    });
  });

  it.each(PROBLEM_CODES)("is one short link with nothing raw in it, for %s", (code) => {
    const link = supportDraft({ email: "support@example.org", id: ID, code, version: "0.1.0", saved: "mac-only" })!;
    expect(link).toMatch(/^mailto:support%?[^?&\s"<>]*\?subject=[^?&\s"<>]+&body=[^?&\s"<>]+$/);
    expect(link.length).toBeLessThan(600);
    expect(draftParts(link).fields.body).toContain(PROBLEM_WORDS[code].stuck);
  });

  it.each(["support@example.org", "first.last+books@mail.example.org", "o'brien@example.org", "a_b-c@example.org"])(
    "goes to a plain address as it is: %s",
    (email) => {
      expect(draftParts(draft(email)!).to).toBe(email);
    },
  );

  // Settings take any text with one @ and a dot after it.
  it.each([
    ["none in Settings", null],
    ["an empty one", ""],
    ["one that adds a header", "support@example.org?bcc=someone%40example.net"],
    ["one that adds a header after its name", "support?cc=x&to=y@example.org"],
    ["one that names a second address", "someone%40example.net,support@example.org"],
    ["two parted by a semicolon", "someone;support@example.org"],
    ["an encoded line break", "support%0Abcc@example.org"],
    ["a name with its address in brackets", "Support<support@example.org>"],
    ["letters outside ASCII", "süpport@example.org"],
    ["a look-alike letter in the domain", "support@exаmple.org"],
    ["a dot at the start of its domain", "support@.example.org"],
    ["a very long one", `${"x".repeat(300)}@example.org`],
  ])("isn't made for %s", (_what, email) => {
    expect(draft(email)).toBeNull();
  });

  it("isn't given for such an address in Settings, and the answer says what to do instead", async () => {
    const { app, files } = build({ settings: { "Support email": "support@example.org?bcc=someone%40example.net" } });
    const shown = await preview(app, null, "Words.");

    const answer = await sent(app, shown.previewId);

    expect(answer).toMatchObject({ draft: null, message: SAVED_NO_DRAFT });
    expect(JSON.stringify(answer)).not.toContain("someone");
    expect(files.files.size).toBe(1);
  });
});

describe("real values planted in every input", () => {
  it("are in neither the report, the draft, the answer, the list nor support's log, only in the error file", async () => {
    const planted = { Signer: "Erika Example", "Support name": "Sam Supporter", "Program name": "Canary Program" };
    const { app, files, served } = build({
      settings: planted,
      person: { name: "canary-user" },
      thisMac: { host: "Canary-Mac#aaaabbbb", pid: 4242, processAlive: (pid) => pid === 4242 },
    });
    const problemId = await problemOf(app, "demo-secret-error");
    const words = `${Object.values(planted).join(", ")}, canary-user on Canary-Mac, ${FINANCE}, ${IBAN}`;
    const shown = await preview(app, problemId, words);

    const answer = await sent(app, shown.previewId);
    const list = await support(app);

    const id = idOf(shown);
    const report = files.files.get(`${id}.txt`)!;
    const names = [...files.files.keys()].join("\n");
    // The list names support for the admin's own screen; the draft is addressed to them, and says no more.
    const { to, ...draft } = draftParts(answer.draft!);
    expect(to).toBe("support@example.org");
    const said = { ...answer, draft };
    const outputs = [report, names, JSON.stringify(said), JSON.stringify(list.unsent), served.join("\n")];
    const real = [...Object.values(planted), "canary-user", "Canary-Mac", "aaaabbbb", ...Object.values(SECRETS)];
    for (const out of outputs) {
      for (const value of [...real, "support@example.org", "DE00", "1234 5678", "made-at-launch"])
        expect(out).not.toContain(value);
    }
    expect(JSON.stringify(said)).not.toContain("…"); // None of the admin's words, not even cleaned.
    expect(checkReport(report, real, { runs: ["Fail with a secret"] })).toEqual({ ok: true });
    expect(files.files.get(`${id}-error.txt`)).toContain(SECRETS.words);
  });
});
