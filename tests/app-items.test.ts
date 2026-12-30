// The needs-attention list, worked out from the month tabs, the Cash tab and the stored lines (#466). The stored lines
// go through the tab's own writer and reader. Made-up vendors, amounts and file IDs; every IBAN is DE00.

import { describe, expect, it } from "vitest";
import { itemsView } from "../src/app/server/item-answers";
import { type Item, inMonth, ITEM_SAYS, type ItemsInput, planItems } from "../src/app/server/items";
import { readMonths, readMonthStatus } from "../src/app/server/months";
import { RUN_KINDS } from "../src/app/server/runs";
import { cell, FakeSheets, headerRow } from "../src/sandbox/fakes/sheets";
import { type CalendarDate, parseDate } from "../src/shared/dates";
import { joinSheets } from "../src/shared/finance-sheets/join";
import type { HoldsCodec } from "../src/shared/items/holds";
import { type ItemKey, keyTextOf, parseKey, type Subject } from "../src/shared/items/key";
import { type Kinds, KINDS, type KindSpec } from "../src/shared/items/kinds";
import {
  ITEM_COLUMNS,
  type ItemColumn,
  type ItemLine,
  type LineToWrite,
  lineTexts,
  newLine,
  readLines,
  rowOf,
} from "../src/shared/items/line";
import { parseMoneyFormat } from "../src/shared/program-format";
import type { CellInfo } from "../src/shared/sheet-cells";
import { DECEMBER, fillYear, JANUARY } from "./helpers/finance-sheets";
import { TEST_PROGRAM } from "./helpers/program";

const SEPTEMBER = "(9) September 2026";
const OCTOBER = "(10) October 2026";
const NOVEMBER = "(11) November 2026";
const IBAN = "DE00123456789012345678";
const CHIP = cell("Receipt", { chipUris: ["https://drive.google.com/file/d/demo-file-1/view"] });
const NONE = cell("");
const NA = cell("N/A");

/** A bank line in the month columns: Date, Vendor, Amount, Category, Details, Receipt, Reference. */
const bank = (date: string, vendor: string, amount: string, category = "Books", receipt = NONE): CellInfo[] => [
  cell(date),
  cell(vendor),
  cell(amount),
  cell(category),
  NONE,
  receipt,
  NONE,
];
const tab = (title: string, ...rows: CellInfo[][]) => ({ title, cells: [headerRow(), ...rows] });
const payment = (date: string, vendor: string, amount: string, receipt = "Paper receipt"): CellInfo[] =>
  [date, vendor, amount, "", "CASH PAYMENT", "", receipt].map((t) => cell(t));
const atm = (date: string, amount: string) => bank(date, "Demo Bank ATM", amount, "CASH WITHDRAW", NA);

const kindNumber = (name: string): number => [...KINDS.values()].find((k) => k.name === name)!.number;
const [NO_ROW, UNSURE, UNREAD, TOO_LONG, PERSONAL] = [
  "Receipt With No Row",
  "Unsure Match",
  "Couldn't Read",
  "Waiting to Read Too Long",
  "Personal Card?",
].map(kindNumber) as [number, number, number, number, number];
const [MISSING, NO_CATEGORY, AMAZON, RECHECK, CASH, DUPLICATE, SHARING] = [1, 7, 8, 9, 10, 11, 12] as const;
/** What the list says of every item of a kind (kinds.ts). */
const says = (kind: number): string => KINDS.get(kind)!.says!;

const file = (fileId: string): Subject => ({ type: "file", fileId });
const row = (title: string, date: string, cents: number, place = 1): Subject => ({
  type: "row",
  tab: title,
  date: parseDate(date),
  cents,
  place,
});
const access = (permissionId: string, fileId = "folder-1"): Subject => ({ type: "permission", fileId, permissionId });

/** A stored line, open unless it says otherwise. */
const line = (kind: number, subject: Subject, over: Partial<LineToWrite> = {}): LineToWrite => {
  const key: ItemKey = { kind, subject, fingerprint: KINDS.get(kind)!.fingerprint ? "abcdefg" : null };
  const found = { key, month: { year: 2026, month: 10 }, what: "", where: "", waitFrom: null, holds: null };
  return { ...newLine(found, "2026-10-22T08:00:00+02:00"), ...over };
};
const closed = (at: string, over: Partial<LineToWrite> = {}): Partial<LineToWrite> => ({
  resolved: at,
  resolvedBy: { person: "Demo Admin" },
  how: "Filed in a run",
  ...over,
});

type Written = LineToWrite | Partial<Record<ItemColumn, string>>;
/** The lines as the tab gives them back; one given as cells is written as they are. */
function stored(lines: Written[], kinds: Kinds = KINDS): ItemLine[] {
  const texts = lines.map((l) => ("key" in l ? lineTexts(l as LineToWrite, kinds) : l));
  const cells = [[...ITEM_COLUMNS], ...texts.map((t) => rowOf(t as Record<ItemColumn, string>, ITEM_COLUMNS))];
  return readLines(
    cells.map((r) => r.map((t) => cell(t))),
    kinds,
  );
}

type Over = Partial<Omit<ItemsInput, "lines" | "today">> & { lines?: Written[]; today?: string };
const plan = ({ lines = [], today = "10.11.2026", ...over }: Over) =>
  planItems({
    monthTabs: [tab(OCTOBER)],
    cashTabs: [],
    program: TEST_PROGRAM,
    ...over,
    lines: stored(lines, over.kinds),
    today: parseDate(today),
  });
const names = (items: readonly { kindName: string; what: string }[]) => items.map((i) => `${i.kindName}: ${i.what}`);
/** The stored items were read. */
const READ = { missing: null, unread: false };
/** Every text in a value, with each ID read back into its key. */
function texts(value: unknown): string[] {
  if (typeof value === "string") return [value, keyTextOf(value) ?? ""];
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(texts) : [];
}

