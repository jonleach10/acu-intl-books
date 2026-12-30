// Where each run in src/tools/ stops once the run lock tells it to (architecture.md section 2.6). Each runs on the fakes
// through the real write path, logged and under the lock, and is told to stop at each point where it asks. Then:
// - it begins nothing more, and what it had begun is finished: no file without its row, no row without its file;
// - its counts, and the manifest it gives back, say what it did and no more;
// - run again, it ends exactly where a run nobody stopped ends.
// That every write loop asks is in cli-stops-structure.test.ts. Synthetic data only.

import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { type FakePorts, fakePorts } from "../src/sandbox/fakes/ports";
import { FakeAmazon } from "../src/sandbox/fakes/amazon";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { monthFolderPath, receiptsInboxPath, resolveDriveTarget, type SpreadsheetTarget } from "../src/shared/config";
import type { Ports } from "../src/shared/ports";
import { SETTINGS_TAB } from "../src/shared/settings";
import type { CellInfo } from "../src/shared/sheet-cells";
import type { ChangeKeys } from "../src/shared/write-path/changes";
import { logRun, runLogged } from "../src/shared/write-path/cli";
import { amazonSummaryLine, runAmazonReceipts } from "../src/tools/amazon-receipts/run";
import { driveFileUrl } from "../src/tools/amazon-receipts/sheet-writes";
import { fillCategoriesSummaryLine, runFillCategories } from "../src/tools/fill-categories/run";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { COMMERZBANK_HEADER } from "../src/tools/import-bank-statement/formats/commerzbank";
import { importRunFinished, importSummaryLine } from "../src/tools/import-bank-statement/import-report";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { recordLines } from "./helpers/line-app";
import { runImport } from "../src/tools/import-bank-statement/run";
import { runLabelEmail, TO_PROCESS_LABEL } from "../src/tools/receipts-inbox/label-email";
import { type Manifest, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { markNoReceipt } from "../src/tools/receipts-inbox/no-receipt";
import { runPull } from "../src/tools/receipts-inbox/pull";
import { pullEmail } from "../src/tools/receipts-inbox/pull-email";
import {
  fileSummaryLine,
  labelEmailSummaryLine,
  noReceiptSummaryLine,
  pullEmailSummaryLine,
  pullSummaryLine,
} from "../src/tools/receipts-inbox/report";
import { runFile } from "../src/tools/receipts-inbox/run";
import { runSplit } from "../src/tools/receipts-inbox/split";
import { runTidyDuplicates, tidyPorts, tidySummaryLine } from "../src/tools/tidy-duplicates/run";
import { toolSetupSummaryLine } from "../src/tools/tool-setup/report";
import { runToolSetup, type ToolSetupOptions, type ToolSetupPorts } from "../src/tools/tool-setup/run";
import { DEMO_PERSON, DEMO_PROGRAM, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const DRIVE = resolveDriveTarget(DEMO_PROGRAM, {});
const TARGETS = { sheet: FINANCE, drive: DRIVE, production: false };
const AUG = "(8) August 2026";
const SEP = "(9) September 2026";
const OCT = "(10) October 2026";
const TODAY = "2026-11-14";
/** An invoice an earlier Amazon run left in its month folder with no row. */
const ALREADY_THERE = "already-there";
const INBOX = receiptsInboxPath(DEMO_PROGRAM, DRIVE, 2026);
const monthPath = (year: number, month: number): string[] => monthFolderPath(DEMO_PROGRAM, DRIVE, year, month);
const NO_ALIASES = parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" });

/** The lock's `shouldStop` as a run gets it: true from the `at`-th time it is asked, and from then on. */
class Lock {
  asks = 0;
  private told = false;

  constructor(
    private readonly at = Infinity,
    private readonly onTold: () => void = () => {},
  ) {}

  shouldStop = (): boolean => {
    this.asks++;
    if (!this.told && this.asks >= this.at) {
      this.told = true;
      this.onTold();
    }
    return this.told;
  };

  /** The lock goes now, not at an ask. */
  go(): void {
    this.told = true;
  }

  stopped = (): boolean => this.told;
}

interface World {
  fakes: FakePorts;
  tool: SpreadsheetTarget;
  toolFolder: string;
  /** The manifest, as it is saved after each run. */
  manifest: Manifest;
  runs: number;
}

async function world(): Promise<World> {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
  const { tool, toolFolder } = await toolSpreadsheetIn(fakes);
  return { fakes, tool, toolFolder, manifest: { entries: [] }, runs: 0 };
}

/** One run, logged and under the lock. Gives the run's closing line. */
async function launch<T>(
  w: World,
  lock: Lock,
  body: (ports: Ports, keys: ChangeKeys) => Promise<T>,
  words: (result: T) => string,
  finished: (result: T) => string | null = words,
): Promise<string> {
  const runId = `20261114-15200${++w.runs}-a1b2c3`;
  const logging = logRun(
    w.fakes,
    { lockLine: "taken", shouldStop: lock.shouldStop, stopped: lock.stopped, runId, person: DEMO_PERSON },
    { via: "CLI demo", why: "Demo", dryRun: false, toolSpreadsheet: w.tool, version: "0", summarise: [LEDGER_TAB] },
  );
  return words((await runLogged(logging, body, finished)).result);
}

/** How many writes Google has taken: cells, tabs, files, folders, moves and labels, the log's rows included. */
function writes({ fakes: { spreadsheets, drive, gmail } }: World): number {
  return [spreadsheets.journal, drive.uploads, drive.moves, drive.folders, gmail.modified, gmail.created].reduce(
    (n, list) => n + list.length,
    0,
  );
}

/** What Google holds but the log, with each file by its path, since a second run's files get other IDs. */
function state(w: World): unknown {
  const { drive, gmail } = w.fakes;
  const pathOf = (id: string): string => {
    const folder = drive.folders.find((f) => f.id === id);
    return folder ? `${pathOf(folder.parentId)}/${folder.name}` : "";
  };
  const fileAt = new Map(drive.files.map((f) => [driveFileUrl(f.id), `${pathOf(f.folderId)}/${f.name}`]));
  const shown = (c: CellInfo) =>
    [c.text, ...[...c.chipUris, ...c.links].map((uri) => fileAt.get(uri) ?? uri)].join("|");
  const tabs = (id: string) =>
    w.fakes.sheet(id).tabs.map((t) => ({
      title: t.title,
      cells: t.grid.flatMap((r, row) => r.flatMap((c, col) => (shown(c) === "" ? [] : [`${row},${col}: ${shown(c)}`]))),
    }));
  return {
    finance: tabs(FINANCE.id),
    tool: tabs(w.tool.id),
    files: [...fileAt.values()].filter((f) => !f.endsWith("/Log 2026")).sort(),
    labels: [...gmail.labels].map(([name, ids]) => [name, [...ids].sort()]),
    manifest: w.manifest.entries.map((e) => [e.driveName, e.status, e.filed?.tab, e.filed?.row, e.filed?.name]),
  };
}

/** A month tab's row: Date, Vendor, Amount, Category, Details, Receipt, Reference. */
const row = (date: string, vendor: string, amount: string, category = "", receipt: Partial<CellInfo> = {}) => [
  cell(date),
  cell(vendor),
  cell(amount),
  cell(category),
  cell(""),
  cell("", receipt),
  cell(""),
];

async function months(w: World, tabs: Record<string, CellInfo[][]>): Promise<void> {
  for (const [title, rows] of Object.entries(tabs)) await w.fakes.sheet(FINANCE.id).addMonth(title, rows);
}

interface Scene {
  w: World;
  run: (lock: Lock) => Promise<string>;
}

interface Tool {
  make: () => Promise<Scene>;
  /** How often a run nobody stops asks: each a place it can stop. */
  asks: number;
  /** The closing line of a run told to stop the last time it asks. */
  says: string;
  /** Finishes what it began after it is told to stop. The others write nothing more at all. */
  finishes?: true;
}

const day = (date: string) => ({
  day: Number(date.slice(0, 2)),
  month: Number(date.slice(3, 5)),
  year: Number(date.slice(6)),
});

const TOOLS: Record<string, Tool> = {
  "fill-categories": {
    asks: 3,
    says: "Filled 2 Categories and 0 Tags; 1 need you",
    make: async () => {
      const w = await world();
      const aliases = parseAliasTable({
        vendors: [{ match: "PAPER PALACE", vendor: "Paper Palace", category: "Office Supplies" }],
        credits: [],
        creditDefault: "PAYMENT",
      });
      const tabs = {
        [AUG]: [row("05.08.2026", "Paper Palace", "€1.00")],
        [SEP]: [row("05.09.2026", "Paper Palace", "€2.00")],
        [OCT]: [row("05.10.2026", "Paper Palace", "€3.00"), row("06.10.2026", "Mystery Ltd", "€4.00")],
      };
      await months(w, tabs);
      for (const [title, lines] of Object.entries(tabs)) await recordLines(w, title, lines, FINANCE.id);
      const run = (lock: Lock) =>
        launch(
          w,
          lock,
          (p, keys) =>
            runFillCategories(
              { openSheets: () => p.openSheets(FINANCE), log: () => {}, keys, shouldStop: lock.shouldStop },
              {
                fileName: "statement.csv",
                text: `${COMMERZBANK_HEADER}\r\n`,
                aliases,
                vendorName: "Amazon",
                maxDays: 5,
                dryRun: false,
                sheetLabel: "demo",
                today: TODAY,
              },
            ),
          (r) => fillCategoriesSummaryLine(r, false),
        );
      return { w, run };
    },
  },

  "receipts-inbox mark-no-receipt": {
    asks: 3,
    says: "Marked 2 rows; 0 kept their Details",
    make: async () => {
      const w = await world();
      await months(w, {
        [AUG]: [row("05.08.2026", "Demo Bank", "€1.00", "Bank Fees")],
        [SEP]: [row("05.09.2026", "Demo Bank", "€1.00", "Bank Fees")],
        [OCT]: [row("05.10.2026", "Demo Bank", "€1.00", "Bank Fees")],
      });
      const run = (lock: Lock) =>
        launch(
          w,
          lock,
          async (p, keys) =>
            markNoReceipt(await p.openSheets(FINANCE), { dryRun: false, keys, shouldStop: lock.shouldStop }),
          (r) => noReceiptSummaryLine(r, false),
        );
      return { w, run };
    },
  },

  "tidy-duplicates": {
    asks: 3,
    says: "Moved 2; 0 failed; 0 groups skipped; 3 spares listed",
    make: async () => {
      const w = await world();
      const { drive } = w.fakes;
      const dates = { [AUG]: "05.08.2026", [SEP]: "05.09.2026", [OCT]: "05.10.2026" };
      for (const [i, [tab, date]] of Object.entries(dates).entries()) {
        const folder = drive.addPath(monthPath(2026, day(date).month));
        drive.addScan(folder, `kept${i}`, `Shop${i}_€10.00_${date}.pdf`, `md5-${i}`);
        drive.addScan(folder, `copy${i}`, `Shop${i}_€10.00_${date}(2).pdf`, `md5-${i}`);
        await months(w, {
          [tab]: [row(date, `Shop${i}`, "€10.00", "Food", { text: "@", chipUris: [driveFileUrl(`kept${i}`)] })],
        });
      }
      const targetPath = [...monthPath(2026, 1).slice(0, -1), "Duplicates"];
      const run = (lock: Lock) =>
        launch(
          w,
          lock,
          async (p, keys) =>
            runTidyDuplicates(
              {
                ...tidyPorts({
                  drive: await p.openDrive(),
                  sheets: await p.openSheets(FINANCE),
                  monthPath,
                  targetPath: () => targetPath,
                  loadManifest: () => null,
                }),
                keys,
                shouldStop: lock.shouldStop,
              },
              {
                year: 2026,
                dryRun: false,
                sheetLabel: "demo",
                driveLabel: "demo",
                isProduction: false,
                targetPath,
                today: TODAY,
              },
            ),
          (r) => tidySummaryLine(r, false),
        );
      return { w, run };
    },
  },

  "receipts-inbox label-email": {
    asks: 3,
    says: "Labelled 2 emails; 0 already labelled; 0 set aside in Needs attention/Unreadable; 0 left alone, still open; 0 problems",
    make: async () => {
      const w = await world();
      w.fakes.gmail.labels.set(TO_PROCESS_LABEL, ["m1", "m2", "m3"]);
      const discarded = ["m1", "m2", "m3"].map((gmailMessageId, i) => ({
        ...scan(`f${i}`),
        discarded: "newsletter",
        source: { gmailMessageId, part: 1 },
      }));
      w.manifest = validateManifest({ entries: discarded });
      const run = (lock: Lock) =>
        launch(
          w,
          lock,
          async (p, keys) =>
            runLabelEmail(
              { gmail: await p.openGmail(), log: () => {}, keys, shouldStop: lock.shouldStop },
              { dryRun: false, manifest: w.manifest },
            ),
          labelEmailSummaryLine,
        );
      return { w, run };
    },
  },

  "receipts-inbox pull": {
    asks: 3,
    says: pullSummaryLine({ pulled: [{}, {}], known: 0, notPdf: [] } as never, false),
    make: async () => {
      const w = await world();
      const inbox = w.fakes.drive.addPath(INBOX);
      for (const n of [1, 2, 3]) w.fakes.drive.putFile(inbox, `Scan ${n}.pdf`, Buffer.from(`scan ${n}`));
      const run = (lock: Lock) =>
        launch(
          w,
          lock,
          async (p) => {
            const result = await runPull(
              {
                drive: await p.openDrive(),
                makeDir: w.fakes.disk.makeDir,
                log: () => {},
                shouldStop: lock.shouldStop,
              },
              { dryRun: false, inboxPaths: [INBOX], localDir: "/demo/inbox", manifest: w.manifest },
            );
            w.manifest = result.manifest;
            return result;
          },
          (r) => pullSummaryLine(r, false),
        );
      return { w, run };
    },
  },

  "receipts-inbox pull-email": {
    asks: 3,
    says: "Pulled 3 PDFs from 2 emails; 0 emails already in the manifest; 0 problems",
    make: async () => {
      const w = await world();
      const { gmail, drive, disk } = w.fakes;
      drive.addPath(INBOX);
      const pdf = (filename: string, attachmentId: string) => ({
        mimeType: "application/pdf",
        filename,
        body: { attachmentId },
      });
      const message = (subject: string, parts: ReturnType<typeof pdf>[]) => ({
        payload: {
          mimeType: "multipart/mixed",
          headers: [
            { name: "From", value: "Netzmuster <rechnung@netzmuster.example>" },
            { name: "Subject", value: subject },
            { name: "Date", value: "Wed, 26 Aug 2026 09:15:00 +0200" },
          ],
          parts,
        },
        attachments: { a1: `%PDF ${subject} 1`, a2: `%PDF ${subject} 2` },
      });
      // The first email has two documents: they go up, and into the manifest, together.
      gmail.messages.set("m1", message("One", [pdf("One A.pdf", "a1"), pdf("One B.pdf", "a2")]));
      gmail.messages.set("m2", message("Two", [pdf("Two.pdf", "a1")]));
      gmail.messages.set("m3", message("Three", [pdf("Three.pdf", "a1")]));
      gmail.labels.set("Demo", ["m1", "m2", "m3"]);
      const run = (lock: Lock) =>
        launch(
          w,
          lock,
          async (p, keys) => {
            const result = await pullEmail(
              {
                gmail: await p.openGmail(),
                drive: await p.openDrive(),
                print: p.printHtml,
                makeDir: disk.makeDir,
                writeFile: disk.writeFileSync,
                log: () => {},
                keys,
                shouldStop: lock.shouldStop,
              },
              {
                dryRun: false,
                label: "Demo",
                query: null,
                inboxPaths: [INBOX],
                localDir: "/demo/inbox",
                manifest: w.manifest,
              },
            );
            w.manifest = result.manifest;
            return result;
          },
          pullEmailSummaryLine,
        );
      return { w, run };
    },
  },

  // Three scans, and two payments of two scans each, whose combined files go up before any row is written.
  "receipts-inbox file": {
    asks: 5,
    says: "",
    finishes: true,
    make: async () => {
      const w = await world();
      const { drive, disk } = w.fakes;
      const inbox = drive.addPath(INBOX);
      const payments: [string, string, string, string[]][] = [
        [AUG, "05.08.2026", "€11.00", ["s1"]],
        [SEP, "05.09.2026", "€12.00", ["g1", "g1b"]],
        [SEP, "06.09.2026", "€13.00", ["s2"]],
        [OCT, "05.10.2026", "€14.00", ["g2", "g2b"]],
        [OCT, "06.10.2026", "€15.00", ["s3"]],
      ];
      const rows: Record<string, CellInfo[][]> = {};
      const entries = payments.flatMap(([tab, date, amount, ids]) => {
        (rows[tab] ??= []).push(row(date, "Kaufmuster", amount, "Groceries"));
        const read = { vendor: "Kaufmuster", amount, date, kind: "receipt", paidBy: "card" };
        return ids.map((id, i) => ({
          ...scan(id),
          read,
          ...(i === 0 && ids.length > 1 ? { parts: ids.slice(1).map((p) => `Scan ${p}.pdf`) } : {}),
        }));
      });
      for (const e of entries) {
        drive.addScan(inbox, e.fileId, e.driveName, e.md5);
        disk.writeFileSync(e.localPath, Buffer.from(e.fileId));
      }
      await months(w, rows);
      w.manifest = validateManifest({ entries });
      const run = (lock: Lock) =>
        launch(
          w,
          lock,
          async (p, keys) => {
            const result = await runFile(
              {
                sheets: await p.openSheets(FINANCE),
                drive: await p.openDrive(),
                mergePdfs: p.mergePdfs,
                log: () => {},
                keys,
                shouldStop: lock.shouldStop,
              },
              {
                dryRun: false,
                manifest: w.manifest,
                aliases: NO_ALIASES,
                program: DEMO_PROGRAM,
                years: [2026],
                mergedDir: "/demo/merged",
                targets: TARGETS,
              },
            );
            w.manifest = result.manifest;
            expect(result.problems).toEqual([]);
            expect(result.needsYou).toEqual([]);
            return result;
          },
          fileSummaryLine,
        );
      return { w, run };
    },
  },

  // August's invoice covers two charges, one row each. October has two, and an earlier run put the first in its folder.
  "amazon-receipts": {
    asks: 9,
    says: "",
    finishes: true,
    make: async () => {
      const w = await world();
      const amazon = new FakeAmazon();
      const charges: [string, string, string, number][] = [
        [AUG, "05.08.2026", "302-0000000-0000001", 1000],
        [AUG, "06.08.2026", "302-0000000-0000001", 2000],
        [SEP, "05.09.2026", "302-0000000-0000002", 1200],
        [OCT, "05.10.2026", "302-0000000-0000003", 1300],
        [OCT, "20.10.2026", "302-0000000-0000004", 1400],
      ];
      const rows: Record<string, CellInfo[][]> = {};
      const totals = new Map<string, number>();
      for (const [tab, date, orderId, cents] of charges) {
        (rows[tab] ??= []).push(row(date, "Amazon", `€${(cents / 100).toFixed(2)}`));
        totals.set(orderId, (totals.get(orderId) ?? 0) + cents);
        amazon.transactions.push({
          date: day(date),
          amountCents: -cents,
          kind: "charge",
          orderIds: [orderId],
          descriptor: "AMZN Mktp DE",
          paymentMethod: "Demo card",
        });
      }
      for (const [orderId, totalCents] of totals) {
        const localPath = `/dl/${orderId}.pdf`;
        w.fakes.disk.writeFileSync(localPath, Buffer.from(orderId));
        amazon.orders.set(orderId, [{ id: `inv-${orderId}`, orderId, kind: "invoice", totalCents, localPath }]);
      }
      const october = w.fakes.drive.addPath(monthPath(2026, 10));
      const docKey = "302-0000000-0000003/inv-302-0000000-0000003";
      const there = w.fakes.drive.addFile(october, "Amazon_€13.00_05.10.2026.pdf", { amazonDocKey: docKey });
      Object.assign(there, { id: ALREADY_THERE });
      await months(w, rows);
      const run = (lock: Lock) =>
        launch(
          w,
          lock,
          async (p, keys) => {
            const result = await runAmazonReceipts(
              {
                sheets: await p.openSheets(FINANCE),
                amazon,
                drive: await p.openDrive(),
                merge: p.mergePdfs,
                log: () => {},
                keys,
                shouldStop: lock.shouldStop,
              },
              {
                vendorName: "Amazon",
                windowDays: 3,
                dryRun: false,
                tab: null,
                since: null,
                folderPath: monthPath,
                downloads: "/demo/downloads",
                targets: TARGETS,
              },
            );
            expect(result.problems).toEqual([]);
            expect(result.needsYou).toEqual([]);
            return result;
          },
          amazonSummaryLine,
        );
      return { w, run };
    },
  },

  "import-bank-statement": {
    asks: 1,
    says: "Imported 0 rows; 0 already imported; 0 to look at; 0 problems. Stopped before the import was written. Nothing was imported.",
    make: async () => {
      const w = await world();
      const text = readFileSync(new URL("./fixtures/commerzbank-synthetic.csv", import.meta.url), "utf8");
      const headers = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];
      await months(w, { [SEP]: [] });
      await w.fakes.sheet(FINANCE.id).addTab("Template", [headerRow(headers)], { hidden: true });
      const run = (lock: Lock) =>
        launch(
          w,
          lock,
          async (p, keys) =>
            runImport(
              { sheets: await p.openSheets(FINANCE), log: () => {}, keys, shouldStop: lock.shouldStop },
              {
                fileName: "statement.csv",
                text,
                aliases: NO_ALIASES,
                program: DEMO_PROGRAM,
                start: { year: 2026, month: 9, day: 1 },
                dryRun: false,
                target: FINANCE,
                now: p.now(),
              },
            ),
          (r) => `${importSummaryLine(r)}. ${r.fatal ?? ""}`,
          importRunFinished,
        );
      return { w, run };
    },
  },

  // A tab that is missing, one that is there with no header, and a setting with no row.
  "tool-setup": {
    asks: 3,
    says: "",
    make: () =>
      toolSetupScene((sheet) => {
        sheet.tabs = sheet.tabs.filter((t) => t.title !== "Categories");
        sheet.tab("Run lock").grid = [];
        sheet.tab(SETTINGS_TAB).grid.pop();
      }),
  },

  // The Settings tab is made with no header: its rows bring it, so they still go in.
  "tool-setup, with no Settings tab": {
    asks: 7,
    says: "",
    finishes: true,
    make: () =>
      toolSetupScene((sheet) => {
        sheet.tabs = sheet.tabs.filter((t) => t.title === "Run lock");
      }),
  },

  // A blank Other credits category, a year with no row, an empty Categories tab and empty rule tabs: each is filled once,
  // whole or not at all.
  "tool-setup, filling the year, the Categories and the rules": {
    asks: 4,
    says: "",
    make: () => toolSetupScene(() => {}, FILL_ONCE),
  },
};

/** What --from-config and --import-rules fill the tabs from. */
const FILL_ONCE: Pick<ToolSetupPorts, "categoriesFrom" | "financeSheetFrom" | "rulesFrom"> = {
  categoriesFrom: {
    openFinanceSheet: async () => ({
      listTabs: async () => [
        { sheetId: 1, title: "Template", index: 0, rowCount: 1000, columnCount: 10, hidden: true },
      ],
      readCells: async () => [headerRow()],
      readValidation: async () => ({ options: ["Books", "Other income"], ranges: [{ startRow: 1, endRow: 1000 }] }),
    }),
    program: DEMO_PROGRAM,
  },
  financeSheetFrom: {
    spreadsheetId: "demo-finance",
    openFinanceSheet: async () => ({
      listTabs: async () => [
        { sheetId: 1, title: "(1) January 2027", index: 0, rowCount: 1000, columnCount: 10, hidden: false },
      ],
    }),
  },
  rulesFrom: {
    table: {
      vendors: [{ match: "EXAMPLE BOOKS", vendor: "Example Books", category: "Books", tags: [{ tag: "Events" }] }],
      credits: [{ text: "bonus", category: "Other income" }],
      creditDefault: "Other income",
      tags: ["Events"],
    },
    today: { year: 2026, month: 11, day: 14 },
  },
};

function scan(fileId: string) {
  return {
    fileId,
    driveName: `Scan ${fileId}.pdf`,
    md5: `md5-${fileId}`,
    localPath: `/demo/inbox/${fileId}.pdf`,
    status: "new" as const,
    read: null,
  };
}

async function toolSetupScene(
  spoil: (sheet: ReturnType<FakePorts["sheet"]>) => void,
  fillFrom: Pick<ToolSetupPorts, "categoriesFrom" | "financeSheetFrom" | "rulesFrom"> = {},
): Promise<Scene> {
  const w = await world();
  const opts: ToolSetupOptions = {
    dryRun: false,
    production: false,
    folderName: "Finance tool",
    parentPath: ["2026 Demo Finances", "Demo test"],
    fromConfig: null,
    knownId: null,
    driveRoot: DEMO_PROGRAM,
  };
  w.fakes.drive.addPath(opts.parentPath);
  const setUp = (p: Ports, over: Partial<ToolSetupOptions>, keys?: ChangeKeys, shouldStop?: () => boolean) =>
    p.openDrive().then((drive) =>
      runToolSetup(
        {
          drive,
          openSheets: (id) => p.openSheets({ ...w.tool, id }),
          // The first set-up leaves the tabs empty; the run under test fills them.
          ...(keys ? { keys, ...fillFrom } : {}),
          ...(shouldStop ? { shouldStop } : {}),
        },
        { ...opts, ...over },
      ),
    );
  const id = (await setUp(w.fakes, {})).spreadsheet.id!;
  w.tool = { ...w.tool, id };
  spoil(w.fakes.sheet(id));
  const run = (lock: Lock) =>
    launch(
      w,
      lock,
      async (p, keys) => {
        const before = new Map(w.fakes.sheet(id).tabs.map((t) => [t.title, t.grid.length]));
        const result = await setUp(p, { knownId: id }, keys, lock.shouldStop);
        // The report says what was done, and what Settings holds now.
        const after = w.fakes.sheet(id);
        expect(result.tabsAdded).toEqual(after.titles().filter((t) => !before.has(t)));
        const settings = after.tabs.find((t) => t.title === SETTINGS_TAB)?.grid.length ?? 0;
        const had = before.get(SETTINGS_TAB) ?? 0;
        expect(result.rowsAdded).toHaveLength(settings === 0 ? 0 : settings - Math.max(had, 1));
        return result;
      },
      toolSetupSummaryLine,
    );
  return { w, run };
}

/** What the tool does when nobody stops it, and how often it asks. */
async function whole(tool: Tool) {
  const scene = await tool.make();
  const before = state(scene.w);
  const lock = new Lock();
  await scene.run(lock);
  return { before, after: state(scene.w), asks: lock.asks };
}

const CASES = Object.entries(TOOLS).map(([name, tool]) => ({ name, tool }));
const STOPS = CASES.flatMap(({ name, tool }) =>
  Array.from({ length: tool.asks }, (_, i) => ({ name, tool, at: i + 1 })),
);

describe("a tool told to stop", () => {
  it.each(CASES)("$name: asks as often as the cases below stop it, and does its work", async ({ tool }) => {
    const { before, after, asks } = await whole(tool);

    expect(asks).toBe(tool.asks);
    expect(after).not.toEqual(before);
  });

  it.each(CASES)("$name: writes nothing at all when told the first time it asks", async ({ tool }) => {
    const { before } = await whole(tool);
    const { w, run } = await tool.make();

    await run(new Lock(1));

    expect(state(w)).toEqual(before);
    expect((await logRows(w.fakes, w.toolFolder)).filter((r) => r.Kind === "run finished")).toEqual([]);
  });

  it.each(STOPS)("$name, told at ask $at: ends, run again, where a run nobody stopped ends", async ({ tool, at }) => {
    const { after } = await whole(tool);
    const { w, run } = await tool.make();

    await run(new Lock(at));
    expect(state(w)).not.toEqual(after);
    await run(new Lock());

    expect(state(w)).toEqual(after);
  });

  it.each(STOPS.filter((s) => !s.tool.finishes))(
    "$name, told at ask $at: writes nothing more",
    async ({ tool, at }) => {
      const { w, run } = await tool.make();
      let told = -1;

      await run(new Lock(at, () => (told = writes(w))));

      expect(told).toBeGreaterThan(0);
      expect(writes(w)).toBe(told);
    },
  );

  it.each(CASES.filter((c) => c.tool.says !== ""))("$name: counts only what it did", async ({ tool }) => {
    const { run } = await tool.make();

    expect(await run(new Lock(tool.asks))).toBe(tool.says);
  });
});

/** Each month tab's chips by the file's path, and each file in a month folder that isn't a page of a combined one. */
function rowsAndFiles(w: World): { onRows: string[]; inFolders: string[]; inInbox: string[] } {
  const { drive } = w.fakes;
  const month = new Set([8, 9, 10].map((m) => drive.addPath(monthPath(2026, m))));
  const inbox = drive.addPath(INBOX);
  return {
    onRows: w.fakes
      .sheet(FINANCE.id)
      .tabs.flatMap((t) => t.grid.flatMap((r) => r.flatMap((c) => c.chipUris)))
      .sort(),
    inFolders: drive.files
      .filter((f) => month.has(f.folderId) && f.appProperties.mergedInto === undefined)
      .map((f) => driveFileUrl(f.id))
      .sort(),
    inInbox: drive.files.filter((f) => f.folderId === inbox).map((f) => f.id),
  };
}

describe("receipts-inbox file, told to stop", () => {
  const { make, asks } = TOOLS["receipts-inbox file"]!;

  // Told at the first upload, at the second, then at August's, September's and October's tab.
  it.each([
    [1, []],
    [2, ["g1"]],
    [3, ["g1", "g2"]],
    [4, ["s1", "g1", "g2"]],
    [5, ["s1", "g1", "s2", "g2"]],
  ])("at ask %i finishes the payments whose combined file is up, and begins no other", async (at, filed) => {
    const { w, run } = await make();

    await run(new Lock(at));

    const mains = w.manifest.entries.filter((e) => e.status === "filed" && !e.fileId.endsWith("b"));
    expect(mains.map((e) => e.fileId)).toEqual(filed);
  });

  it.each(Array.from({ length: asks }, (_, i) => i + 1))(
    "at ask %i leaves no file without its row, no row without its file, and a manifest that says so",
    async (at) => {
      const { w, run } = await make();

      await run(new Lock(at));

      const { onRows, inFolders, inInbox } = rowsAndFiles(w);
      // A shared payment has one file on one row here.
      expect(inFolders).toEqual(onRows);
      expect(w.manifest.entries.filter((e) => e.status === "new").map((e) => e.fileId)).toEqual(inInbox);
      const filed = w.manifest.entries.filter((e) => e.status === "filed");
      for (const e of filed) {
        const cells = w.fakes.sheet(FINANCE.id).tab(e.filed!.tab).grid[e.filed!.row - 1]!;
        expect(cells[5]!.chipUris).toHaveLength(1);
      }
    },
  );
});

describe("receipts-inbox file, when Google refuses a tab's chips together", () => {
  const tool = TOOLS["receipts-inbox file"]!;

  /** Refuses the finance sheet's first call with two chips in it, as `then` happens. */
  function refuseOnce(w: World, then: () => void): void {
    const sheet = w.fakes.sheet(FINANCE.id);
    const write = sheet.writeCells.bind(sheet);
    let refused = false;
    sheet.writeCells = async (id, cells) => {
      if (refused || cells.filter((c) => c.value.kind === "fileChip").length < 2) return write(id, cells);
      refused = true;
      then();
      throw Object.assign(new Error("Invalid chip"), { status: 400 });
    };
  }

  it("and the lock has gone, writes only the payments whose combined file is up, and the rest when run again", async () => {
    const { after } = await whole(tool);
    const { w, run } = await tool.make();
    const lock = new Lock();
    refuseOnce(w, () => lock.go());

    await run(lock);

    const mains = w.manifest.entries.filter((e) => e.status === "filed" && !e.fileId.endsWith("b"));
    expect(mains.map((e) => e.fileId)).toEqual(["s1", "g1", "g2"]);
    const { onRows, inFolders } = rowsAndFiles(w);
    expect(inFolders).toEqual(onRows);

    await run(new Lock());
    expect(state(w)).toEqual(after);
  });

  it("goes on to its end as before when it keeps the lock", async () => {
    const { after } = await whole(tool);
    const { w, run } = await tool.make();
    refuseOnce(w, () => {});

    await run(new Lock());

    expect(state(w)).toEqual(after);
  });
});

describe("amazon-receipts, told to stop", () => {
  const { make, asks } = TOOLS["amazon-receipts"]!;

  it.each(Array.from({ length: asks }, (_, i) => i + 1))(
    "at ask %i leaves no file without its rows and no row without its file",
    async (at) => {
      const { w, run } = await make();

      const said = await run(new Lock(at));

      const { onRows, inFolders } = rowsAndFiles(w);
      const uploaded = (uris: string[]) => [...new Set(uris)].filter((uri) => uri !== driveFileUrl(ALREADY_THERE));
      expect(uploaded(onRows)).toEqual(uploaded(inFolders));
      expect(said).toBe(`Filled ${onRows.length} ${onRows.length === 1 ? "row" : "rows"}; 0 need you; 0 problems`);
    },
  );

  it("fills both rows of an invoice that covers two, once its file is up", async () => {
    const { w, run } = await make();

    // August's folder is asked for, then its one invoice; the third ask is September's folder.
    await run(new Lock(3));

    expect(rowsAndFiles(w).onRows).toHaveLength(2);
    // Its file, and the one that was there already.
    expect(rowsAndFiles(w).inFolders).toHaveLength(2);
  });
});

describe("receipts-inbox split, told to stop", () => {
  async function splitScene() {
    const w = await world();
    const { drive, disk } = w.fakes;
    drive.addPath(INBOX);
    const doc = await PDFDocument.create();
    for (let i = 0; i < 3; i++) doc.addPage([100, 200]);
    drive.putFile(drive.addPath(INBOX.slice(0, -1)), "Batch.pdf", await doc.save());
    const run = (lock: Lock) =>
      launch(
        w,
        lock,
        async (p, keys) =>
          runSplit(
            {
              drive: await p.openDrive(),
              readFile: disk.readFile,
              writeFile: disk.writeFile,
              makeDir: disk.makeDir,
              log: () => {},
              keys,
              shouldStop: lock.shouldStop,
            },
            { name: "Batch.pdf", dryRun: false, inboxPath: INBOX, localDir: "/demo/scans" },
          ),
        (r) => `${r.pages.length} pages`,
      );
    return { w, run };
  }

  it("before its first page puts none up, and splits the batch when it is run again", async () => {
    const { w, run } = await splitScene();

    expect(await run(new Lock(1))).toBe("0 pages");
    expect(w.fakes.drive.uploads).toEqual([]);
    expect(await run(new Lock())).toBe("3 pages");
  });

  it("asks once: a batch it began goes up whole, since the next split refuses one that is half there", async () => {
    const { w, run } = await splitScene();
    const lock = new Lock(2);

    expect(await run(lock)).toBe("3 pages");
    expect(lock.asks).toBe(1);
    expect(w.fakes.drive.uploads).toHaveLength(3);
  });
});
