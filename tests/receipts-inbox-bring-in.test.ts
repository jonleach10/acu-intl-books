// Bringing in receipts as the steps of a run, on the fakes and through the write path: from email, from every open year's
// inbox, onto the needs-attention list, and the emails labelled that are done with. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell, headerRow, sheetRow } from "../src/sandbox/fakes/sheets";
import { monthFolderPath } from "../src/shared/config";
import { AuthError } from "../src/shared/google-errors";
import { ITEM_COLUMNS, ITEMS_TAB } from "../src/shared/items/line";
import { NoItemsTab } from "../src/shared/items/store";
import { PlainError } from "../src/shared/plain-error";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { howItEnded, LOCK_LOST_AT_END, NO_INBOX } from "../src/tools/receipts-inbox/bring-in";
import { DISCARDED_LABEL, FILED_LABEL } from "../src/tools/receipts-inbox/label-email";
import { changesTo, contentMark, lineMark, NOTHING_STORED } from "../src/tools/receipts-inbox/stored-scan";
import {
  BAKERY,
  BOOKS,
  bringIn,
  bringInWorld,
  type BringInWorld,
  decide,
  DECEMBER,
  email,
  fileOn,
  FLORIST,
  fromEmail,
  GARAGE,
  inboxPath,
  JANUARY,
  OCTOBER,
  onList,
  receiptText,
  rowsOf,
  scan,
  TEST,
  untouched,
  writesOf,
} from "./helpers/bring-in-world";

const UNSURE = "Unsure Match";
const NO_ROW = "Receipt With No Row";
const EMAIL_LABEL = "To process";
/** What most invoices print: a bank identifier, or a long number. */
const NUMBERS = ["IBAN DE00123456781234567890", "Kd-Nr 987654321098"];
const labelled = ({ fakes }: BringInWorld, label: string): string[] => fakes.gmail.labels.get(label) ?? [];
const names = ({ events }: Awaited<ReturnType<typeof bringIn>>): string[] =>
  events.flatMap((e) => (e.type === "step" ? [e.name] : []));

describe("a run", () => {
  it("gets the emails, reads all that is new, puts it on the list and labels the emails that are done with", async () => {
    const w = await bringInWorld();
    const waiting = scan(w, "Scan 1.pdf", BAKERY);
    email(w, "aa01", BOOKS, FLORIST);
    const first = await bringIn(w);
    const [books, florist] = [fromEmail(w, "aa01"), fromEmail(w, "aa01", 2)];
    expect(first.outcome).toBe("finished");
    expect(names(first)).toEqual(["Getting receipts from email", "Reading new scans", "Labelling emails"]);
    expect(await onList(w)).toEqual({
      [waiting]: `${UNSURE}, ${OCTOBER} 05.10.2026`,
      [books]: `${UNSURE}, ${OCTOBER} 06.10.2026`,
      [florist]: NO_ROW,
    });
    expect(first.said).toEqual([
      "2 receipts came in from 1 email",
      "3 receipts read",
      "2 with a bank line",
      "1 to look at",
    ]);
    expect(first.message).toBe(
      "Finished. 3 new receipts came in. 3 receipts are on your list, 2 of them with a bank line.",
    );
    expect(first.counts).toEqual({ emailed: 2, read: 3, withLine: 2, toLookAt: 1, added: 3 });
    // Nothing is decided yet, so the email waits.
    expect(labelled(w, EMAIL_LABEL)).toEqual(["aa01"]);

    // The admin files one and sets the other aside; the next run labels the email.
    fileOn(w, books, 2);
    decide(w, florist, { discarded: "Private" });
    const second = await bringIn(w);
    expect(second.said).toEqual([
      "No new receipts in email",
      "1 receipt read",
      "1 with a bank line",
      "1 email labelled",
    ]);
    expect(second.counts).toMatchObject({ added: 0, labelled: 1 });
    expect([labelled(w, EMAIL_LABEL), labelled(w, FILED_LABEL)]).toEqual([[], ["aa01"]]);
    expect(await onList(w)).toEqual({ [waiting]: `${UNSURE}, ${OCTOBER} 05.10.2026` });
    expect((await rowsOf(w, second.runId)).map((r) => r.Kind)).toContain("label");
  });

  it("files nothing, moves nothing and stores nothing on a file", async () => {
    const w = await bringInWorld();
    scan(w, "Scan 1.pdf", BAKERY);
    email(w, "aa01", BOOKS);
    const before = untouched(w);
    await bringIn(w);
    const came = w.fakes.drive.files.filter((f) => f.appProperties.gmailMessageId !== undefined);
    const log = w.fakes.drive.files.filter((f) => f.name.startsWith("Log "));
    expect(came.map((f) => f.properties)).toEqual([{}]);
    expect(
      untouched(
        w,
        [...came, ...log].map((f) => f.id),
      ),
    ).toBe(before);
    expect([w.fakes.drive.moves, w.fakes.drive.propertyWrites]).toEqual([[], []]);
  });

  it("with nothing new uploads nothing, writes no line, changes no label and reads no text again", async () => {
    const w = await bringInWorld();
    scan(w, "Scan 1.pdf", BAKERY);
    email(w, "aa01", BOOKS);
    email(w, "aa02", GARAGE);
    await bringIn(w);
    decide(w, fromEmail(w, "aa02"), { discarded: "Private" });
    await bringIn(w);
    expect(labelled(w, DISCARDED_LABEL)).toEqual(["aa02"]);

    const [before, list, asked] = [writesOf(w), await onList(w), w.asked.length];
    const again = await bringIn(w);
    expect(writesOf(w)).toEqual(before);
    expect(await onList(w)).toEqual(list);
    expect(w.asked).toHaveLength(asked);
    expect(await rowsOf(w, again.runId)).toEqual([]);
    expect(again.message).toBe(
      "Finished. Nothing new came in. 2 receipts are on your list, 2 of them with a bank line.",
    );
  });

  it("reads and fetches none again that holds a bank identifier, and tries one again that the Mac failed at", async () => {
    const w = await bringInWorld();
    scan(w, "Scan 1.pdf", `${BAKERY}\n${NUMBERS[0]!}`);
    scan(w, "Scan 2.pdf", `${BOOKS}\n${NUMBERS[1]!}`);
    scan(w, "Failed.pdf", { ok: false, why: "timed-out" });
    const { drive } = w.fakes;
    const download = drive.download.bind(drive);
    let fetched = 0;
    drive.download = (...args) => {
      fetched++;
      return download(...args);
    };
    await bringIn(w);
    expect([w.asked.length, fetched]).toEqual([3, 3]);

    const [before, list] = [writesOf(w), await onList(w)];
    const again = await bringIn(w);
    expect(w.asked.slice(3)).toEqual([expect.stringContaining("Failed.pdf")]);
    expect(fetched).toBe(3);
    expect([writesOf(w), await onList(w)]).toEqual([before, list]);
    expect(again.said.slice(1)).toEqual(["2 receipts read", "2 with a bank line", "1 receipt couldn't be read"]);
  });

  it("brings back none that was set aside, and gives an equal file that comes in later no item", async () => {
    const w = await bringInWorld();
    const aside = (name: string) => [...inboxPath(w).slice(0, -1), name];
    const kept = scan(w, "Kept.pdf", BAKERY);
    scan(w, "One.pdf", FLORIST, {
      path: aside("Not business"),
      decisions: { discarded: "Not a receipt" },
      content: "1",
    });
    const card = { personalCard: "1111" };
    scan(w, "Two.pdf", GARAGE, { path: aside(w.program.personalCardsFolder), decisions: card, content: "2" });
    const copy = { duplicateOf: kept };
    scan(w, "Three.pdf", BOOKS, { path: aside(w.program.duplicatesFolder), decisions: copy, content: "3" });
    for (const [says, content] of [
      [FLORIST, "1"],
      [GARAGE, "2"],
      [BOOKS, "3"],
    ] as const)
      scan(w, `Again ${content}.pdf`, says, { content });
    await bringIn(w);
    expect(Object.keys(await onList(w))).toEqual([kept]);
  });

  it("says that an item stays when somebody typed in its line", async () => {
    const w = await bringInWorld();
    const [one, two] = [scan(w, "Scan 1.pdf", BAKERY), scan(w, "Scan 2.pdf", BOOKS)];
    await bringIn(w);
    const grid = w.fakes.sheet(w.tool.id).tab(ITEMS_TAB).grid;
    const how = ITEM_COLUMNS.indexOf("How");
    const type = (row: number) => (grid[row]![how] = { ...grid[row]![how]!, text: "Mine" });
    type(1);
    for (const id of [one, two]) decide(w, id, { discarded: "Private" });
    expect((await bringIn(w)).said).toContain(
      "1 item stays as it is: Its line was changed by hand on the Needs attention tab",
    );
    const b = await bringInWorld();
    const ids = [scan(b, "Scan 1.pdf", BAKERY), scan(b, "Scan 2.pdf", BOOKS)];
    await bringIn(b);
    const lines = b.fakes.sheet(b.tool.id).tab(ITEMS_TAB).grid;
    for (const row of [1, 2]) lines[row]![how] = { ...lines[row]![how]!, text: "Mine" };
    for (const id of ids) decide(b, id, { discarded: "Private" });
    expect((await bringIn(b)).said).toContain(
      "2 items stay as they are: Their lines were changed by hand on the Needs attention tab",
    );
  });
});

