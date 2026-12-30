// Filing one receipt on its bank line through the app's HTTP API, in-process on the fakes: what it would do, the click, each
// answer it can get, the pages after it, and what it costs in calls to Google. What a filing plans and writes is
// tests/receipts-inbox-by-hand.test.ts's. Synthetic data only.

import { describe, expect, it } from "vitest";
import type {
  FileReceiptBody,
  FilingOffer,
  FoundBankLines,
  ItemDetail,
  LineOffer,
  MonthsView,
  ReceiptFiled,
  ReceiptNotFiled,
  RulePreview,
  RuleSaved,
  ScanDetail,
  UndoDone,
  UndoPreview,
  WaitingReceipts,
} from "../src/app/api";
import { HALF_FILED } from "../src/app/server/file-receipt";
import { ITEM_SAYS } from "../src/app/server/items";
import { monthFolderPath, receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { NO_FILING } from "../src/app/server/receipts";
import { NOT_A_FILING, NOT_A_LINE, SCAN_GONE } from "../src/app/server/routes/receipts";
import { notYetMs } from "../src/app/server/single-action";
import type { CsvBooking } from "../src/sandbox/demo-data/bank-csv";
import { memoryScanDisk } from "../src/sandbox/fakes/scan-disk";
import { cell, headerRow, sheetRow } from "../src/sandbox/fakes/sheets";
import { ITEMS_TAB, readLines, stateOf } from "../src/shared/items/line";
import { VENDORS_HEADERS } from "../src/shared/rules/tabs";
import { READS_A_MINUTE } from "../src/shared/sheets-reads";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { BY_HAND_CHANGED, BY_HAND_SAYS } from "../src/tools/receipts-inbox/by-hand";
import type { RawReading } from "../src/tools/receipts-inbox/manifest";
import { readStored } from "../src/tools/receipts-inbox/stored-scan";
import {
  atLook,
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
import { booking } from "./helpers/bank-import";
import {
  BAKERY,
  BOOKS,
  FOLDERS,
  GARAGE,
  itemIdFor,
  itemOn,
  OCTOBER,
  type ReceiptsApp,
  receiptsApp,
  smallPdf,
} from "./helpers/receipts-app";
import { countRequests } from "./helpers/requests";
import { listSheets, placeTestCopies } from "./helpers/settings";

const UNSURE = 3;
const line = (date: string, cents: number) => ({ year: 2026, key: `row:${OCTOBER}|${date}|${cents}|1` });
const BAKERY_LINE = line("05.10.2026", 1400);
const BOOKS_LINE = line("06.10.2026", 2000);
const TRAMS_LINE = line("08.10.2026", 300);

type Line = typeof BAKERY_LINE;
const offerAt = (id: string, { year, key }: Line): string =>
  `/api/scans/${id}/offer?year=${year}&key=${encodeURIComponent(key)}`;
const offerFor = (w: ReceiptsApp, id: string, on: Line): Promise<LineOffer> => w.ok(offerAt(id, on));
const page = (w: ReceiptsApp, id: string): Promise<ScanDetail> => w.ok(`/api/scans/${id}`);
const waiting = async (w: ReceiptsApp): Promise<string[]> =>
  (await w.ok<WaitingReceipts>("/api/scans")).receipts.map((r) => r.scan);

interface Answer {
  status: number;
  body: ReceiptFiled & ReceiptNotFiled;
}

async function send({ app }: Pick<Built, "app">, id: string, body: unknown): Promise<Answer> {
  const res = await post(app, `/api/scans/${id}/file`, body);
  return { status: res.status, body: (await res.json()) as Answer["body"] };
}

/** The click, with the mark the app offers. */
async function file(w: ReceiptsApp, id: string, on: Line, more: Partial<FileReceiptBody> = {}): Promise<Answer> {
  const { offer, why } = await offerFor(w, id, on);
  if (offer === null) throw new Error(why);
  return send(w, id, { line: on, mark: offer.mark, ...more });
}

/** The file IDs on October's bank lines, by the lines' order. */
const receiptsOn = ({ fakes }: Built): (string | null)[] =>
  fakes
    .sheet(FINANCE)
    .tab(OCTOBER)
    .grid.slice(1)
    .map((r) => /\/d\/([^/]+)/.exec(r[5]!.chipUris[0] ?? "")?.[1] ?? null);
const isInInbox = ({ fakes: { drive } }: Built, id: string): boolean =>
  drive.files.find((f) => f.id === id)!.folderId === drive.addPath(FOLDERS.inbox);
const itemStates = ({ fakes }: Built): string[] =>
  readLines(fakes.sheet(TOOL).tab(ITEMS_TAB).grid).map((l) => stateOf(l as Parameters<typeof stateOf>[0]));
const changesIn = async ({ fakes, toolFolder }: Built) => (await readLog(fakes, toolFolder)).changes;

/** A line of the import record: a payment of October's, and when the card was used. */
function recordLine(booked: string, vendor: string, amount: number, purchased: string) {
  const texts = [`print ${vendor}`, booked, "", vendor, OCTOBER, "2026-11-01T09:00:00.000Z", "a.csv", purchased];
  return texts.map((text, i) => (i === 2 ? cell(`€${amount.toFixed(2)}`, amount) : cell(text)));
}

/** The reading stored on a receipt's file. */
function storedOn({ fakes }: Built, id: string): RawReading | undefined {
  const { reading } = readStored(fakes.drive.files.find((f) => f.id === id)!.properties ?? {}).stored;
  return reading?.read as RawReading | undefined;
}

/** The reads of the two spreadsheets since the calls were last counted. */
const sheetReads = (w: ReceiptsApp): number =>
  Object.entries(w.calls())
    .filter(([call]) => /^(finance|tool)\.(list|read|contents|overview)/.test(call))
    .reduce((sum, [, n]) => sum + n, 0);

/** Two receipts that wait, both read on this Mac, in a look that is ten seconds old. */
async function twoWaiting(says: [string, string] = [BAKERY, BOOKS]) {
  const w = await receiptsApp();
  const bakery = w.put(FOLDERS.inbox, "One.pdf", says[0]);
  const books = w.put(FOLDERS.inbox, "Two.pdf", says[1]);
  await w.items([itemOn(UNSURE, bakery), itemOn(UNSURE, books)]);
  for (const id of [bakery, books]) await page(w, id);
  await w.ok("/api/scans");
  await w.fakes.clock.advance(10_000);
  w.calls();
  return { w, bakery, books };
}

/** All that a click may change, without the log. */
const everything = ({ fakes }: Built): string =>
  JSON.stringify([
    fakes.sheet(FINANCE).tabs,
    fakes.sheet(TOOL).tab(ITEMS_TAB).grid,
    fakes.drive.files.filter((f) => !f.name.startsWith("Log ")),
  ]);

describe("what filing it would do", () => {
  it("is the same on the receipt's page and for the line by itself, and asks Google for nothing", async () => {
    const { w, bakery } = await twoWaiting();
    const { bank } = await page(w, bakery);
    expect(bank!.lines[0]!.file).toEqual({
      mark: expect.any(String),
      filesTo: { folder: "(10) October 2026 Receipts", name: "Example Bakery_€14.00_05.10.2026.pdf" },
      reads: { vendor: "Example Bakery", total: "€14.00", date: "05.10.2026", paidBy: "card", kind: "receipt" },
      note: null,
      differs: null,
      needs: null,
    } satisfies FilingOffer);
    for (const { year, key, file: offer } of bank!.lines) {
      expect(await offerFor(w, bakery, { year, key })).toEqual({ offer, why: null });
    }
    // One the page doesn't show as possible.
    const { offer } = await offerFor(w, bakery, TRAMS_LINE);
    expect(offer).toMatchObject({ differs: { tipOffered: false }, needs: { field: "reason" } });
    expect(w.calls()).toEqual({});
  });

  it("says when the bank took more, which can be a tip, and names the file by the bank line", async () => {
    const { w, bakery } = await twoWaiting();
    const { offer } = await offerFor(w, bakery, BOOKS_LINE);
    expect(offer).toEqual({
      mark: expect.any(String),
      filesTo: { folder: "(10) October 2026 Receipts", name: "Example Books_€20.00_06.10.2026.pdf" },
      reads: { vendor: "Example Books", total: "€14.00", date: "05.10.2026", paidBy: "card", kind: "receipt" },
      note: null,
      differs: { tipOffered: true },
      needs: { field: "reason", why: "Choose why the amounts differ: Tip or Other." },
    } satisfies FilingOffer);
  });

  it("says in one sentence why it can't be filed on a line that has a receipt, or that is gone", async () => {
    const { w, bakery } = await twoWaiting();
    w.file(2, "filed-before");
    await w.fakes.clock.advance(5 * 60_000);
    expect(await offerFor(w, bakery, BOOKS_LINE)).toEqual({ offer: null, why: BY_HAND_SAYS.hasReceipt });
    expect(await offerFor(w, bakery, line("06.10.2026", 1))).toEqual({ offer: null, why: BY_HAND_SAYS.lineGone });
    const taken = (await page(w, bakery)).bank!.lines.filter((l) => l.taken !== null);
    expect(taken.map((l) => l.file)).toEqual(taken.map(() => null));
  });

  it("offers nothing while the needs-attention list can't be read", async () => {
    const { w, bakery } = await twoWaiting();
    await w.fakes.clock.advance(5 * 60_000);
    w.fakes.sheet(TOOL).onRead = (title) => {
      if (title === ITEMS_TAB) throw new Error("Sheets is down");
    };
    expect(await offerFor(w, bakery, BAKERY_LINE)).toEqual({ offer: null, why: NO_FILING });
    expect((await page(w, bakery)).bank!.lines[0]).toMatchObject({ suggested: true, file: null });
  });

  it("is a 404 for no receipt, and a 400 for an address that names no line", async () => {
    const { w, bakery } = await twoWaiting();
    const gone = await get(w.app, offerAt("no-such-file", BAKERY_LINE));
    expect([gone.status, await gone.json()]).toEqual([404, { error: SCAN_GONE }]);
    for (const query of ["", "?year=2026", "?year=x&key=y", "?key=y"]) {
      const res = await get(w.app, `/api/scans/${bakery}/offer${query}`);
      expect([res.status, await res.json()]).toEqual([400, { error: NOT_A_LINE }]);
    }
  });
});

describe("the click", () => {
  it("files the receipt, moves it, closes its item, and is one Change by itself", async () => {
    const { w, bakery } = await twoWaiting();
    const { filesTo } = (await offerFor(w, bakery, BAKERY_LINE)).offer!;
    const { status, body } = await file(w, bakery, BAKERY_LINE);
    expect([status, Object.keys(body)]).toEqual([200, ["change"]]);
    // Where the offer said.
    const { name } = w.fakes.drive.files.find((f) => f.id === bakery)!;
    expect({ folder: (await page(w, bakery)).where, name }).toEqual(filesTo);
    expect(receiptsOn(w)).toEqual([bakery, null, null, null, null]);
    expect([isInInbox(w, bakery), itemStates(w)]).toEqual([false, ["closed", "open"]]);
    const { runs, changes } = await readLog(w.fakes, w.toolFolder);
    expect([runs.map((r) => r.kind), [...changes.keys()]]).toEqual([["single action"], [body.change]]);
    expect(w.served).toEqual([]);
  });

  it("stores the reading as made for that line, which counts for no other", async () => {
    const { w, bakery } = await twoWaiting();
    await file(w, bakery, BOOKS_LINE, { reason: { kind: "tip" } });
    const { readBy, fields } = await page(w, bakery);
    expect([readBy, fields!.total]).toEqual(["Read when you filed it", "€14.00"]);

    const other = await twoWaiting();
    const { writeCells } = other.w.fakes.sheet(FINANCE);
    other.w.fakes.sheet(FINANCE).writeCells = () => Promise.reject(Object.assign(new Error("No"), { status: 403 }));
    const half = await file(other.w, other.bakery, BOOKS_LINE, { reason: { kind: "tip" } });
    expect(half.status).toBe(502);
    other.w.fakes.sheet(FINANCE).writeCells = writeCells;
    const open = await page(other.w, other.bakery);
    expect([open.readBy, open.bank!.says]).toEqual([
      "Read from the picture on this Mac",
      "This looks like Example Bakery, 05.10.2026, €14.00.",
    ]);
  });

  it("stores the day the receipt itself shows, however far it is from the line's, and never one that only the bank has", async () => {
    const other = "Example Books\n12.07.2026\nSumme 20,00 EUR\nKartenzahlung";
    const { w, bakery, books } = await twoWaiting(["Example Bakery\nSumme 14,00 EUR", other]);
    await w.fakes
      .sheet(FINANCE)
      .addTab(LEDGER_TAB, [
        headerRow([...LEDGER_HEADER]),
        recordLine("05.10.2026", "Example Bakery", -14, "03.10.2026 09:42:10"),
        recordLine("06.10.2026", "Example Books", -20, "04.10.2026 11:00:00"),
      ]);
    await w.fakes.clock.advance(5 * 60_000);
    for (const [id, on, day] of [
      [books, BOOKS_LINE, "12.07.2026"],
      [bakery, BAKERY_LINE, "05.10.2026"],
    ] as const) {
      const { offer } = await offerFor(w, id, on);
      expect(offer!.reads.date).toBe(day);
      expect((await send(w, id, { line: on, mark: offer!.mark })).status).toBe(200);
      expect(storedOn(w, id)).toMatchObject({ date: day, paidBy: "card" });
    }
  });

  it("puts the reason and the admin's words in Details", async () => {
    const { w, bakery } = await twoWaiting();
    const answer = await file(w, bakery, BOOKS_LINE, { reason: { kind: "tip" }, words: "Team lunch" });
    expect(answer.status).toBe(200);
    const details = w.fakes.sheet(FINANCE).tab(OCTOBER).grid[2]![4]!.text;
    expect(details).toBe("Receipt €14.00; charge €20.00: tip; Team lunch");
  });

  it("asks whether a total that isn't sure is right, and files once the admin says so", async () => {
    const { w, bakery } = await twoWaiting(["Example Bakery\n05.10.2026\nKartenzahlung", BOOKS]);
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    expect(offer!.needs).toEqual({ field: "total", why: expect.stringContaining("€14.00") });
    const before = everything(w);
    expect(await file(w, bakery, BAKERY_LINE)).toEqual({ status: 422, body: { error: offer!.needs!.why, offer } });
    expect(everything(w)).toBe(before);
    expect((await file(w, bakery, BAKERY_LINE, { isTotalRight: true })).status).toBe(200);
  });

  it("asked twice at once, files once", async () => {
    const { w, bakery } = await twoWaiting();
    const [first, second] = await Promise.all([file(w, bakery, BAKERY_LINE), file(w, bakery, BAKERY_LINE)]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect([first.body.change, second.body.change]).toEqual([expect.any(String), null]);
    expect((await changesIn(w)).size).toBe(1);
  });

  it("files a receipt of two pages as one PDF, which the page then says it is on", async () => {
    const w = await receiptsApp();
    const first = w.put(FOLDERS.inbox, "A.pdf", "Example Books\n06.10.2026", { is: "scan", decisions: { pages: 2 } });
    const partOf = { fileId: first, place: 2 };
    const second = w.put(FOLDERS.inbox, "B.pdf", "Summe 20,00 EUR", { is: "scan", decisions: { partOf } });
    await w.items([itemOn(UNSURE, first)]);
    for (const [id, name] of [
      [first, "A.pdf"],
      [second, "B.pdf"],
    ] as const)
      w.fakes.disk.files.set(`/demo/downloads/receipts/${id}.pdf`, Buffer.from(smallPdf(name)));
    expect(await file(w, first, BOOKS_LINE)).toMatchObject({ status: 200 });
    expect([isInInbox(w, first), isInInbox(w, second)]).toEqual([false, false]);
    expect(await page(w, first)).toMatchObject({ state: "filed", on: { key: BOOKS_LINE.key } });
  });

  it("costs 16 reads of the sheets, and the look that follows it 3 more", async () => {
    const { w, bakery } = await twoWaiting();
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    const changed = w.ctx.receipts!.changed.bind(w.ctx.receipts);
    let inTheClick = 0;
    w.ctx.receipts!.changed = (...args) => {
      inTheClick = sheetReads(w);
      changed(...args);
    };
    expect((await send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark })).status).toBe(200);
    await waiting(w);
    expect([inTheClick, sheetReads(w)]).toEqual([16, 3]);
    // What the line of filings leaves room for (FILING_READS).
    const { ctx } = w;
    ctx.opts.sheetsReads = { msUntil: (most) => (most < READS_A_MINUTE - 16 - 3 - 10 ? 5_000 : 0) };
    expect(notYetMs(ctx)).toBe(0);
    ctx.opts.sheetsReads = { msUntil: (most) => (most <= READS_A_MINUTE - 16 - 3 - 10 ? 5_000 : 0) };
    expect(notYetMs(ctx)).toBe(5_000);
  });
});

describe("a bank line with an old N/A", () => {
  const MARKED_LINE = line("05.10.2026", 1111);
  /** The bakery's line as a run marked it, with another Category since. */
  async function withOldMark() {
    const { w, bakery } = await twoWaiting([BAKERY.replaceAll("14,00", "11,11"), BOOKS]);
    const row = w.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]!;
    [row[2], row[3], row[4], row[5]] = [
      cell("€11.11"),
      cell("Meals"),
      cell("No receipt needed: bank fee"),
      cell("N/A"),
    ];
    await w.fakes.clock.advance(5 * 60_000);
    return { w, bakery };
  }

  const both = (w: ReceiptsApp) => {
    const row = w.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]!;
    return [row[5]!.text, row[4]!.text];
  };

  /** Whether the line counts as missing a receipt, with an item that says what a filing does to its N/A. */
  const stillAsked = async (w: ReceiptsApp): Promise<boolean> => {
    const { items } = await w.ok<MonthsView>("/api/months");
    return items.open.some((i) => i.line?.missingReceipt && i.says.includes(ITEM_SAYS.oldMark));
  };

  it("is suggested and searched for as an open one, says what is replaced, and undo brings both cells back", async () => {
    const { w, bakery } = await withOldMark();
    const [first] = (await page(w, bakery)).bank!.lines;
    expect(first).toMatchObject({
      key: MARKED_LINE.key,
      suggested: true,
      taken: null,
      file: { replaces: BY_HAND_SAYS.oldMark },
    });
    const { lines } = await w.ok<FoundBankLines>(`/api/scans/${bakery}/bank-lines?q=11.11`);
    expect(lines).toMatchObject([{ key: MARKED_LINE.key, taken: null }]);
    expect(await stillAsked(w)).toBe(true);

    const { status, body } = await file(w, bakery, MARKED_LINE);
    expect([status, receiptsOn(w)[0], both(w)[1]]).toEqual([200, bakery, ""]);
    expect([await stillAsked(w), itemStates(w)[0]]).toEqual([false, "closed"]);
    const undo = `/api/undo/changes/${body.change}`;
    const { digest, kept } = await w.ok<UndoPreview>(undo);
    expect([kept, (await post(w.app, undo, { digest })).status]).toEqual([[], 200]);
    expect([both(w), isInInbox(w, bakery)]).toEqual([["N/A", "No receipt needed: bank fee"], true]);
    expect([await stillAsked(w), itemStates(w)[0]]).toEqual([true, "open"]);
  });

  it("refuses the click once somebody wrote in Details, with nothing written", async () => {
    const { w, bakery } = await withOldMark();
    const { offer } = await offerFor(w, bakery, MARKED_LINE);
    w.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![4] = cell("Agreed with the shop");
    const before = everything(w);
    expect(await send(w, bakery, { line: MARKED_LINE, mark: offer!.mark })).toEqual({
      status: 409,
      body: { error: BY_HAND_SAYS.hasReceipt, offer: null },
    });
    expect([everything(w), (await changesIn(w)).size]).toEqual([before, 0]);
  });
});