describe("the month's page and its loose receipts", () => {
  const books = bank("03.10.2026", "Example Books", "€24.90");
  const kiosk = bank("12.10.2026", "Example Kiosk", "€8.40", "", CHIP);
  const hardware = bank("19.10.2026", "Sample Hardware", "€61.35", "Repairs");
  const late = bank("31.10.2026", "Example Cafe", "€5.10", "Groceries");
  const month = (today = "07.11.2026") =>
    plan({
      today,
      monthTabs: [
        tab(OCTOBER, books, atm("05.10.2026", "€100.00"), kiosk, hardware, late),
        tab(NOVEMBER, bank("02.11.2026", "Example Cafe", "€4.00", "")),
      ],
      cashTabs: [{ title: "Cash 2026", cells: [payment("06.10.2026", "Example Market", "€62.40")] }],
      month: { year: 2026, month: 10 },
      lines: [
        line(UNSURE, file("scan-hardware"), {
          what: "Hardware receipt, 19.10.2026, €61.35",
          where: "Demo scans",
        }),
        line(NO_ROW, file("scan-bakery"), {
          what: "Example Bakery, 21.10.2026, €13.40",
          waitFrom: parseDate("22.10.2026"),
        }),
        line(UNREAD, file("scan-unread"), { what: "Scan from 22.10.2026" }),
      ],
    });

  it("gives the month's gaps, its cash and its loose receipts, in order, with how many are left", () => {
    const { open, needsYou, waiting, status } = month();
    expect(open.map((i) => [i.kindName, i.what, i.state])).toEqual([
      ["Missing Receipt", "Example Books, 03.10.2026, €24.90, October 2026", "needs-you"],
      ["Missing Receipt", "Sample Hardware, 19.10.2026, €61.35, October 2026", "needs-you"],
      ["Missing Receipt", "Example Cafe, 31.10.2026, €5.10, October 2026", "needs-you"],
      ["Receipt With No Row", "Example Bakery, 21.10.2026, €13.40", "needs-you"],
      ["Unsure Match", "Hardware receipt, 19.10.2026, €61.35", "needs-you"],
      ["Couldn't Read", "Scan from 22.10.2026", "needs-you"],
      ["No Category", "Example Kiosk, 12.10.2026, €8.40, October 2026", "needs-you"],
      ["Cash Unaccounted", "Cash, October 2026", "needs-you"],
    ]);
    expect([needsYou, waiting]).toEqual([8, 0]);
    expect(status.months.find((m) => m.month === 10)!.counts).toMatchObject({ bankLines: 5, done: 1, needsYou: 4 });
  });

  it("gives each bank line as the page shows it, with its place in the sheet's order", () => {
    const lines = month().open.flatMap((i) => i.line ?? []);
    expect(lines.sort((a, b) => a.position - b.position)).toEqual([
      {
        tab: OCTOBER,
        date: "03.10.2026",
        vendor: "Example Books",
        amount: "€24.90",
        key: `row:${OCTOBER}|03.10.2026|2490|1`,
        position: 1,
        category: "Books",
        missingReceipt: true,
        receiptWaits: null,
        noCategory: false,
      },
      expect.objectContaining({
        vendor: "Example Kiosk",
        position: 3,
        category: "",
        missingReceipt: false,
        receiptWaits: null,
        noCategory: true,
      }),
      expect.objectContaining({ vendor: "Sample Hardware", position: 4, category: "Repairs", missingReceipt: true }),
      expect.objectContaining({ vendor: "Example Cafe", position: 5 }),
    ]);
  });

  it("gives the cash with its amount and the lines behind it", () => {
    const cash = month().open.find((i) => i.kind === CASH)!;
    expect(cash).toMatchObject({
      about: "month",
      where: "Cash",
      says: ["Cash unaccounted: €37.60.", expect.stringContaining("Look in Receipts for those that were paid in cash")],
      cash: {
        amount: "€37.60",
        left: [{ tab: OCTOBER, date: "05.10.2026", vendor: "Demo Bank ATM", amount: "€100.00", open: "€37.60" }],
        short: [],
        withoutReceipt: [],
      },
    });
  });

  it("gives a loose receipt with its name, where it is and one sentence", () => {
    expect(month().open.find((i) => i.kind === UNSURE)).toMatchObject({
      about: "file",
      line: null,
      what: "Hardware receipt, 19.10.2026, €61.35",
      where: "Demo scans",
      says: [says(UNSURE)],
      month: { key: "2026-10", name: "October 2026" },
    });
  });

  it("asks to check the one line that fits a loose receipt, and to choose where it isn't clear", () => {
    const holds = { as: "choice", lines: [{ tab: OCTOBER, date: "03.10.2026", cents: 2490, place: 1 }] };
    const saysWhen = (why: string) =>
      plan({ lines: [line(UNSURE, { type: "file", fileId: "scan" }, { holds: { ...holds, why } })] }).open[0]!.says;
    expect(saysWhen("confirm?")).toEqual(["A bank line fits it. Check the line, then file the receipt in Receipts."]);
    expect(saysWhen("ambiguous")).toEqual([says(UNSURE)]);
  });

  it("needs the admin at once for a receipt paid in cash, which the bank never has a line for (#65)", async () => {
    const receipt = (why: string, what: string) =>
      line(NO_ROW, file(`scan-${why}`), { what, holds: { as: "choice", lines: [], why } });
    const PAID_IN_CASH =
      "It was paid in cash, so the bank has no line for it. File it on the Cash tab in Receipts. If that isn't offered there, ask support.";
    const lines = [receipt("cash", "Example Kiosk, 12.10.2026, €8.40"), receipt("waiting", "Example Bakery")];
    const { open } = plan({ today: "23.10.2026", lines });
    expect(open.map((i) => [i.what, i.state, i.waits, i.says])).toEqual([
      ["Example Kiosk, 12.10.2026, €8.40", "needs-you", null, [PAID_IN_CASH]],
      ["Example Bakery", "waiting", "Needs you from 27.10.2026", [says(NO_ROW)]],
    ]);

    const target = { id: "demo", isProduction: false, label: "test copy" };
    const all = async () => ({ lines: stored(lines), missing: null, unread: false });
    const { cash } = await readMonths(new FakeSheets(), target, new Date(2026, 9, 23), TEST_PROGRAM, all);
    expect(cash.receipts).toEqual([{ scan: "scan-cash", what: "Example Kiosk, 12.10.2026, €8.40" }]);
  });

  it("puts what waits last, saying from when it needs the admin", () => {
    const { open, needsYou, waiting } = month("26.10.2026");
    expect(open.filter((i) => i.state === "waiting").map((i) => [i.kindName, i.needsYouOn, i.waits])).toEqual([
      ["Missing Receipt", "07.11.2026", "Needs you from 07.11.2026"],
      ["Receipt With No Row", "27.10.2026", "Needs you from 27.10.2026"],
      ["Cash Unaccounted", "07.11.2026", "Needs you from 07.11.2026"],
    ]);
    expect(open.slice(0, needsYou).every((i) => i.state === "needs-you" && i.waits === null)).toBe(true);
    expect(needsYou + waiting).toBe(open.length);
  });
});

