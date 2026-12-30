// A vendor rule's proposals, worked out: one for each bank line whose Category or Tag cell holds something else than the
// rule gives, and which stored ones are over. Pure: it changes no cell and writes no line.
//
// An item is known by its bank line and its fingerprint, so a proposal the admin dismissed isn't raised again until the
// cell or the rule says something else (`planLines`).

import { scrubBankIds } from "../bank-ids";
import { bankLineKey, fingerprintOf, formatKey, type RowSubject } from "../items/key";
import { KINDS } from "../items/kinds";
import { type FoundItem, type ItemLine, newestByKey, stateOf, type StoredLine } from "../items/line";
import { type ProposalColumn, type ProposalSide, type RuleProposal } from "../items/rule-proposal";
import { parseMonthTab } from "../tabs";
import {
  type MatchingLine,
  type RuleGives,
  type RuleMatchRow,
  sameName,
  sameTags,
  type Side,
  splitTags,
  type VendorRule,
} from "./match";
import { ruleTextProblem } from "./text-check";

/** Recheck Proposal, in the registry of kinds. */
export const RECHECK_PROPOSAL = 9;

const SIDE_NAME: Record<Side, ProposalSide> = { out: "Category", in: "Credit category" };

export interface ProposalsInput {
  column: ProposalColumn;
  /** The rule as it is once added or changed. */
  rule: VendorRule;
  /** `matchingLines`' proposed group for the column. */
  lines: readonly MatchingLine[];
  /** The rows `matchingLines` was given. */
  rows: readonly RuleMatchRow[];
  /** A row's bank line, by its place in `rows`; null when it can't be named (`bankLineSubjects`). */
  subjectOf(at: number): RowSubject | null;
  /** The ID of the log's change that adds or changes the rule. */
  change: string;
}

export interface Proposals {
  items: FoundItem[];
  /** The lines no proposal can be made for, by their place in `rows`, each with the sentence that says why. */
  notMade: { at: number; sentence: string }[];
}

export function planProposals({ column, rule, lines, rows, subjectOf, change }: ProposalsInput): Proposals {
  const proposals: Proposals = { items: [], notMade: [] };
  const ruleTexts = [rule.match, rule.category, rule.creditCategory, ...(rule.tags ?? []).map((t) => t.tag)];
  const wrongRule = ruleTexts.some((t) => t != null && ruleTextProblem(t) !== null);
  for (const line of lines) {
    const row = rows[line.at]!;
    const holds = ((column === "Category" ? row.category : row.tag) ?? "").trim();
    const subject = subjectOf(line.at);
    const no = (sentence: string) => proposals.notMade.push({ at: line.at, sentence });
    if (wrongRule) no("The vendor rule holds a bank reference. Change it in Rules.");
    else if (ruleTextProblem(holds) !== null)
      no(`The ${column} cell holds a bank reference. Ask support to change it.`);
    else if (subject === null) no("The date or amount of this bank line can't be read. Ask support to correct it.");
    else {
      const side = line.side && SIDE_NAME[line.side];
      const proposal: RuleProposal = { column, holds, gives: line.gives, side, bankText: rule.match, change };
      proposals.items.push(itemOf(proposal, subject, line));
    }
  }
  return proposals;
}

function itemOf(proposal: RuleProposal, subject: RowSubject, line: MatchingLine): FoundItem {
  const month = parseMonthTab(subject.tab);
  return {
    key: { kind: RECHECK_PROPOSAL, subject, fingerprint: proposalFingerprint(proposal) },
    month: month && { year: month.year, month: month.month },
    what: [line.vendor, line.date, line.amount, line.month].filter(Boolean).join(", "),
    where: scrubBankIds(subject.tab),
    waitFrom: null,
    holds: proposal,
  };
}

/**
 * A dismissed proposal stays dismissed by this, so its parts never change: the column, what the cell holds and what the
 * rule gives. Spaces around a value or a comma in it, and the order of tags, are no change to it.
 */
export function proposalFingerprint({
  column,
  holds,
  gives,
}: Pick<RuleProposal, "column" | "holds" | "gives">): string {
  return fingerprintOf([column, valueOf(column, holds), valueOf(column, gives)]);
}

/** A cell's text as the fingerprint takes it. */
function valueOf(column: ProposalColumn, text: string): string {
  if (column === "Tag") return [...new Set(splitTags(text))].sort().join(", ");
  return text.replace(/\s*,\s*/g, ", ").trim();
}

