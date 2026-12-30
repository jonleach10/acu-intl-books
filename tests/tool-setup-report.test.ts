// The tool-setup report (#51): every row of its Summary is a count, with no name or file name.
// Synthetic data only.

import { describe, expect, it } from "vitest";
import { countsOnly, parseSummary } from "./helpers/report-summary";
import { buildToolSetupReport, toolSetupSummaryLine } from "../src/tools/tool-setup/report";
import type { ToolSetupResult } from "../src/tools/tool-setup/run";

const FIRST_DRY_RUN: ToolSetupResult = {
  dryRun: true,
  production: false,
  folder: { name: "Finance tool (test copy)", created: true },
  spreadsheet: { name: "Finance tool (test copy) – settings and state", id: null, created: true },
  tabsAdded: ["Settings", "Categories"],
  rowsAdded: ["Program name", "Legal name", "Finance sheet"],
  valuesFilled: ["Finance sheet"],
  financeSheetAdded: 2026,
  categoriesAdded: ["Travel"],
  categoriesLeftOut: [],
  rules: null,
  settings: [
    { level: "error", row: 2, setting: "Program name", message: "Row 2, Program name: Fill in its Value." },
    { level: "error", row: 3, setting: "Legal name", message: "Row 3, Legal name: Fill in its Value." },
    {
      level: "warning",
      row: 9,
      setting: "Old setting",
      message: "Row 9, Old setting: not a setting this version knows; it is ignored.",
    },
  ],
  problems: [],
};

describe("buildToolSetupReport", () => {
  it("gives a Summary of counts, every row of it", () => {
    const text = buildToolSetupReport(FIRST_DRY_RUN, { today: "2026-11-15", label: "test copy" }).toString();
    const counts = countsOnly(parseSummary(text)!);
    expect(counts.leftOut).toBe(0);
    expect(counts.rows.map((r) => [r.label, r.values])).toEqual([
      ["Tool folder made", ["1"]],
      ["Tool spreadsheet made", ["1"]],
      ["Tabs added", ["2"]],
      ["Settings rows added", ["3"]],
      ["Settings values filled from config.json", ["1"]],
      ["Settings left to fill in or fix", ["2"]],
      ["Settings warnings", ["1"]],
      ["Finance sheets rows added", ["1"]],
      ["Categories rows added", ["1"]],
      ["Problems", ["0"]],
    ]);
  });

  it("ends the Summary with the log's rows it is given: Logs made, and on a logged run Log rows (#52b §2.8)", () => {
    const text = buildToolSetupReport(
      { ...FIRST_DRY_RUN, dryRun: false },
      { today: "2026-11-15", label: "test copy" },
      [
        ["Logs made", 1],
        ["Log rows", 2],
        ["Refused (filled cell)", 0],
      ],
    ).toString();
    expect(
      countsOnly(parseSummary(text)!)
        .rows.slice(-3)
        .map((r) => [r.label, r.values]),
    ).toEqual([
      ["Logs made", ["1"]],
      ["Log rows", ["2"]],
      ["Refused (filled cell)", ["0"]],
    ]);
  });

  it("gives its counts in words, for the console and the log's run finished row", () => {
    expect(toolSetupSummaryLine({ ...FIRST_DRY_RUN, dryRun: false })).toBe(
      "Added 2 tab(s), 3 Settings row(s), 1 Finance sheets row(s) and 1 Categories row(s); 1 value(s) filled from config.json; 2 setting(s) left to fill in",
    );
    expect(toolSetupSummaryLine(FIRST_DRY_RUN)).toMatch(/^Would add 2 tab\(s\)/);
  });

  it("says a dry run writes nothing, and lists what is left to fill in by its message", () => {
    const text = buildToolSetupReport(FIRST_DRY_RUN, { today: "2026-11-15", label: "test copy" }).toString();
    expect(text).toContain("DRY RUN");
    expect(text).toContain("Dry run: nothing written.");
    expect(text).toContain("- Row 2, Program name: Fill in its Value.");
    expect(text).toContain("- Row 9, Old setting: not a setting this version knows; it is ignored.");
  });

  it("names the spreadsheet's ID once there is one, for config.json", () => {
    const live = { ...FIRST_DRY_RUN, dryRun: false, spreadsheet: { ...FIRST_DRY_RUN.spreadsheet, id: "demo-tool-id" } };
    const text = buildToolSetupReport(live, { today: "2026-11-15", label: "test copy" }).toString();
    expect(text).not.toContain("DRY RUN");
    expect(text).toContain("demo-tool-id");
    expect(text).toContain("testToolSpreadsheetId");
    const prod = { ...live, production: true };
    expect(buildToolSetupReport(prod, { today: "2026-11-15", label: "PRODUCTION" }).toString()).toContain(
      '"toolSpreadsheetId"',
    );
  });
});
