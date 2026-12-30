// A finished year, through the app's HTTP API on the fakes: its months can be read, nothing writes to its sheet, and it
// never stands in the way of the open years. Every way into a finance sheet is tried beside it. Made-up data only.

import { describe, expect, it } from "vitest";
import type {
  FinishedYearView,
  LineDetail,
  LineOffer,
  LineSaved,
  MonthsView,
  ScanDetail,
  UndoPreview,
} from "../src/app/api";
import { yearUnread } from "../src/app/server/routes/finished-years";
import { googleDown } from "../src/sandbox/fakes/google-down";
import type { FakeDrive } from "../src/sandbox/fakes/drive";
import { cell } from "../src/sandbox/fakes/sheets";
import { receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { FINANCE_SHEETS_TAB } from "../src/shared/finance-sheets/list";
import { finishedSheetTarget, yearIsFinished } from "../src/shared/finance-sheets/open";
import { notInTestFolder } from "../src/shared/finance-sheets/test-copy";
import { bankLineKey } from "../src/shared/items/key";
import type { SheetsPorts } from "../src/shared/ports";
import { buildUpdateCellsRequest } from "../src/shared/sheet-cells";
import { SHEETS_METHODS } from "../src/shared/write-path/run";
import { BY_HAND_SAYS } from "../src/tools/receipts-inbox/by-hand";
import { type Built, events, FINANCE, get, post, PROGRAM, readLog, TOOL } from "./helpers/app-context";
import { csv, form, withCookie } from "./helpers/bank-import";
import { json, launch, WAYS, worked, worldOf } from "./helpers/finance-sheet-ways";
import {
  add2025,
  allOf,
  APRIL,
  BAKERY,
  CAFE,
  FEE_ROW,
  finish2025,
  FINISHED_ON,
  LAST,
  MARCH,
} from "./helpers/finished-year";
import { HEADERS, itemOn, linePath, OCTOBER } from "./helpers/line-app";
import { FOLDERS, itemOn as itemOnScan, receiptsApp } from "./helpers/receipts-app";
import { countRequests } from "./helpers/requests";
import { listSheets } from "./helpers/settings";
import { FINISHED, twoYears, YEAR_END } from "./helpers/two-years";

const RECEIPT = HEADERS.indexOf("Receipt");
const CATEGORY = HEADERS.indexOf("Category");
const [UNSURE, RECHECK] = [3, 9] as const;

/** The page has read the months by the time a year is opened, and the list of years with them. */
async function year(built: Pick<Built, "app">): Promise<FinishedYearView> {
  await months(built);
  return json(get(built.app, "/api/years/2025"));
}
const months = (built: Pick<Built, "app">) => json<MonthsView>(get(built.app, "/api/months"));
const errorOf = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];

/** Starts a run by its answer and follows it to its end. */
async function ended(built: Pick<Built, "app">, res: Response): Promise<void> {
  if (!res.headers.get("content-type")?.includes("json")) return;
  const { runId } = (await res.clone().json()) as { runId?: string };
  if (runId !== undefined) await events(built.app, runId);
}

/** The folders whose files Drive was asked for. */
function foldersListed(drive: FakeDrive): string[] {
  const folders: string[] = [];
  const { listFiles } = drive;
  drive.listFiles = (id) => {
    folders.push(id);
    return listFiles.call(drive, id);
  };
  return folders;
}

