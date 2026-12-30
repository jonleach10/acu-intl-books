// Which bank lines a vendor rule decides, and what the rules give a line. Pure. Sheet history is never a rule.
//
// A line with a booking is decided by the booking's bank text alone, and gets what the import's toSheetEntry gives
// that booking (a side-by-side test holds the two together). A line with none is decided by its Vendor cell: a rule
// with that Vendor, else one whose Bank text starts it. A line can bring its own booking; the rest are paired as
// fill-categories pairs them.
//
// matchingLines sorts every line one rule decides into filled now, proposed for you to check and already match, for
// the rule offer's preview. rowsToFill is its filled now group as rows to write, so the two can't disagree.
// fillFromRules is rowsToFill for every vendor rule at once, and rulesGive what they give a line, by its side.

import { type CategoryRow, couldBeReversed, planCategories, sheetHistory } from "../../tools/fill-categories/plan";
import {
  type AliasTable,
  creditCategory,
  normaliseName,
  resolveAlias,
  tagsFor,
  type VendorAlias,
} from "../../tools/import-bank-statement/aliases";
import type { BankRow } from "../../tools/import-bank-statement/bank-format";
import { scrubBankIds } from "../bank-ids";
import { type DateFormat, formatDateFor, formatMoneyFor, type MoneyFormat } from "../program-format";
import { MONTH_NAMES } from "../dates";
import { parseMonthTab } from "../tabs";

/** A vendor rule as the rule book's table holds it. */
export type VendorRule = VendorAlias;

/** What the rules read of a booking: its bank text, its sign, and what the credit rules look at. */
export type LineBooking = Pick<
  BankRow,
  "counterparty" | "amountCents" | "bookingDate" | "kind" | "purpose" | "identityText"
>;

/** A bank line as the rules see it. */
export interface RuledLine extends Pick<CategoryRow, "date" | "vendor"> {
  booking: LineBooking | null;
}

/** A payment out takes a rule's Category, a payment in its Credit category. */
export type Side = "out" | "in";
const FIELD = { out: "category", in: "creditCategory" } as const;

/** What a rule can give a line. */
export type RuleField = "category" | "creditCategory" | "tags";

/** What the rules give a line. */
export interface CategoryGiven {
  /** The vendor rule that decides the line, whether or not it gives anything. */
  rule: VendorRule | null;
  /** "" for nothing. */
  category: string;
  /** False when a credit rule or Other credits category gives it, not the vendor rule. */
  byRule: boolean;
}

export interface TagsGiven {
  rule: VendorRule | null;
  tags: string[];
}

/** The text a rule's Bank text is held against: the booking's, or the Vendor cell while there is no booking. */
export function bankTextOf(line: RuledLine): string {
  return line.booking?.counterparty ?? line.vendor;
}

/** True when a rule with this Bank text covers the text. A blank one covers nothing. */
export function coversText(match: string, text: string): boolean {
  const key = normaliseName(match);
  return key !== "" && normaliseName(text).startsWith(key);
}

export function sameName(a: string, b: string): boolean {
  return normaliseName(a) === normaliseName(b);
}

/**
 * The table with `rule` in it, longest Bank text first. It takes the place of the one with its Bank text, and a new one
 * goes after those of its length: of two rules with one Vendor, the first decides a line with no booking. On the tab a
 * new rule goes there too, unless its row is there already, turned off or with only a flag, above one of its length.
 * The table has neither kind of row, so here such a rule goes last, unless the caller put it in its place first.
 */
function withRule(table: AliasTable, rule: VendorRule): AliasTable {
  const key = normaliseName(rule.match);
  const at = table.vendors.findIndex((v) => normaliseName(v.match) === key);
  const vendors = table.vendors.flatMap((v, i) => (i === at ? [rule] : normaliseName(v.match) === key ? [] : [v]));
  return longestFirst({ ...table, vendors: at === -1 ? [...vendors, rule] : vendors });
}

function longestFirst(table: AliasTable): AliasTable {
  const length = (v: VendorRule): number => normaliseName(v.match).length;
  return { ...table, vendors: [...table.vendors].sort((a, b) => length(b) - length(a)) };
}

