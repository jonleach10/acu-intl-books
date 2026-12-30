// Seam 1 (#44, Testing Decisions): the app's HTTP API in-process on the fake ports. Each test builds the
// server from the fake port factory and sends it requests directly: no network, no browser. Synthetic data.

import { describe, expect, it } from "vitest";
import type { MonthsView } from "../src/app/api";
import { createApp, type AppOptions, SHEET_UNREADABLE } from "../src/app/server/app";
import { memoryAssets } from "../src/app/server/assets";
import { parseConfig } from "../src/shared/config";
import { type Program, programFromConfig } from "../src/shared/program";
import { realPorts } from "../src/shared/real-ports";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import type { CellInfo } from "../src/shared/sheet-cells";
import { logLine } from "./helpers/log-places";
import { fillSettings, placeTestCopies } from "./helpers/settings";

const PORT = 4321;
const TOKEN = "made-at-launch-for-this-test";
const HOST = `127.0.0.1:${PORT}`;

const PROGRAM: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: "demo-test-copy",
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

const CHIP = "https://drive.google.com/file/d/demo-file-1/view";

/** A month tab's bank line: date, vendor, amount, Category, Details, Receipt. */
function line(
  date: string,
  vendor: string,
  amount: string,
  receipt: CellInfo = cell(""),
  category = "Office",
): CellInfo[] {
  return [cell(date), cell(vendor), cell(amount), cell(category), cell(""), receipt];
}

/** A Cash tab row (no header): Date, Vendor, Amount, Category, Details, balance, receipt. */
function cashRow(
  date: string,
  vendor: string,
  amount: string,
  category: string,
  details: string,
  receipt = category === "" ? "Paper receipt" : "",
): CellInfo[] {
  return [cell(date), cell(vendor), cell(amount), cell(category), cell(details), cell(""), cell(receipt)];
}

type View = MonthsView;

/** The built screens, as Vite writes them. */
const SCREENS = memoryAssets({
  "index.html": '<!doctype html><div id="root"></div><script type="module" src="/assets/index-demo.js"></script>',
  "assets/index-demo.js": "console.log('the months screen');",
  "assets/index-demo.css": "body { margin: 0; }",
});

function build(opts: Partial<AppOptions> = {}): {
  app: ReturnType<typeof createApp>;
  fakes: FakePorts;
  logged: string[];
} {
  const fakes = fakePorts(PROGRAM, { now: new Date("2026-11-02T09:00:00.000Z") });
  placeTestCopies(fakes.drive, PROGRAM, "demo-test-copy");
  const logged: string[] = [];
  const app = createApp({
    token: TOKEN,
    workFolder: "/demo/downloads",
    port: PORT,
    person: { name: "the admin" },
    program: PROGRAM,
    ports: () => fakes,
    production: false,
    screens: SCREENS,
    log: (line) => void logged.push(line),
    thisMac: { host: "Admin-Mac#aaaabbbb", pid: 4242, processAlive: () => false },
    ...opts,
  });
  return { app, fakes, logged };
}

/** A request as the admin's browser sends it after the launch: the right Host and the token's cookie. */
function get(app: ReturnType<typeof createApp>, path: string, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(app.request(path, { headers: { host: HOST, cookie: `books-token=${TOKEN}`, ...headers } }));
}

