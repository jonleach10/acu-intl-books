// The app's bank import when something goes wrong once it has started: the lock lost to the other Mac, a plan that isn't
// the confirmed one any more, a write that fails or whose answer never comes, a check that can't be read. No row may be
// in twice or left out unsaid, and each sentence must be true. Through the app's HTTP API. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { ImportPreview } from "../src/app/api";
import { IMPORT_FAILED } from "../src/app/server/import-run";
import { stuckView } from "../src/app/server/problems";
import { FakeClock } from "../src/sandbox/fakes/clock";
import { cell, sheetRow } from "../src/sandbox/fakes/sheets";
import { importWhy } from "../src/shared/log/import-why";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { withLog } from "../src/shared/write-path/run";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { type Built, buildApp, events, gate, lockRecord } from "./helpers/app-context";
import {
  ALL,
  booking,
  csv,
  FINANCE_TARGET,
  form,
  NAME,
  OCTOBER,
  record,
  SEPTEMBER,
  SHOP,
  TOOL_TARGET,
  UNKNOWN,
  withCookie,
  type World,
  world,
} from "./helpers/bank-import";
import { demoContext, logRows } from "./helpers/log-rows";

const send = async ({ app }: Pick<Built, "app">, path: string, body: FormData) =>
  app.request(path, { method: "POST", headers: withCookie, body });
const preview = async (w: Pick<Built, "app">, file: string, name = NAME) =>
  (await (await send(w, "/api/import/preview", form(file, name))).json()) as ImportPreview;

/** Starts the import of the file as its preview shows it now, or under a digest from before. */
async function start(w: Pick<Built, "app">, file: string, digest?: string, name = NAME): Promise<string> {
  const shown = await preview(w, file, name);
  const body = form(file, name);
  body.set("digest", digest ?? (shown.state === "ready" ? shown.digest : ""));
  const res = await send(w, "/api/import", body);
  if (res.status !== 202) throw new Error(`${res.status} ${await res.text()}`);
  return ((await res.json()) as { runId: string }).runId;
}
const end = async (w: Pick<Built, "app">, runId: string) => (await events(w.app, runId)).at(-1)!;

const vendors = (w: World, tab = SEPTEMBER) =>
  w.finance
    .tab(tab)
    .grid.slice(1)
    .map((r) => r[1]!.text);
const recordLines = (w: World) =>
  (w.tool.tabs.some((t) => t.title === LEDGER_TAB) ? w.tool : w.finance).tab(LEDGER_TAB).grid.slice(4);
const addingRows = (w: World) => lockRecord(w.fakes).step.startsWith("2 of 3");
const lost = () => Object.assign(new Error(`socket hang up: EXAMPLE SHOP ${NAME}`), { code: "ECONNRESET" });

/** The record in the tool spreadsheet, where go-live puts it. */
async function moveRecord(w: World): Promise<void> {
  w.finance.tabs = w.finance.tabs.filter((t) => t.title !== LEDGER_TAB);
  await w.tool.addTab(LEDGER_TAB, record());
}

/** The next write to the sheet fails: refused by Google, or its answer lost, with the rows in or not. */
function failWrite(w: World, how: "refused" | "taken" | "not taken"): void {
  const batchUpdate = w.finance.batchUpdate.bind(w.finance);
  w.finance.batchUpdate = async (requests) => {
    w.finance.batchUpdate = batchUpdate;
    if (how === "taken") await batchUpdate(requests);
    throw how === "refused" ? Object.assign(new Error("Bad request"), { status: 400 }) : lost();
  };
}

/** The import fails with this sentence, lets go of the lock, and says nothing of the file anywhere. */
async function fails(w: World, sentence: string, file = csv(...ALL)) {
  const done = await end(w, await start(w, file));
  expect(done).toMatchObject({ outcome: "failed", message: expect.stringContaining(sentence) });
  const kept = w.ctx.problems.get(w.ctx.runs.view()!.problemId!);
  expect(JSON.stringify([done, kept, w.served])).not.toMatch(/EXAMPLE|DE00/);
  expect(lockRecord(w.fakes).run).toBe("");
  return done;
}

