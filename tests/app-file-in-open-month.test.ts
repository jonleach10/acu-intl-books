// Filing a receipt on a line of the one month of a finished year that is open for changes, through the app's HTTP API on the
// fakes: what finds the line, what the click writes, the month closed at each moment of it, a stop at each write, and the
// undo. Made-up data only.

import { describe, expect, it } from "vitest";
import type {
  FoundBankLines,
  LineOffer,
  MonthsView,
  OpenedChanges,
  ReceiptFiled,
  ReceiptNotFiled,
  ScanDetail,
  UndoPreview,
  WaitingReceipts,
} from "../src/app/api";
import { HALF_FILED } from "../src/app/server/file-receipt";
import { monthWasClosed } from "../src/app/server/month-words";
import { cell } from "../src/sandbox/fakes/sheets";
import { monthFolderPath, resolveDriveTarget } from "../src/shared/config";
import { FINANCE_SHEETS_TAB } from "../src/shared/finance-sheets/list";
import { bankLineKey } from "../src/shared/items/key";
import { ITEMS_TAB, readLines, stateOf } from "../src/shared/items/line";
import { BY_HAND_SAYS } from "../src/tools/receipts-inbox/by-hand";
import { lockRecord, post, PROGRAM, readLog, TOOL } from "./helpers/app-context";
import { add2025, addOpenColumns, allOf, APRIL, BAKERY, LAST, MARCH, openElsewhere } from "./helpers/finished-year";
import { HEADERS } from "./helpers/line-app";
import { FOLDERS, itemOn, type ReceiptsApp, receiptsApp } from "./helpers/receipts-app";

const RECEIPT = HEADERS.indexOf("Receipt");
const UNSURE = 3;
const MARCHS_FOLDER = monthFolderPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), 2025, 3);
const ON = { year: 2025, key: bankLineKey(BAKERY) };
const LATE = "Example Bakery\n05.03.2025\nSumme 14,43 EUR\nKartenzahlung";
const CLOSED = monthWasClosed("March 2025");

const months = (w: ReceiptsApp) => w.ok<MonthsView>("/api/months");
/** As the page does it: the months are read again after it. */
async function set(w: ReceiptsApp, to: "open" | "close", key = "2025-03"): Promise<void> {
  expect((await post(w.app, `/api/months/${key}/${to}`)).status).toBe(200);
  await months(w);
}

/** A receipt of March 2025 in this year's inbox, with an item, and 2025 finished. */
async function world({ opened = "2025-03", folder = true } = {}) {
  const w = await receiptsApp({ opensMonths: true });
  const last = await add2025(w);
  addOpenColumns(w);
  if (folder) w.fakes.drive.addPath(MARCHS_FOLDER);
  const scan = w.put(FOLDERS.inbox, "Late.pdf", LATE);
  await w.items([itemOn(UNSURE, scan)]);
  await months(w);
  if (opened !== "") await set(w, "open", opened);
  return { ...w, last, scan };
}
type World = Awaited<ReturnType<typeof world>>;

const page = (w: World) => w.ok<ScanDetail>(`/api/scans/${w.scan}`);
const search = async (w: World, q: string, more = "") =>
  (await w.ok<FoundBankLines>(`/api/scans/${w.scan}/bank-lines?q=${encodeURIComponent(q)}${more}`)).lines;
const offer = (w: World) =>
  w.ok<LineOffer>(`/api/scans/${w.scan}/offer?year=${ON.year}&key=${encodeURIComponent(ON.key)}`);
async function send(w: World, mark: string) {
  const res = await post(w.app, `/api/scans/${w.scan}/file`, { line: ON, mark });
  return { status: res.status, body: (await res.json()) as ReceiptFiled & ReceiptNotFiled };
}
const file = async (w: World) => send(w, (await offer(w)).offer!.mark);

/** The receipt's file on March's line. */
const onLine = (w: World) => /\/d\/([^/]+)/.exec(w.last.cellAt(MARCH, 2, RECEIPT).chipUris[0] ?? "")?.[1] ?? null;
const lies = ({ fakes: { drive }, scan }: World): string => {
  const at = drive.files.find((f) => f.id === scan)!.folderId;
  return at === drive.addPath(FOLDERS.inbox) ? "inbox" : at === drive.addPath(MARCHS_FOLDER) ? "March" : "elsewhere";
};
const item = ({ fakes }: World) =>
  stateOf(readLines(fakes.sheet(TOOL).tab(ITEMS_TAB).grid)[0] as Parameters<typeof stateOf>[0]);