describe("two open years", () => {
  const NOW = "2027-01-06T09:00:00.000Z";
  const TRAMS = receiptText("Example Trams", "29.12.2026", "3,00");
  const NEW_FLORIST = receiptText("Example Florist", "02.01.2027", "47,11");

  it("puts receipts from both inboxes on the list, each with its line in either year's sheet", async () => {
    const w = await bringInWorld({ years: [2026, 2027], now: NOW });
    const inOld = scan(w, "December.pdf", TRAMS, { year: 2026 });
    const inNew = scan(w, "January.pdf", NEW_FLORIST, { year: 2027 });
    const lateInOld = scan(w, "Late.pdf", receiptText("Example Shop", "05.01.2027", "9,99"), { year: 2026 });
    const oldInNew = scan(w, "Found.pdf", BAKERY, { year: 2027 });
    email(w, "aa01", BOOKS);
    await bringIn(w);
    const [mailed] = w.fakes.drive.uploads;
    expect(mailed!.folderId).toBe(w.fakes.drive.addPath(inboxPath(w, 2027)));
    expect(await onList(w)).toEqual({
      [inOld]: `${UNSURE}, ${DECEMBER} 30.12.2026`,
      [inNew]: `${UNSURE}, ${JANUARY} 04.01.2027`,
      [lateInOld]: NO_ROW,
      [oldInNew]: `${UNSURE}, ${OCTOBER} 05.10.2026`,
      [fromEmail(w, "aa01")]: `${UNSURE}, ${OCTOBER} 06.10.2026`,
    });
  });

  it.each([2026, 2027])(
    "has equal files of both inboxes on the list once, the one that came in first, here %s's, and none once it is filed",
    async (year) => {
      const w = await bringInWorld({ years: [2026, 2027], now: NOW });
      const other = year === 2026 ? 2027 : 2026;
      const second = scan(w, "Two.pdf", BAKERY, { year: other, content: "x" });
      const first = scan(w, "One.pdf", BAKERY, { year, content: "x" });
      const cameIn = (id: string, time: string): void => {
        w.fakes.drive.files.find((f) => f.id === id)!.createdTime = time;
      };
      cameIn(first, "2027-01-02T09:00:00.000Z");
      cameIn(second, "2027-01-03T09:00:00.000Z");
      const LEFT_OUT = "1 receipt left out: The same file as another receipt";
      expect((await bringIn(w)).said).toContain(LEFT_OUT);
      expect(await onList(w)).toEqual({ [first]: `${UNSURE}, ${OCTOBER} 05.10.2026` });

      fileOn(w, first, 1);
      expect((await bringIn(w)).said).toContain(LEFT_OUT);
      expect(await onList(w)).toEqual({});
    },
  );

  it.each([2026, 2027])(
    "leaves alone what was set aside, %i's and an emailed one, and their equal files, also in a run that is stopped",
    async (year) => {
      const w = await bringInWorld({ years: [2026, 2027], now: NOW });
      const { drive } = w.fakes;
      email(w, "aa01", FLORIST);
      await bringIn(w);
      // The click that set this one aside stopped before its item closed. It came into the newest year's inbox.
      const mailed = fromEmail(w, "aa01");
      const folder = drive.addPath([...inboxPath(w, 2027).slice(0, -1), "Not business"]);
      Object.assign(
        drive.files.find((f) => f.id === mailed)!,
        { folderId: folder, parents: [folder] },
      );
      decide(w, mailed, { discarded: "Not a receipt" });

      const aside = (name: string) => [...inboxPath(w, year).slice(0, -1), name];
      const kept = scan(w, "Kept.pdf", BAKERY, { year });
      const { duplicatesFolder, personalCardsFolder } = w.program;
      const [private_, copied] = [receiptText("A", "01.11.2026", "1,11"), receiptText("B", "02.11.2026", "2,22")];
      const card = { personalCard: "1111" };
      scan(w, "One.pdf", private_, { path: aside(personalCardsFolder), decisions: card, content: "1" });
      const copy = { duplicateOf: kept };
      scan(w, "Two.pdf", copied, { path: aside(duplicatesFolder), decisions: copy, content: "2" });
      // In 2026's folders from here on, whichever year's inbox it came from.
      fileOn(w, kept, 1);
      const other = year === 2026 ? 2027 : 2026;
      scan(w, "One again.pdf", private_, { year: other, content: "1" });
      scan(w, "Two again.pdf", copied, { year: other, content: "2" });
      const fresh = [
        scan(w, "December.pdf", TRAMS, { year: 2026 }),
        scan(w, "January.pdf", NEW_FLORIST, { year: 2027 }),
      ];

      const stopped = await bringIn(w, { stopAt: 1 });
      expect(stopped.message).toBe("Stopped in step 2 of 3. What it did is kept.");
      expect(stopped.said).toContain("2 receipts left out: The same file as another receipt");
      const listed = Object.keys(await onList(w));
      expect([listed.length, fresh.includes(listed[0]!)]).toEqual([1, true]);
      await bringIn(w);
      expect(Object.keys(await onList(w)).sort()).toEqual([...fresh].sort());
      // The emailed one was read as it came in, and only the two new ones since.
      expect([w.asked.length, drive.uploads.length]).toEqual([3, 1]);
      expect(labelled(w, DISCARDED_LABEL)).toEqual(["aa01"]);
    },
  );

  it("uploads to the newest year that has an inbox", async () => {
    const w = await bringInWorld({ years: [2026, 2027], now: NOW });
    const { folders } = w.fakes.drive;
    const newest = w.fakes.drive.addPath(inboxPath(w, 2027));
    folders.splice(
      folders.findIndex((f) => f.id === newest),
      1,
    );
    email(w, "aa01", BOOKS);
    await bringIn(w);
    expect(w.fakes.drive.uploads.map((u) => u.folderId)).toEqual([w.fakes.drive.addPath(inboxPath(w, 2026))]);
  });

  it("keeps two files of one name apart, also when one is a page of a receipt", async () => {
    const w = await bringInWorld({ years: [2026, 2027], now: NOW });
    const first = scan(w, "Scan.pdf", "Example Bakery\n05.10.2026", { year: 2026, decisions: { pages: 2 } });
    scan(w, "Page.pdf", "Summe 14,00 EUR\nKartenzahlung", {
      year: 2026,
      decisions: { partOf: { fileId: first, place: 2 } },
    });
    const scanOfNew = scan(w, "Scan.pdf", NEW_FLORIST, { year: 2027 });
    const pageOfNew = scan(w, "Page.pdf", BOOKS, { year: 2027 });
    await bringIn(w);
    expect(await onList(w)).toEqual({
      [first]: `${UNSURE}, ${OCTOBER} 05.10.2026`,
      [scanOfNew]: `${UNSURE}, ${JANUARY} 04.01.2027`,
      [pageOfNew]: `${UNSURE}, ${OCTOBER} 06.10.2026`,
    });
  });

  it("offers a receipt of either year no line the admin said it isn't on", async () => {
    const w = await bringInWorld({ years: [2026, 2027], now: NOW });
    const december = { type: "row" as const, tab: DECEMBER, date: { year: 2026, month: 12, day: 30 }, cents: 300 };
    const january = { type: "row" as const, tab: JANUARY, date: { year: 2027, month: 1, day: 4 }, cents: 4711 };
    const notOn = (line: typeof december) => ({ notLines: [lineMark({ ...line, place: 1 })] });
    const inOld = scan(w, "December.pdf", TRAMS, { year: 2026, decisions: notOn(december) });
    const inNew = scan(w, "January.pdf", NEW_FLORIST, { year: 2027, decisions: notOn(january) });
    await bringIn(w);
    expect(await onList(w)).toEqual({ [inOld]: NO_ROW, [inNew]: NO_ROW });
  });

  it("counts both inboxes' receipts as one, and a Stop in either leaves the rest to the next run", async () => {
    for (const stopAt of [1, 2, 3]) {
      const w = await bringInWorld({ years: [2026, 2027], now: NOW });
      const ids = [
        scan(w, "Scan 1.pdf", TRAMS, { year: 2026 }),
        scan(w, "Scan 2.pdf", BAKERY, { year: 2026 }),
        scan(w, "Scan 1.pdf", NEW_FLORIST, { year: 2027 }),
        scan(w, "Scan 2.pdf", BOOKS, { year: 2027 }),
      ];
      const count = ({ events }: Awaited<ReturnType<typeof bringIn>>) =>
        events.flatMap((e) => (e.type === "progress" ? [`${e.n} of ${e.of}`] : []));
      const stopped = await bringIn(w, { stopAt });
      expect(stopped.message).toBe("Stopped in step 2 of 3. What it did is kept.");
      expect(count(stopped)).toEqual(["1 of 4", "2 of 4", "3 of 4"].slice(0, stopAt));
      expect(Object.keys(await onList(w))).toHaveLength(stopAt);

      const next = await bringIn(w);
      expect(count(next)).toEqual(Array.from({ length: 4 - stopAt }, (_, i) => `${i + 1} of ${4 - stopAt}`));
      expect(w.asked).toHaveLength(4);
      expect(await onList(w)).toEqual({
        [ids[0]!]: `${UNSURE}, ${DECEMBER} 30.12.2026`,
        [ids[1]!]: `${UNSURE}, ${OCTOBER} 05.10.2026`,
        [ids[2]!]: `${UNSURE}, ${JANUARY} 04.01.2027`,
        [ids[3]!]: `${UNSURE}, ${OCTOBER} 06.10.2026`,
      });
    }
  });

  it("takes the year of a sheet that nothing names one for from its newest month tab", async () => {
    const w = await bringInWorld({ now: NOW });
    w.financeSheets[0]!.year = null;
    const id = scan(w, "Scan 1.pdf", BAKERY, { year: 2026 });
    await bringIn(w);
    expect(Object.keys(await onList(w))).toEqual([id]);
  });
});

