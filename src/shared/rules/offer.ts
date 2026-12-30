// The rule offer: after the admin sets a Category or Tag on a bank line, whether to offer a vendor rule for it, and
// with which fields. Pure: it takes the line, what was set, the rule book and the Categories, and writes nothing.
//
// Category and Tag are judged each by itself, and what they ask of one rule comes back as one offer. A line no vendor
// rule decides gets an offer to add one; a line a rule decides gets an offer to change that rule. The offer's rule is
// the rule as it would be once taken, so matchingLines previews it as it is. What touches the alias table is in
// match.ts.

import { scrubBankIds } from "../bank-ids";
import type { CategoryEntry } from "../settings";
import {
  bankTextOf,
  categoryGiven,
  coversText,
  monthOf,
  type RuledLine,
  type RuleField,
  type RuleMatchRow,
  sameName,
  sameTags,
  type Side,
  sideOf,
  tagsGiven,
  type VendorRule,
  wouldDecide,
} from "./match";
import type { RuleBook, VendorRuleRow } from "./read";
import { TAGS_TAB, VENDORS_TAB } from "./tabs";
import { cutBeforeBankId, ruleTextProblem } from "./text-check";

/** The bank line the admin just set, with its booking when there is one, and whether the money came in when there isn't. */
export type SetLine = RuledLine & Pick<RuleMatchRow, "tab" | "amountCents" | "moneyIn">;

/** What the admin set. A field left out wasn't set; "" and [] are cleared. */
export interface ValueSet {
  category?: string;
  tags?: readonly string[];
}

export type NoOfferWhy =
  | "not set"
  | "cleared"
  | "the rules give it"
  | "don't offer again"
  | "turned off"
  | "no tags"
  /** Turned off, for the other side only, or not on the Categories tab: the rules reader wouldn't take it. */
  | "not a Category for rules"
  | "it holds a bank reference";

/** Whether one field, Category or Tag, asks for an offer; when it doesn't, why, and what to tell the admin. */
export type Verdict = { offered: true } | { offered: false; why: NoOfferWhy; sentence: string | null };

export interface RuleOffer {
  /** add: a new vendor rule. change: the rule in the table with this Bank text. */
  kind: "add" | "change";
  /** The rule as it would be once taken: a tag with no months is for every month. */
  rule: VendorRule;
  /** Which of its fields the admin's value goes into. A preview shows matchingLines' groups for these fields only. */
  sets: RuleField[];
  /** True when nothing says whether the Category is for payments out or in: `sets` has payments out. */
  mustChooseSide: boolean;
  /** Fields with nothing to fill in. The rule can't be added until the admin types them. Empty for a change. */
  toType: ("match" | "vendor")[];
  sentences: string[];
}

export interface OfferPlan {
  category: Verdict;
  tag: Verdict;
  /** One, or none. Two only when, with no booking, one rule decides the Category and another the tags. */
  offers: RuleOffer[];
}

/** What one field asks of the rule that decides the line, or of a new one when `rule` is null. */
interface Ask {
  rule: VendorRule | null;
  field: RuleField;
  set: (rule: VendorRule) => VendorRule;
  mustChooseSide: boolean;
  /** What the deciding rule gives now, in words. */
  givesNow: string;
}

export function planOffer(
  line: SetLine,
  set: ValueSet,
  book: RuleBook,
  categories: readonly CategoryEntry[],
): OfferPlan {
  const category = judgeCategory(line, set.category, book, categories);
  const tag = judgeTags(line, set.tags, book);
  const asks = [category, tag].filter((j) => "field" in j);
  const offers = [...Map.groupBy(asks, (a) => a.rule)].map(([rule, of]) => offerOf(line, rule, of));
  const verdict = (j: Ask | Verdict): Verdict => ("field" in j ? { offered: true } : j);
  return { category: verdict(category), tag: verdict(tag), offers };
}

function no(why: NoOfferWhy, sentence: string | null = null): Verdict {
  return { offered: false, why, sentence };
}

function judgeCategory(
  line: SetLine,
  value: string | undefined,
  book: RuleBook,
  categories: readonly CategoryEntry[],
): Ask | Verdict {
  if (value === undefined) return no("not set");
  const name = value.trim();
  if (name === "") return no("cleared");

  // The booking's sign says the side, or else whatever told the caller, or else the Category's Used for; when that allows
  // both, payments out goes first.
  const entry = categories.find((c) => c.name === name);
  const usedFor = entry?.usedFor ?? "both";
  const known = line.booking ? sideOf(line.booking) : line.moneyIn == null ? null : line.moneyIn ? "in" : "out";
  const sides: Side[] = known ? [known] : usedFor === "both" ? ["out", "in"] : [usedFor === "debit" ? "out" : "in"];
  const givens = sides.map((side) => ({ side, ...categoryGiven(book.table, line, side) }));
  if (givens.some((g) => g.category === name)) return no("the rules give it");

  const { side, rule } = givens[0]!;
  const field = fieldOf(side);
  const held = heldBack(line, rule, field, book);
  if (held) return held;
  const problem = ruleTextProblem(name);
  if (problem !== null) return no("it holds a bank reference", problem);
  const fits = entry && entry.turnedOffOn === null && (usedFor === "both" || usedFor === USED_FOR[side]);
  if (categories.length > 0 && !fits) return no("not a Category for rules");

  return {
    rule,
    field,
    set: (r) => ({ ...r, [field]: name }),
    mustChooseSide: sides.length > 1,
    givesNow: rule?.[field] ?? (side === "out" ? "no Category" : "no Credit Category"),
  };
}

