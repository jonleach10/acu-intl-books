// sandbox:run (docs/sandbox.md, The run): the monthly cycle on demo data, offline. Each step goes through
// the real run function over the ports the fake port factory builds for the demo program: one fake sheet,
// one fake Drive, fake Gmail, the real Amazon replay port over the generated recording, a fake print and a
// fake merge, all sharing an in-memory disk, and the fake reader. Every date and clock is the seed's fixed
// "now", the factory's clock, so a seed gives the same
// output every run. Nothing outside the process is read, written or called: the reports come back as
// text, and index.ts writes them.

import {
  fillTemplate,
  parseConfig,
  REPO_ROOT,
  monthFolderPath,
  receiptsInboxPath,
  resolveDriveTarget,
  resolveSpreadsheet,
  type SpreadsheetTarget,
  toolSpreadsheetFor,
} from "../shared/config";
import { LogStore } from "../shared/log/store";
import { parseDate } from "../shared/dates";
import { oldestYearOf } from "../shared/finance-sheets/list";
import { formatMoney } from "../shared/money";
import { type Program, programFromConfig } from "../shared/program";
import { pdfTextPages } from "../shared/pdf-text";
import { MarkdownReport } from "../shared/report";
import type { CliRun } from "../shared/run-lock/cli";
import { newRunId } from "../shared/run-lock/record";
import { settingValuesFrom } from "../shared/settings";
import { parseMonthTab } from "../shared/tabs";
import { VERSION } from "../shared/version";
import { addLogSection, logRun, logsMade, type LogRunOptions, runLogged } from "../shared/write-path/cli";
import { buildReceiptsReport } from "../tools/amazon-receipts/receipts-report";
import { replayPort } from "../tools/amazon-receipts/replay-port";
import { amazonSummaryLine, runAmazonReceipts } from "../tools/amazon-receipts/run";
import { listMonthFolders } from "../tools/amazon-receipts/upload";
import { runCashBalance } from "../tools/cash-balance/run";
import { runDuplicateScan } from "../tools/duplicate-scan/run";
import { CASH_TAB } from "../tools/duplicate-scan/scan";
import { fillCategoriesSummaryLine, runFillCategories } from "../tools/fill-categories/run";
import type { Checklist, GapExport } from "../tools/gap-export/export";
import { runGapExport } from "../tools/gap-export/run";
import { buildImportReport, importRunFinished } from "../tools/import-bank-statement/import-report";
import { LEDGER_TAB, readLedger } from "../tools/import-bank-statement/ledger";
import { runImport } from "../tools/import-bank-statement/run";
import { runLabelEmail } from "../tools/receipts-inbox/label-email";
import { type Manifest, validateManifest } from "../tools/receipts-inbox/manifest";
import { markNoReceipt } from "../tools/receipts-inbox/no-receipt";
import { pullEmail, targetFoldersFor } from "../tools/receipts-inbox/pull-email";
import { runPull } from "../tools/receipts-inbox/pull";
import {
  buildInboxReport,
  buildLabelEmailReport,
  buildNoReceiptReport,
  buildPullEmailReport,
  buildPullReport,
  fileSummaryLine,
  labelEmailSummaryLine,
  noReceiptSummaryLine,
  pullEmailSummaryLine,
  pullSummaryLine,
} from "../tools/receipts-inbox/report";
import { purchaseDates, rowKey } from "../tools/receipts-inbox/purchased";
import { type InboxSheetRow, readInboxRows } from "../tools/receipts-inbox/rows";
import { type InboxRunResult, runFile } from "../tools/receipts-inbox/run";
import { runSplit } from "../tools/receipts-inbox/split";
import { sharingCheckReport } from "../tools/sharing-check/report";
import { runSharingCheck, sharingSummaryLine } from "../tools/sharing-check/run";
import { buildToolSetupReport, toolSetupSummaryLine } from "../tools/tool-setup/report";
import { runToolSetup } from "../tools/tool-setup/run";
import { readMonthStatus } from "../app/server/months";
import {
  type AppSeamRun,
  driveApp,
  driveAppAmazon,
  driveAppBringIn,
  driveAppCash,
  driveAppCashLines,
  driveAppFinishImport,
  driveAppForms,
  driveAppImport,
  driveAppItems,
  driveAppLines,
  driveAppReceipts,
  driveAppReport,
  driveAppRules,
  driveAppRun,
  driveAppUndo,
  driveLedgerCopy,
} from "./app-seam";
import { copyOf } from "./app-steps/app";
import type { BankExport } from "./demo-data/bank-csv";
import { DEMO_DETAILS as DEMO_SETTINGS_DETAILS } from "./demo-data/details";
import { generateDemoData } from "./demo-data/generate";
import { loadGmail, loadSheet, memoryReplayFs } from "./demo-data/load";
import { DEMO_ADMIN_EMAIL, type DemoSharingPlace, demoSharing } from "./demo-data/sharing";
import type { DemoData } from "./demo-data/types";
import { readInbox } from "./fake-reader";
import {
  allLogged,
  buildLogReport,
  checkCoverage,
  type Coverage,
  logCounts,
  snapshotSheet,
  type StepCoverage,
  stepList,
  together,
} from "./log-check";
import type { MemoryDisk } from "./fakes/disk";
import type { FakeInboxDrive } from "./fakes/drive";
import type { FakeGmail } from "./fakes/gmail";
import type { FakeMerge } from "./fakes/merge";
import { type FakePorts, fakePorts } from "./fakes/ports";
import type { FakePrint } from "./fakes/print";
import type { FakeSheets } from "./fakes/sheets";
import { guardRepoRoot } from "./forbidden-files";
import { addFreeReading, checkFreeReading, type FreeCheck, freeReadingLine, isWrong, sheetLines } from "./free-check";
import { type CaseOutcome, checkPlanted } from "./planted";
import { type ReadingRun, runReading } from "./reading-check";

/** Where the run keeps its local files, on the in-memory disk. Never a real path. */
const LOCAL = "/sandbox/local";
const RECORDING = "/sandbox/amazon-recording";
const PLANNER = "/sandbox/planner";