describe("Host and Origin (story 8)", () => {
  it.each([`127.0.0.1:${PORT}`, `localhost:${PORT}`])("answers a request for %s", async (host) => {
    const { app } = build();

    expect((await get(app, "/api/months", { host })).status).toBe(200);
  });

  it.each([
    ["another site's name, as a rebinding attack sends", "books.attacker.example"],
    ["another port", `127.0.0.1:${PORT + 1}`],
    ["the Mac's network address", `192.168.0.20:${PORT}`],
    ["no port", "127.0.0.1"],
    ["no Host", ""],
  ])("refuses a request for %s, even with the token", async (_what, host) => {
    const { app, fakes } = build();

    const res = await get(app, "/api/months", { host });

    expect(res.status).toBe(403);
    expect(await res.text()).toBe(
      "ACU Int'l Books answers only this Mac's own browser. Open ACU Int'l Books from the Dock on this Mac.",
    );
    expect(fakes.sheet("demo-test-copy").reads.size).toBe(0);
  });

  it.each([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`])(
    "answers a request from the app's own page, %s",
    async (origin) => {
      const { app } = build();

      expect((await get(app, "/api/months", { origin })).status).toBe(200);
    },
  );

  it.each([
    ["another site", "https://books.attacker.example"],
    ["another app on this Mac", `http://127.0.0.1:${PORT + 1}`],
    ["https on the app's address", `https://127.0.0.1:${PORT}`],
    ["a sandboxed frame", "null"],
  ])("refuses a request from %s, even with the token", async (_what, origin) => {
    const { app, fakes } = build();

    const res = await get(app, "/api/months", { origin });

    expect(res.status).toBe(403);
    expect(fakes.sheet("demo-test-copy").reads.size).toBe(0);
  });

  it("refuses anything but a read when the browser doesn't say where it comes from", async () => {
    const { app } = build();

    const res = await app.request("/api/months", {
      method: "POST",
      headers: { host: HOST, cookie: `books-token=${TOKEN}` },
    });

    expect(res.status).toBe(403);
  });
});