describe("one bank line", () => {
  const both = [tab(OCTOBER, bank("03.10.2026", "Example Books", "€24.90", ""))];
  const done = [tab(OCTOBER, bank("03.10.2026", "Example Books", "€24.90", "Books", CHIP))];
  const books = row(OCTOBER, "03.10.2026", 2490);

  it("with no receipt and no Category is one item, under Missing Receipt, with No Category beside it", () => {
    const { open } = plan({ monthTabs: both });
    expect(names(open)).toEqual(["Missing Receipt: Example Books, 03.10.2026, €24.90, October 2026"]);
    expect(open[0]!.also.map((a) => a.kindName)).toEqual(["No Category"]);
    expect(open[0]!.says).toEqual([says(MISSING), "It has no Category."]);
  });

  it("goes under the most specific of all its kinds, live and stored, and each has its own ID", () => {
    const { open } = plan({ monthTabs: both, lines: [DUPLICATE, RECHECK, AMAZON].map((k) => line(k, books)) });
    expect(open).toHaveLength(1);
    const [item] = open as [Item];
    expect([item.kindName, ...item.also.map((a) => a.kindName)]).toEqual([
      "Amazon Invoices to Check",
      "Recheck Proposal",
      "Possible Duplicate or Missing Chip",
      "Missing Receipt",
      "No Category",
    ]);
    const kinds = [item.id, ...item.also.map((a) => a.id)].map((id) => parseKey(keyTextOf(id!)!)!.kind);
    expect(kinds).toEqual([AMAZON, RECHECK, DUPLICATE, MISSING, NO_CATEGORY]);
  });

  it("with two items of one kind names the other beside it", () => {
    const second = line(RECHECK, books, { key: { kind: RECHECK, subject: books, fingerprint: "bcdefgh" } });
    const [item] = plan({ monthTabs: done, lines: [line(RECHECK, books), second] }).open;
    expect(item!.also.map((a) => a.kindName)).toEqual(["Recheck Proposal"]);
    expect(item!.also[0]!.id).not.toBe(item!.id);
  });

  it("that is finished reopens with a stored item, in the list, the tiles and the month", () => {
    const { open, status } = plan({ monthTabs: done, lines: [line(RECHECK, books)] });
    expect(names(open)).toEqual(["Recheck Proposal: Example Books, 03.10.2026, €24.90, October 2026"]);
    expect(status.months[0]).toMatchObject({ state: "needs-you", counts: { done: 0, needsYou: 1 } });
  });

  it("that waits for its receipt needs the admin at once with an item that doesn't wait", () => {
    const today = "05.10.2026";
    const monthTabs = [tab(OCTOBER, bank("03.10.2026", "Example Books", "€24.90"))];
    expect(plan({ today, monthTabs }).open[0]).toMatchObject({ state: "waiting", waits: "Needs you from 10.10.2026" });
    expect(plan({ today, monthTabs, lines: [line(AMAZON, books)] }).open[0]).toMatchObject({
      state: "needs-you",
      waits: null,
      // The receipt itself may still come.
      line: { missingReceipt: true, receiptWaits: "Needs you from 10.10.2026" },
    });
    expect(plan({ today: "10.10.2026", monthTabs }).open[0]).toMatchObject({
      state: "needs-you",
      line: { missingReceipt: true, receiptWaits: null },
    });
  });

  it("is told apart from an equal one by its place", () => {
    const twins = [
      tab(OCTOBER, ...["Example Books", "Example Kiosk"].map((v) => bank("03.10.2026", v, "€24.90", "Books", CHIP))),
    ];
    const { open } = plan({ monthTabs: twins, lines: [line(RECHECK, row(OCTOBER, "03.10.2026", 2490, 2))] });
    expect(open.map((i) => [i.line!.vendor, i.line!.position])).toEqual([["Example Kiosk", 2]]);
  });

  it("that a stored item names and the sheet no longer has is shown by the item's own words, in no tile", () => {
    const { open, status } = plan({
      monthTabs: done,
      lines: [
        line(AMAZON, row(OCTOBER, "04.10.2026", 999), { what: "Amazon, 04.10.2026, €9.99" }),
        line(RECHECK, row(OCTOBER, "05.10.2026", 100)),
      ],
    });
    expect(open.map((i) => [i.what, i.line, i.month!.name])).toEqual([
      ["Amazon, 04.10.2026, €9.99", null, "October 2026"],
      ["05.10.2026, €1.00, October 2026", null, "October 2026"],
    ]);
    expect(open[0]!.says).toEqual(["Its Amazon invoices need a check.", ITEM_SAYS.gone]);
    expect(status.months[0]).toMatchObject({ state: "needs-you", counts: { done: 1, needsYou: 0 } });
  });

  it("whose date or amount can't be read is shown as the sheet has it, last of its kind, with no ID", () => {
    const { open } = plan({
      monthTabs: [
        tab(OCTOBER, bank("soon", "Example Books", "€24.90"), bank("03.10.2026", "Example Kiosk", "about 5")),
      ],
    });
    expect(open.map((i) => [i.what, i.id, i.line!.key])).toEqual([
      ["Example Kiosk, 03.10.2026, about 5, October 2026", null, null],
      ["Example Books, soon, €24.90, October 2026", null, null],
    ]);
    expect(open[0]!.says).toContain("The date or amount of this bank line can't be read. Ask support to correct it.");
  });

  it("shows money in with a plus, and everything in the program's own formats", () => {
    const program = {
      ...TEST_PROGRAM,
      dateFormat: "YYYY-MM-DD",
      moneyFormat: parseMoneyFormat("1.234,56 €")!,
    } as const;
    const { open } = plan({
      program,
      today: "05.10.2026",
      monthTabs: [
        tab(
          OCTOBER,
          bank("03.10.2026", "Example Books", "1.024,90 €"),
          bank("04.10.2026", "Example Books", "plus 5,00 €"),
          [cell("04.10.2026"), cell("Example Kiosk"), cell("+7,00 €", 7), cell("Books"), NONE, NONE, NONE],
        ),
      ],
    });
    expect(open.map((i) => [i.what, i.waits])).toEqual([
      ["Example Books, 2026-10-03, 1.024,90 €, October 2026", "Needs you from 2026-10-10"],
      ["Example Books, 2026-10-04, +5,00 €, October 2026", "Needs you from 2026-10-11"],
      ["Example Kiosk, 2026-10-04, +7,00 €, October 2026", "Needs you from 2026-10-11"],
    ]);
  });
});

describe("a Category that needs no receipt", () => {
  const fee = (receipt = NONE, category = "Bank Fees") =>
    plan({ monthTabs: [tab(OCTOBER, bank("03.10.2026", "Demo Bank", "€4.40", category, receipt))] }).open;

  it("says so on a Missing Receipt item, and which run fills N/A", () => {
    expect(fee()[0]).toMatchObject({ kind: MISSING, says: [ITEM_SAYS.markRows] });
    expect(ITEM_SAYS.markRows).toContain(`"${RUN_KINDS["mark-no-receipt"].what}"`);
  });

  it("says nothing of it for another Category, and is no item once it's marked", () => {
    expect(fee(NONE, "Books")[0]!.says).toEqual([says(MISSING)]);
    expect(fee(NA)).toEqual([]);
  });

  it("isn't said on a tab the run can't mark, for want of a column", () => {
    const cells = [
      ["Date", "Vendor", "Amount", "Category", "Receipt"].map((h) => cell(h)),
      ["03.10.2026", "Demo Bank", "€4.40", "Bank Fees", ""].map((t) => cell(t)),
    ];
    expect(plan({ monthTabs: [{ title: OCTOBER, cells }] }).open[0]!.says).toEqual([says(MISSING)]);
  });
});