describe("what a receipt's page goes by too", () => {
  it("is the tool spreadsheet's import record, once it is there", async () => {
    const w = await bringInWorld();
    const october = w.fakes.sheet("demo-finance-2026").tab(OCTOBER).grid;
    october.push(sheetRow({ date: "06.10.2026", vendor: "Example Bakery", amount: "€14.00" }));
    const id = scan(w, "Scan 1.pdf", receiptText("Example Bakery", "04.10.2026", "14,00"));
    await bringIn(w);
    expect(await onList(w)).toEqual({ [id]: `${UNSURE}, ${OCTOBER} 05.10.2026, ${OCTOBER} 06.10.2026` });

    // The card was used on the receipt's day for the second line alone.
    const lines = [
      ["05.10.2026", "03.10.2026 08:00:00"],
      ["06.10.2026", "04.10.2026 09:42:10"],
    ].map(([date, purchased]) =>
      ["print", date!, "", "Example Bakery", OCTOBER, "2026-11-01T09:00:00.000Z", "a.csv", purchased!].map((text, i) =>
        i === 2 ? cell("€-14.00", -14) : cell(text),
      ),
    );
    await w.fakes.sheet(w.tool.id).addTab(LEDGER_TAB, [headerRow([...LEDGER_HEADER]), ...lines]);
    await bringIn(w);
    expect(await onList(w)).toEqual({ [id]: `${UNSURE}, ${OCTOBER} 06.10.2026` });
  });

  it("is its own text, when its reading was made for a bank line it isn't on", async () => {
    const w = await bringInWorld({ years: [2026, 2027], now: "2027-01-06T09:00:00.000Z" });
    const id = scan(w, "Scan 1.pdf", BAKERY, { year: 2027 });
    const file = w.fakes.drive.files.find((f) => f.id === id)!;
    const garage = { vendor: "Example Garage", date: "07.10.2026", amount: "€30.00" };
    const read = { ...garage, kind: "receipt", paidBy: "card" } as const;
    const reading = { read, by: "line", content: contentMark(file.md5Checksum!) };
    file.properties = changesTo({ ...NOTHING_STORED, is: "scan", reading }, {});
    await bringIn(w);
    expect(await onList(w)).toEqual({ [id]: `${UNSURE}, ${OCTOBER} 05.10.2026` });
  });
});

