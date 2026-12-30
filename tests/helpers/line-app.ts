// The app on the fakes with one month of bank lines, the rule tabs, the Categories and a Needs attention tab, for reading
// and setting a line's Category and Tag. Made-up vendors, amounts and rules.

import type { LineDetail } from "../../src/app/api";
import { cell } from "../../src/sandbox/fakes/sheets";
import { parseDate } from "../../src/shared/dates";
import { bankLineKey, type RowSubject } from "../../src/shared/items/key";
import { KINDS } from "../../src/shared/items/kinds";
import {
  ITEM_COLUMNS,
  type ItemColumn,
  ITEMS_TAB,
  type LineToWrite,
  lineTexts,
  newLine,
  rowOf,
} from "../../src/shared/items/line";
import type { ProposalColumn } from "../../src/shared/items/rule-proposal";
import { formatMoney, tryParseMoney } from "../../src/shared/money";
import { proposalFingerprint } from "../../src/shared/rules/proposal";
import { GRID } from "../../src/shared/rules/read";
import { CATEGORIES_HEADERS, CATEGORIES_TAB } from "../../src/shared/settings";
import type { CellInfo } from "../../src/shared/sheet-cells";
import { LEDGER_HEADER, LEDGER_TAB } from "../../src/tools/import-bank-statement/ledger";
import { type Built, buildApp, demoFakes, FINANCE, get, post, TOOL } from "./app-context";
import { CATEGORIES, type Rows, rulesNow, tabCells } from "./rule-tabs";

export const OCTOBER = "(10) October 2026";
export const HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt"];
export const CATEGORY = HEADERS.indexOf("Category");
export const TAG = HEADERS.indexOf("Tag");