/** The rule that decides the line's `field`. By the Vendor cell, a rule that gives one goes before one that doesn't. */
function decidingRule(table: AliasTable, line: RuledLine, field: RuleField): VendorRule | null {
  if (line.booking) return resolveAlias(table, line.booking.counterparty);
  if (normaliseName(line.vendor) === "") return null;
  const gives = (v: VendorRule): boolean => Boolean(v[field]);
  const named = table.vendors.filter((v) => sameName(v.vendor, line.vendor));
  const starts = resolveAlias(table, line.vendor);
  return named.find(gives) ?? (starts && gives(starts) ? starts : (named[0] ?? starts));
}

/** True when `rule` would decide the line's `field` if it were in the table. */
export function wouldDecide(rule: VendorRule, table: AliasTable, line: RuledLine, field: RuleField): boolean {
  return decidingRule(withRule(table, rule), line, field) === rule;
}

/** The Category the rules give the line. A booking's sign says the side; `side` is for a line with none. */
export function categoryGiven(table: AliasTable, line: RuledLine, side: Side): CategoryGiven {
  const { booking } = line;
  const field = FIELD[booking ? sideOf(booking) : side];
  const rule = decidingRule(table, line, field);
  const own = rule?.[field];
  if (own) return { rule, category: own, byRule: true };
  // As in the import, only its vendor rule gives a currency exchange a Category.
  if (booking && sideOf(booking) === "in" && booking.kind !== "currency-exchange")
    return { rule, category: creditCategory(table, rule, booking).category, byRule: false };
  return { rule, category: "", byRule: false };
}

/**
 * The tags the rules give the line, for its booking's month, else its own. A line with neither gets the every-month
 * tags only. None while the table has no tags.
 */
export function tagsGiven(table: AliasTable, line: RuledLine): TagsGiven {
  const rule = decidingRule(table, line, "tags");
  const on = (table.tags ?? []).length > 0;
  // 0 is no month, so it is in no rule's Months.
  return { rule, tags: on ? tagsFor(rule, monthOf(line) ?? 0) : [] };
}

export function sideOf(booking: Pick<LineBooking, "amountCents">): Side {
  return booking.amountCents > 0 ? "in" : "out";
}

/** The month (1 to 12) the line's tags go by; null for a line with no booking and no date. */
export function monthOf(line: RuledLine): number | null {
  return (line.booking?.bookingDate ?? line.date)?.month ?? null;
}

/** A finance-sheet row as fill-categories sees it, with what its Category and Tag cells hold. */
export interface RuleMatchRow extends CategoryRow {
  category: string;
  /** Null when the tab has no Tag column. */
  tag: string | null;
  /**
   * The line's booking when the caller knows it: the same object as in the bookings given, or null for none. Left out,
   * it is paired by amount, date and Vendor, which misses a Vendor typed by hand.
   */
  booking?: LineBooking | null;
  /**
   * Whether the money came in; null when nobody can say, and then the line gets no Category. A booking says so by its
   * sign, so this counts only for a line with none.
   */
  moneyIn?: boolean | null;
}

export type RuleFillSource = "bank" | "vendor name";

export interface RuleCategoryFill<R extends RuleMatchRow> {
  row: R;
  category: string;
  source: RuleFillSource;
  booking: LineBooking | null;
}

export interface RuleTagFill<R extends RuleMatchRow> {
  row: R;
  tags: string[];
  source: RuleFillSource;
  booking: LineBooking | null;
}

/** How a matching line's cell stands against the rule: empty, holding something else, or holding the rule's value. */
type Group = "filledNow" | "proposed" | "alreadyMatch";

/** One cell a vendor rule decides. */
interface Decided<V> {
  at: number;
  rule: VendorRule;
  booking: LineBooking | null;
  gives: V;
  /** Which of the rule's Categories it gives; null for tags, which have no sides. */
  side: Side | null;
  group: Group;
}

/** A row's booking, and whether it was paired with an exchange when its reversal fits the row just as well. */
interface Paired {
  booking: LineBooking | null;
  unsure: boolean;
}

