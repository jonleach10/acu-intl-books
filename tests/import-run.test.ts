import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { SpreadsheetTarget } from "../src/shared/config";
import type { AliasTable } from "../src/tools/import-bank-statement/aliases";
import type { Ports } from "../src/shared/ports";
import type { CliRun } from "../src/shared/run-lock/cli";
import { logRun, runLogged } from "../src/shared/write-path/cli";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { importRunFinished, importSummaryLine } from "../src/tools/import-bank-statement/import-report";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { runImport, type ImportOptions, type ImportResult } from "../src/tools/import-bank-statement/run";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, logRows, toolSpreadsheetIn } from "./helpers/log-rows";
import { cell, FakeSheets, headerRow, sheetRow } from "./helpers/fake-import-sheets";
import { TEST_PROGRAM } from "./helpers/program";

// Synthetic data only: the export fixture (tests/fixtures/README.md), 23 booked rows between 01.09 and 22.10.2026.
const FIXTURE = readFileSync(new URL("./fixtures/commerzbank-synthetic.csv", import.meta.url), "utf8");
const SEP = "(9) September 2026";
const OCT = "(10) October 2026";
const START = { year: 2026, month: 9, day: 1 };
const COPY: SpreadsheetTarget = { id: "copy", isProduction: false, label: "test copy copy" };
const PRODUCTION: SpreadsheetTarget = { id: "prod", isProduction: true, label: "PRODUCTION" };
/** The Template's headers: a month tab's seven, with Tag after Category. */
const TEMPLATE_HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];

const ALIASES: AliasTable = {
  vendors: [
    { match: "FRISCHEMARKT BEISPIEL", vendor: "Frischmuster", category: "Groceries" },
    { match: "Kaufhalle Muster", vendor: "Kaufmuster", category: "Groceries" },
    { match: "AMAZON", vendor: "Amazon" },
    { match: "Account management", vendor: "Account Management", category: "Bank Fees" },
    { match: "Stadtwerke Beispiel", vendor: "Stadtwerke", category: "Utilities", creditCategory: "Utilities" },
    { match: "BEISPIELFLUG", vendor: "Beispiel Air", creditCategory: "refund" },
  ],
  credits: [{ counterparty: "AMAZON", category: "refund" }],
  creditDefault: "PAYMENT",
};

/** September holds one hand-entered row; Template is hidden; there is no ledger yet. */
function world(): FakeSheets {
  const sheets = new FakeSheets();
  sheets.addMonth(SEP, [sheetRow("02.09.2026", "Typed", 14.7)]);
  sheets.addTab("Template", [headerRow(TEMPLATE_HEADERS)], { hidden: true });
  return sheets;
}

function runner(sheets: FakeSheets) {
  const logs: string[] = [];
  const run = (over: Partial<ImportOptions> = {}): Promise<ImportResult> =>
    runImport(
      { sheets, log: (line) => logs.push(line) },
      {
        fileName: "DE00123456780000000000_EUR_31-10-2026_0930.csv",
        text: FIXTURE,
        aliases: ALIASES,
        program: TEST_PROGRAM,
        start: null,
        dryRun: false,
        target: COPY,
        now: new Date("2026-10-25T16:00:00.000Z"),
        ...over,
      },
    );
  return { run, logs };
}

/** The fixture without the booked rows at these 0-based positions. */
function without(...bookedIndexes: number[]): string {
  const lines = FIXTURE.split("\r\n");
  const bookedLines = lines.map((l, i) => (i >= 3 ? i : -1)).filter((i) => i >= 0); // line 4 onwards are booked
  const drop = new Set(bookedIndexes.map((i) => bookedLines[i]));
  return lines.filter((_, i) => !drop.has(i)).join("\r\n");
}

const rowsOf = (sheets: FakeSheets, title: string) => sheets.tab(title).grid.slice(1).map((r) => r.map((c) => c.text));
const ledgerRows = (sheets: FakeSheets) => sheets.tab("Import ledger").grid.slice(4);

