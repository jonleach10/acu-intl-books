// What a run in the app does when Amazon signs out, asks for a CAPTCHA or shows a page the app doesn't know, through the
// app's HTTP API on the fake ports, and that no address of Amazon's pages gets into anything the app shows, keeps or
// logs. Test-only kinds of run stand in for the app's Amazon run. Synthetic data: demo people, Macs, IDs and addresses.

import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import type { AmazonView, ReportPreview, RunView, StuckView } from "../src/app/api";
import { cleanAmazonError, cutAddresses } from "../src/app/server/amazon-addresses";
import { RUN_KINDS, type RunKindDef, type RunKinds } from "../src/app/server/runs";
import { amazonPanelReducer, amazonPanelView, initialAmazonPanel } from "../src/app/web/amazon-panel";
import type { FakeAmazon } from "../src/sandbox/fakes/amazon";
import { AMAZON_TEXT } from "../src/shared/amazon/session";
import { monthFolderPath } from "../src/shared/config";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { AmazonSessionError, throwIfLapsed } from "../src/tools/amazon-receipts/amazon/errors";
import { runAmazonReceipts } from "../src/tools/amazon-receipts/run";
import { inv, tx } from "./amazon-receipts-fakes";
import { type Built, buildApp, type Event, events, FINANCE, get, line, post } from "./helpers/app-context";

const ORDER = "302-0000000-0000001";
const ORDER_2 = "302-0000000-0000002";
const JULY = "(7) July 2026";
/** A made-up address. Every part a leak could keep says "planted". */
const ADDRESS = "https://planted-host.example.test/planted-path?planted-query=1#planted-part";

const DEMO = "demo-amazon";
const RECEIPTS = "demo-receipts";
const UNMARKED = "demo-unmarked";
const LATER_FAILS = "demo-later-fails";
const SUMMARY = "demo-summary";
const TWICE = "demo-twice";
const OWN_ERROR = "demo-own-error";

const ask: RunKindDef["steps"] = async ({ amazon }) => [
  {
    name: "Amazon invoices",
    amazon: true,
    run: async (ctx) => {
      const documents = await (await amazon()).port.loadOrderDocuments(ORDER);
      ctx.line(`Amazon: ${documents.length} documents`);
    },
  },
];

const KINDS: RunKinds = {
  ...RUN_KINDS,
  [DEMO]: {
    what: "Get the demo invoices",
    usesAmazon: true,
    steps: async (work) => [
      { name: "Before Amazon", run: async (ctx) => ctx.line("before Amazon") },
      ...(await ask(work)),
      { name: "After Amazon", run: async (ctx) => ctx.line("after Amazon") },
    ],
    finished: () => "Got the demo invoices",
  },
  // The command line's own run as a step: it catches the lapse itself, so the step turns its result back into the error.
  [RECEIPTS]: {
    what: "Attach the demo receipts",
    usesAmazon: true,
    steps: async ({ amazon, sheets, ports, keys, program, targets, workFolder }) => [
      {
        name: "Amazon receipts",
        amazon: true,
        run: async (ctx) => {
          const drive = targets.drive();
          const result = await runAmazonReceipts(
            { sheets, amazon: (await amazon()).port, drive: await ports.openDrive(), log: (l) => ctx.line(l), keys },
            {
              vendorName: program.vendorName,
              windowDays: 3,
              dryRun: false,
              tab: null,
              since: null,
              folderPath: (year, month) => monthFolderPath(program, drive, year, month),
              targets: { sheet: targets.financeSheets[0]!.target, drive, production: false },
              downloads: workFolder,
            },
          );
          ctx.count("filed", result.filled.length);
          for (const n of result.needsYou) if (n.kind === "error") ctx.line(n.message);
          if (result.fatal !== null) ctx.line(result.fatal);
          throwIfLapsed(result);
        },
      },
      { name: "After Amazon", run: async (ctx) => ctx.line("after Amazon") },
    ],
    finished: (counts) => `Filed ${counts.filed ?? 0}`,
  },
  // A step that asks Amazon but isn't marked as an Amazon step: its error fails the run.
  [UNMARKED]: {
    what: "Ask Amazon unmarked",
    usesAmazon: true,
    steps: async (work) => (await ask(work)).map(({ name, run }) => ({ name, run })),
    finished: () => "Asked",
  },
  [LATER_FAILS]: {
    what: "Fail after Amazon",
    usesAmazon: true,
    steps: async (work) => [
      ...(await ask(work)),
      {
        name: "Later",
        run: async () => {
          throw new Error("A demo step failed");
        },
      },
    ],
    finished: () => "Never",
  },
  [SUMMARY]: {
    what: "Get a demo summary",
    usesAmazon: true,
    steps: async ({ amazon }) => [
      { name: "Summary", amazon: true, run: async () => void (await (await amazon()).port.downloadSummary(ORDER)) },
    ],
    finished: () => "Got it",
  },
  // Two Amazon steps, each for an order of its own.
  [TWICE]: {
    what: "Ask Amazon twice",
    usesAmazon: true,
    steps: async ({ amazon }) =>
      [ORDER, ORDER_2].map((order) => ({
        name: order,
        amazon: true,
        run: async () => void (await (await amazon()).port.loadOrderDocuments(order)),
      })),
    finished: () => "Asked twice",
  },
  // Not Amazon's error, so nothing cuts it: shows that the search below finds an address.
  [OWN_ERROR]: {
    what: "Fail with an address",
    usesAmazon: false,
    steps: async () => [
      {
        name: "Own",
        run: async () => {
          throw new Error(`Went to ${ADDRESS}`);
        },
      },
    ],
    finished: () => "Never",
  },
};