describe("a stored item's state", () => {
  const state = (kind: number, today: string, over: Partial<LineToWrite>) => {
    const [item] = plan({ today, lines: [line(kind, file("scan-a"), over)] }).open;
    return [item!.state, item!.waits];
  };

  it.each([
    // The bank wait is 5 days and Claude's 3.
    [NO_ROW, "26.10.2026", "waiting", "Needs you from 27.10.2026"],
    [NO_ROW, "27.10.2026", "needs-you", null],
    [TOO_LONG, "24.10.2026", "waiting", "Needs you from 25.10.2026"],
    [TOO_LONG, "25.10.2026", "needs-you", null],
    [UNSURE, "22.10.2026", "needs-you", null],
    [UNREAD, "22.10.2026", "needs-you", null],
    [PERSONAL, "22.10.2026", "needs-you", null],
  ])("of kind %i, waiting from 22.10.2026, on %s is %s", (kind, today, want, waits) => {
    expect(state(kind, today, { waitFrom: parseDate("22.10.2026") })).toEqual([want, waits]);
  });

  it("counts from the day it was added when it has no day to wait from, by the clock of the Mac that added it", () => {
    const added = { waitFrom: null, added: "2026-10-22T00:30:00+02:00" };
    expect(state(NO_ROW, "26.10.2026", added)).toEqual(["waiting", "Needs you from 27.10.2026"]);
    expect(state(NO_ROW, "27.10.2026", added)).toEqual(["needs-you", null]);
  });

  it("needs the admin when neither day can be read", () => {
    expect(state(NO_ROW, "22.10.2026", { waitFrom: null, added: "yesterday" })).toEqual(["needs-you", null]);
  });
});

describe("a label", () => {
  const books = row(OCTOBER, "03.10.2026", 2490);
  const monthTabs = [tab(OCTOBER, bank("03.10.2026", "Example Books", "€24.90"))];

  it("shows on a live item and on a stored one, and changes no state", () => {
    const lines = (label: string) => [line(MISSING, books, { label }), line(UNSURE, file("scan-a"), { label })];
    const labelled = plan({ monthTabs, lines: lines("Ask Someone") });
    const bare = plan({ monthTabs, lines: lines("") });
    expect(labelled.open.map((i) => i.label)).toEqual(["Ask Someone", "Ask Someone"]);
    expect(labelled.open.map((i) => ({ ...i, label: "" }))).toEqual(bare.open);
    expect(labelled.status).toEqual(bare.status);
  });

  it("stays when a more specific kind comes onto the bank line", () => {
    const { open } = plan({ monthTabs, lines: [line(MISSING, books, { label: "Ask Someone" }), line(AMAZON, books)] });
    expect(open.map((i) => [i.kind, i.label])).toEqual([[AMAZON, "Ask Someone"]]);
  });

  it("on a live item whose cause is gone keeps nothing open", () => {
    const finished = [tab(OCTOBER, bank("03.10.2026", "Example Books", "€24.90", "Books", CHIP))];
    const { open, closed, status } = plan({
      monthTabs: finished,
      lines: [line(MISSING, books, { label: "Ask Someone" })],
    });
    expect([open, closed, status.months[0]!.state]).toEqual([[], [], "done"]);
  });
});

describe("unaccounted cash", () => {
  it("says what the months screen says, under the month whose tab it's on", async () => {
    const sheets = new FakeSheets();
    await sheets.addMonth(OCTOBER, [atm("03.10.2026", "€50.00")]);
    await sheets.addTab("Cash", [
      payment("05.10.2026", "Example Market", "€50.00", ""),
      payment("02.11.2026", "Example Kiosk", "€12.00", ""),
    ]);
    const now = new Date(2026, 11, 20);
    const target = { id: "demo", isProduction: false, label: "test copy" };
    const nothingStored = async () => ({ lines: [], missing: null, unread: false });
    const [october] = (await readMonths(sheets, target, now, TEST_PROGRAM, nothingStored)).months;
    const { monthTabs, cashTabs, today } = await readMonthStatus(sheets, now, TEST_PROGRAM);
    const { open } = planItems({ monthTabs, cashTabs, today, lines: [], program: TEST_PROGRAM });

    // Opened, it says what to do as well.
    const next =
      "Look in Receipts for those that were paid in cash. If something on the Cash tab is wrong or missing, ask support.";
    const short = `If the cash was withdrawn in 2025, ask support before you change anything. Otherwise: ${next}`;
    expect(open.map((i) => i.says.at(-1))).toEqual([next, short]);
    const wrong = open.map((i) => ({ ...i, says: i.says.slice(0, -1) }));
    expect(wrong.flatMap((i) => i.says)).toEqual(october!.notes);
    expect(wrong.map((i) => [i.what, i.month!.name, i.says])).toEqual([
      ["Cash, October 2026", "October 2026", ["1 cash payment has no receipt."]],
      [
        "Cash, November 2026",
        "October 2026",
        [
          "November 2026: Cash receipts are €12.00 more than the cash withdrawn.",
          "November 2026: 1 cash payment has no receipt.",
        ],
      ],
    ]);
    const kiosk = { tab: "Cash", date: "02.11.2026", vendor: "Example Kiosk", amount: "€12.00", open: "€12.00" };
    const together = { withdrawn: "€0.00", used: "€0.00", left: "€0.00" };
    expect(open[1]!.cash).toEqual({
      ...{ amount: "€12.00", of: "2026-11", withdrawals: [], together, left: [] },
      ...{ short: [kiosk], withoutReceipt: [kiosk] },
    });
    expect(open[0]!.cash!.amount).toBe("€50.00");
  });

  it("has every withdrawal of the month, one that is used up too, each with what used it from any month", () => {
    const feeLine = ["03.10.2026", "Demo Bank ATM", "€5.00", "", "CARD FEE", "", ""].map((t) => cell(t));
    const { open } = plan({
      monthTabs: [
        tab(SEPTEMBER, atm("28.09.2026", "€20.00")),
        tab(OCTOBER, atm("03.10.2026", "€50.00"), atm("20.10.2026", "€100.00")),
        tab(NOVEMBER),
      ],
      cashTabs: [
        {
          title: "Cash",
          cells: [
            feeLine,
            payment("05.10.2026", "Example Market", "€30.00"),
            payment("06.10.2026", "Example Kiosk", "€45.00", ""),
            payment("02.11.2026", "Example Cafe", "€10.00"),
          ],
        },
      ],
    });
    expect(open.map((i) => i.what)).toEqual(["Cash, October 2026"]);
    const { withdrawals, together, left } = open[0]!.cash!;
    expect(withdrawals).toEqual([
      {
        ...{ vendor: "Demo Bank ATM", date: "03.10.2026", withdrawn: "€50.00", used: "€50.00", left: "€0.00" },
        usedBy: [
          { is: "fee", vendor: "", date: "03.10.2026", used: "€5.00", partOf: null, noReceipt: false },
          // The first €20.00 of it came from September's cash.
          {
            ...{ is: "payment", vendor: "Example Market", date: "05.10.2026" },
            ...{ used: "€10.00", partOf: "€30.00", noReceipt: false },
          },
          {
            ...{ is: "payment", vendor: "Example Kiosk", date: "06.10.2026" },
            ...{ used: "€35.00", partOf: "€45.00", noReceipt: true },
          },
        ],
      },
      {
        ...{ vendor: "Demo Bank ATM", date: "20.10.2026", withdrawn: "€100.00", used: "€20.00", left: "€80.00" },
        usedBy: [
          expect.objectContaining({ vendor: "Example Cafe", date: "02.11.2026", used: "€10.00", partOf: null }),
          expect.objectContaining({ vendor: "Example Kiosk", used: "€10.00", partOf: "€45.00", noReceipt: true }),
        ],
      },
    ]);
    expect(together).toEqual({ withdrawn: "€150.00", used: "€70.00", left: "€80.00" });
    expect([left.map((l) => l.date), open[0]!.cash!.amount]).toEqual([["20.10.2026"], "€80.00"]);
  });

  it("knows a payment that is typed another way for the whole of it", () => {
    const typed = payment("05.10.2026", "Example Market", "").map((c, i) => (i === 2 ? cell("20.00 €", 20) : c));
    const { open } = plan({
      monthTabs: [tab(OCTOBER, atm("03.10.2026", "€50.00"))],
      cashTabs: [{ title: "Cash", cells: [typed] }],
    });
    expect(open[0]!.cash!.withdrawals[0]!.usedBy).toMatchObject([{ used: "€20.00", partOf: null }]);
  });

  it("names a line whose amount can't be read, with no amount of its own", () => {
    const { open } = plan({
      monthTabs: [tab(OCTOBER, atm("03.10.2026", "€50.00"))],
      cashTabs: [
        {
          title: "Cash",
          cells: [
            payment("05.10.2026", "Example Market", "€50.00"),
            payment("06.10.2026", "Example Kiosk", "about 12"),
          ],
        },
      ],
    });
    expect(open.map((i) => [i.what, i.says, i.cash!.amount])).toEqual([
      [
        "Cash, October 2026",
        ["The amount of the cash line Example Kiosk on 06.10.2026 can't be read. Ask support to correct it."],
        "",
      ],
    ]);
  });

  it("shows a label the admin gave it", () => {
    const { open } = plan({
      monthTabs: [tab(OCTOBER, atm("03.10.2026", "€50.00"))],
      cashTabs: [{ title: "Cash", cells: [payment("05.10.2026", "Example Market", "€20.00")] }],
      lines: [line(CASH, { type: "month", year: 2026, month: 10 }, { label: "Ask Someone" })],
    });
    expect(open.map((i) => [i.kindName, i.label])).toEqual([["Cash Unaccounted", "Ask Someone"]]);
  });
});