const stands = (w: World) => [onLine(w) === w.scan, lies(w), item(w)];
const OPEN = [false, "inbox", "open"];
const FILED = [true, "March", "closed"];
const rows = async (w: World) => (await readLog(w.fakes, w.toolFolder)).rows;

/** Closes the month on another Mac as the next click reads the list for the `nth` time. */
function closedAtRead(w: World, nth: number): () => number {
  let reads = 0;
  w.fakes.sheet(TOOL).onRead = (title) => {
    if (title === FINANCE_SHEETS_TAB && ++reads === nth) openElsewhere(w, "");
  };
  return () => reads;
}

describe("the lines of the open month", () => {
  it("are found by a search while it is open, and never suggested", async () => {
    const w = await world({ opened: "" });
    expect(await search(w, "14.43")).toEqual([]);
    await set(w, "open");
    expect((await search(w, "14.43")).map(({ year, key }) => ({ year, key }))).toEqual([ON]);
    expect((await page(w)).bank!.lines.filter((l) => l.year === 2025)).toEqual([]);
    await set(w, "close");
    expect(await search(w, "14.43")).toEqual([]);
  });

  it("are that month's alone, and none is offered as what a receipt is a copy of", async () => {
    const w = await world({ opened: "2025-04" });
    expect(await search(w, "14.43")).toEqual([]);
    expect(await offer(w)).toEqual({ offer: null, why: BY_HAND_SAYS.lineGone });
    expect((await search(w, "5.55")).map((l) => l.year)).toEqual([2025]);
    expect(await search(w, "5.55", "&taken=1")).toEqual([]);
  });

  it("have a look list the month's own folder and no other of the year, its inbox neither", async () => {
    const w = await world({ opened: "" });
    const { drive } = w.fakes;
    const of2025 = drive.addPath(MARCHS_FOLDER.slice(0, -1));
    const its = drive.folders.filter((f) => f.parentId === of2025);
    expect(its.map((f) => f.name)).toContain(FOLDERS.inbox.at(-1));
    const listed = new Set<string>();
    const { listFiles } = drive;
    drive.listFiles = async (id) => {
      listed.add(id);
      return listFiles.call(drive, id);
    };
    await set(w, "open");
    await page(w);
    expect(its.filter((f) => listed.has(f.id)).map((f) => f.name)).toEqual([MARCHS_FOLDER.at(-1)]);
  });
});

describe("filing a receipt on one", () => {
  it("writes that line's Receipt, moves the file to the month's folder and closes the item, in one change", async () => {
    const w = await world();
    const [tabs] = allOf(w.last);
    const { offer: offered } = await offer(w);
    expect(offered!.filesTo).toEqual({
      folder: MARCHS_FOLDER.at(-1),
      name: "Example Bakery_€14.43_05.03.2025.pdf",
    });
    const before = (await rows(w)).length;

    const { status, body } = await send(w, offered!.mark);

    expect([status, body.change]).toEqual([200, expect.any(String)]);
    expect(stands(w)).toEqual(FILED);
    expect(new Set((await rows(w)).slice(before).map((r) => r.change))).toEqual(new Set([body.change]));
    // That one cell, and nothing else of the year.
    w.last.tab(MARCH).grid[2]![RECEIPT] = cell("");
    expect(allOf(w.last)[0]).toEqual(tabs);
  });

  it("is then told on the receipt's page and at the closing", async () => {
    const w = await world();
    await file(w);
    expect(await page(w)).toMatchObject({ state: "filed", on: ON, finish: null });
    expect((await w.ok<WaitingReceipts>("/api/scans")).receipts).toEqual([]);
    expect((await w.ok<OpenedChanges>("/api/months/2025-03/changes")).changes).toEqual([
      "Filed the receipt for Example Bakery, 05.03.2025, €14.43, March",
    ]);
  });

  it("asked twice at once, files once", async () => {
    const w = await world();
    const { mark } = (await offer(w)).offer!;
    const before = new Set((await rows(w)).map((r) => r.change)).size;
    expect((await Promise.all([send(w, mark), send(w, mark)])).map((r) => r.status)).toEqual([200, 200]);
    expect(stands(w)).toEqual(FILED);
    expect(new Set((await rows(w)).map((r) => r.change)).size).toBe(before + 1);
  });

  it("makes the month's folder under the run lock when the year has none", async () => {
    const w = await world({ folder: false });
    const { drive } = w.fakes;
    const { createFolder } = drive;
    const held: string[] = [];
    drive.createFolder = (...args) => {
      held.push(lockRecord(w.fakes).what);
      return createFolder.apply(drive, args);
    };
    expect((await file(w)).status).toBe(200);
    expect(held).toEqual(["File a receipt"]);
    expect(stands(w)).toEqual(FILED);
  });

  it("is refused when the line got a receipt or another vendor meanwhile", async () => {
    for (const [col, now] of [
      [RECEIPT, cell("by post")],
      [HEADERS.indexOf("Vendor"), cell("Example Bistro")],
    ] as const) {
      const w = await world();
      const { mark } = (await offer(w)).offer!;
      w.last.tab(MARCH).grid[2]![col] = now;
      const was = allOf(w.last);
      expect((await send(w, mark)).status).toBe(409);
      expect([allOf(w.last), lies(w), item(w)]).toEqual([was, "inbox", "open"]);
    }
  });
});

