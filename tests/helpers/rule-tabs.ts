// The rule tabs as the app reads them, made from rows by header name, for the tests of changes to them. Synthetic data.

import { cell } from "../../src/sandbox/fakes/sheets";
import type { RulesNow } from "../../src/shared/rules/edit";
import { GRID, RULE_HEADERS, type RuleTab } from "../../src/shared/rules/read";
import { CATEGORIES_HEADERS, readCategories } from "../../src/shared/settings";
import type { CellInfo } from "../../src/shared/sheet-cells";

export { GRID };

/** Each tab's rows from row 2, by header name; `{}` is an empty row. */
export type Rows = Partial<Record<RuleTab, Record<string, string>[]>>;

export const CATEGORIES: Record<string, string>[] = [
  { Category: "Books", "Used for": "Debit" },
  { Category: "Supplies", "Used for": "Debit" },
  { Category: "Refunds", "Used for": "Credit" },
  { Category: "Other income", "Used for": "Credit" },
  { Category: "Travel" },
  { Category: "Old", "Turned off on": "01.10.2026" },
];

export function tabCells(headers: readonly string[], rows: readonly Record<string, string>[]): CellInfo[][] {
  return [headers.map((h) => cell(h)), ...rows.map((r) => headers.map((h) => cell(r[h] ?? "")))];
}

export function rulesNow(
  rows: Rows,
  opts: { categories?: Record<string, string>[]; reversed?: boolean; otherCreditsCategory?: string } = {},
): RulesNow {
  const tab = (title: RuleTab) =>
    tabCells(opts.reversed ? [...RULE_HEADERS[title]].reverse() : RULE_HEADERS[title], rows[title] ?? []);
  return {
    tabs: { vendors: tab("Vendors"), credits: tab("Credits"), tags: tab("Tags") },
    rowCounts: { vendors: 1000, credits: 1000, tags: 1000 },
    categories: readCategories(tabCells(CATEGORIES_HEADERS, opts.categories ?? CATEGORIES)),
    settings: { otherCreditsCategory: opts.otherCreditsCategory ?? "Other income" },
  };
}
