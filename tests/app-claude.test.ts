// Seam 1: Claude's sign-in on this Mac through the app's HTTP API, in-process on the fakes. The check is a
// FakeClaudeSession, so nothing here starts Claude Code and nothing is sent anywhere. Synthetic data only.

import { describe, expect, it, vi } from "vitest";
import type { ClaudeView, ReportPreview, StuckView, SupportView } from "../src/app/api";
import type { AppOptions } from "../src/app/server/app";
import { CHECK_WHILE_RUNNING } from "../src/app/server/claude-state";
import { type LifetimeOptions, QUIT_WHILE_SAVING } from "../src/app/server/lifetime";
import { RUN_KINDS, type RunKinds } from "../src/app/server/runs";
import { FakeClaudeSession } from "../src/sandbox/fakes/claude-session";
import { cell } from "../src/sandbox/fakes/sheets";
import type { ClaudeCheck } from "../src/shared/reading/claude-status";
import {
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
  PROGRAM,
  TOOL,
} from "./helpers/app-context";

const STATUS = "/api/claude/status";
const CHECK = "/api/claude/check";
const ADMIN_ACCOUNT = "admin@example.org";
/** Settings' Support email in the demo. */
const SUPPORT_ACCOUNT = "support@example.org";
const NEVER = new Promise<void>(() => {});

const CHECKING: ClaudeView = { state: "checking", line: "Claude: checking...", on: false };
const signedIn = (account: string): ClaudeView => ({
  state: "signed-in",
  line: `Claude: signed in as ${account}`,
  on: true,
});
const SIGNED_IN = signedIn(ADMIN_ACCOUNT);
const NOT_SIGNED_IN: ClaudeView = {
  state: "not-signed-in",
  line: "Claude: not signed in, months run without it",
  on: false,
};
const NOT_ANSWERING: ClaudeView = {
  state: "not-answering",
  line: "Claude: not answering, months run without it",
  on: false,
};
const SUPPORTS: ClaudeView = {
  state: "support-account",
  line: "Claude is signed in with support's account. Sign in with your own, so this Mac uses your subscription.",
  on: false,
};

interface Claude extends Built {
  session: FakeClaudeSession;
  exit: ReturnType<typeof vi.fn>;
  /** Moves the clock to this many minutes after launch, and lets the idle stop look. */
  at: (minutes: number) => void;
}

/** The app launched on a Mac whose check does what `session` says, with a month to read and mark. */
async function launch(
  session: FakeClaudeSession,
  settings: Record<string, string> = {},
  opts: Partial<AppOptions> = {},
): Promise<Claude> {
  const on = demoFakes();
  on.fakes.claudeSession = session;
  for (const [name, value] of Object.entries(settings)) setSetting(on.fakes, name, value);
  await on.fakes
    .sheet(FINANCE)
    .addMonth(JANUARY, [
      line("06.01.2026", "Demo Market", "€12.34", "Groceries"),
      line("07.01.2026", "Demo Bank", "€3.00", "Bank Fees"),
    ]);
  let now = 0;
  const ticks: (() => void)[] = [];
  const exit = vi.fn();
  const lifetime: LifetimeOptions = {
    now: () => now,
    exit,
    update: null,
    changes: [],
    every: (_ms, fn) => void ticks.push(fn),
  };
  const at = (minutes: number): void => {
    now = minutes * 60_000;
    for (const tick of ticks) tick();
  };
  return { ...buildApp({ on, lifetime, ...opts }), session, exit, at };
}

function setSetting(fakes: Built["fakes"], name: string, value: string): void {
  fakes
    .sheet(TOOL)
    .tab("Settings")
    .grid.find((r) => r[0]!.text === name)![1] = cell(value);
}

const status = async ({ app }: Built): Promise<ClaudeView> => (await (await get(app, STATUS)).json()) as ClaudeView;

const support = async ({ app }: Built): Promise<SupportView> =>
  (await (await get(app, "/api/support")).json()) as SupportView;

/** Lets a check in the background end, as the event loop does between requests. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** Everything written to Google so far. */
const written = ({ fakes }: Built) => ({
  finance: [fakes.sheet(FINANCE).writes.length, fakes.sheet(FINANCE).batches.length],
  tool: [fakes.sheet(TOOL).writes.length, fakes.sheet(TOOL).batches.length],
  drive: [fakes.drive.files.length, fakes.drive.uploads.length, fakes.drive.moves.length],
  gmail: fakes.gmail.modified.length,
});

