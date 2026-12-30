// One receipt's page through the app's HTTP API, in-process on the fakes: what it is, what it reads, the bank line it looks
// like, its PDF, and what all that costs in calls to Google. The words themselves are tests/receipt-page.test.ts's.
// Synthetic data only.

import { describe, expect, it, vi } from "vitest";
import type { FoundBankLines, ItemDetail, MonthsView, ScanDetail, WaitingReceipts } from "../src/app/api";
import { NO_PAGE, NOT_DRAWN, SCAN_GONE } from "../src/app/server/routes/receipts";
import { googleDown } from "../src/sandbox/fakes/google-down";
import { FakeScanStore } from "../src/sandbox/fakes/scan-store";
import { cell } from "../src/sandbox/fakes/sheets";
import { combinedCarries } from "../src/tools/receipts-inbox/merged-from";
import { AuthError } from "../src/shared/google-errors";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { lineMark } from "../src/tools/receipts-inbox/stored-scan";
import { gate, get, TOOL } from "./helpers/app-context";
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
  UNKNOWN_SHOP,
} from "./helpers/receipts-app";

const page = (w: ReceiptsApp, id: string): Promise<ScanDetail> => w.ok(`/api/scans/${id}`);
const search = (w: ReceiptsApp, id: string, q: string): Promise<FoundBankLines> =>
  w.ok(`/api/scans/${id}/bank-lines?q=${encodeURIComponent(q)}`);
const pdf = (w: ReceiptsApp, id: string): Promise<Response> => get(w.app, `/api/scans/${id}/pdf`);
/** Until what was begun behind an answer is done. */
const settled = () => new Promise((done) => setTimeout(done, 20));

const BAKERY_LINE = {
  year: 2026,
  key: `row:${OCTOBER}|05.10.2026|1400|1`,
  name: "Example Bakery, 05.10.2026, €14.00",
  vendor: "Example Bakery",
  date: "05.10.2026",
  amount: "€14.00",
  month: "October 2026",
  taken: null,
  takenBy: null,
};

