// The bank's kept exports, read for what the bank said of a payment: which files are read, how often, and that a file nobody
// can read costs nothing but its bookings. On the fake Drive. Synthetic data only.

import { describe, expect, it, vi } from "vitest";
import { bankCsv, type CsvBooking } from "../src/sandbox/demo-data/bank-csv";
import { FakeInboxDrive } from "../src/sandbox/fakes/drive";
import { bankStatementsPath, resolveDriveTarget } from "../src/shared/config";
import { parseDate } from "../src/shared/dates";
import type { DriveFile } from "../src/shared/google/drive";
import type { Program } from "../src/shared/program";
import { type BankBooking, KeptExports } from "../src/tools/import-bank-statement/kept-exports";
import { ACCOUNT, booking } from "./helpers/bank-import";
import { DEMO_PROGRAM } from "./helpers/log-rows";

const PROGRAM: Program = { ...DEMO_PROGRAM, bankStatementsFolder: "Bank statements" };
const TARGET = resolveDriveTarget(PROGRAM, {});
const YEAR = { first: 2026, last: 2026 };
const names = ({ bookings }: { bookings: readonly BankBooking[] }): string[] =>
  bookings.map((b) => b.counterparty).sort();

function world() {
  const drive = new FakeInboxDrive();
  const read: string[] = [];
  const readBytes = drive.readBytes.bind(drive);
  drive.readBytes = (id, limit) => {
    read.push(drive.files.find((f) => f.id === id)!.name);
    return readBytes(id, limit);
  };
  return {
    drive,
    /** The files read since the last look. */
    read: () => read.splice(0),
    keep(name: string, bookings: CsvBooking[] | string, over: Partial<DriveFile> = {}, year = 2026): DriveFile {
      const text = typeof bookings === "string" ? bookings : bankCsv(ACCOUNT, bookings);
      const folder = drive.addPath(bankStatementsPath(PROGRAM, TARGET, year, "Bank statements"));
      return Object.assign(drive.putFile(folder, name, new TextEncoder().encode(text), "text/csv"), over);
    },
    exports: (program = PROGRAM) => new KeptExports(drive, { program, target: TARGET }),
  };
}

