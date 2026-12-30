// Seam 1: GET /api/rules through the app's HTTP API, in-process on the fake ports. It lists every rule as its tab has
// it, with what is wrong in words, says so while the rules aren't set up, and writes nothing. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { RulesView } from "../src/app/api";
import { createApp, type AppOptions } from "../src/app/server/app";
import { memoryAssets } from "../src/app/server/assets";
import { NO_TOOL_SPREADSHEET, RULES_UNREADABLE } from "../src/app/server/routes/rules";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { parseConfig } from "../src/shared/config";
import { parseDate, toSheetsSerial } from "../src/shared/dates";
import { AuthError } from "../src/shared/google-errors";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { type Program, programFromConfig } from "../src/shared/program";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { GRID } from "../src/shared/rules/read";
import { CATEGORIES_HEADERS, CATEGORIES_TAB, OTHER_CREDITS_SETTING, SETTINGS_TAB } from "../src/shared/settings";
import { logLine } from "./helpers/log-places";
import { CATEGORIES, type Rows, rulesNow, tabCells } from "./helpers/rule-tabs";
import { fillSettings } from "./helpers/settings";

const PORT = 4321;
const TOKEN = "made-at-launch-for-this-test";
const TOOL = "demo-tool-test";
const IBAN = "DE00123456781234567890";
const RULE_TABS = ["Vendors", "Credits", "Tags"] as const;

const PROGRAM: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: "demo-test-copy",
    testToolSpreadsheetId: TOOL,
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

const ROWS: Rows = {
  Vendors: [
    { "Bank text starts with": "EXAMPLE  SHOP ", Vendor: "Example Shop", Category: "Supplies" },
    {},
    { "Bank text starts with": "EXAMPLE BOOKS", Vendor: "Example Books", "Turned off on": "01.10.2026" },
    { "Bank text starts with": "EXAMPLE CLINIC", "Don't offer again": "Yes" },
  ],
  Credits: [
    { "Text contains": "bonus", Category: "Refunds" },
    { "Counterparty starts with": "EXAMPLE PAYER", Category: "Other income" },
  ],
  Tags: [{ Tag: "Events", "Vendor rule": "EXAMPLE SHOP", Months: "10, september" }],
};

interface Built extends Partial<AppOptions> {
  rows?: Rows | null;
  categories?: Record<string, string>[];
  /** The Settings tab's row, or null for none. */
  otherCredits?: string | null;
  settings?: Record<string, string>;
}

async function build({ rows = ROWS, categories = CATEGORIES, otherCredits = "Other income", ...opts }: Built = {}) {
  const { settings, ...app } = opts;
  const fakes = fakePorts(PROGRAM, { now: new Date("2026-12-23T09:00:00.000Z") });
  const tool = fakes.sheet(TOOL);
  await tool.addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  await fillSettings(fakes, TOOL, PROGRAM, settings);
  const grid = tool.tab(SETTINGS_TAB).grid;
  grid.splice(
    grid.findIndex((r) => r[0]!.text === OTHER_CREDITS_SETTING),
    1,
    ...(otherCredits === null ? [] : [[" other credits  category", otherCredits, ""].map((t) => cell(t))]),
  );
  if (rows !== null) {
    const { tabs } = rulesNow(rows);
    for (const tab of RULE_TABS)
      await tool.addTab(
        tab,
        tabs[GRID[tab]].map((r) => [...r]),
      );
    await tool.addTab(CATEGORIES_TAB, tabCells(CATEGORIES_HEADERS, categories));
  }
  const logged: string[] = [];
  const server = createApp({
    token: TOKEN,
    workFolder: "/demo/downloads",
    port: PORT,
    person: { name: "the admin" },
    program: PROGRAM,
    ports: () => fakes,
    production: false,
    screens: memoryAssets({ "index.html": "<div id=root></div>" }),
    log: (l) => void logged.push(l),
    thisMac: { host: "Admin-Mac#aaaabbbb", pid: 4242, processAlive: () => true },
    ...app,
  });
  const get = () =>
    Promise.resolve(
      server.request("/api/rules", { headers: { host: `127.0.0.1:${PORT}`, cookie: `books-token=${TOKEN}` } }),
    );
  return { get, fakes, tool, logged };
}

async function ready(opts: Built = {}): Promise<Extract<RulesView, { state: "ready" }>> {
  const res = await (await build(opts)).get();
  const view = (await res.json()) as RulesView;
  if (res.status !== 200 || view.state !== "ready") throw new Error(`${res.status} ${JSON.stringify(view)}`);
  return view;
}

