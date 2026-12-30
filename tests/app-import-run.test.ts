// Seam 1: POST /api/import through the app's HTTP API, in-process on the fake ports: the run that adds a bank export's
// rows once its preview is confirmed, and marks the ones that need no receipt. Synthetic data only.

import { describe, expect, it } from "vitest";
import type {
  ImportPreview,
  ImportRefused,
  LineDetail,
  MonthsView,
  RulePreview,
  RulesView,
  RunView,
} from "../src/app/api";
import { IMPORT_CHANGED, KEEP_CHANGED } from "../src/app/server/import-run";
import { NOTHING_NEW, NOTHING_TO_ADD } from "../src/app/server/import-preview";
import { NO_DIGEST } from "../src/app/server/routes/import";
import { MAX_FILE_BYTES, NO_FILE } from "../src/app/server/routes/import-preview";
import { bankCsv } from "../src/sandbox/demo-data/bank-csv";
import { cell, type FakeSheets, sheetRow } from "../src/sandbox/fakes/sheets";
import { parseDate } from "../src/shared/dates";
import { SETTINGS_TAB } from "../src/shared/settings";
import type { GapExport } from "../src/tools/gap-export/export";
import { runGapExport } from "../src/tools/gap-export/run";
import { KEEP_FAILED } from "../src/tools/import-bank-statement/keep-export";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { events, gate, get, lockRecord, plantSupportRun, post, readLog } from "./helpers/app-context";
import {
  ACCOUNT,
  ALL,
  booking,
  csv,
  form,
  OCTOBER,
  OLD,
  PENDING,
  record,
  SEPTEMBER,
  SHOP,
  UNKNOWN,
  withCookie,
  type World,
  world,
} from "./helpers/bank-import";
import { linePath } from "./helpers/line-app";
import { logRows } from "./helpers/log-rows";

const send = async (w: World, path: string, body: FormData) =>
  w.app.request(path, { method: "POST", headers: withCookie, body });

async function digestOf(w: World, file: string): Promise<string> {
  const view = (await (await send(w, "/api/import/preview", form(file))).json()) as ImportPreview;
  if (view.state !== "ready") throw new Error(view.message);
  return view.digest;
}

/** Sends the file with the digest of its preview, or with another one. */
async function start(w: World, file: string, digest?: string): Promise<Response> {
  const body = form(file);
  body.set("digest", digest ?? (await digestOf(w, file)));
  return send(w, "/api/import", body);
}

async function importToEnd(w: World, file = csv(...ALL)) {
  const res = await start(w, file);
  if (res.status !== 202) throw new Error(`${res.status} ${await res.text()}`);
  const { runId } = (await res.json()) as { runId: string };
  const all = await events(w.app, runId);
  const view = (await (await get(w.app, "/api/runs/current")).json()) as RunView;
  return {
    done: all.at(-1)!,
    view,
    steps: all.flatMap((e) => (e.type === "step" ? [e.name] : [])),
    lines: all.flatMap((e) => (e.type === "line" ? [e.text] : [])),
  };
}

/** A month's rows: Date, Vendor, Amount, Category, Receipt. */
function rowsIn(sheets: FakeSheets, title: string): string[][] {
  const [header, ...rows] = sheets.tab(title).grid;
  const columns = ["Date", "Vendor", "Amount", "Category", "Receipt"].map((h) =>
    header!.findIndex((c) => c.text === h),
  );
  return rows.map((r) => columns.map((c) => r[c]?.text ?? ""));
}
const recordLines = (sheets: FakeSheets) => sheets.tab(LEDGER_TAB).grid.slice(4);
const TYPED = ["01.09.2026", "Typed", "€3.00", "", ""];
const MASKED = "DE…0000_EUR_31-10-2026_0930.csv";
const keptNames = (w: World) => w.fakes.drive.uploads.map((u) => u.name);

