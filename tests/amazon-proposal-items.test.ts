// Which Amazon proposals become needs-attention items, which open ones are over, and what each holds. The groups come from
// the proposal rule, and for the runs that see only a part (one tab, a sign-out, an order that can't be read) from the
// run itself on the fakes. Made-up orders, invoices and amounts only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cell, FakeSheets, headerRow, HEADER, type RowSpec, sheetRow } from "../src/sandbox/fakes/sheets";
import { compareDates, formatDate } from "../src/shared/dates";
import { AMAZON_PROPOSAL, type AmazonProposal, MAX_HOLDS_CHARS } from "../src/shared/items/amazon-proposal";
import { formatHolds } from "../src/shared/items/holds";
import { bankLineKey, fingerprintOf, formatKey, type RowSubject } from "../src/shared/items/key";
import { type Kinds, KINDS } from "../src/shared/items/kinds";
import {
  type FoundItem,
  ITEM_COLUMNS,
  type ItemLine,
  type LineToWrite,
  lineTexts,
  newLine,
  readLines,
  rowOf,
} from "../src/shared/items/line";
import { EURO_MONEY, formatMoney } from "../src/shared/money";
import { parseMoneyFormat } from "../src/shared/program-format";
import { AmazonSessionError } from "../src/tools/amazon-receipts/amazon/errors";
import { type Choice, planChosenSets } from "../src/tools/amazon-receipts/chosen-sets";
import { type DocumentItems, itemsNote } from "../src/tools/amazon-receipts/invoices/items";
import {
  type AmazonItemPlan,
  type AmazonItemsInput,
  type AmazonLine,
  type AmazonTab,
  amazonTab,
  planAmazonItems,
} from "../src/tools/amazon-receipts/proposal-items";
import { type LoadedDocument, runAmazonReceipts, type RunOptions } from "../src/tools/amazon-receipts/run";
import { proposalParts, proposeCombinations } from "../src/tools/amazon-receipts/sum-proposals";
import {
  AUGUST,
  FakeAmazon,
  FakeDrive,
  FakeMerge,
  filledCell,
  folderPath,
  inv,
  JULY,
  O1,
  O2,
  O3,
  TEST_DRIVE,
  TEST_SHEET,
  tx,
} from "./amazon-receipts-fakes";
import { forAll, forAllAsync, type Gen } from "./helpers/property";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const ADDED = "2026-08-14T15:20:05+02:00";
const IBAN = "DE00123456781234567890";
/** A made-up card's and account's numbers, put together here so no file holds one whole (as in guard-plants.ts). */
const CARD = ["4000", "1234", "5678", "9010"];
const ACCOUNT = ["Konto", "555", "666"].join(" ");
const FORMATS = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" } as const;
const RECEIPT = "The bank line has a receipt";
const CHANGED = "The Amazon charges or invoices changed";
const GONE = "The bank line is gone, or its date or amount changed";

/** An invoice's ID as a run makes it, 16 characters of hex, each with eight digits in a row. */
const hex = (n: number): string => `${n.toString(16).padStart(4, "0")}12345678abcd`;
const invoice = (n: number, cents: number | null, orderId = O1, items?: DocumentItems | null): LoadedDocument =>
  inv(orderId, hex(n), cents, "invoice", items);

/** The registry as it is once the kind registers what it holds. */
const WITH_HOLDS: Kinds = new Map([...KINDS, [8, { ...KINDS.get(8)!, holds: AMAZON_PROPOSAL }]]);

/** A bank line and its Amazon charge, both of 2026, and in July unless told. */
interface Charge {
  cents: number;
  /** The bank line's day; Amazon's is two days before. */
  day?: number;
  tab?: string;
  orders?: string[];
  receipt?: boolean;
}

/** The two month tabs with these charges, as a run reads them. */
function tabsOf(charges: readonly Charge[]) {
  return [JULY, AUGUST].map((tab) => {
    const mine = charges.filter((c) => (c.tab ?? JULY) === tab);
    const month = tab === JULY ? "07" : "08";
    const specs = mine.map((c) =>
      sheetRow({
        date: `${String(c.day ?? 10).padStart(2, "0")}.${month}.2026`,
        amount: formatMoney(c.cents),
        ...(c.receipt ? { receipt: filledCell("demo-file") } : {}),
      }),
    );
    const read = amazonTab(tab, [headerRow(HEADER), ...specs], "Amazon", EURO_MONEY);
    return { read, rows: read.lines.map((line, i) => ({ line, charge: mine[i]! })) };
  });
}
const linesIn = ({ tabs }: Pick<AmazonItemsInput, "tabs">): AmazonLine[] => tabs.flatMap((t) => t.lines);
/** July's tab alone, with these lines. */
const july = (lines: AmazonLine[]): AmazonTab[] => [{ title: JULY, lines, others: [] }];

/** What a run says of charges that none of these invoices settles: the rule's groups, with nothing filled. */
function inputOf(
  charges: readonly Charge[],
  documents: readonly LoadedDocument[],
  over: Partial<NonNullable<AmazonItemsInput["run"]>> = {},
  stored: readonly ItemLine[] = [],
): AmazonItemsInput {
  const tabs = tabsOf(charges);
  const entries = tabs
    .flatMap((t) => t.rows)
    .map(({ line, charge }) => {
      const month = charge.tab === AUGUST ? 8 : 7;
      const transaction = tx({ cents: charge.cents, day: (charge.day ?? 10) - 2, month, orderIds: charge.orders });
      const mine = documents.filter((d) => transaction.orderIds.includes(d.orderId));
      const choice = { kind: "ambiguous-invoice" as const, candidates: mine };
      return { row: line.row, transaction, documents: mine, choice, open: !line.row.hasReceipt };
    });
  return {
    run: {
      scope: { tab: null, since: null },
      fatal: null,
      sessionLapsed: null,
      filled: [],
      needsYou: entries
        .filter((e) => e.open)
        .map((e) => ({
          kind: "ambiguous-invoice",
          row: e.row,
          orderIds: e.transaction.orderIds,
          candidates: e.documents,
        })),
      proposedCombinations: proposeCombinations(entries),
      notLoaded: [],
      notTold: [],
      ...over,
    },
    tabs: tabs.map((t) => t.read),
    stored,
    vendorName: "Amazon",
    formats: FORMATS,
  };
}

const plan = (...args: Parameters<typeof inputOf>): AmazonItemPlan => planAmazonItems(inputOf(...args));

/** The tab's lines, stored and read back. */
const stored = (lines: readonly LineToWrite[]): ItemLine[] =>
  readLines(
    [ITEM_COLUMNS, ...lines.map((l) => rowOf(lineTexts(l, WITH_HOLDS), ITEM_COLUMNS))].map((r) =>
      r.map((t) => cell(t)),
    ),
    WITH_HOLDS,
  );
const openLines = (items: readonly FoundItem[]) => items.map((i) => newLine(i, ADDED));
const keys = (items: readonly FoundItem[]) => items.map((i) => formatKey(i.key));
const holdsOf = (item: FoundItem) => item.holds as AmazonProposal;
const settled = (p: AmazonItemPlan) => p.settle.map((s) => [formatKey(s.line.key), s.how]);

const PAIR = [invoice(1, 1000), invoice(2, 2615), invoice(3, 77), invoice(4, null)];