/** The demo program's own settings, its legal name among them. Made up; demo:setup fills the same ones. */
const DEMO_DETAILS = {
  ...DEMO_SETTINGS_DETAILS,
  blankForm: "sandbox-blank-form",
} as const satisfies Partial<Program>;

/** The names of "The run"'s steps, in order. */
export const STEPS = [
  "Guards",
  "Generate the demo data",
  "Import the bank CSV",
  "Fill categories",
  "Amazon receipts",
  "Split, pull email, pull",
  "Free reading, then the fake reader",
  "File (dry run, then live), mark no receipt",
  "Label email",
  "Cash balance, duplicate scan, gap export, sharing check",
  "The app, through Seam 1",
  "The app's run, through Seam 1",
  "The app's Amazon sign-in, through Seam 1",
  "Check the log",
  "Write the reports and the summary",
] as const;

export interface SandboxOptions {
  /** A whole number from 0. */
  seed: number;
  /** The repo root, which the forbidden-file guard checks before anything else. */
  root: string;
  /** Called as each step starts, 1-based. */
  onStep?: (step: number, name: string) => void;
  /**
   * The demo data to run on, in place of the seed's: a test that plants values in the seed's data first, such as the
   * bank identifiers no output may hold (tests/no-bank-id-leak.test.ts). Its seed is the one reported.
   */
  data?: DemoData;
}

export interface SandboxRun {
  seed: number;
  /** The output folder's files by path relative to it: every report, the summary, the manifest, the sheet and the log. */
  files: Record<string, string>;
  cases: CaseOutcome[];
  /** True when every planted case came out as planted. */
  ok: boolean;
  summary: string;
  /** Step 7's check on free reading, one per document of the inbox. */
  freeReading: FreeCheck[];
  /** The app's reading step on the same inbox, in step 7. */
  reading: ReadingRun;
  /** Step 3's bank file and its account, for the screenshot stage: the bank's next file is made from it. */
  bank: BankExport;
  /** What step 8 did with the inbox, for the screenshot stage: its loose receipts are the items a run will add. */
  filed: InboxRunResult;
  /** The progress lines step 12's preview and run in the app sent, as their events carried them. */
  appRunLines: string[];
  /** The in-memory fakes the run used, the only ports it had. */
  fakes: {
    sheets: FakeSheets;
    drive: FakeInboxDrive;
    gmail: FakeGmail;
    disk: MemoryDisk;
    print: FakePrint;
    merge: FakeMerge;
  };
  /** The run's ports, for the screenshot stage, which serves the app on the finished demo state. */
  ports: FakePorts;
  /** The demo program, and the test copy's tool spreadsheet step 2 set up for it. */
  program: Program;
  toolSpreadsheetId: string;
  /** The inbox's manifest as step 8 left it. */
  manifest: Manifest;
}

/** The finished demo: what a scene, or a test that starts from it, needs of a run. */
export type FinishedDemo = Pick<
  SandboxRun,
  "bank" | "filed" | "fakes" | "ports" | "program" | "toolSpreadsheetId" | "manifest"
>;

/** Runs the whole cycle. Throws SandboxRefusedError, before any other step, when the root holds a forbidden file. */
export const runSandbox = (opts: SandboxOptions): Promise<SandboxRun> => cycle(opts, true);

/**
 * The same cycle without step 12's flows on copies, which change nothing in it and take about two thirds of its time.
 * It gives no report and no result, since a run without them proves less than runSandbox's.
 */
export const finishedDemo = (opts: SandboxOptions): Promise<FinishedDemo> => cycle(opts, false);