describe("runImport: a parse error", () => {
  it("is fatal, lists the lines, and makes no sheet call", async () => {
    const sheets = world();
    const bad = FIXTURE.replace(";-66,66;", ";-eighty;");
    const result = await runner(sheets).run({ text: bad, start: START });
    expect(result.fatal).toMatch(/could not be read/);
    expect(result.problems).toEqual(["Line 4: amount is not a valid number"]);
    expect(sheets.batches).toEqual([]);
  });

  it("is fatal on an unknown format", async () => {
    const result = await runner(world()).run({ text: "a;b\r\n1;2" });
    expect(result.fatal).toMatch(/Unknown statement format/);
  });
});

describe("runImport: the first run", () => {
  it("creates the hidden ledger and the October tab, and writes rows and ledger in one batch", async () => {
    const sheets = world();
    const { run, logs } = runner(sheets);
    const result = await run({ start: START });

    expect(result.fatal).toBeNull();
    expect(result.problems).toEqual([]);
    expect(sheets.batches).toHaveLength(1);
    expect(result.imported).toHaveLength(23);
    expect(result.written).toBe(true);

    expect(sheets.titles()).toEqual([SEP, OCT, "Template", "Import ledger"]);
    expect(sheets.tab(OCT).hidden).toBe(false);
    expect(sheets.tab("Import ledger").hidden).toBe(true);
    expect(sheets.tab("Import ledger").grid[0]!.map((c) => c.text)).toEqual(["Imports start", "01.09.2026"]);
    expect(sheets.tab("Import ledger").grid[1]!.map((c) => c.text)).toEqual(["Account", "…0000"]);
    expect(ledgerRows(sheets)).toHaveLength(23);

    expect(logs[0]).toBe("File: DE…0000_EUR_31-10-2026_0930.csv (Commerzbank CSV, account …0000, 01.09.2026–22.10.2026 booking dates)");
  });

  it("puts each row where the rules say", async () => {
    const sheets = world();
    await runner(sheets).run({ start: START });

    const oct = rowsOf(sheets, OCT);
    expect(oct.map((r) => r[0]!).slice(0, 3)).toEqual(["01.10.2026", "02.10.2026", "05.10.2026"]);
    // October comes from the Template, so it has Tag after Category: Details is column 5, Reference 7.
    const byReference = (ref: string) => oct.filter((r) => r[7] === ref);
    expect(byReference("302-0000001-0000001")).toEqual([["06.10.2026", "Amazon", "€23.45", "", "", "", "", "302-0000001-0000001"]]);
    expect(byReference("302-0000003-0000003")).toHaveLength(2);
    expect(byReference("D01-0000002-0000002")[0]![1]).toBe("Amazon");

    const row = (vendor: string) => oct.find((r) => r[1] === vendor)!;
    expect(row("Frischmuster")).toEqual(["22.10.2026", "Frischmuster", "€66.66", "Groceries", "", "", "", ""]);
    expect(row("BEISPIEL CLOUD INC, SAMPLETOWN US")[5]).toBe("80.00 USD @ 1.1234, incl. €1.12 fee");
    expect(row("BEISPIELBANK ATM, MUSTERSTADT DE")[5]).toBe("incl. €3.33 card fee");
    expect(oct.find((r) => r[2] === "€2,222.20")!.slice(1, 4)).toEqual(["Stadtwerke", "€2,222.20", "Utilities"]);
    expect(row("Max Muster Verein e.V.").slice(3, 6)).toEqual(["PAYMENT", "", "Jahresbeitrag Demo 2026"]);

    const sep = rowsOf(sheets, SEP);
    expect(sep[0]![1]).toBe("Typed"); // the hand-entered row stays on top
    expect(sep.find((r) => r[1] === "Beispiel Air")!.slice(3, 4)).toEqual(["refund"]);
    expect(sep.filter((r) => r[1] === "Account Management" && r[2] === "€3.30")).toHaveLength(3);
    expect(sep.find((r) => r[1]!.startsWith("Commerzbank"))![4]).toBe("Currency exchange: 200.00 USD");
  });

  it("lists new vendors, credits, exchanges and the Amazon counts", async () => {
    const result = await runner(world()).run({ start: START });
    expect(result.credits.map((c) => c.vendor).sort()).toEqual(
      ["Beispiel Air", "Beispiel Air", "Max Muster Verein e.V.", "EXAMPLE TRADING, SPRINGFIELD US", "Stadtwerke"].sort(),
    );
    expect(result.exchanges).toHaveLength(1);
    expect(result.amazon).toEqual({ withOrderId: 4, withoutOrderId: 0 });
    expect(result.newVendors.map((v) => v.counterparty)).toContain("Erika Mustermann");
    expect(result.newVendors.every((v) => v.count > 0)).toBe(true);
    expect(result.skipped.pending).toHaveLength(2);
  });

  it("is fatal without a start date, and with one but a ledger", async () => {
    const sheets = world();
    const { run } = runner(sheets);
    expect((await run()).fatal).toBe("First import into this sheet: it needs a start date, the day after the last hand-entered booking.");
    await run({ start: START });
    expect((await run({ start: START })).fatal).toContain("A start date is only for the first import; the ledger already starts on ");
  });

  it("drops rows before the start date for good", async () => {
    const sheets = world();
    const result = await runner(sheets).run({ start: { year: 2026, month: 9, day: 30 } });
    expect(result.skipped.beforeStart).toBeGreaterThan(0);
    expect(result.imported.every((r) => r.date.month >= 9)).toBe(true);
    expect(result.imported.some((r) => r.date.month === 9 && r.date.day < 30)).toBe(false);
  });
});