describe("a bank line of money in (#673)", () => {
  const MONEY_IN = line("12.10.2026", 1400);
  const PURCHASE = "Example Kiosk\n12.10.2026\nSumme 14,00 EUR\nKartenzahlung";
  const REFUND = "Example Kiosk\n12.10.2026 10:15\nGutschrift\nSumme 14,00 EUR\nKartenzahlung";
  type How = "its amount has a plus" | "its Category says so" | "only the import record says so";
  const HOWS: How[] = ["its amount has a plus", "its Category says so", "only the import record says so"];

  /** October has one more line, of money that came in. The import writes it as a plain amount. */
  async function withMoneyIn(how: How, says: string) {
    const { w, bakery: id } = await twoWaiting([says, BOOKS]);
    const amount = how === "its amount has a plus" ? cell("+€14.00", 14) : cell("€14.00", 14);
    const category = how === "its Category says so" ? "refund" : "";
    const finance = w.fakes.sheet(FINANCE);
    finance
      .tab(OCTOBER)
      .grid.push([cell("12.10.2026"), cell("Example Kiosk"), amount, cell(category), cell(""), cell("")]);
    if (how === "only the import record says so")
      await finance.addTab(LEDGER_TAB, [
        headerRow([...LEDGER_HEADER]),
        recordLine("12.10.2026", "Example Kiosk", 14, "12.10.2026 10:15:00"),
      ]);
    await w.fakes.clock.advance(5 * 60_000);
    return { w, id };
  }
  const search = (w: ReceiptsApp, id: string) => w.ok<FoundBankLines>(`/api/scans/${id}/bank-lines?q=kiosk`);

  it.each(HOWS)("is asked about before a purchase goes there, suggested or searched for: %s", async (how) => {
    const { w, id } = await withMoneyIn(how, PURCHASE);
    const suggested = (await page(w, id)).bank!.lines.filter((l) => l.key === MONEY_IN.key);
    // One that shows its plus is only ever a person's to name.
    expect(suggested.map((l) => l.file!.needs!.field)).toEqual(how === "its amount has a plus" ? [] : ["money-in"]);
    expect((await search(w, id)).lines).toMatchObject([{ key: MONEY_IN.key, amount: "+€14.00" }]);

    const { offer } = await offerFor(w, id, MONEY_IN);
    expect(offer!.needs).toEqual({ field: "money-in", why: expect.stringContaining("money in") });
    const before = everything(w);
    expect(await file(w, id, MONEY_IN)).toEqual({ status: 422, body: { error: offer!.needs!.why, offer } });
    expect(everything(w)).toBe(before);
  });

  it.each(HOWS)("takes a refund's receipt once the admin has looked: %s", async (how) => {
    const { w, id } = await withMoneyIn(how, REFUND);
    expect((await search(w, id)).lines).toMatchObject([{ key: MONEY_IN.key, taken: null }]);
    expect((await file(w, id, MONEY_IN, { isTotalRight: true })).status).toBe(200);
    expect(receiptsOn(w)).toEqual([null, null, null, null, null, id]);
    expect(await page(w, id)).toMatchObject({ state: "filed", on: { key: MONEY_IN.key }, finish: null });
  });

  it("is still found for a refund's receipt that doesn't say it is one, and tells its second scan", async () => {
    const slip = REFUND.replace("Gutschrift\n", "");
    const { w, id } = await withMoneyIn("only the import record says so", slip);
    expect((await page(w, id)).bank!.lines[0]).toMatchObject({ key: MONEY_IN.key, suggested: true, amount: "+€14.00" });
    expect((await file(w, id, MONEY_IN, { isTotalRight: true })).status).toBe(200);
    const again = w.put(FOLDERS.inbox, "Again.pdf", `${slip}\n`);
    await w.fakes.clock.advance(5 * 60_000);
    expect((await page(w, again)).bank!.says).toMatch(/^It may be a copy/);
  });

  it("needs the box and the reason when its amount isn't the receipt's", async () => {
    const { w, id } = await withMoneyIn("only the import record says so", REFUND.replace("14,00", "12,00"));
    const refused = await file(w, id, MONEY_IN, { isTotalRight: true });
    expect([refused.status, refused.body.offer!.needs!.field]).toEqual([422, "reason"]);
    const reason = { kind: "other", text: "Sent back in part" } as const;
    expect((await file(w, id, MONEY_IN, { isTotalRight: true, reason })).status).toBe(200);
  });

  it("that wasn't one when the page showed it is a change, and the page then asks", async () => {
    const { w, id } = await withMoneyIn("its Category says so", PURCHASE);
    const category = (text: string) => (w.fakes.sheet(FINANCE).tab(OCTOBER).grid.at(-1)![3] = cell(text));
    category("Books");
    await w.fakes.clock.advance(5 * 60_000);
    const { offer } = await offerFor(w, id, MONEY_IN);
    expect(offer!.needs).toBeNull();
    category("refund");
    const { status, body } = await send(w, id, { line: MONEY_IN, mark: offer!.mark });
    expect([status, body.error]).toEqual([409, BY_HAND_CHANGED]);
    expect((await offerFor(w, id, MONEY_IN)).offer!.needs!.field).toBe("money-in");
  });

  it("is asked about once for a refund that can't be read, with its total", async () => {
    const { w, id } = await withMoneyIn("only the import record says so", "Example Kiosk");
    const { offer } = await offerFor(w, id, MONEY_IN);
    expect(offer!.needs).toEqual({ field: "money-in", why: expect.stringContaining("€14.00") });
    expect((await file(w, id, MONEY_IN, { isTotalRight: true })).status).toBe(200);
  });
});

