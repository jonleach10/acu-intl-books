// What the server's log says of each failure, so support can find its cause: one line with the problem's code and ID when
// one is kept, the error's class, and the first three places in the app's own code. Never the error's text, and never a
// value from Settings. In-process on the fakes; made-up data only.

import { describe, expect, it } from "vitest";
import type { LockView, Refused, RunView } from "../src/app/api";
import { createApp } from "../src/app/server/app";
import { FakeReportFiles } from "../src/sandbox/fakes/report-files";
import { FakeSetup } from "../src/sandbox/fakes/setup";
import { cell } from "../src/sandbox/fakes/sheets";
import { AuthError, signInReason } from "../src/shared/google-errors";
import { errorForLog } from "../src/shared/problem-report/classify";
import { launchFromDataFolder } from "../src/shared/program";
import {
  type Built,
  buildApp,
  demoFakes,
  events,
  FINANCE,
  get,
  JANUARY,
  line,
  plantSupportRun,
  post,
  TOOL,
} from "./helpers/app-context";

import { logLine } from "./helpers/log-places";

const PLANTED = "Planted Person";
const json = async <T>(res: Response | Promise<Response>): Promise<T> => (await (await res).json()) as T;

async function ready(): Promise<Built> {
  const built = buildApp({ reportFiles: new FakeReportFiles() });
  await built.fakes.sheet(FINANCE).addMonth(JANUARY, [line("05.01.2026", "Demo Bank", "€4.40", "Bank Fees")]);
  return built;
}

/** Every opening of this spreadsheet fails, until the call it gives. */
function breakSheet({ fakes }: Built, id: string, failure: () => Error): () => void {
  const open = fakes.openSheets.bind(fakes);
  fakes.openSheets = async (target) => {
    if (target.id === id) throw failure();
    return open(target);
  };
  return () => void (fakes.openSheets = open);
}

function setSetting({ fakes }: Pick<Built, "fakes">, name: string, value: string): void {
  fakes
    .sheet(TOOL)
    .tab("Settings")
    .grid.find((r) => r[0]!.text === name)![1] = cell(value);
}

describe("an error's line", () => {
  const ROOT = "/demo/app";
  const thrown = (stack: string[]) => {
    const err = new TypeError(PLANTED);
    err.stack = [`TypeError: ${PLANTED}`, ...stack.map((s) => `    at ${s}`)].join("\n");
    return err;
  };

  it("has the class and the first three places in our own code, by file and line alone", () => {
    const err = thrown([
      `request (${ROOT}/node_modules/some-client/index.js:1:1)`,
      `one (${ROOT}/src/shared/a.ts:11:5)`,
      "elsewhere (/Users/someone/else.ts:3:3)",
      `two (${ROOT}/src/app/server/b.ts:22:5)`,
      `three (file://${ROOT}/src/app/server/routes/c.ts:33:5)`,
      `four (${ROOT}/src/app/server/d.ts:44:5)`,
    ]);
    expect(errorForLog(err, ROOT)).toBe(
      "TypeError at src/shared/a.ts:11, src/app/server/b.ts:22, src/app/server/routes/c.ts:33",
    );
  });

  it("names the installed app's server file too, and nothing when no place is ours", () => {
    expect(errorForLog(thrown([`x (${ROOT}/server/index.js:4321:7)`]), ROOT)).toBe("TypeError at server/index.js:4321");
    expect(errorForLog(thrown([`x (${ROOT}/node_modules/y/z.js:1:1)`]), ROOT)).toBe("TypeError");
  });
});