describe("runImport: running again", () => {
  it("makes no batchUpdate call for the same file and counts every row as already imported", async () => {
    const sheets = world();
    const { run } = runner(sheets);
    await run({ start: START });
    const second = await run();
    expect(second.fatal).toBeNull();
    expect(sheets.batches).toHaveLength(1);
    expect(second.imported).toEqual([]);
    expect(second.skipped.alreadyImported).toBe(23);
    expect(ledgerRows(sheets)).toHaveLength(23);
  });

  it("appends only the new rows of an overlapping export, and the ledger grows by the same number", async () => {
    const sheets = world();
    const { run } = runner(sheets);
    const first = await run({ text: without(0, 1, 2), start: START });
    expect(first.imported).toHaveLength(20);
    const before = rowsOf(sheets, OCT).length;

    const second = await run();
    expect(second.fatal).toBeNull();
    expect(second.problems).toEqual([]);
    expect(second.imported).toHaveLength(3);
    expect(second.imported.every((r) => r.tab === OCT && !r.newTab)).toBe(true);
    expect(rowsOf(sheets, OCT).length).toBe(before + 3);
    expect(ledgerRows(sheets)).toHaveLength(23);
    expect(second.skipped.alreadyImported).toBe(20);
  });

  it("imports a later fourth copy of identical rows once", async () => {
    const sheets = world();
    const { run } = runner(sheets);
    await run({ start: START });
    const fee = FIXTURE.split("\r\n").find((l) => l.includes("Card fee"))!;
    const four = FIXTURE.replace(fee, `${fee}\r\n${fee}`);
    const second = await run({ text: four });
    expect(second.imported).toHaveLength(1);
    expect(second.skipped.alreadyImported).toBe(23);
  });
});

describe("runImport: stops before writing", () => {
  it("is fatal on an account that is not the sheet's", async () => {
    const sheets = world();
    const { run } = runner(sheets);
    await run({ start: START });
    const other = await run({ text: FIXTURE.replaceAll("DE00123456780000000000", "DE00123456780000009999") });
    expect(other.fatal).toMatch(/…9999.*…0000/);
    expect(sheets.batches).toHaveLength(1);
  });

  it("is fatal when an alias Category is not in the Template dropdown", async () => {
    const sheets = world();
    const aliases = { ...ALIASES, vendors: [...ALIASES.vendors, { match: "X", vendor: "X", category: "Not In List" }] };
    const result = await runner(sheets).run({ start: START, aliases });
    expect(result.fatal).toMatch(/"Not In List"/);
    expect(sheets.batches).toEqual([]);
  });

  it("is fatal when Template is missing or has no dropdown", async () => {
    const noTemplate = new FakeSheets();
    noTemplate.addMonth(SEP);
    expect((await runner(noTemplate).run({ start: START })).fatal).toMatch(/Template/);

    const noDropdown = new FakeSheets();
    noDropdown.addMonth(SEP);
    noDropdown.addTab("Template", [headerRow()], { hidden: true, validation: { options: [], ranges: [] } });
    expect((await runner(noDropdown).run({ start: START })).fatal).toMatch(/dropdown/);
    expect(noDropdown.batches).toEqual([]);
  });

  it("is fatal for a booking year the sheet does not hold", async () => {
    const result = await runner(world()).run({ start: START, text: FIXTURE.replace("22.09.2026;22.09.2026;Transfer", "22.09.2027;22.09.2027;Transfer") });
    expect(result.fatal).toMatch(/2027/);
  });

  it("does not need Template when there is nothing to import", async () => {
    const sheets = world();
    const { run } = runner(sheets);
    await run({ start: START });
    sheets.tabs = sheets.tabs.filter((t) => t.title !== "Template");
    expect((await run()).fatal).toBeNull();
  });
});