// Each takes about 0.4 seconds, so a click takes as long as those that follow one another. Nothing in it waits a fixed time.
describe("what a click asks Google", () => {
  /** A receipt to file, in a year whose log and folders are there, with every request counted from now on. */
  async function aboutToFile() {
    const { w, bakery, books } = await twoWaiting();
    for (const path of FOLDERS.others) w.fakes.drive.addPath(path);
    expect((await file(w, books, BOOKS_LINE)).status).toBe(200); // Makes the log.
    await waiting(w);
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    const logId = (await w.fakes.drive.findSpreadsheet(w.toolFolder, "Log 2026"))!;
    const asked = countRequests(w.fakes, { [FINANCE]: "finance", [TOOL]: "tool", [logId]: "log" });
    // Without the look the pages take after it.
    w.ctx.receipts!.changed = () => undefined;
    return { w, bakery, asked, click: () => send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark }) };
  }

  it("is 47 requests, and no more than 28 of them have to follow one another", async () => {
    const { asked, click } = await aboutToFile();
    expect((await click()).status).toBe(200);
    expect([asked.names.length, asked.inARow()]).toEqual([47, 28]);
  });

  it("looks the shared drive up once for the check of Settings and once for the rest, and anew for the next click", async () => {
    const { w, bakery, asked, click } = await aboutToFile();
    const lookUps = () => asked.names.splice(0).filter((name) => name === "drive open").length;
    expect((await click()).status).toBe(200);
    expect(lookUps()).toBe(2);
    // Refused, since it is filed: it looks all the same.
    await send(w, bakery, { line: BOOKS_LINE, mark: "" });
    expect(lookUps()).toBe(2);
  });

  it("lists the finance sheet's tabs before anything is written, and writes nothing when that fails", async () => {
    const { w, bakery, asked, click } = await aboutToFile();
    const before = everything(w);
    const finance = w.fakes.sheet(FINANCE);
    const list = finance.listTabs.bind(finance);
    let times = 0;
    finance.listTabs = async () => {
      if (++times === 2) throw new Error("Sheets is down");
      return list();
    };
    const { status, body } = await click();
    expect([status, body.done]).toEqual([502, undefined]);
    expect(times).toBe(2);
    expect(asked.names.filter((name) => /^log (batchUpdate|writeCells)/.test(name))).toEqual([]);
    expect([everything(w), isInInbox(w, bakery)]).toEqual([before, true]);
  });

  describe("when the inbox isn't the folder any more that the page saw", () => {
    const renameInbox = ({ fakes: { drive } }: ReceiptsApp) => {
      drive.folders.find((f) => f.id === drive.addPath(FOLDERS.inbox))!.name = "Inbox, old";
    };

    it.each(["none", "an empty one"])(
      "refuses, and logs nothing, with the receipt in the old one and %s in its place",
      async (now) => {
        const { w, asked, click } = await aboutToFile();
        renameInbox(w);
        if (now === "an empty one") w.fakes.drive.addPath(FOLDERS.inbox);
        const before = everything(w);
        const { status, body } = await click();
        expect([status, body.error]).toEqual([404, BY_HAND_SAYS.notHere]);
        expect(everything(w)).toBe(before);
        expect(asked.names.filter((name) => /^log (batchUpdate|writeCells)/.test(name))).toEqual([]);
      },
    );

    it("files a receipt that is in the new one", async () => {
      const { w, bakery, click } = await aboutToFile();
      renameInbox(w);
      const { drive } = w.fakes;
      const now = drive.addPath(FOLDERS.inbox);
      Object.assign(
        drive.files.find((f) => f.id === bakery)!,
        { folderId: now, parents: [now] },
      );
      expect((await click()).status).toBe(200);
      expect([receiptsOn(w)[0], isInInbox(w, bakery)]).toEqual([bakery, false]);
    });
  });

  it("says what isn't in when the saving fails, though the folders are being listed beside it", async () => {
    const { w, bakery, click } = await aboutToFile();
    const { drive } = w.fakes;
    drive.setProperties = async () => {
      drive.listFiles = async () => {
        throw new Error("Drive is down");
      };
      throw new Error("Drive is down");
    };
    const { status, body } = await click();
    expect([status, body.done]).toEqual([502, []]);
    expect(body.left!.slice(0, 2)).toEqual([
      "What was decided about the receipt may not be saved.",
      "The receipt isn't on the bank line.",
    ]);
    expect([receiptsOn(w)[0], isInInbox(w, bakery)]).toEqual([null, true]);
  });

  it("asks for a folder's list again when it fails beside the saving", async () => {
    const { w, bakery, click } = await aboutToFile();
    const { drive } = w.fakes;
    const list = drive.listFiles.bind(drive);
    const october = drive.addPath(FOLDERS.october);
    let times = 0;
    drive.listFiles = async (folder) => {
      if (folder === october && ++times === 1) throw new Error("Drive is down");
      return list(folder);
    };
    expect((await click()).status).toBe(200);
    expect([times, isInInbox(w, bakery)]).toEqual([2, false]);
  });

  it("writes and logs nothing on the line when its tab is renamed just before that write", async () => {
    const { w, bakery, click } = await aboutToFile();
    const { drive } = w.fakes;
    const save = drive.setProperties.bind(drive);
    const tab = w.fakes.sheet(FINANCE).tab(OCTOBER);
    drive.setProperties = async (...args) => {
      const saved = await save(...args);
      tab.title = "October, old";
      return saved;
    };
    const { status, body } = await click();
    expect([status, body.done]).toEqual([502, ["What was decided about the receipt is saved."]]);
    expect(body.left![0]).toMatch(/on the bank line/);
    expect([tab.grid[1]![5]!.chipUris, isInInbox(w, bakery)]).toEqual([[], true]);
    const { rows } = (await changesIn(w)).get(body.change!)!;
    expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(["file properties"]));
  });
});

