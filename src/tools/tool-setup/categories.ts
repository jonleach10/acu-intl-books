// The rows an empty Categories tab gets, once, from the finance sheet's Category dropdown. The plan is pure; reading the
// dropdown goes through a narrow port that can't write.

import { NO_RECEIPT } from "../../shared/no-receipt";
import type { SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { CATEGORIES_HEADERS, CATEGORIES_TAB } from "../../shared/settings";
import { type CellWrite, findHeader, HeaderNotFoundError } from "../../shared/sheet-cells";
import { TEMPLATE_TAB } from "../../shared/tabs";
import type { EmptyTab } from "./empty-tab";

/** Where the Categories come from. The finance sheet is opened only when the tab is empty, and only read. */
export interface CategorySource {
  openFinanceSheet: () => Promise<Pick<SheetsPorts, "listTabs" | "readCells" | "readValidation">>;
  program: Pick<Program, "cashWithdrawalCategory" | "amazonCategory">;
}

export interface CategoriesPlan {
  writes: CellWrite[];
  /** Each row the writes fill, 0-based, in the dropdown's order. */
  rows: { row: number; category: string }[];
  /** The dropdown's options that got no row: each is `sameAs` again, in other capitals or spaces. */
  leftOut: { option: string; sameAs: string }[];
}

type Column = (typeof CATEGORIES_HEADERS)[number];

const normalise = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();

/** The reasons by Category, as the tab's reader compares names. */
const REASONS: ReadonlyMap<string, string> = new Map(Object.entries(NO_RECEIPT).map(([c, why]) => [normalise(c), why]));

/** One row for each option, in order. A Category without a rule of its own has Used for blank, which means both. */
export function planCategories(
  { firstRow, columns }: EmptyTab<Column>,
  options: readonly string[],
  program: CategorySource["program"],
): CategoriesPlan {
  const usedFor = new Map([[normalise(program.cashWithdrawalCategory), "Debit"]]);
  if (program.amazonCategory !== null) usedFor.set(normalise(program.amazonCategory), "Both");

  const plan: CategoriesPlan = { writes: [], rows: [], leftOut: [] };
  const seen = new Map<string, string>();
  for (const option of options) {
    const category = option.trim();
    const name = normalise(category);
    if (name === "") continue;
    const sameAs = seen.get(name);
    if (sameAs !== undefined) {
      plan.leftOut.push({ option: category, sameAs });
      continue;
    }
    seen.set(name, category);
    const row = firstRow + plan.rows.length;
    const put = (column: Column, text: string | undefined): void => {
      if (text) plan.writes.push({ row, col: columns[column], value: { kind: "text", text } });
    };
    put("Category", category);
    put("Used for", usedFor.get(name));
    put("No receipt needed because", REASONS.get(name));
    plan.rows.push({ row, category });
  }
  return plan;
}

/** The Template tab's Category dropdown, as the import checks its Categories; or the sentence that says why there is none. */
export async function readDropdown(source: CategorySource): Promise<{ options: string[] } | { problem: string }> {
  const none = (why: string) => ({ problem: `The ${CATEGORIES_TAB} tab got no rows: ${why}` });
  const sheet = await source.openFinanceSheet();
  if (!(await sheet.listTabs()).some((t) => t.title === TEMPLATE_TAB)) {
    return none(`The finance sheet has no ${TEMPLATE_TAB} tab.`);
  }
  let column;
  try {
    const text = (await sheet.readCells(TEMPLATE_TAB)).map((r) => r.map((c) => c.text));
    column = findHeader(text, ["Category"]).columns.Category!;
  } catch (err) {
    if (!(err instanceof HeaderNotFoundError)) throw err;
    return none(`The finance sheet's ${TEMPLATE_TAB} tab has no Category column.`);
  }
  const { options } = await sheet.readValidation(TEMPLATE_TAB, column);
  if (options.every((o) => o.trim() === "")) {
    return none(`The Category column of the finance sheet's ${TEMPLATE_TAB} tab has no dropdown list.`);
  }
  return { options };
}