async function cycle(opts: SandboxOptions, withCopies: boolean): Promise<SandboxRun> {
  let step = 0;
  const begin = (): void => {
    step++;
    opts.onStep?.(step, STEPS[step - 1]!);
  };
  const lines: string[] = [];
  const log = (line: string): void => void lines.push(`[${step}] ${line}`);
  const files: Record<string, string> = {};
  const rows: [number, string, string][] = [];
  const done = (what: string): void => void rows.push([step, STEPS[step - 1]!, what]);

  // 1. Guards. The structural guard is a test (tests/sandbox-imports.test.ts) that CI runs.
  begin();
  guardRepoRoot(opts.root);
  done("No forbidden file at the root");

  // 2. The demo data, and the fakes it goes into.
  begin();
  const data = opts.data ?? (await generateDemoData({ seed: opts.seed }));
  const today = data.config.now.slice(0, 10);
  const program: Program = {
    ...programFromConfig(
      parseConfig({
        spreadsheetId: "sandbox-not-production",
        testSpreadsheetId: "sandbox-sheet",
        sharedDriveName: "Sandbox drive",
        testDriveFolder: "Sandbox",
        yearFolderTemplate: "{year} Demo Finances",
        monthFolderTemplate: "({n}) {month} {year} Receipts",
        vendorName: data.config.vendorName,
        matchWindowDays: data.config.matchWindowDays,
        reportsDir: "sandbox-output",
        receiptsInboxFolder: "Receipts inbox",
        personalCards: data.config.personalCards,
      }),
    ),
    // What config.json doesn't hold, so the demo's Settings can be filled in whole.
    ...DEMO_DETAILS,
  };
  const sheetTarget = resolveSpreadsheet(program, {});
  const driveTarget = resolveDriveTarget(program, {});
  const targets = { sheet: sheetTarget, drive: driveTarget, production: false };
  const context = { date: today, sheetLabel: sheetTarget.label, driveLabel: driveTarget.label };
  const year = data.config.year;
  const folderPath = (y: number, month: number): string[] => monthFolderPath(program, driveTarget, y, month);
  const inboxPath = receiptsInboxPath(program, driveTarget, year);

  // The ports, from the fake factory: Amazon is the real replay port over the generated recording.
  const ports = fakePorts(program, {
    now: new Date(data.config.now),
    amazon: replayPort(RECORDING, memoryReplayFs(RECORDING, data.amazon.files)),
  });
  const { disk, drive, gmail, print, merge } = ports;
  const sheets = ports.sheet(sheetTarget.id);
  const now = ports.now();
  await loadSheet(sheets, data.sheet);
  loadGmail(gmail, data.gmail);
  const inboxId = drive.addPath(inboxPath);
  const parentId = drive.addPath(inboxPath.slice(0, -1));
  for (const scan of data.scans) drive.putFile(scan.folder === "inbox" ? inboxId : parentId, scan.name, scan.bytes);
  // A record is made by `record`, which uploads it to the inbox: here it is in the inbox already.
  for (const record of data.records) drive.putFile(inboxId, record.name, record.bytes);
  for (const [path, bytes] of Object.entries(data.amazon.files)) await disk.writeFile(`${RECORDING}/${path}`, bytes);

  // The test copy's tool spreadsheet, as support sets it up once before any run writes. config.json
  // names no tool spreadsheet yet, so this first set-up isn't logged, as the CLI's isn't.
  const toolTarget = (id: string): SpreadsheetTarget => ({
    id,
    isProduction: false,
    label: `test tool spreadsheet ${id}`,
  });
  const unlocked: CliRun = { lockLine: "", shouldStop: () => false, runId: null, person: null };
  const setupLogging = logRun(ports, unlocked, {
    via: "CLI tool-setup",
    why: "Set up the tool spreadsheet",
    dryRun: false,
    toolSpreadsheet: toolSpreadsheetFor(program, { production: false }),
    version: VERSION,
  });
  const { result: setup, log: setupLog } = await runLogged(
    setupLogging,
    async (p, keys) =>
      runToolSetup(
        {
          drive: await p.openDrive(),
          openSheets: (id) => p.openSheets(toolTarget(id)),
          categoriesFrom: { openFinanceSheet: () => p.openSheets(sheetTarget), program },
          financeSheetFrom: { spreadsheetId: sheetTarget.id, openFinanceSheet: () => p.openSheets(sheetTarget) },
          rulesFrom: {
            table: data.aliases,
            today: { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() },
          },
          keys,
        },
        {
          dryRun: false,
          production: false,
          folderName: "Finance tool",
          parentPath: [
            fillTemplate(program.yearFolderTemplate, year, 1),
            ...(driveTarget.testFolder ? [driveTarget.testFolder] : []),
          ],
          // As support's tool-setup --from-config, then the values config.json lacks: the demo program has them all.
          fromConfig: settingValuesFrom(program, { isProduction: false }),
          knownId: null,
          driveRoot: program,
        },
      ),
    toolSetupSummaryLine,
  );
  const logsMadeBySetup = await logsMade(setupLogging, { dryRun: false, toolSpreadsheet: null, year });
  files["02-tool-setup.md"] = addLogSection(
    buildToolSetupReport(setup, { today, label: "test copy" }, [
      ["Logs made", logsMadeBySetup],
      ...setupLog.summaryRows,
    ]),
    setupLog,
  ).toString();
  // tool-setup prints the ID for config.json; here the run puts it there.
  const toolId = setup.spreadsheet.id!;
  const withTool = { ...program, testToolSpreadsheetId: toolId };
  const toolSpreadsheet = toolSpreadsheetFor(withTool, { production: false });

  // Each writing CLI step runs as its entry point does, through logRun, under a lock with a fixed run ID, so a
  // seed's output stays the same; the lock itself is the run lock's own business (tests/run-lock-cli.test.ts).
  const person = await ports.whoAmI();
  let cliRuns = 0;
  const cli = (opts: Pick<LogRunOptions, "via" | "why"> & Partial<Pick<LogRunOptions, "dryRun" | "summarise">>) => {
    cliRuns++;
    const runId = newRunId(now, 0, String(cliRuns).padStart(6, "0"));
    return logRun(
      ports,
      { lockLine: "", shouldStop: () => false, runId, person },
      {
        dryRun: false,
        ...opts,
        toolSpreadsheet,
        version: VERSION,
        offsetMinutes: () => 0,
      },
    );
  };

  // The log, read beside the tool spreadsheet, and the finance sheet before and after each step on the path.
  const logStore = new LogStore(
    { drive: await ports.openDrive(), openSpreadsheet: (id) => ports.openSheets(toolTarget(id)) },
    toolId,
  );
  const logYear = now.getUTCFullYear();
  const logRows = async (): Promise<string[][]> => (await (await logStore.find(logYear))?.read()) ?? [];
  const coverage: StepCoverage[] = [];
  const watched = async <T>(body: () => Promise<T>): Promise<T> => {
    const sheetBefore = await snapshotSheet(sheets);
    const logBefore = (await logRows()).length;
    const result = await body();
    const logged = (await logRows()).slice(logBefore);
    coverage.push({
      step,
      name: STEPS[step - 1]!,
      coverage: checkCoverage(sheetBefore, await snapshotSheet(sheets), logged),
    });
    return result;
  };
  done(`${describeData(data)}; tool-setup: ${toolSetupSummaryLine(setup)}`);

  // 3. The bank CSV into the month tabs.
  begin();
  const imported = await watched(async () => {
    const { result, log: logged } = await runLogged(
      cli({ via: "CLI import-bank-statement", why: "Import the bank export", summarise: [LEDGER_TAB] }),
      async (p, keys) =>
        runImport(
          { sheets: await p.openSheets(sheetTarget), log, keys },
          {
            fileName: data.bank.fileName,
            text: data.bank.text,
            aliases: data.aliases,
            program,
            start: null,
            dryRun: false,
            target: sheetTarget,
            now: p.now(),
          },
        ),
      importRunFinished,
    );
    files["03-import-bank-statement.md"] = addLogSection(
      buildImportReport(result, context, logged.summaryRows),
      logged,
    ).toString();
    return result;
  });
  done(
    `runImport: ${imported.imported.length} rows imported, ${imported.skipped.pending.length} pending left out, ${imported.problems.length} problems`,
  );

  // 4. Categories, through the log as the entry point runs it: one Change per filled row.
  begin();
  const categories = await watched(async () => {
    const { result, log: logged } = await runLogged(
      cli({ via: "CLI fill-categories", why: "Fill categories" }),
      async (p, keys) =>
        runFillCategories(
          { openSheets: () => p.openSheets(sheetTarget), log, keys },
          {
            fileName: data.bank.fileName,
            text: data.bank.text,
            aliases: data.aliases,
            vendorName: data.config.vendorName,
            maxDays: 5,
            dryRun: false,
            sheetLabel: sheetTarget.label,
            today,
          },
        ),
      (r) => fillCategoriesSummaryLine(r, false),
    );
    files["04-fill-categories.md"] = addLogSection(result.report(logged.summaryRows), logged).toString();
    return result;
  });
  done(
    `runFillCategories: ${categories.empty.length} empty, ${categories.decisions.filter((d) => d.status === "fill").length} filled`,
  );

  // 5. Amazon, over the real replay port reading the generated recording, through the log as the entry point runs
  // it: the sheet and Drive are the run's logged ones, and each document is one Change, its upload and
  // the cells of the rows it fills. Amazon stays the run's own port.
  begin();
  const amazonSession = await ports.openAmazon();
  const amazon = await watched(async () => {
    const { result, log: logged } = await runLogged(
      cli({ via: "CLI amazon-receipts", why: "Attach Amazon receipts" }),
      async (p, keys) =>
        runAmazonReceipts(
          {
            sheets: await p.openSheets(sheetTarget),
            amazon: amazonSession.port,
            drive: await p.openDrive(),
            merge: p.mergePdfs,
            log,
            keys,
          },
          {
            vendorName: data.config.vendorName,
            windowDays: data.config.matchWindowDays,
            dryRun: false,
            tab: null,
            since: null,
            folderPath,
            targets,
            downloads: `${LOCAL}/amazon`,
          },
        ),
      (r) => (r.fatal ? null : amazonSummaryLine(r)),
    );
    files["05-amazon-receipts.md"] = addLogSection(
      buildReceiptsReport(result, context, logged.summaryRows),
      logged,
    ).toString();
    return result;
  });
  await amazonSession.close();
  done(
    `runAmazonReceipts: ${amazon.filled.length} filled, ${amazon.needsYou.length} need you, ${amazon.problems.length} problems`,
  );

  // 6. Into the inbox and the manifest: the batch scan split, the emails pulled, the inbox pulled. Step 12 brings the same
  // scans and emails in through the app, on a copy from here, while they are new.
  begin();
  const beforeReceipts = copyOf(withTool, ports);
  // In the test folder, where the app looks for a test copy's before it opens one. The run's own gets there in step 10.
  beforeReceipts.drive.placeSpreadsheet(parentId, sheetTarget.id, "Demo finances (test copy)");
  const local = `${LOCAL}/receipts-inbox`;
  const split = [];
  for (const batch of data.scans.filter((s) => s.folder === "inbox-parent")) {
    const { result } = await runLogged(
      cli({ via: "CLI receipts-inbox split", why: "Split a batch scan" }),
      async (p, keys) =>
        runSplit(
          {
            drive: await p.openDrive(),
            readFile: disk.readFile,
            writeFile: disk.writeFile,
            makeDir: disk.makeDir,
            now: p.now,
            log,
            keys,
          },
          { name: batch.name, dryRun: false, inboxPath, localDir: `${LOCAL}/scanned-receipts` },
        ),
      (r) => `Uploaded ${r.pages.length} pages of ${batch.name}`,
    );
    split.push({ batch: batch.name, pages: result.pages });
  }
  const { result: emailed, log: emailLog } = await runLogged(
    cli({ via: "CLI receipts-inbox pull-email", why: "Pull receipts from email" }),
    async (p, keys) =>
      pullEmail(
        {
          gmail: await p.openGmail(),
          drive: await p.openDrive(),
          print: p.printHtml,
          makeDir: disk.makeDir,
          writeFile: disk.writeFileSync,
          log,
          keys,
        },
        {
          dryRun: false,
          label: data.config.gmailLabel,
          query: null,
          inboxPaths: [inboxPath],
          localDir: local,
          manifest: { entries: [] },
          targetFolders: [targetFoldersFor(program, driveTarget, year)],
        },
      ),
    pullEmailSummaryLine,
  );
  const { result: pulled, log: pullLog } = await runLogged(
    cli({ via: "CLI receipts-inbox pull", why: "Pull new scans from the inbox" }),
    async (p) =>
      runPull(
        { drive: await p.openDrive(), makeDir: disk.makeDir, log },
        { dryRun: false, inboxPaths: [inboxPath], localDir: local, manifest: emailed.manifest },
      ),
    (r) => pullSummaryLine(r, false),
  );
  files["06a-split.md"] = splitReport(today, split).toString();
  files["06b-pull-email.md"] = addLogSection(
    buildPullEmailReport(emailed, { ...context, label: data.config.gmailLabel, query: null }, emailLog.summaryRows),
    emailLog,
  ).toString();
  files["06c-pull.md"] = addLogSection(
    buildPullReport(pulled, { ...context, dryRun: false }, pullLog.summaryRows),
    pullLog,
  ).toString();
  const pages = split.reduce((n, s) => n + s.pages.length, 0);
  done(
    `runSplit: ${pages} pages; pullEmail: ${emailed.pulled.length} documents (${print.calls.length} printed); runPull: ${pulled.pulled.length} files`,
  );

  // 7. Each document's bank line from its own text, checked against the demo data and not stored. Then the fake reader, and
  // the manifest's own checks, as any reader is held to them.
  begin();
  const inboxRows: InboxSheetRow[] = [];
  for (const tab of (await sheets.listTabs()).filter((t) => parseMonthTab(t.title)))
    inboxRows.push(
      ...readInboxRows(tab.title, await sheets.readCells(tab.title), program.vendorName, { forTargets: true }),
    );
  const purchases = purchaseDates(readLedger(await sheets.readCells(LEDGER_TAB)).rows, inboxRows);
  const free = await checkFreeReading(
    pulled.manifest,
    data.documents,
    async (scan) => pdfTextPages(await disk.readFile(scan.localPath)),
    sheetLines(inboxRows, imported.imported, (row) => purchases.get(rowKey(row)) ?? null),
    {
      rules: data.aliases.vendors,
      personalCards: program.personalCards,
      today: parseDate(data.config.today),
      oldestYear: oldestYearOf(program.financeSheets),
    },
  );
  const noneWrong = !free.some(isWrong);
  const readingRun = await runReading(pulled.manifest, data, { program, target: driveTarget }, { sheets, disk });
  const reading = readInbox(pulled.manifest, data.documents);
  let manifest: Manifest = validateManifest(reading.manifest);
  const reader = readerReport(today, reading);
  addFreeReading(reader, free);
  files["07-reader.md"] = reader.toString();
  done(
    `${freeReadingLine(free)}; the app's reading step: ${readingRun.said}; the fake reader: ${reading.read.length} read, ${reading.unreadable.length} unreadable, ${reading.unknown.length} with no demo document`,
  );

  // 8. File: a dry run, then live; then the rows that need no receipt.
  begin();
  const fileOptions = {
    manifest,
    aliases: data.aliases,
    program,
    years: [year],
    mergedDir: `${LOCAL}/merged`,
    targets,
  };
  const file = async (dryRun: boolean) => {
    const { result, log: logged } = await runLogged(
      cli({ via: "CLI receipts-inbox file", why: "File receipts", dryRun }),
      async (p, keys) =>
        runFile(
          {
            sheets: await p.openSheets(sheetTarget),
            drive: await p.openDrive(),
            mergePdfs: p.mergePdfs,
            log,
            keys,
          },
          { ...fileOptions, dryRun },
        ),
      fileSummaryLine,
    );
    return { result, report: addLogSection(buildInboxReport(result, context, logged.summaryRows), logged) };
  };
  const { dry, filed, marks } = await watched(async () => {
    const dry = await file(true);
    files["08a-file-dry-run.md"] = dry.report.toString();
    const filed = await file(false);
    files["08b-file.md"] = filed.report.toString();
    const { result: marks, log: markLog } = await runLogged(
      cli({ via: "CLI receipts-inbox mark-no-receipt", why: "Mark rows that need no receipt" }),
      async (p, keys) => markNoReceipt(await p.openSheets(sheetTarget), { dryRun: false, keys }),
      (m) => noReceiptSummaryLine(m, false),
    );
    files["08c-mark-no-receipt.md"] = addLogSection(
      buildNoReceiptReport(marks, { ...context, dryRun: false }, markLog.summaryRows),
      markLog,
    ).toString();
    return { dry: dry.result, filed: filed.result, marks };
  });
  manifest = filed.manifest;
  done(
    `runFile: dry run would file ${dry.filed.length}; filed ${filed.filed.length}, ${filed.waiting.length} waiting, ${filed.cash.length} paid in cash, ` +
      `${filed.duplicates.length} duplicate, ${filed.needsYou.length} need you; markNoReceipt: ${marks.length} rows N/A`,
  );

  // 9. Gmail labels.
  begin();
  const { result: labelled, log: labelLog } = await runLogged(
    cli({ via: "CLI receipts-inbox label-email", why: "Label processed emails" }),
    async (p, keys) => runLabelEmail({ gmail: await p.openGmail(), log, keys }, { dryRun: false, manifest }),
    labelEmailSummaryLine,
  );
  files["09-label-email.md"] = addLogSection(
    buildLabelEmailReport(labelled, context, labelLog.summaryRows),
    labelLog,
  ).toString();
  done(
    `runLabelEmail: ${labelled.emails.filter((e) => e.state === "labelled").length} labelled, ${labelled.created.length} labels made, ${labelled.problems.length} problems`,
  );

  // 10. The read-only checks.
  begin();
  const cash = await runCashBalance({ sheets, loadManifest: () => manifest }, { sheetLabel: sheetTarget.label, today });
  files["10a-cash-balance.md"] = cash.report.toString();
  const duplicates = await runDuplicateScan(
    {
      listFolders: async (y) => {
        const folders = await listMonthFolders(drive, (month) => folderPath(y, month));
        return folders.map((folder) => ({ ...folder, year: y }));
      },
      readTabs: async () => {
        const tabs = [];
        for (const tab of (await sheets.listTabs()).sort((a, b) => a.index - b.index)) {
          if (parseMonthTab(tab.title) || tab.title === CASH_TAB)
            tabs.push({ title: tab.title, cells: await sheets.readCells(tab.title) });
        }
        return tabs;
      },
      loadManifest: () => manifest,
      reportExists: () => false,
      writeReport: (name) => name,
    },
    { year, sheetLabel: sheetTarget.label, driveLabel: driveTarget.label, isProduction: false, today },
  );
  files["10b-duplicate-scan.md"] = duplicates.reportText;
  const gap: { data?: GapExport; checklist?: Checklist } = {};
  const gaps = await runGapExport(
    {
      sheets,
      readText: (path) => {
        if (path === `${PLANNER}/gaps.json`) return JSON.stringify({ kinds: {}, groups: [] });
        throw new Error(`The sandbox has no planner file ${path}`);
      },
      listDir: () => [],
      write: (_out, _planner, exported, checklist) => {
        gap.data = exported;
        gap.checklist = checklist;
      },
      log,
      now: ports.now,
    },
    { gapsPath: `${PLANNER}/gaps.json`, plansDir: `${PLANNER}/plans`, outDir: "/sandbox/gap-export" },
  );
  // As writeGapExport writes them.
  files["10c-gap-export/gaps.json"] = JSON.stringify(gap.data!.gaps, null, 1);
  files["10c-gap-export/months.json"] = JSON.stringify(gap.data!.months, null, 1);
  files["10c-gap-export/checklist.json"] = JSON.stringify(gap.checklist!, null, 1);
  // Who can open the test copy's places, read through the port as the CLI reads them, with the demo's
  // grants planted first. The finance sheet goes into the test folder as a Drive file, where the check finds it.
  const testFolderId = drive.addPath(folderPath(year, 1).slice(0, -1));
  drive.placeSpreadsheet(testFolderId, sheetTarget.id, "Demo finances (test copy)");
  const sharingPlaces: Record<DemoSharingPlace, string> = {
    drive: drive.driveId,
    "finance-sheet": sheetTarget.id,
    "latest-month": drive.addPath(folderPath(year, Math.max(...data.config.months))),
    inbox: inboxId,
    "tool-folder": await drive.parentOf(toolId),
  };
  for (const grant of demoSharing(DEMO_DETAILS.supportEmail, now)) {
    const id = sharingPlaces[grant.on];
    drive.permissions.set(id, [...(drive.permissions.get(id) ?? []), grant.permission]);
  }
  const sharing = await runSharingCheck(drive, {
    program: withTool,
    target: driveTarget,
    year,
    now,
    allowed: [DEMO_ADMIN_EMAIL, DEMO_DETAILS.supportEmail],
  });
  files["10d-sharing-check.md"] = sharingCheckReport(sharing, { date: today, target: driveTarget }).toString();
  done(
    `runCashBalance: unaccounted ${formatMoney(cash.balance.totals.unaccountedCents)}; runDuplicateScan: ${duplicates.fileCount} files in ${duplicates.folderCount} folders, ` +
      `${duplicates.result.sameContent.length} same content; runGapExport: ${gaps.gaps} rows still missing a receipt; ` +
      `runSharingCheck: ${sharingSummaryLine(sharing)}`,
  );

  // 11. The local app, on the same fake ports, through Seam 1.
  begin();
  const shown = await driveApp(withTool, ports, { today, log });
  files["11-app-months.md"] = shown.report.toString();
  const byState = (state: string) => shown.view.months.filter((m) => m.state === state).length;
  done(
    `GET /api/months: ${shown.status}, ${shown.view.months.length} months (${byState("done")} Done, ${byState("waiting")} Waiting, ${byState("needs-you")} Needs You), ` +
      `${shown.view.months.reduce((n, m) => n + m.bankLines, 0)} bank lines; tiles add up: ${shown.tilesAddUp ? "yes" : "NO"}; ` +
      `${shown.view.items.open.length} items open, on the same bank lines: ${shown.listMatches ? "yes" : "NO"}; ` +
      `each month's lines add up to its counts: ${shown.linesMatch ? "yes" : "NO"}`,
  );
  // The same status, by row, for the planted cases.
  const { plan: status } = await readMonthStatus(sheets, now, program);

  // 12. A writing run in the app, under the run lock, after step 8 has marked the rows; its preview first. Then the
  // admin's single actions on items, each click checked against the rows it logged in the tool spreadsheet.
  begin();
  const appRun = await watched(() => driveAppRun(withTool, ports, sheets, { today, log }));
  files["12-app-run.md"] = appRun.report.toString();
  const { preview } = appRun;
  const toolSheet = ports.sheet(toolId);
  const clicked: Coverage[] = [];
  const itemActions = await driveAppItems(withTool, ports, {
    today,
    log,
    watch: async (click) => {
      const before = await snapshotSheet(toolSheet);
      const logBefore = (await logRows()).length;
      const result = await click();
      const logged = (await logRows()).slice(logBefore);
      clicked.push(checkCoverage(before, await snapshotSheet(toolSheet), logged, "Tool spreadsheet"));
      return result;
    },
  });
  coverage.push({ step, name: "The app's item actions", coverage: together(clicked) });
  files["12b-app-items.md"] = itemActions.report.toString();
  // The rest of the step, each on a copy of all this, so no later step or scene sees it.
  const bank: BankExport = { ...data.bank, account: data.bank.fileName.slice(0, data.bank.fileName.indexOf("_")) };
  const toolFolder = await drive.parentOf(toolId);
  const onCopies = withCopies
    ? await runOnCopies(
        withTool,
        { ports, beforeReceipts },
        { data, bank, finance: sheetTarget, toolFolder, inboxId },
        { today, log },
      )
    : NOT_RUN;
  Object.assign(files, onCopies.files);
  done(
    `POST /api/runs: preview ${preview.status}, would mark ${preview.marked}, ${preview.cellsWritten} cells written; ` +
      `run ${appRun.status}, ${appRun.steps} steps, ${appRun.outcome}, ${appRun.marked} marked; lock ${appRun.lockClear ? "clear" : "held"}; ` +
      `${itemActions.clicks.length} clicks on items, saved and shown: ${itemActions.ok ? "yes" : "NO"}; ${onCopies.said}`,
  );

  // 13. The admin signs in to Amazon in the app, on the fake session.
  begin();
  const signedIn = await driveAppAmazon(program, ports, toolId, { today, log });
  files["13-app-amazon.md"] = signedIn.report.toString();
  done(
    `${signedIn.states.join(", ")}; ${signedIn.windowsOpened} ${signedIn.windowsOpened === 1 ? "window" : "windows"} opened, ${signedIn.windowsOpen} open; lock ${signedIn.lockClear ? "clear throughout" : "held"}`,
  );

  // 14. The log: its rows by Kind and Where, and every cell steps 3, 4, 5, 8 and 12 changed has a row.
  begin();
  const finalLog = await logRows();
  const loggedAll = allLogged(coverage);
  files["14-log.md"] = buildLogReport(today, logCounts(finalLog), coverage).toString();
  done(
    `${finalLog.length} log rows; ${coverage.reduce((n, s) => n + s.coverage.changed, 0)} cells changed in steps ${stepList(coverage)}, ${loggedAll ? "all logged" : "NOT all logged"}`,
  );

  // 15. The summary, beside the reports.
  begin();
  const cases = checkPlanted(data.planted, {
    amazon,
    merge,
    file: filed,
    marks,
    cash: cash.balance,
    manifest,
    sheets,
    drive,
    inboxId,
    status,
    categories,
    free,
  });
  const ok =
    cases.every((c) => c.ok) &&
    noneWrong &&
    shown.tilesAddUp &&
    shown.listMatches &&
    shown.linesMatch &&
    itemActions.ok &&
    Object.values(onCopies.ok).every(Boolean) &&
    loggedAll;
  files["manifest.json"] = `${JSON.stringify(manifest, null, 2)}\n`;
  files["sheet.md"] = sheetReport(sheets, today).toString();
  done(`${Object.keys(files).length + 2} files`);
  files["run-log.txt"] = `${lines.map(withoutRepoPath).join("\n")}\n`;
  const summary = summaryReport(
    data,
    now,
    rows,
    cases,
    shown,
    { items: itemActions.ok, ...onCopies.ok },
    loggedAll,
    free,
  ).toString();
  files["summary.md"] = summary;

  return {
    seed: opts.seed,
    files,
    cases,
    ok,
    summary,
    freeReading: free,
    reading: readingRun,
    bank,
    filed,
    appRunLines: appRun.lines,
    fakes: { sheets, drive, gmail, disk, print, merge },
    ports,
    program,
    toolSpreadsheetId: toolId,
    manifest,
  };
}