describe("two open finance sheets", () => {
  it("names a bank line by its tab, which holds the year, and a Cash line by the view's name for its tab", async () => {
    const december = [bank("29.12.2026", "Example Books", "€24.90")];
    const january = [bank("02.01.2027", "Example Books", "€24.90"), atm("04.01.2027", "€50.00")];
    const cash = [payment("05.01.2027", "Example Market", "€20.00", "")];
    const view = joinSheets([
      { year: 2026, sheets: await fillYear(new FakeSheets(), 2026, { month: 12, lines: december }) },
      { year: 2027, sheets: await fillYear(new FakeSheets(), 2027, { month: 1, lines: january, cash }) },
    ]);
    const monthTabs = await view.readTabs([DECEMBER, JANUARY]);
    const cashTabs = await view.readTabs(["Cash 2026", "Cash 2027"]);
    const { open } = plan({ monthTabs, cashTabs, today: "20.02.2027" });

    expect(open.map((i) => [i.what, i.where])).toEqual([
      ["Example Books, 29.12.2026, €24.90, December 2026", DECEMBER],
      ["Example Books, 02.01.2027, €24.90, January 2027", JANUARY],
      ["Cash, January 2027", "Cash 2027"],
    ]);
    expect(open[2]!.cash!.left.map((l) => l.tab)).toEqual([JANUARY]);
    expect(open[2]!.cash!.withoutReceipt.map((l) => l.tab)).toEqual(["Cash 2027"]);
  });

  it("names the Cash tab as its sheet has it while only one year is open", () => {
    const { open } = plan({
      monthTabs: [tab(OCTOBER, atm("03.10.2026", "€50.00"))],
      cashTabs: [{ title: "Cash 2026", cells: [payment("05.10.2026", "Example Market", "€20.00", "")] }],
    });
    expect(open.map((i) => [i.where, i.cash!.withoutReceipt[0]!.tab])).toEqual([["Cash", "Cash"]]);
  });

  it("makes one item of a month's cash when the old sheet's Cash tab has a line of the new year too", () => {
    const { open, status } = plan({
      today: "20.02.2027",
      monthTabs: [
        tab(DECEMBER, bank("29.12.2026", "Example Books", "€24.90", "Books", CHIP)),
        tab(JANUARY, atm("04.01.2027", "€50.00")),
      ],
      cashTabs: [
        { title: "Cash 2026", cells: [payment("03.01.2027", "Example Kiosk", "€7.00", "")] },
        { title: "Cash 2027", cells: [payment("05.01.2027", "Example Market", "€20.00")] },
      ],
    });
    // The two sheets' cash is one, so the old sheet's line uses the new one's (#633).
    expect(status.months.map((m) => [m.tab, m.state, m.gaps.length])).toEqual([
      [JANUARY, "needs-you", 1],
      [DECEMBER, "done", 0],
    ]);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      what: "Cash, January 2027",
      where: "Cash 2027 and Cash 2026",
      month: { key: "2027-01" },
      says: [
        "Cash unaccounted: €23.00.",
        "1 cash payment has no receipt.",
        "Cash is counted from December 2026 to January 2027.",
        "Look in Receipts for those that were paid in cash. If something on the Cash tab is wrong or missing, ask support.",
      ],
      cash: {
        amount: "€23.00",
        withdrawals: [
          {
            ...{ withdrawn: "€50.00", used: "€27.00", left: "€23.00" },
            usedBy: [
              { vendor: "Example Market", noReceipt: false },
              { vendor: "Example Kiosk", noReceipt: true },
            ],
          },
        ],
        left: [{ tab: JANUARY, open: "€23.00" }],
        short: [],
        withoutReceipt: [{ tab: "Cash 2026", vendor: "Example Kiosk" }],
      },
    });
  });

  it("doesn't send the admin to support for the turn of the year, which is counted across (#633)", () => {
    const monthTabs = [tab(DECEMBER, atm("29.12.2026", "€100.00")), tab(JANUARY, atm("04.01.2027", "€50.00"))];
    const saysOf = (first: CellInfo[][], next: CellInfo[][]) =>
      plan({
        ...{ today: "20.02.2027", monthTabs },
        cashTabs: [
          { title: "Cash 2026", cells: first },
          { title: "Cash 2027", cells: next },
        ],
      }).open.map((i) => [i.what, i.says]);
    const across = "Cash is counted from December 2026 to January 2027.";
    const ask = "A cash withdrawal may be missing, or an amount may be wrong. Ask support to look at the Cash tab.";
    const next = [
      "Cash is counted from December 2026 to January 2027.",
      "Look in Receipts for those that were paid in cash. If something on the Cash tab is wrong or missing, ask support.",
    ];
    const paid = (date: string, amount: string) => payment(date, "Example Market", amount);
    expect(saysOf([paid("30.12.2026", "€60.00")], [paid("05.01.2027", "€60.00")])).toEqual([
      ["Cash, January 2027", ["Cash unaccounted: €30.00.", ...next]],
    ]);
    expect(saysOf([], [paid("05.01.2027", "€40.00")])).toEqual([
      ["Cash, December 2026", ["Cash unaccounted: €60.00.", ...next]],
      ["Cash, January 2027", ["Cash unaccounted: €50.00.", ...next]],
    ]);
    expect(saysOf([], [paid("05.01.2027", "€170.00")])).toEqual([
      ["Cash, January 2027", ["Cash receipts are €20.00 more than the cash withdrawn.", across, ask]],
    ]);
  });

  it("makes one item of a month's cash when two tabs read as that month", () => {
    const { open, status } = plan({
      monthTabs: [tab("(1) January 2026", atm("04.01.2026", "€50.00")), tab("(01) January 2026")],
      cashTabs: [{ title: "Cash", cells: [payment("05.01.2026", "Example Market", "€20.00")] }],
    });
    expect(status.months.map((m) => m.gaps.length)).toEqual([1, 1]);
    expect(open.map((i) => [i.what, i.cash!.amount])).toEqual([["Cash, January 2026", "€30.00"]]);
  });

  it("shows the cash carried over among what was withdrawn, once the old year is finished", () => {
    const opening = ["01.01.2027", "", "€40.00", "", "CASH CARRIED OVER", "", ""].map((t) => cell(t));
    const { open } = plan({
      today: "20.02.2027",
      monthTabs: [tab(JANUARY)],
      cashTabs: [{ title: "Cash 2027", cells: [opening, payment("02.01.2027", "Example Market", "€25.00")] }],
    });
    expect(open).toMatchObject([
      {
        what: "Cash, January 2027",
        cash: {
          amount: "€15.00",
          withdrawals: [
            {
              ...{ vendor: "Cash carried over", date: "01.01.2027" },
              ...{ withdrawn: "€40.00", used: "€25.00", left: "€15.00" },
              usedBy: [{ vendor: "Example Market", used: "€25.00" }],
            },
          ],
          left: [{ vendor: "Cash carried over", open: "€15.00" }],
          withoutReceipt: [],
        },
      },
    ]);
  });
});

