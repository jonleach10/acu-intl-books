// Reading a finished year (#704) through the server the app really builds (startApp, start.ts) on the Google stand-in: the
// real ports and Google wrappers through googleapis, one open year (2026) and one finished year (2025). Only the Mac's
// text reader is faked, since it is no part of Google, and the run lock's pause is shortened. The fakes' side of the same
// is tests/app-finished-year.test.ts. Synthetic data only.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  FinishedYearView,
  FoundBankLines,
  LineDetail,
  LineOffer,
  LineSaved,
  MonthsView,
  ScanDetail,
  UndoPreview,
  WaitingReceipts,
} from "../src/app/api";
import { CANT_OPEN } from "../src/app/server/open-month";
import { yearUnread } from "../src/app/server/routes/finished-years";
import { startApp } from "../src/app/server/start";
import type { MacTextResult } from "../src/shared/reading/mac-text";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { yearIsFinished } from "../src/shared/finance-sheets/open";
import { bankLineKey } from "../src/shared/items/key";
import { KINDS } from "../src/shared/items/kinds";
import { ITEM_COLUMNS, ITEMS_TAB, type LineToWrite, lineTexts, rowOf } from "../src/shared/items/line";
import { GRID } from "../src/shared/rules/read";
import { RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { CATEGORIES_HEADERS, CATEGORIES_TAB } from "../src/shared/settings";
import { BY_HAND_SAYS } from "../src/tools/receipts-inbox/by-hand";
import { changesTo, contentMark, NOTHING_STORED } from "../src/tools/receipts-inbox/stored-scan";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";
import { GoogleError } from "./google-stand-in/http";
import { FINANCE, freeLockTab, PROGRAM, TOOL } from "./helpers/app-context";
import { booking, csv, form, record } from "./helpers/bank-import";
import type { On } from "./helpers/finance-sheet-ways";
import { add2025, allOf, BAKERY, CAFE, FEE_ROW, finish2025, FINISHED_ON, LAST, MARCH } from "./helpers/finished-year";
import { bank, HEADERS, itemOn, linePath, OCTOBER } from "./helpers/line-app";
import { itemOn as itemOnScan, smallPdf } from "./helpers/receipts-app";
import { rulesNow, tabCells } from "./helpers/rule-tabs";
import { fillSettings, placeTestCopies } from "./helpers/settings";

/** What the Mac's reader makes of a file, by the path the app saved it at. */
const reads = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../src/shared/reading/mac-text-program", async () => {
  const { FakeMacText } = await import("../src/sandbox/fakes/mac-text");
  return { macText: () => new FakeMacText(reads as Record<string, MacTextResult>) };
});
vi.mock("../src/shared/clock", async (importOriginal) =>
  (await import("./helpers/quick-clock")).withQuickClock(await importOriginal()),
);

/** Kinds of item on the Needs attention list. */
const [MISSING_RECEIPT, UNSURE, RECHECK, CASH] = [1, 3, 9, 10] as const;
const RECEIPT = HEADERS.indexOf("Receipt");
const CATEGORY = HEADERS.indexOf("Category");
const CHIP = "https://drive.google.com/file/d/demo-kiosk/view";
/** A receipt that fits 2025's bakery line, and no line of 2026. */
const LAST_YEARS_RECEIPT = "Example Bakery\n05.03.2025\nSumme 14,43 EUR\nKartenzahlung";
const CATEGORIES: Record<string, string>[] = [
  { Category: "Books", "Used for": "Debit" },
  { Category: "Supplies", "Used for": "Debit" },
  { Category: "Bank Fees", "Used for": "Debit", "No receipt needed because": "bank fee" },
  { Category: "Other income", "Used for": "Credit" },
];

let standIn: GoogleStandIn;

/** The stand-in's sheets and Drive, as the helpers for the fakes take them. */
const on = () =>
  ({
    fakes: { sheet: (id: string) => standIn.spreadsheets.sheet(id), drive: standIn.drive },
  }) as unknown as On;