describe("GET /api/scans/:id", () => {
  it("gives an open receipt with what its text shows and the bank line it looks like", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    expect(await page(w, id)).toEqual({
      id,
      pages: 1,
      files: [id],
      state: "open",
      where: "Receipts inbox",
      what: null,
      fields: { vendor: "", total: "€14.00", date: "05.10.2026", paidBy: "card", card: "", kind: "receipt" },
      readBy: "Read from the picture on this Mac",
      // The vendor isn't on the list, and the line it looks like leaves no doubt who it is.
      reason: null,
      check: null,
      on: null,
      finish: null,
      aside: null,
      canGoOnCash: true,
      bank: {
        says: "This looks like Example Bakery, 05.10.2026, €14.00.",
        lines: [
          {
            ...BAKERY_LINE,
            on: ["amount", "date", "vendor"],
            foundBy: "The amount, the date and the vendor are on the receipt.",
            receiptSays: null,
            suggested: true,
            // This program has no needs-attention list yet, so nothing can be filed.
            file: null,
            whyNot: "Nothing can be filed while the Needs attention tab can't be read.",
          },
          expect.objectContaining({ name: "Example Bakery, 20.10.2026, €9.50", suggested: false }),
          expect.objectContaining({ foundBy: "The date is on the receipt.", suggested: false }),
          expect.objectContaining({ foundBy: "The date is on the receipt.", suggested: false }),
        ],
      },
    });
  });

  it("fills the fields from a stored reading, and says who read it", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf", GARAGE);
    w.read(id, { card: "4321" }, "admin");
    const { fields, readBy, bank, check } = await page(w, id);
    expect(fields).toEqual({
      vendor: "Example Bakery",
      total: "€14.00",
      date: "05.10.2026",
      paidBy: "card",
      card: "4321",
      kind: "receipt",
    });
    expect([readBy, bank!.lines[0]!.name, check]).toEqual(["Typed by you", BAKERY_LINE.name, null]);
    expect(w.reader.asked).toEqual([]);
  });

  it.each([
    ["text", "Read from its own text"],
    ["ocr", "Read from the picture on this Mac"],
    ["before", "Read before the app"],
  ])("says who made a reading: %s", async (by, says) => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    w.read(id, {}, by);
    expect((await page(w, id)).readBy).toBe(says);
  });

  it("says that a receipt may not be at the bank yet, with nothing suggested", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf", UNKNOWN_SHOP);
    const { bank, fields, reason, check } = await page(w, id);
    expect(bank!.says).toBe("It may not be at the bank yet.");
    expect(bank!.lines.filter((l) => l.suggested)).toEqual([]);
    expect(fields).toMatchObject({ vendor: "", total: "€47.11", date: "12.11.2026" });
    expect([reason, check]).toEqual(["This vendor isn't in your vendor list yet.", { field: "vendor", hint: null }]);
  });

  it("offers the best line and up to three others", async () => {
    const w = await receiptsApp();
    const { grid } = w.fakes.sheet("demo-test-copy").tab(OCTOBER);
    for (const amount of ["€8.00", "€7.00", "€6.00"]) {
      const row = structuredClone(grid[1]!);
      row[2] = { ...row[2]!, text: amount };
      grid.push(row);
    }
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    expect((await page(w, id)).bank!.lines).toHaveLength(4);
  });

  it("names the bank line whose receipt it may be a copy of", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf", BOOKS);
    w.file(2, "filed-before");
    const { bank, reason } = await page(w, id);
    expect(bank!.says).toBe("It may be a copy of the receipt on Example Books, 06.10.2026, €20.00.");
    const taken = { taken: "It has a receipt already.", takenBy: "filed-before" };
    expect(bank!.lines[0]).toMatchObject({ suggested: false, ...taken });
    expect(reason).toBe("This looks like a copy of a receipt already on a bank line.");
  });

  it("gives a filed receipt with the bank line it is on, and nothing to choose", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.october, "Filed.pdf", BAKERY, { is: "scan" });
    w.read(id, {}, "ocr");
    w.file(1, id);
    expect(await page(w, id)).toMatchObject({
      state: "filed",
      where: "(10) October 2026 Receipts",
      what: null,
      fields: { vendor: "Example Bakery", total: "€14.00" },
      on: { ...BAKERY_LINE, taken: "It has a receipt already.", takenBy: id },
      bank: null,
      reason: null,
    });
    expect(w.reader.asked).toEqual([]);
  });

  it("gives a receipt's page for any of its pages, first page first", async () => {
    const w = await receiptsApp();
    const first = w.put(FOLDERS.inbox, "A.pdf", "Example Books\n06.10.2026", { is: "scan", decisions: { pages: 2 } });
    const second = w.put(FOLDERS.inbox, "B.pdf", "Summe 20,00 EUR\nKartenzahlung", {
      is: "scan",
      decisions: { partOf: { fileId: first, place: 2 } },
    });
    const shown = await page(w, second);
    expect([shown.id, shown.files, shown.pages]).toEqual([first, [first, second], 2]);
    expect(shown.bank!.lines[0]!.name).toBe("Example Books, 06.10.2026, €20.00");
  });

  it("says so when a page of it is missing, and suggests nothing", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "A.pdf", BAKERY, { is: "scan", decisions: { pages: 2 } });
    expect(await page(w, id)).toMatchObject({
      state: "open",
      reason: "Not every page of this receipt can be found, so nothing can be done with it yet.",
      bank: null,
    });
  });

  it("gives the reason of one that couldn't be read, and empty fields", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf", { ok: false, why: "locked" });
    expect(await page(w, id)).toMatchObject({
      reason: "This receipt needs a password. Save a copy without one.",
      readBy: null,
      fields: { vendor: "", total: "", date: "", paidBy: "", card: "", kind: "" },
      bank: { says: null, lines: [] },
    });
  });

  it("gives an Amazon invoice and a record as a document, in one line and with no fields", async () => {
    const w = await receiptsApp();
    const invoice = w.put(FOLDERS.october, "Invoice.pdf", "", {}, { appProperties: { amazonDocKey: "demo" } });
    const form = w.put(FOLDERS.inbox, "Form.pdf", BAKERY, {
      is: "scan",
      decisions: { record: "missing-receipt-form" },
    });
    w.file(3, invoice);
    expect(await page(w, invoice)).toMatchObject({
      state: "filed",
      what: "This is an Amazon invoice.",
      fields: null,
      readBy: null,
      on: { name: "Example Garage, 07.10.2026, €30.00" },
      bank: null,
    });
    expect(await page(w, form)).toMatchObject({
      what: "This is a Missing Receipt Form, made because there was no receipt.",
      fields: null,
      readBy: null,
    });
  });

  it("gives a combined PDF with its own reading", async () => {
    const w = await receiptsApp();
    const first = { fileId: "some-first-page", driveName: "A.pdf", md5: "a", localPath: "", read: null };
    const { properties, appProperties } = await combinedCarries(
      w.fakes.drive,
      await new FakeScanStore().load(),
      { ...first, status: "new" },
      { md5: "b", folder: FOLDERS.october },
    );
    const id = w.put(FOLDERS.october, "Combined.pdf", "", { is: "combined" }, { appProperties: appProperties! });
    expect(w.fakes.drive.files.find((f) => f.id === id)!.properties).toEqual(properties);
    w.read(id, { vendor: "Example Garage", amount: "€30.00", date: "07.10.2026" }, "ocr");
    w.file(3, id);
    expect(await page(w, id)).toMatchObject({
      what: "These are all the scans of one payment in one PDF.",
      fields: { vendor: "Example Garage", total: "€30.00", date: "07.10.2026" },
      readBy: "Read from the picture on this Mac",
      on: { name: "Example Garage, 07.10.2026, €30.00" },
    });
  });

  it("finds a line by the bank's own words, as a run does, and shows none of them, nor the export", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf", "ZYXWERK VERKEHR\nRT-70009\nSumme 3,00 EUR");
    expect((await page(w, id)).bank!.says).toBe("It may not be at the bank yet.");
    const made = w.keepExport({ ...booking("08.10.2026", "ZYXWERK VERKEHR", -300), purpose: "RT-70009 Beispielwort" });
    await w.fakes.clock.advance(6 * 60_000);
    const shown = await page(w, id);
    expect(shown.bank).toMatchObject({
      says: "This looks like Example Trams, 08.10.2026, €3.00.",
      lines: [{ foundBy: "The amount, the vendor and the reference number are on the receipt." }],
    });
    expect(JSON.stringify(shown)).not.toMatch(/ZYXWERK|70009|Beispielwort/);
    for (const path of ["", "/pdf"]) expect((await get(w.app, `/api/scans/${made}${path}`)).status).toBe(404);
  });

  it("gives the bank line of a page that lies in the inbox again, though its combined PDF is on the line", async () => {
    const w = await receiptsApp();
    const combined = w.put(FOLDERS.october, "Combined.pdf", "", { is: "combined" });
    const id = w.put(FOLDERS.inbox, "Page.pdf", BAKERY, { is: "scan", mergedInto: combined });
    const { appProperties } = w.fakes.drive.files.find((f) => f.id === id)!;
    w.file(1, combined);
    const filed = { state: "filed", what: null, on: { name: BAKERY_LINE.name, takenBy: combined } };
    expect(await page(w, id)).toMatchObject(filed);
    // As the command line's runs say it.
    w.fakes.drive.files.find((f) => f.id === id)!.properties = {};
    appProperties.mergedInto = combined;
    await w.fakes.clock.advance(5 * 60_000);
    expect(await page(w, id)).toMatchObject(filed);
  });

  it("holds back a file that a newer version of the app wrote", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    w.fakes.drive.files.find((f) => f.id === id)!.properties = { "scan.later": "yes" };
    expect(await page(w, id)).toMatchObject({
      state: "other",
      what: "This receipt's details were saved by a newer version of the app. Click Quit, then open the app again from the Dock: It updates as it opens. If you still see this message, call support.",
      fields: null,
      bank: null,
    });
  });

  it("holds no row number: a line put in above changes nothing that is shown", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    const before = await page(w, id);
    const { grid } = w.fakes.sheet("demo-test-copy").tab(OCTOBER);
    const other = structuredClone(grid[4]!);
    other[0] = { ...other[0]!, text: "01.10.2026" };
    grid.splice(1, 0, other);
    await w.fakes.clock.advance(6 * 60_000);
    expect(await page(w, id)).toEqual(before);
    expect(JSON.stringify(before)).not.toMatch(/"(?:row|rowIndex|points|answer)"/);
  });

  it("isn't suggested a line that somebody named for another receipt", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    const date = { year: 2026, month: 10, day: 5 };
    const target = { type: "row" as const, tab: OCTOBER, date, cents: 1400, place: 1 };
    w.put(FOLDERS.inbox, "Named.pdf", GARAGE, { is: "scan", decisions: { target } });
    expect((await page(w, id)).bank!.says).toBe("Another receipt fits the same bank line.");
  });

  it("isn't offered a line the admin said it isn't on, as a run doesn't offer it", async () => {
    const w = await receiptsApp();
    const date = { year: 2026, month: 10, day: 5 };
    const notLines = [lineMark({ type: "row", tab: OCTOBER, date, cents: 1400, place: 1 })];
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf", BAKERY, { is: "scan", decisions: { notLines } });
    const { bank } = await page(w, id);
    expect(bank!.lines.map((l) => l.name)).not.toContain(BAKERY_LINE.name);
    expect(bank!.lines.filter((l) => l.suggested)).toEqual([]);
  });

  it("finds the bank line of one whose text has an IBAN in it, which is kept on the Mac, and shows none", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf", `${BAKERY}\nIBAN DE00123456781234567890`);
    await w.items([itemOn(3, id)]);
    const shown = await page(w, id);
    expect(shown.bank!.says).toBe("This looks like Example Bakery, 05.10.2026, €14.00.");
    const kept = [...w.fakes.disk.files].filter(([, bytes]) => Buffer.from(bytes).includes("DE00"));
    expect(kept.map(([path]) => path)).toEqual([
      expect.stringMatching(/^\/demo\/downloads\/receipts\/[0-9a-f]{32}\.text\.json$/),
    ]);
    // A new look, made while the app runs, reads it no second time.
    await w.fakes.clock.advance(6 * 60_000);
    expect(await page(w, id)).toEqual(shown);
    expect(w.reader.asked).toHaveLength(1);
    const others = [await w.ok("/api/scans"), await w.ok("/api/months"), await search(w, id, "Bakery")];
    expect(JSON.stringify([shown, others, w.served])).not.toMatch(/DE00/);
  });
});