describe("a receipt that has a reading of its own and a line that somebody named for it", () => {
  it("is on the list, since no step after this one files it", async () => {
    const w = await bringInWorld();
    const id = scan(w, "Scan 1.pdf", BAKERY);
    const file = w.fakes.drive.files.find((f) => f.id === id)!;
    const bakery = { vendor: "Example Bakery", date: "05.10.2026", amount: "€14.00" };
    const read = { ...bakery, kind: "receipt", paidBy: "card" } as const;
    const reading = { read, by: "before", content: contentMark(file.md5Checksum!) };
    const date = { year: 2026, month: 10, day: 5 };
    const target = { type: "row", tab: OCTOBER, date, cents: 1400, place: 1 } as const;
    file.properties = changesTo({ ...NOTHING_STORED, is: "scan", reading, decisions: { target } }, {});
    const { said, counts } = await bringIn(w);
    expect(await onList(w)).toEqual({ [id]: `${UNSURE}, ${OCTOBER} 05.10.2026` });
    expect(said).toEqual(["No new receipts in email", "1 receipt read", "1 with a bank line"]);
    expect(counts).toMatchObject({ added: 1 });
  });
});

describe("an older file, equal to one on the list, that came into the inbox", () => {
  it("takes its place, and wherever the run breaks off, one of the two is on the list", async () => {
    let isDone = false;
    for (let n = 0; !isDone; n++) {
      const w = await bringInWorld();
      const listed = scan(w, "Twice.pdf", BAKERY, { content: "x" });
      await bringIn(w);
      const older = scan(w, "Twice.pdf", BAKERY, { content: "x" });
      w.fakes.drive.files.find((f) => f.id === older)!.createdTime = "2026-01-02T09:00:00.000Z";
      const count = () => Object.values(writesOf(w)).reduce((sum, one) => sum + one, 0);
      const before = count();
      await bringIn(w, { lockLost: () => count() - before >= n });
      isDone = count() - before < n;
      expect(Object.keys(await onList(w)).filter((id) => id === listed || id === older)).not.toEqual([]);
      await bringIn(w);
      expect(Object.keys(await onList(w))).toEqual([older]);
    }
  });
});