describe("when a card was used, from the import record", () => {
  /** The bakery's line in a record, used at the receipt's own minute, 09:42. */
  const recordIn = (id: string, w: ReceiptsApp, purchased = "05.10.2026 09:42:10") => {
    const line = recordLine("05.10.2026", "Example Bakery", -14, purchased);
    return w.fakes.sheet(id).addTab(LEDGER_TAB, [headerRow([...LEDGER_HEADER]), line]);
  };
  const world = async (...places: [id: string, purchased?: string][]) => {
    const w = await receiptsApp();
    for (const [id, purchased] of places) await recordIn(id, w, purchased);
    const scan = w.put(FOLDERS.inbox, "One.pdf", BAKERY);
    await w.items([itemOn(UNSURE, scan)]);
    await get(w.app, "/api/lock"); // Settings are read once, whatever the first page is.
    w.calls();
    return { w, scan };
  };
  const matched = async (w: ReceiptsApp, scan: string) => (await page(w, scan)).bank!.lines[0]!.on;

  it.each<[string, [id: string, purchased?: string][], boolean]>([
    ["the finance sheet's own, before go-live", [[FINANCE]], true],
    ["the tool spreadsheet's, once it is there", [[TOOL]], true],
    [
      "the tool spreadsheet's alone, though the old one is still there",
      [[TOOL], [FINANCE, "05.10.2026 18:00:00"]],
      true,
    ],
    ["no other than the tool spreadsheet's", [[TOOL, "05.10.2026 18:00:00"], [FINANCE]], false],
  ])("is taken from %s, by the page and by the click alike", async (_, places, isAtTheMinute) => {
    const { w, scan } = await world(...places);
    expect((await matched(w, scan)).includes("time")).toBe(isAtTheMinute);
    expect((await file(w, scan, BAKERY_LINE)).status).toBe(200);
  });

  it("costs one read a look once it is in the tool spreadsheet, none for a click or the look after it, and one after a run", async () => {
    const { w, scan } = await world([TOOL]);
    const { sheet } = w.fakes;
    const reads = () => sheet(TOOL).reads.get(LEDGER_TAB) ?? 0;
    await page(w, scan);
    expect(reads()).toBe(1);
    expect((await file(w, scan, BAKERY_LINE)).status).toBe(200);
    await waiting(w);
    expect(reads()).toBe(1);
    // A run may have imported.
    const { runId } = (await (await post(w.app, "/api/runs", { kind: "mark-no-receipt" })).json()) as { runId: string };
    await events(w.app, runId);
    await waiting(w);
    expect(reads()).toBe(2);
  });
});

describe("the vendor rules a click goes by", () => {
  const card = (counterparty: string, at: string): CsvBooking => ({
    ...booking("05.10.2026", counterparty, -1400),
    type: "Debit",
    bookingText: `${counterparty} Kartenzahlung ${at}`,
  });
  /**
   * The bank took €14.00 twice on one day, and only a rule says that one of them, by card, is the bakery's. The receipt
   * doesn't say how it was paid, so what is stored of that is what the bank's booking has.
   */
  const world = async () => {
    const w = await receiptsApp();
    await w.rules({ Vendors: [{ "Bank text starts with": "EXAMPLE BOOKS", Vendor: "Example Books" }] });
    await w.fakes.sheet(TOOL).addTab(LEDGER_TAB, [headerRow([...LEDGER_HEADER])]);
    w.keepExport(card("BKRY 12", "2026-10-03 09:42:10"), card("OTHER 7", "2026-10-04 11:00:00"));
    const text = "Example Bakery\nSumme 14,00 EUR";
    const [bakery, books] = [w.put(FOLDERS.inbox, "One.pdf", text), w.put(FOLDERS.inbox, "Two.pdf", BOOKS)];
    await w.items([itemOn(UNSURE, bakery), itemOn(UNSURE, books)]);
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    await waiting(w);
    return { w, bakery, books, body: { line: BAKERY_LINE, mark: offer!.mark } };
  };
  const BKRY = { "Bank text starts with": "BKRY", Vendor: "Example Bakery" };
  const addRule = async (w: ReceiptsApp): Promise<string> => {
    const change = { do: "add", tab: "Vendors", fields: BKRY };
    const { digest } = (await (await post(w.app, "/api/rules/preview", change)).json()) as RulePreview;
    const res = await post(w.app, "/api/rules/change", { ...change, digest });
    expect(res.status).toBe(200);
    return ((await res.json()) as RuleSaved).change!;
  };
  /** The same rule, put in the sheet by somebody else. */
  const typeRule = (w: ReceiptsApp) =>
    void w.fakes
      .sheet(TOOL)
      .tab("Vendors")
      .grid.push(VENDORS_HEADERS.map((h) => cell(BKRY[h as keyof typeof BKRY] ?? "")));
  const storedAsPaidBy = (w: Built, id: string): string | undefined => storedOn(w, id)?.paidBy;

  it("are the ones a rule saved in the app left: what was offered before it is shown anew, with nothing written", async () => {
    const { w, bakery, body } = await world();
    await addRule(w);
    const before = everything(w);
    const answer = await send(w, bakery, body);
    expect([answer.status, answer.body.error]).toEqual([409, BY_HAND_CHANGED]);
    expect(everything(w)).toBe(before);
    expect((await offerFor(w, bakery, BAKERY_LINE)).offer).toEqual(answer.body.offer);
    expect((await send(w, bakery, { ...body, mark: answer.body.offer!.mark })).status).toBe(200);
    expect(storedAsPaidBy(w, bakery)).toBe("card");
  });

  it("are the ones the undo of a rule left", async () => {
    const { w, bakery, body } = await world();
    const change = await addRule(w);
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    expect(offer!.mark).not.toBe(body.mark);
    const { digest } = await w.ok<UndoPreview>(`/api/undo/changes/${change}`);
    expect((await post(w.app, `/api/undo/changes/${change}`, { digest })).status).toBe(200);
    expect((await send(w, bakery, { ...body, mark: offer!.mark })).status).toBe(409);
    expect((await send(w, bakery, body)).status).toBe(200);
    expect(storedAsPaidBy(w, bakery)).toBe("transfer");
  });

  it("are never more than five minutes old, whoever changed them, also when a click came between", async () => {
    const { w, bakery, books, body } = await world();
    const { offer } = await offerFor(w, books, BOOKS_LINE);
    typeRule(w);
    await w.fakes.clock.advance(4 * 60_000);
    // The look after this click takes the rules of the one before it.
    expect((await send(w, books, { line: BOOKS_LINE, mark: offer!.mark })).status).toBe(200);
    await waiting(w);
    await w.fakes.clock.advance(60_000);
    const answer = await send(w, bakery, body);
    expect([answer.status, answer.body.error]).toEqual([409, BY_HAND_CHANGED]);
    expect(storedAsPaidBy(w, bakery)).toBeUndefined();
  });

  it("cost a click nothing while they are newer, and one whole look once they aren't", async () => {
    const reads = async (minutes: number) => {
      const { w, bakery, body } = await world();
      await w.fakes.clock.advance(minutes * 60_000);
      await get(w.app, "/api/lock"); // Settings are read again after a while, whatever is asked.
      const changed = w.ctx.receipts!.changed.bind(w.ctx.receipts);
      let inTheClick = 0;
      w.ctx.receipts!.changed = (...args) => {
        inTheClick = sheetReads(w);
        changed(...args);
      };
      w.calls();
      expect((await send(w, bakery, body)).status).toBe(200);
      return inTheClick;
    };
    expect([await reads(4), await reads(5)]).toEqual([16, 16 + 6]);
  });
});

describe("the pages after it", () => {
  it("are never from before it when they are asked for at the same moment as the new look ends", async () => {
    const { w, bakery } = await twoWaiting();
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    const clicked = send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark });
    await clicked;
    // The new look is under way, and this one begins on the old.
    const pages = await Promise.all(Array.from({ length: 5 }, () => page(w, bakery)));
    expect(new Set(pages.map((p) => p.state))).toEqual(new Set(["filed"]));
  });

  it("have neither the line that was filled nor the receipt, from a look ten seconds old", async () => {
    const { w, bakery, books } = await twoWaiting([BAKERY, `${BAKERY}\nAnother one`]);
    expect(await waiting(w)).toEqual([bakery, books]);
    const before = (await page(w, books)).bank!.lines[0]!;
    expect([before.key, before.file]).toEqual([BAKERY_LINE.key, expect.any(Object)]);

    expect((await file(w, bakery, BAKERY_LINE)).status).toBe(200);

    expect(await offerFor(w, books, BAKERY_LINE)).toEqual({ offer: null, why: BY_HAND_SAYS.hasReceipt });
    expect(await waiting(w)).toEqual([books]);
    const after = (await page(w, books)).bank!.lines.find((l) => l.key === BAKERY_LINE.key);
    expect(after).toMatchObject({ takenBy: bakery, file: null });
    expect(await page(w, bakery)).toMatchObject({ state: "filed", on: { key: BAKERY_LINE.key }, bank: null });
  });

  it("the undo's preview is the same each time while nothing changed, though Drive gives the file's properties in any order", async () => {
    const { w, bakery } = await twoWaiting();
    const { body } = await file(w, bakery, BAKERY_LINE);
    const digests: string[] = [];
    for (let i = 0; i < 4; i++) digests.push((await w.ok<UndoPreview>(`/api/undo/changes/${body.change!}`)).digest);
    expect(new Set(digests)).toEqual(new Set([digests[0]]));
  });

  const undone: [string, (w: ReceiptsApp, change: string, scan: string) => Promise<number>][] = [
    [
      "the change is undone",
      async (w, change) => {
        const { digest } = await w.ok<UndoPreview>(`/api/undo/changes/${change}`);
        const res = await post(w.app, `/api/undo/changes/${change}`, { digest });
        expect(((await res.json()) as UndoDone).missed).toEqual([]);
        return res.status;
      },
    ],
    [
      "its item is opened again",
      async (w, _change, scan) => {
        const path = `/api/items/${itemIdFor(UNSURE, scan)}`;
        const { seen } = await w.ok<ItemDetail>(path);
        const asked = (await (await post(w.app, `${path}/reopen`, { seen })).json()) as {
          undo?: UndoPreview;
          preview?: UndoPreview;
        };
        const digest = (asked.undo ?? asked.preview)?.digest;
        return (await post(w.app, `${path}/reopen`, { seen, digest })).status;
      },
    ],
  ];
  it.each(undone)("have both again once %s", async (_, undo) => {
    const { w, bakery, books } = await twoWaiting([BAKERY, `${BAKERY}\nAnother one`]);
    const start = everything(w);
    const { body } = await file(w, bakery, BAKERY_LINE);
    expect(await waiting(w)).toEqual([books]);
    await page(w, books);
    await w.fakes.clock.advance(10_000);

    expect(await undo(w, body.change!, bakery)).toBe(200);

    expect([receiptsOn(w)[0], isInInbox(w, bakery), itemStates(w)]).toEqual([null, true, ["open", "open"]]);
    expect((await waiting(w)).sort()).toEqual([bakery, books].sort());
    for (const id of [books, bakery]) expect((await offerFor(w, id, BAKERY_LINE)).offer).not.toBeNull();
    // Not the same as before: a value undo takes back is stored as `none`. The reading the click stored is gone.
    expect(everything(w)).not.toBe(start);
    const { properties } = w.fakes.drive.files.find((f) => f.id === bakery)!;
    expect(readStored(properties!).stored.reading).toBeNull();
  });

  it.each(undone)("have a receipt whose file came in twice once again, once %s", async (_, undo) => {
    const w = await receiptsApp();
    // Here a file's name makes its content.
    const [shown, copy] = [
      w.put(FOLDERS.inbox, "Twice.pdf", BAKERY),
      w.put(FOLDERS.inbox, "Twice.pdf", BAKERY),
    ].sort() as [string, string];
    await w.items([itemOn(UNSURE, shown), itemOn(UNSURE, copy)]);
    await page(w, shown);
    expect(await waiting(w)).toEqual([shown]);
    const { body } = await file(w, shown, BAKERY_LINE);
    expect(await waiting(w)).toEqual([]);
    await w.fakes.clock.advance(10_000);

    expect(await undo(w, body.change!, shown)).toBe(200);
    expect(await waiting(w)).toEqual([shown]);
    expect((await offerFor(w, shown, BAKERY_LINE)).offer).not.toBeNull();
  });
});