describe("GET /api/scans/:id/pages/:n", () => {
  const picture = (w: ReceiptsApp, id: string, n: number | string) => get(w.app, `/api/scans/${id}/pages/${n}`);

  it("gives each page as the Mac draws it, counted over all the receipt's files, and draws it once", async () => {
    const w = await receiptsApp();
    const first = w.put(FOLDERS.inbox, "A.pdf", BAKERY, { is: "scan", decisions: { pages: 2 } }, {}, 2);
    w.put(FOLDERS.inbox, "B.pdf", "", { is: "scan", decisions: { partOf: { fileId: first, place: 2 } } });
    expect((await page(w, first)).pages).toBe(3);
    const res = await picture(w, first, 1);
    expect([res.status, res.headers.get("content-type"), await res.text()]).toEqual([
      200,
      "image/png",
      "A.pdf, page 1",
    ]);
    const others = await Promise.all([2, 3].map(async (n) => (await picture(w, first, n)).text()));
    expect(others).toEqual(["A.pdf, page 2", "B.pdf, page 1"]);
    await picture(w, first, 1);
    expect(w.reader.drawn).toHaveLength(3);
  });

  it.each([0, 2, "x", "1.5", "-1", "99999999"])("is a 404 for a page it hasn't: %s", async (n) => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    const res = await picture(w, id, n);
    expect([res.status, await res.json()]).toEqual([404, { error: NO_PAGE }]);
    expect(w.reader.drawn).toEqual([]);
  });

  it("says so when the Mac can't draw a page, and tries again the next time", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    const draw = vi.spyOn(w.reader, "draw").mockResolvedValueOnce(null);
    const res = await picture(w, id, 1);
    expect([res.status, await res.json()]).toEqual([422, { error: NOT_DRAWN }]);
    expect((await picture(w, id, 1)).status).toBe(200);
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it("has no page of a file nobody can open, whose page still says why", async () => {
    const w = await receiptsApp();
    const { drive } = w.fakes;
    const file = drive.putFile(drive.addPath(FOLDERS.inbox), "Broken.pdf", Buffer.from("%PDF-1.7 and no more"));
    expect(await page(w, file.id)).toMatchObject({ pages: 0, files: [file.id], reason: expect.any(String) });
    expect((await picture(w, file.id, 1)).status).toBe(404);
  });

  it("keeps the last pictures only", async () => {
    const w = await receiptsApp();
    const ids = Array.from({ length: 9 }, (_, i) => w.put(FOLDERS.inbox, `Scan ${i}.pdf`, `${BAKERY}\n${i}`));
    for (const id of ids) await picture(w, id, 1);
    await picture(w, ids[8]!, 1);
    expect(w.reader.drawn).toHaveLength(9);
    await picture(w, ids[0]!, 1);
    expect(w.reader.drawn).toHaveLength(10);
  });
});

describe("the pictures being drawn", () => {
  /** Two receipts whose drawings end only when they are let go, in any order, and what has begun: "Long 1", "Next 1". */
  const drawing = async () => {
    const w = await receiptsApp();
    const long = w.put(FOLDERS.inbox, "Long.pdf", BAKERY, {}, {}, 9);
    const next = w.put(FOLDERS.inbox, "Next.pdf", BOOKS, {}, {}, 3);
    for (const id of [long, next]) await page(w, id);
    const begun: string[] = [];
    const ends = new Map<string, () => void>();
    w.reader.draw = (path, n) =>
      new Promise((done) => {
        const name = `${path.endsWith(`/${long}.pdf`) ? "Long" : "Next"} ${n}`;
        begun.push(name);
        ends.set(name, () => done(Buffer.from(name)));
      });
    const ask = async (id: string, ...pages: number[]) => {
      const asked = pages.map((n) => get(w.app, `/api/scans/${id}/pages/${n}`));
      await settled();
      return asked;
    };
    const end = async (name: string) => {
      ends.get(name)!();
      await settled();
    };
    return { long, next, begun, ask, end };
  };

  it("are two of one receipt and three in all, and the rest wait their turn", async () => {
    const { long, next, begun, ask, end } = await drawing();
    const asked = await ask(long, 1, 2, 3, 4);
    expect(begun).toEqual(["Long 1", "Long 2"]);
    await ask(next, 1);
    expect(begun).toEqual(["Long 1", "Long 2", "Next 1"]);
    await end("Long 2");
    expect(begun.at(-1)).toBe("Long 3");
    for (const name of ["Long 1", "Long 3", "Long 4"]) await end(name);
    const answers = await Promise.all(asked.map(async (res) => (await res).text()));
    expect([answers, begun.length]).toEqual([["Long 1", "Long 2", "Long 3", "Long 4"], 5]);
  });

  it("are the front receipt's first, whatever was asked for before it", async () => {
    const { long, next, begun, ask, end } = await drawing();
    await ask(long, 1, 2, 3, 4, 5);
    // The screen asks for the later pages of the one in front alone.
    await ask(next, 1, 2, 3);
    await end("Long 1");
    await end("Next 1");
    expect(begun).toEqual(["Long 1", "Long 2", "Next 1", "Next 2", "Next 3"]);
    await end("Long 2");
    expect(begun.at(-1)).toBe("Long 3");
  });

  it("of a receipt that hangs leave the others a place", async () => {
    const { long, next, begun, ask, end } = await drawing();
    await ask(long, 1, 2, 3);
    const asked = await ask(next, 1, 2, 3);
    for (const n of [1, 2, 3]) await end(`Next ${n}`);
    expect(await Promise.all(asked.map(async (res) => (await res).status))).toEqual([200, 200, 200]);
    expect(begun.filter((name) => name.startsWith("Long"))).toEqual(["Long 1", "Long 2"]);
  });
});