describe("GET /api/rules", () => {
  it("gives the three lists in tab order, each rule with its fields and whether it is on", async () => {
    const view = await ready();
    expect(view.vendors.map((r) => [r.shows["Bank text starts with"], r.on, r.turnedOffOn])).toEqual([
      ["EXAMPLE SHOP", true, null],
      ["EXAMPLE BOOKS", false, "01.10.2026"],
      ["EXAMPLE CLINIC", true, null],
    ]);
    expect(view.vendors[0]).toEqual({
      id: "example shop",
      shows: {
        "Bank text starts with": "EXAMPLE SHOP",
        Vendor: "Example Shop",
        Category: "Supplies",
        "Credit category": "",
        "Never send to Claude": "",
        "Don't offer again": "",
        "Turned off on": "",
      },
      on: true,
      turnedOffOn: null,
      problems: [],
      says: null,
    });
    expect(view.credits.map((r) => r.shows)).toEqual([
      { "Counterparty starts with": "", "Text contains": "bonus", Category: "Refunds", "Turned off on": "" },
      {
        "Counterparty starts with": "EXAMPLE PAYER",
        "Text contains": "",
        Category: "Other income",
        "Turned off on": "",
      },
    ]);
    expect(view.tags.map((r) => r.shows.Months)).toEqual(["Sep, Oct"]);
    expect([view.otherCreditsCategory, view.problems]).toEqual(["Other income", []]);
  });

  it("gives the Categories a rule can choose, by side and without those turned off, and none while the tab is wrong", async () => {
    expect((await ready()).categories).toEqual({
      out: ["Books", "Supplies", "Travel"],
      in: ["Refunds", "Other income", "Travel"],
    });
    const wrong = await ready({ categories: [...CATEGORIES, { Category: "More", "Used for": "Sometimes" }] });
    expect(wrong.categories).toEqual({ out: [], in: [] });
  });

  it("shows the day a rule was turned off in the program's format", async () => {
    const view = await ready({ settings: { "Date format": "YYYY-MM-DD" } });
    expect(view.vendors[1]!.turnedOffOn).toBe("2026-10-01");
  });

  it("reads a turned-off day entered as a date", async () => {
    const { get, tool } = await build();
    tool.tab("Vendors").grid[3]![6] = cell("10/1/2026", toSheetsSerial(parseDate("01.10.2026")));
    const view = (await (await get()).json()) as Extract<RulesView, { state: "ready" }>;
    expect(view.vendors[1]).toMatchObject({ on: false, turnedOffOn: "01.10.2026", problems: [] });
  });

  it("says what a row that only carries a flag does", async () => {
    const flag = (more: Record<string, string>) => ({
      "Bank text starts with": `EXAMPLE ${JSON.stringify(more)}`,
      ...more,
    });
    const view = await ready({
      rows: {
        Vendors: [
          flag({ "Don't offer again": "Yes" }),
          flag({ "Never send to Claude": "yes" }),
          flag({ "Don't offer again": "Yes", "Never send to Claude": "Yes" }),
          flag({ "Don't offer again": "Yes", "Turned off on": "01.10.2026" }),
        ],
      },
    });
    expect(view.vendors.map((r) => r.says)).toEqual([
      "This isn't a rule. No rule is offered for this bank text.",
      "This isn't a rule. This vendor's receipts are never sent to Claude.",
      "This isn't a rule. No rule is offered for this bank text. This vendor's receipts are never sent to Claude.",
      "This isn't a rule, and its flag is turned off, so it does nothing.",
    ]);
  });

  it("lists a row nobody can read too, with what is wrong beside it", async () => {
    const view = await ready({
      rows: {
        Vendors: [
          { "Bank text starts with": "EXAMPLE SHOP", Vendor: "Example Shop", Category: "Old" },
          { "Bank text starts with": "example shop", Vendor: "Again" },
          { Vendor: "No Text" },
          { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Example Cafe", "Turned off on": "last week" },
        ],
        Credits: [{ "Text contains": "bonus" }],
        Tags: [{ Tag: "Events", Months: "Spring" }],
      },
    });
    expect(view.vendors.map((r) => [r.id, r.on, r.problems])).toEqual([
      [
        "example shop",
        true,
        [
          {
            level: "warning",
            text: `Vendors row 2, EXAMPLE SHOP: Category "Old" is turned off, so the rule fills nothing for it.`,
          },
        ],
      ],
      [
        "example shop",
        true,
        [{ level: "error", text: "Vendors rows 2 and 3 both start with EXAMPLE SHOP: Keep one." }],
      ],
      [
        null,
        true,
        [{ level: "error", text: "Vendors row 4 has no Bank text starts with: Fill it in or clear the row." }],
      ],
      [
        "example cafe",
        false,
        [
          {
            level: "error",
            text: `Vendors row 5, EXAMPLE CAFE: Turned off on "last week" isn't a date written DD.MM.YYYY.`,
          },
        ],
      ],
    ]);
    expect(view.credits.map((r) => r.problems.map((p) => p.text))).toEqual([
      ["Credits row 2, bonus: Fill in its Category."],
    ]);
    expect(view.tags[0]!.shows.Months).toBe("Spring");
    expect(view.tags[0]!.problems).toHaveLength(1);
    expect(view.problems).toEqual([]);
  });

  it("gives no bank reference somebody typed into a tab", async () => {
    const { get } = await build({
      rows: {
        Vendors: [{ "Bank text starts with": `EXAMPLE ${IBAN}`, Vendor: `Shop ${IBAN}`, Category: IBAN }],
        Credits: [{ "Text contains": "ref 12345678", Category: "Refunds" }],
        Tags: [{ Tag: `Events ${IBAN}`, Months: IBAN, "Turned off on": IBAN }],
      },
      otherCredits: IBAN,
    });
    const text = await (await get()).text();
    expect(text).toContain("It holds a bank reference. Use the name part only.");
    expect(text).not.toMatch(/\d{8}/);
  });

  // Google gives a line break in a cell as one, and a problem quotes the cell: the quoted form would hide the reference.
  const LINES = "DE00 1234\n5678 1234\n5678 90";
  const SHOP = { "Bank text starts with": "EXAMPLE SHOP", Vendor: "Example Shop" };
  const PAYER = { "Counterparty starts with": "EXAMPLE PAYER", Category: "Refunds" };
  it.each<[string, Built]>([
    ["Vendors, Bank text starts with", { rows: { Vendors: [{ ...SHOP, "Bank text starts with": LINES }] } }],
    ["Vendors, Vendor", { rows: { Vendors: [{ ...SHOP, Vendor: LINES }] } }],
    ["Vendors, Category", { rows: { Vendors: [{ ...SHOP, Category: LINES }] } }],
    ["Vendors, Credit category", { rows: { Vendors: [{ ...SHOP, "Credit category": LINES }] } }],
    ["Vendors, Never send to Claude", { rows: { Vendors: [{ ...SHOP, "Never send to Claude": LINES }] } }],
    ["Vendors, Don't offer again", { rows: { Vendors: [{ ...SHOP, "Don't offer again": LINES }] } }],
    ["Vendors, Turned off on", { rows: { Vendors: [{ ...SHOP, "Turned off on": LINES }] } }],
    ["Credits, Counterparty starts with", { rows: { Credits: [{ ...PAYER, "Counterparty starts with": LINES }] } }],
    ["Credits, Text contains", { rows: { Credits: [{ "Text contains": LINES, Category: "Refunds" }] } }],
    ["Credits, Category", { rows: { Credits: [{ ...PAYER, Category: LINES }] } }],
    ["Credits, Turned off on", { rows: { Credits: [{ ...PAYER, "Turned off on": LINES }] } }],
    ["Tags, Tag", { rows: { Tags: [{ Tag: LINES }] } }],
    ["Tags, Vendor rule", { rows: { Tags: [{ Tag: "Events", "Vendor rule": LINES }] } }],
    ["Tags, Months", { rows: { Tags: [{ Tag: "Events", Months: LINES }] } }],
    ["Tags, Turned off on", { rows: { Tags: [{ Tag: "Events", "Turned off on": LINES }] } }],
    ["Categories, Category", { categories: [{ Category: LINES, "Used for": "?" }] }],
    ["Categories, Used for", { categories: [{ Category: "Books", "Used for": LINES }] }],
    ["Categories, Turned off on", { categories: [{ Category: "Books", "Turned off on": LINES }] }],
    ["Settings, Other credits category", { otherCredits: LINES }],
  ])("gives no bank reference typed over several lines: %s", async (_column, opts) => {
    const text = await (await (await build(opts)).get()).text();
    // A Category's own name isn't quoted at all.
    expect(text).toMatch(/…|Row 2, Category: It holds a bank reference/);
    expect(text).not.toMatch(/\d{4}(?:\s|\\n)\d{4}/);
  });

  it("lists the tabs once and reads each once", async () => {
    const { get, tool } = await build();
    const asked: string[] = [];
    const listTabs = tool.listTabs.bind(tool);
    tool.listTabs = async () => {
      asked.push("the tabs");
      return listTabs();
    };
    tool.onRead = (title) => void asked.push(title);
    // Settings are read again beside it for the program, by the app and not by this route.
    await get();
    asked.length = 0;
    expect((await get()).status).toBe(200);
    expect(asked.sort()).toEqual(["Categories", "Credits", "Settings", "Tags", "Vendors", "the tabs"]);
  });

  it("puts what is wrong beside the rules on its own: a tab, the Categories and the setting", async () => {
    const wrong = await ready({
      categories: [{ Category: "Books", "Used for": "Sometimes" }],
      otherCredits: null,
    });
    expect([wrong.otherCreditsCategory, wrong.problems]).toEqual([
      null,
      [
        { level: "error", text: `Categories tab: Row 2, Books: Used for "Sometimes" isn't Debit, Credit or Both.` },
        { level: "error", text: "Other credits category isn't filled in yet. Call support." },
      ],
    ]);
    const empty = await ready({ categories: [], otherCredits: " " });
    expect([empty.otherCreditsCategory, empty.problems.map((p) => [p.level, p.text])]).toEqual([
      null,
      [
        ["warning", "The Categories tab is empty, so the rules' Categories can't be checked. Call support."],
        ["error", "Other credits category isn't filled in yet. Call support."],
      ],
    ]);
    const side = await ready({ otherCredits: "Books" });
    expect(side.problems.map((p) => p.text)).toEqual([`Other credits category "Books" is for payments out only.`]);

    const { get, tool } = await build();
    tool.tab("Credits").grid = [[cell("Something else")]];
    const noHeader = (await (await get()).json()) as Extract<RulesView, { state: "ready" }>;
    expect([noHeader.credits, noHeader.problems.map((p) => p.text)]).toEqual([
      [],
      [expect.stringMatching(/^The Credits tab has no header row/)],
    ]);
  });

  it("gives empty lists while the tabs have a header row and no rule", async () => {
    expect(await ready({ rows: {} })).toMatchObject({ vendors: [], credits: [], tags: [], problems: [] });
  });

  it("says the rules aren't set up while the tabs are missing or blank, or there is no tool spreadsheet", async () => {
    const notSetUp = { state: "unavailable", message: "The vendor rules aren't set up yet. Call support." };
    const missing = await (await build({ rows: null })).get();
    expect([missing.status, await missing.json()]).toEqual([200, notSetUp]);

    const { get, tool } = await build();
    for (const tab of RULE_TABS) tool.tab(tab).grid = [[cell(" ")]];
    expect(await (await get()).json()).toEqual(notSetUp);

    const none = await (await build({ program: { ...PROGRAM, testToolSpreadsheetId: null } })).get();
    expect([none.status, await none.json()]).toEqual([200, { state: "unavailable", message: NO_TOOL_SPREADSHEET }]);
    expect(NO_TOOL_SPREADSHEET).toBe("The rules are in the tool spreadsheet, which isn't set up. Call support.");
  });

  it("answers while Settings need fixing, and with no Settings tab", async () => {
    expect((await ready({ settings: { Signer: "" } })).vendors).toHaveLength(3);
    const { get, tool } = await build();
    tool.tabs = tool.tabs.filter((t) => t.title !== SETTINGS_TAB);
    expect(await (await get()).json()).toMatchObject({ state: "ready", otherCreditsCategory: null });
  });

  it("says first that the app has to be signed in to Google again, when that is why", async () => {
    const { get, tool } = await build();
    tool.onRead = (title) => {
      if (title === "Tags") throw new AuthError("Google token was revoked or has expired.");
    };
    const says = `${PROBLEM_WORDS["google-signed-out"].stuck} ${RULES_UNREADABLE}`;
    expect(await (await get()).json()).toMatchObject({ error: says });
  });

  it("answers 502 in plain words, and tells support's line, when the tabs can't be read", async () => {
    const { get, tool, logged } = await build();
    tool.onRead = (title) => {
      if (title === "Tags") throw new Error("Sheets is down");
    };
    const res = await get();
    expect([res.status, await res.json()]).toEqual([502, { error: RULES_UNREADABLE, problemId: expect.any(String) }]);
    expect(RULES_UNREADABLE).toBe("Couldn't read the rules. Try again, and call support if it keeps happening.");
    expect(logged).toEqual([expect.stringMatching(logLine("GET /api/rules: unexpected \\(problem \\w+\\) Error"))]);
  });

  it.each([
    ["free", false],
    ["held by a run", true],
  ])("writes nothing and leaves the lock, with the lock %s", async (_what, held) => {
    const { get, fakes, tool } = await build();
    if (held)
      tool.tab(RUN_LOCK_TAB).grid[1] = [
        "20261223-095500-cccccc",
        "Support S (support@example.org)",
        "CLI fill-categories",
        "Fill categories",
        "2026-12-23T09:55:00+01:00",
        "2026-12-23T08:59:00.000Z",
        "1 of 1: Fill categories",
        "Support-Mac#sssstttt:101",
      ].map((t) => cell(t));
    const before = stateOf(fakes);
    expect((await get()).status).toBe(200);
    expect(stateOf(fakes)).toEqual(before);
  });
});

/** Everything a write would change. */
function stateOf(fakes: FakePorts) {
  return structuredClone({
    writes: fakes.spreadsheets.journal.length,
    sheets: fakes.spreadsheets.ids().map((id) => fakes.sheet(id).tabs.map((t) => [t.title, t.grid])),
    files: fakes.drive.files,
    folders: fakes.drive.folders,
    mail: fakes.gmail.modified,
  });
}