it("no page is from before a run once the run has ended", async () => {
  const { w, bakery } = await twoWaiting();
  const { runId } = (await (await post(w.app, "/api/runs", { kind: "mark-no-receipt" })).json()) as { runId: string };
  w.file(1, "filed-in-the-run");
  await events(w.app, runId);
  expect(await offerFor(w, bakery, BAKERY_LINE)).toEqual({ offer: null, why: BY_HAND_SAYS.hasReceipt });
});

const octobers = ({ fakes }: Built): string[] =>
  fakes.drive.folders.filter((f) => f.name === FOLDERS.october.at(-1)).map((f) => f.id);
const liesIn = ({ fakes }: Built, id: string): string => fakes.drive.files.find((f) => f.id === id)!.folderId;

describe("a month with two folders (#683)", () => {
  const TWO =
    "October 2026 has two folders in Google Drive. The app files receipts in the older one and finds them in both. You can move the newer one's files into the older one in Google Drive: Each folder's details say when it was created.";

  /** Drive gives the newer one first, and it has the trams' receipt, which another Mac filed. */
  async function withTwo() {
    const made = await twoWaiting();
    const { w } = made;
    const { drive } = w.fakes;
    const [older] = octobers(w) as [string];
    const folder = drive.folders.find((f) => f.id === older)!;
    folder.createdTime = "2026-11-02T09:00:00.000Z";
    drive.folders.unshift({ ...folder, id: "newer", createdTime: "2026-11-02T09:00:01.000Z" });
    const trams = w.put(FOLDERS.october, "Trams.pdf", "Example Trams\n08.10.2026\nSumme 3,00 EUR");
    drive.files.find((f) => f.id === trams)!.appProperties = { receiptMd5: "x" };
    w.file(4, trams);
    expect(liesIn(w, trams)).toBe("newer");
    await w.fakes.clock.advance(5 * 60_000);
    return { ...made, trams, older };
  }
  const pile = (w: ReceiptsApp) => w.ok<WaitingReceipts>("/api/scans");

  it("loads, files into the older one, and still has what is in the newer one on its line", async () => {
    const { w, bakery, books, trams, older } = await withTwo();
    expect((await pile(w)).receipts.map((r) => r.scan).sort()).toEqual([bakery, books].sort());
    expect(await page(w, trams)).toMatchObject({ state: "filed", on: { key: TRAMS_LINE.key }, what: null });
    expect((await file(w, bakery, BAKERY_LINE)).status).toBe(200);
    expect([liesIn(w, bakery), octobers(w).sort()]).toEqual([older, [older, "newer"].sort()]);
    expect((await page(w, bakery)).state).toBe("filed");
  });

  it("is told in one sentence for the month, and no more once the newer one's files are moved by hand", async () => {
    const { w, bakery, trams, older } = await withTwo();
    const before = everything(w);
    expect((await pile(w)).twoFolders).toEqual([TWO]);
    // The app itself moved, renamed and deleted nothing.
    expect([everything(w), octobers(w).length]).toEqual([before, 2]);
    await file(w, bakery, BAKERY_LINE);
    expect((await pile(w)).twoFolders).toEqual([TWO]);
    const { drive } = w.fakes;
    await drive.moveFile(trams, { from: "newer", to: older, name: "Trams.pdf" });
    await w.fakes.clock.advance(5 * 60_000);
    expect(await pile(w)).not.toHaveProperty("twoFolders");
    // Nor does it matter to the app that the empty one is then deleted.
    drive.trash.add("newer");
    await w.fakes.clock.advance(5 * 60_000);
    expect((await page(w, trams)).state).toBe("filed");
  });

  it("has an undo of a filing in either: the receipt is back in the inbox, and off its line", async () => {
    for (const inNewer of [false, true]) {
      const { w, bakery, older } = await withTwo();
      // Drive's search doesn't show the older one yet when this one is filed.
      if (inNewer) w.fakes.drive.unlisted.add(older);
      const { body } = await file(w, bakery, BAKERY_LINE);
      w.fakes.drive.unlisted.clear();
      expect(liesIn(w, bakery)).toBe(inNewer ? "newer" : older);
      const { digest } = await w.ok<UndoPreview>(`/api/undo/changes/${body.change!}`);
      const res = await post(w.app, `/api/undo/changes/${body.change!}`, { digest });
      expect([res.status, ((await res.json()) as UndoDone).missed]).toEqual([200, []]);
      expect([isInInbox(w, bakery), receiptsOn(w)[0]]).toEqual([true, null]);
      expect((await pile(w)).receipts.map((r) => r.scan)).toContain(bakery);
    }
  });

  it("is an error for any other folder that is there twice", async () => {
    const { w } = await withTwo();
    const { drive } = w.fakes;
    const inbox = drive.folders.find((f) => f.name === FOLDERS.inbox.at(-1))!;
    await drive.createFolder(inbox.parentId, inbox.name);
    await w.fakes.clock.advance(5 * 60_000);
    // The app knows this inbox from before; one that starts now doesn't.
    const other = buildApp({ on: w, receiptsOnThisMac: { mac: w.reader, disk: memoryScanDisk(w.fakes.disk) } });
    expect((await get(other.app, "/api/scans")).status).toBe(502);
  });
});

describe("a bank line whose date isn't in its tab's month (#683)", () => {
  /** The bakery's line of October has this date, and September has its folder. */
  async function dated(date: string, says: [string, string] = [BAKERY, BOOKS]) {
    const made = await twoWaiting(says);
    const { w } = made;
    w.fakes.drive.addPath(monthFolderPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), 2026, 9));
    w.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![0] = cell(date);
    await w.fakes.clock.advance(5 * 60_000);
    return { ...made, at: line(date, 1400) };
  }
  const ASKS =
    "This bank line is in October 2026, but its date is 05.09.2026. If the date is right, the receipt goes in the folder of September 2026. If it's wrong, ask support to correct it first.";

  it("asks before it files, naming both months, and files there once the admin says it is right", async () => {
    const { w, bakery, at } = await dated("05.09.2026");
    const { offer } = await offerFor(w, bakery, at);
    expect(offer).toMatchObject({
      needs: { field: "month", why: ASKS },
      filesTo: { folder: "(9) September 2026 Receipts" },
    });
    const before = everything(w);
    expect(await file(w, bakery, at)).toEqual({ status: 422, body: { error: ASKS, offer } });
    expect([everything(w), (await changesIn(w)).size]).toEqual([before, 0]);

    expect((await file(w, bakery, at, { isTotalRight: true })).status).toBe(200);
    expect([receiptsOn(w)[0], isInInbox(w, bakery)]).toEqual([bakery, false]);
    expect(await page(w, bakery)).toMatchObject({ where: "(9) September 2026 Receipts", state: "filed", finish: null });
  });

  it("asks one thing for all there is to look at when the total isn't sure either, or it's money in", async () => {
    const unread = await dated("05.09.2026", ["Example Bakery", BOOKS]);
    const total = "The receipt's total isn't sure. Look at the receipt, and say whether it is €14.00.";
    const asked = (await offerFor(unread.w, unread.bakery, unread.at)).offer!.needs;
    expect(asked).toEqual({ field: "month", why: `${ASKS} ${total}` });
    expect((await file(unread.w, unread.bakery, unread.at, { isTotalRight: true })).status).toBe(200);

    const income = await dated("05.09.2026");
    income.w.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![3] = cell("refund");
    await income.w.fakes.clock.advance(5 * 60_000);
    const { offer } = await offerFor(income.w, income.bakery, income.at);
    expect(offer!.needs).toEqual({
      field: "month",
      why: expect.stringContaining(`${ASKS} This bank line is money in.`),
    });
  });

  it("asks nothing new when they agree", async () => {
    const { w, bakery, at } = await dated("06.10.2026");
    expect((await offerFor(w, bakery, at)).offer!.needs).toBeNull();
    expect((await file(w, bakery, at)).status).toBe(200);
  });

  it.each(["05.10.2025", "05.10.2062"])(
    "refuses a date in a year with no open finance sheet, %s, though its folder is there, also on the receipt's own page",
    async (date) => {
      const { w, bakery, at } = await dated(date);
      const year = Number(date.slice(-4));
      w.fakes.drive.addPath(monthFolderPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), year, 10));
      const why = `This bank line is in October 2026, but its date is ${date}. The app has no open finance sheet for ${year}. Ask support to correct the date.`;
      expect(await offerFor(w, bakery, at)).toEqual({ offer: null, why });
      const shown = (await page(w, bakery)).bank!.lines.filter((l) => l.key === at.key);
      expect(shown.map((l) => [l.file, l.whyNot])).toEqual([[null, why]]);
      const before = [w.fakes.drive.folders.length, everything(w)];
      // A click can't get round it either, whatever it says.
      const { status, body } = await send(w, bakery, { line: at, mark: "any", isTotalRight: true });
      expect([status, body]).toEqual([422, { error: why, offer: null }]);
      expect([w.fakes.drive.folders.length, everything(w)]).toEqual(before);
    },
  );
});