/** Each row's booking: the one it brings, else the one fill-categories' planner pairs it with among those left. */
function bookingsOf(
  rows: readonly RuleMatchRow[],
  bank: readonly BankRow[],
  rules: AliasTable,
  vendorName: string,
  maxDays: number,
): Paired[] {
  const brought = new Set(rows.map((r) => r.booking));
  const open = rows.filter((r) => r.booking === undefined);
  const left = bank.filter((b) => !brought.has(b));
  // The planner's decisions aren't used, only each line's booking.
  const paired = planCategories(open, left, rules, vendorName, sheetHistory([]), maxDays).values();
  return rows.map((r) => {
    if (r.booking !== undefined) return { booking: r.booking, unsure: false };
    const { booking } = paired.next().value!;
    return { booking, unsure: booking !== null && couldBeReversed(r, booking, left) };
  });
}

/** Every Category and Tag cell among `rows` that `rule` decides and gives something, in input order. */
function decide(
  rule: VendorRule,
  table: AliasTable,
  rows: readonly RuleMatchRow[],
  bank: readonly BankRow[],
  vendorName: string,
  maxDays: number,
): { categories: Decided<string>[]; tags: Decided<string[]>[] } {
  // A blank Bank text would start every line.
  if (normaliseName(rule.match) === "") return { categories: [], tags: [] };
  const allowed = [...new Set([...(table.tags ?? []), ...(rule.tags ?? []).map((t) => t.tag)])];
  const rules: AliasTable = { ...withRule(table, rule), ...(allowed.length > 0 ? { tags: allowed } : {}) };
  const { categories, tags } = decideAll(rules, rows, bank, vendorName, maxDays);
  return { categories: categories.filter((d) => d.rule === rule), tags: tags.filter((d) => d.rule === rule) };
}

/** Every Category and Tag cell among `rows` that a vendor rule in `rules` decides and gives something, in input order. */
function decideAll(
  rules: AliasTable,
  rows: readonly RuleMatchRow[],
  bank: readonly BankRow[],
  vendorName: string,
  maxDays: number,
): { categories: Decided<string>[]; tags: Decided<string[]>[] } {
  const bookings = bookingsOf(rows, bank, rules, vendorName, maxDays);
  const categories: Decided<string>[] = [];
  const tags: Decided<string[]>[] = [];
  rows.forEach((row, at) => {
    const { booking, unsure } = bookings[at]!;
    const line: RuledLine = { date: row.date, vendor: row.vendor, booking };

    const holds = row.category.trim();
    // With no booking the caller may not know which way the money went, so holding the rule's Credit category is a match too.
    const paidIn = categoryGiven(rules, line, "in");
    const isIn = row.moneyIn === true || (paidIn.byRule && paidIn.category === holds);
    const given = isIn ? paidIn : categoryGiven(rules, line, "out");
    const isUnknown = booking === null && row.moneyIn === null;
    // As in fill-categories, a line that fits an exchange and its reversal equally well is left to a person.
    if (decides(given.rule) && given.byRule && (!(unsure || isUnknown) || holds === given.category)) {
      const group = groupOf(holds === "", holds === given.category);
      const side = booking ? sideOf(booking) : given === paidIn ? "in" : "out";
      categories.push({ at, rule: given.rule, booking, gives: given.category, side, group });
    }

    if (row.tag === null) return;
    const { rule: tagRule, tags: gives } = tagsGiven(rules, line);
    if (!decides(tagRule) || gives.length === 0) return;
    const group = groupOf(row.tag.trim() === "", sameTags(splitTags(row.tag), gives));
    // With no month the rule's tags for some months may be missing from `gives`, so it is neither filled nor proposed.
    if (monthOf(line) !== null || group === "alreadyMatch")
      tags.push({ at, rule: tagRule, booking, gives, side: null, group });
  });
  return { categories, tags };
}

/** A blank Bank text would start every line, so a rule with one decides none. */
function decides(rule: VendorRule | null): rule is VendorRule {
  return rule !== null && normaliseName(rule.match) !== "";
}

function groupOf(empty: boolean, same: boolean): Group {
  return empty ? "filledNow" : same ? "alreadyMatch" : "proposed";
}

/** The tags a Tag cell holds, in its order. */
export function splitTags(cell: string): string[] {
  return cell
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t !== "");
}

/** The same tags, whatever their order. */
export function sameTags(a: readonly string[], b: readonly string[]): boolean {
  const [x, y] = [new Set(a), new Set(b)];
  return x.size === y.size && [...x].every((t) => y.has(t));
}