describe("a finished year's sheet", () => {
  it.each(Object.keys(WAYS))("isn't opened, nor its inbox, and doesn't stop %s", async (way) => {
    const alone = await worldOf(way);
    const before = launch(alone);
    const without = await (await WAYS[way]!(alone))(before.app);
    await ended(before, without);

    const built = await worldOf(way);
    const last = await add2025(built);
    const was = allOf(last);
    const send = await WAYS[way]!(built);
    const { drive } = built.fakes;
    const inbox = drive.addPath(receiptsInboxPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), 2025));
    const folders = foldersListed(drive);
    const beside = launch(built);
    const res = await send(beside.app);
    await ended(beside, res);

    expect(res.status).toBe(without.status);
    expect(beside.opened).toContain(FINANCE);
    expect(beside.opened).not.toContain(LAST);
    expect(folders).not.toContain(inbox);
    expect(allOf(last)).toEqual(was);
  });

  it("only reads, whoever opens it, and every method that writes is refused before Google", async () => {
    const built = await worked();
    const last = await add2025(built);
    const was = allOf(last);
    const { ctx } = launch(built);
    const { program } = await ctx.settings.read({ fresh: true });
    const deps = ctx.runDeps(program);
    const logged = deps.logged({ runId: "20261102-090000-abcdef", person: "Demo", why: "Demo", holdsLock: false });
    const itself = { id: LAST, isProduction: false, label: "2025" };
    const writes = (Object.keys(SHEETS_METHODS) as (keyof SheetsPorts)[]).filter((m) => SHEETS_METHODS[m] === "write");
    const says = yearIsFinished(2025);
    const write = { row: FEE_ROW, col: RECEIPT, value: { kind: "text", text: "N/A" } } as const;
    for (const ports of [ctx.portsFor(program), deps.unlogged as typeof logged, logged]) {
      const sheets = await ports.openSheets(itself);
      for (const method of writes.filter((m) => ports !== logged || m === "writeCells"))
        await expect((sheets[method] as (...args: unknown[]) => Promise<unknown>)(1, [write])).rejects.toThrow(says);
      // The view that reads the year, by a tab's number in it.
      const view = await ports.openSheets(finishedSheetTarget(program, 2025, { production: false })!);
      const { sheetId } = (await view.listTabs()).find((t) => t.title === MARCH)!;
      await expect(view.writeCells(sheetId, [write])).rejects.toThrow(says);
      await expect(view.batchUpdate([buildUpdateCellsRequest(sheetId, write)])).rejects.toThrow(says);
    }
    expect(allOf(last)).toEqual(was);
  });

  it("isn't opened outside the test folder, and the page says so", async () => {
    const built = await worked();
    await add2025(built);
    const { drive } = built.fakes;
    const folderId = drive.addPath(["2025 Demo Finances"]);
    Object.assign(
      drive.files.find((f) => f.id === LAST)!,
      { folderId, parents: [folderId] },
    );
    const { app, opened } = launch(built);
    expect(await errorOf(await get(app, "/api/years/2025"))).toEqual([
      502,
      notInTestFolder("The finance sheet for 2025"),
    ]);
    expect(opened).not.toContain(LAST);
  });
});

describe("reading a finished year", () => {
  it("is named with the months and in none of their counts, and costs them no request", async () => {
    const built = await worked();
    const asked = async () => {
      const { names } = countRequests(built.fakes, { [TOOL]: "tool", [FINANCE]: "2026", [LAST]: "2025" });
      const view = await months(built);
      return { view, names: [...names] };
    };
    await months(built);
    const alone = await asked();
    await add2025(built);
    await months(built);
    const beside = await asked();

    expect(beside.view).toEqual({
      ...alone.view,
      finishedYears: [{ year: 2025, finishedOn: FINISHED_ON, canOpen: false, opened: null }],
    });
    expect(alone.view.finishedYears).toEqual([]);
    expect(beside.names).toEqual(alone.names);
  });

  it("gives its months, oldest first, with every bank line, its Tag and its receipt", async () => {
    const built = await worked();
    const last = await add2025(built);
    last.tab(MARCH).grid[4]![RECEIPT] = cell("Receipt", {
      chipUris: ["https://drive.google.com/file/d/demo-kiosk/view"],
    });
    const view = await year(built);

    expect(view).toMatchObject({ year: 2025, finishedOn: FINISHED_ON, sheet: "test copy", readOn: "02.11.2026" });
    expect(view.months.map((m) => [m.key, m.name, m.lines.length])).toEqual([
      ["2025-03", "March 2025", 4],
      ["2025-04", "April 2025", 1],
    ]);
    expect(view.months[0]!.lines.map((l) => [l.vendor, l.category, l.tag, l.receipt.kind])).toEqual([
      ["Example Cafe", "", "", "none"],
      ["Example Bakery", "Groceries", "Events", "none"],
      ["Demo Bank", "Bank Fees", "", "none"],
      ["Example Kiosk", "Travel", "", "file"],
    ]);
  });

  it("works for a sheet with no Tag column", async () => {
    const built = await worked();
    const last = await add2025(built);
    const { grid } = last.tab(APRIL);
    last.tab(APRIL).grid = grid.map((row) => row.filter((_, col) => col !== HEADERS.indexOf("Tag")));
    expect((await year(built)).months[1]!.lines.map((l) => [l.category, l.tag])).toEqual([["Books", ""]]);
  });

  it("is refused for a year that is open, or isn't in the list", async () => {
    const built = await worked();
    await add2025(built);
    for (const other of ["2026", "2024", "last"])
      expect((await get(built.app, `/api/years/${other}`)).status).toBe(404);
  });

  it("names the year when its sheet can't be read, and the open years still show", async () => {
    const built = await worked();
    const last = await add2025(built);
    await months(built);
    last.listTabs = () => Promise.reject(googleDown(LAST));
    expect(await errorOf(await get(built.app, "/api/years/2025"))).toEqual([502, yearUnread(2025)]);
    expect((await months(built)).months.map((m) => m.name)).toEqual(["October 2026"]);
    expect(built.served.join("\n")).not.toContain(LAST);
  });
});

