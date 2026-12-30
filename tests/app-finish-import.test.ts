// Finish the last import by its two addresses, and that nothing else reaches its write. What it finishes and what it
// refuses is import-finish.test.ts's. Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FinishPreview, ImportPreview } from "../src/app/api";
import {
  CANT_FINISH,
  FINISH_CHANGED,
  FINISH_FAILED,
  FINISH_UNREAD,
  finishPreview,
  NOTHING_TO_FINISH,
} from "../src/app/server/finish-import-run";
import { IMPORT_FAILED } from "../src/app/server/import-run";
import { NO_FINISH_DIGEST } from "../src/app/server/routes/finish-import";
import { cell, type FakeSheets, sheetRow } from "../src/sandbox/fakes/sheets";
import { AuthError } from "../src/shared/google-errors";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { events, get, lockRecord, readLog } from "./helpers/app-context";
import {
  ACCOUNT,
  ALL,
  csv,
  form,
  OCTOBER,
  record,
  SEPTEMBER,
  SHOP,
  UNKNOWN,
  withCookie,
  type World,
  world,
} from "./helpers/bank-import";
import { logRows } from "./helpers/log-rows";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const MASKED = "DE…0000_EUR_31-10-2026_0930.csv";

const down = () => Object.assign(new Error(`socket hang up: EXAMPLE SHOP ${ACCOUNT}`), { code: "ECONNRESET" });

const UNREAD = `${PROBLEM_WORDS["google-unreachable"].stuck} ${FINISH_UNREAD}`;

/** An app whose record is in the tool spreadsheet, with no line typed by hand. */
async function ready(): Promise<World> {
  const w = await world();
  w.finance.tab(SEPTEMBER).grid.splice(1);
  w.finance.tabs = w.finance.tabs.filter((t) => t.title !== LEDGER_TAB);
  await w.tool.addTab(LEDGER_TAB, record());
  return w;
}

/** The next batch to that spreadsheet fails, and never landed. */
function failOnce(sheets: World["tool"]): void {
  const batchUpdate = sheets.batchUpdate.bind(sheets);
  sheets.batchUpdate = async () => {
    sheets.batchUpdate = batchUpdate;
    throw down();
  };
}

const send = async (w: World, path: string, body: FormData) =>
  w.app.request(path, { method: "POST", headers: withCookie, body });
const previewImport = async (w: World, file: string) =>
  (await (await send(w, "/api/import/preview", form(file))).json()) as ImportPreview;

async function importFile(w: World, file = csv(...ALL)) {
  const shown = await previewImport(w, file);
  const body = form(file);
  body.set("digest", shown.state === "ready" ? shown.digest : "");
  const res = await send(w, "/api/import", body);
  if (res.status !== 202) return { refused: ((await res.json()) as { error: string }).error };
  return (await events(w.app, ((await res.json()) as { runId: string }).runId)).at(-1)!;
}

async function deps(w: World) {
  const { program } = await w.ctx.settings.read({ fresh: true });
  return w.ctx.runDeps(program);
}
const looked = (w: World) => get(w.app, "/api/import/unfinished");
async function preview(w: World): Promise<FinishPreview> {
  const res = await looked(w);
  if (res.status !== 200) throw new Error(`${res.status} ${await res.text()}`);
  return (await res.json()) as FinishPreview;
}
const digestOf = (shown: FinishPreview) => (shown.state === "ready" ? shown.digest : "");

