// The vendor rules of a tool spreadsheet, for the receipts' pages and the run that brings receipts in. In a file of its own,
// so that the run doesn't load the pages: they load the app's kinds of run.

import type { SheetsPorts } from "../../shared/ports";
import { readRuleTabs, ruleBook } from "../../shared/rules/load";
import type { RuleBook } from "../../shared/rules/read";
import type { CategoryEntry } from "../../shared/settings";

export interface RuleLists {
  table: RuleBook["table"];
  /** The Categories tab's rows, those turned off too. */
  categories: readonly CategoryEntry[];
}

export const NO_RULES: RuleLists = { table: { vendors: [], credits: [], creditDefault: null }, categories: [] };

/** The rules that can be used, with the Categories: a wrong one is left out, and is the Rules screen's to show. */
export async function ruleListsIn(tool: Pick<SheetsPorts, "listTabs" | "readTabs">): Promise<RuleLists> {
  const read = await readRuleTabs(tool);
  // Only a payment in that no rule decides needs the setting.
  return read === null
    ? NO_RULES
    : { table: ruleBook(read, { otherCreditsCategory: "" }).table, categories: read.categories.categories };
}

export async function rulesIn(tool: Pick<SheetsPorts, "listTabs" | "readTabs">): Promise<RuleBook["table"]> {
  return (await ruleListsIn(tool)).table;
}