const USED_FOR = { out: "debit", in: "credit" } as const;

function fieldOf(side: Side): "category" | "creditCategory" {
  return side === "out" ? "category" : "creditCategory";
}

function judgeTags(line: SetLine, value: readonly string[] | undefined, book: RuleBook): Ask | Verdict {
  if (value === undefined) return no("not set");
  const tags = [...new Set(value.map((t) => t.trim()))].filter((t) => t !== "");
  if (tags.length === 0) return no("cleared");
  if ((book.table.tags ?? []).length === 0) return no("no tags");

  const { rule, tags: given } = tagsGiven(book.table, line);
  if (sameTags(given, tags)) return no("the rules give it");
  const held = heldBack(line, rule, "tags", book);
  if (held) return held;
  const problem = tags.map(ruleTextProblem).find((p) => p !== null);
  if (problem) return no("it holds a bank reference", problem);
  return {
    rule,
    field: "tags",
    set: (r) => ({ ...r, tags: tagsSet(r, tags, monthOf(line)) }),
    mustChooseSide: false,
    givesNow: given.length > 0 ? given.join(", ") : "no Tag",
  };
}

/**
 * The rule's tags so that it gives exactly `tags` in the line's month. A tag it gives already keeps its months, and a
 * new one is for every month. A tag taken off loses the line's month and keeps its others; one with no months goes.
 */
function tagsSet(rule: VendorRule, tags: readonly string[], month: number | null): NonNullable<VendorRule["tags"]> {
  const now = rule.tags ?? [];
  const gives = (t: (typeof now)[number]) => !t.months || (month !== null && t.months.includes(month));
  const otherMonths = now.flatMap((t) => {
    const months = tags.includes(t.tag) ? [] : (t.months ?? []).filter((m) => m !== month);
    return months.length > 0 ? [{ ...t, months }] : [];
  });
  return [...tags.map((tag) => now.find((t) => t.tag === tag && gives(t)) ?? { tag }), ...otherMonths];
}

/** Why the Vendors tab holds an offer back: Don't offer again, or a turned-off rule that would decide the line. */
function heldBack(line: SetLine, rule: VendorRule | null, field: RuleField, book: RuleBook): Verdict | null {
  const text = bankTextOf(line);
  const rows = book.rows.filter((r) => r.tab === VENDORS_TAB);
  const on = rows.filter((r) => r.turnedOffOn === null && r.dontOfferAgain);
  // The deciding rule's own flag, or a row that covers the text, unless the deciding rule's Bank text is longer.
  const decidesOver = (r: VendorRuleRow): boolean =>
    rule !== null && coversText(rule.match, text) && coversText(r.match, rule.match);
  if (on.some((r) => (rule && sameName(r.match, rule.match)) || (coversText(r.match, text) && !decidesOver(r))))
    return no("don't offer again");

  const off = rows.some(
    (r) => r.turnedOffOn !== null && r.vendor !== "" && wouldDecide(turnedOn(r, book), book.table, line, field),
  );
  return off ? no("turned off", "A turned-off vendor rule covers this bank text. Turn it on in Rules.") : null;
}

/** A Vendors row as the rule it is once on, with its tags from the Tags tab. */
function turnedOn(r: VendorRuleRow, book: RuleBook): VendorRule {
  const tags = book.rows.flatMap((t) =>
    t.tab === TAGS_TAB && t.turnedOffOn === null && t.vendorRule !== null && sameName(t.vendorRule, r.match)
      ? [{ tag: t.tag, ...(t.months && { months: t.months }) }]
      : [],
  );
  return {
    match: r.match,
    vendor: r.vendor,
    ...(r.category !== null && { category: r.category }),
    ...(r.creditCategory !== null && { creditCategory: r.creditCategory }),
    ...(tags.length > 0 && { tags }),
  };
}

function offerOf(line: SetLine, rule: VendorRule | null, asks: readonly Ask[]): RuleOffer {
  const start = rule ? { rule, toType: [], sentences: [] } : newRule(line);
  return {
    kind: rule ? "change" : "add",
    rule: asks.reduce((r, ask) => ask.set(r), start.rule),
    sets: asks.map((a) => a.field),
    mustChooseSide: asks.some((a) => a.mustChooseSide),
    toType: start.toType,
    sentences: rule
      ? asks.map((a) => scrubBankIds(`The vendor rule for ${rule.match} gives ${a.givesNow}.`))
      : start.sentences,
  };
}

/** A new rule's Bank text and Vendor from the line, each cut before a bank identifier. */
function newRule(line: SetLine): Pick<RuleOffer, "rule" | "toType" | "sentences"> {
  const match = cutBeforeBankId(bankTextOf(line).trim());
  const vendor = cutBeforeBankId(line.vendor.trim());
  const toType: RuleOffer["toType"] = [];
  const sentences: string[] = [];
  if (match.cut) sentences.push("The bank text holds a reference number, so the rule matches the text before it.");
  if (match.text === "") {
    toType.push("match");
    sentences.push("To add the rule, type the start of the bank text.");
  }
  if (vendor.cut) sentences.push("The Vendor holds a reference number, so the rule uses the text before it.");
  if (vendor.text === "") {
    toType.push("vendor");
    sentences.push("To add the rule, type its Vendor.");
  }
  return { rule: { match: match.text, vendor: vendor.text }, toType, sentences };
}
