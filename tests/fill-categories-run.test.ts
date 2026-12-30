import { describe, expect, it } from "vitest";
import { EMPTY_CELL, type CellInfo } from "../src/shared/sheet-cells";
import { cell, FakeSheets, headerRow } from "../src/sandbox/fakes/sheets";
import {
  fillCategoriesReportName,
  fillCategoriesSummaryLine,
  runFillCategories,
} from "../src/tools/fill-categories/run";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { COMMERZBANK_HEADER } from "../src/tools/import-bank-statement/formats/commerzbank";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { formatMoney, tryParseMoney } from "../src/shared/money";
import type { SpreadsheetTarget } from "../src/shared/config";
import type { CliRun } from "../src/shared/run-lock/cli";
import { addLogSection, logRun, runLogged } from "../src/shared/write-path/cli";
import { withLog } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

const TEST_COPY: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };

// Synthetic data only: fictional vendors and a DE00 account.
const ACCOUNT = "DE00123456780000000000";
const booking = (date: string, amount: string, recipient: string) =>
  `${date};${date};Debit;Kartenzahlung ${recipient};${amount};EUR;${ACCOUNT};;;${recipient};`;
const CSV = [
  "﻿" + COMMERZBANK_HEADER,
  booking("08.06.2026", "-13,80", "FICTIONAL PIZZA MUSTERSTADT"),
  booking("11.06.2026", "-11,40", "MYSTERY LTD"),
  "",
].join("\r\n");

const aliases = parseAliasTable({
  tags: ["Field trips"],
  vendors: [
    { match: "FICTIONAL PIZZA", vendor: "Pizza Muster", category: "Shared meals" },
    { match: "PAPER PALACE", vendor: "Paper Palace", category: "Office Supplies" },
    { match: "BUS CO", vendor: "Bus Co", category: "Trips", tags: [{ tag: "Field trips", months: [6] }] },
  ],
  credits: [],
  creditDefault: "PAYMENT",
});

const JUNE = "(6) June 2026";
const HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt"];
const row = (date: string, vendor: string, amount: string, category = "", tag = ""): CellInfo[] => [
  cell(date),
  cell(vendor),
  cell(amount),
  cell(category),
  cell(tag),
  EMPTY_CELL,
  EMPTY_CELL,
];

/** A line of June, and whether the money came in (1) or went out (-1). */
type Recorded = [line: CellInfo[], sign: 1 | -1];

const paidOut = (line: CellInfo[]): Recorded => [line, -1];

/** The import record's tab with these lines, as an import leaves it. */
async function record(sheets: FakeSheets, lines: Recorded[]): Promise<void> {
  const rows = lines.map(([[date, vendor, amount], sign], i) => {
    const cents = sign * tryParseMoney(amount!.text)!;
    const line = [`line ${i}`, date!.text, "", vendor!.text, JUNE, "2026-06-30T08:00:00.000Z", "made-up.csv", ""];
    return line.map((t, col) => (col === 2 ? cell(formatMoney(cents), cents / 100) : cell(t)));
  });
  await sheets.addTab(LEDGER_TAB, [LEDGER_HEADER.map((h) => cell(h)), ...rows], { hidden: true });
}

/** Row 2 pairs with a booking, 3 has an alias, 4 has a history, 8 needs a person, 9 gets a Tag. */
function sheet(): FakeSheets {
  const sheets = new FakeSheets({ Template: [] });
  const lines = [
    row("08.06.2026", "Pizza Muster", "€13.80"),
    row("09.06.2026", "Paper Palace", "€34.00"),
    row("10.06.2026", "Corner Shop", "€7.00"),
    row("01.06.2026", "Corner Shop", "€9.00", "Groceries"),
    row("02.06.2026", "Corner Shop", "€8.00", "Groceries"),
    row("03.06.2026", "Corner Shop", "€6.00", "Groceries"),
    row("11.06.2026", "Mystery Ltd", "€11.40"),
    row("12.06.2026", "Bus Co", "€22.00", "Trips"),
  ];
  void sheets.addTab(JUNE, [headerRow(HEADERS), ...lines, row("", "", "")]);
  void record(sheets, lines.map(paidOut));
  return sheets;
}