describe("keeping the bank's file", () => {
  it("a file that can't be kept adds no row, and the same file goes in once it can", async () => {
    const w = await world();
    w.fakes.drive.failFolder = "Bank statements";
    const { done, steps } = await importToEnd(w);
    expect(done).toMatchObject({ outcome: "failed", message: expect.stringContaining(KEEP_FAILED.failed) });
    expect(steps).toEqual(["Keeping the file in Bank statements"]);
    expect([rowsIn(w.finance, SEPTEMBER), recordLines(w.finance)]).toEqual([[TYPED], []]);
    expect(lockRecord(w.fakes).run).toBe("");

    w.fakes.drive.failFolder = null;
    expect((await importToEnd(w)).done).toMatchObject({ outcome: "finished", counts: { kept: 1, imported: 4 } });
  });

  it("a file with no new rows is only kept, once; the preview says which it is", async () => {
    const w = await world();
    await importToEnd(w);
    const older = csv(SHOP, UNKNOWN);
    const shown = async () => (await (await send(w, "/api/import/preview", form(older))).json()) as ImportPreview;
    expect(await shown()).toMatchObject({ state: "ready", counts: { new: 0 }, kept: false });

    const before = structuredClone(w.finance.tabs.map((t) => t.grid));
    const { done, steps, lines } = await importToEnd(w, older);
    const message = "The bank file is kept in Bank statements. It had no new rows.";
    expect(done).toMatchObject({ outcome: "finished", counts: { kept: 1 }, message });
    expect(steps).toEqual(["Keeping the file in Bank statements"]);
    expect(lines).toEqual(["Bank statements: DE…0000_EUR_31-10-2026_0930 (2).csv added"]);
    expect(w.finance.tabs.map((t) => t.grid)).toEqual(before);
    expect((await logRows(w.fakes, w.toolFolder)).at(-1)).toMatchObject({ Why: "Kept the file; it had no new rows" });

    expect(await shown()).toMatchObject({ counts: { new: 0 }, kept: true });
    const again = await start(w, older);
    expect([again.status, ((await again.json()) as ImportRefused).error]).toEqual([409, NOTHING_NEW]);
    expect(keptNames(w)).toHaveLength(2);
    // It doesn't look like an import that stopped: the next one goes in.
    expect((await importToEnd(w, csv(booking("03.10.2026", "EXAMPLE SHOP", -100)))).done.outcome).toBe("finished");
  });

  it("a file kept by a try whose rows didn't go in isn't kept twice", async () => {
    const w = await world();
    const batchUpdate = w.finance.batchUpdate.bind(w.finance);
    w.finance.batchUpdate = async () => {
      w.finance.batchUpdate = batchUpdate;
      throw Object.assign(new Error("Bad request"), { status: 400 });
    };
    expect((await importToEnd(w)).done).toMatchObject({ outcome: "failed", counts: { kept: 1 } });
    const { done, lines } = await importToEnd(w);
    expect(done.counts).toMatchObject({ kept: 0, imported: 4 });
    expect(lines[0]).toBe(`Bank statements: This file is already there, as ${MASKED}`);
    expect(keptNames(w)).toEqual([MASKED]);
    expect((await logRows(w.fakes, w.toolFolder)).at(-1)!.Why).toBe(
      "The file was kept before; imported 4 rows into 2 months; marked 1 row",
    );
  });

  it("a file with only pending rows can't be kept, and nothing starts", async () => {
    const w = await world();
    const res = await start(w, csv(PENDING));
    const { preview, error } = (await res.json()) as ImportRefused;
    expect([res.status, error, preview]).toMatchObject([
      409,
      NOTHING_TO_ADD,
      { bookings: null, counts: { new: 0, pending: 1 } },
    ]);
    expect(preview).not.toHaveProperty("kept");
    expect(keptNames(w)).toEqual([]);
  });

  it("two folders of one name stop it with a sentence that says so, also for a file with nothing new", async () => {
    const w = await world();
    await importToEnd(w, csv(SHOP));
    const { drive } = w.fakes;
    const { parentId } = drive.folders.find((f) => f.name === "Bank statements")!;
    await drive.createFolder(parentId, "Bank statements");
    for (const file of [csv(...ALL), csv(OLD, SHOP)]) {
      const { done } = await importToEnd(w, file);
      const message = expect.stringContaining(KEEP_FAILED.twoFolders("Bank statements"));
      expect(done).toMatchObject({ outcome: "failed", message });
    }
    expect(rowsIn(w.finance, SEPTEMBER)).toHaveLength(2);
  });
});

