// The one way the app gets its vendor rules: the Vendors, Credits, Tags and Categories tabs of an opened tool
// spreadsheet, read into the rule book and the Categories, or refused with sentences to show. Reads only. The
// command-line tools stay on the alias file, so nothing under src/tools/ calls it (tests/rules-load.test.ts).

import { scrubBankIds } from "../bank-ids";
import type { Sheets } from "../google/sheets";
import { unlessNoTab } from "../google-errors";
import { CATEGORIES_TAB, type CategoriesRead, type CategoryEntry, readCategories } from "../settings";
import { readRules, type RuleBook, type RuleSettings, type RuleTabs } from "./read";
import { CREDITS_TAB, TAGS_TAB, VENDORS_TAB } from "./tabs";

export type RulesSheetsPort = Pick<Sheets, "listTabs" | "readTabs">;

export type LoadedRules =
  /** The book's problems are warnings only. */
  | { ok: true; book: RuleBook; categories: CategoryEntry[] }
  /** One sentence for "not set up"; one for each error for "problems", in tab order. */
  | { ok: false; why: "not set up" | "problems"; sentences: string[] };

export const RULES_NOT_SET_UP = "The vendor rules aren't set up yet. Call support.";
const NOT_SET_UP: LoadedRules = { ok: false, why: "not set up", sentences: [RULES_NOT_SET_UP] };

/** The four tabs as read, right or wrong. */
export interface RulesSheet {
  tabs: RuleTabs;
  /** How many rows each rule tab has, empty ones too: a new rule can't go below them. */
  rowCounts: Record<keyof RuleTabs, number>;
  categories: CategoriesRead;
}

export const RULE_BOOK_TABS = [VENDORS_TAB, CREDITS_TAB, TAGS_TAB, CATEGORIES_TAB];

/**
 * Lists the tabs once, unless the caller has the list, and reads the four in one request. Null while one is missing: the
 * rules aren't set up.
 */
export async function readRuleTabs(
  sheets: RulesSheetsPort,
  tabs?: Awaited<ReturnType<RulesSheetsPort["listTabs"]>>,
): Promise<RulesSheet | null> {
  const rows = new Map((tabs ?? (await sheets.listTabs())).map((t) => [t.title, t.rowCount]));
  if (RULE_BOOK_TABS.some((t) => !rows.has(t))) return null;
  const rowCounts = { vendors: rows.get(VENDORS_TAB)!, credits: rows.get(CREDITS_TAB)!, tags: rows.get(TAGS_TAB)! };
  return { ...(await readFour(sheets)), rowCounts };
}

/** The same without the row counts, which only a change to a rule needs: one request, with no list of the tabs. */
export async function readRuleCells(sheets: RulesSheetsPort): Promise<Omit<RulesSheet, "rowCounts"> | null> {
  return unlessNoTab(sheets, RULE_BOOK_TABS, () => readFour(sheets));
}

async function readFour(sheets: Pick<RulesSheetsPort, "readTabs">): Promise<Omit<RulesSheet, "rowCounts">> {
  const [vendors, credits, tags, categories] = (await sheets.readTabs(RULE_BOOK_TABS)).map((t) => t.cells);
  return { tabs: { vendors: vendors!, credits: credits!, tags: tags! }, categories: readCategories(categories!) };
}

/** What is wrong with the Categories tab, each a sentence naming it. Empty when every row can be read. */
export function categoryErrors({ problems }: CategoriesRead): string[] {
  return problems
    .filter((p) => p.level === "error")
    .map((p) => scrubBankIds(p.row === null ? p.message : `${CATEGORIES_TAB} tab: ${p.message}`));
}

/** The tabs' rule book. */
export function ruleBook({ tabs, categories }: Pick<RulesSheet, "tabs" | "categories">, s: RuleSettings): RuleBook {
  // A Category whose row can't be read would make every rule that names it look wrong, so none is checked then.
  return readRules(tabs, categoryErrors(categories).length > 0 ? [] : categories.categories, s);
}

export async function loadRules(sheets: RulesSheetsPort, settings: RuleSettings): Promise<LoadedRules> {
  const read = await readRuleTabs(sheets);
  if (read === null) return NOT_SET_UP;
  const { vendors, credits, tags } = read.tabs;
  const { categories } = read.categories;
  const book = ruleBook(read, settings);

  const wrongRules = book.problems.filter((p) => p.level === "error");
  // A rule tab with an error counts as filled in, unless it is blank and the error is its missing header row.
  const ruleTabs = new Map<string, typeof vendors>([
    [VENDORS_TAB, vendors],
    [CREDITS_TAB, credits],
    [TAGS_TAB, tags],
  ]);
  const wrongTab = wrongRules.some((p) => ruleTabs.get(p.tab)?.some((row) => row.some((c) => c.text.trim() !== "")));
  // A Vendors row with no Vendor only carries a flag for its bank text, so it is no rule.
  const hasRule = book.rows.some((r) => r.tab !== VENDORS_TAB || r.vendor !== "");
  if (!hasRule && !wrongTab) return NOT_SET_UP;

  const sentences = [...categoryErrors(read.categories), ...wrongRules.map((p) => scrubBankIds(p.message))];
  return sentences.length > 0 ? { ok: false, why: "problems", sentences } : { ok: true, book, categories };
}