function setup(dryRun: boolean, sheets = sheet()) {
  const lines: string[] = [];
  const opened = { count: 0 };
  const ports = {
    openSheets: async () => {
      opened.count++;
      return sheets;
    },
    log: (line: string) => void lines.push(line),
  };
  const options = {
    fileName: "statement.csv",
    text: CSV,
    aliases,
    vendorName: "Amazon",
    maxDays: 5,
    dryRun,
    sheetLabel: "Test copy",
    today: "2026-11-12",
  };
  return { sheets, lines, opened, ports, options };
}

describe("runFillCategories", () => {
  it("fills the empty Category and Tag cells it can decide, and never touches a filled one", async () => {
    const s = setup(false);

    const result = await runFillCategories(s.ports, s.options);

    const text = (value: string) => ({ kind: "text", text: value });
    expect(s.sheets.writes).toEqual([
      {
        title: JUNE,
        writes: [
          { row: 1, col: 3, value: text("Shared meals") },
          { row: 2, col: 3, value: text("Office Supplies") },
          { row: 3, col: 3, value: text("Groceries") },
          { row: 8, col: 4, value: text("Field trips") },
        ],
      },
    ]);
    expect(s.sheets.cellAt(JUNE, 1, 3).text).toBe("Shared meals");
    expect(s.sheets.cellAt(JUNE, 7, 3).text).toBe("");
    expect(s.sheets.cellAt(JUNE, 8, 4).text).toBe("Field trips");
    expect(result.decisions.map((d) => d.status)).toEqual(["fill", "fill", "fill", "needs-you"]);
    expect(s.lines).toEqual(["File: statement.csv (Commerzbank CSV): 2 booked rows"]);
    expect(s.opened.count).toBe(1);
  });

  it("reports what it filled, where from, and what needs a person", async () => {
    const s = setup(false);

    const result = await runFillCategories(s.ports, s.options);

    expect(result.report().toString()).toBe(
      [
        "# ACU Int'l Books: Category fill",
        "",
        "2026-11-12. Sheet: Test copy. File: statement.csv. Bank bookings paired at most 5 days apart.",
        "",
        "## Summary",
        "",
        "| Item | Count |",
        "| --- | --- |",
        "| Empty Category | 4 |",
        "| Filled from the bank booking | 1 |",
        "| Filled from the vendor name | 1 |",
        "| Filled from the sheet's history | 1 |",
        "| Need you | 1 |",
        "| Empty Tag | 8 |",
        "| Filled Tag | 1 |",
        "",
        "## Need you",
        "",
        "No alias and no clear history: pick a Category, or add an alias and run again.",
        "",
        "| Tab | Row | Date | Vendor | Amount | Bank counterparty | Direction |",
        "| --- | --- | --- | --- | --- | --- | --- |",
        "| (6) June 2026 | 8 | 11.06.2026 | Mystery Ltd | €11.40 | MYSTERY LTD | debit |",
        "",
        "## Filled",
        "",
        "| Tab | Row | Date | Vendor | Amount | Category | From | Rule | Bank date |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        "| (6) June 2026 | 2 | 08.06.2026 | Pizza Muster | €13.80 | Shared meals | bank | alias | 08.06.2026 |",
        "| (6) June 2026 | 3 | 09.06.2026 | Paper Palace | €34.00 | Office Supplies | vendor name | alias |  |",
        "| (6) June 2026 | 4 | 10.06.2026 | Corner Shop | €7.00 | Groceries | sheet history | 3 of 3 rows |  |",
        "",
        "## Tags filled",
        "",
        "| Tab | Row | Date | Vendor | Amount | Tag | From |",
        "| --- | --- | --- | --- | --- | --- | --- |",
        "| (6) June 2026 | 9 | 12.06.2026 | Bus Co | €22.00 | Field trips | vendor name |",
        "",
      ].join("\n"),
    );
  });

  it("in a dry run writes nothing and reports what it would fill", async () => {
    const s = setup(true);

    const result = await runFillCategories(s.ports, s.options);
    const text = result.report().toString();

    expect(s.sheets.writes).toEqual([]);
    expect(s.sheets.batches).toEqual([]);
    expect(s.sheets.cellAt(JUNE, 1, 3).text).toBe("");
    expect(text).toContain("# ACU Int'l Books: Category fill — DRY RUN\n");
    expect(text).toContain("Bank bookings paired at most 5 days apart. Dry run: nothing written.\n");
    expect(text).toContain("| Would fill from the bank booking | 1 |");
    expect(text).toContain("| Would fill Tag | 1 |");
    expect(text).toContain("## Would fill\n");
    expect(text).toContain("## Would fill Tag\n");
  });

  it("skips and lists a month tab with no header, and beside the months reads only the import record", async () => {
    const sheets = sheet();
    void sheets.addTab("(7) July 2026", [[cell("no header here")]]);
    const s = setup(false, sheets);

    const result = await runFillCategories(s.ports, s.options);

    expect(result.skippedTabs).toHaveLength(1);
    expect(result.skippedTabs[0]).toMatch(/^\(7\) July 2026: /);
    expect(result.report().toString()).toContain(`## Tabs skipped\n\n- ${result.skippedTabs[0]}\n`);
    expect([...sheets.reads.keys()].sort()).toEqual([JUNE, "(7) July 2026", LEDGER_TAB]);
  });

  it("pairs a booking only within the given number of days", async () => {
    const s = setup(false);

    const result = await runFillCategories(s.ports, {
      ...s.options,
      text: CSV.replace("08.06.2026;08.06.2026", "15.06.2026;15.06.2026"),
    });

    expect(result.decisions[0]).toMatchObject({ status: "fill", source: "vendor name" });
  });

  it("masks the IBAN in the bank file's name, as the import does, in the log and the report", async () => {
    const s = setup(false);

    const result = await runFillCategories(s.ports, {
      ...s.options,
      fileName: `${ACCOUNT}_EUR_02-11-2026_0900.csv`,
    });
    const report = result.report().toString();

    expect(s.lines).toEqual(["File: DE…0000_EUR_02-11-2026_0900.csv (Commerzbank CSV): 2 booked rows"]);
    expect(report).toContain(" File: DE…0000_EUR_02-11-2026_0900.csv. ");
    expect(s.lines.join("\n")).not.toContain(ACCOUNT);
    expect(report).not.toContain(ACCOUNT);
  });

  it("stops before opening the sheet when the file is not a bank statement", async () => {
    const s = setup(false);

    await expect(runFillCategories(s.ports, { ...s.options, text: "not;a;statement\r\n" })).rejects.toThrow(
      /Unknown statement format/,
    );
    expect(s.opened.count).toBe(0);
    expect(s.lines).toEqual([]);
    expect(s.sheets.reads.size).toBe(0);
    expect(s.sheets.writes).toEqual([]);
  });
});

