// A vendor rule's proposal as the screens say it, pure: which cell of the bank line it is about, what that held and what the
// rule gives, in place of its kind's own sentence, and the value its button sets. The server sends what it stores as it is,
// so it is checked here, and the change's ID in it is never read. No DOM types here, so the tests run it on Node.

import type { ClosedItemView, ItemView } from "../api";
import type { SetValues } from "./line-form";

/** Recheck Proposal, in the server's list of kinds. */
export const PROPOSAL = 9;

export interface Proposal {
  column: "Category" | "Tag";
  /** What the cell held when the rule was saved. */
  holds: string;
  /** What the rule gives, as the cell would hold it. */
  gives: string;
  /** The rule's Bank text starts with. */
  bankText: string;
  /** The kind's own sentence, which this one's words take the place of. */
  sentence: string | undefined;
}

/** Null for another kind, for one that is over, and for one whose stored part can't be read. */
export function proposalIn(item: ItemView | ClosedItemView): Proposal | null {
  if (item.kind !== PROPOSAL || !("holds" in item) || item.holds === null) return null;
  const { column, holds, gives, bankText } = item.holds as Record<string, unknown>;
  if (column !== "Category" && column !== "Tag") return null;
  if (!isText(holds) || !isText(gives) || !isText(bankText)) return null;
  // The server has the sentence of the item that was asked for first.
  return { column, holds, gives, bankText, sentence: item.says[0] };
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** An item's sentences with the proposal's own first, for its kind's. Another proposal on the line has the same one. */
export function saysOf(says: readonly string[], proposal: Proposal | null): string[] {
  const { sentence } = proposal ?? {};
  const each = [...new Set(says)];
  if (proposal === null || sentence === undefined || !says.includes(sentence)) return each;
  return [wordsOf(proposal), ...each.filter((s) => s !== sentence)];
}

function wordsOf({ column, holds, gives, bankText }: Proposal): string {
  return `The ${column} held ${holds} when the vendor rule for ${bankText} was saved. That rule gives ${gives}.`;
}

/** Its name among the items of its bank line, which may have one for each cell. */
export function tabName({ column, gives }: Proposal): string {
  return `The Rule's ${column}: ${gives}`;
}

export function pressLabel({ column }: Proposal): string {
  return column === "Category" ? "Use the Rule's Category" : "Use the Rule's Tags";
}

/** What dismissing it leaves. `category`: what the line has by now. */
export function keepsWords({ column }: Proposal, category: string | undefined): string {
  if (column === "Tag") return "Dismissing it keeps the Tag as it is.";
  return category ? `Dismissing it keeps the Category ${category}.` : "Dismissing it keeps the Category as it is.";
}

/** What the line's own save sets. A cell of tags holds them with commas between. */
export function setsOf({ column, gives }: Proposal): SetValues {
  if (column === "Category") return { category: gives };
  return {
    tags: gives
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag !== ""),
  };
}
