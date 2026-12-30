// The check for a payment that comes again in other words: which new rows it takes for lines of the import record, and
// from which day on a refused file can go in. Pure, on made-up rows: the text is the fingerprint.

import { describe, expect, it } from "vitest";
import { compareDates, formatDate, parseDate } from "../src/shared/dates";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import { diffAgainstLedger, type Ledger } from "../src/tools/import-bank-statement/ledger";
import { otherWordsIn, TOO_MANY_IN_OTHER_WORDS } from "../src/tools/import-bank-statement/other-words";
import { forAll } from "./helpers/property";

/** Its day of October 2026, or a whole date; its signed cents; the bank's text. */
type Payment = readonly [day: string, cents: number, text: string];

const dateOf = (day: string) => parseDate(day.length === 2 ? `${day}.10.2026` : day);
const rowOf = ([day, amountCents, identityText]: Payment): BankRow => ({
  line: 2,
  fileIndex: 0,
  bookingDate: dateOf(day),
  amountCents,
  kind: "transfer",
  counterparty: identityText,
  bankCategory: null,
  purpose: null,
  sepaReference: null,
  amazonOrderIds: [],
  foreign: null,
  foreignNotRead: false,
  exchange: null,
  cashFeeCents: null,
  identityText,
  purchasedAt: null,
});
const printOf = (row: BankRow) =>
  `${formatDate(row.bookingDate)}|${row.amountCents}|${row.identityText.replace(/\s+/g, "")}`;

function check(record: readonly Payment[], file: readonly Payment[]) {
  const start = parseDate("01.01.2026");
  const ledger: Ledger = {
    exists: true,
    start,
    accountTail: "0000",
    rows: record.map(rowOf).map((row) => ({
      fingerprint: printOf(row),
      bookingDate: row.bookingDate,
      amountCents: row.amountCents,
      tab: "(10) October 2026",
      vendor: "",
      purchased: null,
    })),
  };
  const rows = file.map((p, fileIndex) => ({ ...rowOf(p), fileIndex }));
  const found = otherWordsIn(diffAgainstLedger(rows, ledger, start, printOf), ledger);
  const texts = (of: readonly BankRow[]) => of.map((r) => r.identityText);
  return found && { ...found, rows: texts(found.rows), from: formatDate(found.from), left: texts(found.left) };
}
const textsIn = (record: readonly Payment[], file: readonly Payment[]) => check(record, file)?.rows ?? [];

/** The same beside a payment that is in other words, so that finding nothing at all isn't right either. */
const besideOne = (record: readonly Payment[], file: readonly Payment[]) =>
  textsIn([...record, ["05", -777, "BOOKS"]], [...file, ["05", -777, "BOOKS, changed"]]);

describe("a payment in other words", () => {
  const shop: Payment = ["05", -222, "SHOP"];

  it("is a new row of the date and amount of a line that the file no longer has", () => {
    expect(textsIn([shop], [["05", -222, "SHOP, now said otherwise"]])).toEqual(["SHOP, now said otherwise"]);
  });

  it("isn't one with the same text, whatever its spaces", () => {
    expect(besideOne([shop], [shop, ["05", -999, "CAFE"]])).toEqual(["BOOKS, changed"]);
    expect(besideOne([shop], [["05", -222, "SH OP"]])).toEqual(["BOOKS, changed"]);
  });

  it("isn't a second payment like one the file still has", () => {
    expect(besideOne([shop], [["05", -222, "CAFE"], shop])).toEqual(["BOOKS, changed"]);
    expect(besideOne([shop], [shop, shop])).toEqual(["BOOKS, changed"]);
  });

  it("isn't a payment in beside one out, nor one of another day", () => {
    expect(
      besideOne(
        [shop],
        [
          ["05", 222, "SHOP pays back"],
          ["06", -222, "SHOP again"],
        ],
      ),
    ).toEqual(["BOOKS, changed"]);
  });

  it("is counted once for each line the file lacks: two in the file for one line are one, the older one", () => {
    const newer: Payment = ["05", -222, "B"];
    const older: Payment = ["05", -222, "A"];
    expect(textsIn([shop], [newer, older])).toEqual(["A"]);
    expect(textsIn([shop, ["05", -222, "SHOP 2"]], [newer, older])).toEqual(["B", "A"]);
  });
});