describe("the launch token (story 8)", () => {
  it.each([
    ["no token", { cookie: "" }],
    ["another token", { cookie: "books-token=a-token-from-an-earlier-launch" }],
    ["the token under another name", { cookie: `token=${TOKEN}` }],
  ])("refuses a request with %s, before reading the sheet", async (_what, headers) => {
    const { app, fakes } = build();

    const res = await get(app, "/api/months", headers);

    expect(res.status).toBe(401);
    expect(await res.text()).toBe("This page needs the link the launcher opens. Open ACU Int'l Books from the Dock.");
    expect(fakes.sheet("demo-test-copy").reads.size).toBe(0);
  });

  it("swaps the launch link's token for a cookie only this browser sends back, and drops it from the address", async () => {
    const { app } = build();

    const res = await get(app, `/?token=${TOKEN}`, { cookie: "" });

    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/");
    expect(res.headers.get("set-cookie")).toBe(`books-token=${TOKEN}; Path=/; HttpOnly; SameSite=Strict`);
  });

  it("refuses a launch link with another token, and sets no cookie", async () => {
    const { app } = build();

    const res = await get(app, "/?token=a-token-from-an-earlier-launch", { cookie: "" });

    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("GET /api/months", () => {
  it("lists each month tab, newest first, with its state, its bank lines by state and the tiles (stories 85, 86)", async () => {
    const { app, fakes } = build();
    const sheet = fakes.sheet("demo-test-copy");
    await sheet.addTab("Template");
    await sheet.addMonth("(10) October 2026", [
      line("01.10.2026", "Muster Bakery", "€4.20", cell("Receipt", { chipUris: [CHIP] })),
      line("02.10.2026", "Bank fee", "€4.40", cell("N/A")),
      line("03.10.2026", "Kranich Stationers", "€12.50"),
    ]);
    // Booked 01.11, read 02.11: its receipt waits until 08.11.
    await sheet.addMonth("(11) November 2026", [line("01.11.2026", "Beispiel Supplies", "€1,418.35")]);
    await sheet.addTab("Cash");

    const res = await get(app, "/api/months");

    expect(res.status).toBe(200);
    // The list beside them is tests/app-items-routes.test.ts's.
    const { items, ...shown } = (await res.json()) as View;
    expect(items).toMatchObject({ needsYou: 1, waiting: 1 });
    expect(shown).toEqual({
      sheet: "test copy",
      readOn: "02.11.2026",
      finishedYears: [],
      year: {
        scope: "2026 so far",
        bankLines: 4,
        bankLinesNote: "October to November",
        done: 2,
        donePercent: 50,
        doneNote: "50% of bank lines",
        waiting: 1,
        waitingNote: "No receipt yet, booked in the last 7 days",
        needsYou: 1,
        needsYouNote: "In 1 month",
        missingAmount: "€1,430.85",
        missingNote: "2 bank lines",
      },
      months: [
        {
          tab: "(11) November 2026",
          name: "November 2026",
          key: "2026-11",
          state: "waiting",
          stateLabel: "Waiting",
          bankLines: 1,
          done: 0,
          waiting: 1,
          needsYou: 0,
          missingAmount: "€1,418.35",
          notes: [],
          lines: [expect.objectContaining({ vendor: "Beispiel Supplies", state: "waiting" })],
          firstWait: "08.11.2026",
        },
        {
          tab: "(10) October 2026",
          name: "October 2026",
          key: "2026-10",
          state: "needs-you",
          stateLabel: "Needs You",
          bankLines: 3,
          done: 2,
          waiting: 0,
          needsYou: 1,
          missingAmount: "€12.50",
          notes: [],
          lines: [
            expect.objectContaining({ vendor: "Muster Bakery", state: "done" }),
            expect.objectContaining({ vendor: "Bank fee", state: "done" }),
            expect.objectContaining({ vendor: "Kranich Stationers", state: "needs-you" }),
          ],
          firstWait: null,
        },
      ],
      cash: { months: [], receipts: [] },
    });
  });

  it("clears a hand fix at once: a receipt filled in the sheet moves the month to Done on the next read (story 90)", async () => {
    const { app, fakes } = build();
    const sheet = fakes.sheet("demo-test-copy");
    await sheet.addMonth("(10) October 2026", [line("03.10.2026", "Kranich Stationers", "€12.50")]);
    const state = async () => ((await (await get(app, "/api/months")).json()) as View).months[0]!.state;

    const before = await state();
    sheet.tab("(10) October 2026").grid[1]![5] = cell("Receipt", { chipUris: [CHIP] });
    const after = await state();

    expect([before, after]).toEqual(["needs-you", "done"]);
  });

  it("needs a Category at once: a bank line with no Category is Needs You even with its receipt (kind 7)", async () => {
    const { app, fakes } = build();
    await fakes
      .sheet("demo-test-copy")
      .addMonth("(11) November 2026", [line("01.11.2026", "Fiktiv Books", "€27.90", cell("N/A"), "")]);

    const month = ((await (await get(app, "/api/months")).json()) as View).months[0]!;

    expect([month.state, month.needsYou]).toEqual(["needs-you", 1]);
  });

  it("times a missing receipt by the program's Wait for a receipt (days), from its Settings", async () => {
    const program: Program = { ...PROGRAM, testToolSpreadsheetId: "demo-tool-test" };
    const { app, fakes } = build({ program });
    await fillSettings(fakes, "demo-tool-test", program, { "Wait for a receipt (days)": "1" });
    // Booked 31.10, read 02.11: Needs You after a 1-day wait; it would still wait with the default 7.
    await fakes
      .sheet("demo-test-copy")
      .addMonth("(10) October 2026", [line("31.10.2026", "Kranich Stationers", "€12.50")]);

    const view = (await (await get(app, "/api/months")).json()) as View;

    expect([view.months[0]!.state, view.year!.waitingNote]).toEqual([
      "needs-you",
      "No receipt yet, booked in the last 1 day",
    ]);
  });

  it("shows a month whose cash doesn't add up as Needs You with no bank line that needs you, and says why (kind 10)", async () => {
    const { app, fakes } = build();
    const sheet = fakes.sheet("demo-test-copy");
    await sheet.addMonth("(9) September 2026", [
      line("04.09.2026", "Beispielbank ATM", "€100.00", cell("N/A"), "CASH WITHDRAW"),
    ]);
    await sheet.addTab("Cash", [
      cashRow("04.09.2026", "Beispielbank ATM", "€100.00", "CASH WITHDRAW", ""),
      cashRow("12.09.2026", "Fiktiv Kiosk", "€62.40", "", "CASH PAYMENT drinks"),
    ]);

    const month = ((await (await get(app, "/api/months")).json()) as View).months[0]!;

    expect(month).toMatchObject({
      state: "needs-you",
      bankLines: 1,
      done: 1,
      needsYou: 0,
      notes: ["Cash unaccounted: €37.60."],
    });
  });

  it("says when a month's cash receipts are more than the cash withdrawn", async () => {
    const { app, fakes } = build();
    const sheet = fakes.sheet("demo-test-copy");
    await sheet.addMonth("(9) September 2026", []);
    await sheet.addTab("Cash", [cashRow("12.09.2026", "Fiktiv Kiosk", "€20.00", "", "CASH PAYMENT drinks")]);

    const month = ((await (await get(app, "/api/months")).json()) as View).months[0]!;

    expect(month.notes).toEqual(["Cash receipts are €20.00 more than the cash withdrawn."]);
  });

  it("gives neither month a cash note when cash withdrawn at September's end is spent on both sides of it (#65a)", async () => {
    const { app, fakes } = build();
    const sheet = fakes.sheet("demo-test-copy");
    await sheet.addMonth("(9) September 2026", [
      line("29.09.2026", "Beispielbank ATM", "€100.00", cell("N/A"), "CASH WITHDRAW"),
    ]);
    await sheet.addMonth("(10) October 2026", []);
    await sheet.addTab("Cash", [
      cashRow("29.09.2026", "Beispielbank ATM", "€100.00", "CASH WITHDRAW", ""),
      cashRow("30.09.2026", "Fiktiv Kiosk", "€40.00", "", "CASH PAYMENT drinks"),
      cashRow("02.10.2026", "Muster Wochenmarkt", "€60.00", "", "CASH PAYMENT fruit"),
    ]);

    const view = (await (await get(app, "/api/months")).json()) as View;

    expect(view.months.map((m) => [m.name, m.state, m.notes])).toEqual([
      ["October 2026", "done", []],
      ["September 2026", "done", []],
    ]);
  });

  it("names a month's cash payments with no receipt, and holds the month for them (Q3)", async () => {
    const { app, fakes } = build();
    const sheet = fakes.sheet("demo-test-copy");
    await sheet.addMonth("(9) September 2026", [
      line("04.09.2026", "Beispielbank ATM", "€30.00", cell("N/A"), "CASH WITHDRAW"),
    ]);
    await sheet.addTab("Cash", [
      cashRow("12.09.2026", "Fiktiv Kiosk", "€10.00", "", "CASH PAYMENT drinks", ""),
      cashRow("14.09.2026", "Muster Wochenmarkt", "€20.00", "", "CASH PAYMENT fruit", ""),
    ]);

    const month = ((await (await get(app, "/api/months")).json()) as View).months[0]!;

    expect([month.state, month.notes]).toEqual(["needs-you", ["2 cash payments have no receipt."]]);
  });

  it("shows a gap in a month with no tab yet on the newest tab before it, naming its month", async () => {
    const { app, fakes } = build();
    const sheet = fakes.sheet("demo-test-copy");
    await sheet.addMonth("(10) October 2026", []);
    await sheet.addTab("Cash", [cashRow("01.11.2026", "Fiktiv Kiosk", "€12.00", "", "CASH PAYMENT drinks")]);

    const view = (await (await get(app, "/api/months")).json()) as View;

    // November ends 30.11, so with the 7-day wait the gap still waits on 02.11.
    expect(view.months.map((m) => [m.name, m.state, m.notes])).toEqual([
      ["October 2026", "waiting", ["November 2026: Cash receipts are €12.00 more than the cash withdrawn."]],
    ]);
  });

  it("counts the cash withdrawn by the Settings' Cash withdrawal category", async () => {
    const program: Program = { ...PROGRAM, testToolSpreadsheetId: "demo-tool-test" };
    const { app, fakes } = build({ program });
    await fillSettings(fakes, "demo-tool-test", program, { "Cash withdrawal category": "Bargeld" });
    const sheet = fakes.sheet("demo-test-copy");
    await sheet.addMonth("(9) September 2026", [
      line("04.09.2026", "Beispielbank ATM", "€100.00", cell("N/A"), "Bargeld"),
    ]);
    await sheet.addTab("Cash", [cashRow("12.09.2026", "Fiktiv Kiosk", "€62.40", "", "CASH PAYMENT drinks")]);

    const month = ((await (await get(app, "/api/months")).json()) as View).months[0]!;

    expect(month.notes).toEqual(["Cash unaccounted: €37.60."]);
  });

  it("works out no cash gap when the sheet has no Cash tab, and writes nothing", async () => {
    const { app, fakes } = build();
    const sheet = fakes.sheet("demo-test-copy");
    await sheet.addMonth("(9) September 2026", [
      line("04.09.2026", "Beispielbank ATM", "€100.00", cell("N/A"), "CASH WITHDRAW"),
    ]);

    const res = await get(app, "/api/months");

    expect([res.status, ((await res.json()) as View).months[0]!.state]).toEqual([200, "done"]);
    expect([sheet.writes, sheet.batches]).toEqual([[], []]);
  });

  it("answers 502 with the plain message when a month tab lacks a column it needs", async () => {
    const { app, fakes, logged } = build();
    await fakes.sheet("demo-test-copy").addTab("(10) October 2026", [[cell("Date"), cell("Vendor"), cell("Amount")]]);

    const res = await get(app, "/api/months");

    expect([res.status, await res.json()]).toEqual([502, { error: SHEET_UNREADABLE, problemId: expect.any(String) }]);
    expect(logged).toEqual([
      expect.stringMatching(logLine("GET /api/months: sheet-layout \\(problem [0-9a-f]{16}\\) HeaderNotFoundError")),
    ]);
  });

  it("gives amounts and dates in the program's Money format and Date format, from its Settings (story 13)", async () => {
    const program: Program = { ...PROGRAM, testToolSpreadsheetId: "demo-tool-test" };
    const { app, fakes } = build({ program });
    await fillSettings(fakes, "demo-tool-test", program, {
      "Money format": "1.234,56 €",
      "Missing Receipt Form limit": "60,00 €",
      "Date format": "YYYY-MM-DD",
    });
    await fakes
      .sheet("demo-test-copy")
      .addMonth("(11) November 2026", [line("01.11.2026", "Beispiel Supplies", "€1,418.35")]);

    const view = (await (await get(app, "/api/months")).json()) as View;

    expect(view.readOn).toBe("2026-11-02");
    expect(view.months.map((m) => m.missingAmount)).toEqual(["1.418,35 €"]);
    expect(view.year!.missingAmount).toBe("1.418,35 €");
  });

  it("puts a cash note's amount in the program's Money format", async () => {
    const program: Program = { ...PROGRAM, testToolSpreadsheetId: "demo-tool-test" };
    const { app, fakes } = build({ program });
    await fillSettings(fakes, "demo-tool-test", program, {
      "Money format": "1.234,56 €",
      "Missing Receipt Form limit": "60,00 €",
    });
    await fakes.sheet("demo-test-copy").addMonth("(9) September 2026", []);
    await fakes
      .sheet("demo-test-copy")
      .addTab("Cash", [cashRow("12.09.2026", "Fiktiv Kiosk", "€20.00", "", "CASH PAYMENT drinks")]);

    const view = (await (await get(app, "/api/months")).json()) as View;

    expect(view.months[0]!.notes).toEqual(["Cash receipts are 20,00 € more than the cash withdrawn."]);
  });

  it("reads the test copy unless the app was launched for the finance sheet", async () => {
    const launched = (production: boolean) => {
      const built = build({ production });
      built.fakes.sheet("demo-test-copy").addMonth("(9) September 2026", [line("01.09.2026", "Fiktiv Books", "€3.00")]);
      built.fakes.sheet("demo-finance-sheet").addMonth("(8) August 2026", []);
      return built.app;
    };

    const testCopy = (await (await get(launched(false), "/api/months")).json()) as {
      sheet: string;
      months: { tab: string }[];
    };
    const finance = (await (await get(launched(true), "/api/months")).json()) as {
      sheet: string;
      months: { tab: string }[];
    };

    expect([testCopy.sheet, testCopy.months.map((m) => m.tab)]).toEqual(["test copy", ["(9) September 2026"]]);
    expect([finance.sheet, finance.months.map((m) => m.tab)]).toEqual(["finance sheet", ["(8) August 2026"]]);
  });

  it("shows a month with no bank lines yet as Done, with nothing missing", async () => {
    const { app, fakes } = build();
    await fakes.sheet("demo-test-copy").addMonth("(12) December 2026", []);

    const view = (await (await get(app, "/api/months")).json()) as View;

    expect(view.months[0]).toMatchObject({
      state: "done",
      stateLabel: "Done",
      bankLines: 0,
      missingAmount: "€0.00",
      lines: [],
    });
    expect(view.year).toMatchObject({ scope: "2026 so far", bankLinesNote: "December", needsYouNote: "" });
  });

  it("has no year tiles when the sheet has no month tabs", async () => {
    const { app } = build();

    const view = (await (await get(app, "/api/months")).json()) as View;

    expect([view.year, view.months]).toEqual([null, []]);
  });

  it("says plainly when the sheet can't be read, and logs why for support", async () => {
    const { app, fakes, logged } = build({
      ports: () => ({
        ...fakes,
        openSheets: async () => {
          throw new Error("The stored Google token has expired");
        },
      }),
    });

    const res = await get(app, "/api/months");

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: "Couldn't read the sheet. Try again, and call support if it keeps happening.",
      problemId: expect.any(String),
    });
    expect(logged).toEqual([
      expect.stringMatching(logLine("GET /api/months: read-failed \\(problem [0-9a-f]{16}\\) Error")),
    ]);
  });

  it("signs in to Google again on the next request after a sign-in failed, rather than repeating the failure", async () => {
    // Built as the launcher builds it, on realPorts. The app lives for the whole launch, so a sign-in that failed
    // once (no token yet, or the Mac offline at the first page load) must be tried again when the admin reloads.
    // signIn never succeeds here, so no Google class is built and nothing reaches the network.
    const failures = [
      Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }),
      new Error("second sign-in attempt reached"),
    ];
    let signIns = 0;
    const signIn = async (): Promise<never> => {
      throw failures[Math.min(signIns++, failures.length - 1)];
    };
    const { app, logged } = build({ ports: (program) => realPorts(program, signIn) });

    const first = await get(app, "/api/months");
    const second = await get(app, "/api/months");

    expect([first.status, second.status, signIns]).toEqual([502, 502, 2]);
    expect(logged).toEqual([
      expect.stringMatching(/^GET \/api\/months: google-unreachable /),
      expect.stringMatching(/^GET \/api\/months: read-failed /),
    ]);
  });
});