describe("runImport: failures around the write", () => {
  it("is fatal when the batch throws, and the fake shows no change", async () => {
    const sheets = world();
    sheets.throwOnBatch = new Error("Sheets is down");
    const result = await runner(sheets).run({ start: START });
    expect(result.fatal).toMatch(/nothing was applied.*Sheets is down/);
    expect(result.written).toBe(false);
    expect(sheets.titles()).toEqual([SEP, "Template"]);
  });

  it("puts a changed cell in Problems", async () => {
    const sheets = world();
    sheets.afterWrite = (s) => {
      s.tab(OCT).grid[1]![1] = cell("Corrupted");
    };
    const result = await runner(sheets).run({ start: START });
    expect(result.fatal).toBeNull();
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatch(/October 2026 row 2.*Vendor/);
  });
});

describe("runImport: dry runs", () => {
  it("makes no batchUpdate call and predicts the same rows as a live run", async () => {
    const dryWorld = world();
    const liveWorld = world();
    const dry = await runner(dryWorld).run({ start: START, dryRun: true });
    const live = await runner(liveWorld).run({ start: START });
    expect(dryWorld.batches).toEqual([]);
    expect(dry.written).toBe(false);
    expect(dry.imported).toEqual(live.imported);
    expect(dry.perTab).toEqual(live.perTab);
    expect(dry.newVendors).toEqual(live.newVendors);
  });

  it("is allowed on production and carries a warning", async () => {
    const { run, logs } = runner(world());
    const result = await run({ start: START, dryRun: true, target: PRODUCTION });
    expect(result.fatal).toBeNull();
    expect(result.warnings).toHaveLength(1);
    expect(logs.some((l) => l.includes("PRODUCTION"))).toBe(true);
  });
});

