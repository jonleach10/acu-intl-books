// Part of step 12: go-live's copy of two years' import records into the tool spreadsheet, then the bank's next file in
// the app, which holds lines of both.

import { monthFolderPath, resolveDriveTarget, type SpreadsheetTarget } from "../../shared/config";
import { FINANCE_SHEETS_TAB } from "../../shared/finance-sheets/list";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import { newRunId } from "../../shared/run-lock/record";
import { monthTabTitle, parseMonthTab } from "../../shared/tabs";
import { VERSION } from "../../shared/version";
import { addLogSection, logRun, runLogged } from "../../shared/write-path/cli";
import type { AliasTable } from "../../tools/import-bank-statement/aliases";
import { runImport } from "../../tools/import-bank-statement/run";
import { TEMPLATE_TAB } from "../../tools/import-bank-statement/sheet-plan";
import { buildLedgerCopyReport, ledgerCopyFinished, ledgerCopySummaryLine } from "../../tools/ledger-copy/report";
import { LEDGER_TAB, type LedgerCopyResult, runLedgerCopy } from "../../tools/ledger-copy/run";
import { bankCsv, payment, withOnTop } from "../demo-data/bank-csv";
import { V } from "../demo-data/bookings";
import type { FakePorts } from "../fakes/ports";
import { cell, type FakeSheets } from "../fakes/sheets";
import { copyOf, sandboxApp } from "./app";
import { bankFiles } from "./import";

export interface LedgerCopySeam {
  /** What was done, and what came of it. */
  steps: { did: string; result: string }[];
  /** True when every part came out as it should. */
  ok: boolean;
  report: MarkdownReport;
  /** The live copy's own report. */
  copyReport: MarkdownReport;
}

const NEXT_YEARS_SHEET = "sandbox-sheet-next-year";

/** The lines of a record under its start date, account and header. */
const linesIn = (sheets: FakeSheets): string[] =>
  sheets
    .tab(LEDGER_TAB)
    .grid.slice(4)
    .map((r) => JSON.stringify(r.map((c) => c.numberValue ?? c.text)));

const monthRows = (sheets: FakeSheets): number =>
  sheets.tabs.filter((t) => parseMonthTab(t.title) !== null).reduce((n, t) => n + t.grid.length - 1, 0);

/**
 * On a copy of the demo, so nothing here shows in a later step or a scene. Next year's finance sheet is made with a record
 * of its own, by an import from the command line. The two records are copied, dry first, and again. Then the app imports a
 * file with all of step 3's rows, next year's and a new one of each year: only those two go in, each in its own year's sheet.
 */
