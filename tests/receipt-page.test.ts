// One receipt's page in words, the search for a bank line, and the pile. Pure: made-up facts in, words out.
// Synthetic data only.

import { describe, expect, it } from "vitest";
import {
  olderReceipts,
  type ReceiptPageInput,
  receiptPage,
  receiptIn,
  receiptPile,
  searchLines,
} from "../src/app/server/receipt-page";
import type { LineMatch } from "../src/app/api";
import { parseDate } from "../src/shared/dates";
import type { NamedLines } from "../src/shared/items/named-lines";
import type { LineAnswer } from "../src/shared/reading/free/find-line";
import type { Look } from "../src/shared/reading/free/line-look";
import { DEMO_PROGRAM } from "./helpers/log-rows";
import type { ManifestEntry } from "../src/tools/receipts-inbox/manifest";
import type { PossibleLine, ReceiptFacts, SheetLine } from "../src/tools/receipts-inbox/receipt-look";
import { itemIdFor, itemOn, READING, storedItems } from "./helpers/receipts-app";

const OCTOBER = "(10) October 2026";
const IBAN = "DE00123456789012345678";

function line(date: string, vendor: string, cents: number, over: Partial<SheetLine> = {}): SheetLine {
  const booked = parseDate(date);
  return {
    subject: { type: "row", tab: OCTOBER, date: booked, cents, place: 1 },
    vendor,
    booked,
    amountCents: cents,
    foreignCents: null,
    bought: null,
    counterparty: vendor,
    texts: [],
    filled: false,
    receipt: null,
    ...over,
  };
}
const BAKERY = line("05.10.2026", "Example Bakery", 1400);
const BOOKS = line("06.10.2026", "Example Books", 2000);

const WHOLE: Look = { amount: "total", date: "near-booking", vendor: "name", minute: false, reference: false };
const possible = (of: SheetLine, over: Partial<PossibleLine> = {}): PossibleLine => ({
  line: of,
  points: 8,
  look: WHOLE,
  reading: READING,
  paidCents: null,
  ...over,
});

const ENTRY: ManifestEntry = {
  fileId: "scan-1",
  driveName: "Scan 1.pdf",
  md5: "0a",
  localPath: "/mac/scan-1.pdf",
  status: "new",
  read: null,
};
const TILL = "Example Bakery\n05.10.2026\nSumme 14,00 EUR\nKartenzahlung";

/** An open receipt with this text. */
function facts(answer: LineAnswer | null, lines: PossibleLine[], text = TILL, over: Partial<ReceiptFacts> = {}) {
  return {
    files: ["scan-1"] as [string],
    folder: "Receipts inbox",
    other: null,
    entry: ENTRY,
    stored: null,
    isOpen: true,
    isSameFile: false,
    isPartMissing: false,
    known: { text: { ok: true as const, from: "pdf" as const, pages: [text] }, answer, lines },
    on: null,
    isOnCash: false,
    isHalfOnCash: false,
    ...over,
  } satisfies ReceiptFacts;
}
const show = (of: ReceiptFacts, over: Partial<ReceiptPageInput> = {}) =>
  receiptPage({
    facts: of,
    lines: [BAKERY, BOOKS],
    sheetYear: () => 2026,
    rules: { vendors: [{ match: "EXAMPLE BAKERY", vendor: "Example Bakery" }], credits: [], creditDefault: null },
    items: [],
    offers: [],
    finish: null,
    aside: null,
    pages: 1,
    program: DEMO_PROGRAM,
    today: parseDate("14.11.2026"),
    ...over,
  });
/** One that isn't open. */
const closed = (over: Partial<ReceiptFacts>) => show(facts(null, [], TILL, { isOpen: false, known: null, ...over }));