const sendFinish = (w: World, body: unknown) =>
  w.app.request("/api/import/finish", {
    method: "POST",
    headers: { ...withCookie, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

async function finish(w: World, digest?: string) {
  const res = await sendFinish(w, { digest: digest ?? digestOf(await preview(w)) });
  const body = (await res.json()) as { runId: string; error?: string; preview?: FinishPreview };
  if (res.status !== 202) return { status: res.status, body, all: [], done: null };
  const all = await events(w.app, body.runId);
  return { status: res.status, body, all, done: all.at(-1)! };
}
const lines = (all: { type: string; text?: unknown }[]) => all.flatMap((e) => (e.type === "line" ? [e.text] : []));
const recordLines = (w: World) => w.tool.tab(LEDGER_TAB).grid.slice(4);
const months = (w: World) => [SEPTEMBER, OCTOBER].map((t) => w.finance.tabs.find((x) => x.title === t)?.grid.length);

describe("Finish the last import", () => {
  it("adds the record lines of rows that are in, and the file can be imported again", async () => {
    const w = await ready();
    failOnce(w.tool);
    expect(await importFile(w)).toMatchObject({ outcome: "failed", counts: { imported: 4 } });
    expect(await previewImport(w, csv(...ALL))).toMatchObject({ state: "refused", kind: "earlier-import-unfinished" });

    const sheet = structuredClone(w.finance.tabs);
    expect(await preview(w)).toMatchObject({
      state: "ready",
      imports: [
        {
          file: MASKED,
          date: "02.11.2026",
          months: [
            {
              name: "September 2026",
              rows: 3,
              importAgain: false,
              toImport: [],
              effect: "Its 3 rows are in the sheet. Finishing adds them to the import record.",
            },
            {
              name: "October 2026",
              rows: 1,
              importAgain: false,
              effect: "Its row is in the sheet. Finishing adds it to the import record.",
            },
          ],
        },
      ],
    });
    const { all, done } = await finish(w);
    expect(done).toMatchObject({ outcome: "finished", counts: { recorded: 4 } });
    expect(all.flatMap((e) => (e.type === "step" ? [e.name] : []))).toEqual([
      "Finishing the last import",
      "Checking the import record",
    ]);
    expect(lines(all)).toEqual([
      `${SEPTEMBER}: Its 3 rows are in the sheet, and were added to the import record.`,
      `${OCTOBER}: Its row is in the sheet, and was added to the import record.`,
    ]);
    expect(w.finance.tabs).toEqual(sheet);
    expect(recordLines(w)).toHaveLength(4);
    expect(lockRecord(w.fakes).run).toBe("");
    expect((await logRows(w.fakes, w.toolFolder)).at(-1)).toMatchObject({
      Kind: "run finished",
      Why: "Added 4 rows to the import record",
    });

    expect(await preview(w)).toEqual({ state: "nothing", message: NOTHING_TO_FINISH });
    expect(await previewImport(w, csv(...ALL))).toMatchObject({ state: "ready", counts: { new: 0, alreadyIn: 4 } });
    expect(JSON.stringify([all, await logRows(w.fakes, w.toolFolder)])).not.toMatch(/DE00/);
  });

  it("lets go of rows that never landed, and importing the file again adds them", async () => {
    const w = await ready();
    failOnce(w.finance);
    expect(await importFile(w)).toMatchObject({ outcome: "failed", counts: { kept: 1 } });
    expect(months(w)).toEqual([1, undefined]);
    // What to look for in the sheet before the file is imported again.
    expect(await preview(w)).toMatchObject({
      imports: [
        {
          months: [
            {
              importAgain: true,
              toImport: [
                { date: "05.09.2026", amount: "€12.50" },
                { date: "06.09.2026", amount: "€8.00" },
                { date: "30.09.2026", amount: "€2.50" },
              ],
            },
            { importAgain: true, toImport: [{ date: "02.10.2026", amount: "€2,318.75" }] },
          ],
        },
      ],
    });

    const { all, done } = await finish(w);
    expect(done).toMatchObject({ outcome: "finished", counts: { importAgain: 4 } });
    expect(lines(all)).toEqual([
      `${SEPTEMBER}: None of its 3 rows reached the sheet. Import the file again to add them.`,
      `${OCTOBER}: Its row never reached the sheet. Import the file again to add it.`,
    ]);
    expect([months(w), recordLines(w)]).toEqual([[1, undefined], []]);
    expect((await logRows(w.fakes, w.toolFolder)).at(-1)!.Why).toBe(
      "4 rows never reached the sheet: import the file again",
    );
    const { runs } = await readLog(w.fakes, w.toolFolder);
    expect(runs.at(-1)).toMatchObject({ isUndo: false, stopped: false });

    expect(await importFile(w)).toMatchObject({ outcome: "finished", counts: { kept: 0, imported: 4 } });
    expect([months(w), recordLines(w).length]).toEqual([[4, 2], 4]);
  });

  it("shows on the Runs screen by what it did, and can't be undone", async () => {
    const w = await ready();
    failOnce(w.tool);
    await importFile(w, csv(SHOP));
    const id = (await finish(w)).body.runId;
    const shown = await (await get(w.app, `/api/log/runs/${id}`)).json();
    expect(JSON.stringify(shown)).toContain("Finished a stopped import");
    expect(JSON.stringify(shown)).not.toContain(MASKED);
    expect(await (await get(w.app, "/api/undo/last-run")).json()).toMatchObject({
      confirm: null,
      nothing: "A bank import can't be undone yet. Call support.",
    });
  });
});

describe("what it doesn't finish", () => {
  /** Refused with this sentence and a new preview, with nothing written or logged and the lock free. */
  async function refused(w: World, digest: string, error: string) {
    const [before, log] = [
      structuredClone([w.finance.tabs, w.tool.tab(LEDGER_TAB)]),
      await logRows(w.fakes, w.toolFolder),
    ];
    const now = await preview(w);
    expect(await finish(w, digest)).toMatchObject({ status: 409, body: { error, preview: now } });
    expect([w.finance.tabs, w.tool.tab(LEDGER_TAB)]).toEqual(before);
    expect(await logRows(w.fakes, w.toolFolder)).toEqual(log);
    expect(lockRecord(w.fakes).run).toBe("");
  }

  it("anything when every import is finished", async () => {
    const w = await ready();
    await importFile(w);
    await refused(w, "", NOTHING_TO_FINISH);
  });

  it("an import that changed since its preview, or that it can't tell about", async () => {
    const w = await ready();
    failOnce(w.tool);
    await importFile(w);
    const digest = digestOf(await preview(w));
    await refused(w, "another", FINISH_CHANGED);
    w.finance.tab(SEPTEMBER).grid[2]![2] = cell("€99.00");
    // Support is told where to look and how much, and no log gets a row's values.
    const unsure = `${CANT_FINISH["rows-unsure"]} Rows to look for: 3 in September 2026 and 1 in October 2026.`;
    expect(await preview(w)).toEqual({ state: "refused", message: unsure });
    await refused(w, digest, unsure);
    expect(JSON.stringify(w.served)).not.toMatch(/€|EXAMPLE|DE00/);
  });

  it("an import whose file was changed in Drive since: it says so, and writes nothing", async () => {
    const w = await ready();
    failOnce(w.tool);
    await importFile(w);
    const digest = digestOf(await preview(w));
    const kept = w.fakes.drive.files.find((f) => f.id === w.fakes.drive.uploads[0]!.id)!;
    kept.modifiedTime = "2026-11-03T00:00:00.000Z";
    expect(await preview(w)).toEqual({ state: "refused", message: CANT_FINISH["file-changed"] });
    await refused(w, digest, CANT_FINISH["file-changed"]);
  });

  it("an import that may still be going: the preview names the run", async () => {
    const w = await ready();
    const { program, unlogged: ports, targets } = await deps(w);
    const going = () => finishPreview({ ports, program, targets: targets() }, async () => "A run is going.");
    expect(await going()).toMatchObject({ state: "nothing" });
    failOnce(w.tool);
    await importFile(w);
    expect(await going()).toEqual({ state: "going", message: "A run is going." });
  });

  it("anything without a digest, or while the sheet can't be read, with nothing of the error's text told", async () => {
    const w = await ready();
    failOnce(w.tool);
    await importFile(w);
    for (const body of [{}, { digest: 1 }, null]) {
      const res = await sendFinish(w, body);
      expect([res.status, await res.json()]).toEqual([400, { error: NO_FINISH_DIGEST }]);
    }
    const { readCells } = w.finance;
    w.finance.readCells = () => Promise.reject(down());
    const res = await looked(w);
    const told = await res.json();
    expect([res.status, told]).toEqual([502, { error: UNREAD, problemId: expect.any(String) }]);
    expect(JSON.stringify([told, w.served])).not.toMatch(/EXAMPLE|DE00/);
    w.finance.readCells = readCells;
    expect(await preview(w)).toMatchObject({ state: "ready" });
  });

  it("anything while the import record can't be read: it says why and to try again, and then finishes", async () => {
    const w = await ready();
    failOnce(w.tool);
    await importFile(w);
    const digest = digestOf(await preview(w));
    const unread = { error: UNREAD, problemId: expect.any(String) as string };

    // The record itself, and a finance sheet, which is looked at for an old one.
    const readCells = w.tool.readCells.bind(w.tool);
    w.tool.readCells = async (title, range) =>
      title === LEDGER_TAB ? Promise.reject(down()) : readCells(title, range);
    const res = await looked(w);
    expect([res.status, await res.json()]).toEqual([502, unread]);
    expect(await finish(w, digest)).toMatchObject({ status: 502, body: unread });
    expect(lockRecord(w.fakes).run).toBe("");
    w.tool.readCells = readCells;

    const listTabs = w.finance.listTabs.bind(w.finance);
    w.finance.listTabs = () => Promise.reject(down());
    const again = await looked(w);
    expect([again.status, await again.json()]).toEqual([502, unread]);
    w.finance.listTabs = listTabs;

    expect(JSON.stringify(w.served)).not.toMatch(/EXAMPLE|DE00/);
    expect((await finish(w, digest)).done).toMatchObject({ outcome: "finished", counts: { recorded: 4 } });
  });

  it("anything while the import record makes no sense: that still goes to support", async () => {
    const w = await ready();
    failOnce(w.tool);
    await importFile(w);
    w.tool.tab(LEDGER_TAB).grid = [[cell("typed over")]];
    expect(await preview(w)).toEqual({ state: "refused", message: CANT_FINISH["record-not-ready"] });
  });

  it("an import whose vendor rules need fixing, when one of them gave a vendor; without a rule for it, it is finished", async () => {
    const finished = async (file: string) => {
      const w = await ready();
      failOnce(w.tool);
      await importFile(w, file);
      w.tool.tabs = w.tool.tabs.filter((t) => t.title !== "Vendors");
      return preview(w);
    };
    expect(await finished(csv(SHOP))).toEqual({ state: "refused", message: CANT_FINISH["file-differs"] });
    expect(await finished(csv(UNKNOWN))).toMatchObject({ state: "ready" });
  });

  /** Stopped after its rows, with its file in the folder already: somebody put it there, so no log has it. */
  async function keptByHand(file = csv(SHOP)): Promise<{ w: World; folder: string }> {
    const w = await ready();
    const folder = w.fakes.drive.addPath(["2026 Demo Finances", "Demo test", "Bank statements"]);
    w.fakes.drive.putFile(folder, "by hand.csv", new TextEncoder().encode(file), "text/csv");
    failOnce(w.tool);
    expect(await importFile(w, file)).toMatchObject({ outcome: "failed", counts: { kept: 0, imported: 1 } });
    expect(w.fakes.drive.uploads).toEqual([]);
    return { w, folder };
  }

  it("not one whose file was put in the folder by hand: it is found there, and Drive is opened once", async () => {
    const { w, folder } = await keptByHand();
    // Made from the bank's file by opening it in Google Sheets: Drive has no checksum for it and can't send it.
    const made = w.fakes.drive.addFile(folder, "by hand");
    const readBytes = w.fakes.drive.readBytes.bind(w.fakes.drive);
    w.fakes.drive.readBytes = (id, max) =>
      id === made.id ? Promise.reject(Object.assign(new Error("Forbidden"), { status: 403 })) : readBytes(id, max);
    const { program, unlogged, targets } = await deps(w);
    let opened = 0;
    const ports = { ...unlogged, openDrive: () => (opened++, unlogged.openDrive()) };
    expect(await finishPreview({ ports, program, targets: targets() }, async () => null)).toMatchObject({
      state: "ready",
    });
    expect(opened).toBe(1);
    expect((await finish(w)).done).toMatchObject({ outcome: "finished", counts: { recorded: 1 } });
  });

  it("an import whose folder there are two of, or that Google won't show: it says to call support", async () => {
    const two = await keptByHand();
    const { drive } = two.w.fakes;
    const { parentId, name } = drive.folders.find((f) => f.id === two.folder)!;
    await drive.createFolder(parentId, name);
    const shut = await keptByHand();
    const digest = digestOf(await preview(shut.w));
    const listFiles = shut.w.fakes.drive.listFiles.bind(shut.w.fakes.drive);
    shut.w.fakes.drive.listFiles = (id) =>
      id === shut.folder ? Promise.reject(Object.assign(new Error("Forbidden"), { status: 403 })) : listFiles(id);
    for (const { w } of [two, shut]) {
      expect(await preview(w)).toEqual({ state: "refused", message: CANT_FINISH["folder-unread"] });
      await refused(w, digest, CANT_FINISH["folder-unread"]);
    }
    // Google that doesn't answer, or is asked too often, says nothing about the folder.
    for (const err of [down(), Object.assign(new Error("Too Many Requests"), { status: 429 })]) {
      shut.w.fakes.drive.listFiles = (id) => (id === shut.folder ? Promise.reject(err) : listFiles(id));
      expect((await looked(shut.w)).status).toBe(502);
    }
  });

  it("an import while Google withdraws the sign-in at that folder: it says to sign in, and not that support has to look", async () => {
    const { w } = await keptByHand();
    w.fakes.drive.listFiles = () => Promise.reject(new AuthError("Google token was revoked or has expired."));
    const res = await looked(w);
    const error = `${PROBLEM_WORDS["google-signed-out"].stuck} ${FINISH_UNREAD}`;
    expect([res.status, await res.json()]).toEqual([502, { error, problemId: expect.any(String) }]);
  });

  it("an import whose file another try kept: every upload is looked at", async () => {
    const w = await ready();
    // The first try keeps the file, and Google stops answering before it adds a row.
    const readCells = w.finance.readCells.bind(w.finance);
    w.finance.readCells = async (title, range) => {
      if (title === "Template" && lockRecord(w.fakes).step.startsWith("2 of")) throw down();
      return readCells(title, range);
    };
    expect(await importFile(w)).toMatchObject({ outcome: "failed", counts: { kept: 1 } });
    w.finance.readCells = readCells;
    failOnce(w.tool);
    expect(await importFile(w)).toMatchObject({ outcome: "failed", counts: { kept: 0, imported: 4 } });
    expect(w.fakes.drive.uploads).toHaveLength(1);
    expect((await finish(w)).done).toMatchObject({ outcome: "finished", counts: { recorded: 4 } });
  });

  it("an import whose file is gone from Drive, also when it can't be read as text", async () => {
    const w = await ready();
    failOnce(w.tool);
    await importFile(w);
    const { drive } = w.fakes;
    const { readBytes } = drive;
    drive.readBytes = async () => Uint8Array.from([0xff, 0xfe]);
    expect(await preview(w)).toEqual({ state: "refused", message: CANT_FINISH["file-not-found"] });
    drive.readBytes = () => Promise.reject(Object.assign(new Error("File not found"), { status: 404 }));
    expect(await preview(w)).toEqual({ state: "refused", message: CANT_FINISH["file-not-found"] });
    // Google that doesn't answer says nothing about the file.
    drive.readBytes = () => Promise.reject(down());
    expect((await looked(w)).status).toBe(502);
    drive.readBytes = readBytes;
    expect(await preview(w)).toMatchObject({ state: "ready" });
  });
});

// Why these messages name three things the app may show and promise none: each is also shown where Finish the Last Import
// can't do it, and the import can't tell. Choosing the file again does tell.
describe("a failed import that says to choose the file again, where this can't finish it", () => {
  /** What choosing the file again shows, since an earlier import is in the way: the screen asks for this. */
  async function inTheWay(w: World, file: string): Promise<FinishPreview> {
    expect(await previewImport(w, file)).toMatchObject({ state: "refused", kind: "earlier-import-unfinished" });
    return preview(w);
  }
  const failBatch = (sheets: FakeSheets, how: "refused" | "taken" | "not taken") => {
    const batchUpdate = sheets.batchUpdate.bind(sheets);
    sheets.batchUpdate = async (requests) => {
      sheets.batchUpdate = batchUpdate;
      if (how === "taken") await batchUpdate(requests);
      throw how === "refused" ? Object.assign(new Error("Bad request"), { status: 400 }) : down();
    };
  };
  const failsWith = async (w: World, sentence: string, file: string) =>
    expect(await importFile(w, file)).toMatchObject({ outcome: "failed", message: expect.stringContaining(sentence) });

  it.each([
    ["refused", IMPORT_FAILED.refusedAndBlocked],
    ["not taken", IMPORT_FAILED.unknownAndBlocked],
  ] as const)(
    "the rows %s, in a month with a line somebody typed: it can't tell, and refuses",
    async (how, sentence) => {
      const w = await ready();
      w.finance.tab(SEPTEMBER).grid.push(sheetRow({ date: "01.09.2026", amount: "€3.00", vendor: "Typed" }));
      failBatch(w.finance, how);
      await failsWith(w, sentence, csv(SHOP));
      expect(await inTheWay(w, csv(SHOP))).toEqual({
        state: "refused",
        message: `${CANT_FINISH["rows-unsure"]} Rows to look for: 1 in September 2026.`,
      });
    },
  );

  it("the record lines not in, and the record has a line that looks the same: it refuses", async () => {
    const w = await ready();
    expect(await importFile(w, csv(SHOP))).toMatchObject({ outcome: "finished" });
    failBatch(w.tool, "not taken");
    await failsWith(w, IMPORT_FAILED.recordUnsure, csv(SHOP, SHOP));
    expect(await inTheWay(w, csv(SHOP, SHOP))).toEqual({ state: "refused", message: CANT_FINISH["line-in-record"] });
  });

  it("the record lines in after all: there is nothing to finish, and the file gets a new preview", async () => {
    const w = await ready();
    failBatch(w.tool, "taken");
    await failsWith(w, IMPORT_FAILED.recordUnsure, csv(SHOP));
    expect(await preview(w)).toEqual({ state: "nothing", message: NOTHING_TO_FINISH });
    expect(await previewImport(w, csv(SHOP))).toMatchObject({ state: "ready", counts: { new: 0, alreadyIn: 1 } });
  });
});

describe("when it breaks off", () => {
  it("a check afterwards that can't read the record doesn't say that something is wrong", async () => {
    const w = await ready();
    failOnce(w.tool);
    await importFile(w);
    const digest = digestOf(await preview(w));
    const readCells = w.tool.readCells.bind(w.tool);
    w.tool.readCells = async (title, range) => {
      if (title === LEDGER_TAB && lockRecord(w.fakes).step.startsWith("2 of 2")) throw down();
      return readCells(title, range);
    };
    expect((await finish(w, digest)).done).toMatchObject({
      outcome: "failed",
      message: expect.stringContaining(FINISH_FAILED.unknown),
    });
    expect(await preview(w)).toEqual({ state: "nothing", message: NOTHING_TO_FINISH });
  });

  it("says that it isn't known, with nothing of the error's text, and starting it again finishes it", async () => {
    const w = await ready();
    failOnce(w.tool);
    await importFile(w);
    const digest = digestOf(await preview(w));
    failOnce(w.tool);
    const { all, done } = await finish(w, digest);
    expect(done).toMatchObject({ outcome: "failed", message: expect.stringContaining(FINISH_FAILED.unknown) });
    expect(JSON.stringify([all, w.served])).not.toMatch(/EXAMPLE|DE00/);
    expect((await finish(w)).done).toMatchObject({ outcome: "finished", counts: { recorded: 4 } });
    expect(recordLines(w)).toHaveLength(4);
  });

  it("a line typed while it starts, and lines that are in the record twice afterwards, end it as failed", async () => {
    const w = await ready();
    failOnce(w.tool);
    await importFile(w);
    const digest = digestOf(await preview(w));
    // The second time the tab is read is the step's own look, just before it writes.
    let reads = 0;
    w.finance.onRead = (title, _count, grid) => {
      if (title === SEPTEMBER && ++reads === 2) grid.splice(1, 0, sheetRow({ date: "02.09.2026", vendor: "Typed" }));
    };
    expect((await finish(w, digest)).done).toMatchObject({
      message: expect.stringContaining(FINISH_FAILED.changed),
    });
    expect(recordLines(w)).toEqual([]);
    w.finance.onRead = null;
    w.finance.tab(SEPTEMBER).grid.splice(1, 1);

    // Another Mac finished it in the same moment.
    w.tool.afterWrite = (s) => void s.tab(LEDGER_TAB).grid.push(...structuredClone(s.tab(LEDGER_TAB).grid.slice(4)));
    expect((await finish(w)).done).toMatchObject({ message: expect.stringContaining(FINISH_FAILED.wrong) });
    // No bank line goes in or stays out unseen: the next import is refused.
    expect(await previewImport(w, csv(...ALL))).toMatchObject({ state: "refused", kind: "earlier-import-unfinished" });
  });
});

describe("what reaches it", () => {
  const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
  const naming = (pattern: RegExp) => files.filter((f) => pattern.test(readFileSync(join(REPO_ROOT, f), "utf8")));

  it("only its own run names the write, and only its own route starts that run", () => {
    expect(naming(/finishImport\b|import-bank-statement\/finish-import|\.\/finish-import"/)).toEqual([
      "src/app/server/finish-import-run.ts",
      "src/tools/import-bank-statement/finish-import.ts",
    ]);
    expect(naming(/FINISH_LAST_IMPORT/)).toEqual([
      "src/app/server/finish-import-run.ts",
      "src/app/server/problems.ts",
      "src/app/server/runs.ts",
    ]);
    expect(naming(/runs\.start\("finish-last-import"/)).toEqual(["src/app/server/routes/finish-import.ts"]);
    expect(naming(/logNoLines/)).toEqual([
      "src/app/server/finish-import-run.ts",
      "src/shared/write-path/run.ts",
      "src/tools/import-bank-statement/finish-import.ts",
    ]);
  });

  it("the run panel's Start can't: it sends no digest, so nothing starts", async () => {
    const w = await ready();
    const res = await w.app.request("/api/runs", {
      method: "POST",
      headers: { ...withCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "finish-last-import" }),
    });
    expect(res.status).toBe(422);
    expect(await (await get(w.app, "/api/runs/current")).json()).toBeNull();
  });

  it("looking writes nothing, takes no lock and logs nothing", async () => {
    const w = await ready();
    failOnce(w.tool);
    await importFile(w);
    const all = () => structuredClone([w.finance.tabs, w.tool.tabs]);
    const [before, log] = [all(), await logRows(w.fakes, w.toolFolder)];
    expect(await preview(w)).toMatchObject({ state: "ready" });
    expect(all()).toEqual(before);
    expect(await logRows(w.fakes, w.toolFolder)).toEqual(log);
  });
});
