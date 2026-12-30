import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AliasTable } from "../src/tools/import-bank-statement/aliases";
import { buildImportReport, reportFileName } from "../src/tools/import-bank-statement/import-report";
import { runImport, type ImportOptions, type ImportResult } from "../src/tools/import-bank-statement/run";
import { FakeSheets, headerRow, sheetRow } from "./helpers/fake-import-sheets";
import { TEST_PROGRAM } from "./helpers/program";

// Synthetic data only.
const FIXTURE = readFileSync(new URL("./fixtures/commerzbank-synthetic.csv", import.meta.url), "utf8");
/** The Template's headers: a month tab's seven, with Tag after Category. */
const TEMPLATE_HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];
const ALIASES: AliasTable = {
  vendors: [
    { match: "Kaufhalle Muster", vendor: "Kaufmuster", category: "Groceries" },
    { match: "AMAZON", vendor: "Amazon" },
    { match: "Stadtwerke Beispiel", vendor: "Stadtwerke", category: "Utilities", creditCategory: "Utilities" },
  ],
  credits: [],
  creditDefault: "PAYMENT",
};

async function result(over: Partial<ImportOptions> = {}, sheets = new FakeSheets()): Promise<ImportResult> {
  if (sheets.tabs.length === 0) {
    sheets.addMonth("(9) September 2026", [sheetRow("02.09.2026", "Typed", 14.7)]);
    sheets.addTab("Template", [headerRow(TEMPLATE_HEADERS)], { hidden: true });
  }
  return runImport(
    { sheets, log: () => {} },
    {
      fileName: "DE00123456780000000000_EUR.csv",
      text: FIXTURE,
      aliases: ALIASES,
      program: TEST_PROGRAM,
      start: { year: 2026, month: 9, day: 1 },
      dryRun: false,
      target: { id: "copy", isProduction: false, label: "test copy copy" },
      now: new Date("2026-10-25T16:00:00.000Z"),
      ...over,
    },
  );
}

const context = { date: "2026-10-25", sheetLabel: "test copy copy" };
const report = async (over: Partial<ImportOptions> = {}) => buildImportReport(await result(over), context).toString();
const headings = (md: string) => md.split("\n").filter((l) => l.startsWith("## ")).map((l) => l.slice(3));