describe("a receipt the Mac's reader hangs on", () => {
  const SLOW = "This receipt is taking a long time to read. Try again in a moment.";
  /** The reader answers for the first receipt only once it is let go. */
  const hanging = async (waitMs?: number) => {
    const w = await receiptsApp(waitMs === undefined ? {} : { waitMs });
    const [slow, fine] = [w.put(FOLDERS.inbox, "Slow.pdf", BAKERY), w.put(FOLDERS.inbox, "Fine.pdf", BOOKS)];
    const { open, opened } = gate();
    const { read } = w.reader;
    w.reader.read = async (path) => {
      if (path.endsWith(`/${slow}.pdf`)) await opened;
      return read.call(w.reader, path);
    };
    return { w, slow, fine, letGo: open };
  };

  it("says so and still shows it, and the others don't wait", async () => {
    const { w, slow, fine } = await hanging(30);
    const pending = page(w, slow);
    expect((await page(w, fine)).bank!.says).toMatch(/^This looks like Example Books/);
    expect(await pending).toMatchObject({
      state: "open",
      pages: 1,
      reason: SLOW,
      stillReading: true,
      readBy: null,
      bank: { says: null, lines: [] },
    });
    expect(await page(w, fine)).not.toHaveProperty("stillReading");
  });

  it("has what was read once the reader is through, without a second reading", async () => {
    const { w, slow, letGo } = await hanging(30);
    await page(w, slow);
    letGo();
    await settled();
    const shown = await page(w, slow);
    expect(shown.bank!.says).toMatch(/^This looks like Example Bakery/);
    expect(shown).not.toHaveProperty("stillReading");
    expect(w.reader.asked).toHaveLength(1);
  });

  it("is told at once when it is asked for again, since the time counts from when the reader began", async () => {
    const { w, slow } = await hanging(31);
    const timers = vi.spyOn(globalThis, "setTimeout");
    await page(w, slow);
    expect((await page(w, slow)).reason).toBe(SLOW);
    expect(timers.mock.calls.filter(([, ms]) => ms === 31)).toHaveLength(1);
    timers.mockRestore();
  });

  it("waits ten seconds in the app itself", async () => {
    const { w, fine } = await hanging();
    const timers = vi.spyOn(globalThis, "setTimeout");
    await page(w, fine);
    expect(timers.mock.calls.map(([, ms]) => ms)).toContain(10_000);
    timers.mockRestore();
  });
});

describe("a receipt that can't be fetched from Drive", () => {
  const NOT_FETCHED = "This receipt couldn't be fetched from Google Drive. The next run tries again.";
  const missing = async (why: () => Error = () => googleDown("planted-file-id")) => {
    const w = await receiptsApp();
    const [gone, fine] = [w.put(FOLDERS.inbox, "Gone.pdf", BAKERY), w.put(FOLDERS.inbox, "Fine.pdf", BOOKS)];
    const { download } = w.fakes.drive;
    w.fakes.drive.download = async (id, path) => {
      if (id === gone) throw why();
      await download.call(w.fakes.drive, id, path);
    };
    return { w, gone, fine };
  };

  it("is told on its own page, also when its reading is stored", async () => {
    const { w, gone } = await missing();
    expect(await page(w, gone)).toMatchObject({ pages: 0, reason: NOT_FETCHED });
    w.read(gone, {}, "ocr");
    await w.fakes.clock.advance(5 * 60_000);
    expect(await page(w, gone)).toMatchObject({ pages: 0, reason: NOT_FETCHED, readBy: expect.any(String) });
  });

  it("costs the others nothing: the look is kept, and neither the folders nor the sheets are read again", async () => {
    const { w, gone, fine } = await missing();
    await page(w, gone);
    w.calls();
    for (const path of ["/pdf", "/pages/1"]) {
      const res = await get(w.app, `/api/scans/${gone}${path}`);
      expect([path, res.status, await res.json()]).toEqual([
        path,
        502,
        { error: NOT_FETCHED, problemId: expect.any(String) },
      ]);
    }
    expect((await page(w, fine)).bank!.says).toMatch(/^This looks like Example Books/);
    expect((await search(w, gone, "books")).lines).toHaveLength(1);
    // The PDFs alone, and the bank's exports for the receipt that was read here for the first time.
    expect(Object.keys(w.calls()).filter((call) => !/^drive\.(download|findFolder)$/.test(call))).toEqual([]);
    expect(w.served.join()).not.toMatch(/planted|Gone/);
  });

  it.each(["", "/pdf", "/pages/1"])(
    "lets go of the look when it is the sign-in that is over, and says that: %s",
    async (path) => {
      const { w, gone, fine } = await missing(() => new AuthError("Google token was revoked or has expired."));
      await page(w, fine);
      w.calls();
      const res = await get(w.app, `/api/scans/${gone}${path}`);
      expect([res.status, await res.json()]).toEqual([
        502,
        { error: PROBLEM_WORDS["google-signed-out"].stuck, problemId: expect.any(String) },
      ]);
      await page(w, fine);
      expect(w.calls()["finance.readTabs"]).toBe(1);
    },
  );
});

describe("a file that isn't the program's to show", () => {
  it.each<[string, (w: ReceiptsApp) => string]>([
    ["one in a folder of the Drive that isn't for receipts", (w) => w.put(["Somewhere else"], "Private.pdf")],
    ["one in the other target's folders", (w) => w.put(FOLDERS.otherTarget, "Real.pdf")],
    ["a picture", (w) => w.put(FOLDERS.inbox, "Photo.jpg", "", {}, { mimeType: "image/jpeg" })],
    ["a page of the web", (w) => w.put(FOLDERS.inbox, "Page.html", "", {}, { mimeType: "text/html" })],
    ["one that isn't there", () => "no-such-file"],
    ["a path", () => encodeURIComponent("../../config.json")],
  ])("is a 404 on each address: %s", async (_, make) => {
    const w = await receiptsApp();
    const id = make(w);
    for (const path of ["", "/pdf", "/bank-lines?q="]) {
      const res = await get(w.app, `/api/scans/${id}${path}`);
      expect([path, res.status, await res.json()]).toEqual([path, 404, { error: SCAN_GONE }]);
    }
    expect((await get(w.app, `/api/scans/${id}/pages/1`)).status).toBe(404);
    expect(w.calls()["drive.download"]).toBeUndefined();
  });

  it("is a 404 for the PDF when Drive calls it one and it isn't", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    const { drive } = w.fakes;
    const bytes = Buffer.from("<script>alert(1)</script>");
    const made = drive.putFile(drive.addPath(FOLDERS.inbox), "Not one.pdf", bytes);
    expect([(await pdf(w, id)).status, (await pdf(w, made.id)).status]).toEqual([200, 404]);
  });
});

