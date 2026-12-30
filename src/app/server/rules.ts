// The Rules screen's data, worked out from the rule tabs as read: every row as it stands, whether the rules reader can
// take it or not, with what is wrong beside it. Pure.

import { type DateFormat, formatDateFor } from "../../shared/program-format";
import { categoryErrors, ruleBook, type RulesSheet } from "../../shared/rules/load";
import {
  type Cells,
  GRID,
  isFlagOnly,
  type RuleColumns,
  type RuleProblem,
  type RuleTab,
} from "../../shared/rules/read";
import { type RuleLine, ruleLines, tidy } from "../../shared/rules/rows";
import { findHeader } from "../../shared/sheet-cells";
import { scrubBankIds } from "../../shared/bank-ids";
import { type CategoryUse, OTHER_CREDITS_SETTING } from "../../shared/settings";
import type { RuleProblemView, RulesView, RuleView } from "../api";

export const NO_OTHER_CREDITS = `${OTHER_CREDITS_SETTING} isn't filled in yet. Call support.`;
export const NO_CATEGORIES = "The Categories tab is empty, so the rules' Categories can't be checked. Call support.";

/**
 * The Settings tab's Other credits category, or null while the tab has no such row or its Value is blank. Read on its own,
 * since the Rules screen shows the rules while other settings still need fixing.
 */
export function otherCreditsCategoryIn(cells: Cells): string | null {
  try {
    const { rowIndex, columns } = findHeader(
      cells.map((r) => r.map((c) => c.text)),
      ["Setting", "Value"],
    );
    const named = (text: string | undefined): boolean =>
      tidy(text ?? "").toLowerCase() === OTHER_CREDITS_SETTING.toLowerCase();
    const row = cells.slice(rowIndex + 1).find((r) => named(r[columns.Setting!]?.text));
    return tidy(row?.[columns.Value!]?.text ?? "") || null;
  } catch {
    return null; // A tab with no header row: the app says so wherever it reads Settings.
  }
}

/** Whether nobody has put anything on the rule tabs yet, not even a header row. */
export function areBlank({ tabs }: Pick<RulesSheet, "tabs">): boolean {
  return Object.values(tabs).every((grid: Cells) => grid.every((r) => r.every((c) => c.text.trim() === "")));
}

export function rulesView(
  read: RulesSheet,
  otherCreditsCategory: string | null,
  program: { readonly dateFormat: DateFormat },
): Extract<RulesView, { state: "ready" }> {
  const { problems } = ruleBook(read, { otherCreditsCategory: otherCreditsCategory ?? "" });
  const listed = new Set<RuleProblem>();
  const list = <T extends RuleTab>(tab: T): { line: RuleLine<T>; view: RuleView<RuleColumns[T]> }[] =>
    (ruleLines(tab, read.tabs[GRID[tab]])?.lines ?? []).map((line) => {
      const own = problems.filter((p) => p.tab === tab && p.row === line.row);
      for (const p of own) listed.add(p);
      const off = line.turnedOffOn;
      return {
        line,
        view: {
          id: line.id,
          shows: line.shows,
          on: off === null,
          turnedOffOn: off === null || off === "unreadable" ? null : formatDateFor(program, off),
          problems: own.map(problemView),
        },
      };
    });
  const vendors = list("Vendors").map(({ line, view }) => ({ ...view, says: flagSays(line) }));
  const credits = list("Credits").map(({ view }) => view);
  const tags = list("Tags").map(({ view }) => view);

  // The reader's words for a blank setting would name an empty Category, and its words for an empty Categories tab are
  // about the import's dropdown, so those two have their own.
  const others = problems.filter(
    (p) => !listed.has(p) && p.tab !== "Categories" && (p.tab !== "Settings" || otherCreditsCategory !== null),
  );
  const error = (text: string): RuleProblemView => ({ level: "error", text });
  const wrongCategories = categoryErrors(read.categories);
  const noCategories = wrongCategories.length === 0 && read.categories.categories.length === 0;
  const choices = (not: CategoryUse): string[] =>
    wrongCategories.length > 0
      ? []
      : read.categories.categories
          .filter((c) => c.turnedOffOn === null && c.usedFor !== not)
          .map((c) => scrubBankIds(c.name));
  return {
    state: "ready",
    vendors,
    credits,
    tags,
    otherCreditsCategory: otherCreditsCategory === null ? null : scrubBankIds(otherCreditsCategory),
    categories: { out: choices("credit"), in: choices("debit") },
    problems: [
      ...wrongCategories.map(error),
      ...(noCategories ? [{ level: "warning" as const, text: NO_CATEGORIES }] : []),
      ...others.map(problemView),
      ...(otherCreditsCategory === null ? [error(NO_OTHER_CREDITS)] : []),
    ],
  };
}

function problemView({ level, message }: RuleProblem): RuleProblemView {
  return { level, text: scrubBankIds(message) };
}

/** What a Vendors row that only carries a flag does; null for a rule. */
function flagSays({ shows }: RuleLine<"Vendors">): string | null {
  if (!isFlagOnly((c) => shows[c])) return null;
  if (shows["Turned off on"] !== "") return "This isn't a rule, and its flag is turned off, so it does nothing.";
  const does = [
    ...(shows["Don't offer again"] === "" ? [] : ["No rule is offered for this bank text."]),
    ...(shows["Never send to Claude"] === "" ? [] : ["This vendor's receipts are never sent to Claude."]),
  ];
  return ["This isn't a rule.", ...does].join(" ");
}