interface App extends Built {
  amazon: FakeAmazon;
}

function signedInApp(): App {
  const built = buildApp({ runKinds: KINDS });
  built.fakes.amazonSession.profile = "persistent";
  return { ...built, amazon: built.fakes.amazon as FakeAmazon };
}

async function json<T>(res: Promise<Response>): Promise<T> {
  return (await (await res).json()) as T;
}

/** Starts a run and reads its events to the end. */
async function runToEnd({ app }: App, kind: string): Promise<Event[]> {
  const res = await post(app, "/api/runs", { kind });
  if (res.status !== 202) throw new Error(`start answered ${res.status}: ${await res.text()}`);
  return events(app, ((await res.json()) as { runId: string }).runId);
}

const lines = (got: Event[]): unknown[] => got.filter((e) => e.type === "line").map((e) => e.text);
const amazonView = ({ app }: App): Promise<AmazonView> => json(get(app, "/api/amazon"));
const currentRun = ({ app }: App): Promise<RunView> => json(get(app, "/api/runs/current"));

describe("an unknown Amazon page during a run", () => {
  it("ends the Amazon step only, with its own line, and the notice says to call support", async () => {
    const built = signedInApp();
    built.amazon.sessionLapseAt = ORDER;
    built.amazon.sessionLapse = new AmazonSessionError("An unknown page", "foreign");

    const got = await runToEnd(built, DEMO);

    expect(lines(got)).toEqual(["before Amazon", AMAZON_TEXT.unexpectedLine, "after Amazon"]);
    expect(AMAZON_TEXT.unexpectedLine).toContain("Amazon showed a page the app doesn't know");
    expect(got.at(-1)).toMatchObject({ type: "done", outcome: "finished" });
    const view = await amazonView(built);
    expect(view).toEqual({ state: "unexpected", message: AMAZON_TEXT.unexpected, problemId: expect.any(String) });
    // The screen: a notice, and nothing that asks for a sign-in.
    const panel = amazonPanelView(amazonPanelReducer(initialAmazonPanel, { type: "view", view }));
    expect(panel).toMatchObject({ banner: null, signingIn: null, notice: AMAZON_TEXT.unexpected });
    expect(panel.notice).toMatch(/Call support\.$/);
  });

  it("keeps one problem, the run's and the Amazon notice's, that says the run finished", async () => {
    const built = signedInApp();
    built.amazon.sessionLapseAt = ORDER;
    built.amazon.sessionLapse = new AmazonSessionError("An unknown page", "foreign");

    await runToEnd(built, DEMO);

    const { problemId } = await currentRun(built);
    expect(problemId).toEqual(expect.any(String));
    expect(await amazonView(built)).toMatchObject({ problemId });
    expect(built.ctx.problems.get(problemId!)).toMatchObject({
      code: "amazon-unexpected-page",
      source: "run",
      amazonPage: "foreign",
      run: { step: { n: 2, of: 3 }, outcome: "finished" },
    });
    expect(await json<StuckView>(get(built.app, `/api/problems/${problemId}`))).toMatchObject({
      title: "Get the demo invoices finished, but some rows wait",
      stuck: PROBLEM_WORDS["amazon-unexpected-page"].stuck,
      canStartAgain: false,
    });
    const { text } = await json<ReportPreview>(
      post(built.app, "/api/problems/report/preview", { problemId, words: "Demo words" }),
    );
    expect(text).toContain("Amazon page: foreign\n");
    expect(text).toContain("Outcome: finished\n");
  });

  it("keeps its own problem for the notice when a later step fails the run", async () => {
    const built = signedInApp();
    built.amazon.sessionLapseAt = ORDER;
    built.amazon.sessionLapse = new AmazonSessionError("An unknown page", "foreign");

    await runToEnd(built, LATER_FAILS);

    const run = await currentRun(built);
    const view = (await amazonView(built)) as { problemId: string };
    expect(built.ctx.problems.get(run.problemId!)?.code).toBe("step-failed");
    expect(built.ctx.problems.get(view.problemId)?.code).toBe("amazon-unexpected-page");
  });

  it("goes from the notice once a later run finds Amazon signed in", async () => {
    const built = signedInApp();
    built.amazon.sessionLapseAt = ORDER;
    built.amazon.sessionLapse = new AmazonSessionError("An unknown page", "foreign");
    await runToEnd(built, DEMO);
    built.amazon.sessionLapseAt = null;

    await runToEnd(built, DEMO);

    expect(await amazonView(built)).toEqual({ state: "signed-in", runRefused: null });
  });
});

