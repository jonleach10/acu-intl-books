// tool-setup --import-rules fills the empty Vendors, Credits and Tags tabs from the alias file, once (door 1), on the
// fakes and through the real write path. Synthetic data only: any IBAN is DE00.

import { describe, expect, it } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import type { SpreadsheetTarget } from "../src/shared/config";
import { loadRules } from "../src/shared/rules/load";
import { CREDITS_HEADERS, TAGS_HEADERS, VENDORS_HEADERS } from "../src/shared/rules/tabs";
import type { CliRun } from "../src/shared/run-lock/cli";
import { CATEGORIES_HEADERS, OTHER_CREDITS_SETTING, readSettings, SETTINGS } from "../src/shared/settings";
import { logRun, runLogged } from "../src/shared/write-path/cli";
import type { AliasTable } from "../src/tools/import-bank-statement/aliases";
import { buildToolSetupReport, toolSetupSummaryLine } from "../src/tools/tool-setup/report";
import { aliasTableFrom, ALREADY_RULES } from "../src/tools/tool-setup/rules";
import { runToolSetup, type ToolSetupPorts } from "../src/tools/tool-setup/run";
import { logRows } from "./helpers/log-rows";
import { TEST_PROGRAM } from "./helpers/program";

const TODAY = { year: 2026, month: 12, day: 23 };
const IBAN = "DE00123456781234567890";
/** The same made-up IBAN written another way: its digits in groups of `size`, parted by `gap`. */
const inGroups = (size: number, gap: string): string =>
  [IBAN.slice(0, 4), ...IBAN.slice(4).match(new RegExp(`.{1,${size}}`, "g"))!].join(gap);
const TABLE: AliasTable = {
  vendors: [
    { match: "EXAMPLE SHOP", vendor: "Example Shop", category: "Supplies" },
    {
      match: "EXAMPLE SHOP MUSTERSTADT",
      vendor: "Example Shop Musterstadt",
      category: "Books",
      creditCategory: "Refunds",
      tags: [{ tag: "Term 1", months: [9, 10] }],
    },
  ],
  credits: [{ counterparty: "EXAMPLE PAYER", category: "Grants" }],
  creditDefault: "Other income",
  tags: ["Events", "Term 1"],
};
const CATEGORIES = ["Supplies", "Books", "Refunds", "Grants", "Other income"];
const TABS = ["Vendors", "Credits", "Tags"] as const;
const RUN = "20261223-100000-a1b2c3";
const LOCKED: CliRun = {
  lockLine: `taken (run ${RUN})`,
  shouldStop: () => false,
  runId: RUN,
  person: "The admin (admin@example.org)",
};

/** A tool spreadsheet set up before the rules, with these Categories, and a run of the import on it. */
async function setUp(categories: string[] = CATEGORIES) {
  const ports = fakePorts(TEST_PROGRAM);
  ports.drive.addPath(["2026 Demo Finances", "TEST"]);
  const options = (dryRun: boolean, knownId: string | null) => ({
    dryRun,
    production: false,
    folderName: "Finance tool",
    parentPath: ["2026 Demo Finances", "TEST"],
    fromConfig: null,
    knownId,
    driveRoot: TEST_PROGRAM,
  });
  const id = (
    await runToolSetup({ drive: ports.drive, openSheets: async (sid) => ports.sheet(sid) }, options(false, null))
  ).spreadsheet.id!;
  const sheet = ports.sheet(id);
  sheet.tab("Categories").grid.push(...categories.map((c) => [cell(c)]));
  const tool: SpreadsheetTarget = { id, isProduction: false, label: "the test tool spreadsheet" };
  const run = async (
    table: AliasTable | null = TABLE,
    over: { dryRun?: boolean } & Partial<Pick<ToolSetupPorts, "shouldStop" | "categoriesFrom">> = {},
  ) => {
    const { dryRun = false, ...more } = over;
    const logging = logRun(ports, dryRun ? { ...LOCKED, runId: null, person: null } : LOCKED, {
      via: "CLI tool-setup",
      why: "Set up the tool spreadsheet",
      dryRun,
      toolSpreadsheet: tool,
      version: "0.1.0",
      offsetMinutes: () => 60,
    });
    const { result } = await runLogged(
      logging,
      async (p, keys) =>
        runToolSetup(
          {
            drive: await p.openDrive(),
            openSheets: (sid) => p.openSheets({ ...tool, id: sid }),
            ...(table === null ? {} : { rulesFrom: { table, today: TODAY } }),
            ...more,
            keys,
          },
          options(dryRun, id),
        ),
      toolSetupSummaryLine,
    );
    return result;
  };
  const text = (tab: string) => sheet.tab(tab).grid.map((r) => r.map((c) => c.text));
  const other = () => text("Settings").find((r) => r[0] === OTHER_CREDITS_SETTING)![1];
  const loaded = () =>
    loadRules(sheet, {
      otherCreditsCategory: readSettings(sheet.tab("Settings").grid).values.otherCreditsCategory ?? "",
    });
  const logged = async () => logRows(ports, (await ports.drive.parentOf(id))!);
  return { ports, sheet, run, text, other, loaded, logged };
}
const report = (r: Awaited<ReturnType<typeof runToolSetup>>) =>
  buildToolSetupReport(r, { today: "2026-12-23", label: "test copy" }).toString();