describe("what is said of the bank line", () => {
  const taken = { ...BAKERY, filled: true };
  it.each<[string, LineAnswer, PossibleLine[], string | null]>([
    ["one that fits", "suggested", [possible(BAKERY)], "This looks like Example Bakery, 05.10.2026, €14.00."],
    [
      "one that has its receipt",
      "copy",
      [possible(taken)],
      "It may be a copy of the receipt on Example Bakery, 05.10.2026, €14.00.",
    ],
    ["two as good", "as-good", [possible(BAKERY), possible(taken)], "More than one bank line fits."],
    [
      "two as good that both have one",
      "as-good",
      [possible(taken), possible({ ...BOOKS, filled: true }), possible(BOOKS, { points: 3 })],
      "It may be a copy: Each of the bank lines that fit has its receipt already.",
    ],
    ["one that another wants", "wanted-twice", [possible(BAKERY)], "Another receipt fits the same bank line."],
    ["none good enough", "not-yet", [possible(BAKERY)], "It may not be at the bank yet."],
    ["cash", "cash", [], null],
    ["a personal card", "personal-card", [], null],
  ])("%s", (_, answer, lines, says) => {
    const { bank } = show(facts(answer, lines));
    expect(bank!.says).toBe(says);
    expect(bank!.lines.map((l) => l.suggested)).toEqual(lines.map((_l, i) => i === 0 && answer === "suggested"));
  });

  it.each<[Partial<Look>, LineMatch[], string]>([
    [{}, ["amount", "date", "vendor"], "The amount, the date and the vendor are on the receipt."],
    [{ date: "none", vendor: "none" }, ["amount"], "The amount is on the receipt."],
    [
      { amount: "printed", date: "bought", vendor: "word", minute: true, reference: true },
      ["amount", "date", "time", "vendor", "reference"],
      "The amount, the date, the time, the vendor and the reference number are on the receipt.",
    ],
    // Nearly the same isn't on the receipt, so nothing of it is marked.
    [
      { amount: "slip", date: "day-off", minute: true },
      ["vendor"],
      "The vendor is on the receipt. The amount is almost the same. The date is one day off.",
    ],
    [
      { amount: "none", date: "weeks" },
      ["vendor"],
      "The vendor is on the receipt. The date is some days or weeks off.",
    ],
  ])("how it was found: %j", (look, on, says) => {
    const found = possible(BAKERY, { look: { ...WHOLE, ...look } });
    expect(show(facts("suggested", [found])).bank!.lines[0]).toMatchObject({ on, foundBy: says });
  });

  it("never says how sure it is, nor a bank identifier typed into a vendor", () => {
    const shown = show(facts("suggested", [possible({ ...BAKERY, vendor: `Example ${IBAN}` })]));
    expect(JSON.stringify(shown)).not.toMatch(/DE00|points|score|sure|"8"/);
  });

  it("nor one in the stored reason why a receipt couldn't be read", () => {
    const text = { ok: false as const, why: "said" as const, message: `Only ${IBAN} can be read.` };
    const { reason } = show(facts(null, [], TILL, { known: { text, answer: null, lines: [] } }));
    expect(reason).toBe("Only … can be read.");
  });
});