describe("the items a group gives", () => {
  it("is one for a charge with one fitting set, as the ticket words it, with this key", () => {
    const { raise, settle, notRaised } = plan([{ cents: 3615, day: 13 }], PAIR);
    expect([raise.length, settle, notRaised]).toEqual([1, [], []]);
    expect(raise[0]).toMatchObject({
      month: { year: 2026, month: 7 },
      what: "Amazon, 13.07.2026, €36.15: invoices that add up to it",
      where: JULY,
      waitFrom: null,
    });
    // Stored as it is and never made another way, so a rejected proposal stays away.
    expect(keys(raise)).toEqual(["8/row:(7) July 2026|13.07.2026|3615|1#ocqfpzk"]);
    const invoices = PAIR.map((i) => `invoice ${i.id} ${i.totalCents ?? "unreadable"}`);
    expect(fingerprintOf([`charge 11.07.2026 3615 ${O1}`, ...invoices])).toBe("ocqfpzk");
  });

  it("names the line in the program's own formats", () => {
    const input = inputOf([{ cents: 3615, day: 13 }], PAIR);
    const formats = { moneyFormat: parseMoneyFormat("1.234,56 $")!, dateFormat: "MM/DD/YYYY" } as const;
    expect(planAmazonItems({ ...input, formats }).raise[0]!.what).toBe(
      "Amazon, 07/13/2026, 36,15 $: invoices that add up to it",
    );
  });

  it("is one per charge that still needs a receipt, each holding the whole group", () => {
    const charges = [
      { cents: 1000, day: 9 },
      { cents: 2615, day: 10, receipt: true },
      { cents: 77, day: 11 },
    ];
    const { raise } = plan(charges, PAIR);
    expect(raise.map((i) => (i.key.subject as RowSubject).cents)).toEqual([1000, 77]);
    expect(raise[1]!.holds).toEqual(raise[0]!.holds);
    expect(holdsOf(raise[0]!).charges.map((c) => c.cents)).toEqual([1000, 2615, 77]);
    // Each is known by its own charge.
    expect(new Set(raise.map((i) => i.key.fingerprint)).size).toBe(2);
  });

  it("is none, with a line, when an invoice of its orders has a total below zero", () => {
    const { raise, notRaised } = plan([{ cents: 3615, day: 13 }], [...PAIR, invoice(5, -100)]);
    expect(raise).toEqual([]);
    expect(notRaised).toEqual([
      {
        reason: "below-zero",
        text: "Amazon, 13.07.2026, €36.15: an invoice of its orders has a total below zero, so nothing is proposed",
      },
    ]);
  });

  it("is refused when the run names no invoices for a charge it proposes for, as its key would be another", () => {
    expect(() => plan([{ cents: 3615, day: 13 }], PAIR, { needsYou: [] })).toThrow("named no invoices");
  });

  it("is one with five options, and none with six", () => {
    const pairs = (n: number) => Array.from({ length: n }, (_, i) => invoice(i + 1, 500));
    // Any one of n equal invoices fits, so there are n options.
    const five = plan([{ cents: 500, day: 13 }], pairs(5));
    expect(five.raise.map((i) => holdsOf(i).options.length)).toEqual([5]);
    const six = plan([{ cents: 500, day: 13 }], pairs(6));
    expect(six.raise).toEqual([]);
    expect(six.notRaised).toEqual([
      {
        reason: "too-many-options",
        text: "Amazon, 13.07.2026, €5.00: more than 5 sets of invoices add up to it, so none is proposed",
      },
    ]);
  });

  it("is none with eleven invoices, though ten may be proposed", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => invoice(i + 1, 2 ** i));
    expect(plan([{ cents: 3, day: 13 }], many(10)).raise).toHaveLength(1);
    const { raise, notRaised } = plan([{ cents: 3, day: 13 }], many(11));
    expect(raise).toEqual([]);
    expect(notRaised).toEqual([
      {
        reason: "too-many-invoices",
        text: "Amazon, 13.07.2026, €0.03: its orders have 11 invoices, more than the 10 that are tried, so none is proposed",
      },
    ]);
  });

  it("is none with no fitting set, and guesses nothing from items that seem to match", () => {
    const priced = (n: number, cents: number, gross: number) =>
      invoice(n, cents, O1, {
        items: [{ name: "Lampe", quantity: 1, grossCents: gross }],
        discountCents: gross - cents,
      });
    // An item of the charge's very amount, on an invoice that comes to a cent less.
    const { raise, notRaised } = plan(
      [
        { cents: 3615, day: 13 },
        { cents: 5000, day: 14, receipt: true },
      ],
      [priced(1, 3614, 3615), priced(2, 4999, 5000)],
    );
    expect(raise).toEqual([]);
    // One line, naming the charge that needs a receipt and not the one that has it.
    expect(notRaised).toEqual([
      { reason: "none", text: "Amazon, 13.07.2026, €36.15: no invoices add up to it to the cent" },
    ]);
  });

  it("is none, with one line for the group, when two charges fit nothing", () => {
    const { notRaised } = plan(
      [
        { cents: 5, day: 13 },
        { cents: 6, day: 14 },
      ],
      PAIR,
    );
    expect(notRaised.map((n) => n.text)).toEqual([
      "Amazon, 13.07.2026, €0.05 and Amazon, 14.07.2026, €0.06: no invoices add up to them to the cent",
    ]);
  });

  it("is none for a row that isn't the one the run matched any more, with a line that says so", () => {
    const input = inputOf([{ cents: 3615, day: 13 }], PAIR);
    const text = "Amazon, 13.07.2026, €36.15: its bank line can't be told in the finance sheet, so nothing is proposed";
    const [line] = linesIn(input);
    for (const now of [
      { ...line!, row: { ...line!.row, amountCents: 3616 } },
      { ...line!, row: { ...line!.row, date: { year: 2026, month: 7, day: 12 } } },
      { ...line!, row: { ...line!.row, orderId: O2 } },
      { ...line!, subject: null },
      { ...line!, row: { ...line!.row, rowIndex: 9 } },
    ]) {
      const { raise, notRaised } = planAmazonItems({ ...input, tabs: july([now]) });
      expect([raise, notRaised]).toEqual([[], [{ reason: "no-line", text }]]);
    }
  });

  it("is none for a row filled since the run matched it", () => {
    const input = inputOf([{ cents: 3615, day: 13 }], PAIR);
    const [line] = linesIn(input);
    const filled = { ...line!, row: { ...line!.row, hasReceipt: true } };
    expect(planAmazonItems({ ...input, tabs: july([filled]) })).toEqual({ raise: [], settle: [], notRaised: [] });
  });
});

describe("the key", () => {
  it("depends on no order in the lists, and changes with an invoice of the charge's own orders alone, on drawn groups", () => {
    const shuffled = <T>(g: Gen, list: readonly T[]): T[] => {
      const rest = [...list];
      return list.map(() => rest.splice(g.int(0, rest.length - 1), 1)[0]!);
    };
    const draw = (g: Gen) => {
      const w = drawWorld(g);
      return { ...w, mixed: shuffled(g, w.documents), first: g.int(0, w.documents.length - 1) };
    };
    let raised = 0;
    const kept = { same: 0, other: 0 };
    forAll({ seed: 5132, runs: 1500 }, draw, ({ charges, documents, mixed, first }) => {
      const input = inputOf(charges, documents);
      const before = keys(planAmazonItems(input).raise);
      raised += before.length;
      const groups = input.run!.proposedCombinations.map((group) => ({
        ...group,
        invoices: [...group.invoices].reverse(),
        charges: group.charges.map((c) => ({
          ...c,
          transaction: { ...c.transaction, orderIds: [...c.transaction.orderIds].reverse() },
        })),
      }));
      expect(keys(plan(charges, mixed).raise)).toEqual(before);
      const needsYou = input.run!.needsYou.map((n) =>
        n.kind === "ambiguous-invoice" ? { ...n, candidates: [...n.candidates].reverse() } : n,
      );
      const turned = { ...input.run!, proposedCombinations: groups, needsYou };
      expect(keys(planAmazonItems({ ...input, run: turned }).raise)).toEqual(before);
      // Another total on one invoice: an item keeps its key when none of its own charge's orders lists it.
      const other = documents.map((d) => (d.id === documents[first]!.id ? { ...d, totalCents: 987_654 } : d));
      const seen = new Set(before);
      const touched = new Set(documents.filter((d) => d.id === documents[first]!.id).map((d) => d.orderId));
      const changed = inputOf(charges, other);
      for (const item of planAmazonItems(changed).raise) {
        const { row } = linesIn(changed).find(
          (l) => bankLineKey(l.subject!) === bankLineKey(item.key.subject as RowSubject),
        )!;
        const own = orderOf(changed, row.tab, row.rowIndex).some((o) => touched.has(o));
        // One with no proposal before has no key to keep.
        if (own) expect(seen).not.toContain(formatKey(item.key));
        else if (before.some((k) => k.includes(bankLineKey(item.key.subject as RowSubject))))
          expect(seen).toContain(formatKey(item.key));
        kept[own ? "other" : "same"]++;
      }
    });
    expect(raised).toBeGreaterThan(200);
    expect(Math.min(kept.same, kept.other)).toBeGreaterThan(40);
  }, 30_000);
});

/** Up to four charges and six invoices on three orders. Few amounts, so sets often fit and rows are often equal. */
function drawWorld(g: Gen): { charges: Charge[]; documents: LoadedDocument[] } {
  const orders = (h: Gen, p: number): string[] => {
    const some = [O1, O2, O3].filter(() => h.bool(p));
    return some.length > 0 ? some : [h.pick([O1, O2, O3])];
  };
  const charges = g.array(1, 4, (h) => ({
    cents: h.pick([500, 800, 1300]),
    day: h.pick([9, 10]),
    tab: h.pick([JULY, AUGUST]),
    orders: orders(h, 0.3),
    receipt: h.bool(0.2),
  }));
  const documents = g
    .array(1, 6, (h) => ({ cents: h.pick([500, 500, 800, 300, null]), under: orders(h, 0.3) }))
    .flatMap(({ cents, under }, n) => under.map((o) => invoice(n + 1, cents, o)));
  return { charges, documents };
}

describe("an item the admin called not right", () => {
  const charge = [{ cents: 3615, day: 13 }];
  const [item] = plan(charge, PAIR).raise;
  const over = { resolved: ADDED, resolvedBy: { person: "The admin" } };
  const rejected = stored([{ ...newLine(item!, ADDED), ...over, dismissedBecause: "Not right" }]);

  it("isn't raised again while its charges and invoices are the same", () => {
    expect(plan(charge, PAIR, {}, rejected)).toEqual({ raise: [], settle: [], notRaised: [] });
  });

  it.each([
    ["a new invoice", [...PAIR, invoice(5, 9999)]],
    ["a changed total", [...PAIR.slice(0, 2), invoice(3, 78), PAIR[3]!]],
    ["an unreadable total that becomes readable", [...PAIR.slice(0, 3), invoice(4, 1)]],
    ["an invoice replaced by one with the same total", [invoice(9, 1000), ...PAIR.slice(1)]],
    ["an invoice gone", PAIR.slice(0, 3)],
  ])("makes way for a new item with %s", (_what, documents) => {
    const { raise, settle } = plan(charge, documents, {}, rejected);
    expect(raise).toHaveLength(1);
    expect(keys(raise)).not.toEqual([formatKey(item!.key)]);
    expect(settle).toEqual([]);
  });

  it("stays away when only another charge of its group, or that one's invoices, changed", () => {
    const pair = [
      { cents: 3615, day: 13 },
      { cents: 900, day: 14, orders: [O1, O2] },
    ];
    const documents = [...PAIR, invoice(5, 400, O2), invoice(6, 500, O2)];
    const [mine, other] = plan(pair, documents).raise;
    const lines = stored([{ ...newLine(mine!, ADDED), ...over, dismissedBecause: "Not right" }]);
    const more = [...documents, invoice(7, 123, O2)];
    expect(keys(plan(pair, more, {}, lines).raise)).not.toContain(formatKey(mine!.key));
    expect(keys(plan(pair, more, {}, lines).raise)).toHaveLength(1);
    expect(keys(plan(pair, documents, {}, lines).raise)).toEqual([formatKey(other!.key)]);
    expect(plan(pair.slice(0, 1), documents, {}, lines).raise).toEqual([]);
  });

  it("is told from one that closed for another cause, which comes back with it", () => {
    const closed = stored([{ ...newLine(item!, ADDED), ...over, how: CHANGED }]);
    expect(keys(plan(charge, PAIR, {}, closed).raise)).toEqual([formatKey(item!.key)]);
  });
});