describe("what the bank said of a payment", () => {
  it("has its name, purpose, reference and foreign amount, and never the account's number", async () => {
    const w = world();
    w.keep("a.csv", [
      {
        ...booking("05.09.2026", "EXAMPLE CLOUD", -930),
        type: "Debit",
        bookingText:
          "EXAMPLE CLOUD Kartenzahlung 2026-09-04 10:11:12 Originalbetrag: 10,00 USD Kurs: 1,0753 End-To-End Reference:EC-70001",
        purpose: "Seats for September",
      },
    ]);
    expect(await w.exports().of(YEAR)).toEqual({
      bookings: [
        {
          booked: parseDate("05.09.2026"),
          amountCents: 930,
          counterparty: "EXAMPLE CLOUD",
          texts: ["Seats for September", "EC-70001"],
          foreignCents: 1000,
          purchasedAt: { date: parseDate("04.09.2026"), time: "10:11:12" },
          kind: "card",
          isMoneyIn: false,
        },
      ],
      isWhole: true,
    });
  });

  it("says how each was paid, and which are money in, with every amount without its sign", async () => {
    const w = world();
    w.keep("a.csv", [
      booking("05.09.2026", "EXAMPLE PAYER", 930),
      { ...booking("06.09.2026", "EXAMPLE TRAMS", -300), type: "Debit", bookingText: "EXAMPLE TRAMS Kartenzahlung" },
    ]);
    const { bookings } = await w.exports().of(YEAR);
    expect(bookings.map((b) => [b.counterparty, b.amountCents, b.kind, b.isMoneyIn])).toEqual([
      // The bank lists the newest first.
      ["EXAMPLE TRAMS", 300, "card", false],
      ["EXAMPLE PAYER", 930, "transfer", true],
    ]);
  });

  it("has its sign and its kind for the vendor rules", async () => {
    const w = world();
    w.keep("a.csv", [booking("05.09.2026", "EXAMPLE PAYER", 930)]);
    const { bookings, isWhole } = await w.exports().forRules(YEAR);
    expect(isWhole).toBe(true);
    expect(bookings).toEqual([
      {
        counterparty: "EXAMPLE PAYER",
        amountCents: 930,
        bookingDate: parseDate("05.09.2026"),
        kind: "transfer",
        purpose: null,
        identityText: expect.stringContaining("EXAMPLE PAYER"),
      },
    ]);
  });

  it("has the card fee inside a cash withdrawal, 0 when it names none, and nothing else of the bank's", async () => {
    const w = world();
    const taken = (day: string, fee: string) => ({
      ...booking(day, "EXAMPLE ATM", -5550),
      type: "Cash deposit/withdrawal",
      bookingText: `EXAMPLE ATM 12 MUSTERSTADT${fee}`,
    });
    const paidIn = { ...taken("07.09.2026", ""), amountCents: 5550 };
    const file = [taken("05.09.2026", " Entgelt Karteneinsatz: 16,65 EUR"), taken("06.09.2026", ""), paidIn];
    // A charge that the app doesn't read: what was cash isn't known.
    const abroad = [
      taken("09.09.2026", " Entgelt Auslandseinsatz: 4,44 EUR"),
      taken("10.09.2026", " Entgelt Karteneinsatz: 4,44 EUR Entgelt Auslandseinsatz: 1,11 EUR"),
      taken("11.09.2026", " Entgelt Karteneinsatz: 4,44 USD"),
    ];
    w.keep("a.csv", [...file, booking("08.09.2026", "EXAMPLE CLOUD", -930), ...abroad]);
    const { bookings, isWhole } = await w.exports().withdrawals(YEAR);
    expect(isWhole).toBe(true);
    expect(bookings.sort((a, b) => a.booked.day - b.booked.day)).toEqual([
      { booked: parseDate("05.09.2026"), amountCents: 5550, feeCents: 1665 },
      { booked: parseDate("06.09.2026"), amountCents: 5550, feeCents: 0 },
      ...["09.09.2026", "10.09.2026", "11.09.2026"].map((day) => ({
        ...{ booked: parseDate(day), amountCents: 5550, feeCents: null },
      })),
    ]);
  });

  it("is there once when two exports overlap, and twice when one of them has it twice", async () => {
    const w = world();
    const twice = [booking("05.09.2026", "TWINS", -300), booking("05.09.2026", "TWINS", -300)];
    w.keep("a.csv", [booking("05.09.2026", "TWINS", -300), booking("06.09.2026", "ONCE", -500)]);
    w.keep("b.csv", [...twice, booking("06.09.2026", "ONCE", -500), booking("07.09.2026", "OTHER", -100)]);
    expect(names(await w.exports().of(YEAR))).toEqual(["ONCE", "OTHER", "TWINS", "TWINS"]);
  });
});