describe("runImport: tags", () => {
  const TAG_HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];
  const TAGGED: AliasTable = {
    ...ALIASES,
    tags: ["Book club", "Field trips"],
    vendors: ALIASES.vendors.map((v) =>
      v.vendor === "Frischmuster"
        ? { ...v, tags: [{ tag: "Field trips", months: [10] }, { tag: "Book club", months: [3] }] }
        : v.vendor === "Account Management"
          ? { ...v, tags: [{ tag: "Book club" }] }
          : v,
    ),
  };

  /** September has no Tag column; Template (so the new October tab) has one. */
  function tagWorld(): FakeSheets {
    const sheets = new FakeSheets();
    sheets.addMonth(SEP, [sheetRow("02.09.2026", "Typed", 14.7)]);
    sheets.addTab("Template", [headerRow(TAG_HEADERS)], { hidden: true });
    return sheets;
  }

  it("writes each row's tags where the tab has a Tag column, and lists the tab that has none", async () => {
    const sheets = tagWorld();
    const result = await runner(sheets).run({ start: START, aliases: TAGGED });
    expect(result.fatal).toBeNull();
    expect(result.problems).toEqual([]);

    const oct = rowsOf(sheets, OCT);
    expect(oct.find((r) => r[1] === "Frischmuster")).toEqual(["22.10.2026", "Frischmuster", "€66.66", "Groceries", "Field trips", "", "", ""]);
    expect(oct.filter((r) => r[1] === "Account Management").every((r) => r[4] === "Book club")).toBe(true);
    expect(oct.find((r) => r[1] === "Amazon")![4]).toBe("");

    // September has no Tag column: no tag is written, and the report lists the tab.
    const sep = rowsOf(sheets, SEP);
    expect(sep.filter((r) => r[1] === "Account Management").every((r) => r.length <= 7 && !r.includes("Book club"))).toBe(true);
    const items = result.review.filter((r) => r.kind === "no-tag-column");
    expect(items).toHaveLength(1);
    const untagged = sep.filter((r) => r[1] === "Account Management").length;
    expect(items[0]!.text).toBe(
      `${SEP}: no Tag column; ${untagged} ${untagged === 1 ? "row has" : "rows have"} a tag to write, so add a Tag column after Category and fill the tags later.`,
    );
    expect(result.imported.find((r) => r.vendor === "Frischmuster")!.tag).toBe("Field trips");
    expect(result.imported.filter((r) => r.tab === SEP).every((r) => r.tag === "")).toBe(true);
  });

  it("imports into month tabs without Tag, skipping it, when no new tab is needed, even from a Template without Tag", async () => {
    const sheets = new FakeSheets();
    sheets.addMonth(SEP, [sheetRow("02.09.2026", "Typed", 14.7)]);
    sheets.addMonth(OCT);
    sheets.addTab("Template", [headerRow()], { hidden: true });
    const result = await runner(sheets).run({ start: START, aliases: TAGGED });
    expect(result.fatal).toBeNull();
    expect(result.problems).toEqual([]);
    expect(result.imported).toHaveLength(23);
    expect(sheets.titles()).toEqual([SEP, OCT, "Template", "Import ledger"]);
    expect(rowsOf(sheets, OCT).find((r) => r[1] === "Frischmuster")).toEqual(["22.10.2026", "Frischmuster", "€66.66", "Groceries", "", "", ""]);
    expect(result.imported.every((r) => r.tag === "")).toBe(true);
    expect(result.review.filter((r) => r.kind === "no-tag-column").map((r) => r.text.split(":")[0])).toEqual([SEP, OCT]);
  });

  it("writes no tag anywhere when the alias file has no tag list", async () => {
    const sheets = tagWorld();
    const result = await runner(sheets).run({ start: START, aliases: { ...TAGGED, tags: undefined } });
    expect(result.fatal).toBeNull();
    expect(result.imported.every((r) => r.tag === "")).toBe(true);
    expect(rowsOf(sheets, OCT).every((r) => r[4] === "")).toBe(true);
    expect(result.review.filter((r) => r.kind === "no-tag-column")).toEqual([]);
  });

  it("a second run of the same file writes nothing, so no tag is ever overwritten", async () => {
    const sheets = tagWorld();
    const { run } = runner(sheets);
    await run({ start: START, aliases: TAGGED });
    const octBefore = rowsOf(sheets, OCT);
    const second = await run({ aliases: TAGGED });
    expect(second.imported).toEqual([]);
    expect(rowsOf(sheets, OCT)).toEqual(octBefore);
  });
});

describe("runImport: review items", () => {
  it("reports a visible Template and an Amazon row without an order ID", async () => {
    const sheets = world();
    sheets.tab("Template").hidden = false;
    const noId = FIXTURE.replace("302-0000001-0000001 Amazon.de DEMOREF A1 End-To-End", "Amazon.de DEMOREF A1 End-To-End").replace(";302-0000001-0000001 Amazon.de DEMOREFA1", ";Amazon.de DEMOREFA1");
    const result = await runner(sheets).run({ start: START, text: noId });
    expect(result.review.map((r) => r.kind)).toEqual(expect.arrayContaining(["not-hidden", "amazon-no-order-id"]));
    expect(result.amazon.withoutOrderId).toBe(1);
  });

  it("never puts the IBAN, the card number or the booking text in the result", async () => {
    const result = await runner(world()).run({ start: START });
    const json = JSON.stringify(result);
    expect(json).not.toContain("DE00123456780000000000");
    expect(json).not.toContain("1234 56XX");
    expect(json).not.toContain("Muster Card");
  });
});