describe("the rule tabs and the setting", () => {
  it("are made with their headers, and the setting has to be filled in", async () => {
    const w = await setUp();
    expect(TABS.map((t) => w.text(t))).toEqual([[[...VENDORS_HEADERS]], [[...CREDITS_HEADERS]], [[...TAGS_HEADERS]]]);
    expect(w.other()).toBe("");
    expect((await w.run(null)).settings.map((p) => p.message)).toContainEqual(
      expect.stringMatching(/Other credits category: Fill in its Value/),
    );
  });

  it("are added to a spreadsheet set up before them, and nothing else is", async () => {
    const w = await setUp();
    w.sheet.tabs = w.sheet.tabs.filter((t) => !(TABS as readonly string[]).includes(t.title));
    const settings = w.sheet.tab("Settings");
    settings.grid = settings.grid.filter((r) => r[0]?.text !== OTHER_CREDITS_SETTING);

    const dry = await w.run(TABLE, { dryRun: true });
    expect([dry.tabsAdded, dry.rowsAdded, dry.rules]).toEqual([
      [...TABS],
      [OTHER_CREDITS_SETTING],
      expect.objectContaining({ vendors: 2, credits: 1, tags: 2, otherCredits: true }),
    ]);
    expect(w.sheet.titles()).not.toContain("Vendors");

    expect({ ...(await w.run()), dryRun: true }).toEqual(dry);
    expect([w.other(), w.text("Vendors").length]).toEqual(["Other income", 3]);
  });
});