describe("which exports are read", () => {
  it("each once, by its content, however often it is asked", async () => {
    const w = world();
    const file = w.keep("a.csv", [booking("05.09.2026", "SEPTEMBER", -300)]);
    const exports = w.exports();
    await Promise.all([exports.of(YEAR), exports.of(YEAR)]);
    file.name = "renamed.csv";
    expect(names(await exports.of(YEAR))).toEqual(["SEPTEMBER"]);
    expect(w.read()).toEqual(["a.csv"]);
    await w.exports().of(YEAR);
    expect(w.read()).toEqual(["renamed.csv"]);
  });

  it("every one of the years asked for, from each year's folder, and one that is kept meanwhile", async () => {
    const w = world();
    w.keep("a.csv", [booking("05.09.2026", "SEPTEMBER", -300)]);
    w.keep("turn.csv", [booking("30.12.2026", "DECEMBER", -300), booking("02.01.2027", "JANUARY", -1)], {}, 2027);
    const exports = w.exports();
    expect(names(await exports.of(YEAR))).toEqual(["SEPTEMBER"]);
    expect(names(await exports.of({ first: 2026, last: 2027 }))).toEqual(["DECEMBER", "JANUARY", "SEPTEMBER"]);
    w.keep("b.csv", [booking("05.10.2026", "OCTOBER", -200)]);
    expect(names(await exports.of(YEAR))).toEqual(["OCTOBER", "SEPTEMBER"]);
    expect(w.read()).toEqual(["a.csv", "turn.csv", "b.csv"]);
  });

  it("side by side, and what they say doesn't hang on which one comes first", async () => {
    const w = world();
    for (const name of ["a.csv", "b.csv", "c.csv"]) w.keep(name, [booking("05.09.2026", name, -300)]);
    const inOrder = await w.exports().of(YEAR);
    w.read();
    const { readBytes } = w.drive;
    const answers: (() => void)[] = [];
    w.drive.readBytes = async (id, limit) => {
      const bytes = await readBytes(id, limit);
      await new Promise<void>((answer) => answers.push(answer));
      return bytes;
    };
    const found = w.exports().of(YEAR);
    // None has answered yet, and all three are asked for.
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    for (const answer of answers.reverse()) {
      answer();
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(await found).toEqual(inOrder);
    expect(w.read().sort()).toEqual(["a.csv", "b.csv", "c.csv"]);
  });
});

describe("without them it goes on", () => {
  const GOOD = [booking("05.09.2026", "SEPTEMBER", -300)];
  const NONE = { bookings: [], isWhole: true };

  it("when the program has no folder for them, or none is there", async () => {
    const w = world();
    expect(await w.exports().of(YEAR)).toEqual(NONE);
    w.keep("a.csv", GOOD);
    expect(await w.exports({ ...PROGRAM, bankStatementsFolder: null }).of(YEAR)).toEqual(NONE);
    expect(w.read()).toEqual([]);
  });

  it("past a file that is no export of this bank, which is read once, and past one that isn't a CSV", async () => {
    const w = world();
    w.keep("0.csv", "Name;Phone\nSomebody;1");
    w.keep("notes.pdf", "%PDF", { mimeType: "application/pdf" });
    w.keep("a.csv", GOOD);
    const exports = w.exports();
    const found = await exports.of(YEAR);
    expect([names(found), found.isWhole]).toEqual([["SEPTEMBER"], true]);
    await exports.of(YEAR);
    expect(w.read().sort()).toEqual(["0.csv", "a.csv"]);
  });

  it("when Drive fails, saying that some may be missing, and has them the next time", async () => {
    const w = world();
    const bad = w.keep("a.csv", GOOD);
    w.keep("b.csv", [booking("05.10.2026", "OCTOBER", -200)]);
    const { readBytes, listFiles } = w.drive;
    const exports = w.exports();
    w.drive.readBytes = (id, limit) =>
      id === bad.id ? Promise.reject(new Error("Drive is down")) : readBytes(id, limit);
    const partly = await exports.of(YEAR);
    expect([names(partly), partly.isWhole]).toEqual([["OCTOBER"], false]);
    w.drive.readBytes = readBytes;
    w.drive.listFiles = () => Promise.reject(new Error("Drive is down"));
    expect(await exports.of(YEAR)).toEqual({ bookings: [], isWhole: false });
    w.drive.listFiles = listFiles;
    const all = await exports.of(YEAR);
    expect([names(all), all.isWhole]).toEqual([["OCTOBER", "SEPTEMBER"], true]);
  });

  it("past one larger than any export, which is none", async () => {
    const w = world();
    const file = w.keep("huge.csv", GOOD);
    w.drive.bytes.set(file.id, new Uint8Array(5_000_001));
    w.keep("a.csv", [booking("05.09.2026", "SEPTEMBER", -300), booking("06.09.2026", "MORE", -1)]);
    const found = await w.exports().of(YEAR);
    expect([names(found), found.isWhole]).toEqual([["MORE", "SEPTEMBER"], true]);
  });
});