/** Step 12's flows that work on copies of the demo: their reports, whether each came out right, and the summary's words. */
interface OnCopies {
  files: Record<string, string>;
  ok: Record<
    | "undo"
    | "import"
    | "lines"
    | "rules"
    | "copy"
    | "finish"
    | "report"
    | "receipts"
    | "bringIn"
    | "forms"
    | "cash"
    | "cashLines",
    boolean
  >;
  said: string;
}

/** What finishedDemo has in their place: none ran, so none is right. */
const NOT_RUN: OnCopies = {
  files: {},
  ok: {
    undo: false,
    import: false,
    lines: false,
    rules: false,
    copy: false,
    finish: false,
    report: false,
    receipts: false,
    bringIn: false,
    forms: false,
    cash: false,
    cashLines: false,
  },
  said: "not run",
};

/** Runs them, each on a copy of its own, so no later step or scene sees what it did. */
async function runOnCopies(
  withTool: Program & { testToolSpreadsheetId: string },
  { ports, beforeReceipts }: { ports: FakePorts; beforeReceipts: FakePorts },
  demo: { data: DemoData; bank: BankExport; finance: SpreadsheetTarget; toolFolder: string; inboxId: string },
  opts: { today: string; log: (line: string) => void },
): Promise<OnCopies> {
  const { data, bank, finance, toolFolder, inboxId } = demo;
  const toolId = withTool.testToolSpreadsheetId;
  const undo = await driveAppUndo(withTool, ports, { id: finance.id, toolFolder }, opts);
  const nextImport = await driveAppImport(withTool, ports, bank, opts);
  const lines = await driveAppLines(withTool, ports, opts);
  const rules = await driveAppRules(withTool, ports, finance.id, opts);
  const copy = await driveLedgerCopy(withTool, ports, finance, bank, data.aliases, opts);
  // An import that stops half-way.
  const finish = await driveAppFinishImport(withTool, ports, finance.id, bank, opts);
  const report = await driveAppReport(withTool, ports, { id: finance.id, toolFolder }, opts);
  const receipts = await driveAppReceipts(withTool, ports, { id: finance.id, toolFolder }, opts);
  const bringIn = await driveAppBringIn(
    withTool,
    beforeReceipts,
    { gmail: data.gmail, financeId: finance.id, toolId, inboxId },
    opts,
  );
  const forms = await driveAppForms(withTool, ports, finance.id, opts);
  const cash = await driveAppCash(withTool, ports, { id: finance.id, toolFolder }, opts);
  const cashLines = await driveAppCashLines(withTool, ports, finance.id, bank, opts);
  const yes = (ok: boolean): string => (ok ? "yes" : "NO");
  return {
    files: {
      "12c-app-undo.md": undo.report.toString(),
      "12d-app-import.md": nextImport.report.toString(),
      "12e-app-lines.md": lines.report.toString(),
      "12f-app-rules.md": rules.report.toString(),
      "12g-ledger-copy.md": copy.copyReport.toString(),
      "12h-one-import-record.md": copy.report.toString(),
      "12i-app-finish-import.md": finish.report.toString(),
      "12j-app-report.md": report.report.toString(),
      "12k-app-receipts.md": receipts.report.toString(),
      "12l-app-bring-in.md": bringIn.report.toString(),
      "12m-app-forms.md": forms.report.toString(),
      "12n-app-cash.md": cash.report.toString(),
      "12o-app-cash-lines.md": cashLines.report.toString(),
    },
    ok: {
      undo: undo.ok,
      import: nextImport.ok,
      lines: lines.ok,
      rules: rules.ok,
      copy: copy.ok,
      finish: finish.ok,
      report: report.ok,
      receipts: receipts.ok,
      bringIn: bringIn.ok,
      forms: forms.ok,
      cash: cash.ok,
      cashLines: cashLines.ok,
    },
    said:
      `undone as it should be: ${yes(undo.ok)}; ` +
      `the next bank file imported as it should be: ${yes(nextImport.ok)}; ` +
      `a Category set, changed and undone: ${yes(lines.ok)}; ` +
      `a rule added, its lines filled and undone: ${yes(rules.ok)}; ` +
      `two years' import records copied into one: ${yes(copy.ok)}; ` +
      `an import that stopped finished as it should be: ${yes(finish.ok)}; ` +
      `a problem report in Google Drive: ${yes(report.ok)}; ` +
      `two receipts filed, one undone: ${yes(receipts.ok)}; ` +
      `receipts brought in as they should be: ${yes(bringIn.ok)}; ` +
      `Missing Receipt Forms prepared, filed and undone: ${yes(forms.ok)}; ` +
      `two cash receipts filed, one undone: ${yes(cash.ok)}; ` +
      `cash withdrawals imported onto the Cash tab: ${yes(cashLines.ok)}`,
  };
}