describe("importing the bank's file", () => {
  it("adds the rows and their record in one write, then marks the ones that need no receipt", async () => {
    const w = await world();
    const batches: string[][] = [];
    const batchUpdate = w.finance.batchUpdate.bind(w.finance);
    w.finance.batchUpdate = async (requests) => {
      batches.push(requests.map((r) => Object.keys(r)[0]!));
      return batchUpdate(requests);
    };

    const { done, view, steps, lines } = await importToEnd(w);
    expect(done).toMatchObject({
      outcome: "finished",
      counts: { kept: 1, imported: 4, months: 2, marked: 1 },
      message:
        "Imported 4 rows into September and October. The bank file is kept in Bank statements. Marked 1 row as needing no receipt.",
    });
    expect(view).toMatchObject({ what: "Import the bank file", outcome: "finished", problemId: null });
    expect(steps).toEqual([
      "Keeping the file in Bank statements",
      "Adding the rows",
      "Marking rows that need no receipt",
    ]);
    expect(lines).toEqual([
      `Bank statements: ${MASKED} added`,
      `${SEPTEMBER}: 3 rows added`,
      `${OCTOBER}: 1 row added, in a new tab`,
      `${SEPTEMBER}: 1 row marked`,
      `${OCTOBER}: 0 rows marked`,
    ]);
    expect(rowsIn(w.finance, SEPTEMBER)).toEqual([
      TYPED,
      ["05.09.2026", "Example Shop", "€12.50", "Supplies", ""],
      ["06.09.2026", "EXAMPLE UNKNOWN", "€8.00", "", ""],
      ["30.09.2026", "Example Bank", "€2.50", "Bank Fees", "N/A"],
    ]);
    expect(rowsIn(w.finance, OCTOBER)).toEqual([["02.10.2026", "EXAMPLE PAYER", "€2,318.75", "Other income", ""]]);
    expect(recordLines(w.finance)).toHaveLength(4);
    expect(batches).toHaveLength(1);
    expect(lockRecord(w.fakes).run).toBe("");
  });

  it("is in the log as one change, with the masked file and the record's time, and the record's lines as one row", async () => {
    const w = await world();
    // Time goes on between the file and its rows, and they are one change all the same.
    const upload = w.fakes.drive.upload.bind(w.fakes.drive);
    w.fakes.drive.upload = async (opts) => {
      await w.fakes.clock.advance(5_000);
      return upload(opts);
    };
    await importToEnd(w);
    const { runs } = await readLog(w.fakes, w.toolFolder);
    expect(runs).toHaveLength(1);
    const [imported, ...marks] = runs[0]!.changes;
    const importedAt = recordLines(w.finance)[0]![LEDGER_HEADER.indexOf("Imported at")]!.text;
    expect(imported!.why).toBe(`Imported from the bank export ${MASKED}, Imported at ${importedAt}`);
    expect(imported!.rows.map((r) => r.kind).slice(0, 3)).toEqual(["folder made", "file uploaded", "row added"]);
    expect(marks.map((c) => c.why)).toEqual(["No receipt needed: bank fee"]);
    const rows = await logRows(w.fakes, w.toolFolder);
    expect(rows.filter((r) => r.Tab === LEDGER_TAB).map((r) => r["New value"])).toEqual(["4 lines"]);
    expect(rows.at(-1)).toMatchObject({
      Kind: "run finished",
      Why: "Kept the file; imported 4 rows into 2 months; marked 1 row",
    });
    expect(JSON.stringify(rows)).not.toContain(ACCOUNT.slice(2));
  });

  it("once the record is in the tool spreadsheet, adds the rows first and their record after them", async () => {
    const w = await world();
    w.finance.tabs = w.finance.tabs.filter((t) => t.title !== LEDGER_TAB);
    await w.tool.addTab(LEDGER_TAB, record());
    const order: string[] = [];
    for (const [name, sheets] of [
      ["rows", w.finance],
      ["record", w.tool],
    ] as const) {
      const batchUpdate = sheets.batchUpdate.bind(sheets);
      sheets.batchUpdate = async (requests) => {
        order.push(name);
        return batchUpdate(requests);
      };
    }
    expect((await importToEnd(w)).done).toMatchObject({ outcome: "finished", counts: { imported: 4 } });
    expect(order).toEqual(["rows", "record"]);
    expect(recordLines(w.tool)).toHaveLength(4);
    expect(w.finance.tabs.map((t) => t.title)).not.toContain(LEDGER_TAB);
    // And the next import goes by it.
    const again = await start(w, csv(...ALL));
    const { error } = (await again.json()) as ImportRefused;
    expect([again.status, error]).toEqual([409, expect.stringContaining(NOTHING_TO_ADD)]);
  });

  it("adds only an overlapping file's new rows, and marks only the months it touched", async () => {
    const w = await world();
    await importToEnd(w, csv(SHOP, UNKNOWN));
    const { grid } = w.finance.tab(SEPTEMBER);
    grid.push(sheetRow({ date: "08.09.2026", amount: "€1.00", vendor: "Typed fee", category: "Bank Fees" }));
    const { done } = await importToEnd(w, csv(SHOP, UNKNOWN, booking("02.10.2026", "EXAMPLE PAYER", 100)));
    expect(done).toMatchObject({
      counts: { kept: 1, imported: 1, months: 1, marked: 0 },
      message: "Imported 1 row into October. The bank file is kept in Bank statements.",
    });
    expect(rowsIn(w.finance, SEPTEMBER)).toHaveLength(4);
    expect(rowsIn(w.finance, SEPTEMBER).at(-1)!.at(-1)).toBe("");
    expect(rowsIn(w.finance, OCTOBER)).toHaveLength(1);
  });

  it("rows deleted since don't come in again, and the preview says so and whom to call", async () => {
    const w = await world();
    const file = csv(SHOP, UNKNOWN);
    await importToEnd(w, file);
    const { grid } = w.finance.tab(SEPTEMBER);
    grid.splice(grid.findIndex((r) => r.some((c) => c.text === "Example Shop")));
    expect(rowsIn(w.finance, SEPTEMBER)).toEqual([TYPED]);

    const shown = async (text: string) =>
      (await (await send(w, "/api/import/preview", form(text))).json()) as Extract<ImportPreview, { state: "ready" }>;
    const again = await shown(file);
    expect(again.counts).toEqual({ new: 0, alreadyIn: 2, pending: 0, beforeStart: 0 });
    expect(again.nothing).not.toContain("in the sheet");
    expect(again.nothing).toBe(
      "Every row in this file was imported before. A row deleted from the finance sheet since then doesn't come in again: If one is missing, call support.",
    );
    // The same with a row left out for another reason, and with nothing imported before there is nothing to say of it.
    expect((await shown(csv(SHOP, UNKNOWN, PENDING))).nothing).toBe(
      "This file has no new rows to add. A row deleted from the finance sheet since then doesn't come in again: If one is missing, call support.",
    );
    expect((await shown(csv(PENDING))).nothing).toBe(NOTHING_TO_ADD);
    expect((await start(w, file)).status).toBe(409);
    expect(rowsIn(w.finance, SEPTEMBER)).toEqual([TYPED]);
  });

  it("stopped before the marks, leaves the rows in, and Mark Rows finishes the job", async () => {
    const w = await world();
    const [writing, go] = [gate(), gate()];
    const batchUpdate = w.finance.batchUpdate.bind(w.finance);
    w.finance.batchUpdate = async (requests) => {
      writing.open();
      await go.opened;
      return batchUpdate(requests);
    };
    const { runId } = (await (await start(w, csv(...ALL))).json()) as { runId: string };
    await writing.opened;
    expect((await post(w.app, `/api/runs/${runId}/stop`)).status).toBe(202);
    go.open();
    expect((await events(w.app, runId)).at(-1)).toMatchObject({ outcome: "stopped", counts: { imported: 4 } });
    expect(rowsIn(w.finance, SEPTEMBER).at(-1)!.at(-1)).toBe("");

    const marking = (await (await post(w.app, "/api/runs", { kind: "mark-no-receipt" })).json()) as { runId: string };
    expect((await events(w.app, marking.runId)).at(-1)).toMatchObject({ counts: { marked: 1 } });
  });
});

