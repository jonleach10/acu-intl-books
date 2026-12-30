// What the scenes of a bank line's Category and Tag start from, beside the items of plant-items.ts: a program with some
// more Categories and two tags, and an October line whose Category somebody took out, so that a vendor
// rule gives a line something it hasn't. Made up.

import { TAGS_HEADERS, TAGS_TAB } from "../../shared/rules/tabs";
import { CATEGORIES_HEADERS, CATEGORIES_TAB } from "../../shared/settings";
import { findHeader } from "../../shared/sheet-cells";
import { LEDGER_TAB } from "../../tools/import-bank-statement/ledger";
import { V } from "../demo-data/bookings";
import { cell, type FakeSheets } from "../fakes/sheets";

const OCTOBER = "(10) October 2026";
const MORE_CATEGORIES = ["Academic", "Insurance", "Meals", "Medical", "Postage", "Rent", "Tickets", "Transport"];
const TAGS = ["Excursion", "Music Week"];

export function plantLines(finance: FakeSheets, tool: FakeSheets): void {
  const add = (tab: string, headers: readonly string[], column: string, names: readonly string[]): void => {
    const { grid } = tool.tab(tab);
    for (const name of names) grid.push(headers.map((h) => cell(h === column ? name : "")));
  };
  add(CATEGORIES_TAB, CATEGORIES_HEADERS, "Category", MORE_CATEGORIES);
  add(TAGS_TAB, TAGS_HEADERS, "Tag", TAGS);
  setInSheet(finance, "15.10.2026", V.utility.name, "Category", "");
  // A vendor of its own, so that a scene can tell its line from the chemist's others. No rule names it.
  setInSheet(finance, CHEMIST_ON, V.chemist.name, "Vendor", NO_RULE);
  // In the import record too, as if imported under that name: the app fills no line that nothing says the side of.
  renameInRecord(finance, CHEMIST_ON, V.chemist.name, NO_RULE);
}

/** A line with its receipt and no Category. */
const CHEMIST_ON = "20.10.2026";
const NO_RULE = "Muster Apotheke";

/** Somebody gives that line a Category in the sheet. */
export function setMeanwhile(finance: FakeSheets): void {
  setInSheet(finance, CHEMIST_ON, NO_RULE, "Category", "Medical");
}

/** Somebody writes the vendor of the first made-up receipt's bank line (plant-receipts.ts) another way. */
export function nameLineMeanwhile(finance: FakeSheets): void {
  const { grid } = finance.tab(OCTOBER);
  const [date, name] = ["08.10.2026", V.chemist.name];
  // The click may ask twice.
  if (grid.some((r) => r.some((c) => c.text === name) && r.some((c) => c.text === date)))
    setInSheet(finance, date, name, "Vendor", `${name} Nord`);
}

function renameInRecord(finance: FakeSheets, date: string, vendor: string, name: string): void {
  const { grid } = finance.tab(LEDGER_TAB);
  const texts = grid.map((r) => r.map((c) => c.text));
  const { columns } = findHeader(texts, ["Booking date", "Vendor"]);
  const row = texts.findIndex((r) => r[columns["Booking date"]!] === date && r[columns.Vendor!] === vendor);
  if (row === -1) throw new Error(`The demo's import record has no line of ${vendor} on ${date}`);
  grid[row]![columns.Vendor!] = cell(name);
}

function setInSheet(
  finance: FakeSheets,
  date: string,
  vendor: string,
  column: "Vendor" | "Category",
  text: string,
): void {
  const { grid } = finance.tab(OCTOBER);
  const texts = grid.map((r) => r.map((c) => c.text));
  const { columns } = findHeader(texts, ["Date", "Vendor", "Category"]);
  const row = texts.findIndex((r) => r[columns.Date!] === date && r[columns.Vendor!] === vendor);
  if (row === -1) throw new Error(`The demo's October has no line of ${vendor} on ${date}`);
  grid[row]![columns[column]!] = cell(text);
}