it("with two years open, a December scan on January's line is written in 2027's sheet and folder alone, and undo takes it back", async () => {
  const [NEXT, JANUARY] = ["demo-2027", "(1) January 2027"];
  const w = await receiptsApp();
  const { drive } = w.fakes;
  await w.fakes.clock.advance(53 * 24 * 60 * 60_000); // 6 January.
  const [old, next] = [w.fakes.sheet(FINANCE), w.fakes.sheet(NEXT)];
  await next.addMonth(JANUARY, [sheetRow({ date: "04.01.2027", vendor: "Example Florist", amount: "€47.11" })]);
  placeTestCopies(drive, PROGRAM, NEXT);
  await listSheets(w.fakes, TOOL, [2026, FINANCE], [2027, NEXT]);
  const target = resolveDriveTarget(PROGRAM, {});
  const january = drive.addPath(monthFolderPath(PROGRAM, target, 2027, 1));
  drive.addPath(receiptsInboxPath(PROGRAM, target, 2027));
  const scan = w.put(FOLDERS.inbox, "One.pdf", "Example Florist\n30.12.2026\nSumme 47,11 EUR\nKartenzahlung");
  await w.items([itemOn(UNSURE, scan)]);
  const before = JSON.stringify(old.tabs);
  const receipt = () => next.tab(JANUARY).grid[1]![5]!.chipUris;

  const { status, body } = await file(w, scan, { year: 2027, key: `row:${JANUARY}|04.01.2027|4711|1` });
  expect(status).toBe(200);
  expect(receipt()).toEqual([expect.stringContaining(scan)]);
  expect(drive.files.find((f) => f.id === scan)!.folderId).toBe(january);
  expect([JSON.stringify(old.tabs), old.writes, old.batches]).toEqual([before, [], []]);

  const undo = `/api/undo/changes/${body.change!}`;
  const { digest } = await w.ok<UndoPreview>(undo);
  expect((await post(w.app, undo, { digest })).status).toBe(200);
  expect([receipt(), isInInbox(w, scan), JSON.stringify(old.tabs)]).toEqual([[], true, before]);
});

// The finance sheets as one refuse such a sheet, so the months show nothing. Each is opened by itself here.
it.each([2026, 2027])(
  "files nothing while 2026's sheet has a month tab from 2027, also on %i's line of that month",
  async (year) => {
    const [NEXT, JANUARY] = ["demo-2027", "(1) January 2027"];
    const w = await receiptsApp();
    const { drive } = w.fakes;
    await w.fakes.clock.advance(53 * 24 * 60 * 60_000); // 6 January.
    const [old, next] = [w.fakes.sheet(FINANCE), w.fakes.sheet(NEXT)];
    const florist = () => sheetRow({ date: "04.01.2027", vendor: "Example Florist", amount: "€47.11" });
    await old.addMonth(JANUARY, [florist()]);
    await next.addMonth(JANUARY, [florist()]);
    placeTestCopies(drive, PROGRAM, NEXT);
    await listSheets(w.fakes, TOOL, [2026, FINANCE], [2027, NEXT]);
    const target = resolveDriveTarget(PROGRAM, {});
    drive.addPath(monthFolderPath(PROGRAM, target, 2027, 1));
    drive.addPath(receiptsInboxPath(PROGRAM, target, 2027));
    const scan = w.put(FOLDERS.inbox, "One.pdf", "Example Florist\n30.12.2026\nSumme 47,11 EUR\nKartenzahlung");
    await w.items([itemOn(UNSURE, scan)]);
    const says = `The finance sheet for 2026 has a month tab from 2027, "${JANUARY}". Call support.`;

    const list = await get(w.app, "/api/scans");
    expect([list.status, await list.json()]).toEqual([502, { error: says, problemId: expect.any(String) }]);
    const click = { line: { year, key: `row:${JANUARY}|04.01.2027|4711|1` }, mark: "seen" };
    const { status, body } = await send(w, scan, click);
    expect([status, body.error]).toEqual([502, expect.stringContaining(says)]);
    expect([old.writes, old.batches, next.writes, next.batches]).toEqual([[], [], [], []]);
    expect(isInInbox(w, scan)).toBe(true);
  },
);

describe("a month with no folder yet", () => {
  const withoutFolder = async () => {
    const made = await twoWaiting();
    const { folders } = made.w.fakes.drive;
    const october = folders.findIndex((f) => f.name === FOLDERS.october.at(-1));
    folders.splice(october, 1);
    return made;
  };

  it("gets it from the click, which holds the run lock while it makes it, in the same Change", async () => {
    const { w, bakery } = await withoutFolder();
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    const { createFolder } = w.fakes.drive;
    const held: string[] = [];
    w.fakes.drive.createFolder = (...args) => {
      held.push(lockRecord(w.fakes).what);
      return createFolder.apply(w.fakes.drive, args);
    };
    const { status, body } = await send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark });
    expect([status, held, lockRecord(w.fakes).run]).toEqual([200, ["File a receipt"], ""]);
    const changes = await changesIn(w);
    expect([...changes.keys()]).toEqual([body.change]);
    expect(changes.get(body.change!)!.rows.some((r) => r.kind === "folder made")).toBe(true);
  });

  describe("when a run crashed and left its record on the lock", () => {
    const STOPPED =
      /^The last run \(Fill categories, started by Support S \(support@example\.org\) .+\) stopped at 1 of 1: Fill categories\. What it did is kept\.$/;
    const crashed = async (made: ReturnType<typeof twoWaiting>) => {
      const { w, ...ids } = await made;
      plantSupportRun(w.fakes, new Date(w.fakes.now().getTime() - 11 * 60_000));
      return { w, ...ids };
    };
    /** The lines of a run started now. */
    const nextRun = async (w: ReceiptsApp): Promise<string[]> => {
      const { runId } = (await (await post(w.app, "/api/runs", { kind: "mark-no-receipt" })).json()) as {
        runId: string;
      };
      return (await events(w.app, runId)).flatMap((e) => (e.type === "line" ? [e.text as string] : []));
    };

    it("files as before and says that it stopped, which the next run doesn't say again", async () => {
      const { w, bakery } = await crashed(withoutFolder());
      const { status, body } = await file(w, bakery, BAKERY_LINE);
      expect([status, body]).toEqual([200, { change: expect.any(String), stoppedRun: expect.stringMatching(STOPPED) }]);
      expect([receiptsOn(w)[0], isInInbox(w, bakery), lockRecord(w.fakes).run]).toEqual([bakery, false, ""]);
      expect((await nextRun(w)).filter((text) => STOPPED.test(text))).toEqual([]);
    });

    it("says it beside what a filing that stopped half way did", async () => {
      const { w, bakery } = await crashed(withoutFolder());
      w.fakes.drive.createFolder = () => Promise.reject(new Error("Drive is down"));
      const { status, body } = await file(w, bakery, BAKERY_LINE);
      expect([status, body.left !== undefined, body.stoppedRun]).toEqual([502, true, expect.stringMatching(STOPPED)]);
    });

    it("leaves it to the next run when the click takes no lock", async () => {
      const { w, bakery } = await crashed(twoWaiting());
      const { status, body } = await file(w, bakery, BAKERY_LINE);
      expect([status, Object.keys(body)]).toEqual([200, ["change"]]);
      expect((await nextRun(w)).filter((text) => STOPPED.test(text))).toHaveLength(1);
    });
  });

  it("gets one folder for two receipts, though Drive's search doesn't show the new one yet", async () => {
    const { w, bakery, books } = await withoutFolder();
    w.fakes.drive.isSearchLate = true;
    expect((await file(w, bakery, BAKERY_LINE)).status).toBe(200);
    expect((await file(w, books, BOOKS_LINE)).status).toBe(200);
    const [october, ...more] = octobers(w);
    expect([more, liesIn(w, bakery), liesIn(w, books)]).toEqual([[], october, october]);
    // Once the search shows it, the next click finds it there.
    w.fakes.drive.unlisted.clear();
    const trams = w.put(FOLDERS.inbox, "Three.pdf", "Example Trams\n08.10.2026\nSumme 3,00 EUR\nKartenzahlung");
    await w.fakes.clock.advance(5 * 60_000);
    expect((await file(w, trams, TRAMS_LINE)).status).toBe(200);
    expect([octobers(w), liesIn(w, trams)]).toEqual([[october], october]);
  });

  it.each(["had landed", "lands later"])(
    "gets one folder when the answer that it was made got lost and the click is done again: it %s",
    async (when) => {
      const { w, bakery } = await withoutFolder();
      const { drive } = w.fakes;
      const { createFolder } = drive;
      drive.isSearchLate = true;
      let land = async () => {};
      drive.createFolder = async (...args) => {
        land = async () => void (await createFolder.apply(drive, args));
        if (when === "had landed") await land();
        drive.createFolder = async (...again) => {
          // The first one reaches Drive just before the second.
          if (when === "lands later") await land();
          return createFolder.apply(drive, again);
        };
        throw new Error("Drive is down");
      };
      const first = await file(w, bakery, BAKERY_LINE);
      expect([first.status, first.body.left]).toEqual([
        502,
        expect.arrayContaining(["The month's folder may not be there yet."]),
      ]);
      const again = await file(w, bakery, BAKERY_LINE);
      expect(again.status).toBe(200);
      expect(octobers(w)).toEqual([liesIn(w, bakery)]);
    },
  );

  it("isn't made for a date in another month than the line's tab, also when the admin says the date is right", async () => {
    const [date, folder] = ["05.02.2026", "(2) February 2026 Receipts"];
    const { w, bakery } = await twoWaiting();
    const { drive } = w.fakes;
    w.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![0] = cell(date);
    await w.fakes.clock.advance(5 * 60_000);
    const before = [drive.folders.length, everything(w)];
    const { status, body } = await file(w, bakery, line(date, 1400), { isTotalRight: true });
    expect([status, body]).toEqual([
      422,
      {
        error: `The date on that bank line isn't in the month of its tab, "${OCTOBER}", and Google Drive has no folder "${folder}". Ask support to look at it.`,
        offer: null,
      },
    ]);
    expect([drive.folders.length, everything(w)]).toEqual(before);
    expect((await changesIn(w)).size).toBe(0);
  });

  it("is made anew when somebody renamed the one a click made", async () => {
    const { w, bakery, books } = await withoutFolder();
    expect((await file(w, bakery, BAKERY_LINE)).status).toBe(200);
    const { folders } = w.fakes.drive;
    folders.find((f) => f.id === octobers(w)[0])!.name = "Renamed by hand";
    await w.fakes.clock.advance(5 * 60_000);
    expect((await file(w, books, BOOKS_LINE)).status).toBe(200);
    expect(octobers(w)).toEqual([liesIn(w, books)]);
  });

  it("refuses the click as while a run is going when a run takes the lock first, with nothing written", async () => {
    const { w, bakery } = await withoutFolder();
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    const before = everything(w);
    // After the click's last look at the lock, and before it takes it.
    let reads = 0;
    w.fakes.sheet(TOOL).onRead = (title) => {
      if (title === ITEMS_TAB && ++reads === 2) plantSupportRun(w.fakes);
    };
    const { status, body } = await send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark });
    expect([status, body]).toEqual([409, { error: expect.stringContaining("A run is going"), runGoing: true }]);
    expect(everything(w)).toBe(before);
    expect((await changesIn(w)).size).toBe(0);
  });
});