describe("GET /api/scans/:id/pdf", () => {
  it("gives the file's bytes as a download, which never opens in the app, and fetches it once", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    const res = await pdf(w, id);
    expect([res.status, await res.text()]).toEqual([200, smallPdf("Scan 1.pdf")]);
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(Object.fromEntries(res.headers)).toMatchObject({
      "content-type": "application/pdf",
      "content-disposition": 'attachment; filename="receipt.pdf"',
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "cross-origin-resource-policy": "same-origin",
    });
    await pdf(w, id);
    await page(w, id);
    expect(w.calls()["drive.download"]).toBe(1);
  });

  it("needs the launch token, as every answer does", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    const res = await w.app.request(`/api/scans/${id}/pdf`, { headers: { host: "127.0.0.1:4321" } });
    expect(res.status).toBe(401);
  });
});

describe("GET /api/scans/:id/bank-lines", () => {
  it("finds lines by vendor, date or amount, those with no receipt first, and never reads the sheet again", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    w.file(5, "filed-before");
    await page(w, id);
    w.calls();
    const names = async (q: string) => (await search(w, id, q)).lines.map((l) => l.name);
    // As it is typed.
    for (const q of ["b", "ba", "bak"]) await names(q);
    expect(await names("bakery")).toEqual([BAKERY_LINE.name, "Example Bakery, 20.10.2026, €9.50"]);
    expect(await names("8.10")).toEqual(["Example Trams, 08.10.2026, €3.00"]);
    expect(await names("30,00")).toEqual(["Example Garage, 07.10.2026, €30.00"]);
    expect(await search(w, id, "nobody")).toEqual({ lines: [], says: "No bank line fits." });
    expect(w.calls()).toEqual({});
  });
});