describe("the order", () => {
  it("is an open link, then Needs You by kind, then waiting by kind, each kind's oldest first", () => {
    const { open } = plan({
      today: "28.10.2026",
      monthTabs: [
        tab(
          OCTOBER,
          bank("26.10.2026", "Late", "€1.00"),
          bank("25.10.2026", "Later", "€2.00"),
          bank("09.10.2026", "B", "€3.00"),
          bank("soon", "C", "€4.00"),
          bank("08.10.2026", "A", "€5.00"),
        ),
        tab(SEPTEMBER, bank("30.09.2026", "Old", "€6.00", "")),
      ],
      lines: [
        line(SHARING, access("demo-person"), { what: "A person" }),
        line(NO_ROW, file("scan-b"), { what: "New slip", waitFrom: parseDate("27.10.2026") }),
        line(UNREAD, file("scan-c"), { what: "Added the 22nd" }),
        line(UNREAD, file("scan-d"), { what: "No day", added: "" }),
        line(UNREAD, file("scan-e"), { what: "Added the 21st", added: "2026-10-21T08:00:00+02:00" }),
        line(SHARING, access("anyoneWithLink"), { what: "An open link" }),
        { Key: "13/file:later", Kind: "13", Month: "2026-10" },
      ],
    });
    expect(open.map((i) => `${i.state} ${i.kind} ${i.line?.vendor ?? i.what}`)).toEqual([
      "needs-you 12 An open link",
      "needs-you 1 Old",
      "needs-you 1 A",
      "needs-you 1 B",
      "needs-you 1 C",
      "needs-you 4 Added the 21st",
      "needs-you 4 Added the 22nd",
      "needs-you 4 No day",
      "needs-you 12 A person",
      `needs-you null ${ITEM_SAYS.newer}`,
      "waiting 1 Later",
      "waiting 1 Late",
      "waiting 2 New slip",
    ]);
  });

  it("goes by what a sharing item holds, once its kind says so, before Google's ID for the grant", () => {
    const codec: HoldsCodec = { version: 1, googleIds: [], read: (data) => ({ ...data }) };
    const kinds: Kinds = new Map(KINDS).set(SHARING, { ...KINDS.get(SHARING)!, holds: codec });
    const { open } = plan({
      kinds,
      lines: [
        line(UNREAD, file("scan-a"), { what: "A scan" }),
        line(SHARING, access("anyoneWithLink"), {
          what: "A month folder without the link",
          holds: { openToAnyone: false },
        }),
        line(SHARING, access("a-domain"), { what: "Open", holds: { openToAnyone: true } }),
      ],
    });
    expect(open.map((i) => i.what)).toEqual(["Open", "A scan", "A month folder without the link"]);
  });
});

describe("which month an item is in", () => {
  const two = [
    tab(NOVEMBER, bank("02.11.2026", "Example Kiosk", "€4.00", "")),
    tab(SEPTEMBER, bank("30.09.2026", "Example Books", "€6.00", "")),
  ];
  const lines = [
    line(UNSURE, file("scan-sep"), { what: "September's", month: { year: 2026, month: 9 } }),
    line(UNSURE, file("scan-oct"), { what: "October's", month: { year: 2026, month: 10 } }),
    line(UNSURE, file("scan-aug"), { what: "August's", month: { year: 2026, month: 8 } }),
    line(UNSURE, file("scan-none"), { what: "No month's", month: null }),
    line(SHARING, access("demo-person"), { what: "Sharing" }),
    line(UNREAD, file("scan-closed"), {
      what: "Closed",
      month: { year: 2026, month: 9 },
      ...closed("2026-10-05T08:00:00Z"),
    }),
  ];

  it("is its own, or the one whose tab shows it when it has no tab; a sharing item is in none", () => {
    const { open, status } = plan({ monthTabs: two, lines });
    expect(open.filter((i) => i.line === null).map((i) => [i.what, i.month?.key ?? "none"])).toEqual([
      ["September's", "2026-09"],
      ["October's", "2026-09"],
      ["August's", "2026-09"],
      ["No month's", "none"],
      ["Sharing", "none"],
    ]);
    expect(status.months.map((m) => m.state)).toEqual(["needs-you", "needs-you"]);
  });

  it("picks what comes back when a month is given: its items, its closed ones and its count", () => {
    const all = plan({ monthTabs: two, lines });
    const september = plan({ monthTabs: two, lines, month: { year: 2026, month: 9 } });
    expect(september.open.map((i) => i.line?.vendor ?? i.what)).toEqual([
      "Example Books",
      "September's",
      "October's",
      "August's",
    ]);
    expect([september.needsYou, september.waiting, september.closed.map((c) => c.what)]).toEqual([4, 0, ["Closed"]]);
    expect(all.needsYou).toBe(7);
    expect(september).toEqual(inMonth(all, { year: 2026, month: 9 }));
    expect(plan({ monthTabs: two, lines, month: { year: 2026, month: 10 } })).toMatchObject({
      open: [],
      needsYou: 0,
      closed: [],
    });
  });

  it("is none on a sheet with no month tabs, and the items still show", () => {
    const { open, status } = plan({ monthTabs: [], lines });
    expect(open).toHaveLength(5);
    expect([open.every((i) => i.month === null), status.months]).toEqual([true, []]);
  });
});