describe("the day a file can start on", () => {
  /** So many payments of one day, each of its own amount, in the bank's old words or its new ones. */
  const day = (on: string, n: number, words: "old" | "new"): Payment[] =>
    Array.from({ length: n }, (_, i) => [on, -111 * (i + 1), `${words} ${on} ${i}`]);
  const RECORD = [...day("30", 3, "old"), ...day("31", 6, "old")];
  const AGAIN = [...day("31", 6, "new"), ...day("30", 3, "new")];
  const NOVEMBER: Payment = ["02.11.2026", -777, "November"];

  it("is the day after the last of them, also when that one has more than may be noted", () => {
    expect(check(RECORD, [NOVEMBER, ...AGAIN])).toMatchObject({ from: "01.11.2026", still: 0, later: 1, left: [] });
  });

  it("isn't put off by lines imported since in the new words", () => {
    const november: Payment[] = [["01.11.2026", -555, "In already"], NOVEMBER];
    const december: Payment = ["02.12.2026", -888, "December"];
    expect(check([...RECORD, ...november], [december, ...november, ...AGAIN])).toMatchObject({
      from: "01.11.2026",
      later: 1,
    });
  });

  it("goes by the file, not the record, when the file ends sooner: a new row after the last of them is had again", () => {
    expect(check([...RECORD, NOVEMBER], AGAIN)).toMatchObject({ from: "01.11.2026", later: 0, left: [] });
    const late: Payment = ["01.11.2026", -999, "Late"];
    expect(check([...RECORD, NOVEMBER], [late, ...AGAIN])).toMatchObject({ from: "01.11.2026", later: 1, left: [] });
  });

  it("is an earlier one when the bank booked a payment late, if that brings only a few of them again", () => {
    const late: Payment = ["31", -999, "Late"];
    const few = [...day("30", 6, "old"), ...day("31", 4, "old")];
    const file = [NOVEMBER, late, ...day("31", 4, "new"), ...day("30", 6, "new")];
    expect(check(few, file)).toMatchObject({ from: "31.10.2026", still: 4, later: 2, left: [] });
  });

  it("leaves a late one behind, and says which, when its day would be refused again", () => {
    const late: Payment = ["31", -999, "Late"];
    expect(check(RECORD, [NOVEMBER, late, ...AGAIN])).toMatchObject({
      from: "01.11.2026",
      still: 0,
      later: 1,
      left: ["Late"],
    });
  });

  it("always gives a file that isn't refused again", () => {
    let refused = 0;
    forAll(
      { seed: 27122026, runs: 500 },
      (g) => {
        const payment = (): Payment => [String(g.int(10, 14)), -111 * g.int(1, 4), g.pick(["A", "B", "C"])];
        const record = g.array(5, 25, payment);
        const changed = record.map(([d, c, t]): Payment => [d, c, g.bool(0.8) ? `${t} new` : t]);
        const since = g.array(0, 6, (): Payment => [String(g.int(12, 18)), -111 * g.int(1, 6), "since"]);
        return { record, file: [...since, ...changed] };
      },
      ({ record, file }) => {
        const found = check(record, file);
        if (found === null) return;
        if (found.rows.length >= TOO_MANY_IN_OTHER_WORDS) refused++;
        const from = parseDate(found.from);
        const again = check(
          record,
          file.filter(([d]) => compareDates(dateOf(d), from) >= 0),
        );
        expect(again?.rows.length ?? 0).toBe(found.still);
        expect(found.still).toBeLessThan(TOO_MANY_IN_OTHER_WORDS);
        expect(found.left.length === 0 || found.still === 0).toBe(true);
      },
    );
    expect(refused).toBeGreaterThan(300);
  });
});