const sourceOf = (d: { booking: LineBooking | null }): RuleFillSource => (d.booking ? "bank" : "vendor name");

/**
 * The empty Category and Tag cells `rule` fills among `rows`, given the other rules in `table`. A rule in the table
 * with the same Bank text is the one being changed, and `rule` takes its place.
 */
export function rowsToFill<R extends RuleMatchRow>(
  rule: VendorRule,
  table: AliasTable,
  rows: readonly R[],
  bank: readonly BankRow[],
  vendorName: string,
  maxDays: number,
): { categories: RuleCategoryFill<R>[]; tags: RuleTagFill<R>[] } {
  const { categories, tags } = decide(rule, table, rows, bank, vendorName, maxDays);
  const fill = <V>(d: Decided<V>) => ({ row: rows[d.at]!, source: sourceOf(d), booking: d.booking });
  return {
    categories: categories.filter((d) => d.group === "filledNow").map((d) => ({ ...fill(d), category: d.gives })),
    tags: tags.filter((d) => d.group === "filledNow").map((d) => ({ ...fill(d), tags: d.gives })),
  };
}

/** The vendor rule that decides a cell. */
interface ByRule {
  rule: VendorRule;
}

/**
 * The empty Category and Tag cells the table's vendor rules fill among `rows`, each with its rule: for each rule, what
 * rowsToFill gives for it. A payment in that only a credit rule or Other credits category decides isn't here.
 */
export function fillFromRules<R extends RuleMatchRow>(
  table: AliasTable,
  rows: readonly R[],
  bank: readonly BankRow[],
  vendorName: string,
  maxDays: number,
): { categories: (RuleCategoryFill<R> & ByRule)[]; tags: (RuleTagFill<R> & ByRule)[] } {
  const { categories, tags } = decideAll(longestFirst(table), rows, bank, vendorName, maxDays);
  const fill = <V>(d: Decided<V>) => ({ row: rows[d.at]!, rule: d.rule, source: sourceOf(d), booking: d.booking });
  return {
    categories: categories.filter((d) => d.group === "filledNow").map((d) => ({ ...fill(d), category: d.gives })),
    tags: tags.filter((d) => d.group === "filledNow").map((d) => ({ ...fill(d), tags: d.gives })),
  };
}

/** What a vendor rule gives a cell, as the cell would hold it. */
export interface RuleGives extends ByRule {
  gives: string;
}

/** By the line's place in the rows given. A line no vendor rule gives anything isn't in the map. */
export type GivenByLine = ReadonlyMap<number, RuleGives>;

/**
 * What the table's vendor rules give each line. What its Category and Tag cells hold makes no difference, but a tab with
 * no Tag column gets no tags. The Category is given for each side: a line's booking says its side, so both are then the
 * same. A line fillFromRules leaves to a person gets nothing.
 */
export function rulesGive(
  table: AliasTable,
  rows: readonly RuleMatchRow[],
  bank: readonly BankRow[],
  vendorName: string,
  maxDays: number,
): { category: Record<Side, GivenByLine>; tag: GivenByLine } {
  const rules = longestFirst(table);
  const bookings = bookingsOf(rows, bank, rules, vendorName, maxDays);
  const category = { out: new Map<number, RuleGives>(), in: new Map<number, RuleGives>() };
  const tag = new Map<number, RuleGives>();
  rows.forEach((row, at) => {
    const { booking, unsure } = bookings[at]!;
    const line: RuledLine = { date: row.date, vendor: row.vendor, booking };
    for (const side of ["out", "in"] as const) {
      const { rule, category: gives, byRule } = categoryGiven(rules, line, side);
      if (byRule && decides(rule) && !unsure) category[side].set(at, { rule, gives });
    }
    const { rule, tags } = tagsGiven(rules, line);
    if (row.tag !== null && decides(rule) && tags.length > 0 && monthOf(line) !== null)
      tag.set(at, { rule, gives: tags.join(", ") });
  });
  return { category, tag };
}