it("a receipt the Mac is still reading can't be filed by the bank line's values, and by its own once it is read", async () => {
  const w = await receiptsApp({ waitMs: 30 });
  // The bank took €14.00, and the receipt says €12.00.
  const scan = w.put(FOLDERS.inbox, "Slow.pdf", BAKERY.replaceAll("14,00", "12,00"));
  await w.items([itemOn(UNSURE, scan)]);
  const { open, opened } = gate();
  const { read } = w.reader;
  w.reader.read = async (path) => opened.then(() => read.call(w.reader, path));
  expect(await offerFor(w, scan, BAKERY_LINE)).toEqual({ offer: null, why: BY_HAND_SAYS.stillReading });
  const before = everything(w);
  const early = await send(w, scan, { line: BAKERY_LINE, mark: "any", isTotalRight: true });
  expect(early).toEqual({ status: 422, body: { error: BY_HAND_SAYS.stillReading, offer: null } });
  expect(everything(w)).toBe(before);

  open();
  await new Promise((done) => setTimeout(done, 20));
  const { offer } = await offerFor(w, scan, BAKERY_LINE);
  expect(offer).toMatchObject({ reads: { total: "€12.00" }, differs: { tipOffered: true } });
});

it("one that somebody linked by hand says that it is still being read, and then has what finishes it", async () => {
  const w = await receiptsApp({ waitMs: 30 });
  const scan = w.put(FOLDERS.inbox, "Slow.pdf", BAKERY);
  await w.items([itemOn(UNSURE, scan)]);
  w.file(1, scan);
  const { open, opened } = gate();
  const { read } = w.reader;
  w.reader.read = async (path) => opened.then(() => read.call(w.reader, path));
  expect(await page(w, scan)).toMatchObject({
    state: "filed",
    finish: null,
    stillReading: true,
    reason: BY_HAND_SAYS.stillReading,
  });
  open();
  await new Promise((done) => setTimeout(done, 20));
  const shown = await page(w, scan);
  expect(shown).toMatchObject({ state: "filed", finish: { mark: expect.any(String) }, reason: null });
  expect(shown).not.toHaveProperty("stillReading");
});

describe("a click that is refused", () => {
  it.each<[string, (w: ReceiptsApp, scan: string) => unknown]>([
    ["the bank line", (w) => (w.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![1] = cell("Example Bistro"))],
    ["the item", (w, scan) => w.items([itemOn(UNSURE, scan, { added: "2026-11-13T08:00:00+01:00" })])],
    ["the receipt", (w, scan) => w.read(scan, { amount: "€13.00" }, "admin")],
  ])("because %s changed since: 409, how it is now, and nothing written", async (_, change) => {
    const { w, bakery } = await twoWaiting();
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    await change(w, bakery);
    const before = everything(w);
    const { status, body } = await send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark });
    expect([status, body.error]).toEqual([409, BY_HAND_CHANGED]);
    expect(body.offer!.mark).not.toBe(offer!.mark);
    expect(everything(w)).toBe(before);
    expect((await changesIn(w)).size).toBe(0);
    // The page isn't the old one either, so its offer is the one that holds.
    expect((await offerFor(w, bakery, BAKERY_LINE)).offer).toEqual(body.offer);
  });

  it.each<[string, readonly string[]]>([
    ["waits in the inbox too", FOLDERS.inbox],
    ["lies in another month's folder", FOLDERS.others[9]!],
  ])(
    "because somebody linked an equal file, which %s, to another line by hand since: 409, with that line",
    async (_, folder) => {
      const w = await receiptsApp();
      // Here a file's name makes its content.
      const shown = w.put(FOLDERS.inbox, "Twice.pdf", BAKERY);
      const equal = w.put(folder, "Twice.pdf", BAKERY);
      await w.items([itemOn(UNSURE, shown)]);
      await page(w, shown);
      const { offer } = await offerFor(w, shown, BAKERY_LINE);
      w.file(2, equal);
      const before = everything(w);
      const { status, body } = await send(w, shown, { line: BAKERY_LINE, mark: offer!.mark });
      expect([status, body]).toEqual([
        409,
        {
          error: expect.stringMatching(
            /Example Books, 06.10.2026, €20.00, October\. If that is wrong, call support\.$/,
          ),
          offer: null,
        },
      ]);
      expect([everything(w), (await changesIn(w)).size]).toEqual([before, 0]);
      expect(await waiting(w)).toEqual([]);
    },
  );

  it("because the bank line changed between the check and the write: the same", async () => {
    const { w, bakery } = await twoWaiting();
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    atLook(w.fakes, 2, () => (w.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![1] = cell("Example Bistro")));
    const { status, body } = await send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark });
    expect([status, body.error, body.offer!.mark === offer!.mark]).toEqual([409, BY_HAND_CHANGED, false]);
    expect([receiptsOn(w)[0], isInInbox(w, bakery), (await changesIn(w)).size]).toEqual([null, true, 0]);
  });

  it("because it changed just before the line's own write: 502, since the reading is saved by then", async () => {
    const { w, bakery } = await twoWaiting();
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    const { drive } = w.fakes;
    const save = drive.setProperties.bind(drive);
    drive.setProperties = async (...args) => {
      const saved = await save(...args);
      w.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![1] = cell("Example Bistro");
      return saved;
    };
    const { status, body } = await send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark });
    expect([status, Object.keys(body).sort()]).toEqual([502, ["change", "done", "error", "left"]]);
    expect(body.done).toEqual(["What was decided about the receipt is saved."]);
    expect(body.left![0]).toBe("The receipt isn't on the bank line.");
    expect([receiptsOn(w)[0], isInInbox(w, bakery)]).toEqual([null, true]);
  });

  it("because the other Mac filed something there, or this receipt elsewhere: 409, with why and no offer", async () => {
    const { w, bakery, books } = await twoWaiting([BAKERY, `${BAKERY}\nAnother one`]);
    const other = buildApp({ on: w, receiptsOnThisMac: { mac: w.reader, disk: memoryScanDisk(w.fakes.disk) } });
    const mark = async (id: string, on: Line) => (await offerFor(w, id, on)).offer!.mark;
    const [same, twin] = [await mark(bakery, TRAMS_LINE), await mark(books, BAKERY_LINE)];
    const first = await send(other, bakery, { line: BAKERY_LINE, mark: await mark(bakery, BAKERY_LINE) });
    expect(first.status).toBe(200);

    const reason = { kind: "other", text: "A deposit" };
    const again = await send(w, bakery, { line: TRAMS_LINE, mark: same, reason });
    expect(again).toEqual({
      status: 409,
      body: { error: expect.stringContaining("Example Bakery, 05.10.2026, €14.00"), offer: null },
    });
    expect(receiptsOn(w)).toEqual([bakery, null, null, null, null]);
    // That refusal began a new look, so the page of the other receipt offers the line no more.
    expect((await offerFor(w, books, BAKERY_LINE)).offer).toBeNull();
    expect((await send(w, books, { line: BAKERY_LINE, mark: twin })).body).toEqual({
      error: BY_HAND_SAYS.hasReceipt,
      offer: null,
    });
    expect((await changesIn(w)).size).toBe(1);
  });

  it("because it could never be filed there: 422, with why", async () => {
    const { w, bakery } = await twoWaiting();
    w.file(2, "filed-before");
    await w.fakes.clock.advance(5 * 60_000);
    await page(w, bakery);
    expect(await send(w, bakery, { line: BOOKS_LINE, mark: "x" })).toEqual({
      status: 422,
      body: { error: BY_HAND_SAYS.hasReceipt, offer: null },
    });
  });

  it("because a reason is missing: 422, and the offer names it", async () => {
    const { w, bakery } = await twoWaiting();
    const { status, body } = await file(w, bakery, BOOKS_LINE);
    expect([status, body.offer!.needs!.field]).toEqual([422, "reason"]);
  });

  it("while a run is going: 409, and it says that it is a run", async () => {
    const { w, bakery } = await twoWaiting();
    plantSupportRun(w.fakes);
    const { status, body } = await file(w, bakery, BAKERY_LINE);
    expect([status, body]).toEqual([409, { error: expect.stringContaining("A run is going"), runGoing: true }]);
    expect(receiptsOn(w)[0]).toBeNull();
  });

  it("while Settings need fixing: 422", async () => {
    const { w, bakery } = await twoWaiting();
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    w.fakes
      .sheet(TOOL)
      .tab("Settings")
      .grid.find((r) => r[0]!.text === "Signer")![1] = cell("");
    const { status, body } = await send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark });
    expect([status, body]).toEqual([422, { error: expect.stringContaining("Signer"), refusesAll: true }]);
  });

  it("because the receipt isn't there any more: 404", async () => {
    const { w, bakery } = await twoWaiting();
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    const { files } = w.fakes.drive;
    files.splice(
      files.findIndex((f) => f.id === bakery),
      1,
    );
    const { status, body } = await send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark });
    expect([status, body]).toEqual([404, { error: BY_HAND_SAYS.notHere }]);
  });

  it.each<[string, unknown]>([
    ["nothing", null],
    ["no line", { mark: "x" }],
    ["a line with no year", { line: { key: "x" }, mark: "x" }],
    ["no mark", { line: BAKERY_LINE }],
    ["an unknown reason", { line: BAKERY_LINE, mark: "x", reason: { kind: "gift" } }],
    ["words that are no text", { line: BAKERY_LINE, mark: "x", words: 7 }],
    ["a total that is neither", { line: BAKERY_LINE, mark: "x", isTotalRight: "yes" }],
  ])("because the request is no filing: %s", async (_, body) => {
    const { w, bakery } = await twoWaiting();
    expect(await send(w, bakery, body)).toEqual({ status: 400, body: { error: NOT_A_FILING } });
    expect(w.calls()["tool.overview"]).toBeUndefined();
  });

  it("from another page's origin, or with none", async () => {
    const { w, bakery } = await twoWaiting();
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    for (const origin of ["https://example.org", undefined]) {
      const headers = {
        host: "127.0.0.1:4321",
        cookie: "books-token=made-at-launch-for-this-test",
        "content-type": "application/json",
        ...(origin === undefined ? {} : { origin }),
      };
      const body = JSON.stringify({ line: BAKERY_LINE, mark: offer!.mark });
      const res = await w.app.request(`/api/scans/${bakery}/file`, { method: "POST", headers, body });
      expect(res.status).toBe(403);
    }
    expect(receiptsOn(w)[0]).toBeNull();
  });
});