const RULES: Rows = {
  Vendors: [
    { "Bank text starts with": "EXAMPLE BOOKS", Vendor: "Example Books", Category: "Books" },
    { "Bank text starts with": "EXAMPLE PAYER", Vendor: "Example Payer", "Credit category": "Refunds" },
  ],
  Tags: [
    { Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" },
    { Tag: "Term 1" },
    { Tag: "Old Tag", "Turned off on": "01.10.2026" },
  ],
};

/** A bank line with nothing missing but, unless given, its Category. */
export function bank(date: string, vendor: string, amount: string, category = "", tag = ""): CellInfo[] {
  return [date, vendor, amount, category, tag, "", "N/A"].map((t) => cell(t));
}

/**
 * Puts these lines in the import record as payments out, as the import leaves them, in the finance sheet unless another is
 * given. A line whose amount shows money in stays out of it, and so does one with no amount.
 */
export async function recordLines(
  { fakes }: Pick<Built, "fakes">,
  tab: string,
  lines: CellInfo[][],
  sheetId = FINANCE,
): Promise<void> {
  const sheet = fakes.sheet(sheetId);
  if (!sheet.tabs.some((t) => t.title === LEDGER_TAB))
    await sheet.addTab(LEDGER_TAB, [LEDGER_HEADER.map((h) => cell(h))], { hidden: true });
  const { grid } = sheet.tab(LEDGER_TAB);
  for (const [date, vendor, amount] of lines) {
    const cents = tryParseMoney(amount!.text);
    if (cents === null) continue;
    const texts = [date!.text, "", vendor!.text, tab, "2026-10-22T08:00:00.000Z", "made-up.csv", ""];
    const row = [cell(`line ${grid.length}`), ...texts.map((t) => cell(t))];
    row[2] = cell(formatMoney(-cents), -cents / 100);
    grid.push(row);
  }
}

export const subject = (date: string, cents: number, place = 1): RowSubject => ({
  type: "row",
  tab: OCTOBER,
  date: parseDate(date),
  cents,
  place,
});
/** No Category and no Tag, on row 2. */
export const BOOKS = subject("03.10.2026", 2490);
/** Travel and Events, on row 3. */
export const KIOSK = subject("12.10.2026", 840);

export interface LineApp {
  headers?: string[];
  lines?: CellInfo[][];
  /** Null for no rule tabs and no Categories tab. */
  rules?: Rows | null;
  categories?: Record<string, string>[];
  /** The Tag column's own dropdown. */
  tagOptions?: string[];
  /** False for lines the import record doesn't have, as when a person typed them. */
  recorded?: false;
  /** Null for no Needs attention tab. */
  items?: LineToWrite[] | null;
  on?: ReturnType<typeof demoFakes>;
  /** Kinds of run or routes of the test's own. */
  app?: Pick<NonNullable<Parameters<typeof buildApp>[0]>, "runKinds" | "routes">;
}

export async function lineApp(opts: LineApp = {}): Promise<Built> {
  const { headers = HEADERS, rules = RULES, categories = CATEGORIES, items = [], on = demoFakes() } = opts;
  const built = buildApp({ on, ...opts.app });
  const finance = built.fakes.sheet(FINANCE);
  const lines = opts.lines ?? [
    bank("03.10.2026", "Example Books", "€24.90"),
    bank("12.10.2026", "Example Kiosk", "€8.40", "Travel", "Events"),
  ];
  await finance.addTab(OCTOBER, [headers.map((h) => cell(h)), ...lines]);
  finance.tab(OCTOBER).tagOptions = opts.tagOptions;
  if (opts.recorded !== false) await recordLines(built, OCTOBER, lines);
  const tool = built.fakes.sheet(TOOL);
  if (rules !== null) {
    const { tabs } = rulesNow(rules);
    for (const tab of ["Vendors", "Credits", "Tags"] as const) {
      await tool.addTab(
        tab,
        tabs[GRID[tab]].map((r) => [...r]),
      );
    }
    await tool.addTab(CATEGORIES_TAB, tabCells(CATEGORIES_HEADERS, categories));
  }
  if (items !== null) {
    const rows = [[...ITEM_COLUMNS], ...items.map((l) => rowOf(lineTexts(l, KINDS), ITEM_COLUMNS))];
    await tool.addTab(
      ITEMS_TAB,
      rows.map((r) => r.map((t) => cell(t))),
    );
  }
  return built;
}

const ADDED = "2026-10-22T08:00:00.000+02:00";

/** An item's line on a bank line, open unless `over` closes it. */
export function itemOn(on: RowSubject, kind: number, over: Partial<LineToWrite> = {}): LineToWrite {
  return {
    ...newLine(
      {
        key: { kind, subject: on, fingerprint: null },
        month: { year: 2026, month: 10 },
        what: "Demo",
        where: OCTOBER,
        waitFrom: null,
        holds: null,
      },
      ADDED,
    ),
    ...over,
  };
}

/** A vendor rule's open proposal for one cell of a bank line. */
export function proposalOn(
  on: RowSubject,
  column: ProposalColumn,
  holds: string,
  gives: string,
  over: Partial<LineToWrite> = {},
): LineToWrite {
  const side = column === "Tag" ? null : ("Category" as const);
  return itemOn(on, 9, {
    key: { kind: 9, subject: on, fingerprint: proposalFingerprint({ column, holds, gives }) },
    holds: { column, holds, gives, side, bankText: "EXAMPLE", change: "20261001-090000-abcdef-1" },
    ...over,
  });
}

/** The Needs attention tab's lines under its header, by column. */
export function itemLines({ fakes }: Built): Record<ItemColumn, string>[] {
  return fakes
    .sheet(TOOL)
    .tab(ITEMS_TAB)
    .grid.slice(1)
    .map((r) => Object.fromEntries(ITEM_COLUMNS.map((c, i) => [c, r[i]?.text ?? ""])) as Record<ItemColumn, string>);
}

export const linePath = (on: RowSubject): string => `/api/lines/${encodeURIComponent(bankLineKey(on))}`;

/** Asks for the rule that a save of these values may be worth, as the screen does once the save is in. */
export async function askOffer(built: Built, on: RowSubject, set: object): Promise<Response> {
  const columns = Object.keys(set).map((name) => (name === "tags" ? "tag" : name));
  return post(built.app, `${linePath(on)}/offer`, { set: columns });
}

export async function readLine(built: Built, on: RowSubject): Promise<LineDetail> {
  const res = await get(built.app, linePath(on));
  if (res.status !== 200) throw new Error(`${res.status} ${await res.text()}`);
  return (await res.json()) as LineDetail;
}
