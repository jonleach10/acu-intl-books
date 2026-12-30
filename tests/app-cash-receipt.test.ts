// Filing a receipt on the Cash tab through its two routes, in-process on the fakes: what the preview says, that the click files
// just what it said, each answer, the pages after it and its undo. The last test says what may reach the click. What a filing
// plans and writes is tests/receipts-inbox-cash.test.ts's. Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type {
  CashFiled,
  CashNotFiled,
  CashPreview,
  ItemDetail,
  MonthsView,
  PreviewCashBody,
  ScanDetail,
  ScanUnread,
  UndoPreview,
  WaitingReceipts,
} from "../src/app/api";
import { CASH_HALF_FILED, NOT_A_CASH_FILING, NOT_A_CATEGORY, NOT_THE_CARD } from "../src/app/server/cash-receipt";
import { cashRoutes } from "../src/app/server/routes/cash";
import { ROUTES } from "../src/app/server/routes";
import { SCAN_GONE } from "../src/app/server/routes/receipts";
import { NO_FILING } from "../src/app/server/receipts";
import { googleDown } from "../src/sandbox/fakes/google-down";
import { cell, sheetRow } from "../src/sandbox/fakes/sheets";
import { receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { ITEMS_TAB } from "../src/shared/items/line";
import { CASH_SAYS } from "../src/tools/receipts-inbox/cash";
import { FINANCE, get, plantSupportRun, post, PROGRAM, readLog, TOOL } from "./helpers/app-context";
import { BANK, KIOSK as KIOSK_LINE, lineShown, shownOn, type Typed, typeLineOn } from "./helpers/cash-world";
import { BAKERY, FOLDERS, itemIdFor, itemOn, OCTOBER, type ReceiptsApp, receiptsApp } from "./helpers/receipts-app";
import { problemsOf, reportOn } from "./helpers/problem-report";
import { listSheets, placeTestCopies } from "./helpers/settings";
import { fileEdges, REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const [NO_ROW, UNSURE] = [2, 3];
const KIOSK: Typed = { ...KIOSK_LINE, amount: 888 };
const TILL = "Example Kiosk\n12.10.2026\nSumme 8,88 EUR\nBar 10,00\nRückgeld 1,12";
const READS: PreviewCashBody = {
  vendor: "Example Kiosk",
  total: "€8.88",
  date: "12.10.2026",
  whatFor: "",
  category: null,
};
const HOLDS = { as: "choice" as const, lines: [], why: "cash" as const };

/** The app with its cash routes, a receipt paid in cash that waits, and these lines on the Cash tab. */
async function cashApp(...lines: Typed[]) {
  const w = await receiptsApp();
  const finance = w.fakes.sheet(FINANCE);
  await finance.addTab("Cash");
  for (const line of [BANK, ...lines]) await typeLineOn(finance, line);
  await w.rules({ Vendors: [{ "Bank text starts with": "EX KIOSK", Vendor: "Example Kiosk", Category: "Supplies" }] });
  const scan = w.put(FOLDERS.inbox, "Kiosk.pdf", TILL);
  await w.items([itemOn(NO_ROW, scan, { holds: HOLDS })]);
  const preview = async (typed: Partial<PreviewCashBody> = {}, of = scan) => {
    const res = await post(w.app, `/api/scans/${of}/cash/preview`, { ...READS, ...typed });
    return { status: res.status, body: (await res.json()) as CashPreview & ScanUnread };
  };
  const file = async (body: unknown, of = scan) => {
    const res = await post(w.app, `/api/scans/${of}/cash/file`, body);
    return { status: res.status, body: (await res.json()) as CashFiled & CashNotFiled };
  };
  /** Previews it and clicks. */
  const filed = async (typed: Partial<PreviewCashBody> = {}, place = 0) => {
    const { body } = await preview(typed);
    if (body.plan === null) throw new Error(JSON.stringify(body));
    return file({ mark: body.plan.mark, place });
  };
  return { ...w, w, finance, scan, preview, file, filed };
}

const cashOf = ({ fakes }: Pick<ReceiptsApp, "fakes">) => shownOn(fakes.sheet(FINANCE));
const scanFile = ({ fakes }: Pick<ReceiptsApp, "fakes">, id: string) => {
  const file = fakes.drive.files.find((f) => f.id === id)!;
  return [file.name, fakes.drive.folderName(file.folderId)];
};
/** All that a click may change, and the log. */
const everything = async ({ fakes, toolFolder }: ReceiptsApp): Promise<string> =>
  JSON.stringify([
    fakes.sheet(FINANCE).tabs,
    fakes.sheet(TOOL).tab(ITEMS_TAB).grid,
    fakes.drive.files,
    [...(await readLog(fakes, toolFolder)).changes.keys()],
  ]);

describe("the preview", () => {
  it("says where it goes, the file's name and folder, and the vendor rule's Category, and writes nothing", async () => {
    const { w, preview } = await cashApp();
    const before = await everything(w);
    const { status, body } = await preview({ whatFor: "Coffee for the group" });
    expect(status).toBe(200);
    expect(body).toEqual({
      plan: {
        mark: expect.any(String),
        asks: null,
        places: [
          {
            label: "Example Kiosk, 12.10.2026, €8.88",
            name: "Cash, Example Kiosk, 12.10.2026, €8.88",
            says: "Files to: Cash, Example Kiosk, 12.10.2026, €8.88.",
            details: "CASH PAYMENT Coffee for the group",
          },
        ],
        filesTo: { folder: "(10) October 2026 Receipts", name: "Example Kiosk_€8.88_12.10.2026.pdf" },
      },
      errors: {},
      why: null,
      category: "Supplies",
      // Without the one that is turned off.
      categories: ["Books", "Supplies", "Refunds", "Other income", "Travel"],
    });
    expect(await everything(w)).toBe(before);
  });

  it("names the line that is there by its own words, and gives it no Details", async () => {
    const { preview } = await cashApp({ ...KIOSK, vendor: "EXAMPLE KIOSK", date: "13.10.2026" });
    const { plan } = (await preview()).body;
    expect(plan?.places).toEqual([
      {
        label: "EXAMPLE KIOSK, 13.10.2026, €8.88",
        name: "Cash, EXAMPLE KIOSK, 13.10.2026, €8.88",
        says: "Files to the Cash line already there: EXAMPLE KIOSK, 13.10.2026, €8.88.",
        details: null,
      },
    ]);
  });

  it("gives several lines that fit to choose from, and then a new one, and no row number", async () => {
    const { preview } = await cashApp(KIOSK, { ...KIOSK, date: "14.10.2026" });
    const { body } = await preview();
    expect(body.plan?.places.map((p) => p.label)).toEqual([
      "Example Kiosk, 12.10.2026, €8.88",
      "Example Kiosk, 14.10.2026, €8.88",
      "New Cash Line",
    ]);
    expect(JSON.stringify(body)).not.toMatch(/"row"|lastReadRow/i);
  });

  it("offers a new line for another payment of the same amount, to be chosen, and files it there", async () => {
    const bakery = { ...KIOSK, vendor: "Example Bakery", date: "13.10.2026", receipt: "Paper receipt" };
    const { w, preview, file } = await cashApp(bakery);
    const plan = (await preview()).body.plan!;
    expect(plan.places.map((p) => p.label)).toEqual(["New Cash Line"]);
    expect(plan.asks).toBe(
      "This may be a payment already on the Cash tab: Example Bakery, 13.10.2026, €8.88. If it's another one, choose New Cash Line. If it's a copy, click Leave for Later, and tell support.",
    );
    expect((await file({ mark: plan.mark, place: 0 })).status).toBe(200);
    expect(cashOf(w).map((line) => line[1])).toEqual([BANK.vendor, "Example Bakery", "Example Kiosk"]);
  });

  it("asks before it takes another vendor's line that waits, with a new line beside it", async () => {
    const { w, preview, file } = await cashApp({ ...KIOSK, vendor: "Example Bakery" });
    const plan = (await preview()).body.plan!;
    expect(plan.places.map((p) => p.label)).toEqual(["Example Bakery, 12.10.2026, €8.88", "New Cash Line"]);
    expect(plan.asks).toBe("A line on the Cash tab fits, but for another vendor. Is it this payment?");
    expect((await file({ mark: plan.mark, place: 1 })).status).toBe(200);
    expect(cashOf(w).map((line) => [line[1], line[6]])).toEqual([
      [BANK.vendor, ""],
      ["Example Bakery", ""],
      ["Example Kiosk", "receipt"],
    ]);
  });

  it("says by field what can't be filed", async () => {
    const { preview } = await cashApp();
    expect((await preview({ vendor: "", total: "eight", date: "12.12.2026" })).body).toMatchObject({
      plan: null,
      why: null,
      errors: {
        vendor: expect.any(String),
        total: "Type the total as the receipt shows it, for example €1,234.56.",
        date: "The date can't be after today.",
      },
    });
    for (const category of ["Old", "Nothing like it"])
      expect((await preview({ category })).body).toMatchObject({ plan: null, errors: { category: NOT_A_CATEGORY } });
  });

  it("refuses a copy and a year with no open sheet in words", async () => {
    const { preview } = await cashApp({ ...KIOSK, receipt: "Paper receipt" });
    expect((await preview()).body).toMatchObject({
      plan: null,
      why: "This looks like a copy of a cash receipt already on the Cash tab: Example Kiosk, 12.10.2026, €8.88. Click Leave for Later, and tell support.",
    });
    expect((await preview({ date: "12.10.2025" })).body.why).toMatch(/^No finance sheet is open for 2025/);
  });

  it("takes the Category the admin chose, and none when they cleared it", async () => {
    const { preview } = await cashApp();
    expect((await preview({ category: "travel" })).body).toMatchObject({ category: "Travel", errors: {} });
    expect((await preview({ category: "" })).body).toMatchObject({ category: "", errors: {} });
    expect((await preview({ vendor: "Example Florist" })).body.category).toBe("");
  });

  it("isn't there for another file or another body, and says so while the list can't be read", async () => {
    const { fakes, preview } = await cashApp();
    expect(await preview({}, "no-such-file")).toEqual({ status: 404, body: { error: SCAN_GONE } });
    expect(await preview({ whatFor: 7 as never })).toEqual({ status: 400, body: { error: NOT_THE_CARD } });
    const tool = fakes.sheet(TOOL);
    tool.tabs = tool.tabs.filter((t) => t.title !== ITEMS_TAB);
    await fakes.clock.advance(6 * 60_000);
    expect((await preview()).body).toMatchObject({ plan: null, why: NO_FILING });
  });
});

describe("the click", () => {
  it("files just what was previewed: the line, the scan with its reading, and the item", async () => {
    const { w, scan, filed } = await cashApp();
    const { status, body } = await filed({ whatFor: "Coffee" });
    expect({ status, body }).toEqual({ status: 200, body: { change: expect.any(String) } });
    const line = { ...KIOSK, category: "Supplies", details: "CASH PAYMENT Coffee" };
    expect(cashOf(w)).toEqual([lineShown(BANK, 10000), lineShown(line, 9112, "receipt")]);
    expect(scanFile(w, scan)).toEqual(["Example Kiosk_€8.88_12.10.2026.pdf", "(10) October 2026 Receipts"]);
    const { changes } = await readLog(w.fakes, w.toolFolder);
    expect([...changes.keys()]).toEqual([body.change]);
  });

  it("leaves the pages, the item and the month's cash right at the next read, and its undo brings all back", async () => {
    const { w, scan, filed } = await cashApp();
    const { app, ok, fakes } = w;
    const withdrawn = { vendor: BANK.vendor, amount: "€100.00", category: "CASH WITHDRAW", receipt: cell("N/A") };
    fakes
      .sheet(FINANCE)
      .tab(OCTOBER)
      .grid.push(sheetRow({ date: BANK.date, ...withdrawn }));
    const unaccounted = async () => {
      const { open } = (await ok<MonthsView>("/api/months")).items;
      return open.find((i) => i.cash !== null)?.says[0];
    };
    const waiting = async () => (await ok<WaitingReceipts>("/api/scans")).receipts.map((r) => r.scan);
    const item = async () => (await ok<ItemDetail>(`/api/items/${itemIdFor(NO_ROW, scan)}`)).item.state;
    expect(await ok<ScanDetail>(`/api/scans/${scan}`)).toMatchObject({
      state: "open",
      paidInCash: true,
      canGoOnCash: true,
    });
    const [before, waited] = [await unaccounted(), await waiting()];
    expect([before, waited]).toEqual([expect.stringContaining("€100.00"), [scan]]);

    const { change } = (await filed()).body;
    expect(await ok<ScanDetail>(`/api/scans/${scan}`)).toMatchObject({ state: "filed", on: null, onCash: true });
    expect([await unaccounted(), await waiting(), await item()]).toEqual([
      expect.stringContaining("€91.12"),
      [],
      "closed",
    ]);

    const undo = `/api/undo/changes/${change}`;
    const { digest } = (await (await get(app, undo)).json()) as UndoPreview;
    expect((await post(app, undo, { digest })).status).toBe(200);
    expect(cashOf(w)).toEqual([lineShown(BANK, 10000)]);
    expect(await ok<ScanDetail>(`/api/scans/${scan}`)).toMatchObject({
      state: "open",
      paidInCash: true,
      canGoOnCash: true,
    });
    expect([await unaccounted(), await waiting()]).toEqual([before, [scan]]);
  });

  it("goes on the line the admin chose, and fills in its receipt alone", async () => {
    const other = { ...KIOSK, date: "14.10.2026" };
    const { w, filed } = await cashApp(KIOSK, other);
    expect((await filed({ whatFor: "Coffee" }, 1)).status).toBe(200);
    expect(cashOf(w)).toEqual([lineShown(BANK, 10000), lineShown(KIOSK, 9112), lineShown(other, 8224, "receipt")]);
  });

  it("writes nothing once the Cash tab changed since the preview", async () => {
    const { w, finance, preview, file } = await cashApp();
    const { mark } = (await preview()).body.plan!;
    await typeLineOn(finance, KIOSK);
    const before = await everything(w);
    expect(await file({ mark, place: 0 })).toEqual({ status: 409, body: { error: CASH_SAYS.changed } });
    expect(await everything(w)).toBe(before);
  });

  it("files a receipt once, however often it is clicked", async () => {
    const { w, preview, file } = await cashApp();
    const { mark } = (await preview()).body.plan!;
    const clicks = await Promise.all([file({ mark, place: 0 }), file({ mark, place: 0 })]);
    expect(clicks.map((c) => c.status)).toEqual([200, 422]);
    expect(cashOf(w)).toHaveLength(2);
  });

  it("never files another receipt than the one that was previewed, nor on a place that wasn't shown", async () => {
    const { w, preview, file } = await cashApp();
    const bakery = w.put(FOLDERS.inbox, "Bakery.pdf", BAKERY);
    const { mark } = (await preview()).body.plan!;
    const before = await everything(w);
    const changed = { status: 409, body: { error: CASH_SAYS.changed } };
    expect(await file({ mark, place: 0 }, bakery)).toEqual(changed);
    expect(await file({ mark, place: 1 })).toEqual(changed);
    expect(await file({ mark: "made up", place: 0 })).toEqual(changed);
    for (const body of [{ mark }, { place: 0 }, { mark, place: "0" }, null])
      expect(await file(body)).toEqual({ status: 400, body: { error: NOT_A_CASH_FILING } });
    expect(await everything(w)).toBe(before);
  });

  it("says why a new line can't be added around New Year, though it was offered beside the lines that fit", async () => {
    const eve = { ...KIOSK, date: "31.12.2026" };
    const NEXT = "demo-2027";
    const { w, fakes, preview, file } = await cashApp(eve, { ...eve, date: "30.12.2026" });
    const next = fakes.sheet(NEXT);
    await next.addMonth("(1) January 2027");
    await next.addTab("Cash");
    await typeLineOn(next, { ...BANK, date: "01.01.2027" });
    await typeLineOn(next, { ...KIOSK, date: "02.01.2027" });
    placeTestCopies(fakes.drive, PROGRAM, NEXT);
    fakes.drive.addPath(receiptsInboxPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), 2027));
    await listSheets(fakes, TOOL, [2026, FINANCE], [2027, NEXT]);
    await fakes.clock.advance(67 * 24 * 60 * 60_000);
    const { plan } = (await preview({ date: "31.12.2026" })).body;
    expect(plan?.places.map((p) => p.label).at(-1)).toBe("New Cash Line");
    expect(await file({ mark: plan!.mark, place: 2 })).toEqual({
      status: 422,
      body: {
        error: expect.stringMatching(/^A payment on the Cash tab of 2027 fits this receipt: Example Kiosk, 02.01.2027/),
      },
    });
    expect(cashOf(w)).toHaveLength(3);
  });

  it("is refused while a run is going, and says so", async () => {
    const { w, fakes, preview, file } = await cashApp();
    const { mark } = (await preview()).body.plan!;
    plantSupportRun(fakes);
    expect(await file({ mark, place: 0 })).toMatchObject({ status: 409, body: { runGoing: true } });
    expect(cashOf(w)).toHaveLength(1);
  });

  it("says what is in and what isn't when it stops half way, with the Change to undo", async () => {
    const { w, fakes, preview, file } = await cashApp();
    const { mark } = (await preview()).body.plan!;
    fakes.drive.moveFile = async () => {
      throw new Error("ECONNRESET");
    };
    const { status, body } = await file({ mark, place: 0 });
    expect({ status, body }).toMatchObject({
      status: 502,
      body: {
        error: expect.stringContaining(CASH_HALF_FILED),
        done: ["The line is on the Cash tab.", "The receipt is on that line."],
        left: [expect.stringContaining("out of the receipts inbox"), expect.stringContaining("Undo this")],
        change: expect.any(String),
        problemId: expect.any(String),
      },
    });
    expect(w.served.join("\n")).toContain("Filing a cash receipt: it stopped half way");
  });

  it("stays in the pile while its file is in the inbox, also for a page that knows nothing of the click, until its undo", async () => {
    const { w, fakes, scan, preview, file } = await cashApp();
    const { mark } = (await preview()).body.plan!;
    const { moveFile } = fakes.drive;
    fakes.drive.moveFile = async () => {
      throw new Error("ECONNRESET");
    };
    const { change } = (await file({ mark, place: 0 })).body;
    fakes.drive.moveFile = moveFile;
    const waiting = async () => (await w.ok<WaitingReceipts>("/api/scans")).receipts.map((r) => [r.scan, r.isOlder]);
    expect(await waiting()).toEqual([[scan, false]]);
    const page = await w.ok<ScanDetail>(`/api/scans/${scan}`);
    expect(page).toMatchObject({ state: "filed", onCash: true, halfOnCash: true, bank: null, aside: null });
    // Filed again, it would be on the tab twice.
    expect((await preview()).body.plan).toBeNull();

    const undo = `/api/undo/changes/${change}`;
    const { digest } = await w.ok<UndoPreview>(undo);
    expect((await post(w.app, undo, { digest })).status).toBe(200);
    expect(await waiting()).toEqual([[scan, false]]);
    expect((await w.ok<ScanDetail>(`/api/scans/${scan}`)).halfOnCash).toBeUndefined();
    expect((await preview()).body.plan).not.toBeNull();
  });

  it("keeps a problem to report when it or its preview fails, and none when it is refused", async () => {
    const { w, fakes, preview, file } = await cashApp();
    const { mark } = (await preview()).body.plan!;
    expect((await file({ mark: "made up", place: 0 })).body.problemId).toBeUndefined();
    expect((await preview({ total: "eight" })).body.problemId).toBeUndefined();
    expect(problemsOf(w)).toEqual([]);

    const { whoAmI } = fakes;
    fakes.whoAmI = () => Promise.reject(googleDown("planted"));
    const failed = await file({ mark, place: 0 });
    expect(failed.status).toBe(502);
    expect(await reportOn(w, failed.body.problemId!)).toMatch(/^Where: Filing a cash receipt$/m);
    fakes.whoAmI = whoAmI;

    fakes.sheet(FINANCE).readTabs = () => Promise.reject(googleDown("planted"));
    const unread = await preview();
    expect(unread.status).toBe(502);
    expect(await reportOn(w, unread.body.problemId!)).toMatch(/^Where: Working out a cash receipt$/m);
    expect(problemsOf(w)).toHaveLength(2);
  });

  it("files one that didn't read as cash too", async () => {
    const { w, preview, file } = await cashApp();
    const bakery = w.put(FOLDERS.inbox, "Bakery.pdf", BAKERY);
    await w.items([itemOn(UNSURE, bakery)]);
    const typed = { vendor: "Example Bakery", total: "€22.22", date: "05.10.2026" };
    const { mark } = (await preview(typed, bakery)).body.plan!;
    expect((await file({ mark, place: 0 }, bakery)).status).toBe(200);
    expect(cashOf(w).at(-1)).toEqual(
      lineShown({ ...KIOSK, vendor: "Example Bakery", date: "05.10.2026", amount: 2222 }, 7778, "receipt"),
    );
  });
});