describe("the server's log names the cause of", () => {
  it("a request that no route foresaw", async () => {
    const { opts } = (await ready()).ctx;
    const served: string[] = [];
    const ports = () => {
      throw new TypeError(PLANTED);
    };
    await get(createApp({ ...opts, ports, log: (l) => void served.push(l) }), "/api/months");
    expect(served.at(-1)).toMatch(logLine(`A request failed: TypeError`));
    expect(served.join()).not.toContain(PLANTED);
  });

  it("the log that can't be read, through the error that wraps it", async () => {
    const built = await ready();
    built.fakes.drive.parentOf = () => Promise.reject(new TypeError(PLANTED));
    const { problemId } = await json<Refused>(get(built.app, "/api/log"));
    expect(built.served).toEqual([
      expect.stringMatching(
        new RegExp(
          `^GET /api/log: log-unread \\(problem ${problemId}\\) Error at src/shared/log/store\\.ts:\\d+.*, from TypeError`,
        ),
      ),
    ]);
    expect(built.served[0]).not.toContain(PLANTED);
  });

  it("the rules that can't be read", async () => {
    const built = await ready();
    await get(built.app, "/api/lock");
    breakSheet(built, TOOL, () => new TypeError(PLANTED));
    const { problemId } = await json<Refused>(get(built.app, "/api/rules"));
    expect(built.served).toEqual([
      expect.stringMatching(logLine(`GET /api/rules: unexpected \\(problem ${problemId}\\) TypeError`)),
    ]);
  });

  it("months that can't be read, and a start that failed", async () => {
    const built = await ready();
    breakSheet(built, FINANCE, () => new TypeError(PLANTED));
    const months = await json<Refused>(get(built.app, "/api/months"));
    const start = await json<Refused>(post(built.app, "/api/runs", { kind: "mark-no-receipt" }));
    expect(built.served).toEqual([
      expect.stringMatching(logLine(`GET /api/months: read-failed \\(problem ${months.problemId}\\) TypeError`)),
      expect.stringMatching(logLine(`POST /api/runs: start-failed \\(problem ${start.problemId}\\) TypeError`)),
    ]);
  });

  it("a run that failed, once, with its problem", async () => {
    const built = await ready();
    built.fakes.sheet(FINANCE).writeCells = () => Promise.reject(new TypeError(PLANTED));
    const { runId } = await json<{ runId: string }>(post(built.app, "/api/runs", { kind: "mark-no-receipt" }));
    await events(built.app, runId);
    const { problemId } = await json<RunView>(get(built.app, "/api/runs/current"));
    expect(built.served).toEqual([
      expect.stringMatching(
        logLine(`Mark rows that need no receipt: step-failed \\(problem ${problemId}\\) TypeError`),
      ),
    ]);
  });

  it("a run that lost its lock", async () => {
    const built = await ready();
    const sheet = built.fakes.sheet(FINANCE);
    await sheet.addMonth("(2) February 2026", [line("05.02.2026", "Demo Bank", "€4.40", "Bank Fees")]);
    const write = sheet.writeCells.bind(sheet);
    sheet.writeCells = async (...args) => {
      const done = await write(...args);
      plantSupportRun(built.fakes);
      return done;
    };
    const { runId } = await json<{ runId: string }>(post(built.app, "/api/runs", { kind: "mark-no-receipt" }));
    await events(built.app, runId);
    const { outcome, problemId } = await json<RunView>(get(built.app, "/api/runs/current"));
    expect(outcome).toBe("lost-lock");
    expect(built.served).toEqual([`Mark rows that need no receipt: lock-lost (problem ${problemId})`]);
  });

  it("a lock that starts failing, once for as long as it fails, and again when it comes back", async () => {
    const built = await ready();
    const lock = () => json<LockView & { problemId?: string }>(get(built.app, "/api/lock"));
    await lock();
    const mend = breakSheet(built, TOOL, () => new TypeError(PLANTED));
    const first = await lock();
    await lock();
    mend();
    await lock();
    breakSheet(built, TOOL, () => new TypeError(PLANTED));
    const second = await lock();
    expect(built.served).toEqual(
      [first, second].map(({ problemId }) =>
        expect.stringMatching(logLine(`GET /api/lock: tool-unread \\(problem ${problemId}\\) TypeError`)),
      ),
    );
    expect(first.problemId).not.toBe(second.problemId);
  });

  it("Settings that need fixing, by their names alone", async () => {
    const built = await ready();
    setSetting(built, "Date format", PLANTED);
    const { problemId } = await json<{ problemId: string }>(get(built.app, "/api/lock"));
    expect(built.served).toEqual([`GET /api/lock: settings-need-fixing (problem ${problemId})`]);
  });
});

describe("first run's log", () => {
  function firstRun(token: boolean) {
    const { fakes } = demoFakes();
    const setup = new FakeSetup({ token, found: [] });
    const served: string[] = [];
    const { app } = buildApp({
      program: launchFromDataFolder(null),
      ports: () => fakes,
      setup: { ports: setup, data: setup },
      log: (l) => void served.push(l),
    });
    return { app, fakes, setup, served };
  }

  it("names the settings to fix in a tool spreadsheet, and never what someone typed in them", async () => {
    const { app, fakes, served } = firstRun(true);
    setSetting({ fakes }, "Date format", PLANTED);
    setSetting({ fakes }, "Signer", "");
    const res = await post(app, "/api/setup/tool-spreadsheet", { id: TOOL });
    // The admin's own screen does say it.
    expect(JSON.stringify(await res.json())).toContain(PLANTED);
    expect(served).toHaveLength(1);
    expect(served[0]).toMatch(/^Picking a tool spreadsheet: settings to fix: /);
    for (const name of ["Date format", "Signer"]) expect(served[0]).toContain(name);
    expect(served[0]).not.toMatch(/Planted|Person|isn't/);
  });

  it("says why Google refused a sign-in, in Google's own fixed word", async () => {
    const { app, setup, served } = firstRun(false);
    await post(app, "/api/setup/google");
    setup.failSignIn("Google sign-in failed: access_denied");
    await expect.poll(() => served).toHaveLength(1);
    expect(served[0]).toMatch(logLine(`Google sign-in: access_denied: google-signed-out AuthError`));
  });
});

describe("the reason of a refused sign-in", () => {
  it("is Google's word, from its answer or from the app's own sentence", () => {
    const answered = Object.assign(new Error("Request failed"), { response: { data: { error: "invalid_client" } } });
    expect(signInReason(answered)).toBe("invalid_client");
    expect(signInReason(new AuthError("Google token was revoked or has expired (invalid_grant)."))).toBe(
      "invalid_grant",
    );
  });

  it.each([
    ["a word that isn't on the list", new AuthError(`Google sign-in failed: ${PLANTED}`)],
    ["a word on the list inside a longer one", new AuthError("planted_invalid_client_person")],
    ["an answer of another shape", Object.assign(new Error("x"), { response: { data: "invalid" } })],
    ["no error at all", null],
  ])("is nothing for %s", (_what, err) => {
    expect(signInReason(err)).toBeNull();
  });
});