describe("tool-setup --import-rules", () => {
  it("writes the alias file's rules in file order, which the app loads as the file's own, longest bank text first", async () => {
    const w = await setUp();

    const result = await w.run();

    expect(w.text("Vendors")).toEqual([
      [...VENDORS_HEADERS],
      ["EXAMPLE SHOP", "Example Shop", "Supplies"],
      ["EXAMPLE SHOP MUSTERSTADT", "Example Shop Musterstadt", "Books", "Refunds"],
    ]);
    expect(w.text("Credits")[1]).toEqual(["EXAMPLE PAYER", "", "Grants"]);
    expect(w.text("Tags").slice(1)).toEqual([["Term 1", "EXAMPLE SHOP MUSTERSTADT", "Sep, Oct"], ["Events"]]);
    expect([w.other(), result.problems]).toEqual(["Other income", []]);

    const rules = await w.loaded();
    expect(rules).toMatchObject({ ok: true });
    expect(rules.ok && rules.book.table).toEqual({
      ...TABLE,
      vendors: [...TABLE.vendors].reverse(),
      tags: ["Term 1", "Events"],
    });
  });

  it("counts what it did in the Summary and the closing line, and says which rows the new order changes", async () => {
    const w = await setUp();
    const result = await w.run();
    expect(report(result)).toMatch(
      /Vendor rules imported \| 2 \|\n\| Credit rules imported \| 1 \|\n\| Tag rules imported \| 2 \|/,
    );
    expect(report(result)).toMatch(/Rules whose order matters \| 1 \|\n\| Other credits category filled \| 1 \|/);
    expect(report(result)).toContain("- Vendors row 3 now comes before row 2");
    expect(toolSetupSummaryLine(result)).toContain("; 5 rule(s) from the alias file; ");
    expect(report(await w.run(null))).not.toContain("rules imported");
  });

  it("logs all three tabs as one Change, and the setting as its own, from the alias file", async () => {
    const w = await setUp();
    await w.run();

    const rows = (await w.logged()).filter((r) => r.Change !== "");
    const rules = rows.filter((r) => (TABS as readonly string[]).includes(r.Tab!));
    expect(new Set(rules.map((r) => r.Tab))).toEqual(new Set(TABS));
    expect(new Set(rules.map((r) => [r.Change, r.Why].join(" ")))).toEqual(
      new Set([`${RUN}-2 The alias file's vendor rules, imported once`]),
    );
    expect(rows.filter((r) => r.Tab === "Settings").map((r) => [r.Change, r["New value"], r.Why])).toEqual([
      [`${RUN}-1`, "Other income", "Filled from the alias file"],
    ]);
  });

  it("imports only once: nothing the second time, nor while any of the tabs has a rule", async () => {
    const w = await setUp();
    await w.run();
    const before = TABS.map((t) => w.text(t));

    const again = await w.run({ ...TABLE, vendors: [] });

    expect(TABS.map((t) => w.text(t))).toEqual(before);
    expect([again.rules, again.problems]).toEqual([
      expect.objectContaining({ vendors: 0, credits: 0, tags: 0, otherCredits: false }),
      [],
    ]);
    expect(report(again)).toContain("The rule tabs already have rules; nothing imported. Vendors row 2 isn't empty.");

    const one = await setUp();
    // A note beside the columns counts too, so the report says where to look.
    one.sheet.tab("Tags").grid.push(
      [],
      ["", "", "", "", "Ask support"].map((t) => cell(t)),
    );
    expect((await one.run()).rules).toMatchObject({ vendors: 0, note: `${ALREADY_RULES} Tags row 3 isn't empty.` });
    expect([one.text("Vendors"), one.other()]).toEqual([[[...VENDORS_HEADERS]], ""]);
  });

  it.each([
    ["missing", ["Tag", "Vendor rule", "When", "Turned off on"], "has no Months"],
    ["doubled", ["Tag", "Vendor rule", "Months", "Turned off on", "Months"], "has Months more than once"],
  ])("imports nothing while a tab has a %s column, and says which", async (_what, header, problem) => {
    const w = await setUp();
    w.sheet.tab("Tags").grid = [header.map((h) => cell(h))];
    const result = await w.run();
    expect(result.rules).toMatchObject({ vendors: 0, note: "The Tags tab's header can't be read; nothing imported." });
    expect(result.problems).toEqual([expect.stringContaining(problem)]);
  });

  it("keeps an Other credits category somebody filled in", async () => {
    const w = await setUp();
    w.sheet.tab("Settings").grid.find((r) => r[0]!.text === OTHER_CREDITS_SETTING)![1] = cell("Grants");
    const result = await w.run();
    expect([w.other(), result.rules!.otherCredits, result.rules!.vendors]).toEqual(["Grants", false, 2]);

    // The app would refuse the rules beside this one, so the import does.
    const wrong = await setUp();
    wrong.sheet.tab("Settings").grid.find((r) => r[0]!.text === OTHER_CREDITS_SETTING)![1] = cell("Nowhere");
    expect((await wrong.run()).problems).toEqual(['Other credits category "Nowhere" isn\'t on the Categories tab.']);
    expect(wrong.text("Vendors")).toHaveLength(1);
  });

  it("does nothing to the tabs without the flag, and a dry run says the same as the run and writes nothing", async () => {
    const w = await setUp();
    expect((await w.run(null)).rules).toBeNull();
    const writes = w.sheet.batches.length;
    const dry = await w.run(TABLE, { dryRun: true });
    expect([w.sheet.batches.length, w.text("Vendors").length, w.other()]).toEqual([writes, 1, ""]);
    expect({ ...(await w.run()), dryRun: true }).toEqual(dry);
  });

  it("writes the three tabs in one batch: one that fails leaves none, and the next run imports them all", async () => {
    const w = await setUp();
    w.sheet.throwOnBatch = new Error("Sheets is down");
    await expect(w.run()).rejects.toThrow("Sheets is down");
    expect(TABS.map((t) => w.text(t).length)).toEqual([1, 1, 1]);
    w.sheet.throwOnBatch = null;
    const before = w.sheet.batches.length;
    expect((await w.run()).rules).toMatchObject({ vendors: 2, credits: 1, tags: 2 });
    expect(w.sheet.batches).toHaveLength(before + 1);
  });

  it("a run told to stop before them imports none and says so", async () => {
    const w = await setUp();
    const stopped = await w.run(TABLE, { shouldStop: () => true });
    expect(stopped.rules).toMatchObject({
      vendors: 0,
      note: "The run was stopped before the rules.",
      otherCredits: false,
    });
    expect([w.text("Vendors").length, w.other()]).toEqual([1, ""]);
  });

  it("finds its place under a header somebody moved, and names those rows", async () => {
    const w = await setUp();
    w.sheet.tab("Vendors").grid = [
      [cell("Rules for bank payments")],
      ["Vendor", "Bank text starts with", ...VENDORS_HEADERS.slice(2)].map((t) => cell(t)),
    ];
    const result = await w.run();
    expect(w.text("Vendors")[2]!.slice(0, 3)).toEqual(["Example Shop", "EXAMPLE SHOP", "Supplies"]);
    expect(result.rules!.orderMatters).toEqual([{ shorterRow: 3, longerRow: 4 }]);
    expect(await w.loaded()).toMatchObject({ ok: true });
  });
});

