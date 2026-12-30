// What an Amazon proposal's needs-attention item stores (kind 8): its form, that it comes back whole through the item
// store, and that no card, row number or bank identifier can be in it. The form is fixed once the first is stored, so it
// is a literal here. Made-up orders, invoices and amounts only.

import { describe, expect, it } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { scrubBankIds } from "../src/shared/bank-ids";
import { AMAZON_PROPOSAL, type AmazonProposal, MAX_HOLDS_CHARS } from "../src/shared/items/amazon-proposal";
import { formatHolds, parseHolds } from "../src/shared/items/holds";
import { type Kinds, KINDS } from "../src/shared/items/kinds";
import { ITEM_COLUMNS, ITEMS_TAB, lineTexts, newLine, readLines, rowOf } from "../src/shared/items/line";
import { withLog } from "../src/shared/write-path/run";
import { MAX_OPTIONS } from "../src/tools/amazon-receipts/sum-proposals";
import { DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";
import { forAll, type Gen } from "./helpers/property";

const O1 = "302-0000000-0000001";
const O2 = "302-0000000-0000002";
const O3 = "302-0000000-0000003";
const TAB = "(10) October 2026";
const IBAN = "DE00123456781234567890";
/** Invoice IDs as Amazon documents get them: 16 characters of hex. Two hold eight digits in a row, one is all digits. */
const [A, B, C] = ["0a12345678bcdef1", "b0000000000000ff", "12345678".repeat(2)] as const;

const PROPOSAL: AmazonProposal = {
  charges: [
    { date: "11.10.2026", cents: 4718, orders: [O1], line: { tab: TAB, date: "13.10.2026", place: 1 } },
    { date: "12.10.2026", cents: 900, orders: [O1, O2], line: null },
  ],
  invoices: [
    {
      id: A,
      orders: [O1],
      cents: 4718,
      items: { lines: [{ name: "Kabel 2000 mm", quantity: 2, cents: 5018 }], discount: 300 },
    },
    { id: B, orders: [O1, O2], cents: 900, items: null },
    { id: C, orders: [O2], cents: null, items: null },
    { id: "d00000000000000d", orders: [O1], cents: 55, items: "left out" },
  ],
  options: [{ sets: [[0], [1]], left: [3] }],
};

/** The registry as it is once the kind registers what it holds. */
const WITH_HOLDS: Kinds = new Map([...KINDS, [8, { ...KINDS.get(8)!, holds: AMAZON_PROPOSAL }]]);

const KEY = {
  kind: 8,
  subject: { type: "row", tab: TAB, date: { year: 2026, month: 10, day: 13 }, cents: 4718, place: 1 },
  fingerprint: "abcdefg",
} as const;
const lineOf = (holds: object) =>
  newLine(
    { key: KEY, month: { year: 2026, month: 10 }, what: "Amazon", where: TAB, waitFrom: null, holds },
    "2026-11-14T15:20:05+01:00",
  );

/** A copy of the stored form with some of it changed, as somebody can edit the cell. */
type Stored = Record<string, unknown> & {
  charges: Record<string, unknown>[];
  invoices: Record<string, unknown>[];
  options: Record<string, unknown>[];
};
function edited(change: (stored: Stored) => void): string {
  const stored = JSON.parse(formatHolds(PROPOSAL, AMAZON_PROPOSAL)) as Stored;
  change(stored);
  return JSON.stringify(stored);
}
/** The first invoice on both charges, 4718 and 900 cents. */
function share(stored: Stored, cents: number): void {
  stored.invoices[0]!.cents = cents;
  stored.options[0] = { sets: [[0], [0]], left: [1, 3] };
}
const itemsWith = (over: object) => ({ lines: [{ name: "Kabel", quantity: 1, cents: 5018, ...over }], discount: 300 });

describe("what an Amazon proposal stores", () => {
  it("is this text", () => {
    expect(formatHolds(PROPOSAL, AMAZON_PROPOSAL)).toBe(
      `{"v":1,"charges":[` +
        `{"date":"11.10.2026","cents":4718,"orders":["${O1}"],"line":{"tab":"(10) October 2026","date":"13.10.2026","place":1}},` +
        `{"date":"12.10.2026","cents":900,"orders":["${O1}","${O2}"],"line":null}],` +
        `"invoices":[` +
        `{"id":"${A}","orders":["${O1}"],"cents":4718,"items":{"lines":[{"name":"Kabel 2000 mm","quantity":2,"cents":5018}],"discount":300}},` +
        `{"id":"${B}","orders":["${O1}","${O2}"],"cents":900,"items":null},` +
        `{"id":"${C}","orders":["${O2}"],"cents":null,"items":null},` +
        `{"id":"d00000000000000d","orders":["${O1}"],"cents":55,"items":"left out"}],` +
        `"options":[{"sets":[[0],[1]],"left":[3]}]}`,
    );
  });

  it("comes back whole through the item store's line, invoice IDs with eight digits in a row too", () => {
    // The scrub every other text goes through would take the digits out of these.
    expect(scrubBankIds(A)).not.toBe(A);
    const texts = rowOf(lineTexts(lineOf(PROPOSAL), WITH_HOLDS), ITEM_COLUMNS);
    const [line] = readLines([ITEM_COLUMNS.map((c) => cell(c)), texts.map((t) => cell(t))], WITH_HOLDS);
    expect(line).toMatchObject({ known: true, key: KEY, holds: { state: "read", data: PROPOSAL } });
  });

  it("keeps every ID a document can have whole, also one that looks like an IBAN in small letters, on drawn IDs", () => {
    const seen = { digits: 0, iban: 0 };
    const draw = (g: Gen) => g.array(16, 16, (h) => h.pick([..."0123456789abcdef", ..."0123456789"])).join("");
    forAll({ seed: 5130, runs: 3000 }, draw, (id) => {
      const [first, ...rest] = PROPOSAL.invoices;
      const holds = { ...PROPOSAL, invoices: [{ ...first!, id }, ...rest] };
      expect(parseHolds(formatHolds(holds, AMAZON_PROPOSAL), AMAZON_PROPOSAL)).toEqual({ state: "read", data: holds });
      if (/\d{8}/.test(id)) seen.digits++;
      if (/^[a-f]{2}\d{2}/.test(id)) seen.iban++;
    });
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(50);
  }, 30_000);

  it("comes back whole from a sheet written through the logged write path, while the log masks it", async () => {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z") });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    const { sheetId } = await fakes.sheet(tool.id).addTab(ITEMS_TAB, [ITEM_COLUMNS.map((c) => cell(c))]);
    const sheets = await withLog(fakes, demoContext(tool)).openSheets(tool);
    const texts = rowOf(lineTexts(lineOf(PROPOSAL), WITH_HOLDS), ITEM_COLUMNS);
    await sheets.writeCells(
      sheetId,
      texts.map((text, col) => ({ row: 1, col, value: { kind: "text", text } })),
    );
    const [line] = readLines(await fakes.sheet(tool.id).readCells(ITEMS_TAB), WITH_HOLDS);
    expect(line).toMatchObject({ holds: { state: "read", data: PROPOSAL } });

    const logged = (await logRows(fakes, toolFolder)).find((r) => r.Column === "Holds")!;
    expect(logged.Masked).toBe("yes");
    expect(JSON.stringify(logged)).not.toContain(A);
  });

  it("can't be stored yet: the registry of kinds names no Holds for it", () => {
    expect(KINDS.get(8)!.holds).toBeUndefined();
    expect(() => lineTexts(lineOf(PROPOSAL))).toThrow("no Holds registered");
  });

  it("is a later version's when a later version wrote it", () => {
    expect(parseHolds('{"v":2,"charges":[]}', AMAZON_PROPOSAL).state).toBe("later");
  });

  it("leaves room below the most characters a Google Sheets cell takes", () => {
    expect(MAX_HOLDS_CHARS).toBeLessThan(50_000);
  });
});

describe("a stored proposal somebody edited", () => {
  it("is read while it is as it was written, with a field a person added left out", () => {
    const text = edited((s) => void (s.charges[0]!.row = 41));
    expect(parseHolds(text, AMAZON_PROPOSAL)).toEqual({ state: "read", data: PROPOSAL });
  });

  it.each<[string, (s: Stored) => void]>([
    ["no charges", (s) => void (s.charges = [])],
    ["charges that aren't a list", (s) => void Object.assign(s, { charges: "none" })],
    ["a charge that is nothing", (s) => void Object.assign(s.charges, { 0: null })],
    ["a date that isn't one", (s) => void (s.charges[0]!.date = "31.02.2026")],
    ["a date in another form", (s) => void (s.charges[0]!.date = "2026-10-11")],
    ["an amount of nothing", (s) => void (s.charges[0]!.cents = 0)],
    ["an amount with half a cent", (s) => void (s.charges[0]!.cents = 47.5)],
    ["an amount in words", (s) => void (s.charges[0]!.cents = "4718")],
    ["a charge with no order", (s) => void (s.charges[0]!.orders = [])],
    ["an order that isn't one", (s) => void (s.charges[0]!.orders = ["12345678"])],
    ["a line with no tab", (s) => void (s.charges[0]!.line = { tab: " ", date: "13.10.2026", place: 1 })],
    ["a line with no place", (s) => void (s.charges[0]!.line = { tab: TAB, date: "13.10.2026", place: 0 })],
    ["no line at all", (s) => void delete s.charges[0]!.line],
    ["no invoices", (s) => void (s.invoices = [])],
    ["an account number as an invoice's ID", (s) => void (s.invoices[0]!.id = "12345678")],
    ["an IBAN as an invoice's ID", (s) => void (s.invoices[0]!.id = IBAN)],
    ["one invoice twice", (s) => void (s.invoices[1]!.id = A)],
    ["an invoice under no order", (s) => void (s.invoices[0]!.orders = [])],
    ["an invoice's total in words", (s) => void (s.invoices[0]!.cents = "47.18")],
    ["items in words", (s) => void (s.invoices[0]!.items = "Kabel")],
    ["an item with no name", (s) => void (s.invoices[0]!.items = { lines: [{ quantity: 1, cents: 1 }], discount: 0 })],
    ["items with no discount", (s) => void (s.invoices[0]!.items = { lines: [] })],
    ["no options", (s) => void (s.options = [])],
    ["an option for one charge of two", (s) => void (s.options[0]!.sets = [[0]])],
    ["a charge with no invoice", (s) => void (s.options[0]!.sets = [[0], []])],
    ["an invoice that isn't there", (s) => void (s.options[0]!.sets = [[0], [9]])],
    ["an unreadable invoice chosen", (s) => void (s.options[0]!.sets = [[0], [2]])],
    ["an invoice twice for one charge", (s) => void (s.options[0]!.sets = [[0, 0], [1]])],
    ["an invoice both chosen and left", (s) => void (s.options[0]!.left = [1, 3])],
    ["an invoice neither chosen nor left", (s) => void (s.options[0]!.left = [])],
    ["an unreadable invoice left", (s) => void (s.options[0]!.left = [2, 3])],
    ["invoices that come to a cent more than their charge", (s) => void (s.charges[0]!.cents = 4717)],
    ["invoices that come to a cent less than their charge", (s) => void (s.invoices[1]!.cents = 899)],
    ["an invoice for two charges that doesn't come to both", (s) => void share(s, 5617)],
    [
      "an invoice for two charges of which one has another too",
      (s) => {
        share(s, 5618);
        s.invoices[1]!.cents = 0;
        s.options[0] = { sets: [[0], [0, 1]], left: [3] };
      },
    ],
    ["a chosen invoice none of its charge's orders lists", (s) => void (s.invoices[0]!.orders = [O2])],
    ["an invoice left under an order no charge has", (s) => void (s.invoices[3]!.orders = [O1, O3])],
    ["an unreadable invoice under an order no charge has", (s) => void (s.invoices[2]!.orders = [O3])],
    ["a charge with an order twice", (s) => void (s.charges[1]!.orders = [O1, O2, O2])],
    ["an invoice with an order twice", (s) => void (s.invoices[1]!.orders = [O1, O1])],
    ["an invoice's total below zero", (s) => void (s.invoices[3]!.cents = -55)],
    ["an item's quantity below zero", (s) => void (s.invoices[0]!.items = itemsWith({ quantity: -1 }))],
    ["an item's amount below zero", (s) => void (s.invoices[0]!.items = itemsWith({ cents: -1 }))],
    ["a discount below zero", (s) => void (s.invoices[0]!.items = { ...itemsWith({}), discount: -300 })],
    ["six options", (s) => void (s.options = Array.from({ length: 6 }, () => s.options[0]!))],
  ])("can't be read with %s, and shows no bank identifier", (_what, change) => {
    const held = parseHolds(edited(change), AMAZON_PROPOSAL);
    expect(held.state).toBe("unreadable");
    expect(JSON.stringify(held)).not.toMatch(/DE00|\d{8}/);
  });

  it("takes one invoice for two charges that come to it, an empty invoice left, and as many options as the rule gives", () => {
    expect(
      parseHolds(
        edited((s) => share(s, 5618)),
        AMAZON_PROPOSAL,
      ).state,
    ).toBe("read");
    expect(
      parseHolds(
        edited((s) => void (s.invoices[3]!.cents = 0)),
        AMAZON_PROPOSAL,
      ).state,
    ).toBe("read");
    const most = edited((s) => void (s.options = Array.from({ length: MAX_OPTIONS }, () => s.options[0]!)));
    expect(parseHolds(most, AMAZON_PROPOSAL).state).toBe("read");
  });

  it("never throws, whatever is in the place of any part of it", () => {
    const junk = [null, 0, -1, 1.5, "", "x", IBAN, true, [], [[]], [null], {}, { lines: null }];
    /** Every place in the value, as a path. */
    const paths = (value: unknown, at: string[] = []): string[][] =>
      typeof value === "object" && value !== null
        ? [at, ...Object.entries(value).flatMap(([k, v]) => paths(v, [...at, k]))]
        : [at];
    const places = paths(JSON.parse(formatHolds(PROPOSAL, AMAZON_PROPOSAL))).filter((p) => p.length > 0);
    const draw = (g: Gen) => ({ path: g.pick(places), value: g.pick(junk) });
    forAll({ seed: 5131, runs: 1500 }, draw, ({ path, value }) => {
      const text = edited((s) => {
        const holder = path.slice(0, -1).reduce<Record<string, unknown>>((o, k) => o[k] as Record<string, unknown>, s);
        holder[path.at(-1)!] = value;
      });
      const held = parseHolds(text, AMAZON_PROPOSAL);
      expect(JSON.stringify(held)).not.toContain(IBAN);
      // What it does read, it can write again.
      if (held.state === "read") expect(formatHolds(held.data, AMAZON_PROPOSAL)).not.toBe("");
    });
  });
});