describe("a sign-out or a CAPTCHA during a run", () => {
  it.each(["signin", "captcha"] as const)("shows the line and the banner, and keeps no problem: %s", async (kind) => {
    const built = signedInApp();
    built.amazon.sessionLapseAt = ORDER;
    built.amazon.sessionLapse = new AmazonSessionError("Not signed in", kind);

    const got = await runToEnd(built, DEMO);

    expect(lines(got)).toEqual(["before Amazon", AMAZON_TEXT.lapseLine, "after Amazon"]);
    expect(await amazonView(built)).toEqual({ state: "signed-out", banner: AMAZON_TEXT.banner, reason: null });
    expect((await currentRun(built)).problemId).toBeNull();
    expect(built.ctx.problems.latest()).toBeNull();
  });
});

it.each([
  ["a sign-out after an unknown page", "foreign", "signin", "signed-out"],
  ["an unknown page after a sign-out", "signin", "foreign", "unexpected"],
] as const)(
  "with two Amazon steps in a run, the last says what the screen shows: %s",
  async (_what, one, two, state) => {
    const built = signedInApp();
    built.amazon.loadOrderDocuments = async (order) => {
      throw new AmazonSessionError("Demo", order === ORDER ? one : two);
    };

    await runToEnd(built, TWICE);

    expect(await amazonView(built)).toMatchObject({ state });
    expect(built.ctx.problems.latest()?.code).toBe("amazon-unexpected-page");
  },
);

/** Two Amazon rows of July: the first's invoice loads, and Amazon stops answering at the second's. */
async function twoRows(built: App, lapse: AmazonSessionError): Promise<void> {
  await built.fakes
    .sheet(FINANCE)
    .addMonth(JULY, [line("08.07.2026", "Amazon", "€10.00"), line("09.07.2026", "Amazon", "€20.00")]);
  built.amazon.transactions = [
    tx({ day: 8, cents: 1000, orderIds: [ORDER] }),
    tx({ day: 9, cents: 2000, orderIds: [ORDER_2] }),
  ];
  const invoice = inv(ORDER, "demo1", 1000);
  built.fakes.disk.writeFileSync(invoice.localPath!, new Uint8Array(8));
  built.amazon.orders.set(ORDER, [invoice]);
  built.amazon.sessionLapseAt = ORDER_2;
  built.amazon.sessionLapse = lapse;
}

describe("a result's sessionLapsed, turned back into the error by the step", () => {
  it("shows the banner after a sign-out, and keeps the receipt filed before it", async () => {
    const built = signedInApp();
    await twoRows(built, new AmazonSessionError("Not signed in", "signin"));

    const got = await runToEnd(built, RECEIPTS);

    expect(lines(got).slice(-2)).toEqual([AMAZON_TEXT.lapseLine, "after Amazon"]);
    expect(got.at(-1)).toMatchObject({ type: "done", outcome: "finished", counts: { filed: 1 } });
    expect(built.fakes.drive.uploads).toHaveLength(1);
    expect(await amazonView(built)).toEqual({ state: "signed-out", banner: AMAZON_TEXT.banner, reason: null });
  });

  it("shows the notice after an unknown page, and keeps the receipt filed before it", async () => {
    const built = signedInApp();
    await twoRows(built, new AmazonSessionError(`Invoice list: Amazon redirected to ${ADDRESS} (foreign)`, "foreign"));

    const got = await runToEnd(built, RECEIPTS);

    expect(lines(got).slice(-2)).toEqual([AMAZON_TEXT.unexpectedLine, "after Amazon"]);
    expect(got.at(-1)).toMatchObject({ type: "done", outcome: "finished", counts: { filed: 1 } });
    expect(await amazonView(built)).toMatchObject({ state: "unexpected", problemId: expect.any(String) });
  });
});