describe("a click that Google breaks off", () => {
  it("says what is in and what isn't, and the same request again finishes it", async () => {
    const { w, bakery } = await twoWaiting();
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    const { drive } = w.fakes;
    const move = drive.moveFile;
    drive.moveFile = () => Promise.reject(new Error("Drive is down: planted-file-id"));
    const body = { line: BAKERY_LINE, mark: offer!.mark };
    const half = await send(w, bakery, body);
    expect(half).toMatchObject({
      status: 502,
      body: {
        error: expect.stringContaining(HALF_FILED),
        done: expect.arrayContaining(["The receipt is on the bank line."]),
        left: expect.arrayContaining(["Do it again to finish."]),
        change: expect.any(String),
      },
    });
    expect(JSON.stringify([half, w.served])).not.toMatch(/planted/);
    expect(w.served).toEqual([expect.stringContaining("POST /api/scans/:id/file")]);
    expect([receiptsOn(w)[0], isInInbox(w, bakery)]).toEqual([bakery, true]);

    drive.moveFile = move;
    const rest = await send(w, bakery, body);
    expect([rest.status, rest.body.change]).toEqual([200, expect.any(String)]);
    expect([isInInbox(w, bakery), itemStates(w)[0]]).toEqual([false, "closed"]);
    expect(receiptsOn(w)).toEqual([bakery, null, null, null, null]);
  });

  /** Files it with one of Drive's or the sheet's calls failing, and gives the page as the app opened anew has it. */
  const half = async (w: ReceiptsApp, id: string, on: Line, more: Partial<FileReceiptBody> = {}) => {
    const { drive } = w.fakes;
    const { moveFile } = drive;
    drive.moveFile = () => Promise.reject(new Error("Drive is down"));
    expect((await file(w, id, on, more)).status).toBe(502);
    drive.moveFile = moveFile;
    return openedAgain(w);
  };
  /** The same Google, and nothing the app or its screen remembered. */
  const openedAgain = (w: ReceiptsApp): ReceiptsApp => {
    const { ctx, app } = buildApp({ on: w, receiptsOnThisMac: { mac: w.reader, disk: memoryScanDisk(w.fakes.disk) } });
    const ok = async <T>(path: string) => (await (await get(app, path)).json()) as T;
    return { ...w, ctx, app, ok };
  };

  it.each<[string, Line, Partial<FileReceiptBody>]>([
    ["on a line of its amount", BAKERY_LINE, {}],
    ["with a reason, which is in Details by then", BOOKS_LINE, { reason: { kind: "tip" } }],
  ])("is finished from the receipt's page once the app is opened again: %s", async (_, on, more) => {
    const { w, bakery, books } = await twoWaiting();
    const again = await half(w, bakery, on, more);
    expect((await waiting(again)).sort()).toEqual([bakery, books].sort());
    const { state, on: itsLine, finish } = await page(again, bakery);
    expect([state, itsLine!.key]).toEqual(["filed", on.key]);
    expect(finish).toMatchObject({ note: null, differs: null, needs: null });

    const { year, key } = itsLine!;
    const { status } = await send(again, bakery, { line: { year, key }, mark: finish!.mark });
    expect([status, isInInbox(w, bakery), itemStates(w)[0]]).toEqual([200, false, "closed"]);
    expect(w.fakes.drive.files.find((f) => f.id === bakery)!.name).toBe(finish!.filesTo.name);
    expect(await page(again, bakery)).toMatchObject({ state: "filed", finish: null });
    expect(await waiting(again)).toEqual([books]);
  });

  it("is on the list and is finished too when the receipt had a reading of its own", async () => {
    const { w, bakery, books } = await twoWaiting();
    w.read(bakery, {}, "before");
    await w.fakes.clock.advance(5 * 60_000);
    const again = await half(w, bakery, BAKERY_LINE);
    const { reading } = readStored(w.fakes.drive.files.find((f) => f.id === bakery)!.properties ?? {}).stored;
    expect(reading!.by).toBe("before");
    expect((await waiting(again)).sort()).toEqual([bakery, books].sort());

    const { finish } = await page(again, bakery);
    expect((await send(again, bakery, { line: BAKERY_LINE, mark: finish!.mark })).status).toBe(200);
    expect([isInInbox(w, bakery), itemStates(w)[0]]).toEqual([false, "closed"]);
    expect(await waiting(again)).toEqual([books]);
  });

  it("says so when a click did only the rest, also one whose offer was from before: its Change is half a filing", async () => {
    const { w, bakery, books } = await twoWaiting();
    // A screen that was read before anything was filed, and still has that offer's mark.
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    await half(w, bakery, BAKERY_LINE);
    const rest = await send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark });
    expect(rest).toMatchObject({ status: 200, body: { change: expect.any(String), onlyTheRest: true } });
    expect((await file(w, books, BOOKS_LINE)).body).not.toHaveProperty("onlyTheRest");
  });

  it("is finished from the page also when only its item is left", async () => {
    const { w, bakery } = await twoWaiting();
    const tool = w.fakes.sheet(TOOL);
    const { batchUpdate } = tool;
    tool.batchUpdate = () => Promise.reject(new Error("Sheets is down"));
    const { body } = await file(w, bakery, BAKERY_LINE);
    expect(body.left).toContain("Its item on the Needs attention tab is still open.");
    expect(isInInbox(w, bakery)).toBe(false);
    tool.batchUpdate = batchUpdate;
    const again = openedAgain(w);
    expect(await waiting(again)).toContain(bakery);
    const { finish } = await page(again, bakery);
    expect((await send(again, bakery, { line: BAKERY_LINE, mark: finish!.mark })).status).toBe(200);
    expect(itemStates(w)[0]).toBe("closed");
  });

  it("of a receipt of two pages is on its line too, by the PDF made of them", async () => {
    const w = await receiptsApp();
    const first = w.put(FOLDERS.inbox, "A.pdf", "Example Books\n06.10.2026", { is: "scan", decisions: { pages: 2 } });
    const partOf = { fileId: first, place: 2 };
    w.put(FOLDERS.inbox, "B.pdf", "Summe 20,00 EUR", { is: "scan", decisions: { partOf } });
    await w.items([itemOn(UNSURE, first)]);
    const again = await half(w, first, BOOKS_LINE);
    expect(await waiting(again)).toEqual([first]);
    const { state, on, finish } = await page(again, first);
    expect([state, on!.key]).toEqual(["filed", BOOKS_LINE.key]);
    expect((await send(again, first, { line: BOOKS_LINE, mark: finish!.mark })).status).toBe(200);
    expect(isInInbox(w, first)).toBe(false);
  });

  it("before the line leaves the receipt open, to be filed as if nothing was", async () => {
    const { w, bakery } = await twoWaiting();
    const { writeCells } = w.fakes.sheet(FINANCE);
    w.fakes.sheet(FINANCE).writeCells = () => Promise.reject(Object.assign(new Error("No"), { status: 403 }));
    expect((await file(w, bakery, BAKERY_LINE)).status).toBe(502);
    w.fakes.sheet(FINANCE).writeCells = writeCells;
    const again = openedAgain(w);
    const { state, finish, bank } = await page(again, bakery);
    expect([state, finish]).toEqual(["open", null]);
    const { mark } = bank!.lines[0]!.file!;
    expect((await send(again, bakery, { line: BAKERY_LINE, mark })).status).toBe(200);
  });

  it("before anything is written says just that", async () => {
    const { w, bakery } = await twoWaiting();
    const { offer } = await offerFor(w, bakery, BAKERY_LINE);
    const before = everything(w);
    w.fakes.drive.listFiles = () => Promise.reject(new Error("Drive is down"));
    const { status, body } = await send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark });
    expect([status, Object.keys(body)]).toEqual([502, ["error", "problemId"]]);
    expect(body.error).toMatch(/Nothing was changed\.$/);
    expect(everything(w)).toBe(before);
  });
});

it("no answer holds a row number, a card's digits or a bank identifier", async () => {
  const IBAN = "DE00123456789012345678";
  const { w, bakery, books } = await twoWaiting([`${BAKERY}\nKarte **** 4321\nIBAN ${IBAN}`, GARAGE]);
  w.fakes.sheet(FINANCE).tab(OCTOBER).grid[1]![1] = cell(`Example Bakery ${IBAN} 4321`);
  await w.fakes.clock.advance(5 * 60_000);
  const said: unknown[] = [];
  const told = async (path: string) => said.push(await (await get(w.app, path)).json());
  const { offer } = await offerFor(w, bakery, BAKERY_LINE);
  said.push(offer, await send(w, bakery, { line: BAKERY_LINE, mark: "old" }));
  said.push(await send(w, bakery, { line: BAKERY_LINE, mark: offer!.mark, isTotalRight: true }));
  expect(receiptsOn(w)[0]).toBe(bakery);
  // On its line already, with why; and a line that has a receipt.
  said.push(
    await send(w, bakery, { line: TRAMS_LINE, mark: "x" }),
    await send(w, books, { line: BAKERY_LINE, mark: "x" }),
  );
  await told(offerAt(bakery, TRAMS_LINE));
  await told(offerAt(books, BAKERY_LINE));
  const all = JSON.stringify(said);
  expect(all).toContain("This receipt is on a bank line already");
  expect(all).not.toMatch(new RegExp(`${IBAN}|\\b4321\\b|\\b[Rr]ow \\d|"row"|rowIndex|"changed"`));
});