/** This Mac falls asleep where `arm` puts it, the other one imports the same file eleven minutes later, and this one wakes. */
async function asleepDuring(w: World, file: string, arm: (sleep: () => Promise<void>) => void) {
  const [asleep, awake] = [gate(), gate()];
  let slept = false;
  arm(async () => {
    if (slept || !addingRows(w)) return;
    slept = true;
    asleep.open();
    await awake.opened;
  });
  const ours = await start(w, file);
  await asleep.opened;

  const clock = new FakeClock(new Date(w.fakes.now().getTime() + 11 * 60_000));
  const theirs = { ...w.fakes, clock, now: () => clock.now() };
  const other = buildApp({
    on: { fakes: w.fakes, toolFolder: w.toolFolder },
    ports: () => theirs,
    thisMac: { host: "Other-Mac#ccccdddd", pid: 77, processAlive: () => true },
  });
  expect(await end(other, await start(other, file))).toMatchObject({ outcome: "finished", counts: { imported: 2 } });

  await w.fakes.clock.advance(12 * 60_000);
  awake.open();
  return end(w, ours);
}

describe("a Mac that slept while the other one imported the same file", () => {
  it("adds nothing when it slept before the write", async () => {
    const w = await world();
    const done = await asleepDuring(w, csv(SHOP, UNKNOWN), (sleep) => {
      const readCells = w.finance.readCells.bind(w.finance);
      // The import has read its record by then.
      w.finance.readCells = async (title, range) => {
        if (title === "Template") await sleep();
        return readCells(title, range);
      };
    });
    expect(done).toMatchObject({ outcome: "failed", message: expect.stringContaining(IMPORT_FAILED.lockLost) });
    expect(done.counts).toEqual({ kept: 1 });
    expect(vendors(w)).toEqual(["Typed", "Example Shop", "EXAMPLE UNKNOWN"]);
    expect(recordLines(w)).toHaveLength(2);
  });

  // Nothing can call a write back once Google has it, so the admin has to hear of it.
  it("says that the rows may be in twice when it slept during the write itself", async () => {
    const w = await world();
    const done = await asleepDuring(w, csv(SHOP, UNKNOWN), (sleep) => {
      const batchUpdate = w.finance.batchUpdate.bind(w.finance);
      w.finance.batchUpdate = async (requests) => {
        await sleep();
        return batchUpdate(requests);
      };
    });
    expect(done).toMatchObject({ outcome: "failed", message: expect.stringContaining(IMPORT_FAILED.mayBeTwice) });
    expect(done.counts).toEqual({ kept: 1, imported: 2, months: 1 });
    expect(vendors(w).filter((v) => v === "Example Shop")).toHaveLength(2);
  });
});