describe("buildImportReport", () => {
  it("has the sections in order, with the title and the opening paragraph", async () => {
    const md = await report();
    expect(md.startsWith("# ACU Int'l Books: bank statement import\n")).toBe(true);
    expect(headings(md)).toEqual(["Summary", "Imported", "New vendors", "Credits", "Currency exchange", "Needs a look", "Skipped", "Problems"]);
    expect(md).toContain("2026-10-25. Sheet: test copy copy. Format: Commerzbank CSV, account …0000, file DE…0000_EUR.csv");
    expect(md).toContain("01.09.2026–22.10.2026");
    expect(md).toContain("Every row below was written with its ledger entry in one batch and re-checked");
  });

  it("says DRY RUN and Would import in a dry run", async () => {
    const md = await report({ dryRun: true });
    expect(md.startsWith("# ACU Int'l Books: bank statement import — DRY RUN\n")).toBe(true);
    expect(headings(md)).toContain("Would import");
    expect(md).toContain("Dry run: nothing written");
    expect(md).not.toContain("re-checked");
  });

  it("shows one table per tab, with the new tab marked and the row numbers", async () => {
    const md = await report();
    expect(md).toContain("### (10) October 2026 (new tab)");
    expect(md).toContain("### (9) September 2026");
    expect(md).toContain("| Row | Date | Vendor | Amount | Category | Details | Reference | Rule |");
    expect(md).toMatch(/\| 2 \| 01\.10\.2026 \| Max Muster Verein e\.V\. \| €95\.00 credit \| PAYMENT \|/);
    expect(md).toContain("€66.66 debit");
  });

  it("adds a Tag column to the imported tables when a tag was written, and lists a tab without the column", async () => {
    const sheets = new FakeSheets();
    sheets.addMonth("(9) September 2026", [sheetRow("02.09.2026", "Typed", 14.7)]);
    sheets.addTab("Template", [headerRow(TEMPLATE_HEADERS)], { hidden: true });
    const tagged: AliasTable = {
      ...ALIASES,
      tags: ["Book club"],
      vendors: ALIASES.vendors.map((v) => (v.vendor === "Stadtwerke" ? { ...v, tags: [{ tag: "Book club" }] } : v)),
    };
    const md = buildImportReport(await result({ aliases: tagged }, sheets), context).toString();
    expect(md).toContain("| Row | Date | Vendor | Amount | Category | Tag | Details | Reference | Rule |");
    expect(md).toMatch(/\| Stadtwerke \| €2,222\.20 credit \| Utilities \| Book club \|/);
  });

  it("lists the tabs that have no Tag column but got tagged rows", async () => {
    // Both months are old tabs without Tag, so no new tab is made and the Template's headers are not checked.
    const sheets = new FakeSheets();
    sheets.addMonth("(9) September 2026", [sheetRow("02.09.2026", "Typed", 14.7)]);
    sheets.addMonth("(10) October 2026");
    sheets.addTab("Template", [headerRow()], { hidden: true });
    const tagged: AliasTable = {
      ...ALIASES,
      tags: ["Book club"],
      vendors: ALIASES.vendors.map((v) => (v.vendor === "Stadtwerke" ? { ...v, tags: [{ tag: "Book club" }] } : v)),
    };
    const md = buildImportReport(await result({ aliases: tagged }, sheets), context).toString();
    expect(md).toContain("### Tabs with no Tag column, so no tag was written");
    expect(md).not.toContain("| Category | Tag |");
  });

  it("says None. for empty sections", async () => {
    const sheets = new FakeSheets();
    sheets.addMonth("(9) September 2026");
    sheets.addTab("Template", [headerRow(TEMPLATE_HEADERS)], { hidden: true });
    await result({}, sheets);
    const again = buildImportReport(await result({ start: null }, sheets), context).toString();
    for (const title of ["Imported", "New vendors", "Credits", "Currency exchange", "Needs a look", "Problems"]) {
      expect(again).toMatch(new RegExp(`## ${title}\\n\\nNone\\.`));
    }
  });

  it("groups new vendors by counterparty with count, total and the bank category hint", async () => {
    const md = await report();
    const section = md.split("## New vendors")[1]!.split("## Credits")[0]!;
    expect(section).toContain("| Counterparty | Rows | Total | Bank category | First date |");
    expect(section).toMatch(/\| Account management \| 4 \| -€22\.80 \|/);
    expect(section).toMatch(/\| FRISCHEMARKT BEISPIEL, MUSTERSTADT DE \| 1 \| -€66\.66 \| Groceries \| 22\.10\.2026 \|/);
  });

  it("lists every credit with the rule that decided its Category", async () => {
    const md = await report();
    const section = md.split("## Credits")[1]!.split("## Currency exchange")[0]!;
    expect(section).toContain("alias credit category");
    expect(section).toContain("default PAYMENT");
    expect(section.split("\n").filter((l) => /^\| \d\d\.\d\d\.2026 /.test(l))).toHaveLength(5);
  });

  it("lists the exchange row, the pending rows and the skipped counts", async () => {
    const md = await report();
    expect(md.split("## Currency exchange")[1]).toContain("Currency exchange: 200.00 USD");
    const skipped = md.split("## Skipped")[1]!;
    expect(skipped).toContain("KAUFHALLE MUSTER EG MUSTERSTADT");
    expect(skipped).toContain("23.10.2026");
  });

  it("puts a fatal message and parse errors under Problems, without the booking text", async () => {
    const md = await report({ text: FIXTURE.replace(";-66,66;", ";-eighty;") });
    expect(md).toContain("Stopped:");
    const problems = md.split("## Problems")[1]!;
    expect(problems).toContain("Line 4: amount is not a valid number");
    expect(problems).not.toContain("FRISCHEMARKT");
  });

  it("never contains the IBAN, the card number or the booking text", async () => {
    for (const md of [await report(), await report({ dryRun: true }), await report({ text: FIXTURE.replace(";-66,66;", ";-eighty;") })]) {
      expect(md).not.toContain("DE00123456780000000000");
      expect(md).not.toContain("1234 56XX");
      expect(md).not.toContain("Muster Card");
      expect(md).not.toContain("Kartenzahlung");
      expect(md).not.toContain("Mandate Reference");
    }
  });
});

describe("reportFileName", () => {
  const free = () => false;

  it("adds -dry-run and -test-copy", () => {
    expect(reportFileName("2026-10-25", { dryRun: false, testCopy: false }, free)).toBe("import-bank-statement-2026-10-25.md");
    expect(reportFileName("2026-10-25", { dryRun: true, testCopy: true }, free)).toBe("import-bank-statement-2026-10-25-dry-run-test-copy.md");
  });

  it("adds -2, -3 until the name is free", () => {
    const taken = new Set(["import-bank-statement-2026-10-25.md", "import-bank-statement-2026-10-25-2.md"]);
    expect(reportFileName("2026-10-25", { dryRun: false, testCopy: false }, (n) => taken.has(n))).toBe("import-bank-statement-2026-10-25-3.md");
  });
});