describe("an old receipt with no bank line (#672)", () => {
  const done = bank("12.10.2026", "Example Kiosk", "€8.40", "Groceries", CHIP);
  const SCAN = file("scan-1");
  /** October, whose one bank line is finished, with one more item. Its last day is 60 days before 30.12.2026. */
  const october = (item: Written, today = "31.12.2026") => {
    const all = plan({ monthTabs: [tab(OCTOBER, done)], lines: [item], today });
    const { needsYou, waiting, months } = itemsView(all, READ);
    return { state: all.status.months[0]!.state, open: all.open.length, total: needsYou + waiting, month: months[0]! };
  };
  const DONE = { state: "done", open: 1, total: 1, month: { needsYou: 0, waiting: 0, apart: [expect.any(String)] } };
  const HOLDS = { state: "needs-you", open: 1, total: 1, month: { needsYou: 1, waiting: 0, apart: [] } };
  const named = (as: string, lines: object[] = [{ tab: OCTOBER, date: "12.10.2026", cents: 840, place: 1 }]) => ({
    holds: { as, lines, why: "ambiguous" },
  });

  it.each([NO_ROW, UNSURE, UNREAD, TOO_LONG, PERSONAL])("of kind %i lets its month go, and stays open", (kind) => {
    expect(october(line(kind, SCAN))).toMatchObject(DONE);
  });

  it("holds its month until its 60th day is over, by its month's last day or the day it waits from", () => {
    expect(october(line(UNREAD, SCAN), "30.12.2026")).toMatchObject(HOLDS);
    const waits = line(NO_ROW, SCAN, { waitFrom: parseDate("27.10.2026") });
    expect(october(waits, "26.12.2026")).toMatchObject(HOLDS);
    expect(october(waits, "27.12.2026")).toMatchObject(DONE);
  });

  it("holds its month at any age while it names a bank line it may belong to, and not as a copy or with none", () => {
    expect(october(line(UNSURE, SCAN, named("choice")))).toMatchObject(HOLDS);
    expect(october(line(UNSURE, SCAN, named("choice", [])))).toMatchObject(DONE);
    expect(october(line(NO_ROW, SCAN, named("copy")))).toMatchObject(DONE);
  });

  it("holds its month at any age when a bank line has its file: its filing stopped half way", () => {
    // The kiosk's Receipt cell points at this file.
    expect(october(line(UNREAD, file("demo-file-1")))).toMatchObject(HOLDS);
  });

  it.each([
    ["can't be read", "typed by hand"],
    ["is a later version's", '{"v":9}'],
  ])("holds its month at any age when what it holds %s", (_, Holds) => {
    expect(october({ ...lineTexts(line(UNSURE, SCAN)), Holds })).toMatchObject(HOLDS);
  });

  it("is a receipt: any other old item holds its month", () => {
    expect(october(line(DUPLICATE, SCAN))).toMatchObject(HOLDS);
    expect(october(line(RECHECK, row(OCTOBER, "01.10.2026", 100)))).toMatchObject(HOLDS);
  });

  it("counts for the month whose tab shows it by its own month's age", () => {
    const march = { month: { year: 2026, month: 3 } };
    expect(october(line(UNREAD, SCAN, march), "10.11.2026")).toMatchObject(DONE);
  });
});

describe("closed and dismissed items", () => {
  const books = row(OCTOBER, "03.10.2026", 2490);
  const missing = [tab(OCTOBER, bank("03.10.2026", "Example Books", "€24.90"))];
  const finished = [tab(OCTOBER, bank("03.10.2026", "Example Books", "€24.90", "Books", CHIP))];

  it("are given apart, newest first, with who, when, how and why", () => {
    const {
      open,
      closed: over,
      status,
    } = plan({
      monthTabs: finished,
      lines: [
        line(UNREAD, file("scan-a"), { what: "First", ...closed("2026-10-24T09:05:00+02:00") }),
        line(RECHECK, books, {
          what: "Example Books",
          label: "Ask Someone",
          ...closed("2026-10-26T18:40:00+01:00", { how: "You dismissed it", dismissedBecause: "Not ours" }),
        }),
        // Later on the clock than the first, though its text sorts before it.
        line(UNSURE, file("scan-b"), {
          what: "Second",
          ...closed("2026-10-24T08:30:00+00:00", { resolvedBy: { run: "20261024-083000-a1b2c3" } }),
        }),
        line(NO_ROW, file("scan-c"), { what: "No time", ...closed("done") }),
      ],
    });
    expect(open).toEqual([]);
    expect(status.months[0]!.state).toBe("done");
    expect(over.map((c) => [c.what, c.state, c.closedAt, c.closedBy, c.how, c.because, c.label])).toEqual([
      [
        "Example Books",
        "dismissed",
        "26.10.2026 at 18:40",
        "Demo Admin",
        "You dismissed it",
        "Not ours",
        "Ask Someone",
      ],
      ["Second", "closed", "24.10.2026 at 08:30", "A run", "Filed in a run", "", ""],
      ["First", "closed", "24.10.2026 at 09:05", "Demo Admin", "Filed in a run", "", ""],
      ["No time", "closed", "", "Demo Admin", "Filed in a run", "", ""],
    ]);
  });

  it("aren't there while the item is open again, live or stored, under another kind or not", () => {
    const wasClosed = (kind: number, subject: Subject) => line(kind, subject, closed("2026-10-24T09:05:00+02:00"));
    const live = plan({ monthTabs: missing, lines: [wasClosed(MISSING, books)] });
    expect([live.open.length, live.closed]).toEqual([1, []]);

    const again = plan({ lines: [wasClosed(UNSURE, file("scan-a")), line(UNSURE, file("scan-a"))] });
    expect([again.open.length, again.closed]).toEqual([1, []]);

    const under = plan({ monthTabs: missing, lines: [wasClosed(MISSING, books), line(AMAZON, books)] });
    expect([under.open.map((i) => i.kind), under.closed]).toEqual([[AMAZON], []]);
  });

  it("are one for each item: its newest line", () => {
    const at = (time: string, what: string) => line(UNSURE, file("scan-a"), { what, ...closed(time) });
    const { closed: over } = plan({
      lines: [at("2026-10-24T09:00:00Z", "Older"), at("2026-10-25T09:00:00Z", "Newer")],
    });
    expect(over.map((c) => c.what)).toEqual(["Newer"]);
  });
});

describe("two open lines with one key", () => {
  it("show the newest, with a note", () => {
    const { open } = plan({
      lines: [
        line(UNSURE, file("scan-a"), { what: "Older" }),
        line(UNSURE, file("scan-a"), { what: "Newer", label: "Ask Someone" }),
      ],
    });
    expect(open.map((i) => [i.what, i.label, i.says.at(-1)])).toEqual([["Newer", "Ask Someone", ITEM_SAYS.twice]]);
  });

  it("on a live item show the newest label, with the note", () => {
    const books = row(OCTOBER, "03.10.2026", 2490);
    const { open } = plan({
      monthTabs: [tab(OCTOBER, bank("03.10.2026", "Example Books", "€24.90"))],
      lines: ["Ask Someone", "Waiting for the Vendor"].map((label) => line(MISSING, books, { label })),
    });
    expect(open.map((i) => [i.label, i.says.at(-1)])).toEqual([["Waiting for the Vendor", ITEM_SAYS.twice]]);
  });

  it("have no note when the older one is closed", () => {
    const { open } = plan({
      lines: [line(UNSURE, file("scan-a"), closed("2026-10-24T09:00:00Z")), line(UNSURE, file("scan-a"))],
    });
    expect(open[0]!.says).toEqual([says(UNSURE)]);
  });
});