describe("just before the write", () => {
  it("a record changed since the check stops it, so no row goes in that the preview didn't show", async () => {
    const w = await world();
    const readCells = w.finance.readCells.bind(w.finance);
    w.finance.readCells = async (title, range) => {
      if (title === LEDGER_TAB && addingRows(w)) w.finance.tab(LEDGER_TAB).grid[0]![1] = cell("01.08.2026");
      return readCells(title, range);
    };
    expect((await fails(w, IMPORT_FAILED.changed)).counts).toEqual({ kept: 1 });
    expect(vendors(w)).toEqual(["Typed"]);
  });

  it("a connection lost while the step plans: it says that no row was added", async () => {
    const w = await world();
    const readCells = w.finance.readCells.bind(w.finance);
    w.finance.readCells = async (title, range) => {
      if (title === "Template" && addingRows(w)) throw lost();
      return readCells(title, range);
    };
    const says = `${PROBLEM_WORDS["google-unreachable"].stuck} ${IMPORT_FAILED.notStarted}`;
    expect((await fails(w, says)).counts).toEqual({ kept: 1 });
    expect(vendors(w)).toEqual(["Typed"]);
  });

  it("a connection lost while the import record is read: it says why and to import again, and that then works", async () => {
    const w = await world();
    await moveRecord(w);
    const readCells = w.tool.readCells.bind(w.tool);
    w.tool.readCells = async (title, range) => {
      if (title === LEDGER_TAB && addingRows(w)) throw lost();
      return readCells(title, range);
    };
    const says = `${PROBLEM_WORDS["google-unreachable"].stuck} ${IMPORT_FAILED.notStarted}`;
    expect((await fails(w, says)).counts).toEqual({ kept: 1 });
    expect(vendors(w)).toEqual(["Typed"]);
    w.tool.readCells = readCells;
    expect(await end(w, await start(w, csv(...ALL)))).toMatchObject({ outcome: "finished", counts: { imported: 4 } });
  });

  it("an import record that makes no sense any more still goes to support", async () => {
    const w = await world();
    await moveRecord(w);
    const readCells = w.tool.readCells.bind(w.tool);
    w.tool.readCells = async (title, range) =>
      title === LEDGER_TAB && addingRows(w) ? [[cell("typed over")]] : readCells(title, range);
    await fails(w, "The import record isn't ready, so nothing can be imported. Call support.");
    expect(vendors(w)).toEqual(["Typed"]);
  });

  it("a file whose rows all went in since the check adds none, and doesn't end as finished", async () => {
    const w = await world();
    const file = csv(SHOP);
    const importedNow = await world();
    await end(importedNow, await start(importedNow, file));
    const readCells = w.finance.readCells.bind(w.finance);
    w.finance.readCells = async (title, range) => {
      if (title === LEDGER_TAB && addingRows(w))
        w.finance.tab(LEDGER_TAB).grid = structuredClone(importedNow.finance.tab(LEDGER_TAB).grid);
      return readCells(title, range);
    };
    await fails(w, IMPORT_FAILED.changed, file);
    expect(vendors(w)).toEqual(["Typed"]);
  });

  it("a Template taken away since the check stops it in the preview's own words", async () => {
    const w = await world();
    const listTabs = w.finance.listTabs.bind(w.finance);
    w.finance.listTabs = async () => (await listTabs()).filter((t) => !(addingRows(w) && t.title === "Template"));
    await fails(w, "The finance sheet isn't ready for an import: It has no Template tab. Call support.");
    expect(vendors(w)).toEqual(["Typed"]);
  });

  it("an import that stopped half-way since the check, which only the log shows, stops it", async () => {
    const w = await world();
    await moveRecord(w);
    const listTabs = w.finance.listTabs.bind(w.finance);
    w.finance.listTabs = async () => {
      if (addingRows(w)) {
        w.finance.listTabs = listTabs;
        const logged = withLog(w.fakes, demoContext(TOOL_TARGET, { via: "app", why: "Import the bank file" }));
        const why = importWhy("DE…0000.csv", new Date("2026-11-02T08:00:00.000Z"));
        const values = ["06.09.2026", "Other", "1"].map((t) => ({ userEnteredValue: { stringValue: t } }));
        const { sheetId } = w.finance.tab(SEPTEMBER);
        const append = { appendCells: { sheetId, rows: [{ values }], fields: "userEnteredValue" } };
        const sheets = await logged.openSheets(FINANCE_TARGET);
        await logged.under(why, why, () => sheets.batchUpdate([append]));
      }
      return listTabs();
    };
    await fails(w, "An earlier import may not have finished, so nothing can be imported. Call support.");
    expect(vendors(w)).toEqual(["Typed", "Other"]);
  });
});

describe("a line typed by hand after the preview", () => {
  it("makes a row a possible duplicate, so the confirmed digest no longer imports it", async () => {
    const w = await world();
    const file = csv(SHOP);
    const before = await preview(w, file);
    if (before.state !== "ready") throw new Error("not ready");
    w.finance.tab(SEPTEMBER).grid.push(sheetRow({ date: "05.09.2026", amount: "€12.50", vendor: "Example Shop" }));
    await expect(start(w, file, before.digest)).rejects.toThrow(/^409 .*may be a duplicate/);
    expect(vendors(w)).toEqual(["Typed", "Example Shop"]);
  });
});

describe("the write of the rows", () => {
  it("refused by Google: none is in, it says so, and the same file can be imported again", async () => {
    const w = await world();
    failWrite(w, "refused");
    expect((await fails(w, IMPORT_FAILED.refused)).counts).toEqual({ kept: 1 });
    expect(vendors(w)).toEqual(["Typed"]);
    expect(await end(w, await start(w, csv(...ALL)))).toMatchObject({ outcome: "finished", counts: { imported: 4 } });
  });

  it.each(["taken", "not taken"] as const)(
    "its answer lost, the rows %s: it says nobody knows, and the preview shows it",
    async (how) => {
      const w = await world();
      failWrite(w, how);
      await fails(w, IMPORT_FAILED.unknown);
      const left = how === "taken" ? 0 : 4;
      expect(await preview(w, csv(...ALL))).toMatchObject({
        state: "ready",
        counts: { new: left, alreadyIn: 4 - left },
      });
    },
  );

  it.each([
    ["refused", IMPORT_FAILED.refusedAndBlocked, 1],
    ["taken", IMPORT_FAILED.unknownAndBlocked, 4],
    ["not taken", IMPORT_FAILED.unknownAndBlocked, 1],
  ] as const)(
    "with the record in the tool spreadsheet, %s: it says to choose the file again, and that shows what is left",
    async (how, sentence, rows) => {
      const w = await world();
      await moveRecord(w);
      failWrite(w, how);
      await fails(w, sentence);
      expect(vendors(w)).toHaveLength(rows);
      expect(await preview(w, csv(...ALL))).toMatchObject({ state: "refused", kind: "earlier-import-unfinished" });
    },
  );

  it("keeps what kind of failure it was for support, and none of its text", async () => {
    const w = await world();
    failWrite(w, "not taken");
    await fails(w, IMPORT_FAILED.unknown);
    expect(w.ctx.problems.get(w.ctx.runs.view()!.problemId!)).toMatchObject({ code: "google-unreachable" });
  });
});