describe("an open item", () => {
  const charges = [{ cents: 3615, day: 13 }];
  const { raise } = plan(charges, PAIR);
  const [key] = keys(raise);
  const open = stored(openLines(raise));

  it("stays, and isn't raised twice, while nothing changed", () => {
    expect(plan(charges, PAIR, {}, open)).toEqual({ raise: [], settle: [], notRaised: [] });
  });

  it("closes when its row has a receipt, and when this run gave it one", () => {
    expect(settled(plan([{ ...charges[0]!, receipt: true }], PAIR, {}, open))).toEqual([[key, RECEIPT]]);
    const input = inputOf(charges, PAIR, {}, open);
    const filled = [{ row: linesIn(input)[0]!.row }] as NonNullable<AmazonItemsInput["run"]>["filled"];
    const run = { ...input.run!, filled, needsYou: [], proposedCombinations: [] };
    expect(settled(planAmazonItems({ ...input, run }))).toEqual([[key, RECEIPT]]);
  });

  it("closes when the group changed, whether the new group has a proposal, none, or no invoice left", () => {
    const again = plan(charges, [...PAIR, invoice(5, 9999)], {}, open);
    expect(settled(again)).toEqual([[key, CHANGED]]);
    expect(again.raise).toHaveLength(1);
    const none = plan(charges, [invoice(1, 1000)], {}, open);
    expect([settled(none), none.raise, none.notRaised.length]).toEqual([[[key, CHANGED]], [], 1]);
    // The rule gives no group at all without an invoice, and the run says that the charge has none.
    const gone = plan(charges, [], {}, open);
    expect([settled(gone), gone.raise, gone.notRaised]).toEqual([[[key, CHANGED]], [], []]);
    const noDocument = inputOf(charges, [], {}, open);
    const needsYou = noDocument.run!.needsYou.map((n) => ({
      kind: "no-document" as const,
      row: n.row,
      orderIds: [O1],
    }));
    expect(settled(planAmazonItems({ ...noDocument, run: { ...noDocument.run!, needsYou } }))).toEqual([
      [key, CHANGED],
    ]);
  });

  it("closes when its one invoice left is shared and can't be read, unless its order couldn't be loaded", () => {
    const { row } = linesIn(inputOf(charges, PAIR))[0]!;
    const needsYou = [{ kind: "shared-total-unknown" as const, row, orderId: O1, charges: 2 }];
    const said = { needsYou, proposedCombinations: [] };
    expect(settled(plan(charges, PAIR, said, open))).toEqual([[key, CHANGED]]);
    expect(plan(charges, PAIR, { ...said, notLoaded: [O1] }, open).settle).toEqual([]);
    expect(plan(charges, PAIR, { ...said, notLoaded: [O2] }, open).settle).toHaveLength(1);
  });

  it("closes when its bank line is gone from a tab that was read, also in a run of part, and stays when it wasn't", () => {
    const input = inputOf([{ cents: 100, day: 5, receipt: true }], [], {}, open);
    expect(settled(planAmazonItems(input))).toEqual([[key, GONE]]);
    const part = { ...input.run!, scope: { tab: AUGUST, since: null } };
    expect(settled(planAmazonItems({ ...input, run: part }))).toEqual([[key, GONE]]);
    expect(settled(planAmazonItems({ ...input, tabs: july([]) }))).toEqual([[key, GONE]]);
    expect(planAmazonItems({ ...input, tabs: input.tabs.filter((t) => t.title !== JULY) }).settle).toEqual([]);
    expect(planAmazonItems({ ...input, run: null }).settle).toEqual([]);
  });

  it("closes, and says so, when its bank line has another vendor", () => {
    const rows = [sheetRow({ vendor: "Example Bakery", date: "13.07.2026", amount: "€36.15" })];
    const tab = amazonTab(JULY, [headerRow(HEADER), ...rows], "Amazon", EURO_MONEY);
    const input = { ...inputOf([], [], {}, open), tabs: [tab] };
    expect(settled(planAmazonItems(input))).toEqual([[key, "The bank line has another vendor now"]]);
  });

  it("stays when the run couldn't tell the row's charge or read its order", () => {
    const { row } = linesIn(inputOf(charges, PAIR))[0]!;
    const needsYou = [
      [{ kind: "unmatched" as const, row }],
      [{ kind: "ambiguous" as const, row, candidates: [] }],
      [{ kind: "error" as const, row, message: "Cannot read the order" }],
      // A stopped filing names it nowhere.
      [],
    ];
    for (const said of needsYou) {
      const seen = plan(charges, PAIR, { needsYou: said, proposedCombinations: [] }, open);
      expect(seen).toEqual({ raise: [], settle: [], notRaised: [] });
    }
  });

  it.each([
    [
      "notLoaded",
      "not-loaded",
      "an order of a charge linked to it couldn't be loaded, so this run worked out no proposal",
    ],
    [
      "notTold",
      "not-told",
      "a bank line that may share its orders fits more than one Amazon charge, so this run worked out no proposal",
    ],
  ] as const)("stays, with a line that says why, when its group may lack a charge (%s)", (list, reason, why) => {
    const more = [...PAIR, invoice(5, 9999)];
    const line = { reason, text: `Amazon, 13.07.2026, €36.15: ${why}` };
    expect(plan(charges, more, { [list]: [O1] }, open)).toEqual({ raise: [], settle: [], notRaised: [line] });
    expect(plan(charges, more, { [list]: [O2] }, open).settle).toHaveLength(1);
    expect(plan(charges, [], { [list]: [O1] }, open).settle).toEqual([]);
    // Nobody waits for one that has its receipt.
    expect(plan([{ ...charges[0]!, receipt: true }], more, { [list]: [O1] }).notRaised).toEqual([]);
  });

  describe("when a line was put in above while the run went on, so its row is the one the run gave to another charge", () => {
    const charges = [{ cents: 1000 }, { cents: 2000, orders: [O2] }];
    const documents = [invoice(1, 400), invoice(2, 600), invoice(3, 1), invoice(8, 1, O2), invoice(9, 2, O2)];
    const ran = inputOf(charges, documents);
    const now = {
      ...ran,
      tabs: tabsOf([{ cents: 300 }, ...charges]).map((t) => t.read),
      stored: stored(openLines(planAmazonItems(ran).raise)),
    };

    it("stays, though the run found no proposal for that charge", () => {
      expect(now.stored).toHaveLength(1);
      expect(planAmazonItems(now).settle).toEqual([]);
    });

    it("stays, though the run filled that charge's row", () => {
      const { needsYou, proposedCombinations } = ran.run!;
      const filled = [{ row: linesIn(ran)[1]!.row }] as unknown as NonNullable<AmazonItemsInput["run"]>["filled"];
      const run = {
        ...ran.run!,
        filled,
        needsYou: needsYou.slice(0, 1),
        proposedCombinations: proposedCombinations.slice(0, 1),
      };
      expect(planAmazonItems({ ...now, run }).settle).toEqual([]);
    });
  });

  it("is brought up to date when an option in its cell isn't one of the group's", () => {
    const ran = inputOf([{ cents: 1000 }], [invoice(1, 400), invoice(2, 600), invoice(3, 1000), invoice(5, 1000)]);
    const [item] = planAmazonItems(ran).raise;
    const holds = holdsOf(item!);
    expect(holds.options.length).toBeGreaterThan(1);
    const edited = { ...item!, holds: { ...holds, options: holds.options.map(() => holds.options[0]!) } };
    const { settle, raise } = planAmazonItems({ ...ran, stored: stored(openLines([edited])) });
    expect(settle.map((s) => s.how)).toEqual([CHANGED]);
    expect(raise.map((i) => i.holds)).toEqual([holds]);
  });

  describe("whose key is the same while its group is another", () => {
    const group = [...charges, { cents: 900, day: 14 }];
    const documents = [...PAIR, invoice(5, 400), invoice(6, 500)];
    const [before] = plan(group, documents).raise;
    const lines = stored(openLines([before!]));

    it("closes and is raised again, under its key, holding what the group gives now", () => {
      const now = plan([charges[0]!, { ...group[1]!, day: 15 }], documents, {}, lines);
      expect(settled(now)).toEqual([[formatKey(before!.key), CHANGED]]);
      const [again] = now.raise.filter((i) => formatKey(i.key) === formatKey(before!.key));
      expect(holdsOf(again!).charges.map((c) => c.line?.date)).toEqual(["13.07.2026", "15.07.2026"]);
      // Closed first and then added, it is open, and the next run changes nothing.
      const after = stored([{ ...newLine(before!, ADDED), resolved: ADDED, how: CHANGED }, ...openLines(now.raise)]);
      expect(plan([charges[0]!, { ...group[1]!, day: 15 }], documents, {}, after)).toEqual({
        raise: [],
        settle: [],
        notRaised: [],
      });
    });

    it("closes for good when the group has no proposal any more", () => {
      const now = plan([charges[0]!, { cents: 901, day: 14 }], documents, {}, lines);
      expect([settled(now), now.raise]).toEqual([[[formatKey(before!.key), CHANGED]], []]);
      expect(now.notRaised.map((n) => n.reason)).toEqual(["none"]);
    });

    it("is brought up to date when somebody edited its Holds, also to nothing, and every open line of it closes", () => {
      for (const holds of [{ state: "unreadable" as const, text: "" }, { state: "none" as const }]) {
        const twice = stored([...openLines([before!]), ...openLines([before!])]);
        const edited = twice.map((l) => (l.known ? { ...l, holds } : l));
        const now = plan(group, documents, {}, edited);
        expect(now.settle.map((s) => [s.line.row, s.how])).toEqual([
          [2, CHANGED],
          [3, CHANGED],
        ]);
        expect(keys(now.raise)).toContain(formatKey(before!.key));
      }
    });

    it("stays when a later version wrote its Holds, and when only how its items read is another", () => {
      const later = lines.map((l) => (l.known ? { ...l, holds: { state: "later" as const, text: "" } } : l));
      const other = [charges[0]!, { ...group[1]!, day: 15 }];
      expect(plan(other, documents, {}, later).settle).toEqual([]);
      expect(keys(plan(other, documents, {}, later).raise)).not.toContain(formatKey(before!.key));
      const items = { items: [{ name: "Kabel", quantity: 1, grossCents: 1000 }], discountCents: 0 };
      const read = documents.map((d) => (d.id === hex(1) ? { ...d, items } : d));
      expect(plan(group, read, {}, lines).settle).toEqual([]);
    });
  });

  it("is left alone by a run without Amazon, and by one that never got to it, even with a receipt on its row", () => {
    const filled = [{ ...charges[0]!, receipt: true }];
    const nothing = { raise: [], settle: [], notRaised: [] };
    expect(planAmazonItems({ ...inputOf(filled, PAIR, {}, open), run: null })).toEqual(nothing);
    expect(plan(filled, PAIR, { fatal: "Signed out", sessionLapsed: "signin" as const }, open)).toEqual(nothing);
  });

  it("closes only for a receipt in a run of one tab, from a day on, or signed out on the way", () => {
    const more = [...PAIR, invoice(5, 9999)];
    for (const part of [
      { scope: { tab: JULY, since: null } },
      { scope: { tab: null, since: { year: 2026, month: 7, day: 1 } } },
      { sessionLapsed: "signin" as const },
    ]) {
      expect(plan(charges, more, part, open)).toEqual({ raise: [], settle: [], notRaised: [] });
      expect(settled(plan([{ ...charges[0]!, receipt: true }], more, part, open))).toEqual([[key, RECEIPT]]);
    }
  });

  it("closes every open line of its key, and leaves other kinds and a later version's line alone", () => {
    const twice = stored([...openLines(raise), ...openLines(raise)]);
    const filled = [{ ...charges[0]!, receipt: true }];
    expect(plan(filled, PAIR, {}, twice).settle.map((s) => s.line.row)).toEqual([2, 3]);
    const other = stored([{ ...newLine(raise[0]!, ADDED), key: { ...raise[0]!.key, kind: 9 }, holds: null }]);
    expect(plan(filled, PAIR, {}, other).settle).toEqual([]);
    const later = twice.map((l) => (l.known ? { ...l, holds: { state: "later" as const, text: "" } } : l));
    expect(plan(filled, PAIR, {}, later).settle).toEqual([]);
  });

  it("is kept, closed for a cause that is so, or replaced, whatever became of it, on drawn runs", () => {
    const draw = (g: Gen) => {
      const { charges: before, documents } = drawWorld(g);
      const after = before
        .filter(() => g.bool(0.9))
        .map((c) => ({
          ...c,
          receipt: c.receipt || g.bool(0.25),
          orders: g.bool(0.9) ? c.orders : [O1],
          day: g.bool(0.8) ? c.day : 11,
        }));
      const now = g.bool(0.6) ? documents : documents.filter((d) => d.id !== documents[0]!.id);
      return {
        before,
        documents,
        after,
        now,
        rejected: g.array(8, 8, (h) => h.bool(0.3)),
        amazon: g.bool(0.9),
        part: g.pick(["whole", "whole", "whole", "whole", "tab", "since", "lapsed", "fatal"] as const),
        notLoaded: g.bool(0.15) ? [g.pick([O1, O2, O3])] : [],
        notTold: g.bool(0.15) ? [g.pick([O1, O2, O3])] : [],
        unreadTab: g.bool(0.3),
      };
    };
    const seen: Record<string, number> = {};
    const count = (what: string) => (seen[what] = (seen[what] ?? 0) + 1);
    forAll({ seed: 5133, runs: 3000 }, draw, (d) => {
      const first = plan(d.before, d.documents).raise;
      const lines = stored(
        first.map((item, i) => ({
          ...newLine(item, ADDED),
          ...(d.rejected[i] ? { resolved: ADDED, dismissedBecause: "Not right" } : {}),
        })),
      );
      const over = {
        whole: {},
        tab: { scope: { tab: JULY, since: null } },
        since: { scope: { tab: null, since: { year: 2026, month: 1, day: 1 } } },
        lapsed: { sessionLapsed: "signin" as const },
        fatal: { sessionLapsed: "signin" as const, fatal: "Signed out" },
      }[d.part];
      const run = { ...over, notLoaded: d.notLoaded, notTold: d.notTold };
      const all = inputOf(d.after, d.now, run, lines);
      const input = d.unreadTab ? { ...all, tabs: all.tabs.filter((t) => t.title !== AUGUST) } : all;
      const { raise: raised, settle, notRaised } = planAmazonItems(d.amazon ? input : { ...input, run: null });
      const how = new Map(settle.map((s) => [formatKey(s.line.key), s.how]));

      // What is so, worked out apart from the planner: for each line in a group, the group and the line's own part of it.
      const groupsOf = (i: AmazonItemsInput, documents: readonly LoadedDocument[]) =>
        new Map(
          i.run!.proposedCombinations.flatMap((group) => {
            const lineOf = (row: { tab: string; rowIndex: number }) =>
              linesIn(i).find((l) => l.row.tab === row.tab && l.row.rowIndex === row.rowIndex);
            const bank = group.charges.map((c) => {
              const line = lineOf(c.row);
              return line ? bankLineKey(line.subject!) : null;
            });
            const facts = JSON.stringify([bank, proposalParts(group)]);
            return group.charges.flatMap((c, at) => {
              if (bank[at] === null) return [];
              const { date, orderIds } = c.transaction;
              const listed = documents
                .filter((x) => orderIds.includes(x.orderId))
                .map((x) => `${x.id} ${x.totalCents}`);
              const own = JSON.stringify([date, [...orderIds].sort(), [...new Set(listed)].sort()]);
              const proposed = group.outcome.kind === "proposal";
              const lacks = group.orderIds.some((o) => [...d.notLoaded, ...d.notTold].includes(o));
              return [[bank[at]!, { facts, own, proposed, lacks }] as const];
            });
          }),
        );
      const [was, is] = [groupsOf(inputOf(d.before, d.documents), d.documents), groupsOf(input, d.now)];
      const told = d.amazon && d.part === "whole";
      for (const [i, item] of first.entries()) {
        const line = bankLineKey(item.key.subject as RowSubject);
        const now = linesIn(input).find((l) => bankLineKey(l.subject!) === line);
        const group = is.get(line);
        const orders = now ? orderOf(input, now.row.tab, now.row.rowIndex) : [];
        const lacks = group ? group.lacks : orders.some((o) => [...d.notLoaded, ...d.notTold].includes(o));
        const isSame = group?.proposed === true && group.facts === was.get(line)!.facts;
        const expected =
          d.rejected[i] || !d.amazon || d.part === "fatal"
            ? undefined
            : now === undefined
              ? d.unreadTab && (item.key.subject as RowSubject).tab === AUGUST
                ? undefined
                : GONE
              : now.row.hasReceipt
                ? RECEIPT
                : told && !lacks && !isSame
                  ? CHANGED
                  : undefined;
        expect([formatKey(item.key), how.get(formatKey(item.key))]).toEqual([formatKey(item.key), expected]);
        const isReplaced = expected === CHANGED && keys(raised).includes(formatKey(item.key));
        count(d.rejected[i] ? "rejected" : isReplaced ? "replaced" : (expected ?? (now ? "kept" : "not read")));
      }
      expect(settle).toHaveLength(how.size);

      // Raised: each charge in need of a receipt that has a proposal, but for one rejected, or open and as it was.
      const proposed = linesIn(input).flatMap((l) => {
        const line = bankLineKey(l.subject!);
        const group = is.get(line);
        if (!told || !group || group.lacks || l.row.hasReceipt || !group.proposed) return [];
        const at = first.findIndex((f) => bankLineKey(f.key.subject as RowSubject) === line);
        const isKnown = at >= 0 && was.get(line)!.own === group.own;
        return isKnown && (d.rejected[at] || was.get(line)!.facts === group.facts) ? [] : [line];
      });
      expect(raised.map((r) => bankLineKey(r.key.subject as RowSubject)).sort()).toEqual(proposed.sort());
      // Told: each group with a charge in need of a receipt that may lack another.
      const left = told
        ? new Set([...is].filter(([k, g]) => g.lacks && !lineNow(input, k).hasReceipt).map(([, g]) => g.facts))
        : new Set();
      if (!d.unreadTab)
        expect(notRaised.filter((n) => n.reason === "not-loaded" || n.reason === "not-told")).toHaveLength(left.size);
      for (const r of raised) {
        count("raised");
        expect(() => lineTexts(newLine(r, ADDED), WITH_HOLDS)).not.toThrow();
      }
    });
    expect(Object.keys(seen).sort()).toEqual(
      [CHANGED, RECEIPT, GONE, "kept", "not read", "raised", "rejected", "replaced"].sort(),
    );
    expect(Object.entries(seen).filter(([, n]) => n <= 10)).toEqual([]);
  }, 30_000);
});