describe("a payment in with no Category", () => {
  /** The line, the vendor's earlier lines and what the import record says of the line, over a bank file. */
  async function filled(
    line: CellInfo[],
    opts: { signs?: (1 | -1)[]; earlier?: CellInfo[][]; bookings?: string[] } = {},
  ) {
    const { signs = [1], earlier = [], bookings = [] } = opts;
    const sheets = new FakeSheets({ Template: [] });
    await sheets.addTab(JUNE, [headerRow(HEADERS), line, ...earlier]);
    await record(
      sheets,
      signs.map((sign): Recorded => [line, sign]),
    );
    const s = setup(false, sheets);
    const text = ["\uFEFF" + COMMERZBANK_HEADER, ...bookings, ""].join("\r\n");
    const result = await runFillCategories(s.ports, { ...s.options, text });
    return { category: sheets.cellAt(JUNE, 1, 3).text, report: result.report().toString() };
  }

  it("isn't given the vendor rule's Category when the file has no booking for it", async () => {
    const { category, report } = await filled(row("08.06.2026", "Pizza Muster", "€13.80"));
    expect(category).toBe("");
    expect(report).toContain("| (6) June 2026 | 2 | 08.06.2026 | Pizza Muster | €13.80 |  | credit |");
  });

  it("isn't given the Category the vendor's payments out usually have", async () => {
    const earlier = [1, 2, 3].map((d) => row(`0${d}.06.2026`, "Corner Shop", "€4.00", "Groceries"));
    expect((await filled(row("08.06.2026", "Corner Shop", "€4.00"), { earlier })).category).toBe("");
  });

  it("isn't paired with a payment out of the same vendor and amount", async () => {
    const bookings = [booking("06.06.2026", "-13,80", "FICTIONAL PIZZA BRANCH")];
    const { category, report } = await filled(row("08.06.2026", "Pizza Muster", "€13.80"), { bookings });
    expect(category).toBe("");
    expect(report).toContain("| €13.80 |  | credit |");
  });

  it("still gets the Category its own booking gives it, beside a closer payment out that is alike", async () => {
    const bookings = [
      booking("08.06.2026", "-13,80", "FICTIONAL PIZZA BRANCH"),
      booking("09.06.2026", "13,80", "").replace(";;;;", ";;FICTIONAL PIZZA BRANCH;;"),
    ];
    expect((await filled(row("08.06.2026", "Pizza Muster", "€13.80"), { bookings })).category).toBe("PAYMENT");
  });

  it.each<[string, (1 | -1)[]]>([
    ["the import record doesn't have the line", []],
    ["the record has a payment in and one out that are alike", [1, -1]],
  ])("isn't guessed when %s: the line is named and stays empty", async (_what, signs) => {
    const bookings = [booking("08.06.2026", "-13,80", "FICTIONAL PIZZA BRANCH")];
    const { category, report } = await filled(row("08.06.2026", "Pizza Muster", "€13.80"), { signs, bookings });
    expect(category).toBe("");
    expect(report).toContain("| €13.80 | FICTIONAL PIZZA BRANCH | not known |");
    expect(report).toContain("Direction not known: the import record doesn't have the line, or");
  });

  it("goes by the tool spreadsheet's import record once it is there, and by the sheet's until then", async () => {
    const categoryWith = async (inTool: 1 | null) => {
      // Its own row each time: the fake sheet keeps the one it's given.
      const line = row("08.06.2026", "Pizza Muster", "€13.80");
      const sheets = new FakeSheets({ Template: [] });
      await sheets.addTab(JUNE, [headerRow(HEADERS), line]);
      // An old record that support hasn't taken out yet: it says the money went out.
      await record(sheets, [paidOut(line)]);
      const tool = new FakeSheets({});
      if (inTool !== null) await record(tool, [[line, inTool]]);
      const s = setup(false, sheets);
      await runFillCategories({ ...s.ports, openTool: async () => tool }, s.options);
      expect([tool.writes, tool.batches]).toEqual([[], []]);
      return sheets.cellAt(JUNE, 1, 3).text;
    };
    expect(await categoryWith(null)).toBe("Shared meals");
    expect(await categoryWith(1)).toBe("");
  });

  it("fills no Category in a sheet with no import record, says why, and still fills the tags", async () => {
    const sheets = sheet();
    sheets.tabs = sheets.tabs.filter((t) => t.title !== LEDGER_TAB);
    const s = setup(false, sheets);
    const result = await runFillCategories(s.ports, s.options);
    expect(fillCategoriesSummaryLine(result, false)).toBe("Filled 0 Categories and 1 Tag; 4 need you");
    expect(result.report().toString()).toContain("Direction not known: there is no import record");
  });

  it("fills no Category when the import record's columns aren't all there, and says it can't be read", async () => {
    const sheets = sheet();
    sheets.tabs = sheets.tabs.filter((t) => t.title !== LEDGER_TAB);
    await sheets.addTab(LEDGER_TAB, [[cell("Fingerprint"), cell("Amount")]], { hidden: true });
    const s = setup(false, sheets);
    const result = await runFillCategories(s.ports, s.options);
    expect(fillCategoriesSummaryLine(result, false)).toBe("Filled 0 Categories and 1 Tag; 4 need you");
    expect(result.report().toString()).toContain("Direction not known: the import record can't be read");
  });
});

