// Setting a receipt aside through the app's HTTP API, in-process on the fakes: the click, its undo, each answer it can get
// and the pages after it. What a click plans and writes is tests/receipts-inbox-by-hand.test.ts's. Synthetic data only.

import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type {
  FoundBankLines,
  LineOffer,
  LogRunView,
  LogView,
  MonthsView,
  ReceiptFiled,
  ReceiptNotFiled,
  ScanDetail,
  SetAsideBody,
  UndoDone,
  UndoPreview,
  WaitingReceipts,
} from "../src/app/api";
import { HALF_ASIDE } from "../src/app/server/file-receipt";
import { NOT_ASIDE } from "../src/app/server/routes/receipts";
import { memoryScanDisk } from "../src/sandbox/fakes/scan-disk";
import { cell, sheetRow } from "../src/sandbox/fakes/sheets";
import { monthFolderPath, receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { ITEM_COLUMNS, ITEMS_TAB, readLines, stateOf } from "../src/shared/items/line";
import { BY_HAND_CHANGED, BY_HAND_SAYS } from "../src/tools/receipts-inbox/by-hand";
import { readStored } from "../src/tools/receipts-inbox/stored-scan";
import {
  type Built,
  buildApp,
  events,
  FINANCE,
  gate,
  get,
  lockRecord,
  plantSupportRun,
  post,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import {
  BAKERY,
  BOOKS,
  FOLDERS,
  itemIdFor,
  itemOn,
  OCTOBER,
  type ReceiptsApp,
  receiptsApp,
  type ReceiptsAppOver,
  smallPdf,
  UNKNOWN_SHOP,
} from "./helpers/receipts-app";
import { listSheets, placeTestCopies } from "./helpers/settings";
import { filledCell } from "./amazon-receipts-fakes";

const [NO_ROW, UNSURE] = [2, 3];
const BOOKS_LINE = { year: 2026, key: `row:${OCTOBER}|06.10.2026|2000|1` };
const [PERSONAL, NOT_BUSINESS] = FOLDERS.others.slice(-2) as [string[], string[]];

interface Answer {
  status: number;
  body: ReceiptFiled & ReceiptNotFiled;
}
async function send({ app }: Pick<Built, "app">, id: string, body: unknown): Promise<Answer> {
  const res = await post(app, `/api/scans/${id}/set-aside`, body);
  return { status: res.status, body: (await res.json()) as Answer["body"] };
}
const page = (w: ReceiptsApp, id: string): Promise<ScanDetail> => w.ok(`/api/scans/${id}`);
/** The click, with the mark the page gives. */
const setAside = async (w: ReceiptsApp, id: string, more: Omit<SetAsideBody, "mark">): Promise<Answer> =>
  send(w, id, { mark: (await page(w, id)).aside!.mark, ...more });
const waiting = async (w: ReceiptsApp): Promise<string[]> =>
  (await w.ok<WaitingReceipts>("/api/scans")).receipts.map((r) => r.scan);

const fileOf = ({ fakes }: Built, id: string) => fakes.drive.files.find((f) => f.id === id)!;
const decidedOn = (w: Built, id: string) => readStored(fileOf(w, id).properties ?? {}).stored.decisions;
const isIn = (w: Built, id: string, path: readonly string[]): boolean =>
  fileOf(w, id).folderId === w.fakes.drive.addPath(path);
const itemStates = ({ fakes }: Built): string[] =>
  readLines(fakes.sheet(TOOL).tab(ITEMS_TAB).grid).map((l) => stateOf(l as Parameters<typeof stateOf>[0]));
const changesIn = async ({ fakes, toolFolder }: Built) => (await readLog(fakes, toolFolder)).changes;
/** What a person sees of it all: the finance sheet, the items' states, and of each file its place, name and decisions. */
const seen = (w: Built, ...ids: string[]) => ({
  finance: JSON.stringify(w.fakes.sheet(FINANCE).tabs),
  items: itemStates(w),
  files: ids.map((id) => [fileOf(w, id).folderId, fileOf(w, id).name, decidedOn(w, id)]),
});

/** A receipt with no bank line, and the books' that has one, both on the list. */
async function twoWaiting() {
  const w = await receiptsApp();
  const paper = w.put(FOLDERS.inbox, "Paper.pdf", UNKNOWN_SHOP);
  const books = w.put(FOLDERS.inbox, "Books.pdf", BOOKS);
  await w.items([itemOn(UNSURE, paper), itemOn(UNSURE, books)]);
  for (const id of [paper, books]) await page(w, id);
  return { w, paper, books };
}

async function undo(w: ReceiptsApp, change: string): Promise<void> {
  const { digest } = await w.ok<UndoPreview>(`/api/undo/changes/${change}`);
  const res = await post(w.app, `/api/undo/changes/${change}`, { digest });
  expect([res.status, ((await res.json()) as UndoDone).missed]).toEqual([200, []]);
}

describe("the click", () => {
  it("is offered on a receipt's page, which writes nothing", async () => {
    const { w, paper, books } = await twoWaiting();
    for (const id of [paper, books])
      expect((await page(w, id)).aside).toEqual({ mark: expect.any(String) as string, rest: null });
    expect((await changesIn(w)).size).toBe(0);
  });

  it.each<[SetAsideBody["reason"], string[], object, string]>([
    ["not-a-receipt", NOT_BUSINESS, { discarded: "Not a receipt" }, "Not a receipt"],
    ["not-ours", NOT_BUSINESS, { discarded: "The program didn't pay" }, "The program didn't pay"],
    ["copy", FOLDERS.duplicates, {}, "A copy"],
  ])("as %s is one Change, and its undo puts all of it back", async (reason, folder, stored, words) => {
    const { w, paper, books } = await twoWaiting();
    const before = seen(w, paper, books);
    expect((await waiting(w)).sort()).toEqual([paper, books].sort());
    const isCopy = reason === "copy";
    const { status, body } = await setAside(w, paper, { reason, ...(isCopy ? { copyOf: { scan: books } } : {}) });
    expect([status, Object.keys(body)]).toEqual([200, ["change"]]);
    expect([isIn(w, paper, folder), decidedOn(w, paper)]).toEqual([true, isCopy ? { duplicateOf: books } : stored]);
    expect([itemStates(w), await waiting(w)]).toEqual([["closed", "open"], [books]]);
    expect(await page(w, paper)).toMatchObject({ state: "set-aside", aside: null });
    const after = seen(w, paper, books);
    expect([after.finance, after.files[1]]).toEqual([before.finance, before.files[1]]);
    expect([...(await changesIn(w)).keys()]).toEqual([body.change]);

    // The Runs page has the same Change, and undoes it by the same address.
    const log = await w.ok<Extract<LogView, { state: "ready" }>>("/api/log");
    const { lines } = await w.ok<LogRunView>(`/api/log/runs/${log.entries[0]!.id}`);
    expect(lines).toEqual([
      expect.objectContaining({ id: body.change, why: `The admin set a receipt aside: ${words}`, noUndo: null }),
    ]);
    await undo(w, body.change!);
    expect(seen(w, paper, books)).toEqual(before);
    expect((await waiting(w)).sort()).toEqual([paper, books].sort());
    expect((await setAside(w, paper, { reason: "not-a-receipt" })).status).toBe(200);
  });

  it("asked twice at once, is done once", async () => {
    const { w, paper } = await twoWaiting();
    const { mark } = (await page(w, paper)).aside!;
    const both = await Promise.all([1, 2].map(() => send(w, paper, { reason: "not-a-receipt", mark })));
    expect(both.map(({ status, body }) => [status, body.change])).toEqual([
      [200, expect.any(String)],
      [200, null],
    ]);
    expect((await changesIn(w)).size).toBe(1);
  });

  it("sets aside one that this Mac can't read", async () => {
    const { w } = await twoWaiting();
    const broken = w.put(FOLDERS.inbox, "Broken.pdf", { ok: false, why: "broken" });
    await w.items([itemOn(4, broken)]);
    await w.fakes.clock.advance(5 * 60_000);
    expect((await setAside(w, broken, { reason: "not-ours" })).status).toBe(200);
    expect(isIn(w, broken, NOT_BUSINESS)).toBe(true);
  });
});

/** Somebody puts another PDF in the place of this one, which keeps its ID. */
function replaceContent(w: ReceiptsApp, id: string): void {
  const bytes = Buffer.from(smallPdf("Another.pdf"));
  w.fakes.drive.bytes.set(id, bytes);
  fileOf(w, id).md5Checksum = createHash("md5").update(bytes).digest("hex");
}

describe("a click that is refused", () => {
  it.each<[string, (w: ReceiptsApp, scan: string) => unknown]>([
    ["its content", replaceContent],
    ["its item", (w, id) => w.items([itemOn(NO_ROW, id, { added: "2026-11-13T08:00:00+01:00" })])],
  ])("because %s changed since: 409, the page has a new mark, and nothing is logged", async (_, change) => {
    const { w, paper } = await twoWaiting();
    const { mark } = (await page(w, paper)).aside!;
    await change(w, paper);
    expect(await send(w, paper, { reason: "not-a-receipt", mark })).toEqual({
      status: 409,
      body: { error: BY_HAND_CHANGED },
    });
    expect([isIn(w, paper, FOLDERS.inbox), (await changesIn(w)).size]).toEqual([true, 0]);
    expect((await page(w, paper)).aside!.mark).not.toBe(mark);
  });

  it("because the other Mac decided something else about it: 409, with why, and nothing more is logged", async () => {
    const { w, paper } = await twoWaiting();
    const other = buildApp({
      on: w,
      receiptsOnThisMac: { mac: w.reader, disk: memoryScanDisk(w.fakes.disk) },
    });
    const { mark } = (await page(w, paper)).aside!;
    expect((await send(other, paper, { reason: "not-ours", mark })).status).toBe(200);
    const before = seen(w, paper);
    expect(await send(w, paper, { reason: "not-a-receipt", mark })).toEqual({
      status: 409,
      body: { error: BY_HAND_SAYS.setAside },
    });
    expect([seen(w, paper), (await changesIn(w)).size]).toEqual([before, 1]);
  });

  it("while a run is going: 409, and it says that it is a run", async () => {
    const { w, paper } = await twoWaiting();
    plantSupportRun(w.fakes);
    const { status, body } = await setAside(w, paper, { reason: "not-a-receipt" });
    expect([status, body]).toEqual([409, { error: expect.stringContaining("A run is going"), runGoing: true }]);
    expect(isIn(w, paper, FOLDERS.inbox)).toBe(true);
  });

  it("as a copy of nothing, or of a bank line's file that is in the trash: 422, with why; of one that is gone: 409", async () => {
    const { w, paper } = await twoWaiting();
    const invoice = w.put(FOLDERS.october, "Invoice.pdf", BAKERY);
    w.file(2, invoice);
    w.fakes.drive.trash.add(invoice);
    await w.fakes.clock.advance(5 * 60_000);
    for (const [copyOf, status, error] of [
      [undefined, 422, BY_HAND_SAYS.copyOfWhat],
      [BOOKS_LINE, 422, BY_HAND_SAYS.keptFileGone],
      [{ scan: "no-such-file" }, 409, BY_HAND_SAYS.keptGone],
    ] as const)
      expect(await setAside(w, paper, { reason: "copy", copyOf })).toEqual({ status, body: { error } });
    expect((await changesIn(w)).size).toBe(0);
  });

  it.each<[string, unknown]>([
    ["nothing", null],
    ["no mark", { reason: "copy" }],
    ["an unknown reason", { reason: "lost", mark: "x" }],
    ["a copy of something else", { reason: "copy", mark: "x", copyOf: { file: "y" } }],
  ])("because the request isn't one: %s", async (_, body) => {
    const { w, paper } = await twoWaiting();
    expect(await send(w, paper, body)).toEqual({ status: 400, body: { error: NOT_ASIDE } });
  });
});

describe("a click that Google breaks off", () => {
  it("once it is moved is on the list first, says for which reason, and the same click closes its item", async () => {
    const { w, paper, books } = await twoWaiting();
    const tool = w.fakes.sheet(TOOL);
    const { batchUpdate } = tool;
    tool.batchUpdate = () => Promise.reject(new Error("Sheets is down: planted-text"));
    const half = await setAside(w, paper, { reason: "copy", copyOf: { scan: books } });
    expect(half).toMatchObject({
      status: 502,
      body: {
        error: expect.stringContaining(HALF_ASIDE),
        done: [`It's set aside in the folder "${FOLDERS.duplicates.at(-1)!}".`],
        left: ["Its item on the Needs attention tab is still open.", "Do it again to finish."],
        change: expect.any(String),
      },
    });
    expect(w.served).toEqual([expect.stringContaining("POST /api/scans/:id/set-aside")]);
    expect(JSON.stringify([half, w.served])).not.toMatch(/planted/);
    tool.batchUpdate = batchUpdate;

    expect(await waiting(w)).toContain(paper);
    const { state, aside } = await page(w, paper);
    expect([state, aside]).toEqual(["set-aside", { mark: expect.any(String), rest: "copy" }]);
    // It doesn't have to be told once more what it is a copy of.
    const rest = await send(w, paper, { reason: "copy", mark: aside!.mark });
    expect(rest).toEqual({ status: 200, body: { change: expect.any(String), onlyTheRest: true } });
    expect([itemStates(w), await waiting(w)]).toEqual([["closed", "open"], [books]]);
  });

  // The click made the folder, so the page's own look never looked it up by name.
  it("in a folder that the click made: the page still says which folder it is in", async () => {
    const { w, paper } = await twoWaiting();
    w.fakes.sheet(TOOL).batchUpdate = () => Promise.reject(new Error("Sheets is down"));
    expect((await setAside(w, paper, { reason: "not-a-receipt" })).status).toBe(502);
    expect(await page(w, paper)).toMatchObject({ aside: { rest: "not-a-receipt" }, where: NOT_BUSINESS.at(-1) });
  });

  it("at the move leaves it open, and the same click again does it", async () => {
    const { w, paper } = await twoWaiting();
    const { mark } = (await page(w, paper)).aside!;
    const { drive } = w.fakes;
    const { moveFile } = drive;
    drive.moveFile = () => Promise.reject(new Error("Drive is down"));
    const click = { reason: "not-a-receipt", mark };
    expect((await send(w, paper, click)).body.left![0]).toBe(
      "It isn't known whether its file is out of the receipts inbox.",
    );
    drive.moveFile = moveFile;
    expect((await page(w, paper)).aside).toEqual({ mark, rest: null });
    expect((await send(w, paper, click)).status).toBe(200);
    expect(isIn(w, paper, NOT_BUSINESS)).toBe(true);
  });
});

/** The app quit and opened again, or on the other Mac: it knows only what Google has. */
function openedAgain(w: ReceiptsApp): ReceiptsApp {
  const again = buildApp({ on: w, receiptsOnThisMac: { mac: w.reader, disk: memoryScanDisk(w.fakes.disk) } });
  const ok = async <T>(path: string): Promise<T> => {
    const res = await get(again.app, path);
    expect([path, res.status]).toEqual([path, 200]);
    return (await res.json()) as T;
  };
  return { ...w, ...again, ok };
}

/** The run that brings in receipts, to its end. */
async function bringIn(w: ReceiptsApp): Promise<unknown> {
  const res = await post(w.app, "/api/runs", { kind: "bring-in-receipts" });
  const { runId } = (await res.json()) as { runId: string };
  return (await events(w.app, runId)).at(-1);
}

describe("the undo of one that stopped at its last write, the item's closing", () => {
  const BACK = "puts back the file's details";
  /** The paper is set aside, and Google failed at the closing of its item; `change` is what the log has of it. */
  async function stopped(more: Omit<SetAsideBody, "mark" | "copyOf"> = { reason: "not-a-receipt" }) {
    const { w, paper, books } = await twoWaiting();
    const before = seen(w, paper, books);
    const tool = w.fakes.sheet(TOOL);
    const { batchUpdate } = tool;
    tool.batchUpdate = () => Promise.reject(new Error("Sheets is down"));
    const copyOf = more.reason === "copy" ? { copyOf: { scan: books } } : {};
    const { status, body } = await setAside(w, paper, { ...more, ...copyOf });
    tool.batchUpdate = batchUpdate;
    expect([status, itemStates(w), isIn(w, paper, FOLDERS.inbox)]).toEqual([502, ["open", "open"], false]);
    const finish = async () => (await setAside(w, paper, more)).body;
    const path = `/api/undo/changes/${body.change}`;
    const preview = () => w.ok<UndoPreview>(path);
    const confirm = async (digest: string) => {
      const res = await post(w.app, path, { digest });
      return { status: res.status, body: (await res.json()) as UndoDone & { error?: string; preview?: UndoPreview } };
    };
    return { w, paper, books, before, change: body.change!, finish, preview, confirm };
  }
  type Stopped = Awaited<ReturnType<typeof stopped>>;
  /** All is as it was before the click, and the receipt is on the list and can be set aside. */
  async function isBack({ w, paper, books, before }: Stopped): Promise<void> {
    const { items, ...now } = seen(w, paper, books);
    expect(now).toEqual({ finance: before.finance, files: before.files });
    // A run closes the other receipt's item to raise it anew.
    expect([items[0], items.filter((state) => state === "open").length]).toEqual(["open", 2]);
    expect((await waiting(w)).sort()).toEqual([paper, books].sort());
    expect((await setAside(w, paper, { reason: "not-ours" })).status).toBe(200);
    expect([itemStates(w)[0], await waiting(w)]).toEqual(["closed", [books]]);
  }

  it.each(["not-a-receipt", "not-ours", "copy"] as const)(
    "as %s, before Finish: the file goes back, and its item stays open",
    async (reason) => {
      const s = await stopped({ reason });
      const { undo: undoes, kept } = await s.preview();
      expect([undoes.map((u) => u.effect), kept]).toEqual([
        [`Moves Paper.pdf back, ${BACK}, leaves its needs-attention item open`],
        [],
      ]);
      await undo(s.w, s.change);
      await isBack(s);
    },
  );

  it.each<[string, (s: Stopped) => Promise<unknown>]>([
    ["Finish", (s) => s.finish()],
    [
      "a Finish that failed there too, and another",
      async (s) => {
        const tool = s.w.fakes.sheet(TOOL);
        const { batchUpdate } = tool;
        tool.batchUpdate = () => Promise.reject(new Error("Sheets is down"));
        await s.finish();
        tool.batchUpdate = batchUpdate;
        return s.finish();
      },
    ],
    ["the next run closed the item", ({ w }) => bringIn(w)],
  ])("after %s: the file goes back, and its item is open again", async (_, since) => {
    const s = await stopped();
    await since(s);
    expect(itemStates(s.w)[0]).toBe("closed");
    const { undo: undoes, kept } = await s.preview();
    expect([undoes.map((u) => u.effect), kept]).toEqual([
      [`Moves Paper.pdf back, ${BACK}, reopens what it closed`],
      [],
    ]);
    await undo(s.w, s.change);
    await isBack(s);
  });

  it("after Finish was undone alone, which only opens the item: it takes the file back then", async () => {
    const s = await stopped();
    const { change } = await s.finish();
    await undo(s.w, change!);
    expect([itemStates(s.w), isIn(s.w, s.paper, NOT_BUSINESS)]).toEqual([["open", "open"], true]);
    // At once, not from the look before.
    expect((await waiting(s.w)).sort()).toEqual([s.paper, s.books].sort());
    expect((await page(s.w, s.paper)).aside).toMatchObject({ rest: "not-a-receipt" });
    await undo(s.w, s.change);
    await isBack(s);
  });

  it("leaves Finish with nothing to undo", async () => {
    const s = await stopped();
    const { change } = await s.finish();
    await undo(s.w, s.change);
    const { undo: undoes, kept } = await s.w.ok<UndoPreview>(`/api/undo/changes/${change}`);
    expect([undoes, kept.length]).toEqual([[], 1]);
  });

  it("clicked twice at once is done once", async () => {
    const s = await stopped();
    await s.finish();
    const { digest } = await s.preview();
    const both = await Promise.all([s.confirm(digest), s.confirm(digest)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await isBack(s);
  });

  it.each([
    ["at once with Finish", "at once"],
    ["just before a Finish from an old page", "undo first"],
    ["just after a Finish that its preview hasn't seen", "Finish first"],
  ])("clicked %s: the second of the two is refused, and nothing is half done", async (_, order) => {
    const s = await stopped();
    const [{ digest }, { aside }] = [await s.preview(), await page(s.w, s.paper)];
    const confirm = async () => (await s.confirm(digest)).status;
    const finish = async () => (await send(s.w, s.paper, { mark: aside!.mark, reason: "not-a-receipt" })).status;
    const [first, second] = order === "Finish first" ? [finish, confirm] : [confirm, finish];
    const both = order === "at once" ? await Promise.all([first(), second()]) : [await first(), await second()];
    expect(order === "at once" ? both.sort() : both).toEqual([200, 409]);
    if (itemStates(s.w)[0] === "closed") await undo(s.w, s.change);
    await isBack(s);
  });

  it("is told and can be done again when the other Mac's Finish closes the item while the file moves", async () => {
    const s = await stopped();
    const other = openedAgain(s.w);
    const [{ digest }, { aside }] = [await s.preview(), await page(other, s.paper)];
    const [{ drive }, tool, reached, moved] = [s.w.fakes, s.w.fakes.sheet(TOOL), gate(), gate()];
    // It has checked, and is about to close the item.
    const { batchUpdate } = tool;
    tool.batchUpdate = async (...args) => {
      tool.batchUpdate = batchUpdate;
      reached.open();
      await moved.opened;
      return batchUpdate.apply(tool, args);
    };
    const finishing = send(other, s.paper, { mark: aside!.mark, reason: "not-a-receipt" });
    await reached.opened;
    const { moveFile } = drive;
    drive.moveFile = async (...args) => {
      drive.moveFile = moveFile;
      const file = await moveFile.apply(drive, args);
      moved.open();
      expect((await finishing).status).toBe(200);
      return file;
    };
    const { status, body } = await s.confirm(digest);
    expect([status, body.missed.length, isIn(s.w, s.paper, FOLDERS.inbox)]).toEqual([200, 1, true]);
    expect(itemStates(s.w)[0]).toBe("closed");
    await undo(s.w, s.change);
    await isBack(s);
  });

  it("is shown again when the item was closed since the preview, with nothing written", async () => {
    const s = await stopped();
    const { digest } = await s.preview();
    await s.finish();
    const [was, count] = [seen(s.w, s.paper), (await changesIn(s.w)).size];
    const { status, body } = await s.confirm(digest);
    expect([status, body.preview!.undo[0]!.effect]).toEqual([
      409,
      `Moves Paper.pdf back, ${BACK}, reopens what it closed`,
    ]);
    expect([seen(s.w, s.paper), (await changesIn(s.w)).size]).toEqual([was, count]);
  });

  it.each<[string, (s: Stopped) => unknown]>([
    [
      "its item was closed some other way",
      ({ w }) => (w.fakes.sheet(TOOL).tab(ITEMS_TAB).grid[1]![ITEM_COLUMNS.indexOf("Resolved")] = cell("Typed")),
    ],
    [
      "its file was moved by hand",
      ({ w, paper }) => {
        const folderId = w.fakes.drive.addPath(FOLDERS.october);
        Object.assign(fileOf(w, paper), { folderId, parents: [folderId] });
      },
    ],
  ])("is refused, with nothing written, once %s", async (_, since) => {
    const s = await stopped();
    await since(s);
    const was = seen(s.w, s.paper);
    const { digest, kept, confirm } = await s.preview();
    expect([kept.length, confirm]).toEqual([1, null]);
    expect((await s.confirm(digest)).status).toBe(422);
    expect(seen(s.w, s.paper)).toEqual(was);
  });

  it.each([
    ["before Finish, at the file's move", false, "moveFile"],
    ["before Finish, at the file's details", false, "setProperties"],
    ["after Finish, at the item", true, "writeCells"],
    ["after Finish, at the file's move", true, "moveFile"],
    ["after Finish, at the file's details", true, "setProperties"],
  ] as const)("that Google breaks off %s is finished by the next one", async (_, isFinished, at) => {
    const s = await stopped();
    if (isFinished) await s.finish();
    const { digest } = await s.preview();
    const on = (at === "writeCells" ? s.w.fakes.sheet(TOOL) : s.w.fakes.drive) as unknown as Record<string, unknown>;
    const real = on[at];
    on[at] = () => Promise.reject(new Error("Google is down"));
    expect((await s.confirm(digest)).status).toBe(502);
    on[at] = real;
    await undo(s.w, s.change);
    await isBack(s);
  });
});

describe("a folder that isn't there yet", () => {
  const named = ({ fakes }: Built) => fakes.drive.folders.filter((f) => f.name === NOT_BUSINESS.at(-1));

  it("is made by the click, under the run lock and in its Change, and once for two clicks", async () => {
    const { w, paper, books } = await twoWaiting();
    const { drive } = w.fakes;
    drive.isSearchLate = true;
    const { createFolder } = drive;
    const held: string[] = [];
    drive.createFolder = (...args) => {
      held.push(lockRecord(w.fakes).what);
      return createFolder.apply(drive, args);
    };
    expect(named(w)).toHaveLength(0);
    const { body } = await setAside(w, paper, { reason: "not-a-receipt" });
    expect((await setAside(w, books, { reason: "not-ours" })).status).toBe(200);
    expect([held, lockRecord(w.fakes).run, named(w).length]).toEqual([["Set a receipt aside"], "", 1]);
    expect((await changesIn(w)).get(body.change!)!.rows.map((r) => r.kind)).toContain("folder made");
  });

  it("isn't made when a run takes the lock first: it is refused as while a run goes, with nothing logged", async () => {
    const { w, paper } = await twoWaiting();
    const { mark } = (await page(w, paper)).aside!;
    let reads = 0;
    w.fakes.sheet(TOOL).onRead = (title) => {
      if (title === ITEMS_TAB && ++reads === 2) plantSupportRun(w.fakes);
    };
    const { status, body } = await send(w, paper, { reason: "not-a-receipt", mark });
    expect([status, body.runGoing, named(w).length]).toEqual([409, true, 0]);
    expect((await changesIn(w)).size).toBe(0);
  });
});

it("no longer counts among its month's old receipts, nor in the older pile, until it is undone", async () => {
  const w = await receiptsApp();
  await w.fakes.sheet(FINANCE).addMonth("(8) August 2026", []);
  const old = w.put(FOLDERS.inbox, "Old.pdf", { ok: false, why: "no-text" });
  await w.items([itemOn(4, old, { month: { year: 2026, month: 8 } })]);
  const counts = async () => {
    const { items } = await w.ok<MonthsView>("/api/months");
    const { needsYou, waiting: waits, apart } = items.months.find((m) => m.month === "2026-08")!;
    const open = items.open.filter((i) => i.id === itemIdFor(4, old)).length;
    return [open, needsYou, waits, apart, await waiting(w)];
  };
  const before = await counts();
  expect(before).toEqual([1, 0, 0, [itemIdFor(4, old)], [old]]);
  const { body } = await setAside(w, old, { reason: "not-ours" });
  expect(await counts()).toEqual([0, 0, 0, [], []]);
  await undo(w, body.change!);
  expect(await counts()).toEqual(before);
});

it.each<[string, readonly string[]]>([
  ["an Amazon invoice in its month's folder", FOLDERS.october],
  ["a file somebody linked by hand, in a folder of their own", ["Somewhere else"]],
])("can be a copy of %s, which the search offers, and undo puts it back", async (_, folder) => {
  const { w, paper, books } = await twoWaiting();
  const kept = w.put(folder, "Invoice.pdf", BAKERY);
  w.file(1, kept);
  await w.fakes.clock.advance(5 * 60_000);
  const { lines } = await w.ok<FoundBankLines>(`/api/scans/${paper}/bank-lines?taken=1`);
  expect(lines.map((l) => l.vendor)).toEqual(["Example Bakery"]);
  const [before, was] = [seen(w, paper, books), JSON.stringify(fileOf(w, kept))];

  const { status, body } = await setAside(w, paper, {
    reason: "copy",
    copyOf: { year: lines[0]!.year, key: lines[0]!.key },
  });
  expect([status, isIn(w, paper, FOLDERS.duplicates), decidedOn(w, paper)]).toEqual([200, true, { duplicateOf: kept }]);
  expect([itemStates(w), await waiting(w)]).toEqual([["closed", "open"], [books]]);
  expect(await page(w, paper)).toMatchObject({ state: "set-aside", aside: null });
  const says = (await changesIn(w)).get(body.change!)!.rows.find((r) => r.column === "scan.duplicateOf");
  expect(says!.newValue).toBe(kept);

  await undo(w, body.change!);
  expect(seen(w, paper, books)).toEqual(before);
  expect((await waiting(w)).sort()).toEqual([paper, books].sort());
  expect(JSON.stringify(fileOf(w, kept))).toBe(was);
});

it("can be a copy of a receipt that only waits for the bank, which the list names beside its count", async () => {
  const w = await receiptsApp();
  const paper = w.put(FOLDERS.inbox, "Paper.pdf", UNKNOWN_SHOP);
  const original = w.put(FOLDERS.inbox, "Original.pdf", `${UNKNOWN_SHOP}\nThe first print`);
  await w.items([itemOn(UNSURE, paper), itemOn(NO_ROW, original)]);
  const list = await w.ok<WaitingReceipts>("/api/scans");
  expect([list.receipts.map((r) => r.scan), list.waiting, list.forBank]).toEqual([
    [paper],
    1,
    [{ scan: original, what: "Scan" }],
  ]);
  expect((await setAside(w, paper, { reason: "copy", copyOf: { scan: original } })).status).toBe(200);
  expect(decidedOn(w, paper)).toEqual({ duplicateOf: original });
});

it("plans nothing for the open receipts when the list is read: with a long pile that would hold up the app", async () => {
  const { w, paper, books } = await twoWaiting();
  const planned = vi.spyOn(w.ctx.receipts! as unknown as { asideFrom: () => unknown }, "asideFrom");
  await w.fakes.clock.advance(5 * 60_000);
  expect((await waiting(w)).sort()).toEqual([paper, books].sort());
  expect(planned).not.toHaveBeenCalled();
});

it("finds among the bank lines with a receipt what it may be a copy of", async () => {
  const { w, paper, books } = await twoWaiting();
  w.file(2, books);
  await w.fakes.clock.advance(5 * 60_000);
  const found = async (query: string) => {
    const { lines } = await w.ok<FoundBankLines>(`/api/scans/${paper}/bank-lines?${query}`);
    return lines.map((l) => l.vendor);
  };
  expect(await found("taken=1")).toEqual(["Example Books"]);
  expect(await found("q=bakery&taken=1")).toEqual([]);
  expect(await found("q=bakery")).toHaveLength(2);
});

/** One receipt, which shows the personal card that Settings list. */
async function withCard(over: ReceiptsAppOver = {}) {
  const w = await receiptsApp(over);
  const settings = w.fakes.sheet(TOOL).tab("Settings").grid;
  settings.find((r) => r[0]!.text === "Personal cards")![1] = cell("1111");
  const paper = w.put(FOLDERS.inbox, "Private.pdf", `${UNKNOWN_SHOP}\nKarte ****1111`);
  await w.items([itemOn(6, paper)]);
  return { w, paper };
}

it("isn't sent to the wrong folder while the Mac is still reading it, which may show a personal card", async () => {
  const { w, paper } = await withCard({ waitMs: 30 });
  const { open, opened } = gate();
  const { read } = w.reader;
  w.reader.read = async (path) => opened.then(() => read.call(w.reader, path));
  expect(await setAside(w, paper, { reason: "not-ours" })).toEqual({
    status: 422,
    body: { error: BY_HAND_SAYS.stillReading },
  });
  expect([isIn(w, paper, FOLDERS.inbox), (await changesIn(w)).size]).toEqual([true, 0]);
  open();
  await new Promise((done) => setTimeout(done, 20));
  expect((await setAside(w, paper, { reason: "not-ours" })).status).toBe(200);
  expect(isIn(w, paper, PERSONAL)).toBe(true);
});

it("is in Personal cards when the receipt shows a card that Settings list, and no answer has its digits", async () => {
  const { w, paper } = await withCard();
  const answer = await setAside(w, paper, { reason: "not-ours" });
  expect([answer.status, isIn(w, paper, PERSONAL), decidedOn(w, paper)]).toEqual([200, true, { personalCard: "1111" }]);
  expect(JSON.stringify(answer)).not.toContain("1111");
});

describe("with two years open", () => {
  const [NEXT, JANUARY] = ["demo-2027", "(1) January 2027"];
  const inboxOf = (year: number) => receiptsInboxPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), year);
  const besideInbox = (year: number, name: string) => [...inboxOf(year).slice(0, -1), name];

  /** The app on 6 January, and in `year`'s inbox a paper that shows a personal card, and the books' receipt. */
  async function inYear(year: number) {
    const w = await receiptsApp();
    await w.fakes.clock.advance(53 * 24 * 60 * 60_000);
    await w.fakes
      .sheet(NEXT)
      .addMonth(JANUARY, [sheetRow({ date: "04.01.2027", vendor: "Example Kiosk", amount: "€5.00" })]);
    placeTestCopies(w.fakes.drive, PROGRAM, NEXT);
    await listSheets(w.fakes, TOOL, [2026, FINANCE], [2027, NEXT]);
    w.fakes.drive.addPath(inboxOf(2027));
    const settings = w.fakes.sheet(TOOL).tab("Settings").grid;
    settings.find((r) => r[0]!.text === "Personal cards")![1] = cell("1111");
    const paper = w.put(inboxOf(year), "Paper.pdf", WITH_CARD);
    const books = w.put(inboxOf(year), "Books.pdf", BOOKS);
    await w.items([itemOn(UNSURE, paper), itemOn(UNSURE, books)]);
    return { w, paper, books };
  }
  const WITH_CARD = `${UNKNOWN_SHOP}\nKarte ****1111`;
  /** The same file once more. */
  const again = (w: ReceiptsApp, year: number) => w.put(inboxOf(year), "Paper.pdf", WITH_CARD);
  const writesOf = (w: ReceiptsApp) =>
    [FINANCE, NEXT].flatMap((id) => [...w.fakes.sheet(id).writes, ...w.fakes.sheet(id).batches]);
  async function fileBooks(w: ReceiptsApp, books: string): Promise<void> {
    const { year, key } = BOOKS_LINE;
    const { offer } = await w.ok<LineOffer>(`/api/scans/${books}/offer?year=${year}&key=${encodeURIComponent(key)}`);
    const res = await post(w.app, `/api/scans/${books}/file`, { line: BOOKS_LINE, mark: offer!.mark });
    expect([res.status, isIn(w, books, FOLDERS.october)]).toEqual([200, true]);
  }

  it.each(
    [2026, 2027].flatMap((year) =>
      (
        [
          ["not-a-receipt", "Not business"],
          ["not-ours", "Personal cards"],
          ["copy", FOLDERS.duplicates.at(-1)!],
        ] as const
      ).map(([reason, folder]) => [year, reason, folder] as const),
    ),
  )(
    "one in %i's inbox goes as %s to that year's folder, no run brings it or an equal file back, and undo returns it",
    async (year, reason, folder) => {
      const { w, paper, books } = await inYear(year);
      const copyOf = reason === "copy" ? { copyOf: { scan: books } } : {};
      const { status, body } = await setAside(w, paper, { reason, ...copyOf });
      expect([status, isIn(w, paper, besideInbox(year, folder)), itemStates(w)]).toEqual([
        200,
        true,
        ["closed", "open"],
      ]);
      const equal = again(w, year === 2026 ? 2027 : 2026);
      expect(await bringIn(w)).toMatchObject({ outcome: "finished", counts: { read: 1, added: 0, sameFile: 1 } });
      expect(await waiting(w)).toEqual([books]);
      expect(w.reader.asked.filter((path) => path.includes(equal))).toEqual([]);
      expect(isIn(w, paper, besideInbox(year, folder))).toBe(true);

      await undo(w, body.change!);
      expect([isIn(w, paper, inboxOf(year)), decidedOn(w, paper)]).toEqual([true, {}]);
      expect((await waiting(w)).sort()).toEqual([paper, books].sort());
      expect(writesOf(w)).toEqual([]);
    },
  );

  it.each([2026, 2027])(
    "a copy stays out once its original is filed on a line of the other year, and so does an equal file in %i's inbox",
    async (year) => {
      const { w, paper, books } = await inYear(2027);
      const { body } = await setAside(w, paper, { reason: "copy", copyOf: { scan: books } });
      await fileBooks(w, books);
      const equal = again(w, year);
      expect(await bringIn(w)).toMatchObject({ outcome: "finished", counts: { read: 0, added: 0, sameFile: 1 } });
      expect(await waiting(w)).toEqual([]);
      expect((await page(w, equal)).state).toBe("set-aside");
      await undo(w, body.change!);
      expect(isIn(w, paper, inboxOf(2027))).toBe(true);
    },
  );

  /** Each year's receipt that has a bank line of that year, with its line. */
  const ORIGINALS = {
    2026: { says: BOOKS, line: BOOKS_LINE },
    2027: {
      says: "Example Kiosk\n04.01.2027\nSumme 5,00 EUR\nKartenzahlung",
      line: { year: 2027, key: `row:${JANUARY}|04.01.2027|500|1` },
    },
  };
  /** A paper in one year's inbox, and its original in the other's: it waits there, or it is on a line of that year. */
  async function acrossYears(year: 2026 | 2027, isOnLine: boolean) {
    const other = year === 2026 ? 2027 : 2026;
    const { w, paper, books } = await inYear(year);
    const { says, line } = ORIGINALS[other];
    const original = w.put(inboxOf(other), "Original.pdf", `${says}\nThe original`);
    await w.items([paper, books, original].map((id) => itemOn(UNSURE, id)));
    if (isOnLine) {
      const asked = `year=${line.year}&key=${encodeURIComponent(line.key)}`;
      const { offer } = await w.ok<LineOffer>(`/api/scans/${original}/offer?${asked}`);
      expect((await post(w.app, `/api/scans/${original}/file`, { line, mark: offer!.mark })).status).toBe(200);
    }
    const others = isOnLine ? [books] : [books, original].sort();
    return { w, other, paper, original, others, copyOf: isOnLine ? line : { scan: original } };
  }

  it.each([
    [2027, "that waits", false],
    [2027, "on a line of its year", true],
    [2026, "that waits", false],
    [2026, "on a line of its year", true],
  ] as const)(
    "one in %i's inbox can be a copy of the other year's receipt %s: it stays out after a restart, and undo returns it",
    async (year, _, isOnLine) => {
      const { w, other, paper, original, others, copyOf } = await acrossYears(year, isOnLine);
      // Those that only wait for the bank too: a run says so of the books' receipt once its line is taken.
      const listed = async (of: ReceiptsApp) => {
        const { receipts, forBank = [] } = await of.ok<WaitingReceipts>("/api/scans");
        return [...receipts, ...forBank].map((r) => r.scan).sort();
      };
      const [lies, writes] = [fileOf(w, original).folderId, writesOf(w).length];
      const { status, body } = await setAside(w, paper, { reason: "copy", copyOf });
      expect([status, isIn(w, paper, besideInbox(year, FOLDERS.duplicates.at(-1)!))]).toEqual([200, true]);
      expect([decidedOn(w, paper), decidedOn(w, original).duplicateOf]).toEqual([{ duplicateOf: original }, undefined]);
      expect(await listed(w)).toEqual(others);

      const equals = [year, other].map((of) => again(w, of));
      const next = openedAgain(w);
      expect(await listed(next)).toEqual(others);
      expect(await page(next, paper)).toMatchObject({
        state: "set-aside",
        what: "It's a copy of another receipt, so it's set aside.",
        aside: null,
      });
      expect(await bringIn(next)).toMatchObject({ outcome: "finished", counts: { added: 0, sameFile: 2 } });
      expect(await listed(next)).toEqual(others);
      for (const id of equals) expect((await page(next, id)).state).toBe("set-aside");

      await undo(next, body.change!);
      expect([isIn(w, paper, inboxOf(year)), decidedOn(w, paper)]).toEqual([true, {}]);
      expect(await listed(next)).toEqual([paper, ...others].sort());
      expect([fileOf(w, original).folderId, writesOf(w).length]).toEqual([lies, writes]);
    },
  );

  it.each([
    ["a finished year's, that waits there", false],
    ["on a line of a finished year", true],
  ])("can't be a copy of one that is %s: 409, with what to do, and nothing is written", async (_, isOnLine) => {
    const { w, paper, copyOf } = await acrossYears(2027, isOnLine);
    const { mark } = (await page(w, paper)).aside!;
    await listSheets(w.fakes, TOOL, [2026, FINANCE, "05.01.2027"], [2027, NEXT]);
    const moves = w.fakes.drive.moves.length;
    expect(await send(w, paper, { reason: "copy", mark, copyOf })).toEqual({
      status: 409,
      body: { error: BY_HAND_SAYS.keptGone },
    });
    expect([isIn(w, paper, inboxOf(2027)), w.fakes.drive.moves.length]).toEqual([true, moves]);
  });

  it("can be a copy of a finished year's receipt on an open year's line: that year's folder is only read", async () => {
    const { w, paper, books } = await inYear(2027);
    // It lies in 2026's folders, and the bank booked its payment in January.
    const kept = w.put(FOLDERS.october, "Last year.pdf", ORIGINALS[2027].says);
    w.fakes.sheet(NEXT).tab(JANUARY).grid[1]![5] = filledCell(kept);
    await listSheets(w.fakes, TOOL, [2026, FINANCE, "05.01.2027"], [2027, NEXT]);
    const next = openedAgain(w);
    const [was, writes, moves] = [JSON.stringify(fileOf(w, kept)), writesOf(w).length, w.fakes.drive.moves.length];
    const { status, body } = await setAside(next, paper, { reason: "copy", copyOf: ORIGINALS[2027].line });
    expect([status, isIn(w, paper, besideInbox(2027, FOLDERS.duplicates.at(-1)!))]).toEqual([200, true]);
    expect(decidedOn(w, paper)).toEqual({ duplicateOf: kept });
    expect(await waiting(next)).toEqual([books]);
    expect(await bringIn(next)).toMatchObject({ outcome: "finished", counts: { added: 0 } });
    expect((await page(next, paper)).state).toBe("set-aside");

    await undo(next, body.change!);
    expect([isIn(w, paper, inboxOf(2027)), decidedOn(w, paper)]).toEqual([true, {}]);
    expect([JSON.stringify(fileOf(w, kept)), writesOf(w).length]).toEqual([was, writes]);
    expect(w.fakes.drive.moves.slice(moves).map((m) => m.fileId)).toEqual([paper, paper]);
  });

  it("a copy stays out once its original's year is finished: only a new file like it gets an item", async () => {
    const { w, paper, copyOf } = await acrossYears(2027, false);
    expect((await setAside(w, paper, { reason: "copy", copyOf })).status).toBe(200);
    await listSheets(w.fakes, TOOL, [2026, FINANCE, "05.01.2027"], [2027, NEXT]);
    const next = openedAgain(w);
    expect(await bringIn(next)).toMatchObject({ outcome: "finished", counts: { added: 0 } });
    expect(await waiting(next)).not.toContain(paper);
    expect((await page(next, paper)).state).toBe("set-aside");

    const equal = again(w, 2027);
    expect(await bringIn(next)).toMatchObject({ outcome: "finished", counts: { added: 1 } });
    const listed = await waiting(next);
    expect([listed.includes(equal), listed.includes(paper)]).toEqual([true, false]);
    expect(isIn(w, paper, besideInbox(2027, FOLDERS.duplicates.at(-1)!))).toBe(true);
  });

  it("as a copy asks Drive for each folder of both years, once for the click and once for the look after it", async () => {
    const { w, paper, books } = await inYear(2027);
    for (const year of [2026, 2027]) {
      const target = resolveDriveTarget(PROGRAM, {});
      for (let n = 1; n <= 12; n++) w.fakes.drive.addPath(monthFolderPath(PROGRAM, target, year, n));
      for (const name of ["Not business", "Personal cards", FOLDERS.duplicates.at(-1)!])
        w.fakes.drive.addPath(besideInbox(year, name));
    }
    const { mark } = (await page(w, paper)).aside!;
    w.calls();
    expect((await send(w, paper, { reason: "copy", mark, copyOf: { scan: books } })).status).toBe(200);
    await waiting(w);
    const { "drive.listFiles": lists, "drive.findFolder": finds, "drive.findFolders": months } = w.calls();
    // Two years of 16 folders, twice, and the names in the folder it goes to. The click finds the folders first.
    // Both look for the months anew, since another Mac may have made a second one (#683), and the click for those of
    // set-aside receipts: six for its look, and the one it goes to. The look after it goes by what the click found.
    expect({ lists, finds, months }).toEqual({ lists: 65, finds: 20, months: 48 + 7 });
  });
});