/** A log line names local paths on the in-memory disk; the real repo path never goes into the output. */
function withoutRepoPath(line: string): string {
  return line.replaceAll(REPO_ROOT, "<repo>");
}

function describeData(data: DemoData): string {
  const bankRows = data.bank.text.trim().split("\n").length - 1;
  const orders = Object.keys(data.amazon.files).filter((f) => f.startsWith("orders-")).length;
  return `${bankRows} bank rows, ${data.scans.length} scans, ${data.records.length} record, ${data.gmail.messages.length} emails, ${orders} Amazon orders, ${data.planted.length} planted cases`;
}

function splitReport(
  today: string,
  split: { batch: string; pages: { page: number; name: string }[] }[],
): MarkdownReport {
  return new MarkdownReport()
    .heading(1, "Sandbox: split")
    .paragraph(`${today}. Made by the sandbox: split writes no report of its own.`)
    .table(
      ["Batch scan", "Page", "In the inbox as"],
      split.flatMap((s) => s.pages.map((p) => [s.batch, p.page, p.name])),
    );
}

function readerReport(today: string, r: ReturnType<typeof readInbox>): MarkdownReport {
  const report = new MarkdownReport()
    .heading(1, "Sandbox: the fake reader")
    .paragraph(`${today}. Each reading is the one the demo data gives the document, in place of a person's reading.`);
  report.table(
    ["File", "Read as"],
    r.manifest.entries.map((e) => [
      e.driveName,
      e.read === null
        ? "unread"
        : "unreadable" in e.read
          ? `unreadable: ${e.read.unreadable}`
          : `${e.read.vendor} ${e.read.amount} ${e.read.date} (${e.read.kind}, ${e.read.paidBy}${e.read.card ? ` ${e.read.card}` : ""})${e.duplicateOf ? `, a copy of ${e.duplicateOf}` : ""}`,
    ]),
  );
  if (r.unknown.length > 0) report.heading(2, "No demo document").bullets(r.unknown);
  return report;
}

