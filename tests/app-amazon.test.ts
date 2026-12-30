// Seam 1 (#44, #69): Amazon sign-in, the session check and the banner through the app's HTTP API, in-process on the
// fake ports. The app's Amazon profile is a FakeAmazonSession, so no test opens a browser. Until #70 adds the first
// real run that uses Amazon, a test-only kind stands in for it (Q6). Synthetic data: demo people, Macs and IDs.

import { describe, expect, it } from "vitest";
import type { AmazonRefusal, AmazonView, Refused, ReportPreview, SupportView } from "../src/app/api";
import { createApp, type AppOptions } from "../src/app/server/app";
import { memoryAssets } from "../src/app/server/assets";
import { RUN_KINDS, type RunKinds } from "../src/app/server/runs";
import { amazonPanelReducer, amazonPanelView, initialAmazonPanel } from "../src/app/web/amazon-panel";
import { FakeAmazon } from "../src/sandbox/fakes/amazon";
import { FakeAmazonSession } from "../src/sandbox/fakes/amazon-session";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { AMAZON_TEXT, SIGN_IN_WAIT_MS } from "../src/shared/amazon/session";
import { parseConfig } from "../src/shared/config";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { type Program, programFromConfig } from "../src/shared/program";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB, readRecord } from "../src/shared/run-lock/record";
import { fillSettings } from "./helpers/settings";

const PORT = 4321;
const TOKEN = "made-at-launch-for-this-test";
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const FINANCE = "demo-test-copy";
const TOOL = "demo-tool-test";
const ORDER = "302-0000000-0000001";

const PROGRAM: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: FINANCE,
    testToolSpreadsheetId: TOOL,
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

/** A test-only run that uses Amazon (Q6): a step before, the Amazon step, and a step after. */
const DEMO_AMAZON = "demo-amazon";
const KINDS: RunKinds = {
  ...RUN_KINDS,
  [DEMO_AMAZON]: {
    what: "Get the demo invoices",
    usesAmazon: true,
    steps: async ({ amazon }) => [
      { name: "Before Amazon", run: async (ctx) => ctx.line("before Amazon") },
      {
        name: "Amazon invoices",
        amazon: true,
        run: async (ctx) => {
          const docs = await (await amazon()).port.loadOrderDocuments(ORDER);
          ctx.line(`Amazon: ${docs.length} documents`);
        },
      },
      { name: "After Amazon", run: async (ctx) => ctx.line("after Amazon") },
    ],
    finished: () => "Got the demo invoices",
  },
};

interface Built {
  app: ReturnType<typeof createApp>;
  fakes: FakePorts;
  session: FakeAmazonSession;
  amazon: FakeAmazon;
  logged: string[];
}

/** The tool spreadsheet's Settings are filled from the program (`opts.program`, else PROGRAM), then `settings`. */
function build(
  opts: Partial<AppOptions> & { profile?: FakeAmazonSession["profile"]; settings?: Record<string, string> } = {},
): Built {
  const session = new FakeAmazonSession({ profile: opts.profile ?? "none" });
  const amazon = new FakeAmazon();
  const fakes = fakePorts(PROGRAM, { now: new Date("2026-11-02T09:00:00.000Z"), amazonSession: session, amazon });
  void fakes.sheet(TOOL).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  // The tool spreadsheet in its Tool folder, where a run's log goes (#52b §2.9).
  fakes.drive.placeSpreadsheet(
    fakes.drive.addPath(["Demo tool (test copy)"]),
    TOOL,
    "Demo tool (test copy) – settings and state",
  );
  void fillSettings(fakes, TOOL, opts.program ?? PROGRAM, opts.settings);
  const logged: string[] = [];
  const app = createApp({
    token: TOKEN,
    workFolder: "/demo/downloads",
    port: PORT,
    person: { name: "the admin" },
    program: PROGRAM,
    ports: () => fakes,
    production: false,
    screens: memoryAssets({ "index.html": "<div id=root></div>" }),
    log: (l) => void logged.push(l),
    thisMac: { host: "Admin-Mac#aaaabbbb", pid: 4242, processAlive: () => false },
    runKinds: KINDS,
    ...opts,
  });
  return { app, fakes, session, amazon, logged };
}

type App = Built["app"];

function get(app: App, path: string): Promise<Response> {
  return Promise.resolve(app.request(path, { headers: { host: HOST, cookie: `books-token=${TOKEN}` } }));
}

function post(app: App, path: string, body: unknown = {}, origin: string | null = ORIGIN): Promise<Response> {
  const headers: Record<string, string> = {
    host: HOST,
    cookie: `books-token=${TOKEN}`,
    "content-type": "application/json",
  };
  if (origin) headers.origin = origin;
  return Promise.resolve(app.request(path, { method: "POST", headers, body: JSON.stringify(body) }));
}