describe("the check at launch", () => {
  it.each<[string, ClaudeCheck, ClaudeView]>([
    ["signed in", { state: "signed-in", account: ADMIN_ACCOUNT }, SIGNED_IN],
    [
      "signed in, with no account printed",
      { state: "signed-in", account: null },
      { state: "signed-in", line: "Claude: signed in", on: true },
    ],
    ["not signed in", { state: "not-signed-in" }, NOT_SIGNED_IN],
    ["not answering", { state: "not-answering" }, NOT_ANSWERING],
    [
      "not installed",
      { state: "not-installed" },
      {
        state: "not-installed",
        line: "Claude Code isn't installed on this Mac, so months run without Claude. Call support.",
        on: false,
      },
    ],
    ["support's account", { state: "signed-in", account: SUPPORT_ACCOUNT }, SUPPORTS],
    ["support's account in capitals", { state: "signed-in", account: " Support@Example.ORG " }, SUPPORTS],
  ])("%s: gives the state, its line and whether Claude is on", async (_what, answer, view) => {
    const mac = await launch(new FakeClaudeSession(answer));
    await settle();
    expect(await status(mac)).toEqual(view);
  });

  it("is made once, by the launch: no read starts one", async () => {
    const mac = await launch(new FakeClaudeSession({ state: "not-signed-in" }));
    await settle();
    expect(mac.session.checks).toBe(1);
    for (let i = 0; i < 3; i++) await status(mac);
    await settle();
    expect(mac.session.checks).toBe(1);
  });

  it("says checking until it answers, then the answer", async () => {
    const { open, opened } = gate();
    const session = new FakeClaudeSession({ state: "signed-in", account: ADMIN_ACCOUNT });
    session.until = opened;
    const mac = await launch(session);
    expect(await status(mac)).toEqual(CHECKING);
    open();
    await settle();
    expect(await status(mac)).toEqual(SIGNED_IN);
  });

  it("that never answers leaves the app working: months, a run to its end, and Quit", async () => {
    const session = new FakeClaudeSession();
    session.until = NEVER;
    const mac = await launch(session);

    expect((await get(mac.app, "/api/months")).status).toBe(200);
    const started = await post(mac.app, "/api/runs", { kind: "mark-no-receipt" });
    expect(started.status).toBe(202);
    const { runId } = (await started.json()) as { runId: string };
    expect((await events(mac.app, runId)).at(-1)).toMatchObject({ type: "done", outcome: "finished" });
    expect(await status(mac)).toEqual(CHECKING);

    expect((await post(mac.app, "/api/quit")).status).toBe(202);
    await vi.waitFor(() => expect(mac.exit).toHaveBeenCalledWith("quit"));
  });

  it("makes none of the program's own ports early: the first request finds them as it would without the check", async () => {
    const on = demoFakes();
    const made: object[] = [];
    const { app, ctx } = buildApp({
      on,
      ports: () => {
        const ports = { ...on.fakes };
        made.push(ports);
        return ports;
      },
    });
    await settle();
    expect(made).toHaveLength(1); // The check's.
    expect((await get(app, "/api/months")).status).toBe(200);
    expect(ctx.portsFor(PROGRAM)).not.toBe(made[0]);
  });

  it("that never answers doesn't keep the app from stopping by itself", async () => {
    const session = new FakeClaudeSession();
    session.until = NEVER;
    const mac = await launch(session);
    mac.at(30);
    expect(mac.exit).toHaveBeenCalledWith("idle");
  });

  it.each([
    ["answers", null],
    ["fails", new Error("made-up failure")],
  ])("that %s after Quit changes nothing outside the app", async (_how, fails) => {
    const { open, opened } = gate();
    const session = new FakeClaudeSession({ state: "signed-in", account: ADMIN_ACCOUNT });
    session.until = opened;
    session.fails = fails;
    const mac = await launch(session);
    const before = written(mac);
    expect((await post(mac.app, "/api/quit")).status).toBe(202);
    await vi.waitFor(() => expect(mac.exit).toHaveBeenCalledTimes(1));
    // An error nobody caught would fail this test file.
    open();
    await settle();
    expect(mac.exit).toHaveBeenCalledTimes(1);
    expect(written(mac)).toEqual(before);
  });
});