describe("a rule whose bank text holds a bank reference", () => {
  const table: AliasTable = {
    ...TABLE,
    vendors: [
      ...TABLE.vendors,
      { match: `EXAMPLE CLINIC ${IBAN}`, vendor: "Example Clinic", category: "Supplies" },
      { match: IBAN, vendor: "Nobody", category: "Supplies" },
    ],
  };

  it("is cut and imported turned off, or left out, and the report names its place and never its text", async () => {
    const w = await setUp();

    const result = await w.run(table);

    expect(w.text("Vendors")[3]).toEqual(["EXAMPLE CLINIC", "Example Clinic", "Supplies", "", "", "", "23.12.2026"]);
    expect(w.text("Vendors")).toHaveLength(4);
    expect(report(result)).toContain("- Vendors row 4");
    expect(report(result)).toContain("- Vendors 4: nothing left after the cut");
    expect(report(result)).toMatch(/Rules cut before a bank reference \| 1 \|\n\| Rules left out \| 1 \|/);
    const everywhere = JSON.stringify([report(result), w.sheet.tabs, await w.logged()]);
    expect(everywhere).not.toContain(IBAN);
    expect(await w.loaded()).toMatchObject({ ok: true });
  });

  it.each([
    ["with two spaces", inGroups(4, "  ")],
    ["with dots", inGroups(4, ".")],
    ["in fives", inGroups(5, " ")],
  ])("is cut from every field a reference written %s can be in", async (_how, number) => {
    const w = await setUp();
    const result = await w.run({
      vendors: [
        { match: `EXAMPLE CLINIC ${number}`, vendor: "Example Clinic" },
        { match: "EXAMPLE GYM", vendor: `Example Gym ${number}` },
      ],
      credits: [{ text: `bonus ${number}`, category: "Grants" }],
      creditDefault: "Other income",
      tags: [`Events ${number}`],
    });
    expect(w.text("Vendors").slice(1)).toEqual([["EXAMPLE CLINIC", "Example Clinic", "", "", "", "", "23.12.2026"]]);
    expect(w.text("Credits")[1]).toEqual(["", "bonus", "Grants", "23.12.2026"]);
    expect(result.rules!.leftOut.map((l) => [l.tab, l.why])).toEqual([
      ["Vendors", "a bank identifier outside its match"],
      ["Tags", "a bank identifier in its tag"],
    ]);
    const everywhere = JSON.stringify([report(result), TABS.map((t) => w.text(t)), w.other(), await w.logged()]);
    expect(everywhere).not.toMatch(/1234|5678|12345/);
  });

  it("stops the import when it is in creditDefault or in a Category's name, without showing it", async () => {
    for (const categories of [CATEGORIES, []]) {
      const w = await setUp(categories);
      const result = await w.run({ ...TABLE, creditDefault: `Income ${IBAN}` });
      expect(result.problems).toEqual([
        "The alias file's creditDefault holds a bank reference. Take it out, then run again.",
      ]);
      expect([w.other(), w.text("Vendors").length]).toEqual(["", 1]);
    }
    const w = await setUp();
    const vendors = [{ match: "EXAMPLE SHOP", vendor: "Example Shop", category: `Fees ${IBAN}` }];
    expect((await w.run({ ...TABLE, vendors })).problems).toEqual([
      "The alias file names Categories that aren't on the Categories tab: one that holds a bank reference.",
    ]);
    w.sheet.tab("Categories").grid.push([cell(`Fees ${IBAN}`)], [cell(`Fees ${IBAN}`)]);
    expect((await w.run()).problems).toEqual(
      [7, 8].map((n) => `Categories tab: Row ${n}, Category: It holds a bank reference. Use the name part only.`),
    );
  });

  it("says which shorter rule decides its lines meanwhile, by the rows the tab has", async () => {
    const w = await setUp();
    w.sheet.tab("Vendors").grid.unshift([cell("Rules for bank payments")]);
    const result = await w.run({
      ...TABLE,
      vendors: [
        { match: `EXAMPLE CLINIC ${IBAN}`, vendor: "Example Clinic", category: "Supplies" },
        { match: "EXAMPLE", vendor: "Example General", category: "Supplies" },
        { match: "EXAMPLE GYM", vendor: `Example Gym ${IBAN}`, category: "Supplies" },
        { match: `OTHER ${IBAN}`, vendor: "Other", category: "Supplies" },
      ],
    });
    expect(result.rules!.cut).toEqual([
      { tab: "Vendors", row: 3, takenBy: 4 },
      { tab: "Vendors", row: 5 },
    ]);
    expect(report(result)).toContain("- Vendors row 3. Vendors row 4, which is on, decides its lines meanwhile");
    expect(report(result)).toMatch(/- Vendors 3: a bank identifier outside its match\. Vendors row 4, which is on/);
    // A rule that is off decides nothing, so no order matters.
    expect(result.rules!.orderMatters).toEqual([]);
  });
});