beforeEach(async () => {
  standIn = await startGoogleStandIn({ driveName: "Demo drive" });
  const { sheet } = on().fakes;
  const tool = sheet(TOOL);
  const toolFolder = standIn.drive.addPath(["2026 Demo Finances", "Demo test", "Demo tool (test copy)"]);
  await tool.addTab(RUN_LOCK_TAB, freeLockTab());
  standIn.drive.placeSpreadsheet(toolFolder, TOOL, "Demo tool (test copy) – settings and state");
  await fillSettings(on().fakes, TOOL, PROGRAM);
  const { tabs } = rulesNow({ Tags: [{ Tag: "Events" }] });
  for (const tab of ["Vendors", "Credits", "Tags"] as const)
    await tool.addTab(
      tab,
      tabs[GRID[tab]].map((r) => [...r]),
    );
  await tool.addTab(CATEGORIES_TAB, tabCells(CATEGORIES_HEADERS, CATEGORIES));
  placeTestCopies(standIn.drive, PROGRAM, FINANCE);
  const fee = bank("15.10.2026", "Demo Bank", "€4.40", "Bank Fees").with(RECEIPT, cell(""));
  await sheet(FINANCE).addTab(OCTOBER, [
    HEADERS.map((h) => cell(h)),
    bank("03.10.2026", "Example Books", "€24.90"),
    bank("12.10.2026", "Example Kiosk", "€8.40", "Travel", "Events"),
    fee,
  ]);
  standIn.drive.addPath(receiptsInboxPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), 2026));
});
afterEach(async () => {
  expect(standIn.refused, "the stand-in refused a call").toEqual([]);
  vi.restoreAllMocks();
  await standIn.stop();
});

/** 2025 beside the open year, with a receipt's chip on its kiosk line. Finished, or with "" still open. */
async function addLastYear(finishedOn = FINISHED_ON) {
  const last = await add2025(on(), finishedOn);
  last.tab(MARCH).grid[4]![RECEIPT] = cell("Receipt", { chipUris: [CHIP] });
  return last;
}

/** A new start of the real app, with its launch link swapped for the cookie. */
async function launch() {
  const dir = mkdtempSync(join(tmpdir(), "app-finished-year-stand-in-"));
  const oauthClient = join(dir, "oauth-client.json");
  const googleToken = join(dir, "google-token.json");
  writeFileSync(oauthClient, JSON.stringify({ installed: { client_id: "stand-in", client_secret: "stand-in" } }));
  writeFileSync(
    googleToken,
    JSON.stringify({
      access_token: "stand-in",
      refresh_token: "stand-in-refresh",
      expiry_date: Date.now() + 3_600_000,
    }),
  );
  const screens = join(dir, "screens");
  mkdirSync(screens);
  writeFileSync(join(screens, "index.html"), "<!doctype html><title>Demo screens</title>");
  const log: string[] = [];
  const workFolder = join(dir, "downloads");
  const link = await startApp({
    program: PROGRAM,
    production: false,
    port: 0,
    signIn: { oauthClient, googleToken },
    screens,
    appAmazonProfile: join(dir, "amazon"),
    workFolder,
    signature: join(dir, "signature.png"),
    problemReports: join(dir, "problem-reports"),
    codeRoot: dir,
    log: (l) => void log.push(l),
    google: standIn.target,
  });
  const origin = new URL(link).origin;
  const first = await fetch(link, { redirect: "manual" });
  const headers = { cookie: first.headers.get("set-cookie")?.split(";")[0] ?? "", origin };
  const get = (path: string) => fetch(`${origin}${path}`, { headers });
  const post = (path: string, body: unknown = {}) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const send = (path: string, body: FormData) => fetch(`${origin}${path}`, { method: "POST", headers, body });
  return { get, post, send, log, workFolder };
}
type App = Awaited<ReturnType<typeof launch>>;