function sheetReport(sheets: FakeSheets, today: string): MarkdownReport {
  const report = new MarkdownReport()
    .heading(1, "Sandbox: the sheet after the run")
    .paragraph(`${today}. Every month tab and the Cash tab, as the fake sheet holds them.`);
  for (const tab of sheets.tabs.filter((t) => parseMonthTab(t.title) || t.title === CASH_TAB)) {
    const shown = tab.grid.map((row) =>
      row.map((cell) => {
        const chips = cell.chipUris.map((uri) => `chip ${/\/d\/([^/]+)/.exec(uri)?.[1] ?? uri}`);
        return [cell.text, ...chips].filter((s) => s !== "").join(" ");
      }),
    );
    const width = Math.max(0, ...shown.map((r) => r.length));
    const padded = shown
      .filter((r) => r.some((s) => s !== ""))
      .map((r) => [...r, ...Array.from({ length: width - r.length }, () => "")]);
    report.heading(2, tab.title).table(
      Array.from({ length: width }, (_, i) => String.fromCharCode(65 + i)),
      padded,
    );
  }
  return report;
}

function summaryReport(
  data: DemoData,
  now: Date,
  steps: readonly [number, string, string][],
  cases: readonly CaseOutcome[],
  shown: Pick<AppSeamRun, "tilesAddUp" | "listMatches" | "linesMatch">,
  step12: Record<
    | "items"
    | "undo"
    | "import"
    | "lines"
    | "rules"
    | "copy"
    | "finish"
    | "report"
    | "receipts"
    | "bringIn"
    | "forms"
    | "cash"
    | "cashLines",
    boolean
  >,
  loggedAll: boolean,
  free: readonly FreeCheck[],
): MarkdownReport {
  const failed = cases.filter((c) => !c.ok);
  const report = new MarkdownReport()
    .heading(1, "Sandbox run")
    .paragraph(
      `Seed ${data.seed}, profile ${data.profile}. Clock fixed at ${now.toISOString()}. Demo data only: every step ran through its real run function over the in-memory fakes, and nothing outside the process was contacted.`,
    )
    .paragraph(
      failed.length === 0
        ? `Result: all ${cases.length} planted cases came out as planted.`
        : `Result: ${failed.length} of ${cases.length} planted cases did not come out as planted: ${failed.map((c) => c.id).join(", ")}.`,
    );
  if (!shown.tilesAddUp) report.paragraph("Step 11 failed: the months' tiles don't add up to their bank lines.");
  if (!shown.listMatches)
    report.paragraph("Step 11 failed: the needs-attention list and the months' tiles don't count the same bank lines.");
  report.paragraph(`${freeReadingLine(free)}.`);
  if (free.some(isWrong))
    report.paragraph(
      "Step 7 failed: a receipt was shown a wrong bank line, or a wrong reading. 07-reader.md names it.",
    );
  if (!shown.linesMatch) report.paragraph("Step 11 failed: a month's bank lines don't add up to its counts.");
  if (!step12.import)
    report.paragraph("Step 12 failed: the bank import didn't come out as it should. 12d-app-import.md says where.");
  if (!step12.finish)
    report.paragraph(
      "Step 12 failed: an import that stopped wasn't finished as it should be. 12i-app-finish-import.md says where.",
    );
  if (!step12.undo)
    report.paragraph("Step 12 failed: an undo didn't come out as it should. 12c-app-undo.md says where.");
  if (!step12.report)
    report.paragraph("Step 12 failed: a problem report wasn't saved as it should be. 12j-app-report.md says where.");
  if (!step12.lines)
    report.paragraph(
      "Step 12 failed: a bank line's Category wasn't set, changed or undone as it should be. 12e-app-lines.md says where.",
    );
  if (!step12.rules)
    report.paragraph(
      "Step 12 failed: a vendor rule wasn't added, or its bank lines weren't filled or undone as they should be. 12f-app-rules.md says where.",
    );
  if (!step12.bringIn)
    report.paragraph("Step 12 failed: receipts weren't brought in as they should be. 12l-app-bring-in.md says where.");
  if (!step12.forms)
    report.paragraph(
      "Step 12 failed: Missing Receipt Forms weren't prepared, previewed, filed or undone as they should be. 12m-app-forms.md says where.",
    );
  if (!step12.cash)
    report.paragraph(
      "Step 12 failed: a cash receipt wasn't filed or undone as it should be, or not all of it was logged. 12n-app-cash.md says where.",
    );
  if (!step12.cashLines)
    report.paragraph(
      "Step 12 failed: the import didn't add cash withdrawals to the Cash tab as it should. 12o-app-cash-lines.md says where.",
    );
  if (!step12.copy)
    report.paragraph(
      "Step 12 failed: two years' import records weren't copied into one, or the import after it added a line twice. 12h-one-import-record.md says where.",
    );
  if (!step12.receipts)
    report.paragraph(
      "Step 12 failed: a receipt wasn't filed or undone as it should be, or not all of it was logged. 12k-app-receipts.md says where.",
    );
  if (!step12.items)
    report.paragraph(
      "Step 12 failed: a click on an item wasn't saved, or the item didn't show it. 12b-app-items.md names it.",
    );
  if (!loggedAll) report.paragraph("Step 14 failed: a cell or tab a step changed has no row in the log.");
  report
    .heading(2, "Steps")
    .table(
      ["#", "Step", "Result"],
      steps.map(([n, name, what]) => [n, name, what]),
    )
    .heading(2, "Planted cases")
    .table(
      ["Case", "Outcome", "As planted"],
      cases.map((c) => [c.id, c.got, c.ok ? "yes" : "NO"]),
    )
    .heading(2, "What each case is planted for")
    .bullets(cases.map((c) => `**${c.id}**: ${c.expect}`));
  return report;
}
