// Undo Last Run and undoing one change, through the app's HTTP API on the fake ports. The runs undone here are the app's
// own, or are written through the one write path as a tool's are. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { LogLastRunView, LogView, RunView, UndoDone, UndoPreview, UndoRefused } from "../src/app/api";
import { BROKE_OFF, NO_SUCH_CHANGE, NOTHING_LEFT_TO_UNDO, NOTHING_TO_UNDO, UNDO_CHANGED } from "../src/app/server/undo";
import { LOG_UNREADABLE } from "../src/app/server/routes/log";
import { NOT_AN_UNDO } from "../src/app/server/routes/undo";
import { cell } from "../src/sandbox/fakes/sheets";
import type { FakePorts } from "../src/sandbox/fakes/ports";
import { AuthError } from "../src/shared/google-errors";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import type { LoggedPorts } from "../src/shared/write-path/run";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { IMPORT_NOT_YET, UNDO_STOPPED } from "../src/shared/undo/history";
import { UNDONE_WHOLE, withLog } from "../src/shared/write-path/run";
import {
  ADMIN,
  type Built,
  buildApp,
  demoFakes,
  events,
  FINANCE,
  get,
  JANUARY,
  line,
  plantSupportRun,
  post,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { logRows } from "./helpers/log-rows";

const [CATEGORY, DETAILS, RECEIPT] = [3, 4, 5] as const;
const CHIP = (id: string) => `https://drive.google.com/file/d/${id}/view`;

/** Bank fees with no receipt mark: the run marks each, one change a row. */
const fees = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    line(`${String(i + 1).padStart(2, "0")}.01.2026`, "Demo Bank", `€${i + 1}.00`, "Bank Fees"),
  );

async function build(rows = fees(3), on = demoFakes()): Promise<Built> {
  const built = buildApp({ on });
  await on.fakes.sheet(FINANCE).addMonth(JANUARY, rows);
  return built;
}
const shows = ({ fakes }: Built, row: number, col: number): string =>
  fakes.sheet(FINANCE).cellAt(JANUARY, row, col).text;
const month = ({ fakes }: Built): string[][] =>
  fakes
    .sheet(FINANCE)
    .tab(JANUARY)
    .grid.map((r) => r.map((c) => [c.text, ...c.chipUris, ...c.links].join("|")));
const type = ({ fakes }: Built, row: number, col: number, text: string): void =>
  void (fakes.sheet(FINANCE).tab(JANUARY).grid[row]![col] = cell(text));

async function ran(built: Built, res: Response) {
  if (res.status !== 202) throw new Error(`${res.status}: ${await res.text()}`);
  const { runId } = (await res.json()) as { runId: string };
  const all = await events(built.app, runId);
  return {
    runId,
    done: all.find((e) => e.type === "done")!,
    lines: all.filter((e) => e.type === "line").map((e) => e.text),
  };
}
const mark = async (built: Built) => ran(built, await post(built.app, "/api/runs", { kind: "mark-no-receipt" }));

const LAST = "/api/undo/last-run";
const changeAt = (id: string) => `/api/undo/changes/${id}`;
async function preview(built: Built, path = LAST): Promise<UndoPreview> {
  const res = await get(built.app, path);
  if (res.status !== 200) throw new Error(`${res.status}: ${await res.text()}`);
  return (await res.json()) as UndoPreview;
}
async function confirm<T = UndoRefused>(built: Built, path: string, digest: string): Promise<[number, T]> {
  const res = await post(built.app, path, { digest });
  return [res.status, (await res.json()) as T];
}
/** Previews Undo Last Run, confirms it and reads it to its end. */
const undoLast = async (built: Built) =>
  ran(built, await post(built.app, LAST, { digest: (await preview(built)).digest }));

/** The last run as the Runs screen gets it. */
async function lastInLog(built: Built): Promise<LogLastRunView> {
  const log = (await (await get(built.app, "/api/log")).json()) as Extract<LogView, { state: "ready" }>;
  return log.last!;
}

/** Everything an undo could write to, to compare before and after. */
const state = (fakes: FakePorts) =>
  structuredClone({
    writes: fakes.spreadsheets.journal.length,
    sheets: fakes.spreadsheets.ids().map((id) => fakes.sheet(id).tabs.map((t) => [t.title, t.grid])),
    files: fakes.drive.files,
    folders: fakes.drive.folders,
    mail: fakes.gmail.modified,
  });

let runs = 0;
/** A tool's run, written through the write path and logged as its own. */
async function toolRun(
  built: Built,
  body: (ports: LoggedPorts) => Promise<void>,
  why = "File receipts",
): Promise<string> {
  const run = `20260110-09000${runs++ % 10}-abcdef`;
  const { fakes } = built;
  const ports = withLog(fakes, {
    run,
    person: "Support S (support@example.org)",
    via: "CLI receipts-inbox file",
    version: "0.0.0",
    why,
    holdsLock: true,
    toolSpreadsheet: { id: TOOL, isProduction: false, label: "the tool spreadsheet" },
  });
  await ports.start();
  await body(ports);
  await ports.finish("Done");
  return run;
}

const FINANCE_TARGET = { id: FINANCE, isProduction: false, label: "the test copy" };
/** Files a scan on the first line: the chip, a note in Details, and the move, as one change. */
async function fileScan(built: Built, over: { combined?: boolean } = {}) {
  const { drive } = built.fakes;
  const inbox = drive.addPath(["2026 Demo Finances", "Demo test", "Demo scans"]);
  const folder = drive.addPath(["2026 Demo Finances", "Demo test", "(1) January 2026 Receipts"]);
  const scan = drive.putFile(inbox, "Scan 1.pdf", Buffer.from("scan")).id;
  let combined = "";
  const run = await toolRun(built, async (ports) => {
    const sheets = await ports.openSheets(FINANCE_TARGET);
    const logged = await ports.openDrive();
    const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
    await ports.under("filing", "Filed: exact amount, one open row", async () => {
      if (over.combined) {
        combined = (
          await logged.upload({
            folderId: folder,
            name: "Demo (combined).pdf",
            bytes: Buffer.from("two"),
            mimeType: "application/pdf",
          } as never)
        ).id;
      }
      await sheets.writeCells(sheetId, [
        { row: 1, col: RECEIPT, value: { kind: "fileChip", uri: CHIP(combined || scan) } },
        { row: 1, col: DETAILS, value: { kind: "text", text: "Two pages" } },
      ]);
      await logged.moveFile(scan, { from: inbox, to: folder, name: "Demo Bank_€1.00.pdf" });
    });
  });
  return { run, change: `${run}-1`, scan, combined, inbox, folder };
}
const where = ({ fakes }: Built, id: string) => {
  const file = fakes.drive.files.find((f) => f.id === id)!;
  return [fakes.drive.folders.find((f) => f.id === file.folderId)!.name, file.name];
};

/**
 * Changes the sheet while the undo writes: just before read `n`, from 0, of the month's tab after the last look at the
 * lock, which every write comes after.
 */
function onceWriting(built: Built, n: number, change: () => void): void {
  const [tool, finance] = [built.fakes.sheet(TOOL), built.fakes.sheet(FINANCE)];
  let writing = false;
  let reads = 0;
  const toolReads = tool.readCells.bind(tool);
  tool.readCells = async (title, range) => {
    if (title === RUN_LOCK_TAB && looks(built)) writing = true;
    return toolReads(title, range);
  };
  const readCells = finance.readCells.bind(finance);
  finance.readCells = async (title, range) => {
    if (writing && title === JANUARY && reads++ === n) change();
    return readCells(title, range);
  };
}
/** Whether this look at the lock is one the write follows: the second of a click, or a run's own. */
const lockLooks = new WeakMap<Built, number>();
function looks(built: Built): boolean {
  const seen = (lockLooks.get(built) ?? 0) + 1;
  lockLooks.set(built, seen);
  return seen >= 2;
}

const fileOf = (fakes: FakePorts, id: string) => fakes.drive.files.find((f) => f.id === id)!;
const receiptOf = ({ fakes }: Built) => fakes.sheet(FINANCE).tab(JANUARY).grid[1]![RECEIPT]!;

/** A run that sets the first line's Category to Travel, then to Fuel: two changes on one cell. */
async function twiceSet(built: Built): Promise<void> {
  await toolRun(built, async (ports) => {
    const sheets = await ports.openSheets(FINANCE_TARGET);
    const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
    for (const [was, is] of [
      ["Groceries", "Travel"],
      ["Travel", "Fuel"],
    ] as const) {
      const over = adminOverwrite([{ tab: JANUARY, row: 1, col: CATEGORY, seen: was }]);
      const write = [{ row: 1, col: CATEGORY, value: { kind: "text", text: is } as const }];
      await ports.under(is, `Set ${is}`, () => sheets.writeCells(sheetId, write), over);
    }
  });
}