async function json<T>(answer: Promise<Response>): Promise<T> {
  const res = await answer;
  if (res.status !== 200) throw new Error(`${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}
const months = (app: App) => json<MonthsView>(app.get("/api/months"));
const errorOf = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];

/** Starts a run and follows it to its end. */
async function run(app: App, path: string, body: unknown): Promise<void> {
  const res = await app.post(path, body);
  expect(res.status).toBe(202);
  const { runId } = (await res.json()) as { runId: string };
  expect(await (await app.get(`/api/runs/${runId}/events`)).text()).toContain('"outcome":"finished"');
}

/** The requests that named a spreadsheet or a file, and those of them that would change it. */
const requestsTo = (id: string) => standIn.requests.filter((r) => r.path.includes(id));
const writesTo = (id: string) => requestsTo(id).filter((r) => r.method !== "GET");

/** A receipt in 2026's inbox, which the Mac reads as `says`; its file ID. */
function putScan(app: App, says: string): string {
  const inbox = standIn.drive.addPath(receiptsInboxPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), 2026));
  const { id } = standIn.drive.putFile(inbox, "Scan 1.pdf", Buffer.from(smallPdf("Scan 1.pdf")));
  reads[join(app.workFolder, "receipts", `${id}.pdf`)] = { ok: true, pages: [says] };
  return id;
}

/** Stores on a scan's Drive file that it reads as 2025's bakery line. */
function storeReading(id: string): void {
  const file = standIn.drive.files.find((f) => f.id === id)!;
  const read = {
    vendor: "Example Bakery",
    amount: "€14.43",
    date: "05.03.2025",
    kind: "receipt" as const,
    paidBy: "card" as const,
  };
  const reading = { read, by: "ocr", content: contentMark(file.md5Checksum!) };
  file.properties = changesTo({ ...NOTHING_STORED, reading }, {});
}

async function putItems(lines: readonly LineToWrite[]): Promise<void> {
  const rows = [[...ITEM_COLUMNS], ...lines.map((l) => rowOf(lineTexts(l, KINDS), ITEM_COLUMNS))];
  await standIn.spreadsheets.sheet(TOOL).addTab(
    ITEMS_TAB,
    rows.map((r) => r.map((t) => cell(t))),
  );
}

describe("reading a finished year on the stand-in", () => {
  it("shows one line for it on Months, leaves the open year as it was, and gives its months when opened", async () => {
    const before = await months(await launch());
    expect(before.finishedYears).toEqual([]);
    expect(before.months.map((m) => [m.name, m.bankLines])).toEqual([["October 2026", 3]]);

    await addLastYear();
    const app = await launch();
    standIn.requests.length = 0;
    const view = await months(app);
    expect(view).toEqual({
      ...before,
      finishedYears: [{ year: 2025, finishedOn: FINISHED_ON, canOpen: false, opened: null }],
    });
    expect(requestsTo(LAST)).toEqual([]); // Nothing is asked about 2025 until it is opened.

    const year = await json<FinishedYearView>(app.get("/api/years/2025"));
    expect(year).toMatchObject({ year: 2025, finishedOn: FINISHED_ON, sheet: "test copy" });
    expect(year.months.map((m) => [m.key, m.name, m.lines.length])).toEqual([
      ["2025-03", "March 2025", 4],
      ["2025-04", "April 2025", 1],
    ]);
    expect(year.months[0]!.lines.map((l) => [l.vendor, l.category, l.tag, l.receipt])).toEqual([
      ["Example Cafe", "", "", { kind: "none" }],
      ["Example Bakery", "Groceries", "Events", { kind: "none" }],
      ["Demo Bank", "Bank Fees", "", { kind: "none" }],
      // The chip, read back through the real Sheets wrapper.
      ["Example Kiosk", "Travel", "", { kind: "file", fileId: "demo-kiosk" }],
    ]);
    expect(year.months[1]!.lines.map((l) => [l.vendor, l.category, l.receipt])).toEqual([
      ["Example Books", "Books", { kind: "not-needed" }],
    ]);
    expect(requestsTo(LAST).length).toBeGreaterThan(0);
    expect(writesTo(LAST)).toEqual([]);
    expect(await months(app)).toEqual(view);
    expect(app.log).toEqual([]);
  });

  it("asks for nothing on its bank lines in the Receipts list or on Months, as it did while the year was open", async () => {
    await addLastYear("");
    const open = await launch();
    const scan = putScan(open, LAST_YEARS_RECEIPT);
    // The list goes by readings that are already there, so this one is stored on the file, as a run stores it.
    storeReading(scan);
    const month = { year: 2025, month: 3 };
    await putItems([
      itemOn(CAFE, RECHECK, { key: { kind: RECHECK, subject: CAFE, fingerprint: "abcdefg" }, month }),
      itemOnScan(UNSURE, scan, { month }),
    ]);
    const asked = async (app: App) => {
      const { items } = await months(app);
      const { receipts } = await json<WaitingReceipts>(app.get("/api/scans"));
      const page = await json<ScanDetail>(app.get(`/api/scans/${scan}`));
      const { lines } = await json<FoundBankLines>(app.get(`/api/scans/${scan}/bank-lines?q=Example`));
      return {
        // Everything the list asks for about 2025: lines, cash and receipts alike.
        of2025: items.open.filter((i) => i.month?.year === 2025).map((i) => i.kind),
        aboutReceipts: items.open.filter((i) => i.kind === UNSURE).length,
        receipts: receipts.map((r) => [r.scan, r.group]),
        onItsPage: page.bank?.lines.map((l) => [l.year, l.suggested]) ?? [],
        linesOf2025: lines.filter((l) => l.year === 2025).length,
        linesOf2026: lines.filter((l) => l.year === 2026).length,
      };
    };

    // While 2025 is open, it asks: its items show, and the receipt is suggested for its bakery line.
    const before = await asked(open);
    expect(before.of2025).toEqual([MISSING_RECEIPT, MISSING_RECEIPT, UNSURE, RECHECK, CASH]);
    expect(before.receipts).toEqual([[scan, "suggested"]]);
    expect(before.linesOf2025).toBeGreaterThan(0);
    expect(before.onItsPage).toEqual([[2025, true]]);

    finish2025(on());
    const after = await launch();
    reads[join(after.workFolder, "receipts", `${scan}.pdf`)] = { ok: true, pages: [LAST_YEARS_RECEIPT] };
    expect(await asked(after)).toEqual({
      of2025: [],
      aboutReceipts: 1,
      // The receipt still waits, with no line of 2025 suggested for it or offered in the search.
      receipts: [[scan, "look"]],
      onItsPage: [],
      linesOf2025: 0,
      linesOf2026: before.linesOf2026,
    });
    expect(writesTo(LAST)).toEqual([]);
    expect(after.log).toEqual([]);
  });
});

describe("a write to a finished year's line, on the stand-in", () => {
  it("is refused by the line, filing, undo and month routes, and no write reaches its sheet", async () => {
    const last = await addLastYear("");
    const app = await launch();
    const scan = putScan(app, LAST_YEARS_RECEIPT);
    await putItems([itemOnScan(UNSURE, scan)]);
    await months(app);
    // What the pages hold from while 2025 was open: two lines, a filing's offer, and two undos of real changes there.
    const cafe = await json<LineDetail>(app.get(linePath(CAFE)));
    const bakery = await json<LineDetail>(app.get(linePath(BAKERY)));
    const line = { year: 2025, key: bankLineKey(BAKERY) };
    const offerAt = `/api/scans/${scan}/offer?year=2025&key=${encodeURIComponent(line.key)}`;
    const { offer } = await json<LineOffer>(app.get(offerAt));
    const { change } = await json<LineSaved>(
      app.post(`${linePath(CAFE)}/category`, { category: "Books", seen: cafe.seen }),
    );
    await run(app, "/api/runs", { kind: "mark-no-receipt" });
    expect(last.cellAt(MARCH, 1, CATEGORY).text).toBe("Books");
    expect(last.cellAt(MARCH, FEE_ROW, RECEIPT).text).toBe("N/A");
    expect(writesTo(LAST).length).toBeGreaterThan(0); // So the check below does see a write.
    const undoChange = `/api/undo/changes/${change!}`;
    await months(app);
    const earlyChange = await json<UndoPreview>(app.get(undoChange));
    const earlyRun = await json<UndoPreview>(app.get("/api/undo/last-run"));
    expect([earlyChange.undo.length, earlyRun.undo.length]).toEqual([1, 2]);
    const seen = (await json<LineDetail>(app.get(linePath(CAFE)))).seen;

    finish2025(on());
    const was = allOf(last);
    standIn.requests.length = 0;
    const finished = yearIsFinished(2025);

    // Category, and the other cell a line has a route for.
    const category = await app.post(`${linePath(CAFE)}/category`, { category: "Supplies", seen });
    expect(await errorOf(category)).toEqual([409, finished]);
    const tags = await app.post(`${linePath(BAKERY)}/category`, { tags: [], seen: bakery.seen });
    expect(await errorOf(tags)).toEqual([409, finished]);
    // Undo, as the page from before the year was finished would send it.
    expect((await app.post(undoChange, { digest: earlyChange.digest })).status).toBe(409);
    expect((await app.post("/api/undo/last-run", { digest: earlyRun.digest })).status).toBe(409);
    // File a receipt: refused as a line that is gone, which is a 422 (as tests/app-finished-year.test.ts has it).
    const filed = await app.post(`/api/scans/${scan}/file`, { line, mark: offer!.mark });
    expect(await errorOf(filed)).toEqual([422, BY_HAND_SAYS.lineGone]);
    // Opening or closing one of its months: the app as it starts opens none.
    for (const does of ["open", "close"])
      expect(await errorOf(await app.post(`/api/months/2025-03/${does}`))).toEqual([422, CANT_OPEN]);

    // With the page read again, the undo keeps what is in 2025 and says why.
    await months(app);
    const kept = "2025 is finished, so this can't be undone";
    const change2 = await json<UndoPreview>(app.get(undoChange));
    expect([change2.undo, change2.kept.map((k) => k.because)]).toEqual([[], [kept]]);
    expect((await app.post(undoChange, { digest: change2.digest })).status).toBe(422);
    const last2 = await json<UndoPreview>(app.get("/api/undo/last-run"));
    expect([last2.undo.length, last2.kept.map((k) => k.because)]).toEqual([1, [kept]]);
    await run(app, "/api/undo/last-run", { digest: last2.digest });
    expect(standIn.spreadsheets.sheet(FINANCE).cellAt(OCTOBER, FEE_ROW, RECEIPT).text).toBe("");
    // And a run marks the open year's fee again, and nothing in 2025.
    await run(app, "/api/runs", { kind: "mark-no-receipt" });

    expect(writesTo(FINANCE).length).toBeGreaterThan(0);
    expect(writesTo(LAST)).toEqual([]);
    expect(writesTo("demo-kiosk")).toEqual([]);
    expect(allOf(last)).toEqual(was);
  });

  it("refuses an import with a new row of that year, looked at while the year was open", async () => {
    const last = await addLastYear("");
    const headers = [...HEADERS, "Reference"];
    const validation = { options: CATEGORIES.map((c) => c.Category!), ranges: [{ startRow: 1, endRow: 1000 }] };
    await standIn.spreadsheets.sheet(FINANCE).addTab("Template", [headerRow(headers)], { hidden: true, validation });
    const ledger = record();
    ledger[0]![1] = cell("01.01.2025");
    await standIn.spreadsheets.sheet(TOOL).addTab(LEDGER_TAB, ledger);
    const file = csv(booking("10.10.2026", "EXAMPLE SHOP 9", -700), booking("10.03.2025", "EXAMPLE SHOP 12", -1250));
    const app = await launch();
    const { digest } = await json<{ digest: string }>(app.send("/api/import/preview", form(file)));

    finish2025(on());
    const was = allOf(last);
    standIn.requests.length = 0;
    const body = form(file);
    body.set("digest", digest);
    const res = await app.send("/api/import", body);

    expect(await errorOf(res)).toEqual([
      409,
      "2025 is finished, but this file has 1 row from 2025 that isn't in its finance sheet. Call support.",
    ]);
    expect(writesTo(LAST)).toEqual([]);
    expect(writesTo(FINANCE)).toEqual([]);
    expect(allOf(last)).toEqual(was);
  });
});

describe("a finished year whose sheet can't be read, on the stand-in", () => {
  it.each([
    [403, "The caller does not have permission"],
    [404, "Requested entity was not found."],
  ])("names the year when Sheets answers %i, and the open year still shows", async (status, message) => {
    const last = await addLastYear();
    const app = await launch();
    const before = await months(app);
    vi.spyOn(last, "listTabs").mockRejectedValue(new GoogleError(status, message));
    standIn.requests.length = 0;

    expect(await errorOf(await app.get("/api/years/2025"))).toEqual([502, yearUnread(2025)]);
    expect(requestsTo(`/v4/spreadsheets/${LAST}`).length).toBeGreaterThan(0);
    expect(await months(app)).toEqual(before);
    expect(before.months.map((m) => [m.name, m.bankLines])).toEqual([["October 2026", 3]]);
  });

  it("names the year when Drive has no such file, and the open year still shows", async () => {
    await addLastYear();
    standIn.drive.files.splice(
      standIn.drive.files.findIndex((f) => f.id === LAST),
      1,
    );
    const app = await launch();

    const [status, error] = await errorOf(await app.get("/api/years/2025"));
    expect(status).toBe(502);
    expect(error).toContain("2025");
    expect((await months(app)).months.map((m) => [m.name, m.bankLines])).toEqual([["October 2026", 3]]);
    expect(requestsTo(`/v4/spreadsheets/${LAST}`)).toEqual([]);
  });
});