describe("the screens", () => {
  it("serves the months screen at the app's address", async () => {
    const { app } = build();

    const res = await get(app, "/");

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toContain('<div id="root"></div>');
  });

  it.each([
    ["/assets/index-demo.js", "text/javascript; charset=utf-8", "console.log('the months screen');"],
    ["/assets/index-demo.css", "text/css; charset=utf-8", "body { margin: 0; }"],
  ])("serves the built file %s", async (path, type, body) => {
    const { app } = build();

    const res = await get(app, path);

    expect([res.status, res.headers.get("content-type"), await res.text()]).toEqual([200, type, body]);
  });

  it.each(["/months", "/runs"])(
    "serves the screen for a page address too, so a reload keeps the page: %s",
    async (page) => {
      const { app } = build();

      expect(await (await get(app, page)).text()).toContain('<div id="root"></div>');
    },
  );

  it.each(["/assets/missing.js", "/api/no-such-route"])("answers 404 for %s", async (path) => {
    const { app } = build();

    expect((await get(app, path)).status).toBe(404);
  });

  it("serves no screen without the token", async () => {
    const { app } = build();

    const res = await get(app, "/", { cookie: "" });

    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain("root");
  });

  it("lets no other page frame the screens or load their files", async () => {
    const { app } = build();

    const res = await get(app, "/");

    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  });

  it("loads styles and fonts from the app only, so the admin's browser never contacts Google (#96, Q2)", async () => {
    const { app } = build();

    const csp = (await get(app, "/")).headers.get("content-security-policy") ?? "";
    const directives = csp.split(";").map((d) => d.trim());

    expect(directives).toContain("style-src 'self'");
    expect(directives).toContain("font-src 'self'");
    expect(csp).not.toMatch(/googleapis|gstatic|https?:/);
  });

  it("serves a bundled font as a font", async () => {
    const font = new Uint8Array([0x77, 0x4f, 0x46, 0x32]);
    const { app } = build({ screens: memoryAssets({ "assets/demo-font.woff2": font }) });

    const res = await get(app, "/assets/demo-font.woff2");

    expect([res.status, res.headers.get("content-type")]).toEqual([200, "font/woff2"]);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(font);
  });
});