/** A bank line the rule decides, ready to show. Every text is scrubbed of bank identifiers (ADR 0002). */
export interface MatchingLine {
  /** Its place in the rows given (0-based), for the caller to find it again. Never the sheet's row number. */
  at: number;
  vendor: string;
  /** In the program's Date format; null when the line has no readable date. */
  date: string | null;
  /** In the program's Money format. */
  amount: string;
  /** "October 2026"; the tab's title when it isn't a month tab. */
  month: string;
  /** What the cell holds now; "" when it is empty. */
  holds: string;
  /** What the rule gives it; tags are joined as the Tag cell joins them. */
  gives: string;
  /** Whether that is the rule's Category ("out") or its Credit category ("in"); null for tags. */
  side: Side | null;
  matchedBy: RuleFillSource;
  /** Said of a line with no booking; null when the bank text decided it. */
  note: string | null;
}

export interface MatchGroups {
  /** The cell is empty: adding the rule fills it. */
  filledNow: MatchingLine[];
  /** The cell holds something else: it stays, and the rule's value is proposed. */
  proposed: MatchingLine[];
  /** The cell holds the rule's value. */
  alreadyMatch: MatchingLine[];
  /** "Matches 12 bank lines: 3 filled now, 2 proposed for you to check." */
  head: string;
}

export interface MatchingLines {
  category: MatchGroups;
  tag: MatchGroups;
}

/** How the program shows money and dates. */
export interface ShownIn {
  readonly moneyFormat: MoneyFormat;
  readonly dateFormat: DateFormat;
}

/**
 * Every bank line `rule` decides and gives something, for Category and for Tag. It takes what rowsToFill takes, and
 * the program for its formats. A line the rule decides but gives nothing is in no group. The line the admin just set
 * brings the booking planOffer judged it by, so the preview can't lose it.
 */
export function matchingLines(
  rule: VendorRule,
  table: AliasTable,
  rows: readonly RuleMatchRow[],
  bank: readonly BankRow[],
  vendorName: string,
  maxDays: number,
  program: ShownIn,
): MatchingLines {
  const { categories, tags } = decide(rule, table, rows, bank, vendorName, maxDays);
  const groups = (decided: readonly Decided<string | string[]>[], cell: "category" | "tag"): MatchGroups => {
    const group = (name: Group): MatchingLine[] =>
      decided.filter((d) => d.group === name).map((d) => shown(d, rows[d.at]!, cell, program));
    return withHead({
      filledNow: group("filledNow"),
      proposed: group("proposed"),
      alreadyMatch: group("alreadyMatch"),
    });
  };
  return { category: groups(categories, "category"), tag: groups(tags, "tag") };
}

/** The groups with only some of their lines, such as the payments out of a rule's two Categories, and with their own count. */
export function onlyLines(
  { filledNow, proposed, alreadyMatch }: MatchGroups,
  keeps: (line: MatchingLine) => boolean,
): MatchGroups {
  return withHead({
    filledNow: filledNow.filter(keeps),
    proposed: proposed.filter(keeps),
    alreadyMatch: alreadyMatch.filter(keeps),
  });
}

function shown(
  d: Decided<string | string[]>,
  row: RuleMatchRow,
  cell: "category" | "tag",
  program: ShownIn,
): MatchingLine {
  const month = parseMonthTab(row.tab);
  const matchedBy = sourceOf(d);
  return {
    at: d.at,
    vendor: scrubBankIds(row.vendor),
    date: row.date && formatDateFor(program, row.date),
    amount: formatMoneyFor(program, row.amountCents),
    month: month ? `${MONTH_NAMES[month.month - 1]} ${month.year}` : scrubBankIds(row.tab),
    holds: scrubBankIds((row[cell] ?? "").trim()),
    gives: scrubBankIds([d.gives].flat().join(", ")),
    side: d.side,
    matchedBy,
    note: matchedBy === "vendor name" ? BY_VENDOR_COLUMN : null,
  };
}

/** Said of what the rules give a line with no booking. */
export const BY_VENDOR_COLUMN = "Matched by the Vendor column";

function withHead(groups: Omit<MatchGroups, "head">): MatchGroups {
  const [filled, proposed] = [groups.filledNow.length, groups.proposed.length];
  const lines = filled + proposed + groups.alreadyMatch.length;
  const matches = `Matches ${lines} bank ${lines === 1 ? "line" : "lines"}`;
  return { ...groups, head: `${matches}: ${filled} filled now, ${proposed} proposed for you to check.` };
}