describe("a check that throws", () => {
  const SECRET = `spawn /Users/demo-admin/.local/bin failed for ${ADMIN_ACCOUNT}`;
  const failure = () => Object.assign(new Error(SECRET), { code: "ENOENT" });

  /** What an answer, a log line or a kept problem may never hold. */
  const expectNoSecret = (text: string): void => {
    for (const part of [SECRET, ADMIN_ACCOUNT, "/Users/", "demo-admin", "spawn"]) expect(text).not.toContain(part);
  };

  it.each<[string, (session: FakeClaudeSession) => void]>([
    ["later", (session) => void (session.fails = failure())],
    [
      "at once",
      (session) =>
        void (session.check = () => {
          throw failure();
        }),
    ],
  ])("%s counts as not answering, and the app works on", async (_when, fail) => {
    const session = new FakeClaudeSession();
    fail(session);
    const mac = await launch(session);
    await settle();
    expect(await status(mac)).toEqual(NOT_ANSWERING);
    expect((await get(mac.app, "/api/months")).status).toBe(200);
  });

  it("is kept for Stuck with its code only: no error, text, path or address", async () => {
    const session = new FakeClaudeSession();
    session.fails = failure();
    const mac = await launch(session);
    await settle();

    const kept = mac.ctx.problems.latest()!;
    expect(kept).toEqual({
      id: kept.id,
      at: kept.at,
      code: "claude-not-answering",
      source: "claude-check",
      // The tool spreadsheet's fingerprint, never its ID.
      tool: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const { problemId } = await support(mac);
    expect(problemId).toBe(kept.id);
    const stuck = await get(mac.app, `/api/problems/${problemId}`);
    expect((await stuck.json()) as StuckView).toEqual({
      problemId,
      sameAs: problemId,
      title: "Claude's sign-in couldn't be checked",
      stuck: "Claude didn't answer when the app checked its sign-in.",
      kept: "Nothing was changed.",
      works: ["Months run without Claude, and everything else still works."],
      canStartAgain: false,
    });
    const preview = await post(mac.app, "/api/problems/report/preview", { problemId });
    expect(preview.status).toBe(200);
    expectNoSecret(((await preview.json()) as ReportPreview).text);
  });

  it("tells support's log that it failed, with Node's code and nothing else of the error", async () => {
    const session = new FakeClaudeSession();
    session.fails = failure();
    const mac = await launch(session);
    await settle();
    expect(mac.served).toEqual(["Claude's sign-in check failed (ENOENT)"]);
  });

  it("gives way to the answer Check Again gets", async () => {
    const session = new FakeClaudeSession({ state: "not-signed-in" });
    session.fails = failure();
    const mac = await launch(session);
    await settle();
    session.fails = null;
    expect((await post(mac.app, CHECK)).status).toBe(202);
    await settle();
    expect(await status(mac)).toEqual(NOT_SIGNED_IN);
  });
});

describe("support's account", () => {
  const signedInAs = (account: string) => new FakeClaudeSession({ state: "signed-in", account });

  it("is told by the Support email in Settings as it is now, without another check", async () => {
    const mac = await launch(signedInAs("second@example.org"));
    await settle();
    expect(await status(mac)).toEqual(signedIn("second@example.org"));
    setSetting(mac.fakes, "Support email", "Second@example.org");
    await get(mac.app, "/api/months"); // Reads Settings again.
    expect(await status(mac)).toEqual(SUPPORTS);
    expect(mac.session.checks).toBe(1);
  });

  it("stays support's while Settings need fixing, from their last good read", async () => {
    const mac = await launch(signedInAs(SUPPORT_ACCOUNT));
    await settle();
    expect(await status(mac)).toEqual(SUPPORTS);
    setSetting(mac.fakes, "Signer", "");
    await get(mac.app, "/api/months");
    expect((await mac.ctx.settings.read({ fresh: true })).problem).toContain("Signer");
    expect(await status(mac)).toEqual(SUPPORTS);
  });

  it("stays support's when the Support email itself is cleared, so Claude never turns on for want of an address", async () => {
    const mac = await launch(signedInAs(SUPPORT_ACCOUNT));
    await settle();
    expect(await status(mac)).toEqual(SUPPORTS);
    setSetting(mac.fakes, "Support email", "");
    expect((await mac.ctx.settings.read({ fresh: true })).problem).toContain("Support email");
    expect(await status(mac)).toEqual(SUPPORTS);
  });

  it("is told from the first read that has the Support email, whoever made it: a run that starts without a request reads Settings itself", async () => {
    const mac = await launch(signedInAs(SUPPORT_ACCOUNT), { "Support email": "" });
    await settle();
    // Settings name no support yet, and no run can start: the account is taken as the admin's.
    expect(await status(mac)).toEqual(signedIn(SUPPORT_ACCOUNT));
    setSetting(mac.fakes, "Support email", SUPPORT_ACCOUNT);
    expect((await mac.ctx.settings.read({ fresh: true })).problem).toBeNull();
    expect(mac.ctx.claude.view()).toEqual(SUPPORTS);
  });

  it("is told while another setting needs fixing, with no good read since launch", async () => {
    const mac = await launch(signedInAs(SUPPORT_ACCOUNT), { Signer: "" });
    await settle();
    expect(await status(mac)).toEqual(SUPPORTS);
    expect((await mac.ctx.settings.read({ fresh: true })).problem).toContain("Signer");
  });
});

describe("Check Again", () => {
  it("checks again, answers at once with checking, and the next read has the new answer", async () => {
    const mac = await launch(new FakeClaudeSession({ state: "not-signed-in" }));
    await settle();
    const { open, opened } = gate();
    mac.session.until = opened;
    mac.session.answer = { state: "signed-in", account: ADMIN_ACCOUNT };

    const res = await post(mac.app, CHECK);

    expect([res.status, await res.json()]).toEqual([202, CHECKING]);
    expect(await status(mac)).toEqual(CHECKING);
    open();
    await settle();
    expect(await status(mac)).toEqual(SIGNED_IN);
    expect(mac.session.checks).toBe(2);
  });

  it("twice at once makes one check, and one during the launch's check makes none", async () => {
    const { open, opened } = gate();
    const session = new FakeClaudeSession({ state: "not-signed-in" });
    session.until = opened;
    const mac = await launch(session);
    expect((await post(mac.app, CHECK)).status).toBe(202);
    expect(session.checks).toBe(1);
    open();
    await settle();

    const again = gate();
    session.until = again.opened;
    const both = await Promise.all([post(mac.app, CHECK), post(mac.app, CHECK)]);
    expect(both.map((r) => r.status)).toEqual([202, 202]);
    expect(session.checks).toBe(2);
    again.open();
    await settle();
    expect(await status(mac)).toEqual(NOT_SIGNED_IN);
  });

  it("answers 409, naming the run, while any run holds the lock, and keeps the answer it had", async () => {
    const mac = await launch(new FakeClaudeSession({ state: "not-signed-in" }));
    await settle();
    plantSupportRun(mac.fakes);
    const res = await post(mac.app, CHECK);
    expect([res.status, await res.json()]).toEqual([
      409,
      {
        error: expect.stringMatching(
          /^A run is going on another Mac: Fill categories, started by Support S .* Try again when it/,
        ),
      },
    ]);
    await settle();
    expect(mac.session.checks).toBe(1);
    expect(await status(mac)).toEqual(NOT_SIGNED_IN);
  });

  it("answers 409 during this app's own run, and goes ahead once it has ended", async () => {
    const { open, opened } = gate();
    const runKinds: RunKinds = {
      ...RUN_KINDS,
      "mark-no-receipt": {
        ...RUN_KINDS["mark-no-receipt"],
        steps: async () => [{ name: "Waiting", run: () => opened }],
      },
    };
    const mac = await launch(new FakeClaudeSession({ state: "not-signed-in" }), {}, { runKinds });
    await settle();
    const { runId } = (await (await post(mac.app, "/api/runs", { kind: "mark-no-receipt" })).json()) as {
      runId: string;
    };
    const res = await post(mac.app, CHECK);
    expect([res.status, await res.json()]).toEqual([
      409,
      { error: expect.stringMatching(/^A run is going: Mark rows that need no receipt, /) },
    ]);
    expect(mac.session.checks).toBe(1);
    open();
    await events(mac.app, runId);
    expect((await post(mac.app, CHECK)).status).toBe(202);
  });

  it("answers 409 while a start is on its way, before it has the lock", async () => {
    const mac = await launch(new FakeClaudeSession({ state: "not-signed-in" }));
    await settle();
    const { open, opened } = gate();
    const starting = mac.ctx.lifetime.whileStarting(() => opened);
    const res = await post(mac.app, CHECK);
    expect([res.status, await res.json()]).toEqual([409, { error: CHECK_WHILE_RUNNING }]);
    expect(mac.session.checks).toBe(1);
    open();
    await starting;
    expect((await post(mac.app, CHECK)).status).toBe(202);
  });

  it("answers 409 when a start comes while it is still looking at the lock", async () => {
    const mac = await launch(new FakeClaudeSession({ state: "not-signed-in" }));
    await settle();
    const { open, opened } = gate();
    let starting: Promise<void> | null = null;
    // The lock's record was free when it was read, and a start comes before the answer to that read is used.
    mac.fakes.sheet(TOOL).onRead = (title) => {
      if (title === "Run lock") starting ??= mac.ctx.lifetime.whileStarting(() => opened);
    };
    const res = await post(mac.app, CHECK);
    expect(starting).not.toBeNull();
    expect(res.status).toBe(409);
    expect(mac.session.checks).toBe(1);
    open();
    await starting;
  });

  it("goes ahead while a click's change is being saved, and Quit still waits for the click only", async () => {
    const mac = await launch(new FakeClaudeSession({ state: "not-signed-in" }));
    await settle();
    const { open, opened } = gate();
    const saving = mac.ctx.lifetime.whileSaving(() => opened);
    mac.session.until = NEVER;
    expect((await post(mac.app, CHECK)).status).toBe(202);
    expect(mac.ctx.lifetime.quit()).toEqual({ status: 409, error: QUIT_WHILE_SAVING });
    open();
    await saving;
    expect(mac.ctx.lifetime.quit()).toEqual({ status: 202 });
  });

  it("works while Settings need fixing", async () => {
    const mac = await launch(new FakeClaudeSession({ state: "not-signed-in" }), { Signer: "" });
    await settle();
    expect((await post(mac.app, CHECK)).status).toBe(202);
    await settle();
    expect(mac.session.checks).toBe(2);
    expect(await status(mac)).toEqual(NOT_SIGNED_IN);
  });

  it("is refused when it doesn't come from the app's own page, and a GET of it isn't there", async () => {
    const mac = await launch(new FakeClaudeSession());
    await settle();
    const res = await mac.app.request(CHECK, {
      method: "POST",
      headers: { host: "127.0.0.1:4321", cookie: "books-token=made-at-launch-for-this-test" },
    });
    expect(res.status).toBe(403);
    expect((await get(mac.app, CHECK)).status).toBe(404);
    expect(mac.session.checks).toBe(1);
  });
});

describe("neither address", () => {
  it.each([
    ["free", false],
    ["held", true],
  ])("writes anything or touches the lock, with the lock %s", async (_state, held) => {
    const mac = await launch(new FakeClaudeSession({ state: "signed-in", account: ADMIN_ACCOUNT }));
    if (held) plantSupportRun(mac.fakes);
    const before = { written: written(mac), lock: lockRecord(mac.fakes) };
    await get(mac.app, STATUS);
    expect((await post(mac.app, CHECK)).status).toBe(held ? 409 : 202);
    await settle();
    await get(mac.app, STATUS);
    expect({ written: written(mac), lock: lockRecord(mac.fakes) }).toEqual(before);
  });

  it.each<[string, (session: FakeClaudeSession) => void]>([
    ["the admin's account", (s) => void (s.answer = { state: "signed-in", account: ADMIN_ACCOUNT })],
    ["support's account", (s) => void (s.answer = { state: "signed-in", account: SUPPORT_ACCOUNT })],
    ["no sign-in", (s) => void (s.answer = { state: "not-signed-in" })],
    ["no Claude Code", (s) => void (s.answer = { state: "not-installed" })],
    ["an error", (s) => void (s.fails = new Error(`/Users/demo-admin/x failed for ${ADMIN_ACCOUNT}`))],
  ])("gives a path or an error's text, or an account but the admin's, with %s", async (_what, set) => {
    const session = new FakeClaudeSession();
    set(session);
    const mac = await launch(session);
    const answers = [await (await get(mac.app, STATUS)).text()];
    await settle();
    answers.push(await (await get(mac.app, STATUS)).text());
    answers.push(await (await post(mac.app, CHECK)).text());
    await settle();
    answers.push(await (await get(mac.app, STATUS)).text());
    for (const text of [...answers, ...mac.served, JSON.stringify(mac.ctx.problems.latest())]) {
      expect(text).not.toMatch(/\/Users|failed for/);
    }
    // The one account an answer names is the admin's, in the signed-in line. No log line or kept problem names any.
    for (const text of [...answers.map((t) => t.replace(SIGNED_IN.line, "")), ...mac.served])
      expect(text).not.toContain("@");
    expect(JSON.stringify(mac.ctx.problems.latest())).not.toContain("@");
    // Only these three, so nothing else can slip in.
    for (const text of answers) expect(Object.keys(JSON.parse(text) as object).sort()).toEqual(["line", "on", "state"]);
  });
});