/**
 * Everything the app shows, keeps or logs: each GET's answer, a problem report's preview, the run's events, the server's
 * log lines, every cell and write of every spreadsheet (the year's log among them), Drive, and what the app's own parts
 * hold in memory, an error's kept text included.
 */
async function everywhere(built: App, got: Event[]): Promise<string> {
  const { app, ctx, fakes, served } = built;
  const run = await currentRun(built);
  const paths = ["/api/amazon", "/api/runs/current", "/api/lock", "/api/support", "/api/months"];
  if (run.problemId) paths.push(`/api/problems/${run.problemId}`);
  const answers = await Promise.all(paths.map(async (path) => (await get(app, path)).text()));
  const report = await post(app, "/api/problems/report/preview", { problemId: run.problemId ?? null, words: "Demo" });
  expect(report.status).toBe(200);
  const sheets = fakes.spreadsheets.ids().map((id) => fakes.sheet(id));
  const kept = [ctx.problems, ctx.runs, ctx.amazon, sheets, fakes.spreadsheets.journal, fakes.drive.files];
  const all = { depth: 20, maxArrayLength: null, maxStringLength: null };
  return [...answers, await report.text(), JSON.stringify(got), ...served, ...kept.map((k) => inspect(k, all))].join(
    "\n",
  );
}

/** Playwright's error when a page sends the browser on while it loads, with its call log. */
function interrupted(): Error {
  return new Error(
    `page.goto: Navigation to "https://www.amazon.de/demo" is interrupted by another navigation to "${ADDRESS}"\n` +
      "Call log:\n  - navigating to the order history\n  - :path: /planted-path\n  - cookie: planted-cookie\n",
  );
}

describe("the page's address", () => {
  const foreign = (): AmazonSessionError =>
    new AmazonSessionError(`Unexpected page after opening order history: ${ADDRESS}`, "foreign");
  const wrapping = (): Error => new Error(`Order: ${ADDRESS}`, { cause: foreign() });

  it.each<[string, string, () => Error, string]>([
    ["an unknown page in an Amazon step", DEMO, foreign, "finished"],
    ["an unknown page in a step not marked as Amazon's", UNMARKED, foreign, "failed"],
    ["a navigation Amazon interrupted", DEMO, interrupted, "failed"],
    ["an error that wraps the unknown page's", DEMO, wrapping, "failed"],
    ["a host that can't be found", DEMO, () => new Error("getaddrinfo ENOTFOUND planted-host.example.test"), "failed"],
    ["an address with no scheme", DEMO, () => new Error("Went to planted-host.example.test/planted-path"), "failed"],
    ["a page's own words", DEMO, () => new Error('Unknown link: "planted words"'), "failed"],
    ["the order summary", SUMMARY, interrupted, "failed"],
  ])("gets into nothing the app shows, keeps or logs: %s", async (_what, kind, error, outcome) => {
    const built = signedInApp();
    built.amazon.loadOrderDocuments = built.amazon.downloadSummary = async () => {
      throw error();
    };

    const got = await runToEnd(built, kind);

    expect(got.at(-1)).toMatchObject({ type: "done", outcome });
    expect(await everywhere(built, got)).not.toContain("planted");
  });

  it.each(["collecting", "loading"])("gets into nothing when the tool's own run caught it, %s", async (when) => {
    const built = signedInApp();
    await twoRows(built, foreign());
    if (when === "collecting") built.amazon.collectError = foreign();

    const got = await runToEnd(built, RECEIPTS);

    // The step tells every text of the result, the fatal one too, which the command line prints with the address.
    expect(lines(got).join("\n")).toContain("Amazon session lapsed");
    expect(await everywhere(built, got)).not.toContain("planted");
  });

  it.each([
    ["later", () => Promise.reject(interrupted())],
    [
      "at once",
      () => {
        throw interrupted();
      },
    ],
  ])("gets into nothing when opening Amazon fails, %s", async (_when, open) => {
    const built = signedInApp();
    built.fakes.openAmazon = open;

    const got = await runToEnd(built, DEMO);

    expect(got.at(-1)).toMatchObject({ type: "done", outcome: "failed" });
    expect(JSON.stringify(got)).toContain("Amazon couldn't be read");
    expect(await everywhere(built, got)).not.toContain("planted");
  });

  it("gets into no log line and no kept problem when the sign-in window meets it", async () => {
    const built = signedInApp();
    built.fakes.amazonSession.open = async () => {
      throw interrupted();
    };

    const res = await post(built.app, "/api/amazon/sign-in");

    expect(res.status).toBe(502);
    expect(built.served).toHaveLength(1);
    expect(built.served[0]).toMatch(/^Amazon window: amazon-window-failed \(problem [0-9a-f]{16}\) Error at /);
    // The problem keeps the error's words for the file on this Mac, with every address cut.
    const { raw } = built.ctx.problems.latest()!;
    expect(raw).toContain('page.goto: Navigation to "(address)" is interrupted');
    expect(`${await res.text()}\n${built.served.join("\n")}\n${raw}`).not.toContain("planted");
  });

  it("would be found by the search in a kept problem, which holds the text of an error that isn't Amazon's", async () => {
    const built = signedInApp();
    const got = await runToEnd(built, OWN_ERROR);
    expect(JSON.stringify(got)).not.toContain("planted");
    expect(inspect(built.ctx.problems, { depth: 20 })).toContain("planted");
    expect(await everywhere(built, got)).toContain("planted");
  });
});

