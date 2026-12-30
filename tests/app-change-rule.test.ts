// Adding, editing, turning off and turning on a rule in the app, the bank lines that fills, its preview and its undo, all
// through their routes. Made-up data; every IBAN is DE00.

import { describe, expect, it } from "vitest";
import type {
  LineDetail,
  RuleChangeBody,
  RulePreview,
  RuleRefused,
  RuleSaved,
  RulesView,
  UndoDone,
  UndoPreview,
} from "../src/app/api";
import { NOT_A_RULE_CHANGE, OTHER_LINES, RULES_MOVED } from "../src/app/server/change-rule";
import { KEEP_READS_MS } from "../src/app/server/kept-reads";
import { NO_CATEGORIES_TO_CHOOSE } from "../src/app/server/lines";
import { NOT_A_CHANGE, PREVIEW_FAILED } from "../src/app/server/routes/rules";
import { RULE_CHANGED, RULE_GONE } from "../src/app/server/rule-plan";
import { NOTHING_LEFT_TO_UNDO } from "../src/app/server/undo";
import { cell } from "../src/sandbox/fakes/sheets";
import { AuthError } from "../src/shared/google-errors";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { RULES_NOT_SET_UP } from "../src/shared/rules/load";
import { VENDORS_HEADERS } from "../src/shared/rules/tabs";
import type { CellInfo } from "../src/shared/sheet-cells";
import { SHEETS_METHODS } from "../src/shared/write-path/run";
import {
  ADMIN,
  atLook,
  type Built,
  buildApp,
  demoFakes,
  FINANCE,
  get,
  plantSupportRun,
  post,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { bank, CATEGORY, HEADERS, type LineApp, lineApp, OCTOBER, recordLines, TAG } from "./helpers/line-app";
import { logRows } from "./helpers/log-rows";
import { reportOn } from "./helpers/problem-report";
import type { Rows } from "./helpers/rule-tabs";
import { listSheets, placeTestCopies } from "./helpers/settings";

const IBAN = "DE00123456781234567890";
const NOVEMBER = "(11) November 2026";
const MIDSUMMER = "(6) June 2027";

const CAFE = { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Example Cafe", Category: "Supplies" };
const RULES: Rows = {
  Vendors: [
    { "Bank text starts with": "EXAMPLE BOOKS", Vendor: "Example Books", Category: "Books" },
    { "Bank text starts with": "EXAMPLE GYM", Vendor: "Example Gym", "Turned off on": "01.10.2026" },
  ],
  Credits: [{ "Text contains": "bonus", Category: "Refunds" }],
  Tags: [{ Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" }, { Tag: "Term 1" }],
};
const ADD_CAFE = { do: "add", tab: "Vendors", fields: CAFE } as const satisfies RuleChangeBody;

/** October, by the sheet's row number: 2 and 4 wait for the cafe's rule, 3 has a Category, 5 to 7 are others'. */
const LINES = () => [
  bank("03.10.2026", "Example Cafe", "€4.00"),
  bank("05.10.2026", "Example Cafe", "€15.00", "Travel"),
  bank("06.10.2026", "Example Cafe", "€16.00"),
  bank("07.10.2026", "Example Gym", "€7.00"),
  bank("08.10.2026", "Example Books", "€8.00", "Travel"),
  bank("09.10.2026", "Example Kiosk", "€9.00"),
];

async function build(opts: LineApp & { november?: CellInfo[][] } = {}): Promise<Built> {
  const { november, ...rest } = opts;
  const built = await lineApp({ rules: RULES, lines: LINES(), ...rest });
  if (november) {
    await built.fakes.sheet(FINANCE).addTab(NOVEMBER, [HEADERS.map((h) => cell(h)), ...november]);
    await recordLines(built, NOVEMBER, november);
  }
  return built;
}

const preview = async (built: Built, change: unknown): Promise<{ status: number; body: RulePreview & RuleRefused }> => {
  const res = await post(built.app, "/api/rules/preview", change);
  return { status: res.status, body: (await res.json()) as RulePreview & RuleRefused };
};
const sendNaming = async (built: Built, body: unknown): Promise<{ status: number; body: RuleSaved & RuleRefused }> => {
  const res = await post(built.app, "/api/rules/change", body);
  return { status: res.status, body: (await res.json()) as RuleSaved & RuleRefused };
};
/** The same without the Change and the problem it names, which have tests of their own. */
const send: typeof sendNaming = async (built, asked) => {
  const { status, body } = await sendNaming(built, asked);
  delete body.change;
  delete body.problemId;
  return { status, body };
};
/** Previews the change and saves it with that digest, as the screen will. */
async function save(built: Built, change: RuleChangeBody, digest?: string) {
  return send(built, { ...change, digest: digest ?? (await preview(built, change)).body.digest });
}
const saved = (filled: number, says: string | null, more: Partial<RuleSaved> = {}) => ({
  status: 200,
  body: { saved: true, filled, leftAlone: 0, notFilled: 0, notSure: 0, says, ...more },
});

/** The rule with this bank text, as the list shows it. */
async function named(built: Built, text: string) {
  const view = (await (await get(built.app, "/api/rules")).json()) as Extract<RulesView, { state: "ready" }>;
  const { id, shows } = view.vendors.find((r) => r.shows["Bank text starts with"] === text)!;
  return { id: id!, shows };
}

const month = (built: Built, tab = OCTOBER) => built.fakes.sheet(FINANCE).tab(tab).grid;
const vendors = (built: Built) => built.fakes.sheet(TOOL).tab("Vendors").grid;
const rowsOf = (grid: CellInfo[][]) => grid.slice(1).map((r) => r.map((c) => c.text));
/** Each line's Category and Tag, in the tab's order. */
const filled = (built: Built, tab = OCTOBER) =>
  month(built, tab)
    .slice(1)
    .map((r) => [r[CATEGORY]!.text, r[TAG]!.text].join("/"));
const put = (built: Built, row: number, col: number, text: string, tab = OCTOBER): void =>
  void (month(built, tab)[row - 1]![col] = cell(text));
const logged = async ({ fakes, toolFolder }: Built) =>
  (await logRows(fakes, toolFolder)).filter((r) => r.Kind !== "log made");

async function expectUntouched({ fakes, toolFolder }: Built): Promise<void> {
  for (const id of [FINANCE, TOOL]) expect([fakes.sheet(id).writes, fakes.sheet(id).batches]).toEqual([[], []]);
  expect(await fakes.drive.findSpreadsheet(toolFolder, "Log 2026")).toBeNull();
}

/** Undoes the newest action but `back`, by one of its changes. */
async function undo(built: Built, back = 0, change = 0) {
  const run = (await readLog(built.fakes, built.toolFolder)).runs.at(-1 - back)!;
  const path = `/api/undo/changes/${run.changes[change]!.id}`;
  const shown = (await (await get(built.app, path)).json()) as UndoPreview;
  const res = await post(built.app, path, { digest: shown.digest });
  return { shown, status: res.status, body: (await res.json()) as UndoDone };
}

describe("adding a vendor rule", () => {
  it("writes the rule under the last one and fills the empty lines it covers, never a filled one", async () => {
    const built = await build();
    expect(await save(built, ADD_CAFE)).toEqual(saved(2, "2 bank lines are filled as this rule says."));
    expect(rowsOf(vendors(built)).at(-1)).toEqual(["EXAMPLE CAFE", "Example Cafe", "Supplies"]);
    expect(filled(built)).toEqual(["Supplies/", "Travel/", "Supplies/", "/", "Travel/", "/"]);
  });

  it("logs the rule as the action's first change, and each line as one of its own with the rule as its reason", async () => {
    const built = await build();
    await save(built, ADD_CAFE);
    const { runs } = await readLog(built.fakes, built.toolFolder);
    expect(runs.map((r) => [r.kind, r.changes.length])).toEqual([["single action", 3]]);
    expect(runs[0]!.changes.map((c) => [c.n, c.why, c.rows[0]!.where])).toEqual([
      [1, "The admin added the vendor rule: EXAMPLE CAFE", "Tool spreadsheet"],
      [2, "Category from the vendor rule: EXAMPLE CAFE", "Finance sheet"],
      [3, "Category from the vendor rule: EXAMPLE CAFE", "Finance sheet"],
    ]);
    const rows = await logged(built);
    expect(new Set(rows.map((r) => [r.Person, r.Via].join()))).toEqual(new Set([`${ADMIN},app`]));
    // The rest of the rule's row is logged as it is, so undo knows the row and sees a later change to it.
    expect(rows.filter((r) => r.Tab === "Vendors").map((r) => [r.Column, r["Old value"], r["New value"]])).toEqual([
      ["Bank text starts with", "", "EXAMPLE CAFE"],
      ["Vendor", "", "Example Cafe"],
      ["Category", "", "Supplies"],
      ["Credit category", "", ""],
      ["Never send to Claude", "", ""],
      ["Don't offer again", "", ""],
      ["Turned off on", "", ""],
    ]);
  });

  it("writes the rule before any line, each logged first, and a month's lines in one write", async () => {
    const built = await build({ november: [bank("02.11.2026", "Example Cafe", "€2.00")] });
    await save(built, ADD_CAFE);
    const log = await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2026");
    const order = built.fakes.spreadsheets.journal.map((e) => e.id).slice(-6);
    expect(order).toEqual([log, TOOL, log, FINANCE, log, FINANCE]);
    expect(built.fakes.sheet(FINANCE).writes.map((w) => [w.title, w.writes.length])).toEqual([
      [OCTOBER, 2],
      [NOVEMBER, 1],
    ]);
  });

  it("gives a payment in its Credit category, and none when the rule has none", async () => {
    const lines = () => {
      const paidIn = bank("03.10.2026", "Example Cafe", "");
      paidIn[HEADERS.indexOf("Amount")] = cell("+€4.00", 4);
      return [paidIn, bank("04.10.2026", "Example Cafe", "€4.00")];
    };
    const none = await build({ lines: lines() });
    expect((await preview(none, ADD_CAFE)).body.lines).toBe(1);
    await save(none, ADD_CAFE);
    expect(filled(none)).toEqual(["/", "Supplies/"]);
    const both = await build({ lines: lines() });
    await save(both, { ...ADD_CAFE, fields: { ...CAFE, "Credit category": "Refunds" } });
    expect(filled(both)).toEqual(["Refunds/", "Supplies/"]);
  });

  it("gives no Category to a line nobody can call a payment in or out, and still its tags", async () => {
    const lines = [bank("08.10.2026", "Example Books", "€8.00")];
    const built = await build({ lines, recorded: false });
    const change = { do: "edit", tab: "Vendors", rule: await named(built, "EXAMPLE BOOKS"), fields: {} } as const;
    expect((await preview(built, change)).body).toMatchObject({ lines: 1, categories: 0, tags: 1 });
  });

  it.each<[string, Partial<CellInfo>]>([
    ["a link", { links: ["https://example.org/"] }],
    ["a formula", { formula: true }],
    ["a number", { numberValue: 0 }],
  ])("leaves an empty-looking cell with %s in it alone", async (_what, held) => {
    const built = await build();
    month(built)[1]![CATEGORY] = cell("", held);
    expect((await preview(built, ADD_CAFE)).body.lines).toBe(1);
    await save(built, ADD_CAFE);
    expect(month(built)[1]![CATEGORY]).toEqual(cell("", held));
  });

  it("writes a text that starts as a formula does as text", async () => {
    const built = await build();
    await save(built, { ...ADD_CAFE, fields: { ...CAFE, Vendor: "=SUM(A1)" } });
    const sent = built.fakes
      .sheet(TOOL)
      .batches.flat()
      .map((r) => r.updateCells!.rows![0]!.values![0]!);
    expect(sent.map((v) => v.userEnteredValue)).toContainEqual({ stringValue: "=SUM(A1)" });
    expect(sent.every((v) => v.userEnteredValue?.formulaValue === undefined)).toBe(true);
  });
});

describe("editing, turning off and turning on", () => {
  it("fills the empty Category and Tag of a rule's lines when it is edited, as one change a line", async () => {
    const built = await build({ lines: [bank("08.10.2026", "Example Books", "€8.00")] });
    const change = {
      do: "edit",
      tab: "Vendors",
      rule: await named(built, "EXAMPLE BOOKS"),
      fields: { Category: "Supplies" },
    } as const;
    expect((await preview(built, change)).body).toMatchObject({ lines: 1, categories: 1, tags: 1 });
    expect(await save(built, change)).toEqual(saved(1, "1 bank line is filled as this rule says."));
    expect(filled(built)).toEqual(["Supplies/Events"]);
    const [run] = (await readLog(built.fakes, built.toolFolder)).runs;
    expect(run!.changes.map((c) => c.why)).toEqual([
      "The admin changed the vendor rule: EXAMPLE BOOKS",
      "Category and Tag from the vendor rule: EXAMPLE BOOKS",
    ]);
  });

  it("takes the rule's tags with a new bank text, in the one change", async () => {
    const built = await build();
    const rule = await named(built, "EXAMPLE BOOKS");
    await save(built, { do: "edit", tab: "Vendors", rule, fields: { "Bank text starts with": "EXAMPLE BOOKSHOP" } });
    expect(rowsOf(built.fakes.sheet(TOOL).tab("Tags").grid)[0]).toEqual(["Events", "EXAMPLE BOOKSHOP", "", ""]);
    expect(built.fakes.sheet(TOOL).batches).toHaveLength(1);
  });

  it("turns a rule off, which fills nothing and reads no month, and on again, which fills", async () => {
    const built = await build();
    const rule = await named(built, "EXAMPLE BOOKS");
    const reads = built.fakes.sheet(FINANCE).reads;
    const before = reads.get(OCTOBER);
    expect(await save(built, { do: "turn off", tab: "Vendors", rule })).toEqual(saved(0, null));
    expect(reads.get(OCTOBER)).toBe(before);
    expect(rowsOf(vendors(built))[0]!.at(-1)).toBe("02.11.2026");

    put(built, 6, CATEGORY, "");
    const off = await named(built, "EXAMPLE BOOKS");
    expect(await save(built, { do: "turn on", tab: "Vendors", rule: off })).toEqual(
      saved(1, "1 bank line is filled as this rule says."),
    );
    expect([rowsOf(vendors(built))[0]!.at(-1), filled(built)[4]]).toEqual(["", "Books/Events"]);
  });

  it("changes a credit and a tag rule, which fill nothing", async () => {
    const built = await build();
    const credit = { "Text contains": "gift", Category: "Refunds" };
    expect(await save(built, { do: "add", tab: "Credits", fields: credit })).toEqual(saved(0, null));
    const tag = { Tag: "Term 1", "Vendor rule": "EXAMPLE BOOKS", Months: "9, 10" };
    expect(await save(built, { do: "add", tab: "Tags", fields: tag })).toEqual(saved(0, null));
    const tool = built.fakes.sheet(TOOL);
    expect(rowsOf(tool.tab("Credits").grid).at(-1)).toEqual(["", "gift", "Refunds"]);
    expect(rowsOf(tool.tab("Tags").grid).at(-1)).toEqual(["Term 1", "EXAMPLE BOOKS", "Sep, Oct"]);
    expect((await logged(built))[0]!.Why).toBe("The admin added the credit rule: gift");
  });
});

describe("the preview", () => {
  it("says how many lines it would fill, and writes, logs and locks nothing", async () => {
    const built = await build();
    const { status, body } = await preview(built, ADD_CAFE);
    expect([status, body]).toEqual([
      200,
      {
        lines: 2,
        categories: 2,
        tags: 0,
        withheld: null,
        digest: expect.stringMatching(/^[0-9a-f]{64}(\.[a-z]{15}){2}$/),
      },
    ]);
    await expectUntouched(built);
  });

  it.each<[string, (header: CellInfo[]) => void, string]>([
    ["is missing", (h) => void (h[CATEGORY] = cell("Kind")), "has no Category column."],
    ["is there twice", (h) => void h.push(cell("tag ")), "has more than one Tag column."],
  ])("names the month tab and the column when one %s, and so does the save", async (_what, change, says) => {
    const built = await build({ november: [bank("02.11.2026", "Example Cafe", "€2.00")] });
    const { digest } = (await preview(built, ADD_CAFE)).body;
    change(month(built, NOVEMBER)[0]!);
    // What the preview read is kept for a minute.
    built.fakes.clock.advance(KEEP_READS_MS);
    const error = `The ${NOVEMBER} tab of the finance sheet ${says} Ask support to put that right. Until then no vendor rule can be saved.`;
    expect(await preview(built, ADD_CAFE)).toEqual({ status: 422, body: { error } });
    expect(await save(built, ADD_CAFE, digest)).toEqual({ status: 422, body: { error } });
    // A rule that fills nothing needs no month.
    const rule = await named(built, "EXAMPLE BOOKS");
    expect((await preview(built, { do: "turn off", tab: "Vendors", rule })).status).toBe(200);
    await expectUntouched(built);
  });

  it("answers while a run is going, and in words when Google can't be read", async () => {
    const built = await build();
    plantSupportRun(built.fakes);
    expect((await preview(built, ADD_CAFE)).status).toBe(200);
    built.fakes.sheet(FINANCE).onRead = () => {
      throw new Error(`Sheets is down for ${IBAN}`);
    };
    built.fakes.clock.advance(KEEP_READS_MS);
    const { status, body } = await preview(built, ADD_CAFE);
    expect([status, body.error]).toEqual([502, PREVIEW_FAILED]);
    expect(await reportOn(built, body.problemId!)).toMatch(/^Where: Reading the rules$/m);
    expect(built.served.join()).not.toContain("Sheets is down");
  });

  it("says first that the app has to be signed in to Google again, when that is why", async () => {
    const built = await build();
    built.fakes.sheet(FINANCE).onRead = () => {
      throw new AuthError("Google token was revoked or has expired.");
    };
    const { status, body } = await preview(built, ADD_CAFE);
    const says = `${PROBLEM_WORDS["google-signed-out"].stuck} ${PREVIEW_FAILED}`;
    expect([status, body.error]).toEqual([502, says]);
  });

  it("says why nothing would be filled while another rule has a problem, and the save says it too", async () => {
    const wrong = { "Bank text starts with": "EXAMPLE CAFE MUSTERSTADT", Vendor: "Example Cafe", Category: "Novels" };
    const built = await build({ rules: { ...RULES, Vendors: [...RULES.Vendors!, wrong] } });
    const HELD = "No bank lines are filled until the problems in the rules are fixed.";
    expect((await preview(built, ADD_CAFE)).body).toMatchObject({ lines: 0, withheld: HELD });
    expect(await save(built, ADD_CAFE)).toEqual(saved(0, HELD));
    expect(filled(built)).toEqual(["/", "Travel/", "/", "/", "Travel/", "/"]);
  });

  it.each<[string, unknown]>([
    ["nothing", null],
    ["another tab", { do: "add", tab: "Categories", fields: {} }],
    ["no such thing to do", { do: "delete", tab: "Vendors", rule: { id: "x", shows: {} } }],
    ["a field that isn't a text", { do: "add", tab: "Vendors", fields: { Vendor: 7 } }],
    ["a rule that isn't whole", { do: "turn off", tab: "Vendors", rule: { id: "example books", shows: {} } }],
  ])("is 400 for %s, and so is the save", async (_what, body) => {
    const built = await build();
    expect(await preview(built, body)).toEqual({ status: 400, body: { error: NOT_A_CHANGE } });
    const digest = "0".repeat(64);
    expect(await send(built, { ...(body as object | null), digest })).toEqual({
      status: 400,
      body: { error: NOT_A_RULE_CHANGE },
    });
    expect((await send(built, ADD_CAFE)).status).toBe(400);
    await expectUntouched(built);
  });
});

describe("a change that can't be saved", () => {
  const add = (fields: Record<string, string>): RuleChangeBody => ({ ...ADD_CAFE, fields: { ...CAFE, ...fields } });
  it.each<[string, RuleChangeBody, string, string, LineApp?]>([
    ["a Category turned off", add({ Category: "Old" }), "Category", '"Old" is turned off. Choose another Category.'],
    [
      "a Category not on the tab",
      add({ Category: "Novels" }),
      "Category",
      `"Novels" isn't on the Categories tab. Choose a Category that is.`,
    ],
    ["no Categories to choose from", add({}), "Category", NO_CATEGORIES_TO_CHOOSE, { categories: [] }],
    [
      "a bank text that is there",
      add({ "Bank text starts with": "example books" }),
      "Bank text starts with",
      "A rule already has this bank text. Change that rule instead.",
    ],
    ["an IBAN", add({ Vendor: `Cafe ${IBAN}` }), "Vendor", "This text holds a bank reference. Use the name part only."],
    [
      "a text over 200 characters",
      add({ Vendor: "Cafe ".repeat(41) }),
      "Vendor",
      "This text is too long. Use 200 characters or fewer.",
    ],
    [
      "a number that may be a bank's, however it is grouped",
      add({ "Bank text starts with": "CAFE 12.34/56-78" }),
      "Bank text starts with",
      "This text may hold a bank reference. Use the name part only.",
    ],
  ])("is refused with a sentence beside its field, whole: %s", async (_what, change, field, sentence, opts) => {
    const built = await build(opts);
    const refused = { status: 422, body: { error: sentence, refusals: [{ field, sentence }] } };
    expect(await preview(built, change)).toEqual(refused);
    const { digest } = (await preview(await build(), ADD_CAFE)).body;
    expect(await save(built, change, digest)).toEqual(refused);
    await expectUntouched(built);
  });

  it("is refused while the rules aren't set up", async () => {
    const built = await build({ rules: null });
    expect(await preview(built, ADD_CAFE)).toEqual({ status: 422, body: { error: RULES_NOT_SET_UP } });
  });

  it("is refused while a run is going, and while Settings need fixing", async () => {
    const built = await build();
    const { digest } = (await preview(built, ADD_CAFE)).body;
    plantSupportRun(built.fakes);
    expect(await save(built, ADD_CAFE, digest)).toMatchObject({
      status: 409,
      body: { error: expect.stringContaining("A run is going on another Mac") },
    });
    const settings = built.fakes.sheet(TOOL).tab("Settings").grid;
    settings.find((r) => r[0]!.text === "Signer")![1] = cell("");
    for (const answer of [await save(built, ADD_CAFE, digest), await preview(built, ADD_CAFE)])
      expect(answer).toMatchObject({ status: 422, body: { error: expect.stringContaining("Signer:") } });
    await expectUntouched(built);
  });
});

describe("what changed since the admin looked", () => {
  const editBooks = async (built: Built): Promise<RuleChangeBody> => ({
    do: "edit",
    tab: "Vendors",
    rule: await named(built, "EXAMPLE BOOKS"),
    fields: { Vendor: "Books Ltd" },
  });

  it("refuses an edit of a rule that changed, with the rule as it is now and no bank identifier in it", async () => {
    const built = await build();
    const change = await editBooks(built);
    const { digest } = (await preview(built, change)).body;
    vendors(built)[1]![1] = cell(`Books ${IBAN}`);
    const refused = await save(built, change, digest);
    expect(refused).toEqual({
      status: 409,
      body: {
        error: RULE_CHANGED,
        rule: expect.objectContaining({ id: "example books", shows: expect.objectContaining({ Vendor: "Books …" }) }),
      },
    });
    expect(await preview(built, change)).toEqual(refused);
    vendors(built).splice(1, 1);
    expect(await save(built, change, digest)).toEqual({ status: 409, body: { error: RULE_GONE, rule: null } });
    await expectUntouched(built);
  });

  it("refuses when it would fill a line the preview didn't have, with the preview as it is now", async () => {
    const built = await build();
    const { digest } = (await preview(built, ADD_CAFE)).body;
    const added = bank("20.10.2026", "Example Cafe", "€20.00");
    month(built).push(added);
    await recordLines(built, OCTOBER, [added]);
    // One less and one more: the same count, and other lines.
    put(built, 2, CATEGORY, "Books");
    built.fakes.clock.advance(KEEP_READS_MS);
    const now = (await preview(built, ADD_CAFE)).body;
    expect(now.lines).toBe(2);
    expect(await save(built, ADD_CAFE, digest)).toEqual({ status: 409, body: { error: OTHER_LINES, preview: now } });
    await expectUntouched(built);
    expect(await save(built, ADD_CAFE, now.digest)).toEqual(saved(2, "2 bank lines are filled as this rule says."));
  });

  it("refuses a digest of another change", async () => {
    const built = await build();
    const { digest } = (await preview(built, ADD_CAFE)).body;
    const other = { ...ADD_CAFE, fields: { ...CAFE, Vendor: "Example Cafe Two" } };
    expect(await save(built, other, digest)).toMatchObject({ status: 409, body: { error: OTHER_LINES } });
    await expectUntouched(built);
  });

  it("leaves a line filled between the preview and the save alone, and says so", async () => {
    const built = await build();
    const { digest } = (await preview(built, ADD_CAFE)).body;
    put(built, 2, CATEGORY, "Books");
    const says = "1 bank line is filled as this rule says. 1 bank line changed since you looked, so it stays as it is.";
    expect(await save(built, ADD_CAFE, digest)).toEqual(saved(1, says, { leftAlone: 1 }));
    expect(filled(built).slice(0, 3)).toEqual(["Books/", "Travel/", "Supplies/"]);
  });

  /** Runs at the action's last look at the lock: only its writes come after it. */
  const justBefore = async (built: Built, then: () => void) => {
    const { digest } = (await preview(built, ADD_CAFE)).body;
    atLook(built.fakes, 2, then);
    return save(built, ADD_CAFE, digest);
  };

  /** Two lines that get a Category and a Tag each, and the edit that gives them. */
  const both = async () => {
    const lines = [bank("08.10.2026", "Example Books", "€8.00"), bank("09.10.2026", "Example Books", "€9.00")];
    const built = await build({ lines });
    const rule = await named(built, "EXAMPLE BOOKS");
    const change = { do: "edit", tab: "Vendors", rule, fields: { Category: "Supplies" } } as const;
    return { built, change, digest: (await preview(built, change)).body.digest };
  };
  const ONE_LEFT = saved(
    1,
    "1 bank line is filled as this rule says. 1 bank line changed since you looked, so it stays as it is.",
    {
      leftAlone: 1,
    },
  );

  it.each([
    ["Category", CATEGORY, "Travel/"],
    ["Tag", TAG, "/Travel"],
  ])("leaves the whole line alone when its %s was filled since the preview", async (_what, col, stays) => {
    const { built, change, digest } = await both();
    put(built, 2, col, "Travel");
    expect(await save(built, change, digest)).toEqual(ONE_LEFT);
    expect(filled(built)).toEqual([stays, "Supplies/Events"]);
  });

  it.each<[string, Partial<CellInfo> & { text: string }]>([
    ["a text", { text: "Travel" }],
    ["the start of the rule's own text", { text: "Supp" }],
    ["a link", { text: "", links: ["https://example.org/"] }],
    ["a formula that shows nothing", { text: "", formula: true }],
    ["a number that shows nothing", { text: "", numberValue: 0 }],
  ])("leaves the whole line alone when its Category gets %s in the moment before the write", async (_what, held) => {
    const { built, change, digest } = await both();
    atLook(built.fakes, 2, () => void (month(built)[1]![CATEGORY] = cell(held.text, held)));
    expect(await save(built, change, digest)).toEqual(ONE_LEFT);
    expect(month(built)[1]![CATEGORY]).toEqual(cell(held.text, held));
    expect(filled(built)).toEqual([`${held.text}/`, "Supplies/Events"]);
  });

  const RULES_CHANGED =
    "The rules changed since you looked, so 2 bank lines weren't filled. Open this rule again to see what it fills now.";

  it("says that the rules changed, and not the lines, when another new rule decides them by now", async () => {
    const built = await build();
    const { digest } = (await preview(built, ADD_CAFE)).body;
    const other = ["EXAMPLE CAFE MUSTERSTADT", "Example Cafe", "Travel", "", "", "", ""];
    vendors(built).push(other.map((t) => cell(t)));
    expect(await save(built, ADD_CAFE, digest)).toEqual(saved(0, RULES_CHANGED, { leftAlone: 2 }));
    expect(filled(built).slice(0, 3)).toEqual(["/", "Travel/", "/"]);
  });

  it("says the same when a tag rule was taken away since, and a new preview fills the lines", async () => {
    const { built, change, digest } = await both();
    built.fakes.sheet(TOOL).tab("Tags").grid.splice(1, 1);
    for (let i = 0; i < 2; i++)
      expect(await save(built, change, digest)).toEqual(saved(0, RULES_CHANGED, { leftAlone: 2 }));
    expect(filled(built)).toEqual(["/", "/"]);
    const rule = await named(built, "EXAMPLE BOOKS");
    const asIs = { do: "edit", tab: "Vendors", rule, fields: rule.shows } as const;
    expect(await save(built, asIs)).toEqual(saved(2, "2 bank lines are filled as this rule says."));
    expect(filled(built)).toEqual(["Supplies/", "Supplies/"]);
  });

  it("counts a line somebody typed the rule's own value in, and doesn't say that it filled it", async () => {
    const built = await build();
    const { digest } = (await preview(built, ADD_CAFE)).body;
    put(built, 2, CATEGORY, "Supplies");
    expect(await save(built, ADD_CAFE, digest)).toEqual(saved(2, "2 bank lines are filled as this rule says."));
    expect(built.fakes.sheet(FINANCE).writes.map((w) => w.writes.length)).toEqual([1]);
  });

  it("leaves a line filled in the moment before the write alone, and only it", async () => {
    const built = await build();
    const answer = await justBefore(built, () => put(built, 4, CATEGORY, "Books"));
    expect(answer).toMatchObject({ status: 200, body: { filled: 1, leftAlone: 1 } });
    expect(filled(built).slice(0, 3)).toEqual(["Supplies/", "Travel/", "Books/"]);
  });

  it.each<[string, (grid: CellInfo[][]) => void]>([
    ["a row is put in above them", (g) => void g.splice(1, 0, bank("01.10.2026", "Example Kiosk", "€1.00"))],
    ["a column is put in beside them", (g) => g.forEach((r, i) => r.splice(CATEGORY, 0, cell(i === 0 ? "Notes" : "")))],
  ])("fills no other line or column when %s in that moment", async (_what, move) => {
    const built = await build();
    let after: CellInfo[][] = [];
    const answer = await justBefore(built, () => {
      move(month(built));
      after = structuredClone(month(built));
    });
    expect(answer).toMatchObject({ status: 200, body: { filled: 0, leftAlone: 2 } });
    expect(month(built)).toEqual(after);
    expect((await readLog(built.fakes, built.toolFolder)).runs[0]!.changes).toHaveLength(1);
  });

  it("writes nothing at all when the rules' tab moved in that moment", async () => {
    const built = await build();
    const answer = await justBefore(built, () => void vendors(built)[0]!.splice(2, 0, cell("Notes")));
    expect(answer).toEqual({ status: 409, body: { error: RULES_MOVED } });
    await expectUntouched(built);
  });

  it("gives an edited rule as it is now when its tab moved in that moment", async () => {
    const built = await build();
    const change = await editBooks(built);
    const { digest } = (await preview(built, change)).body;
    atLook(
      built.fakes,
      2,
      () =>
        void vendors(built).splice(
          1,
          0,
          VENDORS_HEADERS.map(() => cell("")),
        ),
    );
    expect(await save(built, change, digest)).toMatchObject({
      status: 409,
      body: { error: RULES_MOVED, rule: { id: "example books" } },
    });
    await expectUntouched(built);
  });
});

describe("when the lines fail and the rule is in", () => {
  /** October is filled and November fails. */
  async function half(november = [bank("02.11.2026", "Example Cafe", "€2.00")]) {
    const built = await build({ november });
    const { digest } = (await preview(built, ADD_CAFE)).body;
    built.fakes.sheet(FINANCE).throwOnTab = NOVEMBER;
    const first = await save(built, ADD_CAFE, digest);
    built.fakes.sheet(FINANCE).throwOnTab = null;
    return { built, digest, first };
  }

  it("says how many are filled and that the rest isn't known when no answer comes, and tells support", async () => {
    const { built, first } = await half();
    const says =
      "2 bank lines are filled as this rule says. It isn't known whether 1 bank line was filled. Try again to finish the rest.";
    expect(first).toEqual(saved(2, says, { notSure: 1 }));
    expect([filled(built)[0], filled(built, NOVEMBER)]).toEqual(["Supplies/", ["/"]]);
    expect(built.served).toEqual([
      expect.stringMatching(/^Filling a rule's bank lines: unexpected \(problem \w+\) Error/),
    ]);
  });

  it("says the same when only the answer was lost, and finds the lines filled when it is asked again", async () => {
    const built = await build();
    const { digest } = (await preview(built, ADD_CAFE)).body;
    const finance = built.fakes.sheet(FINANCE);
    const writeCells = finance.writeCells.bind(finance);
    finance.writeCells = async (...args) => {
      await writeCells(...args);
      throw new Error("socket hang up");
    };
    const says = "It isn't known whether 2 bank lines were filled. Try again to finish the rest.";
    expect(await save(built, ADD_CAFE, digest)).toEqual(saved(0, says, { notSure: 2 }));
    expect(await save(built, ADD_CAFE, digest)).toEqual(saved(2, "2 bank lines are filled as this rule says."));
    expect(finance.writes).toHaveLength(1);
  });

  it.each<[string, Error]>([
    ["as Google says it", Object.assign(new Error("Quota exceeded for quota metric 'Read requests'"), { status: 429 })],
    [
      "as the wrapper gives up on it",
      new Error("Refused 6 times", { cause: Object.assign(new Error("Too many"), { status: 429 }) }),
    ],
  ])("says it isn't known when the per-minute limit refused the read after the write, %s", async (_what, limit) => {
    const built = await build();
    const { digest } = (await preview(built, ADD_CAFE)).body;
    const finance = built.fakes.sheet(FINANCE);
    finance.onRead = () => {
      if (finance.writes.length > 0) throw limit;
    };
    const says = "It isn't known whether 2 bank lines were filled. Try again to finish the rest.";
    expect(await save(built, ADD_CAFE, digest)).toEqual(saved(0, says, { notSure: 2 }));
    finance.onRead = null;
    expect(filled(built).slice(0, 3)).toEqual(["Supplies/", "Travel/", "Supplies/"]);
  });

  it("says they couldn't be filled when Google refused, those of a later month too", async () => {
    const built = await build({ november: [bank("02.11.2026", "Example Cafe", "€2.00")] });
    built.fakes.sheet(FINANCE).writeCells = async () => {
      throw Object.assign(new Error("You are trying to edit a protected cell"), { status: 400 });
    };
    const says = "3 bank lines couldn't be filled. Try again to finish the rest.";
    expect(await save(built, ADD_CAFE)).toEqual(saved(0, says, { notFilled: 3 }));
  });

  it("refuses to finish a rule somebody turned off since, though the form sends every field back", async () => {
    const built = await build({ lines: [bank("08.10.2026", "Example Books", "€8.00")] });
    const rule = await named(built, "EXAMPLE BOOKS");
    const change = { do: "edit", tab: "Vendors", rule, fields: { ...rule.shows, Category: "Supplies" } } as const;
    const { digest } = (await preview(built, change)).body;
    built.fakes.sheet(FINANCE).throwOnTab = OCTOBER;
    expect((await save(built, change, digest)).status).toBe(200);
    built.fakes.sheet(FINANCE).throwOnTab = null;
    vendors(built)[1]![6] = cell("03.11.2026");
    expect(await save(built, change, digest)).toMatchObject({
      status: 409,
      body: { error: RULE_CHANGED, rule: { on: false } },
    });
    expect(filled(built)).toEqual(["/"]);
  });

  it("the same request again fills the rest, and never writes the rule twice", async () => {
    const { built, digest } = await half();
    for (let i = 0; i < 2; i++)
      expect(await save(built, ADD_CAFE, digest)).toEqual(saved(3, "3 bank lines are filled as this rule says."));
    expect(filled(built, NOVEMBER)).toEqual(["Supplies/"]);
    expect(rowsOf(vendors(built)).filter((r) => r[0] === "EXAMPLE CAFE")).toHaveLength(1);
    expect(built.fakes.sheet(TOOL).batches).toHaveLength(1);
    // The third had nothing left to do.
    expect((await readLog(built.fakes, built.toolFolder)).runs.map((r) => r.changes.length)).toEqual([4, 1]);
  });

  it("can be undone as it stands: the lines that never landed don't hold the rule up", async () => {
    const { built } = await half();
    const { status, body } = await undo(built);
    expect([status, body.undone.length, body.kept.length]).toEqual([200, 3, 1]);
    expect(filled(built).slice(0, 3)).toEqual(["/", "Travel/", "/"]);
    expect(rowsOf(vendors(built)).filter((r) => r[0] === "EXAMPLE CAFE")).toEqual([]);
  });

  it("logs the rest as an action of its own, which is undone by itself", async () => {
    const { built, digest } = await half();
    await save(built, ADD_CAFE, digest);
    expect((await undo(built)).status).toBe(200);
    expect([filled(built)[0], filled(built, NOVEMBER)]).toEqual(["Supplies/", ["/"]]);
    expect((await named(built, "EXAMPLE CAFE")).id).toBe("example cafe");
  });

  it("goes back whole with one undo of the rule, what the second click filled too", async () => {
    const { built, digest } = await half();
    await save(built, ADD_CAFE, digest);
    const { status, body } = await undo(built, 1);
    expect([status, body.undone.length, body.kept]).toEqual([200, 4, []]);
    expect([filled(built).slice(0, 3), filled(built, NOVEMBER)]).toEqual([["/", "Travel/", "/"], ["/"]]);
    expect(rowsOf(vendors(built)).filter((r) => r[0] === "EXAMPLE CAFE")).toEqual([]);
  });

  it.each([
    ["one undo of the rule", 1],
    ["the second click's own undo", 0],
  ])("keeps only the line somebody changed since, the first of the second click too, by %s", async (_, back) => {
    const november = [2, 3, 4].map((day) => bank(`0${day}.11.2026`, "Example Cafe", `€${day}.00`));
    const { built, digest } = await half(november);
    expect(await save(built, ADD_CAFE, digest)).toEqual(saved(5, "5 bank lines are filled as this rule says."));
    put(built, 2, CATEGORY, "Books", NOVEMBER);
    const { status, body } = await undo(built, back);
    expect([status, body.kept.map((k) => k.what)]).toEqual([
      200,
      ["Changed Category for Example Cafe, 02.11.2026, €2.00, November"],
    ]);
    expect(filled(built, NOVEMBER)).toEqual(["Books/", "/", "/"]);
    expect(rowsOf(vendors(built)).filter((r) => r[0] === "EXAMPLE CAFE")).toHaveLength(back === 1 ? 0 : 1);
  });

  it("takes back both of two equal lines that the second click filled", async () => {
    const coffee = () => bank("02.11.2026", "Example Cafe", "€2.00");
    const { built, digest } = await half([coffee(), coffee()]);
    expect(await save(built, ADD_CAFE, digest)).toEqual(saved(4, "4 bank lines are filled as this rule says."));
    const { status, body } = await undo(built, 1);
    expect([status, body.kept, filled(built, NOVEMBER)]).toEqual([200, [], ["/", "/"]]);
  });

  it("says nothing of the second click's lines when that click was undone before the rule", async () => {
    const { built, digest } = await half();
    await save(built, ADD_CAFE, digest);
    expect((await undo(built)).status).toBe(200);
    const { shown, status, body } = await undo(built, 2);
    expect([status, shown.kept, body.kept, body.undone.length]).toEqual([200, [], [], 3]);
    expect([filled(built).slice(0, 3), filled(built, NOVEMBER)]).toEqual([["/", "Travel/", "/"], ["/"]]);
  });

  it("can be finished when Google wouldn't clear a line of the second click", async () => {
    const { built, digest } = await half();
    await save(built, ADD_CAFE, digest);
    const finance = built.fakes.sheet(FINANCE);
    const writeCells = finance.writeCells.bind(finance);
    const { sheetId } = finance.tab(NOVEMBER);
    finance.writeCells = async (id, ...rest) => {
      if (id === sheetId) throw Object.assign(new Error("You are trying to edit a protected cell"), { status: 400 });
      return writeCells(id, ...rest);
    };
    const first = await undo(built, 1);
    expect([first.status, first.body.missed.length, filled(built, NOVEMBER)]).toEqual([200, 1, ["Supplies/"]]);
    finance.writeCells = writeCells;
    expect([(await undo(built, 2)).status, filled(built, NOVEMBER)]).toEqual([200, ["/"]]);
  });

  it("leaves what was filled after a tag was added in between, which may be that one's", async () => {
    const { built } = await half();
    await save(built, { do: "add", tab: "Tags", fields: { Tag: "Events", "Vendor rule": "EXAMPLE CAFE" } });
    const rule = await named(built, "EXAMPLE CAFE");
    await save(built, { do: "edit", tab: "Vendors", rule, fields: rule.shows });
    expect(filled(built, NOVEMBER)).toEqual(["Supplies/Events"]);
    expect((await undo(built, 2)).status).toBe(200);
    expect([filled(built).slice(0, 3), filled(built, NOVEMBER)]).toEqual([
      ["/Events", "Travel/Events", "/Events"],
      ["Supplies/Events"],
    ]);
  });

  it("leaves what the second click filled when the rule itself stays, since somebody changed it", async () => {
    const { built, digest } = await half();
    await save(built, ADD_CAFE, digest);
    vendors(built).find((r) => r[0]!.text === "EXAMPLE CAFE")![1] = cell("Another Cafe");
    const { shown, status } = await undo(built, 1);
    expect([shown.undo, shown.nothing, status]).toEqual([[], NOTHING_LEFT_TO_UNDO, 422]);
    expect(filled(built, NOVEMBER)).toEqual(["Supplies/"]);
  });

  it("takes back with an edit only what was filled since that edit", async () => {
    const { built, digest } = await half();
    await save(built, ADD_CAFE, digest);
    const rule = await named(built, "EXAMPLE CAFE");
    await save(built, { do: "edit", tab: "Vendors", rule, fields: { ...rule.shows, Category: "Travel" } });
    expect((await undo(built)).status).toBe(200);
    expect(filled(built, NOVEMBER)).toEqual(["Supplies/"]);
    expect((await named(built, "EXAMPLE CAFE")).shows.Category).toBe("Supplies");
  });

  it("does so in an app that was started again, by a new preview of the same change", async () => {
    const { built } = await half();
    const { fakes, toolFolder } = built;
    const next = buildApp({ on: { fakes, toolFolder } });
    expect((await preview(next, ADD_CAFE)).body.lines).toBe(1);
    // Opening the rule and saving it as it is does the same: its lines still wait.
    const rule = await named(next, "EXAMPLE CAFE");
    const asIs = { do: "edit", tab: "Vendors", rule, fields: rule.shows } as const;
    expect(await save(next, asIs)).toEqual(saved(1, "1 bank line is filled as this rule says."));
    const nothing = "There's nothing to save: the rule already says this.";
    expect((await preview(next, asIs)).body.error).toBe(nothing);
  });

  it("finishes an edit and a turning on in the same way, and turns a rule off only once", async () => {
    const built = await build({ lines: [bank("08.10.2026", "Example Books", "€8.00")] });
    const twice = async (change: RuleChangeBody) => {
      const { digest } = (await preview(built, change)).body;
      built.fakes.sheet(FINANCE).throwOnTab = OCTOBER;
      const first = await save(built, change, digest);
      built.fakes.sheet(FINANCE).throwOnTab = null;
      const rules = structuredClone(vendors(built));
      const second = await save(built, change, digest);
      expect(vendors(built)).toEqual(rules);
      return [first, second].map((a) => a.status === 200 && [a.body.filled, a.body.notSure]);
    };
    const book = () => named(built, "EXAMPLE BOOKS");
    const fields = { "Bank text starts with": "EXAMPLE BOOK", Category: "Supplies" };
    expect(await twice({ do: "edit", tab: "Vendors", rule: await book(), fields })).toEqual([
      [0, 1],
      [1, 0],
    ]);
    const shorter = () => named(built, "EXAMPLE BOOK");
    expect(await twice({ do: "turn off", tab: "Vendors", rule: await shorter() })).toEqual([
      [0, 0],
      [0, 0],
    ]);
    put(built, 2, CATEGORY, "");
    expect(await twice({ do: "turn on", tab: "Vendors", rule: await shorter() })).toEqual([
      [0, 1],
      [1, 0],
    ]);
  });

  it("writes the rule once for a double click", async () => {
    const built = await build();
    const { digest } = (await preview(built, ADD_CAFE)).body;
    const both = await Promise.all([save(built, ADD_CAFE, digest), save(built, ADD_CAFE, digest)]);
    expect(both).toEqual([
      saved(2, "2 bank lines are filled as this rule says."),
      saved(2, "2 bank lines are filled as this rule says."),
    ]);
    expect((await readLog(built.fakes, built.toolFolder)).runs).toHaveLength(1);
  });

  it("writes nothing when the log can't be reached, and says part may be saved when the rule's own write fails", async () => {
    const down = await build();
    const { digest } = (await preview(down, ADD_CAFE)).body;
    down.fakes.drive.parentOf = async () => {
      throw new Error("Drive is down");
    };
    expect((await save(down, ADD_CAFE, digest)).status).toBe(502);
    await expectUntouched(down);

    const built = await build();
    built.fakes.sheet(TOOL).throwOnBatch = new Error("Sheets is down");
    expect(await save(built, ADD_CAFE)).toMatchObject({
      status: 502,
      body: { error: expect.stringContaining("Part of it may be saved.") },
    });
    expect(built.fakes.sheet(FINANCE).writes).toEqual([]);
  });
});

describe("the problem a save names, to report", () => {
  const changing = async (built: Built) =>
    sendNaming(built, { ...ADD_CAFE, digest: (await preview(built, ADD_CAFE)).body.digest });

  it("is there when the rule couldn't be written, and when its lines couldn't, and says it was a change to a rule", async () => {
    const built = await build();
    built.fakes.sheet(TOOL).throwOnBatch = new Error("Sheets is down for EXAMPLE CAFE");
    const none = await changing(built);
    built.fakes.sheet(TOOL).throwOnBatch = null;
    built.fakes.sheet(FINANCE).throwOnTab = OCTOBER;
    const half = await changing(built);
    expect([none.status, half.status, half.body.notSure]).toEqual([502, 200, 2]);
    for (const { body } of [none, half]) {
      const report = await reportOn(built, body.problemId!);
      expect(report).toMatch(
        /^Where: Changing a rule\nOutcome: failed\nDone before it stopped: log rows \d+\nError: Error$/m,
      );
      expect(report).not.toContain("CAFE");
    }
  });

  it("says that nothing was changed when the click wrote nothing: the rule was in, and the log took no line", async () => {
    const built = await build();
    built.fakes.sheet(FINANCE).throwOnTab = OCTOBER;
    await changing(built);
    built.fakes.sheet(FINANCE).throwOnTab = null;
    const log = (await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2026"))!;
    built.fakes.sheet(log).throwOnBatch = new Error("Sheets is down");
    const { body } = await changing(built);
    expect(await (await get(built.app, `/api/problems/${body.problemId}`)).json()).toMatchObject({
      title: "Changing a rule didn't work",
      kept: "Nothing was changed.",
    });
  });

  it("isn't there for one that went well, or was refused", async () => {
    const built = await build();
    const { digest } = (await preview(built, ADD_CAFE)).body;
    expect((await sendNaming(built, { ...ADD_CAFE, digest })).body).not.toHaveProperty("problemId");
    plantSupportRun(built.fakes);
    const refused = await sendNaming(built, { ...ADD_CAFE, digest });
    expect([refused.status, refused.body.problemId]).toEqual([409, undefined]);
  });
});

describe("the Change a save names, to undo", () => {
  const naming = async (built: Built, change: RuleChangeBody, digest?: string) => {
    const sent = { ...change, digest: digest ?? (await preview(built, change)).body.digest };
    return (await sendNaming(built, sent)).body.change;
  };
  const undoOf = async (built: Built, change: string) => {
    const path = `/api/undo/changes/${change}`;
    const { digest } = (await (await get(built.app, path)).json()) as UndoPreview;
    return (await post(built.app, path, { digest })).status;
  };
  const all = async ({ fakes, toolFolder }: Built) =>
    (await readLog(fakes, toolFolder)).runs.map((r) => r.changes.map((c) => c.id));

  it("is the rule's own, and undoing it takes the rule and its lines back", async () => {
    const built = await build();
    const change = await naming(built, ADD_CAFE);
    expect(change).toBe((await all(built))[0]![0]);
    expect(await undoOf(built, change!)).toBe(200);
    expect(filled(built).slice(0, 3)).toEqual(["/", "Travel/", "/"]);
  });

  it("is there for a change that fills nothing, and for one whose lines failed", async () => {
    const built = await build();
    const rule = await named(built, "EXAMPLE BOOKS");
    const off = await naming(built, { do: "turn off", tab: "Vendors", rule });
    built.fakes.sheet(FINANCE).throwOnTab = OCTOBER;
    const half = await naming(built, ADD_CAFE);
    expect([[off], half]).toEqual([(await all(built))[0], (await all(built))[1]![0]]);
  });

  it("is the earlier click's when the same request only finishes that one", async () => {
    const built = await build({ november: [bank("02.11.2026", "Example Cafe", "€2.00")] });
    const { digest } = (await preview(built, ADD_CAFE)).body;
    built.fakes.sheet(FINANCE).throwOnTab = NOVEMBER;
    const first = await naming(built, ADD_CAFE, digest);
    built.fakes.sheet(FINANCE).throwOnTab = null;
    expect(await naming(built, ADD_CAFE, digest)).toBe(first);
    expect(await naming(built, ADD_CAFE, digest)).toBe(first);
    expect(first).toBe((await all(built))[0]![0]);
  });

  it("is the filled line's when the rule is saved as it was, never an older edit of that rule", async () => {
    const built = await build();
    const books = async () => named(built, "EXAMPLE BOOKS");
    await naming(built, { do: "edit", tab: "Vendors", rule: await books(), fields: { Category: "Supplies" } });
    put(built, 6, CATEGORY, "");
    const asIs = await naming(built, { do: "edit", tab: "Vendors", rule: await books(), fields: {} });
    expect(asIs).toBe((await all(built))[1]![0]);
    expect(await undoOf(built, asIs!)).toBe(200);
    expect((await books()).shows.Category).toBe("Supplies");
  });
});

describe("undoing it", () => {
  it("clears the rule and every line it filled, from any one of its changes, but for a line edited since", async () => {
    const built = await build();
    const rules = structuredClone(rowsOf(vendors(built)));
    await save(built, ADD_CAFE);
    put(built, 4, CATEGORY, "Books");

    const { shown, status, body } = await undo(built, 0, 1);

    expect(shown.confirm).toBe("Undo 2 Changes");
    expect(shown.undo.map((u) => u.what)).toEqual([
      "Changed Category for Example Cafe, 03.10.2026, €4.00, October",
      "Changed Bank text starts with, Vendor and Category in Vendors",
    ]);
    expect([status, body.kept.length]).toEqual([200, 1]);
    expect(filled(built).slice(0, 3)).toEqual(["/", "Travel/", "Books/"]);
    expect(rowsOf(vendors(built)).slice(0, 2)).toEqual(rules);
    expect(rowsOf(vendors(built))[2]!.join("")).toBe("");
  });

  it("puts an edited rule's old values back, its tags' too, and clears what the edit filled", async () => {
    const built = await build({ lines: [bank("08.10.2026", "Example Books", "€8.00")] });
    const tool = built.fakes.sheet(TOOL);
    const before = [rowsOf(vendors(built)), rowsOf(tool.tab("Tags").grid)];
    const fields = { "Bank text starts with": "EXAMPLE BOOK", Category: "", "Credit category": "Refunds" };
    await save(built, { do: "edit", tab: "Vendors", rule: await named(built, "EXAMPLE BOOKS"), fields });
    expect(filled(built)).toEqual(["/Events"]);
    // Sorted since: the rule is found by its name.
    vendors(built).splice(1, 2, vendors(built)[2]!, vendors(built)[1]!);
    expect((await undo(built)).status).toBe(200);
    expect(filled(built)).toEqual(["/"]);
    expect([rowsOf(vendors(built)).reverse(), rowsOf(tool.tab("Tags").grid)]).toEqual(before);
  });

  it.each<[string, number, string]>([
    ["a cell the action wrote", 2, "Books"],
    ["another cell of the rule", 3, "Refunds"],
    ["its Turned off on", 6, "02.11.2026"],
  ])("undoes nothing when the rule changed since: %s", async (_what, col, text) => {
    const built = await build();
    await save(built, ADD_CAFE);
    vendors(built)[3]![col] = cell(text);
    const { shown, status } = await undo(built);
    expect([shown.undo, shown.kept.length, status]).toEqual([[], 3, 422]);
    expect(filled(built).slice(0, 3)).toEqual(["Supplies/", "Travel/", "Supplies/"]);
  });

  it("undoes nothing when the app changed the rule again since, until that is undone", async () => {
    const built = await build();
    await save(built, ADD_CAFE);
    await save(built, { do: "turn off", tab: "Vendors", rule: await named(built, "EXAMPLE CAFE") });
    expect((await undo(built, 1)).status).toBe(422);
    expect((await undo(built)).status).toBe(200);
    // The undo is an action of its own, the newest now.
    expect((await undo(built, 2)).status).toBe(200);
    expect(filled(built)[0]).toBe("/");
  });

  it("finds a rule whose bank text is a number, and never writes that number as text", async () => {
    const built = await build();
    const number = { ...cell("2024"), numberValue: 2024 };
    vendors(built)[1]![0] = number;
    const rule = await named(built, "2024");
    await save(built, { do: "edit", tab: "Vendors", rule, fields: { Vendor: "Books Ltd" } });
    expect(vendors(built)[1]![0]).toEqual(number);
    expect((await undo(built)).status).toBe(200);
    expect(vendors(built)[1]!.slice(0, 2)).toEqual([number, cell("Example Books")]);
  });
});

describe("undoing a rule that filled 200 lines", () => {
  const cafes = (month: string) =>
    Array.from({ length: 100 }, (_, i) =>
      bank(`${String((i % 28) + 1).padStart(2, "0")}.${month}.2026`, "Example Cafe", `€${i + 1}.00`),
    );

  /** Counts the click's calls to Google Sheets, of every spreadsheet, the log too. */
  function counting({ fakes }: Built): { read: number; write: number } {
    const calls = { read: 0, write: 0 };
    for (const id of fakes.spreadsheets.ids()) {
      const sheet = fakes.sheet(id) as unknown as Record<string, (...args: unknown[]) => unknown>;
      for (const [method, kind] of Object.entries(SHEETS_METHODS)) {
        const call = sheet[method]!.bind(sheet);
        sheet[method] = (...args) => {
          calls[kind]++;
          return call(...args);
        };
      }
    }
    return calls;
  }

  it("asks Google a few times for each month tab, not for each line, and logs each line's undo", async () => {
    const built = await build({ lines: cafes("10"), november: cafes("11") });
    expect((await save(built, ADD_CAFE)).body).toMatchObject({ filled: 200 });
    put(built, 5, CATEGORY, "Books");
    const run = (await readLog(built.fakes, built.toolFolder)).runs.at(-1)!;
    const path = `/api/undo/changes/${run.changes[0]!.id}`;
    const { digest } = (await (await get(built.app, path)).json()) as UndoPreview;

    const calls = counting(built);
    const res = await post(built.app, path, { digest });

    expect(((await res.json()) as UndoDone).summary).toBe("Undid 200 changes; kept 1");
    // Google takes 60 reads a minute.
    expect(calls.read).toBeLessThan(45);
    expect(calls.write).toBeLessThan(12);
    expect([...filled(built), ...filled(built, NOVEMBER)].filter((l) => l !== "/")).toEqual(["Books/"]);
    const { changes } = await readLog(built.fakes, built.toolFolder);
    const back = run.changes.map((c) => changes.get(c.id)!);
    expect(back.filter((c) => c.undoneWhole)).toHaveLength(200);
    // Each is a Change of its own, whose rows name the one it takes back.
    expect(new Set(back.flatMap((c) => c.undoneBy.map((r) => r.change))).size).toBe(200);
  });

  it("can be finished when Google stops answering after the first month tab", async () => {
    const built = await build({ lines: cafes("10"), november: cafes("11") });
    await save(built, ADD_CAFE);
    built.fakes.sheet(FINANCE).throwOnTab = OCTOBER;
    expect((await undo(built)).status).toBe(502);
    expect([filled(built)[0], filled(built, NOVEMBER)[0]]).toEqual(["Supplies/", "/"]);
    built.fakes.sheet(FINANCE).throwOnTab = null;
    // Somebody edits a line while its undo is broken off.
    put(built, 5, CATEGORY, "Books");
    expect((await undo(built, 1)).body.summary).toBe("Undid 100 changes; kept 1");
    expect([...filled(built), ...filled(built, NOVEMBER)].filter((l) => l !== "/")).toEqual(["Books/"]);
    expect(rowsOf(vendors(built)).filter((r) => r[0] === "EXAMPLE CAFE")).toEqual([]);
  });

  it("marks every line that is back when only Google's answer was lost", async () => {
    const built = await build();
    await save(built, ADD_CAFE);
    const finance = built.fakes.sheet(FINANCE);
    const writeCells = finance.writeCells.bind(finance);
    finance.writeCells = async (...args) => {
      await writeCells(...args);
      throw new Error("socket hang up");
    };
    expect((await undo(built)).status).toBe(502);
    const [run] = (await readLog(built.fakes, built.toolFolder)).runs;
    expect(run!.changes.map((c) => c.undoneWhole)).toEqual([false, true, true]);
  });

  it("logs a line it kept when Google then stops answering, also one somebody cleared", async () => {
    const built = await build();
    await save(built, ADD_CAFE);
    const run = (await readLog(built.fakes, built.toolFolder)).runs.at(-1)!;
    const path = `/api/undo/changes/${run.changes[0]!.id}`;
    const { digest } = (await (await get(built.app, path)).json()) as UndoPreview;
    built.fakes.sheet(FINANCE).throwOnTab = OCTOBER;
    atLook(built.fakes, 2, () => put(built, 2, CATEGORY, ""));
    expect((await post(built.app, path, { digest })).status).toBe(502);
    const { changes } = await readLog(built.fakes, built.toolFolder);
    const [, cleared, other] = run.changes.map((c) => changes.get(c.id)!);
    expect([cleared!.keptBy.length, cleared!.undoneWhole, other!.keptBy.length]).toEqual([1, false, 0]);
  });
});

describe("with two years' finance sheets open as one", () => {
  it("fills the lines of both, each in its own sheet, and undo clears both", async () => {
    const on = demoFakes();
    placeTestCopies(on.fakes.drive, PROGRAM, "demo-2027");
    await listSheets(on.fakes, TOOL, [2026, FINANCE], [2027, "demo-2027"]);
    const built = await build({ on, recorded: false });
    const next = on.fakes.sheet("demo-2027");
    const inJune = bank("04.06.2027", "Example Cafe", "€4.00");
    await next.addTab(MIDSUMMER, [HEADERS.map((h) => cell(h)), inJune]);
    // One record for every year, in the tool spreadsheet.
    await recordLines(built, OCTOBER, LINES(), TOOL);
    await recordLines(built, MIDSUMMER, [inJune], TOOL);
    const june = () => next.tab(MIDSUMMER).grid[1]![CATEGORY]!.text;

    expect(await save(built, ADD_CAFE)).toEqual(saved(3, "3 bank lines are filled as this rule says."));
    expect([june(), filled(built)[0]]).toEqual(["Supplies", "Supplies/"]);
    expect((await undo(built)).status).toBe(200);
    expect([june(), filled(built)[0]]).toEqual(["", "/"]);
  });
});

describe("beside the bank line's own page", () => {
  it("fills what the page then says the rules give", async () => {
    const built = await build();
    await save(built, ADD_CAFE);
    const key = encodeURIComponent(`row:${OCTOBER}|03.10.2026|400|1`);
    const line = (await (await get(built.app, `/api/lines/${key}`)).json()) as LineDetail;
    expect([line.line.category, line.rules?.category]).toEqual(["Supplies", "Supplies"]);
  });
});