/** The held charge that the item is for: the one whose bank line is its key's. */
function ownCharge(item: Pick<FoundItem, "key" | "holds">): AmazonProposal["charges"][number] {
  const mine = bankLineKey(item.key.subject as RowSubject);
  const own = (item.holds as AmazonProposal).charges.filter(
    (c) => c.line && `row:${c.line.tab}|${c.line.date}|${c.cents}|${c.line.place}` === mine,
  );
  expect(own).toHaveLength(1);
  return own[0]!;
}

/** The row of a bank line now. */
function lineNow(input: AmazonItemsInput, line: string): AmazonLine["row"] {
  return linesIn(input).find((l) => bankLineKey(l.subject!) === line)!.row;
}

/** The orders of the charge the run named for a row it couldn't settle. */
function orderOf(input: AmazonItemsInput, tab: string, rowIndex: number): string[] {
  const said = input.run!.needsYou.find((n) => n.row.tab === tab && n.row.rowIndex === rowIndex);
  return said && "orderIds" in said ? said.orderIds : [];
}

describe("what an item holds", () => {
  it("is the whole choice: found again in a later run's group, it files the same documents, on drawn groups", () => {
    let filed = 0;
    forAll({ seed: 5134, runs: 500 }, drawWorld, ({ charges, documents }) => {
      const input = inputOf(charges, documents);
      const read = stored(openLines(planAmazonItems(input).raise));
      for (const line of read) {
        if (!line.known || line.holds.state !== "read") throw new Error("not read");
        const held = line.holds.data as AmazonProposal;
        // The charge the item is for is the one whose bank line is the key's.
        const mine = bankLineKey(line.key.subject as RowSubject);
        const own = held.charges.filter(
          (c) => c.line && `row:${c.line.tab}|${c.line.date}|${c.cents}|${c.line.place}` === mine,
        );
        expect(own).toHaveLength(1);

        const group = input.run!.proposedCombinations.find((g) =>
          g.charges.some((c) => lineKeyOf(input, c.row) === mine),
        )!;
        if (group.outcome.kind !== "proposal") throw new Error(group.outcome.kind);
        expect(held.options).toHaveLength(group.outcome.options.length);
        for (const [n, option] of group.outcome.options.entries()) {
          const { sets, left } = held.options[n]!;
          const byId = (at: number) => group.invoices.find((i) => i.id === held.invoices[at]!.id)!;
          expect(left.map((at) => byId(at).id)).toEqual(option.leftover.map((i) => i.id));
          const rebuilt: Choice = {
            option: {
              charges: held.charges.map((c, at) => ({
                row: group.charges.find(
                  (g) =>
                    c.line && lineKeyOf(input, g.row) === `row:${c.line.tab}|${c.line.date}|${c.cents}|${c.line.place}`,
                )!.row,
                transaction: { ...group.charges[at]!.transaction, orderIds: c.orders },
                open: group.charges[at]!.open,
                invoices: sets[at]!.map(byId),
              })),
            },
            invoices: held.invoices.flatMap((i) => i.orders.map((orderId) => inv(orderId, i.id, i.cents, "invoice"))),
            receipts: new Map([["demo-file", null]]),
          };
          const opts = { vendorName: "Amazon", folderPath };
          const shown = (choice: Choice) =>
            planChosenSets(choice, opts).map((p) => [p.key, p.baseName, p.folderPath, p.row.rowIndex, p.row.tab]);
          const original = { option, invoices: group.invoices, receipts: rebuilt.receipts };
          expect(shown(rebuilt)).toEqual(shown(original));
          filed += shown(rebuilt).length;
        }
      }
    });
    expect(filed).toBeGreaterThan(300);
  }, 30_000);

  it("has each invoice's total and items as read, the unreadable ones and those on no charge", () => {
    const items = { items: [{ name: "Kabel 2000 mm", quantity: 2, grossCents: 1200 }], discountCents: 200 };
    const { raise } = plan([{ cents: 3615, day: 13 }], [invoice(1, 1000, O1, items), ...PAIR.slice(1)]);
    expect(holdsOf(raise[0]!)).toEqual({
      charges: [{ date: "11.07.2026", cents: 3615, orders: [O1], line: { tab: JULY, date: "13.07.2026", place: 1 } }],
      invoices: [
        {
          id: hex(1),
          orders: [O1],
          cents: 1000,
          items: { lines: [{ name: "Kabel 2000 mm", quantity: 2, cents: 1200 }], discount: 200 },
        },
        { id: hex(2), orders: [O1], cents: 2615, items: null },
        { id: hex(3), orders: [O1], cents: 77, items: null },
        { id: hex(4), orders: [O1], cents: null, items: null },
      ],
      options: [{ sets: [[0, 1]], left: [2] }],
    });
  });

  it("has no items for an invoice with one below zero, which the store doesn't take", () => {
    const items = [{ name: "Kabel", quantity: 1, grossCents: 1200 }];
    const credit = { name: "Gutschrift", quantity: 1, grossCents: -200 };
    for (const read of [
      { items: [...items, credit], discountCents: 0 },
      { items: [{ name: "Kabel", quantity: 1, grossCents: 800 }], discountCents: -200 },
    ]) {
      const { raise } = plan([{ cents: 3615, day: 13 }], [invoice(1, 1000, O1, read), ...PAIR.slice(1)]);
      expect(holdsOf(raise[0]!).invoices[0]).toEqual({ id: hex(1), orders: [O1], cents: 1000, items: null });
    }
  });

  it("lists an invoice once, with every order that lists it", () => {
    const both = [invoice(1, 1000, O2), invoice(1, 1000, O1), invoice(2, 2615)];
    const { raise } = plan([{ cents: 3615, day: 13, orders: [O2, O1] }], both);
    expect(holdsOf(raise[0]!).invoices.map((i) => [i.id, i.orders])).toEqual([
      [hex(1), [O1, O2]],
      [hex(2), [O1]],
    ]);
  });

  it("holds no row number, card or bank identifier, wherever one is planted", () => {
    const named = (name: string) => ({ items: [{ name, quantity: 1, grossCents: 1000 }], discountCents: 0 });
    const names = [
      `Kabel ${IBAN}`,
      "Kabel DE00 1234 5678 1234 5678 90",
      `${ACCOUNT} Kabel`,
      "Kabel 87654321",
      `Kabel ${CARD.join(" ")}`,
      `Kabel ${CARD.join("-")}`,
      "Visa •••• 9010",
      "Visa ****9010",
      "Visa xxxx 9010",
      "Visa ending in 9010",
      "Visa, endet auf 9010",
    ];
    for (const name of names) {
      const input = inputOf([{ cents: 3615, day: 13 }], [invoice(1, 1000, O1, named(name)), ...PAIR.slice(1)]);
      // A row number no other text has, on both sides, and what else a run knows of a charge and a document.
      const at = <T extends { row: { rowIndex: number } }>(x: T): T => ({ ...x, row: { ...x.row, rowIndex: 6060 } });
      const groups = input.run!.proposedCombinations.map((g) => ({ ...g, charges: g.charges.map(at) }));
      for (const c of groups[0]!.charges) c.transaction.paymentMethod = "DEMO BANK •••9010";
      const { raise } = planAmazonItems({
        ...input,
        run: { ...input.run!, proposedCombinations: groups, needsYou: input.run!.needsYou.map(at) },
        tabs: july(linesIn(input).map(at)),
      });
      const texts = lineTexts(newLine(raise[0]!, ADDED), WITH_HOLDS);
      const all = JSON.stringify(texts);
      expect(all).toContain(hex(1));
      const rest = PAIR.reduce((t, i) => t.replaceAll(i.id, ""), all);
      expect(rest).not.toMatch(/9010|DE00|\d{8}|555|606[01]|DEMO BANK|\/dl\//);
    }
  });

  it("comes back from the store as the plan gave it, whatever an item is called, on drawn names", () => {
    const bits = [
      "Kabel ",
      "BIC ",
      "ABCDEFGH",
      "IBAN",
      IBAN,
      "DE00",
      " 1234",
      "12345678",
      "Konto ",
      "•",
      "x",
      "…",
      '"',
      "\\",
      "\u0001",
      "€ ",
      "ü",
      "😀",
      "Mandatsreferenz ",
      "-",
      " ",
      CARD.join(" "),
      "ending in 1234",
    ];
    const draw = (g: Gen) => ({
      names: g.array(1, 3, (h) => h.array(0, 60, (k) => k.pick(bits)).join("")),
      many: g.bool(0.2),
    });
    forAll({ seed: 5135, runs: 600 }, draw, ({ names, many }) => {
      const lines = many ? Array.from({ length: 60 }, () => names).flat() : names;
      const items = { items: lines.map((name) => ({ name, quantity: 1, grossCents: 10 })), discountCents: 0 };
      const { raise } = plan([{ cents: 3615, day: 13 }], [invoice(1, 1000, O1, items), ...PAIR.slice(1)]);
      const [line] = stored(openLines(raise));
      expect(line).toMatchObject({ holds: { state: "read", data: raise[0]!.holds } });
    });
  }, 30_000);
});

it("leaves out an invoice's items when a number in them is too long for the store, and still raises the item", () => {
  const items: DocumentItems = {
    items: [{ name: "Kabel", quantity: 10 ** 20, grossCents: 400 }],
    discountCents: 0,
  } as unknown as DocumentItems;
  const { raise } = plan([{ cents: 1000 }], [invoice(1, 400, O1, items), invoice(2, 600)]);
  expect(holdsOf(raise[0]!).invoices.map((i) => i.items)).toEqual([null, null]);
  expect(stored(openLines(raise))).toHaveLength(1);
});

describe("the largest group", () => {
  const long = 'Verlängerungskabel für Außen, wetterfest, mit "Schutzkontakt" und Kindersicherung, schwarz, '.repeat(3);
  /** Ten invoices, each under ten orders, six charges that pay all of those, and five options. */
  function largest(lines: number, name: string, orders = 10): AmazonItemsInput {
    const ids = Array.from({ length: orders }, (_, n) => `302-0000000-${String(n + 1).padStart(7, "0")}`);
    const items = {
      items: Array.from({ length: lines }, (_, n) => ({ name: `${n} ${name}`, quantity: 12, grossCents: 123_456 })),
      discountCents: 0,
    };
    // The first five charges have one invoice each. The last fits any of the five equal ones that are left.
    const documents = Array.from({ length: 10 }, (_, n) =>
      ids.map((o) => invoice(n + 1, 100_000 * 2 ** Math.min(n, 5), o, items)),
    ).flat();
    const charges = Array.from({ length: 6 }, (_, n) => ({ cents: 100_000 * 2 ** n, day: 10 + n, orders: ids }));
    return inputOf(charges, documents);
  }
  const sizeOf = (item: FoundItem) => formatHolds(item.holds, AMAZON_PROPOSAL).length;
  const namesOf = (item: FoundItem) =>
    holdsOf(item).invoices.flatMap((i) =>
      i.items === null || i.items === "left out" ? [] : i.items.lines.map((l) => l.name),
    );

  it("fits in one cell with its names whole when they fit", () => {
    const { raise } = planAmazonItems(largest(8, long));
    expect(raise.map((i) => holdsOf(i).options.length)).toEqual([5, 5, 5, 5, 5, 5]);
    expect(sizeOf(raise[0]!)).toBeLessThanOrEqual(MAX_HOLDS_CHARS);
    expect(namesOf(raise[0]!)[0]).toBe(`0 ${long}`.trim());
  });

  it("fits with long names cut, and no item, quantity or amount lost", () => {
    const { raise } = planAmazonItems(largest(30, long));
    expect(sizeOf(raise[0]!)).toBeLessThanOrEqual(MAX_HOLDS_CHARS);
    const names = namesOf(raise[0]!);
    expect(names).toHaveLength(300);
    expect(names.every((n) => n.endsWith("…"))).toBe(true);
    // Details' note, made from these, is the one the whole names give.
    const note = (all: readonly string[]) =>
      itemsNote({ items: all.map((name) => ({ name, quantity: 12, grossCents: 1 })), discountCents: 0 });
    expect(note(names.slice(0, 30))).toBe(note(Array.from({ length: 30 }, (_, n) => `${n} ${long}`)));
  });

  it("fits with its items left out when even short names don't, and says so rather than that they can't be read", () => {
    const { raise, notRaised } = planAmazonItems(largest(400, long));
    expect([raise.length, notRaised]).toEqual([6, []]);
    expect(sizeOf(raise[0]!)).toBeLessThanOrEqual(MAX_HOLDS_CHARS);
    expect(holdsOf(raise[0]!).invoices.map((i) => i.items)).toEqual(Array.from({ length: 10 }, () => "left out"));
    expect(stored(openLines(raise))[0]).toMatchObject({ holds: { state: "read" } });
  });

  it("gives no item but a line when its charges and orders alone are too much for a cell", () => {
    const { raise, notRaised } = planAmazonItems(largest(1, "Kabel", 200));
    expect(raise).toEqual([]);
    expect(notRaised.map((n) => n.reason)).toEqual(["too-large"]);
    expect(notRaised[0]!.text).toMatch(
      /^Amazon, 10\.07\.2026, €1,000\.00 and .*: the proposal is too long for the list$/,
    );
  });
});

function lineKeyOf(input: AmazonItemsInput, row: { tab: string; rowIndex: number }): string {
  const line = linesIn(input).find((l) => l.row.tab === row.tab && l.row.rowIndex === row.rowIndex)!;
  return bankLineKey(line.subject!);
}

describe("from the run itself", () => {
  /** The run on a sheet with these rows, and the plan from what it said. */
  function world(tabs: Record<string, RowSpec[]>) {
    const sheets = new FakeSheets(tabs);
    const amazon = new FakeAmazon();
    const drive = new FakeDrive();
    const run = async (lines: readonly ItemLine[] = [], over: Partial<RunOptions> = {}) => {
      const read = await Promise.all(
        Object.keys(tabs).map(async (tab) => amazonTab(tab, await sheets.readCells(tab), "Amazon", EURO_MONEY)),
      );
      const result = await runAmazonReceipts(
        { sheets, amazon, drive, merge: new FakeMerge().merge, log: () => {} },
        {
          vendorName: "Amazon",
          windowDays: 3,
          dryRun: false,
          tab: null,
          since: null,
          folderPath,
          downloads: "/demo/downloads",
          targets: { sheet: TEST_SHEET, drive: TEST_DRIVE, production: false },
          ...over,
        },
      );
      const input = { run: result, tabs: read, stored: lines, vendorName: "Amazon", formats: FORMATS };
      return { result, input, ...planAmazonItems(input) };
    };
    return { sheets, amazon, run };
  }

  /** What Amazon has. As the real one, it lists the charges from a day on. */
  interface Shop {
    charges: ReturnType<typeof tx>[];
    documents: readonly LoadedDocument[];
    fails?: readonly string[];
  }
  function runOnce(tabs: Record<string, RowSpec[]>, shop: Shop, lines: readonly ItemLine[] = [], dryRun = false) {
    const w = world(tabs);
    w.amazon.collectTransactions = async (since) => shop.charges.filter((t) => compareDates(t.date, since) >= 0);
    for (const order of [O1, O2, O3])
      w.amazon.orders.set(
        order,
        shop.documents.filter((d) => d.orderId === order),
      );
    for (const order of shop.fails ?? []) w.amazon.failOrder.add(order);
    return w.run(lines, { dryRun });
  }
  const rejected = (items: readonly FoundItem[]) =>
    stored(items.map((i) => ({ ...newLine(i, ADDED), resolved: ADDED, dismissedBecause: "Not right" })));
  const of = (items: readonly FoundItem[], cents: number) =>
    items.filter((i) => (i.key.subject as RowSubject).cents === cents);
  const row = (day: number, amount: string, receipt = false): RowSpec => ({
    date: `${String(day).padStart(2, "0")}.07.2026`,
    amount,
    ...(receipt ? { receipt: filledCell("by-hand") } : {}),
  });

  /** Three charges linked by their orders: one in July on O1, and two in August, one on both orders and one on O2. */
  function linked() {
    const w = world({
      [JULY]: [{ date: "31.07.2026", amount: "€10.00" }],
      [AUGUST]: [
        { date: "01.08.2026", amount: "€20.00" },
        { date: "02.08.2026", amount: "€30.00" },
      ],
    });
    w.amazon.transactions = [
      tx({ day: 31, cents: 1000, orderIds: [O1] }),
      tx({ day: 1, month: 8, cents: 2000, orderIds: [O1, O2] }),
      tx({ day: 2, month: 8, cents: 3000, orderIds: [O2] }),
    ];
    w.amazon.orders.set(O1, [invoice(1, 400), invoice(2, 600), invoice(3, 1500)]);
    w.amazon.orders.set(O2, [invoice(4, 500, O2), invoice(5, 1100, O2), invoice(6, 1900, O2)]);
    return w;
  }

  it("raises an item for each charge of the group, and none again on the next run", async () => {
    const w = linked();
    const { raise, settle } = await w.run();
    expect(raise.map((i) => i.where)).toEqual([JULY, AUGUST, AUGUST]);
    expect(settle).toEqual([]);
    const again = await w.run(stored(openLines(raise)));
    expect([again.raise, again.settle]).toEqual([[], []]);
  });

  it("gives the same plan for a dry run", async () => {
    const w = linked();
    const dry = await w.run([], { dryRun: true });
    const live = await w.run();
    expect([dry.raise, dry.settle, dry.notRaised]).toEqual([live.raise, live.settle, live.notRaised]);
  });

  it("raises and closes nothing in a run of one tab, whose group leaves out a charge of the whole one", async () => {
    const w = linked();
    const { raise } = await w.run();
    const july = await w.run(stored(openLines(raise)), { tab: JULY });
    // Why not: the run knows only the charges that share an order with July's.
    expect(july.result.proposedCombinations.map((g) => g.charges.length)).toEqual([2]);
    expect([july.raise, july.settle, july.notRaised]).toEqual([[], [], []]);
  });

  it("closes only what has a receipt when Amazon signs out on the way", async () => {
    const w = linked();
    const { raise } = await w.run();
    const open = stored(openLines(raise));
    w.amazon.sessionLapseAt = O2;
    w.amazon.orders.set(O1, [invoice(1, 400), invoice(2, 600), invoice(3, 88)]);
    const lapsed = await w.run(open);
    expect(lapsed.result).toMatchObject({ sessionLapsed: "signin" as const, fatal: null });
    expect([lapsed.raise, lapsed.settle, lapsed.notRaised]).toEqual([[], [], []]);
    w.sheets.tab(AUGUST).grid[1]![5] = filledCell("by-hand");
    expect(settled(await w.run(open))).toEqual([[formatKey(raise[1]!.key), RECEIPT]]);
  });

  it("raises and closes nothing when Amazon is signed out from the start", async () => {
    const w = linked();
    const open = stored(openLines((await w.run()).raise));
    w.amazon.collectError = new AmazonSessionError("lapsed", "signin");
    w.sheets.tab(AUGUST).grid[1]![5] = filledCell("by-hand");
    const { result, raise, settle, notRaised } = await w.run(open);
    expect(result.fatal).not.toBeNull();
    expect([raise, settle, notRaised]).toEqual([[], [], []]);
  });

  it("leaves a group alone when an order of it can't be read, also for a charge that has its receipt", async () => {
    const w = linked();
    w.sheets.tab(AUGUST).grid[1]![5] = filledCell("by-hand");
    const { raise } = await w.run();
    expect(raise).toHaveLength(2);
    w.amazon.failOrder.add(O2);
    const failed = await w.run(stored(openLines(raise)));
    // The filled charge on both orders is nowhere else in what the run says.
    expect([...new Set(failed.result.notLoaded)].sort()).toEqual([O1, O2]);
    expect(failed.result.needsYou.map((n) => n.kind).sort()).toEqual(["ambiguous-invoice", "error"]);
    expect(failed.result.proposedCombinations.map((g) => g.charges.length)).toEqual([1]);
    expect([failed.raise, failed.settle]).toEqual([[], []]);
    // The one line names the charge whose order loaded: the other is in what the run needs a person for.
    expect(failed.notRaised).toEqual([
      {
        reason: "not-loaded",
        text: "Amazon, 31.07.2026, €10.00: an order of a charge linked to it couldn't be loaded, so this run worked out no proposal",
      },
    ]);
  });

  it("leaves a charge's item alone when an order two charges away can't be read, though its own can", async () => {
    const tabs = { [JULY]: [row(10, "€10.00"), row(10, "€20.00"), row(10, "€30.00")] };
    const shop = {
      charges: [
        tx({ day: 9, cents: 1000, orderIds: [O1] }),
        tx({ day: 9, cents: 2000, orderIds: [O1, O2] }),
        tx({ day: 9, cents: 3000, orderIds: [O2, O3] }),
      ],
      documents: [
        ...[invoice(1, 400), invoice(2, 600), invoice(3, 77)],
        ...[invoice(4, 500, O2), invoice(5, 1500, O2)],
        ...[invoice(6, 1200, O3), invoice(7, 1800, O3)],
      ],
    };
    const { raise } = await runOnce(tabs, shop);
    expect(raise).toHaveLength(3);
    const failed = await runOnce(tabs, { ...shop, fails: [O3] }, stored(openLines(raise)));
    expect(failed.settle).toEqual([]);
    expect(failed.notRaised.map((n) => n.reason)).toEqual(["not-loaded"]);
  });

  it("closes both items of an order left with one invoice that its charges share and that can't be read", async () => {
    const tabs = { [JULY]: [row(10, "€10.00"), row(10, "€20.00")] };
    const charges = [tx({ day: 9, cents: 1000 }), tx({ day: 9, cents: 2000 })];
    const documents = [invoice(1, 400), invoice(2, 600), invoice(3, 1500), invoice(4, 500)];
    const { raise } = await runOnce(tabs, { charges, documents });
    const next = await runOnce(tabs, { charges, documents: [invoice(9, null)] }, stored(openLines(raise)));
    expect(next.result.needsYou.map((n) => n.kind)).toEqual(["shared-total-unknown", "shared-total-unknown"]);
    expect(settled(next)).toEqual(raise.map((i) => [formatKey(i.key), CHANGED]));
  });

  describe("a rejected proposal stays away, and an open one is brought up to date, when no invoice changed and", () => {
    const five = [invoice(1, 400), invoice(2, 600), invoice(3, 1500), invoice(4, 500), invoice(5, 77)];
    const two = [tx({ day: 9, cents: 1000 }), tx({ day: 8, cents: 2000 })];
    const chain = {
      charges: [
        tx({ day: 9, cents: 1000, orderIds: [O1] }),
        tx({ day: 9, cents: 2000, orderIds: [O1, O2] }),
        tx({ day: 9, cents: 3000, orderIds: [O2] }),
      ],
      documents: [
        ...[invoice(1, 400), invoice(2, 600), invoice(3, 1500)],
        ...[invoice(4, 500, O2), invoice(5, 1100, O2), invoice(6, 1900, O2)],
      ],
    };
    const window = {
      charges: [tx({ day: 11, cents: 2000 }), tx({ day: 19, cents: 1000 })],
      documents: [invoice(1, 400), invoice(2, 600), invoice(3, 2000), invoice(4, 77)],
    };
    const late = { charges: [tx({ day: 9, cents: 1000 }), tx({ day: 10, cents: 2000 })], documents: five };

    /** Before and after: the rows and what Amazon has, and how many charges and invoices the proposal's group has. */
    type Side = [rows: RowSpec[], shop: Shop, charges: number, invoices: number];
    it.each<[string, Side, Side]>([
      [
        "a filled charge falls out of the run's sight, which gives its invoice free",
        [[row(1, "€99.00"), row(12, "€20.00", true), row(20, "€10.00")], window, 1, 3],
        [[row(1, "€99.00", true), row(12, "€20.00", true), row(20, "€10.00")], window, 1, 4],
      ],
      [
        "a charge two orders away gets its receipt",
        [[row(10, "€10.00"), row(10, "€20.00", true), row(10, "€30.00")], chain, 3, 6],
        [[row(10, "€10.00"), row(10, "€20.00", true), row(10, "€30.00", true)], chain, 2, 6],
      ],
      [
        "the bank books another charge of the order",
        [[row(10, "€10.00")], late, 1, 5],
        [[row(10, "€10.00"), row(12, "€20.00")], late, 2, 5],
      ],
    ])("%s", async (_what, [rows, shop, charges, invoices], [rowsThen, shopThen, chargesThen, invoicesThen]) => {
      const first = await runOnce({ [JULY]: rows }, shop);
      const [mine] = of(first.raise, 1000);
      const sizes = (i: FoundItem) => [holdsOf(i).charges.length, holdsOf(i).invoices.length];
      expect(sizes(mine!)).toEqual([charges, invoices]);

      const after = await runOnce({ [JULY]: rowsThen }, shopThen, rejected([mine!]));
      expect(of(after.raise, 1000)).toEqual([]);
      expect(after.settle).toEqual([]);

      const open = await runOnce({ [JULY]: rowsThen }, shopThen, stored(openLines([mine!])));
      expect(settled(open)).toEqual([[formatKey(mine!.key), CHANGED]]);
      expect(keys(of(open.raise, 1000))).toEqual([formatKey(mine!.key)]);
      expect(sizes(of(open.raise, 1000)[0]!)).toEqual([chargesThen, invoicesThen]);
    });

    it.each([
      ["another row", false],
      ["another row, which has its receipt,", true],
    ])("%s of the group can't be told: then nothing changes, and the run says why", async (_what, receipt) => {
      const tabs = { [JULY]: [row(10, "€10.00"), row(10, "€20.00", receipt)] };
      const first = await runOnce(tabs, { charges: two, documents: five });
      const [mine] = of(first.raise, 1000);
      expect(holdsOf(mine!).charges).toHaveLength(2);
      // An equal charge that the bank hasn't booked.
      const charges = [...two, tx({ day: 10, cents: 2000, orderIds: [O3] })];
      for (const lines of [rejected([mine!]), stored(openLines([mine!]))]) {
        const after = await runOnce(tabs, { charges, documents: five }, lines);
        expect(after.result.notLoaded).toEqual([]);
        expect(after.result.notTold).toEqual([O1, O3]);
        expect([after.raise, after.settle]).toEqual([[], []]);
        expect(after.notRaised).toEqual([
          {
            reason: "not-told",
            text: "Amazon, 10.07.2026, €10.00: a bank line that may share its orders fits more than one Amazon charge, so this run worked out no proposal",
          },
        ]);
      }
    });

    it("a refund that can't be told says nothing about the charges", async () => {
      const refund = { ...row(10, "€5.00"), category: "Refund" };
      const tabs = { [JULY]: [row(10, "€10.00"), refund] };
      const refunds = [9, 10].map((day) => tx({ day, cents: 500, kind: "refund" }));
      const run = await runOnce(tabs, { charges: [two[0]!, ...refunds], documents: five });
      expect(run.result.needsYou.map((n) => n.kind).sort()).toEqual(["ambiguous", "ambiguous-invoice"]);
      expect([run.result.notTold, run.raise.length]).toEqual([[], 1]);
    });

    it("whatever else happens to other rows, on drawn worlds, and two runs on the same give one plan", async () => {
      /** An Amazon charge, and whether its bank line is there and has a receipt, in the first run and the next. */
      const draw = (g: Gen) => {
        const orders = (h: Gen) => {
          const some = [O1, O2, O3].filter(() => h.bool(0.4));
          return some.length > 0 ? some : [O1];
        };
        const charges = g.array(2, 4, (h) => ({
          cents: h.pick([500, 800, 1300, 2100]),
          day: h.pick([3, 9, 10, 10, 11, 24]),
          lag: h.int(0, 2),
          orders: orders(h),
          rows: [h.bool(0.85), h.bool(0.85)] as const,
          receipts: [h.bool(0.2), h.bool(0.4)] as const,
        }));
        // Most charges come in two invoices under one of their orders, so most worlds have something to propose.
        const documents = [
          invoice(90, g.pick([77, null])),
          ...charges.flatMap(({ cents, orders: own }, n) => {
            if (g.bool(0.15)) return [];
            const [part, order] = [g.pick([110, 230, 370]), g.pick(own)];
            return [invoice(2 * n + 1, part, order), invoice(2 * n + 2, cents - part, order)];
          }),
        ];
        const at = g.int(0, documents.length - 1);
        return {
          charges,
          documents,
          equal: g.bool(0.25) ? g.int(0, charges.length - 1) : null,
          fails: g.bool(0.15) ? [g.pick([O1, O2, O3])] : [],
          change: { at, how: g.pick(["none", "none", "none", "new", "new", "gone", "total"] as const) },
          rejected: g.array(5, 5, (h) => h.bool(0.6)),
        };
      };
      type World = ReturnType<typeof draw>;
      /** July's rows of a run, those of the first run first, and the charge each is of. */
      const rowsOf = (d: World, run: 0 | 1) => {
        const there = d.charges.flatMap((c, n) => (c.rows[run] ? [n] : []));
        const old = there.filter((n) => d.charges[n]!.rows[0]);
        return [...old, ...there.filter((n) => !old.includes(n))];
      };
      const tabsIn = (d: World, run: 0 | 1) => ({
        [JULY]: rowsOf(d, run).map((n) => {
          const c = d.charges[n]!;
          return row(c.day + c.lag, formatMoney(c.cents), c.receipts[0] || (run === 1 && c.receipts[1]));
        }),
      });
      const changed = ({ documents, change: { at, how } }: World): LoadedDocument[] => {
        const { id, orderId } = documents[at]!;
        if (how === "new") return [...documents, invoice(99, 700, orderId)];
        if (how === "gone") return documents.filter((x) => x.id !== id);
        if (how === "total") return documents.map((x) => (x.id === id ? { ...x, totalCents: 4321 } : x));
        return documents;
      };
      const listedBy = (orders: readonly string[], documents: readonly LoadedDocument[]) =>
        JSON.stringify(
          [
            ...new Set(documents.filter((x) => orders.includes(x.orderId)).map((x) => `${x.id} ${x.totalCents}`)),
          ].sort(),
        );
      /** Which charge the item's bank line is of, by its place in the tab. */
      const chargeOf = (d: World, run: 0 | 1, input: AmazonItemsInput, key: FoundItem["key"]) => {
        const at = linesIn(input).findIndex((l) => bankLineKey(l.subject!) === bankLineKey(key.subject as RowSubject));
        return rowsOf(d, run)[at];
      };

      const seen: Record<string, number> = {};
      const count = (what: string) => (seen[what] = (seen[what] ?? 0) + 1);
      await forAllAsync({ seed: 5137, runs: 800 }, draw, async (d) => {
        const charges = d.charges.map((c) => tx({ day: c.day, cents: c.cents, orderIds: c.orders }));
        const more = d.equal === null ? [] : [{ ...charges[d.equal]!, orderIds: [O3] }];
        const first = await runOnce(tabsIn(d, 0), { charges, documents: d.documents }, [], true);
        const lines: LineToWrite[] = first.raise.map((item, i) => ({
          ...newLine(item, ADDED),
          ...(d.rejected[i] ? { resolved: ADDED, dismissedBecause: "Not right" } : {}),
        }));
        const now = changed(d);
        const shop = { charges: [...charges, ...more], documents: now, fails: d.fails };
        const next = await runOnce(tabsIn(d, 1), shop, stored(lines), true);

        for (const [i, item] of first.raise.entries()) {
          if (!d.rejected[i]) continue;
          const n = chargeOf(d, 0, first.input, item.key)!;
          // The charge the run gave the line: two equal ones can have each other's.
          const { orders } = ownCharge(item);
          const again = next.raise.find((r) => chargeOf(d, 1, next.input, r.key) === n);
          const isSame = listedBy(orders, d.documents) === listedBy(orders, now);
          const isNamedAsBefore = chargeOf(d, 1, next.input, item.key) === n;
          if (isSame && isNamedAsBefore) expect(again && formatKey(again.key)).toBeUndefined();
          count(
            isSame ? "rejected, the same invoices" : again ? "rejected, raised for its invoices" : "rejected, other",
          );
          const mine = next.result.proposedCombinations.find((g) =>
            g.charges.some((c) => rowsOf(d, 1)[c.row.rowIndex - 1] === n),
          );
          if (isSame && mine && mine.charges.length !== holdsOf(item).charges.length) count("another group");
        }

        // Written as planned, closed lines first, the same run again finds nothing to do.
        const closed = new Map(next.settle.map((s) => [s.line.row - 2, s.how]));
        const after = [
          ...lines.map((l, i) => (closed.has(i) ? { ...l, resolved: ADDED, how: closed.get(i)! } : l)),
          ...openLines(next.raise),
        ];
        const last = await runOnce(tabsIn(d, 1), shop, stored(after), true);
        expect([last.raise, last.settle]).toEqual([[], []]);
        for (const how of closed.values()) count(how);
      });
      expect(Object.keys(seen).sort()).toEqual(
        [
          ...["another group", "rejected, the same invoices", "rejected, raised for its invoices", "rejected, other"],
          ...[CHANGED, GONE, RECEIPT],
        ].sort(),
      );
      expect(Object.entries(seen).filter(([, n]) => n <= 10)).toEqual([]);
    }, 30_000);
  });

  it("closes the item of a line that moved to another tab, and raises it there", async () => {
    const shop = {
      charges: [tx({ day: 31, cents: 1000 })],
      documents: [invoice(1, 400), invoice(2, 600), invoice(3, 77)],
    };
    const { raise } = await runOnce({ [JULY]: [row(31, "€10.00")], [AUGUST]: [] }, shop);
    const moved = { [JULY]: [], [AUGUST]: [{ date: "01.08.2026", amount: "€10.00" }] };
    const next = await runOnce(moved, shop, stored(openLines(raise)));
    expect(settled(next)).toEqual([[formatKey(raise[0]!.key), GONE]]);
    expect(next.raise.map((i) => i.where)).toEqual([AUGUST]);
    // Without July's tab, nobody can say that its line is gone.
    const alone = await runOnce({ [AUGUST]: moved[AUGUST] }, shop, stored(openLines(raise)));
    expect(alone.settle).toEqual([]);
  });

  it("closes both items of two equal charges when one line is deleted and the other gets its receipt", async () => {
    const shop = {
      charges: [tx({ day: 9, cents: 1000 }), tx({ day: 9, cents: 1000 })],
      documents: [invoice(1, 400), invoice(2, 600), invoice(3, 300), invoice(4, 700), invoice(5, 7)],
    };
    const { raise } = await runOnce({ [JULY]: [row(10, "€10.00"), row(10, "€10.00")] }, shop);
    expect(raise).toHaveLength(2);
    const next = await runOnce({ [JULY]: [row(10, "€10.00", true)] }, shop, stored(openLines(raise)));
    expect(settled(next)).toEqual([
      [formatKey(raise[0]!.key), RECEIPT],
      [formatKey(raise[1]!.key), GONE],
    ]);
  });

  it("closes the item of a row this run files", async () => {
    const w = world({ [JULY]: [{ date: "10.07.2026", amount: "€10.00" }] });
    w.amazon.transactions = [tx({ day: 9, cents: 1000 })];
    w.amazon.orders.set(O1, [invoice(1, 400), invoice(2, 600), invoice(3, 50)]);
    const { raise } = await w.run();
    w.amazon.orders.set(O1, [invoice(1, 400), invoice(2, 600), invoice(3, 1000)]);
    const next = await w.run(stored(openLines(raise)));
    expect(next.result.filled).toHaveLength(1);
    expect(settled(next)).toEqual([[formatKey(raise[0]!.key), RECEIPT]]);
  });
});

describe("amazonTab", () => {
  it("names each Amazon row among all the tab's equal lines, none that can't be read, and the others apart", () => {
    const rows = [
      sheetRow({ vendor: "Example Bakery", date: "08.07.2026", amount: "€5.00" }),
      sheetRow({ date: "08.07.2026", amount: "€5.00" }),
      sheetRow({ date: "soon", amount: "€5.00" }),
      sheetRow({ date: "08.07.2026", amount: "lots" }),
      sheetRow({ date: "08.07.2026", amount: "€5.00" }),
    ];
    const { title, lines, others } = amazonTab(JULY, [headerRow(HEADER), ...rows], "Amazon", EURO_MONEY);
    expect([title, others.map(bankLineKey)]).toEqual([JULY, [`row:${JULY}|08.07.2026|500|1`]]);
    expect(lines.map((l) => [l.row.rowIndex, l.subject && [formatDate(l.subject.date), l.subject.place]])).toEqual([
      [2, ["08.07.2026", 2]],
      [3, null],
      [4, null],
      [5, ["08.07.2026", 3]],
    ]);
  });
});

describe("nothing reaches it yet", () => {
  it("no file under src/ or scripts/ names either module, so no route, run, tool or registry can store an item", () => {
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    const planner = "src/tools/amazon-receipts/proposal-items.ts";
    const codec = "src/shared/items/amazon-proposal.ts";
    expect(files).toEqual(expect.arrayContaining([planner, codec]));
    const naming = (names: RegExp) => files.filter((f) => names.test(readFileSync(join(REPO_ROOT, f), "utf8")));
    expect(naming(/proposal-items|planAmazonItems/)).toEqual([planner]);
    expect(naming(/items\/amazon-proposal|\.\/amazon-proposal|AMAZON_PROPOSAL/).sort()).toEqual(
      [codec, planner].sort(),
    );
  });
});