/** Whether two texts are the same value of the column. */
export function sameValue(column: ProposalColumn, a: string, b: string): boolean {
  return valueOf(column, a) === valueOf(column, b);
}

/**
 * The open proposals for one cell of a bank line, each with what the cell held when it was made. Read the lines with
 * `KINDS`: one whose Holds can't be read isn't known to be for this column, so it isn't here.
 */
export function openProposals(
  lines: readonly ItemLine[],
  subject: RowSubject,
  column: ProposalColumn,
): { line: StoredLine; holds: string }[] {
  const on = bankLineKey(subject);
  return openLines(lines).flatMap((line) => {
    if (line.key.subject.type !== "row" || bankLineKey(line.key.subject) !== on || line.holds.state !== "read")
      return [];
    const proposal = line.holds.data as RuleProposal;
    return proposal.column === column ? [{ line, holds: proposal.holds }] : [];
  });
}

/** Every open line of an open proposal: the newest line of a key says whether the item is open. */
function openLines(lines: readonly ItemLine[]): StoredLine[] {
  const proposals = lines.filter((l): l is StoredLine => l.known && l.key.kind === RECHECK_PROPOSAL);
  const newest = newestByKey(proposals, KINDS);
  return proposals.filter(
    (line) => stateOf(line) === "open" && stateOf(newest.get(formatKey(line.key, KINDS))!) === "open",
  );
}

/** One bank line's cells now, and what the vendor rules give each (`rulesGive`); null for nothing. */
export interface LineNow {
  Category: { holds: string; rule: Record<Side, RuleGives | null> };
  Tag: { holds: string; rule: RuleGives | null };
}

/** What is there now. The bookings behind `rulesGive` must be those there are: without them a line goes by its Vendor. */
export interface ProposalsNow {
  /** The bank line now; null when it is gone, and undefined when its month wasn't read. */
  lineOf(subject: RowSubject): LineNow | null | undefined;
  /** Whether an undo took the log's change back. */
  isUndone(change: string): boolean;
}

/**
 * The open proposals that are over, with How each closed. A dismissed one stays as it is, and so does one whose Holds
 * can't be read. A cell that holds a third value still differs from the rule, so its proposal stays open.
 */
export function proposalsToClose(lines: readonly ItemLine[], now: ProposalsNow): { line: StoredLine; how: string }[] {
  return openLines(lines).flatMap((line) => {
    if (line.holds.state !== "read" || line.key.subject.type !== "row") return [];
    const how = overBecause(line.holds.data as RuleProposal, line.key.subject, now);
    return how === null ? [] : [{ line, how }];
  });
}

/**
 * How a proposal closed, as its line keeps it; null while it is open. The line keeps the sentence for good, so each is
 * about what the rule gives now. What it gave when the proposal was made is only what "another" is held against.
 */
function overBecause(proposal: RuleProposal, subject: RowSubject, now: ProposalsNow): string | null {
  const { column, gives, bankText, change } = proposal;
  if (now.isUndone(change)) return "Undone with the rule";
  const line = now.lineOf(subject);
  if (line === undefined) return null;
  if (line === null) return "The bank line is gone, or its date or amount changed";
  const { rule, matches } = column === "Tag" ? tagNow(line.Tag) : categoryNow(line.Category, proposal.side);
  if (matches) return `The ${column} matches the vendor rule`;
  if (rule === null || !sameName(rule.rule.match, bankText))
    return `The vendor rule no longer gives this bank line a ${column}`;
  if (valueOf(column, rule.gives) !== valueOf(column, gives)) return `The vendor rule gives another ${column} now`;
  return null;
}

/** What the rules give a cell now, and whether it holds that. */
interface RuleNow {
  rule: RuleGives | null;
  matches: boolean;
}

function tagNow({ holds, rule }: LineNow["Tag"]): RuleNow {
  return { rule, matches: rule !== null && sameTags(splitTags(holds), splitTags(rule.gives)) };
}

function categoryNow({ holds, rule }: LineNow["Category"], side: ProposalSide | null): RuleNow {
  const isHeld = (r: RuleGives | null): boolean => r !== null && r.gives.trim() === holds.trim();
  if (side === SIDE_NAME.in) return { rule: rule.in, matches: isHeld(rule.in) };
  // As in matchingLines: with no booking the money may have come in, so holding the Credit category is a match too.
  return { rule: rule.out, matches: isHeld(rule.out) || isHeld(rule.in) };
}
