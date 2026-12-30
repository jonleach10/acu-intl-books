// What this Mac knows of each receipt: its text, kept so that it is read once, and the bank line it looks like. On the fake
// Drive and sheet, with a stand-in for the Mac's reader. Synthetic data only.

import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bankCsv } from "../src/sandbox/demo-data/bank-csv";
import { demoPdf, TILL } from "../src/sandbox/demo-data/pdf";
import { bankStatementsPath, resolveDriveTarget } from "../src/shared/config";
import type { MacTextProblem } from "../src/shared/reading/mac-text";
import { type BankBooking, type BankBookings, KeptExports } from "../src/tools/import-bank-statement/kept-exports";
import { withBank } from "../src/tools/receipts-inbox/bank-side";
import {
  type KnownContext,
  type KnownReceipt,
  KnownReceipts,
  type OpenReceipt,
  openReceipts,
} from "../src/tools/receipts-inbox/known-receipts";
import { type RawReading, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { macScanDisk } from "../src/tools/receipts-inbox/scan-disk";
import type { LoadedScans, ReadBy } from "../src/tools/receipts-inbox/scans";
import { readSheetLines, type SheetLine } from "../src/tools/receipts-inbox/sheet-lines";
import {
  BAKERY,
  book,
  BOOKS,
  CONTEXT,
  GARAGE,
  type Mac,
  NO_EXPORTS,
  readingWorld,
  type ReadingWorld,
  UNKNOWN_SHOP,
} from "./helpers/reading-world";
import { ACCOUNT, booking as csvBooking } from "./helpers/bank-import";
import { DEMO_PROGRAM } from "./helpers/log-rows";
import { CACHE, change, chip, entryOf, md5Of, OCTOBER, PATHS, READING } from "./helpers/scan-store-world";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const open = async ({ store }: Pick<Mac, "store">): Promise<OpenReceipt[]> =>
  openReceipts((await store.load()).manifest);
const NOTHING_SAID = { counterparty: "", texts: [], foreignCents: null, purchasedAt: null };
const PAYMENT = { ...NOTHING_SAID, kind: "card", isMoneyIn: false } as const;
const only = async (mac: Pick<Mac, "store">): Promise<OpenReceipt> => (await open(mac))[0]!;
const sheetLines = (w: ReadingWorld): Promise<SheetLine[]> =>
  readSheetLines(w.fakes.sheet("demo-test-copy"), DEMO_PROGRAM);

/** Reads every open receipt, then judges them together. */
async function judge(w: ReadingWorld, mac: Mac): Promise<Map<string, KnownReceipt>> {
  const known = mac.known();
  const receipts = await open(mac);
  for (const receipt of receipts) await known.read(receipt);
  const found = await known.lines(receipts, await sheetLines(w), CONTEXT);
  return new Map(found.map((f) => [f.receipt.entry.fileId, f]));
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("a receipt's text", () => {
  it("is the PDF's own, and the Mac's reader isn't asked", async () => {
    const w = await readingWorld();
    const lines = BAKERY.split("\n").map((text) => ({ text }));
    const { drive } = w.fakes;
    drive.putFile(drive.addPath(PATHS.inbox), "Till.pdf", await demoPdf("Till", [{ size: TILL, lines }]));
    const mac = await w.mac();
    const text = await mac.known().read(await only(mac));
    expect(text).toMatchObject({ ok: true, from: "pdf" });
    expect(text.ok && text.pages.join()).toContain("Example Bakery");
    expect(mac.reader.asked).toEqual([]);
  });

  it("is the PDF's own when a page of it is blank and the Mac can't read it, until the Mac can", async () => {
    const w = await readingWorld();
    const lines = BAKERY.split("\n").map((text) => ({ text }));
    const { drive } = w.fakes;
    const blank = { size: TILL, lines: [], faint: true };
    drive.putFile(drive.addPath(PATHS.inbox), "Two.pdf", await demoPdf("Two", [{ size: TILL, lines }, blank]));
    const mac = await w.mac();
    const receipt = await only(mac);
    mac.reader.read = async () => ({ ok: false, why: "failed" });
    const text = await mac.known().read(receipt);
    expect(text).toMatchObject({ ok: true, from: "pdf" });
    expect(text.ok && text.pages.join()).toContain("Example Bakery");
    mac.reader.read = async () => ({ ok: true, pages: [BAKERY, "A slip"] });
    expect(await mac.known().read(receipt)).toEqual({ ok: true, from: "mac", pages: [BAKERY, "A slip"] });
  });

  it("is what the Mac reads from its picture when it has none of its own", async () => {
    const w = await readingWorld();
    const id = w.picture("Picture", BAKERY);
    const mac = await w.mac();
    expect(await mac.known().read(await only(mac))).toEqual({ ok: true, from: "mac", pages: [BAKERY] });
    expect(mac.reader.asked).toEqual([`${CACHE}/${id}.pdf`]);
  });

  it("is read once on a Mac: not again by a later run, nor is its PDF fetched, and the other Mac reads it itself", async () => {
    const w = await readingWorld();
    const id = w.picture("Picture", BAKERY);
    const [one, other] = [await w.mac(), await w.mac()];
    const receipt = await only(one);
    const first = await one.known().read(receipt);
    expect([...one.files.keys()]).toEqual([`${CACHE}/${id}.pdf`, `${CACHE}/${md5Of("Picture.pdf")}.text.json`]);
    one.files.delete(`${CACHE}/${id}.pdf`);
    w.calls();
    const later = one.known();
    expect(await later.kept(receipt)).toEqual(first);
    expect(await later.read(receipt)).toEqual(first);
    expect([one.reader.asked.length, w.calls()]).toEqual([1, {}]);
    expect(await other.known().kept(receipt)).toBeNull();
    expect(await other.known().read(receipt)).toEqual(first);
    expect(other.reader.asked).toHaveLength(1);
  });

  it("is read again when the file has other content, and shared by two files of the same", async () => {
    const w = await readingWorld();
    const id = w.picture("Picture", BAKERY);
    const mac = await w.mac();
    await mac.known().read(await only(mac));
    w.fakes.drive.files.find((f) => f.id === id)!.md5Checksum = md5Of("Another.pdf");
    expect(await mac.known().kept(await only(mac))).toBeNull();
    // The new text takes the old one's place, as its PDF does: nothing of a receipt that was replaced stays.
    w.fakes.drive.bytes.set(id, Buffer.from("Another.pdf"));
    await mac.known().read(await only(mac));
    expect([...mac.files.keys()]).toEqual([`${CACHE}/${id}.pdf`, `${CACHE}/${md5Of("Another.pdf")}.text.json`]);
    expect(await mac.known().kept(await only(mac))).toMatchObject({ ok: true });
    expect(mac.reader.asked).toHaveLength(2);

    const v = await readingWorld();
    v.picture("Same", BAKERY);
    v.picture("Same", BOOKS);
    const two = await v.mac();
    for (const receipt of await open(two)) await two.known().read(receipt);
    expect(two.reader.asked).toHaveLength(1);
  });

  it.each<[string, (copy: string) => string]>([
    ["cut off", (copy) => copy.slice(0, copy.length / 2)],
    ["empty", () => ""],
    ["changed in one figure", (copy) => copy.replace("14,00", "41,00")],
    ["another file's", (copy) => copy.replace(/"sum":"[0-9a-f]+"/, `"sum":"${"0".repeat(64)}"`)],
    ["of a later version", (copy) => copy.replace('"v":1', '"v":2')],
    ["something else", () => "null"],
  ])("counts a copy that is %s as none, and is read again", async (_, spoil) => {
    const w = await readingWorld();
    w.picture("Picture", BAKERY);
    const mac = await w.mac();
    const receipt = await only(mac);
    const text = await mac.known().read(receipt);
    const path = `${CACHE}/${md5Of("Picture.pdf")}.text.json`;
    const copy = new TextDecoder().decode(mac.files.get(path));
    mac.files.set(path, new TextEncoder().encode(spoil(copy)));
    expect(await mac.known().kept(receipt)).toBeNull();
    expect(await mac.known().read(receipt)).toEqual(text);
    expect(mac.reader.asked).toHaveLength(2);
    expect(new TextDecoder().decode(mac.files.get(path))).toBe(copy);
  });

  it("is kept on the real disk for this user only, with nothing half written beside it", async () => {
    const localDir = join(mkdtempSync(join(tmpdir(), "known-receipts-")), "receipts");
    roots.push(join(localDir, ".."));
    const w = await readingWorld();
    w.picture("Picture", BAKERY);
    const { store, reader } = await w.mac();
    const receipt = await only({ store });
    for (const page of receipt.pages) page.localPath = join(localDir, `${page.fileId}.pdf`);
    const scans = {
      localFile: async () => {
        const part = await macScanDisk.make(receipt.entry.localPath);
        await macScanDisk.write(part, new TextEncoder().encode("a picture"));
        await macScanDisk.rename(part, receipt.entry.localPath);
        await macScanDisk.remove(part);
        return receipt.entry.localPath;
      },
    };
    reader.read = async () => ({ ok: true, pages: [`${BAKERY}\nIBAN DE00123456781234567890`] });
    const known = () => new KnownReceipts({ scans, mac: reader, disk: macScanDisk, bank: NO_EXPORTS });
    const text = await known().read(receipt);
    const name = `${md5Of("Picture.pdf")}.text.json`;
    expect(readdirSync(localDir).sort()).toEqual([`${receipt.entry.fileId}.pdf`, name].sort());
    const rights = [localDir, ...readdirSync(localDir).map((file) => join(localDir, file))];
    expect(rights.map((path) => statSync(path).mode & 0o777)).toEqual([0o700, 0o600, 0o600]);
    expect(await known().kept(receipt)).toEqual(text);
  });

  it.each([
    ["an IBAN", "IBAN DE00123456781234567890"],
    ["an IBAN in small letters", "DE00123456781234567890".toLowerCase()],
    ["a long number", "Kd-Nr 987654321098"],
  ])(
    "is kept whole with %s in it, beside its PDF alone, and a later run reads and fetches nothing",
    async (_, line) => {
      const w = await readingWorld();
      const id = w.picture("Picture", `${BAKERY}\n${line}`);
      const mac = await w.mac();
      const receipt = await only(mac);
      const text = await mac.known().read(receipt);
      expect(text.ok && text.pages.join()).toContain(line);
      const [pdf, copy] = [`${CACHE}/${id}.pdf`, `${CACHE}/${md5Of("Picture.pdf")}.text.json`];
      expect([...mac.files.keys()]).toEqual([pdf, copy]);
      expect(new TextDecoder().decode(mac.files.get(copy))).toContain(line);
      w.calls();
      const later = mac.known();
      expect(await later.kept(receipt)).toEqual(text);
      expect(await later.read(receipt)).toEqual(text);
      expect([mac.reader.asked.length, w.calls()]).toEqual([1, {}]);
    },
  );

  it("that an earlier version kept is still good", async () => {
    const w = await readingWorld();
    w.picture("Picture", "Something else");
    const mac = await w.mac();
    const md5 = md5Of("Picture.pdf");
    // The file as it was written before #710, put together here by hand.
    const text = { ok: true, from: "mac", pages: [BAKERY] };
    const sum = createHash("sha256")
      .update(JSON.stringify([md5, text]))
      .digest("hex");
    mac.files.set(`${CACHE}/${md5}.text.json`, new TextEncoder().encode(JSON.stringify({ v: 1, sum, text })));
    expect(await mac.known().read(await only(mac))).toEqual(text);
    expect(mac.reader.asked).toEqual([]);
  });

  it("is written and looked for on the Mac by known-receipts.ts alone", () => {
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    const naming = files.filter((file) => readFileSync(join(REPO_ROOT, file), "utf8").includes(".text.json"));
    expect(naming).toEqual(["src/tools/receipts-inbox/known-receipts.ts"]);
  });

  it("is used all the same when it can't be kept", async () => {
    const w = await readingWorld();
    w.picture("Picture", BAKERY);
    const mac = await w.mac();
    const make = mac.disk.make;
    mac.disk.make = (path) => (path.endsWith(".json") ? Promise.reject(new Error("ENOSPC")) : make(path));
    const [known, receipt] = [mac.known(), await only(mac)];
    const text = await known.read(receipt);
    expect(text).toMatchObject({ ok: true });
    expect(await known.kept(receipt)).toEqual(text);
    expect([await mac.known().kept(receipt), [...mac.files.keys()].filter((p) => p.endsWith(".part"))]).toEqual([
      null,
      [],
    ]);
  });

  it("is read once when it is asked for twice at once", async () => {
    const w = await readingWorld();
    w.picture("Picture", BAKERY);
    const mac = await w.mac();
    const [known, receipt] = [mac.known(), await only(mac)];
    const [a, b] = await Promise.all([known.read(receipt), known.read(receipt)]);
    expect([a, mac.reader.asked.length]).toEqual([b, 1]);
  });
});

describe("a receipt that can't be read", () => {
  it.each<[MacTextProblem, boolean]>([
    ["no-text", true],
    ["locked", true],
    ["broken", true],
    ["timed-out", false],
    ["failed", false],
    ["not-a-mac", false],
  ])(
    "says so when it is %s, once for one run, and a later run asks again only when that may help",
    async (why, stays) => {
      const w = await readingWorld();
      w.picture("Picture", { ok: false, why });
      const mac = await w.mac();
      const [known, receipt] = [mac.known(), await only(mac)];
      const text = await known.read(receipt);
      const mayChange = stays ? {} : { mayChange: true };
      expect(text).toEqual({ ok: false, why, message: expect.stringMatching(/^[A-Z].*\.$/), ...mayChange });
      expect(await known.read(receipt)).toEqual(text);
      expect(mac.reader.asked).toHaveLength(1);
      await mac.known().read(receipt);
      expect(mac.reader.asked).toHaveLength(stays ? 1 : 2);
      expect(await known.lines([receipt], await sheetLines(w), CONTEXT)).toEqual([
        { receipt, text, answer: null, lines: [], mayChange: !stays },
      ]);
    },
  );

  it("isn't known while its PDF can't be fetched, and is read once it can", async () => {
    const w = await readingWorld();
    w.picture("Picture", BAKERY);
    let isDown = true;
    const mac = await w.mac((real) => ({
      download: async (fileId, path) => {
        if (isDown) throw new Error("Drive said: Picture.pdf");
        await real.download(fileId, path);
        await mac.disk.write(path, await w.fakes.disk.readFile(path));
      },
    }));
    const [known, receipt] = [mac.known(), await only(mac)];
    expect(await known.read(receipt)).toEqual({
      ok: false,
      why: "not-fetched",
      message: "This receipt couldn't be fetched from Google Drive. The next run tries again.",
      mayChange: true,
    });
    expect(await known.lines([receipt], await sheetLines(w), CONTEXT)).toEqual([]);
    isDown = false;
    expect(await known.read(receipt)).toMatchObject({ ok: true });
  });
});

describe("a receipt's bank line", () => {
  it("is suggested from its text, with the reading it would store", async () => {
    const w = await readingWorld();
    const id = w.picture("Picture", BAKERY);
    const { answer, lines } = (await judge(w, await w.mac())).get(id)!;
    expect([answer, lines[0]!.line.subject]).toEqual([
      "suggested",
      { type: "row", tab: OCTOBER, date: { year: 2026, month: 10, day: 5 }, cents: 1400, place: 1 },
    ]);
    expect(lines[0]!.reading).toEqual(READING);
    expect(lines[0]!.paidCents).toBeNull();
  });

  it("a person picked gives the reading found for it, and one nothing speaks for a reading all the same", async () => {
    const w = await readingWorld();
    for (const [name, says] of Object.entries({ BAKERY, BOOKS, GARAGE })) w.picture(name, says);
    const [mac, lines] = [await w.mac(), await sheetLines(w)];
    const known = mac.known();
    let compared = 0;
    for (const { receipt, lines: found } of (await judge(w, mac)).values()) {
      for (const { line, reading } of found) {
        expect(await known.readingOn(receipt, line, lines, CONTEXT)).toMatchObject({ reading });
        compared++;
      }
      for (const line of lines) expect(await known.readingOn(receipt, line, lines, CONTEXT)).not.toBeNull();
    }
    expect(compared).toBeGreaterThan(2);
  });

  it("is seen to be wanted twice, and to have its receipt already", async () => {
    const w = await readingWorld();
    const [one, two, copy] = [w.picture("One", BAKERY), w.picture("Two", `${BAKERY}\n`), w.picture("Three", BOOKS)];
    chip(w, 3, "filed-before");
    const found = await judge(w, await w.mac());
    expect([one, two, copy].map((id) => found.get(id)!.answer)).toEqual(["wanted-twice", "wanted-twice", "copy"]);
  });

  it("is judged against every other receipt this Mac has the text of, also when only one is asked for", async () => {
    const w = await readingWorld();
    const [one] = [w.picture("One", BAKERY), w.picture("Two", `${BAKERY}\n`)];
    const mac = await w.mac();
    const receipts = await open(mac);
    const known = mac.known();
    const answerOf = async () =>
      (await known.lines(receipts, await sheetLines(w), CONTEXT)).find((k) => k.receipt.entry.fileId === one)!.answer;
    await known.read(receipts.find((r) => r.entry.fileId === one)!);
    expect(await answerOf()).toBe("suggested");
    await known.read(receipts.find((r) => r.entry.fileId !== one)!);
    expect(await answerOf()).toBe("wanted-twice");
  });

  it("is found the same again while nothing changed, with nothing read again, so a click can check it", async () => {
    const w = await readingWorld();
    for (const [name, says] of Object.entries({ BAKERY, BOOKS, UNKNOWN_SHOP })) w.picture(name, says);
    const { drive } = w.fakes;
    const program = { ...DEMO_PROGRAM, bankStatementsFolder: "Bank statements" };
    const target = resolveDriveTarget(program, {});
    const folder = drive.addPath(bankStatementsPath(program, target, 2026, "Bank statements"));
    const bookings = [
      csvBooking("05.10.2026", "EXAMPLE BAKERY 7", -1400),
      csvBooking("06.10.2026", "EXAMPLE BOOKS", -2000),
    ];
    drive.putFile(folder, "a.csv", new TextEncoder().encode(bankCsv(ACCOUNT, bookings)), "text/csv");
    let exportsRead = 0;
    const readBytes = drive.readBytes.bind(drive);
    drive.readBytes = (...args) => (exportsRead++, readBytes(...args));

    const mac = await w.mac();
    const known = mac.known(new KeptExports(drive, { program, target }));
    const find = async () => known.lines(await open(mac), await sheetLines(w), CONTEXT);
    for (const receipt of await open(mac)) await known.read(receipt);
    const first = await find();
    expect(first.map((f) => f.answer).sort()).toEqual(["not-yet", "suggested", "suggested"]);
    w.calls();
    expect(await find()).toEqual(first);
    expect([mac.reader.asked.length, w.calls()["drive.download"], exportsRead]).toEqual([3, undefined, 1]);
    // Another run or page, with nothing in memory, says the same.
    const other = mac.known(new KeptExports(drive, { program, target }));
    expect(await other.lines(await open(mac), await sheetLines(w), CONTEXT)).toEqual(first);
    expect(mac.reader.asked).toHaveLength(3);
  });

  it("isn't looked for again while nothing it rests on has changed, and is once something has", async () => {
    const w = await readingWorld();
    const [bakery, books] = [w.picture("Bakery", BAKERY), w.picture("Books", BOOKS)];
    const mac = await w.mac();
    let bookings: BankBooking[] = [];
    const known = mac.known({ of: async () => ({ bookings, isWhole: true }) });
    const receipts = await open(mac);
    const at = (id: string) => receipts.find((r) => r.entry.fileId === id)!;
    /** What was found for the bakery's receipt: the same object only while it is the kept answer. */
    const look = async (over: Partial<KnownContext> = {}) => {
      const found = await known.lines(receipts, await sheetLines(w), { ...CONTEXT, ...over });
      const { answer, lines } = found.find((f) => f.receipt.entry.fileId === bakery)!;
      return { answer, of: lines[0]!.look };
    };
    await known.read(at(bakery));
    const first = await look();
    expect(first.answer).toBe("suggested");
    expect((await look()).of).toBe(first.of);

    const seen = [first.of];
    const isNew = async (over?: Partial<KnownContext>) => {
      const { answer, of } = await look(over);
      expect(seen.some((s) => s === of)).toBe(false);
      seen.push(of);
      expect((await look(over)).of).toBe(of);
      return answer;
    };
    await known.read(at(books));
    expect(await isNew()).toBe("suggested");
    bookings = [{ ...PAYMENT, booked: { year: 2026, month: 10, day: 5 }, amountCents: 1400 }];
    expect(await isNew()).toBe("suggested");
    chip(w, 2, "filed-by-hand");
    expect(await isNew()).toBe("copy");
    const rules = [{ vendor: "Example Bakery", match: "Bakery" }];
    expect(await isNew({ rules })).toBe("copy");
    // Only the list of finance sheets has changed.
    expect(await isNew({ rules, oldestYear: 2024 })).toBe("copy");
  });

  it("isn't suggested to another receipt when the admin named it for one that isn't filed yet", async () => {
    const w = await readingWorld();
    // The named one's own text leads nowhere: only the admin knows its line.
    const [named, other] = [w.picture("Named", UNKNOWN_SHOP), w.picture("Other", BAKERY)];
    const mac = await w.mac();
    const [known, receipts, lines] = [mac.known(), await open(mac), await sheetLines(w)];
    for (const receipt of receipts) await known.read(receipt);
    const answers = async (names: KnownContext["named"]) => {
      const found = await known.lines(receipts, lines, { ...CONTEXT, named: names });
      return [named, other].map((id) => found.find((f) => f.receipt.entry.fileId === id)!.answer);
    };
    const bakery = lines.find((l) => l.amountCents === 1400)!.subject;
    expect(await answers(new Map())).toEqual(["not-yet", "suggested"]);
    expect(await answers(new Map([[named, bakery]]))).toEqual(["not-yet", "wanted-twice"]);
    // Its own line may be suggested to it.
    expect(await answers(new Map([[other, bakery]]))).toEqual(["not-yet", "suggested"]);
  });

  it("may be in another year's finance sheet, whose lines join the list", async () => {
    const w = await readingWorld();
    const id = w.picture("Picture", UNKNOWN_SHOP);
    const [line] = await sheetLines(w);
    const next: SheetLine = {
      ...line!,
      subject: { type: "row", tab: "(1) January 2027", date: { year: 2027, month: 1, day: 4 }, cents: 4711, place: 1 },
      vendor: "Example Florist",
      counterparty: "Example Florist",
      booked: { year: 2027, month: 1, day: 4 },
      bought: { date: { year: 2026, month: 11, day: 12 }, time: "12:00" },
      amountCents: 4711,
    };
    const mac = await w.mac();
    const [known, receipts] = [mac.known(), await open(mac)];
    await known.read(receipts[0]!);
    const [found] = await known.lines(receipts, [...(await sheetLines(w)), next], CONTEXT);
    expect([found!.receipt.entry.fileId, found!.answer, found!.lines[0]!.line]).toEqual([id, "suggested", next]);
  });

  it("goes by the whole receipt: its pages are one, and one with no text is no hindrance", async () => {
    const w = await readingWorld();
    const first = w.picture("First", "Example Books\n06.10.2026\nPage 1 of 3");
    const second = w.picture("Second", { ok: false, why: "no-text" });
    const third = w.picture("Third", "Summe 20,00 EUR\nKartenzahlung");
    const mac = await w.mac();
    w.stamp(first, { "scan.pages": "3" });
    w.stamp(second, { "scan.partOf": `2|${first}` });
    w.stamp(third, { "scan.partOf": `3|${first}` });
    const found = await judge(w, mac);
    expect([...found.keys()]).toEqual([first]);
    expect(found.get(first)!.answer).toBe("suggested");
    expect(found.get(first)!.receipt.pages.map((p) => p.fileId)).toEqual([first, second, third]);
  });

  it("is only looked for when the receipt is open", async () => {
    const w = await readingWorld();
    const [aside, kept] = [w.picture("Aside", GARAGE), w.picture("Kept", BOOKS)];
    const mac = await w.mac();
    await change(w, mac.store, { [aside]: { discarded: "Private" } });
    expect((await open(mac)).map((r) => r.entry.fileId)).toEqual([kept]);
  });

  it("names a vendor with / or _ in its name in a way the scan's file and the manifest take", async () => {
    const w = await readingWorld();
    book(w, "09.10.2026", "Example Foto/Video_Shop", "€44.00");
    const id = w.picture("Picture", "Example Foto/Video_Shop\n09.10.2026\nSumme 44,00 EUR\nKartenzahlung");
    const mac = await w.mac();
    const { answer, lines } = (await judge(w, mac)).get(id)!;
    const { reading } = lines[0]!;
    expect([answer, lines[0]!.line.vendor, reading.vendor]).toEqual([
      "suggested",
      "Example Foto/Video_Shop",
      "Example Foto-Video-Shop",
    ]);
    await change(w, mac.store, { [id]: { read: reading } }, new Map([[id, "ocr" as const]]));
    const again = await mac.store.load();
    expect([again.notes, entryOf(again, id).read]).toEqual([[], reading]);
    validateManifest(structuredClone(again.manifest));
  });
});

describe("the bank's kept exports", () => {
  const IBAN = "DE00123456780000000000";
  const booking = (over: Partial<BankBooking> & Pick<BankBooking, "booked" | "amountCents">): BankBooking => ({
    ...PAYMENT,
    ...over,
  });
  /** What a receipt gets with these bookings kept, and without. */
  async function answers(w: ReadingWorld, id: string, bookings: BankBooking[]) {
    const mac = await w.mac();
    const receipts = await open(mac);
    const bank: BankBookings = { of: async () => ({ bookings, isWhole: true }) };
    const answerWith = async (exports?: BankBookings) => {
      const known = mac.known(exports);
      for (const receipt of receipts) await known.read(receipt);
      const found = await known.lines(receipts, await sheetLines(w), CONTEXT);
      return found.find((f) => f.receipt.entry.fileId === id)!;
    };
    return { without: await answerWith(), withThem: await answerWith(bank) };
  }

  it("suggest a line by the bank's own name, its reference or its foreign amount, which the sheet doesn't have", async () => {
    const w = await readingWorld();
    book(w, "20.10.2026", "Example Power", "€84.00");
    const id = w.picture("Bill", "Beispielwerke\nRechnung BW-70815\n25.09.2026\nSumme 84,00 EUR");
    const booked = { year: 2026, month: 10, day: 20 };
    const purpose = `Rechnung BW-70815 IBAN ${IBAN}`;
    const { without, withThem } = await answers(w, id, [
      booking({ booked, amountCents: 8400, counterparty: "BEISPIELWERKE GMBH", texts: [purpose] }),
    ]);
    expect([without.answer, withThem.answer]).toEqual(["not-yet", "suggested"]);
    expect(without.lines[0]!.look).toMatchObject({ vendor: "none", reference: false });
    expect(withThem.lines[0]!.look).toMatchObject({ vendor: "word", reference: true });
    // The line comes back as the sheet has it, and the vendor is the sheet's.
    expect(withThem.lines[0]!.line).toMatchObject({ counterparty: "Example Power", texts: ["", ""] });
    expect(withThem.lines[0]!.reading.vendor).toBe("Example Power");
    expect(JSON.stringify(withThem)).not.toMatch(/BEISPIELWERKE GMBH|DE00/);

    const v = await readingWorld();
    book(v, "21.10.2026", "Example Cloud", "€9.30");
    const abroad = v.picture("Abroad", "Example Cloud\n20.10.2026\nTotal 10.00 USD\nVisa");
    const foreign = await answers(v, abroad, [
      booking({ booked: { ...booked, day: 21 }, amountCents: 930, counterparty: "EXAMPLE CLOUD", foreignCents: 1000 }),
    ]);
    expect([foreign.without.answer, foreign.withThem.answer]).toEqual(["not-yet", "suggested"]);
  });

  it("give a line a person picked the reading that was found for it, and are asked once for all its receipts", async () => {
    const w = await readingWorld();
    book(w, "21.10.2026", "Example Cloud", "€9.30");
    const id = w.picture("Abroad", "Example Cloud\n20.10.2026\nTotal 10.00 USD\nVisa");
    w.picture("Other", BAKERY);
    const booked = { year: 2026, month: 10, day: 21 };
    const cloud = booking({ booked, amountCents: 930, counterparty: "EXAMPLE CLOUD", foreignCents: 1000 });
    const { withThem } = await answers(w, id, [cloud]);
    const [best] = withThem.lines;
    let asked = 0;
    const mac = await w.mac();
    const known = mac.known({ of: async () => (asked++, { bookings: [cloud], isWhole: true }) });
    const lines = await sheetLines(w);
    for (const receipt of await open(mac)) {
      const on = await known.readingOn(receipt, best!.line, lines, CONTEXT);
      if (receipt.entry.fileId === id) expect(on).toEqual({ reading: best!.reading, isTotalSure: true });
    }
    expect([best!.reading.amount, asked]).toEqual(["€9.30", 1]);
  });

  it("are read whatever receipts are open, so a suggestion stays when another receipt leaves the inbox", async () => {
    const w = await readingWorld();
    book(w, "20.10.2026", "Example Power", "€84.00");
    // Its own day is months before the payment.
    const id = w.picture("Bill", "Beispielwerke\nRechnung BW-70815\n25.06.2026\nSumme 84,00 EUR");
    w.picture("Other", BOOKS);
    const mac = await w.mac();
    const receipts = await open(mac);
    const asked: unknown[] = [];
    const paid = booking({
      booked: { year: 2026, month: 10, day: 20 },
      amountCents: 8400,
      counterparty: "BEISPIELWERKE GMBH",
      texts: ["Rechnung BW-70815"],
    });
    const known = mac.known({ of: async (years) => (asked.push(years), { bookings: [paid], isWhole: true }) });
    for (const receipt of receipts) await known.read(receipt);
    const lines = await sheetLines(w);
    const its = async (of: OpenReceipt[]) =>
      (await known.lines(of, lines, CONTEXT)).find((f) => f.receipt.entry.fileId === id)!;
    const withOther = await its(receipts);
    const alone = await its(receipts.filter((r) => r.entry.fileId === id));
    expect([withOther.lines[0]!.line.counterparty, withOther.lines[0]!.look.reference]).toEqual([
      "Example Power",
      true,
    ]);
    expect(alone).toEqual(withOther);
    expect(asked).toEqual([
      { first: 2026, last: 2026 },
      { first: 2026, last: 2026 },
    ]);
    expect(await mac.known({ of: () => Promise.reject(new Error("asked")) }).lines([], lines, CONTEXT)).toEqual([]);
  });

  it("that Drive didn't give may still tell more, except of a receipt that has its line", async () => {
    const w = await readingWorld();
    const [sure, waits] = [w.picture("Sure", BAKERY), w.picture("Waits", UNKNOWN_SHOP)];
    const mac = await w.mac();
    const receipts = await open(mac);
    for (const isWhole of [true, false]) {
      const known = mac.known({ of: async () => ({ bookings: [], isWhole }) });
      for (const receipt of receipts) await known.read(receipt);
      const found = await known.lines(receipts, await sheetLines(w), CONTEXT);
      expect(new Map(found.map((f) => [f.receipt.entry.fileId, f.mayChange]))).toEqual(
        new Map([
          [sure, false],
          [waits, !isWhole],
        ]),
      );
    }
  });

  it("never lend one payment's words to another of the same day and amount", async () => {
    const line = (vendor: string, place: number, over: Partial<SheetLine> = {}): SheetLine => ({
      subject: { type: "row", tab: OCTOBER, date: { year: 2026, month: 10, day: 8 }, cents: 300, place },
      vendor,
      booked: { year: 2026, month: 10, day: 8 },
      amountCents: 300,
      foreignCents: null,
      bought: null,
      counterparty: vendor,
      texts: [],
      filled: false,
      receipt: null,
      ...over,
    });
    const at = { booked: { year: 2026, month: 10, day: 8 }, amountCents: 300 };
    const time = (t: string) => ({ date: { year: 2026, month: 10, day: 7 }, time: t });
    const [trams, kiosk] = [
      booking({ ...at, counterparty: "XYV MUSTERSTADT", texts: ["Ticket 70001"], purchasedAt: time("08:00:00") }),
      booking({ ...at, counterparty: "KIOSK MITTE", texts: ["Bon 80002"], purchasedAt: time("09:00:00") }),
    ];
    const rules = [{ vendor: "Example Trams", match: "Xyv" }];
    const says = (lines: SheetLine[], bookings: BankBooking[]) =>
      withBank(lines, bookings, rules).map((l) => [l.counterparty, l.texts, l.bought?.time]);
    // By the rule's text and by the bank's name; a vendor neither has gets nothing.
    expect(says([line("Example Trams", 1), line("Kiosk  Mitte", 2), line("Typed", 3)], [kiosk, trams])).toEqual([
      ["XYV MUSTERSTADT", ["Ticket 70001"], "08:00:00"],
      ["KIOSK MITTE", ["Bon 80002"], "09:00:00"],
      ["Typed", [], undefined],
    ]);
    // Two of one vendor: what they agree on, unless the import record tells them apart.
    const later = { ...trams, texts: ["Ticket 70002"], purchasedAt: time("18:00:00") };
    expect(
      says([line("Example Trams", 1), line("Example Trams", 2, { bought: time("18:00:00") })], [trams, later]),
    ).toEqual([
      ["XYV MUSTERSTADT", [], undefined],
      ["XYV MUSTERSTADT", ["Ticket 70002"], "18:00:00"],
    ]);
    // Alone on both sides, the day and the amount tell; alone on one side, they don't.
    expect(says([line("Typed", 1)], [kiosk])).toEqual([["KIOSK MITTE", ["Bon 80002"], "09:00:00"]]);
    expect(says([line("Typed", 1)], [kiosk, trams])).toEqual([["Typed", [], undefined]]);
    expect(says([line("Typed", 1), line("Kiosk Mitte", 2)], [kiosk])).toEqual([
      ["Typed", [], undefined],
      ["KIOSK MITTE", ["Bon 80002"], "09:00:00"],
    ]);
  });
});

describe("a reading stored on the scan", () => {
  const stored = async (
    read: Partial<RawReading>,
    by: "admin" | "before" = "admin",
  ): Promise<{ mac: Mac; found: KnownReceipt }> => {
    const w = await readingWorld();
    const id = w.picture("Picture", GARAGE);
    const mac = await w.mac();
    const as: ReadBy = new Map([[id, by]]);
    await change(w, mac.store, { [id]: { read: { ...READING, ...read } } }, as);
    return { mac, found: (await judge(w, mac)).get(id)! };
  };

  it.each(["admin", "before"] as const)("is used in place of the text, when it is by: %s", async (by) => {
    const { mac, found } = await stored({}, by);
    expect([found.answer, found.text.ok && found.text.from]).toEqual(["suggested", "stored"]);
    expect([found.lines[0]!.line.vendor, found.lines[0]!.reading]).toEqual(["Example Bakery", READING]);
    expect(mac.reader.asked).toEqual([]);
  });

  it("says cash, or a personal card, and then there is no line to look for", async () => {
    expect((await stored({ paidBy: "cash" })).found).toMatchObject({ answer: "cash", lines: [] });
    expect((await stored({ card: "0007" })).found).toMatchObject({ answer: "personal-card", lines: [] });
  });

  it("of a vendor called Bar isn't taken for cash", async () => {
    for (const paidBy of ["card", "transfer"] as const)
      expect((await stored({ vendor: "Bar", paidBy })).found.answer).not.toBe("cash");
  });

  it("that says it can't be read is taken at its word", async () => {
    const w = await readingWorld();
    const id = w.picture("Picture", GARAGE);
    const mac = await w.mac();
    await change(w, mac.store, { [id]: { read: { unreadable: "Too pale to read" } } }, new Map([[id, "admin"]]));
    expect((await judge(w, mac)).get(id)).toMatchObject({
      answer: null,
      text: { ok: false, why: "said", message: "Too pale to read" },
    });
    expect(mac.reader.asked).toEqual([]);
  });
});

it("a load's own entries stay as they were", async () => {
  const w = await readingWorld();
  w.picture("Picture", BAKERY);
  const mac = await w.mac();
  const scans: LoadedScans = await mac.store.load();
  const before = structuredClone(scans.manifest);
  const known = mac.known();
  const receipts = openReceipts(scans.manifest);
  await known.read(receipts[0]!);
  await known.lines(receipts, await sheetLines(w), CONTEXT);
  expect(scans.manifest).toEqual(before);
});