describe("a year the run doesn't read", () => {
  /** The app has one finance sheet, and from January it is the new year's. */
  async function sheetChanges(w: BringInWorld): Promise<void> {
    w.fakes.drive.addPath(inboxPath(w, 2027));
    await w.fakes
      .sheet("demo-finance-2027")
      .addMonth(JANUARY, [sheetRow({ date: "04.01.2027", vendor: "Example Florist", amount: "€47.11" })]);
    w.financeSheets = [{ year: 2027, target: { id: "demo-finance-2027", isProduction: false, label: "2027" } }];
  }

  it("keeps the items of the receipts that wait in its inbox", async () => {
    const w = await bringInWorld({ now: "2027-01-06T09:00:00.000Z" });
    const waits = scan(w, "December.pdf", BAKERY, { year: 2026 });
    await bringIn(w);
    const before = await onList(w);
    expect(Object.keys(before)).toEqual([waits]);
    await sheetChanges(w);
    await bringIn(w);
    expect(await onList(w)).toEqual(before);
  });

  it("doesn't bring in again an email whose documents are in it, or label it", async () => {
    const w = await bringInWorld({ now: "2027-01-06T09:00:00.000Z" });
    email(w, "aa01", BAKERY, BOOKS);
    await bringIn(w);
    const [before, list] = [writesOf(w), await onList(w)];
    decide(w, fromEmail(w, "aa01"), { discarded: "Private" });
    await sheetChanges(w);
    await bringIn(w);
    expect([writesOf(w).uploads, writesOf(w).labels]).toEqual([before.uploads, before.labels]);
    expect(await onList(w)).toEqual(list);
  });

  it("still closes the item of a receipt that left the inbox for no inbox", async () => {
    const w = await bringInWorld();
    const id = scan(w, "Scan 1.pdf", BAKERY);
    await bringIn(w);
    w.fakes.drive.files = w.fakes.drive.files.filter((f) => f.id !== id);
    await bringIn(w);
    expect(await onList(w)).toEqual({});
  });
});

describe("an email that isn't whole in Drive", () => {
  /** Two documents, of which the first is in Drive and set aside, and the second can't go up. */
  async function halfThere(): Promise<BringInWorld> {
    const w = await bringInWorld();
    email(w, "aa01", BAKERY, BOOKS);
    scan(w, "Bill 1.pdf", BAKERY, {
      tags: { gmailMessageId: "aa01", part: "1" },
      decisions: { discarded: "Private" },
    });
    return w;
  }

  it("keeps its labels, whatever became of the documents that are there, and gets the rest next time", async () => {
    const w = await halfThere();
    // It was labelled before, by hand, and is still in the Inbox.
    w.fakes.gmail.labels.set(FILED_LABEL, ["aa01"]);
    const { drive } = w.fakes;
    const upload = drive.upload.bind(drive);
    drive.upload = async () => Promise.reject(new Error("Drive is down"));
    const failed = await bringIn(w);
    expect(failed.outcome).toBe("finished");
    expect(failed.said[0]).toBe("1 email not brought in whole: The next run tries again");
    expect(w.fakes.gmail.modified).toEqual([]);
    // That line said it.
    expect(failed.counts).not.toHaveProperty("heldBack");

    drive.upload = upload;
    const next = await bringIn(w);
    expect(next.said[0]).toBe("1 receipt came in from 1 email");
    expect(Object.keys(await onList(w))).toEqual([fromEmail(w, "aa01", 2)]);
    expect(labelled(w, EMAIL_LABEL)).toEqual(["aa01"]);
  });

  it("counts the document that came, though its other one failed", async () => {
    const w = await bringInWorld();
    email(w, "aa01", BAKERY, BOOKS);
    w.fakes.gmail.messages.get("aa01")!.attachments.a2 = "";
    const { said, counts } = await bringIn(w);
    expect(said.slice(0, 2)).toEqual([
      "1 receipt came in from 1 email",
      "1 email not brought in whole: The next run tries again",
    ]);
    expect(counts).toMatchObject({ emailed: 1, added: 1 });
    expect(Object.keys(await onList(w))).toEqual([fromEmail(w, "aa01")]);
  });
});

/** A document of an email that went into a month folder by hand, or whose link somebody took off the sheet: no line has it. */
function inMonthFolder(w: BringInWorld, id: string, part: number): void {
  const file = w.fakes.drive.files.find((f) => f.id === fromEmail(w, id, part))!;
  const month = w.fakes.drive.addPath(monthFolderPath(w.program, w.target, 2026, 10));
  Object.assign(file, { folderId: month, parents: [month] });
}

describe("an email with a document the load can't place", () => {
  it("keeps its labels, whatever became of the others, and the run says why", async () => {
    const w = await bringInWorld();
    email(w, "aa01", BAKERY, BOOKS);
    email(w, "aa02", GARAGE);
    await bringIn(w);
    decide(w, fromEmail(w, "aa01"), { discarded: "Private" });
    inMonthFolder(w, "aa01", 2);
    const one = await bringIn(w);
    expect([labelled(w, EMAIL_LABEL), labelled(w, DISCARDED_LABEL)]).toEqual([["aa01", "aa02"], []]);
    expect(one.said.at(-1)).toBe("1 email keeps its label: The app can't tell what became of one of its documents");
    expect(one.counts).toMatchObject({ heldBack: 1 });

    inMonthFolder(w, "aa02", 1);
    const two = await bringIn(w);
    expect(two.said.at(-1)).toBe("2 emails keep their label: The app can't tell what became of one of their documents");
    expect(w.fakes.gmail.modified).toEqual([]);
  });

  it("isn't told while Drive is slow to list what just came in", async () => {
    const w = await bringInWorld();
    email(w, "aa01", BAKERY);
    const { drive } = w.fakes;
    const listFiles = drive.listFiles.bind(drive);
    drive.listFiles = async (id) => (await listFiles(id)).filter((f) => f.appProperties.gmailMessageId === undefined);
    const { said, counts } = await bringIn(w);
    expect(said).toEqual(["1 receipt came in from 1 email", "0 receipts read"]);
    expect(counts).not.toHaveProperty("heldBack");
  });
});

