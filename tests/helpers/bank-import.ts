// A made-up bank file and an app ready to import it, for the tests of the import and its preview. Synthetic data only.

import { bankCsv, type CsvBooking } from "../../src/sandbox/demo-data/bank-csv";
import { cell, type FakeSheets, headerRow, sheetRow } from "../../src/sandbox/fakes/sheets";
import { parseDate } from "../../src/shared/dates";
import { GRID } from "../../src/shared/rules/read";
import { CATEGORIES_HEADERS, CATEGORIES_TAB, SETTINGS_TAB } from "../../src/shared/settings";
import { LEDGER_HEADER, LEDGER_TAB } from "../../src/tools/import-bank-statement/ledger";
import { type Built, buildApp, demoFakes, FINANCE, TOOL } from "./app-context";
import { type Rows, rulesNow, tabCells } from "./rule-tabs";

export const ACCOUNT = "DE00123456780000000000";
export const NAME = `${ACCOUNT}_EUR_31-10-2026_0930.csv`;
export const SEPTEMBER = "(9) September 2026";
export const OCTOBER = "(10) October 2026";
const TEMPLATE_HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];
const RULE_TABS = ["Vendors", "Credits", "Tags"] as const;
export const FINANCE_TARGET = { id: FINANCE, isProduction: false, label: "test copy" };
export const TOOL_TARGET = { id: TOOL, isProduction: false, label: "test tool spreadsheet" };

const CATEGORIES: Record<string, string>[] = [
  { Category: "Supplies", "Used for": "Debit" },
  { Category: "Bank Fees", "Used for": "Debit", "No receipt needed because": "bank fee" },
  { Category: "Other income", "Used for": "Credit", "No receipt needed because": "payment in" },
];
const RULES: Rows = {
  Vendors: [
    { "Bank text starts with": "EXAMPLE SHOP", Vendor: "Example Shop", Category: "Supplies" },
    { "Bank text starts with": "EXAMPLE BANK", Vendor: "Example Bank", Category: "Bank Fees" },
  ],
};

/** A bank row: a payment out to `who`, or with a positive amount one in from them. */
export function booking(day: string | null, who: string, amountCents: number): CsvBooking {
  const date = day === null ? null : parseDate(day);
  return {
    bookingDate: date,
    valueDate: date,
    type: "Transfer",
    bookingText: date ? `${who} End-To-End Reference:NOTPROVIDED` : `${who} authorized on 24.10.2026`,
    amountCents,
    category: "",
    sender: amountCents > 0 ? who : "",
    recipient: amountCents > 0 ? "" : who,
    purpose: "",
  };
}
export const OLD = booking("20.08.2026", "EXAMPLE OLD", -500);
export const SHOP = booking("05.09.2026", "EXAMPLE SHOP 12", -1250);
export const UNKNOWN = booking("06.09.2026", "EXAMPLE UNKNOWN", -800);
const FEE = booking("30.09.2026", "EXAMPLE BANK", -250);
const PAYER = booking("02.10.2026", "EXAMPLE PAYER", 231875);
export const PENDING = booking(null, "EXAMPLE CAFE", -430);
export const ALL = [OLD, SHOP, UNKNOWN, FEE, PAYER, PENDING];
export const csv = (...bookings: CsvBooking[]): string => bankCsv(ACCOUNT, bookings);

export const record = (account = "…0000") => [
  [cell("Imports start"), cell("01.09.2026")],
  [cell("Account"), cell(account)],
  [],
  LEDGER_HEADER.map((h) => cell(h)),
];

export interface World extends Built {
  finance: FakeSheets;
  tool: FakeSheets;
}

export interface Spec {
  rules?: Rows | null;
  otherCredits?: string | null;
  app?: Parameters<typeof buildApp>[0];
}

/** An app whose rules, import record and finance sheet are ready: September is there, with one line typed by hand. */
export async function world({ rules = RULES, otherCredits = "Other income", app = {} }: Spec = {}): Promise<World> {
  const on = demoFakes();
  const tool = on.fakes.sheet(TOOL);
  const settings = tool.tab(SETTINGS_TAB).grid;
  const row = settings.find((r) => r[0]?.text === "Other credits category");
  if (row) row[1] = cell(otherCredits ?? "");
  else settings.push(["Other credits category", otherCredits ?? "", ""].map((t) => cell(t)));
  if (rules !== null) {
    const { tabs } = rulesNow(rules);
    for (const tab of RULE_TABS)
      await tool.addTab(
        tab,
        tabs[GRID[tab]].map((r) => [...r]),
      );
    await tool.addTab(CATEGORIES_TAB, tabCells(CATEGORIES_HEADERS, CATEGORIES));
  }
  const finance = on.fakes.sheet(FINANCE);
  const validation = { options: CATEGORIES.map((c) => c.Category!), ranges: [{ startRow: 1, endRow: 1000 }] };
  await finance.addMonth(SEPTEMBER, [sheetRow({ date: "01.09.2026", amount: "€3.00", vendor: "Typed" })], validation);
  await finance.addTab("Template", [headerRow(TEMPLATE_HEADERS)], { hidden: true, validation });
  await finance.addTab(LEDGER_TAB, record(), { hidden: true });
  return { ...buildApp({ on, ...app }), finance, tool };
}

const HEADERS = { host: "127.0.0.1:4321", origin: "http://127.0.0.1:4321" };
export const withCookie = { ...HEADERS, cookie: "books-token=made-at-launch-for-this-test" };

export function form(file: string | Uint8Array<ArrayBuffer>, name = NAME): FormData {
  const body = new FormData();
  body.set("file", new File([file], name, { type: "text/csv" }));
  return body;
}