describe("a line this version doesn't know", () => {
  const later = { Key: `13/file:${IBAN}`, Kind: "13", Month: "2026-10", What: `From ${IBAN}`, Label: "Later's own" };

  it("shows what to do and nothing from the line, and its month needs the admin", () => {
    const { open, status, needsYou } = plan({ lines: [later] });
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      what: "This item can't be read. Click Quit, then open the app again from the Dock: It updates as it opens. If the item still can't be read, call support.",
      id: null,
      kind: null,
      says: [],
    });
    expect(texts(open).filter((t) => t.includes("Later") || t.includes("DE00"))).toEqual([]);
    expect([needsYou, status.months[0]!.state, status.months[0]!.counts.needsYou]).toEqual([1, "needs-you", 0]);
  });

  it("is over once its newest line is resolved, and two different ones are two items", () => {
    const over = { ...later, Resolved: "2026-11-01T10:00:00+01:00" };
    const { open, closed: past } = plan({ lines: [later, { Key: "", Kind: "x" }, over] });
    expect(open.map((i) => i.month)).toEqual([null]);
    expect(past.map((c) => [c.what, c.closedAt])).toEqual([[ITEM_SAYS.newer, "01.11.2026 at 10:00"]]);
  });
});

describe("the texts", () => {
  it("hold no bank identifier, whichever cell or line one is in", () => {
    const { open, closed: over } = plan({
      today: "20.12.2026",
      monthTabs: [
        tab(
          OCTOBER,
          bank(`soon ${IBAN}`, `Books ${IBAN}`, `about ${IBAN}`, `Books ${IBAN}`),
          bank("04.10.2026", `ATM ${IBAN}`, "€50.00", "CASH WITHDRAW", NA),
        ),
      ],
      cashTabs: [{ title: "Cash", cells: [payment("05.10.2026", `Market ${IBAN}`, "€20.00", "")] }],
      lines: [UNSURE, UNREAD].map((kind) =>
        line(kind, file("scan-a"), {
          what: `Paid from ${IBAN}`,
          where: `Folder ${IBAN}`,
          label: `Ask ${IBAN}`,
          ...(kind === UNREAD ? closed("2026-10-24T09:00:00Z", { how: IBAN, dismissedBecause: IBAN }) : {}),
        }),
      ),
    });
    expect([open.length, over.length]).toEqual([3, 1]);
    expect(texts([open, over]).filter((t) => t.includes("DE00") || t.includes("12345678"))).toEqual([]);
  });

  it("come with an ID that is the item's key", () => {
    const { open } = plan({
      monthTabs: [tab(OCTOBER, bank("03.10.2026", "Example Books", "€24.90"))],
      lines: [line(UNSURE, file("scan-a"))],
    });
    expect(open.map((i) => keyTextOf(i.id!))).toEqual([`1/row:${OCTOBER}|03.10.2026|2490|1`, "3/file:scan-a"]);
  });
});

describe("a kind a later ticket adds", () => {
  it("is in the list with nothing changed here: its place, its wait, its sentence and what it holds", () => {
    const codec: HoldsCodec = { version: 1, googleIds: [], read: (data) => ({ ...data }) };
    const late: KindSpec = {
      number: 13,
      name: "Example Kind",
      says: "It is an example.",
      source: "stored",
      wait: { days: "waitForBankDays", from: "wait from" },
      dismissable: true,
      subjects: ["row", "file"],
      fingerprint: false,
      holds: codec,
    };
    const kinds: Kinds = new Map(KINDS).set(13, late);
    const added = (subject: Subject): LineToWrite => ({
      ...line(UNSURE, subject, { waitFrom: parseDate("09.11.2026"), holds: { note: "Demo" } }),
      key: { kind: 13, subject, fingerprint: null },
    });
    const { open, status } = plan({
      kinds,
      monthTabs: [tab(OCTOBER, bank("03.10.2026", "Example Books", "€24.90", "Books", CHIP))],
      lines: [added(row(OCTOBER, "03.10.2026", 2490)), added(file("scan-a"))],
    });
    for (const item of open) {
      expect(item).toMatchObject({
        kindName: "Example Kind",
        waits: "Needs you from 14.11.2026",
        says: ["It is an example."],
        holds: { state: "read", data: { note: "Demo" } },
      });
    }
    expect(open.map((i) => i.about)).toEqual(["row", "file"]);
    expect(status.months[0]!.counts).toMatchObject({ done: 0, waiting: 1 });
  });
});

describe("what the months screen reads", () => {
  it("comes back with the cells it was worked out from, and today", async () => {
    const sheets = new FakeSheets();
    await sheets.addMonth(OCTOBER, [bank("03.10.2026", "Example Books", "€24.90")]);
    await sheets.addTab("Cash", [payment("05.10.2026", "Example Market", "€20.00")]);
    const read = await readMonthStatus(sheets, new Date(2026, 10, 10), TEST_PROGRAM);
    const today: CalendarDate = { year: 2026, month: 11, day: 10 };
    expect(read.today).toEqual(today);
    expect(read.monthTabs).toEqual([{ title: OCTOBER, cells: await sheets.readCells(OCTOBER) }]);
    expect(read.cashTabs).toEqual([{ title: "Cash", cells: await sheets.readCells("Cash") }]);
    expect(planItems({ ...read, lines: [], program: TEST_PROGRAM }).status).toEqual(read.plan);
  });
});

describe("what the app sends of the list", () => {
  const held = [{ ...lineTexts(line(UNSURE, file("scan-1"))), Holds: '{"v":1,"lines":["a later version\'s"]}' }];

  it("has what an item holds once its kind registers it, and nothing of it before", () => {
    const codec: HoldsCodec = { version: 1, googleIds: [], read: (data) => ({ ...data }) };
    const kinds: Kinds = new Map(KINDS).set(UNSURE, { ...KINDS.get(UNSURE)!, holds: codec });

    expect(itemsView(plan({ lines: held, kinds }), READ).open[0]!.holds).toEqual({ lines: ["a later version's"] });
    expect(itemsView(plan({ lines: held }), READ).open[0]!.holds).toBeNull();
  });

  it("has nothing of a Holds that its kind can't read, or that a later version wrote", () => {
    const codec: HoldsCodec = { version: 1, googleIds: [], read: () => null };
    const kinds: Kinds = new Map(KINDS).set(UNSURE, { ...KINDS.get(UNSURE)!, holds: codec });
    const later = [{ ...held[0]!, Holds: '{"v":2,"lines":["a later version\'s"]}' }];

    for (const lines of [held, later])
      expect(JSON.stringify(itemsView(plan({ lines, kinds }), READ))).not.toContain("a later version");
  });
});