describe("a payment in, once it is imported", () => {
  const rulesFor = async (w: World, date: string, cents: number) => {
    const on = { type: "row", tab: OCTOBER, date: parseDate(date), cents, place: 1 } as const;
    return ((await (await get(w.app, linePath(on))).json()) as LineDetail).rules!.category;
  };
  /** How many bank lines saving the rule again, under a tidied name, would fill. */
  const filledBy = async (w: World, bankText: string) => {
    const { vendors } = (await (await get(w.app, "/api/rules")).json()) as Extract<RulesView, { state: "ready" }>;
    const { id, shows } = vendors.find((r) => r.shows["Bank text starts with"] === bankText)!;
    const change = { do: "edit", tab: "Vendors", rule: { id, shows }, fields: { Vendor: `${shows.Vendor} Ltd` } };
    return ((await (await post(w.app, "/api/rules/preview", change)).json()) as RulePreview).lines;
  };
  const missingIn = async (w: World, name: string) => {
    const { months } = (await (await get(w.app, "/api/months")).json()) as MonthsView;
    return months.find((m) => m.name === name)!.missingAmount;
  };
  const exchange = (cents: number) => ({
    ...booking("11.10.2026", "EXAMPLE BANK", cents),
    type: "Foreign currencies & precious metals",
  });

  it("is offered no Category for payments out, and a payment out to the same vendor is", async () => {
    const w = await world();
    await importToEnd(
      w,
      csv(booking("10.10.2026", "EXAMPLE SHOP", 2000), booking("12.10.2026", "EXAMPLE SHOP", -3000)),
    );
    // The import gives the payment out its Category, so the offer shows only once that is cleared.
    for (const row of w.finance.tab(OCTOBER).grid.slice(1)) row[3] = cell("");
    expect([await rulesFor(w, "10.10.2026", 2000), await rulesFor(w, "12.10.2026", 3000)]).toEqual(["", "Supplies"]);
  });

  it("isn't filled when the vendor's rule is saved, though the import left its Category blank", async () => {
    const w = await world();
    await importToEnd(w, csv(exchange(5000)));
    expect(rowsIn(w.finance, OCTOBER)).toEqual([["11.10.2026", "Example Bank", "€50.00", "", ""]]);
    expect(await filledBy(w, "EXAMPLE BANK")).toBe(0);
  });

  it("isn't in the missing total, which holds payments out", async () => {
    const w = await world();
    await importToEnd(w);
    expect([await missingIn(w, "October 2026"), await missingIn(w, "September 2026")]).toEqual(["€0.00", "€23.50"]);
  });

  /** Moves the record to the tool spreadsheet, as its copy and support's clearing up leave it. */
  async function moveRecord(w: World) {
    await w.tool.addTab(LEDGER_TAB, w.finance.tab(LEDGER_TAB).grid);
    w.finance.tabs = w.finance.tabs.filter((t) => t.title !== LEDGER_TAB);
    // The app knows the tool spreadsheet's tabs from its last read of Settings.
    await w.ctx.settings.read({ fresh: true });
  }

  it("leaves the app and gap-export with the same missing amount for the month, wherever the record is", async () => {
    const w = await world();
    await importToEnd(w, csv(booking("10.10.2026", "EXAMPLE SHOP", -2000), booking("11.10.2026", "EXAMPLE SHOP", 500)));
    w.finance
      .tab(OCTOBER)
      .grid.push(
        sheetRow({ date: "12.10.2026", amount: "€7.00", vendor: "Typed", category: "PAYMENT" }),
        sheetRow({ date: "13.10.2026", amount: "€8.00", vendor: "Typed", category: "refund" }),
        sheetRow({ date: "14.10.2026", amount: "+€9.00", vendor: "Typed", category: "Supplies" }),
        sheetRow({ date: "15.10.2026", amount: "€1.50", vendor: "Typed", category: "Supplies" }),
      );
    const exported = async () => {
      let data: GapExport | null = null;
      const ports = {
        sheets: w.finance,
        openTool: async () => w.tool,
        readText: () => JSON.stringify({ kinds: {}, groups: [] }),
        listDir: () => [],
        write: (_out: string, _planner: string, written: GapExport) => void (data = written),
        log: () => {},
        now: () => w.fakes.now(),
      };
      await runGapExport(ports, { gapsPath: "/demo/planner/gaps.json", plansDir: "/demo/plans", outDir: "/demo/out" });
      return data!.months.find((m) => m.monthName === "October")!.missingAmount;
    };
    for (const move of [async () => {}, () => moveRecord(w)]) {
      await move();
      expect([await missingIn(w, "October 2026"), await exported()]).toEqual(["€21.50", 21.5]);
    }
  });

  it("is told the same once the record is in the tool spreadsheet", async () => {
    const w = await world();
    await importToEnd(w, csv(booking("10.10.2026", "EXAMPLE SHOP", 2000), exchange(5000)));
    await moveRecord(w);
    expect([
      await rulesFor(w, "10.10.2026", 2000),
      await filledBy(w, "EXAMPLE BANK"),
      await missingIn(w, "October 2026"),
    ]).toEqual(["", 0, "€0.00"]);
  });

  it("is told by the record of a vendor whose name held a bank identifier, which the tool spreadsheet's lacks", async () => {
    const w = await world({
      rules: {
        Vendors: [{ "Bank text starts with": "EXAMPLE CLUB", Vendor: "Example Club", Category: "Supplies" }],
      },
    });
    await importToEnd(w, csv(booking("10.10.2026", "EXAMPLE CLUB 12345678", -2000)));
    const [line] = w.finance.tab(OCTOBER).grid.slice(1);
    line![1] = cell("EXAMPLE CLUB 12345678");
    line![3] = cell("");
    recordLines(w.finance)[0]![3] = cell("EXAMPLE CLUB …");
    await moveRecord(w);
    expect(await rulesFor(w, "10.10.2026", 2000)).toBe("Supplies");
  });

  it("goes by the record wherever the line stands on its tab, and offers nothing once its vendor was changed", async () => {
    const w = await world();
    await importToEnd(w, csv(booking("10.10.2026", "EXAMPLE SHOP", -2000)));
    const { grid } = w.finance.tab(OCTOBER);
    grid[1]![3] = cell("");
    grid.splice(1, 0, sheetRow({ date: "01.10.2026", amount: "€3.00", vendor: "Typed" }));
    expect(await rulesFor(w, "10.10.2026", 2000)).toBe("Supplies");
    grid[2]![1] = cell("Example Shop Ltd");
    expect(await rulesFor(w, "10.10.2026", 2000)).toBe("");
  });

  it("is offered nothing when the record has a payment in and one out that are alike", async () => {
    const w = await world();
    await importToEnd(
      w,
      csv(booking("10.10.2026", "EXAMPLE SHOP", 2000), booking("10.10.2026", "EXAMPLE SHOP", -2000)),
    );
    expect(await rulesFor(w, "10.10.2026", 2000)).toBe("");
  });

  it("still gives the months when the tool spreadsheet's record can't be read, and tells support", async () => {
    const w = await world();
    await importToEnd(w);
    await moveRecord(w);
    w.tool.onRead = (title) => {
      if (title === LEDGER_TAB) throw new Error("Sheets is down");
    };
    expect(await missingIn(w, "October 2026")).toBe("€2,318.75");
    expect(w.served.at(-1)).toMatch(/^GET \/api\/months: the import record: Error/);
  });
});