export async function driveLedgerCopy(
  withTool: Program & { testToolSpreadsheetId: string },
  from: FakePorts,
  finance: SpreadsheetTarget,
  bank: { account: string; fileName: string; text: string },
  aliases: AliasTable,
  opts: { today: string; log: (line: string) => void },
): Promise<LedgerCopySeam> {
  const ports = copyOf(withTool, from);
  const now = ports.now();
  const person = await ports.whoAmI();
  const tool: SpreadsheetTarget = {
    id: withTool.testToolSpreadsheetId,
    isProduction: false,
    label: "test tool spreadsheet",
  };
  const thisYears = ports.sheet(finance.id);
  const nextYears = ports.sheet(NEXT_YEARS_SHEET);
  const year = now.getFullYear() + 1;

  const steps: LedgerCopySeam["steps"] = [];
  let ok = true;
  const told = (did: string, result: string, good: boolean): void => {
    steps.push({ did, result });
    ok &&= good;
  };

  const template = thisYears.tab(TEMPLATE_TAB);
  const like = { validation: structuredClone(template.validation) };
  await nextYears.addTab(TEMPLATE_TAB, structuredClone(template.grid), { ...like, hidden: true });
  await nextYears.addTab(monthTabTitle(year, 1), structuredClone(template.grid), like);
  const january = [
    payment(V.cafe, { year, month: 1, day: 4 }),
    payment(V.cafe, { year, month: 1, day: 4 }),
    payment(V.fees, { year, month: 1, day: 5 }),
  ];
  const first = await runImport(
    { sheets: nextYears, log: opts.log },
    {
      fileName: bank.fileName,
      text: bankCsv(bank.account, january),
      aliases,
      program: withTool,
      start: { year, month: 1, day: 1 },
      dryRun: false,
      target: { id: NEXT_YEARS_SHEET, isProduction: false, label: "next year's test copy" },
      now,
    },
  );
  told(
    "Import next year's first file from the command line, into next year's finance sheet",
    `${first.imported.length} imported, ${first.problems.length} problems`,
    first.fatal === null && first.imported.length === january.length && first.problems.length === 0,
  );
  const link = `https://docs.google.com/spreadsheets/d/${NEXT_YEARS_SHEET}`;
  ports
    .sheet(tool.id)
    .tab(FINANCE_SHEETS_TAB)
    .grid.push([cell(String(year)), cell(link)]);
  const old = [...linesIn(thisYears), ...linesIn(nextYears)];

  let runs = 0;
  const copy = async (dryRun: boolean): Promise<{ result: LedgerCopyResult; report: MarkdownReport }> => {
    const run = {
      lockLine: "",
      shouldStop: () => false,
      runId: newRunId(now, 0, `00c${String(++runs).padStart(3, "0")}`),
      person,
    };
    const logging = logRun(ports, run, {
      via: "CLI ledger-copy",
      why: "Copy the import records into the tool spreadsheet",
      dryRun,
      toolSpreadsheet: tool,
      version: VERSION,
      offsetMinutes: () => 0,
      summarise: [LEDGER_TAB],
    });
    const { result, log } = await runLogged(
      logging,
      async (p, keys) =>
        runLedgerCopy(
          {
            tool: await p.openSheets(tool),
            openFinanceSheet: (sheet) =>
              p.openSheets({ id: sheet.spreadsheetId, isProduction: false, label: `${sheet.year}'s test copy` }),
            isItsSheet: () => true,
            mustBeListed: [],
            others: [],
            openUnlisted: (id) => p.openSheets({ id, isProduction: false, label: "a test copy" }),
            keys,
          },
          { dryRun },
        ),
      ledgerCopyFinished,
    );
    const report = buildLedgerCopyReport(result, { today: opts.today, label: "test copy" }, log.summaryRows);
    return { result, report: addLogSection(report, log) };
  };
  const copied = ({ sheets }: LedgerCopyResult) => sheets.reduce((n, s) => n + s.copied, 0);
  const toolTabs = () => ports.sheet(tool.id).titles();

  const dry = await copy(true);
  told(
    "Copy both import records, dry run",
    ledgerCopySummaryLine(dry.result),
    copied(dry.result) === old.length && dry.result.problems.length === 0 && !toolTabs().includes(LEDGER_TAB),
  );
  const live = await copy(false);
  const isSame = toolTabs().includes(LEDGER_TAB) && linesIn(ports.sheet(tool.id)).join("\n") === old.join("\n");
  told(
    "Copy them",
    `${ledgerCopySummaryLine(live.result)}; the same lines, in the same order: ${isSame ? "yes" : "NO"}`,
    copied(live.result) === old.length && live.result.problems.length === 0 && isSame,
  );
  const again = await copy(false);
  told(
    "Copy them again",
    ledgerCopySummaryLine(again.result),
    again.result.outcome === "nothing to copy" && again.result.alreadyIn === old.length,
  );

  // The file's last line is next year's, so the app keeps it in next year's folder, which support makes by hand.
  const folder = ports.drive.addPath(monthFolderPath(withTool, resolveDriveTarget(withTool, {}), year, 1).slice(0, -1));
  // The app opens a test copy's sheet only where Drive says that it is one.
  ports.drive.placeSpreadsheet(folder, NEXT_YEARS_SHEET, "Next year's finance sheet");

  const { preview, run } = await bankFiles(sandboxApp(withTool, ports, opts.log), bank.fileName);
  const today = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  const next = withOnTop(bank, [payment(V.cafe, { year, month: 1, day: 6 }), ...january, payment(V.cafe, today)]);
  const shown = await preview(next);
  const counts = shown.state === "ready" ? shown.counts : { new: 0, alreadyIn: 0 };
  told(
    "Preview a file in the app with step 3's rows, next year's and a new one of each year",
    `${counts.new} new, ${counts.alreadyIn} already in`,
    counts.new === 2 && counts.alreadyIn === old.length,
  );
  const before = [monthRows(thisYears), monthRows(nextYears)];
  const end = await run(next, shown.state === "ready" ? shown.digest : "");
  const added = [monthRows(thisYears) - before[0]!, monthRows(nextYears) - before[1]!];
  const recorded = linesIn(ports.sheet(tool.id)).length - old.length;
  told(
    "Import it",
    `${end}; ${added.join(" and ")} rows added to the two finance sheets, ${recorded} to the import record`,
    // Marked: next year's bank fee, which the command line's import left as it was.
    end === "finished, 1 kept, 2 imported, 2 months, 1 marked" && added.join() === "1,1" && recorded === 2,
  );
  const twice = await preview(next);
  const left = twice.state === "ready" ? twice.counts.new : -1;
  told("Preview the same file again", `${left} new`, left === 0);
  const after = await copy(true);
  told(
    "Copy the import records once more, dry run",
    `${ledgerCopySummaryLine(after.result)}; ${after.result.onlyInNew} only in the new one`,
    copied(after.result) === 0 && after.result.onlyInNew === 2 && after.result.problems.length === 0,
  );

  const report = new MarkdownReport()
    .heading(1, "Sandbox: one import record for two years")
    .paragraph(
      `${opts.today}. ledger-copy's own code, then the app, on a copy of the demo as it is after step 12's run, so the rest of the cycle doesn't see it. 12g-ledger-copy.md is the live copy's report.`,
    )
    .table(
      ["What", "Result"],
      steps.map((s) => [s.did, s.result]),
    )
    .paragraph(`Copied and imported as it should be: ${ok ? "yes" : "NO"}.`);
  return { steps, ok, report, copyReport: live.report };
}