describe("an email that was done with before", () => {
  it("keeps the labels it has, though the receipt that was filed lost its link since", async () => {
    const w = await bringInWorld();
    email(w, "aa01", BAKERY, BOOKS);
    await bringIn(w);
    fileOn(w, fromEmail(w, "aa01"), 1);
    decide(w, fromEmail(w, "aa01", 2), { discarded: "Private" });
    await bringIn(w);
    expect([labelled(w, EMAIL_LABEL), labelled(w, FILED_LABEL)]).toEqual([[], ["aa01"]]);

    // Somebody clears the Receipt cell, so only the one set aside is known.
    const { grid } = w.fakes.sheet(w.financeSheets[0]!.target.id).tab(OCTOBER);
    grid[1]![5] = cell("");
    w.fakes.gmail.modified.length = 0;
    const { said } = await bringIn(w);
    expect(w.fakes.gmail.modified).toEqual([]);
    expect([labelled(w, FILED_LABEL), labelled(w, DISCARDED_LABEL)]).toEqual([["aa01"], []]);
    expect(said.filter((line) => line.includes("label"))).toEqual([]);
  });

  it("is left in the Inbox when the run knows nothing else of it", async () => {
    const w = await bringInWorld();
    w.fakes.gmail.labels.set(FILED_LABEL, ["aa09"]);
    w.fakes.gmail.inbox.add("aa09");
    await bringIn(w);
    expect(w.fakes.gmail.modified).toEqual([]);
    expect(w.fakes.gmail.inbox.has("aa09")).toBe(true);
  });
});

describe("an email that fails", () => {
  it("doesn't stop the others, or the reading", async () => {
    const w = await bringInWorld();
    const id = scan(w, "Scan 1.pdf", BAKERY);
    email(w, "aa01", BOOKS);
    email(w, "aa02", GARAGE);
    w.fakes.gmail.failMessage = "aa01";
    const { said, outcome } = await bringIn(w);
    expect(outcome).toBe("finished");
    expect(said.slice(0, 2)).toEqual([
      "1 receipt came in from 1 email",
      "1 email not brought in whole: The next run tries again",
    ]);
    expect(Object.keys(await onList(w)).sort()).toEqual([id, fromEmail(w, "aa02")].sort());
  });

  it("whose labels can't be changed is told, and the others are labelled", async () => {
    const w = await bringInWorld();
    for (const [id, text] of [
      ["aa01", BOOKS],
      ["aa02", GARAGE],
    ] as const)
      email(w, id, text);
    await bringIn(w);
    for (const id of ["aa01", "aa02"]) decide(w, fromEmail(w, id), { discarded: "Private" });
    const { gmail } = w.fakes;
    const modify = gmail.modifyLabels.bind(gmail);
    gmail.modifyLabels = async (id, change) => {
      if (id === "aa01") throw new Error("Gmail is down");
      return modify(id, change);
    };
    const { said, outcome, counts } = await bringIn(w);
    expect([outcome, counts.labelled]).toEqual(["finished", 1]);
    expect(said.slice(-2)).toEqual(["1 email labelled", "1 email not labelled: The next run tries again"]);
  });

  it("ends the run when Google refuses the sign-in, in either email step", async () => {
    const refused = async () => Promise.reject(new AuthError("Sign in again"));
    const w = await bringInWorld();
    email(w, "aa01", BOOKS);
    const { gmail } = w.fakes;
    const { getMessage } = gmail;
    gmail.getMessage = refused;
    expect(await bringIn(w)).toMatchObject({ outcome: "failed", counts: {} });
    expect(w.asked).toEqual([]);
    gmail.getMessage = getMessage;
    await bringIn(w);
    decide(w, fromEmail(w, "aa01"), { discarded: "Private" });
    gmail.modifyLabels = refused;
    const last = await bringIn(w);
    expect([last.outcome, names(last).length]).toEqual(["failed", 3]);
  });
});

describe("without a label, or without Gmail", () => {
  it("looks at no email when Gmail hasn't the label, reads the scans and changes no label", async () => {
    const w = await bringInWorld({ program: { emailLabel: "Receipts" } });
    const id = scan(w, "Scan 1.pdf", BAKERY);
    w.fakes.gmail.labels.delete("Receipts");
    w.fakes.gmail.labels.set(FILED_LABEL, ["aa09"]);
    w.fakes.gmail.inbox.add("aa09");
    const { said, outcome } = await bringIn(w);
    expect(outcome).toBe("finished");
    expect(said).toEqual([
      'Gmail has no label called "Receipts", so no email was looked at',
      "1 receipt read",
      "1 with a bank line",
    ]);
    expect(Object.keys(await onList(w))).toEqual([id]);
    expect(w.fakes.gmail.modified).toEqual([]);
  });

  it("takes off the label that Settings name", async () => {
    const w = await bringInWorld({ program: { emailLabel: "Receipts" } });
    w.fakes.gmail.labels.set(EMAIL_LABEL, ["aa01"]);
    email(w, "aa01", BOOKS);
    await bringIn(w);
    decide(w, fromEmail(w, "aa01"), { discarded: "Private" });
    await bringIn(w);
    expect([labelled(w, "Receipts"), labelled(w, EMAIL_LABEL)]).toEqual([[], ["aa01"]]);
  });

  it("leaves both email steps out in My Drive mode, whose account has no Gmail", async () => {
    const w = await bringInWorld({ target: TEST, program: { myDriveFolderName: "Demo finances" } });
    const id = scan(w, "Scan 1.pdf", BAKERY);
    const ran = await bringIn(w, { ports: { openGmail: () => Promise.reject(new Error("No Gmail here")) } });
    expect([ran.outcome, names(ran)]).toEqual(["finished", ["Reading new scans"]]);
    expect(Object.keys(await onList(w))).toEqual([id]);
  });
});

