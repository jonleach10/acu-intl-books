// What a vendor rule's proposal stores, and the sentence the list shows with it. A bank line's Category or Tag cell holds
// something else than the rule gives: the cell stays as it is, and the rule's value is proposed. Pure.
//
// The tool spreadsheet stores this, so a change to it needs a new version. It is for the registry of kinds, which loads
// before the rules do, so nothing here imports the registry or anything that does.

import type { HoldsCodec } from "./holds";

/** The cells a vendor rule gives a value for, by their column's name. */
export const PROPOSAL_COLUMNS = ["Category", "Tag"] as const;
export type ProposalColumn = (typeof PROPOSAL_COLUMNS)[number];

/** The rule's two Categories, by their columns on the Vendors tab: for a payment out, and for a payment in. */
export const PROPOSAL_SIDES = ["Category", "Credit category"] as const;
export type ProposalSide = (typeof PROPOSAL_SIDES)[number];

export interface RuleProposal {
  column: ProposalColumn;
  /** What the cell held when the proposal was made. */
  holds: string;
  /** What the rule gives, as the cell would hold it. */
  gives: string;
  /**
   * Which of the rule's Categories that is, so the proposal can be checked without the line's booking. "Category" too
   * for a line that had no booking, where nothing says which way the money went. Null for a Tag.
   */
  side: ProposalSide | null;
  /** The rule's Bank text starts with: how the rule is known. */
  bankText: string;
  /** The ID of the log's change that added or changed the rule: undoing it takes the proposal back. */
  change: string;
}

/** The log's change ID. It starts with a date's eight digits, which the scrub would take for an account number. */
const CHANGE_ID = /^\d{8}-\d{6}-[0-9a-f]{6}-[1-9]\d{0,6}$/;

export const RULE_PROPOSAL: HoldsCodec<RuleProposal> = {
  version: 1,
  // The tool's own ID, kept whole as Google's are. What `read` lets through can be nothing else.
  googleIds: ["change"],
  read({ column, holds, gives, side, bankText, change }) {
    if (!isColumn(column) || !isText(holds) || !isText(gives) || !isText(bankText)) return null;
    if (!(column === "Tag" ? side === null : isSide(side))) return null;
    if (!isText(change) || !CHANGE_ID.test(change)) return null;
    return { column, holds, gives, side: side as ProposalSide | null, bankText, change };
  },
};

function isColumn(value: unknown): value is ProposalColumn {
  return PROPOSAL_COLUMNS.some((c) => c === value);
}

function isSide(value: unknown): value is ProposalSide {
  return PROPOSAL_SIDES.some((s) => s === value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** The sentence the list shows with a proposal. */
export function proposalSays({ column }: Pick<RuleProposal, "column">): string {
  return `The ${column} differs from the vendor rule.`;
}