describe("a pile of receipts", () => {
  const pile = async () => {
    const w = await receiptsApp();
    const [bakery, books, garage] = [
      w.put(FOLDERS.inbox, "One.pdf", BAKERY),
      w.put(FOLDERS.inbox, "Two.pdf", BOOKS),
      w.put(FOLDERS.inbox, "Three.pdf", GARAGE),
    ];
    // As a run stored them, on another Mac: the list has the newest line's first, and the garage's still waits.
    await w.items([
      confirm(books, "06.10.2026", 2000, "2026-11-10T08:00:00+01:00"),
      confirm(bakery, "05.10.2026", 1400, "2026-11-12T08:00:00+01:00"),
      itemOn(2, garage, { waitFrom: { year: 2026, month: 11, day: 14 } }),
    ]);
    return { w, bakery, books, garage };
  };
  const confirm = (id: string, date: string, cents: number, added: string) =>
    itemOn(3, id, {
      added,
      holds: { as: "choice", why: "confirm?", lines: [{ tab: OCTOBER, date, cents, place: 1 }] },
    });
  const waiting = (w: ReceiptsApp): Promise<WaitingReceipts> => w.ok("/api/scans");

  it("comes in order: a suggested line first, by its day, then what needs a look; what waits is counted", async () => {
    const { w, bakery, books, garage } = await pile();
    const [first, second, third] = [
      { scan: bakery, item: itemIdFor(3, bakery), what: "Scan", group: "suggested", isOlder: false },
      { scan: books, item: itemIdFor(3, books), what: "Scan", group: "suggested", isOlder: false },
      { scan: garage, item: itemIdFor(2, garage), what: "Scan", group: "suggested", isOlder: false },
    ];
    const forBank = [{ scan: garage, what: "Scan" }];
    expect(await waiting(w)).toEqual({ receipts: [first, second], waiting: 1, forBank, missing: null });
    // Once this Mac has read them it goes by what it found: the garage's line has come in since.
    for (const id of [bakery, books, garage]) await page(w, id);
    await w.fakes.clock.advance(5 * 60_000);
    expect(await waiting(w)).toEqual({ receipts: [first, second, third], waiting: 0, missing: null });
  });

  it("has one paid in cash at once: no bank line is waited for, and a month's cash links to it (#65)", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Cash.pdf", "Example Kiosk\n12.11.2026\nSumme 8,40 EUR\nBar 10,00\nRückgeld 1,60");
    await w.items([itemOn(2, id, { holds: { as: "choice", lines: [], why: "cash" } })]);
    expect(await waiting(w)).toMatchObject({ receipts: [{ scan: id, group: "look" }], waiting: 0 });
    expect((await w.ok<MonthsView>("/api/months")).cash.receipts).toEqual([{ scan: id, what: "Scan" }]);
  });

  it("says which ones are older by their item's month, and has those behind the new ones", async () => {
    const w = await receiptsApp();
    const put = (name: string) => w.put(FOLDERS.inbox, `${name}.pdf`, `Nothing to read on ${name}`);
    const [spring, summer, last, none] = [put("Spring"), put("Summer"), put("Last"), put("None")];
    await w.items([
      itemOn(4, spring, { month: { year: 2026, month: 3 } }),
      itemOn(4, summer, { month: { year: 2026, month: 9 } }),
      // It is November there, so October is the last month.
      itemOn(4, last, { month: { year: 2026, month: 10 } }),
      itemOn(4, none, { month: null }),
    ]);
    const { receipts } = await waiting(w);
    expect(receipts.filter((r) => !r.isOlder).map((r) => r.scan)).toEqual(expect.arrayContaining([last, none]));
    expect(receipts.slice(2).map((r) => [r.scan, r.isOlder])).toEqual([
      [summer, true],
      [spring, true],
    ]);
  });

  it("counts an older one that came in within five days among those that wait, and has it once they are over", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Spring.pdf", "Nothing to read on it");
    await w.items([itemOn(2, id, { month: { year: 2026, month: 3 }, waitFrom: { year: 2026, month: 11, day: 14 } })]);
    expect(await waiting(w)).toMatchObject({ receipts: [], waiting: 1 });
    await w.fakes.clock.advance(6 * 24 * 60 * 60_000);
    expect(await waiting(w)).toMatchObject({ receipts: [{ scan: id, group: "look", isOlder: true }], waiting: 0 });
  });

  it("has a receipt with a page missing to look at, and it takes no line from another", async () => {
    const w = await receiptsApp();
    const [half, whole] = [
      w.put(FOLDERS.inbox, "Half.pdf", BAKERY, { is: "scan", decisions: { pages: 2 } }),
      w.put(FOLDERS.inbox, "Whole.pdf", `${BAKERY}\n`),
    ];
    await w.items([itemOn(4, half), itemOn(3, whole)]);
    // Read before its page was known to be missing.
    w.fakes.drive.files.find((f) => f.id === half)!.properties = {};
    await page(w, half);
    w.fakes.drive.files.find((f) => f.id === half)!.properties = {
      "scan.v": "1",
      "scan.is": "scan",
      "scan.pages": "2",
    };
    await w.fakes.clock.advance(5 * 60_000);
    expect((await page(w, whole)).bank!.says).toMatch(/^This looks like/);
    await w.fakes.clock.advance(5 * 60_000);
    expect((await waiting(w)).receipts.map((r) => [r.scan, r.group])).toEqual([
      [whole, "suggested"],
      [half, "look"],
    ]);
  });

  /** Into another folder, as a click moves a file, or somebody does by hand. */
  const move = (w: ReceiptsApp, id: string, path: readonly string[]): void => {
    const folder = w.fakes.drive.addPath([...path]);
    Object.assign(
      w.fakes.drive.files.find((f) => f.id === id)!,
      { folderId: folder, parents: [folder] },
    );
  };

  it("has a receipt that somebody linked by hand to look at while it is still in the inbox: it can be finished", async () => {
    const { w, bakery, books } = await pile();
    w.file(1, bakery);
    expect((await waiting(w)).receipts.map((r) => [r.scan, r.group])).toEqual([
      [books, "suggested"],
      [bakery, "look"],
    ]);
    expect((await page(w, bakery)).finish).not.toBeNull();
  });

  it("leaves out one that a click can't finish: on two bank lines, or with a page missing", async () => {
    const { w, bakery, books } = await pile();
    w.file(1, bakery);
    w.file(4, bakery);
    expect((await page(w, bakery)).finish).toBeNull();
    expect((await waiting(w)).receipts.map((r) => r.scan)).toEqual([books]);

    const other = await receiptsApp();
    const half = other.put(FOLDERS.inbox, "Half.pdf", BAKERY, { is: "scan", decisions: { pages: 2 } });
    await other.items([itemOn(4, half)]);
    other.file(1, half);
    expect((await page(other, half)).finish).toBeNull();
    expect((await waiting(other)).receipts).toEqual([]);
  });

  it("leaves out one that is in its month folder too, whose item is still open", async () => {
    const { w, bakery, books } = await pile();
    w.file(1, bakery);
    move(w, bakery, FOLDERS.october);
    expect((await waiting(w)).receipts.map((r) => r.scan)).toEqual([books]);
  });

  it("leaves out one that is set aside, since a click can't finish it", async () => {
    const { w, bakery, books } = await pile();
    w.file(1, bakery);
    const file = w.fakes.drive.files.find((f) => f.id === bakery)!;
    file.properties = { "scan.v": "1", "scan.is": "scan", "scan.discarded": "Private" };
    expect((await page(w, bakery)).finish).toBeNull();
    expect((await waiting(w)).receipts.map((r) => r.scan)).toEqual([books]);
  });

  it("has a receipt whose file came in twice once, and says so on the other's page", async () => {
    const w = await receiptsApp();
    // Here a file's name makes its content.
    const [shown, copy] = [
      w.put(FOLDERS.inbox, "Twice.pdf", BAKERY),
      w.put(FOLDERS.inbox, "Twice.pdf", BAKERY),
    ].sort() as [string, string];
    await w.items([itemOn(3, shown), itemOn(3, copy)]);
    expect((await page(w, shown)).bank!.says).toMatch(/^This looks like/);
    expect(await page(w, copy)).toMatchObject({
      state: "set-aside",
      what: "It's the same file as another receipt, so it isn't on your list.",
      bank: null,
    });
    await w.fakes.clock.advance(5 * 60_000);
    expect((await waiting(w)).receipts.map((r) => [r.scan, r.group])).toEqual([[shown, "suggested"]]);

    // On its line, neither is there to be filed, before a run has closed the other's item.
    w.file(1, shown);
    move(w, shown, FOLDERS.october);
    await w.fakes.clock.advance(5 * 60_000);
    await waiting(w);
    await settled();
    expect((await waiting(w)).receipts).toEqual([]);
  });

  it("keeps the one of two equal files that has an item, though an older one came into the inbox, until that has one", async () => {
    const w = await receiptsApp();
    const put = (createdTime: string) => w.put(FOLDERS.inbox, "Twice.pdf", BAKERY, {}, { createdTime });
    const listed = put("2026-11-10T08:00:00.000Z");
    await w.items([itemOn(3, listed)]);
    await page(w, listed);
    const older = put("2026-06-01T08:00:00.000Z");
    await w.fakes.clock.advance(5 * 60_000);
    expect((await waiting(w)).receipts.map((r) => [r.scan, r.group])).toEqual([[listed, "suggested"]]);
    expect(await page(w, listed)).toMatchObject({
      state: "open",
      bank: { says: expect.stringMatching(/^This looks/) },
    });
    expect(await page(w, older)).toMatchObject({ state: "set-aside", bank: null });

    // The next run gives the older one the item, as the first that came in.
    await w.items([itemOn(3, older)]);
    await w.fakes.clock.advance(5 * 60_000);
    expect((await waiting(w)).receipts.map((r) => r.scan)).toEqual([older]);
    expect((await page(w, listed)).state).toBe("set-aside");
  });

  it("asks Google nothing for the next receipt, whose text and picture are there already", async () => {
    const { w, bakery, books } = await pile();
    await page(w, bakery);
    await settled();
    w.calls();
    const [read, drawn] = [w.reader.asked.length, w.reader.drawn.length];
    expect([read, drawn]).toEqual([2, 1]);
    await page(w, books);
    expect((await get(w.app, `/api/scans/${books}/pages/1`)).status).toBe(200);
    expect((await search(w, books, "20")).lines).not.toEqual([]);
    expect(w.calls()).toEqual({});
    expect([w.reader.asked.length, w.reader.drawn.length]).toEqual([read, drawn]);
  });

  describe("after a click filed the first one", () => {
    const filed = async () => {
      const { w, ...ids } = await pile();
      await waiting(w);
      for (const id of [ids.bakery, ids.books]) await page(w, id);
      await settled();
      await w.fakes.clock.advance(10_000);
      w.file(1, ids.bakery);
      await w.items([confirm(ids.books, "06.10.2026", 2000, "2026-11-10T08:00:00+01:00")]);
      w.calls();
      return { w, ...ids };
    };
    /** Holds the next look back until it is let go. */
    const held = (w: ReceiptsApp) => {
      const { open, opened } = gate();
      const { listFiles } = w.fakes.drive;
      w.fakes.drive.listFiles = async (id) => {
        await opened;
        return listFiles.call(w.fakes.drive, id);
      };
      return open;
    };

    it("the others are shown at once, and what it touched only from a new look", async () => {
      const { w, bakery, books } = await filed();
      // Another receipt that was offered the line that was just filled.
      const twin = w.put(FOLDERS.inbox, "Twin.pdf", `${BAKERY}\nCopy`);
      const letGo = held(w);
      w.clicked(bakery, BAKERY_LINE.key);
      // It is offered the bakery's other line only, so nothing on it was touched.
      const other = w.ok<FoundBankLines>(`/api/scans/${books}/bank-lines?q=trams`);
      expect((await other).lines).toHaveLength(1);

      let isAnswered = false;
      const pending = Promise.all([waiting(w), page(w, bakery), search(w, books, "bakery"), page(w, books)]);
      void pending.then(() => (isAnswered = true));
      await settled();
      expect(isAnswered).toBe(false);
      letGo();
      const [list, first, lines] = await pending;
      expect(list.receipts.map((r) => r.scan)).toEqual([books]);
      expect(first).toMatchObject({ state: "filed", on: { takenBy: bakery } });
      expect(lines.lines.at(-1)).toMatchObject({ name: BAKERY_LINE.name, takenBy: bakery });
      expect((await page(w, twin)).bank!.says).toMatch(/^It may be a copy/);
    });

    it("two clicks in a row make one more look, and both are in it", async () => {
      const { w, bakery, books } = await filed();
      const letGo = held(w);
      w.clicked(bakery, BAKERY_LINE.key);
      await settled();
      w.file(2, books);
      move(w, books, FOLDERS.october);
      w.clicked(books, `row:${OCTOBER}|06.10.2026|2000|1`);
      w.clicked(books, `row:${OCTOBER}|06.10.2026|2000|1`);
      const list = waiting(w);
      await settled();
      letGo();
      expect((await list).receipts).toEqual([]);
      expect(w.calls()["finance.listTabs"]).toBe(2);
      expect((await page(w, books)).state).toBe("filed");
    });

    it("a receipt filed on a line its page didn't offer is shown from the new look too", async () => {
      const { w } = await filed();
      const odd = w.put(FOLDERS.inbox, "Odd.pdf", { ok: false, why: "no-text" });
      await w.fakes.clock.advance(5_000);
      expect((await page(w, odd)).bank!.lines).toEqual([]);
      w.file(4, odd);
      w.clicked(odd, `row:${OCTOBER}|08.10.2026|300|1`);
      expect((await page(w, odd)).state).toBe("filed");
    });

    it("a click that comes while a page waits for the one before is in the answer too", async () => {
      const { w, bakery, books } = await filed();
      // The look has read the folders and the sheet when it is held.
      const { open, opened } = gate();
      const tool = w.fakes.sheet(TOOL);
      const { readCells } = tool;
      const reads = vi.spyOn(tool, "readCells").mockImplementation(async (tab) => {
        await opened;
        return readCells.call(tool, tab);
      });
      w.clicked(bakery, BAKERY_LINE.key);
      w.clicked(books, `row:${OCTOBER}|08.10.2026|300|1`);
      await settled();
      expect(reads).toHaveBeenCalled();
      const pending = Promise.all([waiting(w), page(w, books), search(w, books, "example")]);
      await settled();
      w.file(2, books);
      move(w, books, FOLDERS.october);
      w.clicked(books, `row:${OCTOBER}|06.10.2026|2000|1`);
      open();
      const [list, shown, lines] = await pending;
      expect(list.receipts).toEqual([]);
      expect(shown).toMatchObject({ state: "filed", on: { takenBy: books } });
      expect(lines.lines.find((l) => l.vendor === "Example Books")).toMatchObject({ takenBy: books });
    });

    it("a look that fails is told to whoever waits for it, and the next one is made anew", async () => {
      const { w, bakery } = await filed();
      const { listFiles } = w.fakes.drive;
      w.fakes.drive.listFiles = () => Promise.reject(new Error("Drive is down"));
      w.clicked(bakery, BAKERY_LINE.key);
      expect((await get(w.app, "/api/scans")).status).toBe(502);
      w.fakes.drive.listFiles = listFiles;
      expect((await page(w, bakery)).state).toBe("filed");
    });
  });

  it("costs a whole year's folders and five reads of the sheets the first time, and only the months' are looked for again", async () => {
    const { w, bakery } = await pile();
    for (const path of FOLDERS.others) w.fakes.drive.addPath(path);
    for (const tab of ["Vendors", "Credits", "Tags", "Categories"]) await w.fakes.sheet(TOOL).addTab(tab, [[cell("")]]);
    await w.fakes.sheet("demo-test-copy").addTab("Import ledger", [[cell("")]]);
    w.keepExport(booking("05.10.2026", "EXAMPLE BAKERY", -1400));
    await get(w.app, "/api/lock"); // Settings are read once, whatever the first page is.
    w.calls();
    await page(w, bakery);
    await settled();
    const sheets = {
      "finance.listTabs": 1,
      "finance.readTabs": 1,
      "tool.listTabs": 1,
      "tool.readTabs": 1,
      "tool.readCells": 1,
    };
    // The year's 16 folders of receipts and the one of the bank's exports, each found and listed.
    // And where the finance sheet is, once a launch: the file, its test folder and the year's.
    const once = { "drive.findFolder": 6, "drive.readBytes": 1, "drive.download": 2, "drive.getFile": 3 };
    // Another Mac may have made a month's second folder since the last look (#683).
    const months = { "drive.findFolders": 12 };
    // The exports' folder once more, since two receipts were read here for the first time, one after the other. And the
    // three folders of receipts set aside, which there can be two of too.
    expect(w.calls()).toEqual({ ...sheets, "drive.findFolders": 12 + 3, "drive.listFiles": 18, ...once });

    await w.fakes.clock.advance(5 * 60_000);
    await page(w, bakery);
    await settled();
    expect(w.calls()).toEqual({ ...sheets, ...months, "drive.listFiles": 17 });

    // The test's own click reads the list uncounted. Google gives a person 60 reads of sheets a minute.
    w.clicked(bakery, BAKERY_LINE.key);
    await settled();
    const afterClick = { "finance.listTabs": 1, "finance.readTabs": 1, ...months, "drive.listFiles": 17 };
    expect(w.calls()).toEqual(afterClick);
    await w.fakes.clock.advance(5 * 60_000);
    w.clicked(bakery, BAKERY_LINE.key);
    await settled();
    expect(w.calls()).toEqual({ ...afterClick, "tool.listTabs": 1, "tool.readTabs": 1 });
  });

  it("is answered at once after a minute, from what was read, and by the next page from a new look", async () => {
    const { w, bakery, books } = await pile();
    await page(w, bakery);
    await settled();
    w.file(1, "filed-by-the-other-mac");
    w.calls();

    await w.fakes.clock.advance(59_000);
    await page(w, books);
    await settled();
    expect(w.calls()["finance.readTabs"]).toBeUndefined();

    await w.fakes.clock.advance(2_000);
    expect((await page(w, bakery)).bank!.says).toMatch(/^This looks like/);
    await settled();
    expect(w.calls()["finance.listTabs"]).toBe(1);
    expect((await page(w, bakery)).bank!.says).toMatch(/^It may be a copy/);
  });

  it("waits for a new look after five minutes", async () => {
    const { w, bakery } = await pile();
    await page(w, bakery);
    w.file(1, "filed-by-the-other-mac");
    await w.fakes.clock.advance(5 * 60_000);
    expect((await page(w, bakery)).bank!.says).toMatch(/^It may be a copy/);
  });

  it("looks again for a receipt that came in since", async () => {
    const { w, bakery } = await pile();
    await page(w, bakery);
    const late = w.put(FOLDERS.inbox, "Late.pdf", UNKNOWN_SHOP);
    await w.fakes.clock.advance(5_000);
    expect((await page(w, late)).id).toBe(late);
  });

  it("writes nothing to the sheets, Drive, Gmail or the log", async () => {
    const { w, bakery, books } = await pile();
    const { drive, gmail, spreadsheets } = w.fakes;
    const all = () =>
      JSON.stringify([drive.files, drive.folders, spreadsheets.ids().map((id) => w.fakes.sheet(id).tabs)]);
    const before = [all(), JSON.stringify(gmail)];
    for (const id of [bakery, books]) {
      await page(w, id);
      await pdf(w, id);
      await search(w, id, "example");
    }
    await settled();
    expect([all(), JSON.stringify(gmail)]).toEqual(before);
    const written = Object.keys(w.calls()).filter((c) =>
      /writeCells|batchUpdate|addTab|setProperties|upload|createFolder|createSpreadsheet|moveFile|generateIds/.test(c),
    );
    expect(written).toEqual([]);
    expect(w.served).toEqual([]);
  });
});