describe("an import that is still in its check", () => {
  it("is told by the lock as this app's own that is starting, and can be followed once its check is done", async () => {
    const w = await world();
    const file = csv(...ALL);
    const digest = await digestOf(w, file);
    const [reached, go] = [gate(), gate()];
    const readCells = w.finance.readCells.bind(w.finance);
    w.finance.readCells = async (title, range) => {
      if (title === "Template") {
        reached.open();
        await go.opened;
      }
      return readCells(title, range);
    };
    const seen = async () => [
      await (await get(w.app, "/api/lock")).json(),
      await (await get(w.app, "/api/runs/current")).json(),
    ];
    const starting = start(w, file, digest);
    await reached.opened;
    expect(await seen()).toMatchObject([{ state: "held", ours: true, starting: "import-bank-file" }, null]);

    go.open();
    const { runId } = (await (await starting).json()) as { runId: string };
    await events(w.app, runId);
    expect(await seen()).toMatchObject([{ state: "free" }, { runId, state: "done" }]);
  });

  it("isn't told of another Mac's run, which a start here is waiting to be refused for", async () => {
    const w = await world();
    const digest = await digestOf(w, csv(SHOP));
    plantSupportRun(w.fakes);
    const [refusedStart, lock] = await Promise.all([start(w, csv(SHOP), digest), get(w.app, "/api/lock")]);
    expect(refusedStart.status).toBe(409);
    expect(await lock.json()).not.toHaveProperty("starting");
  });
});