// #52b step 8: the import on the write path. Its whole batch is one Change, logged before it is written, with the
// Import ledger summarised as one row; a run that stops gets no run finished row.
describe("runImport on the write path", () => {
  async function loggedWorld() {
    const sheets = world();
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-10-25T16:00:00.000Z"), person: DEMO_PERSON });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    const ports: Ports = { ...fakes, openSheets: async (t) => (t.id === COPY.id ? sheets : fakes.openSheets(t)) };
    const go = (runId: string, over: Partial<ImportOptions> = {}) => {
      const run: CliRun = { lockLine: `taken (run ${runId})`, shouldStop: () => false, runId, person: DEMO_PERSON };
      const logging = logRun(ports, run, {
        via: "CLI import-bank-statement",
        why: "Import the bank export",
        dryRun: false,
        toolSpreadsheet: tool,
        version: "0.1.0",
        offsetMinutes: () => 60,
        summarise: [LEDGER_TAB],
      });
      return runLogged(
        logging,
        async (p, keys) =>
          runImport(
            { sheets: await p.openSheets(COPY), log: () => {}, keys },
            {
              fileName: "DE00123456780000000000_EUR_31-10-2026_0930.csv",
              text: FIXTURE,
              aliases: ALIASES,
              program: TEST_PROGRAM,
              start: null,
              dryRun: false,
              target: COPY,
              now: new Date("2026-10-25T16:00:00.000Z"),
              ...over,
            },
          ),
        importRunFinished,
      );
    };
    return { sheets, fakes, toolFolder, go };
  }

  it("logs the whole batch as one Change, the ledger as one row, then writes it", async () => {
    const w = await loggedWorld();
    const { result, log } = await w.go(DEMO_RUN, { start: START });
    expect(result.fatal).toBeNull();
    expect(result.written).toBe(true);

    const rows = await logRows(w.fakes, w.toolFolder);
    expect(rows[0]!.Kind).toBe("log made");
    expect(rows[1]).toMatchObject({ Kind: "run started", Why: "Import the bank export" });
    expect(rows.at(-1)).toMatchObject({ Kind: "run finished", Why: importSummaryLine(result) });
    const batch = rows.slice(2, -1);
    expect(new Set(batch.map((r) => r.Change))).toEqual(new Set([`${DEMO_RUN}-1`]));
    expect(new Set(batch.map((r) => r.Why))).toEqual(new Set(["Imported from the bank export DE…0000_EUR_31-10-2026_0930.csv, Imported at 2026-10-25T16:00:00.000Z"]));
    const ledger = batch.filter((r) => r.Tab === LEDGER_TAB);
    expect(ledger.map((r) => r.Kind)).toEqual(["tab added", "row added"]);
    expect(ledger[1]!["New value"]).toMatch(/^\d+ lines$/);
    expect(log.summaryRows).toEqual([
      ["Log rows", rows.length - 1],
      ["Refused (filled cell)", 0],
    ]);
  });

  it("a run with nothing new logs only its run rows", async () => {
    const w = await loggedWorld();
    await w.go(DEMO_RUN, { start: START });
    const before = (await logRows(w.fakes, w.toolFolder)).length;

    const { result } = await w.go("20261025-170000-d4e5f6");

    expect(result.imported).toEqual([]);
    const second = (await logRows(w.fakes, w.toolFolder)).slice(before);
    expect(second.map((r) => r.Kind)).toEqual(["run started", "run finished"]);
  });

  it("stops with nothing applied when the log can't be appended to, and logs no run finished", async () => {
    const w = await loggedWorld();
    await w.go(DEMO_RUN, { start: START, dryRun: true });
    const logId = (await w.fakes.drive.findSpreadsheet(w.toolFolder, "Log 2026"))!;
    let appends = 0;
    const logSheet = w.fakes.sheet(logId);
    const append = logSheet.batchUpdate.bind(logSheet);
    logSheet.batchUpdate = async (requests) => {
      if (++appends > 1) throw new Error("Sheets is down");
      return append(requests);
    };

    const { result, log } = await w.go("20261025-170000-d4e5f6", { start: START });

    expect(result.fatal).toMatch(/nothing was applied.*Sheets is down/);
    expect(w.sheets.titles()).toEqual([SEP, "Template"]);
    expect((await logRows(w.fakes, w.toolFolder)).map((r) => r.Kind).at(-1)).toBe("run started");
    expect(log.notes).toEqual(["The run stopped before it finished, so the log has no run finished row for it"]);
  });
});