async function amazonView(app: App): Promise<AmazonView> {
  return (await (await get(app, "/api/amazon")).json()) as AmazonView;
}

/** Lets the background wait for the window go on, as the event loop does between requests. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

async function events(app: App, runId: string): Promise<{ type: string; [k: string]: unknown }[]> {
  const text = await (await get(app, `/api/runs/${runId}/events`)).text();
  return text
    .split("\n\n")
    .map((block) => block.split("\n").find((l) => l.startsWith("data: ")))
    .filter((l): l is string => l !== undefined)
    .map((l) => JSON.parse(l.slice("data: ".length)) as { type: string });
}

function lockRun(fakes: FakePorts): string {
  return readRecord(
    fakes
      .sheet(TOOL)
      .tab(RUN_LOCK_TAB)
      .grid.map((r) => r.map((c) => c.text)),
  ).record.run;
}

const SIGNED_OUT: AmazonView = { state: "signed-out", banner: AMAZON_TEXT.banner, reason: null };
const UNCHECKED: AmazonView = { state: "unchecked", banner: AMAZON_TEXT.unchecked, reason: null };
const SIGNING_IN: AmazonView = { state: "signing-in", message: AMAZON_TEXT.signingIn, then: null };
const SIGNED_IN: AmazonView = { state: "signed-in", runRefused: null };

describe("GET /api/amazon: the banner's state (story 80)", () => {
  it("is no-store, with no check, when the program buys nothing from Amazon", async () => {
    const { app, session } = build({ program: { ...PROGRAM, amazonStore: null } });
    expect(await amazonView(app)).toEqual({ state: "no-store" });
    expect(session.quietChecks).toBe(0);
  });

  it("takes the store from Settings, not config.json (#51 step 7)", async () => {
    const { app, session } = build({ settings: { "Amazon store": "" } });
    expect(await amazonView(app)).toEqual({ state: "no-store" });
    expect(session.quietChecks).toBe(0);
  });

  it("names a store the app can't read yet", async () => {
    const { app, session } = build({ program: { ...PROGRAM, amazonStore: "www.amazon.com" } });
    expect(await amazonView(app)).toEqual({
      state: "unsupported",
      message: "The app reads only www.amazon.de so far. Ask support about www.amazon.com.",
    });
    expect(session.quietChecks).toBe(0);
  });

  it("reads the store typed as amazon.de, without www, as the store it supports", async () => {
    const { app } = build({ program: { ...PROGRAM, amazonStore: "amazon.de" }, profile: "persistent" });
    expect(await amazonView(app)).toEqual(SIGNED_IN);
  });

  it.each([
    ["none", SIGNED_OUT],
    ["session-only", SIGNED_OUT],
    ["missing", SIGNED_OUT],
    ["persistent", SIGNED_IN],
  ] as const)("with the profile %s, a quiet check gives the state once per launch", async (profile, view) => {
    const { app, session } = build({ profile });
    expect(await amazonView(app)).toEqual(view);
    expect(await amazonView(app)).toEqual(view);
    expect(session.quietChecks).toBe(1);
    expect(session.windowsOpened).toBe(0);
  });

  it("writes nothing to the finance sheet or the tool spreadsheet (story 14)", async () => {
    const { app, fakes } = build();
    const toolWrites = fakes.sheet(TOOL).writes.length;
    await amazonView(app);
    expect(fakes.sheet(FINANCE).writes).toEqual([]);
    expect(fakes.sheet(TOOL).writes.length).toBe(toolWrites);
  });

  it.each<[string, Partial<FakeAmazonSession>, string, string]>([
    [
      "Chromium isn't there",
      { openFails: new Error("Executable doesn't exist") },
      "Executable doesn't exist",
      AMAZON_TEXT.windowFailed,
    ],
    [
      "the window from before is still open",
      { inUseElsewhere: true },
      "The profile is in use",
      AMAZON_TEXT.inUseElsewhere,
    ],
  ])(
    "offers Sign In to Amazon, and doesn't say signed out, when the quiet check fails since %s; a click gives the problem",
    async (_why, state, said, sentence) => {
      const { app, session, logged, fakes } = build({ profile: "persistent" });
      Object.assign(session, state);
      const written = fakes.spreadsheets.journal.length;
      expect(await amazonView(app)).toEqual(UNCHECKED);
      // It doesn't try again on every read.
      expect(await amazonView(app)).toEqual(UNCHECKED);
      expect([session.quietChecks, session.windowsOpened]).toEqual([1, 0]);
      expect(logged).toEqual([`Amazon quiet check: ${said}`]);
      // At launch it is no problem, and nothing was written.
      const support = async () => ((await (await get(app, "/api/support")).json()) as SupportView).problemId;
      expect(await support()).toBeNull();
      expect(fakes.spreadsheets.journal.length).toBe(written);
      expect(amazonPanelView(amazonPanelReducer(initialAmazonPanel, { type: "view", view: UNCHECKED }))).toMatchObject({
        banner: { text: AMAZON_TEXT.unchecked, signIn: { label: "Sign In to Amazon", disabled: false } },
        problemId: null,
      });

      const { error, problemId } = (await (await post(app, "/api/amazon/sign-in")).json()) as Refused;
      expect([error, problemId]).toEqual([sentence, await support()]);
      expect(await amazonView(app)).toEqual(UNCHECKED);
    },
  );

  it("is signed in after a click, when the check at launch failed and Amazon was signed in all along", async () => {
    const { app, session } = build({ profile: "persistent" });
    session.inUseElsewhere = true;
    expect(await amazonView(app)).toEqual(UNCHECKED);
    session.inUseElsewhere = false;
    expect(await (await post(app, "/api/amazon/sign-in")).json()).toEqual(SIGNED_IN);
  });
});

describe("POST /api/amazon/sign-in (stories 77 and 78)", () => {
  it("says so and closes the window at once when the profile is already signed in", async () => {
    const { app, session } = build({ profile: "persistent" });
    const res = await post(app, "/api/amazon/sign-in");
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual(SIGNED_IN);
    expect([session.windowsOpened, session.windowsOpen]).toEqual([1, 0]);
  });

  it("waits while the admin signs in in the window, then is signed in and closes it", async () => {
    const { app, session } = build();
    const res = await post(app, "/api/amazon/sign-in");
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual(SIGNING_IN);
    expect(await amazonView(app)).toEqual(SIGNING_IN);
    expect(session.waits).toEqual([SIGN_IN_WAIT_MS]);

    session.finish("loaded", "persistent");
    await settle();

    expect(await amazonView(app)).toEqual(SIGNED_IN);
    expect([session.windowsOpened, session.windowsOpen]).toEqual([1, 0]);
  });

  it("says the sign-in won't last without Keep me signed in, and a second sign-in then works (story 78)", async () => {
    const { app, session } = build();
    await post(app, "/api/amazon/sign-in");
    session.finish("loaded", "session-only");
    await settle();
    expect(await amazonView(app)).toEqual({ ...SIGNED_OUT, reason: AMAZON_TEXT.wontLast });
    expect(session.windowsOpen).toBe(0);

    await post(app, "/api/amazon/sign-in");
    session.finish("loaded", "persistent");
    await settle();
    expect(await amazonView(app)).toEqual(SIGNED_IN);
  });

  it.each([
    ["the window closed", "closed", "missing", AMAZON_TEXT.closed],
    ["the time ran out", "timed-out", "missing", AMAZON_TEXT.timedOut],
    ["the cookie wasn't saved", "loaded", "missing", AMAZON_TEXT.notSaved],
  ] as const)("says why when %s, and the window is closed", async (_what, outcome, cookies, reason) => {
    const { app, session } = build();
    await post(app, "/api/amazon/sign-in");
    session.finish(outcome, cookies);
    await settle();
    expect(await amazonView(app)).toEqual({ ...SIGNED_OUT, reason });
    expect(session.windowsOpen).toBe(0);
  });

  it.each([
    { outcome: "closed", why: "Amazon's own sign-in (a passkey, the Amazon app) closed the window" },
    { outcome: "timed-out", why: "the window never got past Amazon's page after the sign-in" },
  ] as const)(
    "is signed in when $outcome with a lasting cookie that arrived in this window: $why",
    async ({ outcome }) => {
      const { app, session } = build();
      await post(app, "/api/amazon/sign-in");
      session.finish(outcome, "persistent");
      await settle();
      expect(await amazonView(app)).toEqual(SIGNED_IN);
      expect(session.windowsOpen).toBe(0);
      expect(session.profile).toBe("persistent");
    },
  );

  it("stays signed out when the window closes with a lasting cookie that was there before Amazon asked for a sign-in", async () => {
    const { app, session } = build({ profile: "persistent" });
    session.scripts = [{ landed: "signin" }];
    expect(await (await post(app, "/api/amazon/sign-in")).json()).toEqual(SIGNING_IN);
    session.finish("closed");
    await settle();
    expect(await amazonView(app)).toEqual({ ...SIGNED_OUT, reason: AMAZON_TEXT.closed });
    expect(session.windowsOpen).toBe(0);
  });

  it("is signed in again after Amazon signed the profile out, when Amazon's own sign-in renewed the cookie and closed the window", async () => {
    const { app, session } = build({ profile: "persistent" });
    session.scripts = [{ landed: "signin" }];
    expect(await (await post(app, "/api/amazon/sign-in")).json()).toEqual(SIGNING_IN);
    session.finish("closed", "persistent");
    await settle();
    expect(await amazonView(app)).toEqual(SIGNED_IN);
    expect(session.windowsOpen).toBe(0);
  });

  it("waits on a CAPTCHA for the admin to solve it in the window", async () => {
    const { app, session } = build();
    session.scripts = [{ landed: "captcha" }];
    expect(await (await post(app, "/api/amazon/sign-in")).json()).toEqual(SIGNING_IN);
    expect(session.windowsOpen).toBe(1);
  });

  it("closes the window on a page it doesn't know, and names support", async () => {
    const { app, session } = build();
    session.scripts = [{ landed: "foreign" }];
    const res = await post(app, "/api/amazon/sign-in");
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({
      state: "unexpected",
      message: AMAZON_TEXT.unexpected,
      problemId: expect.any(String),
    });
    expect(session.windowsOpen).toBe(0);
  });

  it("brings the open window to the front on a second sign-in, and opens no other", async () => {
    const { app, session } = build();
    await post(app, "/api/amazon/sign-in");
    expect((await post(app, "/api/amazon/sign-in")).status).toBe(202);
    expect([session.windowsOpened, session.fronted]).toEqual([1, 1]);
  });

  it("refuses with 409 when the profile is open in another browser", async () => {
    const { app, session } = build();
    session.inUseElsewhere = true;
    const res = await post(app, "/api/amazon/sign-in");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: AMAZON_TEXT.inUseElsewhere, problemId: expect.any(String) });
  });

  it.each<[string, Partial<FakeAmazonSession>, number, string, string]>([
    [
      "Chromium isn't there",
      { openFails: new Error("Executable doesn't exist") },
      502,
      AMAZON_TEXT.windowFailed,
      "Error",
    ],
    [
      "the window from before is still open",
      { inUseElsewhere: true },
      409,
      AMAZON_TEXT.inUseElsewhere,
      "AmazonProfileInUseError",
    ],
  ])(
    "keeps a problem when the window doesn't open, and its answer names it: %s",
    async (_why, state, status, sentence, errorClass) => {
      const { app, session, logged } = build();
      Object.assign(session, state);
      const res = await post(app, "/api/amazon/sign-in");
      const { error, problemId } = (await res.json()) as Refused;
      // The sentence is the one the app has for the cause.
      expect([res.status, error]).toEqual([status, sentence]);
      expect(await (await get(app, `/api/problems/${problemId}`)).json()).toEqual({
        problemId,
        sameAs: problemId,
        title: "Amazon sign-in didn't start",
        stuck: PROBLEM_WORDS["amazon-window-failed"].stuck,
        kept: "Nothing was changed.",
        works: [PROBLEM_WORDS["amazon-window-failed"].works],
        canStartAgain: true,
      });
      // The report and support's line tell the causes apart, by the error's class.
      const report = await post(app, "/api/problems/report/preview", { problemId, words: "" });
      expect(((await report.json()) as ReportPreview).text).toContain(`Error: ${errorClass}\n`);
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatch(
        new RegExp(`^Amazon window: amazon-window-failed \\(problem ${problemId}\\) ${errorClass}( at src/|$)`),
      );
      // Sign In to Amazon still stands.
      expect(await amazonView(app)).toEqual(SIGNED_OUT);
    },
  );

  it("keeps one problem for the same cause met again, and another for another cause", async () => {
    const { app, session } = build();
    const failed = async () => ((await (await post(app, "/api/amazon/sign-in")).json()) as Refused).problemId;
    session.inUseElsewhere = true;
    const first = await failed();
    expect(await failed()).toBe(first);
    session.inUseElsewhere = false;
    session.openFails = new Error("Executable doesn't exist");
    expect(await failed()).not.toBe(first);
  });

  it("names the same problem in the answer to a Start whose check of Amazon can't open the window", async () => {
    const { app, fakes, session } = build();
    session.openFails = new Error("Executable doesn't exist");
    const res = await post(app, "/api/runs", { kind: DEMO_AMAZON });
    expect([res.status, await res.json()]).toEqual([
      502,
      { error: AMAZON_TEXT.windowFailed, problemId: expect.any(String) },
    ]);
    expect(lockRun(fakes)).toBe("");
  });

  it("says that Amazon couldn't be reached, and to check the connection, when the page can't load for want of one", async () => {
    const { app, session, logged } = build();
    session.loadFails = new Error("page.goto: net::ERR_INTERNET_DISCONNECTED at https://amazon.example/planted");
    const res = await post(app, "/api/amazon/sign-in");
    const { error, problemId } = (await res.json()) as Refused;
    expect([res.status, error]).toEqual([502, AMAZON_TEXT.unreachable]);
    // Nothing says that the rest works: without internet the months can't be read either.
    expect(await (await get(app, `/api/problems/${problemId}`)).json()).toEqual({
      problemId,
      sameAs: problemId,
      title: "Amazon sign-in didn't start",
      stuck: "The app couldn't reach Amazon.",
      kept: "Nothing was changed.",
      works: [
        "Amazon sign-in works again once the app can reach Amazon. Check the internet connection, then try again.",
      ],
      canStartAgain: true,
    });
    const report = await post(app, "/api/problems/report/preview", { problemId, words: "" });
    expect(((await report.json()) as ReportPreview).text).toContain("Error: AmazonUnreachableError\n");
    expect(logged).toEqual([
      expect.stringMatching(
        /^Amazon window: amazon-unreachable \(problem [0-9a-f]{16}\) AmazonUnreachableError at src\/.*, net::ERR_INTERNET_DISCONNECTED$/,
      ),
    ]);
    expect(await amazonView(app)).toEqual(SIGNED_OUT);
  });

  it("puts Chromium's name for a page that didn't load on support's line, and nothing else of the error's text", async () => {
    const { app, session, logged } = build();
    session.loadFails = new Error("page.goto: net::ERR_CERT_DATE_INVALID at https://amazon.example/planted");
    expect((await post(app, "/api/amazon/sign-in")).status).toBe(502);
    expect(logged[0]).toMatch(/^Amazon window: amazon-window-failed .*, net::ERR_CERT_DATE_INVALID$/);
    expect(logged[0]).not.toMatch(/planted|amazon\.example|page\.goto/);
  });

  it.each([
    ["signed out", "none", SIGNED_OUT],
    ["not known, since the check at launch failed", "persistent", UNCHECKED],
  ] as const)(
    "is a cancel when the admin closes the window while Amazon loads: no problem is kept, and it is as before, %s",
    async (_state, profile, before) => {
      const { app, session, logged } = build({ profile });
      session.inUseElsewhere = true;
      expect(await amazonView(app)).toEqual(before);
      session.inUseElsewhere = false;
      logged.length = 0;
      session.loadFails = new Error("page.goto: net::ERR_ABORTED; maybe frame was detached?");
      session.closedWhileLoading = true;
      const res = await post(app, "/api/amazon/sign-in", { then: DEMO_AMAZON });
      expect([res.status, await res.json()]).toEqual([202, { ...before, reason: AMAZON_TEXT.closed }]);
      expect(((await (await get(app, "/api/support")).json()) as SupportView).problemId).toBeNull();
      expect(logged).toEqual(["Amazon window: closed while Amazon was loading"]);
      // The run it was for doesn't wait: the next sign-in is for itself.
      session.loadFails = null;
      const next = (await (await post(app, "/api/amazon/sign-in")).json()) as AmazonView;
      expect(next).toEqual(profile === "none" ? SIGNING_IN : SIGNED_IN);
    },
  );

  it("refuses a Start whose window the admin closed while Amazon loaded, in one sentence and with no problem", async () => {
    const { app, fakes, session } = build();
    session.loadFails = new Error("page.goto: net::ERR_ABORTED; maybe frame was detached?");
    session.closedWhileLoading = true;
    const res = await post(app, "/api/runs", { kind: DEMO_AMAZON });
    expect([res.status, await res.json()]).toEqual([409, { error: AMAZON_TEXT.closed }]);
    expect(lockRun(fakes)).toBe("");
  });

  it("isn't called a lost connection to Google when Amazon can't be reached", async () => {
    const { app, session } = build();
    session.openFails = Object.assign(new Error("connect"), { code: "ENOTFOUND", syscall: "connect" });
    const { problemId } = (await (await post(app, "/api/amazon/sign-in")).json()) as Refused;
    expect(await (await get(app, `/api/problems/${problemId}`)).json()).toMatchObject({
      stuck: PROBLEM_WORDS["amazon-window-failed"].stuck,
    });
  });

  it("refuses with 422 when there's no store, or the app can't read it", async () => {
    const none = build({ program: { ...PROGRAM, amazonStore: null } });
    const res = await post(none.app, "/api/amazon/sign-in");
    expect([res.status, await res.json()]).toEqual([422, { error: AMAZON_TEXT.noStore }]);
    const other = build({ program: { ...PROGRAM, amazonStore: "www.amazon.com" } });
    expect((await post(other.app, "/api/amazon/sign-in")).status).toBe(422);
    expect([none.session.windowsOpened, other.session.windowsOpened]).toEqual([0, 0]);
  });

  it("refuses a sign-in that doesn't come from the app's own page", async () => {
    const { app, session } = build();
    expect((await post(app, "/api/amazon/sign-in", {}, null)).status).toBe(403);
    expect(session.windowsOpened).toBe(0);
  });

  it("is allowed while another Mac's run holds the lock: sign-in writes no records", async () => {
    const { app, fakes, session } = build();
    plantSupport(fakes);
    expect((await post(app, "/api/amazon/sign-in")).status).toBe(202);
    expect(session.windowsOpened).toBe(1);
  });

  it("Cancel closes the window, and the state is signed out with no reason", async () => {
    const { app, session } = build();
    await post(app, "/api/amazon/sign-in");
    const res = await post(app, "/api/amazon/sign-in/cancel");
    expect(res.status).toBe(202);
    await settle();
    expect(await res.json()).toEqual(SIGNED_OUT);
    expect(await amazonView(app)).toEqual(SIGNED_OUT);
    expect(session.windowsOpen).toBe(0);
  });
});

describe("POST /api/runs for a run that uses Amazon (story 79)", () => {
  it("answers 428 when signed out, leaves the window open on Amazon's page and never touches the lock", async () => {
    const { app, fakes, session } = build();
    const toolWrites = fakes.sheet(TOOL).writes.length;

    const res = await post(app, "/api/runs", { kind: DEMO_AMAZON });

    expect(res.status).toBe(428);
    expect(await res.json()).toEqual({ error: AMAZON_TEXT.banner, amazon: SIGNING_IN, run: "Get the demo invoices" });
    expect(session.windowsOpen).toBe(1);
    expect(fakes.sheet(TOOL).writes.length).toBe(toolWrites);
    expect(lockRun(fakes)).toBe("");
  });

  it("Sign In Now: the lock stays free while the window is open, then the run starts once signed in", async () => {
    const { app, fakes, session, amazon } = build();
    await post(app, "/api/runs", { kind: DEMO_AMAZON });

    const res = await post(app, "/api/amazon/sign-in", { then: DEMO_AMAZON });
    expect(await res.json()).toEqual({ ...SIGNING_IN, then: AMAZON_TEXT.thenRun("Get the demo invoices") });
    expect(session.windowsOpened).toBe(1);
    expect(await (await get(app, "/api/lock")).json()).toEqual({ state: "free" });
    expect(await (await get(app, "/api/runs/current")).json()).toBeNull();

    session.finish("loaded", "persistent");
    await settle();

    const current = (await (await get(app, "/api/runs/current")).json()) as { runId: string; what: string };
    expect(current.what).toBe("Get the demo invoices");
    expect((await events(app, current.runId)).at(-1)).toEqual({ type: "done", outcome: "finished", counts: {} });
    expect(amazon.calls.load).toEqual([ORDER]);
    expect(lockRun(fakes)).toBe("");
    expect(await amazonView(app)).toEqual(SIGNED_IN);
  });

  it("Sign In Now: the run doesn't start while Settings need fixing, and the reason comes back (#51, Q8)", async () => {
    const { app, fakes, session } = build({ settings: { Signer: "" } });

    await post(app, "/api/amazon/sign-in", { then: DEMO_AMAZON });
    session.finish("loaded", "persistent");
    await settle();

    const view = await amazonView(app);
    expect(view).toEqual({
      state: "signed-in",
      runRefused: expect.stringContaining("Row 26, Signer: Fill in its Value."),
      problemId: expect.any(String),
    });
    expect(await (await get(app, "/api/runs/current")).json()).toBeNull();
    expect(fakes.sheet(TOOL).writes).toEqual([]);
  });

  it("Sign In Now: the run doesn't start once Shared drive names a drive the tool spreadsheet isn't on (#416)", async () => {
    const { app, fakes, session } = build();
    await post(app, "/api/amazon/sign-in", { then: DEMO_AMAZON });
    // Settings were good at the click, and name another drive by the time Amazon is signed in.
    fakes.drive.driveOf = async () => "another-drive";
    session.finish("loaded", "persistent");
    await settle();

    expect(await amazonView(app)).toEqual({
      state: "signed-in",
      runRefused: expect.stringContaining("Shared drive: the tool spreadsheet isn't on this drive."),
      problemId: expect.any(String),
    });
    expect(await (await get(app, "/api/runs/current")).json()).toBeNull();
    expect(fakes.sheet(TOOL).writes).toEqual([]);
  });

  it("Sign In Now: while the run is going, the screen's next read tells the run panel to look for it", async () => {
    const { app, session, amazon } = build();
    // The Amazon step takes a while, as a real one does: it is still going when the screen reads again.
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    amazon.loadOrderDocuments = async () => {
      await held;
      return [];
    };
    const start = await post(app, "/api/runs", { kind: DEMO_AMAZON });
    let panel = amazonPanelReducer(initialAmazonPanel, {
      type: "run-refused",
      kind: "mark-no-receipt",
      refusal: (await start.json()) as AmazonRefusal,
    });
    panel = amazonPanelReducer(panel, { type: "sent", what: "choice" });
    const signIn = await post(app, "/api/amazon/sign-in", { then: DEMO_AMAZON });
    panel = amazonPanelReducer(panel, { type: "view", view: (await signIn.json()) as AmazonView });

    session.finish("loaded", "persistent");
    await settle();
    const current = (await (await get(app, "/api/runs/current")).json()) as { runId: string; state: string };
    expect(current.state).toBe("running");

    panel = amazonPanelReducer(panel, { type: "view", view: await amazonView(app) });
    const shown = amazonPanelView(panel);
    release();
    await events(app, current.runId);

    expect([shown.runStarted, shown.runRefused]).toEqual([true, null]);
  });

  it("Run Without Amazon: runs everything else, says so first, and never calls Amazon", async () => {
    const { app, fakes, session, amazon } = build();
    await post(app, "/api/runs", { kind: DEMO_AMAZON });
    await post(app, "/api/amazon/sign-in/cancel");

    const res = await post(app, "/api/runs", { kind: DEMO_AMAZON, amazon: "skip" });

    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    expect(await events(app, runId)).toEqual([
      { type: "line", text: AMAZON_TEXT.skipLine },
      { type: "step", n: 1, of: 2, name: "Before Amazon" },
      { type: "line", text: "before Amazon" },
      { type: "step", n: 2, of: 2, name: "After Amazon" },
      { type: "line", text: "after Amazon" },
      { type: "done", outcome: "finished", counts: {} },
    ]);
    expect(amazon.calls.load).toEqual([]);
    expect(session.windowsOpened).toBe(1);
    expect(lockRun(fakes)).toBe("");
  });

  it("Sign In Now, then the window closed: no run starts and the lock is never written", async () => {
    const { app, fakes, session } = build();
    const toolWrites = fakes.sheet(TOOL).writes.length;
    await post(app, "/api/runs", { kind: DEMO_AMAZON });
    await post(app, "/api/amazon/sign-in", { then: DEMO_AMAZON });

    session.finish("closed");
    await settle();

    expect(await (await get(app, "/api/runs/current")).json()).toBeNull();
    expect(fakes.sheet(TOOL).writes.length).toBe(toolWrites);
    expect(await amazonView(app)).toEqual({ ...SIGNED_OUT, reason: AMAZON_TEXT.closed });
  });

  it("Sign In Now, then Amazon's own sign-in closed the window after the cookie was saved: the run starts", async () => {
    const { app, session, amazon } = build();
    await post(app, "/api/runs", { kind: DEMO_AMAZON });
    await post(app, "/api/amazon/sign-in", { then: DEMO_AMAZON });

    session.finish("closed", "persistent");
    await settle();

    const current = (await (await get(app, "/api/runs/current")).json()) as { runId: string; what: string };
    expect(current.what).toBe("Get the demo invoices");
    expect((await events(app, current.runId)).at(-1)).toEqual({ type: "done", outcome: "finished", counts: {} });
    expect(amazon.calls.load).toEqual([ORDER]);
    expect(await amazonView(app)).toEqual(SIGNED_IN);
  });

  it("Sign In Now, then another run takes the lock first: the run is refused with #53's text, and the sign-in counts", async () => {
    const { app, fakes, session } = build();
    await post(app, "/api/runs", { kind: DEMO_AMAZON });
    await post(app, "/api/amazon/sign-in", { then: DEMO_AMAZON });
    plantSupport(fakes);

    session.finish("loaded", "persistent");
    await settle();

    expect(await amazonView(app)).toEqual({
      state: "signed-in",
      runRefused:
        "A run is going on another Mac: Fill categories, started by Support S (support@example.org) (CLI fill-categories) at 09:55 on 02.11.2026. 1 of 1: Fill categories. Try again when it finishes.",
    });
    expect(await (await get(app, "/api/runs/current")).json()).toBeNull();
    expect(lockRun(fakes)).toBe(SUPPORT_RUN);
  });

  it("is refused with 409, and opens no window, while another run holds the lock", async () => {
    const { app, fakes, session } = build();
    plantSupport(fakes);
    expect((await post(app, "/api/runs", { kind: DEMO_AMAZON })).status).toBe(409);
    expect(session.windowsOpened).toBe(0);
  });

  it("when signed in, opens and closes the window once, then starts the run", async () => {
    const { app, session, amazon } = build({ profile: "persistent" });
    const res = await post(app, "/api/runs", { kind: DEMO_AMAZON });
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    expect((await events(app, runId)).at(-1)).toMatchObject({ outcome: "finished" });
    expect([session.windowsOpened, session.windowsOpen]).toEqual([1, 0]);
    expect(amazon.calls.load).toEqual([ORDER]);
  });

  it("refuses a sign-in with 409 while this app's run uses Amazon", async () => {
    const { app, session, amazon } = build({ profile: "persistent" });
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    amazon.loadOrderDocuments = async () => {
      await held;
      return [];
    };
    const { runId } = (await (await post(app, "/api/runs", { kind: DEMO_AMAZON })).json()) as { runId: string };
    await settle();

    expect(await amazonView(app)).toEqual({ state: "in-use", message: AMAZON_TEXT.runUsing });
    const res = await post(app, "/api/amazon/sign-in");
    expect([res.status, await res.json()]).toEqual([409, { error: AMAZON_TEXT.runUsing }]);
    expect(session.windowsOpened).toBe(1);

    release();
    await events(app, runId);
    await settle(); // The run releases the lock and Amazon just after its last event.
    expect(await amazonView(app)).toEqual(SIGNED_IN);
  });

  it("the Amazon window still open from the check: a second Start says to finish or cancel", async () => {
    const { app } = build();
    await post(app, "/api/runs", { kind: DEMO_AMAZON });
    const res = await post(app, "/api/runs", { kind: DEMO_AMAZON });
    expect([res.status, await res.json()]).toEqual([409, { error: AMAZON_TEXT.finishSigningIn }]);
  });

  it("with no store, runs without the Amazon steps, says nothing of it, and opens no window", async () => {
    const { app, session, amazon } = build({ program: { ...PROGRAM, amazonStore: null } });
    const { runId } = (await (await post(app, "/api/runs", { kind: DEMO_AMAZON })).json()) as { runId: string };
    const got = await events(app, runId);
    expect(got.filter((e) => e.type === "step").map((e) => e.name)).toEqual(["Before Amazon", "After Amazon"]);
    expect(got.some((e) => e.type === "line" && e.text === AMAZON_TEXT.skipLine)).toBe(false);
    expect([session.windowsOpened, amazon.calls.load]).toEqual([0, []]);
  });

  it("with a store the app can't read, runs without the Amazon steps and says why first", async () => {
    const { app, session } = build({ program: { ...PROGRAM, amazonStore: "www.amazon.com" } });
    const { runId } = (await (await post(app, "/api/runs", { kind: DEMO_AMAZON })).json()) as { runId: string };
    const got = await events(app, runId);
    expect(got[0]).toEqual({ type: "line", text: AMAZON_TEXT.unsupported("www.amazon.com") });
    expect(got.filter((e) => e.type === "step").map((e) => e.name)).toEqual(["Before Amazon", "After Amazon"]);
    expect(session.windowsOpened).toBe(0);
  });

  it("a lapse mid-run ends only the Amazon step: the next step runs, the run finishes, and the banner shows", async () => {
    const { app, amazon } = build({ profile: "persistent" });
    amazon.sessionLapseAt = ORDER;
    const { runId } = (await (await post(app, "/api/runs", { kind: DEMO_AMAZON })).json()) as { runId: string };

    const got = await events(app, runId);

    expect(got.filter((e) => e.type === "line").map((e) => e.text)).toEqual([
      "before Amazon",
      AMAZON_TEXT.lapseLine,
      "after Amazon",
    ]);
    expect(got.at(-1)).toMatchObject({ type: "done", outcome: "finished" });
    expect(await amazonView(app)).toEqual(SIGNED_OUT);
  });
});

describe("POST /api/runs for a run that doesn't use Amazon (Q2)", () => {
  it("starts Mark rows that need no receipt as today, with Amazon signed out: no check and no window", async () => {
    const { app, session } = build();
    const res = await post(app, "/api/runs", { kind: "mark-no-receipt" });
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    expect((await events(app, runId)).at(-1)).toMatchObject({ outcome: "finished" });
    expect([session.windowsOpened, session.quietChecks]).toEqual([0, 0]);
  });
});

const SUPPORT_RUN = "20261102-095500-cccccc";

/** Support's command-line run, refreshed a minute ago, from another Mac. */
function plantSupport(fakes: FakePorts): void {
  fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid[1] = [
    SUPPORT_RUN,
    "Support S (support@example.org)",
    "CLI fill-categories",
    "Fill categories",
    "2026-11-02T09:55:00+00:00",
    "2026-11-02T08:59:00.000Z",
    "1 of 1: Fill categories",
    "Support-Mac#sssstttt:101",
  ].map((t) => cell(t));
}
