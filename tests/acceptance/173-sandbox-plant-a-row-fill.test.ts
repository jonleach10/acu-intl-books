// Acceptance scenarios for #173: the sandbox's demo data plants a row fill-categories fills at seed 1, so step 4's
// log check has a fill to check and can fail. Each scenario drives the whole cycle through runSandbox on the
// in-memory fakes, from a made-up temp root. The demo data is the generator's own: synthetic only.

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LOG_COLUMNS } from "../../src/shared/log/format";
import { LogStore } from "../../src/shared/log/store";
import { generateDemoData } from "../../src/sandbox/demo-data/generate";
import { FakeSpreadsheets } from "../../src/sandbox/fakes/spreadsheets";
import { runSandbox, type SandboxRun } from "../../src/sandbox/run";

// T5 needs a step 4 fill with no log row. The check only ever sees the rows a step logged, so with the flag on,
// the check is handed step 4's rows without its fills' rows: the fill happened, and its log row is gone.
const drop = vi.hoisted(() => ({ fillLogRows: false }));
vi.mock("../../src/sandbox/log-check", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/sandbox/log-check")>();
  const { LOG_COLUMNS: columns } = await import("../../src/shared/log/format");
  const via = columns.indexOf("Via");
  const kind = columns.indexOf("Kind");
  return {
    ...real,
    checkCoverage: (...args: Parameters<typeof real.checkCoverage>) => {
      const [before, after, log, ...rest] = args;
      const kept = drop.fillLogRows
        ? log.filter((r) => !(r[via] === "CLI fill-categories" && !String(r[kind] ?? "").startsWith("run ")))
        : log;
      return real.checkCoverage(before, after, kept, ...rest);
    },
  };
});

// As tests/sandbox-run.test.ts and tests/sandbox-seed1.test.ts: on Windows the Amazon step fills nothing (#78a) and
// the seed 1 pin is POSIX output, so the scenarios that need every planted case or the pin skip there.
const ON_WINDOWS = process.platform === "win32";

const roots: string[] = [];
function cleanRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "acceptance-173-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  drop.fillLogRows = false;
});
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type LogRow = Record<(typeof LOG_COLUMNS)[number], string>;

async function readLog(run: SandboxRun): Promise<LogRow[]> {
  const store = new LogStore(
    {
      drive: await run.ports.openDrive(),
      openSpreadsheet: (id) => run.ports.openSheets({ id, isProduction: false, label: `test tool spreadsheet ${id}` }),
    },
    run.toolSpreadsheetId,
  );
  const rows = (await (await store.find(run.ports.now().getUTCFullYear()))?.read()) ?? [];
  return rows.map((r) => Object.fromEntries(LOG_COLUMNS.map((c, i) => [c, r[i] ?? ""])) as LogRow);
}

/** Step 4's Category fills, as the log records them. */
const categoryFills = (log: LogRow[]): LogRow[] =>
  log.filter((r) => r.Via === "CLI fill-categories" && r.Kind === "cell" && r.Column === "Category");

/** The filled row's Date, Vendor and Amount as the finance sheet shows them after the run. */
function rowOnSheet(run: SandboxRun, tab: string, row: number): { date: string; vendor: string; amount: string } {
  const grid = run.fakes.sheets.tab(tab).grid;
  const header = grid.findIndex((r) => r.some((c) => c.text === "Vendor") && r.some((c) => c.text === "Category"));
  const at = (name: string): string => {
    const col = grid[header]!.findIndex((c) => c.text === name);
    return grid[row - 1]?.[col]?.text ?? "";
  };
  return { date: at("Date"), vendor: at("Vendor"), amount: at("Amount") };
}

const digits = (s: string): string => s.replace(/\D/g, "");

const STEP_4 =
  "At seed 1, step 4 fills at least one Category. Its report's `Log rows` is more than 2, and each filled row is one Change under `CLI fill-categories`, with its log row written before the cell changed.";

let seed1: SandboxRun;
let seed1Log: LogRow[];
/** Where the shared journal stood as each step started, for seed 1. */
const journalAt = new Map<number, number>();
let books: FakeSpreadsheets | undefined;

beforeAll(async () => {
  // Calls through: only to learn which FakeSpreadsheets the run's ports hold, and so its journal of writes.
  const spy = vi.spyOn(FakeSpreadsheets.prototype, "sheet");
  try {
    seed1 = await runSandbox({
      seed: 1,
      root: cleanRoot(),
      onStep: (n) => {
        books = spy.mock.contexts.at(-1) as FakeSpreadsheets | undefined;
        journalAt.set(n, books?.journal.length ?? 0);
      },
    });
  } finally {
    spy.mockRestore();
  }
  seed1Log = await readLog(seed1);
}, 120_000);