describe("GET /api/items/:id", () => {
  it("doesn't wait for the item's receipt: it answers while Drive can't be read", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    await w.items([itemOn(3, id)]);
    w.fakes.drive.listFiles = () => Promise.reject(new Error("x"));
    expect(await w.ok<ItemDetail>(`/api/items/${itemIdFor(3, id)}`)).toMatchObject({ item: { kind: 3 } });
  });
});

describe("when Google can't be reached", () => {
  it.each(["", "/pdf", "/pages/1", "/bank-lines?q=x"])("is a 502 in plain words, and tries again: %s", async (path) => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    const list = vi.spyOn(w.fakes.drive, "listFiles").mockRejectedValue(googleDown("planted-sheet-id"));
    const res = await get(w.app, `/api/scans/${id}${path}`);
    const { error } = (await res.json()) as { error: string };
    expect([res.status, error]).toEqual([502, expect.stringMatching(/^[A-Z].*\.$/)]);
    expect([error, ...w.served].join()).not.toMatch(/planted|googleapis|Scan 1/);
    expect(w.served).toEqual([expect.stringContaining("GET /api/scans/:id")]);
    list.mockRestore();
    expect((await get(w.app, `/api/scans/${id}${path}`)).status).toBe(200);
  });

  // Google not giving the list says nothing is wrong with it, so nobody is sent to support for it.
  it("says the same when it couldn't give the list of finance sheets", async () => {
    const other = await receiptsApp();
    vi.spyOn(other.fakes.drive, "listFiles").mockRejectedValue(googleDown("planted-sheet-id"));
    const said = (await (await get(other.app, "/api/scans")).json()) as { error: string };
    const w = await receiptsApp();
    const settings = vi.spyOn(w.fakes.sheet(TOOL), "overview").mockRejectedValue(googleDown("planted-sheet-id"));
    const res = await get(w.app, "/api/scans");
    expect([res.status, await res.json()]).toEqual([502, { ...said, problemId: expect.any(String) }]);
    settings.mockRestore();
    expect((await get(w.app, "/api/scans")).status).toBe(200);
  });

  it("opens Drive again at the next request when it couldn't be opened", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    const opening = vi.spyOn(w.fakes, "openDrive").mockRejectedValue(googleDown("planted-sheet-id"));
    expect((await get(w.app, `/api/scans/${id}`)).status).toBe(502);
    opening.mockRestore();
    expect((await get(w.app, `/api/scans/${id}`)).status).toBe(200);
  });

  it("still gives the page when the needs-attention list can't be read, and the pile says there may be more", async () => {
    const w = await receiptsApp();
    const id = w.put(FOLDERS.inbox, "Scan 1.pdf");
    expect(await w.ok("/api/scans")).toEqual({
      receipts: [],
      waiting: 0,
      missing: "No run has looked through the receipts yet.",
    });
    const other = await receiptsApp();
    await other.items([itemOn(3, other.put(FOLDERS.inbox, "Scan 1.pdf"))]);
    other.fakes.sheet(TOOL).onRead = (title) => {
      if (title === "Needs attention") throw new Error("Sheets is down");
    };
    expect(await other.ok("/api/scans")).toEqual({
      receipts: [],
      waiting: 0,
      missing: "The Needs attention tab can't be read, so there may be receipts that aren't here.",
    });
    expect(await page(other, id)).toMatchObject({ bank: { says: expect.stringMatching(/^This looks/) } });
    // Once it can be read again, nobody waits a minute for it.
    other.fakes.sheet(TOOL).onRead = null;
    await other.fakes.clock.advance(5_000);
    expect(await other.ok("/api/scans")).toMatchObject({ receipts: [{ group: "suggested" }], missing: null });
  });
});