describe("on the test copy", () => {
  it("uploads no email and changes no label, and says what it would do", async () => {
    const w = await bringInWorld({ target: TEST });
    const id = scan(w, "Scan 1.pdf", BAKERY);
    scan(w, "Bill 1.pdf", GARAGE, { tags: { gmailMessageId: "aa03", part: "1" }, decisions: { discarded: "Private" } });
    email(w, "aa01", BOOKS, FLORIST);
    email(w, "aa02", BOOKS);
    email(w, "aa03", GARAGE);
    const { said, counts } = await bringIn(w);
    expect(said).toEqual([
      "Would bring in 3 receipts from 2 emails",
      "1 receipt read",
      "1 with a bank line",
      "Would label 1 email",
    ]);
    expect(counts).toEqual({ read: 1, withLine: 1, added: 1 });
    expect([w.fakes.drive.uploads, w.fakes.gmail.modified, w.fakes.gmail.created]).toEqual([[], [], []]);
    expect([w.fakes.gmail.fetched, w.fakes.print.calls]).toEqual([[], []]);
    expect(Object.keys(await onList(w))).toEqual([id]);
  });
});

/** A world where every kind of write is due: two emails to bring in, items to add, replace and close, two emails to label. */
async function busyWorld(): Promise<BringInWorld> {
  const w = await bringInWorld();
  email(w, "aa01", BAKERY);
  email(w, "aa02", receiptText("Example Shop", "11.11.2026", "8,00"));
  const changes = scan(w, "Changes.pdf", BOOKS);
  await bringIn(w);
  for (const id of ["aa01", "aa02"]) decide(w, fromEmail(w, id), { discarded: "Private" });
  // Its line gets a receipt, so what the list says of it is no longer so.
  w.fakes.sheet(w.financeSheets[0]!.target.id).tab(OCTOBER).grid[2]![5] = {
    ...w.fakes.sheet(w.financeSheets[0]!.target.id).tab(OCTOBER).grid[2]![5]!,
    text: "Other.pdf",
  };
  scan(w, "New.pdf", GARAGE);
  email(w, "aa03", FLORIST, receiptText("Example Market", "10.11.2026", "5,00"));
  email(w, "aa04", receiptText("Example Cafe", "09.11.2026", "6,00"));
  expect(w.fakes.drive.files.some((f) => f.id === changes)).toBe(true);
  return w;
}

/** What a run on the busy world leaves, in whatever parts it was done. */
async function expectAllDone(w: BringInWorld): Promise<void> {
  const byName = Object.fromEntries(
    Object.entries(await onList(w)).map(([id, is]) => {
      const file = w.fakes.drive.files.find((f) => f.id === id)!;
      const { gmailMessageId, part } = file.appProperties;
      return [gmailMessageId === undefined ? file.name : `${gmailMessageId}/${part}`, is];
    }),
  );
  expect(byName).toEqual({
    "Changes.pdf": `${NO_ROW}, ${OCTOBER} 06.10.2026`,
    "New.pdf": `${UNSURE}, ${OCTOBER} 07.10.2026`,
    "aa03/1": NO_ROW,
    "aa03/2": NO_ROW,
    "aa04/1": NO_ROW,
  });
  expect(labelled(w, EMAIL_LABEL)).toEqual(["aa03", "aa04"]);
  expect(labelled(w, DISCARDED_LABEL).sort()).toEqual(["aa01", "aa02"]);
  const uploads = w.fakes.drive.uploads.map((u) => `${u.appProperties!.gmailMessageId}/${u.appProperties!.part}`);
  expect(uploads.sort()).toEqual(["aa01/1", "aa02/1", "aa03/1", "aa03/2", "aa04/1"]);
}

