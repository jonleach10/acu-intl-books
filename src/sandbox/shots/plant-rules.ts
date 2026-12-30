// What the scenes of the Rules page start from, beside the Categories and tags of plant-lines.ts: some forty vendor
// rules, one of them turned off, and tags that a vendor rule gives. The demo's own vendor rule for
// the chemist gives no Category, so its bank lines have none. Made up.

import { TAGS_HEADERS, TAGS_TAB, VENDORS_HEADERS, VENDORS_TAB } from "../../shared/rules/tabs";
import { V } from "../demo-data/bookings";
import { cell, type FakeSheets } from "../fakes/sheets";

const MORE_VENDORS: readonly [vendor: string, category: string][] = [
  ["Alpenblick Hostel", "Travel"],
  ["Atelier Beispiel", "Events"],
  ["Beispiel Apotheke am Markt", "Medical"],
  ["Beispiel Copyshop", "Office Supplies"],
  ["Beispiel Kletterhalle", "Events"],
  ["Blumen Fiktiv", "House Items"],
  ["Buchhandlung Muster", "Academic"],
  ["Café Beispiel", "Meals"],
  ["Cinema Fiktiv", "Tickets"],
  ["Druckerei Muster", "Office Supplies"],
  ["Eisdiele Beispiel", "Meals"],
  ["Fahrradladen Muster", "Transport"],
  ["Fiktiv Gartenmarkt", "House Items"],
  ["Fiktiv Versicherung", "Insurance"],
  ["Galerie Muster", "Tickets"],
  ["Gasthaus Beispiel", "Meals"],
  ["Hausverwaltung Fiktiv", "Rent"],
  ["Hostel Musterstadt", "Travel"],
  ["Imbiss am Musterplatz", "Meals"],
  ["Jugendherberge Beispiel", "Travel"],
  ["Kino Muster", "Tickets"],
  ["Konzerthaus Fiktiv", "Tickets"],
  ["Lernmittel Beispiel", "Academic"],
  ["Museum Musterstadt", "Tickets"],
  ["Muster Post", "Postage"],
  ["Nahverkehr Beispiel", "Transport"],
  ["Optik Fiktiv", "Medical"],
  ["Papeterie Muster", "Office Supplies"],
  ["Pizzeria Beispiel", "Meals"],
  ["Reisebüro Fiktiv", "Travel"],
  ["Schwimmhalle Muster", "Events"],
  ["Sprachschule Beispiel", "Academic"],
  ["Taxi Musterstadt", "Transport"],
  ["Theater Fiktiv", "Tickets"],
  ["Universität Musterstadt", "Academic"],
  ["Verkehrsbetriebe Muster", "Transport"],
  ["Waschsalon Beispiel", "House Items"],
  ["Zoo Musterstadt", "Tickets"],
];

const TAGS: readonly Partial<Record<(typeof TAGS_HEADERS)[number], string>>[] = [
  { Tag: "Music Week", "Vendor rule": V.cafe.bank, Months: "Sep" },
  { Tag: "Excursion", "Vendor rule": V.rail.bank },
];

/** As a bank writes a name: capitals, and no umlaut or accent. */
function bankText(vendor: string): string {
  return vendor
    .replace(/[äöü]/g, (c) => `${c}e`)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase();
}

export function plantRules(tool: FakeSheets): void {
  const vendors = tool.tab(VENDORS_TAB).grid;
  for (const [Vendor, Category] of MORE_VENDORS)
    vendors.push(rowOf(VENDORS_HEADERS, { "Bank text starts with": bankText(Vendor), Vendor, Category }));
  setRule(tool, V.hardware.bank, "Turned off on", "01.10.2026");
  tool.tab(TAGS_TAB).grid.push(...TAGS.map((t) => rowOf(TAGS_HEADERS, t)));
}

/** Somebody gives the chemist's rule a Category in the sheet. */
export function changeRuleMeanwhile(tool: FakeSheets): void {
  setRule(tool, V.chemist.bank, "Category", "House Items");
}

/** Two rules with something to fix: a Category that isn't there, and a day that is none. */
export function plantWrongRules(tool: FakeSheets): void {
  setRule(tool, V.bakery.bank, "Category", "Snacks");
  setRule(tool, V.rail.bank, "Turned off on", "last week");
}

function rowOf<H extends string>(headers: readonly H[], texts: Partial<Record<H, string>>) {
  return headers.map((h) => cell(texts[h] ?? ""));
}

function setRule(tool: FakeSheets, bank: string, column: (typeof VENDORS_HEADERS)[number], text: string): void {
  const [header, ...rows] = tool.tab(VENDORS_TAB).grid;
  const row = rows.find((r) => r[0]?.text === bank);
  if (row === undefined) throw new Error(`The demo has no vendor rule for ${bank}`);
  // A row ends at its last filled cell.
  while (row.length < header!.length) row.push(cell(""));
  row[header!.findIndex((c) => c.text === column)] = cell(text);
}