describe("after the rows are in", () => {
  it("a record that can't be written: the rows are counted, and the next import is refused", async () => {
    const w = await world();
    await moveRecord(w);
    w.tool.batchUpdate = () => Promise.reject(lost());
    expect((await fails(w, IMPORT_FAILED.recordUnsure)).counts).toEqual({ kept: 1, imported: 4, months: 2 });
    expect([vendors(w).length, vendors(w, OCTOBER).length]).toEqual([4, 1]);
    expect(await preview(w, csv(...ALL))).toMatchObject({ state: "refused", kind: "earlier-import-unfinished" });
  });

  it("a check that can't be read: it says the rows are in, with their counts", async () => {
    const w = await world();
    const batchUpdate = w.finance.batchUpdate.bind(w.finance);
    const listTabs = w.finance.listTabs.bind(w.finance);
    w.finance.batchUpdate = async (requests) => {
      await batchUpdate(requests);
      w.finance.listTabs = async () => {
        w.finance.listTabs = listTabs;
        throw lost();
      };
    };
    expect((await fails(w, IMPORT_FAILED.unchecked)).counts).toEqual({ kept: 1, imported: 4, months: 2 });
    expect(vendors(w)).toHaveLength(4);
  });

  it("a check that finds something wrong: what it did is kept, and the marks aren't made", async () => {
    const w = await world();
    const batchUpdate = w.finance.batchUpdate.bind(w.finance);
    w.finance.batchUpdate = async (requests) => {
      await batchUpdate(requests);
      w.finance.tab(SEPTEMBER).grid[2]![2] = cell("€99.99");
    };
    expect((await fails(w, IMPORT_FAILED.wrong)).counts).toEqual({ kept: 1, imported: 4, months: 2 });
  });

  it("marks that fail: it says the rows are in and which run does the rest", async () => {
    const w = await world();
    w.finance.throwOnTab = SEPTEMBER;
    expect((await fails(w, IMPORT_FAILED.unmarked)).counts).toMatchObject({ imported: 4, months: 2 });
    const { kept, works } = stuckView(w.ctx.problems.get(w.ctx.runs.view()!.problemId!)!);
    // What to do next is in the message, which nothing here may pull against.
    expect([kept, works]).toEqual(["What the run did is kept: the file in Drive, 4 rows added.", []]);
  });
});

describe("a start that fails", () => {
  it("names neither the file nor its text in the server's log", async () => {
    const w = await world();
    const file = csv(...ALL);
    const shown = await preview(w, file);
    const readCells = w.finance.readCells.bind(w.finance);
    w.finance.readCells = async (title, range) => {
      if (title === "Template") throw lost();
      return readCells(title, range);
    };
    const body = form(file);
    body.set("digest", shown.state === "ready" ? shown.digest : "");
    const res = await send(w, "/api/import", body);
    expect(res.status).toBe(502);
    expect(w.served).toEqual([expect.stringMatching(/^POST \/api\/import: google-unreachable \(problem /)]);
    expect((await res.text()) + w.served.join("\n")).not.toMatch(/EXAMPLE|DE00|\.csv/);
  });
});

describe("the record in the tool spreadsheet", () => {
  it("holds no account number, from the file's name or the bank's text", async () => {
    const w = await world();
    await moveRecord(w);
    const file = csv(booking("05.09.2026", "EXAMPLE CLUB DE00123456781234567890", -900));
    const name = "0012345678_EUR_31-10-2026_0930.csv";
    expect(await end(w, await start(w, file, undefined, name))).toMatchObject({ outcome: "finished" });
    const [line] = recordLines(w);
    const shows = (column: (typeof LEDGER_HEADER)[number]) => line![LEDGER_HEADER.indexOf(column)]!.text;
    expect([shows("Vendor"), shows("Source")]).toEqual(["EXAMPLE CLUB …", "…_EUR_31-10-2026_0930.csv"]);
    expect(JSON.stringify([w.tool.tabs, await logRows(w.fakes, w.toolFolder)])).not.toMatch(/\d{10}/);
  });
});