describe("why it needs a look", () => {
  const TWO_TOTALS = "Example Bakery\n05.10.2026\nSumme 14,00 EUR\nGesamt 16,00 EUR\nKartenzahlung";

  it("names the two totals and the field, when no line settles which was paid", () => {
    const { reason, check, fields } = show(facts("not-yet", [], TWO_TOTALS));
    expect(reason).toBe("Two totals on this receipt: Which one was paid?");
    expect(check).toEqual({ field: "total", hint: "The receipt shows €14.00 and €16.00." });
    expect(fields!.total).toBe("");
  });

  it("leaves out what the suggested line settles, and keeps what it doesn't", () => {
    expect(show(facts("suggested", [possible(BAKERY)], TWO_TOTALS)).reason).toBeNull();
    const byNumber = possible(BAKERY, { look: { ...WHOLE, amount: "none", reference: true } });
    expect(show(facts("suggested", [byNumber], TWO_TOTALS)).check).toMatchObject({ field: "total" });
    const refund = `${TILL}\nRetoure 14,00 EUR`;
    expect(show(facts("suggested", [possible(BAKERY)], refund)).reason).toBe(
      "This looks like a refund, not a payment.",
    );
  });

  it("asks about a tip when the bank took more than the receipt shows", () => {
    const tip = possible(BAKERY, { reading: { ...READING, amount: "€12.00" }, paidCents: 1400 });
    expect(show(facts("suggested", [tip]))).toMatchObject({
      reason: "The bank took more than this receipt shows. Was there a tip?",
      check: { field: "total", hint: "The bank line is €14.00." },
      bank: { lines: [{ amount: "€14.00", receiptSays: "€12.00" }] },
    });
    // A voucher.
    const less = possible(BAKERY, { reading: { ...READING, amount: "€24.00" }, paidCents: 1400 });
    expect(show(facts("suggested", [less]))).toMatchObject({
      reason: null,
      bank: { lines: [{ receiptSays: "€24.00" }] },
    });
    expect(show(facts("suggested", [possible(BAKERY)])).bank!.lines[0]!.receiptSays).toBeNull();
  });

  it("says cash and a personal card, with the field to check", () => {
    expect(show(facts("cash", []))).toMatchObject({
      reason: "It was paid in cash, so no bank line fits.",
      check: { field: "paidBy" },
    });
    expect(show(facts("personal-card", []))).toMatchObject({
      reason: "This card is on your list of personal cards.",
      check: { field: "card" },
    });
  });

  it("says what only the receipt's item knows: that it was taken off this line before", () => {
    const holds: NamedLines = {
      as: "choice",
      why: "undone",
      lines: [{ tab: OCTOBER, date: "05.10.2026", cents: 1400, place: 1 }],
    };
    const of = facts("suggested", [possible(BAKERY)]);
    const said = (over: Parameters<typeof itemOn>[2]) => show(of, { items: storedItems([itemOn(3, "scan-1", over)]) });
    expect(said({ holds }).reason).toBe("This receipt was taken off this bank line before.");
    expect(said({ holds: { ...holds, why: "vendor-disagrees" } }).check).toEqual({
      field: "vendor",
      hint: "The bank line's vendor is Example Bakery.",
    });
    // A closed item, and one whose reason the answer says itself.
    expect(said({ holds, resolved: "2026-11-11T08:00:00+01:00" }).reason).toBeNull();
    expect(said({ holds: { ...holds, why: "ambiguous" } }).reason).toBeNull();
  });
});

describe("one that isn't open", () => {
  it.each<[string, Partial<ReceiptFacts>, string, string | null]>([
    ["on a bank line", { on: BAKERY }, "filed", null],
    ["on the Cash tab", { isOnCash: true }, "filed", "It's on the Cash tab."],
    [
      "filed, with its line gone",
      { entry: { ...ENTRY, status: "filed", filed: { tab: OCTOBER, row: 2, name: "x" } } },
      "filed",
      "It's filed, and its bank line can't be found.",
    ],
    [
      "a personal card's",
      { entry: { ...ENTRY, personalCard: "0007" } },
      "set-aside",
      "It was paid with a personal card, so it's set aside.",
    ],
    [
      "a copy",
      { entry: { ...ENTRY, duplicateOf: "Other.pdf" } },
      "set-aside",
      "It's a copy of another receipt, so it's set aside.",
    ],
    [
      "a copy of a receipt in another year's folders",
      { entry: { ...ENTRY, discarded: "A copy of another scan" } },
      "set-aside",
      "It's a copy of another receipt, so it's set aside.",
    ],
    [
      "the same file as another",
      { isSameFile: true },
      "set-aside",
      "It's the same file as another receipt, so it isn't on your list.",
    ],
    [
      "one somebody left out",
      { entry: { ...ENTRY, discarded: `Private, ${IBAN}` } },
      "set-aside",
      "It's set aside: Private, ….",
    ],
    [
      "a file nobody scanned",
      { entry: null, other: { is: "other" } },
      "other",
      "This PDF didn't come in with the receipts.",
    ],
  ])("%s", (_, over, state, what) => {
    expect(closed(over)).toMatchObject({ state, what, bank: null, reason: null, check: null });
  });
});