describe("a Stop", () => {
  it.each([
    [1, "after"],
    [2, "in"],
  ])("in step %s of 3 keeps what was done, and the next run does the rest", async (step, where) => {
    const w = await busyWorld();
    const stopped = await bringIn(w, { stopIn: step });
    expect(stopped).toMatchObject({
      outcome: "stopped",
      message: `Stopped ${where} step ${step} of 3. What it did is kept.`,
    });
    expect(names(stopped)).toHaveLength(step);
    expect(labelled(w, DISCARDED_LABEL)).toEqual([]);
    expect(w.fakes.drive.uploads).toHaveLength(5);
    await bringIn(w);
    await expectAllDone(w);
  });

  // Of the busy world, four receipts have to be read, and two emails wait for their label.
  it.each([1, 2, 3])("while it reads receipt %s of 4 begins no other, and labels no email", async (n) => {
    const w = await busyWorld();
    const [asked, before] = [w.asked.length, writesOf(w).labels];
    const stopped = await bringIn(w, { stopAt: n });
    expect(stopped).toMatchObject({
      outcome: "stopped",
      message: "Stopped in step 2 of 3. What it did is kept.",
    });
    expect(stopped.said).toContain(`${4 - n} ${n === 3 ? "receipt" : "receipts"} left for the next run`);
    expect(w.asked).toHaveLength(asked + n);
    expect([names(stopped), writesOf(w).labels]).toEqual([
      ["Getting receipts from email", "Reading new scans"],
      before,
    ]);
    // The one from the run before, and those read now.
    expect(Object.keys(await onList(w))).toHaveLength(1 + n);

    await bringIn(w);
    expect(w.asked).toHaveLength(asked + 4);
    expect(new Set(w.asked).size).toBe(w.asked.length);
    await expectAllDone(w);
  });

  it("at 5 of 10 leaves the next run 5 to read and count, whatever numbers are on them", async () => {
    const w = await bringInWorld();
    const ids = Array.from({ length: 10 }, (_, i) =>
      scan(
        w,
        `Scan ${i}.pdf`,
        `${receiptText("Example Shop", `0${(i % 9) + 1}.11.2026`, `${i + 60},00`)}\n${NUMBERS[i % 2]!}`,
      ),
    );
    const count = ({ events }: Awaited<ReturnType<typeof bringIn>>) =>
      events.flatMap((e) => (e.type === "progress" ? [`${e.n} of ${e.of}`] : []));
    expect(count(await bringIn(w, { stopAt: 5 }))).toEqual([1, 2, 3, 4, 5].map((n) => `${n} of 10`));
    expect(Object.keys(await onList(w))).toHaveLength(5);
    expect(count(await bringIn(w))).toEqual([1, 2, 3, 4, 5].map((n) => `${n} of 5`));
    expect([w.asked.length, new Set(w.asked).size]).toEqual([10, 10]);
    expect(Object.keys(await onList(w)).sort()).toEqual([...ids].sort());
  });

  it("while it reads the last receipt stops after the step, with all of them on the list", async () => {
    const w = await busyWorld();
    const stopped = await bringIn(w, { stopAt: 4 });
    expect(stopped.message).toBe("Stopped after step 2 of 3. What it did is kept.");
    expect(Object.keys(await onList(w))).toHaveLength(5);
    expect(labelled(w, DISCARDED_LABEL)).toEqual([]);
    await bringIn(w);
    await expectAllDone(w);
  });

  it("leaves the items of the receipts it didn't reach as they are, cell by cell", async () => {
    const w = await bringInWorld();
    const ids = [BAKERY, BOOKS, FLORIST].map((says, i) => scan(w, `Scan ${i + 1}.pdf`, says));
    await bringIn(w);
    const row = (id: string) =>
      w.fakes
        .sheet(w.tool.id)
        .tab(ITEMS_TAB)
        .grid.filter((cells) => cells.some((c) => c.text.includes(id)))
        .map((cells) => cells.map((c) => c.text));
    // As on the other Mac, which has read none of them. The bank line of each one is in October by now, or filled.
    for (const path of [...w.fakes.disk.files.keys()].filter((p) => p.endsWith(".text.json")))
      w.fakes.disk.files.delete(path);
    const { grid } = w.fakes.sheet(w.financeSheets[0]!.target.id).tab(OCTOBER);
    for (const at of [1, 2]) grid[at]![5] = { ...grid[at]![5]!, text: "Other.pdf" };
    const before = ids.map(row);
    expect(before.map((rows) => rows.length)).toEqual([1, 1, 1]);

    const stopped = await bringIn(w, { stopAt: 1 });
    expect(stopped.said).toContain("2 receipts left for the next run");
    const read = ids.findIndex((_, i) => w.asked.at(-1)!.includes(`Scan ${i + 1}.pdf`));
    const others = ids.map((_, i) => i).filter((i) => i !== read);
    expect(others).toHaveLength(2);
    expect(others.map((i) => row(ids[i]!))).toEqual(others.map((i) => before[i]));
    expect(Object.keys(await onList(w)).sort()).toEqual([...ids].sort());
  });

  it("writes nothing more once the lock is lost, whatever came first", async () => {
    const w = await busyWorld();
    const [asked, before] = [w.asked.length, writesOf(w)];
    await bringIn(w, { stopAt: 2, lockLost: () => w.asked.length >= asked + 2 });
    expect(w.asked).toHaveLength(asked + 2);
    expect(writesOf(w)).toEqual({ ...before, uploads: before.uploads + 3 });
    await bringIn(w);
    await expectAllDone(w);
  });

  it("ends a run of that one step as stopped, in My Drive mode", async () => {
    const w = await bringInWorld({ target: TEST, program: { myDriveFolderName: "Demo finances" } });
    for (const [name, says] of Object.entries({ BAKERY, BOOKS })) scan(w, `${name}.pdf`, says);
    expect(await bringIn(w, { stopAt: 1 })).toMatchObject({
      outcome: "stopped",
      message: "Stopped in step 1 of 1. What it did is kept.",
      counts: { read: 1, added: 1 },
    });
  });
});

describe("a lost lock", () => {
  // Three documents go up, two items close, one turns into another, the new ones are added in one write, and two emails are
  // labelled.
  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])(
    "after %s of its nine writes, nothing more is written, and the next run does the rest",
    async (n) => {
      const w = await busyWorld();
      const count = () => Object.values(writesOf(w)).reduce((sum, one) => sum + one, 0);
      const before = count();
      const { outcome } = await bringIn(w, { lockLost: () => count() - before >= n });
      // The first email has two documents, and one that was begun is finished.
      expect(count() - before).toBe(n === 1 ? 2 : n);
      // The steps' lock says it is held here, so only the run's own look can end it.
      expect(outcome).toBe("failed");
      await bringIn(w);
      await expectAllDone(w);
    },
  );

  it("says so at the end, since the run looks at the lock only before a step", async () => {
    const w = await bringInWorld();
    const { message } = await bringIn(w, { lockLost: () => true });
    expect(message).toBe(`Step 3 of 3 failed: ${LOCK_LOST_AT_END}`);
  });
});

describe("a run that can't work", () => {
  it("is refused without the Needs attention tab, or an inbox in any open year, with nothing logged", async () => {
    const noTab = await bringInWorld();
    noTab.fakes.sheet(noTab.tool.id).tabs = [];
    await expect(bringIn(noTab)).rejects.toBeInstanceOf(NoItemsTab);
    await expect(bringIn(noTab)).rejects.toBeInstanceOf(PlainError);

    const noInbox = await bringInWorld({ years: [2026, 2027] });
    const { folders } = noInbox.fakes.drive;
    noInbox.fakes.drive.folders = folders.filter((f) => f.name !== noInbox.program.receiptsInboxFolder);
    await expect(bringIn(noInbox)).rejects.toThrow(NO_INBOX);
    for (const w of [noTab, noInbox]) expect(w.fakes.drive.files.filter((f) => f.name.startsWith("Log "))).toEqual([]);
  });
});

describe("howItEnded", () => {
  it.each([
    [5, 14, 11, "5 new receipts came in. 14 receipts are on your list, 11 of them with a bank line."],
    [0, 9, 6, "Nothing new came in. 9 receipts are on your list, 6 of them with a bank line."],
    [0, 0, 0, "Nothing new came in, and no receipt is waiting."],
    [1, 1, 1, "1 new receipt came in. 1 receipt is on your list, with a bank line."],
    [1, 1, 0, "1 new receipt came in. 1 receipt is on your list, with no bank line yet."],
    [0, 2, 0, "Nothing new came in. 2 receipts are on your list, none of them with a bank line yet."],
  ])("%s new, %s on the list, %s with a line", (added, onTheList, withLine, says) => {
    expect(howItEnded(added, onTheList, withLine)).toBe(`Finished. ${says}`);
  });
});