describe("the alias file's text", () => {
  const good = { vendors: [], credits: [], creditDefault: "Other income" };

  it("is read as every tool reads it", () => {
    expect(aliasTableFrom(JSON.stringify(good))).toEqual(good);
  });

  it.each<[string, string, string]>([
    ["a missing quote", `{"vendors":[{"match": ${IBAN}"}]}`, "The alias file isn't valid JSON."],
    [
      "a tag that isn't in the list",
      JSON.stringify({ ...good, tags: [], vendors: [{ match: "A", vendor: "B", tags: [{ tag: `Fees ${IBAN}` }] }] }),
      "The alias file has a mistake at vendors[0].tags[0].tag (its lists count from 0).",
    ],
    [
      "an unknown key",
      JSON.stringify({ ...good, vendors: [{ match: "A", vendor: "B", [IBAN]: "x" }] }),
      "The alias file has a mistake at vendors[0] (its lists count from 0).",
    ],
  ])("with %s is refused by its place, never quoted", (_what, text, words) => {
    expect(() => aliasTableFrom(text)).toThrow(`${words} Correct it, then run again.`);
  });
});

describe("the Categories the rules name", () => {
  it("are written as the Categories tab spells them", async () => {
    const w = await setUp(["SUPPLIES", "books", "Refunds", "Grants", "Other  Income"]);
    await w.run();
    expect(w.text("Vendors").map((r) => r[2])).toEqual(["Category", "SUPPLIES", "books"]);
    expect(await w.loaded()).toMatchObject({ ok: true });

    const credits = await setUp(["Supplies", "Books", "Refunds", "GRANTS", "Other income"]);
    await credits.run();
    expect(credits.text("Credits")[1]).toEqual(["EXAMPLE PAYER", "", "GRANTS"]);
  });

  it("are warned about when one is turned off, since its rules then give nothing", async () => {
    const w = await setUp();
    w.sheet.tab("Categories").grid[1] = ["Supplies", "", "", "01.12.2026"].map((t) => cell(t));
    const result = await w.run();
    expect([result.rules!.vendors, result.problems]).toEqual([2, []]);
    expect(report(result)).toContain(
      'Vendors row 2, EXAMPLE SHOP: Category "Supplies" is turned off, so the rule fills nothing for it.',
    );
  });

  it("stop the import before anything is written when one isn't on the tab, naming it", async () => {
    const w = await setUp(CATEGORIES.filter((c) => c !== "Books" && c !== "Other income"));
    const batches = w.sheet.batches.length;

    const result = await w.run();

    expect(result.problems).toEqual([
      'The alias file names Categories that aren\'t on the Categories tab: "Books", "Other income".',
    ]);
    expect(result.rules).toMatchObject({ vendors: 0, credits: 0, tags: 0, note: "Nothing was imported." });
    expect([w.other(), w.sheet.batches.length, TABS.map((t) => w.text(t).length)]).toEqual(["", batches, [1, 1, 1]]);
  });

  it("stop it too when one is for the other side, and when the Categories tab can't be read", async () => {
    const w = await setUp();
    w.sheet.tab("Categories").grid[2]![1] = cell("Credit");
    expect((await w.run()).problems).toEqual([
      'Vendors row 3, EXAMPLE SHOP MUSTERSTADT: Category "Books" is for payments in only.',
    ]);
    w.sheet.tab("Categories").grid[2]![1] = cell("Sometimes");
    expect((await w.run()).problems).toEqual([
      expect.stringMatching(/^Categories tab: Row 3, Books: Used for "Sometimes" isn't Debit, Credit or Both\.$/),
    ]);
    expect(w.text("Vendors")).toHaveLength(1);
  });

  it("aren't checked while the tab is empty, and the report warns", async () => {
    const w = await setUp([]);
    const result = await w.run();
    expect([result.rules!.vendors, result.problems]).toEqual([2, []]);
    expect(report(result)).toContain("The Categories tab is empty, so the rules' Categories weren't checked.");
  });

  it("are checked against the rows the same run gives an empty tab", async () => {
    const w = await setUp([]);
    const finance = w.ports.sheet("demo-finance");
    const options = CATEGORIES.filter((c) => c !== "Grants");
    await finance.addTab("Template", [headerRow()], {
      validation: { options, ranges: [{ startRow: 1, endRow: 1000 }] },
    });
    const categoriesFrom = { openFinanceSheet: async () => finance, program: TEST_PROGRAM };

    const first = await w.run(TABLE, { categoriesFrom });
    expect([first.categoriesAdded.length, first.problems]).toEqual([
      4,
      ['The alias file names Categories that aren\'t on the Categories tab: "Grants".'],
    ]);

    w.sheet.tab("Categories").grid.push([cell("Grants")]);
    expect((await w.run(TABLE, { categoriesFrom })).rules).toMatchObject({ vendors: 2, warnings: [] });
    expect(w.text("Categories")[0]).toEqual([...CATEGORIES_HEADERS]);
  });
});

it("Other credits category is a setting every program needs, which config.json can't give", () => {
  expect(SETTINGS.find((s) => s.name === OTHER_CREDITS_SETTING)).toMatchObject({ required: true, kind: "text" });
});