describe("#173 acceptance", () => {
  it.skipIf(ON_WINDOWS)(
    "T1: The demo data has a planted case that fill-categories fills at seed 1 (the filled row is a planted case's bank row, empty after the import, and the run reports it came out as planted)",
    async () => {
      const fills = categoryFills(seed1Log);
      expect(fills.length, "Category cells step 4 filled at seed 1").toBeGreaterThan(0);

      const planted = (await generateDemoData({ seed: 1 })).planted;
      for (const fill of fills) {
        // Empty after the import, filled by step 4.
        expect(fill["Old value"]).toBe("");
        expect(fill["New value"]).not.toBe("");

        const row = rowOnSheet(seed1, fill.Tab, Number(fill.Row));
        const owner = planted.find((p) =>
          p.bank.some((b) => b.date === row.date && b.vendor === row.vendor && digits(b.amount) === digits(row.amount)),
        );
        expect(owner, `the planted case holding ${fill.Tab} row ${fill.Row}`).toBeDefined();
        const outcome = seed1.cases.find((c) => c.id === owner!.id);
        expect(outcome?.ok, `${owner!.id} came out as planted`).toBe(true);
        expect(seed1.summary).toMatch(new RegExp(`^\\| ${owner!.id} \\| .* \\| yes \\|$`, "m"));
      }
      expect(seed1.cases.filter((c) => !c.ok)).toEqual([]);
      expect(seed1.ok).toBe(true);
    },
  );

  it(`T2: ${STEP_4} (the fill count, the report's Log rows and the log check's step 4 row)`, () => {
    expect(categoryFills(seed1Log).length).toBeGreaterThanOrEqual(1);
    const logRows = /\| Log rows \| (\d+) \|/.exec(seed1.files["04-fill-categories.md"] ?? "");
    expect(logRows, "04-fill-categories.md gives Log rows").not.toBeNull();
    expect(Number(logRows![1])).toBeGreaterThan(2);
    // The log check saw step 4 change cells, each with its log row.
    expect(seed1.files["14-log.md"]).toMatch(/\| 4 \| Fill categories \| [1-9]\d* \| 0 \| 0 \|/);
  });

  it(`T3: ${STEP_4} (one Change per filled row)`, () => {
    const fills = categoryFills(seed1Log);
    expect(fills.length).toBeGreaterThan(0);
    const changes = new Map<string, LogRow[]>();
    for (const r of seed1Log.filter((r) => r.Via === "CLI fill-categories" && !r.Kind.startsWith("run ")))
      changes.set(r.Change, [...(changes.get(r.Change) ?? []), r]);

    const filledRows = new Set(fills.map((f) => `${f.Tab}#${f.Row}`));
    expect(changes.size).toBe(filledRows.size);
    for (const [change, rows] of changes) {
      expect(change).not.toBe("");
      // One row of the sheet per Change, and that row is one step 4 filled.
      const touched = new Set(rows.map((r) => `${r.Tab}#${r.Row}`));
      expect(touched.size).toBe(1);
      expect(filledRows.has([...touched][0]!)).toBe(true);
    }
  });

  it(`T4: ${STEP_4} (the log row before the cell, in step 4's journal of writes)`, () => {
    const fills = categoryFills(seed1Log);
    expect(fills.length).toBeGreaterThan(0);
    expect(books).toBeDefined();
    const finance = books!.ids().find((id) => books!.sheet(id) === seed1.fakes.sheets);
    expect(finance).toBeDefined();
    const from = journalAt.get(4)!;
    const to = journalAt.get(5)!;
    const step4 = books!.journal.slice(from, to).map((e, i) => ({ i, id: e.id, json: JSON.stringify(e.requests) }));

    for (const fill of fills) {
      const value = JSON.stringify(fill["New value"]).slice(1, -1);
      const logWrite = step4.find((e) => e.id !== finance && e.json.includes(value) && e.json.includes(fill.Change));
      const cellWrite = step4.find((e) => e.id === finance && e.json.includes(value));
      expect(logWrite, `the log row for ${fill.Tab} row ${fill.Row}`).toBeDefined();
      expect(cellWrite, `the Category write for ${fill.Tab} row ${fill.Row}`).toBeDefined();
      expect(logWrite!.i).toBeLessThan(cellWrite!.i);
    }
  });

  it.skipIf(ON_WINDOWS)(
    "T5: The step 4 log check can fail: a test shows that a step 4 fill with no log row fails the run's log check. (step 4's fill rows kept from the check)",
    async () => {
      drop.fillLogRows = true;
      const run = await runSandbox({ seed: 1, root: cleanRoot() });
      const report = run.files["14-log.md"]!;

      expect(report).toMatch(/\| 4 \| Fill categories \| [1-9]\d* \| [1-9]\d* \|/);
      expect(report).not.toContain("All logged: yes.");
      // Every planted case still came out as planted: the log check alone fails the run.
      expect(run.cases.filter((c) => !c.ok)).toEqual([]);
      expect(run.ok).toBe(false);
    },
    120_000,
  );

  it.skipIf(ON_WINDOWS)(
    "T6: Seed 1 is re-recorded, and two runs of seed 1 give byte-identical output. (the pin matches a second run, and the pinned step 4 report has a fill)",
    async () => {
      const again = await runSandbox({ seed: 1, root: cleanRoot() });
      expect(Object.keys(again.files).sort()).toEqual(Object.keys(seed1.files).sort());
      for (const [name, text] of Object.entries(seed1.files)) expect([name, again.files[name]]).toEqual([name, text]);

      const pin = new Map(
        readFileSync(join(import.meta.dirname, "..", "fixtures", "sandbox-seed1.sha256"), "utf8")
          .split("\n")
          .filter((l) => l !== "")
          .map((l) => [l.slice(66), l.slice(0, 64)] as const),
      );
      const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
      expect([...pin.keys()].sort()).toEqual(Object.keys(seed1.files).sort());
      for (const [name, text] of Object.entries(seed1.files)) expect([name, pin.get(name)]).toEqual([name, sha(text)]);
      // The pinned step 4 report is one with a fill in it.
      expect(Number(/\| Log rows \| (\d+) \|/.exec(seed1.files["04-fill-categories.md"]!)?.[1])).toBeGreaterThan(2);
    },
    120_000,
  );
});
