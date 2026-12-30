// sandbox:run (docs/sandbox.md, The run): the monthly cycle on demo data through the real run functions
// over the in-memory fakes. Each run's root is a made-up temp folder, so the forbidden-file guard checks a
// root that holds none of the real files. Synthetic data only.

import childProcess from "node:child_process";
import dgram from "node:dgram";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ItemState, ItemView, MonthBankLine, MonthsView, Tiles } from "../src/app/api";
import { parseDate } from "../src/shared/dates";
import { findBankLine } from "../src/shared/items/bank-lines";
import type { NamedLines } from "../src/shared/items/named-lines";
import { LOG_COLUMNS } from "../src/shared/log/format";
import { LogStore } from "../src/shared/log/store";
import { EURO_MONEY } from "../src/shared/money";
import { FREE_READING_NOTES } from "../src/shared/reading/free/reading";
import { findHeader } from "../src/shared/sheet-cells";
import { parseMonthTab } from "../src/shared/tabs";
import { linesMatchMonths, listMatchesTiles, tilesAddUp } from "../src/sandbox/app-seam";
import { parseSandboxArgs, writeOutput } from "../src/sandbox/cli";
import { generateDemoData, type PlantedCase } from "../src/sandbox/demo-data/generate";
import { FakeInboxDrive } from "../src/sandbox/fakes/drive";
import { FakeGmail } from "../src/sandbox/fakes/gmail";
import { FakeMerge } from "../src/sandbox/fakes/merge";
import { FakeSheets } from "../src/sandbox/fakes/sheets";
import { SandboxRefusedError } from "../src/sandbox/forbidden-files";
import { isWrong } from "../src/sandbox/free-check";
import { checkPlanted, type RunOutcomes } from "../src/sandbox/planted";
import { runSandbox } from "../src/sandbox/run";
import { type RawReading, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { NO_CASH, NO_ITEMS } from "./helpers/items-view";
import { WHOLE_CYCLE } from "./helpers/whole-cycle";

const roots: string[] = [];
function cleanRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "sandbox-root-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Every file under `dir`, by path relative to it with forward slashes, with its bytes. */
function readTree(dir: string): Map<string, Buffer> {
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((p) => statSync(join(dir, p)).isFile());
  return new Map(files.sort().map((p) => [p.split(sep).join("/"), readFileSync(join(dir, p))]));
}

// Windows (#78a): the sandbox's Amazon step fills nothing there. src/sandbox/run.ts writes each recorded document to
// the in-memory disk as `${RECORDING}/${path}`, with a hand-written `/`, but the replay port hands the step
// `join(dir, file)`, which has backslashes on Windows, and the in-memory disk finds a file only by its exact path.
// The six tests that need step 5's documents skip on Windows; the Linux jobs run them. The fix is in src, outside #78a.
const amazonStepFillsNothing = process.platform === "win32";
const AMAZON_ON_WINDOWS =
  "Windows: the sandbox's Amazon step can't find its recorded documents on the in-memory disk (#78a)";

let seedOneRun: ReturnType<typeof runSandbox> | null = null;
/** One run of seed 1 for every case that only reads what the run left. A case that runs or changes anything makes its own. */
const seedOne = () => (seedOneRun ??= runSandbox({ seed: 1, root: cleanRoot() }));

describe("runSandbox", WHOLE_CYCLE, () => {
  it.skipIf(amazonStepFillsNothing).each([1, 7, 2026])(
    "seed %i: brings every planted case to the outcome the demo data plants it for",
    async (seed) => {
      const run = await (seed === 1 ? seedOne() : runSandbox({ seed, root: cleanRoot() }));
      const planted = (await generateDemoData({ seed })).planted.map((p) => p.id);
      expect(run.cases.map((c) => c.id).sort()).toEqual([...planted].sort());
      expect(run.cases.filter((c) => !c.ok)).toEqual([]);
      expect(run.ok).toBe(true);
      expect(run.summary).toContain(`Result: all ${planted.length} planted cases came out as planted.`);
    },
  );

  it("writes byte-identical output folders for two runs of one seed, whatever the clock says", async () => {
    const [a, b] = [cleanRoot(), cleanRoot()];
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2030-01-01T00:00:00.000Z"));
      writeOutput(join(a, "out"), (await runSandbox({ seed: 3, root: a })).files);
      vi.setSystemTime(new Date("2031-06-15T13:45:12.000Z"));
      writeOutput(join(b, "out"), (await runSandbox({ seed: 3, root: b })).files);
    } finally {
      vi.useRealTimers();
    }
    const [first, second] = [readTree(join(a, "out")), readTree(join(b, "out"))];
    expect([...first.keys()]).toEqual([...second.keys()]);
    expect([...first.keys()]).toEqual(
      expect.arrayContaining(["summary.md", "08b-file.md", "10c-gap-export/gaps.json"]),
    );
    for (const [name, bytes] of first) expect([name, Buffer.compare(bytes, second.get(name)!)]).toEqual([name, 0]);
  });

  it("gives different output for a different seed", async () => {
    const [a, b] = [await runSandbox({ seed: 3, root: cleanRoot() }), await runSandbox({ seed: 4, root: cleanRoot() })];
    expect(a.files["03-import-bank-statement.md"]).not.toEqual(b.files["03-import-bank-statement.md"]);
  });

  it.each(["config.json", ".secrets", "downloads", ".env.local"])(
    "stops at the guard, before any other step, when the root holds %s",
    async (name) => {
      const root = cleanRoot();
      if (name.includes(".") && !name.startsWith(".secrets")) writeFileSync(join(root, name), "{}");
      else mkdirSync(join(root, name));
      const steps: string[] = [];
      await expect(runSandbox({ seed: 1, root, onStep: (_n, step) => void steps.push(step) })).rejects.toBeInstanceOf(
        SandboxRefusedError,
      );
      expect(steps).toEqual(["Guards"]);
    },
  );

  it("names every step of The run, in order, on a clean root", async () => {
    const steps: number[] = [];
    await runSandbox({ seed: 1, root: cleanRoot(), onStep: (n) => void steps.push(n) });
    expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });

  it("logs the cycle's writes: every finance-sheet cell steps 3, 4, 5, 8 and 12 changed has a log row (#52b, #52c)", async ({
    skip,
  }) => {
    skip(amazonStepFillsNothing, AMAZON_ON_WINDOWS);
    const run = await seedOne();
    const report = run.files["14-log.md"]!;

    expect(report).toContain("All logged: yes.");
    for (const [kind, where] of [
      ["cell", "Finance sheet"],
      ["row added", "Finance sheet"],
      ["tab added", "Finance sheet"],
      ["file uploaded", "Drive"],
      ["file moved", "Drive"],
      ["label", "Gmail"],
      ["log made", "Drive"],
      ["run started", "Tool spreadsheet"],
      ["run finished", "Tool spreadsheet"],
    ]) {
      expect(report).toMatch(new RegExp(`\\| ${kind} \\| ${where} \\| [1-9]\\d* \\|`));
    }
    expect(report).toMatch(/\| 3 \| Import the bank CSV \| [1-9]\d* \| 0 \| 0 \|/);
    // category-filled (#173): fill-categories fills a Category the import left empty, and logs it.
    expect(report).toMatch(/\| 4 \| Fill categories \| [1-9]\d* \| 0 \| 0 \|/);
    expect(report).toMatch(/\| 5 \| Amazon receipts \| [1-9]\d* \| 0 \| 0 \|/);
    expect(report).toMatch(/\| 8 \| File \(dry run, then live\), mark no receipt \| [1-9]\d* \| 0 \| 0 \|/);
    // Step 8 marked the rows, so the app's run marks none.
    expect(report).toMatch(/\| 12 \| The app's run, through Seam 1 \| 0 \| 0 \| 0 \|/);
    // The admin's clicks on items, in the tool spreadsheet.
    expect(report).toMatch(/\| 12 \| The app's item actions \| [1-9]\d* \| 0 \| 0 \|/);
    expect(run.files["12b-app-items.md"]).toContain("Every click saved and shown: yes.");
    expect(run.files["12c-app-undo.md"]).toContain("Undone as it should be: yes.");
    expect(run.files["12j-app-report.md"]).toContain("Saved as it should be: yes.");
    // On a copy: the demo itself has no report, so no scene starts with one.
    expect(run.fakes.drive.folders.map((f) => f.name)).not.toContain("Problem reports");
    expect(run.files["12e-app-lines.md"]).toContain("Set, changed and undone as it should be: yes.");
    expect(run.files["12f-app-rules.md"]).toContain("Added, filled and undone as it should be: yes.");
    expect(run.files["12k-app-receipts.md"]).toContain(
      "Filed, set aside and undone as it should be, and all of it logged: yes.",
    );
    expect(run.files["12l-app-bring-in.md"]).toContain("Brought in as it should be: yes.");
    expect(run.files["12m-app-forms.md"]).toContain("Prepared, previewed, filed and undone as it should be: yes.");
    expect(run.files["12n-app-cash.md"]).toContain("Filed and undone as it should be, and all of it logged: yes.");
    expect(run.files["12o-app-cash-lines.md"]).toContain("As it should be: yes.");
    expect(report).not.toContain("aren't on the write path");
    expect(run.summary).toMatch(
      /\| 14 \| Check the log \| [1-9]\d* log rows; [1-9]\d* cells changed in steps 3, 4, 5, 8 and 12, all logged \|/,
    );
  });

  it("runs steps 4 and 5 on the write path as their entry points do: one Change per Amazon document (#52c)", async ({
    skip,
  }) => {
    skip(amazonStepFillsNothing, AMAZON_ON_WINDOWS);
    const run = await seedOne();
    const store = new LogStore(
      {
        drive: await run.ports.openDrive(),
        openSpreadsheet: (id) =>
          run.ports.openSheets({ id, isProduction: false, label: `test tool spreadsheet ${id}` }),
      },
      run.toolSpreadsheetId,
    );
    const log = (await (await store.find(run.ports.now().getUTCFullYear()))!.read()).map((r) =>
      Object.fromEntries(LOG_COLUMNS.map((c, i) => [c, r[i] ?? ""])),
    );
    const byChange = (via: string) => {
      const changes = new Map<string, typeof log>();
      for (const r of log.filter((r) => r.Via === via && !r.Kind!.startsWith("run ")))
        changes.set(r.Change!, [...(changes.get(r.Change!) ?? []), r]);
      return [...changes.values()];
    };

    // Step 4: category-filled's row is the one it fills (#173), one Change with its one Category cell; the demo
    // aliases have no tags. The rest of its rows need a person.
    const fills = byChange("CLI fill-categories");
    expect(fills).toHaveLength(1);
    for (const change of fills) {
      expect(change.map((r) => [r.Kind, r.Where, r.Column, r.Why])).toEqual([
        ["cell", "Finance sheet", "Category", "Category from the vendor's alias"],
      ]);
    }
    expect(
      log.filter((r) => r.Via === "CLI fill-categories" && r.Kind!.startsWith("run ")).map((r) => [r.Kind, r.Why]),
    ).toEqual([
      ["run started", "Fill categories"],
      ["run finished", "Filled 1 Category and 0 Tags; 13 need you"],
    ]);
    const logRows = /\| Log rows \| (\d+) \|/.exec(run.files["04-fill-categories.md"]!);
    expect(Number(logRows?.[1])).toBeGreaterThan(2);

    // Step 5: each uploaded document is one Change, its upload first, then the cells of the rows it fills.
    const amazon = byChange("CLI amazon-receipts").filter((c) => c.some((r) => r.Kind === "file uploaded"));
    expect(amazon.length).toBeGreaterThan(0);
    for (const change of amazon) {
      expect(change[0]!.Kind).toBe("file uploaded");
      expect(change[0]!.Where).toBe("Drive");
      expect(change.filter((r) => r.Kind === "file uploaded")).toHaveLength(1);
      expect(change.slice(1).every((r) => r.Kind === "cell" && r.Where === "Finance sheet")).toBe(true);
      expect(change.some((r) => r.Column === "Receipt")).toBe(true);
      expect(change[0]!.Why).toMatch(/^Amazon (invoice|credit note|order summary|invoices combined) for order /);
    }

    expect(run.files["05-amazon-receipts.md"]).toMatch(/\| Log rows \| [1-9]\d* \|/);
    for (const name of ["04-fill-categories.md", "05-amazon-receipts.md"])
      expect([name, run.files[name]]).toEqual([name, expect.stringMatching(/\| Refused \(filled cell\) \| 0 \|/)]);
  });

  it("writes step 4's log row before the Category cell it fills on the finance sheet (#173)", async () => {
    const run = await seedOne();
    const b = (await generateDemoData({ seed: 1 })).planted.find((p) => p.id === "category-filled")!.bank[0]!;
    const { spreadsheets } = run.ports;
    const financeId = spreadsheets.ids().find((id) => spreadsheets.sheet(id) === run.fakes.sheets)!;

    // The planted row on the finance sheet, and its Category cell.
    const cell = run.fakes.sheets.tabs
      .filter((tab) => parseMonthTab(tab.title))
      .flatMap((tab) => {
        const { rowIndex: headerRow, columns } = findHeader(
          tab.grid.map((r) => r.map((c) => c.text)),
          ["Date", "Vendor", "Amount", "Category"],
        );
        const rowIndex = tab.grid.findIndex(
          (r, i) =>
            i > headerRow &&
            r[columns.Date!]?.text === b.date &&
            r[columns.Vendor!]?.text === b.vendor &&
            r[columns.Amount!]?.text === b.amount,
        );
        return rowIndex < 0 ? [] : [{ sheetId: tab.sheetId, rowIndex, columnIndex: columns.Category! }];
      });
    expect(cell).toHaveLength(1);
    const { sheetId, rowIndex, columnIndex } = cell[0]!;

    const writeAt = spreadsheets.journal.findIndex(
      (j) =>
        j.id === financeId &&
        j.requests.some(
          (r) =>
            r.updateCells?.start?.sheetId === sheetId &&
            r.updateCells.start.rowIndex === rowIndex &&
            r.updateCells.start.columnIndex === columnIndex,
        ),
    );
    const loggedAt = spreadsheets.journal.findIndex(
      (j) =>
        j.id !== financeId &&
        JSON.stringify(j.requests).includes("CLI fill-categories") &&
        JSON.stringify(j.requests).includes("Category from the vendor's alias"),
    );
    expect(loggedAt).toBeGreaterThanOrEqual(0);
    expect(writeAt).toBeGreaterThan(loggedAt);
  });

  it("runs each writing CLI step through the log as its entry point does, so its report gives Log rows (#52b)", async () => {
    const run = await seedOne();
    const logRows = /\| Log rows \| [1-9]\d* \|/;

    for (const name of [
      "03-import-bank-statement.md",
      "06b-pull-email.md",
      "08b-file.md",
      "08c-mark-no-receipt.md",
      "09-label-email.md",
    ]) {
      expect([name, run.files[name]]).toEqual([name, expect.stringMatching(logRows)]);
    }
    // A pull logs only its run rows.
    expect(run.files["06c-pull.md"]).toMatch(/\| Log rows \| 2 \|/);
    expect(run.files["08a-file-dry-run.md"]).toContain("Dry run: nothing logged");
    expect(run.files["08a-file-dry-run.md"]).not.toMatch(/Log rows/);
  });

  it("sets up the tool spreadsheet in step 2, before the first write, as support's first tool-setup: not logged (#52b)", async () => {
    const run = await seedOne();
    const report = run.files["02-tool-setup.md"]!;

    expect(report).toMatch(/Run lock/);
    expect(report).toMatch(/\| Logs made \| 0 \|/);
    // config.json names no tool spreadsheet until this first set-up prints its ID.
    expect(report).toContain("Not logged: config.json names no tool spreadsheet for this target");
    expect(run.toolSpreadsheetId).not.toBe("");
  });

  it("signs in to Amazon in the app through Seam 1, on the fake session, never touching the lock (#69)", async () => {
    const run = await seedOne();
    const report = run.files["13-app-amazon.md"]!;

    expect(report).toContain("| 1 | GET /api/amazon | 200 | signed-out | 0 | 0 | clear |");
    expect(report).toContain("| 2 | POST /api/amazon/sign-in | 202 | signing-in | 1 | 1 | clear |");
    expect(report).toContain("| 3 | GET /api/lock while the window is open | 200 | free | 1 | 1 | clear |");
    expect(report).toContain("| 4 | The admin signs in, with Keep me signed in | - | - | 1 | 0 | clear |");
    expect(report).toContain("| 5 | GET /api/amazon | 200 | signed-in | 1 | 0 | clear |");
    expect(report).toContain(
      "| 6 | POST /api/runs (Mark rows that need no receipt) | 202 | finished | 1 | 0 | clear |",
    );
    expect(report).toContain("Amazon is signed out, so Amazon rows can't get their invoices.");
    expect(run.files["13-app-amazon.md"]).not.toMatch(/password|cookie value/i);
    expect(run.summary).toMatch(
      /\| 13 \| The app's Amazon sign-in, through Seam 1 \| signed-out, signing-in, signed-in; 1 window opened, 0 open; lock clear throughout \|/,
    );
  });

  it("checks the test copy's sharing in step 10 and finds each planted grant, changing none (#72, 72b)", async () => {
    const run = await seedOne();
    const report = run.files["10d-sharing-check.md"]!;
    const flags = report
      .split("\n")
      .filter((l) => /^\| (link|expiring|expired|deleted|direct-extra|tool-extra|missing-from-month) \|/.test(l))
      .map((l) => l.split(" | ").slice(0, 3).join(" | "));

    expect(flags).toEqual([
      "| expiring | Spreadsheet (test copy sandbox-sheet) | reviewer@example.org",
      "| direct-extra | Spreadsheet (test copy sandbox-sheet) | reviewer@example.org",
      "| link | (10) October 2026 Receipts | anyone with the link",
      "| direct-extra | (10) October 2026 Receipts | anyone with the link",
      "| direct-extra | Inbox 2026 Demo Finances / Sandbox / Receipts inbox | guest@example.org",
      "| tool-extra | Tool folder | helper@example.org",
      `| tool-extra | test tool spreadsheet ${run.toolSpreadsheetId} | helper@example.org`,
      "| tool-extra | Log 2026 | helper@example.org",
    ]);
    // The test copy's places only: the test folder stands in for the year folder.
    expect(report).toContain("### 2026 Demo Finances / Sandbox (test-folder)");
    expect(report).not.toContain("(year)");
    expect(report).toContain("- 2026 Demo Finances / Sandbox / Bank statements wasn't found, so it wasn't checked.");
    expect(run.summary).toMatch(
      /\| 10 \| Cash balance, duplicate scan, gap export, sharing check \| [^\n]*; runSharingCheck: 9 places checked, 8 flags \|/,
    );
    // Planted, read and left as planted: the fake's grants are the six the demo gives.
    expect([...run.fakes.drive.permissions.values()].flat()).toHaveLength(6);
  });

  it("previews and starts an app run through Seam 1 after step 8 marked the rows: both mark 0, the lock ends clear (#53)", async () => {
    const run = await seedOne();
    const report = run.files["12-app-run.md"]!;
    expect(run.files["12d-app-import.md"]).toContain("Imported as it should be: yes.");
    expect(run.files["12h-one-import-record.md"]).toContain("Copied and imported as it should be: yes.");
    expect(run.files["12i-app-finish-import.md"]).toContain("Finished as it should be: yes.");
    const months = run.fakes.sheets.titles().filter((title) => /^\(\d+\) \w+ \d{4}$/.test(title));

    expect(report).toContain("| GET /api/lock before the run | free |");
    // The preview first (#336): the same steps, nothing to mark, and nothing written.
    expect(report).toContain("| POST /api/runs with preview (Mark rows that need no receipt) | 202 |");
    expect(report).toContain(`| Preview events | ${months.length} steps, finished, would mark 0 |`);
    expect(report).toContain("| Cells the preview wrote to the sheet | 0 |");
    for (const title of months) expect(report).toContain(`- ${title}: would mark 0 rows`);
    expect(report).toContain("| POST /api/runs (Mark rows that need no receipt) | 202 |");
    expect(report).toContain(`| Events | ${months.length} steps, finished |`);
    expect(report).toContain("| GET /api/lock after the run | free |");
    expect(report).toContain("| The Run lock record after the run | clear |");
    expect(report).toContain("| Cells the run wrote to the sheet | 0 |");
    // One line per month, each with nothing left to mark.
    for (const title of months) expect(report).toContain(`- ${title}: 0 rows marked`);
    expect(run.summary).toMatch(
      new RegExp(
        `\\| 12 \\| The app's run, through Seam 1 \\| POST /api/runs: preview 202, would mark 0, 0 cells written; run 202, ${months.length} steps, finished, 0 marked; lock clear; 6 clicks on items, saved and shown: yes; undone as it should be: yes; the next bank file imported as it should be: yes; a Category set, changed and undone: yes; a rule added, its lines filled and undone: yes; two years' import records copied into one: yes; an import that stopped finished as it should be: yes; a problem report in Google Drive: yes; two receipts filed, one undone: yes; receipts brought in as they should be: yes; Missing Receipt Forms prepared, filed and undone: yes; two cash receipts filed, one undone: yes; cash withdrawals imported onto the Cash tab: yes \\|`,
      ),
    );
  });

  it("drives the app through Seam 1: the months screen's data from the sheet, behind the access checks", async () => {
    const run = await seedOne();
    const report = run.files["11-app-months.md"]!;

    // Every month tab the run left on the sheet, newest first, as the app names it.
    const months = run.fakes.sheets
      .titles()
      .map((title) => /^\((\d+)\) (\w+) (\d{4})$/.exec(title))
      .filter((m) => m !== null)
      .sort((a, b) => Number(b[3]) - Number(a[3]) || Number(b[1]) - Number(a[1]))
      .map((m) => `${m[2]} ${m[3]}`);
    expect(months.length).toBeGreaterThan(1);
    const rows = report.split("\n").filter((l) => /^\| [A-Z][a-z]+ \d{4} \|/.test(l));
    // Each month's state, then each month's bank lines.
    expect(rows.map((l) => l.split(" | ")[0]!.slice(2))).toEqual([...months, ...months]);
    expect(report).toContain("| The launch link | 303 |");
    expect(report).toContain("| GET /api/months with the cookie | 200 |");
    expect(report).toContain("| GET /api/months without the token | 401 |");
    expect(report).toContain("| GET /api/months for another Host | 403 |");
    expect(run.summary).toMatch(
      /\| 11 \| The app, through Seam 1 \| GET \/api\/months: 200, \d+ months \(\d+ Done, \d+ Waiting, \d+ Needs You\), \d+ bank lines; tiles add up: yes; \d+ items open, on the same bank lines: yes; each month's lines add up to its counts: yes \|/,
    );
  });

  it("shows each month's state and the year's tiles in step 11, and checks the tiles add up to the bank lines (#57)", async () => {
    const run = await seedOne();
    const report = run.files["11-app-months.md"]!;

    expect(report).toContain("| Month | State | Bank lines | Done | Waiting | Needs you | Missing | Notes |");
    expect(report).toMatch(/\| Tile \| 2026 so far \| Note \|/);
    expect(report).toContain("Tiles add up: yes.");
    // The app has no manifest yet, so September's cash record waiting in the inbox doesn't count (#59): its cash shows.
    expect(report).toMatch(/\| September 2026 \| Needs You \| [^\n]*Cash unaccounted: €76\.60\. \|/);
    // Each month's bank lines, by what their Receipt cell holds.
    expect(report).toContain("| Month | Bank lines | Drive file | Not a Drive file | N/A | No receipt |");
    expect(report).toMatch(/\| September 2026 \| \d+ \| [1-9]\d* \| \d+ \| [1-9]\d* \| \d+ \|/);
    expect(report).toContain("Each month's lines add up to its counts, state by state: yes.");
    // The needs-attention list by kind and state. Its tab is made by no tool yet, and the list says so.
    expect(report).toContain("| Kind | Needs you | Waiting |");
    expect(report).toMatch(/\| Missing Receipt \| \d+ \| [1-9]\d* \|/);
    expect(report).toMatch(/\| Cash Unaccounted \| 1 \| 0 \|/);
    expect(report).not.toContain("The tool spreadsheet has no Needs attention tab yet");
    expect(report).toContain("The list and the tiles count the same bank lines: yes.");
    // recent-no-receipt is waiting, so the year has a waiting bank line.
    expect(report).toMatch(/\| Waiting \| [1-9]\d* \| No receipt yet, booked in the last 7 days \|/);
  });
});

describe("step 7: each document's bank line held against the demo data", WHOLE_CYCLE, () => {
  it.each([1, 2, 3])("seed %i: suggests most documents their own line, and none a wrong one", async (seed) => {
    const run = await (seed === 1 ? seedOne() : runSandbox({ seed, root: cleanRoot() }));
    expect(run.freeReading.filter((c) => c.suggested === "right").length).toBeGreaterThan(15);
    expect(run.freeReading.filter(isWrong)).toEqual([]);

    // Where `file` files a document by itself, it takes the same line.
    const filed = new Map(
      validateManifest(JSON.parse(run.files["manifest.json"]!)).entries.flatMap((e) =>
        e.filed ? [[e.driveName, { tab: e.filed.tab, rowIndex: e.filed.row - 1 }] as const] : [],
      ),
    );
    const both = run.freeReading.filter((c) => c.suggested === "right" && filed.has(c.driveName));
    expect(both.length).toBeGreaterThan(15);
    for (const { driveName, best } of both)
      expect([driveName, filed.get(driveName)]).toEqual([
        driveName,
        { tab: best!.line.tab, rowIndex: best!.line.rowIndex },
      ]);
  });

  it.each([1, 2, 3])(
    "seed %i: the app's reading step suggests the lines that the check finds with what the import knew",
    async (seed) => {
      const run = await (seed === 1 ? seedOne() : runSandbox({ seed, root: cleanRoot() }));
      const { raise, told } = run.reading.result;
      const { entries } = validateManifest(JSON.parse(run.files["manifest.json"]!));
      const nameOf = new Map(entries.map((e) => [e.fileId, e.driveName]));
      const suggested = raise.flatMap(({ key: { subject }, holds }) => {
        const { why, lines } = (holds ?? {}) as Partial<NamedLines>;
        if (why !== "confirm?" || subject.type !== "file") return [];
        const { tab, date, cents, place } = lines![0]!;
        const line = { type: "row", tab, date: parseDate(date), cents, place } as const;
        return [`${nameOf.get(subject.fileId)} ${findBankLine(line, tab, run.fakes.sheets.tab(tab).grid, EURO_MONEY)}`];
      });
      // The demo has one file twice. The check looks at each by itself, so both want its line there; the step shows one.
      const [twice, ...others] = [...Map.groupBy(entries, (e) => e.md5).values()].filter((same) => same.length > 1);
      expect([twice!.length, others]).toEqual([2, []]);
      const shown = twice!.map((e) => e.fileId).sort()[0]!;
      expect(told.filter((id) => twice!.some((e) => e.fileId === id))).toEqual([shown]);
      const checked = run.freeReading.filter((c) => c.suggested !== "none" || c.driveName === nameOf.get(shown));
      expect(suggested.sort()).toEqual(checked.map((c) => `${c.driveName} ${c.best!.line.rowIndex + 1}`).sort());
      // Every other document has one item, those with no text too.
      expect([raise.length, told.length]).toEqual([run.freeReading.length - 1, run.freeReading.length - 1]);
      expect(run.summary).toContain(`; the app's reading step: ${run.reading.said}; `);
      expect(run.reading.said).toMatch(
        /^\d+ receipts read, [1-9]\d* with a bank line, \d+ to look at, 2 receipts couldn't be read, 1 receipt left out: The same file as another receipt$/,
      );
    },
  );

  it("lists each document in 07-reader.md, and gives the summary one line with no vendor and no amount", async () => {
    const run = await seedOne();
    const report = run.files["07-reader.md"]!;
    expect(report).toContain("| File | Suggested | Reads as the document | Points | Amount | Date | Vendor | Answer |");
    expect(report).toContain(
      "| Scan 0002.pdf | right | yes | 9 | total | bought | name | This looks like its bank line. |",
    );
    // Two rows of one vendor, amount and day: the minute on the receipt tells them apart.
    expect(report).toContain("| Scan 0007.pdf | right | yes | 9 |");
    // The first scan and its copy want one line, so neither is suggested it.
    for (const name of ["Scan 0001.pdf", "Scan 0019.pdf"])
      expect(report).toContain(
        `| ${name} | none | - | 9 | total | bought | name | Another receipt fits the same bank line. |`,
      );
    const line =
      /^Finding the bank line: \d+ receipts with text, [1-9]\d* shown the right line, 0 a wrong one, \d+ none\.$/m;
    expect(run.summary).toMatch(line);
    expect(run.summary).not.toContain("Step 7 failed");
    const { documents } = await generateDemoData({ seed: 1 });
    expect(run.freeReading.map((c) => c.driveName).sort()).toEqual(documents.map((d) => d.name).sort());
  });

  it("finds no text on the two faint scans, which stay unreadable", async () => {
    const run = await seedOne();
    const faint = (await generateDemoData({ seed: 1 })).planted.find((p) => p.id === "unreadable-scan")!.documents;
    expect(run.freeReading.filter((c) => c.answer === null).map((c) => c.driveName)).toEqual(faint);
    for (const name of faint)
      expect(run.files["07-reader.md"]).toContain(`| ${name} | none | - | - | - | - | - | No text of its own. |`);
  });

  it("stores nothing: every reading in the manifest is the fake reader's", async () => {
    const run = await seedOne();
    for (const note of Object.values(FREE_READING_NOTES)) expect(run.files["manifest.json"]).not.toContain(note);
  });

  it.each([
    ["vendor", { vendor: "Muster Café" }],
    ["amount", { amount: "€9.99" }],
    ["date", { date: "31.10.2026" }],
  ])("fails the run on a suggestion that is wrong in its %s", async (field, wrong) => {
    // The demo data says another value than the receipt prints, so the line suggested for it is wrong.
    const data = await generateDemoData({ seed: 1 });
    const doc = data.documents.find(
      (d) => d.name === data.planted.find((p) => p.id === "whole-euro-total")!.documents[0],
    )!;
    doc.reading = { ...(doc.reading as RawReading), ...wrong };
    const run = await runSandbox({ seed: 1, root: cleanRoot(), data });
    expect(
      run.freeReading.filter(isWrong).map((c) => c.driveName),
      field,
    ).toEqual([doc.name]);
    expect(run.ok).toBe(false);
    expect(run.files["07-reader.md"]).toContain(`| ${doc.name} | WRONG | NO |`);
    expect(run.summary).toContain("Step 7 failed: a receipt was shown a wrong bank line, or a wrong reading.");
    expect(run.summary).toMatch(/^Finding the bank line: .* shown the right line, 1 a wrong one, \d+ none\.$/m);
  });

  it("fails on it alone, with every planted case as planted and every other check passed", async () => {
    // Scan 0002 is a filler receipt: no planted case looks at it.
    const data = await generateDemoData({ seed: 1 });
    const doc = data.documents.find((d) => d.name === "Scan 0002.pdf")!;
    const reading = doc.reading as RawReading;
    const day = Number(reading.date.slice(0, 2));
    // A day earlier: `file` still files it on its row, so nothing but this check sees it.
    doc.reading = { ...reading, date: `${String(day - 1).padStart(2, "0")}${reading.date.slice(2)}` };
    const run = await runSandbox({ seed: 1, root: cleanRoot(), data });
    expect(run.cases.filter((c) => !c.ok)).toEqual([]);
    expect(run.files["14-log.md"]).toContain("All logged: yes.");
    expect(run.ok).toBe(false);
  });
});

describe("the step 11 add-up check", () => {
  const tiles = (bankLines: number, done: number, waiting: number, needsYou: number): Tiles => ({
    scope: "",
    bankLines,
    bankLinesNote: "",
    done,
    donePercent: 0,
    doneNote: "",
    waiting,
    waitingNote: "",
    needsYou,
    needsYouNote: "",
    missingAmount: "",
    missingNote: "",
  });
  const view = (year: Tiles, month: Tiles, lines: MonthBankLine[] = []): MonthsView => ({
    sheet: "test copy",
    readOn: "",
    year,
    months: [
      {
        tab: "(10) October 2026",
        name: "October 2026",
        key: "2026-10",
        state: "done",
        stateLabel: "Done",
        bankLines: month.bankLines,
        done: month.done,
        waiting: month.waiting,
        needsYou: month.needsYou,
        missingAmount: "",
        notes: [],
        lines,
        firstWait: null,
      },
    ],
    items: NO_ITEMS,
    finishedYears: [],
    cash: NO_CASH,
  });

  it("passes when done + waiting + needs you = bank lines for every month and the year", () => {
    expect(tilesAddUp(view(tiles(5, 2, 2, 1), tiles(5, 2, 2, 1)))).toBe(true);
  });

  it("fails when a month or the year doesn't add up", () => {
    expect(tilesAddUp(view(tiles(5, 2, 2, 1), tiles(5, 2, 2, 0)))).toBe(false);
    expect(tilesAddUp(view(tiles(6, 2, 2, 1), tiles(5, 2, 2, 1)))).toBe(false);
  });

  it("fails when the needs-attention list has another number of bank lines than a month's tiles", () => {
    const shown = (month: Tiles, ...states: ItemState[]): MonthsView => {
      const open = states.map((state) => ({ state, line: {}, month: { key: "2026-10" } }) as ItemView);
      return { ...view(tiles(5, 2, 2, 1), month), items: { ...NO_ITEMS, open } };
    };
    expect(listMatchesTiles(shown(tiles(5, 3, 1, 1), "waiting", "needs-you"))).toBe(true);
    expect(listMatchesTiles(shown(tiles(5, 3, 1, 1), "waiting"))).toBe(false);
    expect(listMatchesTiles(shown(tiles(5, 3, 1, 1), "needs-you", "needs-you"))).toBe(false);
    expect(listMatchesTiles(shown(tiles(5, 5, 0, 0), "waiting"))).toBe(false);
  });

  it("fails when a month's bank lines have another count in a state than the month, or aren't there", () => {
    const month = (...states: string[]) =>
      view(
        tiles(3, 1, 1, 1),
        tiles(3, 1, 1, 1),
        states.map((state) => ({ state }) as MonthBankLine),
      );
    expect(linesMatchMonths(month("waiting", "done", "needs-you"))).toBe(true);
    expect(linesMatchMonths(month("done", "done", "needs-you"))).toBe(false);
    expect(linesMatchMonths(month("waiting", "done"))).toBe(false);
  });
});

describe("runSandbox contacts nothing outside the process", WHOLE_CYCLE, () => {
  it("uses only the in-memory fakes, and opens no socket, fetch or child process", async ({ skip }) => {
    skip(amazonStepFillsNothing, AMAZON_ON_WINDOWS);
    const blocked = (what: string) => () => {
      throw new Error(`The sandbox tried ${what}`);
    };
    const spies = [
      vi.spyOn(net.Socket.prototype, "connect").mockImplementation(blocked("a socket")),
      vi.spyOn(dgram.Socket.prototype, "send").mockImplementation(blocked("a UDP send")),
      vi.spyOn(globalThis, "fetch").mockImplementation(blocked("fetch")),
      ...(["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const).map((fn) =>
        vi.spyOn(childProcess, fn).mockImplementation(blocked(`child_process.${fn}`)),
      ),
    ];
    syncBuiltinESMExports();
    try {
      const run = await runSandbox({ seed: 1, root: cleanRoot() });
      expect(run.ok).toBe(true);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
      expect(run.fakes.sheets).toBeInstanceOf(FakeSheets);
      expect(run.fakes.drive).toBeInstanceOf(FakeInboxDrive);
      expect(run.fakes.gmail).toBeInstanceOf(FakeGmail);
      // The print and merge fakes stood in for Chromium and the real merge, which would write downloads/.
      expect(run.fakes.print.calls).toHaveLength(1);
      expect(run.fakes.merge.calls).toHaveLength(1);
      expect([...run.fakes.disk.files.keys()].filter((p) => !p.startsWith("/sandbox/"))).toEqual([]);
    } finally {
      for (const spy of spies) spy.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it("writes nothing into the root it guards", async () => {
    const root = cleanRoot();
    await runSandbox({ seed: 1, root });
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("checkPlanted", () => {
  it("finds no planted case met when the run did nothing", async () => {
    const data = await generateDemoData({ seed: 1 });
    const drive = new FakeInboxDrive();
    const nothing = {
      amazon: { filled: [], proposedCombinations: [] } as unknown as RunOutcomes["amazon"],
      merge: new FakeMerge(),
      file: {
        filed: [],
        waiting: [],
        cash: [],
        personal: [],
        needsYou: [],
        duplicates: [],
        stillWithoutReceipt: [],
      } as unknown as RunOutcomes["file"],
      marks: [],
      cash: {
        missingOnCashTab: [],
        missingOnMonthTabs: [],
        totals: { withdrawnCents: 0, waitingCents: 0, unaccountedCents: 1 },
      } as unknown as RunOutcomes["cash"],
      manifest: { entries: [] },
      sheets: new FakeSheets(),
      drive,
      inboxId: drive.addPath(["Inbox"]),
      status: { months: [], year: null, cash: [] },
      categories: { decisions: [], empty: [] },
      free: [],
    } satisfies RunOutcomes;
    // Casts: only the fields the checks read are given, all empty.
    const cases = checkPlanted(data.planted, nothing);
    expect(cases.filter((c) => c.ok)).toEqual([]);
    expect(cases).toHaveLength(data.planted.length);
  });
});

describe("checkPlanted: unreadable scans", () => {
  const booking = (date: string, amount: string) => ({ date, vendor: "Muster Markt", amount });
  const row = (b: { date: string; vendor: string; amount: string }) => ({
    dateText: b.date,
    vendor: b.vendor,
    amountText: b.amount,
  });
  const unreadable: PlantedCase = {
    id: "unreadable-scan",
    expect: "both are unreadable",
    bank: [booking("23.10.2026", "€28.75"), booking("14.09.2026", "€19.30")],
    documents: ["Scan 0012.pdf", "Scan 0013.pdf"],
    amazonOrders: [],
  };
  const outcomes = (needs: string[], open: typeof unreadable.bank): RunOutcomes => {
    const drive = new FakeInboxDrive();
    // Casts: only the fields the check reads are given.
    return {
      amazon: { filled: [] } as unknown as RunOutcomes["amazon"],
      merge: new FakeMerge(),
      file: {
        filed: [],
        waiting: [],
        cash: [],
        personal: [],
        duplicates: [],
        needsYou: needs.map((driveName) => ({
          kind: "unreadable",
          driveName,
          reading: null,
          candidates: [],
          message: "faint",
        })),
        stillWithoutReceipt: open.map(row),
      } as unknown as RunOutcomes["file"],
      marks: [],
      cash: {} as RunOutcomes["cash"],
      manifest: { entries: [] },
      sheets: new FakeSheets(),
      drive,
      inboxId: drive.addPath(["Inbox"]),
      status: { months: [], year: null, cash: [] },
      categories: { decisions: [], empty: [] },
      free: [],
    };
  };

  it("holds when every planted scan needs you as unreadable and every planted row keeps no receipt", () => {
    const [c] = checkPlanted([unreadable], outcomes(unreadable.documents, unreadable.bank));
    expect(c!.ok).toBe(true);
    expect(c!.got).toContain("Scan 0012.pdf");
    expect(c!.got).toContain("Scan 0013.pdf");
  });

  it("fails when one of them was not unreadable, or one of their rows was filled", () => {
    expect(checkPlanted([unreadable], outcomes(["Scan 0012.pdf"], unreadable.bank))[0]!.ok).toBe(false);
    expect(checkPlanted([unreadable], outcomes(unreadable.documents, unreadable.bank.slice(1)))[0]!.ok).toBe(false);
  });
});

describe("checkPlanted: a Category fill-categories fills (#173)", () => {
  const TAB = "(9) September 2026";
  const booking = { date: "17.09.2026", vendor: "Muster Laden", amount: "€12.34" };
  const filledCase: PlantedCase = {
    id: "category-filled",
    expect: "fill-categories fills it from the vendor's alias",
    bank: [booking],
    documents: [],
    amazonOrders: [],
  };
  const text = (t: string) => ({ text: t, links: [], chipUris: [], numberValue: null });
  const emptyRow = {
    tab: TAB,
    rowIndex: 1,
    date: { year: 2026, month: 9, day: 17 },
    amountCents: 1234,
    vendor: booking.vendor,
    sheetId: 1,
    categoryCol: 3,
    dateText: booking.date,
    amountText: booking.amount,
  };
  // Cast: the check reads only that a booking was paired, not its fields.
  const bankLine = {} as unknown as NonNullable<RunOutcomes["categories"]["decisions"][number]["booking"]>;
  type Decision = RunOutcomes["categories"]["decisions"][number];
  const fill = (more: Partial<Extract<Decision, { status: "fill" }>> = {}): Decision => ({
    status: "fill",
    row: emptyRow,
    category: "Supplies",
    source: "vendor name",
    rule: "alias",
    booking: bankLine,
    ...more,
  });
  const outcomes = (decisions: Decision[], shown: string): RunOutcomes => {
    const drive = new FakeInboxDrive();
    const sheets = new FakeSheets();
    void sheets.addTab(TAB, [
      ["Date", "Vendor", "Amount", "Category"].map(text),
      [booking.date, booking.vendor, booking.amount, shown].map(text),
    ]);
    // Casts: only the fields the check reads are given.
    return {
      amazon: { filled: [] } as unknown as RunOutcomes["amazon"],
      merge: new FakeMerge(),
      file: {} as RunOutcomes["file"],
      marks: [],
      cash: {} as RunOutcomes["cash"],
      manifest: { entries: [] },
      sheets,
      drive,
      inboxId: drive.addPath(["Inbox"]),
      status: { months: [], year: null, cash: [] },
      categories: { decisions, empty: decisions.length > 0 ? [emptyRow] : [] },
      free: [],
    };
  };

  it("holds when the row's Category was empty, is filled from the vendor name with its bank line, and the sheet shows it", () => {
    const [c] = checkPlanted([filledCase], outcomes([fill()], "Supplies"));
    expect(c!.ok).toBe(true);
    expect(c!.got).toContain("Supplies");
    expect(c!.got).toContain("vendor name");
  });

  it("fails when nothing was filled, the row needs you, the source or pairing differ, or the sheet doesn't show it", () => {
    const ok = (decisions: Decision[], shown: string) => checkPlanted([filledCase], outcomes(decisions, shown))[0]!.ok;
    expect(ok([], "")).toBe(false);
    expect(ok([{ status: "needs-you", row: emptyRow, booking: bankLine }], "")).toBe(false);
    expect(ok([fill({ source: "bank" })], "Supplies")).toBe(false);
    expect(ok([fill({ booking: null })], "Supplies")).toBe(false);
    expect(ok([fill()], "")).toBe(false);
  });
});

describe("checkPlanted: Amazon charges with proposals", () => {
  const TAB = "(9) September 2026";
  const ORDER = "305-0000999-0000009";
  const booking = { date: "30.09.2026", vendor: "Amazon", amount: "€30.00" };
  const text = (t: string) => ({ text: t, links: [], chipUris: [], numberValue: null });
  const doc = (id: string, totalCents: number | null) => ({ id, orderId: ORDER, kind: "invoice", totalCents });
  type Group = RunOutcomes["amazon"]["proposedCombinations"][number];
  /** Invoices a and b for the charge, c left over and x unreadable, with `sets` as the options' invoices. */
  const check = (over: { sets?: ReturnType<typeof doc>[][]; leftover?: number; filled?: boolean } = {}) => {
    const row = { amountCents: 3000 };
    const sets = over.sets ?? [[doc("a", 1000), doc("b", 2000)]];
    const leftover = Array.from({ length: over.leftover ?? 1 }, (_, i) => doc(`c${i}`, 300));
    // Casts: only the fields the check reads are given.
    const group = {
      orderIds: [ORDER],
      charges: [{ row }],
      unreadable: [doc("x", null)],
      outcome: { kind: "proposal", options: sets.map((invoices) => ({ charges: [{ row, invoices }], leftover })) },
    } as unknown as Group;
    const drive = new FakeInboxDrive();
    const sheets = new FakeSheets();
    void sheets.addTab(TAB, [
      ["Date", "Vendor", "Amount", "Category"].map(text),
      [booking.date, booking.vendor, booking.amount, ""].map(text),
    ]);
    const line = { row: 2, state: "needs-you", missingReceipt: !over.filled, noCategory: true };
    const outcomes: RunOutcomes = {
      amazon: { filled: [], proposedCombinations: [group] } as unknown as RunOutcomes["amazon"],
      merge: new FakeMerge(),
      file: {} as RunOutcomes["file"],
      marks: [],
      cash: {} as RunOutcomes["cash"],
      manifest: { entries: [] },
      sheets,
      drive,
      inboxId: drive.addPath(["Inbox"]),
      status: { months: [{ tab: TAB, lines: [line] }], year: null } as unknown as RunOutcomes["status"],
      categories: { decisions: [], empty: [] },
      free: [],
    };
    const planted: PlantedCase = {
      id: "invoice-proposal",
      expect: "",
      bank: [booking],
      documents: [],
      amazonOrders: [ORDER],
    };
    return checkPlanted([planted], outcomes)[0]!;
  };

  it("holds when the pair is proposed, the other two are named and the row stays empty", () => {
    expect(check()).toMatchObject({ ok: true, got: expect.stringContaining("1 left over, 1 unreadable") });
  });

  it("fails when the row was filled, the ways or the invoices left over differ, or a way isn't to the cent", () => {
    expect(check({ filled: true }).ok).toBe(false);
    expect(check({ leftover: 0 }).ok).toBe(false);
    expect(check({ sets: [[doc("a", 1000), doc("b", 2001)]] }).ok).toBe(false);
    expect(check({ sets: [[doc("a", 1000), doc("b", 2000)], [doc("d", 3000)]] }).ok).toBe(false);
  });
});

describe("parseSandboxArgs", () => {
  it("takes seed 1 and sandbox-output under the root unless told, and --out from where the command ran", () => {
    expect(parseSandboxArgs([], "/repo", "/here")).toEqual({ seed: 1, out: join("/repo", "sandbox-output") });
    expect(parseSandboxArgs(["--seed", "42", "--out", "runs/a"], "/repo", "/here")).toEqual({
      seed: 42,
      out: resolve("/here", "runs/a"),
    });
  });

  it.each(["-1", "1.5", "x", ""])("refuses the seed %j", (seed) => {
    expect(() => parseSandboxArgs(["--seed", seed], "/repo", "/here")).toThrow(/--seed/);
  });
});

describe("checkPlanted: a currency exchange with a vendor rule and one without (#420)", () => {
  const TAB = "(9) September 2026";
  const booking = { date: "30.09.2026", vendor: "Muster Wechselstube", amount: "€12.34" };
  const planted = (id: PlantedCase["id"]): PlantedCase => ({
    id,
    expect: "",
    bank: [booking],
    documents: [],
    amazonOrders: [],
  });
  const text = (t: string) => ({ text: t, links: [], chipUris: [], numberValue: null });
  type Decision = RunOutcomes["categories"]["decisions"][number];
  const emptyRow = {
    tab: TAB,
    rowIndex: 1,
    date: { year: 2026, month: 9, day: 30 },
    amountCents: 1234,
    vendor: booking.vendor,
    sheetId: 1,
    categoryCol: 3,
    dateText: booking.date,
    amountText: booking.amount,
  };
  // Cast: the check reads only what kind of booking was paired.
  const paired = (kind: string) => ({ kind }) as unknown as NonNullable<Decision["booking"]>;
  const needsYou: Decision = { status: "needs-you", row: emptyRow, booking: paired("currency-exchange") };
  /** The run's outcome for a row the sheet shows with `shown`, and what fill-categories decided, if it was empty. */
  const check = (id: PlantedCase["id"], shown: string, decision?: Decision) => {
    const drive = new FakeInboxDrive();
    const sheets = new FakeSheets();
    void sheets.addTab(TAB, [
      ["Date", "Vendor", "Amount", "Category"].map(text),
      [booking.date, booking.vendor, booking.amount, shown].map(text),
    ]);
    // Casts: only the fields the checks read are given.
    const outcomes: RunOutcomes = {
      amazon: { filled: [] } as unknown as RunOutcomes["amazon"],
      merge: new FakeMerge(),
      file: {} as RunOutcomes["file"],
      marks: [],
      cash: {} as RunOutcomes["cash"],
      manifest: { entries: [] },
      sheets,
      drive,
      inboxId: drive.addPath(["Inbox"]),
      status: {
        months: [{ tab: TAB, lines: [{ row: 2, state: "needs-you", missingReceipt: true, noCategory: shown === "" }] }],
        year: null,
      } as unknown as RunOutcomes["status"],
      categories: { decisions: decision ? [decision] : [], empty: decision ? [emptyRow] : [] },
      free: [],
    };
    return checkPlanted([planted(id)], outcomes)[0]!;
  };

  it("holds with a rule only when the import itself filled the Category", () => {
    expect(check("exchange-with-rule", "Travel")).toMatchObject({ ok: true, got: expect.stringContaining("Travel") });
    expect(check("exchange-with-rule", "").ok).toBe(false);
    const late: Decision = { ...needsYou, status: "fill", category: "Travel", source: "vendor name", rule: "alias" };
    expect(check("exchange-with-rule", "Travel", late).ok).toBe(false);
  });

  it("holds without a rule only when the import and fill-categories both left it blank, paired with its bank line", () => {
    expect(check("exchange-without-rule", "", needsYou).ok).toBe(true);
    expect(check("exchange-without-rule", "PAYMENT").ok).toBe(false);
    expect(check("exchange-without-rule", "", { ...needsYou, booking: null }).ok).toBe(false);
    expect(check("exchange-without-rule", "", { ...needsYou, booking: paired("transfer") }).ok).toBe(false);
  });
});