/** The admin asks for a stop while the first change is being put back, so the run ends after its first step. */
function stopAfterTheFirst(built: Built): void {
  const finance = built.fakes.sheet(FINANCE);
  const writeCells = finance.writeCells.bind(finance);
  finance.writeCells = async (...args) => {
    await writeCells(...args);
    finance.writeCells = writeCells;
    const { runId } = (await (await get(built.app, "/api/runs/current")).json()) as { runId: string };
    expect((await post(built.app, `/api/runs/${runId}/stop`)).status).toBe(202);
  };
}

describe("the preview", () => {
  it("says what the undo of the last run puts back, newest first, and what it keeps, and writes nothing", async () => {
    const built = await build();
    await mark(built);
    type(built, 2, RECEIPT, "by hand");
    const before = state(built.fakes);

    const seen = await preview(built);

    expect(seen).toEqual({
      entry: expect.objectContaining({ kind: "run", what: "Mark rows that need no receipt", tags: ["Last Run"] }),
      undo: [
        {
          what: "Marked Demo Bank, 03.01.2026, €3.00, January as needing no receipt",
          effect: expect.stringContaining("lears"),
        },
        {
          what: "Marked Demo Bank, 01.01.2026, €1.00, January as needing no receipt",
          effect: expect.stringContaining("lears"),
        },
      ],
      kept: [
        {
          what: "Marked Demo Bank, 02.01.2026, €2.00, January as needing no receipt",
          because: "Changed by hand in the sheet since the run",
        },
      ],
      confirm: "Undo 2 Changes",
      nothing: null,
      digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(state(built.fakes)).toEqual(before);
  });

  it("answers while a run is going, and passes over that run", async () => {
    const built = await build();
    await mark(built);
    plantSupportRun(built.fakes);
    expect((await preview(built)).confirm).toBe("Undo 3 Changes");
    const [status, body] = await confirm(built, LAST, (await preview(built)).digest);
    expect([status, body.error]).toEqual([409, expect.stringContaining("A run is going on another Mac")]);
    expect(body.preview).toBeUndefined();
  });

  it("says that there's nothing to undo before any run has changed something, also with no log", async () => {
    const built = await build([]);
    const none = { entry: null, undo: [], kept: [], confirm: null, nothing: NOTHING_TO_UNDO, digest: "" };
    expect(await preview(built)).toEqual(none);
    await mark(built);
    expect(await preview(built)).toEqual(none);
    expect(await confirm(built, LAST, "")).toEqual([422, { error: NOTHING_TO_UNDO, preview: none }]);
  });

  it("is a 404 for a change the logs don't hold, and a 502 in plain words when the log can't be read", async () => {
    const built = await build();
    const res = await get(built.app, changeAt("20260101-000000-aaaaaa-1"));
    expect([res.status, await res.json()]).toEqual([404, { error: NO_SUCH_CHANGE }]);
    built.fakes.drive.parentOf = async () => {
      throw new Error("Drive is down for DE00123456789012345678");
    };
    expect((await get(built.app, LAST)).status).toBe(502);
    expect(built.served.join()).not.toContain("DE00");
    built.fakes.drive.parentOf = () => Promise.reject(new AuthError("Google token was revoked or has expired."));
    const signedOut = (await (await get(built.app, LAST)).json()) as UndoRefused;
    expect(signedOut.error).toBe(`${PROBLEM_WORDS["google-signed-out"].stuck} ${LOG_UNREADABLE}`);
  });
});

describe("Undo Last Run", () => {
  it("puts every cell back but one changed by hand, which is kept and noted, and a second undo has nothing to do", async () => {
    const built = await build();
    const before = month(built);
    await mark(built);
    type(built, 2, RECEIPT, "by hand");

    const { done, runId, lines } = await undoLast(built);

    expect(done).toMatchObject({ outcome: "finished", counts: { undone: 2, kept: 1 } });
    const after = month(built);
    expect(after[2]![RECEIPT]).toBe("by hand");
    after[2] = before[2]!;
    expect(after).toEqual(before);
    // Each one its count says was kept, with the reason, for the screen's result.
    expect(lines).toEqual([
      "Kept. Changed by hand in the sheet since the run: " +
        "Marked Demo Bank, 02.01.2026, €2.00, January as needing no receipt",
    ]);
    const current = (await (await get(built.app, "/api/runs/current")).json()) as RunView;
    expect([current.runId, current.kind]).toEqual([runId, "undo-last-run"]);

    const rows = (await logRows(built.fakes, built.toolFolder)).filter((r) => r.Run === runId);
    expect([rows[0]!.Kind, rows.at(-1)!.Kind, rows.at(-1)!.Why]).toEqual([
      "run started",
      "run finished",
      "Undid 2 changes; kept 1",
    ]);
    for (const r of rows.slice(1, -1))
      expect(r).toMatchObject({ Undoes: expect.stringMatching(/-[123]$/), Person: ADMIN, Via: "app" });
    expect(rows.filter((r) => r.Kind === "undo").map((r) => r.Why)).toEqual([
      UNDONE_WHOLE,
      UNDONE_WHOLE,
      "Changed by hand in the sheet since the run",
    ]);

    // The undo is passed over, so this is still the same last run.
    const again = await preview(built);
    expect(again).toMatchObject({ confirm: null, nothing: NOTHING_LEFT_TO_UNDO, undo: [] });
    const was = state(built.fakes);
    expect((await confirm(built, LAST, again.digest))[0]).toBe(422);
    expect(state(built.fakes).sheets.slice(0, 1)).toEqual(was.sheets.slice(0, 1));
    expect(month(built)[2]![RECEIPT]).toBe("by hand");
  });

  it("is refused with the undo as it stands now when something changed since the preview, and writes nothing", async () => {
    const built = await build();
    await mark(built);
    const { digest } = await preview(built);
    type(built, 1, DETAILS, "a note");
    const before = month(built);
    const logged = (await logRows(built.fakes, built.toolFolder)).length;

    const [status, body] = await confirm(built, LAST, digest);

    expect([status, body.error, body.preview?.confirm]).toEqual([409, UNDO_CHANGED, "Undo 2 Changes"]);
    expect(body.preview!.digest).not.toBe(digest);
    expect(month(built)).toEqual(before);
    expect(await logRows(built.fakes, built.toolFolder)).toHaveLength(logged);
    expect((await confirm(built, LAST, body.preview!.digest))[0]).toBe(202);
  });

  it("is unavailable after a bank import, and never undoes the run before instead", async () => {
    const built = await build();
    await mark(built);
    await toolRun(
      built,
      async (ports) => {
        const sheets = await ports.openSheets(FINANCE_TARGET);
        const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
        const values = ["09.01.2026", "Demo Shop", "€9.00"].map((stringValue) => ({
          userEnteredValue: { stringValue },
        }));
        // As the import does, its bank lines come with other cells in one change.
        await ports.change("Imported a bank export", async () => {
          await sheets.writeCells(sheetId, [{ row: 1, col: DETAILS + 3, value: { kind: "text", text: "note" } }]);
          await sheets.batchUpdate([{ appendCells: { sheetId, rows: [{ values }], fields: "userEnteredValue" } }]);
        });
      },
      "Import the bank export",
    );

    expect(await preview(built)).toMatchObject({
      undo: [],
      confirm: null,
      nothing: IMPORT_NOT_YET,
      entry: { what: "Import the bank export" },
    });
    // The log says so by itself, so the screen offers no preview for it.
    expect(await lastInLog(built)).toMatchObject({ noUndo: IMPORT_NOT_YET, lines: [{ noUndo: IMPORT_NOT_YET }] });
    expect((await confirm(built, LAST, ""))[0]).toBe(422);
    expect(shows(built, 1, RECEIPT)).toBe("N/A");
  });

  it("can be stopped between steps and started again, and writes nothing twice", async () => {
    const built = await build(fees(12));
    const before = month(built);
    await mark(built);
    const { digest } = await preview(built);
    stopAfterTheFirst(built);
    const { done } = await ran(built, await post(built.app, LAST, { digest }));
    expect(done).toMatchObject({ outcome: "stopped", counts: { undone: 5 } });
    expect((await lastInLog(built)).undoStopped).toBe(UNDO_STOPPED);

    const rest = await preview(built);
    expect(rest.confirm).toBe("Undo 7 Changes");
    expect(rest.kept.map((k) => k.because)).toEqual(Array(5).fill(expect.stringMatching(/^Already undone on /)));
    await undoLast(built);
    expect((await lastInLog(built)).undoStopped).toBeNull();

    expect(month(built)).toEqual(before);
    const cells = (await logRows(built.fakes, built.toolFolder)).filter((r) => r.Undoes !== "" && r.Kind === "cell");
    const each = cells.map((r) => `${r.Row} ${r.Column}`);
    expect(new Set(each).size).toBe(each.length);
  });

  it("never stops between two equal lines that it can only put back together", async () => {
    // Rows 2 and 7 differ only in a Category that no log has, so a sort may have swapped them.
    const twin = (category: string) => line("02.01.2026", "Demo Cafe", "€3.50", category);
    const others = [3, 4, 5, 6].map((n) => line(`0${n}.01.2026`, `Demo Shop ${n}`, "€9.00", "Food"));
    const built = await build([
      line("01.01.2026", "Demo Shop", "€5.00", "Food"),
      twin("Food"),
      ...others,
      twin("Fuel"),
    ]);
    await toolRun(built, async (ports) => {
      const sheets = await ports.openSheets(FINANCE_TARGET);
      const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
      for (const row of [1, 2, 3, 4, 5, 6, 7]) {
        const write = [{ row, col: RECEIPT, value: { kind: "text", text: "N/A" } as const }];
        await ports.under(`row ${row}`, "Marked it", () => sheets.writeCells(sheetId, write));
      }
    });
    const { digest } = await preview(built);
    stopAfterTheFirst(built);

    const { done } = await ran(built, await post(built.app, LAST, { digest }));

    expect(done).toMatchObject({ outcome: "stopped", counts: { undone: 6 } });
    expect([1, 2, 7].map((row) => shows(built, row, RECEIPT))).toEqual(["N/A", "", ""]);
  });

  it("asks for the digest, and refuses while Settings need fixing", async () => {
    const built = await build();
    await mark(built);
    const res = await post(built.app, LAST, {});
    expect([res.status, await res.json()]).toEqual([400, { error: NOT_AN_UNDO }]);
    const { digest } = await preview(built);
    const settings = built.fakes.sheet(TOOL).tab("Settings").grid;
    settings.find((r) => r[0]!.text === "Signer")![1] = cell("");
    await get(built.app, "/api/months");
    const [status, body] = await confirm(built, LAST, digest);
    expect([status, body.error]).toEqual([422, expect.stringContaining("Signer: Fill in its Value.")]);
    expect(shows(built, 1, RECEIPT)).toBe("N/A");
  });
});

describe("undoing one filing", () => {
  it("clears the chip and the note, and moves the scan back to the inbox under the name it was filed by", async () => {
    const built = await build();
    const before = month(built);
    const { change, scan } = await fileScan(built);
    expect(where(built, scan)).toEqual(["(1) January 2026 Receipts", "Demo Bank_€1.00.pdf"]);
    // The screen finds it by the ID the log's list gives.
    expect((await lastInLog(built)).lines).toEqual([expect.objectContaining({ id: change, noUndo: null })]);

    const seen = await preview(built, changeAt(change));
    expect(seen).toMatchObject({
      undo: [
        {
          what: "Filed the receipt for Demo Bank, 01.01.2026, €1.00, January",
          effect: expect.stringContaining("moves Demo Bank_€1.00.pdf back"),
        },
      ],
      confirm: "Undo Change",
    });
    const [status, done] = await confirm<UndoDone>(built, changeAt(change), seen.digest);

    expect([status, done]).toEqual([
      200,
      { summary: "Undid 1 change", undone: [seen.undo[0]!.what], kept: [], missed: [] },
    ]);
    expect(month(built)).toEqual(before);
    expect(where(built, scan)).toEqual(["Demo scans", "Demo Bank_€1.00.pdf"]);
    const log = await readLog(built.fakes, built.toolFolder);
    const undo = log.runs.at(-1)!;
    expect([undo.kind, undo.isUndo, undo.changes.length]).toEqual(["single action", true, 1]);
    // Undone once: again there is nothing to do, and an undo can't be undone.
    expect(await preview(built, changeAt(change))).toMatchObject({
      confirm: null,
      kept: [{ because: expect.stringMatching(/^Already undone on /) }],
    });
    expect(await preview(built, changeAt(undo.changes[0]!.id))).toMatchObject({
      confirm: null,
      kept: [{ because: "An undo can't be undone" }],
    });
  });

  it("moves a file the filing had uploaded to the year's Duplicates, made when missing, and deletes nothing", async () => {
    const built = await build();
    const { change, scan, combined } = await fileScan(built, { combined: true });
    const files = built.fakes.drive.files.length;
    const seen = await preview(built, changeAt(change));
    expect((await confirm<UndoDone>(built, changeAt(change), seen.digest))[1]).toMatchObject({ missed: [] });
    expect(where(built, combined)).toEqual(["Duplicates", "Demo (combined).pdf"]);
    expect(where(built, scan)[0]).toBe("Demo scans");
    expect(built.fakes.drive.files.length).toBe(files);
    const sent = JSON.stringify([FINANCE, TOOL].map((id) => built.fakes.sheet(id).batches));
    expect(sent).not.toMatch(/delete|clearBasic|deleteDimension/i);
  });

  it("keeps the whole filing when only the file was moved since, and leaves the chip", async () => {
    const built = await build();
    const { change, scan, inbox } = await fileScan(built);
    built.fakes.drive.files.find((f) => f.id === scan)!.folderId = inbox;
    const seen = await preview(built, changeAt(change));
    expect(seen).toMatchObject({ confirm: null, kept: [{ because: "Moved or renamed in Drive since the run" }] });
    expect((await confirm(built, changeAt(change), seen.digest))[0]).toBe(422);
    expect(month(built)[1]![RECEIPT]).toContain(CHIP(scan));
  });

  it("is refused with a new preview when a cell changes between its check and its write", async () => {
    const built = await build();
    const { change, scan } = await fileScan(built);
    const { digest } = await preview(built, changeAt(change));
    onceWriting(built, 0, () => type(built, 1, DETAILS, "typed just now"));
    const [status, body] = await confirm(built, changeAt(change), digest);
    expect([status, body.error, body.preview?.confirm]).toEqual([409, UNDO_CHANGED, null]);
    expect(JSON.stringify(body)).not.toContain("typed just now");
    expect(where(built, scan)[0]).toBe("(1) January 2026 Receipts");
    expect(month(built)[1]![RECEIPT]).toContain(CHIP(scan));
  });

  it("says part of it may be saved when Drive fails half-way", async () => {
    const built = await build();
    const { change, scan } = await fileScan(built);
    const { digest } = await preview(built, changeAt(change));
    built.fakes.drive.failMove = scan;
    const [status, body] = await confirm(built, changeAt(change), digest);
    expect([status, body.error]).toEqual([502, expect.stringContaining("Part of it may be saved")]);

    // And it can be finished, though no run stands behind it: the log doesn't say that all of it is back.
    built.fakes.drive.failMove = null;
    const rest = await preview(built, changeAt(change));
    expect(rest).toMatchObject({ confirm: "Undo Change", undo: [{ effect: "Moves Demo Bank_€1.00.pdf back" }] });
    expect((await confirm<UndoDone>(built, changeAt(change), rest.digest))[1]).toEqual({
      summary: "Undid 1 change",
      undone: [rest.undo[0]!.what],
      kept: [],
      missed: [],
    });
    expect(where(built, scan)[0]).toBe("Demo scans");
    expect((await preview(built, changeAt(change))).confirm).toBeNull();
  });

  it("writes none of the filing's cells when one is typed in between its last look and the write", async () => {
    const built = await build();
    const { change, scan } = await fileScan(built);
    const { digest } = await preview(built, changeAt(change));
    const chip = month(built)[1]![RECEIPT];
    // The first read of the tab is undo's own look, the second the write path's.
    onceWriting(built, 1, () => type(built, 1, DETAILS, "typed just now"));
    const logged = (await logRows(built.fakes, built.toolFolder)).length;

    const [status, body] = await confirm(built, changeAt(change), digest);

    expect([status, body.error]).toEqual([409, UNDO_CHANGED]);
    expect([month(built)[1]![RECEIPT], shows(built, 1, DETAILS)]).toEqual([chip, "typed just now"]);
    expect(where(built, scan)[0]).toBe("(1) January 2026 Receipts");
    expect(await logRows(built.fakes, built.toolFolder)).toHaveLength(logged);
  });

  it.each<[string, (built: Built, scan: string, inbox: string) => void]>([
    ["the scan is moved by hand", ({ fakes }, scan, inbox) => void (fileOf(fakes, scan).folderId = inbox)],
    ["the scan is renamed", ({ fakes }, scan) => void (fileOf(fakes, scan).name = "Mine.pdf")],
    ["the scan is put in the trash", ({ fakes }, scan) => void (fileOf(fakes, scan).trashed = true)],
    ["the chip is swapped for a file of the same name", (b) => void (receiptOf(b).chipUris = [CHIP("another")])],
  ])("writes nothing of the filing when %s between the plan and the write", async (_what, change) => {
    const built = await build();
    const filed = await fileScan(built);
    const { digest } = await preview(built, changeAt(filed.change));
    let then: string[][] = [];
    onceWriting(built, 0, () => {
      change(built, filed.scan, filed.inbox);
      then = month(built);
    });
    const logged = (await logRows(built.fakes, built.toolFolder)).length;

    const [status, body] = await confirm(built, changeAt(filed.change), digest);

    expect([status, body.error, body.preview?.confirm]).toEqual([409, UNDO_CHANGED, null]);
    expect(month(built)).toEqual(then);
    expect(await logRows(built.fakes, built.toolFolder)).toHaveLength(logged);
  });

  it("goes on when Google refuses a move for good, says what isn't back, and can be finished", async () => {
    const built = await build();
    const { change, scan } = await fileScan(built);
    const { digest } = await preview(built, changeAt(change));
    const { drive } = built.fakes;
    const moveFile = drive.moveFile.bind(drive);
    drive.moveFile = async () => {
      throw Object.assign(new Error("The user does not have sufficient permissions"), { status: 403 });
    };
    expect((await confirm<UndoDone>(built, changeAt(change), digest))[1]).toEqual({
      summary: "Undid 0 changes; 1 only in part",
      undone: [],
      kept: [],
      missed: [expect.stringMatching(/^Demo Bank_€1\.00\.pdf isn't back in its folder: Filed the receipt for /)],
    });
    drive.moveFile = moveFile;
    expect((await preview(built, changeAt(change))).confirm).toBe("Undo Change");
    expect(where(built, scan)[0]).toBe("(1) January 2026 Receipts");
  });

  const BY_HAND = "Changed by hand in the sheet since the run";
  it.each<[string, (built: Built, scan: string) => void, string]>([
    [
      "words beside the chip",
      (b) => void (receiptOf(b).text += " and a note"),
      "Receipt shows more than the file's name, or a name the file had before: Look at the cell",
    ],
    ["a second chip", (b) => void receiptOf(b).chipUris.push(CHIP("another")), BY_HAND],
    ["another file's chip that shows the same name", (b) => void (receiptOf(b).chipUris = [CHIP("another")]), BY_HAND],
  ])("keeps a filing whose Receipt has %s by now", async (_what, add, because) => {
    const built = await build();
    const { change, scan } = await fileScan(built);
    add(built, scan);
    const before = month(built);
    const seen = await preview(built, changeAt(change));
    expect(seen).toMatchObject({ confirm: null, kept: [{ because }] });
    expect((await confirm(built, changeAt(change), seen.digest))[0]).toBe(422);
    expect(month(built)).toEqual(before);
  });

  it.each<[string, (built: Built, files: { scan: string; inbox: string }) => void, string]>([
    [
      "its inbox is gone",
      ({ fakes: { drive } }, { inbox }) => void (drive.folders = drive.folders.filter((f) => f.id !== inbox)),
      "The folder its file came from is gone, or in the trash",
    ],
    [
      "its scan is in the trash",
      ({ fakes: { drive } }, { scan }) => void (drive.files.find((f) => f.id === scan)!.trashed = true),
      "Moved or renamed in Drive since the run",
    ],
  ])("is honest before anything is written when %s", async (_what, change, because) => {
    const built = await build();
    const filed = await fileScan(built);
    change(built, filed);
    const before = month(built);
    expect(await preview(built, changeAt(filed.change))).toMatchObject({ confirm: null, kept: [{ because }] });
    expect(month(built)).toEqual(before);
  });

  it("keeps a filing whose upload can't go to one of two Duplicates folders, and undoes the run's other changes", async () => {
    const built = await build();
    const { change } = await fileScan(built, { combined: true });
    for (const id of ["dup-1", "dup-2"]) {
      const { drive } = built.fakes;
      const year = drive.folders.find((f) => f.name === "Demo test")!.id;
      drive.folders.push({ id, parentId: year, name: "Duplicates" });
    }
    expect(await preview(built, changeAt(change))).toMatchObject({
      confirm: null,
      kept: [{ because: expect.stringContaining("two Duplicates folders") }],
    });
  });
});

describe("a document added to the inbox", () => {
  const upload = (built: Built) =>
    toolRun(built, async (ports) => {
      const inbox = built.fakes.drive.addPath(["2026 Demo Finances", "Demo test", "Demo scans"]);
      const drive = await ports.openDrive();
      const bytes = Buffer.from("mail");
      await drive.upload({ folderId: inbox, name: "Invoice.pdf", bytes, mimeType: "application/pdf" } as never);
    });

  it.each([
    ["Demo scans", "A document in the inbox stays there: Set it aside in the inbox"],
    ["Another Inbox", "Undo doesn't know the folder this was added to, so it stays there"],
  ])("stays there, also when Settings name another inbox by now: %s", async (named, because) => {
    const built = await build();
    await upload(built);
    built.fakes
      .sheet(TOOL)
      .tab("Settings")
      .grid.find((r) => r[0]!.text === "Receipts inbox")![1] = cell(named);
    await get(built.app, "/api/months");
    expect(await preview(built)).toMatchObject({ confirm: null, kept: [{ because }] });
  });
});

describe("what a person does while an undo goes on, or after it stopped", () => {
  it("text typed between two steps on one cell is kept, and the older step leaves it", async () => {
    const built = await build([line("06.01.2026", "Demo Market", "€12.34", "Groceries")]);
    await twiceSet(built);
    // The run plans on read 0. For the first change: undo's look, the write path's two, and undo's read-back.
    onceWriting(built, 4, () => type(built, 1, CATEGORY, "Typed by the admin"));
    const { done, lines } = await undoLast(built);
    expect(done).toMatchObject({ outcome: "finished", counts: { inPart: 1, kept: 1 } });
    expect(shows(built, 1, CATEGORY)).toBe("Typed by the admin");
    expect(lines).toEqual([
      expect.stringMatching(/^Category isn't as it was: /),
      expect.stringMatching(/^Kept\. Changed since the run, by hand or by another change: /),
    ]);
    const kept = (await logRows(built.fakes, built.toolFolder)).filter((r) =>
      r.Why!.startsWith("Changed since the run"),
    );
    expect(kept).toHaveLength(1);
  });

  it("marks put back by hand after a stop are left by the next undo, the last one taken back too", async () => {
    const built = await build(fees(7));
    await mark(built);
    const { digest } = await preview(built);
    stopAfterTheFirst(built);
    const { done } = await ran(built, await post(built.app, LAST, { digest }));
    expect(done).toMatchObject({ outcome: "stopped", counts: { undone: 5 } });
    // Newest first, so rows 3 to 7 are back and row 3 was the last.
    for (const row of [3, 5]) {
      type(built, row, RECEIPT, "N/A");
      type(built, row, DETAILS, "bank fee");
    }
    expect((await preview(built)).confirm).toBe("Undo 2 Changes");
    await undoLast(built);
    expect([1, 2, 3, 4, 5].map((row) => shows(built, row, RECEIPT))).toEqual(["", "", "N/A", "", "N/A"]);
  });

  it.each([1, 2])(
    "a receipt a later run filed again is that run's, though the undo before it broke off: on row %i",
    async (row) => {
      const built = await build();
      const { change, scan } = await fileScan(built);
      built.fakes.drive.failMove = scan;
      await undoLast(built);
      built.fakes.drive.failMove = null;
      // A line added above gives the filed one another number.
      const { grid } = built.fakes.sheet(FINANCE).tab(JANUARY);
      if (row === 2) grid.splice(1, 0, line("01.01.2026", "Added by hand", "€9.00"));
      await toolRun(built, async (ports) => {
        const sheets = await ports.openSheets(FINANCE_TARGET);
        const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
        await sheets.writeCells(sheetId, [
          { row, col: RECEIPT, value: { kind: "fileChip", uri: CHIP(scan) } },
          { row, col: DETAILS, value: { kind: "text", text: "Two pages" } },
        ]);
      });
      const before = month(built);

      const seen = await preview(built, changeAt(change));

      expect(seen).toMatchObject({
        undo: [],
        confirm: null,
        kept: [{ because: expect.stringMatching(/^Changed by a later run on /) }],
      });
      expect((await confirm(built, changeAt(change), seen.digest))[0]).toBe(422);
      expect([month(built), where(built, scan)[0]]).toEqual([before, "(1) January 2026 Receipts"]);
    },
  );

  it("a receipt that was undone and then filed on the same line again can be undone again", async () => {
    const built = await build();
    const { scan, inbox, folder } = await fileScan(built);
    // The new chip shows the name the scan has by now.
    receiptOf(built).text = "Demo Bank_€1.00.pdf";
    const before = month(built);
    await undoLast(built);
    await toolRun(built, async (ports) => {
      const sheets = await ports.openSheets(FINANCE_TARGET);
      const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
      await ports.under("again", "Filed: exact amount, one open row", async () => {
        await sheets.writeCells(sheetId, [
          { row: 1, col: RECEIPT, value: { kind: "fileChip", uri: CHIP(scan) } },
          { row: 1, col: DETAILS, value: { kind: "text", text: "Two pages" } },
        ]);
        const name = "Demo Bank_€1.00.pdf";
        await (await ports.openDrive()).moveFile(scan, { from: inbox, to: folder, name });
      });
    });
    expect(month(built)).toEqual(before);

    expect((await preview(built)).undo.map((u) => u.effect)).toEqual([
      "Clears Receipt, clears Details, moves Demo Bank_€1.00.pdf back",
    ]);
    expect((await undoLast(built)).done).toMatchObject({ outcome: "finished", counts: { undone: 1 } });
    expect([shows(built, 1, RECEIPT), where(built, scan)[0]]).toEqual(["", "Demo scans"]);
  });

  it("a file another row's receipt shows by now stays where it is, also on a first undo", async () => {
    const built = await build();
    const { change, scan } = await fileScan(built);
    await toolRun(built, async (ports) => {
      const sheets = await ports.openSheets(FINANCE_TARGET);
      const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
      await sheets.writeCells(sheetId, [{ row: 2, col: RECEIPT, value: { kind: "fileChip", uri: CHIP(scan) } }]);
    });
    expect(await preview(built, changeAt(change))).toMatchObject({
      confirm: null,
      kept: [{ because: expect.stringMatching(/^This file is the receipt on Demo Bank, .*, January: Call support$/) }],
    });
  });

  /** A later run gives a line the scan and its note, without moving the file. */
  const chipOn = (built: Built, row: number, scan: string) =>
    toolRun(built, async (ports) => {
      const sheets = await ports.openSheets(FINANCE_TARGET);
      const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
      await ports.under("chip", "Filed: exact amount, one open row", () =>
        sheets.writeCells(sheetId, [
          { row, col: RECEIPT, value: { kind: "fileChip", uri: CHIP(scan) } },
          { row, col: DETAILS, value: { kind: "text", text: "Two pages" } },
        ]),
      );
    });
  /** An undo of a filing that puts its cells back and then loses Drive. */
  const breakOff = async (built: Built, change: string, scan: string) => {
    const { digest } = await preview(built, changeAt(change));
    built.fakes.drive.failMove = scan;
    expect((await post(built.app, changeAt(change), { digest })).status).toBeGreaterThanOrEqual(500);
    built.fakes.drive.failMove = null;
  };

  it("a receipt filed again stays that run's while its own undo was only tried", async () => {
    const built = await build();
    const { change, scan } = await fileScan(built);
    await breakOff(built, change, scan);
    const later = await chipOn(built, 1, scan);
    sheetsDownOnce(built);
    const { digest } = await preview(built, changeAt(`${later}-1`));
    await post(built.app, changeAt(`${later}-1`), { digest });
    const before = month(built);

    expect(await preview(built, changeAt(change))).toMatchObject({
      confirm: null,
      kept: [{ because: expect.stringMatching(/^Changed by a later run on /) }],
    });
    expect(month(built)).toEqual(before);
  });

  it("a receipt a person put back by hand, after the undo had cleared it, is theirs", async () => {
    const built = await build();
    const { change, scan } = await fileScan(built);
    const { grid } = built.fakes.sheet(FINANCE).tab(JANUARY);
    const filed = structuredClone(grid[1]!);
    await breakOff(built, change, scan);
    expect(shows(built, 1, DETAILS)).toBe("");
    grid[1] = filed;

    for (const path of [changeAt(change), LAST]) {
      expect(await preview(built, path)).toMatchObject({
        confirm: null,
        kept: [{ because: "Changed by hand in the sheet since the run" }],
      });
    }
  });

  it("an undo of one of two equal lines filed by one run can be finished", async () => {
    const built = await build([1, 2].map(() => line("01.01.2026", "Demo Cafe", "€3.00", "Food")));
    const { scan, change } = await fileScan(built);
    const { drive } = built.fakes;
    await chipOn(built, 2, drive.putFile(drive.addPath(["Elsewhere"]), "b.pdf", Buffer.from("b")).id);
    await breakOff(built, change, scan);

    expect((await preview(built, changeAt(change))).undo.map((u) => u.effect)).toEqual([
      "Moves Demo Bank_€1.00.pdf back",
    ]);
  });

  it("a file stays when another line that was given it can't be found now, or had its number before", async () => {
    const built = await build();
    const { change, scan } = await fileScan(built);
    await chipOn(built, 2, scan);
    const { grid } = built.fakes.sheet(FINANCE).tab(JANUARY);
    const vendor = grid[2]![1]!;
    grid[2]![1] = cell("Corrected by hand");
    expect((await preview(built, changeAt(change))).kept[0]!.because).toMatch(/^Another row's receipt may still point/);

    // A line added there, given the file too and cleared by hand since: the older line still shows it.
    grid[2]![1] = vendor;
    grid.splice(2, 0, line("02.01.2026", "Added by hand", "€9.00"));
    await chipOn(built, 2, scan);
    grid[2]![RECEIPT] = cell("");
    expect((await preview(built, changeAt(change))).kept[0]!.because).toMatch(
      /^This file is the receipt on Demo Bank, .*, January: Call support$/,
    );
  });

  /** The next write to the month's sheet fails as when Google is down, with nothing written. */
  const sheetsDownOnce = ({ fakes }: Built) => {
    const sheet = fakes.sheet(FINANCE);
    const write = sheet.writeCells.bind(sheet);
    sheet.writeCells = async () => {
      sheet.writeCells = write;
      throw Object.assign(new Error("The service is currently unavailable"), { status: 503 });
    };
  };

  it.each<[string, (built: Built) => void, string]>([
    [
      "one of its cells was edited",
      (b) => type(b, 1, DETAILS, "The admin's own note"),
      "Changed by hand in the sheet since the run",
    ],
    [
      "its columns were renamed",
      (b) => type(b, 0, RECEIPT, "Receipts"),
      "Can't find the Receipt column: It was renamed, moved or removed",
    ],
    [
      "the folder its file came from is gone",
      ({ fakes: { drive } }) => void (drive.folders = drive.folders.filter((f) => f.name !== "Demo scans")),
      "The folder its file came from is gone, or in the trash",
    ],
  ])(
    "a filing an undo only tried to take back is kept whole, with the reason, once %s",
    async (_what, edit, because) => {
      const built = await build();
      const { change, scan } = await fileScan(built);
      sheetsDownOnce(built);
      const { digest } = await preview(built, changeAt(change));
      expect((await post(built.app, changeAt(change), { digest })).status).toBeGreaterThanOrEqual(500);
      // Nothing is back, so all of it can still be undone.
      expect((await preview(built, changeAt(change))).confirm).toBe("Undo Change");
      edit(built);
      const before = month(built);

      const seen = await preview(built, changeAt(change));

      expect(seen).toMatchObject({ undo: [], confirm: null, kept: [{ because }] });
      expect((await confirm(built, changeAt(change), seen.digest))[0]).toBe(422);
      expect([month(built), where(built, scan)[0]]).toEqual([before, "(1) January 2026 Receipts"]);
      const { rows } = await readLog(built.fakes, built.toolFolder);
      expect(rows.filter((r) => r.why === UNDONE_WHOLE)).toEqual([]);
    },
  );

  it("Drive's own limit stops the undo, which can be finished once it is over", async () => {
    const built = await build(fees(3));
    const { change, scan } = await fileScan(built);
    const { drive } = built.fakes;
    const moveFile = drive.moveFile.bind(drive);
    drive.moveFile = async () => {
      // Google's words for it, from its page on Drive's errors.
      throw Object.assign(new Error("User Rate Limit Exceeded"), { status: 403 });
    };
    const { done } = await undoLast(built);
    expect(done.outcome).toBe("failed");
    drive.moveFile = moveFile;
    expect((await preview(built, changeAt(change))).undo.map((u) => u.effect)).toEqual([
      "Moves Demo Bank_€1.00.pdf back",
    ]);
    await undoLast(built);
    expect(where(built, scan)[0]).toBe("Demo scans");
  });
});

describe("an undo run that fails in the middle of a step", () => {
  it("says how much is back, and that it can be started again", async () => {
    const built = await build(fees(5));
    const finance = built.fakes.sheet(FINANCE);
    // Newest first, so February's two are put back before January's. A tab's lines are one write.
    await finance.addMonth("(2) February 2026", [
      line("01.02.2026", "Demo Bank", "€1.00", "Bank Fees"),
      line("02.02.2026", "Demo Bank", "€2.00", "Bank Fees"),
    ]);
    await mark(built);
    const { digest } = await preview(built);
    finance.throwOnTab = JANUARY;
    const { done, lines } = await ran(built, await post(built.app, LAST, { digest }));
    expect(done).toMatchObject({ outcome: "failed", counts: { undone: 2 } });
    expect(lines).toContain(BROKE_OFF);
    finance.throwOnTab = null;
    expect((await preview(built)).confirm).toBe("Undo 5 Changes");
    await undoLast(built);
    expect([1, 2, 3, 4, 5].map((row) => shows(built, row, RECEIPT))).toEqual(["", "", "", "", ""]);
  });
});

describe("in January", () => {
  it("undoes December's run from last year's log, and logs it in the new year's", async () => {
    const on = demoFakes(new Date(2026, 11, 30, 10, 0, 0));
    const built = await build(fees(2), on);
    await mark(built);
    await on.fakes.clock.advance(5 * 86_400_000);
    expect((await preview(built)).confirm).toBe("Undo 2 Changes");
    expect((await undoLast(built)).done).toMatchObject({ outcome: "finished", counts: { undone: 2 } });
    expect((await readLog(built.fakes, built.toolFolder, 2027)).runs.map((r) => r.isUndo)).toEqual([true]);
    expect((await preview(built)).confirm).toBeNull();
  });
});

describe("an undo run that was cut off inside a change", () => {
  it("puts back the rest of that change when it is started again, and nothing twice", async () => {
    const built = await build();
    const before = month(built);
    const { scan } = await fileScan(built);
    built.fakes.drive.failMove = scan;
    const { done } = await undoLast(built);
    expect(done.outcome).toBe("failed");
    // The cells are back and the file isn't: the log alone would call the change undone.
    expect([month(built), where(built, scan)[0]]).toEqual([before, "(1) January 2026 Receipts"]);

    built.fakes.drive.failMove = null;
    const rest = await preview(built);
    expect(rest.undo).toEqual([
      { what: expect.stringContaining("Filed the receipt"), effect: "Moves Demo Bank_€1.00.pdf back" },
    ]);
    await undoLast(built);

    expect([month(built), where(built, scan)[0]]).toEqual([before, "Demo scans"]);
    expect((await preview(built)).confirm).toBeNull();
  });
});

describe("a filing whose scan Google didn't move", () => {
  const NAME = "Demo Bank_€1.00.pdf";
  async function notMoved() {
    const built = await build();
    const before = month(built);
    const { drive } = built.fakes;
    const from = drive.addPath(["2026 Demo Finances", "Demo test", "Demo scans"]);
    const to = drive.addPath(["2026 Demo Finances", "Demo test", "(1) January 2026 Receipts"]);
    const scan = drive.putFile(from, "Scan 1.pdf", Buffer.from("scan")).id;
    const move = async (ports: LoggedPorts) => (await ports.openDrive()).moveFile(scan, { from, to, name: NAME });
    drive.failMove = scan;
    const run = await toolRun(built, async (ports) => {
      const sheets = await ports.openSheets(FINANCE_TARGET);
      const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
      await ports.under("filing", "Filed: exact amount, one open row", async () => {
        await sheets.writeCells(sheetId, [{ row: 1, col: RECEIPT, value: { kind: "fileChip", uri: CHIP(scan) } }]);
        await move(ports).catch(() => {});
      });
    });
    drive.failMove = null;
    /** The next run moves it. */
    const finish = () =>
      toolRun(built, async (ports) => {
        await ports.under("scan", "Filed: its row had it already, and its scan was still in the inbox", () =>
          move(ports),
        );
      });
    return { built, before, change: `${run}-1`, scan, finish };
  }

  it("is undone before the next run, and the preview says that the scan is where it was", async () => {
    const { built, before, change, scan } = await notMoved();
    const seen = await preview(built, changeAt(change));
    expect(seen).toMatchObject({
      undo: [{ effect: "Clears Receipt, leaves Scan 1.pdf in Demo scans, where it is already" }],
      confirm: "Undo Change",
    });
    expect(await confirm<UndoDone>(built, changeAt(change), seen.digest)).toMatchObject([
      200,
      { summary: "Undid 1 change", missed: [] },
    ]);
    expect([month(built), where(built, scan)]).toEqual([before, ["Demo scans", "Scan 1.pdf"]]);
    expect((await preview(built, changeAt(change))).kept[0]!.because).toMatch(/^Already undone on /);
  });

  it("asks again when a run moved the scan since the preview", async () => {
    const { built, change, scan, finish } = await notMoved();
    const { digest } = await preview(built, changeAt(change));
    await finish();
    const [status, body] = await confirm(built, changeAt(change), digest);
    expect([status, body.error]).toEqual([409, UNDO_CHANGED]);
    expect(body.preview!.undo.map((u) => u.effect)).toEqual([`Clears Receipt, moves ${NAME} back`]);
    expect(where(built, scan)).toEqual(["(1) January 2026 Receipts", NAME]);
  });

  it("is undone with the move of the next run, which Undo Last Run refuses and names the filing for", async () => {
    const { built, before, change, scan, finish } = await notMoved();
    await finish();
    expect(await preview(built)).toMatchObject({
      confirm: null,
      kept: [
        {
          because:
            "The receipt is still on its line, so undo its filing instead: Filed the receipt for Demo Bank, 01.01.2026, €1.00, January",
        },
      ],
    });
    const { digest } = await preview(built, changeAt(change));
    expect((await confirm(built, changeAt(change), digest))[0]).toBe(200);
    expect([month(built), where(built, scan)]).toEqual([before, ["Demo scans", NAME]]);
  });

  it("is finished when its undo broke off before the scan went back", async () => {
    const { built, before, change, scan, finish } = await notMoved();
    await finish();
    const { digest } = await preview(built, changeAt(change));
    built.fakes.drive.failMove = scan;
    expect((await confirm(built, changeAt(change), digest))[0]).toBeGreaterThanOrEqual(500);
    built.fakes.drive.failMove = null;
    const rest = await preview(built, changeAt(change));
    expect(rest.undo.map((u) => u.effect)).toEqual([`Moves ${NAME} back`]);
    expect((await confirm(built, changeAt(change), rest.digest))[0]).toBe(200);
    expect([month(built), where(built, scan)]).toEqual([before, ["Demo scans", NAME]]);
  });
});

describe("a filing whose scan's move the log never heard of", () => {
  const NAME = "Demo Bank_€1.11.pdf";
  const MONTH_FOLDER = "(1) January 2026 Receipts";
  const WHAT = `${NAME}, in ${MONTH_FOLDER}`;
  const NOTE = "No receipt needed: bank fee";
  /**
   * Google fails when the filing looks at the scan, which is before the move is logged. `overMark`: the line had an old N/A
   * with its note, and the filing replaced both.
   */
  async function silent({ overMark = false } = {}) {
    const built = await build();
    if (overMark)
      for (const [col, text] of [
        [CATEGORY, "Meals"],
        [DETAILS, NOTE],
        [RECEIPT, "N/A"],
      ] as const)
        type(built, 1, col, text);
    const marked = [
      { tab: JANUARY, row: 1, col: RECEIPT, seen: "N/A" },
      { tab: JANUARY, row: 1, col: DETAILS, seen: NOTE },
    ];
    const before = month(built);
    const { drive } = built.fakes;
    const from = drive.addPath(["2026 Demo Finances", "Demo test", "Demo scans"]);
    const to = drive.addPath(["2026 Demo Finances", "Demo test", MONTH_FOLDER]);
    const scan = drive.putFile(from, "Scan 1.pdf", Buffer.from("scan")).id;
    const move = async (ports: LoggedPorts) => (await ports.openDrive()).moveFile(scan, { from, to, name: NAME });
    const { getFile } = drive;
    drive.getFile = () => Promise.reject(new Error("Drive is down"));
    const run = await toolRun(built, async (ports) => {
      const sheets = await ports.openSheets(FINANCE_TARGET);
      const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
      const write = async () => {
        await sheets.writeCells(sheetId, [
          { row: 1, col: RECEIPT, value: { kind: "fileChip", uri: CHIP(scan) } },
          ...(overMark ? [{ row: 1, col: DETAILS, value: { kind: "clear" } } as const] : []),
        ]);
        await expect(move(ports)).rejects.toThrow("Drive is down");
      };
      const over = overMark ? adminOverwrite(marked) : undefined;
      await ports.under("filing", "Filed: exact amount, one open row", write, over);
    });
    drive.getFile = getFile;
    const finish = () => toolRun(built, (ports) => ports.under("scan", "Moved", async () => void (await move(ports))));
    return { built, before, change: `${run}-1`, scan, finish };
  }

  it("is undone with the scan left where a later run put it, says so before and after, and how to move it back is true", async () => {
    const { built, before, change, scan, finish } = await silent();
    const later = await finish();
    const seen = await preview(built, changeAt(change));
    expect(seen.undo.map((u) => u.effect)).toEqual(["Clears Receipt"]);
    const { when } = (await lastInLog(built)).entry;
    const move =
      `o move it back to Demo scans, go to Run History on the Runs page and undo this change from the run of ${when}: ` +
      `Moved ${NAME} to ${MONTH_FOLDER}.`;
    expect(seen.left).toEqual([{ what: WHAT, how: `Undo this first. Then, t${move}` }]);

    const { drive } = built.fakes;
    const moves = drive.moves.length;
    const [status, done] = await confirm<UndoDone>(built, changeAt(change), seen.digest);
    expect([status, done.summary, done.left]).toEqual([200, "Undid 1 change", [{ what: WHAT, how: `T${move}` }]]);
    expect([month(built), where(built, scan), drive.moves.length]).toEqual([before, [MONTH_FOLDER, NAME], moves]);

    const moveBack = changeAt(`${later}-1`);
    const back = await preview(built, moveBack);
    expect([back.undo[0]!.what, "left" in back]).toEqual([`Moved ${NAME} to ${MONTH_FOLDER}`, false]);
    const [, moved] = await confirm<UndoDone>(built, moveBack, back.digest);
    expect(["left" in moved, where(built, scan)]).toEqual([false, ["Demo scans", NAME]]);
  });

  it("is kept, with nothing written, once a person renamed the scan or typed beside its chip", async () => {
    const changes: ((built: Built, scan: string) => void)[] = [
      ({ fakes }, scan) => void (fileOf(fakes, scan).name = "Mine.pdf"),
      (built) => void (receiptOf(built).text += " and a note"),
    ];
    for (const byHand of changes) {
      const { built, change, scan, finish } = await silent();
      await finish();
      expect(receiptOf(built).text).toBe("Scan 1.pdf");
      byHand(built, scan);
      const then = month(built);
      const seen = await preview(built, changeAt(change));
      expect(seen).toMatchObject({ confirm: null, kept: [{ because: expect.stringContaining("Look at the cell") }] });
      expect((await confirm(built, changeAt(change), seen.digest))[0]).toBe(422);
      expect(month(built)).toEqual(then);
    }
  });

  it("brings an old N/A and its note back, and leaves the scan that a later run renamed where it is", async () => {
    const { built, before, change, scan, finish } = await silent({ overMark: true });
    await finish();
    expect([receiptOf(built).text, shows(built, 1, DETAILS)]).toEqual(["Scan 1.pdf", ""]);
    const moves = built.fakes.drive.moves.length;
    const { digest, left } = await preview(built, changeAt(change));
    expect(left!.map((l) => l.what)).toEqual([WHAT]);
    expect((await confirm(built, changeAt(change), digest))[0]).toBe(200);
    expect([month(built), where(built, scan)]).toEqual([before, [MONTH_FOLDER, NAME]]);
    expect([shows(built, 1, RECEIPT), shows(built, 1, DETAILS)]).toEqual(["N/A", NOTE]);
    expect(built.fakes.drive.moves).toHaveLength(moves);
  });

  it("clears nothing that came later on its line: a note in Details, or the same scan filed there again", async () => {
    const later: ((built: Built, scan: string) => Promise<unknown>)[] = [
      async (built) => type(built, 1, DETAILS, "Agreed with the shop"),
      async (built, scan) => {
        type(built, 1, RECEIPT, "");
        await toolRun(built, async (ports) => {
          const sheets = await ports.openSheets(FINANCE_TARGET);
          const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
          await sheets.writeCells(sheetId, [{ row: 1, col: RECEIPT, value: { kind: "fileChip", uri: CHIP(scan) } }]);
        });
        // As one that somebody else made by its old name.
        receiptOf(built).text = "Scan 1.pdf";
      },
    ];
    for (const change of later) {
      const s = await silent({ overMark: true });
      await s.finish();
      await change(s.built, s.scan);
      const then = [month(s.built), where(s.built, s.scan)];
      const seen = await preview(s.built, changeAt(s.change));
      expect([seen.undo, seen.kept.length, seen.confirm]).toEqual([[], 1, null]);
      expect((await confirm(s.built, changeAt(s.change), seen.digest))[0]).toBe(422);
      expect([month(s.built), where(s.built, s.scan)]).toEqual(then);
    }
  });

  it.each(["Scan 1.pdf", NAME])(
    "leaves a scan that was set aside since in its folder, as %s, and doesn't call that the month's",
    async (name) => {
      const { built, before, change, scan } = await silent();
      const { drive } = built.fakes;
      const from = fileOf(built.fakes, scan).folderId;
      const to = drive.addPath(["2026 Demo Finances", "Demo test", "Not business"]);
      await toolRun(built, async (ports) => {
        await (await ports.openDrive()).moveFile(scan, { from, to, name });
      });
      const moves = drive.moves.length;
      const seen = await preview(built, changeAt(change));
      expect([seen.undo.map((u) => u.effect), "left" in seen]).toEqual([["Clears Receipt"], false]);
      expect((await confirm(built, changeAt(change), seen.digest))[0]).toBe(200);
      expect([month(built), where(built, scan), drive.moves.length]).toEqual([before, ["Not business", name], moves]);
    },
  );

  it("holds the later run's move while the line shows the scan", async () => {
    const { built, finish } = await silent();
    const later = changeAt(`${await finish()}-1`);
    const then = month(built);
    const seen = await preview(built, later);
    const because = expect.stringMatching(/^This file is the receipt on Demo Bank, .*, January: Call support$/);
    expect(seen).toMatchObject({ confirm: null, kept: [{ because }] });
    expect((await confirm(built, later, seen.digest))[0]).toBe(422);
    expect(month(built)).toEqual(then);
  });

  it.each([false, true])(
    "can be undone again after Google failed the write to the line, whether it landed or not (%s)",
    async (landed) => {
      const { built, before, change, scan, finish } = await silent();
      await finish();
      const { digest } = await preview(built, changeAt(change));
      const finance = built.fakes.sheet(FINANCE);
      const { writeCells } = finance;
      finance.writeCells = async (...args) => {
        if (landed) await writeCells.apply(finance, args);
        throw new Error("Sheets is down");
      };
      expect((await confirm(built, changeAt(change), digest))[0]).toBeGreaterThanOrEqual(500);
      finance.writeCells = writeCells;

      const rest = await preview(built, changeAt(change));
      if (landed) expect(rest.kept[0]!.because).toMatch(/^Already undone on /);
      else expect((await confirm(built, changeAt(change), rest.digest))[0]).toBe(200);
      expect([month(built), where(built, scan)]).toEqual([before, [MONTH_FOLDER, NAME]]);
    },
  );

  it("asks again when a run moved the scan since the preview, which said nothing of it", async () => {
    const { built, change, finish } = await silent();
    const seen = await preview(built, changeAt(change));
    expect("left" in seen).toBe(false);
    await finish();
    const [status, body] = await confirm(built, changeAt(change), seen.digest);
    expect([status, body.error, body.preview!.left!.map((l) => l.what)]).toEqual([409, UNDO_CHANGED, [WHAT]]);
  });

  it("is told in Undo Last Run's lines too, and named by its time when a click had moved the scan", async () => {
    const { built, scan } = await silent();
    const { drive } = built.fakes;
    const [from, to] = [
      fileOf(built.fakes, scan).folderId,
      drive.addPath(["2026 Demo Finances", "Demo test", MONTH_FOLDER]),
    ];
    const click = withLog(built.fakes, {
      ...{ run: "20260111-100000-abcdef", person: ADMIN, via: "app", version: "0.0.0", why: "Moved" },
      ...{ holdsLock: false, toolSpreadsheet: { id: TOOL, isProduction: false, label: "the tool spreadsheet" } },
    });
    await click.under("scan", "Moved", async () => {
      await (await click.openDrive()).moveFile(scan, { from, to, name: NAME });
    });
    const { lines } = await undoLast(built);
    expect(lines).toContainEqual(
      expect.stringMatching(
        /^Still in the month's folder: Demo Bank_€1\.11\.pdf, in .* Receipts\. To move it back .* undo this change of \d/,
      ),
    );
    expect(where(built, scan)).toEqual([MONTH_FOLDER, NAME]);
  });
});

describe("an older change, once a later one wrote the same cell", () => {
  /** A run of one change that sets a cell of the month, over whatever it shows. Gives the change's ID. */
  const set = async (built: Built, row: number, col: number, text: string, why = "Set it") => {
    const run = await toolRun(built, async (ports) => {
      const sheets = await ports.openSheets(FINANCE_TARGET);
      const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
      const over = adminOverwrite([{ tab: JANUARY, row, col, seen: shows(built, row, col) }]);
      const value = text === "" ? ({ kind: "clear" } as const) : ({ kind: "text", text } as const);
      await ports.under(why, why, () => sheets.writeCells(sheetId, [{ row, col, value }]), over);
    });
    return `${run}-1`;
  };
  const undoOf = async (built: Built, id: string) => {
    const { digest } = await preview(built, changeAt(id));
    return (await confirm<UndoDone>(built, changeAt(id), digest))[0];
  };

  it("is undone when the later write was logged and then failed", async () => {
    const built = await build();
    const older = await set(built, 1, CATEGORY, "Travel");
    built.fakes.sheet(FINANCE).throwOnTab = JANUARY;
    await expect(set(built, 1, CATEGORY, "Fuel")).rejects.toThrow("Sheets is down");
    built.fakes.sheet(FINANCE).throwOnTab = null;
    expect(await undoOf(built, older)).toBe(200);
    expect(shows(built, 1, CATEGORY)).toBe("Bank Fees");
  });

  it("is undone when the later move of its file was logged and then failed", async () => {
    const built = await build();
    const { change, scan, folder } = await fileScan(built);
    const { drive } = built.fakes;
    const other = drive.addPath(["2026 Demo Finances", "Demo test", "(2) February 2026 Receipts"]);
    drive.failMove = scan;
    const move = toolRun(built, async (ports) => {
      await (await ports.openDrive()).moveFile(scan, { from: folder, to: other, name: "Demo Bank_€1.00.pdf" });
    });
    await expect(move).rejects.toThrow();
    drive.failMove = null;
    expect(await undoOf(built, change)).toBe(200);
    expect(where(built, scan)[0]).toBe("Demo scans");
  });

  it.each(["Fuel", "Travel"])(
    "is undone when a line was removed, an import took its number with %s, and the tab was sorted by date",
    async (category) => {
      const built = await build();
      const older = await set(built, 3, CATEGORY, "Travel");
      const { grid } = built.fakes.sheet(FINANCE).tab(JANUARY);
      grid.splice(1, 1);
      await toolRun(built, async (ports) => {
        const sheets = await ports.openSheets(FINANCE_TARGET);
        const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
        const values = ["01.01.2026", "Imported", "€7.00", category].map((stringValue) => ({
          userEnteredValue: { stringValue },
        }));
        await sheets.batchUpdate([{ appendCells: { sheetId, rows: [{ values }], fields: "userEnteredValue" } }]);
      });
      grid.splice(1, 0, ...grid.splice(3, 1));
      expect(await undoOf(built, older)).toBe(200);
      expect(grid.slice(1).map((r) => r[CATEGORY]!.text)).toEqual([category, "Bank Fees", "Bank Fees"]);
    },
  );

  it("is kept when the later one named the line by an amount that was put back since", async () => {
    const built = await build();
    const older = await set(built, 1, RECEIPT, "N/A");
    const fix = await set(built, 1, 2, "€9.00", "Corrected the amount");
    await set(built, 1, RECEIPT, "");
    await set(built, 1, RECEIPT, "N/A", "Marked it again");
    expect(await undoOf(built, fix)).toBe(200);
    const before = month(built);
    expect((await preview(built, changeAt(older))).kept.map((k) => k.because)).toEqual([
      expect.stringMatching(/^Changed by a later run on .*: Marked it again$/),
    ]);
    expect(await undoOf(built, older)).toBe(422);
    expect(month(built)).toEqual(before);
  });

  it("says a run changed it, though the log has the line under an amount that was put back since", async () => {
    const built = await build();
    const older = await set(built, 1, CATEGORY, "Travel");
    const fix = await set(built, 1, 2, "€9.00");
    await set(built, 1, CATEGORY, "Fuel", "Fuel now");
    expect(await undoOf(built, fix)).toBe(200);
    expect((await preview(built, changeAt(older))).kept.map((k) => k.because)).toEqual([
      expect.stringMatching(/^Changed by a later run on .*: Fuel now$/),
    ]);
  });

  it("says that equal bank lines can't be told apart, not that one changed", async () => {
    const twins = [1, 2].map(() => line("02.01.2026", "Demo Bank", "€1.00", "Bank Fees"));
    const built = await build([line("01.01.2026", "Demo Shop", "€5.00", "Food"), ...twins]);
    const { runId } = await mark(built);
    // The first of the two has gone up by one, so the second stands where it was.
    built.fakes.sheet(FINANCE).tab(JANUARY).grid.splice(1, 1);
    expect((await preview(built, changeAt(`${runId}-1`))).kept.map((k) => k.because)).toEqual([
      "Can't tell which row this was, since another has or had the same date, vendor and amount: Ask support to correct it",
    ]);
  });

  it.each([
    ["where it was", 1],
    ["on a line that has another number by now", 2],
  ])("is kept when the later one set the value again after a person cleared it, %s", async (_where, row) => {
    const built = await build();
    const older = await set(built, 1, RECEIPT, "N/A");
    type(built, 1, RECEIPT, "");
    if (row === 2) {
      built.fakes
        .sheet(FINANCE)
        .tab(JANUARY)
        .grid.splice(1, 0, line("01.01.2026", "Added by hand", "€9.00"));
    }
    const later = await set(built, row, RECEIPT, "N/A", "Set it again");
    const before = month(built);

    expect((await preview(built, changeAt(older))).kept.map((k) => k.because)).toEqual([
      expect.stringMatching(/^Changed by a later run on .*: Set it again$/),
    ]);
    expect(await undoOf(built, older)).toBe(422);
    expect(month(built)).toEqual(before);
    // The later one can be undone, and then the older one has nothing left of its own there.
    expect(await undoOf(built, later)).toBe(200);
    expect(shows(built, row, RECEIPT)).toBe("");
  });

  it("is undone when the later one wrote the same value over it, which changed nothing", async () => {
    const built = await build();
    const older = await set(built, 1, RECEIPT, "N/A");
    await set(built, 1, RECEIPT, "N/A");
    expect(await undoOf(built, older)).toBe(200);
    expect(shows(built, 1, RECEIPT)).toBe("");
  });

  it("is undone when the later one was undone since", async () => {
    const built = await build();
    const older = await set(built, 1, CATEGORY, "Travel");
    const later = await set(built, 1, CATEGORY, "Fuel");
    expect(await undoOf(built, later)).toBe(200);
    expect(await undoOf(built, older)).toBe(200);
    expect(shows(built, 1, CATEGORY)).toBe("Bank Fees");
  });

  it("is undone alone when the later one was to a line that looks the same", async () => {
    const twins = [1, 2, 3].map(() => line("01.01.2026", "Demo Bank", "€1.00", "Bank Fees"));
    const built = await build(twins);
    const { runId } = await mark(built);
    expect(await undoOf(built, `${runId}-1`)).toBe(200);
    expect([1, 2, 3].map((row) => shows(built, row, RECEIPT))).toEqual(["", "N/A", "N/A"]);
  });

  it("is undone when a later import added a line that looks the same, with the same value in it", async () => {
    const built = await build();
    const older = await set(built, 1, CATEGORY, "Travel");
    await toolRun(built, async (ports) => {
      const sheets = await ports.openSheets(FINANCE_TARGET);
      const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
      const values = ["01.01.2026", "Demo Bank", "€1.00", "Travel"].map((stringValue) => ({
        userEnteredValue: { stringValue },
      }));
      await sheets.batchUpdate([{ appendCells: { sheetId, rows: [{ values }], fields: "userEnteredValue" } }]);
    });
    expect(await undoOf(built, older)).toBe(200);
    expect([1, 4].map((row) => shows(built, row, CATEGORY))).toEqual(["Bank Fees", "Travel"]);
  });

  it("leaves a file that a later run filed again after a person took it back out", async () => {
    const built = await build();
    const { change, scan, inbox, folder } = await fileScan(built);
    const { grid } = built.fakes.sheet(FINANCE).tab(JANUARY);
    const filed = structuredClone(grid[1]!);
    fileOf(built.fakes, scan).folderId = inbox;
    await toolRun(built, async (ports) => {
      await (await ports.openDrive()).moveFile(scan, { from: inbox, to: folder, name: "Demo Bank_€1.00.pdf" });
    });
    grid[1] = filed;
    expect((await preview(built, changeAt(change))).kept.map((k) => k.because)).toEqual([
      expect.stringMatching(/^Changed by a later run on /),
    ]);
    expect(where(built, scan)[0]).toBe("(1) January 2026 Receipts");
  });
});

describe("overwritten values", () => {
  it("come back: text over text, newest change first when one cell was written twice", async () => {
    const built = await build([line("06.01.2026", "Demo Market", "€12.34", "Groceries")]);
    const before = month(built);
    const { adminOverwrite } = await import("../src/shared/write-path/admin-overwrite");
    await toolRun(built, async (ports) => {
      const sheets = await ports.openSheets(FINANCE_TARGET);
      const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
      for (const [was, is] of [
        ["Groceries", "Travel"],
        ["Travel", "Fuel"],
      ] as const) {
        const over = adminOverwrite([{ tab: JANUARY, row: 1, col: CATEGORY, seen: was }]);
        const write = [{ row: 1, col: CATEGORY, value: { kind: "text", text: is } as const }];
        await ports.under(is, `Set ${is}`, () => sheets.writeCells(sheetId, write), over);
      }
    });
    expect(shows(built, 1, CATEGORY)).toBe("Fuel");
    const { done } = await undoLast(built);
    expect(done).toMatchObject({ outcome: "finished", counts: { undone: 2 } });
    expect(month(built)).toEqual(before);
  });
});