describe("the month closed in the middle of a click", () => {
  it("before it: nothing is written", async () => {
    const w = await world();
    const { mark } = (await offer(w)).offer!;
    await set(w, "close");
    const before = (await rows(w)).length;
    const { status, body } = await send(w, mark);
    expect([status, body.error]).toEqual([expect.any(Number), BY_HAND_SAYS.lineGone]);
    expect(status).not.toBe(200);
    expect([stands(w), (await rows(w)).length]).toEqual([OPEN, before]);
  });

  it("between its looks and its first write: nothing is written or logged", async () => {
    const w = await world();
    const { mark } = (await offer(w)).offer!;
    const before = (await rows(w)).length;
    const reads = closedAtRead(w, 2);
    const { status, body } = await send(w, mark);
    expect([status, body.error, reads()]).toEqual([409, CLOSED, 2]);
    expect([stands(w), (await rows(w)).length]).toEqual([OPEN, before]);
  });

  it("just before the line's write: the line stays as it is, and the same click files it once the month is open", async () => {
    const w = await world();
    const { mark } = (await offer(w)).offer!;
    const was = allOf(w.last);
    const reads = closedAtRead(w, 3);
    const { status, body } = await send(w, mark);
    expect([status, reads()]).toEqual([502, 3]);
    expect(body.error).toContain(HALF_FILED);
    expect(body.done).toEqual(["What was decided about the receipt is saved."]);
    expect(body.left).toEqual(expect.arrayContaining(["The receipt isn't on the bank line.", CLOSED]));
    // It says what to do, so there is no problem to report.
    expect(body).not.toHaveProperty("problemId");
    expect([allOf(w.last), stands(w)]).toEqual([was, OPEN]);

    await months(w);
    await set(w, "open");
    expect((await file(w)).status).toBe(200);
    expect(stands(w)).toEqual(FILED);
  });

  it("the same with nothing to save on the receipt before the line: the click is refused whole", async () => {
    const w = await world();
    w.read(w.scan, { amount: "€14.43", date: "05.03.2025" }, "before");
    await w.fakes.clock.advance(5 * 60_000);
    const { mark } = (await offer(w)).offer!;
    const before = (await rows(w)).length;
    closedAtRead(w, 3);
    const { status, body } = await send(w, mark);
    expect([status, body.error]).toEqual([422, CLOSED]);
    expect([stands(w), (await rows(w)).length]).toEqual([OPEN, before]);
  });

  it("after the line's write: the file still moves, so that nothing is left half done", async () => {
    const w = await world();
    const { mark } = (await offer(w)).offer!;
    const { moveFile } = w.fakes.drive;
    w.fakes.drive.moveFile = async (...args) => {
      openElsewhere(w, "");
      return moveFile.apply(w.fakes.drive, args);
    };
    expect((await send(w, mark)).status).toBe(200);
    expect(stands(w)).toEqual(FILED);
  });
});