describe("what a finished year leaves in the list of items", () => {
  it("asks for nothing on its bank lines or its cash, and a receipt that waits stays", async () => {
    const built = await receiptsApp();
    await add2025(built);
    const scan = built.put(FOLDERS.inbox, "Scan 1.pdf");
    const month = { year: 2025, month: 3 };
    await built.items([
      itemOn(CAFE, RECHECK, { key: { kind: RECHECK, subject: CAFE, fingerprint: "abcdefg" }, month }),
      itemOnScan(UNSURE, scan, { month }),
    ]);
    const { items } = await months(built);
    expect(items.open.filter((i) => i.kind === RECHECK)).toEqual([]);
    expect(items.open.filter((i) => i.kind === UNSURE)).toHaveLength(1);

    // Open again, its line's item is back.
    finish2025(built, "");
    expect((await months(built)).items.open.filter((i) => i.kind === RECHECK)).toHaveLength(1);
  });
});

describe("a click from before the year was finished", () => {
  it("sets no Category on its line, and says why", async () => {
    const built = await worked();
    const last = await add2025(built, "");
    await months(built);
    const { seen } = await json<LineDetail>(get(built.app, linePath(CAFE)));
    finish2025(built);
    const was = allOf(last);
    const res = await post(built.app, `${linePath(CAFE)}/category`, { category: "Books", seen });
    expect(await errorOf(res)).toEqual([409, yearIsFinished(2025)]);
    expect(allOf(last)).toEqual(was);
  });

  it("files no receipt on its line", async () => {
    const built = await receiptsApp();
    const last = await add2025(built);
    const scan = built.put(FOLDERS.inbox, "Scan 1.pdf");
    await built.items([itemOnScan(UNSURE, scan)]);
    const was = allOf(last);
    const line = { year: 2025, key: bankLineKey(BAKERY) };
    const { aside } = await built.ok<ScanDetail>(`/api/scans/${scan}`);
    const res = await post(built.app, `/api/scans/${scan}/file`, { line, mark: aside!.mark });
    expect(res.status).toBe(422);
    expect(allOf(last)).toEqual(was);
    expect((await built.fakes.drive.getFile(scan)).parents).toEqual([built.fakes.drive.addPath(FOLDERS.inbox)]);
  });

  it.each([false, true])(
    "files nothing on the line it was offered for, with others in line before it or not (%s)",
    async (behind) => {
      const built = await receiptsApp();
      const last = await add2025(built, "");
      const late = "Example Bakery\n05.03.2025\nSumme 14,43 EUR\nKartenzahlung";
      const scan = built.put(FOLDERS.inbox, "Late.pdf", late);
      await built.items([itemOnScan(UNSURE, scan)]);
      const line = { year: 2025, key: bankLineKey(BAKERY) };
      const at = `/api/scans/${scan}/offer?year=${line.year}&key=${encodeURIComponent(line.key)}`;
      const { offer } = await built.ok<LineOffer>(at);
      finish2025(built);
      // The log is a file too, so nothing is logged either.
      const all = () => structuredClone([allOf(last), allOf(built.fakes.sheet(TOOL)), built.fakes.drive.files]);
      const was = all();
      const body = { line, mark: offer!.mark, ...(behind ? { behind } : {}) };
      expect(await errorOf(await post(built.app, `/api/scans/${scan}/file`, body))).toEqual([
        422,
        BY_HAND_SAYS.lineGone,
      ]);
      expect(all()).toEqual(was);
    },
  );

  it("imports nothing from a file that was looked at while the year was open", async () => {
    const w = await twoYears();
    const sent = async (path: string, digest?: string): Promise<Response> => {
      const body = form(csv(...YEAR_END));
      if (digest !== undefined) body.set("digest", digest);
      return w.app.request(path, { method: "POST", headers: withCookie, body });
    };
    const { digest } = await json<{ digest: string }>(sent("/api/import/preview"));
    await listSheets(w.fakes, TOOL, ...FINISHED);
    const all = () => [allOf(w.finance), allOf(w.next)];
    const was = all();
    const res = await sent("/api/import", digest);
    await ended(w, res);
    expect(await errorOf(res)).toEqual([
      409,
      "2026 is finished, but this file has 2 rows from 2026 that aren't in its finance sheet. Call support.",
    ]);
    expect(all()).toEqual(was);
  });

  it("undoes no change to its line, and the preview says that the year is finished", async () => {
    const built = await worked();
    const last = await add2025(built, "");
    await months(built);
    const { seen } = await json<LineDetail>(get(built.app, linePath(CAFE)));
    const { change } = await json<LineSaved>(
      post(built.app, `${linePath(CAFE)}/category`, { category: "Books", seen }),
    );
    finish2025(built);
    const was = allOf(last);
    const path = `/api/undo/changes/${change!}`;
    // The page's read right after a save goes by that save's Settings, so this preview still offers the undo.
    await months(built);
    const early = await json<UndoPreview>(get(built.app, path));
    expect(early.undo).toHaveLength(1);
    expect((await post(built.app, path, { digest: early.digest })).status).toBe(409);
    expect(allOf(last)).toEqual(was);

    await months(built);
    const preview = await json<UndoPreview>(get(built.app, path));
    expect(preview.undo).toEqual([]);
    expect(preview.kept.map((k) => k.because)).toEqual(["2025 is finished, so this can't be undone"]);
    expect((await post(built.app, path, { digest: preview.digest })).status).toBe(422);
    expect(allOf(last)).toEqual(was);
    expect(last.cellAt(MARCH, 1, CATEGORY).text).toBe("Books");
  });

  it("undoes a run in the open year alone, and keeps what it did in the finished one", async () => {
    const built = await worked();
    const last = await add2025(built, "");
    const october = built.fakes.sheet(FINANCE);
    october.tab(OCTOBER).grid[3]![RECEIPT] = cell("");
    await ended(built, await post(built.app, "/api/runs", { kind: "mark-no-receipt" }));
    expect([last.cellAt(MARCH, FEE_ROW, RECEIPT).text, october.cellAt(OCTOBER, 3, RECEIPT).text]).toEqual([
      "N/A",
      "N/A",
    ]);
    finish2025(built);
    const was = allOf(last);

    await months(built);
    const { digest, undo, kept } = await json<UndoPreview>(get(built.app, "/api/undo/last-run"));
    expect([undo.length, kept.map((k) => k.because)]).toEqual([1, ["2025 is finished, so this can't be undone"]]);
    await ended(built, await post(built.app, "/api/undo/last-run", { digest }));

    expect(october.cellAt(OCTOBER, 3, RECEIPT).text).toBe("");
    expect(allOf(last)).toEqual(was);
    const { runs } = await readLog(built.fakes, built.toolFolder);
    expect(runs.at(-1)!.stopped).toBe(false);
  });

  it("starts no undo of the last run that was looked at while the year was open", async () => {
    const built = await worked();
    const last = await add2025(built, "");
    await ended(built, await post(built.app, "/api/runs", { kind: "mark-no-receipt" }));
    const { digest, undo } = await json<UndoPreview>(get(built.app, "/api/undo/last-run"));
    expect(undo).toHaveLength(1);
    finish2025(built);
    const was = allOf(last);
    const res = await post(built.app, "/api/undo/last-run", { digest });
    await ended(built, res);
    expect(res.status).toBe(409);
    expect(allOf(last)).toEqual(was);
  });

  it.each(["/api/runs", "/api/import", "/api/import/finish", "/api/undo/last-run"])(
    "is told from the list as it is when a run starts: POST %s",
    async (path) => {
      const built = await worked();
      await months(built);
      const { reads } = built.fakes.sheet(TOOL);
      const before = reads.get(FINANCE_SHEETS_TAB)!;
      await post(built.app, path, { kind: "mark-no-receipt", digest: "none" });
      expect(reads.get(FINANCE_SHEETS_TAB)).toBeGreaterThan(before);
    },
  );
});