describe("runFillCategories on the write path (#52c)", () => {
  // A function, not one array: the fake sheet keeps the rows it's given, so each test needs its own.
  const rows = () => [
    row("08.06.2026", "Pizza Muster", "€13.80"),
    row("10.06.2026", "Corner Shop", "€7.00"),
    row("01.06.2026", "Corner Shop", "€9.00", "Groceries"),
    row("02.06.2026", "Corner Shop", "€8.00", "Groceries"),
    row("03.06.2026", "Corner Shop", "€6.00", "Groceries"),
    row("12.06.2026", "Bus Co", "€22.00"),
    row("13.06.2026", "Bus Co", "€16.00", "Trips"),
  ];

  async function fakesWith(tabRows: CellInfo[][]) {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    await fakes.sheet(TEST_COPY.id).addTab(JUNE, [headerRow(HEADERS), ...tabRows]);
    await record(fakes.sheet(TEST_COPY.id), tabRows.map(paidOut));
    return { fakes, toolFolder, tool };
  }

  async function onThePath(tabRows = rows()) {
    const { fakes, toolFolder, tool } = await fakesWith(tabRows);
    const logged = withLog(fakes, demoContext(tool, { via: "CLI fill-categories", why: "Fill categories" }));
    const ports = { openSheets: () => logged.openSheets(TEST_COPY), log: () => {}, keys: logged };
    return { fakes, toolFolder, logged, ports };
  }

  it("in a dry run logs nothing, and its report says so", async () => {
    const { fakes, toolFolder, tool } = await fakesWith(rows());
    const dryRun: CliRun = {
      lockLine: "not taken (dry run or read-only)",
      shouldStop: () => false,
      runId: null,
      person: null,
    };
    // As the entry point runs it: logRun decides, runLogged runs the body, the report gets the log's section.
    const logging = logRun(fakes, dryRun, {
      via: "CLI fill-categories",
      why: "Fill categories",
      dryRun: true,
      toolSpreadsheet: tool,
      version: "0.1.0",
    });
    const { result, log } = await runLogged(
      logging,
      (ports, keys) =>
        runFillCategories({ openSheets: () => ports.openSheets(TEST_COPY), log: () => {}, keys }, setup(true).options),
      (r) => fillCategoriesSummaryLine(r, true),
    );
    const report = addLogSection(result.report(log.summaryRows), log).toString();

    expect(await logRows(fakes, toolFolder)).toEqual([]);
    expect(fakes.sheet(TEST_COPY.id).cellAt(JUNE, 1, 3).text).toBe("");
    expect(report).toContain("## Log\n");
    expect(report).toContain("Dry run: nothing logged");
    expect(report).not.toContain("| Log rows |");
    expect(report).toContain("| Would fill from the bank booking | 1 |");
  });

  it("masks an IBAN in the row it logs, and says so (invariant 7)", async () => {
    const transfer = `Transfer ${ACCOUNT}`;
    const { fakes, toolFolder, ports } = await onThePath([
      row("04.06.2026", transfer, "€80.00"),
      row("01.05.2026", transfer, "€80.00", "Rent"),
      row("01.04.2026", transfer, "€80.00", "Rent"),
      row("01.03.2026", transfer, "€80.00", "Rent"),
    ]);

    await runFillCategories(ports, setup(false).options);

    const logged = await logRows(fakes, toolFolder);
    const cells = logged.filter((r) => r.Kind === "cell");
    expect(cells.map((r) => [r.Row, r.Column, r["New value"], r.Masked])).toEqual([["2", "Category", "Rent", "yes"]]);
    expect(cells[0]!["Row is"]).toContain("Transfer");
    for (const r of logged) expect(Object.values(r).join(" ")).not.toMatch(/DE00|12345678/);
  });

  it("logs each row it fills as one Change, its Category and Tag together, with where the value came from", async () => {
    const { fakes, toolFolder, ports } = await onThePath();

    await runFillCategories(ports, setup(false).options);

    const cells = (await logRows(fakes, toolFolder)).filter((r) => r.Kind === "cell");
    expect(cells.map((r) => [r.Row, r.Column, r["New value"], r.Change, r.Why])).toEqual([
      ["2", "Category", "Shared meals", `${DEMO_RUN}-1`, "Category from the bank booking's alias"],
      ["3", "Category", "Groceries", `${DEMO_RUN}-2`, "Category the sheet usually gives this vendor"],
      ["7", "Category", "Trips", `${DEMO_RUN}-3`, "Category from the vendor's alias"],
      ["7", "Tag", "Field trips", `${DEMO_RUN}-3`, "Category from the vendor's alias"],
      ["8", "Tag", "Field trips", `${DEMO_RUN}-4`, "Tag from the vendor's alias"],
    ]);
  });

  it("counts a cell filled by hand during the run as refused, and writes the rest", async () => {
    const { fakes, logged, ports } = await onThePath();
    fakes.sheet(TEST_COPY.id).onRead = (title, count, grid) => {
      // The path's read before the write: someone typed a Category into row 2 meanwhile.
      if (title === JUNE && count === 2) grid[1]![3] = cell("Snacks");
    };

    await runFillCategories(ports, setup(false).options);

    expect(logged.refused().map((r) => [r.row, r.column, r.reason])).toEqual([[2, "Category", "filled"]]);
    expect(fakes.sheet(TEST_COPY.id).cellAt(JUNE, 1, 3).text).toBe("Snacks");
    expect(fakes.sheet(TEST_COPY.id).cellAt(JUNE, 2, 3).text).toBe("Groceries");
  });

  it("ends the report's Summary with the log's rows, keeping every row before them", async () => {
    const s = setup(false);
    const result = await runFillCategories(s.ports, s.options);

    const text = result
      .report([
        ["Log rows", 7],
        ["Refused (filled cell)", 0],
      ])
      .toString();

    expect(text).toContain("| Filled Tag | 1 |\n| Log rows | 7 |\n| Refused (filled cell) | 0 |\n");
    expect(result.report().toString()).not.toContain("Log rows");
  });

  it("says the run's counts in one line, for the console and the log's run finished row", async () => {
    const s = setup(false);
    const result = await runFillCategories(s.ports, s.options);

    expect(fillCategoriesSummaryLine(result, false)).toBe("Filled 3 Categories and 1 Tag; 1 need you");
    expect(fillCategoriesSummaryLine(result, true)).toBe("Would fill 3 Categories and 1 Tag; 1 need you");
  });
});

describe("fillCategoriesReportName", () => {
  it("names the report by date, marks a dry run and the test copy, and numbers a name already taken", () => {
    expect(fillCategoriesReportName("2026-11-12", { dryRun: true, testCopy: true }, () => false)).toBe(
      "fill-categories-2026-11-12-dry-run-test-copy.md",
    );
    expect(fillCategoriesReportName("2026-11-12", { dryRun: false, testCopy: false }, () => false)).toBe(
      "fill-categories-2026-11-12.md",
    );
    expect(
      fillCategoriesReportName(
        "2026-11-12",
        { dryRun: false, testCopy: true },
        (n) => n === "fill-categories-2026-11-12-test-copy.md",
      ),
    ).toBe("fill-categories-2026-11-12-test-copy-2.md");
  });
});