describe("a filing that Google breaks off", () => {
  const down = () => Promise.reject(new Error("socket hang up"));
  type Breaks = (w: World) => () => void;
  const drive =
    (name: "setProperties" | "moveFile"): Breaks =>
    ({ fakes }) => {
      const was = fakes.drive[name];
      fakes.drive[name] = down;
      return () => void Object.assign(fakes.drive, { [name]: was });
    };
  const sheet =
    (id: string): Breaks =>
    ({ fakes }) => {
      const of = fakes.sheet(id);
      const { writeCells, batchUpdate } = of;
      // The run lock's record isn't written by a click that makes no folder.
      Object.assign(of, { writeCells: down, batchUpdate: down });
      return () => void Object.assign(of, { writeCells, batchUpdate });
    };

  it.each<[string, Breaks, unknown[]]>([
    ["what was decided", drive("setProperties"), OPEN],
    ["the line", sheet(LAST), OPEN],
    ["the move", drive("moveFile"), [true, "inbox", "open"]],
    ["the item", sheet(TOOL), [true, "March", "open"]],
  ])("at %s is finished from the receipt's page", async (_at, breaks, half) => {
    const w = await world();
    const mend = breaks(w);
    expect((await file(w)).status).toBe(502);
    expect(stands(w)).toEqual(half);
    mend();
    const { finish } = await page(w);
    expect(finish !== null).toBe(half[0]);
    const { status } = await (finish === null ? file(w) : send(w, finish.mark));
    expect([status, stands(w)]).toEqual([200, FILED]);
  });

  // Once the month is closed no page knows that a line has the receipt, and it would be filed a second time.
  it("is told of before the month is closed, until it is finished or undone", async () => {
    const half = async (w: World) => {
      const { halfFiled = 0 } = await w.ok<OpenedChanges>("/api/months/2025-03/changes");
      return halfFiled;
    };
    for (const end of ["finished", "undone"]) {
      const w = await world();
      expect(await half(w)).toBe(0);
      const { offer: offered } = await offer(w);
      const mend = drive("moveFile")(w);
      const { status, body } = await send(w, offered!.mark);
      mend();
      expect([status, stands(w), await half(w)]).toEqual([502, [true, "inbox", "open"], 1]);
      if (end === "finished") expect((await send(w, (await page(w)).finish!.mark)).status).toBe(200);
      else {
        const path = `/api/undo/changes/${body.change!}`;
        const { digest } = await w.ok<UndoPreview>(path);
        expect((await post(w.app, path, { digest })).status).toBe(200);
      }
      expect([stands(w), await half(w)]).toEqual([end === "finished" ? FILED : OPEN, 0]);
    }
  });

  it("isn't finished in a month that was closed since, until it is open again", async () => {
    const w = await world();
    const { mark } = (await offer(w)).offer!;
    const mend = drive("moveFile")(w);
    expect((await send(w, mark)).status).toBe(502);
    mend();
    closedAtRead(w, 2);
    const { status, body } = await send(w, mark);
    expect([status, body.error]).toEqual([422, CLOSED]);
    expect(stands(w)).toEqual([true, "inbox", "open"]);

    await months(w);
    await set(w, "open");
    const { finish } = await page(w);
    expect((await send(w, finish!.mark)).status).toBe(200);
    expect(stands(w)).toEqual(FILED);
  });
});

describe("the undo of a filing there", () => {
  const undo = async (w: World, change: string) => {
    const path = `/api/undo/changes/${change}`;
    const preview = await w.ok<UndoPreview>(path);
    return { preview, send: () => post(w.app, path, { digest: preview.digest }) };
  };

  it("empties the line, puts the file back in this year's inbox and opens the item", async () => {
    const w = await world();
    const { body } = await file(w);
    const { send } = await undo(w, body.change!);
    expect((await send()).status).toBe(200);
    expect(stands(w)).toEqual(OPEN);
  });

  it("changes nothing at all once the month is closed, and works once it is open again", async () => {
    const w = await world();
    const { body } = await file(w);
    await set(w, "close");
    const shut = await undo(w, body.change!);
    expect(shut.preview.kept[0]!.because).toMatch(/^March 2025 is finished: Open it for changes/);
    expect((await shut.send()).status).toBe(422);
    expect(stands(w)).toEqual(FILED);

    await set(w, "open");
    expect((await (await undo(w, body.change!)).send()).status).toBe(200);
    expect(stands(w)).toEqual(OPEN);
  });
});

it("another month's line takes no receipt while April is the one that is open, whatever the click says", async () => {
  const w = await world();
  const { mark } = (await offer(w)).offer!;
  await set(w, "close");
  await set(w, "open", "2025-04");
  expect(w.last.tab(APRIL)).toBeDefined();
  const was = allOf(w.last);
  expect((await send(w, mark)).body.error).toBe(BY_HAND_SAYS.lineGone);
  expect([allOf(w.last), stands(w)]).toEqual([was, OPEN]);
});