describe("what isn't imported", () => {
  /** Sends the file, and checks that no row, record, log or lock is left behind. */
  async function refused(w: World, file: string, digest?: string) {
    const before = structuredClone(w.finance.tabs.map((t) => t.grid));
    const res = await start(w, file, digest);
    const body = (await res.json()) as ImportRefused;
    expect(w.finance.tabs.map((t) => t.grid)).toEqual(before);
    expect(await logRows(w.fakes, w.toolFolder)).toEqual([]);
    expect(lockRecord(w.fakes).run).toBe("");
    expect(w.served).toEqual(["POST /api/import: refused by the import's check (409)"]);
    expect(JSON.stringify(body)).not.toContain(ACCOUNT.slice(2));
    return { status: res.status, body };
  }

  it("a file whose rows aren't the previewed ones any more: the new preview comes back", async () => {
    const w = await world();
    const file = csv(...ALL);
    const digest = await digestOf(w, file);
    w.tool.tab("Vendors").grid[1]![1] = cell("Example Store");
    const { status, body } = await refused(w, file, digest);
    expect([status, body.error]).toEqual([409, IMPORT_CHANGED]);
    expect(body.preview).toMatchObject({ state: "ready", rows: [{ vendor: "Example Store" }, {}, {}, {}] });
    expect(body.preview).not.toMatchObject({ digest });
  });

  it("a file with nothing new under an old digest: it says only that the sheet changed", async () => {
    const { body } = await refused(await world(), csv(OLD), "an older digest");
    expect(body).toMatchObject({ error: KEEP_CHANGED, preview: { counts: { new: 0 }, kept: false } });
  });

  it("another file under the first one's digest", async () => {
    const w = await world();
    const digest = await digestOf(w, csv(...ALL));
    expect((await refused(w, csv(SHOP), digest)).body.error).toBe(IMPORT_CHANGED);
  });

  it("another account's file, with the preview's own refusal", async () => {
    const { status, body } = await refused(await world(), bankCsv("DE00123456780000004321", ALL), "any");
    expect(status).toBe(409);
    expect(body.preview).toMatchObject({ state: "refused", kind: "other-account", message: body.error });
  });

  it("a request with no file or no digest, and a file over 5 MB", async () => {
    const w = await world();
    const answer = async (body: FormData) => {
      const res = await send(w, "/api/import", body);
      return [res.status, await res.json()];
    };
    expect(await answer(new FormData())).toEqual([400, { error: NO_FILE }]);
    expect(await answer(form(csv(SHOP)))).toEqual([400, { error: NO_DIGEST }]);
    const [status, body] = await answer(form(new Uint8Array(MAX_FILE_BYTES + 1)));
    expect([status, body]).toMatchObject([409, { preview: { state: "refused", kind: "too-big" } }]);
    expect(await logRows(w.fakes, w.toolFolder)).toEqual([]);
  });

  it("anything while a run is going, or while Settings need fixing", async () => {
    const w = await world();
    const digest = await digestOf(w, csv(...ALL));
    plantSupportRun(w.fakes);
    const held = await start(w, csv(...ALL), digest);
    expect([held.status, await held.json()]).toEqual([
      409,
      { error: expect.stringMatching(/ Try again when it finishes\.$/) },
    ]);

    const broken = await world();
    broken.tool.tab(SETTINGS_TAB).grid.find((r) => r[0]!.text === "Signer")![1] = cell("");
    expect((await start(broken, csv(...ALL), digest)).status).toBe(422);
    for (const { finance } of [w, broken]) expect(rowsIn(finance, SEPTEMBER)).toEqual([TYPED]);
  });
});