describe("cleanAmazonError", () => {
  it("keeps the class, the kind, the code and the places in the code", () => {
    const err = Object.assign(new AmazonSessionError(`Went to ${ADDRESS}`, "foreign"), { code: "ECONNRESET" });
    const clean = cleanAmazonError(err) as AmazonSessionError & { code: string };
    expect(clean).toBeInstanceOf(AmazonSessionError);
    const message = "Amazon showed a page the app doesn't know";
    expect(clean).toMatchObject({ kind: "foreign", code: "ECONNRESET", message });
    expect(clean.stack).toMatch(
      /^Error: Amazon showed a page the app doesn't know\n\s+at .*app-amazon-page\.test\.ts:\d+/,
    );
    expect(err.message).toContain(ADDRESS); // The error itself isn't changed.
  });

  it.each<[string, unknown, string]>([
    ["an error", new Error(ADDRESS), "Amazon couldn't be read"],
    [
      "one with a class",
      Object.assign(new Error(ADDRESS), { name: "TimeoutError" }),
      "Amazon couldn't be read (TimeoutError)",
    ],
    [
      "one with a code",
      Object.assign(new Error(ADDRESS), { code: "ENOTFOUND" }),
      "Amazon couldn't be read (ENOTFOUND)",
    ],
    [
      "one whose name is an address",
      Object.assign(new Error("x"), { name: ADDRESS, code: ADDRESS }),
      "Amazon couldn't be read",
    ],
    ["a DOMException", new DOMException(ADDRESS, "AbortError"), "Amazon couldn't be read (AbortError)"],
    ["a frozen error", Object.freeze(new Error(ADDRESS)), "Amazon couldn't be read"],
    ["words", ADDRESS, "Amazon couldn't be read"],
    ["an object", { stack: `at ${ADDRESS}`, message: ADDRESS }, "Amazon couldn't be read"],
    ["nothing", undefined, "Amazon couldn't be read"],
  ])("tells %s in the app's own words", (_what, thrown, message) => {
    const clean = cleanAmazonError(thrown);
    expect(clean.message).toBe(message);
    expect(clean.name).toMatch(/^[A-Za-z]+$/);
    expect(inspect(clean, { depth: 20, showHidden: true })).not.toContain("planted");
  });

  it("stops at an error that wraps itself", () => {
    const err = new Error(`Went to ${ADDRESS}`);
    err.cause = err;
    expect(inspect(cleanAmazonError(err), { depth: 20 })).not.toContain("planted");
  });

  it.each([
    ["chrome-error://chromewebdata/", "(address)"],
    [`to ${ADDRESS}, then on`, "to (address) then on"],
    [`"${ADDRESS}" (foreign)`, `"(address)" (foreign)`],
    ["HTTPS://PLANTED.example.test/a'b", "(address)"],
    ["at run (file:///demo/src/run.ts:1:2)", "at run (file:///demo/src/run.ts:1:2)"],
    ["Chromium didn't start", "Chromium didn't start"],
  ])("cuts the addresses out of %s", (text, cut) => {
    expect(cutAddresses(text)).toBe(cut);
  });
});