describe("the search for a bank line", () => {
  const LINES = [
    BAKERY,
    { ...line("19.10.2026", "Bäckerei Beispiel", 123456), filled: true },
    line("20.10.2026", "Example Café", 950),
    line("03.10.2026", "Example Tax Office", 5000, { targetOnly: "money-in", moneyIn: true }),
    line("30.10.2026", "Amazon", 1405, { targetOnly: "amazon" }),
  ];
  const names = (typed: string) => searchLines(LINES, typed, () => 2026, DEMO_PROGRAM).lines.map((l) => l.vendor);

  it.each<[string, string[]]>([
    ["cafe", ["Example Café"]],
    ["baeckerei", ["Bäckerei Beispiel"]],
    ["5.10", ["Example Bakery"]],
    ["05.10.2026", ["Example Bakery"]],
    ["10.2026 example", ["Example Café", "Example Bakery", "Example Tax Office"]],
    ["14", ["Amazon", "Example Bakery"]],
    ["14,0", ["Amazon", "Example Bakery"]],
    ["€14.00", ["Example Bakery"]],
    ["14.00 €", ["Example Bakery"]],
    ["€1,234.56", ["Bäckerei Beispiel"]],
    ["1234.56", ["Bäckerei Beispiel"]],
    ["october bakery", ["Example Bakery"]],
    ["november", []],
    ["bakery 9.50", []],
    // With nothing typed: those with no receipt first, the newest of them first.
    ["", ["Amazon", "Example Café", "Example Bakery", "Example Tax Office", "Bäckerei Beispiel"]],
    [" . ", ["Amazon", "Example Café", "Example Bakery", "Example Tax Office", "Bäckerei Beispiel"]],
  ])("%j", (typed, vendors) => {
    expect(names(typed)).toEqual(vendors);
  });

  it("shows money in with its plus, and says when there are more", () => {
    const [tax] = searchLines(LINES, "tax", () => 2026, DEMO_PROGRAM).lines;
    expect(tax!.amount).toBe("+€50.00");
    const many = Array.from({ length: 31 }, (_, i) => line("05.10.2026", "Example Bakery", 100 + i));
    const found = searchLines(many, "bakery", () => 2026, DEMO_PROGRAM);
    expect([found.lines.length, found.says]).toEqual([30, "The first 30 of 31 bank lines. Type more to find yours."]);
  });

  it("takes text made to be slow in no time", () => {
    const started = performance.now();
    names(`${"0".repeat(20_000)} ${".".repeat(20_000)}1`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("the pile", () => {
  type Open = Parameters<typeof receiptPile>[0][number];
  const item = (fileId: string, over: Partial<Open> = {}, kind = 3): Open => ({
    id: itemIdFor(kind, fileId),
    state: "needs-you",
    what: `Scan ${fileId}`,
    holds: { state: "none" },
    ...over,
  });
  const sure = (of: SheetLine) => ({ answer: "suggested" as const, lines: [possible(of)] });
  const unsure = { answer: "not-yet" as const, lines: [possible(BAKERY)] };
  const pile = (
    open: Open[],
    found: [string, Parameters<typeof receiptPile>[1] extends ReadonlyMap<string, infer V> ? V : never][],
  ) => {
    const { receipts, waiting } = receiptPile(open, new Map(found));
    return [receipts.map((r) => `${r.scan} ${r.group}`), waiting];
  };

  it("has the suggested ones first, by their line's day, then those to look at in the list's order", () => {
    const open = ["a", "b", "c", "d"].map((id) => item(id));
    const found = [
      ["a", unsure],
      ["b", sure(BOOKS)],
      ["c", unsure],
      ["d", sure(BAKERY)],
    ] as const;
    expect(
      pile(
        open,
        found.map(([id, f]) => [id, f]),
      ),
    ).toEqual([["d suggested", "b suggested", "a look", "c look"], 0]);
  });

  it("counts what waits for the bank, and has it once its line has come", () => {
    const open = [item("a", { state: "waiting" }, 2), item("b", { state: "waiting" }, 2)];
    expect(
      pile(open, [
        ["a", unsure],
        ["b", sure(BAKERY)],
      ]),
    ).toEqual([["b suggested"], 1]);
  });

  it("goes by what its item says for one that this Mac hasn't read", () => {
    const lines = [{ tab: OCTOBER, date: "05.10.2026", cents: 1400, place: 1 }];
    const holds = (why: string): Open["holds"] => ({ state: "read", data: { as: "choice", why, lines } });
    const open = [item("a", { holds: holds("clash") }), item("b", { holds: holds("confirm?") })];
    expect(
      pile(open, [
        ["a", null],
        ["b", null],
      ]),
    ).toEqual([["b suggested", "a look"], 0]);
  });

  it("has the older ones last, the newest of them first, but never a filing to finish", () => {
    const open = ["spring", "summer", "sure", "surer", "half", "new"].map((id) => item(id));
    const found = new Map<string, typeof unsure | ReturnType<typeof sure>>([
      ["spring", unsure],
      ["summer", unsure],
      ["sure", sure(BAKERY)],
      ["surer", sure(BOOKS)],
      ["new", unsure],
    ]);
    const older = new Map([
      ["spring", { year: 2025, month: 12 }],
      ["summer", { year: 2026, month: 6 }],
      ["sure", { year: 2026, month: 7 }],
      ["surer", { year: 2026, month: 7 }],
      ["half", { year: 2026, month: 5 }],
    ]);
    const { receipts } = receiptPile(open, found, (scan) => scan === "half", older);
    expect(receipts.map((r) => `${r.scan} ${r.isOlder ? "older" : "new"}`)).toEqual([
      "half new",
      "new new",
      "surer older",
      "sure older",
      "summer older",
      "spring older",
    ]);
  });

  it("takes no older month from an item that is over", () => {
    const spring = { month: { year: 2026, month: 3 } };
    const lines = storedItems([
      itemOn(4, "changed", { ...spring, resolved: "2026-11-01T08:00:00+01:00" }),
      itemOn(3, "changed", { month: null }),
      itemOn(4, "open", spring),
    ]);
    expect([...olderReceipts(lines, parseDate("10.11.2026")).keys()]).toEqual(["open"]);
  });

  it.each([
    ["31.12.2026", ["october"]],
    ["01.01.2027", ["october", "november"]],
    ["01.02.2027", ["october", "november", "december"]],
  ])("has those from before last month as older ones, also over the turn of the year: on %s", (today, older) => {
    const lines = storedItems([
      itemOn(4, "october", { month: { year: 2026, month: 10 } }),
      itemOn(4, "november", { month: { year: 2026, month: 11 } }),
      itemOn(4, "december", { month: { year: 2026, month: 12 } }),
      itemOn(4, "january", { month: { year: 2027, month: 1 } }),
    ]);
    expect([...olderReceipts(lines, parseDate(today)).keys()].sort()).toEqual([...older].sort());
  });

  it("leaves out what can't be filed, what isn't about a receipt, and a second item of one", () => {
    const open = [item("gone"), item("a"), item("a", {}, 4), item("x", { id: null })];
    expect(pile(open, [["a", unsure]])).toEqual([["a look"], 0]);
    expect(receiptIn("not-an-id")).toBeNull();
  });
});