describe("in the receipts' line", () => {
  it("is told to come again while it isn't its turn, with nothing begun or read, and is no change for the kept reads", async () => {
    const { w, preview, file } = await cashApp();
    const change = vi.spyOn(w.ctx.lineReads, "whileChanging");
    const { mark } = (await preview()).body.plan!;
    // It only reads (`ONLY_READS`).
    expect(change).not.toHaveBeenCalled();
    w.ctx.opts.sheetsReads = { msUntil: () => 23_000 };
    w.calls();
    expect(await file({ mark, place: 0, behind: true })).toMatchObject({ status: 409, body: { notYetMs: 23_000 } });
    expect([w.calls(), change.mock.lastCall![1]!()]).toEqual([{}, true]);
    expect((await file({ mark, place: 0, behind: "yes" })).status).toBe(400);
    w.ctx.opts.sheetsReads = { msUntil: () => 0 };
    expect((await file({ mark, place: 0, behind: true })).status).toBe(200);
    expect(change.mock.lastCall![1]!()).toBe(false);
  });

  it("goes on a new line of its own after another that was previewed before it, and both can be undone", async () => {
    const { w, preview, file, filed } = await cashApp();
    const other = w.put(FOLDERS.inbox, "Florist.pdf", "Example Florist\n13.10.2026\nSumme 6,66 EUR\nBar");
    await w.items([itemOn(NO_ROW, w.fakes.drive.files.find((f) => f.name === "Kiosk.pdf")!.id), itemOn(NO_ROW, other)]);
    const { mark } = (await preview({ vendor: "Example Florist", total: "€6.66", date: "13.10.2026" }, other)).body
      .plan!;
    const first = await filed();
    expect(first.status).toBe(200);
    const second = await file({ mark, place: 0, behind: true }, other);
    expect(second.status).toBe(200);
    expect(cashOf(w).map((line) => line[1])).toEqual([BANK.vendor, "Example Kiosk", "Example Florist"]);
    // The last one first, as the screen offers it.
    for (const { change } of [second.body, first.body]) {
      const undo = `/api/undo/changes/${change}`;
      const { digest } = await w.ok<UndoPreview>(undo);
      expect((await post(w.app, undo, { digest })).status).toBe(200);
    }
    expect(cashOf(w)).toEqual([lineShown(BANK, 10000)]);
  });

  it("is refused when the one before it took the line that was there", async () => {
    const { w, preview, file, filed } = await cashApp(KIOSK);
    const twin = w.put(FOLDERS.inbox, "Kiosk 2.pdf", `${TILL}\nBeleg 2`);
    await w.items([itemOn(NO_ROW, twin)]);
    const { mark } = (await preview({}, twin)).body.plan!;
    expect((await filed()).status).toBe(200);
    expect(await file({ mark, place: 0, behind: true }, twin)).toEqual({
      status: 409,
      body: { error: CASH_SAYS.changed },
    });
    expect((await preview({}, twin)).body.why).toMatch(/^This looks like a copy of a cash receipt/);
  });

  it("says apart what stops any receipt and what is about this one", async () => {
    const { w, fakes, preview, file } = await cashApp();
    const { mark } = (await preview()).body.plan!;
    const settings = fakes.sheet(TOOL).tab("Settings").grid;
    settings.find((r) => r[0]!.text === "Signer")![1] = cell("");
    expect(await file({ mark, place: 0 })).toMatchObject({ status: 422, body: { refusesAll: true } });
    expect(cashOf(w)).toHaveLength(1);
  });

  // `notYetMs` keeps room for as many as a filing on a bank line takes, and for what the admin clicks next.
  it("reads Google Sheets no more often than there is room for", async () => {
    const { w, filed } = await cashApp();
    await w.ok<WaitingReceipts>("/api/scans");
    w.calls();
    expect((await filed()).status).toBe(200);
    await w.ok<WaitingReceipts>("/api/scans");
    const reads = Object.entries(w.calls()).flatMap(([call, n]) =>
      /^(finance|tool)\.(list|read|contents|overview)/.test(call) ? [n] : [],
    );
    expect(reads.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(29);
  });
});

describe("what reaches it", () => {
  const APP = "src/app/server";
  const [ACTION, ROUTE] = [`${APP}/cash-receipt.ts`, `${APP}/routes/cash.ts`];
  const LIST = `${APP}/routes.ts`;
  /** Nothing uses this one. */
  const SANDBOX = "src/sandbox/app-with-cash.ts";

  // It adds a line to the Cash tab: a one-way door, open to the admin's click alone.
  it("is its routes alone: no other route, run step, tool, script or entry point can file by it", () => {
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    const edges = [...fileEdges("src").edges, ...fileEdges("scripts").edges];
    const importers = (of: string) => edges.flatMap((e) => (e.to === of ? [e.from] : [])).sort();
    const naming = (names: RegExp) => files.filter((f) => names.test(readFileSync(join(REPO_ROOT, f), "utf8"))).sort();
    expect([importers(ACTION), importers(ROUTE)]).toEqual([[ROUTE], [LIST, SANDBOX]]);
    expect(importers(SANDBOX)).toEqual([]);
    expect(naming(/\bfileCash\b/)).toEqual([ACTION, ROUTE]);
    expect(naming(/\bcashRoutes\b|routes\/cash["'`]/)).toEqual([LIST, ROUTE, SANDBOX]);
    expect(ROUTES.filter((r) => r === cashRoutes)).toHaveLength(1);
    expect(naming(/canFileOnCash = true/)).toEqual([ROUTE]);
  });
});
